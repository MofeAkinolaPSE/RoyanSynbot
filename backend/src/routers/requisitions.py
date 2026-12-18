"""Ward requisitions, consumables in use, and stock against what is owed (pharmacy meeting, Dec 2026).

Requisitions: a nurse asks the pharmacy for what the ward needs in the app instead of on paper. The pharmacy is
notified, issues it from its shelf (oldest batch first) and records who collected it; the nurse is told it is ready.
  - an item for a named patient, of a product charged to patients, is given to that patient (a dispensing record:
    stock, cost of drugs, their medication history) and billed on their visit (stage_billing.unbilled_order_items);
  - a drug for a named patient is not a requisition: it goes on that patient's prescriptions, so the pharmacy gives it
    from its prescriptions queue, the doctor sees it, and the stay's bill follows (client, 14 Dec 2026);
  - anything else is for the ward's own use: the whole container is "opened / in use" in that department at what it
    cost (royan_consumables_in_use) - nobody is charged, the books take it to consumables used (CONSUMABLE_ISSUE).
The pharmacy can also open a container for a department directly (Dettol for theatre...) without a requisition.

Stock vs owed: what the hospital holds (pharmacy and department stores, at cost) against what it owes its suppliers.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.cache import invalidate_cache_tags
from src.db import audit_event
from src.fin.db import ex, q, q1, tx
from src.middleware import require_role, verify_jwt
from src.services import pharmacy_inventory_service as inv

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/pharmacy", tags=["Pharmacy Requisitions"])

REQUESTERS = ("nurse", "doctor", "pharmacist", "admin", "ops")
ISSUERS = ("pharmacist", "admin")


class RequisitionLine(BaseModel):
    formulary_id: Optional[int] = None
    item_name: Optional[str] = Field(None, max_length=200)
    quantity: float = Field(..., gt=0)
    patient_id: Optional[int] = None     # for a named patient: charged on their visit when the product is charged to patients
    dose: Optional[str] = Field(None, max_length=120)        # a drug for a patient: how it is to be given, if known
    note: Optional[str] = Field(None, max_length=300)


class RequisitionCreate(BaseModel):
    department: str = Field("WARD", max_length=40)
    ward_name: Optional[str] = Field(None, max_length=120)
    urgency: str = Field("routine", pattern="^(routine|urgent|stat)$")
    notes: Optional[str] = Field(None, max_length=1000)
    ordered_by: Optional[str] = Field(None, max_length=120)  # a drug for a patient: the doctor who asked for it
    lines: List[RequisitionLine] = Field(..., min_length=1, max_length=60)


class IssueLine(BaseModel):
    line_id: int
    quantity: float = Field(..., ge=0)


class RequisitionIssue(BaseModel):
    collected_by: str = Field(..., min_length=2, max_length=120)
    lines: Optional[List[IssueLine]] = None     # omitted: everything as asked


class CancelRequest(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


class OpenContainer(BaseModel):
    formulary_id: int
    department: str = Field(..., max_length=40)
    ward_name: Optional[str] = Field(None, max_length=120)
    quantity: float = Field(1, gt=0)
    collected_by: Optional[str] = Field(None, max_length=120)
    notes: Optional[str] = Field(None, max_length=300)


def _name(user: dict) -> str:
    """The person's name as the hospital knows them (their staff record), not the e-mail they sign in with."""
    try:
        with tx() as conn:
            r = q1(conn, """SELECT full_name FROM royan_staff WHERE NULLIF(btrim(full_name), '') IS NOT NULL
                              AND (user_id::text = %s OR lower(email) = lower(%s)) ORDER BY (user_id::text = %s) DESC NULLS LAST LIMIT 1""",
                   (str(user.get("sub") or ""), str(user.get("email") or ""), str(user.get("sub") or "")))
        if r:
            return r["full_name"].strip()
    except Exception as exc:
        logger.warning("Staff name lookup failed: %s", exc)
    return user.get("name") or user.get("email") or user.get("sub") or "staff"


def _notify(conn, user_ids, kind: str, title: str, body: Optional[str], link_id: str, actor: Optional[str],
            link_type: str = "requisition") -> None:
    # in its own savepoint: a notification that cannot be written never undoes the requisition
    try:
        from src.services.staff_workspace import notify
        ex(conn, "SAVEPOINT req_notify")
        notify(conn, user_ids, kind, "action", title, body, link_type=link_type, link_id=link_id, actor=actor)
        ex(conn, "RELEASE SAVEPOINT req_notify")
    except Exception as exc:
        ex(conn, "ROLLBACK TO SAVEPOINT req_notify")
        logger.warning("Requisition notification failed: %s", exc)


