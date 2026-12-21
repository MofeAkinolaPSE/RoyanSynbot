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
  - the visit is from an earlier day: the queue starts fresh every day (18 Dec 2026).
A visit from an earlier day never stays on the queue (client, 21 Dec 2026: 77 had piled up, because a test still out, a
result not read or a bill not paid held each of them for ever). One of two things happens to it, by itself:
  - a test is still out, the doctor has not read the result, or an operation is booked: it is set aside under "Coming back
    for results" (results_plan 'returning'), and goes on from where it stopped when the patient is back. Set aside, it closes
    three days after the doctor signed a note on the last result, or after 30 days;
  - anything else: it is closed, and says why. What is owed stays with the cashier: a bill does not need an open visit.
Where the doctor did not end the consultation, an HMO patient's visit also waits 15 minutes for the signature on the
claims form; after that the form stays on the HMO desk to be signed. What was given and is on no bill yet is billed here, so
the patient shows as owing at the cashier, or leaves when the HMO pays. Never closed here: a patient in a
bed, an emergency in its first three days, and on the day itself anybody who owes (except a patient on monthly billing, who
pays at the end of the month) or still has a test out.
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
       note.at IS NOT NULL AS any_note, COALESCE(lab.back_at, scan.back_at) IS NOT NULL AS results_back, e.results_plan = 'returning' AS set_aside,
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
  AND COALESCE(e.encounter_type, 'outpatient') <> 'inpatient'
  AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id OR b.current_patient_id = e.patient_id)
  AND NOT ((COALESCE(e.arrival_priority, '') = 'emergency' OR e.encounter_type = 'emergency') AND e.created_at > now() - interval '3 days')
  AND (%(id)s::bigint IS NULL OR e.id = %(id)s)
