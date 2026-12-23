"""Department stores for the people who run them (finance meeting, Oct 2026).

Stock is kept by the departments and the pharmacy, not by finance: Immunisation works its vaccines, the lab its
reagents, urology its consumables - receive, use, count, write off. The same rules and stock ledger as Roy Books'
Stock page (src/fin/dept_stock.py): once finance has put a store in the books, every movement made here posts its
journal automatically. Putting a store in the books stays with finance (Roy Books › Stock).

Mounted under /stock/stores (the /stock prefix is already proxied to the backend).
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException

from src.fin import dept_stock
from src.fin.context import system_context
from src.fin.db import plain, q, q1, tx
from src.fin.errors import FinError
from src.middleware import verify_jwt
from src.services import store_use

router = APIRouter(prefix="/stock/stores", tags=["Department stores"])

# who may move a store's stock (seeing it is open to every signed-in member of staff)
MOVERS = {"admin", "pharmacist", "pharmacy", "lab", "lab_tech", "laboratory", "nurse", "doctor", "ops", "finance",
          "management", "radiology", "quality_assurance", "store", "stores"}


def _can_move(user: Dict[str, Any]) -> None:
    roles = {str(r).lower() for r in (user.get("roles") or [])}
    if not roles & MOVERS:
        raise HTTPException(status_code=403, detail="Your role cannot change department stock")


def _run(fn, user: Dict[str, Any]):
    try:
        with tx() as conn:
            ctx = system_context(conn, actor=str(user.get("email") or user.get("sub") or "staff"))
            return plain(fn(conn, ctx))
    except FinError as e:
        raise HTTPException(status_code=e.status, detail=e.message)


def _dates(d: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(d)
    for k in ("expiry_date", "move_date", "manufacture_date", "bill_date", "invoice_date"):
        if out.get(k):
            out[k] = dt.date.fromisoformat(str(out[k])[:10])
    return out


@router.get("/inventory/departments")
def stores(user=Depends(verify_jwt)):
    return _run(lambda c, x: {"departments": dept_stock.overview(c), "pharmacy": None}, user)


@router.get("/inventory/departments/{department}")
def store_items(department: str, include_empty: bool = False, history: bool = False, user=Depends(verify_jwt)):
    from src.services import store_links
    store_links.sync_safely(department)          # what services charged since use, taken off first (23 Dec 2026)
    return _run(lambda c, x: dept_stock.items(c, department.upper(), include_empty, history), user)


@router.get("/inventory/departments/{department}/usage")
def store_usage(department: str, user=Depends(verify_jwt)):
    return _run(lambda c, x: dept_stock.usage(c, department.upper()), user)


@router.get("/inventory/catalog")
def store_catalog(department: Optional[str] = None, q: Optional[str] = None, user=Depends(verify_jwt)):
    """Known items for the Add-item picker (searchable dropdown), optionally with one department's items first."""
    return _run(lambda c, x: {"items": dept_stock.catalog(c, department, q)}, user)


