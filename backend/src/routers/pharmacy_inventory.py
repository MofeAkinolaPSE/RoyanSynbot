"""
Pharmacy Inventory Router — RoyanHealth / Royan Hospital
============================================================
The Pharmacy Inventory workspace: batch/lot-aware drug & vaccine stock,
live risk-tier classification, demand trends, and replenishment requests.
Separate from pharmacy_dispensing.py (prescriptions/dispense/MAR/returns)
since Inventory is now its own workspace, not a Dispensing tab.

Endpoints:
  GET  /pharmacy/inventory/cards                        – Grouped-by-drug, live-stock-only cards
  GET  /pharmacy/inventory/drugs                         – Catalog search/typeahead
  GET  /pharmacy/inventory/drugs/{formulary_id}          – Drill-down: batches + trend
  POST /pharmacy/inventory/drugs                         – Add drug (+ optional first batch)
  POST /pharmacy/inventory/drugs/{formulary_id}/receive   – Receive/stock-in a batch
  POST /pharmacy/inventory/batches/{batch_id}/adjust      – Adjust a specific batch
  GET  /pharmacy/inventory/summary                       – Workspace KPI rollup
  GET  /pharmacy/inventory/trends/most-prescribed         – Leaderboard
  GET  /pharmacy/inventory/trends/recently-dispensed      – Recent activity feed
  POST /pharmacy/replenishment-request                    – Submit a replenishment request
  GET  /pharmacy/replenishment-requests                   – List requests
  PATCH /pharmacy/replenishment-requests/{id}/status       – Approve/order/receive/cancel
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from src.db import db, audit_event
from src.middleware import verify_jwt, require_role
from src.constants import TABLE_REPLENISHMENT_REQUESTS, INVENTORY_CATEGORY_ALLOWED, TABLE_INVENTORY_BATCHES, TABLE_DISPENSING, TABLE_DRUG_FORMULARY
from src.cache import invalidate_cache_tags
from src.services import pharmacy_inventory_service as inv

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/pharmacy", tags=["Pharmacy Inventory"])

REPLENISHMENT_STATUS_ALLOWED = {"recommended", "approved", "ordered", "received", "cancelled"}
URGENCY_ALLOWED = {"routine", "urgent", "stat"}


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class AddDrugRequest(BaseModel):
    code: Optional[str] = None
    generic_name: str = Field(..., min_length=1, max_length=200)
    brand_name: Optional[str] = None
    drug_class: Optional[str] = None
    category: str = "drug"   # drug | vaccine | consumable | other
    form: Optional[str] = None
    strength: Optional[str] = None
    unit: Optional[str] = None
    unit_cost: Optional[float] = None
    lead_time_days: Optional[int] = None
    safety_stock_days: Optional[int] = None
    reorder_level: Optional[float] = None
    selling_price: Optional[float] = Field(None, gt=0)   # what one is sold for
    # optional first batch, received in the same call
    batch_number: Optional[str] = None
    quantity_received: Optional[float] = None
    supplier: Optional[str] = None
    location: Optional[str] = None
    expiry_date: Optional[str] = None
    manufacture_date: Optional[str] = None
    notes: Optional[str] = None
    # the supplier's invoice with the first delivery (item 6.1)
    supplier_id: Optional[str] = None
    supplier_invoice_number: Optional[str] = None
    invoice_date: Optional[str] = None
    invoice_amount: Optional[float] = Field(None, gt=0)
    # received free (a trial or donation): no supplier invoice, nil cost; what is left can be archived later
    free: bool = False
    repeat_ok: bool = False      # yes: the same quantity again within a day is a second delivery
    new_drug_ok: bool = False    # yes: it is not the similar drug already on the list, add it as a new one
    into_formulary_id: Optional[int] = None   # the similar drug on the list is this one: the stock goes into it

    model_config = {"extra": "ignore"}

    @field_validator("form")
    @classmethod
    def _form(cls, v):
        return inv.drug_form(v)


class ReceiveBatchRequest(BaseModel):
    selling_price: Optional[float] = Field(None, gt=0)   # what one is sold for; empty keeps the price it has
    batch_number: str = Field(..., min_length=1)
    quantity_received: float = Field(..., gt=0)
    unit_cost: Optional[float] = None
    supplier: Optional[str] = None
    location: Optional[str] = None
    expiry_date: Optional[str] = None
    manufacture_date: Optional[str] = None
    notes: Optional[str] = None
    # the supplier's invoice (item 6.1) - optional; with an invoice number it is recorded, and billed when it can be
    supplier_id: Optional[str] = None
    supplier_invoice_number: Optional[str] = None
    invoice_date: Optional[str] = None
    invoice_amount: Optional[float] = Field(None, gt=0)
    # received free (a trial or donation): no supplier invoice, nil cost; what is left can be archived later
    free: bool = False
    repeat_ok: bool = False      # yes: the same quantity again within a day is a second delivery

    model_config = {"extra": "ignore"}


class BatchAdjustRequest(BaseModel):
    adjustment: float
    reason: str = "manual_adjustment"
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class ReplenishmentRequestCreate(BaseModel):
    formulary_id: Optional[int] = None
    drug_name: Optional[str] = None            # legacy fallback / free-text drug, maps to `sku`
    requested_qty: Optional[float] = Field(None, gt=0)   # server computes from risk tier when omitted
    ward: Optional[str] = None
    urgency: Optional[str] = None
    unit: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


# ---------------------------------------------------------------------------
# Cards / catalog / drill-down
# ---------------------------------------------------------------------------

@router.get("/inventory/cards")
def list_inventory_cards(
    category: Optional[str] = Query(None),
    risk_tier: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    limit: int = Query(60, ge=1, le=200, description="Cap the card list to the N most recently-dispensed drugs"),
    offset: int = Query(0, ge=0),
    stock: str = Query("live", pattern="^(live|out)$"),
    user=Depends(verify_jwt),
):
    if category and category not in INVENTORY_CATEGORY_ALLOWED:
        raise HTTPException(status_code=422, detail=f"category must be one of {sorted(INVENTORY_CATEGORY_ALLOWED)}")
    if risk_tier and risk_tier not in {"CRITICAL", "WARNING", "MONITOR", "ADEQUATE"}:
        raise HTTPException(status_code=422, detail="risk_tier must be one of CRITICAL/WARNING/MONITOR/ADEQUATE")
    cards = inv.list_drug_cards(category=category, risk_tier=risk_tier, search=search, limit=limit, offset=offset, stock=stock)
    return {"cards": cards, "count": len(cards)}


@router.get("/inventory/consumables")
def list_consumables(user=Depends(verify_jwt)):
    """Every consumable, in stock or not, with its batches (client, 14 Dec 2026)."""
    return inv.list_consumables()


@router.get("/inventory/drugs")
def search_drugs(
    search: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    """Flat catalog search (includes zero-stock rows) — for add-batch pickers."""
    query = db.table("royan_drug_formulary").select("*").order("generic_name").limit(limit)
    if search:
        query = query.ilike("generic_name", f"%{search.strip()}%")
    if category:
        query = query.eq("category", category)
    result = query.execute()
    return {"drugs": result.data or [], "count": len(result.data or [])}


@router.get("/inventory/drugs/{formulary_id}")
def get_drug_drilldown(formulary_id: int, user=Depends(verify_jwt)):
    detail = inv.get_drug_detail(formulary_id)
    if not detail:
        raise HTTPException(status_code=404, detail=f"Drug {formulary_id} not found")
    # who the product is for (brands by payer, pharmacy meeting Dec 2026)
    try:
        from src.services import payer_brands
        from src.fin.db import tx as _tx
        with _tx() as _c:
            detail["payer_rule"] = payer_brands._rule(_c, formulary_id)
    except Exception:
        logger.exception("payer rule read failed")
    return detail


@router.get("/inventory/drugs/{formulary_id}/bin-card")
def get_drug_bin_card(
    formulary_id: int,
    date_from: Optional[str] = Query(None, alias="from"),
    date_to: Optional[str] = Query(None, alias="to"),
    user=Depends(verify_jwt),
):
    """Stock (bin) card: every receipt and dispense for one item in date order with a running balance."""
    card = inv.bin_card(formulary_id, date_from=date_from, date_to=date_to)
    if not card:
        raise HTTPException(status_code=404, detail=f"Drug {formulary_id} not found")
    return card


@router.get("/inventory/drugs/{formulary_id}/rates")
def get_drug_rates(formulary_id: int, user=Depends(verify_jwt)):
    """Historical per-batch pricing migrated from Hope (migration 195).

    Each row carries a full price set — mrp / purchase_price / cost_price /
    sale_price — plus batch number, expiry and stock. royan_inventory_batches
    has only a single `unit_cost` column, so this is the only place the actual
    margin per batch is visible.

    Returns the batches newest-first with a derived margin so the pharmacy can
    see cost against retail without doing the arithmetic per row.
    """
    from src.constants import TABLE_PHARMACY_ITEM_RATES
    try:
        rows = (
            db.table(TABLE_PHARMACY_ITEM_RATES)
            .select("id,batch_number,expiry_date,mrp,purchase_price,cost_price,"
                    "sale_price,stock,loose_stock,vat_class_name,is_active")
            .eq("formulary_id", formulary_id)
            .order("expiry_date", desc=True)
            .limit(100)
            .execute()
            .data
            or []
        )
        for r in rows:
            mrp = r.get("mrp")
            cost = r.get("purchase_price") or r.get("cost_price")
            r["margin"] = round(float(mrp) - float(cost), 2) if (mrp and cost) else None
            r["margin_pct"] = (
                round((float(mrp) - float(cost)) / float(mrp) * 100, 1)
                if (mrp and cost and float(mrp) > 0) else None
            )
        return {"rates": rows, "count": len(rows)}
    except Exception as exc:
        logger.error("Drug rate lookup failed for %s: %s", formulary_id, exc)
        return {"rates": [], "count": 0}


@router.get("/inventory/drugs/{formulary_id}/price-history")
def drug_price_history(formulary_id: int, user=Depends(verify_jwt)):
    """Every change of what a drug (or one batch of it) sells for: who, when, from what to what, and why if below cost."""
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, """
            SELECT e.id, e.created_at AS at, e.actor_name, e.actor_id, e.before_state->>'price' AS before, e.after_state->>'price' AS after,
                   e.reason, b.batch_number AS batch,
                   (SELECT s.full_name FROM royan_staff s JOIN royan_users u ON u.id = s.user_id
                     WHERE u.id::text = e.actor_id OR lower(u.email) = lower(e.actor_id) LIMIT 1) AS staff
              FROM fin_audit_events e
              LEFT JOIN royan_inventory_batches b ON e.entity_type = 'batch' AND b.id::text = e.entity_id
             WHERE (e.action = 'SELLING_PRICE_SET' AND e.entity_type = 'drug' AND e.entity_id = %s)
                OR (e.action = 'BATCH_SELLING_PRICE_SET' AND e.entity_type = 'batch' AND b.formulary_id = %s)
             ORDER BY e.created_at DESC LIMIT 100""", (str(formulary_id), formulary_id))
    return {"changes": [{"id": str(r["id"]), "at": r["at"], "by": r["staff"] or r["actor_name"] or r["actor_id"], "before": r["before"],
                         "after": r["after"], "reason": r["reason"], "batch": r["batch"]} for r in rows]}


def _books_receipt(formulary_id, batch, batch_number, quantity, unit_cost, supplier, expiry_date, user, free: bool = False) -> Optional[dict]:
    """Roy Books: stock the pharmacy receives is valued into the books (DR stock / CR goods
    received not invoiced) in its own transaction; the supplier's bill later clears it. Returns the posting outcome
    ({"status": "POSTED", ...}) or None when the hook failed."""
    try:
        from src.fin.integrations import post_event
        return post_event("PHARMACY_RECEIPT", {
            "formulary_id": formulary_id, "ops_batch_id": (batch or {}).get("id"), "batch_number": batch_number,
            "quantity": quantity, "unit_cost": unit_cost if unit_cost is not None else (batch or {}).get("unit_cost"),
            "supplier": supplier, "expiry_date": expiry_date, "free": bool(free),
            "date": dt.date.today().isoformat()}, actor=user.get("sub") or "pharmacy")
    except Exception:
        logger.exception("Roy Books receipt hook failed")
        return None


def _fin_call(fn, user):
    """Run a Roy Books function in its own transaction; its errors become HTTP errors."""
    from src.fin.context import system_context
    from src.fin.db import plain, tx
    from src.fin.errors import FinError
    try:
        with tx() as conn:
            ctx = system_context(conn, actor=str(user.get("email") or user.get("sub") or "pharmacy"))
            return plain(fn(conn, ctx))
    except FinError as e:
        raise HTTPException(status_code=e.status, detail=e.message)


def _price_with_delivery(formulary_id: int, payload, user) -> Optional[dict]:
    """The selling price typed with a delivery (pharmacist, 18 Dec 2026). The stock is already in, so a price that is
    refused (below cost) is said, never an error that looks as if the delivery failed."""
    if not payload.selling_price:
        return None
    from src.fin import hospital
    try:
        from src.services.grants import PHARMACY, require_prices
        require_prices(user, PHARMACY)      # the delivery is in; a price they may not set is said, not an error
        out = _fin_call(lambda c, x: hospital.set_selling_price(c, x, formulary_id, payload.selling_price, "Set with a delivery"), user)
        invalidate_cache_tags(*inv._CACHE_TAGS)
        return {"ok": True, "selling_price": out["selling_price"]}
    except HTTPException as exc:
        return {"ok": False, "why": exc.detail}


def _repeat_check(formulary_id: int, quantity, repeat_ok: bool) -> None:
    """The same quantity of the same drug received again within a day is asked about before it goes in (pharmacy, 23 Dec
    2026: one delivery of 30 was received three times, so 90 showed). A real second delivery is confirmed and goes in."""
    if repeat_ok or not quantity:
        return
    from src.fin.db import q1, tx
    with tx() as conn:
        r = q1(conn, """SELECT a.created_at,
                               (SELECT s.full_name FROM royan_staff s JOIN royan_users u ON u.id = s.user_id
                                 WHERE u.id::text = a.actor_id OR lower(u.email) = lower(a.actor_id) LIMIT 1) AS who
                          FROM royan_audit_logs a
                         WHERE a.event_type = 'inventory_batch_received' AND a.created_at > now() - interval '24 hours'
                           AND a.details->>'formulary_id' = %s AND (a.details->>'quantity')::numeric = %s
                         ORDER BY a.created_at DESC LIMIT 1""", (str(formulary_id), float(quantity)))
    if r:
        from zoneinfo import ZoneInfo
        at = r["created_at"].astimezone(ZoneInfo("Africa/Lagos")).strftime("%H:%M")
        raise HTTPException(status_code=409, detail=f"Already received: {float(quantity):g} of this item went in at {at}"
                                                     f"{' by ' + r['who'] if r.get('who') else ''}. Receive it again only if this is a second delivery.")


def _invoice_check(payload, user):
    """Item 6.1: check the supplier's invoice BEFORE the stock moves, so a wrong amount or a duplicate stops it."""
    from decimal import Decimal
    from src.fin import supplier_invoices
    if not (payload.supplier_invoice_number or "").strip():
        return None
    if not payload.quantity_received or not payload.batch_number:
        raise HTTPException(status_code=422, detail="An invoice goes with a delivery: enter the batch and the quantity received")
    if payload.unit_cost is None and payload.invoice_amount:
        payload.unit_cost = round(payload.invoice_amount / payload.quantity_received, 4)
    goods = Decimal(str(payload.unit_cost)) * Decimal(str(payload.quantity_received)) if payload.unit_cost is not None else None
    return _fin_call(lambda c, x: {**supplier_invoices.check(c, supplier_id=payload.supplier_id, supplier_name=payload.supplier,
                                                              invoice_number=payload.supplier_invoice_number,
                                                              amount=payload.invoice_amount, goods_value=goods),
                                   "goods": goods}, user)


