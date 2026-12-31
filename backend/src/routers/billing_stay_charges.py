"""Charges during a visit or a stay: ad-hoc charges, services, one bill for a visit, splitting a bill, monthly accounts, billing a stay.

Moved unchanged out of billing_hospital.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; billing_hospital re-exports everything here, so imports from it keep working."""
from __future__ import annotations

import datetime as dt
from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import Optional

from src.cache import invalidate_cache_tags
from src.constants import TABLE_BILL_ITEMS, TABLE_ENCOUNTERS, TABLE_INPATIENT_BILL_LINES
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt

from src.routers.billing_hospital import _audit, _bill_with_amounts, _derive_room_charges, _encounter_admitted, _get_bill, _num, _nursing_so_far, create_coverage_bill, logger, router  # noqa: F401


# -- Ad-hoc encounter charges -------------------------------------------------
#
# "Ambulance Service, if it was required for that patient... just make sure that
# anytime Ambulance Service is requested, it is added to the billing" and "we can
# add a new consultant, add a new lab, add a new scan, add drug, and every time
# you do that for an admitted patient, the bill must also keep track of that."
#
# One endpoint rather than one per charge type. Ambulance was the example given,
# but the underlying need is the same for every mid-stay charge, and six
# near-identical endpoints would be six places to fix the same bug.

class EncounterChargeCreate(BaseModel):
    description: str = Field(..., min_length=1, max_length=300)
    category: str = "misc"
    quantity: float = Field(1, gt=0)
    unit_price: float = Field(..., ge=0)
    service_id: Optional[int] = None
    notes: Optional[str] = None


ENCOUNTER_CHARGE_CATEGORIES = {
    "ward", "nursing", "consultation", "lab", "imaging",
    "pharmacy", "procedure", "consumable", "ambulance", "misc",
}


@router.get("/encounters/{encounter_id}/charges")
def list_encounter_charges(encounter_id: int, user=Depends(verify_jwt)):
    """Ad-hoc charges on this encounter, plus the derived room charge."""
    enc = db.table(TABLE_ENCOUNTERS).select("id,patient_id").eq("id", encounter_id).limit(1).execute()
    if not enc.data:
        raise HTTPException(status_code=404, detail="Encounter %s not found" % encounter_id)
    patient_id = enc.data[0].get("patient_id")

    try:
        rows = (
            db.table(TABLE_INPATIENT_BILL_LINES).select("*")
            .eq("encounter_id", encounter_id).order("charged_at").execute().data or []
        )
    except Exception:
        rows = []

    from src.services import stay_billing
    lines = rows + _derive_room_charges(encounter_id, patient_id) + _nursing_so_far(encounter_id)
    return {
        "charges": lines,
        "count": len(lines),
        "total": round(sum(_num(l.get("total")) for l in lines), 2),
        # what is on no bill yet: the nights and charges above, and the drugs, tests and procedures of the stay
        **stay_billing.summary(encounter_id),
        # the whole stay in one list: each line, what it is and where it stands
        "bill": stay_billing.running_bill(encounter_id),
    }


