"""Admitted means in a bed (client, 2 Jan 2027).

Two outpatients showed Admitted at the pharmacy: their visits had been opened as Inpatient (the care setting on the desk,
the queue or the patient's record) and never given a bed. Roy treats a visit that is not outpatient as on a ward bill, so
their orders were held off the cashier's bills and the pharmacy could give drugs nobody had paid for.

The safeguards: whoever opens a visit as Inpatient, Emergency, Maternity or Surgical is told what that does, and the ward is told;
a visit marked so with no bed, no admission request waiting and no open emergency is listed on Wards & Beds (and marked
at the pharmacy) with one press to put it back to outpatient (queue_admissions.back_to_outpatient).
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List

from src.fin.db import q, q1

log = logging.getLogger(__name__)

LABELS = {"inpatient": "Inpatient", "emergency": "Emergency", "maternity": "Maternity", "surgical": "Surgical"}

# A visit treated as admitted that is not: not outpatient, no bed now, no open emergency, and no admission request
# waiting (or one waiting more than a day, which nobody is acting on).
_NOT_ADMITTED = """
    SELECT e.id AS encounter_id, e.patient_id, e.encounter_type, e.department, e.queue_number, e.created_at, e.status, e.registered_by,
           p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name,
           (SELECT r.created_at FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending' ORDER BY r.id DESC LIMIT 1) AS bed_asked_at
    FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
    WHERE e.external_source IS NULL AND COALESCE(e.encounter_type, 'outpatient') <> 'outpatient'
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
    if kind == "outpatient" or not encounter.get("id"):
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
