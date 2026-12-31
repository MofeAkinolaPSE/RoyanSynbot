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
from src.services import companies
from src.services.event_service import emit_clinical_event
from src.middleware import require_role, verify_jwt
from src.services.coverage import CoverageInput, billing_breakdown_from_quotes, calculate_coverage
# Roy Books: every bill, payment and correction posts itself to the books after
# it is saved - in its own transaction, never blocking the cashier (fin.integrations).
from src.fin.integrations import after_commit as post_to_books
from src.services import companies as _companies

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
    "immunisation": "Immunization",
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




def _generate_bill_number(entity: Optional[str] = None) -> str:
    """Royan bills RHB-YYYY-nnnnnn; Scancare (its own company) SCB-YYYY-nnnnnn, urology URB-YYYY-nnnnnn, so no sequence has gaps."""
    own = _own_number(entity, "bill_prefix", "royan_next_bill_number")      # a company added in Settings, with its prefix
    if own:
        return own
    fn = {"SCANCARE": "generate_scancare_bill_number", "UROLOGY": "generate_urology_bill_number"}.get(entity, "generate_bill_number")
    result = db.rpc(fn, {}).execute()
    if result.data:
        row = result.data[0]
        return row.get(fn) if isinstance(row, dict) else str(row)
    raise RuntimeError("Bill number generation failed")


_OWN_SERIES = {"ROYAN", "SCANCARE", "UROLOGY"}      # numbered by their own database functions since before the list


def _own_number(entity: Optional[str], column: str, fn: str) -> Optional[str]:
    """The next number of a company added in Settings › Hospital identity that has its own prefix; None: the usual series
    (the main company's when it has none)."""
    if not entity or entity in _OWN_SERIES:
        return None
    prefix = _companies.get(entity).get(column) if _companies.get(entity)["code"] == entity else None
    if not prefix:
        return None
    from src.fin.db import q1 as _q1n, tx as _txn
    with _txn() as conn:
        return _q1n(conn, f"SELECT {fn}(%s) AS n", (prefix,))["n"]


def _get_bill(bill_id: int) -> dict:
    result = db.table(TABLE_BILLING).select("*").eq("id", bill_id).limit(1).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Bill {bill_id} not found")
    return result.data[0]


def _scancare_entity(user: dict) -> Optional[str]:
    """Scancare's company, for an account that is Scancare's accountant and nothing of the hospital's
    (fin.company_access.scancare_only): its bill lists, claims and totals are Scancare's, whatever is asked for."""
    from src.fin import company_access
    if not company_access.scancare_only(user.get("roles") or []):
        return None
    from src.services import companies as co
    return co.running("imaging")


def _entity_for(user: dict, entity: Optional[str]) -> Optional[str]:
    return _scancare_entity(user) or entity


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
                         notes: Optional[str] = None, entity: Optional[str] = None, stage: Optional[str] = None,
                         payer: Optional[dict] = None) -> dict:
    """Create one hospital bill from priced items, each run through the patient's HMO cover, and post it to the
    books of its company (Royan or Scancare). Every bill in the system is created here: at the front desk
    (registration + consultation), when the doctor sends the patient to the cashier (what was ordered), and by the
    cashier. An item's `source` / `source_id` names the order it charges, so nothing is billed twice.
    `payer` ({"insurance": policy or None}) is who pays when that was decided at the counter for this sale (Scancare)."""
    entity = entity or _companies.main_code()       # no company: the main one (Settings › Hospital identity)
    for item in items:          # every line says what was provided (client, 17 Dec 2026)
        if str(item.get("description") or "").strip().lower() in ("", "undefined", "null", "none", "undisclosed", "-"):
            svc = db.table("royan_service_catalog").select("name").eq("id", item["service_id"]).limit(1).execute().data if item.get("service_id") else None
            if not svc:
                raise HTTPException(status_code=422, detail="One line does not say what it is for. Name the test, drug or service, then bill it.")
            item["description"] = svc[0]["name"]
    asked = encounter_id
    if entity == _companies.main_code():      # a patient in a bed is billed on their stay, from any page (client, 31 Dec 2026)
        encounter_id = _onto_stay(encounter_id, patient_id) or encounter_id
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
        if encounter_id != asked:
            _tell_put_on_stay(asked, encounter_id, patient_id, bill_id, bill_number, user)
    out = {"ok": True, "bill": _bill_with_amounts(bill), "items": item_rows, "coverage_quotes": quotes}
    if encounter_id != asked:
        out["put_on_stay"] = {"asked": asked, "stay": encounter_id}
    return out


