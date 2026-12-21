"""
hospital_ops.py — Patient flow and clinical activity KPIs for the hospital dashboard.

All functions are safe: they query live royan_* tables and return zeros / empty
structures if the table is empty or a query fails — no 500 errors propagate upward.
"""
from __future__ import annotations

import logging
from datetime import datetime, date, timedelta, timezone
from typing import Any, Dict, List, Optional

from ..db import db
from ..cache import ttl_cache

logger = logging.getLogger("hospital_ops")

# Type alias kept simple for readability
DBClient = Any

# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

def _today_iso() -> str:
    return date.today().isoformat()


def _parse_minutes(interval_str: Optional[str]) -> float:
    """
    Convert a Postgres INTERVAL string like '00:23:14' or '23 minutes 14 seconds'
    to total minutes (float). Returns 0.0 on parse failure.
    """
    if not interval_str:
        return 0.0
    try:
        # PostgreSQL returns interval as string e.g. '00:23:14'
        parts = str(interval_str).split(":")
        if len(parts) == 3:
            h, m, s = int(parts[0]), int(parts[1]), float(parts[2])
            return round(h * 60 + m + s / 60, 1)
    except Exception:
        pass
    return 0.0


# ─────────────────────────────────────────────────────────────────────────────
# Patient Flow KPIs
# ─────────────────────────────────────────────────────────────────────────────

# One definition of "on the queue", used by every queue count in the system (walkthrough, 10 Dec 2026: the ROY
# Workstation said "5 on the queue, 1 at lab", the patient register "2 waiting", while Queue & Flow showed nobody).
# It is exactly the rule Queue & Flow lists by (routers/queue_clinical.py list_encounters with active_only,
# exclude_inpatients and within_hours=24): a visit made in this system, not discharged, opened TODAY, and not an
# admitted patient (registered as inpatient, or in a bed). Visits older than that are counted apart as "left open from
# earlier days" - they are not on anyone's queue, so they must not inflate it.
# The queue starts fresh every day at midnight, Lagos (client, 18 Dec 2026: yesterday's patients were still on it). Only
# somebody who came in during the last six hours stays across midnight, so a patient waiting at 12 is not dropped.
QUEUE_START_SQL = "LEAST(date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos', now() - interval '6 hours')"


def queue_start() -> datetime:
    now = datetime.now(timezone(timedelta(hours=1)))
    return min(now.replace(hour=0, minute=0, second=0, microsecond=0), now - timedelta(hours=6))


# A patient who went home until a result is out is on nobody's queue; when they come back their place counts from then.
_NATIVE_OPEN = """e.external_source IS NULL AND e.status <> 'discharged'
    AND e.results_plan IS DISTINCT FROM 'returning'"""
_SINCE = "COALESCE(e.results_returned_at, e.created_at)"
_NOT_INPATIENT = """COALESCE(e.encounter_type, '') <> 'inpatient'
    AND NOT EXISTS (SELECT 1 FROM public.royan_beds b WHERE b.current_patient_id = e.patient_id)"""
LIVE_QUEUE_SQL = f"""{_NATIVE_OPEN} AND {_SINCE} >= {QUEUE_START_SQL} AND {_NOT_INPATIENT}"""
LEFT_OPEN_SQL = f"""{_NATIVE_OPEN} AND {_SINCE} < {QUEUE_START_SQL} AND {_NOT_INPATIENT}"""

WAITING_STATUSES = ("patient_registered", "triaged", "nurse_assessment", "called")      # before the doctor
SERVICE_STATUSES = ("awaiting_results", "pharmacy_dispensing", "billing_pending")  # after the doctor
# Waiting for a result, a patient is not in anybody's queue: they join it again when it is out (client, 21 Dec 2026)
ON_QUEUE_SQL = f"{LIVE_QUEUE_SQL} AND e.status <> 'lab_ordered'"


