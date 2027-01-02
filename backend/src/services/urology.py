"""The urology department (client, 22 Dec 2026). Urology runs like Scancare: the same Royan number for every patient,
with a urology tag on those registered through urology (royan_patients.registered_entity = 'UROLOGY'); its own bills
(URB-) and receipts (URR-), posted to its own company in Roy Books (code CLF, called Urology, migration 367); and the
follow-up of investigations and stents (the follow-up module, services/clinical_followup).

A visit is urology's when it is at the Urology clinic (royan_encounters.clinic_specialty). A service is urology's when
the price list says so (royan_service_catalog.company = 'UROLOGY'): its consultations and procedures. Lab tests stay
with the Royan laboratory, scans with Scancare, drugs with the pharmacy (services/stage_billing.split_companies).
"""
from __future__ import annotations
from src.constants import client_name

from typing import Any, Dict, List

from src.fin.db import q, q1, tx

CLINIC = "Urology"
def _uro() -> str:
    """The company that runs the urology clinic (Settings › Hospital identity). A company code (A-Z, 0-9, _), safe in SQL text."""
    from src.services import companies
    return companies.running("urology")


def visit_sql(e: str = "e") -> str:
    """A visit is urology's when it is at the Urology clinic, has a urology bill, or is with a urologist (client, 29 Dec
    2026: patients registered at the front desk to the urologist, with the clinic left on "auto", had urology bills but
    were on neither the Urology cashier nor the dashboard, which looked at the clinic alone)."""
    uro, main = _uro(), _main()
    on_bill = (f" OR EXISTS (SELECT 1 FROM royan_billing ub WHERE ub.encounter_id = {e}.id AND ub.entity = '{uro}'"
               f" AND ub.status <> 'void')") if uro != main else ""
    return (f"(left(lower(COALESCE({e}.clinic_specialty, '')), 6) = 'urolog'{on_bill}"
            f" OR EXISTS (SELECT 1 FROM royan_staff us WHERE us.id = {e}.doctor_id AND us.specialty ILIKE '%%urolog%%'))")


def _main() -> str:
    from src.services import companies
    return companies.main()["code"]


NOT_SEEN = ("patient_registered", "triaged", "nurse_assessment", "called")
WITH_DOCTOR = ("consulting",)
RESULTS = ("lab_ordered", "awaiting_results")
_TODAY = "(now() AT TIME ZONE 'Africa/Lagos')::date"


def _n(v: Any) -> float:
    return float(v or 0)


def visits(conn) -> List[Dict[str, Any]]:
    """Today's urology patients in the order they came, and any urology visit from yesterday still open."""
    return q(conn, f"""
        SELECT e.id, e.queue_number, e.status, e.created_at, e.visit_purpose, e.chief_complaint, e.payer_type, e.bed_id,
               e.clinic_specialty, COALESCE(s.full_name, e.consulting_doctor) AS doctor_name, e.doctor_id::text AS doctor_id,
               e.arrival_priority, e.triage_level, e.results_plan, e.results_returned_at, e.paused_at, e.consultation_at,
               p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.gender, p.date_of_birth, p.phone,
               COALESCE(p.registered_entity, royan_main_company()) AS registered_entity, h.name AS hmo_name,
               COALESCE(m.billed, 0) AS billed, COALESCE(m.paid, 0) AS paid, COALESCE(m.bills, 0) AS bills
        FROM royan_encounters e
        JOIN royan_patients p ON p.id = e.patient_id
        LEFT JOIN royan_staff s ON s.id = e.doctor_id
        LEFT JOIN royan_hmos h ON h.id = e.payer_hmo_id
        LEFT JOIN LATERAL (
            SELECT count(*) AS bills, SUM(b.subtotal - COALESCE(b.discount, 0)) AS billed,
                   SUM((SELECT COALESCE(SUM(y.amount), 0) FROM royan_payments y
                        WHERE y.billing_id = b.id AND COALESCE(y.status, 'posted') <> 'void')) AS paid
            FROM royan_billing b WHERE b.encounter_id = e.id AND b.entity = '{_uro()}' AND b.status <> 'void'
        ) m ON TRUE
        WHERE {visit_sql("e")} AND e.external_source IS NULL
          AND ((e.created_at AT TIME ZONE 'Africa/Lagos')::date = {_TODAY}
               OR (e.created_at > now() - interval '48 hours' AND COALESCE(e.status, '') NOT IN ('discharged', 'cancelled')))
        ORDER BY e.created_at""")


