"""Hospital billing, payments, HMO claims, and coverage-aware bill creation."""
from __future__ import annotations

import logging
from typing import Any, List, Optional

import psycopg2.extras

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.constants import (
    BILL_STATUS_ALLOWED,
    CLAIM_STATUS_ALLOWED,
    PAYMENT_METHODS_ALLOWED,
    TABLE_BILL_ITEMS,
    TABLE_BILLING,
    TABLE_ENCOUNTERS,
    TABLE_INPATIENT_BILL_LINES,
    TABLE_INSURANCE_CLAIMS,
    TABLE_BEDS,
    TABLE_SERVICE_CATALOG,
    TABLE_WARDS,
    TABLE_PATIENTS,
    TABLE_PAYMENTS,
)
import datetime as dt

from src.cache import invalidate_cache_tags
from src.db import audit_event, db
from src.services.amount_in_words import naira_in_words
from src.services.event_service import emit_clinical_event
from src.middleware import require_role, verify_jwt
from src.services.coverage import CoverageInput, billing_breakdown_from_quotes, calculate_coverage
# Roy Books: every bill, payment and correction posts itself to the books after
# it is saved - in its own transaction, never blocking the cashier (fin.integrations).
from src.fin.integrations import after_commit as post_to_books

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/billing_hospital", tags=["Hospital Billing"])


class BillCreate(BaseModel):
    encounter_id: int
    patient_id: int
    consultation_fee: float = Field(0.0, ge=0)
    lab_charges: float = Field(0.0, ge=0)
    pharmacy_charges: float = Field(0.0, ge=0)
    ward_charges: float = Field(0.0, ge=0)
    procedure_charges: float = Field(0.0, ge=0)
    miscellaneous: float = Field(0.0, ge=0)
    discount: float = Field(0.0, ge=0)
    hmo_covered: float = Field(0.0, ge=0)
    payment_method: Optional[str] = None
    notes: Optional[str] = None


class BillItemInput(BaseModel):
    service_id: Optional[int] = None
    service_code: Optional[str] = None
    description: str = Field(..., min_length=1)
    category: str = "misc"
    quantity: float = Field(1.0, gt=0)
    unit_price: float = Field(0.0, ge=0)
    # payer_type is normally auto-derived from the coverage quote (hmo vs
    # private); pass "staff" explicitly since nothing in the schema
    # identifies a patient as hospital staff today.
    payer_type: Optional[str] = Field(None, pattern="^(hmo|staff|private)$")
    # the order this line charges (lab_order / prescription / radiology_order / consultation ...), so it is billed once
    source: Optional[str] = None
    source_id: Optional[str] = None
    # an HMO patient pays for this one themselves, at our list price (client, 17 Dec 2026)
    patient_pays: bool = False
    own_price: bool = False         # the cashier typed this price: no price list changes it
    left_off: bool = False          # it was left off for good and is put back


class BillFromEncounterRequest(BaseModel):
    encounter_id: int
    patient_id: Optional[int] = None
    items: list[BillItemInput] = Field(default_factory=list)
    discount: float = Field(0.0, ge=0)
    notes: Optional[str] = None


class PaymentCreate(BaseModel):
    amount: float = Field(..., gt=0)
    payment_method: str
    reference: Optional[str] = None
    reference_number: Optional[str] = None
    notes: Optional[str] = None
    confirm_cheque: bool = False      # one cheque that pays for more than one patient (fin/cheques.py)

    model_config = {"extra": "ignore"}


class PaymentPart(BaseModel):
    payment_method: str
    amount: float = Field(..., gt=0)
    reference: Optional[str] = None


class PaymentsTogether(BaseModel):
    parts: list[PaymentPart] = Field(..., min_length=2, max_length=5)
    notes: Optional[str] = None
    confirm_cheque: bool = False


class ClaimCreate(BaseModel):
    billing_id: Optional[int] = None
    bill_id: Optional[int] = None
    patient_id: Optional[int] = None
    hmo_provider: Optional[str] = None
    insurer_name: Optional[str] = None
    hmo_id: Optional[str] = None
    claim_amount: float = Field(..., gt=0)
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class ClaimStatusUpdate(BaseModel):
    status: str
    authorisation_code: Optional[str] = None
    approved_amount: Optional[float] = None
    notes: Optional[str] = None


# Maps royan_service_catalog.category -> the department the MD's finance
# toggle groups by. Only Lab/Pharmacy/Radiology are "their own business" per
# the client; everything else (consultation/ward/procedure/misc) rolls up
# under General rather than inventing departments nobody asked for.
_DEPARTMENT_BY_CATEGORY = {
    "lab": "Lab",
    "pharmacy": "Pharmacy",
    "imaging": "Radiology",
    "immunisation": "Immunisation",
}


def _department_for_category(category: Optional[str]) -> str:
    return _DEPARTMENT_BY_CATEGORY.get((category or "").lower(), "General")


def _num(value, default: float = 0.0) -> float:
    try:
        if value is None:
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


_COMPANY_NAME = {"ROYAN": "hospital", "SCANCARE": "Scancare", "UROLOGY": "Urology"}


def _generate_bill_number(entity: str = "ROYAN") -> str:
    """Royan bills RHB-YYYY-nnnnnn; Scancare (its own company) SCB-YYYY-nnnnnn, urology URB-YYYY-nnnnnn, so no sequence has gaps."""
    fn = {"SCANCARE": "generate_scancare_bill_number", "UROLOGY": "generate_urology_bill_number"}.get(entity, "generate_bill_number")
    result = db.rpc(fn, {}).execute()
    if result.data:
        row = result.data[0]
        return row.get(fn) if isinstance(row, dict) else str(row)
    raise RuntimeError("Bill number generation failed")


def _get_bill(bill_id: int) -> dict:
    result = db.table(TABLE_BILLING).select("*").eq("id", bill_id).limit(1).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Bill {bill_id} not found")
    return result.data[0]


def _total_from_bill(bill: dict) -> float:
    if bill.get("subtotal") is not None:
        return _num(bill.get("subtotal"))
    return sum(
        _num(bill.get(field))
        for field in ("consultation_fee", "lab_charges", "pharmacy_charges", "ward_charges", "procedure_charges", "miscellaneous")
    )


def _bill_with_amounts(bill: dict, payments: Optional[list] = None) -> dict:
    if payments is None:
        payments = db.table(TABLE_PAYMENTS).select("amount,status").eq("billing_id", bill["id"]).execute().data or []
    amount_paid = round(sum(_num(row.get("amount")) for row in payments if (row.get("status") or "posted") != "void"), 2)
    patient_balance = _num(bill.get("patient_balance"), _total_from_bill(bill) - _num(bill.get("discount")) - _num(bill.get("hmo_covered")))
    total_amount = _total_from_bill(bill)
    return {
        **bill,
        "total_amount": round(total_amount, 2),
        "amount_paid": amount_paid,
        # nothing is owed on a void bill: what it charged stands on the bill that replaced it (client, 19 Dec 2026)
        "outstanding": 0.0 if bill.get("status") == "void" else round(max(patient_balance - amount_paid, 0.0), 2),
        "patient_due": round(patient_balance, 2),
        "created_at": bill.get("billed_at"),
    }


def _audit(event_type: str, details: dict, user: dict, subject_type: str, subject_id: str | int | None) -> None:
    audit_event(event_type, details, actor_id=user.get("sub"), subject_type=subject_type, subject_id=str(subject_id or ""))


@router.post("/bills", status_code=201)
def create_bill(payload: BillCreate, user=Depends(verify_jwt)):
    if payload.payment_method and payload.payment_method not in PAYMENT_METHODS_ALLOWED | {"mixed"}:
        raise HTTPException(status_code=422, detail="Invalid payment_method")

    bill_number = _generate_bill_number()
    data = payload.model_dump(exclude_none=True)
    data["bill_number"] = bill_number
    data["status"] = "pending"
    data["billed_by"] = user.get("sub") or "system"

    try:
        result = db.table(TABLE_BILLING).insert(data).execute()
    except Exception as exc:
        logger.error("Bill creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create bill")

    bill = (result.data or [data])[0]
    _audit("bill_created", {"bill_number": bill_number, "encounter_id": payload.encounter_id}, user, "bill", bill.get("id"))
    if bill.get("id"):
        post_to_books("BILL", bill["id"], user.get("sub"))
    emit_clinical_event(
        event_type="BILL_GENERATED",
        encounter_id=payload.encounter_id,
        patient_id=payload.patient_id,
        entity_type="bill", entity_id=bill.get("id"),
        performed_by=user.get("sub"),
        event_data={"bill_number": bill_number},
    )
    return {"ok": True, "bill": _bill_with_amounts(bill)}


def _quote_items(encounter_id: int, patient_id: int, items: list[dict], payer: Optional[dict] = None) -> list[dict]:
    """Price each item through the patient's HMO cover."""
    return [
        calculate_coverage(
            CoverageInput(
                patient_id=int(patient_id),
                encounter_id=encounter_id,
                service_id=item.get("service_id"),
                service_code=item.get("service_code"),
                service_name=item["description"],
                category=item.get("category") or "misc",
                quantity=float(item.get("quantity") or 1),
                # no price given and a price-list service: the coverage engine prices it (payer rate or list price)
                unit_price=(None if item.get("unit_price") is None and (item.get("service_id") or item.get("service_code"))
                            else float(item.get("unit_price") or 0)),
                payer=payer,
            )
        )
        for item in items
    ]


def _quotes_for_bill(encounter_id: int, patient_id: int, items: list[dict], payer: Optional[dict] = None) -> list[dict]:
    """The lines of a bill as they will be charged: what the HMO covers and what the patient pays, line by line."""
    quotes = _quote_items(encounter_id, patient_id, items, payer)
    for item, quote in zip(items, quotes):
        if item.get("patient_pays") and (quote.get("insurance") or {}).get("active"):
            item["not_covered"] = True   # the patient pays for this one, the HMO covers the rest
        if item.get("not_covered"):      # the HMO's terms say it does not cover this service: the patient pays it
            quote.update(covered_amount=0.0, patient_amount=quote["gross_amount"], coverage_type="none", coverage_value=0.0,
                         requires_approval=False, approval_required_reason=None)
    return quotes


PATIENT_PAYS = "The patient pays for this one"
HMO_REVIEW_FIELDS = ("hmo_decision", "hmo_decided_by", "hmo_decided_at", "hmo_decision_note", "hmo_approval_status", "hmo_approval_reason",
                     "hmo_approval_requested_by", "hmo_approval_requested_at", "hmo_approval_code", "hmo_approval_decided_by", "hmo_approval_decided_at")


def _item_rows(bill_id, encounter_id: int, patient_id: int, items: list[dict], quotes: list[dict]) -> list[dict]:
    rows = []
    for item, quote in zip(items, quotes):
        service = quote.get("service") or {}
        category = service.get("category") or item.get("category") or "misc"
        ins = quote.get("insurance") or {}
        if item.get("own_price"):
            quote["own_price"] = True
        # staff (RHS) lines are claimed against the staff scheme like an HMO's, but reported as staff
        payer_type = "private" if item.get("not_covered") else item.get("payer_type") or ((ins.get("payer_kind") or "hmo") if ins.get("active") else "private")
        rows.append({
            "billing_id": bill_id,
            "encounter_id": item.get("encounter_id") or encounter_id,      # a monthly bill holds lines from several visits
            "patient_id": patient_id,
            "service_id": service.get("id"),
            "service_code": service.get("service_code") or item.get("service_code"),
            "description": item["description"],
            "category": category,
            "department": _department_for_category(category),
            "payer_type": payer_type,
            "quantity": item.get("quantity") or 1,
            "unit_price": item.get("unit_price") if item.get("unit_price") is not None else (quote.get("service") or {}).get("unit_price", 0),
            "covered_amount": quote.get("covered_amount") or 0,
            "patient_amount": quote.get("patient_amount") or 0,
            "hmo_decision": "not_covered" if item.get("not_covered") else None,
            "hmo_decision_note": None if not item.get("not_covered") else PATIENT_PAYS if item.get("patient_pays") else "Not covered in this HMO's terms",
            "requires_approval": bool(quote.get("requires_approval")),
            "approval_required_reason": quote.get("approval_required_reason"),
            "coverage_rule_id": quote.get("coverage_rule_id"),
            "coverage_snapshot": quote,
            "source": item.get("source"),
            "source_id": str(item["source_id"]) if item.get("source_id") is not None else None,
            **(item.get("hmo_review") or {}),
        })
    return rows


def create_coverage_bill(encounter_id: int, patient_id: int, items: list[dict], user: dict, *, discount: float = 0.0,
                         notes: Optional[str] = None, entity: str = "ROYAN", stage: Optional[str] = None,
                         payer: Optional[dict] = None) -> dict:
    """Create one hospital bill from priced items, each run through the patient's HMO cover, and post it to the
    books of its company (Royan or Scancare). Every bill in the system is created here: at the front desk
    (registration + consultation), when the doctor sends the patient to the cashier (what was ordered), and by the
    cashier. An item's `source` / `source_id` names the order it charges, so nothing is billed twice.
    `payer` ({"insurance": policy or None}) is who pays when that was decided at the counter for this sale (Scancare)."""
    for item in items:          # every line says what was provided (client, 17 Dec 2026)
        if str(item.get("description") or "").strip().lower() in ("", "undefined", "null", "none", "undisclosed", "-"):
            svc = db.table("royan_service_catalog").select("name").eq("id", item["service_id"]).limit(1).execute().data if item.get("service_id") else None
            if not svc:
                raise HTTPException(status_code=422, detail="One line does not say what it is for. Name the test, drug or service, then bill it.")
            item["description"] = svc[0]["name"]
    quotes = _quotes_for_bill(encounter_id, patient_id, items, payer)
    breakdown = billing_breakdown_from_quotes(quotes)
    bill_number = _generate_bill_number(entity)
    bill_data = {
        "encounter_id": encounter_id,
        "patient_id": patient_id,
        "bill_number": bill_number,
        **breakdown,
        "discount": discount,
        "status": "pending",
        "billed_by": user.get("sub") or "system",
        "notes": notes,
        "entity": entity,
        "stage": stage,
    }
    if payer is not None and payer["insurance"]:
        bill_data["hmo_id"] = payer["insurance"]["hmo_id"]   # the books and the claim go to this payer
    elif breakdown["hmo_covered"] > 0:
        bill_data["hmo_id"] = next((q["insurance"]["hmo_id"] for q in quotes if (q.get("insurance") or {}).get("hmo_id")), None)
    try:
        result = db.table(TABLE_BILLING).insert(bill_data).execute()
    except Exception as exc:
        logger.error("Coverage bill creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create coverage-aware bill")
    bill = (result.data or [bill_data])[0]
    bill_id = bill.get("id")

    item_rows = _item_rows(bill_id, encounter_id, patient_id, items, quotes)
    if item_rows:
        db.table(TABLE_BILL_ITEMS).insert(item_rows).execute()

    if any(q.get("requires_approval") for q in quotes):
        db.table(TABLE_BILLING).update({"status": "disputed"}).eq("id", bill_id).execute()
        bill["status"] = "disputed"

    _audit("coverage_bill_created", {"bill_number": bill_number, "items": len(item_rows), "hmo_covered": breakdown["hmo_covered"],
                                     "entity": entity, "stage": stage}, user, "bill", bill_id)
    if bill_id:
        post_to_books("BILL", bill_id, user.get("sub"))
    return {"ok": True, "bill": _bill_with_amounts(bill), "items": item_rows, "coverage_quotes": quotes}


@router.post("/bills/from-encounter", status_code=201)
def create_bill_from_encounter(payload: BillFromEncounterRequest, user=Depends(verify_jwt)):
    encounter = db.table(TABLE_ENCOUNTERS).select("*").eq("id", payload.encounter_id).limit(1).execute()
    if not encounter.data:
        raise HTTPException(status_code=404, detail=f"Encounter {payload.encounter_id} not found")
    enc = encounter.data[0]
    patient_id = payload.patient_id or enc.get("patient_id")
    if not patient_id:
        raise HTTPException(status_code=422, detail="patient_id is required")
    if not payload.items:
        raise HTTPException(status_code=422, detail="At least one bill item is required")
    from src.fin.db import tx as _tx
    from src.services.stage_billing import _at_visit_prices
    with _tx() as conn:                      # a line left at our list price takes the HMO's agreed price
        items = [i.model_dump() for i in payload.items]          # (a line from an order came priced: what the cashier set stands)
        _at_visit_prices(conn, {"id": payload.encounter_id, "patient_id": patient_id}, [i for i in items if not i.get("source")])
    return create_coverage_bill(payload.encounter_id, int(patient_id), items, user,
                                discount=payload.discount, notes=payload.notes)


@router.get("/bills")
def list_bills(
    patient_id: Optional[int] = Query(None),
    encounter_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    entity: Optional[str] = Query(None, description="ROYAN or SCANCARE - each company's own bills"),
    payer: Optional[str] = Query(None, description="hmo or private - the HMO desk's billing queue reads payer=hmo"),
    care: Optional[str] = Query(None, description="ipd or opd - split the cashier's queue into inpatient vs outpatient bills"),
    q: Optional[str] = Query(None, max_length=80, description="name, hospital number, card number, phone, ticket or bill number"),
    clinic: Optional[str] = Query(None, description="specialist, immunisation, antenatal or lab_pharmacy"),
    private_only: bool = Query(False, description="leave out the bills an HMO pays in full"),
    limit: int = Query(50, ge=1, le=500),
    user=Depends(verify_jwt),
):
    # status=open: every bill still to collect (pending, partial, disputed), however old. The cashier's "To collect"
    # used to take the newest 50 bills of any status and keep the open ones, so an unpaid bill from a day earlier
    # dropped off the list while the clinic still showed the patient owing (walkthrough, 9 Dec 2026).
    # status=hmo_to_sign: HMO bills with nothing for the patient to pay, until they sign the claims form.
    # Roy's own bills only: Hope's import (259k+ rows) must never crowd out or pass for a bill to act on.
    # status=hmo_signed / hmo_all: the HMO Claims tab. private_only: the Bills tab, what patients pay (client, 18 Dec 2026).
    hmo = status[4:] if status in ("hmo_to_sign", "hmo_signed", "hmo_all") else None
    if status and status != "open" and not hmo and status not in BILL_STATUS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"Unknown status '{status}'")
    from src.fin.db import q as _q, tx as _tx
    from src.services import cashier_list
    with _tx() as conn:
        # payer and care are worked out from the visit after the rows are read, so more are read when one is set
        ids = cashier_list.find_bills(conn, term=q, clinic=clinic, entity=entity.upper() if entity else None, patient_id=patient_id,
                                      statuses=["pending", "partial", "disputed"] if status == "open" else None if hmo else [status] if status else None,
                                      limit=min(limit * 4, 500) if (payer or care) else limit, to_collect=status == "open", hmo=hmo, private_only=private_only)
        paid: dict = {}
        for p in _q(conn, "SELECT billing_id, amount, status FROM royan_payments WHERE billing_id = ANY(%s)", (ids or [-1],)):
            paid.setdefault(p["billing_id"], []).append(p)
    rows = {r["id"]: r for r in (db.table(TABLE_BILLING).select("*").in_("id", ids).execute().data or [])} if ids else {}
    bills = [_bill_with_amounts(rows[i], paid.get(i, [])) for i in ids if i in rows and (not encounter_id or rows[i].get("encounter_id") == encounter_id)]

    # Attach patient name/MRN so the frontend can show who a bill actually
    # belongs to instead of a bare numeric id — a mismatch here was previously
    # invisible at a glance (see the "wrong patient's billing" bug).
    patient_ids = {b.get("patient_id") for b in bills if b.get("patient_id")}
    if patient_ids:
        patients = (
            db.table(TABLE_PATIENTS)
            .select("id,first_name,last_name,mrn")
            .in_("id", list(patient_ids))
            .execute()
        )
        by_id = {p["id"]: p for p in (patients.data or [])}
        for b in bills:
            p = by_id.get(b.get("patient_id"))
            if p:
                b["patient_name"] = f"{p.get('first_name', '')} {p.get('last_name', '')}".strip()
                b["patient_mrn"] = p.get("mrn")
    _attach_payer(bills)
    if payer in ("hmo", "private"):
        bills = [b for b in bills if b.get("payer_type") == payer]
    if care in ("ipd", "opd"):
        bills = [b for b in bills if b.get("care_type") == care]
    bills = bills[:limit]
    with _tx() as conn:
        cashier_list.describe(conn, bills)
        from src.services.stay_billing import rooms_of
        rooms = rooms_of(conn, list({b["encounter_id"] for b in bills if b.get("care_type") == "ipd" and b.get("encounter_id")}))
        for b in bills:
            b["room"] = rooms.get(b.get("encounter_id"))

    return {"bills": bills, "count": len(bills)}


