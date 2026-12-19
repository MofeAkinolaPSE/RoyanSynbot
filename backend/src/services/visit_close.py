"""Finished visits close by themselves (client, 17 Dec 2026): "the patient is done and gone, boom, they should be off the
queue" - nobody presses Discharge or Done for an outpatient.

A visit is finished when nothing ordered is still to be done, nothing is owed, and what the patient came for was given:
  - the doctor ended the consultation and the pharmacy, if any, has given the drugs;
  - they came for a test, a scan, a vaccine, antenatal or medicines only, and have had it;
  - the hospital's doctors still write some notes on paper, so the visit never moved on: every drug prescribed is given
    and half an hour has passed;
  - the doctor did not press End consultation, but signed the note after the last result, and everything ordered was given
    and paid an hour ago (client, 19 Dec 2026: finished patients stayed on the queue waiting for somebody to press Done);
  - what the clinic charged was marked done, for a procedure or a dressing;
  - the visit was left open from an earlier day with nothing outstanding: the queue starts fresh every day (18 Dec 2026).
Where the doctor did not end the consultation, an HMO patient's visit also waits 15 minutes for the signature on the
claims form; after that the form stays on the HMO desk to be signed. What was given and is on no bill yet is billed here, so
the patient shows as owing at the cashier, or leaves when the HMO pays. Never closed here: a patient in a
bed, an emergency in its first three days, one who is coming back for a result, one whose results the doctor has not
read yet (for three days), and anybody who owes (except a patient on monthly billing, who pays at the end of the month).
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, tx
from src.services.hospital_ops import QUEUE_START_SQL

log = logging.getLogger(__name__)

_OPEN = """
SELECT e.id, e.patient_id, e.status, e.clinic_sent_at IS NOT NULL AS sent_on, e.queue_number, e.department, e.visit_purpose, e.payer_type,
       now() - GREATEST(COALESCE(e.results_returned_at, e.created_at), e.created_at) AS age,
       GREATEST(COALESCE(e.results_returned_at, e.created_at), e.created_at) < {start} AS earlier_day,
       now() - GREATEST(e.created_at, e.updated_at, rx.last_at, lab.last_at, scan.last_at, bill.last_at, svc.last_at, note.at) AS quiet,
       note.at IS NOT NULL AND note.at >= COALESCE(lab.back_at, note.at) AND note.at >= COALESCE(scan.back_at, note.at) AS noted, e.paused_at IS NOT NULL AS paused,
       COALESCE(svc.n, 0) AS services, COALESCE(svc.waiting, 0) AS services_waiting,
       e.claim_signature_url IS NOT NULL OR rx.signed AS signed,
       COALESCE(rx.n, 0) AS drugs, COALESCE(rx.waiting, 0) AS drugs_waiting, COALESCE(lab.n, 0) + COALESCE(scan.n, 0) AS tests,
       COALESCE(lab.waiting, 0) + COALESCE(scan.waiting, 0) AS tests_waiting,
       COALESCE(bill.n, 0) AS bills, COALESCE(bill.owed, 0) AS owed, COALESCE(bill.hmo, 0) AS hmo,
       (SELECT string_agg(DISTINCT i.vaccine_name, ', ') FROM royan_immunisation i WHERE i.encounter_id = e.id) AS vaccines,
       EXISTS (SELECT 1 FROM royan_monthly_accounts m WHERE m.patient_id = e.patient_id AND m.active) AS monthly,
       EXISTS (SELECT 1 FROM royan_anc_visits a WHERE a.encounter_id = e.id) AS anc,
       EXISTS (SELECT 1 FROM royan_theatre_cases t WHERE t.encounter_id = e.id AND COALESCE(t.status, '') NOT IN ('cancelled', 'completed')) AS theatre