def money(conn) -> Dict[str, float]:
    """Urology's bills today: billed, taken (receipts today on urology bills) and what is still owed on its open bills."""
    r = q1(conn, f"""
        SELECT (SELECT COALESCE(SUM(subtotal - COALESCE(discount, 0)), 0) FROM royan_billing
                 WHERE entity = '{_uro()}' AND status <> 'void' AND external_source IS NULL
                   AND (billed_at AT TIME ZONE 'Africa/Lagos')::date = {_TODAY}) AS billed_today,
               (SELECT COALESCE(SUM(y.amount), 0) FROM royan_payments y JOIN royan_billing b ON b.id = y.billing_id
                 WHERE b.entity = '{_uro()}' AND COALESCE(y.status, 'posted') <> 'void' AND y.payment_method NOT IN ('waiver', 'hmo')
                   AND (y.received_at AT TIME ZONE 'Africa/Lagos')::date = {_TODAY}) AS taken_today,
               (SELECT COALESCE(SUM(GREATEST(COALESCE(b.patient_balance, 0) - COALESCE((SELECT SUM(y.amount) FROM royan_payments y
                        WHERE y.billing_id = b.id AND COALESCE(y.status, 'posted') <> 'void'), 0), 0)), 0)
                  FROM royan_billing b WHERE b.entity = '{_uro()}' AND b.status IN ('pending', 'partial')
                   AND b.external_source IS NULL) AS owed,
               (SELECT count(*) FROM royan_billing WHERE entity = '{_uro()}' AND status IN ('pending', 'partial')
                   AND external_source IS NULL) AS open_bills""")
    return {k: _n(v) for k, v in (r or {}).items()}


def followup_tiles(conn, ctx: Dict[str, Any]) -> Dict[str, int]:
    """The morning dashboard of the minutes (UroFollow): stents, investigations, reviews and calls."""
    org, fac = ctx["organisation_id"], ctx["facility_id"]
    r = q1(conn, """
        SELECT
          (SELECT count(*) FROM clinical_stents WHERE organisation_id=%(o)s AND facility_id=%(f)s AND status='in_situ'
              AND planned_removal_at < current_date) AS overdue_stents,
          (SELECT count(*) FROM clinical_stents WHERE organisation_id=%(o)s AND facility_id=%(f)s AND status='in_situ'
              AND planned_removal_at >= current_date AND planned_removal_at < current_date + 7) AS stents_due_week,
          (SELECT count(*) FROM clinical_followup_episodes WHERE organisation_id=%(o)s AND facility_id=%(f)s
              AND status='waiting_for_results') AS awaiting_investigations,
          (SELECT count(DISTINCT ei.episode_id) FROM clinical_episode_investigations ei
              JOIN clinical_investigations i ON i.id = ei.investigation_id
              JOIN clinical_followup_episodes e ON e.id = ei.episode_id
             WHERE e.organisation_id=%(o)s AND e.facility_id=%(f)s AND e.status NOT IN ('completed', 'cancelled')
               AND ei.membership_status='active' AND i.status NOT IN ('finalised', 'cancelled', 'rejected')
               AND COALESCE(i.expected_by, (i.ordered_at AT TIME ZONE 'Africa/Lagos')::date + 14) < current_date) AS overdue_investigations,
          (SELECT count(*) FROM clinical_followup_episodes WHERE organisation_id=%(o)s AND facility_id=%(f)s
              AND status='ready_for_review') AS ready_for_review,
          (SELECT count(*) FROM clinical_followup_episodes e WHERE e.organisation_id=%(o)s AND e.facility_id=%(f)s
              AND e.status='awaiting_contact'
              AND COALESCE((SELECT a.outcome FROM clinical_contact_attempts a WHERE a.episode_id = e.id
                            ORDER BY a.attempted_at DESC NULLS LAST, a.id DESC LIMIT 1), '') NOT IN ('no_answer', 'wrong_number')) AS to_contact,
          (SELECT count(*) FROM clinical_followup_episodes e WHERE e.organisation_id=%(o)s AND e.facility_id=%(f)s
              AND e.status IN ('awaiting_contact', 'ready_for_review')
              AND (SELECT a.outcome FROM clinical_contact_attempts a WHERE a.episode_id = e.id
                   ORDER BY a.attempted_at DESC NULLS LAST, a.id DESC LIMIT 1) IN ('no_answer', 'wrong_number')) AS unable_to_reach,
          (SELECT count(*) FROM clinical_followup_episodes WHERE organisation_id=%(o)s AND facility_id=%(f)s
              AND status='completed' AND closed_at >= now() - interval '7 days') AS completed_week""",
           {"o": org, "f": fac})
    return {k: int(v or 0) for k, v in (r or {}).items()}


def _pay_first(rows: List[Dict[str, Any]]) -> None:
    """Who still pays before the doctor, as on the doctor's queue (queue_clinical.list_queue): the list shows "Paying at
    the cashier first" in place of Begin until the consultation is paid (client, 29 Dec 2026)."""
    from src.services import stage_billing
    for r in rows:
        r["pay_first"] = None
        back = r.get("status") == "awaiting_results" and bool(r.get("results_returned_at"))
        if (r.get("status") in NOT_SEEN or back) and not r.get("bed_id"):
            try:
                c = stage_billing.visit_clearance(r["id"], desk_only=back)
            except Exception:
                continue
            if not c.get("ok"):
                r["pay_first"] = {"owed": c.get("owed", 0), "reason": c.get("reason")}