def _attach_payer(bills: list[dict]) -> None:
    """Who pays each bill: the visit's payer (HMO or private) and the patient's HMO and card number, so a bill
    shows at a glance that it is an HMO patient's - the HMO desk and the cashier both need that."""
    if not bills:
        return
    from src.fin.db import q as _q, tx as _tx
    enc_ids = list({b["encounter_id"] for b in bills if b.get("encounter_id")})
    pat_ids = list({b["patient_id"] for b in bills if b.get("patient_id")})
    with _tx() as conn:
        encs = {r["id"]: r for r in _q(conn, "SELECT e.id, e.payer_type, e.membership_id, e.encounter_type, e.bed_id, sh.name AS scheme_name FROM royan_encounters e LEFT JOIN royan_hmos sh ON sh.id = e.payer_hmo_id WHERE e.id = ANY(%s)",
                                         (enc_ids,))} if enc_ids else {}
        ins = {r["patient_id"]: r for r in _q(conn, """
            SELECT DISTINCT ON (p.id) p.id AS patient_id, COALESCE(h.name, NULLIF(trim(p.hmo_provider), '')) AS hmo_name,
                   COALESCE(i.membership_id, p.hmo_id::text) AS membership_id, (i.id IS NOT NULL) AS has_policy
            FROM royan_patients p
            LEFT JOIN royan_patient_insurance i ON i.patient_id = p.id AND i.status = 'active'
            LEFT JOIN royan_hmos h ON h.id = i.hmo_id
            WHERE p.id = ANY(%s) ORDER BY p.id, i.is_primary DESC NULLS LAST, i.id""", (pat_ids,))} if pat_ids else {}
        # A Scancare sale is paid by whoever was picked at its counter, whatever the patient's record says: read the lines.
        sc_ids = [b["id"] for b in bills if b.get("id") and (b.get("entity") == "SCANCARE" or not b.get("encounter_id"))]
        sold_to = {r["billing_id"]: r for r in _q(conn, """
            SELECT DISTINCT ON (i.billing_id) i.billing_id, i.payer_type, h.name FROM royan_bill_items i
            JOIN royan_billing b ON b.id = i.billing_id LEFT JOIN royan_hmos h ON h.id = b.hmo_id
            WHERE i.billing_id = ANY(%s) AND i.payer_type IS NOT NULL ORDER BY i.billing_id, (i.payer_type = 'private'), i.id""",
                                                   (sc_ids,))} if sc_ids else {}
    for b in bills:
        e = encs.get(b.get("encounter_id")) or {}
        i = ins.get(b.get("patient_id")) or {}
        payer = e.get("payer_type") or ("hmo" if (_num(b.get("hmo_covered"), 0.0) > 0 or i.get("has_policy")) else "private")
        line = sold_to.get(b.get("id")) or {}
        if line.get("payer_type") in ("private", "hmo", "staff"):
            payer = line["payer_type"]
            if line.get("name"):
                i, e = {**i, "hmo_name": line["name"]}, {**e, "scheme_name": line["name"]}
        b["payer_type"] = payer
        # RHS (staff) bills show their staff scheme (ROYAN STAFF...); the scheme is on the visit, else ROYAN STAFF
        b["hmo_name"] = i.get("hmo_name") if payer == "hmo" else (e.get("scheme_name") or "ROYAN STAFF") if payer == "staff" else None
        b["membership_id"] = (e.get("membership_id") or i.get("membership_id")) if payer in ("hmo", "staff") else None
        # Inpatient vs outpatient, so the cashier can split the two billing queues.
        # A bill is inpatient when its encounter was admitted (type set to
        # inpatient) or linked to a bed; everything else is outpatient.
        b["care_type"] = "ipd" if (e.get("encounter_type") == "inpatient" or e.get("bed_id")) else "opd"


def _nursing_so_far(encounter_id: int) -> list:
    """The daily nursing fee on this stay (client, 18 Dec 2026), worked out from the nights like the room charge."""
    from src.services.stay_services import nursing_so_far
    total = nursing_so_far([encounter_id]).get(encounter_id) or 0
    return [{"id": None, "source": "nursing_days", "description": "Nursing fee", "category": "nursing", "quantity": 1, "unit_price": total,
             "total": total, "derived": True}] if total else []


def _derive_room_charges(encounter_id: int, patient_id: int) -> list:
    """Nights in a bed, priced from the bed or its ward.

    DERIVED, not accrued by a nightly job. A cron that misses a night
    under-bills silently and one that double-runs over-bills; computing from
    admitted_at cannot drift from the real length of stay.

    An unpriced ward yields a line at zero with needs_rate set, so the stay is
    visible on the bill and obviously incomplete. Omitting it would hide the
    admission entirely, which is how a patient gets discharged without being
    charged for their bed.
    """
    try:
        beds = (
            db.table(TABLE_BEDS)
            .select("id,ward_id,room_id,bed_number,daily_rate,admitted_at,current_patient_id,current_encounter_id")
            .eq("current_patient_id", patient_id)
            .execute().data or []
        )
    except Exception as exc:
        logger.warning("Room charge lookup failed for patient %s: %s", patient_id, exc)
        return []

    # Prefer the bed tied to THIS encounter; fall back to any bed the patient
    # currently occupies, since older admissions predate encounter linkage.
    bed = next((b for b in beds if str(b.get("current_encounter_id")) == str(encounter_id)), None)
    if not bed and beds:
        bed = beds[0]
    if not bed or not bed.get("admitted_at"):
        return []

    ward = {}
    if bed.get("ward_id"):
        try:
            found = db.table(TABLE_WARDS).select("id,name,daily_rate").eq("id", bed["ward_id"]).limit(1).execute()
            ward = found.data[0] if found.data else {}
        except Exception:
            ward = {}

    room = {}
    if bed.get("room_id"):
        try:
            found = db.table("royan_rooms").select("id,name,daily_rate").eq("id", bed["room_id"]).limit(1).execute()
            room = found.data[0] if found.data else {}
        except Exception:
            room = {}

    # Most specific wins: a bed rate overrides its room, which overrides its
    # ward. Rooms carry the real Royan prices (Room102 = 40,000), so this is
    # normally where the number comes from.
    rate = (
        _num(bed.get("daily_rate"), 0.0)
        or _num(room.get("daily_rate"), 0.0)
        or _num(ward.get("daily_rate"), 0.0)
    )

    try:
        admitted = dt.datetime.fromisoformat(str(bed["admitted_at"]).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return []
    if admitted.tzinfo is None:
        admitted = admitted.replace(tzinfo=dt.timezone.utc)

    # A patient admitted at any point in a day occupies the bed for that night,
    # so the first night counts immediately rather than after 24 hours.
    from src.services.stay_billing import nights_between
    nights = nights_between(admitted, dt.datetime.now(dt.timezone.utc))
    if not nights:   # moved today: tonight is charged at the bed they came from
        return []

    # "First Floor · Room104 bed 2" rather than "First Floor bed 2".
    label = " · ".join(x for x in [ward.get("name"), room.get("name")] if x)
    label = "%s bed %s" % (label or "Ward", bed.get("bed_number") or "")
    return [{
        "id": None,
        "source": "room_charge",
        "source_id": bed["id"],
        "description": "%s — %d night%s" % (label.strip(), nights, "" if nights == 1 else "s"),
        "category": "ward",
        "quantity": nights,
        "unit_price": rate,
        "total": round(rate * nights, 2),
        "charged_at": bed["admitted_at"],
        "derived": True,
        "needs_rate": rate <= 0,
        "ward_name": ward.get("name"),
        "room_name": room.get("name"),
    }]


@router.get("/bills/pending-discounts")
def list_pending_discounts(user=Depends(verify_jwt)):
    """The admin approval queue."""
    try:
        rows = (
            db.table(TABLE_BILLING)
            .select("id,bill_number,patient_id,encounter_id,subtotal,discount,"
                    "discount_reason,discount_requested_by,discount_requested_at,status")
            .eq("discount_status", "pending")
            .order("discount_requested_at")
            .limit(100).execute().data or []
        )
    except Exception:
        return {"bills": [], "count": 0}

    pids = list({r["patient_id"] for r in rows if r.get("patient_id")})
    pmap = {}
    if pids:
        try:
            pts = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", pids).execute()
            pmap = {
                x["id"]: {
                    "name": ("%s %s" % (x.get("first_name", ""), x.get("last_name", ""))).strip(),
                    "mrn": x.get("mrn"),
                }
                for x in pts.data or []
            }
        except Exception:
            pmap = {}
    for r in rows:
        info = pmap.get(r.get("patient_id")) or {}
        r["patient_name"] = info.get("name")
        r["patient_mrn"] = info.get("mrn")
        sub = _num(r.get("subtotal"), 0.0)
        disc = _num(r.get("discount"), 0.0)
        r["discount_pct"] = round(100.0 * disc / sub, 1) if sub > 0 else None

    return {"bills": rows, "count": len(rows)}


@router.get("/bills/{bill_id}")
def get_bill(bill_id: int, user=Depends(verify_jwt)):
    bill = _bill_with_amounts(_get_bill(bill_id))
    payments = db.table(TABLE_PAYMENTS).select("*").eq("billing_id", bill_id).order("received_at", desc=True).execute()
    claims = db.table(TABLE_INSURANCE_CLAIMS).select("*").eq("billing_id", bill_id).execute()
    items = db.table(TABLE_BILL_ITEMS).select("*").eq("billing_id", bill_id).execute()
    # billed_by / received_by hold the user id of whoever was signed in; show their name, not the id.
    pays = payments.data or []
    try:
        people = _people([bill.get("billed_by")] + [p.get("received_by") for p in pays])
    except Exception:
        people = {}
    who = lambda i: (people.get(str(i)) or {}).get("name") or (None if i in (None, "", "system") else str(i))
    bill["billed_by_name"] = "Hope (imported)" if bill.get("billed_by") == "hope_sync" else who(bill.get("billed_by"))
    for p in pays:
        p["received_by_name"] = who(p.get("received_by"))
    # Medicines the pharmacy has not looked at yet: it may still change one (out of stock, another strength), and a
    # change after payment sends the patient back to pay the difference - the cashier is told (client, 11 Dec 2026)
    rx_ids = [int(i["source_id"]) for i in (items.data or []) if i.get("source") == "prescription" and str(i.get("source_id") or "").isdigit()]
    unchecked: list = []
    if rx_ids and bill.get("status") not in ("paid", "void", "waived"):
        try:
            from src.fin.db import q as _q, tx as _tx
            with _tx() as _c:
                unchecked = [r["drug_name"] for r in _q(_c, """SELECT drug_name FROM royan_prescriptions WHERE id = ANY(%s)
                                                               AND status = 'pending' AND modified_at IS NULL""", (rx_ids,))]
        except Exception:
            unchecked = []
    # drugs of this visit the pharmacy has not sent to the cashier yet: the patient goes to the pharmacy first (22 Dec 2026)
    with_pharmacy: list = []
    if bill.get("encounter_id") and bill.get("status") not in ("void",):
        try:
            from src.fin.db import q as _q, tx as _tx
            from src.services.stage_billing import pharmacy_checks_first
            with _tx() as _c:
                if pharmacy_checks_first(_c, bill["encounter_id"]):
                    with_pharmacy = [r["drug_name"] for r in _q(_c, """SELECT p.drug_name FROM royan_prescriptions p
                        WHERE p.encounter_id = %s AND p.external_source IS NULL AND NOT COALESCE(p.is_open, false)
                          AND COALESCE(p.status, 'pending') = 'pending' AND p.price_confirmed_at IS NULL
                          AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                          WHERE i.source = 'prescription' AND i.source_id = p.id::text AND b.status <> 'void')
                        ORDER BY p.id""", (bill["encounter_id"],))]
        except Exception:
            with_pharmacy = []
    stay = None
    if bill.get("encounter_id"):
        from src.fin.db import q1 as _one, tx as _tx
        from src.services.stay_billing import rooms_of
        with _tx() as _c:
            bill["room"] = rooms_of(_c, [bill["encounter_id"]]).get(bill["encounter_id"])
            _e = _one(_c, """SELECT status <> 'discharged' AND external_source IS NULL AS open, bed_id IS NOT NULL OR encounter_type = 'inpatient' AS inpatient,
                                    charges_voided_reason AS cancelled, charges_voided_by AS by, charges_voided_at AS at,
                                    pay_after_care_at, pay_after_care_by, pay_after_care_reason, payer_type AS visit_payer FROM royan_encounters WHERE id = %s""", (bill["encounter_id"],)) or {}
            bill["pay_after_care"] = {"at": _e["pay_after_care_at"], "reason": _e.get("pay_after_care_reason"),
                                      "by": (_people([_e.get("pay_after_care_by")]).get(str(_e.get("pay_after_care_by"))) or {}).get("name") or _e.get("pay_after_care_by")} \
                if _e.get("pay_after_care_at") else None
            bill["visit_payer"] = _e.get("visit_payer")
            bill.update({"visit_open": bool(_e.get("open")), "inpatient": bool(_e.get("inpatient")), "stay_voided": {"reason": _e["cancelled"], "by": (_people([_e.get("by")]).get(str(_e.get("by"))) or {}).get("name") or _e.get("by"), "at": _e["at"]} if _e.get("at") else None})
        # an HMO patient paying this visit themselves: the cashier sees it, and can bill the HMO again (client, 26 Dec 2026)
        from src.services.who_pays import attach as _who_pays
        _w = [{"patient_id": bill.get("patient_id"), "encounter_id": bill["encounter_id"]}]
        _who_pays(_w)
        bill["pays_privately"], bill["hmo_on_file"] = bool(_w[0].get("pays_privately")), _w[0].get("payer_name") if _w[0].get("pays_privately") else None
    if bill.get("encounter_id") and bill.get("status") in ("pending", "partial", "disputed", "paid"):
        from src.services import stay_billing
        stay = stay_billing.rest_of_stay(int(bill["encounter_id"]), bill_id)
    return {"bill": bill, "items": items.data or [], "payments": pays, "claims": claims.data or [],
            "pharmacy_unchecked": unchecked, "with_pharmacy": with_pharmacy, "stay": stay, "replaced_by": _replaced_by(bill) if bill.get("status") == "void" else None}


def _replaced_by(bill: dict) -> Optional[dict]:
    """The bill that now stands for a void one: it charges the same orders, or is the visit's bill made after the join."""
    from src.fin.db import q1 as _q1, tx as _tx
    try:
        with _tx() as conn:
            now = _q1(conn, """SELECT b.id, count(*) AS n FROM royan_bill_items o
                               JOIN royan_bill_items i ON i.source = o.source AND i.source_id = split_part(o.source_id, ':void:', 1)
                               JOIN royan_billing b ON b.id = i.billing_id AND b.status <> 'void' AND b.patient_id = %s
                               WHERE o.billing_id = %s AND o.source_id LIKE '%%:void:%%' GROUP BY b.id ORDER BY n DESC, b.id DESC LIMIT 1""",
                      (bill.get("patient_id"), bill["id"]))
            if not now and bill.get("encounter_id") and str(bill.get("void_reason") or "").startswith("Joined into one bill"):
                now = _q1(conn, """SELECT id FROM royan_billing WHERE encounter_id = %s AND COALESCE(entity, 'ROYAN') = %s AND status <> 'void'
                                   AND id > %s ORDER BY id DESC LIMIT 1""", (bill["encounter_id"], bill.get("entity") or "ROYAN", bill["id"]))
    except Exception as exc:
        logger.warning("Replacing bill of %s not found: %s", bill.get("id"), exc)
        return None
    if not now:
        return None
    b = _bill_with_amounts(_get_bill(int(now["id"])))
    return {k: b.get(k) for k in ("id", "bill_number", "status", "patient_due", "amount_paid", "outstanding")}


def _cheque_check(method: Optional[str], reference: Optional[str], patient_id: Any, confirmed: bool) -> None:
    """A cheque needs its number, and the same cheque for another patient is confirmed first (client, 23 Dec 2026)."""
    if (method or "").lower() != "cheque":
        return
    from src.fin.db import tx as _fin_tx
    from src.fin import cheques
    with _fin_tx() as _c:
        why = cheques.problem(_c, method, reference, patient_id, confirmed)
    if why:
        raise HTTPException(status_code=409 if "already taken" in why else 422, detail=why)


@router.post("/bills/{bill_id}/payment")
def record_payment(bill_id: int, payload: PaymentCreate, user=Depends(verify_jwt)):
    bill = _get_bill(bill_id)
    if bill["status"] in ("paid", "waived", "written_off", "void"):
        raise HTTPException(status_code=409, detail=f"Bill is already '{bill['status']}'")
    if payload.payment_method not in PAYMENT_METHODS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"payment_method must be one of {sorted(PAYMENT_METHODS_ALLOWED)}")
    _cheque_check(payload.payment_method, payload.reference or payload.reference_number, bill["patient_id"], payload.confirm_cheque)
    # A discount still under review changes what the patient owes, so taking
    # money now means taking the wrong amount. Enforced here rather than by
    # hiding the button, since the bill is reachable from several screens.
    if bill.get("discount_status") == "pending":
        raise HTTPException(
            status_code=409,
            detail="This bill has a discount waiting for admin approval. It cannot be settled until that is decided.",
        )

    # Paying from the patient's prepaid card draws down their advance credit in Roy Books.
    # Guard it here so a card payment can never exceed the balance (the books posting then
    # allocates that existing credit to this bill — see fin/wallet.py + fin/integrations.py).
    if payload.payment_method == "wallet":
        if (bill.get("entity") or "ROYAN") != "ROYAN":
            raise HTTPException(status_code=409, detail=f"The patient card is for hospital services; a {_COMPANY_NAME.get(bill.get('entity'), 'Scancare')} bill is paid directly.")
        from src.fin.db import tx as _fin_tx
        from src.fin.context import resolve_entity as _resolve_entity
        from src.fin import wallet as _wallet
        try:
            with _fin_tx() as _c:
                _bal = _wallet.balance(_c, _resolve_entity(_c, None), bill["patient_id"])
        except Exception as exc:
            logger.error("Wallet balance check failed: %s", exc)
            raise HTTPException(status_code=500, detail="Could not read the patient's card balance")
        if _bal < payload.amount:
            raise HTTPException(status_code=409,
                                detail=f"The patient's card balance is ₦{_bal:,.2f} — not enough to pay ₦{float(payload.amount):,.2f}.")

    data = {
        "billing_id": bill_id,
        "patient_id": bill["patient_id"],
        "amount": payload.amount,
        "payment_method": payload.payment_method,
        "reference": payload.reference or payload.reference_number,
        "notes": payload.notes,
        "received_by": user.get("sub") or "system",
        # The hospital's own sequential record of money received. Distinct from
        # `reference`, which is the PAYER's number (transfer ref, POS slip) and
        # is neither unique nor ours to cite in an audit.
        "receipt_number": _generate_receipt_number(bill.get("entity") or "ROYAN"),
    }
    result = None
    for attempt in range(5):
        try:
            result = db.table(TABLE_PAYMENTS).insert(data).execute()
            break
        except Exception as exc:
            # A receipt number already used (numbers issued before the counter committed, see local_db.RPCQuery):
            # take the next one rather than turn the cashier away.
            if "uq_payments_receipt_number" in str(exc) and attempt < 4:
                logger.warning("Receipt number %s already used; taking the next", data.get("receipt_number"))
                data["receipt_number"] = _generate_receipt_number(bill.get("entity") or "ROYAN")
                continue
            logger.error("Payment insert failed for bill %s: %s", bill_id, exc)
            raise HTTPException(status_code=500, detail="Failed to record payment")

    new_status = _refresh_bill_status(bill_id)

    _audit("payment_recorded", {"amount": payload.amount, "method": payload.payment_method, "bill_status": new_status}, user, "bill", bill_id)
    payment_row = (result.data or [{}])[0]
    if payment_row.get("id"):
        post_to_books("PAYMENT", payment_row["id"], user.get("sub"))
    emit_clinical_event(
        event_type="PAYMENT_RECEIVED",
        encounter_id=bill.get("encounter_id"),
        patient_id=bill.get("patient_id"),
        entity_type="bill", entity_id=bill_id,
        performed_by=user.get("sub"),
        event_data={"amount": payload.amount, "method": payload.payment_method, "bill_status": new_status},
    )
    return {"ok": True, "payment": (result.data or [data])[0], "bill_status": new_status}


@router.post("/bills/{bill_id}/payments")
def record_payments_together(bill_id: int, payload: PaymentsTogether, user=Depends(verify_jwt)):
    """One payment made in more than one way: part cash, part POS or transfer (Scancare, 21 Dec 2026). Each way is a payment
    of its own, so the end of day and the books count it where it belongs; they print on one receipt. The parts are checked
    before the first one is recorded, so half a payment is never left behind."""
    bill = _get_bill(bill_id)
    if bill["status"] in ("paid", "waived", "written_off", "void"):
        raise HTTPException(status_code=409, detail=f"Bill is already '{bill['status']}'")
    if any(p.payment_method not in ("cash", "pos", "transfer", "card", "cheque", "wallet") for p in payload.parts):
        raise HTTPException(status_code=422, detail="Choose how each part was paid: cash, POS, transfer, cheque or the patient card.")
    for p in payload.parts:     # every cheque is checked before the first part is recorded
        _cheque_check(p.payment_method, p.reference, bill["patient_id"], payload.confirm_cheque)
    if sum(p.payment_method == "wallet" for p in payload.parts) > 1:
        raise HTTPException(status_code=422, detail="Put the patient card on one line only.")
    before = db.table(TABLE_PAYMENTS).select("amount,status").eq("billing_id", bill_id).execute().data or []
    owed = round(_num(bill.get("patient_balance")) - sum(_num(p.get("amount")) for p in before if (p.get("status") or "posted") != "void"), 2)
    total = round(sum(p.amount for p in payload.parts), 2)
    if total > owed + 0.01:
        raise HTTPException(status_code=409, detail=f"The parts add up to \u20a6{total:,.2f}, more than the \u20a6{owed:,.2f} to pay.")
    # the patient card first: once the bill itself is in order, it is the only one that can still be refused
    done = [record_payment(bill_id, PaymentCreate(amount=p.amount, payment_method=p.payment_method, reference=p.reference, notes=payload.notes,
                                                  confirm_cheque=payload.confirm_cheque), user)
            for p in sorted(payload.parts, key=lambda p: p.payment_method != "wallet")]
    ids = [d["payment"]["id"] for d in done if d["payment"].get("id")]
    if ids:
        db.table(TABLE_PAYMENTS).update({"paid_with": ids[0]}).in_("id", ids).execute()
    return {"ok": True, "payment": done[0]["payment"], "payments": [d["payment"] for d in done], "bill_status": done[-1]["bill_status"]}


def _refresh_bill_status(bill_id: int) -> str:
    """A bill's status from the receipts that stand (voided ones do not count): paid, partial or pending."""
    bill = _get_bill(bill_id)
    if bill["status"] in ("waived", "written_off", "void"):
        return bill["status"]
    rows = db.table(TABLE_PAYMENTS).select("amount,status").eq("billing_id", bill_id).execute().data or []
    total_paid = sum(_num(p.get("amount")) for p in rows if (p.get("status") or "posted") != "void")
    balance = _num(bill.get("patient_balance"))
    new_status = "paid" if total_paid >= balance and total_paid > 0 else "partial" if total_paid > 0 else (
        "disputed" if bill["status"] == "disputed" else "pending")
    update: dict = {"status": new_status, "paid_at": dt.datetime.now(dt.timezone.utc).isoformat() if new_status == "paid" else None}
    db.table(TABLE_BILLING).update(update).eq("id", bill_id).execute()
    return new_status


class VoidRequest(BaseModel):
    reason: str = Field(..., min_length=3)