def _onto_stay(encounter_id: Optional[int], patient_id: int) -> Optional[int]:
    """Every bill is made here, so this is the guardrail (client, 31 Dec 2026: a ward patient had a bill per meal and per
    drug, each on a visit that was not the stay, or on none). A bill for a patient in a bed, asked for on another visit of
    theirs from the stay's time or on no visit, is made on the stay (stay_visit.onto_stay): one bill, one invoice."""
    try:
        from src.fin.db import tx as _tx
        from src.services.stay_visit import onto_stay
        with _tx() as conn:
            return onto_stay(conn, encounter_id, patient_id)
    except Exception as exc:     # the bill is still made, as asked; the stay bill's Bring them onto this bill fixes it
        logger.warning("Stay guardrail for patient %s failed: %s", patient_id, exc)
        return None


def _tell_put_on_stay(asked: Optional[int], stay: int, patient_id: int, bill_id: int, bill_number: Any, user: dict) -> None:
    """Written to the audit log, and the person who billed is told where it went and how to bill a ward patient next time."""
    _audit("bill_put_on_ward_stay", {"bill_number": bill_number, "asked_visit": asked, "stay": stay}, user, "bill", bill_id)
    try:
        from src.fin.db import q1 as _q1, tx as _tx
        from src.services.staff_workspace import notify
        with _tx() as conn:
            p = _q1(conn, "SELECT mrn, concat_ws(' ', first_name, last_name) AS name FROM royan_patients WHERE id = %s", (patient_id,)) or {}
            notify(conn, [user.get("sub")], "system", "info", f"Put on the ward stay: {p.get('name') or 'patient'} ({p.get('mrn') or ''})",
                   f"Bill {bill_number} went on the patient's ward stay, not {'their other visit' if asked else 'a bill of its own'}, "
                   "so the stay has one bill and one invoice. Next time bill a ward patient from the bed: Wards & Beds, the bed, Add to the bill.",
                   link_type="url", link_id=f"/hospital/billing?status=all&q={bill_number}")
    except Exception:
        logger.exception("Telling who billed that bill %s went on the stay failed", bill_number)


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
    clinic: Optional[str] = Query(None, description="specialist, immunization, antenatal or lab_pharmacy"),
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
    entity = _entity_for(user, entity)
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
        # money on the patient's card, on every bill it can pay, private or HMO (cashier, 30 Dec 2026): seen in the list
        try:
            from src.fin import wallet as _wallet
            card = _wallet.balances(conn, list({b["patient_id"] for b in bills if b.get("patient_id")}))
        except Exception as exc:
            logger.warning("card balances for the bills list: %s", exc)
            card = {}
        for b in bills:
            on = card.get(b.get("patient_id")) or 0.0
            if on > 0.005 and companies.has(b.get("entity"), "patient_card"):
                b["on_card"] = round(on, 2)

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
        sc_ids = [b["id"] for b in bills if b.get("id") and (companies.runs_part(b.get("entity"), "imaging") or not b.get("encounter_id"))]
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
        b["hmo_name"] = i.get("hmo_name") if payer == "hmo" else (e.get("scheme_name") or f"{_companies.short(None).upper()} STAFF") if payer == "staff" else None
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
    own = _scancare_entity(user)
    if own:
        from src.fin.db import q1 as _q1, tx as _tx
        with _tx() as conn:
            e = (_q1(conn, "SELECT COALESCE(entity, royan_main_company()) AS e FROM royan_billing WHERE id = %s", (bill_id,)) or {}).get("e")
        if e and e != own:
            raise HTTPException(status_code=403, detail="Only Scancare's bills are open to this account")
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
                                    discharge_owing_at, discharge_owing_by, discharge_owing_reason, discharge_owing_amount,
                                    pay_after_care_at, pay_after_care_by, pay_after_care_reason, payer_type AS visit_payer FROM royan_encounters WHERE id = %s""", (bill["encounter_id"],)) or {}
            bill["pay_after_care"] = {"at": _e["pay_after_care_at"], "reason": _e.get("pay_after_care_reason"),
                                      "by": (_people([_e.get("pay_after_care_by")]).get(str(_e.get("pay_after_care_by"))) or {}).get("name") or _e.get("pay_after_care_by")} \
                if _e.get("pay_after_care_at") else None
            bill["visit_payer"] = _e.get("visit_payer")
            bill["discharged_owing"] = {"at": _e["discharge_owing_at"], "by": _e.get("discharge_owing_by"), "reason": _e.get("discharge_owing_reason"),
                                        "amount": float(_e.get("discharge_owing_amount") or 0)} if _e.get("discharge_owing_at") else None
            bill.update({"visit_open": bool(_e.get("open")), "inpatient": bool(_e.get("inpatient")), "stay_voided": {"reason": _e["cancelled"], "by": (_people([_e.get("by")]).get(str(_e.get("by"))) or {}).get("name") or _e.get("by"), "at": _e["at"]} if _e.get("at") else None})
        # an HMO patient paying this visit themselves: the cashier sees it, and can bill the HMO again (client, 26 Dec 2026)
        from src.services.who_pays import attach as _who_pays
        _w = [{"patient_id": bill.get("patient_id"), "encounter_id": bill["encounter_id"]}]
        _who_pays(_w)
        bill["pays_privately"], bill["hmo_on_file"] = bool(_w[0].get("pays_privately")), _w[0].get("payer_name") if _w[0].get("pays_privately") else None
    if bill.get("encounter_id") and bill.get("status") in ("pending", "partial", "disputed", "paid"):
        from src.services import stay_billing
        stay = stay_billing.rest_of_stay(int(bill["encounter_id"]), bill_id)
    bill["add_ons"], bill["added_to"] = _add_ons(bill)
    bill["stay_others"], bill["stay_on_invoice"] = [], []
    if bill.get("encounter_id") and bill.get("status") in ("pending", "partial", "disputed"):
        try:     # the patient's other bills from this stay, on another visit of theirs (client, 31 Dec 2026)
            from src.fin.db import tx as _tx
            from src.services.stay_visit import others
            with _tx() as _c:
                bill["stay_others"] = [{"id": o["id"], "bill_number": o["bill_number"], "what": o["what"], "amount": o["patient_balance"],
                                        "can_move": o["can_move"]} for o in others(_c, int(bill["encounter_id"]))]
                from src.services.stay_visit import bills_of_stay
                listed = {o["id"] for o in bill["stay_others"]}
                bill["stay_on_invoice"] = [{"id": b["id"], "bill_number": b["bill_number"], "what": b["what"], "status": b["status"]}
                                           for b in bills_of_stay(_c, int(bill["encounter_id"])) if b["id"] not in listed]
        except Exception as exc:
            logger.warning("Other bills of the stay of bill %s not read: %s", bill_id, exc)
    bill["stay_lines"] = []
    if bill.get("encounter_id") and bill.get("status") != "void":
        try:     # each charge opens to its lines, with the stay's other bills' lines and whether they were paid (client, 31 Dec 2026)
            from src.fin.db import tx as _tx
            from src.services.stay_visit import stay_lines
            with _tx() as _c:
                bill["stay_lines"] = stay_lines(_c, int(bill["encounter_id"]), bill_id)
        except Exception as exc:
            logger.warning("Lines of the stay of bill %s not read: %s", bill_id, exc)
    return {"bill": bill, "items": items.data or [], "payments": pays, "claims": claims.data or [],
            "pharmacy_unchecked": unchecked, "with_pharmacy": with_pharmacy, "stay": stay, "replaced_by": _replaced_by(bill) if bill.get("status") == "void" else None}


def _add_ons(bill: dict) -> tuple:
    """What was added to this bill later (paid for when the patient came back), and the bill an add-on belongs to."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    try:
        with _tx() as conn:
            ons = _q(conn, """SELECT b.id, b.bill_number, b.status, b.billed_at, b.notes,
                                     (SELECT string_agg(i.description, ', ' ORDER BY i.id) FROM royan_bill_items i WHERE i.billing_id = b.id) AS lines
                              FROM royan_billing b WHERE b.added_to_bill_id = %s AND b.status <> 'void' ORDER BY b.id""", (bill["id"],))
            to = _q1(conn, "SELECT id, bill_number, status FROM royan_billing WHERE id = %s", (bill["added_to_bill_id"],)) if bill.get("added_to_bill_id") else None
    except Exception as exc:          # before migration 396
        logger.warning("add-ons of bill %s: %s", bill.get("id"), exc)
        return [], None
    out = []
    for r in ons:
        b = _bill_with_amounts(_get_bill(int(r["id"])))
        out.append({"id": r["id"], "bill_number": r["bill_number"], "status": r["status"], "billed_at": r["billed_at"], "lines": r["lines"],
                    "to_pay": b["outstanding"], "total": b["patient_due"], "paid": b["amount_paid"]})
    return out, to


