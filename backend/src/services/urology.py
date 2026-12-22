"""The urology department (client, 22 Dec 2026). Urology runs like Scancare: the same Royan number for every patient,
with a urology tag on those registered through urology (royan_patients.registered_entity = 'UROLOGY'); its own bills
(URB-) and receipts (URR-), posted to its own company in Roy Books (code CLF, called Urology, migration 367); and the
follow-up of investigations and stents (the follow-up module, services/clinical_followup).

A visit is urology's when it is at the Urology clinic (royan_encounters.clinic_specialty). A service is urology's when
the price list says so (royan_service_catalog.company = 'UROLOGY'): its consultations and procedures. Lab tests stay
with the Royan laboratory, scans with Scancare, drugs with the pharmacy (services/stage_billing.split_companies).
"""
from __future__ import annotations

from typing import Any, Dict, List

from src.fin.db import q, q1, tx

CLINIC = "Urology"
ENTITY = "UROLOGY"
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
               e.clinic_specialty, COALESCE(s.full_name, e.consulting_doctor) AS doctor_name,
               p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.gender, p.date_of_birth, p.phone,
               COALESCE(p.registered_entity, 'ROYAN') AS registered_entity, h.name AS hmo_name,
               COALESCE(m.billed, 0) AS billed, COALESCE(m.paid, 0) AS paid, COALESCE(m.bills, 0) AS bills
        FROM royan_encounters e
        JOIN royan_patients p ON p.id = e.patient_id
        LEFT JOIN royan_staff s ON s.id = e.doctor_id
        LEFT JOIN royan_hmos h ON h.id = e.payer_hmo_id
        LEFT JOIN LATERAL (
            SELECT count(*) AS bills, SUM(b.subtotal - COALESCE(b.discount, 0)) AS billed,
                   SUM((SELECT COALESCE(SUM(y.amount), 0) FROM royan_payments y
                        WHERE y.billing_id = b.id AND COALESCE(y.status, 'posted') <> 'void')) AS paid
            FROM royan_billing b WHERE b.encounter_id = e.id AND b.entity = 'UROLOGY' AND b.status <> 'void'
        ) m ON TRUE
        WHERE e.clinic_specialty ILIKE 'urolog%%' AND e.external_source IS NULL
          AND ((e.created_at AT TIME ZONE 'Africa/Lagos')::date = {_TODAY}
               OR (e.created_at > now() - interval '48 hours' AND COALESCE(e.status, '') NOT IN ('discharged', 'cancelled')))
        ORDER BY e.created_at""")


def money(conn) -> Dict[str, float]:
    """Urology's bills today: billed, taken (receipts today on urology bills) and what is still owed on its open bills."""
    r = q1(conn, f"""
        SELECT (SELECT COALESCE(SUM(subtotal - COALESCE(discount, 0)), 0) FROM royan_billing
                 WHERE entity = 'UROLOGY' AND status <> 'void' AND external_source IS NULL
                   AND (billed_at AT TIME ZONE 'Africa/Lagos')::date = {_TODAY}) AS billed_today,
               (SELECT COALESCE(SUM(y.amount), 0) FROM royan_payments y JOIN royan_billing b ON b.id = y.billing_id
                 WHERE b.entity = 'UROLOGY' AND COALESCE(y.status, 'posted') <> 'void' AND y.payment_method NOT IN ('waiver', 'hmo')
                   AND (y.received_at AT TIME ZONE 'Africa/Lagos')::date = {_TODAY}) AS taken_today,
               (SELECT COALESCE(SUM(GREATEST(COALESCE(b.patient_balance, 0) - COALESCE((SELECT SUM(y.amount) FROM royan_payments y
                        WHERE y.billing_id = b.id AND COALESCE(y.status, 'posted') <> 'void'), 0), 0)), 0)
                  FROM royan_billing b WHERE b.entity = 'UROLOGY' AND b.status IN ('pending', 'partial')
                   AND b.external_source IS NULL) AS owed,
               (SELECT count(*) FROM royan_billing WHERE entity = 'UROLOGY' AND status IN ('pending', 'partial')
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


def today(ctx: Dict[str, Any]) -> Dict[str, Any]:
    from src.services import clinical_access as access
    with tx() as conn:
        rows = visits(conn)
        cash = money(conn)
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