def _pharmacy_staff(conn) -> list:
    return [r["id"] for r in q(conn, """SELECT id::text AS id FROM royan_users WHERE is_active
                                       AND roles && ARRAY['pharmacist','pharm_tech']::text[]""")]


def _open_encounter(conn, patient_id: int) -> Optional[int]:
    e = q1(conn, """SELECT id FROM royan_encounters WHERE patient_id=%s AND external_source IS NULL
                    AND COALESCE(status,'') NOT IN ('discharged','completed','cancelled','closed')
                    ORDER BY (bed_id IS NOT NULL) DESC, created_at DESC LIMIT 1""", (patient_id,))
    return int(e["id"]) if e else None


def _is_drug(f: Optional[dict]) -> bool:
    return bool(f) and bool(f["charge_to_patient"]) and (f["category"] or "drug") != "consumable"


def _drug_for_patient(conn, f: dict, ln: RequisitionLine, enc: int, payload: RequisitionCreate, who: str, user: dict) -> dict:
    """A drug the ward asks for a patient: on the patient's prescriptions. One already running is not written twice -
    the pharmacy is told more is wanted on it."""
    name = " ".join(x for x in (f["generic_name"], f["strength"]) if x)
    qty = f"{ln.quantity:g} {f['unit'] or ''}".strip()
    pt = q1(conn, "SELECT first_name || ' ' || last_name AS name FROM royan_patients WHERE id=%s", (ln.patient_id,))
    urgent = "" if payload.urgency == "routine" else "URGENT "
    running = q1(conn, """SELECT id, quantity FROM royan_prescriptions WHERE encounter_id=%s AND external_source IS NULL
                          AND status IN ('pending','partially_dispensed') AND (formulary_id=%s OR lower(drug_name)=lower(%s))
                          ORDER BY id DESC LIMIT 1""", (enc, f["id"], name))
    if running:
        rid = running["id"]
        title = f"{urgent}{pt['name']}: {qty} of {name} wanted on the ward"
    else:
        said = "; ".join(x for x in (f"Asked for on the ward by {who}", payload.ordered_by and f"ordered by {payload.ordered_by.strip()}",
                                     payload.ward_name, payload.notes and payload.notes.strip(), ln.note and ln.note.strip()) if x)
        # the product list gives "oral" for injections too: the route of an injection is the doctor's to say
        routes = [] if (f["form"] or "") == "injection" or f["unit"] in ("vial", "Vial", "Inj", "ampoule", "bag") else [x for x in (f["route"] or []) if x in ("oral", "iv", "im", "sc", "topical", "inhaled", "sublingual", "rectal", "other")]
        rid = q1(conn, """INSERT INTO royan_prescriptions (encounter_id, patient_id, drug_name, formulary_id, dosage, frequency, route, quantity,
                          unit, special_instructions, prescribed_by, status, asked_by_name)
                          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'pending',%s) RETURNING id""",
                 (enc, ln.patient_id, name, f["id"], (ln.dose or "").strip() or f["strength"] or "As charted", "as charted",
                  routes[0] if len(routes) == 1 else "other", ln.quantity, f["unit"] or "unit", said, user.get("sub") or "system", who))["id"]
        title = f"{urgent}{pt['name']}: {name} x{ln.quantity:g} asked for by the ward"
    _notify(conn, _pharmacy_staff(conn), "prescription_asked", title, f"Asked by {who}", str(rid), user.get("sub"), link_type="prescription")
    return {"prescription_id": rid, "drug_name": name, "quantity": ln.quantity, "already_running": bool(running)}


def _get(conn, rid: int) -> dict:
    r = q1(conn, "SELECT * FROM royan_requisitions WHERE id=%s", (rid,))
    if not r:
        raise HTTPException(status_code=404, detail=f"Requisition {rid} not found")
    r["lines"] = q(conn, """SELECT l.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn AS patient_mrn,
                                   (SELECT COALESCE(SUM(b.quantity_on_hand),0) FROM royan_inventory_batches b
                                     WHERE b.formulary_id = l.formulary_id AND b.quantity_on_hand > 0
                                       AND COALESCE(b.status,'AVAILABLE')='AVAILABLE'
                                       AND (b.expiry_date IS NULL OR b.expiry_date >= current_date)) AS on_hand
                            FROM royan_requisition_lines l LEFT JOIN royan_patients p ON p.id = l.patient_id
                            WHERE l.requisition_id=%s ORDER BY l.id""", (rid,))
    return r