def today(ctx: Dict[str, Any]) -> Dict[str, Any]:
    from src.services import clinical_access as access
    with tx() as conn:
        rows = visits(conn)
        cash = money(conn)
    _pay_first(rows)
    with access.scoped_tx(ctx) as conn:
        tiles = followup_tiles(conn, ctx)
    count = lambda pred: sum(1 for r in rows if pred(r.get("status") or ""))
    return {
        "visits": rows,
        "today": {
            "arrived": len(rows),
            "not_seen": count(lambda s: s in NOT_SEEN),
            "with_doctor": count(lambda s: s in WITH_DOCTOR),
            "results": count(lambda s: s in RESULTS),
            "seen": count(lambda s: s not in NOT_SEEN),
        },
        "money": cash,
        "followup": tiles,
    }


# ─── Royan's own tests and scans in a follow-up (UroFollow minutes, 22 Dec 2026) ───────────────────────────────────
# A test done at Royan is ordered the usual way (Order lab / Order scan on the visit). The follow-up then tracks that
# order and completes it by itself when the laboratory verifies the result or Scancare reports the scan. A test done
# elsewhere waits for its result to be entered by hand. The follow-up's own database role never reads the hospital's
# lab and scan tables, so those are read here as the hospital, and the follow-up is written through its own role.

def patient_orders(ctx: Dict[str, Any], patient_id: int) -> Dict[str, Any]:
    """The patient's lab tests and scans ordered at Royan in the last four months, newest first, with whether each is
    already on one of the patient's follow-ups."""
    from src.services import clinical_access as access
    with tx() as conn:
        rows = q(conn, """
            SELECT 'royan_lab_orders' AS source_table, o.id AS source_id, 'laboratory' AS type, o.test_name, o.ordered_at,
                   o.status, EXISTS (SELECT 1 FROM royan_lab_results r WHERE r.lab_order_id = o.id AND r.verified_at IS NOT NULL) AS result_ready
            FROM royan_lab_orders o
            WHERE o.patient_id = %(p)s AND o.external_source IS NULL AND COALESCE(o.status, '') <> 'cancelled'
              AND o.ordered_at > now() - interval '120 days'
            UNION ALL
            SELECT 'royan_radiology_orders', r.id, 'radiology', r.test_name, COALESCE(r.ordered_at, r.created_at),
                   r.status, (r.status IN ('reported', 'completed') AND COALESCE(r.impression, r.report, r.findings) IS NOT NULL)
            FROM royan_radiology_orders r
            WHERE r.patient_id = %(p)s AND r.external_source IS NULL AND COALESCE(r.status, '') <> 'cancelled'
              AND COALESCE(r.ordered_at, r.created_at) > now() - interval '120 days'
            ORDER BY ordered_at DESC LIMIT 60""", {"p": patient_id})
    with access.scoped_tx(ctx) as conn:
        tracked = {(r["source_table"], int(r["source_id"])) for r in q(conn, """
            SELECT source_table, source_id FROM clinical_investigations
            WHERE patient_id = %s AND organisation_id = %s AND facility_id = %s AND source_id IS NOT NULL""",
            (patient_id, ctx["organisation_id"], ctx["facility_id"]))}
    for r in rows:
        r["tracked"] = (r["source_table"], int(r["source_id"])) in tracked
    return {"orders": rows}


def _lab_summary(r: Dict[str, Any]) -> str:
    if (r.get("result_summary") or "").strip():
        return r["result_summary"].strip()
    lines = []
    for a in ((r.get("result_data") or {}).get("analytes") or []):
        v = f"{a.get('name')}: {a.get('observed_value', '')} {a.get('unit') or ''}".strip()
        lines.append(f"{v} ({a['reference_range']})" if a.get("reference_range") else v)
    return "; ".join(lines) or f"Result ready at {client_name()}'s laboratory"