FROM royan_encounters e
LEFT JOIN LATERAL (SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE p.status = 'pending' OR (p.status = 'partially_dispensed' AND NOT COALESCE(p.is_open, false))) AS waiting,
                          bool_or(d.signature_url IS NOT NULL AND COALESCE(trim(d.collected_by), '') = '') AS signed, max(d.dispensed_at) AS last_at
                   FROM royan_prescriptions p LEFT JOIN royan_dispensing d ON d.prescription_id = p.id
                   WHERE p.encounter_id = e.id AND p.status NOT IN ('cancelled', 'returned')) rx ON true
LEFT JOIN LATERAL (SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE COALESCE(o.status, '') NOT IN ('resulted', 'sent_out')) AS waiting, max(GREATEST(o.ordered_at, r.resulted_at)) AS last_at, max(r.resulted_at) AS back_at
                   FROM royan_lab_orders o LEFT JOIN LATERAL (SELECT max(resulted_at) AS resulted_at FROM royan_lab_results WHERE lab_order_id = o.id) r ON true
                   WHERE o.encounter_id = e.id AND COALESCE(o.status, '') NOT IN ('cancelled', 'rejected')) lab ON true
LEFT JOIN LATERAL (SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE COALESCE(o.status, '') NOT IN ('reported', 'completed')) AS waiting, max(GREATEST(o.ordered_at, o.reported_at)) AS last_at,
                          max(o.reported_at) AS back_at
                   FROM royan_radiology_orders o WHERE o.encounter_id = e.id AND COALESCE(o.status, '') <> 'cancelled') scan ON true
LEFT JOIN LATERAL (SELECT COUNT(*) AS n, SUM(b.hmo_covered) AS hmo, max(GREATEST(b.billed_at, pm.at)) AS last_at,
                          SUM(GREATEST(b.patient_balance - COALESCE(pm.paid, 0), 0)) FILTER (WHERE b.status NOT IN ('waived', 'written_off') AND b.released_at IS NULL) AS owed
                   FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid, max(received_at) AS at FROM royan_payments
                        WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') pm ON true
                   WHERE b.encounter_id = e.id AND b.status <> 'void') bill ON true
LEFT JOIN LATERAL (SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE l.done_at IS NULL) AS waiting, max(GREATEST(l.created_at, l.done_at)) AS last_at
                   FROM royan_inpatient_bill_lines l WHERE l.encounter_id = e.id AND l.service_id IS NOT NULL) svc ON true
LEFT JOIN LATERAL (SELECT max(COALESCE(n.signed_at, n.created_at)) AS at FROM royan_encounter_notes n
                   WHERE n.encounter_id = e.id AND n.note_type NOT IN ('nursing', 'handover')) note ON true
WHERE e.external_source IS NULL AND e.status NOT IN ('discharged', 'cancelled') AND e.bed_id IS NULL
  AND COALESCE(e.encounter_type, 'outpatient') NOT IN ('inpatient', 'emergency')
  AND e.results_plan IS DISTINCT FROM 'returning'
  AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id OR b.current_patient_id = e.patient_id)
  AND NOT (COALESCE(e.arrival_priority, '') = 'emergency' AND e.created_at > now() - interval '3 days')
  AND (%(id)s::bigint IS NULL OR e.id = %(id)s)