# ── Requisitions ────────────────────────────────────────────────────────────

@router.post("/requisitions", status_code=201, dependencies=[Depends(require_role(*REQUESTERS))])
def create_requisition(payload: RequisitionCreate, user=Depends(verify_jwt)):
    dept = payload.department.strip().upper() or "WARD"
    who = _name(user)
    drugs: list = []
    with tx() as conn:
        if not q1(conn, "SELECT 1 AS x FROM royan_stores WHERE code=%s AND is_active", (dept,)):
            raise HTTPException(status_code=422, detail=f"Unknown department '{dept}'")
        items = []
        for ln in payload.lines:
            f = q1(conn, """SELECT id, generic_name, strength, unit, charge_to_patient, category, route, form FROM royan_drug_formulary
                            WHERE id=%s""", (ln.formulary_id,)) if ln.formulary_id else None
            name = (f and (f["generic_name"] or "")) or (ln.item_name or "").strip()
            if not name:
                raise HTTPException(status_code=422, detail="Each line needs an item")
            enc = _open_encounter(conn, ln.patient_id) if ln.patient_id else None
            if ln.patient_id and not enc:
                raise HTTPException(status_code=422, detail=f"{name}: the patient has no open visit to charge it to")
            if enc and _is_drug(f):
                drugs.append(_drug_for_patient(conn, f, ln, enc, payload, who, user))
            else:
                items.append((ln, f, name, enc))
        rid = None
        r = items and q1(conn, """INSERT INTO royan_requisitions (department, ward_name, urgency, notes, requested_by, requested_by_name)
                        VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
               (dept, (payload.ward_name or "").strip() or None, payload.urgency, (payload.notes or "").strip() or None,
                user.get("sub"), who))
        for ln, f, name, enc in items:
            rid = r["id"]
            charge = bool(enc and f and f["charge_to_patient"])
            ex(conn, """INSERT INTO royan_requisition_lines (requisition_id, formulary_id, item_name, quantity, unit, patient_id,
                        encounter_id, charge_patient, note) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
               (rid, f["id"] if f else None, name, ln.quantity, f["unit"] if f else None, ln.patient_id, enc, charge,
                (ln.note or "").strip() or None))
        where = (payload.ward_name or dept.title()).strip()
        if rid:
            _notify(conn, _pharmacy_staff(conn), "requisition",
                    f"{'URGENT ' if payload.urgency != 'routine' else ''}Requisition from {where}: {len(items)} item(s)",
                    f"Asked by {who}", str(rid), user.get("sub"))
        out = _get(conn, rid) if rid else {"id": None, "lines": []}
    audit_event("requisition_created", {"department": dept, "lines": len(items), "drugs": [d["prescription_id"] for d in drugs]},
                actor_id=user.get("sub"), subject_type="requisition", subject_id=str(rid or ""))
    invalidate_cache_tags("pharmacy", "hospital")
    return {**out, "prescriptions": drugs}


@router.get("/requisitions")
def list_requisitions(status: Optional[str] = Query(None, pattern="^(open|requested|part_issued|issued|cancelled|all)$"),
                      mine: bool = False, limit: int = Query(100, ge=1, le=500), user=Depends(verify_jwt)):
    where, params = ["1=1"], []
    if status in (None, "open"):
        where.append("r.status IN ('requested','part_issued')")
    elif status != "all":
        where.append("r.status=%s"); params.append(status)
    if mine:
        where.append("r.requested_by=%s"); params.append(user.get("sub"))
    with tx() as conn:
        rows = q(conn, f"""SELECT r.*, (SELECT string_agg(DISTINCT p.first_name || ' ' || p.last_name, ', ') FROM royan_requisition_lines l
                                     JOIN royan_patients p ON p.id = l.patient_id WHERE l.requisition_id=r.id) AS patients,
                                  (SELECT COUNT(*) FROM royan_requisition_lines l WHERE l.requisition_id=r.id) AS line_count,
                                  (SELECT string_agg(l.item_name || ' x' || trim(to_char(l.quantity, 'FM999990.###')), ', ' ORDER BY l.id)
                                     FROM royan_requisition_lines l WHERE l.requisition_id=r.id) AS summary,
                                  (SELECT COUNT(*) FROM royan_requisition_lines l WHERE l.requisition_id=r.id AND l.charge_patient) AS charged_lines
                           FROM royan_requisitions r WHERE {' AND '.join(where)}
                           ORDER BY (r.status IN ('requested','part_issued')) DESC, (r.urgency='stat') DESC, (r.urgency='urgent') DESC,
                                    r.requested_at DESC LIMIT %s""", (*params, limit))
    return {"requisitions": rows, "count": len(rows)}