ORDER BY e.id""".replace("{start}", QUEUE_START_SQL)

PRE_DOCTOR = ("patient_registered", "triaged", "nurse_assessment", "called")
WITH_DOCTOR = ("consulting", "lab_ordered", "awaiting_results")
SET_ASIDE_DAYS = 30


def _naira(v: Any) -> str:
    return f"₦{float(v):,.2f}".removesuffix(".00")


def next_day(v: Dict[str, Any]) -> tuple:
    """What becomes of a visit from an earlier day, or one set aside: ('aside', why), ('close', why) or ('leave', None)."""
    ended = v["status"] in ("billing_pending", "pharmacy_dispensing") or (v["visit_purpose"] or "") in _SERVICE     # nothing for a doctor to read out
    # a note signed after the last result; a test done elsewhere has no result here, so the patient still brings it
    read = v["noted"] and v["results_back"] and v["quiet"].total_seconds() >= (3 * 86400 if v["set_aside"] else 3600)
    if v["set_aside"] and v["age"].total_seconds() > SET_ASIDE_DAYS * 86400:
        return "close", f"The patient did not come back in {SET_ASIDE_DAYS} days"
    if v["tests_waiting"]:
        why = "waiting for a test result"
    elif v["theatre"]:
        why = "an operation is booked"
    elif v["tests"] and not ended and not read and v["status"] in WITH_DOCTOR:
        why = "the doctor has not read the result yet"
    else:
        owes = float(v["owed"]) > 0.009 and not v["monthly"]
        seen = v["any_note"] or v["drugs"] or v["tests"] or v["services"] or v["anc"] or v["vaccines"] or v["status"] not in PRE_DOCTOR
        return "close", ("Finished on an earlier day" if seen else "Left without being seen") + (f"; {_naira(v['owed'])} is still to pay at the cashier" if owes else "")
    return ("leave", None) if v["set_aside"] else ("aside", why)


_SERVICE = {"lab": "Lab test", "scan": "Scan", "investigation": "Lab and scan", "pharmacy": "Medicines"}


def why_finished(v: Dict[str, Any]) -> Optional[str]:
    """The sentence today's visit closes with, or None while it is still going on (an earlier day's: next_day)."""
    quiet = v["quiet"].total_seconds() / 60
    if (float(v["owed"]) > 0.009 and not v["monthly"]) or v["tests_waiting"] or v["theatre"]:
        return None
    status, purpose = v["status"], v["visit_purpose"] or "consultation"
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


def _set_aside(v: Dict[str, Any], why: str) -> bool:
    """Off the queue until the patient is back; a result that comes in meanwhile is told to the doctor as ever."""
    from src.db import audit_event
    with tx() as conn:
        done = q(conn, """UPDATE royan_encounters SET results_plan = 'returning', review_after_results = true, results_called_at = NULL, updated_at = now(),
                                 status = CASE WHEN status <> 'consulting' THEN status WHEN %s THEN 'lab_ordered' WHEN %s THEN 'awaiting_results' ELSE status END
                          WHERE id = %s AND status = %s AND results_plan IS DISTINCT FROM 'returning' RETURNING id""",
                 (bool(v["tests_waiting"]), bool(v["tests"]), v["id"], v["status"]))
    if done:
        audit_event("encounter_set_aside_by_system", {"why": why, "from": v["status"]}, actor_id="system", subject_type="encounter", subject_id=str(v["id"]))
    return bool(done)


def close_for_new(encounter_id: int, actor: str) -> bool:
    """The desk opens a new visit instead of going on with this one (client, 21 Dec 2026). Tests still out go on, and their
    results reach the record; what is owed stays with the cashier."""
    from src.db import audit_event
    from src.services.stage_billing import bill_orders
    with tx() as conn:
        waiting = q(conn, "SELECT 1 AS x FROM royan_prescriptions WHERE encounter_id = %s AND status = 'pending' LIMIT 1", (encounter_id,))
        unbilled = not waiting and _not_billed(conn, encounter_id)
    if unbilled:
        try:
            bill_orders(encounter_id, {"sub": actor})
        except Exception:
            log.exception("billing visit %s before it is closed", encounter_id)
    with tx() as conn:
        done = q(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = now(), discharge_by = %s, updated_at = now(),
                                 discharge_summary = COALESCE(NULLIF(discharge_summary, ''), 'Closed at the front desk: the patient came back for a new visit.')
                          WHERE id = %s AND status <> 'discharged' AND bed_id IS NULL RETURNING id""", (actor, encounter_id))
        if done:
            ex(conn, "UPDATE royan_appointments SET status = 'completed' WHERE encounter_id = %s AND status IN ('arrived', 'booked', 'confirmed')", (encounter_id,))
    if done:
        audit_event("encounter_closed_for_new_visit", {}, actor_id=actor, subject_type="encounter", subject_id=str(encounter_id))
    return bool(done)


def sweep(encounter_id: Optional[int] = None) -> List[int]:
    """Close every finished outpatient visit (or the one given), and set aside those of an earlier day that wait for a
    result. Returns the visits closed."""
    from src.cache import invalidate_cache_tags
    from src.db import audit_event
    from src.services.realtime import realtime_hub
    closed, aside = [], 0
    with tx() as conn:
        visits = q(conn, _OPEN, {"id": encounter_id})
    for v in visits:
        old = v["earlier_day"] or v["set_aside"]
        what, why = next_day(v) if old else ("close", why_finished(v))
        if not why:
            continue
        try:
            if what == "aside":
                aside += _set_aside(v, why)
                continue
            with tx() as conn:
                unbilled = not v["monthly"] and _not_billed(conn, v["id"])      # monthly billing: it is on the tab
            if unbilled and not (old and v["drugs_waiting"]):       # medicines never collected are not charged
                # it goes to the cashier now: the patient pays, or the HMO does and the next look closes the visit
                from src.services.stage_billing import bill_orders
                try:
                    bill_orders(v["id"], {"sub": "system"})
                except Exception:
                    if not old:
                        raise
                    log.exception("billing visit %s of an earlier day", v["id"])       # it stays on the cashier's list of what is not billed
                if not old:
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
    if aside:
        realtime_hub.publish("encounter_updates", {"event": "results_plan", "count": aside})
    if closed or aside:
        invalidate_cache_tags("hospital", "queue", "encounters", "patient_flow", "billing")
    return closed