def _invoice_record(checked, payload, batch, drug_name, posted, user):
    if not checked:
        return None
    from decimal import Decimal
    from src.fin import supplier_invoices
    goods = Decimal(str(checked.pop("goods"))) if checked.get("goods") is not None else None
    checked["amount"] = Decimal(str(checked["amount"]))
    on = dt.date.fromisoformat(payload.invoice_date[:10]) if payload.invoice_date else None
    return _fin_call(lambda c, x: supplier_invoices.record(
        c, x, department="PHARMACY", source_type="PHARMACY_BATCH", source_id=str((batch or {}).get("id") or payload.batch_number),
        checked=checked, invoice_date=on, goods_value=goods, receipt_in_books=bool(posted and posted.get("status") == "POSTED"),
        item_summary=f"Pharmacy: {payload.quantity_received:g} x {drug_name} batch {payload.batch_number}"), user)


def _books_adjustment(batch_id, quantity, reason_code, reason, user) -> None:
    """Roy Books: a pharmacy adjustment / disposal becomes a DRAFT stock adjustment that
    Finance approves (maker-checker); the pharmacy's own stock has already moved."""
    try:
        from src.fin.integrations import post_event
        b = db.table(TABLE_INVENTORY_BATCHES).select("formulary_id,batch_number,expiry_date,unit_cost").eq("id", batch_id).limit(1).execute().data
        if not b:
            return
        post_event("PHARMACY_ADJUST", {
            "formulary_id": b[0]["formulary_id"], "ops_batch_id": batch_id, "batch_number": b[0].get("batch_number"),
            "expiry_date": b[0].get("expiry_date"), "unit_cost": b[0].get("unit_cost"), "quantity": quantity,
            "reason_code": reason_code, "reason": reason, "date": dt.date.today().isoformat()}, actor=user.get("sub") or "pharmacy")
    except Exception:
        logger.exception("Roy Books adjustment hook failed")