@router.get("/requisitions/{rid}")
def get_requisition(rid: int, user=Depends(verify_jwt)):
    with tx() as conn:
        return _get(conn, rid)


def _list_cost(conn, formulary_id) -> float:
    """What one unit costs when no batch on record covers it: the product's cost, else its latest batch's."""
    if not formulary_id:
        return 0.0
    r = q1(conn, """SELECT COALESCE(NULLIF(f.unit_cost, 0), (SELECT b.unit_cost FROM royan_inventory_batches b WHERE b.formulary_id = f.id
                                                             AND b.unit_cost > 0 ORDER BY b.received_at DESC NULLS LAST LIMIT 1)) AS c
                    FROM royan_drug_formulary f WHERE f.id = %s""", (formulary_id,))
    return float((r or {}).get("c") or 0)


def _batch_costs(batch_ids: list) -> dict:
    if not batch_ids:
        return {}
    with tx() as conn:
        return {r["id"]: float(r["unit_cost"] or 0)
                for r in q(conn, "SELECT id, unit_cost FROM royan_inventory_batches WHERE id = ANY(%s)", (batch_ids,))}


@router.post("/requisitions/{rid}/issue", dependencies=[Depends(require_role(*ISSUERS))])
def issue_requisition(rid: int, payload: RequisitionIssue, user=Depends(verify_jwt)):
    """The pharmacy gives what was asked (or part of it): off its shelf oldest batch first; a named patient's chargeable
    item is dispensed to them and billed on their visit, the rest is opened for the department's use at cost."""
    from src.services.stage_billing import _drug_price
    with tx() as conn:
        req = _get(conn, rid)
    if req["status"] in ("issued", "cancelled"):
        raise HTTPException(status_code=409, detail=f"This requisition is already {req['status']}")
    want = {i.line_id: i.quantity for i in payload.lines} if payload.lines is not None else None
    collected = payload.collected_by.strip()
    now = dt.datetime.now(dt.timezone.utc)
    disp_ids, in_use_ids, issued_any = [], [], False
    asked: dict = {}             # checked before anything leaves the shelf, so an issue is never half done
    for ln in req["lines"]:
        left = float(ln["quantity"]) - float(ln["qty_issued"] or 0)
        give = left if want is None else min(float(want.get(ln["id"], 0)), left)
        if give > 0 and ln["formulary_id"]:
            asked[ln["formulary_id"]] = (asked.get(ln["formulary_id"], (0, ""))[0] + give, ln["item_name"])
    problems = [p for p in (inv.stock_problem(f, n, name) for f, (n, name) in asked.items()) if p]
    if problems:
        raise HTTPException(status_code=409, detail=" ".join(problems))
    for ln in req["lines"]:
        left = float(ln["quantity"]) - float(ln["qty_issued"] or 0)
        give = left if want is None else min(float(want.get(ln["id"], 0)), left)
        if give <= 0:
            continue
        issued_any = True
        taken = inv.apply_fefo_deduction(ln["formulary_id"], give) if ln["formulary_id"] else []
        short = give - sum(float(t["quantity_taken"]) for t in taken)
        if short > 0.0005:       # not on the shelf records: still given (the record is a tracking aid), at the list cost
            taken.append({"batch_id": None, "batch_number": None, "expiry_date": None, "quantity_taken": short})
        costs = _batch_costs([t["batch_id"] for t in taken if t["batch_id"]])
        with tx() as conn:
            list_cost = _list_cost(conn, ln["formulary_id"])
            price = _drug_price(conn, ln["formulary_id"], ln["item_name"]) if ln["charge_patient"] else None
            cost_value = 0.0
            for t in taken:
                unit_cost = costs.get(t["batch_id"]) or list_cost
                cost_value += unit_cost * float(t["quantity_taken"])
                if ln["charge_patient"]:
                    d = q1(conn, """INSERT INTO royan_dispensing (prescription_id, patient_id, drug_name, quantity_dispensed, unit, unit_cost,
                                    batch_number, expiry_date, formulary_id, batch_id, dispensed_by, collected_by, notes, requisition_line_id)
                                    VALUES (NULL,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                           (ln["patient_id"], ln["item_name"], t["quantity_taken"], ln["unit"] or "unit", price or 0,
                            t["batch_number"], t["expiry_date"], ln["formulary_id"], t["batch_id"], user.get("sub") or "system",
                            collected, f"Ward requisition #{rid}", ln["id"]))
                    disp_ids.append(d["id"])
                else:
                    c = q1(conn, """INSERT INTO royan_consumables_in_use (department, ward_name, formulary_id, item_name, quantity, unit,
                                    unit_cost, value, batch_id, batch_number, expiry_date, requisition_line_id, issued_by, collected_by, opened_at)
                                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                           (req["department"], req["ward_name"], ln["formulary_id"], ln["item_name"], t["quantity_taken"], ln["unit"],
                            round(unit_cost, 2), round(unit_cost * float(t["quantity_taken"]), 2), t["batch_id"], t["batch_number"],
                            t["expiry_date"], ln["id"], _name(user), collected, now))
                    in_use_ids.append(c["id"])
            ex(conn, """UPDATE royan_requisition_lines SET qty_issued = qty_issued + %s, unit_price = COALESCE(%s, unit_price),
                        cost_value = COALESCE(cost_value,0) + %s WHERE id=%s""", (give, price, round(cost_value, 2), ln["id"]))
    if not issued_any:
        raise HTTPException(status_code=422, detail="Nothing to issue: enter a quantity for at least one item")
    with tx() as conn:
        done = not q1(conn, "SELECT 1 AS x FROM royan_requisition_lines WHERE requisition_id=%s AND qty_issued < quantity", (rid,))
        ex(conn, """UPDATE royan_requisitions SET status=%s, issued_by=%s, issued_at=now(), collected_by=%s WHERE id=%s""",
           ("issued" if done else "part_issued", _name(user), collected, rid))
        _notify(conn, [req["requested_by"]], "requisition_issued",
                f"Requisition #{rid} {'ready' if done else 'partly ready'} at the pharmacy", f"Collected by {collected}",
                str(rid), user.get("sub"))
        out = _get(conn, rid)
    from src.fin.integrations import after_commit as post_to_books
    for i in disp_ids:
        post_to_books("DISPENSING", i, user.get("sub"))
    for i in in_use_ids:
        post_to_books("CONSUMABLE_ISSUE", i, user.get("sub"))
    audit_event("requisition_issued", {"dispensed": len(disp_ids), "in_use": len(in_use_ids), "collected_by": collected},
                actor_id=user.get("sub"), subject_type="requisition", subject_id=str(rid))
    invalidate_cache_tags("pharmacy", "billing", "hospital")
    return out


