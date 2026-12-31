"""
Nursing Router — RoyanHealth / Royan Hospital
================================================
Covers inpatient nursing workflows: vitals, care plans, pain scores,
fluid balance, and nursing notes.

Endpoints:
  POST /nursing/vitals                              – Record a vitals set
  GET  /nursing/vitals/{patient_id}                 – Patient vitals history
  POST /nursing/care-plans                          – Create care plan
  GET  /nursing/care-plans/{patient_id}             – List care plans
  PATCH /nursing/care-plans/{plan_id}               – Update care plan
  POST /nursing/fluid-balance                       – Log a fluid balance entry
  GET  /nursing/fluid-balance/{encounter_id}        – 24-hour fluid balance summary
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.db import db, audit_event
from src.middleware import verify_jwt
from src.services.clinical_shared import get_patient_allergies, attach_staff_names
from src.services.event_service import emit_clinical_event
from src.constants import (
    TABLE_VITALS,
    TABLE_NURSING_CARE_PLANS,
    TABLE_FLUID_BALANCE,
    TABLE_MAR_ENTRIES,
    MAR_STATUS_ALLOWED,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/nursing", tags=["Nursing"])

CARE_PLAN_STATUSES = {"active", "resolved", "deferred", "discontinued"}
FLUID_TYPES        = {"intake", "output"}
PAIN_SCALE_MAX     = 10


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class VitalsCreate(BaseModel):
    patient_id: int
    encounter_id: Optional[int] = None
    temperature: Optional[float] = None       # Celsius
    pulse: Optional[int] = None               # bpm
    respiratory_rate: Optional[int] = None    # breaths/min
    bp_systolic: Optional[int] = None         # mmHg
    bp_diastolic: Optional[int] = None        # mmHg
    spo2: Optional[float] = None              # %
    weight: Optional[float] = None            # kg
    height: Optional[float] = None            # cm
    bmi: Optional[float] = None
    pain_score: Optional[int] = Field(None, ge=0, le=10)
    gcs: Optional[int] = Field(None, ge=3, le=15)   # Glasgow Coma Scale
    blood_glucose: Optional[float] = None     # mmol/L
    notes: Optional[str] = None
    taken_by: Optional[str] = None            # royan_staff id of the nurse who took them, when not the one signed in

    model_config = {"extra": "ignore"}


class CarePlanCreate(BaseModel):
    patient_id: int
    encounter_id: Optional[int] = None
    problem: str = Field(..., min_length=1, max_length=500)
    goal: Optional[str] = None
    interventions: Optional[str] = None       # free-text or JSON
    evaluation: Optional[str] = None
    priority: str = "medium"                  # low | medium | high | critical
    status: str = "active"
    assigned_to: Optional[str] = None
    review_date: Optional[str] = None

    model_config = {"extra": "ignore"}


class CarePlanUpdate(BaseModel):
    goal: Optional[str] = None
    interventions: Optional[str] = None
    evaluation: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    assigned_to: Optional[str] = None
    review_date: Optional[str] = None

    model_config = {"extra": "ignore"}


class FluidEntry(BaseModel):
    patient_id: int
    encounter_id: int
    fluid_type: str                            # intake | output
    route: Optional[str] = None               # oral | iv | ng | urine | drain | vomit | etc.
    volume_ml: float = Field(..., gt=0)
    fluid_name: Optional[str] = None          # "Normal Saline", "Urine", etc.
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


# ---------------------------------------------------------------------------
# Endpoints — Vitals
# ---------------------------------------------------------------------------

# What a reading can be (Reliability Console, 28 Dec 2026: a height typed in metres made a BMI too big to save, and the
# nurse saw a server error). Outside these the nurse is told what is wrong; nothing is saved half right.
_VITAL_RANGES = {"temperature": (25, 45, "°C"), "pulse": (0, 300, "beats a minute"), "respiratory_rate": (0, 100, "breaths a minute"),
                 "bp_systolic": (0, 300, "mmHg"), "bp_diastolic": (0, 200, "mmHg"), "spo2": (0, 100, "%"),
                 "weight": (0.2, 500, "kg"), "height": (20, 272, "cm"), "blood_glucose": (0, 2000, "")}
_VITAL_NAMES = {"temperature": "Temperature", "pulse": "Pulse", "respiratory_rate": "Breathing rate", "bp_systolic": "Systolic BP",
                "bp_diastolic": "Diastolic BP", "spo2": "SpO2", "weight": "Weight", "height": "Height", "blood_glucose": "Blood glucose"}


def _check_vitals(data: dict) -> dict:
    """A height of 3 or less was given in metres: it is kept in cm. Each reading must be one a patient can have."""
    h = data.get("height")
    if h is not None and 0 < float(h) <= 3:
        data["height"] = round(float(h) * 100, 1)
    for k, (lo, hi, unit) in _VITAL_RANGES.items():
        v = data.get(k)
        if v is None:
            continue
        if not (lo <= float(v) <= hi):
            hint = " It looks like °F: enter it in °C." if k == "temperature" and 77 <= float(v) <= 113 else ""
            raise HTTPException(status_code=422, detail=f"{_VITAL_NAMES[k]} {v:g} is not possible: it must be between {lo:g} and {hi:g}{' ' + unit if unit else ''}.{hint}")
    return data


def _bmi(w, h):
    try:
        b = round(float(w) / ((float(h) / 100) ** 2), 1) if w and h else None
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    return b if b is not None and 0 < b < 200 else None

@router.post("/vitals", status_code=201)
def record_vitals(payload: VitalsCreate, user=Depends(verify_jwt)):
    """Record a vitals observation for a patient."""
    data = _check_vitals(payload.model_dump(exclude_none=True))

    # Auto-calculate BMI if height + weight present and bmi not supplied
    if not data.get("bmi") and data.get("weight") and data.get("height"):
        data["bmi"] = _bmi(data["weight"], data["height"])
    if data.get("bmi") is not None and not (0 < float(data["bmi"]) < 200):
        data["bmi"] = None

    data["recorded_by"] = user.get("sub") or "system"
    taken_by = data.pop("taken_by", None)
    if taken_by:
        # the vitals room: the nurse named in the window took them (nurses, 23 Dec 2026), and is shown as who did
        try:
            s = db.table("royan_staff").select("user_id,full_name").eq("id", taken_by).limit(1).execute().data
            if s and s[0].get("user_id"):
                data["recorded_by"] = str(s[0]["user_id"])
            elif s:
                data["notes"] = "; ".join(x for x in (data.get("notes"), f"Taken by {s[0].get('full_name')}") if x)
        except Exception:
            logger.exception("taken_by lookup failed")

    try:
        result = db.table(TABLE_VITALS).insert(data).execute()
    except Exception as exc:
        logger.error("Vitals insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save vitals")

    row = (result.data or [data])[0]
    if payload.encounter_id:
        from src.services import nurse_assign
        nurse_assign.take(payload.encounter_id, user)    # the nurse taking vitals is the patient's nurse, if nobody is (22 Dec 2026)
    audit_event(
        "vitals_recorded",
        {"pain_score": payload.pain_score, "spo2": payload.spo2},
        actor_id=user.get("sub"),
        subject_type="vitals",
        subject_id=str(row.get("id") or ""),
    )
    emit_clinical_event(
        event_type="VITALS_RECORDED",
        encounter_id=payload.encounter_id,
        patient_id=payload.patient_id,
        entity_type="vitals",
        entity_id=row.get("id"),
        performed_by=user.get("sub"),
        event_data={"pain_score": payload.pain_score, "spo2": payload.spo2},
    )
    return {"ok": True, "vitals": row}


VITAL_FIELDS = ("temperature", "pulse", "respiratory_rate", "bp_systolic", "bp_diastolic", "spo2", "weight", "height",
                "pain_score", "gcs", "blood_glucose", "notes")


class VitalsUpdate(BaseModel):
    temperature: Optional[float] = None
    pulse: Optional[int] = None
    respiratory_rate: Optional[int] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    spo2: Optional[float] = None
    weight: Optional[float] = None
    height: Optional[float] = None
    pain_score: Optional[int] = Field(None, ge=0, le=10)
    gcs: Optional[int] = Field(None, ge=3, le=15)
    blood_glucose: Optional[float] = None
    notes: Optional[str] = None
    reason: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.patch("/vitals/{vitals_id}")
def correct_vitals(vitals_id: int, payload: VitalsUpdate, user=Depends(verify_jwt)):
    """Correct a saved set of vitals, from any screen that shows them (client, 23 Dec 2026). The reading keeps its time
    and who took it; it is marked corrected with who did it, and the values before are kept in the audit log.
    A field sent empty is cleared; a field not sent stays as it is. Vitals brought over from Hope stay as they were."""
    rows = db.table(TABLE_VITALS).select("*").eq("id", vitals_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Those vitals were not found")
    v = rows[0]
    if v.get("external_source"):
        raise HTTPException(status_code=409, detail="These vitals came from Hope and are kept as they were. Record new vitals instead.")
    sent = _check_vitals(payload.model_dump(include=set(payload.model_fields_set) & set(VITAL_FIELDS)))
    if "notes" in sent:
        sent["notes"] = (sent["notes"] or "").strip() or None
    same = lambda a, b: (a is None and b is None) or (a is not None and b is not None and (str(a) == str(b) or _num_eq(a, b)))
    changes = {k: val for k, val in sent.items() if not same(val, v.get(k))}
    if not changes:
        raise HTTPException(status_code=422, detail="Nothing was changed")
    if all(changes.get(k, v.get(k)) is None for k in VITAL_FIELDS if k != "notes"):
        raise HTTPException(status_code=422, detail="Keep at least one reading")
    if {"weight", "height"} & set(changes):
        w, h = changes.get("weight", v.get("weight")), changes.get("height", v.get("height"))
        changes["bmi"] = _bmi(w, h)
    from src.routers.queue_clinical import _resolve_author_name
    from src.services.patient_context import invalidate_patient_context
    who = _resolve_author_name(user)
    reason = (payload.reason or "").strip() or None
    db.table(TABLE_VITALS).update({**changes, "corrected_at": datetime.now(timezone.utc).isoformat(), "corrected_by": who,
                                   "correction_reason": reason}).eq("id", vitals_id).execute()
    invalidate_patient_context(v["patient_id"])
    audit_event("vitals_corrected", {"vitals_id": vitals_id, "encounter_id": v.get("encounter_id"), "reason": reason,
                                     "before": {k: v.get(k) for k in changes}, "after": changes},
                actor_id=user.get("sub"), subject_type="vitals", subject_id=str(vitals_id))
    row = (db.table(TABLE_VITALS).select("*").eq("id", vitals_id).limit(1).execute().data or [v])[0]
    return {"ok": True, "vitals": row, "changed": sorted(changes)}


def _num_eq(a, b) -> bool:
    try:
        return float(a) == float(b)
    except (TypeError, ValueError):
        return False


@router.get("/vitals/{patient_id}")
def list_vitals(
    patient_id: int,
    encounter_id: Optional[int] = Query(None),
    limit: int = Query(50, ge=1, le=1000),   # the printed record asks for every reading (client, 31 Dec 2026)
    user=Depends(verify_jwt),
):
    """Return vitals history for a patient, most recent first."""
    query = (
        db.table(TABLE_VITALS)
        .select("*")
        .eq("patient_id", patient_id)
        .order("recorded_at", desc=True)
        .limit(limit)
    )
    if encounter_id:
        query = query.eq("encounter_id", encounter_id)
    result = query.execute()
    vitals = result.data or []
    # Resolve the recorder's JWT sub (a uuid) to a display name so the Vitals
    # card and history dialog read "Recorded by <name>", not a raw uuid.
    attach_staff_names(vitals, {"recorded_by": "recorded_by_name"})
    return {
        "vitals": vitals,
        "count": len(vitals),
        "patient_id": patient_id,
        "allergies": get_patient_allergies(patient_id),
    }


# ---------------------------------------------------------------------------
# Endpoints — Care Plans
# ---------------------------------------------------------------------------

@router.post("/care-plans", status_code=201)
def create_care_plan(payload: CarePlanCreate, user=Depends(verify_jwt)):
    """Create a nursing care plan entry for a patient problem."""
    if payload.status not in CARE_PLAN_STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {CARE_PLAN_STATUSES}")

    data = payload.model_dump(exclude_none=True)
    data["created_by"] = user.get("sub") or "system"

    try:
        result = db.table(TABLE_NURSING_CARE_PLANS).insert(data).execute()
    except Exception as exc:
        logger.error("Care plan insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save care plan")

    plan = (result.data or [data])[0]
    audit_event("care_plan_created", {"problem": payload.problem}, actor_id=user.get("sub"), subject_type="care_plan", subject_id=str(plan.get("id") or ""))
    return {"ok": True, "care_plan": plan}


@router.get("/care-plans/{patient_id}")
def list_care_plans(
    patient_id: int,
    encounter_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    """List nursing care plans for a patient."""
    query = db.table(TABLE_NURSING_CARE_PLANS).select("*").eq("patient_id", patient_id).order("created_at", desc=True)
    if encounter_id:
        query = query.eq("encounter_id", encounter_id)
    if status:
        query = query.eq("status", status)
    plans = query.execute().data or []
    attach_staff_names(plans, {"created_by": "created_by_name"})
    return {"care_plans": plans, "count": len(plans)}


@router.patch("/care-plans/{plan_id}")
def update_care_plan(plan_id: int, payload: CarePlanUpdate, user=Depends(verify_jwt)):
    r = db.table(TABLE_NURSING_CARE_PLANS).select("id").eq("id", plan_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Care plan {plan_id} not found")
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No update fields provided")
    if updates.get("status") and updates["status"] not in CARE_PLAN_STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {CARE_PLAN_STATUSES}")
    db.table(TABLE_NURSING_CARE_PLANS).update(updates).eq("id", plan_id).execute()
    return {"ok": True, "plan_id": plan_id}


# ---------------------------------------------------------------------------
# Endpoints — Fluid Balance
# ---------------------------------------------------------------------------

@router.post("/fluid-balance", status_code=201)
def log_fluid_entry(payload: FluidEntry, user=Depends(verify_jwt)):
    """Log a single fluid intake or output entry for a patient encounter."""
    if payload.fluid_type not in FLUID_TYPES:
        raise HTTPException(status_code=422, detail=f"fluid_type must be one of {FLUID_TYPES}")

    data = payload.model_dump(exclude_none=True)
    data["recorded_by"] = user.get("sub") or "system"

    try:
        result = db.table(TABLE_FLUID_BALANCE).insert(data).execute()
    except Exception as exc:
        logger.error("Fluid balance insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save fluid entry")

    row = (result.data or [data])[0]
    return {"ok": True, "entry": row}


@router.get("/fluid-balance/{encounter_id}")
def get_fluid_balance(encounter_id: int, user=Depends(verify_jwt)):
    """Return all fluid entries for an encounter with running totals."""
    result = (
        db.table(TABLE_FLUID_BALANCE)
        .select("*")
        .eq("encounter_id", encounter_id)
        .order("recorded_at")
        .execute()
    )
    entries = result.data or []
    total_intake  = sum(float(e.get("volume_ml") or 0) for e in entries if e.get("fluid_type") == "intake")
    total_output  = sum(float(e.get("volume_ml") or 0) for e in entries if e.get("fluid_type") == "output")
    balance       = round(total_intake - total_output, 1)
    return {
        "entries": entries,
        "count": len(entries),
        "total_intake_ml": round(total_intake, 1),
        "total_output_ml": round(total_output, 1),
        "balance_ml": balance,
        "encounter_id": encounter_id,
    }


# ---------------------------------------------------------------------------
# Endpoints — MAR (Medication Administration Record)
# ---------------------------------------------------------------------------

class MARCreate(BaseModel):
    encounter_id: int
    patient_id: int
    prescription_id: Optional[int] = None
    drug_name: str = Field(..., min_length=1, max_length=200)
    dose: Optional[str] = None
    route: Optional[str] = None
    scheduled_time: Optional[str] = None   # ISO datetime when dose was scheduled
    administered_at: Optional[str] = None  # ISO datetime when actually given
    status: str = "administered"
    notes: Optional[str] = None
    override_reason: Optional[str] = None  # required if status is "held" or "refused"

    model_config = {"extra": "ignore"}


class MARUpdate(BaseModel):
    status: Optional[str] = None
    administered_at: Optional[str] = None
    notes: Optional[str] = None
    override_reason: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.post("/mar", status_code=201)
def record_mar_entry(payload: MARCreate, user=Depends(verify_jwt)):
    """Record a medication administration event."""
    if payload.status not in MAR_STATUS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"status must be one of {MAR_STATUS_ALLOWED}")

    if payload.status in {"held", "refused"} and not payload.override_reason:
        raise HTTPException(status_code=422, detail="override_reason is required when status is held or refused")

    data = payload.model_dump(exclude_none=True)
    data["administered_by"] = user.get("sub") or "system"

    # A "scheduled" future dose legitimately has no administered_at yet.
    # Every other status represents something that happened right now — the
    # UI never collects this field, so without a server-side default every
    # row was silently left NULL, breaking both the "Administered" column
    # and list_mar's ORDER BY administered_at.
    if payload.status != "scheduled" and not data.get("administered_at"):
        data["administered_at"] = _now()

    try:
        result = db.table(TABLE_MAR_ENTRIES).insert(data).execute()
    except Exception as exc:
        logger.error("MAR insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save MAR entry")

    row = (result.data or [data])[0]
    audit_event(
        "mar_recorded",
        {"drug": payload.drug_name, "status": payload.status},
        actor_id=user.get("sub"),
        subject_type="mar",
        subject_id=str(row.get("id") or ""),
    )
    return {"ok": True, "mar_entry": row}


@router.get("/mar/{encounter_id}")
def list_mar(
    encounter_id: int,
    status: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    """Return the MAR for an encounter, grouped with status summary."""
    query = (
        db.table(TABLE_MAR_ENTRIES)
        .select("*")
        .eq("encounter_id", encounter_id)
        .order("administered_at", desc=True)
    )
    if status:
        query = query.eq("status", status)
    result = query.execute()
    entries = result.data or []
    attach_staff_names(entries, {"administered_by": "administered_by_name"})

    summary: dict[str, int] = {}
    for e in entries:
        s = e.get("status", "unknown")
        summary[s] = summary.get(s, 0) + 1

    return {
        "mar": entries,
        "count": len(entries),
        "summary": summary,
        "encounter_id": encounter_id,
    }


@router.patch("/mar/{entry_id}")
def update_mar_entry(entry_id: int, payload: MARUpdate, user=Depends(verify_jwt)):
    """Update the status or notes of a MAR entry."""
    r = db.table(TABLE_MAR_ENTRIES).select("id").eq("id", entry_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"MAR entry {entry_id} not found")

    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No update fields provided")
    if updates.get("status"):
        if updates["status"] not in MAR_STATUS_ALLOWED:
            raise HTTPException(status_code=422, detail=f"status must be one of {MAR_STATUS_ALLOWED}")
        if updates["status"] in {"held", "refused"} and not updates.get("override_reason"):
            raise HTTPException(status_code=422, detail="override_reason is required when status is held or refused")
        # Same server-side default as record_mar_entry — a "scheduled" entry
        # transitioning to any other status just happened right now.
        if updates["status"] != "scheduled" and not updates.get("administered_at"):
            updates["administered_at"] = _now()

    db.table(TABLE_MAR_ENTRIES).update(updates).eq("id", entry_id).execute()
    audit_event("mar_updated", updates, actor_id=user.get("sub"), subject_type="mar", subject_id=str(entry_id))
    return {"ok": True, "entry_id": entry_id}


# ---------------------------------------------------------------------------
# Endpoints — the flowsheet (client, 17 Dec 2026)
# ---------------------------------------------------------------------------
# One day of a patient on one sheet: a row for each observation, a column for each time it was taken. It is put together
# from what is already recorded (vitals, fluids, doses, the old system's chart), so nothing is written twice; one entry
# on the sheet saves the vitals as vitals and the fluids as fluids, and anything else as an observation of its own.

class ChartObservation(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    value: str = Field(..., min_length=1, max_length=200)
    unit: Optional[str] = Field(None, max_length=30)


class ChartEntry(BaseModel):
    patient_id: int
    encounter_id: int
    at: Optional[datetime] = None              # when it was taken; now when empty
    vitals: dict = Field(default_factory=dict)
    intake_ml: Optional[float] = Field(None, gt=0, le=20000)
    intake_name: Optional[str] = Field(None, max_length=120)
    output_ml: Optional[float] = Field(None, gt=0, le=20000)
    output_name: Optional[str] = Field(None, max_length=120)
    others: list[ChartObservation] = Field(default_factory=list, max_length=40)


_CHART_VITALS = (("temperature", "Temperature", "°C", 25, 45), ("pulse", "Pulse", "bpm", 0, 300), ("respiratory_rate", "Respiratory rate", "/min", 0, 150),
                 ("bp_systolic", "Blood pressure", "mmHg", 0, 320), ("bp_diastolic", None, None, 0, 250), ("spo2", "SpO₂", "%", 0, 100),
                 ("pain_score", "Pain score", "/10", 0, 10), ("gcs", "GCS", "/15", 3, 15), ("blood_glucose", "Blood glucose", "mmol/L", 0, 60),
                 ("weight", "Weight", "kg", 0, 400))


def _plain_number(v) -> str:
    return f"{float(v):g}"


@router.get("/chart/{patient_id}")
def nursing_chart(patient_id: int, day: Optional[date] = Query(None), user=Depends(verify_jwt)):
    from src.fin.db import q, tx
    P = {"p": patient_id}
    L = "AT TIME ZONE 'Africa/Lagos'"
    with tx() as conn:
        days = [r["d"] for r in q(conn, f"""
            SELECT d FROM (SELECT (recorded_at {L})::date AS d FROM royan_vitals WHERE patient_id = %(p)s
              UNION SELECT (recorded_at {L})::date FROM royan_fluid_balance WHERE patient_id = %(p)s
              UNION SELECT (NULLIF(administered_at, '')::timestamptz {L})::date FROM royan_mar_entries WHERE patient_id = %(p)s
              UNION SELECT (admin_time {L})::date FROM royan_medication_admin WHERE patient_id = %(p)s
              UNION SELECT observed_date FROM royan_nursing_flowsheet WHERE patient_id = %(p)s) x
            WHERE d IS NOT NULL ORDER BY d DESC LIMIT 120""", P)]
        today = q(conn, f"SELECT (now() {L})::date AS d")[0]["d"]
        the_day = day or (today if today in days or not days else days[0])
        P["d"] = the_day
        vit = q(conn, f"SELECT *, to_char(recorded_at {L}, 'HH24:MI') AS t FROM royan_vitals WHERE patient_id = %(p)s AND (recorded_at {L})::date = %(d)s ORDER BY recorded_at", P)
        flu = q(conn, f"SELECT *, to_char(recorded_at {L}, 'HH24:MI') AS t FROM royan_fluid_balance WHERE patient_id = %(p)s AND (recorded_at {L})::date = %(d)s ORDER BY recorded_at", P)
        mar = q(conn, f"""SELECT drug_name, dose, route, administered_by, status, to_char(at {L}, 'HH24:MI') AS t FROM (
                            SELECT drug_name, dose, route, administered_by, status, NULLIF(administered_at, '')::timestamptz AS at FROM royan_mar_entries WHERE patient_id = %(p)s
                            UNION ALL SELECT drug_name, dose_given, route, administered_by, COALESCE(status, 'given'), admin_time FROM royan_medication_admin WHERE patient_id = %(p)s) d
                          WHERE drug_name IS NOT NULL AND (at {L})::date = %(d)s ORDER BY at""", P)
        obs = q(conn, """SELECT observation_name, unit, value_text, recorded_by, COALESCE(NULLIF(actual_time, ''), lpad(hour_slot, 2, '0') || ':00') AS t
                         FROM royan_nursing_flowsheet WHERE patient_id = %(p)s AND observed_date = %(d)s ORDER BY id""", P)

    rows: dict = {}
    times: dict = {}

    def put(group: str, name: str, unit: Optional[str], t: Optional[str], value: str, by: Optional[str]):
        t = (t or "00:00")[:5]
        times.setdefault(t, set())
        if by:
            times[t].add(str(by))
        cell = rows.setdefault((group, name), {"group": group, "name": name, "unit": unit, "values": {}})["values"]
        cell[t] = f"{cell[t]}; {value}" if t in cell and cell[t] != value else value

    for v in vit:
        for key, name, unit, _lo, _hi in _CHART_VITALS:
            if name is None or v.get(key) is None:
                continue
            text = f"{v['bp_systolic']}/{v['bp_diastolic'] if v.get('bp_diastolic') is not None else '-'}" if key == "bp_systolic" else _plain_number(v[key])
            put("Vital signs", name, unit, v["t"], text, v.get("recorded_by"))
        if v.get("notes"):
            put("Remarks", "Remark", None, v["t"], v["notes"], v.get("recorded_by"))
    for o in obs:
        put("Observations", o["observation_name"], o["unit"], o["t"], o["value_text"], o.get("recorded_by"))
    for f in flu:
        put("Fluids", f"{'In' if f['fluid_type'] == 'intake' else 'Out'}: {f.get('fluid_name') or f.get('route') or 'fluid'}", "ml", f["t"],
            _plain_number(f["volume_ml"]), f.get("recorded_by"))
    for m in mar:
        put("Medicines", m["drug_name"], None, m["t"], " ".join(x for x in (m.get("dose"), m.get("route"), None if m["status"] in ("administered", "given") else m["status"]) if x) or "given",
            m.get("administered_by"))

    people = [{"by": b} for b in {b for s in times.values() for b in s}]
    attach_staff_names(people, {"by": "name"})
    names = {p["by"]: p.get("name") or p["by"] for p in people}
    order = {"Vital signs": 0, "Observations": 1, "Fluids": 2, "Medicines": 3, "Remarks": 4}
    rank = {n: i for i, (_k, n, *_r) in enumerate(_CHART_VITALS) if n}
    intake = sum(float(f["volume_ml"]) for f in flu if f["fluid_type"] == "intake")
    output = sum(float(f["volume_ml"]) for f in flu if f["fluid_type"] == "output")
    return {
        "day": str(the_day), "today": str(today), "days": [str(d) for d in days],
        "times": [{"t": t, "by": ", ".join(sorted(str(names.get(b, b)) for b in times[t]))} for t in sorted(times)],
        "rows": sorted(rows.values(), key=lambda r: (order[r["group"]], rank.get(r["name"], 99), r["name"])),
        "fluids": {"in": intake, "out": output, "balance": intake - output},
        # each set of vitals on the day, so a column's readings can be corrected from the chart (client, 23 Dec 2026)
        "vitals": [{k: v.get(k) for k in ("id", "t", "recorded_at", "external_source", *VITAL_FIELDS)} for v in vit],
    }


@router.post("/chart", status_code=201)
def add_to_chart(payload: ChartEntry, user=Depends(verify_jwt)):
    from src.fin.db import ex, q1, tx
    now = datetime.now(timezone.utc)
    at = payload.at or now
    at = at if at.tzinfo else at.replace(tzinfo=timezone(timedelta(hours=1)))
    if at > now + timedelta(minutes=5):
        raise HTTPException(422, "The time is in the future")
    if at < now - timedelta(days=3):
        raise HTTPException(422, "That is more than 3 days ago: write it as a note instead")
    vitals = {}
    for key, name, _unit, lo, hi in _CHART_VITALS:
        raw = payload.vitals.get(key)
        if raw in (None, ""):
            continue
        try:
            n = float(raw)
        except (TypeError, ValueError):
            raise HTTPException(422, f"{name or 'Diastolic pressure'}: type a number")
        if not lo <= n <= hi:
            raise HTTPException(422, f"{name or 'Diastolic pressure'}: {n:g} is outside {lo} to {hi}, check it")
        vitals[key] = int(n) if key in ("pulse", "respiratory_rate", "bp_systolic", "bp_diastolic", "pain_score", "gcs") else n
    if not (vitals or payload.others or payload.intake_ml or payload.output_ml):
        raise HTTPException(422, "Fill in at least one observation")
    who = user.get("sub") or "system"
    local = at.astimezone(timezone(timedelta(hours=1)))
    with tx() as conn:
        if not q1(conn, "SELECT 1 FROM royan_encounters WHERE id = %s AND patient_id = %s", (payload.encounter_id, payload.patient_id)):
            raise HTTPException(422, "That visit belongs to another patient")
        if vitals:
            cols = list(vitals)
            ex(conn, f"INSERT INTO royan_vitals (patient_id, encounter_id, recorded_by, recorded_at, {', '.join(cols)}) VALUES (%s,%s,%s,%s{',%s' * len(cols)})",
               (payload.patient_id, payload.encounter_id, who, at, *vitals.values()))
        for kind, ml, name in (("intake", payload.intake_ml, payload.intake_name), ("output", payload.output_ml, payload.output_name)):
            if ml:
                ex(conn, "INSERT INTO royan_fluid_balance (patient_id, encounter_id, fluid_type, volume_ml, fluid_name, recorded_by, recorded_at) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                   (payload.patient_id, payload.encounter_id, kind, ml, name or None, who, at))
        for o in payload.others:
            ex(conn, """INSERT INTO royan_nursing_flowsheet (patient_id, encounter_id, category_name, observation_name, unit, value_text, observed_date,
                           hour_slot, actual_time, recorded_by) VALUES (%s,%s,'Ward chart',%s,%s,%s,%s,%s,%s,%s)""",
               (payload.patient_id, payload.encounter_id, o.name.strip(), o.unit or None, o.value.strip(), local.date(), f"{local:%H}", f"{local:%H:%M}", who))
    audit_event("nursing_chart_entry", {"vitals": list(vitals), "others": len(payload.others)}, actor_id=who, subject_type="encounter", subject_id=str(payload.encounter_id))
    if vitals:
        emit_clinical_event(event_type="VITALS_RECORDED", encounter_id=payload.encounter_id, patient_id=payload.patient_id, entity_type="vitals",
                            performed_by=who, event_data={"pain_score": vitals.get("pain_score"), "spo2": vitals.get("spo2")})
    return {"ok": True, "day": str(local.date())}