class AddOnRequest(BaseModel):
    items: list[dict] = Field(..., min_length=1, description="the visit's items to bill now: {source, source_id}, as /addable gives them")


@router.post("/bills/{bill_id}/add-on", status_code=201)
def add_on_bill(bill_id: int, payload: AddOnRequest, user=Depends(require_role("admin", "finance", "management", "cashier"))):
    """The patient came back for what was held back (client, 30 Dec 2026): the items ticked on this bill are billed now,
    as an add-on to it, for the cashier to take the payment. Used when money was already received on the bill, so its
    receipts and its invoice in the books stay as they are; a bill nothing was paid on takes them back itself (revise)."""
    from src.fin.db import tx as _tx
    from src.services.stage_billing import unbilled_order_items
    from src.services.stay_billing import unbilled
    from src.services import bill_left_off
    bill = _get_bill(bill_id)
    if bill["status"] == "void":
        raise HTTPException(status_code=409, detail="This bill is void: open the bill that replaced it")
    if not bill.get("encounter_id"):
        raise HTTPException(status_code=422, detail="This bill has no visit to add to")
    while bill.get("added_to_bill_id"):          # an add-on of an add-on belongs to the first bill
        bill = _get_bill(int(bill["added_to_bill_id"]))
    want = {(str(i.get("source")), str(i.get("source_id"))) for i in payload.items}
    with _tx() as conn:
        from src.fin.db import q1 as _q1
        e = _q1(conn, "SELECT encounter_type, bed_id FROM royan_encounters WHERE id = %s", (bill["encounter_id"],)) or {}
        groups = (unbilled if _encounter_admitted(e) else unbilled_order_items)(conn, int(bill["encounter_id"]), True)
        mine = [i for i in groups.get(bill.get("entity") or _companies.main_code()) or [] if (str(i.get("source")), str(i.get("source_id"))) in want]
        for i in mine:
            if i.get("left_off"):
                bill_left_off.put_back(conn, int(bill["encounter_id"]), i)
        bill_left_off.follow_lab(conn, [], [i for i in mine if i.get("left_off")], "")
    if not mine:
        raise HTTPException(status_code=409, detail="Those items are already on a bill, or no longer on the visit")
    unpriced = [i["description"] for i in mine if not float(i.get("unit_price") or 0) and i.get("payer_type") != "staff"]
    if unpriced:
        raise HTTPException(status_code=422, detail=f"No price on the list for: {', '.join(unpriced)[:200]}. Set the price first.")
    items = [{k: v for k, v in i.items() if k not in ("priced", "left_off")} for i in mine]
    out = create_coverage_bill(int(bill["encounter_id"]), int(bill["patient_id"]), items, user, entity=bill.get("entity") or _companies.main_code(),
                               stage=bill.get("stage") or "services",
                               notes=f"Added to bill {bill.get('bill_number')}: {', '.join(i['description'] for i in mine)}"[:500])
    new_id = (out.get("bill") or {}).get("id")
    if not new_id:
        raise HTTPException(status_code=500, detail="The add-on bill was not raised")
    db.table(TABLE_BILLING).update({"added_to_bill_id": bill["id"]}).eq("id", new_id).execute()
    _audit("bill_add_on", {"to": bill.get("bill_number"), "add_on": out["bill"].get("bill_number"),
                           "lines": [i["description"] for i in mine]}, user, "bill", new_id)
    invalidate_cache_tags("billing", "hospital", "executive", f"patient:{bill['patient_id']}")
    return {"ok": True, "bill": _bill_with_amounts(_get_bill(new_id)), "added_to": {"id": bill["id"], "bill_number": bill.get("bill_number")}}