@router.post("/requisitions/{rid}/cancel")
def cancel_requisition(rid: int, payload: CancelRequest, user=Depends(verify_jwt)):
    roles = set(user.get("roles") or [])
    with tx() as conn:
        req = _get(conn, rid)
        if req["status"] != "requested":
            raise HTTPException(status_code=409, detail="Only a requisition nothing has been issued on can be cancelled")
        if req["requested_by"] != user.get("sub") and not roles & {"pharmacist", "admin"}:
            raise HTTPException(status_code=403, detail="Only who asked, or the pharmacy, can cancel it")
        ex(conn, "UPDATE royan_requisitions SET status='cancelled', cancelled_reason=%s WHERE id=%s", (payload.reason.strip(), rid))
        if req["requested_by"] != user.get("sub"):
            _notify(conn, [req["requested_by"]], "requisition_cancelled", f"Requisition #{rid} declined by the pharmacy",
                    payload.reason.strip(), str(rid), user.get("sub"))
    invalidate_cache_tags("pharmacy")
    return {"ok": True, "status": "cancelled"}


# ── Consumables in use ──────────────────────────────────────────────────────

@router.post("/consumables-in-use", status_code=201, dependencies=[Depends(require_role(*ISSUERS))])
def open_container(payload: OpenContainer, user=Depends(verify_jwt)):
    """The pharmacy opens a container for a department's own use without a requisition."""
    dept = payload.department.strip().upper()
    with tx() as conn:
        if not q1(conn, "SELECT 1 AS x FROM royan_stores WHERE code=%s AND is_active", (dept,)):
            raise HTTPException(status_code=422, detail=f"Unknown department '{dept}'")
        f = q1(conn, "SELECT id, generic_name, unit, unit_cost FROM royan_drug_formulary WHERE id=%s", (payload.formulary_id,))
    if not f:
        raise HTTPException(status_code=404, detail="Product not found")
    problem = inv.stock_problem(f["id"], payload.quantity, f["generic_name"])
    if problem:
        raise HTTPException(status_code=409, detail=problem)
    taken = inv.apply_fefo_deduction(f["id"], payload.quantity)
    short = payload.quantity - sum(float(t["quantity_taken"]) for t in taken)
    if short > 0.0005:
        taken.append({"batch_id": None, "batch_number": None, "expiry_date": None, "quantity_taken": short})
    costs = _batch_costs([t["batch_id"] for t in taken if t["batch_id"]])
    ids = []
    with tx() as conn:
        list_cost = _list_cost(conn, f["id"])
        for t in taken:
            uc = costs.get(t["batch_id"]) or list_cost
            c = q1(conn, """INSERT INTO royan_consumables_in_use (department, ward_name, formulary_id, item_name, quantity, unit, unit_cost,
                            value, batch_id, batch_number, expiry_date, issued_by, collected_by, notes)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                   (dept, (payload.ward_name or "").strip() or None, f["id"], f["generic_name"], t["quantity_taken"], f["unit"],
                    round(uc, 2), round(uc * float(t["quantity_taken"]), 2), t["batch_id"], t["batch_number"], t["expiry_date"],
                    _name(user), (payload.collected_by or "").strip() or None, (payload.notes or "").strip() or None))
            ids.append(c["id"])
    from src.fin.integrations import after_commit as post_to_books
    for i in ids:
        post_to_books("CONSUMABLE_ISSUE", i, user.get("sub"))
    audit_event("consumable_opened", {"department": dept, "item": f["generic_name"], "qty": payload.quantity},
                actor_id=user.get("sub"), subject_type="formulary", subject_id=str(f["id"]))
    invalidate_cache_tags("pharmacy")
    return {"ok": True, "ids": ids}


@router.get("/consumables-in-use")
def list_in_use(department: Optional[str] = None, state: str = Query("open", pattern="^(open|finished|all)$"),
                limit: int = Query(200, ge=1, le=1000), user=Depends(verify_jwt)):
    where, params = ["1=1"], []
    if department:
        where.append("department=%s"); params.append(department.upper())
    if state == "open":
        where.append("finished_at IS NULL")
    elif state == "finished":
        where.append("finished_at IS NOT NULL")
    with tx() as conn:
        rows = q(conn, f"""SELECT *, EXTRACT(EPOCH FROM (COALESCE(finished_at, now()) - opened_at)) / 86400 AS days_open
                           FROM royan_consumables_in_use WHERE {' AND '.join(where)} ORDER BY opened_at DESC LIMIT %s""",
                 (*params, limit))
    return {"items": rows, "count": len(rows)}


@router.post("/consumables-in-use/{cid}/finished")
def finish_container(cid: int, user=Depends(verify_jwt)):
    """The container is used up - so the hospital sees how long one lasts in each department."""
    with tx() as conn:
        r = q1(conn, "SELECT finished_at FROM royan_consumables_in_use WHERE id=%s", (cid,))
        if not r:
            raise HTTPException(status_code=404, detail="Not found")
        if r["finished_at"]:
            raise HTTPException(status_code=409, detail="Already marked finished")
        ex(conn, "UPDATE royan_consumables_in_use SET finished_at=now(), finished_by=%s WHERE id=%s", (_name(user), cid))
    return {"ok": True}


@router.get("/consumables-spend")
def consumables_spend(months: int = Query(6, ge=1, le=24), user=Depends(verify_jwt)):
    """What each department has used of the consumables nobody is charged for, month by month, and the top items."""
    with tx() as conn:
        by_month = q(conn, """SELECT department, to_char(date_trunc('month', opened_at AT TIME ZONE 'Africa/Lagos'), 'YYYY-MM') AS month,
                                     SUM(value) AS value, SUM(quantity) AS quantity, COUNT(*) AS issues
                              FROM royan_consumables_in_use
                              WHERE opened_at >= date_trunc('month', now()) - make_interval(months => %s - 1)
                              GROUP BY 1, 2 ORDER BY 2, 1""", (months,))
        items = q(conn, """SELECT item_name, department, SUM(quantity) AS quantity, SUM(value) AS value, COUNT(*) AS issues,
                                  AVG(EXTRACT(EPOCH FROM (finished_at - opened_at)) / 86400) FILTER (WHERE finished_at IS NOT NULL) AS avg_days
                           FROM royan_consumables_in_use
                           WHERE opened_at >= date_trunc('month', now()) - make_interval(months => %s - 1)
                           GROUP BY 1, 2 ORDER BY SUM(value) DESC LIMIT 30""", (months,))
    total = sum(float(r["value"] or 0) for r in by_month)
    return {"months": months, "by_month": by_month, "items": items, "total": round(total, 2)}


# ── Stock vs owed ───────────────────────────────────────────────────────────

@router.get("/stock-vs-owed", dependencies=[Depends(require_role("pharmacist", "admin", "management", "finance"))])
def stock_vs_owed(user=Depends(verify_jwt)):
    """What the hospital holds at cost against what it owes its suppliers (pharmacy meeting, Dec 2026)."""
    from src.fin import reports, rules
    from src.fin.context import resolve_entity
    today = dt.date.today()
    with tx() as conn:
        e = resolve_entity(conn, None)
        stock = reports.stock_by_department(conn, e)
        ap = reports.aged_payables(conn, e, today)
        grni_acct = rules.optional(conn, e, "GOODS_RECEIVED_NOT_INVOICED")
        grni = q1(conn, """SELECT COALESCE(SUM(credit - debit), 0) AS v FROM fin_v_general_ledger
                           WHERE legal_entity_id=%s AND account_id=%s""", (e, grni_acct["id"]))["v"] if grni_acct else 0
        in_use = q1(conn, """SELECT COALESCE(SUM(value),0) AS v FROM royan_consumables_in_use
                             WHERE opened_at >= date_trunc('month', now())""")["v"]
    depts = [{"department": d["department"], "value": float(d["value"] or 0), "expired_value": float(d.get("expired_value") or 0),
              "items": d.get("items")} for d in stock["departments"]]
    held = sum(d["value"] for d in depts)
    expired = sum(d["expired_value"] for d in depts)
    owed = float(ap["total"] or 0)
    overdue = float(sum(ap["bucket_totals"][1:], 0)) if ap.get("bucket_totals") else 0.0
    suppliers = sorted(({"supplier": r.get("supplier_name") or "Unnamed supplier", "owed": float(r["total"]),
                         "overdue": float(sum(r["buckets"][1:], 0))} for r in ap["rows"] if float(r["total"]) > 0),
                       key=lambda r: -r["owed"])[:8]
    return {"as_of": today, "stock": {"total": round(held, 2), "usable": round(held - expired, 2), "expired": round(expired, 2),
                                      "departments": depts},
            "owed": {"total": round(owed, 2), "overdue": round(overdue, 2), "buckets": ap.get("buckets"),
                     "bucket_totals": [float(x) for x in ap.get("bucket_totals") or []], "suppliers": suppliers,
                     "received_not_invoiced": round(float(grni or 0), 2)},
            "cover": round((held - expired) / owed, 2) if owed > 0 else None,
            "net": round(held - expired - owed, 2),
            "consumables_used_this_month": round(float(in_use or 0), 2)}


@router.get("/requisition-departments")
def requisition_departments(user=Depends(verify_jwt)):
    """Where the pharmacy's consumables go: the wards and theatre. The laboratory, immunisation, urology and
    physiotherapy keep their own stores, so they are not on this list (client, 14 Dec 2026)."""
    with tx() as conn:
        return {"departments": q(conn, """SELECT code, name FROM royan_stores WHERE is_active AND code IN ('WARD', 'THEATRE')
                                         ORDER BY sort, name"""),
                "wards": [r["name"] for r in q(conn, "SELECT name FROM royan_wards WHERE COALESCE(is_active, true) ORDER BY name")]}
