"""Vitals taken again (nurses, 21 Dec 2026): a visit that did not end the day it began, or a patient back for a result, still
showed the first day's vitals, and the queue takes vitals only once. While the doctor still has to see the patient, the queue
offers Recheck vitals. The visit stays at the step it is on and nothing is charged."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

STILL_TO_SEE = {"nurse_assessment", "called", "consulting", "lab_ordered", "awaiting_results"}


def _at(v: Any) -> Optional[datetime]:
    if not v:
        return None
    return v if isinstance(v, datetime) else datetime.fromisoformat(str(v).replace("Z", "+00:00"))


def attach(encounters: List[Dict[str, Any]]) -> None:
    """vitals_recheck on each visit that needs it: {"due": not taken since they came today, "last": the latest vitals}."""
    from src.fin.db import q, tx
    from src.services.hospital_ops import queue_start
    today = queue_start()
    since: Dict[int, datetime] = {}
    for e in encounters:
        back, began = _at(e.get("results_returned_at")), _at(e.get("created_at"))
        if e.get("status") in STILL_TO_SEE and e.get("results_plan") != "returning" and (back or (began and began < today)):
            since[int(e["id"])] = max(back, today) if back else today
    if not since:
        return
    with tx() as conn:
        last = {int(r["patient_id"]): r for r in q(conn, """
            SELECT DISTINCT ON (patient_id) patient_id, recorded_at, bp_systolic, bp_diastolic, temperature, pulse, respiratory_rate, spo2, weight
            FROM royan_vitals WHERE patient_id = ANY(%s) ORDER BY patient_id, recorded_at DESC""",
            ([int(e["patient_id"]) for e in encounters if int(e["id"]) in since],))}
    for e in encounters:
        if int(e["id"]) in since:
            v = last.get(int(e["patient_id"]))
            e["vitals_recheck"] = {"due": not v or v["recorded_at"] < since[int(e["id"])], "last": v}