@router.post("/payments/{payment_id}/void")
def void_payment(payment_id: int, payload: VoidRequest, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """Void a receipt keyed wrongly (wrong amount, method or patient). The bill goes back to what the remaining
    receipts cover, Roy Books voids its receipt, and the correct receipt can then be recorded."""
    rows = db.table(TABLE_PAYMENTS).select("*").eq("id", payment_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Payment not found")
    p = rows[0]
    if (p.get("status") or "posted") == "void":
        raise HTTPException(status_code=409, detail="This receipt is already void")
    if p.get("external_source"):
        raise HTTPException(status_code=409, detail="A receipt imported from Hope is history and cannot be voided here")
    if (p.get("payment_method") or "") in ("waiver", "hmo"):
        raise HTTPException(status_code=409, detail="A waiver or HMO transfer is corrected with the correction pen on the bill")
    db.table(TABLE_PAYMENTS).update({"status": "void", "voided_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                                     "voided_by": user.get("email") or user.get("sub"), "void_reason": payload.reason}).eq("id", payment_id).execute()
    status = _refresh_bill_status(int(p["billing_id"])) if p.get("billing_id") else None
    _audit("payment_voided", {"receipt": p.get("receipt_number"), "amount": p.get("amount"), "reason": payload.reason}, user,
           "bill", p.get("billing_id"))
    books = post_to_books("PAYMENT_VOID", payment_id, user.get("sub"))
    return {"ok": True, "payment_id": payment_id, "bill_status": status, "books": books}


@router.post("/payments/{payment_id}/from-card")
def payment_from_card(payment_id: int, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """The deposit was received again as cash, POS or a transfer when the bill was settled (client, 19 Dec 2026): that
    receipt is voided and the same sum taken from the patient card, so the money is counted once."""
    from src.fin import wallet as _wallet
    from src.fin.context import resolve_entity as _resolve_entity
    from src.fin.db import tx as _fin_tx
    p = (db.table(TABLE_PAYMENTS).select("*").eq("id", payment_id).limit(1).execute().data or [None])[0]
    if not p or not p.get("billing_id"):
        raise HTTPException(status_code=404, detail="Payment not found")
    if (p.get("status") or "posted") == "void" or p.get("external_source") or (p.get("payment_method") or "") in ("wallet", "waiver", "hmo"):
        raise HTTPException(status_code=409, detail="Only a standing cash, POS or transfer receipt can be moved to the patient card")
    bill = _get_bill(int(p["billing_id"]))
    if (bill.get("entity") or "ROYAN") != "ROYAN":
        raise HTTPException(status_code=409, detail=f"The patient card is for hospital services; a {_COMPANY_NAME.get(bill.get('entity'), 'Scancare')} bill is paid directly.")
    if bill["status"] in ("void", "waived", "written_off") or bill.get("discount_status") == "pending":
        raise HTTPException(status_code=409, detail="This bill cannot take a payment now")
    amount = _num(p.get("amount"))
    with _fin_tx() as conn:
        on_card = float(_wallet.balance(conn, _resolve_entity(conn, None), bill["patient_id"]))
    if on_card + 0.001 < amount:
        raise HTTPException(status_code=409, detail=f"The card has ₦{on_card:,.2f}, less than this receipt of ₦{amount:,.2f}. "
                            "Void the receipt, take the card's money as part payment, then receive the rest.")
    void_payment(payment_id, VoidRequest(reason="It was the deposit: taken from the patient card"), user)
    return record_payment(bill["id"], PaymentCreate(amount=p["amount"], payment_method="wallet",
                                                    notes=f"In place of receipt {p.get('receipt_number') or payment_id}"), user)


@router.post("/bills/{bill_id}/void")
def void_bill(bill_id: int, payload: VoidRequest, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """Void a bill raised wrongly (nothing paid on it). Roy Books voids its invoice(s), and the orders it charged can
    be billed again (Send to cashier) - which is how a bill is corrected: void and re-raise."""
    bill = _get_bill(bill_id)
    if bill["status"] == "void":
        raise HTTPException(status_code=409, detail="This bill is already void")
    paid = [p for p in (db.table(TABLE_PAYMENTS).select("id,status").eq("billing_id", bill_id).execute().data or [])
            if (p.get("status") or "posted") != "void"]
    if paid:
        raise HTTPException(status_code=409, detail="Receipts are recorded on this bill - void them first, then void the bill")
    db.table(TABLE_BILLING).update({"status": "void", "voided_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                                    "voided_by": user.get("email") or user.get("sub"), "void_reason": payload.reason}).eq("id", bill_id).execute()
    # free the orders this bill charged so they can be billed again
    for it in db.table(TABLE_BILL_ITEMS).select("id,source,source_id").eq("billing_id", bill_id).execute().data or []:
        if it.get("source") and it.get("source_id") and ":void:" not in str(it["source_id"]):
            db.table(TABLE_BILL_ITEMS).update({"source_id": f"{it['source_id']}:void:{bill_id}"}).eq("id", it["id"]).execute()
    _audit("bill_voided", {"bill_number": bill.get("bill_number"), "reason": payload.reason}, user, "bill", bill_id)
    books = post_to_books("BILL_VOID", bill_id, user.get("sub"))
    return {"ok": True, "bill_id": bill_id, "books": books}


class NoRegistration(BaseModel):
    reason: Optional[str] = None


@router.post("/bills/{bill_id}/no-registration")
def take_off_registration(bill_id: int, payload: Optional[NoRegistration] = None,
                          user=Depends(require_role("admin", "finance", "management", "cashier", "receptionist", "ops"))):
    """The registration fee comes off a bill not yet paid, for any patient, on any visit, whenever the hospital decides
    (client, 22 Dec 2026: "any scenario, whenever you want to"). The rest of the bill stays; it is never charged again
    on a later visit; who took it off is in the audit log. Money already received: the cashier voids the receipt first."""
    bill = _get_bill(bill_id)
    if bill["status"] in ("void", "paid", "waived", "written_off"):
        raise HTTPException(status_code=409, detail=f"This bill is {str(bill['status']).replace('_', ' ')}; the registration fee cannot come off it")
    lines = db.table(TABLE_BILL_ITEMS).select("id,quantity,source,unit_price,gross_amount").eq("billing_id", bill_id).order("id").execute().data or []
    reg = [i for i in lines if i.get("source") == "registration"]
    if not reg:
        raise HTTPException(status_code=404, detail="There is no registration fee on this bill")
    paid = [p for p in (db.table(TABLE_PAYMENTS).select("id,status").eq("billing_id", bill_id).execute().data or [])
            if (p.get("status") or "posted") != "void"]
    if paid:
        raise HTTPException(status_code=409, detail="Money has been received on this bill - the cashier voids the receipt first, then the registration fee can come off")
    why = ((payload.reason if payload else None) or "").strip() or "Registration fee not charged"
    keep = {int(i["id"]): float(i.get("quantity") or 1) for i in lines if i.get("source") != "registration"}
    if keep:
        new_bill = revise_bill(bill_id, BillReviseRequest(keep=keep, leave_off=True, reason=why), user).get("bill")
    else:
        void_bill(bill_id, VoidRequest(reason=why), user)
        new_bill = None
    _audit("registration_not_charged", {"bill_number": bill.get("bill_number"), "patient_id": bill.get("patient_id"),
                                        "amount": sum(_num(i.get("gross_amount") or i.get("unit_price")) for i in reg), "reason": why},
           user, "bill", bill_id)
    return {"ok": True, "old_bill_id": bill_id, "bill": new_bill}


@router.post("/encounters/{encounter_id}/cancel-stay")
def cancel_stay(encounter_id: int, payload: VoidRequest, user=Depends(require_role("admin", "finance", "management"))):
    """"Void all and discharge": nothing more is charged on the stay (or visit) and it ends now. What was not paid is voided
    and never billed again, the patient is discharged and the bed is free (client, 21 Dec 2026). Voiding a bill only corrects
    it: Discharge billed the stay again. What was already paid stays as it is, with its receipt (the consultation paid before
    admission stopped the whole action, 21 Dec 2026): the rest of a part-paid bill is written off, and a bill claimed from
    the HMO stays with its claim. The clinical record stays, and drugs already given stay out of stock."""
    from src.fin.db import ex, q, q1, tx
    who = (_people([user.get("sub"), user.get("email")]).get(str(user.get("sub"))) or {}).get("name") or user.get("email") or user.get("sub")
    reason = payload.reason.strip()
    with tx() as conn:
        enc = q1(conn, """SELECT e.id, e.patient_id, e.status, e.bed_id, e.queue_number, e.external_source, p.mrn,
                                 concat_ws(' ', p.first_name, p.last_name) AS patient_name
                          FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id WHERE e.id = %s FOR UPDATE OF e""", (encounter_id,))
        if not enc:
            raise HTTPException(status_code=404, detail="Visit not found")
        if enc["external_source"]:
            raise HTTPException(status_code=409, detail="A visit from the old software is history and cannot be cancelled here")
        # said first, so nothing can bill the stay again while its bills are being voided
        ex(conn, """UPDATE royan_encounters SET charges_voided_at = now(), charges_voided_by = %s, charges_voided_reason = %s WHERE id = %s""",
           (who, reason[:500], encounter_id))
        ex(conn, "UPDATE royan_emergencies SET visit_billed = true WHERE encounter_id = %s AND NOT visit_billed", (encounter_id,))
        bills = q(conn, """
            SELECT b.id, b.bill_number, COALESCE(b.hmo_covered, 0) AS hmo, COALESCE(pm.paid, 0) AS paid, COALESCE(pm.n, 0) AS receipts,
                   GREATEST(COALESCE(b.patient_balance, b.subtotal - COALESCE(b.discount, 0) - COALESCE(b.hmo_covered, 0), 0) - COALESCE(pm.paid, 0), 0) AS owed,
                   EXISTS (SELECT 1 FROM royan_insurance_claims c WHERE c.billing_id = b.id AND COALESCE(c.status, '') NOT IN ('rejected', 'draft')) AS claimed
            FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid, COUNT(*) AS n FROM royan_payments
                 WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') pm ON true
            WHERE b.encounter_id = %s AND b.status NOT IN ('void', 'waived', 'written_off') ORDER BY b.id""", (encounter_id,))
    voided, written, kept = [], [], []
    for b in bills:
        line = {"bill_id": b["id"], "bill_number": b["bill_number"], "paid": float(b["paid"]), "owed": float(b["owed"])}
        if not b["receipts"] and not b["claimed"]:      # the normal way, so Roy Books reverses each invoice
            void_bill(b["id"], VoidRequest(reason=f"Voided with the stay: {reason}"[:200]), user)
            voided.append(line)
        elif float(b["owed"]) > 0.009 and not b["claimed"] and float(b["hmo"]) <= 0.009:
            write_off_bill(b["id"], user)               # part paid: the money stays, the rest is not asked for
            written.append(line)
        else:
            kept.append({**line, "why": "claimed from the HMO" if b["claimed"] else "paid"})
    with tx() as conn:
        if enc["status"] != "discharged":
            ex(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = now(), discharge_by = %s, updated_at = now(),
                               discharge_summary = COALESCE(NULLIF(trim(discharge_summary), ''), %s) WHERE id = %s""",
               (user.get("sub") or "system", f"Bills voided and discharged: {reason}"[:1000], encounter_id))
        beds = ex(conn, """UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL, admitted_at = NULL,
                                  notes = NULL, updated_at = now() WHERE current_encounter_id = %s""", (encounter_id,))
        ex(conn, "UPDATE royan_appointments SET status = 'completed' WHERE encounter_id = %s AND status IN ('arrived', 'booked', 'confirmed')", (encounter_id,))
    off = round(sum(x["owed"] for x in voided + written), 2)
    _audit("stay_voided_and_discharged", {"by": who, "patient_id": enc["patient_id"], "mrn": enc["mrn"], "queue_number": enc["queue_number"], "reason": reason,
                                          "amount_not_charged": off, "voided": voided, "written_off": written, "kept": kept, "beds_freed": beds},
           user, "encounter", encounter_id)
    try:        # finance, management and admin are told each time, so it is never done quietly
        from src.services.staff_workspace import notify
        numbers = ", ".join(x["bill_number"] for x in voided + written) or "no unpaid bill"
        with tx() as conn:
            people = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]", (["admin", "finance", "management"],))]
            notify(conn, people, "system", "info", f"Bills voided and patient discharged: {enc['patient_name']} ({enc['mrn']})",
                   f"By {who}. \u20a6{off:,.2f} not charged ({numbers}). Reason: {reason}", link_type="url",
                   link_id=f"/hospital/billing?status=all&q={enc['mrn']}", actor=str(user.get("sub") or "") or None)
    except Exception:
        logger.exception("Telling finance about the voided stay %s failed", encounter_id)
    try:
        from src.services.hope_inpatients import close_stay
        close_stay(encounter_id)
        from src.services.realtime import realtime_hub
        realtime_hub.publish("encounter_updates", {"event": "encounter_discharged", "encounter_id": encounter_id, "queue_number": enc["queue_number"]})
    except Exception as exc:
        logger.warning("After voiding stay %s: %s", encounter_id, exc)
    invalidate_cache_tags("billing", "hospital", "wards", "queue", "patient_flow", "encounters", "executive", f"patient:{enc['patient_id']}")
    return {"ok": True, "encounter_id": encounter_id, "bills_voided": len(voided), "beds_freed": beds, "not_charged": off,
            "voided": voided, "written_off": written, "kept": kept}


class BillReviseRequest(BaseModel):
    keep: dict[int, float] = Field(default_factory=dict, description="bill item id -> quantity to keep")
    add: list[BillItemInput] = Field(default_factory=list)
    prices: dict[int, float] = Field(default_factory=dict, description="bill item id -> the price the cashier typed")
    names: dict[int, str] = Field(default_factory=dict, description="bill item id -> what it is called on the bill")
    leave_off: bool = Field(False, description="what was taken off is not to be charged: it does not come back on a later bill")
    own_prices: bool = Field(False, description="the patient now pays for the visit: every line at our own list price, not the HMO's")
    reason: Optional[str] = None


def _own_price(i: dict) -> bool:
    return bool(isinstance(i.get("coverage_snapshot"), dict) and i["coverage_snapshot"].get("own_price"))


def line_again(i: dict) -> dict:
    """A bill line as it is raised again on another bill: the same order, price, visit and decision on who pays."""
    return {"service_id": i["service_id"], "service_code": i["service_code"], "description": i["description"], "category": i["category"] or "misc",
            "quantity": float(i["quantity"]),
            "unit_price": None if not float(i["unit_price"]) and i["service_id"] and i["payer_type"] != "staff" else float(i["unit_price"]),
            "payer_type": "staff" if i["payer_type"] == "staff" else None, "source": i["source"], "source_id": i["source_id"],
            "own_price": _own_price(i),
            "encounter_id": i.get("encounter_id"), "not_covered": i["hmo_decision"] == "not_covered",
            "hmo_review": {k: i.get(k) for k in HMO_REVIEW_FIELDS} if i.get("hmo_decision") or i.get("hmo_approval_status") else None}


def _lines_moved(old_ids: list[int], new_bill_id: int) -> None:
    """Lines raised again on another bill, in the same order: vaccines already given stay tied to the line that pays for
    them, and the HMO desk's decisions follow the line they were made on."""
    from src.fin.db import ex as _ex, tx as _tx
    new_lines = db.table(TABLE_BILL_ITEMS).select("id").eq("billing_id", new_bill_id).order("id").execute().data or []
    with _tx() as conn:
        for old_id, line in zip(old_ids, new_lines):
            _ex(conn, "UPDATE royan_immunisation SET bill_item_id = %s WHERE bill_item_id = %s", (line["id"], old_id))
            _ex(conn, "UPDATE royan_hmo_service_reviews SET bill_item_id = %s, billing_id = %s WHERE bill_item_id = %s", (line["id"], new_bill_id, old_id))


@router.post("/bills/{bill_id}/revise", status_code=201)
def revise_bill(bill_id: int, payload: BillReviseRequest,
                user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """The cashier changes what is on an unpaid bill (e.g. the patient can pay for 2 of the 4 tests): lines are
    removed, renamed, quantities and prices changed or lines added, and the total follows (client, 19 Dec 2026: the
    cashier changes the bill as needed; a lower price or a line not charged needs a reason, kept in the audit). Done as void-and-re-raise so the books stay
    right: the old bill is voided with its invoices, and a corrected bill is raised. Lines taken off go back to
    "not billed yet", so they can be paid for later. Drug lines at N0 are re-priced from the pharmacy price list."""
    from src.fin.db import tx as _tx
    from src.services.stage_billing import _drug_price
    bill = _get_bill(bill_id)
    if bill["status"] in ("void", "paid"):
        raise HTTPException(status_code=409, detail=f"This bill is {bill['status']} and cannot be changed")
    paid = [p for p in (db.table(TABLE_PAYMENTS).select("id,status").eq("billing_id", bill_id).execute().data or [])
            if (p.get("status") or "posted") != "void"]
    if paid:
        raise HTTPException(status_code=409, detail="Money has been received on this bill - void the receipt first, or bill the rest separately")
    old = db.table(TABLE_BILL_ITEMS).select("*").eq("billing_id", bill_id).order("id").execute().data or []
    items: list[dict] = []
    kept: list[int] = []
    from src.services.bill_left_off import BY_THE_DAY
    changes: list[str] = []
    off: list[tuple[dict, float]] = []          # what is taken off, and how many
    lower = False
    for it in old:
        i, was, now = int(it["id"]), float(it.get("quantity") or 1), float(payload.keep.get(int(it["id"])) or 0)
        new_price, old_price = payload.prices.get(i), _num(it.get("unit_price"))
        if new_price is not None and new_price < 0:
            raise HTTPException(status_code=422, detail="A price cannot be below zero")
        if now < was:
            if it.get("source") and it.get("source_id") and (now <= 0 or it["source"] in BY_THE_DAY):
                off.append((it, was - max(now, 0)))
            changes.append(f"{it['description']}: {'taken off' if now <= 0 else f'{was:g} to {now:g}'}")
        elif now > was:
            changes.append(f"{it['description']}: {was:g} to {now:g}")
        if now > 0 and new_price is not None and abs(new_price - old_price) > 0.001:
            changes.append(f"{it['description']}: price {old_price:,.2f} to {new_price:,.2f}")
            lower = lower or new_price < old_price
    if (lower or (payload.leave_off and off)) and len((payload.reason or "").strip()) < 3:
        raise HTTPException(status_code=422, detail="Say why: a price is lower, or something is not charged.")
    # a price typed on a line, or a line added with a price nobody's list gives: an admin or Can change prices (22 Dec 2026)
    if any("price " in c for c in changes) or any(a.own_price or (a.service_id is None and (a.unit_price or 0) > 0) for a in payload.add):
        from src.services.grants import require_prices
        require_prices(user)
    changes += [f"added {a.description} x {a.quantity:g} at {a.unit_price:,.2f}" for a in payload.add]
    with _tx() as conn:
        for it in old:
            qty = payload.keep.get(int(it["id"]))
            if not qty or qty <= 0:
                continue
            typed = payload.prices.get(int(it["id"]))
            typed = typed if typed is not None and abs(typed - _num(it.get("unit_price"))) > 0.001 else None
            kept.append(int(it["id"]))
            price = _num(it.get("unit_price"))
            if price <= 0 and it.get("source") == "prescription":
                rx = db.table("royan_prescriptions").select("formulary_id,drug_name").eq("id", str(it.get("source_id")).split(":")[0]).limit(1).execute().data
                price = _drug_price(conn, (rx[0] if rx else {}).get("formulary_id"), (rx[0] if rx else {}).get("drug_name") or it.get("description") or "")
            # A N0 line from the price list (billed before the service had a price) takes today's price
            # (walkthrough, 9 Dec 2026: "General Consultation x 2 - no price"). None lets the coverage engine price it.
            if price <= 0 and it.get("service_id") and it.get("payer_type") != "staff":
                price = None
            mine = typed is not None or _own_price(it)
            if mine:
                price = typed if typed is not None else _num(it.get("unit_price"))
            name = (payload.names.get(int(it["id"])) or "").strip()[:300] or it["description"]
            if not (payload.names.get(int(it["id"])) or "").strip() and it.get("source") in BY_THE_DAY and float(qty) != float(it.get("quantity") or 1) and " - " in name:
                name = f"{name.rsplit(' - ', 1)[0]} - {float(qty):g} {'night' if it['source'] == 'room_nights' else 'day'}{'' if float(qty) == 1 else 's'}"
            items.append({"service_id": it.get("service_id"), "service_code": it.get("service_code"), "description": name, "own_price": mine,
                          "category": it.get("category") or "misc", "quantity": qty, "unit_price": price,
                          "payer_type": it.get("payer_type") if it.get("payer_type") == "staff" else None,
                          "source": it.get("source"), "source_id": it.get("source_id"), "encounter_id": it.get("encounter_id"),
                          # who pays was already decided on this line: a corrected bill keeps it
                          "not_covered": it.get("hmo_decision") == "not_covered",
                          "hmo_review": {k: it.get(k) for k in HMO_REVIEW_FIELDS} if it.get("hmo_decision") or it.get("hmo_approval_status") else None})
        for a in payload.add:
            d = a.model_dump()
            if d.get("source") == "prescription" and not d.get("unit_price"):
                rx = db.table("royan_prescriptions").select("formulary_id,drug_name").eq("id", str(d.get("source_id"))).limit(1).execute().data
                d["unit_price"] = _drug_price(conn, (rx[0] if rx else {}).get("formulary_id"), (rx[0] if rx else {}).get("drug_name") or d["description"])
            items.append(d)
    if not items:
        raise HTTPException(status_code=422, detail="A bill needs at least one line. To cancel it entirely, void it.")
    if payload.own_prices:      # an HMO patient who now pays privately: our own prices, as any private patient (client, 26 Dec 2026)
        from src.services.coverage import at_own_prices
        with _tx() as conn:
            at_own_prices(conn, [i for i in items if not i.get("own_price")])
    if (bill.get("entity") or "ROYAN") in ("ROYAN", "UROLOGY") and bill.get("encounter_id"):     # an HMO's lines at the HMO's own prices
        from src.services.stage_billing import _at_visit_prices
        with _tx() as conn:
            _at_visit_prices(conn, {"id": bill["encounter_id"], "patient_id": bill["patient_id"]}, [i for i in items if not i.get("own_price")])
    reason = (payload.reason or "").strip() or "lines changed at the cashier"
    void_bill(bill_id, VoidRequest(reason=f"Revised: {reason}"), user)
    from src.services import bill_left_off
    with _tx() as conn:
        for i in items:
            if i.get("left_off") and i.get("source") and bill.get("encounter_id"):
                bill_left_off.put_back(conn, int(bill["encounter_id"]), i)
        for it, n in off if payload.leave_off else []:
            if it.get("encounter_id") or bill.get("encounter_id"):
                bill_left_off.leave(conn, int(it.get("encounter_id") or bill["encounter_id"]), it, n, reason, str(user.get("email") or user.get("sub") or ""))
        # a test the patient will not pay for leaves the lab too, if the lab has not started it (lab, 23 Dec 2026);
        # put back on the bill, it is back on the lab's list
        bill_left_off.follow_lab(conn, [it for it, _n in (off if payload.leave_off else [])], [i for i in items if i.get("left_off")], reason)
    # the kept lines charge the same orders as before: undo the void's ':void:' tag on the new lines
    for i in items:
        if i.get("source_id") and ":void:" in str(i["source_id"]):
            i["source_id"] = str(i["source_id"]).split(":void:")[0]
    # an approved or pending discount moves to the corrected bill (if it still fits under the new total)
    discount = _num(bill.get("discount")) if bill.get("discount_status") in ("approved", "pending") else 0.0
    out = create_coverage_bill(bill.get("encounter_id"), int(bill["patient_id"]), items, user,
                               discount=0.0, notes=bill.get("notes"), entity=bill.get("entity") or "ROYAN", stage=bill.get("stage"))
    new_id = out["bill"].get("id")
    if new_id and kept:
        _lines_moved(kept, new_id)
    if new_id and bill.get("monthly_bill_at"):
        db.table(TABLE_BILLING).update({"monthly_bill_at": str(bill["monthly_bill_at"])}).eq("id", new_id).execute()
    if new_id and discount > 0 and discount <= _num(out["bill"].get("subtotal")):
        db.table(TABLE_BILLING).update({k: bill.get(k) for k in ("discount", "discount_status", "discount_reason",
                                        "discount_requested_by", "discount_decided_by", "discount_decided_at",
                                        "discount_decision_note") if k in bill}).eq("id", new_id).execute()
        if bill.get("discount_status") == "approved":
            post_to_books("BILL_DISCOUNT", new_id, user.get("sub"))
    _audit("bill_revised", {"from": bill.get("bill_number"), "to": out["bill"].get("bill_number"), "reason": reason,
                            "lines": len(items), "changes": changes[:60]}, user, "bill", new_id)
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "old_bill_id": bill_id, "bill": _bill_with_amounts(_get_bill(new_id)) if new_id else out["bill"]}


@router.get("/bills/{bill_id}/addable")
def bill_addable_lines(bill_id: int, user=Depends(verify_jwt)):
    """What the cashier can put back on this bill: the visit's orders not on any live bill yet (same company), and what
    was left off for good (`left_off`). An admitted patient's nights and nursing too."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services.stage_billing import unbilled_order_items
    from src.services.stay_billing import unbilled
    bill = _get_bill(bill_id)
    if not bill.get("encounter_id"):
        return {"items": []}
    with _tx() as conn:
        enc = _q1(conn, "SELECT encounter_type, bed_id FROM royan_encounters WHERE id = %s", (bill["encounter_id"],)) or {}
        groups = (unbilled if _encounter_admitted(enc) else unbilled_order_items)(conn, int(bill["encounter_id"]), True)
    return {"items": groups.get(bill.get("entity") or "ROYAN") or []}


@router.post("/bills/{bill_id}/waive")
def waive_bill(bill_id: int, user=Depends(require_role("admin"))):
    bill = _get_bill(bill_id)
    if bill["status"] in ("paid", "waived"):
        raise HTTPException(status_code=409, detail=f"Bill already '{bill['status']}'")
    db.table(TABLE_BILLING).update({"status": "waived"}).eq("id", bill_id).execute()
    _audit("bill_waived", {}, user, "bill", bill_id)
    post_to_books("BILL_WAIVER", bill_id, user.get("sub"))
    return {"ok": True, "bill_id": bill_id, "status": "waived"}


@router.post("/claims", status_code=201)
def submit_claim(payload: ClaimCreate, user=Depends(verify_jwt)):
    billing_id = payload.billing_id or payload.bill_id
    if not billing_id:
        raise HTTPException(status_code=422, detail="billing_id is required")
    bill = _get_bill(int(billing_id))
    patient = db.table(TABLE_PATIENTS).select("id,hmo_provider,hmo_id").eq("id", payload.patient_id or bill["patient_id"]).limit(1).execute()
    patient_row = (patient.data or [{}])[0]
    hmo_provider = payload.hmo_provider or payload.insurer_name or patient_row.get("hmo_provider")
    hmo_id = payload.hmo_id or patient_row.get("hmo_id") or "unknown"
    if not hmo_provider:
        raise HTTPException(status_code=422, detail="hmo_provider is required")

    data = {
        "billing_id": billing_id,
        "patient_id": payload.patient_id or bill["patient_id"],
        "hmo_provider": hmo_provider,
        "hmo_id": hmo_id,
        "claim_amount": payload.claim_amount,
        "status": "submitted",
        "notes": payload.notes,
    }
    try:
        result = db.table(TABLE_INSURANCE_CLAIMS).insert(data).execute()
    except Exception as exc:
        logger.error("Claim submission failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to submit claim")
    claim = (result.data or [data])[0]
    _audit("hmo_claim_submitted", {"hmo": hmo_provider, "amount": payload.claim_amount}, user, "bill", billing_id)
    emit_clinical_event(
        event_type="INSURANCE_CLAIM_SUBMITTED",
        encounter_id=bill.get("encounter_id"),
        patient_id=data["patient_id"],
        entity_type="insurance_claim", entity_id=claim.get("id"),
        performed_by=user.get("sub"),
        event_data={"hmo_provider": hmo_provider, "claim_amount": payload.claim_amount},
    )
    return {"ok": True, "claim": {**claim, "insurer_name": hmo_provider, "bill_id": billing_id}}


@router.get("/revenue-split")
def revenue_split(
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    """What each service line earned, and how much came from payers.

    "we should also be able to separate the HMO services so that we know what
    services went to HMO and at what cost, what services went to private and at
    what cost."

    WHY NOT royan_billing
    ---------------------
    Its hmo_covered column is 0 on all 259,072 rows and the per-category columns
    are empty except on the five bills raised natively -- the migration never
    filled them. royan_billing_transactions carries the real money, and its
    payment_category holds Hope's service_categories.id (migration 214).

    HOW "HMO" IS DECIDED, AND THE CAVEAT
    ------------------------------------
    By whether the PATIENT holds active cover, not by mode_of_payment. The
    obvious reading of mode_of_payment='Credit' as "billed to a payer" is wrong:
    258,611 of those are pharmacy dispensing lines worth 0, settled on the parent
    bill instead.

    The caveat this leaves, and it is reported in the response rather than
    buried: cover is judged as it stands TODAY. A patient who joined an HMO last
    year has their older self-funded visits counted as HMO. The split is sound
    for recent periods and progressively less so the further back it reaches.
    """
    conn = db.pool.getconn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            where, params = ["t.amount > 0"], []
            if date_from:
                where.append("t.transaction_date >= %s"); params.append(date_from)
            if date_to:
                where.append("t.transaction_date <= %s"); params.append(date_to)

            cur.execute("""
                SELECT COALESCE(c.name, 'Uncategorised')      AS category,
                       COUNT(*) FILTER (WHERE i.patient_id IS NOT NULL)  AS hmo_count,
                       COALESCE(SUM(t.amount) FILTER (WHERE i.patient_id IS NOT NULL), 0) AS hmo_value,
                       COUNT(*) FILTER (WHERE i.patient_id IS NULL)      AS private_count,
                       COALESCE(SUM(t.amount) FILTER (WHERE i.patient_id IS NULL), 0)     AS private_value
                FROM public.royan_billing_transactions t
                JOIN public.royan_service_categories c
                  ON c.id::text = t.payment_category
                LEFT JOIN (
                    SELECT DISTINCT patient_id
                    FROM public.royan_patient_insurance WHERE status = 'active'
                ) i ON i.patient_id = t.patient_id
                WHERE """ + " AND ".join(where) + """
                GROUP BY c.name
                ORDER BY (COALESCE(SUM(t.amount) FILTER (WHERE i.patient_id IS NOT NULL), 0)
                        + COALESCE(SUM(t.amount) FILTER (WHERE i.patient_id IS NULL), 0)) DESC
            """, params)
            rows = [dict(r) for r in cur.fetchall()]
    except Exception as exc:
        logger.error("Revenue split failed: %s: %s", type(exc).__name__, exc)
        raise HTTPException(status_code=500, detail="Could not build the revenue split")
    finally:
        db.pool.putconn(conn)

    for r in rows:
        r["hmo_value"] = float(r["hmo_value"] or 0)
        r["private_value"] = float(r["private_value"] or 0)
        r["total_value"] = r["hmo_value"] + r["private_value"]
        r["total_count"] = (r["hmo_count"] or 0) + (r["private_count"] or 0)

    hmo_total = sum(r["hmo_value"] for r in rows)
    private_total = sum(r["private_value"] for r in rows)
    grand = hmo_total + private_total

    return {
        "categories": rows,
        "hmo_total": hmo_total,
        "private_total": private_total,
        "grand_total": grand,
        "hmo_share": round(100.0 * hmo_total / grand, 1) if grand else 0.0,
        "basis": ("Split by whether the patient holds active HMO cover today. "
                  "Visits made before a patient joined their HMO are counted as "
                  "HMO, so the split is most accurate for recent periods."),
    }


@router.get("/claims")
def list_claims(
    status: Optional[str] = Query(None),
    hmo_provider: Optional[str] = Query(None),
    entity: Optional[str] = Query(None, description="ROYAN or SCANCARE - each company's own claims"),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_INSURANCE_CLAIMS).select("*").order("submitted_at", desc=True).limit(limit)
    if entity:
        from src.fin.db import q as _q, tx as _tx
        with _tx() as conn:
            mine = [r["id"] for r in _q(conn, """SELECT c.id FROM royan_insurance_claims c LEFT JOIN royan_billing b ON b.id = c.billing_id
                                                  WHERE COALESCE(b.entity, 'ROYAN') = %s AND (%s::text IS NULL OR c.status = %s)
                                                  ORDER BY c.submitted_at DESC NULLS LAST LIMIT %s""", (entity.upper(), status, status, limit))]
        query = query.in_("id", mine or [-1])
    if status:
        if status not in CLAIM_STATUS_ALLOWED:
            raise HTTPException(status_code=422, detail=f"Unknown claim status '{status}'")
        query = query.eq("status", status)
    if hmo_provider:
        query = query.eq("hmo_provider", hmo_provider)
    result = query.execute()
    claims = [{**row, "insurer_name": row.get("hmo_provider"), "bill_id": row.get("billing_id")} for row in (result.data or [])]
    return {"claims": claims, "count": len(claims)}


@router.patch("/claims/{claim_id}")
def update_claim_status(claim_id: int, payload: ClaimStatusUpdate, user=Depends(verify_jwt)):
    if payload.status not in CLAIM_STATUS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"status must be one of {sorted(CLAIM_STATUS_ALLOWED)}")
    claim = db.table(TABLE_INSURANCE_CLAIMS).select("id").eq("id", claim_id).limit(1).execute()
    if not claim.data:
        raise HTTPException(status_code=404, detail=f"Claim {claim_id} not found")
    updates: dict = {"status": payload.status}
    if payload.authorisation_code:
        updates["authorisation_code"] = payload.authorisation_code
    if payload.approved_amount is not None:
        updates["approved_amount"] = payload.approved_amount
    if payload.notes:
        updates["notes"] = payload.notes
    if payload.status == "paid":
        from datetime import datetime, timezone
        updates["settled_at"] = datetime.now(timezone.utc).isoformat()
    db.table(TABLE_INSURANCE_CLAIMS).update(updates).eq("id", claim_id).execute()
    _audit("hmo_claim_updated", {"status": payload.status}, user, "insurance_claim", claim_id)
    books = post_to_books("CLAIM_PAYMENT", claim_id, user.get("sub")) if payload.status == "paid" else None
    return {"ok": True, "claim_id": claim_id, "status": payload.status, "books": books}


# HMO month-end claims (client meeting, 22 Dec 2026): each HMO's patients and bills for the month, to send at once.
_HMO_MONTH_READ = ("auditor", "hmo", "admin", "finance", "management")
_HMO_MONTH_SEND = ("hmo", "admin", "finance", "management")
_MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"
_COMPANIES = "^(ROYAN|SCANCARE|UROLOGY)$"


class HmoMonthSend(BaseModel):
    month: str = Field(..., pattern=_MONTH)
    entity: str = Field("ROYAN", pattern=_COMPANIES)
    include_unsigned: bool = False
    note: Optional[str] = Field(None, max_length=300)


class HmoMonthTakeBack(BaseModel):
    month: str = Field(..., pattern=_MONTH)
    entity: str = Field("ROYAN", pattern=_COMPANIES)
    reason: str = Field(..., min_length=3, max_length=300)


def _hmo_month(fn, *args):
    from src.fin.db import tx as _tx
    try:
        with _tx() as conn:
            return fn(conn, *args)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/hmo-month")
def hmo_month_summary(month: str = Query(..., pattern=_MONTH), entity: str = Query("ROYAN", pattern=_COMPANIES),
                      user=Depends(require_role(*_HMO_MONTH_READ))):
    """Each HMO's month: patients, visits, what it owes, what is signed for and sent; and what is still not sent
    from the months before."""
    from src.services import hmo_month
    return _hmo_month(hmo_month.summary, month, entity)


@router.get("/hmo-month/{hmo_id}")
def hmo_month_lines(hmo_id: int, month: str = Query(..., pattern=_MONTH), entity: str = Query("ROYAN", pattern=_COMPANIES),
                    user=Depends(require_role(*_HMO_MONTH_READ))):
    """One HMO's schedule for the month: a line per visit (0: bills that do not say which HMO)."""
    from src.services import hmo_month
    return _hmo_month(hmo_month.lines, month, entity, hmo_id)


@router.post("/hmo-month/{hmo_id}/send")
def hmo_month_send(hmo_id: int, payload: HmoMonthSend, user=Depends(require_role(*_HMO_MONTH_SEND))):
    """Mark the month as sent to the HMO: a claim for each bill not claimed yet (signed visits, unless asked)."""
    from src.services import hmo_month
    out = _hmo_month(hmo_month.send, payload.month, payload.entity, hmo_id, payload.include_unsigned, payload.note)
    _audit("hmo_month_claims_sent", {"month": payload.month, "entity": payload.entity, "sent": out["sent"], "amount": out["amount"],
                                     "include_unsigned": payload.include_unsigned, "note": payload.note}, user, "hmo", hmo_id)
    return out


@router.post("/hmo-month/{hmo_id}/take-back")
def hmo_month_take_back(hmo_id: int, payload: HmoMonthTakeBack, user=Depends(require_role(*_HMO_MONTH_SEND))):
    """Undo Mark as sent: the month's claims the HMO has not answered yet are removed, with the reason audited."""
    from src.services import hmo_month
    out = _hmo_month(hmo_month.take_back, payload.month, payload.entity, hmo_id)
    _audit("hmo_month_claims_taken_back", {"month": payload.month, "entity": payload.entity, **out, "reason": payload.reason},
           user, "hmo", hmo_id)
    return out


@router.get("/stats")
def billing_stats(
    entity: Optional[str] = Query(None, description="ROYAN or SCANCARE — scope the KPIs to one company, matching the worklist"),
    user=Depends(verify_jwt),
):
    """Server-computed KPI snapshot across all bills/claims — not capped by
    list_bills' limit, and not scoped to whatever bill-status filter pill or
    tab the frontend currently has active (the two client-side aggregation
    bugs this replaces).

    `entity` scopes the KPIs to one company so the cards always agree with the
    bills worklist beneath them. Without it the Total Outstanding card counted
    every company's open bills (e.g. a Scancare SCB bill) while the worklist
    defaulted to ROYAN-only — so a cashier saw "₦40,000 outstanding" with no
    matching bill in the list, and after a write-off it looked like the bill
    had vanished. Same scope in, same scope out."""
    from src.fin.db import tx as _tx
    from src.services import cashier_list
    with _tx() as conn:
        return cashier_list.stats(conn, entity.upper() if entity else None)


@router.post("/bills/{bill_id}/write-off")
def write_off_bill(bill_id: int, user=Depends(require_role("admin"))):
    """Administrative write-off for an uncollectable bill — distinct from
    `waive` (a deliberate no-charge decision). Same irreversible,
    finance-visible risk profile as waiving, so gated identically."""
    bill = _get_bill(bill_id)
    if bill["status"] in ("paid", "waived", "written_off"):
        raise HTTPException(status_code=409, detail=f"Bill already '{bill['status']}'")
    db.table(TABLE_BILLING).update({"status": "written_off"}).eq("id", bill_id).execute()
    _audit("bill_written_off", {}, user, "bill", bill_id)
    post_to_books("BILL_WRITEOFF", bill_id, user.get("sub"))
    return {"ok": True, "bill_id": bill_id, "status": "written_off"}


@router.get("/unbilled-encounters")
def unbilled_encounters(limit: int = Query(100, ge=1, le=200), q: Optional[str] = Query(None, max_length=80), clinic: Optional[str] = None,
                        user=Depends(verify_jwt)):
    """Outpatient visits with something to bill: orders, clinic services and vaccines on no live bill yet, a visit sent to
    billing with no bill, or one that came for a test, medicine or vaccine not chosen yet. `unbilled_orders` counts what
    waits; "Bill the orders" (send-to-cashier) bills it with its links."""
    from src.fin.db import tx as _tx
    from src.services import cashier_list
    with _tx() as conn:
        rows = cashier_list.waiting(conn, term=q, clinic=clinic, limit=limit)
    return {"encounters": rows, "count": len(rows)}


def _encounter_admitted(enc: dict) -> bool:
    """A patient counts as in-house/admitted if their encounter_type isn't
    plain outpatient, OR they've actually been assigned a bed — the OR guards
    both an emergency/maternity encounter that never got a bed, and an
    outpatient encounter that unexpectedly did."""
    return (enc.get("encounter_type") or "outpatient") != "outpatient" or bool(enc.get("bed_id"))


@router.get("/encounters/{encounter_id}/suggested-items")
def suggested_bill_items(encounter_id: int, user=Depends(verify_jwt)):
    """Best-effort itemized suggestion for /bills/from-encounter, built from
    what this specific encounter actually incurred — the user's own framing
    ('only different activities that patient underwent'). Consultation/
    Procedure/Misc are deliberately NOT suggested here: royan_service_catalog
    has no per-encounter record of what was actually charged for a visit, so
    guessing would be worse than leaving it for manual entry."""
    encounter = db.table(TABLE_ENCOUNTERS).select("*").eq("id", encounter_id).limit(1).execute()
    if not encounter.data:
        raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")
    enc = encounter.data[0]
    patient_id = enc.get("patient_id")

    patient = db.table(TABLE_PATIENTS).select("*").eq("id", patient_id).limit(1).execute()
    patient_row = patient.data[0] if patient.data else {}

    suggested_items: list[dict] = []

    # What this visit used and no bill has yet, at the price of whoever pays (the same list the cashier's "Bill these" uses),
    # each line tied to its order so it can never be billed twice. Scans go on Scancare's own bill.
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services.stage_billing import unbilled_order_items
    with _tx() as conn:
        groups = unbilled_order_items(conn, encounter_id)
        from src.services.stage_billing import hold_for_pharmacy
        groups["ROYAN"], _held = hold_for_pharmacy(conn, encounter_id, groups["ROYAN"])     # the pharmacy sends those (22 Dec 2026)
        consulted = _q1(conn, """SELECT 1 AS x FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                 WHERE b.encounter_id = %s AND b.status <> 'void' AND i.category = 'consultation' LIMIT 1""", (encounter_id,))
    suggested_items += [{**i, "matched": i["priced"]} for i in groups["ROYAN"]]

    # Consultation — suggested only when a doctor actually saw the patient.
    # An encounter that never left the queue did not incur a consultation fee,
    # and billing one would be charging for a visit that did not happen.
    SEEN_STATUSES = ("consulting", "lab_ordered", "awaiting_results",
                     "pharmacy_dispensing", "billing_pending", "discharged")
    if enc.get("status") in SEEN_STATUSES and not consulted:
        consult_row = None
        try:
            found = (
                db.table(TABLE_SERVICE_CATALOG)
                .select("id,name,base_price,category")
                .eq("category", "consultation")
                .ilike("name", "GENERAL CONSULTATION")
                .gt("base_price", 0)
                .limit(1).execute()
            )
            consult_row = found.data[0] if found.data else None
        except Exception:
            consult_row = None

        if consult_row:
            suggested_items.append({
                "source": "consultation",
                "source_id": encounter_id,
                # This one IS a royan_service_catalog row, so the id is safe to
                # pass through and coverage can price it per payer.
                "service_id": consult_row.get("id"),
                "service_code": None,
                "description": consult_row.get("name") or "Consultation",
                "category": "consultation",
                "quantity": 1,
                "unit_price": _num(consult_row.get("base_price"), 0.0),
                # Deliberately False. The catalog holds first-visit, follow-up
                # and result-review consultations at different prices and
                # nothing on the encounter says which this was, so a human
                # confirms the line rather than the system asserting it.
                "matched": False,
                "needs_review": "Confirm whether this was a first visit, follow-up or result review",
            })

    # Ward/Nursing — the running inpatient bill, only relevant when admitted.
    admitted = _encounter_admitted(enc)
    inpatient_lines: list[dict] = []
    inpatient_running_total = 0.0
    if admitted:
        lines = (
            db.table(TABLE_INPATIENT_BILL_LINES)
            .select("*")
            .eq("encounter_id", encounter_id)
            .order("charged_at")
            .execute()
        )
        # Stored ad-hoc charges plus the derived room charge, presented as one
        # list. `derived` distinguishes them for anyone who needs to know.
        inpatient_lines = (lines.data or []) + _derive_room_charges(encounter_id, patient_id) + _nursing_so_far(encounter_id)
        inpatient_running_total = round(sum(_num(l.get("total")) for l in inpatient_lines), 2)

    return {
        "encounter": {**enc, "admitted": admitted},
        "patient": {
            "id": patient_row.get("id"),
            "mrn": patient_row.get("mrn"),
            "first_name": patient_row.get("first_name"),
            "last_name": patient_row.get("last_name"),
            "patient_type": patient_row.get("patient_type"),
            "hmo_provider": patient_row.get("hmo_provider"),
        },
        "suggested_items": suggested_items,
        "scans_waiting": len(groups["SCANCARE"]),
        "inpatient_lines": inpatient_lines,
        "inpatient_running_total": inpatient_running_total,
    }


SIGNATORY_KEYS = {"signatory_bill_manager": "Bill Manager", "signatory_med_supdt": "Med. Supdt.",
                  "signatory_authorised": "Authorised Signatory"}


def _people(ids: list) -> dict:
    """Staff credentials (name, designation, staff number) for user ids / emails / staff ids, for printed documents.
    Until signatures are on file, the person's name and role stand in for them."""
    ids = [str(i) for i in ids if i and str(i) not in ("system", "None")]
    if not ids:
        return {}
    from src.fin.db import q as _q, tx as _tx
    out: dict = {}
    with _tx() as conn:
        users = {str(r["id"]): r for r in _q(conn, """SELECT id, email, roles FROM royan_users
                                                     WHERE id::text = ANY(%s) OR email = ANY(%s)""", (ids, ids))}
        staff = _q(conn, """SELECT id, user_id, email, full_name, designation, role, staff_number,
                                   show_name_on_documents FROM royan_staff
                            WHERE id::text = ANY(%s) OR user_id::text = ANY(%s) OR (email IS NOT NULL AND email = ANY(%s))""",
                   (ids, ids, ids + [u["email"] for u in users.values() if u.get("email")]))
    for i in ids:
        u = users.get(i) or next((x for x in users.values() if x.get("email") == i), None)
        # their own record: by staff id or login first, by email only when no record carries the login, so that two people
        # on one email never print with each other's signature (client, 17 Dec 2026)
        st = next((x for x in staff if str(x["id"]) == i or str(x.get("user_id") or "") == (str(u["id"]) if u else i)), None) \
            or next((x for x in staff if u and not x.get("user_id") and x.get("email") and x["email"] == u.get("email")), None)
        if not st and not u:
            out[i] = {"name": i, "title": None, "staff_number": None}
            continue
        role = ((u or {}).get("roles") or [None])[0] if u else None
        out[i] = {"name": (st or {}).get("full_name") or (u or {}).get("email") or i,
                  "title": (st or {}).get("designation") or (st or {}).get("role") or (role or "").replace("_", " ").title() or None,
                  "staff_number": (st or {}).get("staff_number"),
                  # the person's choice (My signature): signature and role always print, the name only if they want
                  "show_name": (st or {}).get("show_name_on_documents") is not False,
                  "staff_id": str(st["id"]) if st else None}
    try:
        from src.services.signatures import signatures_for
        sigs = signatures_for(p.get("staff_id") for p in out.values())
    except Exception:
        sigs = {}
    for p in out.values():
        p["signature"] = sigs.get(p.pop("staff_id", None) or "")
    return out


def _patient_receipt_signature(p: dict):
    """The patient's signature on a receipt, inline (an <img> cannot send the token the image route needs)."""
    if not p.get("patient_signature_url"):
        return None
    try:
        from src.signatures import signature_data_url
        return signature_data_url(p["patient_signature_url"])
    except Exception:
        return None


def _signatories(bill: dict, payments: list, people: dict) -> dict:
    """Who signs Royan's invoice: the Bill Manager (set in billing settings, else whoever raised the bill), the
    Cashier (who took the latest payment), the Med. Supdt. and the Authorised Signatory (set in billing settings)."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        cfg = {r["key"]: r["value"] for r in _q(conn, "SELECT key, value FROM royan_billing_settings WHERE key = ANY(%s)",
                                               (list(SIGNATORY_KEYS),))}
    def named(key):
        v = (cfg.get(key) or "").strip()
        if not v:
            return None
        name, _, title = v.partition(",")
        return {"name": name.strip(), "title": title.strip() or SIGNATORY_KEYS[key], "staff_number": None}
    live = [p for p in payments if (p.get("status") or "posted") != "void"]
    cashier = people.get(str(live[-1].get("received_by") or "")) if live else None
    billing = named("signatory_bill_manager") or people.get(str(bill.get("billed_by") or ""))
    # Until the Medical Superintendent and the authorised signatory are named in billing settings, whoever handled
    # the billing signs for them (decided Oct 2026).
    return {"bill_manager": billing, "cashier": cashier,
            "med_supdt": named("signatory_med_supdt") or billing,
            "authorised": named("signatory_authorised") or billing}


# where each kind of bill line came from: its table, when it was used, and (drugs) how it is taken and its unit
_LINE_FROM = {
    "lab_order": "SELECT id, ordered_at AS at FROM royan_lab_orders WHERE id = ANY(%s)",
    "radiology_order": "SELECT id, ordered_at AS at FROM royan_radiology_orders WHERE id = ANY(%s)",
    "inpatient_line": "SELECT id, charged_at AS at FROM royan_inpatient_bill_lines WHERE id = ANY(%s)",
    "prescription": "SELECT id, COALESCE(dispensed_at, prescribed_at) AS at, unit, dosage, frequency FROM royan_prescriptions WHERE id = ANY(%s)",
    "rx_issue": """SELECT d.id, d.dispensed_at AS at, COALESCE(d.unit, p.unit) AS unit, p.dosage, p.frequency
                   FROM royan_dispensing d LEFT JOIN royan_prescriptions p ON p.id = d.prescription_id WHERE d.id = ANY(%s)""",
}


def _explain_lines(items: list[dict]) -> list[dict]:
    """Each line of the invoice with when it was used and, for a drug, its unit and how it is taken: the patient checks
    what they are charged for (client, 17 Dec 2026)."""
    from src.fin.db import q as _q, tx as _tx
    from src.services.stay_services import heading
    keys: dict[str, list[int]] = {}
    for i in items:
        if i.get("source") in _LINE_FROM and str(i.get("source_id") or "").isdigit():
            keys.setdefault(i["source"], []).append(int(i["source_id"]))
    found: dict[tuple, dict] = {}
    if keys:
        with _tx() as conn:
            for source, ids in keys.items():
                found.update({(source, str(r["id"])): r for r in _q(conn, _LINE_FROM[source], (ids,))})
    out, nights_before = [], {}
    lagos = dt.timezone(dt.timedelta(hours=1))
    for i in items:
        r = found.get((i.get("source"), str(i.get("source_id")))) or {}
        # A room's nights print as the dates they cover, "Ground Floor (04/12/2026-06/12/2026)" (client's invoice, 24 Dec 2026)
        room_key = str(i.get("source_id") or "").split(":")
        if i.get("source") == "room_nights" and len(room_key) > 2 and room_key[2].isdigit() and ":void" not in str(i.get("source_id")):
            key, n = ":".join(room_key[:3]), int(round(_num(i.get("quantity"))))
            first = dt.datetime.fromtimestamp(int(room_key[2]), lagos).date() + dt.timedelta(days=nights_before.get(key, 0))
            nights_before[key] = nights_before.get(key, 0) + n
            i = {**i, "room_key": key, "night_from": first.isoformat(), "night_to": (first + dt.timedelta(days=max(n, 1) - 1)).isoformat()}
        at, room = r.get("at") or i.get("created_at"), str(i.get("source_id") or "").split(":")
        if i.get("source") == "room_nights" and len(room) > 2 and room[2].isdigit():
            at = dt.datetime.fromtimestamp(int(room[2]), dt.timezone.utc)      # the night they came into the bed
        how = [x for x in (r.get("dosage"), r.get("frequency")) if x and str(x).strip().lower() not in ("as directed", "-", "n/a")]
        own = heading(i)         # nursing, meals and oxygen stand under their own headings
        out.append({**i, "heading": own[1] if own else None, "used_at": at.isoformat() if hasattr(at, "isoformat") else at, "unit": r.get("unit"), "how": ", ".join(dict.fromkeys(how)) or None})
    return out


_BILL_SUMS = (("consultation_fee", "consultation", None), ("ward_charges", "ward", None), ("lab_charges", "lab", None), ("pharmacy_charges", "pharmacy", None),
              ("procedure_charges", "procedure", None), ("miscellaneous", "misc", "Hospital Services"))


def _lines_from_sums(bill: dict) -> list[dict]:
    """A bill of the old system has no items, only a sum for each kind of charge: those are its lines on the invoice."""
    return [{"description": heading or f"{category.capitalize()} charges", "heading": heading, "category": category, "quantity": 1, "unit_price": _num(bill.get(column)),
             "gross_amount": _num(bill.get(column)), "covered_amount": 0.0, "patient_amount": _num(bill.get(column)), "used_at": bill.get("billed_at")}
            for column, category, heading in _BILL_SUMS if _num(bill.get(column)) > 0]


def _returns_on_invoice(bill_ids: list[int]) -> list[dict]:
    """Drugs brought back to the pharmacy that came off these bills (client's invoice, 24 Dec 2026: "Pharmacy Return Charges").
    Only what the bill was reduced by: a drug returned after its bill was paid keeps its amount and is refunded at the cashier."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """SELECT d.drug_name, SUM(r.quantity_returned) AS quantity, MAX(i.unit_price) AS unit_price, max(r.processed_at) AS at
                           FROM royan_sales_returns r JOIN royan_dispensing d ON d.id = r.dispensing_id
                           JOIN royan_bill_items i ON i.source = 'prescription' AND i.source_id = d.prescription_id::text
                           WHERE i.billing_id = ANY(%s) AND i.description NOT LIKE '%%returned)'
                           GROUP BY d.prescription_id, d.drug_name ORDER BY 4""", (bill_ids,))
    return [{"description": r["drug_name"], "quantity": float(r["quantity"]), "unit_price": float(r["unit_price"] or 0),
             "amount": round(float(r["quantity"]) * float(r["unit_price"] or 0), 2), "at": r["at"].isoformat() if r["at"] else None} for r in rows]


def _card_on_invoice(bill: dict, payments: list[dict]) -> Optional[dict]:
    """The patient's card beside the bill (client, 19 Dec 2026): what is on it now and what these bills took from it.
    None when there is nothing to say, or the bill is Scancare's (the card is for the hospital)."""
    if (bill.get("entity") or "ROYAN") != "ROYAN" or not bill.get("patient_id"):
        return None
    from src.fin import wallet as _wallet
    from src.fin.context import resolve_entity as _resolve_entity
    from src.fin.db import tx as _tx
    try:
        with _tx() as conn:
            now = float(_wallet.balance(conn, _resolve_entity(conn, None), bill["patient_id"]))
    except Exception as exc:
        logger.warning("Card balance not read for the invoice: %s", exc)
        return None
    used = round(sum(_num(p.get("amount")) for p in payments if p.get("payment_method") == "wallet" and (p.get("status") or "posted") != "void"), 2)
    return {"before": round(now + used, 2), "used": used, "now": round(now, 2)} if now > 0 or used > 0 else None


@router.get("/bills/{bill_id}/invoice")
def get_bill_invoice(bill_id: int, visit: bool = Query(False, description="every bill of the visit on one invoice"),
                     so_far: bool = Query(True, description="a stay: with what was used since the last bill. A receipt is for what was billed"),
                     user=Depends(verify_jwt)):
    """Single-call aggregate powering the printable invoice view — everything
    the print layout needs in one request rather than the frontend stitching
    together bill + patient + encounter + payments itself."""
    bill = _bill_with_amounts(_get_bill(bill_id))
    ids, each = [bill_id], [bill]

    patient = db.table(TABLE_PATIENTS).select("*").eq("id", bill.get("patient_id")).limit(1).execute()
    patient_row = patient.data[0] if patient.data else {}

    encounter_row: dict = {}
    admitted = False
    open_items: list[dict] = []
    if bill.get("encounter_id"):
        encounter = db.table(TABLE_ENCOUNTERS).select("*").eq("id", bill["encounter_id"]).limit(1).execute()
        if encounter.data:
            encounter_row = encounter.data[0]
            admitted = _encounter_admitted(encounter_row)
    # A stay prints whole: every bill of this company on it, not only the one that was opened (client, 17 Dec 2026). So does
    # an outpatient visit when its one invoice is asked for (client, 18 Dec 2026).
    # A month's bill is an invoice by itself: it holds several visits.
    if (admitted or (visit and not bill.get("monthly_bill_at"))) and bill.get("encounter_id") and bill.get("status") != "void":
        all_of = [_bill_with_amounts(b) for b in db.table(TABLE_BILLING).select("*").eq("encounter_id", bill["encounter_id"])
                  .eq("entity", bill.get("entity") or "ROYAN").order("id").execute().data or [] if b.get("status") != "void"]
        if len(all_of) > 1:
            ids, each = [b["id"] for b in all_of], all_of
            bill = {**bill, "bill_number": ", ".join(b["bill_number"] for b in all_of),
                    **{k: round(sum(_num(b.get(k)) for b in all_of), 2)
                       for k in ("total_amount", "discount", "hmo_covered", "patient_balance", "patient_due", "amount_paid", "outstanding")}}
        if admitted and so_far and not encounter_row.get("external_source"):      # a stay of the old system is closed: its bill is as it was
            # What the stay has used since is on the same invoice, under the same headings and in the one total (client, 19 Dec
            # 2026: two totals, and the balance left the bed and the nursing out). It is billed when the money is taken.
            from src.services import stay_billing
            since = stay_billing.open_items(int(bill["encounter_id"]), bill.get("entity") or "ROYAN")
            quotes = _quotes_for_bill(int(bill["encounter_id"]), int(bill["patient_id"]), since) if since else []
            open_items = [{**i, **{k: quote[k] for k in ("gross_amount", "covered_amount", "patient_amount")}} for i, quote in zip(since, quotes)]
            gross, covered, own = (round(sum(_num(i[k]) for i in open_items), 2) for k in ("gross_amount", "covered_amount", "patient_amount"))
            bill = {**bill, "total_amount": round(_num(bill.get("total_amount")) + gross, 2), "hmo_covered": round(_num(bill.get("hmo_covered")) + covered, 2),
                    **{k: round(_num(bill.get(k)) + own, 2) for k in ("patient_balance", "patient_due", "outstanding")}}
    items = db.table(TABLE_BILL_ITEMS).select("*").in_("billing_id", ids).order("id").execute()
    payments = db.table(TABLE_PAYMENTS).select("*").in_("billing_id", ids).order("received_at").execute()

    people = _people([bill.get("billed_by")] + [p.get("received_by") for p in (payments.data or [])])
    itemised = {i["billing_id"] for i in items.data or []}
    plain = [line for b in each if b["id"] not in itemised for line in _lines_from_sums(b)]
    card, stay_paid = _card_on_invoice(bill, payments.data or []), None
    if admitted and so_far and not encounter_row.get("external_source") and bill.get("status") != "void" and (bill.get("entity") or "ROYAN") == "ROYAN":
        from src.services import stay_billing
        stay_paid = stay_billing.paid_on_stay(int(bill["encounter_id"]), payments.data or [], (card or {}).get("now") or 0.0, _num(bill.get("outstanding")))
    stay = None
    if admitted and bill.get("encounter_id"):
        from src.fin.db import tx as _tx
        from src.services import stay_billing
        with _tx() as conn:
            came = stay_billing.came_in(conn, int(bill["encounter_id"]))
        stay = {"from": came.isoformat() if came else None, "to": str(encounter_row.get("discharge_at") or "") or None}
    try:
        returns = _returns_on_invoice(ids)
    except Exception as exc:
        logger.warning("Returns not read for the invoice: %s", exc)
        returns = []
    return {
        "stay": stay,
        "returns": returns,
        "bill": bill,
        "stay_paid": stay_paid,
        "items": [*_explain_lines([*(items.data or []), *open_items]), *plain],
        "payments": payments.data or [],
        "card": card,
        "patient": patient_row,
        "encounter": {**encounter_row, "admitted": admitted} if encounter_row else None,
        "not_billed": round(sum(_num(i["gross_amount"]) for i in open_items), 2),      # of the total, what is on no bill yet
        "amount_in_words": naira_in_words(bill.get("patient_due") or 0.0),
        # Royan's printed invoice / receipt: who the patient saw, which company the bill belongs to (Royan or
        # Scancare), and each receipt's amount in words ("Received with thanks from ... the sum of ...").
        "company": bill.get("entity") or "ROYAN",
        "doctor": (encounter_row or {}).get("consulting_doctor"),
        # paid in more than one way: the one receipt says the whole sum in words
        "receipts": [{**p, "amount_in_words": naira_in_words(sum(_num(x.get("amount")) for x in _paid_with(p, payments.data or []))),
                      "received_by_person": people.get(str(p.get("received_by") or "")),
                      "patient_signature": _patient_receipt_signature(p)} for p in (payments.data or [])],
        "signatories": _signatories(bill, payments.data or [], people),
    }


def _paid_with(p: dict, payments: list) -> list:
    """The payments that print on one receipt with this one (part cash, part POS); itself when it stands alone."""
    if not p.get("paid_with") or (p.get("status") or "posted") == "void":
        return [p]
    return [x for x in payments if x.get("paid_with") == p["paid_with"] and (x.get("status") or "posted") != "void"]


def visit_diagnoses(conn, encounter_id: int) -> list[dict]:
    """The visit's diagnoses: the coded diagnosis list, else the ICD-10 codes on the doctor's notes (the SOAP note
    keeps them there), described from the ICD-10 book - primary first."""
    from src.fin.db import q as _q
    rows = _q(conn, """SELECT icd_code, description, diagnosis_type FROM royan_clinical_diagnoses
                       WHERE encounter_id=%s ORDER BY diagnosed_at""", (encounter_id,))
    if rows:
        return rows
    codes: list[str] = []
    for n in _q(conn, """SELECT icd10_codes FROM royan_encounter_notes WHERE encounter_id=%s AND icd10_codes IS NOT NULL
                         ORDER BY created_at""", (encounter_id,)):
        for c in n["icd10_codes"] or []:
            if c and c not in codes:
                codes.append(c)
    if not codes:      # no code chosen: what the doctor wrote as the diagnosis (client, 17 Dec 2026)
        said = _written_diagnosis(conn, encounter_id)
        return [{"icd_code": "", "description": said, "diagnosis_type": "primary"}] if said else []
    named = {r["code"]: r["description"] for r in _q(conn, """
        SELECT DISTINCT ON (code) code, description FROM (
            SELECT icd_code AS code, description, 0 AS pref FROM royan_diagnosis_catalog WHERE icd_code = ANY(%s)
            UNION ALL SELECT code, description, 1 FROM royan_icd10_codes WHERE code = ANY(%s)) x
        ORDER BY code, pref""", (codes, codes))}
    return [{"icd_code": c, "description": named.get(c) or c, "diagnosis_type": "primary" if i == 0 else "secondary"}
            for i, c in enumerate(codes)]


def _written_diagnosis(conn, encounter_id: int) -> str:
    """The diagnosis as the doctor typed it: the visit's diagnosis box, else the assessment of the latest note."""
    import re as _re
    from src.fin.db import q1 as _q1
    row = _q1(conn, """SELECT COALESCE(NULLIF(trim(e.diagnosis_notes), ''), n.assessment) AS said FROM royan_encounters e
                        LEFT JOIN LATERAL (SELECT assessment FROM royan_encounter_notes WHERE encounter_id = e.id
                                           AND length(trim(COALESCE(assessment, ''))) > 2 ORDER BY created_at DESC LIMIT 1) n ON true
                        WHERE e.id = %s""", (encounter_id,)) or {}
    text = _re.sub(r"\b(Primary|Assessment|Diagnosis)\s*:\s*", "", _clean_text(row.get("said")), flags=_re.I).strip(" ,;")
    if text.lower() in ("same", "nil", "none", "no", "n/a"):
        return ""
    return text if len(text) <= 240 else text[:240].rsplit(" ", 1)[0] + "…"


def _clean_text(s) -> str:
    """Flatten the stored line-break escapes Hope left in free text ("\\r\\n", real CR/LF) to commas so a
    complaint or note reads on one line on the printed form instead of showing raw \\r\\n."""
    import re as _re
    s = _re.sub(r"<\s*/?\s*[a-zA-Z][^<>]{0,80}>", "\n", str(s or "")).replace("&nbsp;", " ").replace("&amp;", "&")      # notes typed in an editor
    for sep in ("\\r\\n", "\\n", "\\r", "\r\n", "\n", "\r"):
        s = s.replace(sep, ", ")
    while ", ," in s:
        s = s.replace(", ,", ",")
    s = " ".join(s.split())
    return _re.sub(r"(\s*,)+", ",", s).replace(".,", ".").strip(" ,")


def _clinical_summary(enc: dict, note: dict) -> Optional[str]:
    """Complaint, then the doctor's assessment and plan, from the visit's latest note."""
    def text(v):
        if isinstance(v, dict):
            v = "; ".join(str(x) for x in v.values() if x)
        return _clean_text(v) if v else ""
    parts = [enc.get("chief_complaint"), text(note.get("subjective")), text(note.get("assessment")), text(note.get("plan"))]
    out = " | ".join(p for p in (text(x) for x in parts) if p)
    return out[:800] or _clean_text(enc.get("notes")) or None


def _clinical_summary_parts(enc: dict, note: dict) -> list[dict]:
    """The claims form's clinical summary as short labelled lines (walkthrough, 8 Dec 2026: it printed as one mashed
    run of text): Complaint, History, Assessment, Plan - each trimmed, the SOAP labels and repeats taken out."""
    import re as _re

    def flat(v) -> str:
        if isinstance(v, dict):
            v = "; ".join(str(x) for x in v.values() if x)
        return _clean_text(v) if v else ""

    def strip_labels(t: str) -> str:
        # composeNotePayload writes "Chief complaint: ...", "Primary: ... [CODE]", "Orders: ..." - keep the content
        t = _re.sub(r"\b(Chief complaint|History of presenting complaint|HPC|Review of systems|General examination|"
                    r"Primary|Secondary|Assessment|Plan)\s*:\s*", "", t, flags=_re.I)
        t = _re.sub(r"\s*\[[A-Z0-9.]{3,8}\]", "", t)          # ICD codes are on the diagnosis line already
        return t.strip(" ,;")

    def short(t: str, n: int = 220) -> str:
        return t if len(t) <= n else t[:n].rsplit(" ", 1)[0] + "…"

    complaint = flat(enc.get("chief_complaint"))
    history = strip_labels(flat(note.get("subjective")))
    if complaint and history.lower().startswith(complaint.lower()):
        history = history[len(complaint):].strip(" ,;")
    assessment = strip_labels(flat(note.get("assessment")))
    plan = flat(note.get("plan"))
    plan = strip_labels(_re.split(r"\bOrders\s*:", plan, flags=_re.I)[0]) or strip_labels(plan)
    out = [{"label": k, "text": short(v)} for k, v in (("Complaint", complaint), ("History", history),
                                                        ("Assessment", assessment), ("Plan", plan)) if v]
    if not out and enc.get("notes"):
        out = [{"label": "Notes", "text": short(_clean_text(enc.get("notes")), 400)}]
    return out


# Hope's generic import placeholders — when a record carries one of these, the real name lives elsewhere
# (the dispensing row for a drug, the result parameters for a lab order) and we substitute it.
_GENERIC_RX = {"imported prescription", "imported medication", "prescription", "medication", "drug"}
_GENERIC_LAB = {"imported lab order", "lab order", "lab test", "laboratory", "investigation"}
_GENERIC_RADIOLOGY = {"imported radiology order", "imported scan", "radiology order", "imaging", "scan"}


def visit_encounters(conn, enc: dict) -> list[dict]:
    """Every record of the visit this encounter belongs to, the consultation first. Hope's import made a separate record
    for the OPD, billing, pharmacy and lab of one visit: all of the patient's imported records of that day are one visit
    (as in GET /clinical/patients/{id}/visits). An encounter opened in Synbot is a whole visit by itself."""
    from src.fin.db import q as _q
    if not enc.get("external_source"):
        return [enc]
    return _q(conn, """SELECT * FROM royan_encounters
                       WHERE patient_id = %s AND external_source IS NOT NULL AND COALESCE(status, '') <> 'removed'
                         AND (created_at AT TIME ZONE 'UTC')::date = (%s::timestamptz AT TIME ZONE 'UTC')::date
                       ORDER BY (department IN ('Billing & Finance', 'Pharmacy', 'Laboratory & Diagnostics')), created_at, id""",
              (enc["patient_id"], enc["created_at"])) or [enc]


_HOPE_GROUP = {"CONSULTATION": "consultation", "LABORATORY": "investigations", "RADIOLOGY": "investigations", "ROOMTARIFF": "admission",
               "SURGERY": "procedures", "OPERATION THEATER CHARGE": "procedures", "ANAESTHESIA": "procedures"}


def hope_charges(conn, enc: dict) -> dict:
    """What Hope billed on the day of an imported visit, as claims-form lines at the prices charged: who paid
    (payer, payer_type), the lines by section, and the pharmacy total. Charges the patient paid for privately on a day the
    HMO was also billed are left off the claim. Empty when Hope billed nothing that day."""
    from src.fin.db import q as _q
    rows = _q(conn, """SELECT c.source, c.service, c.category, c.quantity, c.gross - c.discount AS amount, y.name AS payer, y.payer_type, y.hmo_id
                       FROM fin_hope_charges c LEFT JOIN fin_hope_payers y ON y.tariff_id = c.payer_tariff_id
                       WHERE c.patient_id = %s AND c.charge_date = (%s::timestamptz AT TIME ZONE 'UTC')::date ORDER BY c.source, c.id""",
              (enc["patient_id"], enc["created_at"]))
    claimed = [r for r in rows if r["payer_type"] not in (None, "PRIVATE", "INTERNAL")]
    private = [r for r in rows if r not in claimed] if claimed else []
    use = claimed or rows
    out: dict = {"payer": claimed[0]["payer"] if claimed else None, "payer_type": claimed[0]["payer_type"] if claimed else ("PRIVATE" if rows else None),
                 "hmo_id": claimed[0]["hmo_id"] if claimed else None, "pharmacy": 0.0, "lines": {},
                 "total": round(sum(float(r["amount"] or 0) for r in use), 2),
                 "private": [{"description": r["service"], "cost": float(r["amount"] or 0)} for r in private]}
    for r in use:
        if r["source"] == "PHARMACY":
            out["pharmacy"] = round(out["pharmacy"] + float(r["amount"] or 0), 2)
            continue
        name = (r["service"] or "Service").strip()
        group = "admission" if r["source"] == "WARD" or "admission" in name.lower() else _HOPE_GROUP.get((r["category"] or "").strip().upper(), "other")
        n = float(r["quantity"] or 1)
        out["lines"].setdefault(group, []).append({"description": f"{name} x {n:g}" if n != 1 else name, "cost": float(r["amount"] or 0)})
    return out


def _claims_form_core(conn, *, patient_id, enc, company, bill_ids, bill_number, hmo_id, ids=None, charges=None):
    """Build the HMO claims-form payload for a visit. Keyed on whatever bills belong to the encounter
    (bill_ids may be empty for a pre-go-live visit with no itemised bill): the header, diagnoses, meds and
    signature still render, the service lines are simply empty.

    ids: every record of the visit (visit_encounters), so consultation, tests, drugs and the rest are on one form.
    charges: what Hope billed that day (hope_charges), for an imported visit, which has no itemised bill."""
    ids = ids or ([enc["id"]] if enc else [-1])
    from src.fin.db import q as _q, q1 as _q1
    patient = _q1(conn, "SELECT * FROM royan_patients WHERE id=%s", (patient_id,)) or {}
    ins = _q1(conn, """SELECT i.membership_id, h.name FROM royan_patient_insurance i LEFT JOIN royan_hmos h ON h.id=i.hmo_id
                       WHERE i.patient_id=%s AND i.status='active' ORDER BY i.is_primary DESC, i.id LIMIT 1""",
              (patient_id,)) or {}
    hmo = None
    if hmo_id:
        hmo = _q1(conn, "SELECT name FROM royan_hmos WHERE id::text=%s::text", (hmo_id,))
    if True:
        all_items = _q(conn, """SELECT description, category, quantity, unit_price, gross_amount, covered_amount, patient_amount,
                                       source, source_id, hmo_decision, hmo_approval_code
                                FROM royan_bill_items WHERE billing_id = ANY(%s) ORDER BY id""", (bill_ids or [-1],))
        # services the HMO team marked not covered are the patient's, not the HMO's: they stay off the claim
        items = [i for i in all_items if i.get("hmo_decision") != "not_covered"]
        not_covered = [i for i in all_items if i.get("hmo_decision") == "not_covered"]
        diagnoses, seen = [], set()
        for d in (d for i in ids for d in visit_diagnoses(conn, i)) if enc else ():
            k = (d.get("icd_code") or d.get("description") or "").lower()
            if k not in seen:
                seen.add(k)
                diagnoses.append(d)
        note = _q1(conn, """SELECT subjective, assessment, plan FROM royan_encounter_notes WHERE encounter_id = ANY(%s)
                            ORDER BY (COALESCE(subjective, assessment, plan) IS NULL), (signed_at IS NULL), created_at DESC LIMIT 1""", (ids,)) if enc else None
        # An imported prescription holds every drug of that pharmacy bill as its own dispensing row: all are listed
        # (only the last one used to be). In Synbot each drug is its own prescription and the latest issue is the one shown.
        meds = _q(conn, """SELECT p.id, p.external_source, p.drug_name, p.dosage, p.frequency, p.duration, p.quantity,
                                  d.drug_name AS dispensed_name, d.quantity_dispensed, d.total_cost, CASE WHEN COALESCE(trim(d.collected_by), '') = '' THEN d.signature_url END AS signature_url, d.dispensed_at,
                                  d.dispensed_by, p.status
                           FROM royan_prescriptions p LEFT JOIN LATERAL (
                               SELECT * FROM royan_dispensing x WHERE x.prescription_id=p.id AND x.quantity_dispensed > 0 ORDER BY x.dispensed_at DESC, x.id
                               LIMIT CASE WHEN p.external_source IS NULL THEN 1 END) d ON true
                           WHERE p.encounter_id = ANY(%s) ORDER BY p.prescribed_at, d.id""", (ids,)) if enc else []
        claim = _q1(conn, """SELECT * FROM royan_insurance_claims WHERE billing_id = ANY(%s) ORDER BY id DESC LIMIT 1""", (bill_ids,))
    priced = {str(i["source_id"]): float(i["gross_amount"] or 0) for i in items if i.get("source") == "prescription"}
    excluded_rx = {str(i["source_id"]) for i in not_covered if i.get("source") == "prescription"}
    # Hope imported the prescription as the placeholder "Imported prescription" but the pharmacy recorded the real
    # drug when it dispensed it — use that so the claim reads CALAMINE LOTION, PARACETAMOL 500MG TAB, not a placeholder.
    def _drug_name(m):
        n = (m.get("drug_name") or "").strip()
        return m.get("dispensed_name") if (not n or n.lower() in _GENERIC_RX or m.get("external_source")) and m.get("dispensed_name") else (n or "Medication")
    def _dosage(m):
        parts = [x for x in (m.get("dosage"), m.get("frequency")) if x and str(x).strip()]
        return " ".join(dict.fromkeys(str(p).strip() for p in parts))  # "as directed" + "as directed" -> "as directed"
    medications = [{"name": _drug_name(m), "dosage": _dosage(m),
                    "duration": m.get("duration"), "quantity": m.get("quantity_dispensed") or m.get("quantity"),
                    "cost": priced.get(str(m["id"]), float(m.get("total_cost") or 0)), "dispensed": bool(m.get("dispensed_at"))}
                   for m in meds if str(m["id"]) not in excluded_rx
                   # a drug the pharmacy did not give (out of stock...) is not claimed (pharmacy meeting, Dec 2026)
                   and not (m.get("status") == "cancelled" and not m.get("dispensed_at"))]
    # who gave the drugs: the pharmacist's name prints on the form beside the patient's signature
    dispensers: list = []
    try:
        from src.services.clinical_shared import attach_staff_names
        given = [m for m in meds if m.get("dispensed_by") and m.get("dispensed_at")]
        attach_staff_names(given, {"dispensed_by": "dispensed_by_name"})
        dispensers = list(dict.fromkeys(m.get("dispensed_by_name") for m in given if m.get("dispensed_by_name")))
    except Exception:
        dispensers = []
    # the patient signs once for the visit (HMO desk or pharmacy pad); an older visit falls back to the drug-collection
    # signature, when the patient collected them (a nurse collecting for the ward signs for the drugs only). Embedded inline: the image route needs a token an <img> tag cannot send.
    from src.signatures import signature_data_url
    raw_signature = (enc or {}).get("claim_signature_url") or next((m["signature_url"] for m in meds if m.get("signature_url")), None)
    try:
        signature = signature_data_url(raw_signature)
    except OSError:
        signature = None

    def lines(*cats):
        return [{"description": i["description"], "cost": float(i["gross_amount"] or 0)} for i in items if (i.get("category") or "") in cats]

    # A migrated visit has no bill_items, but its lab and imaging orders live in the clinical tables. Pull the
    # investigations straight from there so a past HMO claim still lists what was actually done, priced from the
    # lab catalog where it can be matched (radiology lists by name). Only used when bill_items have none.
    clinical_invest: list[dict] = []
    if enc:
        for lo in _q(conn, """SELECT o.id, o.test_name, lc.base_price
                              FROM royan_lab_orders o LEFT JOIN royan_lab_catalog lc ON lc.id=o.catalog_id
                              WHERE o.encounter_id = ANY(%s) ORDER BY o.id""", (ids,)):
            name = (lo.get("test_name") or "").strip()
            # Hope imported the order as "Imported lab order" but the result rows name each parameter measured
            # (Wbc, Neutrophils, …) — list those so the claim shows what was actually tested.
            if not name or name.lower() in _GENERIC_LAB:
                params = _q(conn, """SELECT DISTINCT (result_data::jsonb)->>'parameter' AS p FROM royan_lab_results
                                     WHERE lab_order_id=%s AND (result_data::jsonb)->>'parameter' IS NOT NULL""", (lo["id"],))
                pnames = [p["p"] for p in params if p.get("p")]
                name = (", ".join(pnames[:8]) + ("…" if len(pnames) > 8 else "")) if pnames else "Laboratory investigation"
            clinical_invest.append({"description": name, "cost": float(lo.get("base_price") or 0)})
        for ro in _q(conn, """SELECT test_name, modality FROM royan_radiology_orders WHERE encounter_id = ANY(%s) ORDER BY id""", (ids,)):
            rname = (ro.get("test_name") or "").strip()
            if not rname or rname.lower() in _GENERIC_RADIOLOGY:
                rname = ro.get("modality") or "Imaging study"
            clinical_invest.append({"description": rname, "cost": 0.0})

    primary = [d for d in diagnoses if (d.get("diagnosis_type") or "").lower() in ("primary", "principal", "final", "")]
    others = [d for d in diagnoses if d not in primary[:1]]
    # No coded diagnosis on a migrated visit, but the doctor did record why the patient came. Show the presenting
    # complaint on the diagnosis line (clearly labelled, not passed off as a coded diagnosis) so the form is not blank.
    complaint = _clean_text((enc or {}).get("chief_complaint"))
    primary_dx = ", ".join(d["description"] or d["icd_code"] or "" for d in primary[:1])
    if not primary_dx and complaint:
        primary_dx = f"Presenting complaint: {complaint}"
    total = round(sum(float(i["gross_amount"] or 0) for i in items), 2)
    if not items:
        # Migrated visit: total what the claim actually lists (investigations + the drugs dispensed).
        total = round(sum(l["cost"] for l in clinical_invest) + sum(float(m.get("cost") or 0) for m in medications), 2)
    hope: dict = {}
    if not items and charges and charges["total"]:
        # What Hope charged that day, at the prices it charged: the claim for this visit.
        hope, total = charges["lines"], charges["total"]
        short_by = round(charges["pharmacy"] - sum(float(m.get("cost") or 0) for m in medications), 2)
        if short_by >= 1:   # billed by the pharmacy, but the drug itself is not on the imported record
            medications.append({"name": "Pharmacy, as billed" if medications else "Drugs, as billed by the pharmacy", "dosage": "", "duration": None,
                                "quantity": None, "cost": short_by, "dispensed": True})
        elif short_by <= -1:
            total = round(total - short_by, 2)
    born = patient.get("date_of_birth")
    age = None
    if born:
        today = dt.date.today()
        age = today.year - born.year - ((today.month, today.day) < (born.month, born.day))
    return {
        "company": company,
        "bill_number": bill_number,
        "hmo_name": (hmo or {}).get("name") or (charges or {}).get("payer") or (claim or {}).get("hmo_provider") or ins.get("name") or patient.get("hmo_provider"),
        "patient_name": " ".join(x for x in (patient.get("first_name"), patient.get("middle_name"), patient.get("last_name")) if x),
        "health_card_no": ins.get("membership_id") or (enc or {}).get("membership_id") or patient.get("hmo_id"),
        "mrn": patient.get("mrn"),
        "age": age,
        "sex": patient.get("gender"),
        "date_of_attendance": (enc or {}).get("created_at"),
        "primary_diagnosis": primary_dx,
        "differential_diagnosis": ", ".join(d["description"] or d["icd_code"] or "" for d in others),
        "consultation": lines("consultation", "registration") or hope.get("consultation", []),
        "investigations": lines("lab", "radiology", "imaging") or (hope.get("investigations", []) if hope else clinical_invest),
        "procedures": lines("procedure", "surgery", "theatre") or hope.get("procedures", []),
        "admission": lines("ward", "admission", "nursing") or hope.get("admission", []),
        "other": hope.get("other") or [l for l in lines(*{(i.get("category") or "") for i in items} - {
            "consultation", "registration", "lab", "radiology", "imaging", "procedure", "surgery", "theatre", "ward",
            "admission", "nursing", "pharmacy", "drug"})],
        "medications": medications,
        "dispensed_by": ", ".join(dispensers) or None,
        "total": total,
        "not_covered": [{"description": i["description"], "cost": float(i["gross_amount"] or 0)} for i in not_covered] or ((charges or {}).get("private") or [] if hope else []),
        "private_visit": bool(charges and not items and charges["payer_type"] == "PRIVATE"),
        "approval_codes": sorted({i["hmo_approval_code"] for i in items if i.get("hmo_approval_code")}),
        "authorisation_code": (claim or {}).get("authorisation_code"),
        "clinical_summary": _clinical_summary(enc or {}, note or {}),
        "clinical_summary_parts": _clinical_summary_parts(enc or {}, note or {}),
        "patient_signature_url": signature,
        "signed_at": (enc or {}).get("claim_signed_at"),
        "verified_at": (enc or {}).get("hmo_verified_at"),
        "verified_by": (enc or {}).get("hmo_verified_by"),
        **_hmo_officer((enc or {}).get("hmo_verified_by")),
        **_pharmacist_signature(enc or {}),
        "encounter_id": (enc or {}).get("id"),
    }


def _pharmacist_signature(enc: dict) -> dict:
    """The pharmacist who confirmed the claim, for the record: only the patient signs the form (client, 17 Dec 2026)."""
    p = _hmo_officer(enc.get("claim_pharmacist_signed_by"))
    title = p.get("officer_title")
    return {"pharmacist_signed_at": enc.get("claim_pharmacist_signed_at"), "pharmacist_name": p.get("officer_name"),
            "pharmacist_title": "Pharmacist" if title == "HMO Officer" else title}


_SERVICE_GROUPS = ("procedures", "investigations", "admission", "consultation", "other")


def _claimed_lines(f: dict) -> list:
    """What a claims form claims, to tell whether it changed: each drug (name, quantity, cost), each service, the total."""
    n = lambda v: round(float(v or 0), 2)   # noqa: E731
    return sorted([["drug", m.get("name") or "", n(m.get("quantity")) if str(m.get("quantity") or 0).replace(".", "", 1).isdigit() else 0,
                    n(m.get("cost"))] for m in f.get("medications") or []]
                  + [[g, i.get("description") or "", 1, n(i.get("cost"))] for g in _SERVICE_GROUPS for i in f.get(g) or []]) + [n(f.get("total"))]


def _with_signed_copy(conn, form: dict, as_signed: bool) -> dict:
    """Add what the patient signed: when, for how much, and whether the form changed since. as_signed returns that copy
    itself (with the pharmacist's and HMO officer's confirmations, which come after the patient's signature)."""
    from src.fin.db import q1 as _q1
    c = _q1(conn, "SELECT form, total, signed_at, signed_via FROM royan_claim_form_copies WHERE encounter_id=%s ORDER BY id DESC LIMIT 1",
            (form.get("encounter_id"),)) if form.get("encounter_id") else None
    if not c:
        if as_signed:
            raise HTTPException(status_code=404, detail="No signed copy is kept for this visit")
        return form
    info = {"signed_at": c["signed_at"], "total": float(c["total"] or 0), "via": c["signed_via"],
            "changed": _claimed_lines(c["form"]) != _claimed_lines(form), "shown": as_signed}
    if as_signed:
        later = {k: v for k, v in form.items() if k.startswith(("pharmacist_", "officer_", "verified_"))}
        form = {**{k: v for k, v in c["form"].items() if k not in ("officer_signature_url", "pharmacist_signature_url")}, **later}
    return {**form, "signed_copy": info}


def _hmo_officer(who: Optional[str]) -> dict:
    """Who confirmed the claim (HMO officer or pharmacist): their name and title, for the record. Nothing of theirs prints
    on the claims form (client, 17 Dec 2026)."""
    if not who:
        return {}
    if "@" not in str(who) and str(who).count("-") != 4:   # words ("Signed by the patient"), not a person's id
        return {"officer_name": who}
    try:
        col = "email" if "@" in str(who) else "user_id"
        st = (db.table("royan_staff").select("id,full_name,designation,role").eq(col, who).limit(1).execute().data or [None])[0]
        if not st:
            return {"officer_name": who}
        return {"officer_name": st.get("full_name") or who, "officer_title": st.get("designation") or "HMO Officer"}
    except Exception as exc:
        logger.warning("claim confirmer lookup failed: %s", exc)
        return {"officer_name": who}


@router.get("/bills/{bill_id}/claims-form")
def get_claims_form(bill_id: int, user=Depends(verify_jwt)):
    """Royan's HMO claims form for the visit on this bill: HMO, card number, diagnoses, investigations, consultation,
    admission, and the drugs dispensed with dosage, duration and cost - with the patient's signature taken at the
    pharmacy tablet. Everything billed for the visit (same company) is gathered, not only this bill."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    bill = _get_bill(bill_id)
    company = bill.get("entity") or "ROYAN"
    with _tx() as conn:
        enc = _q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (bill["encounter_id"],)) if bill.get("encounter_id") else None
        bill_ids = [bill_id]
        if enc:
            bill_ids = [r["id"] for r in _q(conn, """SELECT id FROM royan_billing WHERE encounter_id=%s AND status <> 'void'
                                                      AND COALESCE(entity,'ROYAN')=%s""", (enc["id"], company))] or [bill_id]
        form = _claims_form_core(conn, patient_id=bill["patient_id"], enc=enc, company=company,
                                 bill_ids=bill_ids, bill_number=bill.get("bill_number"), hmo_id=bill.get("hmo_id"))
        return _with_signed_copy(conn, form, False)


@router.get("/encounters/{encounter_id}/claims-form")
def get_claims_form_for_encounter(encounter_id: int, as_signed: bool = False, user=Depends(verify_jwt)):
    """The same HMO claims form, reached from a visit (the HMO desk opens it by clicking a visit in the patient's
    side panel). Gathers every non-void bill on the encounter; a pre-go-live visit with no itemised bill still
    renders the header, diagnoses and any dispensed drugs so the desk can see what the visit was."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    with _tx() as conn:
        enc = _q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc:
            raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")
        parts = visit_encounters(conn, enc)
        ids = [p["id"] for p in parts]
        charges = hope_charges(conn, enc) if enc.get("external_source") else None
        if encounter_id != ids[0]:   # opened from the visit's pharmacy or lab record: the form is the visit's
            signed = enc if enc.get("claim_signature_url") else {}
            enc = {**parts[0], **{k: v for k, v in signed.items() if k.startswith(("claim_", "hmo_verif"))}}
        bills = _q(conn, """SELECT id, bill_number, hmo_id, COALESCE(entity,'ROYAN') AS entity FROM royan_billing
                            WHERE encounter_id = ANY(%s) AND status <> 'void' ORDER BY id""", (ids,))
        if bills:
            company = bills[0]["entity"]
            bill_ids = [b["id"] for b in bills]
            bill_number = bills[0].get("bill_number")
            hmo_id = bills[0].get("hmo_id")
        else:
            company, bill_ids, bill_number, hmo_id = "ROYAN", [], None, None
        if charges and charges["payer"]:
            hmo_id = None   # imported: the payer Hope billed, not whatever the summary bill carried
        form = _claims_form_core(conn, patient_id=enc["patient_id"], enc=enc, company=company,
                                 bill_ids=bill_ids, bill_number=bill_number, hmo_id=hmo_id, ids=ids, charges=charges)
        return _with_signed_copy(conn, form, as_signed)


# ─── Inpatient Running Bill ───────────────────────────────────────────────────

class InpatientLineCreate(BaseModel):
    service_name: str = Field(..., min_length=1)
    quantity: float = Field(1.0, gt=0)
    unit_price: float = Field(..., ge=0)
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.post("/inpatient-bill/{encounter_id}/lines", status_code=201)
def add_inpatient_line(encounter_id: int, payload: InpatientLineCreate, user=Depends(verify_jwt)):
    """Append a charge line to an encounter's running inpatient bill."""
    enc = db.table(TABLE_ENCOUNTERS).select("id,patient_id").eq("id", encounter_id).execute()
    if not enc.data:
        raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")
    patient_id = enc.data[0]["patient_id"]

    from src.constants import TABLE_INPATIENT_BILL_LINES
    from datetime import datetime, timezone
    data = {
        "encounter_id": encounter_id,
        "patient_id": patient_id,
        "service_name": payload.service_name,
        "quantity": payload.quantity,
        "unit_price": payload.unit_price,
        "total": round(payload.quantity * payload.unit_price, 2),
        "charged_by": user.get("sub") or user.get("email"),
        "charged_at": datetime.now(timezone.utc).isoformat(),
        "notes": payload.notes,
    }
    try:
        result = db.table(TABLE_INPATIENT_BILL_LINES).insert(data).execute()
    except Exception as exc:
        logger.error("Inpatient bill line insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to add charge line")

    line = (result.data or [data])[0]
    audit_event(
        "inpatient_bill_line_added",
        {"service_name": payload.service_name, "total": data["total"]},
        actor_id=user.get("sub"),
        subject_type="encounter",
        subject_id=str(encounter_id),
    )
    return {"ok": True, "line": line}


@router.get("/inpatient-bill/{encounter_id}")
def get_inpatient_bill(encounter_id: int, user=Depends(verify_jwt)):
    """Get all charge lines and running total for an inpatient encounter."""
    enc = db.table(TABLE_ENCOUNTERS).select("id,patient_id,status").eq("id", encounter_id).execute()
    if not enc.data:
        raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")

    from src.constants import TABLE_INPATIENT_BILL_LINES
    result = (
        db.table(TABLE_INPATIENT_BILL_LINES)
        .select("*")
        .eq("encounter_id", encounter_id)
        .order("charged_at")
        .execute()
    )
    lines = result.data or []
    running_total = sum(float(l.get("total") or 0) for l in lines)
    return {
        "encounter_id": encounter_id,
        "lines": lines,
        "line_count": len(lines),
        "running_total": round(running_total, 2),
    }


# -- Discount approval --------------------------------------------------------
#
# "the cashier can add a discount and then admin can then confirm or reject that
# discount. So admin will have a UI card in their dashboard that shows them that
# there is a new discount waiting for approval."
#
# The discount amount lives on the bill as before; what is new is that applying
# one now records who asked, why, and who agreed.

class DiscountRequest(BaseModel):
    amount: float = Field(..., ge=0)
    reason: Optional[str] = None


class DiscountDecision(BaseModel):
    approve: bool
    note: Optional[str] = None


def _generate_receipt_number(entity: str = "ROYAN") -> Optional[str]:
    """Hospital receipt number (Scancare's own SCR- series for Scancare bills). Best-effort: a payment must never fail
    because numbering did, but a missing number is visible rather than silently faked."""
    fn = {"SCANCARE": "generate_scancare_receipt_number", "UROLOGY": "generate_urology_receipt_number"}.get(entity, "generate_receipt_number")
    try:
        result = db.rpc(fn, {}).execute()
        if result.data:
            row = result.data[0]
            return row.get(fn) if isinstance(row, dict) else str(row)
    except Exception as exc:
        logger.warning("Receipt number generation failed: %s", exc)
    return None


@router.post("/bills/{bill_id}/request-discount")
def request_discount(bill_id: int, payload: DiscountRequest, user=Depends(verify_jwt)):
    """A discount is asked for and goes to an admin for a decision (approved from anywhere - the admin is notified).
    Pharmacy meeting (Dec 2026): the cashier does not give discounts - their job is to receive payment; the
    department (the pharmacy, the doctor, finance, the HMO desk) asks for it."""
    roles = {str(r) for r in (user.get("roles") or [])}
    if roles and roles <= {"cashier", "receptionist"}:
        raise HTTPException(status_code=403, detail="The cashier does not give discounts - the department asks for one and an admin approves it.")
    bill = _get_bill(bill_id)
    if bill.get("status") == "paid":
        raise HTTPException(status_code=409, detail="This bill is already settled.")

    subtotal = _num(bill.get("subtotal"), 0.0)
    if payload.amount > subtotal:
        raise HTTPException(
            status_code=422,
            detail="A discount cannot exceed the bill subtotal (%s)." % subtotal,
        )

    now = dt.datetime.now(dt.timezone.utc).isoformat()
    db.table(TABLE_BILLING).update({
        "discount": payload.amount,
        "discount_status": "pending",
        "discount_reason": payload.reason,
        "discount_requested_by": user.get("sub"),
        "discount_requested_at": now,
    }).eq("id", bill_id).execute()

    audit_event(
        "bill_discount_requested",
        {"bill_id": bill_id, "amount": payload.amount, "reason": payload.reason},
        actor_id=user.get("sub"), subject_type="bill", subject_id=str(bill_id),
    )
    # the approvers hear of it wherever they are (laptop or phone) - the bill waits for their decision
    try:
        from src.fin.db import q as _q, tx as _tx
        from src.services.staff_workspace import notify
        with _tx() as _c:
            approvers = [r["id"] for r in _q(_c, """SELECT id::text AS id FROM royan_users WHERE is_active
                                                    AND roles && ARRAY['admin','management']::text[]""")]
            notify(_c, approvers, "discount_request", "action",
                   f"Discount to approve: ₦{float(payload.amount):,.2f} on bill {bill.get('bill_number') or bill_id}",
                   payload.reason, link_type="bill", link_id=str(bill_id), actor=user.get("sub"))
    except Exception as exc:
        logger.warning("Discount notification failed: %s", exc)
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "discount_status": "pending", "discount": payload.amount}


@router.post("/bills/{bill_id}/discount-decision")
def decide_discount(bill_id: int, payload: DiscountDecision, user=Depends(verify_jwt)):
    """Admin approves or rejects. Rejecting clears the discount rather than
    leaving it applied-but-unapproved, which would be indistinguishable from an
    approved one on every other screen."""
    # Maker-checker: approving was open to any login, including the cashier who applied the discount.
    if not {"admin", "management", "finance"} & set(user.get("roles") or []):
        raise HTTPException(status_code=403, detail="Discounts are approved by finance, management or an admin")
    bill = _get_bill(bill_id)
    if payload.approve and bill.get("discount_requested_by") and str(bill["discount_requested_by"]) == str(user.get("sub")):
        raise HTTPException(status_code=403, detail="Someone other than the person who applied the discount must approve it")
    if bill.get("discount_status") != "pending":
        raise HTTPException(
            status_code=409,
            detail="This bill has no discount awaiting approval (it is '%s')." % bill.get("discount_status"),
        )

    now = dt.datetime.now(dt.timezone.utc).isoformat()
    update = {
        "discount_status": "approved" if payload.approve else "rejected",
        "discount_decided_by": user.get("sub"),
        "discount_decided_at": now,
        "discount_decision_note": payload.note,
    }
    if not payload.approve:
        update["discount"] = 0

    db.table(TABLE_BILLING).update(update).eq("id", bill_id).execute()
    if payload.approve:
        post_to_books("BILL_DISCOUNT", bill_id, user.get("sub"))

    audit_event(
        "bill_discount_%s" % ("approved" if payload.approve else "rejected"),
        {"bill_id": bill_id, "amount": bill.get("discount"), "note": payload.note},
        actor_id=user.get("sub"), subject_type="bill", subject_id=str(bill_id),
    )
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "discount_status": update["discount_status"]}


class WardRateUpdate(BaseModel):
    daily_rate: float = Field(..., ge=0)


@router.get("/ward-rates")
def list_ward_rates(user=Depends(verify_jwt)):
    """Nightly bed rates per ward, and which are still unpriced.

    Surfaced as its own listing because an unpriced ward silently bills every
    admission at zero, and nothing else in the app would show that.
    """
    try:
        wards = db.table(TABLE_WARDS).select("id,name,daily_rate").order("name").execute().data or []
    except Exception:
        return {"wards": [], "count": 0, "unpriced": 0}
    unpriced = sum(1 for w in wards if not _num(w.get("daily_rate"), 0.0))
    return {"wards": wards, "count": len(wards), "unpriced": unpriced}


@router.patch("/ward-rates/{ward_id}")
def set_ward_rate(ward_id: int, payload: WardRateUpdate, user=Depends(verify_jwt)):
    """Set a ward's nightly bed rate."""
    from src.services.grants import require_prices
    require_prices(user)
    try:
        db.table(TABLE_WARDS).update({"daily_rate": payload.daily_rate}).eq("id", ward_id).execute()
    except Exception as exc:
        logger.error("Ward rate update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not save the ward rate")
    audit_event(
        "ward_rate_set", {"ward_id": ward_id, "daily_rate": payload.daily_rate},
        actor_id=user.get("sub"), subject_type="ward", subject_id=str(ward_id),
    )
    invalidate_cache_tags("billing", "wards", "hospital")
    return {"ok": True, "ward_id": ward_id, "daily_rate": payload.daily_rate}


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
def one_bill_for_visit(encounter_id: int, entity: str = Query("ROYAN"), user=Depends(require_role("admin", "finance", "management", "cashier"))):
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
    from src.services.stage_billing import unbilled_order_items
    if any(s.unit_price is not None for s in payload.services):      # a price typed instead of the list's
        from src.services.grants import require_prices
        require_prices(user)
    try:
        with _tx() as conn:
            ids = cashier_list.add_services(conn, encounter_id, [s.model_dump() for s in payload.services], user.get("sub") or "staff")
            enc = _q1(conn, "SELECT patient_id, encounter_type, bed_id FROM royan_encounters WHERE id = %s", (encounter_id,))
            mine = {str(i) for i in ids}
            items = [i for i in unbilled_order_items(conn, encounter_id)["ROYAN"] if i["source"] == "inpatient_line" and i["source_id"] in mine]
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


# -- Refunds (client, 26 Dec 2026) ---------------------------------------------
# The cashier starts a refund on a paid bill; the accounts team pays it and marks it done; the books follow. See services/refunds.

class RefundLine(BaseModel):
    bill_item_id: int
    quantity: float = Field(..., gt=0)


class RefundStart(BaseModel):
    lines: list[RefundLine] = Field(default_factory=list)
    amount: Optional[float] = Field(None, gt=0)
    reason: str = Field(..., min_length=3, max_length=500)


class RefundNote(BaseModel):
    reason: Optional[str] = Field(None, max_length=500)


class RefundPaid(BaseModel):
    method: str
    reference: Optional[str] = Field(None, max_length=120)
    note: Optional[str] = Field(None, max_length=500)


_REFUND_DESK = ("admin", "management", "cashier", "finance", "accountant", "accounts", "cfo")
_REFUND_PAYERS = ("admin", "management", "finance", "accountant", "accounts", "cfo")


@router.get("/refunds")
def list_refunds(state: str = Query("open", pattern="^(open|done)$"), user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    return refunds.listing(state)


@router.get("/bills/{bill_id}/refundable")
def bill_refundable(bill_id: int, user=Depends(require_role(*_REFUND_DESK))):
    from src.fin.db import tx as _tx
    from src.services import refunds
    with _tx() as conn:
        return {"refundable": max(refunds.refundable(conn, bill_id), 0.0), "overpaid": max(refunds._overpaid(conn, bill_id), 0.0)}


@router.post("/bills/{bill_id}/refunds", status_code=201)
def start_refund(bill_id: int, payload: RefundStart, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    out = refunds.request(bill_id, [ln.model_dump() for ln in payload.lines], payload.amount, payload.reason, user)
    invalidate_cache_tags("billing", "hospital")
    return out


@router.post("/bills/{bill_id}/refunds/overpaid", status_code=201)
def start_overpaid_refund(bill_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    out = refunds.start_overpaid(bill_id, payload.reason, user)
    invalidate_cache_tags("billing", "hospital")
    return out


@router.post("/refunds/{refund_id}/start")
def start_suggested_refund(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    return refunds.suggested_start(refund_id, payload.reason, user)


@router.post("/refunds/{refund_id}/dismiss")
def dismiss_refund(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    return refunds.dismiss(refund_id, payload.reason or "", user)


@router.post("/refunds/{refund_id}/paid")
def refund_paid(refund_id: int, payload: RefundPaid, user=Depends(require_role(*_REFUND_PAYERS))):
    from src.services import refunds
    out = refunds.pay(refund_id, payload.method, payload.reference, payload.note, user)
    invalidate_cache_tags("billing", "hospital", "executive")
    return out


@router.post("/refunds/{refund_id}/decline")
def decline_refund(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_PAYERS))):
    from src.services import refunds
    return refunds.decline(refund_id, payload.reason or "", user)


# -- The correction pen -------------------------------------------------------
#
# "the correction pen feature allows the admin to handle refunds, confirm
# discounts, and... if a patient requests a bag of blood which is about 90k and
# doesn't use it, they have to split the bill so the patient doesn't pay the
# full bill. Admin also needs to be able to track that."
#
# Every correction is an ADDED row, never an edit. The bill's own figures are
# left alone and the effective total is derived from the trail, so "it says 40k"
# always comes with "it said 90k until Tuesday, changed by X, because Y".
#
# Admin-only. These move money after the fact, which is exactly the operation
# that needs a name attached to it.

class BillAdjustmentCreate(BaseModel):
    adjustment_type: str = Field(..., description="reduction | reallocation | refund")
    amount: float = Field(..., gt=0)
    reason: str = Field(..., min_length=3, max_length=500)
    bill_item_id: Optional[int] = None
    line_label: Optional[str] = None
    reallocated_to: Optional[str] = None
    payment_id: Optional[int] = None


def _adjustment_totals(billing_id: int) -> dict:
    """What the trail has done to this bill so far."""
    try:
        rows = (
            db.table("royan_bill_adjustments").select("*")
            .eq("billing_id", billing_id).order("adjusted_at").execute().data or []
        )
    except Exception:
        return {"adjustments": [], "reduced": 0.0, "refunded": 0.0, "reallocated": 0.0}

    # A reversal cancels the row it points at, so neither counts toward the
    # effective total. Netting them out here keeps every caller consistent.
    reversed_ids = {r["reverses_id"] for r in rows if r.get("reverses_id")}
    live = [r for r in rows if r["id"] not in reversed_ids and r["adjustment_type"] != "reversal"]

    def total(kind):
        return round(sum(_num(r.get("amount")) for r in live if r["adjustment_type"] == kind), 2)

    return {
        "adjustments": rows,
        "reduced": total("reduction"),
        "refunded": total("refund"),
        "reallocated": total("reallocation"),
    }


@router.get("/bills/{bill_id}/adjustments")
def list_bill_adjustments(bill_id: int, user=Depends(verify_jwt)):
    """The correction trail for one bill, and what it nets to."""
    bill = _get_bill(bill_id)
    totals = _adjustment_totals(bill_id)
    subtotal = _num(bill.get("subtotal"), 0.0)
    # Reductions and reallocations both lower what THIS patient owes; a refund
    # returns money already taken and does not change the charge itself.
    effective = round(subtotal - totals["reduced"] - totals["reallocated"], 2)
    return {
        "bill_id": bill_id,
        **totals,
        "original_subtotal": subtotal,
        "effective_subtotal": max(effective, 0.0),
    }


@router.post("/bills/{bill_id}/adjust", status_code=201)
def adjust_bill(bill_id: int, payload: BillAdjustmentCreate, user=Depends(require_role("admin"))):
    """Reduce, reallocate or refund part of a bill."""
    if payload.adjustment_type not in ("reduction", "reallocation", "refund"):
        raise HTTPException(
            status_code=422,
            detail="adjustment_type must be reduction, reallocation or refund",
        )
    bill = _get_bill(bill_id)
    before = _adjustment_totals(bill_id)
    subtotal = _num(bill.get("subtotal"), 0.0)

    if payload.adjustment_type in ("reduction", "reallocation"):
        headroom = subtotal - before["reduced"] - before["reallocated"]
        if payload.amount > headroom + 0.001:
            raise HTTPException(
                status_code=422,
                detail="Adjustments would exceed the bill. %s remains adjustable." % round(headroom, 2),
            )
        amount_before = round(subtotal - before["reduced"] - before["reallocated"], 2)
        amount_after = round(amount_before - payload.amount, 2)
    else:
        # Refunds are bounded by what was actually taken, not by the bill.
        try:
            paid_rows = db.table(TABLE_PAYMENTS).select("amount").eq("billing_id", bill_id).execute().data or []
        except Exception:
            paid_rows = []
        paid = round(sum(_num(p.get("amount")) for p in paid_rows), 2)
        headroom = paid - before["refunded"]
        if payload.amount > headroom + 0.001:
            raise HTTPException(
                status_code=422,
                detail="Cannot refund more than was paid. %s remains refundable." % round(headroom, 2),
            )
        amount_before = headroom
        amount_after = round(headroom - payload.amount, 2)

    if payload.adjustment_type == "reallocation" and not (payload.reallocated_to or "").strip():
        raise HTTPException(
            status_code=422,
            detail="A reallocation must say who is carrying the amount instead.",
        )

    row = {
        "billing_id": bill_id,
        "patient_id": bill.get("patient_id"),
        "adjustment_type": payload.adjustment_type,
        "amount": payload.amount,
        "amount_before": amount_before,
        "amount_after": amount_after,
        "bill_item_id": payload.bill_item_id,
        "line_label": payload.line_label,
        "reallocated_to": payload.reallocated_to,
        "payment_id": payload.payment_id,
        "reason": payload.reason.strip(),
        "adjusted_by": user.get("sub"),
    }
    try:
        created = db.table("royan_bill_adjustments").insert(row).execute()
    except Exception as exc:
        logger.error("Bill adjustment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not record the adjustment")

    _audit("bill_adjusted", {
        "type": payload.adjustment_type, "amount": payload.amount,
        "reason": payload.reason, "reallocated_to": payload.reallocated_to,
    }, user, "bill", bill_id)
    adj_row = (created.data or [{}])[0]
    if adj_row.get("id"):
        post_to_books("BILL_ADJUSTMENT", adj_row["id"], user.get("sub"))
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "adjustment": (created.data or [row])[0], **_adjustment_totals(bill_id)}


@router.post("/bills/{bill_id}/adjustments/{adjustment_id}/reverse", status_code=201)
def reverse_adjustment(
    bill_id: int, adjustment_id: int, payload: BillAdjustmentCreate, user=Depends(require_role("admin"))
):
    """Undo an adjustment made in error — by adding a reversal, not deleting it.

    Deleting would leave no trace that the first correction ever happened, which
    is precisely what someone covering a mistake would want.
    """
    found = (
        db.table("royan_bill_adjustments").select("*")
        .eq("id", adjustment_id).eq("billing_id", bill_id).limit(1).execute().data
    )
    if not found:
        raise HTTPException(status_code=404, detail="Adjustment not found on this bill")
    original = found[0]

    already = (
        db.table("royan_bill_adjustments").select("id")
        .eq("reverses_id", adjustment_id).limit(1).execute().data
    )
    if already:
        raise HTTPException(status_code=409, detail="That adjustment has already been reversed.")

    row = {
        "billing_id": bill_id,
        "patient_id": original.get("patient_id"),
        "adjustment_type": "reversal",
        "amount": original["amount"],
        "reason": payload.reason.strip(),
        "reverses_id": adjustment_id,
        "adjusted_by": user.get("sub"),
        "line_label": original.get("line_label"),
    }
    try:
        created = db.table("royan_bill_adjustments").insert(row).execute()
    except Exception as exc:
        logger.error("Adjustment reversal failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not record the reversal")

    _audit("bill_adjustment_reversed",
           {"adjustment_id": adjustment_id, "reason": payload.reason}, user, "bill", bill_id)
    rev_row = (created.data or [{}])[0]
    if rev_row.get("id"):
        post_to_books("BILL_ADJUSTMENT", rev_row["id"], user.get("sub"))
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "reversal": (created.data or [row])[0], **_adjustment_totals(bill_id)}



# ── Stage billing: front-desk quote, release, clearance, consultation fees ────────────────────────────

@router.get("/encounters/{encounter_id}/front-desk-quote")
def front_desk_quote(encounter_id: int, specialty: Optional[str] = None, kind: Optional[str] = None, user=Depends(verify_jwt)):
    """What the front desk will bill: registration (new patients) and the consultation, pre-filled."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services import stage_billing as sb
    with _tx() as conn:
        enc = _q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc:
            raise HTTPException(status_code=404, detail="Encounter not found")
        return {"items": sb.front_desk_items(conn, enc, specialty, kind), "consultation": sb.consultation_quote(conn, enc, specialty, kind),
                "new_patient": sb.is_new_patient(conn, enc["patient_id"], encounter_id)}


@router.get("/visit-purposes")
def list_visit_purposes(user=Depends(verify_jwt)):
    """The visit types the front desk offers (items 2.2 / 2.3), each with its fee rule and the services it can pick."""
    from src.fin.db import tx as _tx
    from src.services import stage_billing as sb
    with _tx() as conn:
        return {"purposes": sb.visit_purposes(conn)}


class VisitPurposeUpdate(BaseModel):
    label: Optional[str] = Field(None, min_length=2)
    description: Optional[str] = None
    charge_registration: Optional[bool] = None
    charge_consultation: Optional[bool] = None
    needs_specialty: Optional[bool] = None
    default_department: Optional[str] = None
    is_active: Optional[bool] = None
    desk_service_ids: Optional[List[int]] = None   # the short list the desk picks from (procedures)


@router.get("/visit-purposes/all")
def list_all_visit_purposes(user=Depends(verify_jwt)):
    """Every visit type, switched off ones included - for the fee schedule page."""
    from src.fin.db import tx as _tx
    from src.services import stage_billing as sb
    with _tx() as conn:
        rows = sb.visit_purpose_rows(conn, active_only=False)
    for r in rows:   # the page shows the rule; a short desk list (procedures) is shown and edited there
        svcs = r.pop("services", [])
        r["service_count"] = len(svcs)
        r["desk_services"] = svcs if r.get("desk_service_ids") else []
    return {"purposes": rows}


@router.put("/visit-purposes/{code}")
def update_visit_purpose(code: str, payload: VisitPurposeUpdate, user=Depends(require_role("admin", "finance", "management"))):
    """Finance changes a visit type's fee rule: whether new patients pay registration, whether a consultation is
    charged, whether it needs a specialist clinic, its department, or switches it off."""
    from src.constants import HOSPITAL_DEPARTMENTS
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    data = {k: v for k, v in payload.model_dump().items() if v is not None}
    if data.get("default_department") and data["default_department"] not in HOSPITAL_DEPARTMENTS:
        raise HTTPException(status_code=422, detail=f"Unknown department '{data['default_department']}'")
    if code == "consultation" and data.get("is_active") is False:
        raise HTTPException(status_code=422, detail="The doctor consultation visit type cannot be switched off")
    with _tx() as conn:
        if data.get("desk_service_ids") is not None:
            ids = list(dict.fromkeys(int(x) for x in data["desk_service_ids"]))
            found = {r["id"] for r in _q(conn, "SELECT id FROM royan_service_catalog WHERE id = ANY(%s) AND category <> 'imaging'", (ids,))}
            if set(ids) - found:
                raise HTTPException(status_code=422, detail=f"Not on the price list: {sorted(set(ids) - found)}")
            data["desk_service_ids"] = ids
        if not data:
            row = _q1(conn, "SELECT * FROM royan_visit_purposes WHERE code=%s", (code,))
        else:
            sets = ", ".join(f"{k}=%s" for k in data)
            row = _q1(conn, f"UPDATE royan_visit_purposes SET {sets}, updated_by=%s, updated_at=now() WHERE code=%s RETURNING *",
                      list(data.values()) + [user.get("sub"), code])
    if not row:
        raise HTTPException(status_code=404, detail="Visit type not found")
    _audit("visit_purpose_saved", data, user, "visit_purpose", code)
    return row


@router.get("/consultation-quote")
def consultation_quote_for(patient_id: int, department: Optional[str] = None, doctor_id: Optional[str] = None,
                           specialty: Optional[str] = None, kind: Optional[str] = None, purpose: Optional[str] = None,
                           service_ids: Optional[str] = Query(None, description="comma-separated catalogue ids"),
                           payer_type: Optional[str] = None, payer_hmo_id: Optional[int] = None, user=Depends(verify_jwt)):
    """Before the encounter exists: what the front desk will bill for this patient and visit type - registration
    (new patients), the consultation (doctor / specialist visits), the ANC booking or follow-up and each service
    picked - line by line."""
    from src.fin.db import tx as _tx
    from src.services import stage_billing as sb
    from src.services.coverage import counter_insurance
    def _ids(s):
        return [int(x) for x in (s or "").split(",") if x.strip().isdigit()]
    ids = _ids(service_ids)
    with _tx() as conn:
        p = sb.purpose(conn, purpose)
        fake = {"id": 0, "patient_id": patient_id, "department": department, "doctor_id": doctor_id, "visit_purpose": p["code"]}
        payer = counter_insurance(patient_id, payer_type, payer_hmo_id, None) if payer_type else None
        fake["payer_hmo"] = (payer or {}).get("hmo_id")          # the price agreed with whoever pays this visit
        from src.services.monthly_billing import on_account
        monthly = on_account(conn, patient_id)
        c = sb.consultation_quote(conn, fake, specialty, kind) if p["charge_consultation"] else None
        new = sb.is_new_patient(conn, patient_id, 0)
        lines = sb.front_desk_items(conn, fake, specialty, kind, None, ids)
        reg = next(({"name": i["description"], "base_price": i["unit_price"]} for i in lines if i["source"] == "registration"), None)
        uro = sb.urology_services(conn)
        out = [{"description": i["description"], "service_id": i.get("service_id"), "amount": float(i["unit_price"]) * float(i["quantity"]), "source": i["source"],
                "list_price": i.get("list_price"), "not_covered": bool(i.get("not_covered")),
                "entity": sb.UROLOGY if str(i.get("service_id") or "").isdigit() and int(i["service_id"]) in uro else "ROYAN"} for i in lines]
        total = round(sum(l["amount"] for l in out), 2)
        return {"purpose": {"code": p["code"], "label": p["label"]}, "consultation": c, "new_patient": new,
                "registration": reg, "lines": out, "monthly_billing": monthly,
                "total": total}


class ReleaseRequest(BaseModel):
    reason: str = Field(..., min_length=3)


@router.post("/bills/{bill_id}/release")
def release_bill(bill_id: int, payload: ReleaseRequest, user=Depends(verify_jwt)):
    """Cashier: a part-paid bill's services may go ahead (the balance stays on the patient's account)."""
    bill = _get_bill(bill_id)
    if bill["status"] not in ("partial", "pending"):
        raise HTTPException(status_code=409, detail=f"Bill is '{bill['status']}' - nothing to release")
    db.table(TABLE_BILLING).update({"released_at": dt.datetime.now(dt.timezone.utc).isoformat(), "released_by": user.get("sub"),
                                    "release_reason": payload.reason}).eq("id", bill_id).execute()
    _audit("bill_released", {"reason": payload.reason, "status": bill["status"]}, user, "bill", bill_id)
    return {"ok": True, "bill_id": bill_id}


class OrderRelease(BaseModel):
    source: str = Field(..., pattern="^(lab_order|radiology_order|prescription|theatre_case)$")
    source_id: str
    reason: str = Field(..., min_length=3)


class OrderToBill(BaseModel):
    source: str = Field(..., pattern="^(lab_order|radiology_order|prescription|theatre_case)$")
    source_id: str


@router.post("/releases")
def release_order(payload: OrderRelease, user=Depends(require_role("admin", "finance", "management"))):
    """Supervisor: let one order be served before payment (emergency, credit agreed...). Recorded with the reason."""
    from src.fin.db import ex as _ex, tx as _tx
    with _tx() as conn:
        _ex(conn, """INSERT INTO royan_service_releases (source, source_id, reason, released_by) VALUES (%s,%s,%s,%s)
                     ON CONFLICT (source, source_id) DO UPDATE SET reason=EXCLUDED.reason, released_by=EXCLUDED.released_by,
                     released_at=now()""", (payload.source, payload.source_id, payload.reason, user.get("email") or user.get("sub")))
    _audit("order_released_unpaid", payload.model_dump(), user, payload.source, payload.source_id)
    return {"ok": True}


@router.post("/orders/bill", status_code=201)
def bill_order(payload: OrderToBill, user=Depends(verify_jwt)):
    """The department found an order with no bill yet: raise it, so the patient can go and pay at the cashier."""
    from src.services.stage_billing import bill_one
    out = bill_one(payload.source, int(payload.source_id), user)
    if out.get("unpriced"):
        raise HTTPException(status_code=422, detail=f"{out['unpriced']} has no price on file. The cashier sets it when billing the visit.")
    if not out:
        raise HTTPException(status_code=409, detail="This order is already on a bill, or it is not on a visit.")
    return out


@router.get("/clearance")
def order_clearance(source: str, source_id: str, user=Depends(verify_jwt)):
    """May lab / radiology / pharmacy serve this order yet?"""
    from src.services.stage_billing import clearance
    return clearance(source, source_id)


@router.get("/consultation-tariffs")
def list_consultation_tariffs(user=Depends(verify_jwt)):
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        tariffs = _q(conn, """SELECT t.*, a.name AS initial_name, a.base_price AS initial_price, f.name AS follow_up_name,
                                     f.base_price AS follow_up_price, r.name AS review_name, r.base_price AS review_price
                              FROM royan_consultation_tariffs t
                              LEFT JOIN royan_service_catalog a ON a.id=t.initial_service_id
                              LEFT JOIN royan_service_catalog f ON f.id=t.follow_up_service_id
                              LEFT JOIN royan_service_catalog r ON r.id=t.review_service_id ORDER BY t.specialty""")
        doctors = _q(conn, """SELECT s.id::text AS doctor_id, s.full_name, s.specialty AS staff_specialty, s.department,
                                     d.tariff_id, d.initial_fee, d.follow_up_fee
                              FROM royan_staff s LEFT JOIN royan_doctor_consultation_fees d ON d.doctor_id=s.id
                              WHERE royan_sees_patients(s.id) ORDER BY s.full_name""")
        reg = _q(conn, """SELECT s.id, s.name, s.base_price FROM royan_billing_settings k JOIN royan_service_catalog s ON s.id::text=k.value
                          WHERE k.key='registration_service_id'""")
        mode = _q(conn, "SELECT value FROM royan_billing_settings WHERE key='pay_first'")
        sig = {r["key"]: r["value"] for r in _q(conn, "SELECT key, value FROM royan_billing_settings WHERE key = ANY(%s)",
                                               (list(SIGNATORY_KEYS),))}

    # Resolve each doctor's EFFECTIVE specialty + default fee for display, using the same precedence the cashier's
    # quote uses (consultation_quote): their own explicit tariff, else a match on their staff specialty, else their
    # department, else General Practice. So the admin page shows the real specialty + what the patient will actually
    # be charged, instead of a bare "From staff record". The doctor's own fee still overrides when it is set.
    # Most doctors carry their field in `department`, spelled their own way ("General Practitioner", "Pediatric"),
    # so a synonym map folds the common spellings onto the tariff names before matching.
    _SYN = {
        "general practitioner": "general practice", "general medicine": "general practice",
        "general": "general practice", "physician": "general practice", "opd": "general practice",
        "family medicine": "general practice", "gp": "general practice",
        "pediatric": "paediatrics", "pediatrics": "paediatrics", "paediatric": "paediatrics",
        "psychiatrist": "psychiatry", "general surgery": "surgery", "surgeon": "surgery",
        "ent": "ear, nose & throat", "ear nose and throat (ent)": "ear, nose & throat",
        "ear nose and throat": "ear, nose & throat", "ear, nose and throat": "ear, nose & throat",
        "neuro surgery": "neurosurgery", "obs & gyn": "gynaecology", "obstetrics & gynaecology": "gynaecology",
        "obstetrics and gynaecology": "gynaecology", "o&g": "gynaecology", "orthopedics": "orthopaedics",
    }

    def _canon(name):
        k = (name or "").strip().lower()
        return _SYN.get(k, k)

    by_id = {t["id"]: t for t in tariffs}
    by_spec = {(t.get("specialty") or "").strip().lower(): t for t in tariffs if t.get("specialty")}
    by_dept = {(t.get("department_code") or "").strip().lower(): t for t in tariffs if t.get("department_code")}
    gp = by_spec.get("general practice") or by_spec.get("general medicine")
    for doc in doctors:
        rt = by_id.get(doc.get("tariff_id")) if doc.get("tariff_id") else None
        if not rt and doc.get("staff_specialty"):
            rt = by_spec.get(_canon(doc["staff_specialty"]))
        if not rt and doc.get("department"):
            dep = doc["department"].strip().lower()
            rt = by_spec.get(_canon(dep)) or by_dept.get(dep)
        if not rt:
            rt = gp
        doc["resolved_tariff_id"] = rt["id"] if rt else None
        doc["resolved_specialty"] = rt.get("specialty") if rt else None
        doc["resolved_initial_price"] = rt.get("initial_price") if rt else None
        doc["resolved_follow_up_price"] = rt.get("follow_up_price") if rt else None

    return {"tariffs": tariffs, "doctors": doctors, "registration": reg[0] if reg else None,
            "pay_first": mode[0]["value"] if mode else "off", "signatories": sig}


class TariffUpdate(BaseModel):
    specialty: Optional[str] = None
    department_code: Optional[str] = None
    initial_service_id: Optional[int] = None
    follow_up_service_id: Optional[int] = None
    review_service_id: Optional[int] = None
    follow_up_days: Optional[int] = None
    is_active: Optional[bool] = None
    # prices: set on the specialty's consultation items in the service catalogue (created when missing)
    initial_price: Optional[float] = Field(None, ge=0)
    follow_up_price: Optional[float] = Field(None, ge=0)


def _price_tariff(conn, tariff: dict, initial_price: Optional[float], follow_up_price: Optional[float], actor: Optional[str]) -> dict:
    """Put the consultation prices on the specialty's catalogue items, creating the items when the specialty has none."""
    from src.fin.db import q1 as _q1
    for col, price, label, code in (("initial_service_id", initial_price, "Consultation", "INIT"),
                                     ("follow_up_service_id", follow_up_price, "Follow-up Consultation", "FUP")):
        if price is None:
            continue
        sid = tariff.get(col)
        if sid:
            _q1(conn, "UPDATE royan_service_catalog SET base_price=%s WHERE id=%s RETURNING id", (price, sid))
        else:
            name = f"{tariff['specialty']} {label}"
            svc_code = f"CONS-{''.join(ch for ch in tariff['specialty'].upper() if ch.isalnum())[:12]}-{code}"
            row = _q1(conn, """INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active)
                               VALUES (%s,%s,'consultation',%s,true)
                               ON CONFLICT (service_code) DO UPDATE SET base_price=EXCLUDED.base_price RETURNING id""",
                      (svc_code, name, price))
            tariff = _q1(conn, f"UPDATE royan_consultation_tariffs SET {col}=%s, updated_by=%s, updated_at=now() WHERE id=%s RETURNING *",
                         (row["id"], actor, tariff["id"]))
    return tariff


class TariffImport(BaseModel):
    rows: list[dict]


@router.post("/consultation-tariffs/import")
def import_consultation_tariffs(payload: TariffImport, user=Depends(verify_jwt)):
    """Upload the consultation price list (CSV/Excel rows: specialty, initial_fee, follow_up_fee, follow_up_days).
    An admin or Can change prices (22 Dec 2026).
    Known specialties are re-priced; new ones are added with their own catalogue items."""
    from src.services.grants import require_prices
    require_prices(user)
    from src.fin.db import q1 as _q1, tx as _tx

    def num(v):
        try:
            return None if v in (None, "") else float(str(v).replace(",", "").replace("₦", "").strip())
        except ValueError:
            return None

    done, skipped = [], []
    with _tx() as conn:
        for r in payload.rows:
            k = {str(a).strip().lower().replace(" ", "_"): b for a, b in r.items()}
            spec = str(k.get("specialty") or k.get("clinic") or "").strip()
            if not spec:
                skipped.append({"row": r, "why": "no specialty"})
                continue
            t = _q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE lower(specialty)=lower(%s)", (spec,))
            if not t:
                t = _q1(conn, "INSERT INTO royan_consultation_tariffs (specialty, updated_by) VALUES (%s,%s) RETURNING *", (spec, user.get("sub")))
            days = num(k.get("follow_up_days"))
            if days is not None:
                t = _q1(conn, "UPDATE royan_consultation_tariffs SET follow_up_days=%s WHERE id=%s RETURNING *", (int(days), t["id"]))
            _price_tariff(conn, t, num(k.get("initial_fee") or k.get("initial") or k.get("fee")),
                          num(k.get("follow_up_fee") or k.get("follow_up")), user.get("sub"))
            done.append(spec)
    _audit("consultation_tariffs_imported", {"count": len(done)}, user, "consultation_tariff", "import")
    return {"ok": True, "imported": done, "skipped": skipped}


@router.put("/consultation-tariffs/{tariff_id}")
def upsert_consultation_tariff(tariff_id: str, payload: TariffUpdate, user=Depends(verify_jwt)):
    """Edit a specialty's consultation items (or create one: tariff_id='new')."""
    from src.services.grants import require_prices
    require_prices(user)
    from src.fin.db import q1 as _q1, tx as _tx
    prices = {"initial_price": payload.initial_price, "follow_up_price": payload.follow_up_price}
    data = {k: v for k, v in payload.model_dump(exclude=set(prices)).items() if v is not None}
    with _tx() as conn:
        if tariff_id == "new":
            if not data.get("specialty"):
                raise HTTPException(status_code=422, detail="Name the specialty")
            cols = list(data)
            row = _q1(conn, f"INSERT INTO royan_consultation_tariffs ({', '.join(cols)}, updated_by) VALUES ({', '.join(['%s'] * len(cols))}, %s) RETURNING *",
                      [data[c] for c in cols] + [user.get("sub")])
        elif data:
            sets = ", ".join(f"{k}=%s" for k in data)
            row = _q1(conn, f"UPDATE royan_consultation_tariffs SET {sets}, updated_by=%s, updated_at=now() WHERE id=%s RETURNING *",
                      list(data.values()) + [user.get("sub"), int(tariff_id)])
        else:
            row = _q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE id=%s", (int(tariff_id),))
        if row and any(v is not None for v in prices.values()):
            row = _price_tariff(conn, row, prices["initial_price"], prices["follow_up_price"], user.get("sub"))
    if not row:
        raise HTTPException(status_code=404, detail="Specialty not found")
    _audit("consultation_tariff_saved", data, user, "consultation_tariff", row["id"])
    return row


class DoctorFee(BaseModel):
    tariff_id: Optional[int] = None
    initial_fee: Optional[float] = Field(None, ge=0)
    follow_up_fee: Optional[float] = Field(None, ge=0)


@router.put("/doctor-fees/{doctor_id}")
def set_doctor_fee(doctor_id: str, payload: DoctorFee, user=Depends(verify_jwt)):
    """A doctor's own specialty and consultation fee (blank fee = the specialty's tariff)."""
    from src.services.grants import require_prices
    require_prices(user)
    from src.fin.db import q1 as _q1, tx as _tx
    with _tx() as conn:
        row = _q1(conn, """INSERT INTO royan_doctor_consultation_fees (doctor_id, tariff_id, initial_fee, follow_up_fee, updated_by)
                           VALUES (%s,%s,%s,%s,%s) ON CONFLICT (doctor_id) DO UPDATE SET tariff_id=EXCLUDED.tariff_id,
                           initial_fee=EXCLUDED.initial_fee, follow_up_fee=EXCLUDED.follow_up_fee, updated_by=EXCLUDED.updated_by,
                           updated_at=now() RETURNING *""", (doctor_id, payload.tariff_id, payload.initial_fee, payload.follow_up_fee, user.get("sub")))
    _audit("doctor_consultation_fee_saved", payload.model_dump(), user, "doctor", doctor_id)
    return row


class BillingSetting(BaseModel):
    registration_service_id: Optional[int] = None
    registration_price: Optional[float] = Field(None, ge=0)
    pay_first: Optional[str] = Field(None, pattern="^(off|private_outpatient|all_but_hmo)$")
    # "Name, title" printed on invoices and receipts until staff signatures are on file
    signatory_bill_manager: Optional[str] = Field(None, max_length=120)
    signatory_med_supdt: Optional[str] = Field(None, max_length=120)
    signatory_authorised: Optional[str] = Field(None, max_length=120)


@router.put("/billing-settings")
def set_billing_settings(payload: BillingSetting, user=Depends(require_role("admin", "finance", "management"))):
    from src.fin.db import ex as _ex, tx as _tx
    with _tx() as conn:
        if payload.registration_price is not None:
            _ex(conn, """UPDATE royan_service_catalog SET base_price=%s WHERE id::text=(SELECT value FROM royan_billing_settings
                         WHERE key='registration_service_id')""", (payload.registration_price,))
        for k, v in payload.model_dump(exclude={"registration_price"}).items():
            if v is not None:
                _ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s,%s)
                             ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value""", (k, str(v)))
    _audit("billing_settings_saved", payload.model_dump(), user, "billing_settings", "1")
    return {"ok": True}



@router.get("/patients/{patient_id}/owed")
def patient_owed(patient_id: int, exclude_bill: Optional[int] = None, user=Depends(verify_jwt)):
    """What the patient still owes from bills not fully paid (part payments, released bills), oldest first, so the
    desk and the cashier see it when the patient comes back (walkthrough, 9 Dec 2026). Hope's history is not counted."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """SELECT b.id, b.bill_number, b.billed_at, COALESCE(b.entity,'ROYAN') AS company, b.status, b.encounter_id,
                                  b.released_at, b.patient_balance - COALESCE(p.paid,0) AS owed
                           FROM royan_billing b
                           LEFT JOIN LATERAL (SELECT SUM(amount) paid FROM royan_payments WHERE billing_id=b.id
                                              AND COALESCE(status,'posted') <> 'void') p ON TRUE
                           WHERE b.patient_id=%s AND b.external_source IS NULL AND b.status IN ('pending','partial','disputed')
                             AND (%s::bigint IS NULL OR b.id <> %s::bigint)
                             AND b.patient_balance - COALESCE(p.paid,0) > 0.009
                           ORDER BY b.billed_at""", (patient_id, exclude_bill, exclude_bill))
    for r in rows:
        r["owed"] = round(float(r["owed"]), 2)
    return {"bills": rows, "total": round(sum(r["owed"] for r in rows), 2)}


@router.get("/patients/{patient_id}/account")
def patient_account(patient_id: int, user=Depends(verify_jwt)):
    """The patient's account at the cashier: every bill (debit) and receipt (credit) with a running balance, per
    company (Royan / Scancare). Voided bills and receipts are listed but do not count. Hope history included."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    with _tx() as conn:
        patient = _q1(conn, "SELECT id, mrn, first_name, last_name, phone FROM royan_patients WHERE id=%s", (patient_id,))
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")
        rows = _q(conn, """
            SELECT 'bill' AS kind, b.id, b.id AS bill_id, b.bill_number AS ref, b.billed_at AS at, COALESCE(b.entity,'ROYAN') AS company,
                   b.status, COALESCE(b.patient_balance,0) AS debit, 0::numeric AS credit, b.stage, b.void_reason,
                   NULL::text AS method
              FROM royan_billing b WHERE b.patient_id=%s
            UNION ALL
            SELECT 'receipt', p.id, p.billing_id, COALESCE(p.receipt_number, 'PAY-'||p.id), p.received_at, COALESCE(b.entity,'ROYAN'),
                   COALESCE(p.status,'posted'), 0, p.amount, NULL, p.void_reason, p.payment_method
              FROM royan_payments p LEFT JOIN royan_billing b ON b.id=p.billing_id WHERE p.patient_id=%s
            ORDER BY at, kind""", (patient_id, patient_id))
    balances: dict[str, float] = {}
    lines = []
    for r in rows:
        void = r["status"] == "void"
        if not void:
            balances[r["company"]] = round(balances.get(r["company"], 0.0) + float(r["debit"] or 0) - float(r["credit"] or 0), 2)
        lines.append({**r, "debit": float(r["debit"] or 0), "credit": float(r["credit"] or 0), "void": void,
                      "balance": balances.get(r["company"], 0.0)})
    return {"patient": patient, "lines": lines, "balances": balances, "balance": round(sum(balances.values()), 2)}
