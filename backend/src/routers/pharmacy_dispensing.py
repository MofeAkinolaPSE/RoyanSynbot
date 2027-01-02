"""
Pharmacy Dispensing Router — RoyanHealth / Royan Hospital
============================================================
Manages prescriptions and dispensing records.

Endpoints:
  POST /pharmacy/prescriptions                         – Create prescription (doctor)
  GET  /pharmacy/prescriptions                         – List prescriptions (filter by encounter/patient/status)
  GET  /pharmacy/prescriptions/{id}                    – Get prescription with dispensing history
  POST /pharmacy/prescriptions/{id}/dispense           – Dispense a prescription
  POST /pharmacy/prescriptions/{id}/cancel             – Cancel a prescription
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import os
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from src.cache import invalidate_cache_tags
from src.db import db, audit_event
from src.middleware import verify_jwt, require_role
from src.services.event_service import emit_clinical_event
from src.services.realtime import realtime_hub
from src.services.clinical_shared import get_patient_allergies, attach_staff_names
from src.services import prescription_changes
from src.services import pharmacy_inventory_service as inv
from src.constants import (
    PRESCRIPTION_ROUTES_ALLOWED, PRESCRIPTION_STATUS_ALLOWED,
    TABLE_PRESCRIPTIONS, TABLE_DISPENSING,
    TABLE_DRUG_INVENTORY, TABLE_DRUG_INTERACTIONS, TABLE_ALLERGIES,
    TABLE_MEDICATION_ADMIN, MEDICATION_ADMIN_STATUS,
    TABLE_SALES_RETURNS, TABLE_PATIENTS,
)
# TABLE_MAR_ENTRIES import removed — dispense_prescription no longer writes to
# it (that write was clinically wrong; see the removed auto-insert below).
# nursing.py continues to own royan_mar_entries exclusively.

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/pharmacy", tags=["Pharmacy"])

PRESCRIPTION_STATUSES = PRESCRIPTION_STATUS_ALLOWED
ROUTES = PRESCRIPTION_ROUTES_ALLOWED


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PrescriptionCreate(BaseModel):
    encounter_id: int
    patient_id: int
    drug_name: str = Field(..., min_length=1, max_length=200)
    drug_code: Optional[str] = None
    formulary_id: Optional[int] = None  # optional FK to royan_drug_formulary once formulary data exists
    dosage: Optional[str] = None
    dose: Optional[str] = None
    frequency: str = Field(..., min_length=1)
    duration: Optional[str] = None
    route: str = "oral"
    quantity: float = Field(1.0, gt=0)
    unit: str = "tablet"
    special_instructions: Optional[str] = None
    notes: Optional[str] = None
    override_duplicate: bool = False   # prescriber must explicitly acknowledge an existing active rx for this drug

    model_config = {"extra": "ignore"}


class DispenseRequest(BaseModel):
    quantity_dispensed: float = Field(..., gt=0)
    unit: Optional[str] = None
    batch_id: Optional[int] = None      # explicit batch pick (FEFO used when omitted)
    batch_number: Optional[str] = None  # free-text fallback for uncatalogued drugs
    expiry_date: Optional[str] = None   # ISO date string, free-text fallback
    unit_cost: float = Field(0.0, ge=0)
    counselling_given: bool = False
    counselled: Optional[bool] = None
    counselling_notes: Optional[str] = None
    notes: Optional[str] = None
    override_allergy: bool = False      # pharmacist must explicitly acknowledge allergy
    acknowledge_ddi: bool = False       # pharmacist acknowledges DDI warnings
    brand_override: bool = False        # give a product not on the payer's brand list anyway (pharmacy meeting, Dec 2026)
    cover_ok: bool = False              # the pharmacist has the HMO's word that it pays for this drug (client, 17 Dec 2026)
    # open (inpatient) prescriptions: the nurse who collected this shift's issue, and an emergency posted after
    collected_by: Optional[str] = None
    given_at: Optional[str] = None      # when it was actually given, for an emergency posted after

    model_config = {"extra": "ignore"}

    @field_validator("quantity_dispensed", mode="before")
    @classmethod
    def _coerce_quantity(cls, value):
        if isinstance(value, str):
            token = value.strip().split(" ")[0]
            return float(token)
        return value


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _get_prescription(prescription_id: int) -> dict:
    result = db.table(TABLE_PRESCRIPTIONS).select("*").eq("id", prescription_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Prescription {prescription_id} not found")
    return result.data[0]


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/prescriptions", status_code=201)
def create_prescription(payload: PrescriptionCreate, user=Depends(verify_jwt)):
    """Write a new prescription (called by doctor or system)."""
    if payload.route not in ROUTES:
        raise HTTPException(status_code=422, detail=f"route must be one of {ROUTES}")

    if not payload.override_duplicate:
        existing = (
            db.table(TABLE_PRESCRIPTIONS)
            .select("id,drug_name,status,prescribed_at")
            .eq("patient_id", payload.patient_id)
            .ilike("drug_name", payload.drug_name.strip())
            .not_.in_("status", ["cancelled", "returned"])
            # lately only: years of past prescriptions are on file now, and they are not what the patient is taking
            .gte("prescribed_at", (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=30)).isoformat())
            .order("prescribed_at", desc=True)
            .execute()
        )
        if existing.data:
            last = existing.data[0]
            return {
                "ok": False,
                "duplicate_alert": True,
                "existing_prescriptions": existing.data,
                "message": f"{payload.drug_name} was already prescribed on {str(last['prescribed_at'])[:10]} ({str(last['status']).replace('_', ' ')}).",
            }

    data = payload.model_dump(exclude_none=True)
    data.pop("override_duplicate", None)
    if data.get("dose") and not data.get("dosage"):
        data["dosage"] = data.pop("dose")
    data.pop("dose", None)
    if not data.get("dosage"):
        raise HTTPException(status_code=422, detail="dosage is required")
    from src.services.pharmacy_inventory_service import not_offered
    gone = not_offered(data.get("drug_name"), data.get("formulary_id"))
    if gone:
        raise HTTPException(status_code=409, detail=gone)
    data["prescribed_by"] = user.get("sub") or "system"
    data["status"] = "pending"
    # The unit follows the drug (pharmacy meeting, Dec 2026): a syrup is given in bottles, an injection in vials -
    # not the form's default "tablet".
    if data.get("formulary_id") and (data.get("unit") or "tablet") == "tablet":
        f = db.table("royan_drug_formulary").select("unit").eq("id", data["formulary_id"]).limit(1).execute().data
        if f and f[0].get("unit") and f[0]["unit"] not in ("Pack", "unit"):
            data["unit"] = f[0]["unit"]

    try:
        result = db.table(TABLE_PRESCRIPTIONS).insert(data).execute()
    except Exception as exc:
        logger.error("Prescription creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create prescription")

    rx = result.data[0] if result.data else data
    audit_event(
        "prescription_created",
        {"drug": payload.drug_name, "encounter_id": payload.encounter_id},
        actor_id=user.get("sub"),
        subject_type="prescription",
        subject_id=str(rx.get("id") or ""),
    )
    emit_clinical_event(
        event_type="PRESCRIPTION_ISSUED",
        encounter_id=payload.encounter_id,
        patient_id=payload.patient_id,
        entity_type="prescription", entity_id=rx.get("id"),
        performed_by=user.get("sub"),
        event_data={"drug_name": payload.drug_name, "dosage": data.get("dosage"), "route": payload.route},
    )
    return {"ok": True, "prescription": rx}


@router.get("/prescriptions")
def list_prescriptions(
    encounter_id: Optional[int] = Query(None),
    patient_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    view: Optional[str] = Query(None, pattern="^(active|done|ward)$", description="active: still to dispense (any day); done: dispensed today; ward: every drug of the patients in a bed now"),
    limit: int = Query(200, ge=1, le=200),
    user=Depends(verify_jwt),
):
    # Exclude Hope-imported placeholder rows (drug_name "Imported prescription",
    # external_source "hope") from every live prescriptions view — same convention
    # as list_encounters. These are low-fidelity historical import rows with no
    # real drug data, left in "pending" status forever; they were drowning out
    # actual current prescriptions in the pharmacy queue.
    query = (
        db.table(TABLE_PRESCRIPTIONS)
        .select("*")
        .is_("external_source", None)
        .order("prescribed_at", desc=True)
        .limit(limit)
    )
    from src.services.worklist import apply_view
    query = apply_view(query, view, {"pending", "partially_dispensed"}, {"dispensed"}, "dispensed_at")
    if view == "ward":      # the nurse coming back for the next shift's drugs: given or not, until the patient goes home
        beds = db.table("royan_beds").select("current_encounter_id").execute().data or []
        inside = [b["current_encounter_id"] for b in beds if b.get("current_encounter_id")]
        query = query.in_("encounter_id", inside or [-1]).in_("status", ["pending", "partially_dispensed", "dispensed"])
    if encounter_id:
        query = query.eq("encounter_id", encounter_id)
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if status:
        if status not in PRESCRIPTION_STATUSES:
            raise HTTPException(status_code=422, detail=f"Unknown status '{status}'")
        query = query.eq("status", status)
    result = query.execute()
    rxs: list = list(result.data or [])

    # Batch-enrich each prescription with basic patient demographics (1 extra query for all)
    if rxs:
        try:
            pid_set = list({r["patient_id"] for r in rxs if r.get("patient_id") is not None})
            if pid_set:
                pt_rows = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", pid_set).execute()
                pt_map = {p["id"]: p for p in (pt_rows.data or [])}
                for r in rxs:
                    p = pt_map.get(r.get("patient_id"))
                    if p:
                        fn = (p.get("first_name") or "").strip()
                        ln = (p.get("last_name") or "").strip()
                        r["patient_name"] = f"{fn} {ln}".strip() or None
                        r["patient_mrn"] = p.get("mrn")
        except Exception as exc:
            logger.warning("prescription patient enrichment failed: %s", exc)
        _attach_hmo_state(rxs)

    return {"prescriptions": rxs, "count": len(rxs)}


def _attach_hmo_state(rxs: list) -> None:
    """Pharmacy meeting (Dec 2026): the pharmacy still phones the HMO to ask whether a drug may be given - the queue
    now shows it: who pays, and for an HMO patient whether the drug is covered, waiting for the HMO's approval,
    approved (with the code) or not covered (the patient pays), plus the visit's authorisation code. Also whether the
    patient is admitted (an open prescription, billed as it is issued)."""
    ids = [int(r["id"]) for r in rxs if r.get("id")]
    if not ids:
        return
    try:
        from src.fin.db import q as _q, tx as _tx
        with _tx() as conn:
            rows = _q(conn, """
                SELECT p.id, e.payer_type, e.encounter_type, p.price_confirmed_at,
                       EXISTS (SELECT 1 FROM royan_beds bd WHERE bd.current_encounter_id = e.id) AS in_bed,
                       EXISTS (SELECT 1 FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending') AS waiting_bed,
                       EXISTS (SELECT 1 FROM royan_emergencies m WHERE m.encounter_id = e.id AND m.closed_at IS NULL) AS emergency, e.pay_after_care_at IS NOT NULL AS after_care,
                       b.status AS bill_status, b.released_at IS NOT NULL AS released,
                       (SELECT COALESCE(SUM(y.patient_balance), 0) FROM royan_bill_items x JOIN royan_billing y ON y.id = x.billing_id
                         WHERE x.source = 'prescription_change' AND x.source_id LIKE p.id::text || ':%%' AND y.status NOT IN ('void', 'paid', 'waived')) AS extra_due,
                       (SELECT COALESCE(SUM(d.quantity_dispensed), 0) FROM royan_dispensing d WHERE d.prescription_id = p.id) AS given,
                       (SELECT json_agg(json_build_object('at', d.dispensed_at, 'to', d.collected_by, 'quantity', d.quantity_dispensed
                                   - COALESCE((SELECT SUM(t.quantity_returned) FROM royan_sales_returns t WHERE t.dispensing_id = d.id), 0)) ORDER BY d.dispensed_at)
                          FROM royan_dispensing d WHERE d.prescription_id = p.id AND d.quantity_dispensed > 0) AS issues,
                       i.hmo_decision, i.hmo_approval_status, i.hmo_approval_code, b.bill_number,
                       (SELECT c.authorisation_code FROM royan_insurance_claims c WHERE c.billing_id = b.id
                         ORDER BY c.id DESC LIMIT 1) AS authorisation_code
                  FROM royan_prescriptions p
                  LEFT JOIN royan_encounters e ON e.id = p.encounter_id
                  LEFT JOIN LATERAL (SELECT x.* FROM royan_bill_items x JOIN royan_billing y ON y.id = x.billing_id
                                      WHERE x.source = 'prescription' AND x.source_id = p.id::text AND y.status <> 'void'
                                      ORDER BY x.id DESC LIMIT 1) i ON TRUE
                  LEFT JOIN royan_billing b ON b.id = i.billing_id
                 WHERE p.id = ANY(%s)""", (ids,))
        by = {int(r["id"]): r for r in rows}
        from src.services.who_pays import attach as _who_pays
        _who_pays(rxs)
        for rx in rxs:
            s = by.get(int(rx["id"])) or {}
            rx["given"] = float(s.get("given") or 0)
            rx["issues"] = [i for i in (s.get("issues") or []) if float(i["quantity"] or 0) > 0]      # each issue, less what came back
            rx["payer"] = rx.get("payer_type") or (s.get("payer_type") or "private").lower()
            # Admitted means in a bed (client, 2 Jan 2027: two outpatients showed Admitted; their visits had been opened
            # as Inpatient with no bed). Otherwise say what it is: waiting for a bed, an emergency, a day case, or a visit
            # marked inpatient that is not (it can be put back to outpatient from here).
            kind = (s.get("encounter_type") or "outpatient")
            rx["inpatient"] = bool(s.get("in_bed"))
            rx["care"] = ("ward" if s.get("in_bed") else "waiting_bed" if s.get("waiting_bed") else "emergency" if s.get("emergency") or kind == "emergency"
                          else "not_admitted" if kind == "inpatient" else None)       # Maternity / Surgical with no bed: an outpatient's
            # a private patient's drug: "Submitted for payment" once its price is confirmed, "Paid" when the cashier has the money
            if rx["payer"] == "private" and not rx.get("is_open") and (rx.get("status") or "pending") == "pending" and s.get("bill_number"):
                paid = s.get("bill_status") in ("paid", "waived") or s.get("released")
                rx["pay_state"] = "paid" if paid and float(s.get("extra_due") or 0) <= 0.009 else "submitted" if s.get("price_confirmed_at") else None
                if rx["pay_state"] != "paid" and s.get("after_care"):
                    rx["pay_state"] = "after_care"      # the cashier agreed they pay at the end: give it now (24 Dec 2026)
            # a private patient's drug not on a bill yet: the pharmacy checks it and sends it to the cashier (22 Dec 2026)
            rx["to_send"] = bool(rx["payer"] == "private" and not rx.get("is_open") and not rx.get("external_source")
                                 and (rx.get("status") or "pending") == "pending" and not s.get("bill_number"))
            if rx["payer"] != "hmo":
                continue
            if s.get("hmo_decision") == "not_covered" and s.get("hmo_approval_status") != "approved":
                state = "approval_requested" if s.get("hmo_approval_status") == "requested" else "not_covered"
            elif s.get("hmo_approval_status") == "approved":
                state = "approved"
            elif s.get("hmo_approval_status") == "requested":
                state = "approval_requested"
            elif s.get("bill_number"):
                state = "covered"
            else:
                state = "not_billed"
            rx["hmo_state"] = state
            rx["hmo_code"] = s.get("hmo_approval_code") or s.get("authorisation_code")
        send = [rx for rx in rxs if rx.get("to_send")]
        if send:
            from src.services.stage_billing import _drug_price
            with _tx() as conn:
                for rx in send:
                    rx["unit_price"] = round(_drug_price(conn, rx.get("formulary_id"), rx.get("drug_name") or ""), 2)
    except Exception as exc:
        logger.warning("prescription HMO state failed: %s", exc)


@router.get("/stats")
def pharmacy_stats(user=Depends(verify_jwt)):
    """Aggregate counts for the Dispensing KPI cards — server-computed so
    they're never capped by whatever status filter/pagination the worklist
    happens to have active. Inventory-specific counts (low stock, expiring,
    expired) now live on GET /pharmacy/inventory/summary, correctly scoped
    to live-stock batches only — the old fields here read the now-legacy
    royan_drug_inventory table (which counted qty=0 rows as "low stock" too)."""
    rx_rows = db.table(TABLE_PRESCRIPTIONS).select("status").is_("external_source", None).execute().data or []
    counts = {s: sum(1 for r in rx_rows if r.get("status") == s) for s in PRESCRIPTION_STATUSES}

    return {
        **counts,
        "active": counts["pending"] + counts["partially_dispensed"],
        "total": len(rx_rows),
    }


def _rx_unit_price(prescription_id: int, rx: dict, formulary_id) -> float:
    """The price per unit for this prescription, so the pharmacist does not type it: what the patient's bill charges
    for it (cashier stage), else the pharmacy price list (stage_billing._drug_price - item rates, formulary, catalogue)."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services.coverage import drug_terms, visit_payer_id
    from src.services.stage_billing import _drug_price
    # The HMO's price only when the HMO pays; a patient paying for themselves pays our own price (pharmacy, 18 Dec 2026)
    payer = visit_payer_id(rx.get("encounter_id"), rx.get("patient_id"))
    with _tx() as conn:
        billed = _q1(conn, """SELECT unit_price FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                              WHERE i.source = 'prescription' AND i.source_id = %s AND b.status <> 'void'
                              ORDER BY i.id DESC LIMIT 1""", (str(prescription_id),))
        if billed and float(billed["unit_price"] or 0) > 0:
            return round(float(billed["unit_price"]), 2)
        theirs = drug_terms(conn, payer, formulary_id or rx.get("formulary_id"))      # the HMO's own price
        if theirs["price"]:
            return round(theirs["price"], 2)
        return round(_drug_price(conn, formulary_id or rx.get("formulary_id"), rx.get("drug_name") or ""), 2)


@router.get("/prescriptions/{prescription_id:int}")
def get_prescription(prescription_id: int, user=Depends(verify_jwt)):
    """Enriched detail — patient info, dispensing history, MAR history,
    returns, and cumulative dispensed/remaining quantity. This is the
    PharmacyWorkspacePanel's single self-fetch source."""
    rx = _get_prescription(prescription_id)

    disp_rows = db.table(TABLE_DISPENSING).select("*").eq("prescription_id", prescription_id) \
        .order("dispensed_at", desc=True).execute().data or []
    mar_rows = db.table(TABLE_MEDICATION_ADMIN).select("*").eq("prescription_id", prescription_id) \
        .order("admin_time", desc=True).execute().data or []

    returns: list = []
    if disp_rows:
        disp_ids = [r["id"] for r in disp_rows]
        returns = db.table(TABLE_SALES_RETURNS).select("*").in_("dispensing_id", disp_ids) \
            .order("processed_at", desc=True).execute().data or []

    pt = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name,gender,date_of_birth").eq("id", rx["patient_id"]).execute()
    if pt.data:
        p = pt.data[0]
        fn = (p.get("first_name") or "").strip()
        ln = (p.get("last_name") or "").strip()
        attach_staff_names(disp_rows, {"dispensed_by": "dispensed_by_name"})
        rx = {
            **rx,
            "patient_name": f"{fn} {ln}".strip() or None,
            "patient_mrn": p.get("mrn"),
            "patient_gender": p.get("gender"),
            "patient_dob": p.get("date_of_birth"),
        }

    total_dispensed = sum(float(r.get("quantity_dispensed") or 0) for r in disp_rows)
    ordered_qty = float(rx.get("quantity") or 1)

    resolved_formulary_id = inv.resolve_formulary_id(rx.get("drug_name"), rx.get("formulary_id"))
    available_batches = inv.list_live_batches(resolved_formulary_id) if resolved_formulary_id else []

    return {
        "prescription": rx,
        "unit_price": _rx_unit_price(prescription_id, rx, resolved_formulary_id),
        "price_check": _price_check(rx, resolved_formulary_id),
        "dispensing_records": disp_rows,
        "mar_entries": mar_rows,
        "returns": returns,
        "total_dispensed": total_dispensed,
        "remaining_quantity": max(0.0, ordered_qty - total_dispensed),
        "resolved_formulary_id": resolved_formulary_id,
        "available_batches": available_batches,
        # what the pharmacist changed from the doctor's order (pharmacy meeting, Dec 2026)
        "changes": prescription_changes.history(prescription_id),
        # billed / paid / any difference still to pay - shown before the pharmacist changes anything
        "bill": prescription_changes.bill_state(prescription_id),
        **_brand_view(rx, resolved_formulary_id),
        "cover": _cover(rx, resolved_formulary_id),
    }


def _price_check(rx: dict, formulary_id) -> dict:
    """Royan's price for the drug today, whatever an earlier bill says, and whether this patient pays it: a private visit that
    is not on monthly billing (client, 18 Dec 2026: the pharmacist checks the price on "To give", before payment)."""
    from src.fin.db import tx as _tx
    from src.services.coverage import visit_payer_id
    from src.services.monthly_billing import price_list
    from src.services.stage_billing import _drug_price
    private = not visit_payer_id(rx.get("encounter_id"), rx.get("patient_id"))
    with _tx() as conn:
        if private and rx.get("patient_id") and price_list(conn, rx["patient_id"]):
            private = False
        return {"private": private, "list_price": round(_drug_price(conn, formulary_id or rx.get("formulary_id"), rx.get("drug_name") or ""), 2)}


@router.post("/prescriptions/{prescription_id:int}/confirm-price", dependencies=[Depends(require_role("pharmacist", "pharm_tech", "admin"))])
def confirm_price(prescription_id: int, keep: bool = Query(False, description="already paid for, and the price stays as it was paid"), user=Depends(verify_jwt)):
    """The price was checked: it now reads "Submitted for payment", and "Paid" once the cashier has the money. The drug goes on the bill at it, or the bill already made follows it (an unpaid one is revised, a
    paid one gets an extra bill for the difference)."""
    from src.services import stage_billing
    rx = _get_prescription(prescription_id)
    if (rx.get("status") or "pending") != "pending":
        raise HTTPException(status_code=409, detail="This drug is no longer waiting to be given, so its price stays as it is.")
    fid = inv.resolve_formulary_id(rx.get("drug_name"), rx.get("formulary_id"))
    check = _price_check(rx, fid)
    if not check["private"]:
        raise HTTPException(status_code=409, detail="The HMO or the company pays for this drug at its own agreed price.")
    price = check["list_price"]
    if price <= 0:
        raise HTTPException(status_code=422, detail="This drug has no price yet.")
    bill = prescription_changes.bill_state(prescription_id) or {}
    note = None
    if keep and bill.get("paid"):
        price = bill["unit_price"]
    elif bill.get("unit_price") is None:
        stage_billing.bill_one("prescription", prescription_id, user)
        note = "Sent to the cashier for payment."
    elif abs(bill["unit_price"] - price) > 0.009:
        note = prescription_changes._follow_bill(prescription_id, {**rx, "formulary_id": fid}, user, "price corrected")
    db.table(TABLE_PRESCRIPTIONS).update({"price_confirmed_at": dt.datetime.now(dt.timezone.utc).isoformat(), "price_confirmed_by": user.get("sub")}).eq("id", prescription_id).execute()
    audit_event("prescription_price_confirmed", {"price": price, "billed_before": bill.get("unit_price"), "note": note},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(prescription_id))
    return {"ok": True, "unit_price": price, "note": note}


@router.post("/encounters/{encounter_id:int}/send-drugs", dependencies=[Depends(require_role("pharmacist", "pharm_tech", "admin"))])
def send_drugs_to_cashier(encounter_id: int, user=Depends(verify_jwt)):
    """The pharmacy has checked a private patient's drugs (client, 22 Dec 2026): what is still to give and not on a bill goes
    to the cashier together, on one bill, as the pharmacy left it (a changed drug as changed; one not given stays off), and
    the cashier is told. Each one then reads "Submitted for payment", and "Paid, give it" once the patient has paid."""
    from src.fin.db import ex as _ex, q as _q, q1 as _q1, tx as _tx
    from src.services import stage_billing
    find = """SELECT p.id, p.drug_name FROM royan_prescriptions p
              WHERE p.encounter_id = %s AND p.external_source IS NULL AND NOT COALESCE(p.is_open, false)
                AND COALESCE(p.status, 'pending') = 'pending'
                AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                WHERE i.source = 'prescription' AND i.source_id = p.id::text AND b.status <> 'void')
              ORDER BY p.id"""
    with _tx() as conn:
        rows = _q(conn, find, (encounter_id,))
    if not rows:
        raise HTTPException(status_code=409, detail="No drug of this visit is waiting to go to the cashier.")
    out = stage_billing.bill_these("prescription", [r["id"] for r in rows], user) or {}
    with _tx() as conn:
        left = {int(r["id"]) for r in _q(conn, find, (encounter_id,))}
        sent = [r for r in rows if int(r["id"]) not in left]
        if sent:
            _ex(conn, """UPDATE royan_prescriptions SET price_confirmed_at = now(), price_confirmed_by = %s
                         WHERE id = ANY(%s) AND price_confirmed_at IS NULL""", (str(user.get("sub") or ""), [int(r["id"]) for r in sent]))
        who = _q1(conn, """SELECT TRIM(CONCAT_WS(' ', pt.first_name, pt.last_name)) AS name FROM royan_encounters e
                           JOIN royan_patients pt ON pt.id = e.patient_id WHERE e.id = %s""", (encounter_id,)) or {}
    if not sent:
        raise HTTPException(status_code=422, detail=f"No price yet for {out.get('unpriced') or 'these drugs'}: set the price first.")
    bill = out.get("bill") or {}
    due = float(bill.get("patient_balance") or bill.get("patient_due") or 0)
    prescription_changes.tell(None, f"Drugs ready for payment: {who.get('name') or 'a patient'}",
                              f"The pharmacy checked {len(sent)} drug{'' if len(sent) == 1 else 's'}" + (f": bill {bill.get('bill_number')}, ₦{due:,.2f}" if bill.get("bill_number") else "")
                              + ". Take the payment, then the patient collects them at the pharmacy.", user, ("cashier",), bill_id=bill.get("id"))
    audit_event("drugs_sent_to_cashier", {"encounter_id": encounter_id, "drugs": [r["drug_name"] for r in sent], "bill": bill.get("bill_number"),
                                          "unpriced": out.get("unpriced")}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return {"ok": True, "sent": [r["drug_name"] for r in sent], "bill_id": bill.get("id"), "bill_number": bill.get("bill_number"),
            "amount": due, "unpriced": out.get("unpriced")}


def _cover(rx: dict, formulary_id) -> dict:
    """Does this patient's HMO pay for this drug (client, 17 Dec 2026)? {ok} or {ok: False, why, waiting} when it is marked
    not covered, or is not on the HMO's drug list, and nobody has said yet who pays."""
    try:
        from src.fin.db import q1 as _q1, tx as _tx
        from src.services import payer_brands
        from src.services.coverage import drug_terms
        payer = payer_brands.payer_of(rx.get("encounter_id"), rx.get("patient_id"))
        if payer["kind"] != "hmo" or rx.get("patient_pays") or not payer.get("hmo_id"):
            return {"ok": True}
        with _tx() as conn:
            line = _q1(conn, """SELECT i.id, i.hmo_decision, i.hmo_approval_status FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                 WHERE i.source = 'prescription' AND i.source_id = %s AND b.status <> 'void' ORDER BY i.id DESC LIMIT 1""", (str(rx["id"]),)) or {}
            if line.get("hmo_decision") == "covered" or line.get("hmo_approval_status") == "approved":
                return {"ok": True}
            if line.get("hmo_approval_status") == "requested":
                return {"ok": False, "waiting": True, "hmo_name": payer["hmo_name"], "why": f"The HMO desk is asking {payer['hmo_name']} about it."}
            if line.get("hmo_decision") == "not_covered" and line.get("id"):       # the patient pays; the bill holds it until they do
                return {"ok": True, "patient_pays": True}
            t = drug_terms(conn, payer["hmo_id"], rx.get("formulary_id") or formulary_id)
        if t["covered"] and (t["listed"] or not t["has_list"]):
            return {"ok": True}
        return {"ok": False, "hmo_name": payer["hmo_name"],
                "why": f"{payer['hmo_name']} does not cover this drug." if not t["covered"] else f"This drug is not on {payer['hmo_name']}'s list."}
    except Exception:
        logger.exception("drug cover check failed")
        return {"ok": True}


class WhoPays(BaseModel):
    choice: str = Field(..., pattern="^(patient|ask_hmo)$")
    reason: Optional[str] = Field(None, max_length=500)


@router.post("/prescriptions/{prescription_id}/who-pays", dependencies=[Depends(require_role("pharmacist", "admin", "hmo", "cashier"))])
def prescription_who_pays(prescription_id: int, payload: WhoPays, user=Depends(verify_jwt)):
    """A drug the HMO does not cover: the patient pays for it (it goes to the cashier at the HMO's price), or the HMO desk asks
    the HMO. Either way it is held until it is paid or approved."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.routers.coverage import _books, _review_call
    from src.services import hmo_review, stage_billing
    rx = _get_prescription(prescription_id)
    if not rx.get("encounter_id"):
        raise HTTPException(status_code=409, detail="This prescription is not on a visit - sell it at the counter instead.")

    def line():
        with _tx() as conn:
            return _q1(conn, """SELECT i.id, i.hmo_decision, i.hmo_approval_status, b.bill_number FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                 WHERE i.source = 'prescription' AND i.source_id = %s AND b.status <> 'void' ORDER BY i.id DESC LIMIT 1""", (str(prescription_id),))
    db.table(TABLE_PRESCRIPTIONS).update({"patient_pays": payload.choice == "patient"}).eq("id", prescription_id).execute()
    it = line()
    if not it and not rx.get("is_open"):
        out = stage_billing.bill_one("prescription", prescription_id, user)
        if out.get("unpriced"):
            raise HTTPException(status_code=409, detail=f"{out['unpriced']} has no price yet. Set its price first.")
        it = line()
    if it and it["hmo_decision"] != "not_covered":
        _books(_review_call(hmo_review.decide, it["id"], "not_covered", payload.reason, user), user)
    if payload.choice == "ask_hmo":
        if not it:
            raise HTTPException(status_code=409, detail="A ward drug is billed as it is issued. Ask the HMO desk, then issue it.")
        if it["hmo_approval_status"] != "requested":
            _review_call(hmo_review.request_approval, it["id"], (payload.reason or "").strip() or f"{rx['drug_name']} is not on the HMO's list", user)
    audit_event("prescription_who_pays", {"choice": payload.choice, "reason": payload.reason}, actor_id=user.get("sub"),
                subject_type="prescription", subject_id=str(prescription_id))
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue", "coverage")
    return {"ok": True, "choice": payload.choice, "bill_number": (it or {}).get("bill_number")}


def _brand_view(rx: dict, formulary_id) -> dict:
    """Who pays for this patient, whether the prescribed product is one their payer gets, and the products that stand
    in for it (pharmacy meeting, Dec 2026: the pharmacy gives the HMO's brand or the private brand)."""
    try:
        from src.services import payer_brands
        payer = payer_brands.payer_of(rx.get("encounter_id"), rx.get("patient_id"))
        fid = rx.get("formulary_id") or formulary_id
        return {"payer": payer, "brand_check": payer_brands.check(fid, payer),
                "alternatives": payer_brands.alternatives(fid, payer)}
    except Exception:
        logger.exception("brand view failed")
        return {}


class PrescriptionModify(BaseModel):
    formulary_id: Optional[int] = None
    drug_name: Optional[str] = Field(None, max_length=200)
    dosage: Optional[str] = Field(None, max_length=120)
    frequency: Optional[str] = Field(None, max_length=120)
    duration: Optional[str] = Field(None, max_length=120)
    route: Optional[str] = None
    quantity: Optional[float] = Field(None, gt=0)
    unit: Optional[str] = Field(None, max_length=40)
    special_instructions: Optional[str] = Field(None, max_length=500)
    reason: str = Field(..., min_length=3, max_length=500)
    # after it was given: what came back can be given to someone else (back on the shelf), or not
    restock: bool = True
    take_back: bool = False     # given by mistake and nothing in its place: all of it comes back

    model_config = {"extra": "ignore"}


class IssueChange(BaseModel):
    formulary_id: Optional[int] = None                  # another drug was the right one
    quantity: float = Field(..., ge=0, le=100000)       # 0: it should not have been given
    reason: str = Field(..., min_length=3, max_length=500)
    restock: bool = True


class GivenLine(BaseModel):
    prescription_id: int
    given: float = Field(..., ge=0, le=100000)
    restock: bool = True            # what came back can be given to someone else


class ConfirmGivenRequest(BaseModel):
    nurse: str = Field(..., min_length=2, max_length=120)
    lines: list[GivenLine] = Field(..., min_length=1, max_length=200)


class FinishDrugsRequest(BaseModel):
    nurse: Optional[str] = Field(None, max_length=120)      # only where the nurse has not confirmed in Roy
    lines: list[GivenLine] = Field(default_factory=list, max_length=200)
    not_given: list[int] = Field(default_factory=list, max_length=200)


class IssueLine(BaseModel):
    prescription_id: int
    quantity: float = Field(..., gt=0, le=100000)


class IssueDrugsRequest(BaseModel):
    collected_by: str = Field(..., min_length=2, max_length=120)
    given_at: Optional[str] = None
    lines: list[IssueLine] = Field(..., min_length=1, max_length=100)


class NotGivenRequest(BaseModel):
    reason: str = Field("Out of stock", min_length=3, max_length=500)


def _only_prescribers(user: dict, *also: str) -> None:
    """A doctor, the medical director (who may sign in as management), or one of *also*."""
    if {str(r).lower() for r in user.get("roles") or []} & set(also):
        return
    from src.fin.db import tx as _tx
    from src.services.emergency import can_direct
    with _tx() as conn:
        if not can_direct(conn, user):
            raise HTTPException(status_code=403, detail="Only a doctor or the medical director can change what is prescribed")


def _ward_nurse(user: dict, rx: dict) -> bool:
    """Any nurse may change or stop the drugs of a patient on admission, whoever wrote them or admitted the patient
    (client, 17 Dec 2026). Their name stays on the change, and the pharmacy and the doctor who wrote it are told."""
    if "nurse" not in (user.get("roles") or []) or not rx.get("encounter_id"):
        return False
    from src.fin.db import q1 as _q1, tx as _tx
    with _tx() as conn:
        e = _q1(conn, "SELECT bed_id, encounter_type FROM royan_encounters WHERE id = %s", (rx["encounter_id"],)) or {}
    from src.services.care_setting import on_ward
    return on_ward(e.get("encounter_type"), e.get("bed_id"))


@router.post("/prescriptions/{prescription_id}/modify",
             dependencies=[Depends(require_role("pharmacist", "doctor", "nurse", "management", "admin"))])
def modify_prescription(prescription_id: int, payload: PrescriptionModify, user=Depends(verify_jwt)):
    """The pharmacist changes what is given (product, strength, quantity, dose...) before or after dispensing, or a doctor or the
    medical director corrects the order; the original is kept and the bill follows. See services/prescription_changes."""
    rx = _get_prescription(prescription_id)
    by = "nurse" if _ward_nurse(user, rx) else "doctor"
    if by != "nurse":
        _only_prescribers(user, "pharmacist")
    if payload.take_back:
        out = prescription_changes.take_back(rx, payload.reason.strip(), user, payload.restock)
        if rx.get("encounter_id"):
            _advance_after_pharmacy(rx["encounter_id"])
        invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
        return out
    out = prescription_changes.modify(rx, payload.model_dump(exclude={"reason", "restock", "take_back"}), payload.reason.strip(), user, payload.restock)
    if "pharmacist" not in (user.get("roles") or []):
        names = {"drug_name": "now", "dosage": "dose", "frequency": "frequency", "duration": "duration", "route": "route", "quantity": "quantity",
                 "special_instructions": "instructions"}
        show = lambda v: f"{v:g}" if isinstance(v, float) else str(v or "none")
        was, a = out["before"], out["after"]
        line = f"{rx.get('drug_name')} changed: " + ", ".join(
            f"{label} {show(a.get(k))}" if k == "drug_name" else f"{label} {show(was.get(k))} to {show(a.get(k))}"
            for k, label in names.items() if was.get(k) != a.get(k))
        _notify_pharmacy(f"Changed by the {by}: {line}", payload.reason.strip(), prescription_id, user.get("sub"), rx.get("prescribed_by") if by == "nurse" else None)
        if rx.get("encounter_id"):
            from src.services.emergency import drug_changed
            drug_changed(rx["encounter_id"], user, f"{line}. {payload.reason.strip()}")
    if rx.get("encounter_id"):
        _advance_after_pharmacy(rx["encounter_id"])      # the quantity cut to what was given: nothing is left to give
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return out


@router.post("/issues/{issue_id}/change", dependencies=[Depends(require_role("pharmacist", "admin"))])
def change_ward_issue(issue_id: int, payload: IssueChange, user=Depends(verify_jwt)):
    """One issue of a ward drug was the wrong drug, the wrong amount, or should not have been given."""
    out = prescription_changes.change_issue(issue_id, payload.formulary_id, payload.quantity, payload.reason.strip(), user, payload.restock)
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return out


@router.post("/prescriptions/{prescription_id}/not-given",
             dependencies=[Depends(require_role("pharmacist", "admin"))])
def prescription_not_given(prescription_id: int, payload: NotGivenRequest, user=Depends(verify_jwt)):
    """A prescribed drug the pharmacy cannot give (out of stock...): recorded as not given and taken off the bill."""
    rx = _get_prescription(prescription_id)
    out = prescription_changes.not_given(rx, payload.reason.strip(), user)
    if rx.get("encounter_id"):
        _advance_after_pharmacy(rx["encounter_id"])
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return out


# ── Open (inpatient) prescriptions (pharmacy meeting, Dec 2026) ─────────────────
# A ward patient's drug is collected by the nurse shift by shift; each issue is billed to the visit as it goes out
# (stage_billing.unbilled_order_items) and the drug runs until the doctor stops it - the pharmacy cannot.

class DiscontinueRequest(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)
    remove: bool = False      # written by mistake and none given: it leaves the list instead of showing as stopped


class OpenRequest(BaseModel):
    is_open: bool


def _notify_pharmacy(title: str, body: str, prescription_id: int, actor: Optional[str], prescriber: Optional[str] = None) -> None:
    try:
        from src.fin.db import q as _q, tx as _tx
        from src.services.staff_workspace import notify
        with _tx() as _c:
            ids = [r["id"] for r in _q(_c, """SELECT id::text AS id FROM royan_users WHERE is_active
                                              AND (roles && ARRAY['pharmacist','pharm_tech']::text[] OR id::text = %s)""", (prescriber,))]
            notify(_c, ids, "prescription_discontinued", "action", title, body,
                   link_type="prescription", link_id=str(prescription_id), actor=actor)
    except Exception as exc:
        logger.warning("Pharmacy notification failed: %s", exc)


@router.post("/prescriptions/{prescription_id}/discontinue",
             dependencies=[Depends(require_role("doctor", "nurse", "management", "admin"))])
def discontinue_prescription(prescription_id: int, payload: DiscontinueRequest, user=Depends(verify_jwt)):
    """The doctor, or any nurse for a patient on admission, stops a running drug. What was already issued stays issued and
    billed; nothing more goes out."""
    rx = _get_prescription(prescription_id)
    by = "nurse" if _ward_nurse(user, rx) else "doctor"
    if by != "nurse":
        _only_prescribers(user)
    if rx["status"] in ("cancelled", "returned", "discontinued"):
        raise HTTPException(status_code=409, detail=f"Prescription is already '{rx['status']}'")
    if payload.remove:
        from src.fin.db import q1 as _q1, tx as _tx
        with _tx() as conn:
            given = _q1(conn, "SELECT 1 FROM royan_dispensing WHERE prescription_id = %s LIMIT 1", (prescription_id,))
        if given or rx["status"] != "pending":
            raise HTTPException(status_code=409, detail="Some of it was already given, so it cannot be removed. Stop it instead; the pharmacy records what comes back.")
    done, word = ("cancelled", "Removed") if payload.remove else ("discontinued", "Stopped")
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    db.table(TABLE_PRESCRIPTIONS).update({
        "status": done, "discontinued_at": now, "discontinued_by": user.get("sub"),
        "discontinue_reason": payload.reason.strip(),
    }).eq("id", prescription_id).execute()
    audit_event("prescription_removed" if payload.remove else "prescription_discontinued", {"drug": rx.get("drug_name"), "reason": payload.reason.strip()},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(prescription_id))
    who = ""
    try:
        pt = db.table(TABLE_PATIENTS).select("first_name,last_name").eq("id", rx["patient_id"]).limit(1).execute().data
        who = f" for {(pt[0].get('first_name') or '')} {(pt[0].get('last_name') or '')}".rstrip() if pt else ""
    except Exception:
        pass
    _notify_pharmacy(f"{word} by the {by}: {rx.get('drug_name')}{who}", payload.reason.strip(), prescription_id, user.get("sub"), rx.get("prescribed_by") if by == "nurse" else None)
    if rx.get("encounter_id"):
        realtime_hub.publish("encounter_updates", {"event": "prescription_discontinued", "encounter_id": rx["encounter_id"],
                                                   "prescription_id": prescription_id, "drug_name": rx.get("drug_name")})
        from src.services.emergency import drug_changed
        drug_changed(rx["encounter_id"], user, f"{rx.get('drug_name')} {word.lower()}. {payload.reason.strip()}")
        _advance_after_pharmacy(rx["encounter_id"])
    bill_note = None
    if rx["status"] == "pending" and not rx.get("is_open"):
        # a one-off is billed whole before it goes out: stopped before any was given, it comes off the bill
        try:
            bill_note = prescription_changes._follow_bill(prescription_id, None, user, payload.reason.strip())
        except Exception as exc:
            logger.exception("bill after stopping prescription %s: %s", prescription_id, exc)
            bill_note = "The bill could not be changed - the cashier takes it off."
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return {"ok": True, "status": done, "bill_note": bill_note}


@router.post("/encounters/{encounter_id}/finish-drugs",
             dependencies=[Depends(require_role("pharmacist", "pharm_tech", "management", "admin"))])
def finish_drugs(encounter_id: int, payload: FinishDrugsRequest, user=Depends(verify_jwt)):
    """Nothing more to give: the ward drugs are closed on what the nurse says the patient received (services/ward_drugs.py).
    What was not given leaves the bill and goes back on the shelf."""
    from src.services import ward_drugs
    out = ward_drugs.finish(encounter_id, [l.model_dump() for l in payload.lines], payload.not_given, (payload.nurse or "").strip(), user)
    realtime_hub.publish("encounter_updates", {"event": "prescription_dispensed", "encounter_id": encounter_id})
    _advance_after_pharmacy(encounter_id)
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return out


@router.get("/encounters/{encounter_id}/ward-drugs")
def ward_drugs_state(encounter_id: int, user=Depends(verify_jwt)):
    """Every drug of the visit: prescribed, issued by the pharmacy, and confirmed as given by the nurse."""
    from src.services import ward_drugs
    drugs = ward_drugs.state(encounter_id)
    for d in drugs:
        fid = inv.resolve_formulary_id(d["drug_name"], d["formulary_id"])
        d["unit_price"] = float(_rx_unit_price(d["id"], d, fid) or 0)
        d["on_hand"] = sum(float(b.get("quantity_on_hand") or 0) for b in inv.list_live_batches(fid)) if fid else None
    return {"drugs": drugs}


@router.get("/encounters/{encounter_id}/discharge-steps")
def discharge_steps(encounter_id: int, user=Depends(verify_jwt)):
    from src.services import ward_drugs
    return ward_drugs.discharge_steps(encounter_id)


@router.post("/encounters/{encounter_id}/confirm-given",
             dependencies=[Depends(require_role("nurse", "doctor", "pharmacist", "pharm_tech", "management", "admin"))])
def confirm_given(encounter_id: int, payload: ConfirmGivenRequest, user=Depends(verify_jwt)):
    """The nurse says how much of each issued drug the patient received. The pharmacy closes the drugs on it."""
    from src.services import ward_drugs
    out = ward_drugs.confirm(encounter_id, [l.model_dump() for l in payload.lines], payload.nurse.strip(), user)
    if out["to_return"]:
        pt = db.table("royan_encounters").select("patient_id").eq("id", encounter_id).limit(1).execute().data
        who = db.table(TABLE_PATIENTS).select("first_name,last_name").eq("id", pt[0]["patient_id"]).limit(1).execute().data if pt else []
        name = f"{who[0].get('first_name') or ''} {who[0].get('last_name') or ''}".strip() if who else "a patient"
        _notify_pharmacy(f"Drugs coming back from the ward: {name}",
                         "; ".join(f"{b['drug_name']} x{b['quantity']:g}" for b in out["to_return"]), payload.lines[0].prescription_id, user.get("sub"))
    realtime_hub.publish("encounter_updates", {"event": "ward_drugs_confirmed", "encounter_id": encounter_id})
    invalidate_cache_tags("pharmacy", "hospital", "queue")
    return out


@router.post("/encounters/{encounter_id}/issue-drugs",
             dependencies=[Depends(require_role("pharmacist", "pharm_tech", "admin"))])
def issue_drugs(encounter_id: int, payload: IssueDrugsRequest, user=Depends(verify_jwt)):
    """Several drugs to one nurse in one go (client, 17 Dec 2026). Each goes through the same checks as a single issue:
    one that stops (allergy, interaction, the payer's brand, no approval) is listed with why, and the rest go out."""
    mine = {int(r["id"]): r for r in db.table(TABLE_PRESCRIPTIONS).select("id,drug_name").eq("encounter_id", encounter_id).execute().data or []}
    issued, stopped = [], []
    for l in {l.prescription_id: l for l in payload.lines}.values():
        rx = mine.get(l.prescription_id)
        if not rx:
            raise HTTPException(status_code=422, detail="One of these drugs is not on this visit")
        try:
            out = dispense_prescription(l.prescription_id, DispenseRequest(quantity_dispensed=l.quantity, collected_by=payload.collected_by,
                                                                            given_at=payload.given_at), user)
            if out.get("ok"):
                issued.append({"prescription_id": l.prescription_id, "drug_name": rx["drug_name"], "quantity": l.quantity,
                               "dispensing_id": (out.get("dispensing") or {}).get("id")})
                continue
            why = out.get("message") or "Needs a check"
            if out.get("allergy_alert"):
                why = "The patient is allergic to " + ", ".join(str(a.get("allergen") or "") for a in out.get("allergies") or [])
            elif out.get("cover_alert"):
                why = f"{why} Open the drug to say who pays."
            elif out.get("ddi_alert"):
                why = "Must not be given with " + ", ".join(str(i.get("drug") or "") for i in out.get("interactions") or [])
        except HTTPException as exc:
            why = str(exc.detail)
        except Exception:
            logger.exception("issuing prescription %s", l.prescription_id)
            why = "It could not be recorded. Open the drug and try again."
        stopped.append({"prescription_id": l.prescription_id, "drug_name": rx["drug_name"], "reason": why})
    return {"ok": True, "issued": issued, "stopped": stopped}


@router.post("/prescriptions/{prescription_id}/open",
             dependencies=[Depends(require_role("doctor", "pharmacist", "admin"))])
def set_prescription_open(prescription_id: int, payload: OpenRequest, user=Depends(verify_jwt)):
    """Make a drug open (collected shift by shift, billed as issued) or a one-off (the prescribed quantity, billed whole).
    Only before anything has gone out and before it is on a bill, so nothing is billed twice."""
    rx = _get_prescription(prescription_id)
    if bool(rx.get("is_open")) == payload.is_open:
        return {"ok": True, "is_open": payload.is_open}
    if rx["status"] != "pending":
        raise HTTPException(status_code=409, detail="Some of it has already been given - it stays as it is.")
    if db.table(TABLE_DISPENSING).select("id").eq("prescription_id", prescription_id).limit(1).execute().data:
        raise HTTPException(status_code=409, detail="Some of it has already been given - it stays as it is.")
    from src.fin.db import q1 as _q1f, tx as _tx
    with _tx() as conn:
        billed = _q1f(conn, """SELECT b.bill_number FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                               WHERE i.source = 'prescription' AND i.source_id = %s AND b.status <> 'void' LIMIT 1""",
                      (str(prescription_id),))
    if billed:
        raise HTTPException(status_code=409, detail=f"It is already on bill {billed['bill_number']} as a whole - revise the bill first.")
    db.table(TABLE_PRESCRIPTIONS).update({"is_open": payload.is_open}).eq("id", prescription_id).execute()
    audit_event("prescription_open_set", {"is_open": payload.is_open}, actor_id=user.get("sub"),
                subject_type="prescription", subject_id=str(prescription_id))
    invalidate_cache_tags("pharmacy", "billing", "hospital")
    return {"ok": True, "is_open": payload.is_open}


@router.post("/prescriptions/{prescription_id}/dispense")
def dispense_prescription(prescription_id: int, payload: DispenseRequest, user=Depends(verify_jwt)):
    """Record dispensing of a prescription by a pharmacist."""
    rx = _get_prescription(prescription_id)

    if rx["status"] in ("cancelled", "returned", "discontinued"):
        raise HTTPException(status_code=409, detail=f"Prescription is '{rx['status']}'; cannot dispense")
    is_open = bool(rx.get("is_open"))
    issue_extra: dict = {}
    if is_open:
        # an open (inpatient) prescription is collected shift by shift: who took it is part of the record
        if not (payload.collected_by or "").strip():
            raise HTTPException(status_code=422, detail="Who collected it? Enter the nurse's name for this shift's issue.")
        issue_extra["collected_by"] = payload.collected_by.strip()[:120]
        if payload.given_at:
            try:
                when = dt.datetime.fromisoformat(payload.given_at.replace("Z", "+00:00"))
            except ValueError:
                raise HTTPException(status_code=422, detail="given_at must be a date and time")
            if when.tzinfo is None:
                when = when.replace(tzinfo=dt.timezone.utc)
            now = dt.datetime.now(dt.timezone.utc)
            if when > now + dt.timedelta(minutes=5) or when < now - dt.timedelta(days=3):
                raise HTTPException(status_code=422, detail="An emergency is posted within 3 days of giving it.")
            issue_extra["dispensed_at"] = when.isoformat()
            issue_extra["posted_after"] = True

    # Front-desk authorisation gate. "once they approve that drug, pharmacy can
    # dispense" — so the reverse must hold, and it is enforced here rather than
    # by hiding the button, because a hidden button is not a rule.
    approval = rx.get("approval_status") or "not_required"
    if approval == "pending":
        raise HTTPException(
            status_code=409,
            detail="This prescription is waiting for front-desk approval and cannot be dispensed yet.",
        )
    if approval == "rejected":
        note = rx.get("approval_note")
        raise HTTPException(
            status_code=409,
            detail=f"Front desk rejected this prescription{f': {note}' if note else ''}.",
        )

    if not payload.cover_ok:
        cover = _cover(rx, inv.resolve_formulary_id(rx.get("drug_name"), rx.get("formulary_id")))
        if not cover["ok"]:
            return {"ok": False, "cover_alert": True, "message": cover["why"], "cover": cover}

    from src.services.stage_billing import require_clearance   # pay before drugs leave the shelf (private outpatients)
    require_clearance("prescription", prescription_id)

    drug_name_lower = rx["drug_name"].lower()
    patient_id = rx["patient_id"]

    # ── Cumulative-quantity guard ────────────────────────────────────────────
    # The old check compared only this call's quantity against the full
    # ordered amount, never summing prior dispensing events — a prescription
    # could get stuck "partially_dispensed" forever, or be dispensed past
    # what was ordered, with no guard at all. Sum every prior dispensing row
    # for this prescription first.
    prior_disp = db.table(TABLE_DISPENSING).select("quantity_dispensed").eq("prescription_id", prescription_id).execute()
    already_dispensed = sum(float(r.get("quantity_dispensed") or 0) for r in (prior_disp.data or []))
    ordered_qty = float(rx.get("quantity") or 1)
    remaining = ordered_qty - already_dispensed
    if is_open:
        remaining = float("inf")   # no fixed amount to finish: issued for as long as the doctor keeps it going
    if remaining <= 0:
        raise HTTPException(
            status_code=409,
            detail=f"Prescription is already fully dispensed ({already_dispensed}/{ordered_qty} {rx.get('unit')})",
        )
    if payload.quantity_dispensed > remaining:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Cannot dispense {payload.quantity_dispensed} {rx.get('unit')}; only {remaining} {rx.get('unit')} "
                f"remain on this prescription (already dispensed {already_dispensed}/{ordered_qty})."
            ),
        )

    # ── Allergy check ────────────────────────────────────────────────────────
    allergies = get_patient_allergies(patient_id)
    allergy_hits = [
        a for a in allergies
        if a.get("allergen", "").lower() in drug_name_lower or drug_name_lower in a.get("allergen", "").lower()
    ]
    if allergy_hits and not payload.override_allergy:
        return {
            "ok": False,
            "allergy_alert": True,
            "allergies": allergy_hits,
            "message": "Patient has a documented allergy to this drug. Set override_allergy=true to proceed.",
        }

    # ── DDI check ────────────────────────────────────────────────────────────
    active_rxs = db.table(TABLE_PRESCRIPTIONS).select("drug_name").eq("patient_id", patient_id).in_("status", ["pending", "partially_dispensed"]).execute()
    concurrent_drugs = [r["drug_name"].lower() for r in (active_rxs.data or []) if r.get("drug_name")]
    other_drugs = [d for d in concurrent_drugs if d != drug_name_lower]
    ddi_warnings: list[dict] = []
    if other_drugs:
        # Single query for all interactions involving the dispensed drug (not one per concurrent drug)
        interactions = db.table(TABLE_DRUG_INTERACTIONS).select("severity,description,drug_a,drug_b").or_(
            f"drug_a.ilike.%{drug_name_lower}%,drug_b.ilike.%{drug_name_lower}%"
        ).execute()
        for ix in (interactions.data or []):
            other_side = (ix.get("drug_b") or "").lower() if drug_name_lower in (ix.get("drug_a") or "").lower() else (ix.get("drug_a") or "").lower()
            matched = next((d for d in other_drugs if d in other_side or other_side in d), other_drugs[0])
            ddi_warnings.append({"drug": matched, "severity": ix.get("severity"), "description": ix.get("description")})

    critical_ddi = [w for w in ddi_warnings if w.get("severity") == "contraindicated"]
    if critical_ddi and not payload.acknowledge_ddi:
        return {
            "ok": False,
            "ddi_alert": True,
            "interactions": critical_ddi,
            "message": "Contraindicated drug interaction detected. Set acknowledge_ddi=true to proceed.",
        }

    # Brands by payer (pharmacy meeting, Dec 2026): the product must be one this patient's payer gets - an HMO brand
    # for an HMO patient, a private brand for a private one. The pharmacist changes the product, or says why not.
    if not payload.brand_override:
        try:
            from src.services import payer_brands
            payer = payer_brands.payer_of(rx.get("encounter_id"), rx.get("patient_id"))
            verdict = payer_brands.check(rx.get("formulary_id"), payer)
        except Exception:
            logger.exception("brand check failed")
            verdict = {"ok": True}
        if not verdict.get("ok"):
            return {"ok": False, "brand_alert": True, "message": verdict.get("why"),
                    "alternatives": payer_brands.alternatives(rx.get("formulary_id"), payer)}

    # Determine new prescription status from the cumulative dispensed amount
    # (including this call), not just this call in isolation.
    dispensed_qty = payload.quantity_dispensed
    cumulative_dispensed = already_dispensed + dispensed_qty
    new_status = "dispensed" if cumulative_dispensed >= ordered_qty else "partially_dispensed"
    # A ward drug is the same (client, 17 Dec 2026): kept "partially dispensed" for ever, it held the visit at the pharmacy
    # and the patient could not go home. Given in full it is dispensed; more can still be issued while they are in.

    # FEFO batch deduction against the new catalog/batch model. Falls back to
    # today's exact free-text/no-op behavior when the drug isn't catalogued
    # yet — zero regression for uncatalogued drugs. A dispense that spans
    # more than one batch writes one royan_dispensing row per batch touched
    # (audit-correct — a single row can't honestly represent two lots).
    resolved_formulary_id = inv.resolve_formulary_id(rx["drug_name"], rx.get("formulary_id"))
    disp_rows_written: list = []
    listed = _rx_unit_price(prescription_id, rx, resolved_formulary_id)
    if not payload.unit_cost:
        payload.unit_cost = listed
    elif listed and abs(float(payload.unit_cost) - float(listed)) > 0.009:
        # a different price at the counter is a price change: the pharmacist's (or admin's), not a technician's
        # (pharmacy meeting, Dec 2026); a lower price for a patient goes through Request discount
        roles = set(user.get("roles") or [])
        if not roles & {"pharmacist", "admin"}:
            raise HTTPException(status_code=403, detail=f"Only a pharmacist can change the selling price (it is ₦{float(listed):,.2f}). "
                                                        "For a lower price, dispense at the listed price and request a discount.")

    if resolved_formulary_id:
        problem = inv.stock_problem(resolved_formulary_id, dispensed_qty, rx["drug_name"], payload.batch_id)
        if problem:
            raise HTTPException(status_code=409, detail=problem)
        taken = inv.apply_fefo_deduction(resolved_formulary_id, dispensed_qty, batch_id=payload.batch_id)
        if taken:
            for t in taken:
                row_data = {
                    "prescription_id": prescription_id,
                    "patient_id": patient_id,
                    "drug_name": rx["drug_name"],
                    "quantity_dispensed": t["quantity_taken"],
                    "unit": payload.unit or rx.get("unit", "tablet"),
                    "unit_cost": payload.unit_cost,
                    "batch_number": t.get("batch_number"),
                    "expiry_date": t.get("expiry_date"),
                    "formulary_id": resolved_formulary_id,
                    "batch_id": t.get("batch_id"),
                    "counselling_given": payload.counselling_given or bool(payload.counselled),
                    "dispensed_by": user.get("sub") or "system",
                    "notes": payload.notes or payload.counselling_notes,
                    **issue_extra,
                }
                result = db.table(TABLE_DISPENSING).insert(row_data).execute()
                disp_rows_written.append(result.data[0] if result.data else row_data)

    if not disp_rows_written:
        # No catalog/batch match (or nothing available in any live batch) —
        # record the dispense using the caller-supplied free-text batch info,
        # exactly like the old flat-inventory behavior.
        row_data = {
            "prescription_id": prescription_id,
            "patient_id": patient_id,
            "drug_name": rx["drug_name"],
            "quantity_dispensed": dispensed_qty,
            "unit": payload.unit or rx.get("unit", "tablet"),
            "unit_cost": payload.unit_cost,
            "batch_number": payload.batch_number,
            "expiry_date": payload.expiry_date,
            "formulary_id": resolved_formulary_id,
            "counselling_given": payload.counselling_given or bool(payload.counselled),
            "dispensed_by": user.get("sub") or "system",
            "notes": payload.notes or payload.counselling_notes,
            **issue_extra,
        }
        result = db.table(TABLE_DISPENSING).insert(row_data).execute()
        disp_rows_written.append(result.data[0] if result.data else row_data)

    db.table(TABLE_PRESCRIPTIONS).update({
        "status": new_status,
        "dispensed_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        # more went out after the nurse's count: it has to be counted again
        "given_confirmed_qty": None, "given_confirmed_by": None, "given_confirmed_at": None,
    }).eq("id", prescription_id).execute()

    disp = disp_rows_written[0]
    # Roy Books: the cost of each batch dispensed (own transaction, never blocks the pharmacy).
    from src.fin.integrations import after_commit as post_to_books
    for row in disp_rows_written:
        if row.get("id"):
            post_to_books("DISPENSING", row["id"], user.get("sub"))
    audit_event(
        "prescription_dispensed",
        {"qty": dispensed_qty, "cumulative": cumulative_dispensed, "status": new_status, "batches_touched": len(disp_rows_written)},
        actor_id=user.get("sub"),
        subject_type="prescription",
        subject_id=str(prescription_id),
    )

    # NOTE: this used to also auto-insert into royan_mar_entries tagged
    # status="administered" — removed. Dispensing a drug is not the same
    # clinical event as a nurse administering it, and nothing ever read that
    # write back (GET .../mar reads only royan_medication_admin). See
    # administer_medication for the real administration record.

    emit_clinical_event(
        event_type="MEDICATION_DISPENSED",
        encounter_id=rx.get("encounter_id"),
        patient_id=patient_id,
        entity_type="prescription", entity_id=prescription_id,
        performed_by=user.get("sub"),
        event_data={"drug_name": rx["drug_name"], "qty": dispensed_qty, "status": new_status},
    )
    if rx.get("encounter_id"):
        realtime_hub.publish("encounter_updates", {
            "event": "prescription_dispensed",
            "encounter_id": rx.get("encounter_id"),
            "prescription_id": prescription_id,
            "drug_name": rx["drug_name"],
            "status": new_status,
        })
        _advance_after_pharmacy(rx["encounter_id"])
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")

    return {
        "ok": True,
        "dispensing": disp,
        "dispensing_records": disp_rows_written,
        "prescription_status": new_status,
        "remaining_quantity": max(0.0, ordered_qty - cumulative_dispensed),
        "ddi_warnings": ddi_warnings,
    }


def _advance_after_pharmacy(encounter_id) -> None:
    """The visit's last prescription is out: the patient moves on to pay & discharge (the queue's "Done" column).
    Without this the visit stayed at "Pharmacy" for good and could never be discharged."""
    try:
        enc = db.table("royan_encounters").select("status").eq("id", encounter_id).limit(1).execute().data
        if not enc or enc[0].get("status") != "pharmacy_dispensing":
            return
        waiting = (db.table(TABLE_PRESCRIPTIONS).select("id").eq("encounter_id", encounter_id).eq("is_open", False)
                   .in_("status", ["pending", "partially_dispensed"]).limit(1).execute().data)
        if waiting:
            return
        db.table("royan_encounters").update({"status": "billing_pending",
                                             "updated_at": dt.datetime.now(dt.timezone.utc).isoformat()}).eq("id", encounter_id).execute()
        invalidate_cache_tags("hospital", "queue", "encounters", "patient_flow")
        realtime_hub.publish("encounter_updates", {"event": "pharmacy_done", "encounter_id": encounter_id,
                                                   "status": "billing_pending"})
    except Exception as exc:   # never fail a dispense over the queue status
        logger.warning("Could not move encounter %s on after dispensing: %s", encounter_id, exc)


@router.post("/prescriptions/{prescription_id}/cancel")
def cancel_prescription(prescription_id: int, user=Depends(verify_jwt)):
    rx = _get_prescription(prescription_id)
    if rx["status"] in ("dispensed", "cancelled"):
        raise HTTPException(status_code=409, detail=f"Cannot cancel prescription with status '{rx['status']}'")

    db.table(TABLE_PRESCRIPTIONS).update({"status": "cancelled"}).eq("id", prescription_id).execute()
    audit_event("prescription_cancelled", {}, actor_id=user.get("sub"), subject_type="prescription", subject_id=str(prescription_id))
    if rx.get("encounter_id"):
        _advance_after_pharmacy(rx["encounter_id"])
    return {"ok": True, "prescription_id": prescription_id, "status": "cancelled"}


# ─── Medication Administration Record (MAR) ──────────────────────────────────

class MARAdminRequest(BaseModel):
    dose_given: Optional[str] = None
    route: Optional[str] = None
    site: Optional[str] = None           # injection site, e.g. "left deltoid"
    admin_time: Optional[str] = None     # ISO datetime; defaults to now()
    status: str = "given"                # given|refused|held|not_available|omitted
    omission_reason: Optional[str] = None
    witnessed_by: Optional[str] = None   # free text; royan_medication_admin.witnessed_by_id (uuid) stays unpopulated, matching administered_by_id's existing pattern
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.post("/prescriptions/{prescription_id}/administer", status_code=201,
             dependencies=[Depends(require_role("nurse", "doctor", "pharmacist", "admin"))])
def administer_medication(
    prescription_id: int,
    payload: MARAdminRequest,
    user=Depends(verify_jwt),
):
    """Record a medication administration event on the MAR (Blueprint Ch 3.5)."""
    if payload.status not in MEDICATION_ADMIN_STATUS:
        raise HTTPException(status_code=422, detail=f"status must be one of {MEDICATION_ADMIN_STATUS}")

    rx = _get_prescription(prescription_id)
    if rx["status"] not in ("dispensed", "partially_dispensed"):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot administer: prescription status is '{rx['status']}' (must be dispensed).",
        )

    data: dict = {
        "prescription_id": prescription_id,
        "patient_id": rx["patient_id"],
        "encounter_id": rx.get("encounter_id"),
        "drug_name": rx["drug_name"],
        "dose_given": payload.dose_given or rx.get("dosage"),
        "route": payload.route or rx.get("route"),
        "site": payload.site,
        "status": payload.status,
        "omission_reason": payload.omission_reason,
        "administered_by": user.get("sub") or "system",
        "witnessed_by": payload.witnessed_by,
        "notes": payload.notes,
    }
    if payload.admin_time:
        data["admin_time"] = payload.admin_time

    try:
        result = db.table(TABLE_MEDICATION_ADMIN).insert(data).execute()
    except Exception as exc:
        logger.error("MAR administration insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to record administration")

    mar_row = (result.data or [data])[0]

    # NOTE: royan_prescriptions.status is intentionally NOT advanced here.
    # It used to be set to "administered" — a value outside both
    # PRESCRIPTION_STATUS_ALLOWED and the table's own CHECK constraint,
    # so this crashed on every real call. A prescription can legitimately
    # be administered many times (e.g. a 5-day BD course), so a single
    # terminal order-level status can't model "administered" any more than
    # Lab/Radiology's verify step could be a new order-level status for a
    # result/report that might later be amended — royan_medication_admin
    # row existence is already the correct source of truth for "was this
    # dose given."

    audit_event(
        "medication_administered",
        {"drug": rx["drug_name"], "status": payload.status, "route": data.get("route")},
        actor_id=user.get("sub"),
        subject_type="prescription",
        subject_id=str(prescription_id),
    )
    emit_clinical_event(
        event_type="MEDICATION_ADMINISTERED",
        encounter_id=rx.get("encounter_id"),
        patient_id=rx.get("patient_id"),
        entity_type="prescription",
        entity_id=prescription_id,
        performed_by=user.get("sub"),
        event_data={"drug_name": rx["drug_name"], "status": payload.status, "route": data.get("route")},
    )

    return {"ok": True, "mar_entry": mar_row}