@ttl_cache(ttl_seconds=30, ignore_kwargs=("client",), tags=("hospital", "patient_flow", "executive"))
def get_patient_flow_kpis(client: DBClient = db) -> Dict[str, Any]:
    """
    Live patient flow, counted from the same visits Queue & Flow lists (LIVE_QUEUE_SQL above).

    Returns:
        patients_waiting        — on the queue before the doctor (registered, triaged, with the nurse, called)
        active_consultations    — with the doctor now
        in_services             — results back, at the pharmacy or at the cashier
        waiting_results         — today's patients whose tests are not out yet: not on the queue until they are
        on_queue                — all of the above (= the number of rows on Queue & Flow)
        carried_over            — visits left open from earlier days (not on the queue; someone should close them)
        patients_seen_today     — discharged today (Lagos day)
        avg_wait_minutes        — mean minutes from arrival to triage, today
        total_encounters_today  — all visits opened today
    waiting + consulting + in_services = on_queue, always.
    """
    result = {
        "patients_waiting":       0,
        "active_consultations":   0,
        "in_services":            0,
        "on_queue":               0,
        "waiting_results":        0,
        "carried_over":           0,
        "patients_seen_today":    0,
        "avg_wait_minutes":       0.0,
        "total_encounters_today": 0,
    }
    conn = db.pool.getconn()
    try:
        cur = conn.cursor()
        cur.execute(f"""
            WITH t AS (SELECT (now() AT TIME ZONE 'Africa/Lagos')::date AS d)
            SELECT
                COUNT(*) FILTER (WHERE {LIVE_QUEUE_SQL} AND e.status = ANY(%(w)s)),
                COUNT(*) FILTER (WHERE {LIVE_QUEUE_SQL} AND e.status = 'consulting'),
                COUNT(*) FILTER (WHERE {LIVE_QUEUE_SQL} AND e.status = ANY(%(s)s)),
                COUNT(*) FILTER (WHERE {ON_QUEUE_SQL}),
                COUNT(*) FILTER (WHERE {LEFT_OPEN_SQL}),
                COUNT(*) FILTER (WHERE e.status = 'discharged' AND (e.discharge_at AT TIME ZONE 'Africa/Lagos')::date = t.d),
                COUNT(*) FILTER (WHERE (e.created_at AT TIME ZONE 'Africa/Lagos')::date = t.d),
                ROUND(EXTRACT(EPOCH FROM AVG(e.triage_at - e.created_at) FILTER (
                    WHERE e.triage_at IS NOT NULL AND (e.created_at AT TIME ZONE 'Africa/Lagos')::date = t.d)) / 60.0, 1),
                COUNT(*) FILTER (WHERE {LIVE_QUEUE_SQL} AND e.status = 'lab_ordered')
            FROM public.royan_encounters e, t
            WHERE e.external_source IS NULL
        """, {"w": list(WAITING_STATUSES), "s": list(SERVICE_STATUSES)})
        row = cur.fetchone()
        if row:
            (result["patients_waiting"], result["active_consultations"], result["in_services"], result["on_queue"],
             result["carried_over"], result["patients_seen_today"], result["total_encounters_today"]) = (int(v or 0) for v in row[:7])
            result["avg_wait_minutes"] = float(row[7] or 0.0)
            result["waiting_results"] = int(row[8] or 0)
    except Exception as exc:
        logger.warning(f"get_patient_flow_kpis: SQL query failed ({exc})")
    finally:
        db.pool.putconn(conn)

    return result


# ─────────────────────────────────────────────────────────────────────────────
# Queue by Department
# ─────────────────────────────────────────────────────────────────────────────

@ttl_cache(ttl_seconds=30, ignore_kwargs=("client",), tags=("hospital", "queue", "executive"))
def get_queue_by_department(client: DBClient = db) -> List[Dict[str, Any]]:
    """
    The live queue (LIVE_QUEUE_SQL) by department, busiest first:
        [{"department": "OPD", "waiting": 4, "consulting": 2, "in_services": 1}, ...]
    """
    conn = db.pool.getconn()
    rows = []
    try:
        cur = conn.cursor()
        cur.execute(f"""
            SELECT
                COALESCE(e.department, 'OPD') AS department,
                COUNT(*) FILTER (WHERE e.status = ANY(%(w)s)) AS waiting,
                COUNT(*) FILTER (WHERE e.status = 'consulting') AS consulting,
                COUNT(*) FILTER (WHERE e.status = ANY(%(s)s)) AS in_services
            FROM public.royan_encounters e
            WHERE {ON_QUEUE_SQL}
            GROUP BY 1
            ORDER BY waiting DESC
            LIMIT 100
        """, {"w": list(WAITING_STATUSES), "s": list(SERVICE_STATUSES)})
        rows = cur.fetchall()
    except Exception as exc:
        logger.warning(f"get_queue_by_department: SQL query failed ({exc})")
    finally:
        db.pool.putconn(conn)

    return [
        {"department": row[0], "waiting": int(row[1] or 0), "consulting": int(row[2] or 0), "in_services": int(row[3] or 0)}
        for row in rows
    ]


