"""Admitted means in a bed (client, 2 Jan 2027).

Two outpatients showed Admitted at the pharmacy: their visits had been opened as Inpatient (the care setting on the desk,
the queue or the patient's record) and never given a bed. Roy treats a visit that is not outpatient as on a ward bill, so
their orders were held off the cashier's bills and the pharmacy could give drugs nobody had paid for.

The safeguards: whoever opens a visit as Inpatient, Emergency, Maternity or Surgical is told what that does, and the ward is told;
a visit marked so with no bed, no admission request waiting and no open emergency is listed on Wards & Beds (and marked
at the pharmacy) with one press to put it back to outpatient (queue_admissions.back_to_outpatient).

Antenatal visits showed as inpatients (client, 2 Jan 2027): since 8 Dec the front desk set the care setting from the visit
type, Antenatal to Maternity and Procedure to Surgical, and everything that treated a visit that is not outpatient as on a
ward then did so: each drug became a ward prescription given shift by shift, the claims form was never offered for signing,
and the orders were held off the cashier. Now only a bed, or a visit opened as Inpatient (waiting for a bed) or Emergency,
puts a patient on a ward bill (on_ward). Maternity and Surgical say what kind of visit it is; with no bed it is an outpatient's.
The visits already opened so are put back once at start (repair).
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List

from src.fin.db import q, q1

log = logging.getLogger(__name__)

LABELS = {"inpatient": "Inpatient", "emergency": "Emergency", "maternity": "Maternity", "surgical": "Surgical"}

# The care settings that put a visit on a running (ward) bill before it has a bed. Keep in step with
# migrations/398_ward_care_means_bed.sql (the trigger that makes a new drug a ward prescription).
WARD_KINDS = ("inpatient", "emergency")


def on_ward(encounter_type: Any, bed_id: Any = None) -> bool:
    """Billed as admitted: in a bed, or opened as Inpatient (waiting for a bed) or Emergency. A Maternity or Surgical visit
    with no bed is an outpatient's: an antenatal clinic visit pays at the cashier or is claimed like any other."""
    return bool(bed_id) or (encounter_type or "outpatient") in WARD_KINDS

# A visit treated as admitted that is not: not outpatient, no bed now, no open emergency, and no admission request
# waiting (or one waiting more than a day, which nobody is acting on).
_NOT_ADMITTED = """
    SELECT e.id AS encounter_id, e.patient_id, e.encounter_type, e.department, e.queue_number, e.created_at, e.status, e.registered_by,
           p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name,
           (SELECT r.created_at FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending' ORDER BY r.id DESC LIMIT 1) AS bed_asked_at
    FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
    WHERE e.external_source IS NULL AND e.encounter_type IN ('inpatient', 'emergency')
      AND e.status NOT IN ('discharged', 'cancelled') AND e.created_at > now() - interval '30 days'
      AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM royan_emergencies m WHERE m.encounter_id = e.id AND m.closed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending'
                                                              AND r.created_at > now() - interval '24 hours')
    ORDER BY e.created_at"""


def not_admitted(conn) -> List[Dict[str, Any]]:
    """Visits treated as admitted with no bed: on Wards & Beds until each is given a bed or put back to outpatient."""
    rows = q(conn, _NOT_ADMITTED)
    for r in rows:
        r["label"] = LABELS.get(r["encounter_type"], str(r["encounter_type"]).replace("_", " ").capitalize())
    return rows


