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