def _exact_drug(code, name) -> bool:
    """Add Drug would put the stock into this drug already (the same code or name)."""
    if code and db.table("royan_drug_formulary").select("id").ilike("code", code.strip()).limit(1).execute().data:
        return True
    return bool(name and db.table("royan_drug_formulary").select("id").ilike("generic_name", name.strip()).limit(1).execute().data)


@router.post("/inventory/drugs", status_code=201, dependencies=[Depends(require_role("pharmacist", "admin"))])
def add_drug(payload: AddDrugRequest, user=Depends(verify_jwt)):
    if payload.category not in INVENTORY_CATEGORY_ALLOWED:
        raise HTTPException(status_code=422, detail=f"category must be one of {sorted(INVENTORY_CATEGORY_ALLOWED)}")
    if payload.supplier_id and not payload.supplier:
        sup = db.table("suppliers").select("name").eq("id", payload.supplier_id).limit(1).execute().data
        payload.supplier = sup[0]["name"] if sup else None
    if payload.free:
        payload.unit_cost, payload.supplier_invoice_number = 0, None
    checked = _invoice_check(payload, user)

    formulary_data = {
        "code": payload.code, "generic_name": payload.generic_name, "brand_name": payload.brand_name,
        "drug_class": payload.drug_class, "category": payload.category, "form": payload.form,
        "strength": payload.strength, "unit": payload.unit, "unit_cost": payload.unit_cost,
        "lead_time_days": payload.lead_time_days, "safety_stock_days": payload.safety_stock_days,
        "reorder_level": payload.reorder_level,
    }
    if payload.into_formulary_id:
        found = db.table("royan_drug_formulary").select("*").eq("id", payload.into_formulary_id).limit(1).execute().data
        if not found:
            raise HTTPException(status_code=404, detail="That drug is not on file")
        drug = {**found[0], "_existing": True}
    else:
        drug = None
        if not payload.new_drug_ok and not _exact_drug(payload.code, payload.generic_name):
            near = inv.similar_drugs(payload.generic_name, payload.strength)
            if near:
                d = near[0]
                raise HTTPException(status_code=409, detail=(
                    f"Similar drug on the list: {d['generic_name']}{' ' + d['strength'] if d.get('strength') else ''} [#{d['id']}], "
                    f"{float(d['on_hand'] or 0):g} in stock. Restock that one rather than add a second copy."))
        drug = inv.upsert_formulary_drug(formulary_data)
    existing = bool(drug.pop("_existing", False))
    reactivated = False
    if existing and drug.get("is_active") is False:
        # it was on file but taken off the list: stock put into it would be hidden, so it comes back on the list
        db.table("royan_drug_formulary").update({"is_active": True}).eq("id", drug["id"]).execute()
        drug["is_active"], reactivated = True, True
        invalidate_cache_tags(*inv._CACHE_TAGS)
    if payload.batch_number and payload.quantity_received and existing:
        _repeat_check(drug["id"], payload.quantity_received, payload.repeat_ok)

    batch = None
    if payload.batch_number and payload.quantity_received:
        batch = inv.upsert_batch(
            formulary_id=drug["id"], batch_number=payload.batch_number, quantity_received=payload.quantity_received,
            unit_cost=payload.unit_cost, supplier=payload.supplier, location=payload.location,
            expiry_date=payload.expiry_date, manufacture_date=payload.manufacture_date,
            notes=payload.notes, created_by=user.get("sub") or "system", is_free=payload.free,
        )

    audit_event("drug_catalog_added", {"drug": drug.get("generic_name"), "existing": existing, "reactivated": reactivated},
                actor_id=user.get("sub"), subject_type="drug_formulary", subject_id=str(drug.get("id") or ""))
    if batch and payload.quantity_received:
        audit_event("inventory_batch_received", {"formulary_id": drug["id"], "batch_number": payload.batch_number,
                                                 "quantity": payload.quantity_received, "expiry_date": payload.expiry_date},
                    actor_id=user.get("sub"), subject_type="inventory_batch", subject_id=str(batch.get("id") or ""))
    if batch and payload.quantity_received:
        posted = _books_receipt(drug["id"], batch, batch.get("batch_number") or payload.batch_number, payload.quantity_received,
                                payload.unit_cost, payload.supplier, payload.expiry_date, user, free=payload.free)
        invoice = _invoice_record(checked, payload, batch, payload.brand_name or payload.generic_name, posted, user)
    else:
        invoice = None
    return {"ok": True, "drug": drug, "existing": existing, "reactivated": reactivated, "batch": batch, "invoice": invoice,
            "price": _price_with_delivery(drug["id"], payload, user)}


