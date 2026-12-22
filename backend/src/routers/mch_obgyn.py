"""
MCH / OB-GYN Router — RoyanHealth / Royan Hospital
=====================================================
Antenatal care registration, visit records, partograph, delivery,
newborn assessment, and immunisation scheduling.
VistA Reference: Women's Health / Obstetrics module.

Endpoints:
  POST   /mch/anc                                  – Register ANC patient
  GET    /mch/anc                                  – List ANC registrations
  GET    /mch/anc/{anc_id}                         – ANC record detail
  PATCH  /mch/anc/{anc_id}                         – Update ANC record

  POST   /mch/anc/{anc_id}/visits                  – Log ANC visit
  GET    /mch/anc/{anc_id}/visits                  – List visits for ANC record

  POST   /mch/anc/{anc_id}/partograph              – Record partograph entry
  GET    /mch/anc/{anc_id}/partograph              – Get partograph entries

  POST   /mch/anc/{anc_id}/delivery                – Record delivery
  GET    /mch/anc/{anc_id}/delivery                – Get delivery record

  POST   /mch/delivery/{delivery_id}/newborn       – Newborn assessment
  GET    /mch/delivery/{delivery_id}/newborn       – Get newborn assessments

  POST   /mch/patients/{patient_id}/immunisation   – Log immunisation dose
  GET    /mch/patients/{patient_id}/immunisation   – Immunisation history
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.cache import invalidate_cache_tags
from src.db import db, audit_event
from src.middleware import verify_jwt
from src.constants import (
    TABLE_ANC_RECORDS,
    TABLE_ANC_VISITS,
    TABLE_PARTOGRAPH,
    TABLE_DELIVERY_RECORDS,
    TABLE_NEWBORN_ASSESSMENT,
    TABLE_IMMUNISATION,
    TABLE_VACCINE_SCHEDULE,
    TABLE_PATIENTS,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/mch", tags=["MCH / OB-GYN"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class ANCCreate(BaseModel):
    patient_id: int
    encounter_id: Optional[int] = None
    gravida: Optional[int] = None          # number of pregnancies
    para: Optional[int] = None             # number of deliveries
    lmp: Optional[str] = None             # last menstrual period (ISO date)
    edd: Optional[str] = None             # expected delivery date (ISO date)
    gestational_age_weeks: Optional[int] = None
    blood_group: Optional[str] = None
    rhesus: Optional[str] = None           # positive | negative
    hiv_status: Optional[str] = None       # negative | positive | unknown
    hbsag: Optional[str] = None            # negative | positive | unknown
    syphilis: Optional[str] = None         # negative | positive | unknown
    malaria_prophylaxis: bool = False
    tetanus_toxoid: bool = False
    iron_folic_acid: bool = False
    risk_factors: Optional[str] = None
    referred_from: Optional[str] = None
    notes: Optional[str] = None
    genotype: Optional[str] = None
    partner_genotype: Optional[str] = None
    height_cm: Optional[float] = None
    obstetric_history: Optional[str] = None
    medical_history: Optional[str] = None
    surgical_history: Optional[str] = None
    family_history: Optional[str] = None
    allergies: Optional[str] = None
    delivery_plan: Optional[str] = None
    booked_on: Optional[str] = None

    model_config = {"extra": "ignore"}


class ANCUpdate(BaseModel):
    """Everything on the pregnancy can be put right. A field sent empty (null) is cleared."""
    gravida: Optional[int] = None
    para: Optional[int] = None
    lmp: Optional[str] = None
    referred_from: Optional[str] = None
    genotype: Optional[str] = None
    partner_genotype: Optional[str] = None
    height_cm: Optional[float] = None
    obstetric_history: Optional[str] = None
    medical_history: Optional[str] = None
    surgical_history: Optional[str] = None
    family_history: Optional[str] = None
    allergies: Optional[str] = None
    delivery_plan: Optional[str] = None
    booked_on: Optional[str] = None
    gestational_age_weeks: Optional[int] = None
    edd: Optional[str] = None
    blood_group: Optional[str] = None
    rhesus: Optional[str] = None
    hiv_status: Optional[str] = None
    hbsag: Optional[str] = None
    syphilis: Optional[str] = None
    malaria_prophylaxis: Optional[bool] = None
    tetanus_toxoid: Optional[bool] = None
    iron_folic_acid: Optional[bool] = None
    risk_factors: Optional[str] = None
    notes: Optional[str] = None
    status: Optional[str] = None           # active | delivered | miscarriage | referred | closed

    model_config = {"extra": "ignore"}


class ANCVisitCreate(BaseModel):
    visit_date: Optional[str] = None       # ISO date
    gestational_age_weeks: Optional[int] = None
    weight_kg: Optional[float] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    fundal_height_cm: Optional[float] = None
    fetal_heart_rate: Optional[int] = None
    presentation: Optional[str] = None    # cephalic | breech | transverse
    engagement: Optional[str] = None      # engaged | not engaged
    oedema: bool = False
    proteinuria: bool = False
    urine_glucose: Optional[str] = None
    haemoglobin: Optional[float] = None
    malaria_rapid_test: Optional[str] = None   # negative | positive
    drugs_given: Optional[str] = None
    counselling_given: Optional[str] = None
    next_visit_date: Optional[str] = None
    clinician_id: Optional[str] = None
    notes: Optional[str] = None
    # Item 3.2: the hospital visit this ANC visit was recorded on (default: the mother's open visit)
    encounter_id: Optional[int] = None

    model_config = {"extra": "ignore"}


class PartographEntry(BaseModel):
    recorded_at: Optional[str] = None     # ISO datetime (defaults to now)
    cervical_dilation_cm: Optional[float] = Field(None, ge=0, le=10)
    fetal_heart_rate: Optional[int] = None
    contractions_per_10min: Optional[int] = Field(None, ge=0, le=5)
    contraction_duration_sec: Optional[int] = None
    liquor: Optional[str] = None          # C=clear | M=meconium | B=blood | A=absent
    moulding: Optional[str] = None        # 0 | + | ++ | +++
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    pulse: Optional[int] = None
    temperature: Optional[float] = None
    urine_output_ml: Optional[int] = None
    oxytocin_units: Optional[float] = None
    analgesics_given: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class DeliveryRecord(BaseModel):
    delivery_date: Optional[str] = None    # ISO date
    delivery_time: Optional[str] = None    # HH:MM
    mode_of_delivery: str = "svd"          # svd | assisted | cs | breech
    indication: Optional[str] = None       # reason for cs/assisted
    duration_of_labour_hours: Optional[float] = None
    blood_loss_ml: Optional[float] = None
    placenta_complete: bool = True
    perineal_tear: Optional[str] = None    # none | 1st | 2nd | 3rd | 4th
    episiotomy: bool = False
    maternal_complications: Optional[str] = None
    anaesthesia_type: Optional[str] = None
    attending_clinician: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class NewbornAssessment(BaseModel):
    sex: Optional[str] = None              # male | female | indeterminate
    birth_weight_kg: Optional[float] = None
    length_cm: Optional[float] = None
    head_circumference_cm: Optional[float] = None
    apgar_1min: Optional[int] = Field(None, ge=0, le=10)
    apgar_5min: Optional[int] = Field(None, ge=0, le=10)
    apgar_10min: Optional[int] = Field(None, ge=0, le=10)
    gestational_age_at_birth: Optional[int] = None
    cry_at_birth: bool = True
    resuscitation_needed: bool = False
    resuscitation_type: Optional[str] = None
    congenital_anomalies: Optional[str] = None
    eye_prophylaxis: bool = False
    vitamin_k_given: bool = False
    bcg_given: bool = False
    opv0_given: bool = False
    hbv_given: bool = False
    breast_feeding_initiated: bool = True
    notes: Optional[str] = None
    # Patient-level bio fields (not columns on royan_newborn_assessment) —
    # split onto the baby's own royan_patients row in add_newborn_assessment.
    father_name: Optional[str] = None
    place_of_birth: Optional[str] = None

    model_config = {"extra": "ignore"}


class ImmunisationRecord(BaseModel):
    vaccine_name: str = Field(..., min_length=1)
    dose_number: Optional[int] = None      # 1 | 2 | 3 | booster
    date_given: Optional[str] = None       # ISO date
    batch_number: Optional[str] = None
    site: Optional[str] = None             # LTA | RTA | LDL | oral etc.
    administered_by: Optional[str] = None
    next_due_date: Optional[str] = None
    reaction: Optional[str] = None
    notes: Optional[str] = None
    # Item 3.1: the immunisation visit the dose was given on (default: the patient's open visit) and what it is billed as
    # (default: the vaccine's mapped price-list item, royan_vaccine_service_map). service_id 0 = record only, no charge.
    encounter_id: Optional[int] = None
    service_id: Optional[int] = None
    # Given before (elsewhere, or before the system): recorded for the card only - not billed, not taken off the
    # store, not tied to today's visit (walkthrough, 9 Dec 2026).
    given_earlier: bool = False
    # Given here on an earlier day and only written down now: its payment is looked for, else it goes to the cashier.
    given_here_before: bool = False

    model_config = {"extra": "ignore"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _get_anc(anc_id: int) -> dict:
    r = db.table(TABLE_ANC_RECORDS).select("*").eq("id", anc_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"ANC record {anc_id} not found")
    return r.data[0]


def _get_delivery(delivery_id: int) -> dict:
    r = db.table(TABLE_DELIVERY_RECORDS).select("*").eq("id", delivery_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Delivery record {delivery_id} not found")
    return r.data[0]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _generate_mrn() -> str:
    """Same public.generate_mrn() RPC used by patient_registration.py and
    hope_sync.py — keeps MRN numbering consistent across every path that
    creates a royan_patients row, including a newborn's own record."""
    result = db.rpc("generate_mrn", {}).execute()
    if result.data:
        row = result.data[0]
        return row.get("generate_mrn") if isinstance(row, dict) else str(row)
    raise RuntimeError("generate_mrn() RPC returned no data")


_SEX_TO_GENDER = {"male": "male", "female": "female", "indeterminate": "other"}

_DUE_SOON_DAYS = 14  # upcoming (not yet overdue) doses due within this many days count as "due_soon"