class HopeCardDecision(BaseModel):
    amount: Optional[float] = Field(None, ge=0, description="bring over: what the patient still has (no more than Hope shows)")
    reason: str = Field(..., min_length=3, max_length=500, description="how it was checked")


def _hope_card(fn, *args):
    from src.services import hope_card
    try:
        return fn(*args)
    except hope_card.HopeCardError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


@router.get("/patients/{patient_id}/hope-card")
def hope_card_balance(patient_id: int, user=Depends(verify_jwt)):
    """What Hope's card ledger leaves on this patient's card, to check before it counts (client, 30 Dec 2026)."""
    from src.services import hope_card
    return _hope_card(hope_card.summary, patient_id, user)


@router.post("/patients/{patient_id}/hope-card/bring-over")
def hope_card_bring_over(patient_id: int, payload: HopeCardDecision, user=Depends(verify_jwt)):
    from src.services import hope_card
    out = _hope_card(hope_card.bring_onto_card, patient_id, payload.amount or 0, payload.reason, user)
    invalidate_cache_tags("billing", f"patient:{patient_id}")
    return out


@router.post("/patients/{patient_id}/hope-card/already-used")
def hope_card_already_used(patient_id: int, payload: HopeCardDecision, user=Depends(verify_jwt)):
    from src.services import hope_card
    return _hope_card(hope_card.already_used, patient_id, payload.reason, user)