def sync_results(ctx: Dict[str, Any]) -> int:
    """Complete the follow-up's Royan tests whose results are ready. Returns how many were completed."""
    from src.services import clinical_access as access
    from src.services import clinical_followup as cf
    with access.scoped_tx(ctx) as conn:
        open_ = q(conn, """SELECT id, source_table, source_id FROM clinical_investigations
                           WHERE organisation_id = %s AND facility_id = %s AND source_id IS NOT NULL
                             AND source_table IN ('royan_lab_orders', 'royan_radiology_orders')
                             AND status NOT IN ('finalised', 'cancelled')""", (ctx["organisation_id"], ctx["facility_id"]))
    if not open_:
        return 0
    lab_ids = [int(r["source_id"]) for r in open_ if r["source_table"] == "royan_lab_orders"]
    rad_ids = [int(r["source_id"]) for r in open_ if r["source_table"] == "royan_radiology_orders"]
    ready: Dict[tuple, Dict[str, Any]] = {}
    with tx() as conn:
        for r in q(conn, """SELECT o.id, x.result_summary, x.result_data, x.interpretation
                            FROM royan_lab_orders o
                            JOIN LATERAL (SELECT * FROM royan_lab_results y WHERE y.lab_order_id = o.id AND y.verified_at IS NOT NULL
                                          ORDER BY y.verified_at DESC, y.id DESC LIMIT 1) x ON TRUE
                            WHERE o.id = ANY(%s) AND o.status = 'resulted'""", (lab_ids or [0],)):
            ready[("royan_lab_orders", int(r["id"]))] = {"result_summary": _lab_summary(r), "interpretation": r.get("interpretation"), "from": "royan_lab"}
        for r in q(conn, """SELECT id, impression, report, findings FROM royan_radiology_orders
                            WHERE id = ANY(%s) AND status IN ('reported', 'completed')
                              AND COALESCE(impression, report, findings) IS NOT NULL""", (rad_ids or [0],)):
            text = (r.get("impression") or "").strip() or (r.get("report") or "").strip() or (r.get("findings") or "").strip()
            ready[("royan_radiology_orders", int(r["id"]))] = {"result_summary": text, "from": "scancare"}
    done = 0
    for inv in open_:
        data = ready.get((inv["source_table"], int(inv["source_id"])))
        if not data:
            continue
        with access.scoped_tx(ctx) as conn:
            still = q1(conn, "SELECT status FROM clinical_investigations WHERE id = %s FOR UPDATE", (inv["id"],))
            if still and still["status"] not in ("finalised", "cancelled"):
                cf.enter_result(conn, ctx, int(inv["id"]), data, finalise=True)
                done += 1
    return done


def sync_all_results() -> int:
    """sync_results for every active follow-up facility, in the background (client, 2 Jan 2027): a Royan result verified
    while nobody had the follow-up pages open left its follow-up waiting, so the doctor was never told it was ready."""
    import logging
    with tx() as conn:
        facilities = q(conn, "SELECT organisation_id, id AS facility_id FROM clinical_facilities WHERE status = 'active'")
    done = 0
    for f in facilities:
        try:
            done += sync_results({"organisation_id": f["organisation_id"], "facility_id": f["facility_id"], "user_id": None})
        except Exception:
            logging.exception("urology: syncing Royan results failed for facility %s", f["facility_id"])
    return done


# ─── The doctor is emailed when a follow-up is ready for review (the minutes: "email notifications for now") ──────
def email_doctors() -> Dict[str, int]:
    """Email each follow-up's owner once when every required result is final, or a final result was amended. No
    patient name in the email: the hospital number and the follow-up's title."""
    import logging
    from src.fin.db import ex
    from src.services.messaging import send_email
    with tx() as conn:
        rows = q(conn, """SELECT n.id, n.event_type, n.title, u.email, p.mrn, COALESCE(NULLIF(e.title, ''), 'Follow-up') AS episode
                          FROM clinical_notifications n
                          JOIN royan_users u ON u.id = n.recipient_user_id
                          JOIN clinical_followup_episodes e ON n.entity_type = 'episode' AND e.id = n.entity_id
                          JOIN royan_patients p ON p.id = e.patient_id
                          WHERE n.event_type IN ('all_results_ready', 'review_required') AND n.sent_at IS NULL
                            AND n.created_at > now() - interval '2 days' AND position('@' IN COALESCE(u.email, '')) > 1
                          ORDER BY n.id LIMIT 50""")
    sent = failed = 0
    for r in rows:
        body = (f"A urology follow-up is ready for your review.\n\nHospital number: {r['mrn']}\nFollow-up: {r['episode']}\n"
                f"Why: {r['title']}\n\nOpen Roy: Urology > Follow-up & stents > Ready for review.")
        try:
            send_email(r["email"], f"Urology follow-up ready for review ({r['mrn']})", body)
        except ValueError:             # email is not set up on this server: nothing to try until it is
            break
        except Exception as exc:       # the server refused: tried again on the next round
            failed += 1
            logging.warning("urology: email to the doctor failed for notification %s: %s", r["id"], exc)
            continue
        with tx() as conn:
            ex(conn, """UPDATE clinical_notifications SET sent_at = now(),
                            delivery_status = CASE WHEN delivery_status = 'acknowledged' THEN delivery_status ELSE 'sent' END
                        WHERE id = %s""", (r["id"],))
        sent += 1
    return {"sent": sent, "failed": failed}
