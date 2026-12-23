"""Admission requests that have been dealt with elsewhere close themselves.

Admin, 23 Dec 2026: requests the nurses had already acted on (the patient placed in a bed, or the visit over) still showed
as "Admissions requested ... late" on the dashboards, while the nursing board rightly showed nobody waiting. Every list of
pending requests settles them first, so all pages agree."""
from __future__ import annotations

import logging

from src.fin.db import ex, tx

logger = logging.getLogger(__name__)


def settle(conn) -> int:
    """A pending request whose patient is in a bed is admitted (to that bed); one whose visit is over is closed."""
    n = ex(conn, """UPDATE royan_admission_requests a
                       SET status = 'admitted', bed_id = COALESCE(a.bed_id, b.id), decided_at = now(), updated_at = now(),
                           decision_note = COALESCE(a.decision_note, 'In a bed on the ward')
                      FROM royan_beds b
                     WHERE a.status = 'pending' AND b.current_patient_id = a.patient_id""")
    n += ex(conn, """UPDATE royan_admission_requests a
                        SET status = 'cancelled', decided_at = now(), updated_at = now(),
                            decision_note = COALESCE(a.decision_note, 'The visit ended without a bed')
                       FROM royan_encounters e
                      WHERE a.status = 'pending' AND e.id = a.encounter_id
                        AND e.status IN ('discharged', 'closed', 'cancelled', 'completed')""")
    return n


def settle_safely() -> None:
    try:
        with tx() as conn:
            settle(conn)
    except Exception:
        logger.exception("settling admission requests failed")