@router.post("/patients/{patient_id}/hope-card/undo")
def hope_card_undo(patient_id: int, payload: HopeCardDecision, user=Depends(verify_jwt)):
    from src.services import hope_card
    out = _hope_card(hope_card.undo, patient_id, payload.reason, user)
    invalidate_cache_tags("billing", f"patient:{patient_id}")
    return out


@router.get("/hope-cards")
def hope_cards_to_check(q: Optional[str] = Query(None, max_length=80), limit: int = Query(200, ge=1, le=1000),
                        user=Depends(require_role("admin", "finance", "management", "cashier", "billing", "auditor"))):
    """Patients whose Hope card still shows money nobody has checked: the list finance works through."""
    from src.services import hope_card
    return hope_card.to_check(limit, q)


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
                now = _q1(conn, """SELECT id FROM royan_billing WHERE encounter_id = %s AND COALESCE(entity, royan_main_company()) = %s AND status <> 'void'
                                   AND id > %s ORDER BY id DESC LIMIT 1""", (bill["encounter_id"], bill.get("entity") or _companies.main_code(), bill["id"]))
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
        if not companies.has(bill.get("entity"), "patient_card"):        # Settings › Hospital identity
            raise HTTPException(status_code=409, detail=f"The patient card is not used for {companies.short(bill.get('entity'))} bills; this bill is paid directly.")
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
        "receipt_number": _generate_receipt_number(bill.get("entity") or _companies.main_code()),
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
                data["receipt_number"] = _generate_receipt_number(bill.get("entity") or _companies.main_code())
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
    if new_status == "paid" and bill.get("encounter_id"):     # the consultation paid: the doctor is told the patient can come in
        from src.services.visit_doctor import tell_paid
        tell_paid(bill.get("encounter_id"), user.get("sub"))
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
    if not companies.has(bill.get("entity"), "patient_card"):
        raise HTTPException(status_code=409, detail=f"The patient card is not used for {companies.short(bill.get('entity'))} bills; this bill is paid directly.")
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