# ─────────────────────────────────────────────────────────────────────────────
# Daily Clinical Stats
# ─────────────────────────────────────────────────────────────────────────────

@ttl_cache(ttl_seconds=60, ignore_kwargs=("client",), tags=("hospital", "clinical_stats"))
def get_daily_clinical_stats(client: DBClient = db) -> Dict[str, Any]:
    """
    Appointments, lab orders, and prescriptions for today.

    Only counts native system records (external_source IS NULL) for the pending
    counters — Hope-imported historical lab orders/prescriptions were bulk
    loaded still sitting in 'ordered'/'pending' status (their real historical
    outcome was never migrated), so without this filter these counters showed
    six-figure all-time totals instead of the live operational backlog.

    Returns:
        appointments_today  — confirmed or arrived appointments
        lab_orders_pending  — native lab orders in 'ordered' or 'sample_collected' state
        prescriptions_pending — native prescriptions awaiting dispensing
    """
    today = _today_iso()
    result = {
        "appointments_today":    0,
        "lab_orders_pending":    0,
        "prescriptions_pending": 0,
    }

    try:
        appt_resp = (
            client.table("royan_appointments")
            .select("id", count="exact")
            .in_("status", ["confirmed", "arrived"])
            .gte("booked_at", today + "T00:00:00")
            .lt("booked_at",  today + "T23:59:59")
            .execute()
        )
        result["appointments_today"] = appt_resp.count or 0
    except Exception as exc:
        logger.debug(f"get_daily_clinical_stats: appointments query failed ({exc})")

    try:
        lab_resp = (
            client.table("royan_lab_orders")
            .select("id", count="exact")
            .in_("status", ["ordered", "sample_collected", "processing"])
            .is_("external_source", None)
            .execute()
        )
        result["lab_orders_pending"] = lab_resp.count or 0
    except Exception as exc:
        logger.debug(f"get_daily_clinical_stats: lab_orders query failed ({exc})")

    try:
        rx_resp = (
            client.table("royan_prescriptions")
            .select("id", count="exact")
            .eq("status", "pending")
            .is_("external_source", None)
            .execute()
        )
        result["prescriptions_pending"] = rx_resp.count or 0
    except Exception as exc:
        logger.debug(f"get_daily_clinical_stats: prescriptions query failed ({exc})")

    return result


# ─────────────────────────────────────────────────────────────────────────────
# Patient Flow by Hour (for chart)
# ─────────────────────────────────────────────────────────────────────────────

@ttl_cache(ttl_seconds=60, ignore_kwargs=("client",), tags=("hospital", "patient_flow_chart"))
def get_patient_flow_by_hour(client: DBClient = db) -> List[Dict[str, Any]]:
    """
    Encounters created per hour today (for the Patient Flow chart).

    Returns 24 slots from 00 → 23:
        [{"hour": "08:00", "patients": 3}, ...]
    """
    today = _today_iso()
    buckets: Dict[int, int] = {h: 0 for h in range(24)}

    try:
        resp = (
            client.table("royan_encounters")
            .select("created_at")
            .gte("created_at", today + "T00:00:00")
            .lt("created_at",  today + "T23:59:59")
            .limit(2000)
            .execute()
        )
        for r in (resp.data or []):
            try:
                dt = datetime.fromisoformat(str(r["created_at"]).replace("Z", "+00:00"))
                buckets[dt.hour] += 1
            except Exception:
                pass
    except Exception as exc:
        logger.debug(f"get_patient_flow_by_hour: query failed ({exc})")

    return [{"hour": f"{h:02d}:00", "patients": buckets[h]} for h in range(24)]