def _as_date(v) -> Optional[date]:
    """Normalise a DB value that may come back as a date/datetime object or
    an ISO string (depends on driver/cursor path) into a plain date."""
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _compute_immunisation_status(
    dob: Optional[date],
    given: list[dict],
    schedule_rows: list[dict],
) -> tuple[list[dict], dict]:
    """Annotate schedule rows with due_date/status/date_given for one patient,
    and return an aggregate summary.

    Matching is ordinal, not a strict dose-number join: for the k-th schedule
    row of a given vaccine name (ordered by age_days), we match it to the k-th
    administered dose of that same name (ordered by date_given) if one exists.
    Schedule rows don't consistently carry dose_number, and this mirrors how a
    real paper vaccination card gets filled in — in order, not by matching an
    explicit dose index.
    """
    today = date.today()
    _norm = lambda s: (s or "").strip().lower()
    schedule_rows = sorted(schedule_rows, key=lambda r: r.get("age_days") if r.get("age_days") is not None else 0)

    by_name_given: dict[str, list[dict]] = {}
    for g in sorted(given, key=lambda r: r.get("date_given") or ""):
        if g.get("vaccine_name"):
            by_name_given.setdefault(_norm(g["vaccine_name"]), []).append(g)

    given_cursor: dict[str, int] = {}
    annotated: list[dict] = []
    overdue_count = 0
    upcoming_count = 0
    # Two separate slots on purpose. These used to share one, guarded by the same
    # "is this earlier?" test over a list sorted ascending by age — so as soon as
    # a patient had any overdue dose, the oldest missed one claimed the slot and
    # nothing could ever displace it. "Next Due" then permanently showed a date
    # in the past, which is what made the roster unreadable.
    next_upcoming: Optional[dict] = None
    oldest_overdue: Optional[dict] = None

    for row in schedule_rows:
        name = _norm(row["vaccine_name"])
        idx = given_cursor.get(name, 0)
        doses_given = by_name_given.get(name, [])
        out = dict(row)

        due_date = dob + timedelta(days=row.get("age_days") or 0) if dob else None
        out["due_date"] = due_date.isoformat() if due_date else None

        if idx < len(doses_given):
            dose = doses_given[idx]
            out["status"] = "given"
            out["date_given"] = dose.get("date_given")
            out["administered"] = True
            given_cursor[name] = idx + 1
        else:
            out["date_given"] = None
            out["administered"] = False
            if due_date is None:
                out["status"] = "upcoming"
            elif due_date < today:
                out["status"] = "overdue"
                out["days_overdue"] = (today - due_date).days
                overdue_count += 1
                if oldest_overdue is None or due_date < date.fromisoformat(oldest_overdue["due_date"]):
                    oldest_overdue = {
                        "vaccine_name": row["vaccine_name"],
                        "due_date": out["due_date"],
                        "days_overdue": out["days_overdue"],
                    }
            else:
                out["status"] = "upcoming"
                # The 14-day window decides whether this counts as "due soon";
                # it must NOT decide whether we know the next due date. Gating
                # both on it meant a patient whose next dose was 3 weeks out
                # reported no next due date at all.
                if due_date <= today + timedelta(days=_DUE_SOON_DAYS):
                    upcoming_count += 1
                if next_upcoming is None or due_date < date.fromisoformat(next_upcoming["due_date"]):
                    next_upcoming = {"vaccine_name": row["vaccine_name"], "due_date": out["due_date"]}

        annotated.append(out)

    # A child with NO records at all is a different fact from a child who
    # missed doses, and conflating them is what floods this page.
    #
    # 1,190 of 1,765 under-5s here have zero immunisation rows, and 1,042 of
    # them are aged 3-5 — so nearly the whole 38-dose schedule reads as "past
    # due" for a child whose vaccines were very likely given at a government
    # clinic and simply never recorded at Royan. Reporting that as thirty
    # missed doses tells staff to chase families who have done nothing wrong,
    # and buries the children who genuinely have missed something.
    has_any_record = bool(given)

    if overdue_count and not has_any_record:
        overall_status = "no_record"
    elif overdue_count:
        overall_status = "overdue"
    elif upcoming_count:
        overall_status = "due_soon"
    elif next_upcoming:
        # Nothing to action right now, but doses remain. This used to report
        # "up_to_date", which reads as "fully vaccinated" — a green badge on a
        # child with thirty doses still ahead of them.
        overall_status = "on_schedule"
    else:
        overall_status = "up_to_date"

    summary = {
        "has_any_record": has_any_record,
        "overdue_count": overdue_count,
        "upcoming_count": upcoming_count,
        # next_due now always means a genuinely future date, so a column headed
        # "Next Due" can never show one in the past. What was missed is reported
        # separately rather than impersonating the next appointment.
        "next_due": next_upcoming,
        "oldest_overdue": oldest_overdue,
        "overall_status": overall_status,
    }
    return annotated, summary


# ---------------------------------------------------------------------------
# ANC Registration
# ---------------------------------------------------------------------------

@router.post("/anc", status_code=201)
def register_anc(payload: ANCCreate, user=Depends(verify_jwt)):
    """Register a patient for antenatal care."""
    data = payload.model_dump(exclude_none=True)
    data["registered_by"] = user.get("sub") or "system"
    data["status"] = "active"
    data.setdefault("booked_on", date.today().isoformat())
    # EDD by Naegele's rule (LMP + 280 days) when the midwife gives only the LMP.
    if not data.get("edd") and _as_date(data.get("lmp")):
        data["edd"] = (_as_date(data["lmp"]) + timedelta(days=280)).isoformat()
        data["edd_from"] = "from the last period"
    open_one = db.table(TABLE_ANC_RECORDS).select("id,edd").eq("patient_id", payload.patient_id).eq("status", "active").execute().data
    if open_one:
        raise HTTPException(status_code=409, detail="She already has a current pregnancy on the register. Open it and press Edit to change it, or mark it ended first.")

    try:
        result = db.table(TABLE_ANC_RECORDS).insert(data).execute()
    except Exception as exc:
        logger.error("ANC registration failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to register ANC patient")

    record = result.data[0] if result.data else data
    audit_event(
        "anc_registered",
        {"patient_id": payload.patient_id, "gravida": payload.gravida, "edd": payload.edd},
        actor_id=user.get("sub"),
        subject_type="anc_record",
        subject_id=str(record.get("id") or ""),
    )
    return {"ok": True, "record": record}


# The register's lists. Weeks and dates are worked out today, never stored.
_ANC_VIEWS = {
    "current": "r.status = 'active'",
    "due": "r.status = 'active' AND r.edd <= CURRENT_DATE + 28",
    "missed": "r.status = 'active' AND COALESCE(v.next_visit, v.last_seen + 42) < CURRENT_DATE",
    "risk": "r.status = 'active' AND (NULLIF(r.risk_factors, '') IS NOT NULL OR v.sys >= 140 OR v.dia >= 90)",
    "delivered": "r.status = 'delivered'",
    "all": "TRUE",
}
_ANC_FROM = """
    FROM royan_anc_records r JOIN royan_patients p ON p.id = r.patient_id
    LEFT JOIN LATERAL (
        SELECT count(*) AS visits, max(x.visit_date) AS last_seen,
               (array_agg(x.next_visit_date ORDER BY x.visit_date DESC, x.id DESC))[1] AS next_visit,
               (array_agg(x.bp_systolic ORDER BY x.visit_date DESC, x.id DESC))[1] AS sys,
               (array_agg(x.bp_diastolic ORDER BY x.visit_date DESC, x.id DESC))[1] AS dia
        FROM royan_anc_visits x WHERE x.anc_id = r.id) v ON TRUE"""