ORDER BY e.id""".replace("{start}", QUEUE_START_SQL)

_SERVICE = {"lab": "Lab test", "scan": "Scan", "investigation": "Lab and scan", "pharmacy": "Medicines"}


def why_finished(v: Dict[str, Any]) -> Optional[str]:
    """The sentence the visit closes with, or None while it is still going on."""
    hours, quiet = v["age"].total_seconds() / 3600, v["quiet"].total_seconds() / 60
    if (float(v["owed"]) > 0.009 and not v["monthly"]) or v["tests_waiting"] or v["theatre"]:
        return None
    status, purpose = v["status"], v["visit_purpose"] or "consultation"
    if v["earlier_day"]:       # nothing is owed or still to be done
        unread = status in ("consulting", "lab_ordered", "awaiting_results") and v["tests"]     # results the doctor may not have read
        if hours >= 72 or not unread:
            return "Nothing was left to do or to pay on this visit from an earlier day"
        return None
    if v["drugs_waiting"]:
        return None
    if v["sent_on"] and status in ("patient_registered", "triaged", "nurse_assessment", "called"):
        return None            # waiting for the clinic they were sent to, whatever the first doctor's pharmacy has given
    if v["services_waiting"] and quiet < 120:
        return None            # the clinic has still to do something it charged, or to mark it done
    if purpose not in _SERVICE and purpose != "immunisation" and status in ("billing_pending", "pharmacy_dispensing"):
        return "Seen by the doctor, everything ordered was given"      # the doctor ended the consultation
    if float(v["hmo"]) > 0.009 and not v["signed"] and quiet < 15:
        return None
    if purpose in _SERVICE:
        return f"{_SERVICE[purpose]} done" if v["drugs"] or v["tests"] else None
    if purpose == "immunisation":
        return f"Immunisation: {v['vaccines']}" if v["vaccines"] else None
    # the midwife records the visit before the doctor sees her: not over while she waits, or is with the doctor
    if purpose == "antenatal" and v["anc"] and status != "consulting" and quiet >= 180:
        return "Antenatal visit recorded"
    if status in ("consulting", "lab_ordered", "awaiting_results") and v["noted"] and not v["paused"] and quiet >= 60:
        return "Seen by the doctor, everything ordered was given"      # the note is signed after the last result
    if purpose in ("procedure", "dressing") and v["services"] and not v["services_waiting"] and status != "consulting" and quiet >= 15:
        return "What the patient came for was done"
    if status in ("patient_registered", "triaged", "nurse_assessment", "called") and v["drugs"] and not v["tests"] and quiet >= 30:
        return "All the drugs prescribed were given"
    return None


def _not_billed(conn, encounter_id: int) -> bool:
    """Something given or ordered that is on no bill yet: the cashier bills it first (Awaiting Generation)."""
    from src.services.stage_billing import unbilled_order_items
    return any(i["quantity"] * i["unit_price"] > 0 for g in unbilled_order_items(conn, encounter_id).values() for i in g)


def sweep(encounter_id: Optional[int] = None) -> List[int]:
    """Close every finished outpatient visit (or the one given). Returns the visits closed."""
    from src.cache import invalidate_cache_tags
    from src.db import audit_event
    from src.services.realtime import realtime_hub
    closed = []
    with tx() as conn:
        visits = q(conn, _OPEN, {"id": encounter_id})
    for v in visits:
        why = why_finished(v)
        if not why:
            continue
        try:
            with tx() as conn:
                unbilled = not v["monthly"] and _not_billed(conn, v["id"])      # monthly billing: it is on the tab
            if unbilled:       # it goes to the cashier now: the patient pays, or the HMO does and the next look closes the visit
                from src.services.stage_billing import bill_orders
                bill_orders(v["id"], {"sub": "system"})
                continue
            with tx() as conn:
                done = q(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = now(), discharge_by = 'system', updated_at = now(),
                                         discharge_summary = COALESCE(NULLIF(discharge_summary, ''), %s)
                                  WHERE id = %s AND status = %s RETURNING id""", (f"{why}. Closed by the system.", v["id"], v["status"]))
                if not done:
                    continue
                ex(conn, "UPDATE royan_appointments SET status = 'completed' WHERE encounter_id = %s AND status IN ('arrived', 'booked', 'confirmed')", (v["id"],))
        except Exception:
            log.exception("closing visit %s", v["id"])
            continue
        closed.append(v["id"])
        audit_event("encounter_closed_by_system", {"why": why, "from": v["status"]}, actor_id="system", subject_type="encounter", subject_id=str(v["id"]))
        realtime_hub.publish("encounter_updates", {"event": "encounter_discharged", "encounter_id": v["id"], "queue_number": v["queue_number"],
                                                   "department": v["department"]})
    if closed:
        invalidate_cache_tags("hospital", "queue", "encounters", "patient_flow", "billing")
    return closed
