"""The doctor who opens an outpatient becomes the visit's doctor (client, 23 Dec 2026).

The front desk picks a doctor when the patient arrives, but another medical officer often sees them. The visit kept
the desk's choice, so the notes, the orders and an unsigned note were put to a doctor who never saw the patient. Now the
doctor who opens the patient takes the visit over, and the switch is in the audit log (from whom, to whom, when).

It is not taken over:
  - by someone who is not a doctor (a nurse or the desk opening the panel),
  - on an admitted patient (many doctors see them on a ward round),
  - on a visit that is over, imported from the old system, or more than two days old (opened from the history),
  - when the doctor it is with has already signed a note on it (the next doctor is only reading).
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from src.fin.db import ex, q1, tx

DONE = ("discharged", "closed", "cancelled", "no_show")


def _me(conn, user: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if "doctor" not in {str(r).lower() for r in (user.get("roles") or [])}:
        return None
    return q1(conn, """SELECT id::text AS id, full_name FROM royan_staff
                       WHERE user_id::text = %s AND COALESCE(is_active, true) ORDER BY id LIMIT 1""", (str(user.get("sub")),))


def take_over(encounter_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """Make the doctor opening this outpatient visit its doctor. Says whether it moved, and from whom."""
    with tx() as conn:
        me = _me(conn, user)
        if not me:
            return {"switched": False, "why": "not_a_doctor"}
        enc = q1(conn, """SELECT id, status, encounter_type, bed_id, doctor_id::text AS doctor_id, consulting_doctor
                          FROM royan_encounters
                          WHERE id = %s AND external_source IS NULL AND created_at > now() - interval '2 days'
                          FOR UPDATE""", (encounter_id,))
        if not enc or (enc["status"] or "") in DONE:
            return {"switched": False, "why": "not_open"}
        if (enc["encounter_type"] or "") == "inpatient" or enc["bed_id"]:
            return {"switched": False, "why": "admitted"}
        if enc["doctor_id"] == me["id"]:
            return {"switched": False, "why": "already_yours"}
        if enc["doctor_id"] and q1(conn, """SELECT 1 AS x FROM royan_encounter_notes
                                            WHERE encounter_id = %s AND signed_at IS NOT NULL AND signed_by::text = %s LIMIT 1""",
                                   (encounter_id, enc["doctor_id"])):
            return {"switched": False, "why": "signed_by_other", "doctor": enc["consulting_doctor"]}
        ex(conn, "UPDATE royan_encounters SET doctor_id = %s::uuid, consulting_doctor = %s, updated_at = now() WHERE id = %s",
           (me["id"], me["full_name"], encounter_id))
    from src.cache import invalidate_cache_tags
    from src.db import audit_event
    audit_event("encounter_doctor_switched",
                {"from_id": enc["doctor_id"], "from": enc["consulting_doctor"], "to_id": me["id"], "to": me["full_name"],
                 "why": "The doctor opened the patient"},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    return {"switched": True, "from": enc["consulting_doctor"], "to": me["full_name"]}


def caller_doctor(user: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The doctor signed in, as their staff record, or None."""
    with tx() as conn:
        return _me(conn, user)


# ─── The visit begins when the doctor writes (client, 29 Dec 2026) ──────────────────────────────────────────────────
# A doctor who opened a patient from the urology list and wrote the note never pressed Begin, so the visit stayed at
# "Ready for doctor" (red) though the patient had been seen. Writing the doctor's note now begins the consultation, as
# ending it already did. Not for a nurse, an admitted patient, or an old or imported visit.

PRE_DOCTOR = ("patient_registered", "triaged", "nurse_assessment", "called")


def begin_by_note(encounter_id: int, user: Dict[str, Any]) -> bool:
    """The doctor writing a note on a visit not begun yet begins it. Says whether it moved. Never raises."""
    try:
        with tx() as conn:
            me = _me(conn, user)
            if not me:
                return False
            enc = q1(conn, """SELECT id, status, queue_number, department FROM royan_encounters
                              WHERE id = %s AND external_source IS NULL AND bed_id IS NULL
                                AND COALESCE(encounter_type, '') <> 'inpatient' AND created_at > now() - interval '2 days'
                              FOR UPDATE""", (encounter_id,))
            if not enc or (enc["status"] or "") not in PRE_DOCTOR:
                return False
            ex(conn, """UPDATE royan_encounters SET status = 'consulting', consultation_at = COALESCE(consultation_at, now()),
                               doctor_id = COALESCE(doctor_id, %s::uuid), consulting_doctor = COALESCE(consulting_doctor, %s),
                               updated_at = now()
                        WHERE id = %s""", (me["id"], me["full_name"], encounter_id))
        from src.cache import invalidate_cache_tags
        from src.db import audit_event
        from src.services.realtime import realtime_hub
        audit_event("encounter_consulting", {"doctor": me["full_name"], "doctor_id": me["id"], "why": "The doctor began the note"},
                    actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
        invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
        realtime_hub.publish("encounter_updates", {"event": "consultation_started", "encounter_id": encounter_id,
                                                   "queue_number": enc["queue_number"], "department": enc["department"],
                                                   "doctor": me["full_name"], "doctor_id": me["id"]})
        return True
    except Exception:
        import logging
        logging.getLogger(__name__).warning("Visit %s was not begun by the note", encounter_id, exc_info=True)
        return False


def tell_paid(encounter_id: Optional[int], actor: Optional[str]) -> bool:
    """The consultation is paid: the visit's doctor is told the patient can come in, on their bell (client, 29 Dec 2026:
    "right after the patient is paid, you can interact"). Only before the doctor, and only once the visit owes nothing
    that holds it. Never raises."""
    if not encounter_id:
        return False
    try:
        with tx() as conn:
            enc = q1(conn, """SELECT e.id, e.status, e.queue_number, e.department, e.clinic_specialty, s.user_id::text AS doctor_user,
                                     trim(concat_ws(' ', p.first_name, p.last_name)) AS patient, p.mrn
                              FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
                              LEFT JOIN royan_staff s ON s.id = e.doctor_id
                              WHERE e.id = %s AND e.bed_id IS NULL AND e.external_source IS NULL""", (encounter_id,))
        if not enc or (enc["status"] or "") not in PRE_DOCTOR:
            return False
        from src.services import stage_billing
        if not stage_billing.visit_clearance(encounter_id).get("ok"):
            return False
        from src.services.realtime import realtime_hub
        realtime_hub.publish("encounter_updates", {"event": "consultation_paid", "encounter_id": encounter_id,
                                                   "queue_number": enc["queue_number"], "department": enc["department"]})
        if not enc["doctor_user"]:
            return False
        uro = (enc["clinic_specialty"] or "").lower().startswith("urolog")
        with tx() as conn:
            from src.services.staff_workspace import notify
            n = notify(conn, [enc["doctor_user"]], "patient_ready", "action", f"Paid, ready for you: {enc['patient'] or enc['mrn']}",
                       " · ".join(x for x in (enc["queue_number"], enc["mrn"], "Press Begin on your list when they come in") if x),
                       link_type="url", link_id="/urology" if uro else "/hospital/doctor",
                       actor=actor if actor and len(str(actor)) == 36 else None)
        return bool(n)
    except Exception:
        import logging
        logging.getLogger(__name__).warning("The doctor was not told visit %s is paid", encounter_id, exc_info=True)
        return False