@router.get("/anc")
def list_anc(
    patient_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    view: str = Query("all"),
    q: str = Query("", max_length=80),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user=Depends(verify_jwt),
):
    """The antenatal register: current pregnancies by due date, the rest newest first. `q` is a name, hospital number or phone."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    if view not in _ANC_VIEWS:
        raise HTTPException(status_code=422, detail="Unknown list")
    where, args = [_ANC_VIEWS[view]], {"limit": limit, "offset": offset}
    if patient_id:
        where.append("r.patient_id = %(pid)s"); args["pid"] = patient_id
    if status:
        where.append("r.status = %(status)s"); args["status"] = status
    for i, word in enumerate(q.split()[:5]):
        args[f"w{i}"] = f"%{word}%"
        where.append(f"(concat_ws(' ', p.first_name, p.middle_name, p.last_name) ILIKE %(w{i})s OR p.mrn ILIKE %(w{i})s OR p.phone ILIKE %(w{i})s)")
    cond = " AND ".join(where)
    order = "r.edd NULLS LAST, r.id" if view in ("current", "due", "missed", "risk") else "COALESCE(r.ended_on, r.booked_on) DESC NULLS LAST, r.id DESC"
    with _tx() as conn:
        rows = _q(conn, f"""SELECT r.*, p.mrn, p.phone, p.date_of_birth, concat_ws(' ', p.first_name, p.last_name) AS patient_name, v.visits, v.last_seen, v.next_visit,
                                   v.sys AS last_systolic, v.dia AS last_diastolic, d.delivery_date, d.mode_of_delivery
                            {_ANC_FROM} LEFT JOIN royan_delivery_records d ON d.anc_id = r.id
                            WHERE {cond} ORDER BY {order} LIMIT %(limit)s OFFSET %(offset)s""", args)
        total = _q1(conn, f"SELECT count(*) AS n {_ANC_FROM} WHERE {cond}", args)["n"]
        waiting = _q1(conn, "SELECT finished_at IS NULL AND asked_at > now() - interval '30 minutes' AS w FROM royan_anc_import WHERE id = 1") or {"w": False}
    for r in rows:
        r["weeks"] = _gestation_weeks(r.get("lmp"), r.get("edd")) if r["status"] == "active" else None
    return {"records": rows, "count": len(rows), "total": total, "loading": waiting["w"]}


@router.get("/anc/{anc_id}")
def get_anc(anc_id: int, user=Depends(verify_jwt)):
    rec = _get_anc(anc_id)
    p = (db.table(TABLE_PATIENTS).select("mrn,first_name,last_name,phone,date_of_birth").eq("id", rec["patient_id"]).execute().data or [{}])[0]
    rec.update(patient_name=f"{p.get('first_name') or ''} {p.get('last_name') or ''}".strip(), mrn=p.get("mrn"), phone=p.get("phone"),
               date_of_birth=p.get("date_of_birth"), weeks=_gestation_weeks(rec.get("lmp"), rec.get("edd")) if rec.get("status") == "active" else None)
    return {"record": rec}


@router.get("/anc/{anc_id}/chart")
def anc_chart(anc_id: int, user=Depends(verify_jwt)):
    """What the rest of the hospital holds for this pregnancy: tests, scans and medicines in its dates, her other pregnancies,
    the visit open now (the doctor's panel and prescribing work on it) and today's vitals for the visit form."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    from src.services.antenatal_history import lab_facts
    anc = _get_anc(anc_id)
    booked = _as_date(anc.get("booked_on")) or _as_date(anc.get("created_at")) or date.today()
    start = min(booked, _as_date(anc.get("lmp")) or booked) - timedelta(days=14)
    end = (_as_date(anc.get("ended_on")) or (date.today() if anc["status"] == "active" else _as_date(anc.get("edd")) or booked + timedelta(days=280))) + timedelta(days=3)
    a = {"p": anc["patient_id"], "s": start, "e": end, "id": anc_id}
    with _tx() as conn:
        labs = _q(conn, """SELECT o.id, o.test_name, o.ordered_at, o.status, r.result_summary AS result, r.interpretation
                           FROM royan_lab_orders o LEFT JOIN LATERAL (SELECT result_summary, interpretation FROM royan_lab_results x WHERE x.lab_order_id = o.id ORDER BY x.id DESC LIMIT 1) r ON TRUE
                           WHERE o.patient_id = %(p)s AND o.ordered_at >= %(s)s AND o.ordered_at < %(e)s AND o.status <> 'cancelled' ORDER BY o.ordered_at DESC LIMIT 150""", a)
        scans = _q(conn, """SELECT o.id, o.test_name, COALESCE(o.ordered_at, o.order_date::timestamptz, o.created_at) AS ordered_at, o.status,
                                   COALESCE(NULLIF(o.report, ''), NULLIF(o.findings, ''), r.report_text) AS report, o.impression
                            FROM royan_radiology_orders o LEFT JOIN LATERAL (SELECT report_text FROM royan_radiology_results x WHERE x.order_id = o.id ORDER BY x.id DESC LIMIT 1) r ON TRUE
                            WHERE o.patient_id = %(p)s AND o.status <> 'cancelled'
                              AND COALESCE(o.ordered_at, o.order_date::timestamptz, o.created_at) >= %(s)s AND COALESCE(o.ordered_at, o.order_date::timestamptz, o.created_at) < %(e)s
                            ORDER BY 3 DESC LIMIT 60""", a)
        meds = _q(conn, """SELECT id, drug_name, dosage, frequency, duration, quantity, unit, prescribed_at, prescribed_by, status FROM royan_prescriptions
                           WHERE patient_id = %(p)s AND prescribed_at >= %(s)s AND prescribed_at < %(e)s AND status <> 'discontinued' ORDER BY prescribed_at DESC LIMIT 150""", a)
        others = _q(conn, """SELECT r.id, r.booked_on, r.edd, r.status, r.gravida, r.para, d.delivery_date, d.mode_of_delivery, d.notes AS delivery_notes
                             FROM royan_anc_records r LEFT JOIN royan_delivery_records d ON d.anc_id = r.id
                             WHERE r.patient_id = %(p)s AND r.id <> %(id)s ORDER BY r.booked_on DESC NULLS LAST""", a)
        visit = _q1(conn, """SELECT e.id, e.queue_number, e.status, e.visit_purpose, e.clinic_specialty, e.doctor_id, e.payer_type, e.created_at FROM royan_encounters e
                             WHERE e.patient_id = %(p)s AND e.external_source IS NULL AND e.status NOT IN ('discharged', 'cancelled') ORDER BY e.id DESC LIMIT 1""", a)
        vitals = _q1(conn, """SELECT weight, height, bp_systolic, bp_diastolic, recorded_at FROM royan_vitals
                              WHERE patient_id = %(p)s AND recorded_at > now() - interval '18 hours' ORDER BY recorded_at DESC LIMIT 1""", a)
        facts = lab_facts(_q(conn, """SELECT upper(o.test_name) AS test, o.ordered_at::date AS day, COALESCE(r.result_summary, '') || ' ' || COALESCE(r.result_data::text, '') AS result
                                      FROM royan_lab_orders o JOIN royan_lab_results r ON r.lab_order_id = o.id WHERE o.patient_id = %(p)s
                                       AND (o.test_name ~* 'BLOOD GROUP|GENOTYPE' OR (o.test_name ~* '^HIV 1|ELISA HIV|HEPATITIS B SURFACE|^VDRL' AND o.ordered_at >= %(s)s AND o.ordered_at < %(e)s))
                                      ORDER BY o.ordered_at DESC""", a))
    return {"labs": labs, "scans": scans, "medicines": meds, "other_pregnancies": others, "open_visit": visit, "vitals": vitals, "from_lab": facts}


_ANC_DATES = ("lmp", "edd", "booked_on")


@router.patch("/anc/{anc_id}")
def update_anc(anc_id: int, payload: ANCUpdate, user=Depends(verify_jwt)):
    """Put right anything on the pregnancy. Changing the last period moves the due date with it, unless a due date is sent too."""
    before = _get_anc(anc_id)
    updates = payload.model_dump(exclude_unset=True)
    for k in ("malaria_prophylaxis", "tetanus_toxoid", "iron_folic_acid", "status"):
        if k in updates and updates[k] is None:
            del updates[k]
    for k in _ANC_DATES:
        if updates.get(k) and not _as_date(updates[k]):
            raise HTTPException(status_code=422, detail="That date is not right. Type it as day/month/year.")
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    new_lmp = "lmp" in updates and _as_date(updates["lmp"]) != _as_date(before.get("lmp"))
    new_edd = "edd" in updates and _as_date(updates["edd"]) != _as_date(before.get("edd"))
    if new_lmp and not new_edd and updates["lmp"]:
        updates.update(edd=(_as_date(updates["lmp"]) + timedelta(days=280)).isoformat(), edd_from="from the last period")
    elif new_edd:
        updates["edd_from"] = "written by the clinic" if updates["edd"] else None
    if updates.get("status") and updates["status"] != before.get("status"):
        updates["ended_on"] = None if updates["status"] == "active" else before.get("ended_on") or date.today().isoformat()
    updates.update(updated_at=_now(), updated_by=user.get("email") or user.get("sub"))
    db.table(TABLE_ANC_RECORDS).update(updates).eq("id", anc_id).execute()
    _STATS_CACHE.clear()
    audit_event("anc_updated", {k: {"from": str(before.get(k)), "to": str(v)} for k, v in updates.items() if k not in ("updated_at", "updated_by") and str(before.get(k)) != str(v)},
                actor_id=user.get("sub"), subject_type="anc_record", subject_id=str(anc_id))
    return {"ok": True, "anc_id": anc_id}


# ---------------------------------------------------------------------------
# ANC Visits
# ---------------------------------------------------------------------------

@router.post("/anc/{anc_id}/visits", status_code=201)
def log_visit(anc_id: int, payload: ANCVisitCreate, user=Depends(verify_jwt)):
    """Log an antenatal visit."""
    anc = _get_anc(anc_id)
    data = payload.model_dump(exclude_none=True)
    data["anc_id"]    = anc_id
    data["patient_id"] = anc["patient_id"]
    data["recorded_by"] = user.get("sub") or "system"
    if "visit_date" not in data:
        data["visit_date"] = _now()[:10]
    if not data.get("encounter_id"):
        # Recorded from the ANC register rather than today's queue: still belongs to her open visit, if she has one.
        from src.fin.db import q1 as _q1, tx as _tx
        with _tx() as conn:
            open_visit = _q1(conn, """SELECT id FROM royan_encounters WHERE patient_id=%s AND external_source IS NULL
                                      AND status NOT IN ('discharged','cancelled') ORDER BY id DESC LIMIT 1""", (anc["patient_id"],))
        if open_visit:
            data["encounter_id"] = open_visit["id"]
    if data.get("encounter_id"):   # the ANC booking / follow-up fee is paid before she is seen (private patients)
        from src.services.stage_billing import require_visit_clearance
        require_visit_clearance(data["encounter_id"], desk_only=True)

    try:
        result = db.table(TABLE_ANC_VISITS).insert(data).execute()
    except Exception as exc:
        logger.error("ANC visit log failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to log ANC visit")

    visit = result.data[0] if result.data else data
    audit_event("anc_visit_logged", {"anc_id": anc_id}, actor_id=user.get("sub"), subject_type="anc_visit", subject_id=str(visit.get("id") or ""))
    return {"ok": True, "visit": visit}


class ANCVisitUpdate(ANCVisitCreate):
    oedema: Optional[bool] = None
    proteinuria: Optional[bool] = None


def _visit(visit_id: int) -> dict:
    r = db.table(TABLE_ANC_VISITS).select("*").eq("id", visit_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail="That visit is not on the record")
    return r.data[0]


@router.patch("/visits/{visit_id}")
def update_visit(visit_id: int, payload: ANCVisitUpdate, user=Depends(verify_jwt)):
    """Correct an antenatal visit. A field sent empty (null) is cleared."""
    before = _visit(visit_id)
    updates = {k: v for k, v in payload.model_dump(exclude_unset=True).items() if k != "encounter_id" and not (k in ("oedema", "proteinuria") and v is None)}
    if "visit_date" in updates and not _as_date(updates["visit_date"]):
        raise HTTPException(status_code=422, detail="The visit needs its date")
    if not updates:
        raise HTTPException(status_code=422, detail="Nothing to change")
    updates.update(updated_at=_now(), updated_by=user.get("email") or user.get("sub"))
    db.table(TABLE_ANC_VISITS).update(updates).eq("id", visit_id).execute()
    audit_event("anc_visit_updated", {k: {"from": str(before.get(k)), "to": str(v)} for k, v in updates.items() if k not in ("updated_at", "updated_by") and str(before.get(k)) != str(v)},
                actor_id=user.get("sub"), subject_type="anc_visit", subject_id=str(visit_id))
    return {"ok": True}


@router.delete("/visits/{visit_id}")
def remove_visit(visit_id: int, user=Depends(verify_jwt)):
    """Take off a visit recorded by mistake. What came from the old system stays."""
    before = _visit(visit_id)
    if before.get("external_source"):
        raise HTTPException(status_code=409, detail="This visit came from the old system's notes. It can be corrected, not removed.")
    db.table(TABLE_ANC_VISITS).delete().eq("id", visit_id).execute()
    audit_event("anc_visit_removed", {k: str(v) for k, v in before.items() if v is not None}, actor_id=user.get("sub"), subject_type="anc_visit", subject_id=str(visit_id))
    return {"ok": True}


@router.get("/anc/{anc_id}/visits")
def list_visits(anc_id: int, user=Depends(verify_jwt)):
    _get_anc(anc_id)
    result = db.table(TABLE_ANC_VISITS).select("*").eq("anc_id", anc_id).order("visit_date", desc=True).execute()
    return {"visits": result.data or [], "count": len(result.data or [])}


# ---------------------------------------------------------------------------
# Partograph
# ---------------------------------------------------------------------------

@router.post("/anc/{anc_id}/partograph", status_code=201)
def add_partograph_entry(anc_id: int, payload: PartographEntry, user=Depends(verify_jwt)):
    """Add a partograph data point during active labour."""
    anc = _get_anc(anc_id)
    data = payload.model_dump(exclude_none=True)
    data["anc_id"]     = anc_id
    data["patient_id"] = anc["patient_id"]
    data["recorded_by"] = user.get("sub") or "system"
    if "recorded_at" not in data:
        data["recorded_at"] = _now()

    try:
        result = db.table(TABLE_PARTOGRAPH).insert(data).execute()
    except Exception as exc:
        logger.error("Partograph entry failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to record partograph entry")

    entry = result.data[0] if result.data else data
    audit_event("partograph_entry", {"anc_id": anc_id}, actor_id=user.get("sub"), subject_type="partograph", subject_id=str(entry.get("id") or ""))
    return {"ok": True, "entry": entry}


@router.get("/anc/{anc_id}/partograph")
def get_partograph(anc_id: int, user=Depends(verify_jwt)):
    _get_anc(anc_id)
    result = db.table(TABLE_PARTOGRAPH).select("*").eq("anc_id", anc_id).order("recorded_at").execute()
    return {"entries": result.data or [], "count": len(result.data or [])}


# ---------------------------------------------------------------------------
# Delivery
# ---------------------------------------------------------------------------

@router.post("/anc/{anc_id}/delivery", status_code=201)
def record_delivery(anc_id: int, payload: DeliveryRecord, user=Depends(verify_jwt)):
    """Record delivery outcome for an ANC case."""
    anc = _get_anc(anc_id)

    # Check no delivery record already exists
    existing = db.table(TABLE_DELIVERY_RECORDS).select("id").eq("anc_id", anc_id).execute()
    if existing.data:
        raise HTTPException(status_code=409, detail="Delivery record already exists for this ANC case")

    data = payload.model_dump(exclude_none=True)
    data["anc_id"]     = anc_id
    data["patient_id"] = anc["patient_id"]
    data["recorded_by"] = user.get("sub") or "system"
    if "delivery_date" not in data:
        data["delivery_date"] = _now()[:10]

    try:
        result = db.table(TABLE_DELIVERY_RECORDS).insert(data).execute()
    except Exception as exc:
        logger.error("Delivery record failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to record delivery")

    record = result.data[0] if result.data else data
    # Mark ANC as delivered
    db.table(TABLE_ANC_RECORDS).update({"status": "delivered", "ended_on": data["delivery_date"]}).eq("id", anc_id).execute()
    _STATS_CACHE.clear()
    audit_event(
        "delivery_recorded",
        {"mode": payload.mode_of_delivery, "anc_id": anc_id},
        actor_id=user.get("sub"),
        subject_type="delivery_record",
        subject_id=str(record.get("id") or ""),
    )
    return {"ok": True, "record": record}


class DeliveryUpdate(DeliveryRecord):
    mode_of_delivery: Optional[str] = None
    placenta_complete: Optional[bool] = None
    episiotomy: Optional[bool] = None


@router.patch("/anc/{anc_id}/delivery")
def update_delivery(anc_id: int, payload: DeliveryUpdate, user=Depends(verify_jwt)):
    """Correct the delivery. A field sent empty (null) is cleared."""
    r = db.table(TABLE_DELIVERY_RECORDS).select("*").eq("anc_id", anc_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail="No delivery is recorded yet")
    before = r.data[0]
    updates = {k: v for k, v in payload.model_dump(exclude_unset=True).items() if not (k == "episiotomy" and v is None)}
    if "delivery_date" in updates and not _as_date(updates["delivery_date"]):
        raise HTTPException(status_code=422, detail="The delivery needs its date")
    if not updates:
        raise HTTPException(status_code=422, detail="Nothing to change")
    updates.update(updated_at=_now(), updated_by=user.get("email") or user.get("sub"))
    db.table(TABLE_DELIVERY_RECORDS).update(updates).eq("id", before["id"]).execute()
    if updates.get("delivery_date"):
        db.table(TABLE_ANC_RECORDS).update({"ended_on": updates["delivery_date"]}).eq("id", anc_id).execute()
    _STATS_CACHE.clear()
    audit_event("delivery_updated", {k: {"from": str(before.get(k)), "to": str(v)} for k, v in updates.items() if k not in ("updated_at", "updated_by") and str(before.get(k)) != str(v)},
                actor_id=user.get("sub"), subject_type="delivery_record", subject_id=str(before["id"]))
    return {"ok": True}


@router.get("/deliveries")
def list_deliveries(year: Optional[int] = Query(None, ge=2000, le=2100), q: str = Query("", max_length=80), limit: int = Query(100, ge=1, le=300), user=Depends(verify_jwt)):
    """Deliveries of a year (or the newest), each with the mother and her baby's record where it is joined."""
    from src.fin.db import q as _q, tx as _tx
    args: dict[str, Any] = {"y": year, "limit": limit}
    words = ""
    for i, w in enumerate(q.split()[:5]):
        args[f"w{i}"] = f"%{w}%"
        words += f" AND (concat_ws(' ', p.first_name, p.middle_name, p.last_name) ILIKE %(w{i})s OR p.mrn ILIKE %(w{i})s)"
    with _tx() as conn:
        rows = _q(conn, f"""
            SELECT d.id, d.anc_id, d.patient_id, d.delivery_date, d.delivery_time, d.mode_of_delivery, d.notes, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name,
                   (SELECT jsonb_agg(jsonb_build_object('id', b.id, 'mrn', b.mrn, 'name', concat_ws(' ', b.first_name, b.last_name), 'gender', b.gender))
                    FROM royan_patients b WHERE b.mother_patient_id = d.patient_id AND b.date_of_birth BETWEEN d.delivery_date - 2 AND d.delivery_date + 2) AS babies
            FROM royan_delivery_records d JOIN royan_patients p ON p.id = d.patient_id
            WHERE (%(y)s::int IS NULL OR EXTRACT(YEAR FROM d.delivery_date) = %(y)s) {words}
            ORDER BY d.delivery_date DESC NULLS LAST, d.id DESC LIMIT %(limit)s""", args)
        years = _q(conn, """SELECT EXTRACT(YEAR FROM delivery_date)::int AS year, count(*) AS total, count(*) FILTER (WHERE mode_of_delivery = 'cs') AS cs,
                                   count(*) FILTER (WHERE mode_of_delivery = 'svd') AS svd, count(*) FILTER (WHERE mode_of_delivery IN ('assisted', 'breech')) AS assisted
                            FROM royan_delivery_records WHERE delivery_date IS NOT NULL GROUP BY 1 ORDER BY 1 DESC""")
    return {"deliveries": rows, "years": years}


@router.get("/anc/{anc_id}/delivery")
def get_delivery(anc_id: int, user=Depends(verify_jwt)):
    _get_anc(anc_id)
    result = db.table(TABLE_DELIVERY_RECORDS).select("*").eq("anc_id", anc_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="No delivery record for this ANC case")
    return {"record": result.data[0]}


# ---------------------------------------------------------------------------
# Newborn Assessment
# ---------------------------------------------------------------------------

@router.post("/delivery/{delivery_id}/newborn", status_code=201)
def add_newborn_assessment(delivery_id: int, payload: NewbornAssessment, user=Depends(verify_jwt)):
    """Record newborn assessment for a delivery.

    Gives the baby their own royan_patients row (DOB = delivery date, gender
    from `sex`, mother_patient_id linking back) instead of filing the
    assessment under the mother's patient_id — the baby never had a distinct
    patient record before this, so there was nothing for a "Babies page" or
    immunisation history to attach to.
    """
    delivery = _get_delivery(delivery_id)
    mother = db.table(TABLE_PATIENTS).select("id,last_name,hmo_provider,hmo_id").eq("id", delivery["patient_id"]).execute()
    mother_row = mother.data[0] if mother.data else {}

    baby_patient = {
        "mrn": _generate_mrn(),
        "first_name": "Baby",
        "last_name": mother_row.get("last_name") or "Unknown",
        "date_of_birth": delivery.get("delivery_date"),
        "gender": _SEX_TO_GENDER.get((payload.sex or "").lower()),
        "hmo_provider": mother_row.get("hmo_provider"),
        "hmo_id": mother_row.get("hmo_id"),
        "mother_patient_id": delivery["patient_id"],
        "registered_by": user.get("sub") or "system",
    }
    if payload.father_name:
        baby_patient["father_name"] = payload.father_name
    if payload.place_of_birth:
        baby_patient["place_of_birth"] = payload.place_of_birth
    try:
        baby_result = db.table(TABLE_PATIENTS).insert(baby_patient).execute()
    except Exception as exc:
        logger.error("Baby patient record creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create the newborn's patient record")
    baby = baby_result.data[0] if baby_result.data else baby_patient

    data = payload.model_dump(exclude_none=True, exclude={"father_name", "place_of_birth"})
    data["delivery_id"] = delivery_id
    data["patient_id"]  = baby["id"]
    data["assessed_by"] = user.get("sub") or "system"

    try:
        result = db.table(TABLE_NEWBORN_ASSESSMENT).insert(data).execute()
    except Exception as exc:
        logger.error("Newborn assessment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to record newborn assessment")

    assessment = result.data[0] if result.data else data
    audit_event(
        "newborn_assessed",
        {"delivery_id": delivery_id, "apgar_1min": payload.apgar_1min, "baby_patient_id": baby["id"]},
        actor_id=user.get("sub"),
        subject_type="newborn_assessment",
        subject_id=str(assessment.get("id") or ""),
    )
    return {"ok": True, "assessment": assessment, "baby_patient": baby}


@router.get("/delivery/{delivery_id}/newborn")
def get_newborn_assessments(delivery_id: int, user=Depends(verify_jwt)):
    _get_delivery(delivery_id)
    result = db.table(TABLE_NEWBORN_ASSESSMENT).select("*").eq("delivery_id", delivery_id).execute()
    return {"assessments": result.data or [], "count": len(result.data or [])}


# ---------------------------------------------------------------------------
# Immunisation
# ---------------------------------------------------------------------------

@router.post("/patients/{patient_id}/immunisation", status_code=201)
def log_immunisation(
    patient_id: int,
    payload: ImmunisationRecord | list[ImmunisationRecord],
    user=Depends(verify_jwt),
):
    """Record one or more immunisation doses for a patient in a single call
    (client ask: "can take multiple immunisation at once")."""
    from src.fin.db import ex as _ex, q1 as _q1, tx as _tx
    from src.services import vaccines
    records = payload if isinstance(payload, list) else [payload]
    if not records:
        raise HTTPException(status_code=422, detail="At least one immunisation record is required")
    if any(r.given_here_before and not r.date_given for r in records):
        raise HTTPException(status_code=422, detail="Enter the date it was given")

    # What each dose is on the price list. Given elsewhere, or "no charge": recorded only.
    with _tx() as conn:
        items = {}
        for rec in records:
            free = rec.given_earlier or rec.service_id == 0
            items[id(rec)] = None if free else vaccines.service(conn, rec.service_id) or vaccines.service_for(conn, rec.vaccine_name)
            if not free and rec.service_id and items[id(rec)]:
                # the nurse said what this vaccine is billed as: remembered for the next one, unless one is set already
                _ex(conn, """INSERT INTO royan_vaccine_service_map (vaccine_name, service_id, updated_by) VALUES (%s, %s, %s)
                             ON CONFLICT (vaccine_name) DO UPDATE SET service_id = EXCLUDED.service_id, updated_by = EXCLUDED.updated_by
                             WHERE royan_vaccine_service_map.service_id IS NULL""",
                    (rec.vaccine_name.strip(), rec.service_id, user.get("email") or user.get("sub") or "staff"))
        visit = None
        named = next((r.encounter_id for r in records if r.encounter_id), None)
        if named:
            visit = _q1(conn, "SELECT id FROM royan_encounters WHERE id=%s AND patient_id=%s", (named, patient_id))
            if not visit:
                raise HTTPException(status_code=422, detail="That visit is not this patient's")
    charged = [r for r in records if not r.given_earlier and r.service_id != 0]
    just_paper = False       # the visit exists only to charge doses given on an earlier day: nobody is waiting
    if not visit and any(not r.given_earlier for r in records):
        # no visit open: one is opened, so the dose reaches the cashier (client, 17 Dec 2026: doses given from the
        # child's record were never billed)
        from src.routers.queue_clinical import open_encounter_for_patient
        if charged:
            visit, already = open_encounter_for_patient(patient_id, department="OPD", chief_complaint="Immunisation",
                                                        actor_sub=user.get("sub"), visit_purpose="immunisation")
            just_paper = not already and all(r.given_here_before for r in charged)
        else:
            from src.routers.queue_clinical import _find_active_encounter
            visit = _find_active_encounter(patient_id)
    visit_id = (visit or {}).get("id")
    if visit_id:
        vaccines.pay_first(patient_id, int(visit_id), [{"vaccine_name": r.vaccine_name, "dose_number": r.dose_number, "service": items[id(r)], "usual": not r.service_id}
                                                       for r in charged if items[id(r)] and not r.given_here_before], user)

    rows = []
    for rec in records:
        row = rec.model_dump(exclude_none=True)
        earlier, before = row.pop("given_earlier", False), row.pop("given_here_before", False)
        row.pop("encounter_id", None)
        row.pop("service_id", None)
        row["patient_id"]      = patient_id
        row["administered_by"] = rec.administered_by or user.get("sub") or "system"
        row.setdefault("date_given", _now()[:10])
        row["no_charge"] = earlier or rec.service_id == 0
        if not earlier and visit_id:
            row["encounter_id"] = visit_id
        if items[id(rec)]:
            row["service_id"] = items[id(rec)]["id"]
        note = "Given earlier - recorded from the card" if earlier else "Given here earlier, recorded later" if before else None
        if note:
            row["notes"] = "; ".join(x for x in (note, row.get("notes")) if x)
        rows.append(row)

    try:
        # one at a time: the rows do not all have the same columns
        saved = [(db.table(TABLE_IMMUNISATION).insert(row).execute().data or [row])[0] for row in rows]
    except Exception as exc:
        logger.error("Immunisation log failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to log immunisation")

    stock_needed = []
    for rec, row in zip(records, saved):
        audit_event(
            "immunisation_logged",
            {"vaccine": rec.vaccine_name, "dose": rec.dose_number},
            actor_id=user.get("sub"),
            subject_type="immunisation",
            subject_id=str(row.get("id") or ""),
        )
        if not rec.given_earlier and not rec.given_here_before:
            missing = vaccines.take_stock(patient_id, rec.vaccine_name, (items[id(rec)] or {}).get("name"))
            if missing:
                stock_needed.append(missing)
    bill = _bill_doses(patient_id, visit_id, [r["id"] for r, rec in zip(saved, records) if rec in charged and r.get("id")], user)
    if just_paper:
        _close_paper_visit(visit_id)
    invalidate_cache_tags("billing", "hospital", "queue")
    return {"ok": True, "records": saved, "count": len(saved), "encounter_id": visit_id,
            **({"bill": bill} if bill else {}), **({"stock_needed": stock_needed} if stock_needed else {})}


def _close_paper_visit(encounter_id: int) -> None:
    from src.fin.db import ex as _ex, tx as _tx
    with _tx() as conn:
        _ex(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = now(), discharge_summary = 'Immunisation given earlier, recorded for billing'
                      WHERE id = %s""", (encounter_id,))


def _bill_doses(patient_id: int, encounter_id: Optional[int], dose_ids: list[int], user: dict) -> Optional[dict]:
    """The doses just given: tied to the line that already pays for them (picked at the desk, bought at the cashier, paid in
    Hope), and the rest put on one bill at the price list (HMO / RHS cover applies through the visit's payer). A vaccine
    with no price waits at the cashier for one. Best-effort: a billing failure never loses the clinical record."""
    if not encounter_id or not dose_ids:
        return None
    try:
        from src.fin.db import tx as _tx
        from src.routers.billing_hospital import create_coverage_bill
        from src.services import vaccines
        with _tx() as conn:
            vaccines.link_doses(conn, patient_id, dose_ids)
            left = [i for i in vaccines.unbilled(conn, encounter_id) if int(i["source_id"]) in set(dose_ids)]
        items = [{k: v for k, v in i.items() if k != "priced"} for i in left if i["priced"]]
        unpriced = [i["description"] for i in left if not i["priced"]]
        out = create_coverage_bill(encounter_id, patient_id, items, user, stage="services", notes="Vaccines given") if items else {}
        if items:
            with _tx() as conn:          # a set's other doses are paid for by the same line
                vaccines.link_doses(conn, patient_id, dose_ids)
        return {**out, "unpriced": unpriced} if (out or unpriced) else None
    except Exception as exc:
        logger.exception("Billing the doses for patient %s failed: %s", patient_id, exc)
        return {"error": "The doses are recorded, but the bill could not be created - they are waiting at the cashier to be billed."}


class DoseCharge(BaseModel):
    charge: bool = True       # True: send it to the cashier; False: no charge for this dose


@router.post("/immunisation/{dose_id}/charge")
def charge_dose(dose_id: int, payload: DoseCharge, user=Depends(verify_jwt)):
    """A dose already on the record: look for its payment, and send it to the cashier when there is none - or say it is free."""
    from src.fin.db import ex as _ex, q1 as _q1, tx as _tx
    from src.services import vaccines
    with _tx() as conn:
        d = _q1(conn, f"SELECT d.*, NOT ({vaccines.NOT_BILLED}) AS settled FROM royan_immunisation d WHERE d.id = %s", (dose_id,))
        if not d:
            raise HTTPException(status_code=404, detail="That dose is not on record")
        if d["settled"]:
            raise HTTPException(status_code=409, detail="This dose is already on a bill. Change it on the bill.")
        if not payload.charge:
            _ex(conn, "UPDATE royan_immunisation SET no_charge = true WHERE id = %s", (dose_id,))
        svc = vaccines.service(conn, d["service_id"]) or vaccines.service_for(conn, d["vaccine_name"])
    audit_event("immunisation_charge", {"charge": payload.charge}, actor_id=user.get("sub"), subject_type="immunisation", subject_id=str(dose_id))
    if not payload.charge:
        return {"ok": True, "no_charge": True}
    visit_id, already = d["encounter_id"], True
    if not visit_id:
        from src.routers.queue_clinical import open_encounter_for_patient
        visit, already = open_encounter_for_patient(d["patient_id"], department="OPD", chief_complaint="Immunisation",
                                                    actor_sub=user.get("sub"), visit_purpose="immunisation")
        visit_id = visit["id"]
    with _tx() as conn:
        _ex(conn, "UPDATE royan_immunisation SET encounter_id = %s, service_id = COALESCE(service_id, %s), no_charge = false WHERE id = %s",
            (visit_id, (svc or {}).get("id"), dose_id))
    bill = _bill_doses(d["patient_id"], visit_id, [dose_id], user)
    if not already:
        _close_paper_visit(visit_id)
    invalidate_cache_tags("billing", "hospital", "queue")
    return {"ok": True, "encounter_id": visit_id, "paid": not bill, **({"bill": bill} if bill else {})}


@router.get("/patients/{patient_id}/immunisation")
def get_immunisation_history(
    patient_id: int,
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """Full immunisation history for a patient."""
    result = (
        db.table(TABLE_IMMUNISATION)
        .select("*")
        .eq("patient_id", patient_id)
        .order("date_given", desc=True)
        .limit(limit)
        .execute()
    )
    rows = result.data or []
    try:
        from src.services.clinical_shared import attach_staff_names
        attach_staff_names(rows, {"administered_by": "administered_by_name"})
    except Exception:
        pass
    from src.fin.db import tx as _tx
    from src.services.vaccines import payment_states
    with _tx() as conn:
        payment_states(conn, rows)
    return {"immunisations": rows, "count": len(rows)}


# ---------------------------------------------------------------------------
# Babies (mother-baby linkage) + vaccine schedule reference data
# ---------------------------------------------------------------------------

@router.get("/patients/{patient_id}/babies")
def list_babies(patient_id: int, user=Depends(verify_jwt)):
    """List a mother's babies — royan_patients rows linked via mother_patient_id
    (set by add_newborn_assessment above). Powers the frontend's "Babies" card
    on a mother's patient profile."""
    result = (
        db.table(TABLE_PATIENTS)
        .select("id,mrn,first_name,last_name,date_of_birth,gender,mother_patient_id")
        .eq("mother_patient_id", patient_id)
        .order("date_of_birth", desc=True)
        .execute()
    )
    return {"babies": result.data or [], "count": len(result.data or [])}


@router.get("/vaccine-schedule")
def get_vaccine_schedule(
    patient_id: Optional[int] = Query(None, description="Compute due/overdue status against this patient's DOB and history"),
    user=Depends(verify_jwt),
):
    """Reference vaccination schedule (seeded from the client's vaccination
    booklet). When patient_id is passed, each row is annotated with a real
    due_date (patient's date_of_birth + age_days) and a status of
    given/overdue/upcoming — not just a boolean "ever given" — via
    _compute_immunisation_status."""
    result = db.table(TABLE_VACCINE_SCHEDULE).select("*").order("age_days").execute()
    rows = result.data or []

    if patient_id is not None:
        patient = db.table(TABLE_PATIENTS).select("id,date_of_birth").eq("id", patient_id).execute()
        dob = _as_date(patient.data[0]["date_of_birth"]) if patient.data else None

        given = (
            db.table(TABLE_IMMUNISATION)
            .select("vaccine_name,date_given")
            .eq("patient_id", patient_id)
            .execute()
        )
        rows, summary = _compute_immunisation_status(dob, given.data or [], rows)
        return {"schedule": rows, "count": len(rows), "summary": summary}

    return {"schedule": rows, "count": len(rows)}


@router.get("/vaccines-due/{patient_id}")
def vaccines_due(patient_id: int, user=Depends(verify_jwt)):
    """The next vaccines on this child's schedule, priced: the cashier's list opens with them chosen, to keep or change."""
    from src.fin.db import tx as _tx
    from src.services.vaccines import due_for
    with _tx() as conn:
        return {"due": due_for(conn, patient_id)}


@router.get("/immunisation-queue")
def immunisation_queue(user=Depends(verify_jwt)):
    """Item 3.1: today's immunisation queue - everyone the front desk checked in for "Immunisation" who is still in
    the building (baby or mother), with the last dose on record, the next dose due (or the oldest one missed) and
    what was given and billed on this visit."""
    from src.fin.db import q as _q, tx as _tx
    from src.services.vaccines import due_for
    with _tx() as conn:
        rows = _q(conn, """
            SELECT e.id AS encounter_id, e.queue_number, e.status, e.payer_type, e.created_at,
                   p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.gender, p.date_of_birth, p.mother_patient_id
            FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
            WHERE e.external_source IS NULL AND (e.visit_purpose = 'immunisation'
                  -- here for something else, with a vaccine billed at the desk and not given yet (client, 19 Dec 2026)
                  OR EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id WHERE b.encounter_id = e.id AND b.status <> 'void'
                                AND i.category = 'immunisation' AND i.source IN ('vaccine_due', 'front_desk_service', 'counter_service')
                                AND NOT EXISTS (SELECT 1 FROM royan_immunisation d WHERE d.bill_item_id = i.id)))
              AND e.status NOT IN ('discharged', 'cancelled') AND e.created_at > now() - interval '2 days'
            ORDER BY e.created_at""")
        schedule = _q(conn, "SELECT * FROM royan_vaccine_schedule ORDER BY age_days")
        for r in rows:
            r["patient_name"] = f"{r.pop('first_name') or ''} {r.pop('last_name') or ''}".strip()
            given = _q(conn, """SELECT vaccine_name, dose_number, date_given::text AS date_given, encounter_id FROM royan_immunisation
                                WHERE patient_id=%s ORDER BY date_given DESC, id DESC""", (r["patient_id"],))
            r["last_dose"] = given[0] if given else None
            r["given_today"] = [g["vaccine_name"] for g in given if g.get("encounter_id") == r["encounter_id"]]
            _, summary = _compute_immunisation_status(_as_date(r["date_of_birth"]), given, schedule)
            r["next_due"] = summary.get("next_due")
            r["due_now"] = due_for(conn, r["patient_id"], r["date_of_birth"]) if not r["given_today"] else []
            r["oldest_overdue"] = summary.get("oldest_overdue")
            r["overall_status"] = summary.get("overall_status")
            r["owed"] = _visit_owed(conn, r["encounter_id"])
            # vaccines on this visit's bills that no dose has used yet: what was paid for and is still to give
            r["to_give"] = [{"name": x["name"], "paid": x["paid"]} for x in _q(conn, """
                SELECT i.description AS name, (b.status IN ('paid', 'waived') OR b.released_at IS NOT NULL OR COALESCE(i.payer_type, 'private') <> 'private') AS paid
                FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id JOIN royan_service_catalog s ON s.id = i.service_id
                WHERE b.encounter_id = %s AND b.status <> 'void' AND s.category = 'immunisation' AND COALESCE(i.source, '') <> 'immunisation'
                  AND i.quantity > (SELECT COUNT(*) FROM royan_immunisation d WHERE d.bill_item_id = i.id) ORDER BY i.id""", (r["encounter_id"],))]
        from src.services.store_use import missing_stock
        stock = missing_stock(conn, "IMMUNISATION")
    from src.services.who_pays import attach as _who_pays
    _who_pays(rows)
    return {"queue": rows, "count": len(rows), "stock_needed": stock}


def _visit_owed(conn, encounter_id: int) -> float:
    """What the patient still has to pay on this visit (bills not paid, not released by the cashier)."""
    from src.fin.db import q1 as _q1
    row = _q1(conn, """SELECT COALESCE(SUM(b.patient_balance - COALESCE((SELECT SUM(amount) FROM royan_payments pm
                           WHERE pm.billing_id=b.id AND COALESCE(pm.status,'posted') <> 'void'), 0)), 0) AS owed
                       FROM royan_billing b WHERE b.encounter_id=%s AND b.status IN ('pending','partial') AND b.released_at IS NULL""",
               (encounter_id,))
    return round(float((row or {}).get("owed") or 0), 2)


def _close_service_visit(conn, encounter_id: int, summary: str) -> None:
    """Close an immunisation / antenatal visit: nothing may be owed. The service given is the visit's summary."""
    from src.fin.db import q1 as _q1
    owed = _visit_owed(conn, encounter_id)
    if owed > 0.009:
        raise HTTPException(status_code=409, detail=f"₦{owed:,.2f} is still unpaid - the patient pays at the cashier first")
    _q1(conn, "UPDATE royan_encounters SET status='discharged', discharge_at=now(), discharge_summary=%s WHERE id=%s RETURNING id",
        (summary, encounter_id))


@router.post("/immunisation-queue/{encounter_id}/finish")
def finish_immunisation_visit(encounter_id: int, user=Depends(verify_jwt)):
    """The nurse closes an immunisation visit: at least one dose recorded on it and nothing left to pay. The doses
    given are the visit's summary - an immunisation visit has no doctor's note."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    with _tx() as conn:
        enc = _q1(conn, "SELECT id, status, visit_purpose FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc or enc["visit_purpose"] != "immunisation":
            raise HTTPException(status_code=404, detail="Not an immunisation visit")
        if enc["status"] in ("discharged", "cancelled"):
            return {"ok": True, "already": True}
        doses = _q(conn, "SELECT vaccine_name, dose_number FROM royan_immunisation WHERE encounter_id=%s ORDER BY id", (encounter_id,))
        if not doses:
            raise HTTPException(status_code=422, detail="Record the dose given before finishing the visit")
        summary = "Immunisation: " + ", ".join(f"{d['vaccine_name']}{' dose ' + str(d['dose_number']) if d.get('dose_number') else ''}" for d in doses)
        _close_service_visit(conn, encounter_id, summary)
    audit_event("immunisation_visit_finished", {"doses": len(doses)}, actor_id=user.get("sub"),
                subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "summary": summary}


# ---------------------------------------------------------------------------
# Item 3.2: today's antenatal queue
# ---------------------------------------------------------------------------

def _gestation_weeks(lmp, edd) -> Optional[int]:
    """Weeks pregnant today, from the LMP, else from the EDD (40 weeks)."""
    today = date.today()
    lmp, edd = _as_date(lmp), _as_date(edd)
    if lmp:
        return max(0, (today - lmp).days // 7)
    if edd:
        return max(0, 40 - (edd - today).days // 7)
    return None


@router.get("/antenatal-queue")
def antenatal_queue(user=Depends(verify_jwt)):
    """Everyone the front desk checked in for "Antenatal" who is still in the building, and a pregnant patient of the gynaecologist: her current pregnancy's ANC
    record (or that she still needs booking), weeks pregnant today, EDD, her last ANC visit and its BP, whether
    today's ANC visit is recorded, and what is owed (the booking fee is billed once per pregnancy at the desk)."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """
            SELECT e.id AS encounter_id, e.queue_number, e.status, e.payer_type, e.created_at,
                   e.visit_purpose, e.clinic_specialty, e.doctor_id, e.consulting_room, p.id AS patient_id, p.mrn, p.phone, p.first_name, p.last_name, p.date_of_birth, p.gender
            FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
            -- checked in for Antenatal, sent to the Antenatal clinic, or seeing the gynaecologist while pregnant
            WHERE e.external_source IS NULL
              AND ((e.visit_purpose = 'antenatal' AND COALESCE(e.clinic_specialty, 'Antenatal') IN ('Antenatal', 'Gynaecology'))
                   OR e.clinic_specialty = 'Antenatal'
                   OR (e.clinic_specialty = 'Gynaecology' AND EXISTS (SELECT 1 FROM royan_anc_records a WHERE a.patient_id = e.patient_id AND a.status = 'active')))
              AND e.status NOT IN ('discharged', 'cancelled') AND e.created_at > now() - interval '2 days'
            ORDER BY e.created_at""")
        for r in rows:
            r["patient_name"] = f"{r.pop('first_name') or ''} {r.pop('last_name') or ''}".strip()
            anc = _q1(conn, """SELECT id, patient_id, status, gravida, para, lmp, edd, risk_factors, blood_group, rhesus
                               FROM royan_anc_records WHERE patient_id=%s AND status='active' ORDER BY id DESC LIMIT 1""",
                      (r["patient_id"],))
            if anc:
                anc["patient_name"], anc["mrn"] = r["patient_name"], r["mrn"]
                anc["weeks"] = _gestation_weeks(anc.get("lmp"), anc.get("edd"))
                if not anc.get("edd") and _as_date(anc.get("lmp")):
                    anc["edd"] = (_as_date(anc["lmp"]) + timedelta(days=280)).isoformat()
                last = _q1(conn, """SELECT visit_date, gestational_age_weeks, bp_systolic, bp_diastolic, next_visit_date
                                    FROM royan_anc_visits WHERE anc_id=%s AND encounter_id IS DISTINCT FROM %s
                                    ORDER BY visit_date DESC, id DESC LIMIT 1""", (anc["id"], r["encounter_id"]))
                r["last_visit"] = last
            r["anc"] = anc
            r["recorded_today"] = bool(_q1(conn, "SELECT 1 FROM royan_anc_visits WHERE encounter_id=%s", (r["encounter_id"],)))
            r["owed"] = _visit_owed(conn, r["encounter_id"])
            r["can_finish"] = r["visit_purpose"] == "antenatal" or r["clinic_specialty"] == "Antenatal"
            r["vitals"] = _q1(conn, """SELECT bp_systolic, bp_diastolic, weight FROM royan_vitals WHERE encounter_id=%s ORDER BY id DESC LIMIT 1""", (r["encounter_id"],))
    from src.services.who_pays import attach as _who_pays
    _who_pays(rows)
    return {"queue": rows, "count": len(rows)}


@router.post("/antenatal-queue/{encounter_id}/finish")
def finish_antenatal_visit(encounter_id: int, user=Depends(verify_jwt)):
    """Close an antenatal visit once today's ANC visit is recorded and nothing is owed."""
    from src.fin.db import q1 as _q1, tx as _tx
    with _tx() as conn:
        enc = _q1(conn, "SELECT id, status, visit_purpose, clinic_specialty FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc or not (enc["visit_purpose"] == "antenatal" or enc["clinic_specialty"] == "Antenatal"):
            raise HTTPException(status_code=404, detail="Not an antenatal visit")
        if enc["status"] in ("discharged", "cancelled"):
            return {"ok": True, "already": True}
        v = _q1(conn, """SELECT gestational_age_weeks, bp_systolic, bp_diastolic, next_visit_date FROM royan_anc_visits
                         WHERE encounter_id=%s ORDER BY id DESC LIMIT 1""", (encounter_id,))
        if not v:
            raise HTTPException(status_code=422, detail="Record today's ANC visit before finishing")
        left = _q1(conn, """SELECT (SELECT count(*) FROM royan_prescriptions WHERE encounter_id=%s AND status='pending') AS medicines,
                                   (SELECT count(*) FROM royan_lab_orders WHERE encounter_id=%s AND status NOT IN ('resulted','cancelled')) AS tests""", (encounter_id, encounter_id))
        if left["medicines"] or left["tests"]:
            what = " and ".join(x for x in ("medicines to collect at the pharmacy" if left["medicines"] else None, "tests without a result" if left["tests"] else None) if x)
            raise HTTPException(status_code=409, detail=f"She still has {what}. The visit closes by itself once they are done.")
        parts = [f"{v['gestational_age_weeks']} weeks" if v.get("gestational_age_weeks") else None,
                 f"BP {v['bp_systolic']}/{v['bp_diastolic']}" if v.get("bp_systolic") else None,
                 f"next visit {v['next_visit_date']}" if v.get("next_visit_date") else None]
        summary = "Antenatal visit" + (": " + ", ".join(p for p in parts if p) if any(parts) else "")
        _close_service_visit(conn, encounter_id, summary)
    audit_event("antenatal_visit_finished", {}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "summary": summary}


@router.get("/vaccine-billing")
def vaccine_billing_options(user=Depends(verify_jwt)):
    """What a dose is billed as: the vaccines on the price list and, per schedule vaccine, the item it maps to."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        services = _q(conn, """SELECT id, name, base_price FROM royan_service_catalog
                               WHERE COALESCE(is_active, true) AND (category = 'immunisation'
                                    OR id IN (SELECT service_id FROM royan_vaccine_service_map WHERE service_id IS NOT NULL))
                               ORDER BY name""")
        mapping = _q(conn, "SELECT vaccine_name, service_id FROM royan_vaccine_service_map")
        sets = _q(conn, """SELECT s.id, s.name, s.base_price, v.covers, v.from_days, v.to_days FROM royan_vaccine_sets v
                           JOIN royan_service_catalog s ON s.id = v.service_id AND COALESCE(s.is_active, true) AND s.base_price > 0 WHERE v.is_active
                           ORDER BY cardinality(v.covers) DESC, v.id""")
    return {"sets": sets, "services": services, "map": {m["vaccine_name"]: m["service_id"] for m in mapping}}



# ---------------------------------------------------------------------------
# Client follow-up on 3.1: vaccine prices kept by the immunisation team
# ---------------------------------------------------------------------------
# Who may set a vaccine's price: finance as before, and the immunisation / store staff who run the stock.
_PRICE_SETTERS = {"admin", "finance", "management", "nurse", "ops", "store", "stores", "pharmacist", "pharmacy"}


class VaccinePriceSet(BaseModel):
    price: Optional[float] = Field(None, ge=0)      # the new price; None keeps the item's price (e.g. only re-linking)
    service_id: Optional[int] = None                # bill this vaccine as an existing price-list item
    reason: Optional[str] = Field(None, max_length=300)


@router.get("/vaccine-prices")
def vaccine_prices(user=Depends(verify_jwt)):
    """Every vaccine on the schedule with what it is billed as and its price. A vaccine with no item, or an item at
    ₦0, is listed as unpriced: doses of it are recorded but not charged until a price is set here."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """
            WITH v AS (SELECT DISTINCT vaccine_name FROM royan_vaccine_schedule
                       UNION SELECT vaccine_name FROM royan_vaccine_service_map)
            SELECT v.vaccine_name, s.id AS service_id, s.name AS service_name, s.base_price AS price,
                   m.updated_by, m.updated_at,
                   (SELECT jsonb_build_object('old_price', c.old_price, 'new_price', c.new_price, 'changed_by', c.changed_by,
                                              'changed_at', c.changed_at)
                      FROM royan_service_price_changes c WHERE c.service_id = s.id ORDER BY c.changed_at DESC LIMIT 1) AS last_change
            FROM v LEFT JOIN royan_vaccine_service_map m ON m.vaccine_name = v.vaccine_name
                   LEFT JOIN royan_service_catalog s ON s.id = m.service_id
            ORDER BY (COALESCE(s.base_price, 0) > 0), v.vaccine_name""")
    for r in rows:
        r["price"] = float(r["price"]) if r.get("price") is not None else None
        r["unpriced"] = not r["price"]
    roles = {str(x).lower() for x in (user.get("roles") or [])}
    return {"vaccines": rows, "unpriced": sum(1 for r in rows if r["unpriced"]), "can_edit": bool(roles & _PRICE_SETTERS)}


@router.put("/vaccine-prices/{vaccine_name}")
def set_vaccine_price(vaccine_name: str, payload: VaccinePriceSet, user=Depends(verify_jwt)):
    """Set what a vaccine costs. If it already has a price-list item, that item's price changes (for every patient
    from now on; bills already raised keep their price). If it has none, a price-list item is created for it - or it
    is linked to an existing item. Every change is logged with the old and new price."""
    import re
    from src.fin.db import q1 as _q1, tx as _tx
    roles = {str(x).lower() for x in (user.get("roles") or [])}
    if not roles & _PRICE_SETTERS:
        raise HTTPException(status_code=403, detail="Your role cannot change vaccine prices")
    from src.services.grants import VACCINES, require_prices
    require_prices(user, VACCINES)      # unless switched off for them on User Access (22 Dec 2026)
    if payload.price is None and payload.service_id is None:
        raise HTTPException(status_code=422, detail="Give a price or the price-list item to bill it as")
    who = user.get("email") or user.get("sub") or "staff"
    with _tx() as conn:
        known = _q1(conn, """SELECT 1 AS x FROM royan_vaccine_schedule WHERE vaccine_name=%s
                             UNION SELECT 1 AS x FROM royan_vaccine_service_map WHERE vaccine_name=%s""", (vaccine_name, vaccine_name))
        if not known:
            raise HTTPException(status_code=404, detail=f"'{vaccine_name}' is not on the vaccine schedule")
        if payload.service_id is not None:
            svc = _q1(conn, "SELECT id, name, base_price FROM royan_service_catalog WHERE id=%s AND COALESCE(is_active, true)",
                      (payload.service_id,))
            if not svc:
                raise HTTPException(status_code=422, detail="That price-list item does not exist")
        else:
            svc = _q1(conn, """SELECT s.id, s.name, s.base_price FROM royan_vaccine_service_map m
                               JOIN royan_service_catalog s ON s.id = m.service_id WHERE m.vaccine_name=%s""", (vaccine_name,))
        created = False
        if not svc:
            name = f"{vaccine_name.upper()} - IMMUNISATION"
            code = "VAC-" + re.sub(r"[^A-Z0-9]+", "-", vaccine_name.upper()).strip("-")
            svc = _q1(conn, """INSERT INTO royan_service_catalog (service_code, name, category, base_price)
                               VALUES (%s, %s, 'immunisation', %s)
                               ON CONFLICT (service_code) DO UPDATE SET is_active = true, base_price = EXCLUDED.base_price, updated_at = now()
                               RETURNING id, name, base_price""", (code, name, payload.price or 0))
            created = True
            _q1(conn, """INSERT INTO royan_service_price_changes (service_id, old_price, new_price, reason, changed_by)
                         VALUES (%s, NULL, %s, %s, %s) RETURNING id""",
                (svc["id"], svc["base_price"], payload.reason or f"New price item for {vaccine_name}", who))
        old = float(svc["base_price"] or 0)
        if payload.price is not None and not created and float(payload.price) != old:
            _q1(conn, "UPDATE royan_service_catalog SET base_price=%s, updated_at=now() WHERE id=%s RETURNING id",
                (payload.price, svc["id"]))
            _q1(conn, """INSERT INTO royan_service_price_changes (service_id, old_price, new_price, reason, changed_by)
                         VALUES (%s, %s, %s, %s, %s) RETURNING id""",
                (svc["id"], old, payload.price, payload.reason or f"Vaccine price ({vaccine_name})", who))
        _q1(conn, """INSERT INTO royan_vaccine_service_map (vaccine_name, service_id, updated_by, updated_at)
                     VALUES (%s, %s, %s, now())
                     ON CONFLICT (vaccine_name) DO UPDATE SET service_id = EXCLUDED.service_id,
                         updated_by = EXCLUDED.updated_by, updated_at = now() RETURNING vaccine_name""",
            (vaccine_name, svc["id"], who))
        row = _q1(conn, "SELECT id, name, base_price FROM royan_service_catalog WHERE id=%s", (svc["id"],))
    audit_event("vaccine_price_set", {"vaccine": vaccine_name, "service_id": row["id"], "old_price": old if not created else None,
                                      "new_price": float(row["base_price"]), "created_item": created},
                actor_id=user.get("sub"), subject_type="service", subject_id=str(row["id"]))
    return {"ok": True, "vaccine_name": vaccine_name, "service_id": row["id"], "service_name": row["name"],
            "price": float(row["base_price"]), "created_item": created}


# ---------------------------------------------------------------------------
# Babies roster — hospital-wide, not scoped to a single mother
# ---------------------------------------------------------------------------

class BabyRegister(BaseModel):
    mother_patient_id: int
    first_name: str = Field(..., min_length=1, max_length=100)
    middle_name: Optional[str] = Field(None, max_length=100)
    last_name: Optional[str] = Field(None, max_length=100)   # defaults to mother's last name
    date_of_birth: str = Field(..., description="ISO date")
    gender: Optional[str] = None
    place_of_birth: Optional[str] = None
    father_name: Optional[str] = None


@router.post("/babies/register", status_code=201)
def register_baby(payload: BabyRegister, user=Depends(verify_jwt)):
    """Start a new baby directly onto the immunisation program — the
    Immunisation page's "New Baby" entry point. Unlike add_newborn_assessment
    (gated behind a delivery record in this system), this covers any baby
    brought in for vaccination, including ones born elsewhere. The mother
    link is mandatory, not optional — a baby record can never be created
    without a resolved, real mother patient behind it."""
    mother = db.table(TABLE_PATIENTS).select("id,last_name,hmo_provider,hmo_id,mrn").eq("id", payload.mother_patient_id).execute()
    if not mother.data:
        raise HTTPException(status_code=404, detail=f"Mother patient {payload.mother_patient_id} not found")
    mother_row = mother.data[0]

    if payload.gender and payload.gender not in {"male", "female", "other", "prefer_not_to_say"}:
        raise HTTPException(status_code=422, detail="gender must be one of male/female/other/prefer_not_to_say")

    baby_patient = {
        "mrn": _generate_mrn(),
        "first_name": payload.first_name.strip(),
        "middle_name": (payload.middle_name or "").strip() or None,
        "last_name": (payload.last_name or mother_row.get("last_name") or "Unknown").strip(),
        "date_of_birth": payload.date_of_birth,
        "gender": payload.gender,
        "hmo_provider": mother_row.get("hmo_provider"),
        "hmo_id": mother_row.get("hmo_id"),
        "mother_patient_id": payload.mother_patient_id,
        "registered_by": user.get("sub") or "system",
    }
    if payload.father_name:
        baby_patient["father_name"] = payload.father_name
    if payload.place_of_birth:
        baby_patient["place_of_birth"] = payload.place_of_birth

    try:
        result = db.table(TABLE_PATIENTS).insert(baby_patient).execute()
    except Exception as exc:
        logger.error("Baby registration failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to register baby")
    baby = result.data[0] if result.data else baby_patient

    audit_event(
        "baby_registered",
        {"mother_patient_id": payload.mother_patient_id, "mrn": baby.get("mrn")},
        actor_id=user.get("sub"),
        subject_type="patient",
        subject_id=str(baby.get("id") or ""),
    )
    return {"ok": True, "baby": baby}


@router.get("/babies")
def list_all_babies(
    search: Optional[str] = Query(None, description="Match against first/last name or MRN"),
    status: Optional[str] = Query(None, description="Filter: overdue | due_soon | up_to_date"),
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """Hospital-wide roster of babies in the immunisation program — powers the
    dedicated Immunisation page (there was previously no way to browse babies
    without already knowing a specific patient ID). A "baby" is any patient
    linked to a mother via mother_patient_id (created through the Newborn
    Assessment flow) OR any patient with at least one immunisation record on
    file (covers a pediatric patient registered directly, without an ANC/
    delivery record in this system)."""
    linked = db.table(TABLE_PATIENTS).select("id").is_("mother_patient_id", "not_null").execute()
    dosed = db.table(TABLE_IMMUNISATION).select("patient_id").execute()
    candidate_ids = {r["id"] for r in (linked.data or [])} | {r["patient_id"] for r in (dosed.data or []) if r.get("patient_id")}

    if not candidate_ids:
        return {"babies": [], "count": 0}

    query = (
        db.table(TABLE_PATIENTS)
        .select("id,mrn,first_name,last_name,date_of_birth,gender,mother_patient_id")
        .in_("id", list(candidate_ids))
    )
    if search:
        like = f"%{search}%"
        query = query.or_(f"first_name.ilike.{like},last_name.ilike.{like},mrn.ilike.{like}")
    babies = query.order("date_of_birth", desc=True).limit(limit).execute().data or []

    if not babies:
        return {"babies": [], "count": 0}

    baby_ids = [b["id"] for b in babies]
    mother_ids = [b["mother_patient_id"] for b in babies if b.get("mother_patient_id")]

    imm_rows = (
        db.table(TABLE_IMMUNISATION).select("patient_id,vaccine_name,date_given").in_("patient_id", baby_ids).execute()
    ).data or []
    imm_by_patient: dict[int, list[dict]] = {}
    for r in imm_rows:
        imm_by_patient.setdefault(r["patient_id"], []).append(r)

    mothers_by_id: dict[int, dict] = {}
    if mother_ids:
        mothers = db.table(TABLE_PATIENTS).select("id,first_name,last_name,mrn").in_("id", mother_ids).execute()
        mothers_by_id = {m["id"]: m for m in (mothers.data or [])}

    schedule = db.table(TABLE_VACCINE_SCHEDULE).select("*").order("age_days").execute().data or []

    roster = []
    for baby in babies:
        dob = _as_date(baby.get("date_of_birth"))
        _rows, summary = _compute_immunisation_status(dob, imm_by_patient.get(baby["id"], []), schedule)
        mother = mothers_by_id.get(baby.get("mother_patient_id"))
        roster.append({
            **baby,
            "mother_name": f"{mother['first_name']} {mother['last_name']}" if mother else None,
            "mother_mrn": mother.get("mrn") if mother else None,
            "overall_status": summary["overall_status"],
            "has_any_record": summary["has_any_record"],
            "overdue_count": summary["overdue_count"],
            "upcoming_count": summary["upcoming_count"],
            "next_due": summary["next_due"],
            "oldest_overdue": summary["oldest_overdue"],
        })

    if status:
        roster = [b for b in roster if b["overall_status"] == status]

    return {"babies": roster, "count": len(roster)}


@router.get("/babies/{patient_id}")
def get_baby_detail(patient_id: int, user=Depends(verify_jwt)):
    """Combined bio header for a baby's Vaccination Record page: the patient
    row (incl. father_name/place_of_birth), their birth stats from the
    newborn assessment, and their mother's identity."""
    patient = db.table(TABLE_PATIENTS).select(
        "id,mrn,first_name,last_name,date_of_birth,gender,father_name,place_of_birth,"
        "address,phone,allergies,mother_patient_id"
    ).eq("id", patient_id).execute()
    if not patient.data:
        raise HTTPException(status_code=404, detail=f"Patient {patient_id} not found")
    baby = patient.data[0]

    assessment = (
        db.table(TABLE_NEWBORN_ASSESSMENT)
        .select("birth_weight_kg,length_cm,head_circumference_cm,apgar_1min,apgar_5min,apgar_10min")
        .eq("patient_id", patient_id)
        .execute()
    )
    baby["newborn_assessment"] = assessment.data[0] if assessment.data else None

    mother = None
    if baby.get("mother_patient_id"):
        m = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name,phone").eq("id", baby["mother_patient_id"]).execute()
        mother = m.data[0] if m.data else None
    baby["mother"] = mother

    return {"baby": baby}


# ---------------------------------------------------------------------------
# Summary endpoint — useful for dashboard
# ---------------------------------------------------------------------------

_STATS_CACHE: dict = {}
_MCH_DEPT = "(obstet|gyn|mch|matern|antenat)"


@router.get("/stats")
def mch_stats(user=Depends(verify_jwt)):
    """Summary counts for MCH dashboard. Counted in the database (it used to pull every ANC, delivery
    and immunisation row into Python) and held for a minute, since every MCH page load asks for it."""
    import time
    from src.fin.db import q, tx
    hit = _STATS_CACHE.get("v")
    if hit and time.monotonic() - hit[0] < 60:
        return hit[1]
    today = datetime.now(timezone.utc).date()
    with tx() as conn:
        anc = {r["status"]: int(r["n"]) for r in q(conn, f"SELECT status, COUNT(*) AS n FROM {TABLE_ANC_RECORDS} GROUP BY 1")}
        mode_counts = {(r["m"] or "other"): int(r["n"]) for r in
                       q(conn, f"SELECT mode_of_delivery AS m, COUNT(*) AS n FROM {TABLE_DELIVERY_RECORDS} GROUP BY 1")}
        vaccine_counts = {(r["v"] or "other"): int(r["n"]) for r in
                          q(conn, f"SELECT vaccine_name AS v, COUNT(*) AS n FROM {TABLE_IMMUNISATION} GROUP BY 1")}
        # Encounter-based counts from historical Hope migration data
        try:
            enc = q(conn, """SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at >= %s) AS today
                             FROM royan_encounters WHERE department ~* %s""", (today, _MCH_DEPT))[0]
        except Exception:
            logger.exception("mch stats: encounter counts failed")
            enc = {"total": 0, "today": 0}
        now_ = q(conn, f"""SELECT count(*) FILTER (WHERE {_ANC_VIEWS['current']}) AS current, count(*) FILTER (WHERE {_ANC_VIEWS['due']}) AS due,
                                   count(*) FILTER (WHERE {_ANC_VIEWS['missed']}) AS missed, count(*) FILTER (WHERE {_ANC_VIEWS['risk']}) AS risk {_ANC_FROM}
                            WHERE r.status = 'active'""")[0]
        born = q(conn, f"SELECT count(*) AS n FROM {TABLE_DELIVERY_RECORDS} WHERE delivery_date >= date_trunc('year', CURRENT_DATE)")[0]["n"]
    total_anc = sum(anc.values())
    enc_total = int(enc["total"] or 0)
    out = {
        "anc": {"total": total_anc or enc_total, "active": anc.get("active", 0),
                "delivered": anc.get("delivered", 0), "referred": anc.get("referred", 0)},
        "register": {**{k: int(v or 0) for k, v in now_.items()}, "delivered_this_year": int(born or 0)},
        "encounters": {"total": enc_total, "today": int(enc["today"] or 0)},
        "delivery_modes": mode_counts,
        "immunisation_counts": vaccine_counts,
    }
    _STATS_CACHE["v"] = (time.monotonic(), out)
    return out