class DrugDetailsUpdate(BaseModel):
    """What the pharmacist may correct on a drug (client, 11 Dec 2026: "as easily modifiable as possible in the right
    places"): the names, strength, form, the unit it is sold in, and whether it needs a prescription / is controlled."""
    generic_name: Optional[str] = Field(None, max_length=200)
    brand_name: Optional[str] = Field(None, max_length=200)
    strength: Optional[str] = Field(None, max_length=80)
    form: Optional[str] = None
    unit: Optional[str] = Field(None, max_length=40)
    requires_prescription: Optional[bool] = None

    @field_validator("form")
    @classmethod
    def _form(cls, v):
        return inv.drug_form(v)
    is_controlled: Optional[bool] = None
    charge_to_patient: Optional[bool] = None    # false: the ward's own use (Dettol, plaster...), never on a patient's bill
    # brands by payer: who the product is for (all / private / hmo), the named HMOs it is kept for, its generic group
    sold_to: Optional[str] = None
    hmo_ids: Optional[list] = None
    generic_group: Optional[str] = Field(None, max_length=120)
    category: Optional[str] = None               # drug | consumable | ...: which list it is kept in
    reorder_level: Optional[float] = Field(None, ge=0)
    is_active: Optional[bool] = None             # false: taken off the list (its history stays)
    reason: Optional[str] = Field(None, max_length=300)


DRUG_FORMS = ("tablet", "capsule", "syrup", "injection", "cream", "ointment", "drops", "inhaler", "patch", "suppository", "other")


@router.patch("/inventory/drugs/{formulary_id}", dependencies=[Depends(require_role("pharmacist!", "admin"))])
def update_drug_details(formulary_id: int, payload: DrugDetailsUpdate, user=Depends(verify_jwt)):
    cur = db.table(TABLE_DRUG_FORMULARY).select("*").eq("id", formulary_id).limit(1).execute().data
    if not cur:
        raise HTTPException(status_code=404, detail="Drug not found")
    upd = {k: (v.strip() if isinstance(v, str) else v) for k, v in payload.model_dump(exclude={"reason", "hmo_ids"}).items() if v is not None}
    if "generic_group" in upd:
        upd["generic_group"] = upd["generic_group"].upper() or None
    if "sold_to" in upd and upd["sold_to"] not in ("all", "private", "hmo"):
        raise HTTPException(status_code=422, detail="Who it is for must be all, private or hmo")
    if "form" in upd and upd["form"] not in DRUG_FORMS:
        raise HTTPException(status_code=422, detail=f"Form must be one of: {', '.join(DRUG_FORMS)}")
    if "category" in upd and upd["category"] not in INVENTORY_CATEGORY_ALLOWED:
        raise HTTPException(status_code=422, detail=f"category must be one of {sorted(INVENTORY_CATEGORY_ALLOWED)}")
    if upd.get("is_active") is False and cur[0].get("is_active") is not False:
        left = db.table(TABLE_INVENTORY_BATCHES).select("quantity_on_hand").eq("formulary_id", formulary_id).gt("quantity_on_hand", 0).execute().data
        if left:
            raise HTTPException(status_code=409, detail=f"{sum(float(b['quantity_on_hand']) for b in left):g} are still on the shelf. "
                                "Adjust the stock to zero first, so the books are right, then remove the item.")
    if upd.get("generic_name") == "" and not (upd.get("brand_name") or cur[0].get("brand_name")):
        raise HTTPException(status_code=422, detail="The drug needs a name")
    hmo_changed = False
    if payload.hmo_ids is not None:
        from src.services import payer_brands
        from src.fin.db import tx as _tx
        with _tx() as _c:
            before_hmos = sorted(str(h["hmo_id"]) for h in payer_brands._rule(_c, formulary_id)["hmos"])
        after_hmos = sorted(dict.fromkeys(str(x) for x in payload.hmo_ids if str(x).strip()))
        if before_hmos != after_hmos:
            payer_brands.set_rule(formulary_id, None, after_hmos, user)
            hmo_changed = True
            audit_event("drug_hmo_brands_set", {"before": before_hmos, "after": after_hmos, "reason": payload.reason},
                        actor_id=user.get("sub"), subject_type="drug_formulary", subject_id=str(formulary_id))
    upd = {k: v for k, v in upd.items() if v != cur[0].get(k)}
    if not upd:
        return {"ok": True, "drug": cur[0], "changed": ({"hmo_ids": payload.hmo_ids} if hmo_changed else {})}
    out = db.table(TABLE_DRUG_FORMULARY).update(upd).eq("id", formulary_id).execute().data
    invalidate_cache_tags("pharmacy", "inventory")
    audit_event("drug_details_updated", {"before": {k: cur[0].get(k) for k in upd}, "after": upd, "reason": payload.reason},
                actor_id=user.get("sub"), subject_type="drug_formulary", subject_id=str(formulary_id))
    if hmo_changed:
        upd["hmo_ids"] = payload.hmo_ids
    return {"ok": True, "drug": (out or cur)[0], "changed": upd}


