"""A patient on the queue goes on to another clinic in the same visit (client, 18 Dec 2026).

"A patient sees the GP and was referred to see the physician, the physician is here, and the patient is still on the
queue and cannot enter a new encounter." The visit, its number and its bill stay; the patient waits again, now for the
other clinic, whose consultation goes on the same bill (once per clinic per visit). What the first doctor ordered is
billed as it is when a consultation ends, and stays with the laboratory and the pharmacy.

Physicians write on paper. Their patients are listed for the pharmacy (paper_clinic), which enters the prescription.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Dict, Optional

from fastapi import HTTPException

from src.fin.db import ex, plain, q, q1, tx
from src.services import stage_billing

log = logging.getLogger(__name__)
GP = "General Practice"
SERVICE_ONLY = ("lab", "scan", "investigation", "pharmacy")


def _visit(conn, encounter_id: int) -> Dict[str, Any]:
    enc = q1(conn, "SELECT * FROM royan_encounters WHERE id = %s", (encounter_id,))
    if not enc or enc.get("external_source"):
        raise HTTPException(404, "Visit not found")
    if enc["status"] == "discharged":
        raise HTTPException(409, "This visit has ended. Register the patient at the front desk for the other clinic.")
    if enc.get("bed_id") or (enc.get("encounter_type") or "outpatient") == "inpatient":
        raise HTTPException(409, "The patient is on admission. Add the specialist's visit from the bed panel instead.")
    return enc


def clinic_of(enc: Dict[str, Any]) -> str:
    return enc.get("clinic_specialty") or ("Antenatal" if enc.get("visit_purpose") == "antenatal" else GP)


def quote(conn, enc: Dict[str, Any], specialty: str, doctor_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """The consultation to add for that clinic at this patient's price; None when this visit already has it."""
    t = q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE is_active AND specialty = %s", (specialty,))
    if not t:
        raise HTTPException(422, f"'{specialty}' is not one of the clinics")
    if q1(conn, """SELECT 1 AS x FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                   WHERE b.encounter_id = %s AND b.status <> 'void' AND i.service_id = ANY(%s)""",
          (enc["id"], [s for s in (t.get("initial_service_id"), t.get("follow_up_service_id")) if s])):
        return None
    c = stage_billing.consultation_quote(conn, {**enc, "doctor_id": doctor_id}, specialty)
    first = not q1(conn, "SELECT 1 AS x FROM royan_bill_items WHERE source = 'consultation' AND source_id = %s", (str(enc["id"]),))
    slug = re.sub(r"[^a-z]+", "-", specialty.lower()).strip("-")
    item = {"service_id": c["service_id"], "service_code": c["service_code"], "description": c["description"], "category": "consultation",
            "quantity": 1, "unit_price": c["unit_price"], "source": "consultation",
            "source_id": str(enc["id"]) if first and not enc.get("clinic_sent_at") else f"{enc['id']}:to:{slug}"}
    return stage_billing._at_visit_prices(conn, enc, [item])[0]


def preview(encounter_id: int, specialty: str, doctor_id: Optional[str]) -> Dict[str, Any]:
    with tx() as conn:
        enc = _visit(conn, encounter_id)
        item = quote(conn, enc, specialty, doctor_id)
    return {"fee": float(item["unit_price"] or 0) if item else 0.0, "description": item["description"] if item else None, "already": item is None,
            "payer": enc.get("payer_type")}