@router.post("/encounters/{encounter_id}/discharge-owing")
def discharge_owing(encounter_id: int, payload: VoidRequest, user=Depends(require_role("admin", "finance", "management"))):
    """"Discharge, balance owed" (client, 28 Dec 2026): the patient goes home and the bed is free before the bill is paid.
    Unlike Void all and discharge nothing is voided: what the stay ran up and is on no bill yet is billed now, and every
    unpaid bill stays on the patient's account as outstanding, for the cashier to take when the patient comes back.
    Who, when, why and how much are kept on the visit and in the audit log; the cashier, finance and management are told."""
    from src.fin.db import ex, q, q1, tx
    who = (_people([user.get("sub"), user.get("email")]).get(str(user.get("sub"))) or {}).get("name") or user.get("email") or user.get("sub")
    reason = payload.reason.strip()
    with tx() as conn:
        enc = q1(conn, """SELECT e.id, e.patient_id, e.status, e.bed_id, e.queue_number, e.external_source, e.discharge_summary, p.mrn,
                                 concat_ws(' ', p.first_name, p.last_name) AS patient_name
                          FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id WHERE e.id = %s""", (encounter_id,))
    if not enc:
        raise HTTPException(status_code=404, detail="Visit not found")
    if enc["external_source"]:
        raise HTTPException(status_code=409, detail="A visit from the old software is history and cannot be discharged here")
    if enc["status"] == "discharged":
        raise HTTPException(status_code=409, detail="This patient is already discharged; what they owe is on their bills")
    # the whole stay on bills first, so what they owe is the full amount (the nights are gone once the bed is free)
    from src.services.emergency import settle
    settle(encounter_id, user)
    if enc["bed_id"]:
        from src.services.stay_billing import bill_stay
        bill_stay(encounter_id, user)
    with tx() as conn:
        bills = q(conn, """
            SELECT b.id, b.bill_number,
                   GREATEST(COALESCE(b.patient_balance, b.subtotal - COALESCE(b.discount, 0) - COALESCE(b.hmo_covered, 0), 0) - COALESCE(pm.paid, 0), 0) AS owed
            FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                 WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') pm ON true
            WHERE b.encounter_id = %s AND b.status NOT IN ('void', 'waived', 'written_off', 'paid')""", (encounter_id,))
        owing = [{"bill_id": b["id"], "bill_number": b["bill_number"], "owed": float(b["owed"])} for b in bills if float(b["owed"]) > 0.009]
        if enc["bed_id"]:        # a bill of the stay left on another visit (paid in part) is owed too (client, 31 Dec 2026)
            from src.services.stay_visit import owed_elsewhere
            seen = {o["bill_id"] for o in owing}
            owing += [{k: o[k] for k in ("bill_id", "bill_number", "owed")} for o in owed_elsewhere(conn, int(encounter_id)) if o["bill_id"] not in seen]
        owed = round(sum(b["owed"] for b in owing), 2)
        summary = (enc.get("discharge_summary") or "").strip()
        if not summary:
            try:
                from src.services.discharge_summary import draft
                summary = draft(int(encounter_id))["text"]
            except Exception as exc:
                logger.warning("Discharge summary of encounter %s could not be written: %s", encounter_id, exc)
                summary = f"Discharged with \u20a6{owed:,.2f} owed: {reason}"
        ex(conn, """UPDATE royan_encounters SET discharge_owing_at = now(), discharge_owing_by = %s, discharge_owing_reason = %s,
                           discharge_owing_amount = %s, status = 'discharged', discharge_at = now(), discharge_by = %s, updated_at = now(),
                           discharge_summary = %s WHERE id = %s""",
           (who, reason[:500], owed, user.get("sub") or "system", summary[:20000], encounter_id))
        beds = ex(conn, """UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL, admitted_at = NULL,
                                  notes = NULL, updated_at = now() WHERE current_encounter_id = %s""", (encounter_id,))
        ex(conn, "UPDATE royan_appointments SET status = 'completed' WHERE encounter_id = %s AND status IN ('arrived', 'booked', 'confirmed')", (encounter_id,))
    _audit("visit_discharged_owing", {"by": who, "patient_id": enc["patient_id"], "mrn": enc["mrn"], "queue_number": enc["queue_number"],
                                      "reason": reason, "owed": owed, "bills": owing, "beds_freed": beds}, user, "encounter", encounter_id)
    try:        # the cashier collects it later; finance and management see every one
        from src.services.staff_workspace import notify
        numbers = ", ".join(b["bill_number"] for b in owing) or "no unpaid bill"
        with tx() as conn:
            people = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]",
                                         (["admin", "finance", "management", "cashier"],))]
            notify(conn, people, "system", "info", f"Discharged owing \u20a6{owed:,.2f}: {enc['patient_name']} ({enc['mrn']})",
                   f"By {who}. Still to pay: {numbers}. Take it when the patient comes back. Reason: {reason}", link_type="url",
                   link_id=f"/hospital/billing?status=all&q={enc['mrn']}", actor=str(user.get("sub") or "") or None)
    except Exception:
        logger.exception("Telling the cashier about the patient discharged owing (visit %s) failed", encounter_id)
    try:
        from src.services.hope_inpatients import close_stay
        close_stay(encounter_id)
        from src.services.realtime import realtime_hub
        realtime_hub.publish("encounter_updates", {"event": "encounter_discharged", "encounter_id": encounter_id, "queue_number": enc["queue_number"]})
    except Exception as exc:
        logger.warning("After discharging visit %s owing: %s", encounter_id, exc)
    invalidate_cache_tags("billing", "hospital", "wards", "queue", "patient_flow", "encounters", "executive", f"patient:{enc['patient_id']}")
    return {"ok": True, "encounter_id": encounter_id, "owed": owed, "bills": owing, "beds_freed": beds}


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
    if companies.has(bill.get("entity"), "follows_hmo_cover") and bill.get("encounter_id"):     # an HMO's lines at the HMO's own prices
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
                               discount=0.0, notes=bill.get("notes"), entity=bill.get("entity") or _companies.main_code(), stage=bill.get("stage"))
    new_id = out["bill"].get("id")
    if new_id and kept:
        _lines_moved(kept, new_id)
    if new_id:          # an add-on stays one, and the add-ons of this bill follow it (client, 30 Dec 2026)
        try:
            if bill.get("added_to_bill_id"):
                db.table(TABLE_BILLING).update({"added_to_bill_id": bill["added_to_bill_id"]}).eq("id", new_id).execute()
            db.table(TABLE_BILLING).update({"added_to_bill_id": new_id}).eq("added_to_bill_id", bill_id).execute()
        except Exception as exc:          # before migration 396
            logger.warning("add-ons of revised bill %s: %s", bill_id, exc)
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
    return {"items": groups.get(bill.get("entity") or _companies.main_code()) or []}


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
    # The claim is tied to a real HMO and its amount moves onto the HMO's side of the bill, so the HMO desk, the
    # Coverage page and the month-end claims see it (client, 28 Dec 2026: services/claim_cover.py).
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services import claim_cover
    bill = _get_bill(int(billing_id))
    patient_id = payload.patient_id or bill["patient_id"]
    typed = payload.hmo_provider or payload.insurer_name
    try:
        with _tx() as conn:
            hmo = claim_cover.resolve_hmo(conn, patient_id, typed, payload.hmo_id)
            if not hmo:
                raise claim_cover.ClaimError(f"No HMO on the HMO list matches \"{typed}\". Type the HMO's name as on the list."
                                             if typed else "Type the HMO's name: this patient has no HMO on file.")
            card = (_q1(conn, """SELECT membership_id FROM royan_patient_insurance WHERE patient_id = %s AND hmo_id = %s
                                 ORDER BY (status = 'active') DESC, is_primary DESC, id LIMIT 1""", (patient_id, hmo["id"])) or {}).get("membership_id")
            moved = claim_cover.put_on_hmo(conn, int(billing_id), int(hmo["id"]), payload.claim_amount,
                                           f"HMO claim on the bill ({hmo['name']})", user)
            claim = _q1(conn, """INSERT INTO royan_insurance_claims (billing_id, patient_id, hmo_provider, hmo_id, hmo_provider_id,
                                                                    claim_amount, status, notes)
                                 VALUES (%s, %s, %s, %s, %s, %s, 'submitted', %s) RETURNING *""",
                        (billing_id, patient_id, hmo["name"], card or "unknown", hmo["id"], payload.claim_amount, payload.notes))
    except claim_cover.ClaimError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    for review_id in moved["review_ids"]:
        post_to_books("BILL_COVER", review_id, user.get("sub"))
    hmo_provider = hmo["name"]
    data = {"patient_id": patient_id}
    claim = {k: (float(v) if k in ("claim_amount", "approved_amount") and v is not None else v) for k, v in dict(claim).items()}
    _audit("hmo_claim_submitted", {"hmo": hmo_provider, "amount": payload.claim_amount, "moved_to_hmo": moved["moved"]}, user, "bill", billing_id)
    invalidate_cache_tags("billing", "hospital", "coverage")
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
    entity = _entity_for(user, entity)
    query = db.table(TABLE_INSURANCE_CLAIMS).select("*").order("submitted_at", desc=True).limit(limit)
    if entity:
        from src.fin.db import q as _q, tx as _tx
        with _tx() as conn:
            mine = [r["id"] for r in _q(conn, """SELECT c.id FROM royan_insurance_claims c LEFT JOIN royan_billing b ON b.id = c.billing_id
                                                  WHERE COALESCE(b.entity, royan_main_company()) = %s AND (%s::text IS NULL OR c.status = %s)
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
_COMPANIES = "^[A-Z][A-Z0-9_]{1,19}$"      # a company code (Settings › Hospital identity)


class HmoMonthSend(BaseModel):
    month: str = Field(..., pattern=_MONTH)
    entity: Optional[str] = Field(None, pattern=_COMPANIES)      # none: the main company
    include_unsigned: bool = False
    note: Optional[str] = Field(None, max_length=300)


class HmoMonthTakeBack(BaseModel):
    month: str = Field(..., pattern=_MONTH)
    entity: Optional[str] = Field(None, pattern=_COMPANIES)      # none: the main company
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
def hmo_month_summary(month: str = Query(..., pattern=_MONTH), entity: Optional[str] = Query(None, pattern=_COMPANIES),
                      user=Depends(require_role(*_HMO_MONTH_READ))):
    """Each HMO's month: patients, visits, what it owes, what is signed for and sent; and what is still not sent
    from the months before."""
    from src.services import hmo_month
    return _hmo_month(hmo_month.summary, month, entity)


@router.get("/hmo-month/{hmo_id}")
def hmo_month_lines(hmo_id: int, month: str = Query(..., pattern=_MONTH), entity: Optional[str] = Query(None, pattern=_COMPANIES),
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
    entity = _entity_for(user, entity)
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
    from src.services.stage_billing import main_company, unbilled_order_items
    with _tx() as conn:
        groups = unbilled_order_items(conn, encounter_id)
        from src.services.stage_billing import hold_for_pharmacy
        _main = main_company()
        groups[_main], _held = hold_for_pharmacy(conn, encounter_id, groups[_main])     # the pharmacy sends those (22 Dec 2026)
        consulted = _q1(conn, """SELECT 1 AS x FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                 WHERE b.encounter_id = %s AND b.status <> 'void' AND i.category = 'consultation' LIMIT 1""", (encounter_id,))
    suggested_items += [{**i, "matched": i["priced"]} for i in groups[main_company()]]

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
        "scans_waiting": sum(1 for g in groups.values() for i in g if i["source"] == "radiology_order"),
        "inpatient_lines": inpatient_lines,
        "inpatient_running_total": inpatient_running_total,
    }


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


def _generate_receipt_number(entity: Optional[str] = None) -> Optional[str]:
    """Hospital receipt number (Scancare's own SCR- series for Scancare bills). Best-effort: a payment must never fail
    because numbering did, but a missing number is visible rather than silently faked."""
    fn = {"SCANCARE": "generate_scancare_receipt_number", "UROLOGY": "generate_urology_receipt_number"}.get(entity, "generate_receipt_number")
    try:
        own = _own_number(entity, "receipt_prefix", "royan_next_receipt_number")
        if own:
            return own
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


# ── The rest of billing lives in its own files (stage 2, Dec 2026) ─────────────────────────────────
# Imported last: they add their routes to this router, in this order, after the ones above; and everything they define
# is re-exported here, so `from src.routers.billing_hospital import ...` keeps working everywhere.
from src.routers.billing_documents import (  # noqa: E402,F401
    SIGNATORY_KEYS, _BILL_SUMS, _GENERIC_LAB, _GENERIC_RADIOLOGY, _GENERIC_RX, _HOPE_GROUP,
    _LINE_FROM, _SERVICE_GROUPS, _card_on_invoice, _claimed_lines, _claims_form_core, _clean_text,
    _clinical_summary, _clinical_summary_parts, _explain_lines, _hmo_officer, _lines_from_sums, _paid_with,
    _patient_receipt_signature, _people, _pharmacist_signature, _returns_on_invoice, _signatories, _with_signed_copy,
    _written_diagnosis, get_bill_invoice, get_claims_form, get_claims_form_for_encounter, hope_charges, visit_diagnoses,
    visit_encounters,
)
from src.routers.billing_stay_charges import (  # noqa: E402,F401
    BillSplitRequest, ENCOUNTER_CHARGE_CATEGORIES, EncounterChargeChange, EncounterChargeCreate, MonthlyBillRequest, PayAfterCareSet,
    StayAnswer, VisitService, VisitServicesAdd, add_encounter_charge, add_visit_services, bill_the_stay,
    change_encounter_charge, generate_monthly_bill, list_encounter_charges, list_open_stays, list_visit_services, monthly_account,
    monthly_accounts, one_bill_for_visit, pay_after_care, remove_encounter_charge, split_bill, stay_answer,
    stay_services_menu, visit_service_done,
)
from src.routers.billing_corrections import (  # noqa: E402,F401
    BillAdjustmentCreate, RefundLine, RefundNote, RefundPaid, RefundStart, _REFUND_DESK,
    _REFUND_PAYERS, _adjustment_totals, adjust_bill, bill_refundable, decline_refund, dismiss_refund,
    list_bill_adjustments, list_refunds, refund_paid, reverse_adjustment, start_overpaid_refund, start_refund,
    start_suggested_refund,
)
from src.routers.billing_setup import (  # noqa: E402,F401
    BillingSetting, DoctorFee, OrderRelease, OrderToBill, ReleaseRequest, TariffImport,
    TariffUpdate, VisitPurposeUpdate, _price_tariff, bill_order, consultation_quote_for, front_desk_quote,
    import_consultation_tariffs, list_all_visit_purposes, list_consultation_tariffs, list_visit_purposes, order_clearance, patient_account,
    patient_owed, release_bill, release_order, set_billing_settings, set_doctor_fee, update_visit_purpose,
    upsert_consultation_tariff,
)