@router.get("/prescriptions/{prescription_id}/mar")
def get_prescription_mar(prescription_id: int, user=Depends(verify_jwt)):
    """Return the full administration history for a single prescription."""
    _get_prescription(prescription_id)   # 404 guard
    result = (
        db.table(TABLE_MEDICATION_ADMIN)
        .select("*")
        .eq("prescription_id", prescription_id)
        .order("admin_time", desc=True)
        .execute()
    )
    return {"prescription_id": prescription_id, "mar_entries": result.data, "count": len(result.data)}


@router.get("/encounters/{encounter_id}/mar")
def get_encounter_mar(encounter_id: int, user=Depends(verify_jwt)):
    """Full MAR for all prescriptions in an encounter (nursing ward view)."""
    rxs = (
        db.table(TABLE_PRESCRIPTIONS)
        .select("id,drug_name,dosage,route,frequency,status,prescribed_by,prescribed_at")
        .eq("encounter_id", encounter_id)
        .execute()
    )
    rx_ids = [r["id"] for r in (rxs.data or [])]
    mar_rows: list = []
    if rx_ids:
        mar_result = (
            db.table(TABLE_MEDICATION_ADMIN)
            .select("*")
            .in_("prescription_id", rx_ids)
            .order("admin_time", desc=True)
            .execute()
        )
        mar_rows = mar_result.data or []

    mar_by_rx: dict = {}
    for row in mar_rows:
        rx_id = row.get("prescription_id")
        mar_by_rx.setdefault(rx_id, []).append(row)

    mar_sheet = [
        {**rx, "administrations": mar_by_rx.get(rx["id"], [])}
        for rx in (rxs.data or [])
    ]
    return {"encounter_id": encounter_id, "mar": mar_sheet, "total_prescriptions": len(mar_sheet)}