@router.post("/encounters/{encounter_id}/one-bill", status_code=201)
def one_bill_for_visit(encounter_id: int, entity: Optional[str] = Query(None), user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """The visit's unpaid bills joined into one before the money is taken: one payment, one receipt, one invoice."""
    from src.services import visit_bill
    bill_id, joined = visit_bill.join(encounter_id, entity, user)
    if not bill_id:
        raise HTTPException(status_code=404, detail="There is nothing to collect on this visit")
    if joined:
        _audit("visit_bills_joined", {"bills": joined, "encounter_id": encounter_id}, user, "bill", bill_id)
        invalidate_cache_tags("billing", "hospital")
    return {"ok": True, "bill": _bill_with_amounts(_get_bill(bill_id)), "joined": joined}


class BillSplitRequest(BaseModel):
    item_ids: list[int] = Field(..., min_length=1, description="The bill's lines the patient is paying for now")


@router.post("/bills/{bill_id}/split", status_code=201)
def split_bill(bill_id: int, payload: BillSplitRequest, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """The patient pays for some items only: those on one bill to pay now, the rest on another still to pay."""
    from src.services import visit_bill
    try:
        now, later = visit_bill.split(bill_id, payload.item_ids, user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    if later:
        _audit("bill_split", {"from": bill_id, "now": now, "later": later}, user, "bill", now)
        invalidate_cache_tags("billing", "hospital")
    return {"ok": True, "bill": _bill_with_amounts(_get_bill(now)), "rest": _bill_with_amounts(_get_bill(later)) if later else None}


@router.get("/monthly")
def monthly_accounts(patient_id: Optional[int] = None, user=Depends(verify_jwt)):
    """Patients on monthly billing and what is on each one's tab (Billing > Awaiting Generation, and the front desk)."""
    from src.services import monthly_billing
    rows = monthly_billing.accounts(patient_id)
    return {"accounts": rows, "count": len(rows), "total": round(sum(r["total"] for r in rows), 2), "owed": round(sum(r["owed"] for r in rows), 2),
            "waiting": sum(1 for r in rows if r["items"]), **({} if patient_id else monthly_billing.this_month())}


@router.get("/monthly/{patient_id}")
def monthly_account(patient_id: int, user=Depends(verify_jwt)):
    from src.services import monthly_billing
    try:
        return monthly_billing.detail(patient_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


class MonthlyBillRequest(BaseModel):
    upto: Optional[dt.date] = Field(None, description="only visits up to and including this day; empty: everything so far")


@router.post("/monthly/{patient_id}/bill", status_code=201)
def generate_monthly_bill(patient_id: int, payload: MonthlyBillRequest, user=Depends(verify_jwt)):
    """End of the month: the whole tab on one bill, ready to pay."""
    from src.services import monthly_billing
    try:
        out = monthly_billing.generate(patient_id, user, payload.upto)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    if not out["bills"]:
        raise HTTPException(status_code=409, detail="There is nothing on this patient's tab to bill.")
    _audit("monthly_bill_generated", {"patient_id": patient_id, "upto": str(payload.upto or ""), "bills": [b["bill_number"] for b in out["bills"]]},
           user, "bill", out["bills"][0]["id"])
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True, **out}


@router.get("/open-stays")
def list_open_stays(user=Depends(verify_jwt)):
    """Patients in a bed now and what is waiting to go on their bill (Billing > Awaiting Generation)."""
    from src.services import stay_billing
    stays = stay_billing.open_stays()
    return {"stays": stays, "count": len(stays), "total": round(sum(s["not_billed"] for s in stays), 2)}


@router.post("/encounters/{encounter_id}/bill-stay", status_code=201)
def bill_the_stay(encounter_id: int, user=Depends(verify_jwt)):
    """Put everything the stay has run up so far on one bill: what is new joins the bill not paid yet."""
    from src.services.stay_billing import bill_stay
    try:
        out = bill_stay(encounter_id, user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    from src.services.stay_billing import stay_bills
    bills = stay_bills(encounter_id)
    if not bills:
        raise HTTPException(status_code=409, detail="Nothing has been charged on this stay yet.")
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True, **out, "stay_bills": bills}


@router.get("/split-stays")
def list_split_stays(user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """Ward stays of the last two months with bills made during them on another visit or on none, still to pay
    (client, 31 Dec 2026). The Billing page shows them until each is brought onto its stay bill."""
    from src.fin.db import tx
    from src.services.stay_visit import split_stays
    with tx() as conn:
        rows = split_stays(conn)
    return {"stays": rows, "count": len(rows), "owed": round(sum(r["owed"] for r in rows), 2)}


@router.get("/encounters/{encounter_id}/stay-others")
def stay_others(encounter_id: int, user=Depends(verify_jwt)):
    """This stay's bills that are on another visit of the patient's or on none: shown on the bed, so the ward sees it too."""
    from src.fin.db import tx
    from src.services.stay_visit import others, owed_elsewhere
    with tx() as conn:
        listed = others(conn, encounter_id)
        owing = owed_elsewhere(conn, encounter_id)
    movable = {int(o["id"]) for o in listed if o["can_move"]}
    return {"bills": [{**o, "can_move": int(o["bill_id"]) in movable} for o in owing], "owed": round(sum(o["owed"] for o in owing), 2)}


@router.post("/encounters/{encounter_id}/gather-stay", status_code=201)
def gather_stay(encounter_id: int, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """The patient's bills from the stay that went on another visit of theirs come onto the stay, and the stay is billed
    as one bill (client, 31 Dec 2026: a ward patient had a bill per meal beside the stay bill). Before or after discharge."""
    from src.services import stay_billing
    from src.services.stay_visit import gather
    out = gather(encounter_id, user)
    if not out["voided"] and not out["visits"]:
        raise HTTPException(status_code=409, detail="No bill of this patient's other visits can come onto this stay: each has money, a discount or a claim on it, or a line that is billed apart (a scan, a consultation).")
    billed = stay_billing.bill_stay(encounter_id, user)
    invalidate_cache_tags("billing", "hospital")
    bill = next((b for b in billed["bills"] if b), None)
    return {"ok": True, "voided": out["voided"], "bill": _bill_with_amounts(_get_bill(int(bill["id"]))) if bill and bill.get("id") else None}


@router.post("/encounters/{encounter_id}/charges", status_code=201)
def add_encounter_charge(
    encounter_id: int, payload: EncounterChargeCreate, user=Depends(verify_jwt)
):
    """Add a charge to a running encounter."""
    if payload.category not in ENCOUNTER_CHARGE_CATEGORIES:
        raise HTTPException(
            status_code=422,
            detail="category must be one of %s" % sorted(ENCOUNTER_CHARGE_CATEGORIES),
        )

    enc = db.table(TABLE_ENCOUNTERS).select("id,patient_id,status").eq("id", encounter_id).limit(1).execute()
    if not enc.data:
        raise HTTPException(status_code=404, detail="Encounter %s not found" % encounter_id)

    row = {
        "encounter_id": encounter_id,
        "patient_id": enc.data[0].get("patient_id"),
        "description": payload.description.strip(),
        "category": payload.category,
        "quantity": payload.quantity,
        "unit_price": payload.unit_price,
        # Stored, not computed on read: a later price change must not rewrite
        # what this patient was charged today.
        "total": round(payload.quantity * payload.unit_price, 2),
        "source": "manual",
        "added_by": user.get("sub"),
        "notes": payload.notes,
    }
    try:
        created = db.table(TABLE_INPATIENT_BILL_LINES).insert(row).execute()
    except Exception as exc:
        logger.error("Encounter charge failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not add the charge")

    audit_event(
        "encounter_charge_added",
        {"encounter_id": encounter_id, "description": payload.description, "total": row["total"]},
        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id),
    )
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True, "charge": (created.data or [row])[0]}


class VisitService(BaseModel):
    service_id: int
    quantity: float = Field(1, gt=0, le=100)
    patient_pays: bool = False
    notes: Optional[str] = Field(None, max_length=300)
    detail: Optional[str] = Field(None, max_length=120, description="said on the bill after the name: 6 hours, or the consultant")
    asked_by: Optional[str] = Field(None, max_length=120)
    used_on: Optional[dt.date] = None
    unit_price: Optional[float] = Field(None, ge=0, le=100_000_000, description="the price for this patient, when it is not the list price")


class VisitServicesAdd(BaseModel):
    services: list[VisitService] = Field(..., min_length=1, max_length=20)


@router.get("/encounters/{encounter_id}/services")
def list_visit_services(encounter_id: int, user=Depends(verify_jwt)):
    """What the clinic has put on this visit from the price list, and whether each is billed, paid and done."""
    from src.fin.db import tx as _tx
    from src.services.cashier_list import visit_services
    with _tx() as conn:
        return {"services": visit_services(conn, encounter_id)}


class PayAfterCareSet(BaseModel):
    on: bool = True
    reason: Optional[str] = Field(None, max_length=300)


@router.post("/encounters/{encounter_id}/pay-after-care")
def pay_after_care(encounter_id: int, payload: PayAfterCareSet, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """Cashier only (client, 24 Dec 2026): this private patient pays for everything after all the care is given. The
    lab, pharmacy, scans and doctor serve them without waiting for the till; the visit cannot close until it is paid."""
    from src.services.stage_billing import set_pay_after_care
    return set_pay_after_care(encounter_id, payload.on, payload.reason, user)


@router.post("/encounters/{encounter_id}/services", status_code=201)
def add_visit_services(encounter_id: int, payload: VisitServicesAdd, user=Depends(verify_jwt)):
    """A clinic charges what it does for the patient from the price list. An outpatient's services go on a bill straight
    away, so the cashier has them; an admitted patient's join the stay. One with no price waits at the cashier for it."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services import cashier_list
    from src.services.stage_billing import main_company, unbilled_order_items
    if any(s.unit_price is not None for s in payload.services):      # a price typed instead of the list's
        from src.services.grants import require_prices
        require_prices(user)
    from src.services.stay_visit import stay_for
    with _tx() as conn:          # a patient in a bed: on the stay, whichever of their visits the screen had (client, 31 Dec 2026)
        encounter_id = stay_for(conn, encounter_id) or encounter_id
    try:
        with _tx() as conn:
            ids = cashier_list.add_services(conn, encounter_id, [s.model_dump() for s in payload.services], user.get("sub") or "staff")
            enc = _q1(conn, "SELECT patient_id, encounter_type, bed_id FROM royan_encounters WHERE id = %s", (encounter_id,))
            mine = {str(i) for i in ids}
            items = [i for i in unbilled_order_items(conn, encounter_id)[main_company()] if i["source"] == "inpatient_line" and i["source_id"] in mine]
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    audit_event("clinic_services_added", {"encounter_id": encounter_id, "services": [i["description"] for i in items],
                                          "prices": {str(s.service_id): s.unit_price for s in payload.services if s.unit_price is not None}},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    priced = [{k: v for k, v in i.items() if k != "priced"} for i in items if i["priced"]]
    bill = None
    if priced and not _encounter_admitted(enc):
        bill = create_coverage_bill(encounter_id, int(enc["patient_id"]), priced, user, stage="services", notes="Clinic services")["bill"]
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True, "bill": bill, "unpriced": [i["description"] for i in items if not i["priced"]]}


@router.get("/encounters/{encounter_id}/stay-services")
def stay_services_menu(encounter_id: int, user=Depends(verify_jwt)):
    """An admitted patient: the daily nursing fee, what can be added (oxygen, a specialist's visit, meals, services) and what to
    ask because the notes say it and the bill does not."""
    from src.services import stay_services
    try:
        return stay_services.menu(encounter_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


class StayAnswer(BaseModel):
    kind: str = Field(..., pattern=r"^(nursing_fee|oxygen|consultation:.{2,60})$")
    answer: str = Field(..., pattern="^(on|off|no)$")


@router.post("/encounters/{encounter_id}/stay-answers", status_code=201)
def stay_answer(encounter_id: int, payload: StayAnswer, user=Depends(verify_jwt)):
    """Not used, did not come, or the daily nursing fee stopped or started for this stay (cashier, finance, admin)."""
    from src.services import stay_services
    from src.services.clinical_shared import resolve_staff_names
    if (payload.kind == "nursing_fee") == (payload.answer == "no"):
        raise HTTPException(status_code=422, detail="That is not an answer to this question")
    if payload.kind == "nursing_fee" and not {str(r).lower() for r in user.get("roles") or []} & {"admin", "finance", "management", "cashier"}:
        raise HTTPException(status_code=403, detail="The cashier or finance stops or starts the nursing fee.")
    sub = str(user.get("sub") or "")
    try:
        stay_services.answer(encounter_id, payload.kind, payload.answer, sub, resolve_staff_names([sub]).get(sub) or user.get("email"))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    audit_event("stay_answer", {"encounter_id": encounter_id, "kind": payload.kind, "answer": payload.answer},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True}


@router.post("/encounters/{encounter_id}/services/{line_id}/done")
def visit_service_done(encounter_id: int, line_id: int, user=Depends(verify_jwt)):
    """The patient has had this service."""
    from src.fin.db import q1 as _q1, tx as _tx
    with _tx() as conn:
        row = _q1(conn, """UPDATE royan_inpatient_bill_lines SET done_at = COALESCE(done_at, now()), done_by = COALESCE(done_by, %s)
                           WHERE id = %s AND encounter_id = %s RETURNING id, done_at""", (user.get("email") or user.get("sub"), line_id, encounter_id))
    if not row:
        raise HTTPException(status_code=404, detail="That service is not on this visit")
    return {"ok": True, **row}


class EncounterChargeChange(BaseModel):
    quantity: float = Field(..., gt=0, le=1000)
    unit_price: float = Field(..., ge=0, le=100_000_000)


@router.patch("/encounters/{encounter_id}/charges/{charge_id}")
def change_encounter_charge(encounter_id: int, charge_id: int, payload: EncounterChargeChange, user=Depends(verify_jwt)):
    """How many, and the price, of a charge that is on no bill yet: oxygen, a meal, a specialist, any service (the admin
    manager, 21 Dec 2026). What it was before, and who changed it, are kept. On a bill already: the cashier's Edit bill."""
    from src.fin.db import ex as _ex, q1 as _q1, tx as _tx
    with _tx() as conn:
        l = _q1(conn, "SELECT id, description, quantity, unit_price FROM royan_inpatient_bill_lines WHERE id = %s AND encounter_id = %s FOR UPDATE", (charge_id, encounter_id))
        if not l:
            raise HTTPException(status_code=404, detail="That charge is not on this stay")
        if _q1(conn, "SELECT 1 AS x FROM royan_bill_items WHERE source = 'inpatient_line' AND source_id = %s", (str(charge_id),)):
            raise HTTPException(status_code=409, detail="This charge is already on a bill. The cashier changes it with Edit bill.")
        if abs(float(payload.unit_price) - float(l["unit_price"] or 0)) > 0.001:      # how many: anybody; the price: the permission
            from src.services.grants import require_prices
            require_prices(user)
        _ex(conn, "UPDATE royan_inpatient_bill_lines SET quantity = %s, unit_price = %s, total = %s WHERE id = %s",
            (payload.quantity, payload.unit_price, round(payload.quantity * payload.unit_price, 2), charge_id))
    audit_event("encounter_charge_changed", {"encounter_id": encounter_id, "charge_id": charge_id, "what": l["description"],
                                             "from": [float(l["quantity"]), float(l["unit_price"])], "to": [payload.quantity, payload.unit_price]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True}


@router.delete("/encounters/{encounter_id}/charges/{charge_id}")
def remove_encounter_charge(encounter_id: int, charge_id: int, user=Depends(verify_jwt)):
    """Remove a charge added in error. Only ad-hoc lines can be removed — the
    room charge is derived from the admission and cannot be deleted without
    changing the stay itself."""
    on_bill = db.table(TABLE_BILL_ITEMS).select("id").eq("source", "inpatient_line").eq("source_id", str(charge_id)).limit(1).execute().data
    if on_bill:
        raise HTTPException(status_code=409, detail="This charge is already on a bill. The admin corrects it on the bill.")
    try:
        db.table(TABLE_INPATIENT_BILL_LINES).delete().eq("id", charge_id).eq("encounter_id", encounter_id).execute()
    except Exception as exc:
        logger.error("Charge removal failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not remove the charge")
    audit_event(
        "encounter_charge_removed", {"encounter_id": encounter_id, "charge_id": charge_id},
        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id),
    )
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True}