@router.get("/inventory/brand-lists")
def brand_lists(hmo_id: Optional[int] = None, user=Depends(verify_jwt)):
    """What is kept for private patients, for HMO patients and for each named HMO (pharmacy meeting, Dec 2026)."""
    from src.services import payer_brands
    return payer_brands.lists(hmo_id)


@router.post("/inventory/drugs/{formulary_id}/receive", status_code=201, dependencies=[Depends(require_role("pharmacist", "admin"))])
def receive_batch(formulary_id: int, payload: ReceiveBatchRequest, user=Depends(verify_jwt)):
    exists = db.table("royan_drug_formulary").select("id,generic_name,brand_name,is_active").eq("id", formulary_id).execute()
    if not exists.data:
        raise HTTPException(status_code=404, detail=f"Drug {formulary_id} not found")
    _repeat_check(formulary_id, payload.quantity_received, payload.repeat_ok)
    if exists.data[0].get("is_active") is False:
        # stock received into a drug taken off the list would be hidden from everyone: it goes back on the list
        db.table("royan_drug_formulary").update({"is_active": True}).eq("id", formulary_id).execute()
        invalidate_cache_tags(*inv._CACHE_TAGS)
    if payload.supplier_id and not payload.supplier:
        sup = db.table("suppliers").select("name").eq("id", payload.supplier_id).limit(1).execute().data
        payload.supplier = sup[0]["name"] if sup else None
    if payload.free:
        payload.unit_cost, payload.supplier_invoice_number = 0, None
    checked = _invoice_check(payload, user)

    try:
        batch = inv.upsert_batch(
            formulary_id=formulary_id, batch_number=payload.batch_number, quantity_received=payload.quantity_received,
            unit_cost=payload.unit_cost, supplier=payload.supplier, location=payload.location,
            expiry_date=payload.expiry_date, manufacture_date=payload.manufacture_date,
            notes=payload.notes, created_by=user.get("sub") or "system", is_free=payload.free,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    audit_event(
        "inventory_batch_received",
        {"formulary_id": formulary_id, "batch_number": payload.batch_number, "quantity": payload.quantity_received,
         "expiry_date": payload.expiry_date},
        actor_id=user.get("sub"), subject_type="inventory_batch", subject_id=str(batch.get("id") or ""),
    )
    posted = _books_receipt(formulary_id, batch, batch.get("batch_number") or payload.batch_number, payload.quantity_received,
                            payload.unit_cost, payload.supplier, payload.expiry_date, user, free=payload.free)
    d = exists.data[0]
    invoice = _invoice_record(checked, payload, batch, d.get("brand_name") or d.get("generic_name") or f"drug {formulary_id}", posted, user)
    return {"ok": True, "batch": batch, "invoice": invoice, "price": _price_with_delivery(formulary_id, payload, user)}


@router.post("/inventory/batches/{batch_id}/adjust", dependencies=[Depends(require_role("pharmacist", "admin"))])
def adjust_inventory_batch(batch_id: int, payload: BatchAdjustRequest, user=Depends(verify_jwt)):
    try:
        result = inv.adjust_batch(batch_id, payload.adjustment, payload.reason)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    audit_event(
        "inventory_batch_adjusted",
        {"batch_id": batch_id, "adjustment": payload.adjustment, "reason": payload.reason},
        actor_id=user.get("sub"), subject_type="inventory_batch", subject_id=str(batch_id),
    )
    moved = float(result.get("new_qty") or 0) - float(result.get("previous_qty") or 0)
    if moved:
        _books_adjustment(batch_id, moved, None, payload.reason, user)
    return {"ok": True, **result}


class BatchEdit(BaseModel):
    """Only what is sent is changed; an empty date clears it."""
    batch_number: Optional[str] = Field(None, max_length=80)
    expiry_date: Optional[dt.date] = None
    manufacture_date: Optional[dt.date] = None
    location: Optional[str] = Field(None, max_length=120)


@router.patch("/inventory/batches/{batch_id}", dependencies=[Depends(require_role("pharmacist", "admin"))])
def edit_inventory_batch(batch_id: int, payload: BatchEdit, user=Depends(verify_jwt)):
    changes = payload.model_dump(exclude_unset=True)
    for k in ("batch_number", "location"):
        if k in changes:
            changes[k] = (changes[k] or "").strip() or None
    try:
        out = inv.edit_batch(batch_id, changes)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    if out["after"]:
        said = {w: {k: str(v) if v is not None else None for k, v in out[w].items()} for w in ("before", "after")}
        audit_event("inventory_batch_edited", {"batch_id": batch_id, **said},
                    actor_id=user.get("sub"), subject_type="inventory_batch", subject_id=str(batch_id))
    return {"ok": True, "changed": list(out["after"])}


class ArchiveFreeRequest(BaseModel):
    reason: str = Field(..., min_length=3)


@router.get("/inventory/free-stock")
def free_stock(user=Depends(verify_jwt)):
    """Free stock still on the shelf (pharmacy meeting, Dec 2026), oldest first, with what it would sell for. The
    pharmacy archives what is left at its cut-off (1 January), or when it expires."""
    from src.fin.db import plain, q, tx
    with tx() as conn:
        rows = q(conn, """
            SELECT b.id, b.formulary_id, COALESCE(f.generic_name, f.brand_name) AS drug, f.strength, b.batch_number,
                   b.quantity_received, b.quantity_on_hand, b.received_at, b.expiry_date, b.supplier,
                   (b.expiry_date IS NOT NULL AND b.expiry_date <= current_date + 30) AS expiring,
                   (SELECT COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) FROM royan_pharmacy_item_rates r
                     WHERE r.formulary_id=b.formulary_id AND r.is_active ORDER BY r.created_at DESC LIMIT 1) AS selling_price
            FROM royan_inventory_batches b JOIN royan_drug_formulary f ON f.id=b.formulary_id
            WHERE b.is_free AND b.quantity_on_hand > 0
            ORDER BY b.received_at NULLS FIRST, b.id""")
        archived = q(conn, """SELECT b.id, COALESCE(f.generic_name, f.brand_name) AS drug, b.batch_number, b.archived_qty,
                                     b.archived_at, b.archived_by, b.archive_reason
                              FROM royan_inventory_batches b JOIN royan_drug_formulary f ON f.id=b.formulary_id
                              WHERE b.is_free AND b.archived_at IS NOT NULL ORDER BY b.archived_at DESC LIMIT 50""")
        return plain({"batches": rows, "archived": archived,
                      "year_end": dt.date.today().month == 12 or (dt.date.today().month == 1 and dt.date.today().day <= 15)})


@router.post("/inventory/batches/{batch_id}/archive", dependencies=[Depends(require_role("pharmacist", "admin"))])
def archive_free_batch(batch_id: int, payload: ArchiveFreeRequest, user=Depends(verify_jwt)):
    """Archive what is left of a FREE batch: it leaves the shelf (and the books, at the nil cost it came in at), with
    who, when, how many and why kept on the batch. Stock the hospital paid for cannot be archived here - it goes out
    through an adjustment Finance approves."""
    from src.fin import hospital
    out = _fin_call(lambda c, x: hospital.archive_free_batch(c, x, batch_id, payload.reason, user.get("email") or user.get("sub")), user)
    invalidate_cache_tags(*inv._CACHE_TAGS)
    audit_event("inventory_free_batch_archived", {"batch_id": batch_id, "quantity": out.get("quantity"), "reason": payload.reason},
                actor_id=user.get("sub"), subject_type="inventory_batch", subject_id=str(batch_id))
    return out


# ---------------------------------------------------------------------------
# Workspace summary / trends
# ---------------------------------------------------------------------------

@router.get("/inventory/summary")
def inventory_summary(user=Depends(verify_jwt)):
    return inv.get_workspace_summary()


@router.get("/inventory/trends/most-prescribed")
def trends_most_prescribed(
    window_days: int = Query(30, ge=1, le=365),
    limit: int = Query(10, ge=1, le=50),
    user=Depends(verify_jwt),
):
    rows = inv.most_prescribed(window_days=window_days, limit=limit)
    return {"drugs": rows, "count": len(rows), "window_days": window_days}


@router.get("/inventory/trends/most-dispensed")
def trends_most_dispensed(
    window_days: int = Query(90, ge=1, le=730),
    limit: int = Query(10, ge=1, le=50),
    user=Depends(verify_jwt),
):
    rows = inv.most_dispensed(window_days=window_days, limit=limit)
    return {"drugs": rows, "count": len(rows), "window_days": window_days}


@router.get("/inventory/trends/recently-dispensed")
def trends_recently_dispensed(limit: int = Query(20, ge=1, le=100), user=Depends(verify_jwt)):
    rows = inv.recently_dispensed(limit=limit)
    return {"events": rows, "count": len(rows)}


# ---------------------------------------------------------------------------
# Replenishment requests (moved from pharmacy_dispensing.py — real columns
# instead of the old notes-folding workaround)
# ---------------------------------------------------------------------------

@router.post("/replenishment-request", status_code=201, dependencies=[Depends(require_role("nurse", "doctor", "pharmacist", "admin", "ops"))])
def create_replenishment_request(payload: ReplenishmentRequestCreate, user=Depends(verify_jwt)):
    if payload.urgency and payload.urgency not in URGENCY_ALLOWED:
        raise HTTPException(status_code=422, detail=f"urgency must be one of {sorted(URGENCY_ALLOWED)}")
    if not payload.formulary_id and not payload.drug_name:
        raise HTTPException(status_code=422, detail="formulary_id or drug_name is required")

    drug_name = payload.drug_name
    risk_tier_at_request = None
    requested_qty = payload.requested_qty

    if payload.formulary_id:
        detail = inv.get_drug_detail(payload.formulary_id)
        if detail:
            drug_name = drug_name or detail["formulary"].get("generic_name")
            risk_tier_at_request = detail["risk"]["tier"]
            if requested_qty is None:
                requested_qty = detail["risk"]["recommended_reorder_qty"] or 0

    if requested_qty is None:
        raise HTTPException(status_code=422, detail="requested_qty could not be computed automatically — supply it explicitly")

    data = {
        "sku": (drug_name or "").strip() or f"formulary:{payload.formulary_id}",
        "formulary_id": payload.formulary_id,
        "requested_qty": requested_qty,
        "status": "recommended",
        "created_by": user.get("sub") or "system",
        "ward": payload.ward,
        "urgency": payload.urgency,
        "unit": payload.unit,
        "risk_tier_at_request": risk_tier_at_request,
        "notes": payload.notes,
    }
    try:
        result = db.table(TABLE_REPLENISHMENT_REQUESTS).insert(data).execute()
    except Exception as exc:
        logger.error("Replenishment request failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to submit replenishment request")
    req = (result.data or [data])[0]
    audit_event("replenishment_requested", {"sku": data["sku"], "qty": requested_qty}, actor_id=user.get("sub"), subject_type="replenishment_request", subject_id=str(req.get("id") or ""))
    return {"ok": True, "request": req}


@router.get("/replenishment-requests")
def list_replenishment_requests(
    sku: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_REPLENISHMENT_REQUESTS).select("*").order("created_at", desc=True).limit(limit)
    if sku:
        query = query.ilike("sku", f"%{sku.strip()}%")
    if status:
        if status not in REPLENISHMENT_STATUS_ALLOWED:
            raise HTTPException(status_code=422, detail=f"status must be one of {REPLENISHMENT_STATUS_ALLOWED}")
        query = query.eq("status", status)
    result = query.execute()
    return {"requests": result.data or [], "count": len(result.data or [])}


@router.patch("/replenishment-requests/{req_id}/status", dependencies=[Depends(require_role("pharmacist", "admin", "ops"))])
def update_replenishment_status(req_id: int, status: str = Query(...), user=Depends(verify_jwt)):
    if status not in REPLENISHMENT_STATUS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"status must be one of {REPLENISHMENT_STATUS_ALLOWED}")
    if status == "received":
        # reportGUide.md s6: an order is received by the stock arriving, never ticked by hand
        raise HTTPException(status_code=409, detail="An order is received automatically when its stock is received "
                                                    "(Pharmacy > Inventory > Receive stock, or a supplier delivery in Roy Books)")
    r = db.table(TABLE_REPLENISHMENT_REQUESTS).select("id").eq("id", req_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Request {req_id} not found")

    updates: dict = {"status": status}
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    if status == "approved":
        updates["approved_by"] = user.get("sub") or "system"
        updates["approved_at"] = now_iso
    if status == "received":
        updates["fulfilled_at"] = now_iso

    db.table(TABLE_REPLENISHMENT_REQUESTS).update(updates).eq("id", req_id).execute()
    audit_event("replenishment_status_updated", {"status": status}, actor_id=user.get("sub"), subject_type="replenishment_request", subject_id=str(req_id))
    return {"ok": True, "req_id": req_id, "status": status}


# -- Expired stock ------------------------------------------------------------
#
# "We need to give the pharmacy the ability to remove any expired inventory."
#
# WHICH TABLE
# -----------
# pharmacy_dispensing.py already has /inventory/expired, but it reads
# royan_drug_inventory, which holds 0 rows. The stock the hospital actually has
# is in royan_inventory_batches: 17,281 batches, 536 of them carrying quantity
# on hand. These endpoints use that.
#
# WHY DISPOSAL IS NOT A DELETE
# ----------------------------
# Destroying expired drugs is a regulated act -- NAFDAC expects a record of what
# was destroyed, how much, and who authorised it. So the batch row stays, its
# quantity goes to zero, and the quantity and value destroyed are written into
# the audit trail. A delete would erase the evidence that the disposal happened.

class DisposeBatchRequest(BaseModel):
    reason: Optional[str] = Field(None, max_length=500)
    # Partial disposal is real: a batch can be part-damaged rather than wholly
    # expired. Omitted means dispose of everything on hand.
    quantity: Optional[float] = Field(None, gt=0)

    model_config = {"extra": "ignore"}


@router.get("/inventory/expiring-soon")
def list_expiring_batches(user=Depends(verify_jwt)):
    """What the Expiring Soon card counts, batch by batch."""
    return inv.expiring_soon()


@router.get("/inventory/expired")
def list_expired_batches(
    include_empty: bool = Query(False),
    limit: int = Query(200, ge=1, le=1000),
    user=Depends(verify_jwt),
):
    """Batches past their expiry date.

    Defaults to those still holding stock, because those are the ones that can
    be dispensed by mistake. Empty expired batches are historical records, not a
    hazard, and there are ~15,000 of them -- showing those by default would bury
    the handful that matter.
    """
    today = dt.date.today().isoformat()
    try:
        q = (
            db.table(TABLE_INVENTORY_BATCHES)
            .select("id,formulary_id,batch_number,quantity_on_hand,unit_cost,"
                    "expiry_date,supplier,location,received_at")
            .lt("expiry_date", today)
        )
        if not include_empty:
            q = q.gt("quantity_on_hand", 0)
        rows = q.order("expiry_date", desc=False).limit(limit).execute().data or []
    except Exception as exc:
        logger.warning("Expired batch listing failed: %s: %s", type(exc).__name__, exc)
        return {"batches": [], "count": 0, "total_value": 0, "with_stock": 0}

    names = {}
    ids = list({r["formulary_id"] for r in rows if r.get("formulary_id")})
    if ids:
        try:
            for f in db.table("royan_drug_formulary").select("id,generic_name,brand_name").in_("id", ids).execute().data or []:
                names[f["id"]] = f.get("generic_name") or f.get("brand_name")
        except Exception:
            pass

    total_value = 0.0
    for r in rows:
        r["drug_name"] = names.get(r.get("formulary_id"))
        qty = float(r.get("quantity_on_hand") or 0)
        r["value_at_risk"] = round(qty * float(r.get("unit_cost") or 0), 2)
        total_value += r["value_at_risk"]

    return {
        "batches": rows,
        "count": len(rows),
        "with_stock": sum(1 for r in rows if float(r.get("quantity_on_hand") or 0) > 0),
        "total_value": round(total_value, 2),
    }


@router.post("/inventory/batches/{batch_id}/dispose",
             dependencies=[Depends(require_role("pharmacist", "admin"))])
def dispose_batch(batch_id: int, payload: DisposeBatchRequest, user=Depends(verify_jwt)):
    """Write off expired or damaged stock, leaving a record of what went."""
    found = (
        db.table(TABLE_INVENTORY_BATCHES)
        .select("id,formulary_id,batch_number,quantity_on_hand,unit_cost,expiry_date")
        .eq("id", batch_id).limit(1).execute().data
    )
    if not found:
        raise HTTPException(status_code=404, detail=f"Batch {batch_id} not found")
    batch = found[0]

    on_hand = float(batch.get("quantity_on_hand") or 0)
    if on_hand <= 0:
        raise HTTPException(status_code=409, detail="That batch already holds no stock.")

    qty = float(payload.quantity) if payload.quantity is not None else on_hand
    if qty > on_hand:
        raise HTTPException(
            status_code=422,
            detail=f"Cannot dispose of {qty:g} — the batch holds {on_hand:g}.",
        )

    remaining = on_hand - qty
    value = round(qty * float(batch.get("unit_cost") or 0), 2)

    try:
        db.table(TABLE_INVENTORY_BATCHES).update(
            {"quantity_on_hand": remaining, "updated_at": "now()"}
        ).eq("id", batch_id).execute()
    except Exception as exc:
        logger.error("Batch disposal failed: %s: %s", type(exc).__name__, exc)
        raise HTTPException(status_code=500, detail="Could not record the disposal")

    # The regulatory record. Quantity and value are captured at disposal time
    # because unit_cost can be corrected later and this must not move with it.
    audit_event(
        "pharmacy_stock_disposed",
        {
            "batch_id": batch_id,
            "batch_number": batch.get("batch_number"),
            "formulary_id": batch.get("formulary_id"),
            "expiry_date": batch.get("expiry_date"),
            "quantity_disposed": qty,
            "quantity_remaining": remaining,
            "value_disposed": value,
            "reason": (payload.reason or "").strip() or "expired",
        },
        actor_id=user.get("sub"),
        subject_type="inventory_batch",
        subject_id=str(batch_id),
    )
    invalidate_cache_tags("inventory", "pharmacy", "hospital")
    reason = (payload.reason or "").strip() or "expired"
    _books_adjustment(batch_id, -qty, 
                      "EXPIRY" if "expir" in reason.lower() else "OTHER" if reason.startswith(("Given away", "Returned to supplier")) else "DAMAGE",
                      reason, user)

    return {
        "ok": True,
        "batch_id": batch_id,
        "disposed": qty,
        "remaining": remaining,
        "value_disposed": value,
    }


@router.get("/inventory/report")
def inventory_report(user=Depends(verify_jwt)):
    """Stock valuation, expiry exposure and dead stock.

    "we need to create an inventory report and add whatever metrics that we
    think we can also add to make our inventory a lot better."

    WHY THIS REPORTS POSITION, NOT MOVEMENT
    ---------------------------------------
    A movement report would be almost empty: only 2 dispensing events fall in
    the last 90 days because the 618,452 migrated records predate go-live. What
    the pharmacy can act on today is the 50.7m sitting on the shelf -- what it
    is worth, what is about to expire, and what has never moved.

    DEAD STOCK IS THE METRIC WORTH ADDING
    -------------------------------------
    Stock that is held but never dispensed is money on a shelf, and nothing in
    the app surfaced it. Judged by whether the drug has EVER been dispensed
    rather than by a recent window, because a recent window would call almost
    everything dead given the migration cut-off.
    """
    today = dt.date.today()
    horizon_30 = (today + dt.timedelta(days=30)).isoformat()
    horizon_90 = (today + dt.timedelta(days=90)).isoformat()

    try:
        batches = (
            db.table(TABLE_INVENTORY_BATCHES)
            .select("id,formulary_id,batch_number,quantity_on_hand,unit_cost,expiry_date")
            .gt("quantity_on_hand", 0).limit(5000).execute().data or []
        )
    except Exception as exc:
        logger.error("Inventory report failed: %s: %s", type(exc).__name__, exc)
        raise HTTPException(status_code=500, detail="Could not build the inventory report")

    names = {}
    ids = list({b["formulary_id"] for b in batches if b.get("formulary_id")})
    if ids:
        try:
            for f in db.table("royan_drug_formulary").select("id,generic_name,brand_name,category").in_("id", ids).execute().data or []:
                names[f["id"]] = f
        except Exception:
            pass

    # Which drugs have ever moved.
    #
    # DISTINCT in SQL, not by pulling rows: there are 614,133 dispensing records
    # carrying a formulary_id, so any row limit silently marks the drugs beyond
    # it as never-dispensed. A first attempt capped at 50,000 and reported all
    # 536 in-stock drugs as dead stock worth 50.7m -- confidently, and wrongly.
    dispensed_ever = set()
    dead_stock_known = True
    conn = db.pool.getconn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT DISTINCT formulary_id FROM public.%s WHERE formulary_id IS NOT NULL"
                % TABLE_DISPENSING
            )
            dispensed_ever = {r[0] for r in cur.fetchall()}
    except Exception as exc:
        # Reported rather than silently producing a wrong dead-stock figure.
        dead_stock_known = False
        logger.warning("Dead-stock lookup failed: %s: %s", type(exc).__name__, exc)
    finally:
        db.pool.putconn(conn)

    by_drug, expiry = {}, {"expired": 0.0, "within_30": 0.0, "within_90": 0.0, "beyond_90": 0.0, "no_date": 0.0}
    total_value = 0.0

    for b in batches:
        qty = float(b.get("quantity_on_hand") or 0)
        value = qty * float(b.get("unit_cost") or 0)
        total_value += value

        exp = b.get("expiry_date")
        if not exp:
            expiry["no_date"] += value
        elif str(exp) < today.isoformat():
            expiry["expired"] += value
        elif str(exp) < horizon_30:
            expiry["within_30"] += value
        elif str(exp) < horizon_90:
            expiry["within_90"] += value
        else:
            expiry["beyond_90"] += value

        fid = b.get("formulary_id")
        meta = names.get(fid) or {}
        entry = by_drug.setdefault(fid, {
            "formulary_id": fid,
            "drug_name": meta.get("generic_name") or meta.get("brand_name") or f"Drug {fid}",
            "category": meta.get("category"),
            "batches": 0, "quantity": 0.0, "value": 0.0,
            "ever_dispensed": fid in dispensed_ever,
            "earliest_expiry": None,
        })
        entry["batches"] += 1
        entry["quantity"] += qty
        entry["value"] += value
        if exp and (entry["earliest_expiry"] is None or str(exp) < str(entry["earliest_expiry"])):
            entry["earliest_expiry"] = exp

    drugs = sorted(by_drug.values(), key=lambda d: d["value"], reverse=True)
    dead = [d for d in drugs if not d["ever_dispensed"]]

    return {
        "as_at": today.isoformat(),
        "totals": {
            "stock_value": round(total_value, 2),
            "batches": len(batches),
            "drugs": len(drugs),
        },
        "expiry_exposure": {k: round(v, 2) for k, v in expiry.items()},
        # Every in-stock batch currently lacks an expiry date, so the exposure
        # bands are all zero. Said plainly, because "no stock expiring" and "we
        # do not know when this stock expires" are very different facts.
        "batches_without_expiry": sum(1 for b in batches if not b.get("expiry_date")),
        "dead_stock": {
            # None rather than a misleading number if the lookup failed.
            "known": dead_stock_known,
            "count": len(dead) if dead_stock_known else None,
            "value": round(sum(d["value"] for d in dead), 2) if dead_stock_known else None,
            "drugs": dead[:50] if dead_stock_known else [],
        },
        "top_by_value": drugs[:50],
        # every batch on the shelf, for the download (the tables above show the first 50)
        "lines": sorted(({
            "drug_name": by_drug[b.get("formulary_id")]["drug_name"], "category": by_drug[b.get("formulary_id")]["category"],
            "batch_number": b.get("batch_number"), "expiry_date": b.get("expiry_date"),
            "quantity": float(b.get("quantity_on_hand") or 0), "unit_cost": float(b.get("unit_cost") or 0),
            "value": round(float(b.get("quantity_on_hand") or 0) * float(b.get("unit_cost") or 0), 2),
            "ever_dispensed": ("Yes" if by_drug[b.get("formulary_id")]["ever_dispensed"] else "No") if dead_stock_known else "",
        } for b in batches), key=lambda r: str(r["drug_name"])),
    }


