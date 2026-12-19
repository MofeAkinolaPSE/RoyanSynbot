"""Which stay on the ward an inpatient note belongs to.

Every note says whether it was written for an inpatient or an outpatient (royan_encounter_notes.care_setting, set by the
database when the note is written: migration 361). Here each inpatient note gets its stay, so the notes of one operation
can be read together: the ward stays Hope kept for what came from Hope, the visit itself for what was written in Roy.
"""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any, Dict, List

from src.fin.db import q, tx

logger = logging.getLogger(__name__)


def _when(v):
    from datetime import datetime
    return datetime.fromisoformat(v.replace("Z", "+00:00")) if isinstance(v, str) else v


def attach_stays(patient_id: int, notes: List[Dict[str, Any]]) -> None:
    """note["stay"] = {key, from, to, ward} on inpatient notes; left out when the stay is not known."""
    inside = [n for n in notes if n.get("care_setting") == "inpatient"]
    if not inside:
        return
    try:
        with tx() as conn:
            stays = q(conn, """SELECT id, ward_name, COALESCE(first_admitted_at, admitted_at)::timestamptz AS since, discharged_at AS until, encounter_id
                               FROM royan_ward_stay_history WHERE patient_id = %s ORDER BY admitted_at DESC""", (patient_id,))
            visits = {v["id"]: v for v in q(conn, """SELECT e.id, e.created_at AS since, e.discharge_at AS until, w.name AS ward_name FROM royan_encounters e
                                                     LEFT JOIN royan_wards w ON w.id = e.ward_id WHERE e.id = ANY(%s)""",
                                            (list({n["encounter_id"] for n in inside if n.get("encounter_id") and n.get("external_source") != "hope"}),))}
        carried = {s["encounter_id"]: s for s in stays if s["encounter_id"]}   # on the ward when Roy went live: one stay, old notes and new
        for n in inside:
            if n.get("external_source") != "hope":
                s = carried.get(n.get("encounter_id")) or visits.get(n.get("encounter_id"))
                key = f"w{s['id']}" if s and n.get("encounter_id") in carried else f"e{n.get('encounter_id')}"
            else:
                at = _when(n["created_at"])
                s = next((s for s in stays if s["since"] - timedelta(hours=3) <= at
                          <= min(s["until"] or s["since"] + timedelta(days=60), s["since"] + timedelta(days=60)) + timedelta(hours=6)), None)
                key = f"w{s['id']}" if s else None
            if s:
                n["stay"] = {"key": key, "from": s["since"].isoformat(), "to": s["until"].isoformat() if s["until"] else None, "ward": s["ward_name"]}
    except Exception as exc:   # the notes are shown without their stay rather than not at all
        logger.error("Stays of the notes of patient %s not read: %s", patient_id, exc)