# ─────────────────────────────────────────────────────────────────────────────
# Clinical Tool Handlers (used by tool_registry for Roy context)
# ─────────────────────────────────────────────────────────────────────────────

@ttl_cache(ttl_seconds=20, ignore_kwargs=("client",), tags=("hospital", "encounters"))
def get_active_encounters(limit: int = 20, client: DBClient = db) -> List[Dict[str, Any]]:
    """Return open encounter rows for Roy to surface to doctors/nurses."""
    try:
        resp = (
            client.table("royan_encounters")
            .select("id,patient_id,status,department,chief_complaint,consulting_doctor,created_at,triage_at,queue_number,nurse_done_at")
            .neq("status", "discharged")
            .is_("external_source", None)
            .order("created_at", desc=False)
            .limit(limit)
            .execute()
        )
        return resp.data or []
    except Exception as exc:
        logger.debug(f"get_active_encounters: query failed ({exc})")
        return []


@ttl_cache(ttl_seconds=20, ignore_kwargs=("client",), tags=("hospital", "lab_orders"))
def get_pending_lab_orders(limit: int = 20, client: DBClient = db) -> List[Dict[str, Any]]:
    """Return lab orders pending processing — for DocRoy and LabRoy."""
    try:
        resp = (
            client.table("royan_lab_orders")
            .select("id,patient_id,encounter_id,test_name,status,ordered_at,ordered_by")
            .in_("status", ["ordered", "sample_collected", "processing"])
            .order("ordered_at", desc=False)
            .limit(limit)
            .execute()
        )
        return resp.data or []
    except Exception as exc:
        logger.debug(f"get_pending_lab_orders: query failed ({exc})")
        return []


@ttl_cache(ttl_seconds=20, ignore_kwargs=("client",), tags=("hospital", "prescriptions"))
def get_pending_prescriptions(limit: int = 20, client: DBClient = db) -> List[Dict[str, Any]]:
    """Return prescriptions awaiting dispensing — for PharmRoy."""
    try:
        resp = (
            client.table("royan_prescriptions")
            .select("id,patient_id,encounter_id,drug_name,dosage,quantity,status,prescribed_at,prescribed_by")
            .eq("status", "pending")
            .order("prescribed_at", desc=False)
            .limit(limit)
            .execute()
        )
        return resp.data or []
    except Exception as exc:
        logger.debug(f"get_pending_prescriptions: query failed ({exc})")
        return []


@ttl_cache(ttl_seconds=30, ignore_kwargs=("client",), tags=("hospital", "beds"))
def get_bed_status(client: DBClient = db) -> List[Dict[str, Any]]:
    """Return ward bed occupancy summary — for NurseRoy and admin."""
    try:
        resp = (
            client.table("royan_beds")
            .select("id,ward_id,bed_number,status,current_patient_id")
            .order("ward_id")
            .limit(200)
            .execute()
        )
        rows = resp.data or []
    except Exception as exc:
        logger.debug(f"get_bed_status: query failed ({exc})")
        return []

    ward_map: Dict[str, Dict[str, int]] = {}
    for r in rows:
        wid = str(r.get("ward_id") or "unknown")
        if wid not in ward_map:
            ward_map[wid] = {"total": 0, "occupied": 0, "available": 0}
        ward_map[wid]["total"] += 1
        if r.get("status") == "occupied":
            ward_map[wid]["occupied"] += 1
        else:
            ward_map[wid]["available"] += 1

    return [{"ward_id": wid, **counts} for wid, counts in ward_map.items()]