@router.get("/inventory/restock-suggestion/{formulary_id}")
def restock_suggestion(formulary_id: int, user=Depends(verify_jwt)):
    """Everything needed to receive a new batch, prefilled from the last one.

    "if they say, oh, it's amoxiclav, you can just type a-m-o and the rest comes
    in. You automate the input for the expiring date and all those other
    information to come with the restock."

    Sourced from the most recent batch of this drug — including expired ones,
    which is the one place expired records are genuinely useful: last time this
    drug came in, it cost this much, from this supplier, and sat here. That is a
    sensible starting point for the next delivery even if the batch itself is
    long gone.

    Everything returned is a SUGGESTION. The expiry in particular is shifted
    forward by the observed shelf life rather than copied, because copying a
    past date would silently receive stock that is already expired.
    """
    # The column is `form`, not `formulation`. Asking for a column that does not
    # exist makes the query fail, the wrapper return empty, and this raise a
    # "not found" for a drug that exists — so the error named the wrong problem.
    formulary = db.table("royan_drug_formulary").select(
        "id,generic_name,brand_name,category,strength,form,unit,reorder_level"
    ).eq("id", formulary_id).limit(1).execute().data
    if not formulary:
        raise HTTPException(status_code=404, detail=f"Drug {formulary_id} not found")
    drug = formulary[0]

    last = (
        db.table(TABLE_INVENTORY_BATCHES)
        .select("batch_number,unit_cost,supplier,location,expiry_date,received_at,quantity_received")
        .eq("formulary_id", formulary_id)
        .order("received_at", desc=True).limit(1).execute().data
    )
    prev = last[0] if last else {}

    # Shelf life observed on the last delivery, used to propose the next expiry
    # instead of repeating a date that has already passed.
    suggested_expiry = None
    shelf_life_days = None
    if prev.get("received_at") and prev.get("expiry_date"):
        try:
            r = dt.date.fromisoformat(str(prev["received_at"])[:10])
            e = dt.date.fromisoformat(str(prev["expiry_date"])[:10])
            shelf_life_days = (e - r).days
            if shelf_life_days > 0:
                suggested_expiry = (dt.date.today() + dt.timedelta(days=shelf_life_days)).isoformat()
        except (ValueError, TypeError):
            pass

    on_hand = 0.0
    try:
        for b in inv.list_live_batches(formulary_id):
            on_hand += float(b.get("quantity_on_hand") or 0)
    except Exception:
        pass

    return {
        "drug": drug,
        "current_stock": on_hand,
        "suggested": {
            # Deliberately NOT the previous batch number: two deliveries sharing
            # one batch number makes them impossible to tell apart on a recall.
            "batch_number": None,
            "unit_cost": prev.get("unit_cost"),
            "supplier": prev.get("supplier"),
            "location": prev.get("location"),
            "expiry_date": suggested_expiry,
            "quantity": prev.get("quantity_received"),
        },
        "based_on": {
            "last_received_at": prev.get("received_at"),
            "last_batch_number": prev.get("batch_number"),
            "last_expiry_date": prev.get("expiry_date"),
            "observed_shelf_life_days": shelf_life_days,
        } if prev else None,
    }