def send(encounter_id: int, specialty: str, user: Dict[str, Any], who: str, *, doctor_id: Optional[str] = None,
         reason: Optional[str] = None, charge: bool = True) -> Dict[str, Any]:
    from src.routers.billing_hospital import create_coverage_bill
    with tx() as conn:
        enc = _visit(conn, encounter_id)
        came_from = clinic_of(enc)
        doc = q1(conn, "SELECT full_name FROM royan_staff WHERE id = %s AND role = 'doctor'", (doctor_id,)) if doctor_id else None
        if doctor_id and not doc:
            raise HTTPException(422, "Choose a doctor from the list")
        if came_from == specialty and (not doctor_id or str(enc.get("doctor_id") or "") == str(doctor_id)):
            raise HTTPException(409, f"The patient is already with {specialty}")
        item = quote(conn, enc, specialty, doctor_id) if charge else None
        seen_by = enc.get("consulting_doctor") if enc.get("consultation_at") else None
        room = q1(conn, "SELECT room FROM royan_room_assignments WHERE doctor_id = %s AND assigned_on = CURRENT_DATE LIMIT 1", (doctor_id,)) if doctor_id else None
        vitals = q1(conn, "SELECT 1 AS x FROM royan_vitals WHERE encounter_id = %s LIMIT 1", (encounter_id,))
        purpose = enc.get("visit_purpose") or "consultation"
        if specialty == GP or purpose in SERVICE_ONLY:
            purpose = "consultation" if specialty == GP else "specialist"
        # Vitals are not taken twice: with them on the visit the patient waits for the doctor at once.
        ex(conn, """UPDATE royan_encounters SET clinic_specialty = %s, visit_purpose = %s, status = %s, department = 'OPD', doctor_id = %s, consulting_doctor = %s,
                           consulting_room = %s, called_at = NULL, paused_at = NULL, paused_reason = NULL, results_plan = NULL, clinic_sent_at = now(),
                           clinic_sent_from = %s, clinic_sent_by = %s, clinic_sent_reason = %s, updated_at = now() WHERE id = %s""",
           (None if specialty == GP else specialty, purpose, "nurse_assessment" if vitals else "triaged", doctor_id, (doc or {}).get("full_name"),
            (room or {}).get("room"), f"{came_from} ({seen_by})" if seen_by else came_from, who, (reason or "").strip() or None, encounter_id))
        ex(conn, """INSERT INTO royan_referrals (encounter_id, patient_id, referral_type, referred_to_dept, referred_to_doctor, reason, referred_by)
                    VALUES (%s, %s, 'internal', %s, %s, %s, %s)""",
           (encounter_id, enc["patient_id"], specialty, (doc or {}).get("full_name"), (reason or "").strip() or f"Sent on from {came_from}", who))
    bill, problem = None, None
    try:
        stage_billing.bill_orders(encounter_id, user)               # what the first doctor ordered, as when a consultation ends
        if item:
            # a clinic another company runs bills its consultation itself: urology's on a URB- bill (29 Dec 2026; it went on
            # the hospital's bill, so the Urology cashier never saw it)
            with tx() as conn:
                groups = stage_billing.split_companies(conn, [item])
            for entity, items in groups.items():
                if items:
                    made = create_coverage_bill(encounter_id, int(enc["patient_id"]), items, user, entity=entity, stage="registration",
                                                notes=f"Sent to {specialty} from {came_from}")
                    bill = bill or made
    except Exception as exc:      # the patient is on the other queue all the same; the cashier can bill it
        log.exception("billing after sending visit %s to %s", encounter_id, specialty)
        problem = str(getattr(exc, "detail", "") or "The consultation could not be billed. The cashier can add it.")
    return {"ok": True, "encounter_id": encounter_id, "queue_number": enc.get("queue_number"), "from": came_from, "to": specialty,
            "doctor": (doc or {}).get("full_name"), "bill": (bill or {}).get("bill"), "bill_problem": problem}


def paper_clinic() -> list:
    """Today's patients of the specialist clinics, for the pharmacy: is the doctor's sheet on the record, is the prescription in."""
    from src.services.hospital_ops import QUEUE_START_SQL
    with tx() as conn:
        rows = q(conn, f"""
            SELECT e.id AS encounter_id, e.patient_id, e.queue_number, e.status, e.clinic_specialty, e.consulting_doctor, e.clinic_sent_from,
                   COALESCE(e.clinic_sent_at, e.created_at) AS since, concat_ws(' ', p.first_name, p.middle_name, p.last_name) AS patient_name, p.mrn,
                   (SELECT COUNT(*) FROM royan_prescriptions r WHERE r.encounter_id = e.id AND r.paper_prescriber IS NOT NULL AND r.status <> 'cancelled') AS paper_drugs,
                   (SELECT COUNT(*) FROM royan_prescriptions r WHERE r.encounter_id = e.id AND r.status = 'pending') AS to_give,
                   (SELECT array_agg(d.id ORDER BY d.id) FROM royan_patient_documents d WHERE d.encounter_id = e.id AND d.kind = 'physician_note'
                       AND d.removed_at IS NULL AND d.file_path IS NOT NULL) AS sheets
              FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
             WHERE e.external_source IS NULL AND e.clinic_specialty IS NOT NULL AND e.clinic_specialty <> 'Antenatal' AND e.status <> 'discharged'
               AND e.bed_id IS NULL AND GREATEST(e.created_at, e.clinic_sent_at) >= {QUEUE_START_SQL}
             ORDER BY since""")
    return [plain(r) for r in rows]