def opened_not_outpatient(conn, encounter: Dict[str, Any], user: Dict[str, Any]) -> None:
    """A visit opened as Inpatient, Emergency, Maternity or Surgical: written down, the person is told what it does, and the nurses
    and the matron are told (an inpatient's admission request already reaches their board)."""
    from src.db import audit_event
    from src.services.staff_workspace import notify
    kind = encounter.get("encounter_type") or "outpatient"
    if kind not in WARD_KINDS or not encounter.get("id"):     # Maternity or Surgical with no bed is billed as outpatient
        return
    p = q1(conn, "SELECT mrn, concat_ws(' ', first_name, last_name) AS name FROM royan_patients WHERE id = %s", (encounter.get("patient_id"),)) or {}
    who = f"{p.get('name') or 'patient'} ({p.get('mrn') or ''})"
    label = LABELS.get(kind, kind)
    audit_event("visit_opened_not_outpatient", {"encounter_type": kind, "patient": who}, actor_id=user.get("sub"),
                subject_type="encounter", subject_id=str(encounter["id"]))
    try:
        notify(conn, [user.get("sub")], "system", "action", f"Opened as {label}: {who}",
               f"Until a nurse gives a bed, Roy treats this visit as admitted: orders go on a ward bill, not to the cashier, and the "
               f"pharmacy sees Waiting for a bed. If the patient is not staying, put it back: Wards & Beds, Marked {label.lower()}, no bed, Make outpatient.",
               link_type="url", link_id="/hospital/wards")
        if kind != "inpatient":
            ward = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]", (["matron", "nurse"],))]
            notify(conn, ward, "system", "info", f"{label} visit with no bed: {who}",
                   "Opened with no bed. Give a bed from Wards & Beds, or Make outpatient if the patient is not staying.",
                   link_type="url", link_id="/hospital/wards", actor=str(user.get("sub") or "") or None)
    except Exception:
        log.exception("Telling who opened visit %s as %s failed", encounter.get("id"), kind)


def unopen_prescriptions(conn, encounter_id: Any) -> int:
    """A visit that is not on a ward: its drugs made ward prescriptions (given shift by shift, signed for at discharge) that
    nothing has been given of, and that are on no bill, become ordinary prescriptions again."""
    rows = q(conn, """UPDATE royan_prescriptions p SET is_open = false
                       WHERE p.encounter_id = %s AND p.is_open AND p.status = 'pending' AND p.external_source IS NULL
                         AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = p.encounter_id)
                         AND NOT EXISTS (SELECT 1 FROM royan_dispensing d WHERE d.prescription_id = p.id)
                         AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                         WHERE i.source = 'prescription' AND i.source_id = p.id::text AND b.status <> 'void')
                       RETURNING p.id""", (encounter_id,))
    return len(rows)


REPAIR_KEY = "care_setting_repair_2027_01_02"
SYSTEM = {"sub": "system", "email": "system (care setting repair)", "roles": ["admin"]}


def repair() -> List[Dict[str, Any]]:
    """Once: open visits opened as Maternity or Surgical with no bed and no admission request (the front desk's Antenatal and
    Procedure visits since 8 Dec 2026) become outpatient, their drugs ordinary prescriptions, and what was held off the
    cashier is billed. Each is written to the audit log."""
    from src.db import audit_event
    from src.fin.db import tx
    with tx() as conn:
        if q1(conn, "SELECT 1 FROM royan_billing_settings WHERE key = %s", (REPAIR_KEY,)):
            return []
        todo = q(conn, """SELECT e.id, e.encounter_type FROM royan_encounters e
                          WHERE e.external_source IS NULL AND e.encounter_type IN ('maternity', 'surgical')
                            AND COALESCE(e.status, '') NOT IN ('discharged', 'completed', 'cancelled') AND e.bed_id IS NULL
                            AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id)
                            AND NOT EXISTS (SELECT 1 FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending')
                          ORDER BY e.id""")
    done = []
    for v in todo:
        try:
            with tx() as conn:
                q(conn, "UPDATE royan_encounters SET encounter_type = 'outpatient', updated_at = now() WHERE id = %s RETURNING id", (v["id"],))
                unopened = unopen_prescriptions(conn, v["id"])
            billed = {}
            try:
                from src.services import stage_billing
                billed = stage_billing.bill_orders(int(v["id"]), SYSTEM) or {}
            except Exception:
                log.exception("Billing the orders of visit %s after the care setting repair failed", v["id"])
            audit_event("visit_back_to_outpatient", {"was": v["encounter_type"], "prescriptions_unopened": unopened,
                        "reason": "Opened as Maternity/Surgical by the visit type (front desk, before 2 Jan 2027); not admitted"},
                        actor_id="system", subject_type="encounter", subject_id=str(v["id"]))
            done.append({"encounter_id": v["id"], "was": v["encounter_type"], "unopened": unopened,
                         "bills": [b.get("bill_number") for b in (billed.get("bills") or []) if isinstance(b, dict)]})
        except Exception:
            log.exception("Care setting repair of visit %s failed", v["id"])
    with tx() as conn:
        q(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value RETURNING key""", (REPAIR_KEY, f"{len(done)} visits"))
    if done:
        log.info("Care setting repair: %d visits put back to outpatient", len(done))
    return done