@router.get("/administration-queue")
def administration_queue(
    encounter_id: Optional[int] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    """'First dose never given' worklist for nurses. This schema has no
    scheduled-dose/eMAR-timing concept, so this can only flag dispensed
    prescriptions with zero royan_medication_admin rows yet — a prescription
    already given its first dose but due for a later one will not reappear
    here even though clinically it should."""
    query = (
        db.table(TABLE_PRESCRIPTIONS)
        .select("id,encounter_id,patient_id,drug_name,dosage,route,frequency,status,dispensed_at")
        .in_("status", ["dispensed", "partially_dispensed"])
        .is_("external_source", None)
        .order("dispensed_at", desc=True)
        .limit(limit)
    )
    if encounter_id:
        query = query.eq("encounter_id", encounter_id)
    rxs = query.execute().data or []
    if not rxs:
        return {"queue": [], "count": 0}

    rx_ids = [r["id"] for r in rxs]
    administered_ids = {
        r["prescription_id"] for r in
        (db.table(TABLE_MEDICATION_ADMIN).select("prescription_id").in_("prescription_id", rx_ids).execute().data or [])
    }
    pending = [r for r in rxs if r["id"] not in administered_ids]

    if pending:
        try:
            pid_set = list({r["patient_id"] for r in pending if r.get("patient_id") is not None})
            pt_map = {p["id"]: p for p in (db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", pid_set).execute().data or [])}
            for r in pending:
                p = pt_map.get(r.get("patient_id"))
                if p:
                    fn = (p.get("first_name") or "").strip()
                    ln = (p.get("last_name") or "").strip()
                    r["patient_name"] = f"{fn} {ln}".strip() or None
                    r["patient_mrn"] = p.get("mrn")
        except Exception as exc:
            logger.warning("administration queue patient enrichment failed: %s", exc)

    return {"queue": pending, "count": len(pending)}


# ─── Patient Allergies ────────────────────────────────────────────────────────

class AllergyCreate(BaseModel):
    allergen: str = Field(..., min_length=1, max_length=200)
    severity: str = "moderate"   # mild | moderate | severe | unknown
    reaction: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.get("/allergies/{patient_id}")
def list_allergies(patient_id: int, user=Depends(verify_jwt)):
    """List documented allergies for a patient."""
    result = db.table(TABLE_ALLERGIES).select("*").eq("patient_id", patient_id).eq("status", "active").order("created_at", desc=True).execute()
    return {"allergies": result.data or [], "count": len(result.data or [])}


@router.post("/allergies/{patient_id}", status_code=201)
def add_allergy(patient_id: int, payload: AllergyCreate, user=Depends(verify_jwt)):
    """Record a new allergy for a patient."""
    data = {
        "patient_id": patient_id,
        "allergen": payload.allergen,
        "severity": payload.severity,
        "reaction": payload.reaction,
        "recorded_by": user.get("sub") or "system",
        "status": "active",
    }
    try:
        result = db.table(TABLE_ALLERGIES).insert(data).execute()
    except Exception as exc:
        logger.error("Allergy insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save allergy")
    allergy = (result.data or [data])[0]
    audit_event("allergy_recorded", {"allergen": payload.allergen}, actor_id=user.get("sub"), subject_type="allergy", subject_id=str(allergy.get("id") or ""))
    return {"ok": True, "allergy": allergy}


@router.delete("/allergies/record/{allergy_id}")
def remove_allergy(allergy_id: int, user=Depends(verify_jwt)):
    r = db.table(TABLE_ALLERGIES).select("id").eq("id", allergy_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Allergy record {allergy_id} not found")
    db.table(TABLE_ALLERGIES).update({"status": "resolved"}).eq("id", allergy_id).execute()
    audit_event("allergy_removed", {}, actor_id=user.get("sub"), subject_type="allergy", subject_id=str(allergy_id))
    return {"ok": True, "allergy_id": allergy_id}


# ─── Drug Inventory ───────────────────────────────────────────────────────────

class DrugInventoryCreate(BaseModel):
    drug_name: str = Field(..., min_length=1, max_length=200)
    drug_code: Optional[str] = None
    generic_name: Optional[str] = None
    formulation: Optional[str] = None        # tablet | capsule | syrup | injection | etc.
    strength: Optional[str] = None
    unit: str = "tablet"
    stock_quantity: float = Field(0.0, ge=0)
    reorder_level: float = Field(0.0, ge=0)
    unit_cost: float = Field(0.0, ge=0)
    supplier: Optional[str] = None
    location: Optional[str] = None
    expiry_date: Optional[str] = None
    batch_number: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class StockAdjustRequest(BaseModel):
    adjustment: float      # positive = stock in, negative = stock out
    reason: str = "manual_adjustment"
    notes: Optional[str] = None


def _tag_stock_status(item: dict) -> dict:
    """Derive an is_out_of_stock flag at read time (zero quantity or already
    expired) rather than storing it — the underlying numbers are the source
    of truth, this is just a UI signal to prompt a manual correction via
    POST /inventory/{id}/adjust."""
    qty = float(item.get("stock_quantity") or 0)
    expiry = item.get("expiry_date")
    is_expired = False
    if expiry:
        expiry_date = expiry if isinstance(expiry, dt.date) else dt.date.fromisoformat(str(expiry)[:10])
        is_expired = expiry_date < dt.date.today()
    return {**item, "is_out_of_stock": qty <= 0 or is_expired, "is_expired": is_expired}


@router.get("/inventory")
def list_inventory(
    drug_name: Optional[str] = Query(None),
    low_stock: bool = Query(False),
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """List drug inventory, optionally filtered by name or low-stock flag."""
    query = db.table(TABLE_DRUG_INVENTORY).select("*").order("drug_name").limit(limit)
    if drug_name:
        query = query.ilike("drug_name", f"%{drug_name.strip()}%")
    result = query.execute()
    items = [_tag_stock_status(i) for i in (result.data or [])]
    if low_stock:
        items = [i for i in items if float(i.get("stock_quantity") or 0) <= float(i.get("reorder_level") or 0)]
    return {"inventory": items, "count": len(items)}


@router.get("/inventory/expiring")
def list_expiring_inventory(
    within_days: int = Query(30, ge=1, le=365),
    user=Depends(verify_jwt),
):
    """Drugs expiring within N days (not yet expired)."""
    today = dt.date.today()
    cutoff = (today + dt.timedelta(days=within_days)).isoformat()
    result = (
        db.table(TABLE_DRUG_INVENTORY)
        .select("*")
        .gte("expiry_date", today.isoformat())
        .lte("expiry_date", cutoff)
        .order("expiry_date")
        .execute()
    )
    items = [_tag_stock_status(i) for i in (result.data or [])]
    return {"inventory": items, "count": len(items), "within_days": within_days}


# /inventory/expired lives in pharmacy_inventory.py, on the live batches (royan_inventory_batches). The old route
# here read royan_drug_inventory (0 rows) and, being registered first, shadowed it: the pharmacy's "Expired stock"
# list was always empty while 17 expired products sat on the shelf (found Oct 2026).


@router.post("/inventory", status_code=201)
def create_inventory_item(payload: DrugInventoryCreate, user=Depends(verify_jwt)):
    """Add a new drug to inventory."""
    data = payload.model_dump(exclude_none=True)
    data["created_by"] = user.get("sub") or "system"
    try:
        result = db.table(TABLE_DRUG_INVENTORY).insert(data).execute()
    except Exception as exc:
        logger.error("Inventory insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to add inventory item")
    item = (result.data or [data])[0]
    audit_event("drug_inventory_added", {"drug": payload.drug_name}, actor_id=user.get("sub"), subject_type="drug_inventory", subject_id=str(item.get("id") or ""))
    return {"ok": True, "item": item}


@router.patch("/inventory/{item_id}")
def update_inventory_item(item_id: int, payload: DrugInventoryCreate, user=Depends(verify_jwt)):
    r = db.table(TABLE_DRUG_INVENTORY).select("id").eq("id", item_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Inventory item {item_id} not found")
    updates = payload.model_dump(exclude_none=True)
    db.table(TABLE_DRUG_INVENTORY).update(updates).eq("id", item_id).execute()
    return {"ok": True, "item_id": item_id}


@router.post("/inventory/{item_id}/adjust")
def adjust_stock(item_id: int, payload: StockAdjustRequest, user=Depends(verify_jwt)):
    """Adjust stock quantity (positive = receipt, negative = issue/loss)."""
    r = db.table(TABLE_DRUG_INVENTORY).select("id,stock_quantity,drug_name").eq("id", item_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Inventory item {item_id} not found")
    item = r.data[0]
    current = float(item.get("stock_quantity") or 0)
    new_qty = max(0, current + payload.adjustment)
    db.table(TABLE_DRUG_INVENTORY).update({"stock_quantity": new_qty}).eq("id", item_id).execute()
    audit_event(
        "stock_adjusted",
        {"drug": item.get("drug_name"), "adjustment": payload.adjustment, "reason": payload.reason},
        actor_id=user.get("sub"),
        subject_type="drug_inventory",
        subject_id=str(item_id),
    )
    return {"ok": True, "item_id": item_id, "previous_qty": current, "new_qty": new_qty}


# ─── Sales on Return (SOR) ─────────────────────────────────────────────────────

class SalesReturn(BaseModel):
    quantity: float = Field(..., gt=0, le=100000)
    reason: str = Field(..., min_length=3, max_length=500)
    restock: bool = True                 # False: opened, damaged or expired - it cannot be sold again
    dispensing_id: Optional[int] = None  # one issue only; otherwise the latest first

    model_config = {"extra": "ignore"}


@router.post("/prescriptions/{prescription_id:int}/sales-return", dependencies=[Depends(require_role("pharmacist", "admin"))])
def record_sales_return(prescription_id: int, payload: SalesReturn, user=Depends(verify_jwt)):
    """The patient brings a drug back (client, 22 Dec 2026): stock, bill and books follow. See services/prescription_changes."""
    rx = _get_prescription(prescription_id)
    out = prescription_changes.sales_return(rx, payload.quantity, payload.reason.strip(), user, payload.restock, payload.dispensing_id)
    if rx.get("encounter_id"):
        _advance_after_pharmacy(rx["encounter_id"])
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return out


class SalesReturnCreate(BaseModel):
    dispensing_id: int
    quantity_returned: float = Field(..., gt=0)
    reason: Optional[str] = None
    restock: bool = False

    model_config = {"extra": "ignore"}


@router.post("/returns", status_code=201, dependencies=[Depends(require_role("pharmacist", "admin"))])
def create_sales_return(payload: SalesReturnCreate, user=Depends(verify_jwt)):
    """Older form of the sales return, one issue at a time: now does the same as record_sales_return."""
    dispensing = db.table(TABLE_DISPENSING).select("id,prescription_id").eq("id", payload.dispensing_id).execute()
    if not dispensing.data:
        raise HTTPException(status_code=404, detail=f"Dispensing record {payload.dispensing_id} not found")
    disp = dispensing.data[0]
    rx = _get_prescription(int(disp["prescription_id"]))
    out = prescription_changes.sales_return(rx, payload.quantity_returned, (payload.reason or "").strip() or "Brought back to the pharmacy",
                                            user, payload.restock, int(payload.dispensing_id))
    invalidate_cache_tags("pharmacy", "billing", "hospital", "queue")
    return {**out, "return": {"dispensing_id": payload.dispensing_id, "quantity_returned": payload.quantity_returned}}


@router.get("/returns")
def list_sales_returns(
    patient_id: Optional[int] = Query(None),
    dispensing_id: Optional[int] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_SALES_RETURNS).select("*").order("processed_at", desc=True).limit(limit)
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if dispensing_id:
        query = query.eq("dispensing_id", dispensing_id)
    result = query.execute()
    return {"returns": result.data or [], "count": len(result.data or [])}


# ─── Pharmacy > Sales returns (client, 28 Dec 2026): the register, what can still come back, the second check ──

@router.get("/sales-returns", dependencies=[Depends(require_role("pharmacist", "admin", "management", "ops", "store", "finance", "auditor"))])
def sales_returns_register(date_from: Optional[str] = Query(None, alias="from"), date_to: Optional[str] = Query(None, alias="to"),
                           q: Optional[str] = Query(None, max_length=100), status: str = Query("all", pattern="^(all|awaiting|checked)$"),
                           user=Depends(verify_jwt)):
    from src.services import sales_returns
    try:
        return sales_returns.register(date_from, date_to, q, status, user.get("sub"))
    except ValueError:
        raise HTTPException(status_code=422, detail="Dates are YYYY-MM-DD")


@router.get("/sales-returns/returnable", dependencies=[Depends(require_role("pharmacist", "admin"))])
def sales_returns_returnable(q: str = Query("", max_length=100), user=Depends(verify_jwt)):
    from src.services import sales_returns
    return sales_returns.returnable(q)


class SalesReturnCheck(BaseModel):
    note: Optional[str] = Field(None, max_length=500)


@router.post("/sales-returns/{return_id:int}/confirm", dependencies=[Depends(require_role("pharmacist!", "admin"))])
def sales_return_confirm(return_id: int, payload: SalesReturnCheck, user=Depends(verify_jwt)):
    from src.services import sales_returns
    out = sales_returns.confirm(return_id, user, payload.note)
    invalidate_cache_tags("pharmacy")
    return out


# ─── Drug-Collection Signature Capture ─────────────────────────────────────────
# Confirms a patient actually collected their prescribed drugs. Assumes the
# signature-pad tablet's own companion app handles the hardware/SDK and just
# POSTs the resulting image here — same file-storage pattern as lab.py's
# report-upload endpoint.

from src.signatures import ALLOWED_SIGNATURE_TYPES, MAX_SIGNATURE_BYTES, load_signature, save_signature


@router.post("/dispensing/{dispensing_id}/signature")
def upload_dispensing_signature(
    dispensing_id: int,
    file: UploadFile = File(...),
    user=Depends(verify_jwt),
):
    """Attach a captured signature image to a dispensing record. For an HMO visit the same signature goes on the
    visit's claims form, unless the patient has already signed one at the HMO desk, or somebody else (a nurse, for the
    ward) collected the drugs: that is not the patient's signature."""
    dispensing = db.table(TABLE_DISPENSING).select("id,prescription_id,collected_by").eq("id", dispensing_id).execute()
    if not dispensing.data:
        raise HTTPException(status_code=404, detail=f"Dispensing record {dispensing_id} not found")

    if file.content_type not in ALLOWED_SIGNATURE_TYPES:
        raise HTTPException(status_code=422, detail=f"File type '{file.content_type}' not allowed. Use PNG/JPEG/WEBP.")

    contents = file.file.read()
    if len(contents) > MAX_SIGNATURE_BYTES:
        raise HTTPException(status_code=413, detail="File too large (max 5 MB)")

    signature_url = save_signature(contents, str(dispensing_id), file.filename, file.content_type)
    db.table(TABLE_DISPENSING).update({"signature_url": signature_url}).eq("id", dispensing_id).execute()

    rx_id = dispensing.data[0].get("prescription_id")
    if rx_id and not (dispensing.data[0].get("collected_by") or "").strip():
        rx = db.table(TABLE_PRESCRIPTIONS).select("encounter_id").eq("id", rx_id).limit(1).execute().data
        enc_id = (rx or [{}])[0].get("encounter_id")
        if enc_id:
            enc = db.table("royan_encounters").select("claim_signature_url").eq("id", enc_id).limit(1).execute().data
            if enc and not enc[0].get("claim_signature_url"):
                from datetime import datetime as _dt, timezone as _tz
                db.table("royan_encounters").update({
                    "claim_signature_url": signature_url, "claim_signed_at": _dt.now(_tz.utc).isoformat(),
                    "claim_signed_by": user.get("email") or user.get("sub"),
                }).eq("id", enc_id).execute()
                from src.services.hmo_signed import settle
                settle(int(enc_id))

    audit_event(
        "dispensing_signature_captured",
        {"dispensing_id": dispensing_id},
        actor_id=user.get("sub"),
        subject_type="dispensing",
        subject_id=str(dispensing_id),
    )
    return {"ok": True, "signature_url": signature_url}


@router.get("/signatures/{filename}")
def serve_signature(filename: str, user=Depends(verify_jwt)):
    """Serve a stored signature image to authenticated users."""
    got = load_signature(filename)
    if not got:
        raise HTTPException(status_code=404, detail="Signature file not found")
    from fastapi.responses import Response
    return Response(content=got[0], media_type=got[1])

# Ward Replenishment Requests moved to pharmacy_inventory.py — conceptually
# inventory, not dispensing, and now on real formulary_id/ward/urgency/unit
# columns instead of the old sku/notes-folding workaround.


# ── Front-desk approval ──────────────────────────────────────────────────────
#
# Some drugs need a payment/authorisation decision before they leave the shelf.
# Pharmacy raises the request; front desk clears it. Kept on its own axis from
# `status` so "partially dispensed AND awaiting approval" stays representable.

class ApprovalRequest(BaseModel):
    reason: Optional[str] = None


class ApprovalDecision(BaseModel):
    approved: bool
    note: Optional[str] = None


@router.post("/prescriptions/{prescription_id}/request-approval")
def request_frontdesk_approval(
    prescription_id: int, payload: ApprovalRequest, user=Depends(verify_jwt)
):
    """Pharmacy pushes a prescription to the front desk for authorisation."""
    rx = _get_prescription(prescription_id)
    if (rx.get("approval_status") or "not_required") == "approved":
        return {"ok": True, "approval_status": "approved", "note": "Already approved"}

    db.table(TABLE_PRESCRIPTIONS).update({
        "approval_status": "pending",
        "approval_requested_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "approval_requested_by": user.get("sub"),
        "approval_note": payload.reason,
    }).eq("id", prescription_id).execute()

    audit_event(
        "prescription_approval_requested",
        {"drug": rx.get("drug_name"), "reason": payload.reason},
        actor_id=user.get("sub"), subject_type="prescription", subject_id=str(prescription_id),
    )
    invalidate_cache_tags("pharmacy", "queue")
    return {"ok": True, "approval_status": "pending"}


@router.get("/prescriptions/pending-approval")
def list_pending_approvals(user=Depends(verify_jwt)):
    """The front-desk worklist: everything waiting on a decision."""
    try:
        rows = (
            db.table(TABLE_PRESCRIPTIONS)
            .select("id,patient_id,encounter_id,drug_name,dosage,frequency,quantity,unit,"
                    "prescribed_by,prescribed_at,approval_status,approval_requested_at,approval_note")
            .eq("approval_status", "pending")
            .order("approval_requested_at", desc=False)
            .limit(100).execute().data or []
        )
    except Exception:
        return {"prescriptions": [], "count": 0}

    patient_ids = list({r["patient_id"] for r in rows if r.get("patient_id")})
    names: dict = {}
    if patient_ids:
        try:
            pts = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", patient_ids).execute()
            names = {
                x["id"]: {"mrn": x.get("mrn"),
                          "name": f"{x.get('first_name','')} {x.get('last_name','')}".strip()}
                for x in pts.data or []
            }
        except Exception:
            names = {}
    for r in rows:
        info = names.get(r.get("patient_id")) or {}
        r["patient_name"] = info.get("name")
        r["patient_mrn"] = info.get("mrn")
    return {"prescriptions": rows, "count": len(rows)}


@router.post("/prescriptions/{prescription_id}/approval-decision")
def decide_frontdesk_approval(
    prescription_id: int, payload: ApprovalDecision, user=Depends(verify_jwt)
):
    """Front desk approves or rejects. A rejection carries its reason forward so
    the pharmacist can tell the patient something useful."""
    rx = _get_prescription(prescription_id)
    if (rx.get("approval_status") or "not_required") != "pending":
        raise HTTPException(
            status_code=409,
            detail=f"This prescription is not awaiting approval (it is '{rx.get('approval_status')}').",
        )

    decision = "approved" if payload.approved else "rejected"
    db.table(TABLE_PRESCRIPTIONS).update({
        "approval_status": decision,
        "approval_decided_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "approval_decided_by": user.get("sub"),
        "approval_note": payload.note,
    }).eq("id", prescription_id).execute()

    audit_event(
        f"prescription_approval_{decision}",
        {"drug": rx.get("drug_name"), "note": payload.note},
        actor_id=user.get("sub"), subject_type="prescription", subject_id=str(prescription_id),
    )
    invalidate_cache_tags("pharmacy", "queue")
    return {"ok": True, "approval_status": decision}


# -- Discounts ----------------------------------------------------------------
#
# "they also need to add patients discount for internal staff... we're going to
# have a column for discounts, just like we did in billing."
#
# Same two-step shape as the billing discount (migration 205): a pharmacist
# REQUESTS, an admin DECIDES. Nothing is deducted in between. A pharmacist
# approving their own staff discount would defeat the point of routing it
# through approval at all.

class DispensingDiscountRequest(BaseModel):
    amount: float = Field(..., gt=0)
    discount_type: str = Field("staff", max_length=40)
    reason: Optional[str] = Field(None, max_length=500)

    model_config = {"extra": "ignore"}


class DispensingDiscountDecision(BaseModel):
    approve: bool
    note: Optional[str] = Field(None, max_length=500)

    model_config = {"extra": "ignore"}


@router.post("/dispensing/{dispensing_id}/request-discount")
def request_dispensing_discount(
    dispensing_id: int,
    payload: DispensingDiscountRequest,
    user=Depends(verify_jwt),
):
    """Ask an admin to approve a discount on a dispensed item."""
    found = (
        db.table(TABLE_DISPENSING)
        .select("id,drug_name,total_cost,discount_status")
        .eq("id", dispensing_id).limit(1).execute().data
    )
    if not found:
        raise HTTPException(status_code=404, detail=f"Dispensing record {dispensing_id} not found")
    row = found[0]

    if row.get("discount_status") == "approved":
        raise HTTPException(
            status_code=409,
            detail="A discount has already been approved on this item.",
        )

    total = float(row.get("total_cost") or 0)
    if total <= 0:
        raise HTTPException(
            status_code=422,
            detail="This item has no charge, so there is nothing to discount.",
        )
    if payload.amount > total:
        # Caught here as well as by the CHECK constraint, so the pharmacist gets
        # a sentence rather than a database error.
        raise HTTPException(
            status_code=422,
            detail=f"Discount of {payload.amount:,.2f} exceeds the {total:,.2f} charged.",
        )

    try:
        db.table(TABLE_DISPENSING).update({
            "discount": payload.amount,
            "discount_type": payload.discount_type,
            "discount_reason": (payload.reason or "").strip() or None,
            "discount_status": "pending",
            "discount_requested_by": user.get("sub"),
            "discount_requested_at": "now()",
            "discount_decided_by": None,
            "discount_decided_at": None,
            "discount_decision_note": None,
        }).eq("id", dispensing_id).execute()
    except Exception as exc:
        logger.error("Discount request failed: %s: %s", type(exc).__name__, exc)
        raise HTTPException(status_code=500, detail="Could not record the request")

    audit_event(
        "pharmacy_discount_requested",
        {"dispensing_id": dispensing_id, "drug": row.get("drug_name"),
         "amount": payload.amount, "type": payload.discount_type},
        actor_id=user.get("sub"), subject_type="dispensing", subject_id=str(dispensing_id),
    )
    return {"ok": True, "dispensing_id": dispensing_id, "status": "pending",
            "amount": payload.amount, "charged": total}


@router.post("/dispensing/{dispensing_id}/discount-decision",
             dependencies=[Depends(require_role("admin", "management"))])
def decide_dispensing_discount(
    dispensing_id: int,
    payload: DispensingDiscountDecision,
    user=Depends(verify_jwt),
):
    """Approve or reject a requested discount. Admin only."""
    found = (
        db.table(TABLE_DISPENSING)
        .select("id,drug_name,discount,discount_status,discount_requested_by")
        .eq("id", dispensing_id).limit(1).execute().data
    )
    if not found:
        raise HTTPException(status_code=404, detail=f"Dispensing record {dispensing_id} not found")
    row = found[0]
    if row.get("discount_status") != "pending":
        raise HTTPException(
            status_code=409,
            detail=f"That discount is '{row.get('discount_status')}', not awaiting a decision.",
        )

    updates = {
        "discount_status": "approved" if payload.approve else "rejected",
        "discount_decided_by": user.get("sub"),
        "discount_decided_at": "now()",
        "discount_decision_note": (payload.note or "").strip() or None,
    }
    # A rejected discount returns to zero rather than lingering as an amount
    # that was never granted -- otherwise a later reader sees a discount that
    # was refused and assumes it applied.
    if not payload.approve:
        updates["discount"] = 0

    try:
        db.table(TABLE_DISPENSING).update(updates).eq("id", dispensing_id).execute()
    except Exception as exc:
        logger.error("Discount decision failed: %s: %s", type(exc).__name__, exc)
        raise HTTPException(status_code=500, detail="Could not record the decision")

    audit_event(
        "pharmacy_discount_" + ("approved" if payload.approve else "rejected"),
        {"dispensing_id": dispensing_id, "drug": row.get("drug_name"),
         "amount": row.get("discount"), "requested_by": row.get("discount_requested_by")},
        actor_id=user.get("sub"), subject_type="dispensing", subject_id=str(dispensing_id),
    )
    invalidate_cache_tags("pharmacy", "billing", "hospital")
    return {"ok": True, "dispensing_id": dispensing_id, "status": updates["discount_status"]}


@router.get("/dispensing/pending-discounts",
            dependencies=[Depends(require_role("admin", "management"))])
def list_pending_dispensing_discounts(
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """Discounts awaiting an admin decision, for the approval queue."""
    try:
        rows = (
            db.table(TABLE_DISPENSING)
            .select("id,patient_id,drug_name,quantity_dispensed,total_cost,discount,"
                    "discount_type,discount_reason,discount_requested_by,discount_requested_at")
            .eq("discount_status", "pending")
            .order("discount_requested_at", desc=False)
            .limit(limit).execute().data or []
        )
    except Exception as exc:
        logger.warning("Pending discount listing failed: %s: %s", type(exc).__name__, exc)
        return {"discounts": [], "count": 0, "total_value": 0}

    attach_staff_names(rows, {"discount_requested_by": "requested_by_name"})
    return {
        "discounts": rows,
        "count": len(rows),
        "total_value": round(sum(float(r.get("discount") or 0) for r in rows), 2),
    }


@router.get("/patients/{patient_id}/medication-history")
def patient_medication_history(
    patient_id: int,
    limit: int = Query(200, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """Everything this patient has been prescribed and everything actually given.

    "pharmacy can view the complete dosage regimen. So for a particular patient,
    you can see the entire history just by clicking on that patient."

    PRESCRIBED AND DISPENSED ARE REPORTED SEPARATELY, ON PURPOSE
    -----------------------------------------------------------
    They are not the same fact and the gap between them is clinically
    interesting: a drug prescribed but never collected is a patient who did not
    take it. Merging the two into one "medication" list would hide exactly that.
    Each prescription therefore carries how much of it was dispensed, and
    anything never collected is counted.

    Includes migrated history: 258,621 prescriptions and 618,452 dispensing
    records came from Hope, so most patients' regimens predate go-live entirely.
    """
    try:
        rx = (
            db.table(TABLE_PRESCRIPTIONS)
            .select("id,drug_name,dosage,frequency,route,duration,quantity,status,"
                    "prescribed_at,prescribed_by,encounter_id,special_instructions,"
                    "external_source")
            .eq("patient_id", patient_id)
            .order("prescribed_at", desc=True)
            .limit(limit).execute().data or []
        )
    except Exception as exc:
        logger.warning("Prescription history failed for %s: %s: %s", patient_id, type(exc).__name__, exc)
        rx = []

    try:
        disp = (
            db.table(TABLE_DISPENSING)
            .select("id,prescription_id,drug_name,quantity_dispensed,unit,batch_number,"
                    "dispensed_at,dispensed_by,total_cost,discount,discount_status,"
                    "external_source")
            .eq("patient_id", patient_id).gt("quantity_dispensed", 0)
            .order("dispensed_at", desc=True)
            .limit(limit).execute().data or []
        )
    except Exception as exc:
        logger.warning("Dispensing history failed for %s: %s: %s", patient_id, type(exc).__name__, exc)
        disp = []

    # Attach what was actually collected against each prescription.
    by_rx = {}
    for d in disp:
        by_rx.setdefault(d.get("prescription_id"), []).append(d)

    never_collected = 0
    for r in rx:
        events = by_rx.get(r["id"], [])
        r["dispensed_count"] = len(events)
        r["quantity_dispensed"] = sum(float(e.get("quantity_dispensed") or 0) for e in events)
        r["last_dispensed_at"] = events[0].get("dispensed_at") if events else None
        # A prescription with no dispensing is a drug the patient did not
        # receive -- flagged rather than left for the reader to notice.
        r["collected"] = bool(events)
        if not events and r.get("status") not in ("cancelled",):
            never_collected += 1

    attach_staff_names(rx, {"prescribed_by": "prescribed_by_name"})
    attach_staff_names(disp, {"dispensed_by": "dispensed_by_name"})

    # A regimen view wants the DRUG, and the drug only exists cleanly on the
    # dispensing side.
    #
    # royan_prescriptions.drug_name concatenates a whole prescription into one
    # string -- 62.8% of rows contain commas, and 20.5% are truncated with
    # "+ 2 more", so the drugs beyond the cut are simply not in that column.
    # Grouping on it would report combinations as if they were drugs and would
    # silently lose a fifth of everything prescribed.
    #
    # royan_dispensing carries one drug per row across all 618,452 records, and
    # is what the patient actually received rather than what was written down.
    regimen = {}
    for d in disp:
        key = (d.get("drug_name") or "").strip().upper()
        if not key:
            continue
        entry = regimen.setdefault(key, {
            "drug_name": d.get("drug_name"), "times_dispensed": 0,
            "total_quantity": 0.0, "first_dispensed": None, "last_dispensed": None,
        })
        entry["times_dispensed"] += 1
        entry["total_quantity"] += float(d.get("quantity_dispensed") or 0)
        ts = d.get("dispensed_at")
        if ts:
            if not entry["last_dispensed"] or str(ts) > str(entry["last_dispensed"]):
                entry["last_dispensed"] = ts
            if not entry["first_dispensed"] or str(ts) < str(entry["first_dispensed"]):
                entry["first_dispensed"] = ts

    regimen_list = list(regimen.values())
    regimen_list.sort(key=lambda x: str(x.get("last_dispensed") or ""), reverse=True)

    return {
        "prescriptions": rx,
        "dispensing": disp,
        "regimen": regimen_list,
        "counts": {
            "prescriptions": len(rx),
            "dispensing": len(disp),
            "distinct_drugs": len(regimen_list),
            "prescriptions_truncated": sum(
                1 for r in rx if "more" in (r.get("drug_name") or "") and "+" in (r.get("drug_name") or "")
            ),
            "never_collected": never_collected,
            "migrated": sum(1 for r in rx if r.get("external_source")),
        },
    }
