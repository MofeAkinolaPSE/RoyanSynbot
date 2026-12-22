"""The nurse attending a patient is named on the queue by herself (client, 22 Dec 2026).

The nurse taking vitals had to pick her own name from the Nurse box on every row. Now, when a nurse opens Vitals,
records vitals or triages a patient nobody is assigned to, she becomes that patient's nurse. A patient already given to
another nurse keeps that nurse: the box on the queue still changes it by hand.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from src.cache import invalidate_cache_tags
from src.db import audit_event
from src.fin.db import q1, tx

log = logging.getLogger(__name__)
NURSE_ROLES = {"nurse"}


def take(encounter_id: Any, user: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Make this nurse the patient's nurse when nobody is; returns {id, full_name} when it did. Never stops the caller."""
    if not encounter_id or not user.get("sub") or not {str(r).lower() for r in user.get("roles") or []} & NURSE_ROLES:
        return None
    try:
        with tx() as conn:
            me = q1(conn, """SELECT id::text AS id, full_name FROM royan_staff WHERE user_id::text = %s
                             ORDER BY (role IN ('nurse', 'nursing')) DESC, COALESCE(is_active, true) DESC LIMIT 1""", (str(user["sub"]),))
            if not me:
                return None
            done = q1(conn, """UPDATE royan_encounters SET assigned_nurse_id = %s::uuid
                               WHERE id = %s AND assigned_nurse_id IS NULL RETURNING id""", (me["id"], int(encounter_id)))
        if not done:
            return None
        audit_event("nurse_assigned", {"nurse_id": me["id"], "by_herself": True}, actor_id=user.get("sub"),
                    subject_type="encounter", subject_id=str(encounter_id))
        try:
            from src.services.realtime import realtime_hub
            realtime_hub.publish("encounter_updates", {"event": "nurse_assigned", "encounter_id": int(encounter_id), "nurse_id": me["id"]})
        except Exception:
            pass
        invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
        return me
    except Exception:
        log.exception("could not name the nurse on encounter %s", encounter_id)
        return None