@router.post("/inventory/departments/{department}/items")
def store_add(department: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    _can_move(user)
    return _run(lambda c, x: dept_stock.add_item(c, x, {**_dates(payload), "department": department}), user)


@router.post("/inventory/departments/{department}/items/edit")
def store_edit(department: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """Correct an item's name, code or reorder level, or take it off the store's list."""
    _can_move(user)
    return _run(lambda c, x: dept_stock.edit_item(c, x, department, payload), user)


@router.get("/inventory/department-stock/{stock_id}")
def store_item(stock_id: int, user=Depends(verify_jwt)):
    def fn(conn, ctx):
        r = q1(conn, """SELECT s.*, s.quantity * COALESCE(s.unit_cost,0) AS value, (s.expiry_date < current_date) AS expired
                        FROM royan_department_stock s WHERE s.id=%s""", (stock_id,))
        if not r:
            raise HTTPException(status_code=404, detail="Not found")
        r["batches"] = dept_stock.batches(conn, r["department"], r["item_name"])
        return r
    return _run(fn, user)


@router.get("/inventory/department-stock/{stock_id}/moves")
def store_moves(stock_id: int, user=Depends(verify_jwt)):
    _can_move(user)      # a movement names the patients it was for
    return _run(lambda c, x: dept_stock.moves(c, stock_id), user)


@router.post("/inventory/department-stock/{stock_id}/adjust")
def store_adjust(stock_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    _can_move(user)
    return _run(lambda c, x: store_use.adjust_for(c, x, stock_id, _dates(payload)), user)


# ── What a store's items are used for (the lab, 12 Dec 2026) ───────────────
@router.get("/inventory/departments/{department}/uses")
def store_uses(department: str, date_from: Optional[dt.date] = None, date_to: Optional[dt.date] = None, item: Optional[str] = None,
               search: Optional[str] = None, patient_id: Optional[int] = None, user=Depends(verify_jwt)):
    """Every use of the store's items: what, for which patient, which test, which day, with totals."""
    _can_move(user)
    return _run(lambda c, x: store_use.report(c, department, date_from, date_to, item, search, patient_id), user)


@router.get("/inventory/departments/{department}/use-candidates")
def store_use_candidates(department: str, item: str, search: Optional[str] = None, user=Depends(verify_jwt)):
    """Patients an item may have been used for, for the movement's Reason."""
    _can_move(user)
    return _run(lambda c, x: store_use.candidates(c, department, item, search), user)


@router.get("/inventory/departments/{department}/missing")
def store_missing(department: str, user=Depends(verify_jwt)):
    """Items used for patients that this store has none of on its books: what it should count and enter."""
    return _run(lambda c, x: {"items": store_use.missing_stock(c, department)}, user)


@router.post("/inventory/departments/{department}/use", status_code=201)
def store_use_unlisted(department: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """An item used for a patient though the store does not list it: kept with the patient, and never refused."""
    _can_move(user)
    return _run(lambda c, x: {"ok": True, "stock_needed": store_use.use_unlisted(c, department.upper(), payload.get("item_name"), payload.get("quantity"),
                                                                                 payload.get("uses") or [], x.actor_name or x.actor_id)}, user)


# who decides what a test uses
RECIPE_KEEPERS = {"admin", "lab", "lab_tech", "laboratory", "management"}


# What each service uses from a store, and the pharmacy items a department uses (client, 23 Dec 2026)
@router.get("/inventory/departments/{department}/services")
def store_services(department: str, user=Depends(verify_jwt)):
    from src.services import store_links
    return _run(lambda c, x: store_links.services(c, department), user)


@router.post("/inventory/departments/{department}/services")
def save_store_services(department: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    from src.services import store_links
    _can_move(user)
    out = _run(lambda c, x: store_links.set_links(c, x.actor_name, department, payload.get("links") or []), user)
    store_links.sync_safely(department, every=0)
    return out


@router.get("/inventory/departments/{department}/pharmacy-items")
def store_pharmacy_items(department: str, user=Depends(verify_jwt)):
    from src.services import store_links
    return _run(lambda c, x: store_links.pharmacy_items(c, department), user)


@router.post("/inventory/departments/{department}/pharmacy-items")
def save_store_pharmacy_item(department: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    from src.services import store_links
    _can_move(user)
    try:
        fid = int(payload.get("formulary_id"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="Choose the pharmacy item")
    return _run(lambda c, x: store_links.set_pharmacy_item(c, x.actor_name, department, fid, str(payload.get("status") or "")), user)


@router.get("/pharmacy-search")
def pharmacy_search(q_text: str = "", user=Depends(verify_jwt)):
    from src.services import store_links
    return _run(lambda c, x: {"items": store_links.pharmacy_search(c, q_text)}, user)


@router.get("/test-items")
def test_items(department: str = "LAB", user=Depends(verify_jwt)):
    """Each test with the store items it uses: agreed, or suggested from past use."""
    _can_move(user)
    return _run(lambda c, x: store_use.recipes(c, department), user)


@router.post("/test-items")
def save_test_items(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    if not {str(r).lower() for r in (user.get("roles") or [])} & RECIPE_KEEPERS:
        raise HTTPException(status_code=403, detail="The laboratory decides what its tests use")
    return _run(lambda c, x: store_use.set_recipe(c, x.actor_name, payload.get("department") or "LAB", payload.get("links") or []), user)


@router.post("/inventory/department-stock/{stock_id}/prices")
def store_prices(stock_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """Unit cost (revalues the batch in the books once the store is there) and selling price of a batch."""
    _can_move(user)
    from src.services.grants import STORES, require_prices
    require_prices(user, STORES)      # unless switched off for them on User Access (22 Dec 2026)
    return _run(lambda c, x: dept_stock.set_prices(c, x, stock_id, payload), user)


# ── Reorder queue (pharmacy + department stores) ───────────────────────────
@router.get("/reorders")
def list_reorders(status: Optional[str] = None, department: Optional[str] = None, user=Depends(verify_jwt)):
    return _run(lambda c, x: {"reorders": dept_stock.reorder_list(c, status, department.upper() if department else None)}, user)


@router.post("/reorders")
def create_reorder(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    _can_move(user)
    return _run(lambda c, x: dept_stock.reorder_create(c, x, payload), user)


@router.post("/reorders/{rid}/status")
def set_reorder_status(rid: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    _can_move(user)
    return _run(lambda c, x: dept_stock.reorder_set_status(c, x, rid, payload.get("status"), payload.get("note")), user)


@router.post("/reorders/{rid}/receive")
def receive_reorder(rid: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    _can_move(user)
    return _run(lambda c, x: dept_stock.reorder_receive(c, x, rid, _dates(payload)), user)


@router.get("/suppliers")
def store_suppliers(search: Optional[str] = None, user=Depends(verify_jwt)):
    """Suppliers for the receive form's picker (so a received delivery can post the supplier bill)."""
    def fn(conn, ctx):
        like = f"%{search}%" if search else None
        rows = q(conn, """SELECT id, name FROM suppliers
                          WHERE (%(q)s IS NULL OR name ILIKE %(like)s) ORDER BY name LIMIT 200""",
                 {"q": (search or None), "like": like})
        return {"suppliers": rows}
    return _run(fn, user)


# who may put a new supplier on the list: those who receive what they bring
SUPPLIER_ADDERS = (MOVERS - {"nurse", "doctor"}) | {"pharm_tech"}


@router.post("/suppliers", status_code=201)
def add_store_supplier(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """The pharmacy (or a store) adds a supplier (pharmacy, 21 Dec 2026). One already there under the same name, however it is
    spelt with spaces, dots or capitals, is returned instead. Bank details are Finance's to add."""
    from src.db import audit_event
    if not {str(r).lower() for r in (user.get("roles") or [])} & SUPPLIER_ADDERS:
        raise HTTPException(status_code=403, detail="Your role cannot add a supplier")
    f = {k: " ".join(str(payload.get(k) or "").split())[:300] or None for k in ("name", "phone", "contact_name", "contact_email", "payment_terms", "address")}
    if len(f["name"] or "") < 2:
        raise HTTPException(status_code=422, detail="Type the supplier's name")

    def fn(conn, ctx):
        there = q1(conn, r"""SELECT id, name FROM suppliers WHERE regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = regexp_replace(lower(%s), '[^a-z0-9]', '', 'g')
                             AND regexp_replace(lower(name), '[^a-z0-9]', '', 'g') <> '' ORDER BY created_at LIMIT 1""", (f["name"],))
        if there:
            return {"supplier": there, "existed": True}
        return {"existed": False, "supplier": q1(conn, """INSERT INTO suppliers (name, phone, contact_name, contact_email, payment_terms, address, status)
            VALUES (%(name)s, %(phone)s, %(contact_name)s, %(contact_email)s, %(payment_terms)s, %(address)s, 'active') RETURNING id, name""", f)}
    out = _run(fn, user)
    if not out["existed"]:
        audit_event("create_supplier", {"supplier": f["name"]}, actor_id=user.get("sub"), subject_type="supplier", subject_id=str(out["supplier"]["id"]))
    return out


# ── Supplier invoices recorded at receipt (item 6.1) ───────────────────────
from fastapi import File, UploadFile                     # noqa: E402
from fastapi.responses import Response                   # noqa: E402

from src.fin import supplier_invoices                    # noqa: E402


@router.get("/invoices")
def supplier_invoice_list(status: Optional[str] = None, department: Optional[str] = None, bill_id: Optional[str] = None,
                          user=Depends(verify_jwt)):
    """Invoices recorded where stock was received: BILLED (in Purchases & Payables) or AWAITING_FINANCE."""
    _can_move(user)
    return _run(lambda c, x: {"invoices": supplier_invoices.list_invoices(c, status=status, department=department, bill_id=bill_id)}, user)


@router.post("/invoices/{invoice_id}/files", status_code=201)
async def supplier_invoice_upload(invoice_id: int, file: UploadFile = File(...), user=Depends(verify_jwt)):
    """A scan or photo of the supplier's invoice (PDF / JPG / PNG / WEBP / HEIC, up to 10 MB)."""
    _can_move(user)
    data = await file.read(supplier_invoices.MAX_FILE + 1)
    actor = str(user.get("email") or user.get("sub") or "staff")
    return _run(lambda c, x: supplier_invoices.add_file(c, invoice_id, file.filename or "invoice", file.content_type or "", data, actor), user)


@router.get("/invoices/{invoice_id}/files/{file_id}")
def supplier_invoice_file(invoice_id: int, file_id: int, user=Depends(verify_jwt)):
    _can_move(user)
    try:
        with tx() as conn:
            f = supplier_invoices.get_file(conn, invoice_id, file_id)
    except FinError as e:
        raise HTTPException(status_code=e.status, detail=e.message)
    return Response(content=bytes(f["content"]), media_type=f["content_type"],
                    headers={"Content-Disposition": f'inline; filename="{f["filename"]}"', "Cache-Control": "private, no-store"})


@router.post("/invoices/{invoice_id}/link-bill")
def supplier_invoice_link(invoice_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """Finance entered the bill for an invoice that was waiting: link it by the bill number (BILL-...)."""
    if not {str(r).lower() for r in (user.get("roles") or [])} & {"finance", "admin", "management"}:
        raise HTTPException(status_code=403, detail="Only Finance can link an invoice to a bill")
    return _run(lambda c, x: supplier_invoices.link_bill(c, x, invoice_id, str(payload.get("bill_number") or "")), user)