def get_patient_record(identifier: str, client: DBClient = db) -> Dict[str, Any]:
    """Resolve a patient by MRN or name fragment and return a Roy-facing
    summary — demographics, active encounter, and open clinical items.

    This is the tool `getActiveEncounters` (list of currently-open encounters)
    could never answer: "pull up patient X" needs to search the FULL patient
    roster, not just who happens to be mid-visit right now. Not cached —
    a stale "patient not found" would be worse than an extra query.
    """
    term = (identifier or "").strip()
    if not term:
        return {"found": False, "query": identifier, "message": "No patient name or MRN was given."}

    try:
        # MRN is the unambiguous fast path — exact match, case-insensitive.
        exact = (
            client.table("royan_patients")
            .select("id,mrn,first_name,last_name,date_of_birth,gender,phone,hmo_provider,hmo_id")
            .ilike("mrn", term)
            .limit(1)
            .execute()
        )
        matches = exact.data or []
        if not matches:
            # The hospital-wide ranked search (exact phone / full name first, then every word matching), so the
            # right patient isn't cut off by newer registrations with a similar name (6 Dec 2026).
            from src.routers.patient_registration import _search_patients_by_term
            matches = _search_patients_by_term(term, 5)
    except Exception as exc:
        logger.warning(f"get_patient_record({identifier!r}): search failed ({exc})")
        return {"found": False, "query": identifier, "message": "Patient search failed due to a system error."}

    if not matches:
        return {"found": False, "query": identifier, "message": f"No patient matching '{identifier}' was found in the system."}

    if len(matches) > 1:
        return {
            "found": False,
            "query": identifier,
            "message": f"Multiple patients match '{identifier}' — ask the user to confirm which one by MRN.",
            "candidates": [
                {"mrn": m.get("mrn"), "name": f"{m.get('first_name', '')} {m.get('last_name', '')}".strip()}
                for m in matches
            ],
        }

    patient = matches[0]
    patient_id = patient.get("id")
    mrn = patient.get("mrn")
    name = f"{patient.get('first_name', '')} {patient.get('last_name', '')}".strip()

    active_encounter = None
    notes_count = 0
    active_prescriptions: List[str] = []
    pending_labs: List[str] = []
    try:
        enc = (
            client.table("royan_encounters")
            .select("id,status,department,encounter_type,chief_complaint,created_at")
            .eq("patient_id", patient_id)
            .neq("status", "discharged")
            .is_("external_source", None)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        if enc.data:
            active_encounter = enc.data[0]
    except Exception as exc:
        logger.debug(f"get_patient_record: active encounter lookup failed ({exc})")

    try:
        notes = client.table("royan_encounter_notes").select("id", count="exact").eq("patient_id", patient_id).execute()
        notes_count = notes.count or 0
    except Exception as exc:
        logger.debug(f"get_patient_record: notes count failed ({exc})")

    try:
        rx = (
            client.table("royan_prescriptions")
            .select("drug_name")
            .eq("patient_id", patient_id)
            .in_("status", ["pending", "partially_dispensed"])
            .limit(10)
            .execute()
        )
        active_prescriptions = [r.get("drug_name") for r in (rx.data or []) if r.get("drug_name")]
    except Exception as exc:
        logger.debug(f"get_patient_record: prescriptions lookup failed ({exc})")

    try:
        labs = (
            client.table("royan_lab_orders")
            .select("test_name")
            .eq("patient_id", patient_id)
            .in_("status", ["ordered", "sample_collected", "processing"])
            .limit(10)
            .execute()
        )
        pending_labs = [r.get("test_name") for r in (labs.data or []) if r.get("test_name")]
    except Exception as exc:
        logger.debug(f"get_patient_record: lab orders lookup failed ({exc})")

    return {
        "found": True,
        "patient_id": patient_id,
        "mrn": mrn,
        "name": name,
        "date_of_birth": patient.get("date_of_birth"),
        "gender": patient.get("gender"),
        "phone": patient.get("phone"),
        "hmo_provider": patient.get("hmo_provider"),
        "active_encounter": active_encounter,
        "clinical_notes_count": notes_count,
        "active_prescriptions": active_prescriptions,
        "pending_lab_orders": pending_labs,
        "profile_url": f"/hospital/patients/{mrn}" if mrn else None,
    }


@ttl_cache(ttl_seconds=60, ignore_kwargs=("client",), tags=("hospital", "encounters"))
def get_patient_by_id(patient_id: int, client: DBClient = db) -> Optional[Dict[str, Any]]:
    """Cached patient lookup by ID — prevents N×1 DB calls in notification/encounter enrichment."""
    try:
        resp = (
            client.table("royan_patients")
            .select("id,first_name,last_name,phone,mrn")
            .eq("id", patient_id)
            .limit(1)
            .execute()
        )
        rows = resp.data or []
        return rows[0] if rows else None
    except Exception as exc:
        logger.debug(f"get_patient_by_id({patient_id}): query failed ({exc})")
        return None
