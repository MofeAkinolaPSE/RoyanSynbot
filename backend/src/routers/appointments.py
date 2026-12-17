"""Appointment slots and patient bookings."""
from __future__ import annotations

import asyncio
import logging
from datetime import date as Date, time as Time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.constants import APPOINTMENT_STATUS_ALLOWED, HOSPITAL_DEPARTMENTS, TABLE_APPOINTMENT_SLOTS, TABLE_APPOINTMENTS, TABLE_PATIENTS, TABLE_STAFF
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt
from src.routers.queue_clinical import open_encounter_for_patient
from src.services.realtime import realtime_hub

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/appointments", tags=["Appointments"])


# Who sees which appointments. Appointments belong to the doctor on their slot (slot.doctor_id ->
# royan_staff.id). A doctor sees only their own; the desk, nurses, operations and management book
# and run the whole diary, so they see everyone's unless they ask for their own (mine=true).
# The hospital-wide view is the Hospital Calendar.
DIARY_ROLES = {"admin", "management", "receptionist", "ops", "nurse"}
_NOBODY = "00000000-0000-0000-0000-000000000000"


def _my_staff_id(user: dict) -> Optional[str]:
    sub = user.get("sub")
    if not sub:
        return None
    try:
        r = db.table(TABLE_STAFF).select("id").eq("user_id", sub).limit(1).execute().data
    except Exception:
        return None
    return str(r[0]["id"]) if r else None


def _doctor_scope(user: dict, mine: bool = False) -> Optional[str]:
    """The doctor (royan_staff.id) whose appointments this caller is limited to, or None for everyone.
    A doctor with no HR record is limited to nobody rather than shown the whole hospital."""
    roles = {str(r).lower() for r in (user.get("roles") or [])}
    personal = mine or ("doctor" in roles and not roles & DIARY_ROLES)
    if not personal:
        return None
    return _my_staff_id(user) or _NOBODY


def _resolve_doctor(doctor_id: Optional[str], doctor_name: Optional[str]) -> tuple:
    """(doctor_id, doctor_name) for a new slot: by HR record if given, else the one doctor with that name."""
    if doctor_id:
        r = db.table(TABLE_STAFF).select("id,full_name,role").eq("id", doctor_id).limit(1).execute().data
        if not r or r[0].get("role") != "doctor":
            raise HTTPException(status_code=422, detail="Choose a doctor from the list")
        return str(r[0]["id"]), r[0]["full_name"]
    if doctor_name:
        from src.services.staff_onboarding import _name_score
        docs = db.table(TABLE_STAFF).select("id,full_name").eq("role", "doctor").is_("quarantined_at", None).execute().data or []
        best = [d for d in docs if _name_score(doctor_name, d["full_name"]) >= 0.95]
        if len(best) == 1:
            return str(best[0]["id"]), best[0]["full_name"]
        return None, doctor_name
    return None, None


class SlotCreate(BaseModel):
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = Field(None, max_length=200)
    provider_name: Optional[str] = Field(None, max_length=200)
    department: str = Field("OPD", max_length=100)
    slot_date: Optional[str] = None
    date: Optional[str] = None
    slot_time: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    duration_mins: Optional[int] = Field(None, gt=0)
    max_patients: Optional[int] = Field(None, ge=1)
    capacity: Optional[int] = Field(None, ge=1)

    model_config = {"extra": "ignore"}


class AppointmentBook(BaseModel):
    patient_id: int | str
    slot_id: int
    reason: Optional[str] = Field(None, max_length=1000)
    appointment_type: Optional[str] = Field(None, max_length=100)
    notes: Optional[str] = Field(None, max_length=2000)
    booked_by: Optional[str] = Field(None, max_length=200)

    model_config = {"extra": "ignore"}


class AppointmentCancel(BaseModel):
    cancellation_reason: Optional[str] = Field(None, max_length=1000)
    reason: Optional[str] = Field(None, max_length=1000)

    model_config = {"extra": "ignore"}


def _get_appointment(appointment_id: int) -> dict:
    result = db.table(TABLE_APPOINTMENTS).select("*").eq("id", appointment_id).limit(1).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Appointment {appointment_id} not found")
    return result.data[0]


def _get_slot(slot_id: int) -> dict:
    result = db.table(TABLE_APPOINTMENT_SLOTS).select("*").eq("id", slot_id).limit(1).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Slot {slot_id} not found")
    return result.data[0]


def _department(value: str | None) -> str:
    if value == "General OPD":
        return "OPD"
    return value if value in HOSPITAL_DEPARTMENTS else "OPD"


def _resolve_patient_id(value: int | str) -> int:
    if isinstance(value, int):
        return value
    text = str(value).strip()
    if text.isdigit():
        return int(text)
    patient = db.table(TABLE_PATIENTS).select("id").eq("mrn", text.upper()).limit(1).execute()
    if not patient.data:
        raise HTTPException(status_code=404, detail=f"Patient '{value}' not found")
    return int(patient.data[0]["id"])


def _duration(start_time: str, end_time: str | None, fallback: int | None) -> int:
    if fallback:
        return fallback
    if not end_time:
        return 15
    try:
        sh, sm = [int(part) for part in start_time[:5].split(":")]
        eh, em = [int(part) for part in end_time[:5].split(":")]
        mins = (eh * 60 + em) - (sh * 60 + sm)
        return mins if mins > 0 else 15
    except Exception:
        return 15


# Statuses that no longer occupy a slot's capacity — mirrors the
# `status NOT IN ('cancelled', 'no_show')` filter already used in
# view_model_factory.py's active-appointments query.
_SLOT_FREEING_STATUSES = {"cancelled", "no_show"}


def _slot_booked_counts(slot_ids: list[int]) -> dict[int, int]:
    """Batch-count appointments still occupying capacity, per slot_id."""
    if not slot_ids:
        return {}
    rows = db.table(TABLE_APPOINTMENTS).select("slot_id,status").in_("slot_id", slot_ids).execute().data or []
    counts: dict[int, int] = {}
    for row in rows:
        if row.get("status") in _SLOT_FREEING_STATUSES:
            continue
        sid = row.get("slot_id")
        counts[sid] = counts.get(sid, 0) + 1
    return counts


def _compute_end_time(slot_time: str | None, duration_mins: int | None) -> str | None:
    """Derive end_time from slot_time + duration_mins (a real, correctly
    populated column — see create_slot's _duration())."""
    if not slot_time:
        return None
    try:
        h, m = [int(p) for p in str(slot_time)[:5].split(":")]
        total = (h * 60 + m + int(duration_mins or 15)) % (24 * 60)
        return f"{total // 60:02d}:{total % 60:02d}"
    except Exception:
        return None


def _enrich(appointments: list[dict], slots: list[dict] | None = None) -> list[dict]:
    if slots is None:
        slot_ids = list({a.get("slot_id") for a in appointments if a.get("slot_id")})
        slots = []
        if slot_ids:
            slots = db.table(TABLE_APPOINTMENT_SLOTS).select("*").in_("id", slot_ids).execute().data or []
    slot_map = {s["id"]: s for s in slots or []}
    patient_ids = list({a.get("patient_id") for a in appointments if a.get("patient_id")})
    patient_map: dict = {}
    if patient_ids:
        try:
            patients = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name,phone,email,hmo_provider,hmo_id").in_("id", patient_ids).execute()
            patient_map = {p["id"]: p for p in patients.data or []}
        except Exception:
            patient_map = {}

    out = []
    for appt in appointments:
        slot = slot_map.get(appt.get("slot_id")) or {}
        patient = patient_map.get(appt.get("patient_id")) or {}
        patient_name = f"{patient.get('first_name', '')} {patient.get('last_name', '')}".strip() or None
        status = appt.get("status") or "booked"
        out.append({
            **appt,
            "patient": patient or None,
            "patient_name": patient_name,
            "mrn": patient.get("mrn"),
            "patient_phone": patient.get("phone"),
            "patient_email": patient.get("email"),
            "doctor_name": slot.get("doctor_name"),
            "department": slot.get("department"),
            "slot_date": slot.get("slot_date"),
            "slot_time": slot.get("slot_time"),
            "duration_mins": slot.get("duration_mins"),
            "appointment_type": appt.get("appointment_type") or appt.get("reason"),
            "slot": {
                "date": slot.get("slot_date"),
                "start_time": slot.get("slot_time"),
                "end_time": _compute_end_time(slot.get("slot_time"), slot.get("duration_mins")),
                "provider_name": slot.get("doctor_name"),
                "department": slot.get("department"),
            },
            "ui_status": "scheduled" if status in {"booked", "confirmed"} else status,
        })
    return out


@router.post("/slots", status_code=201)
def create_slot(payload: SlotCreate, user=Depends(verify_jwt)):
    doctor_id, doctor = _resolve_doctor(payload.doctor_id, payload.doctor_name or payload.provider_name)
    if not doctor:
        raise HTTPException(status_code=422, detail="Choose the doctor for this slot")
    slot_date = payload.slot_date or payload.date
    slot_time = payload.slot_time or payload.start_time
    if not slot_date or not slot_time:
        raise HTTPException(status_code=422, detail="slot_date and slot_time are required")
    data = {
        "doctor_name": doctor,
        "doctor_id": doctor_id,     # the slot - and every appointment booked into it - belongs to this doctor
        "department": _department(payload.department),
        "slot_date": slot_date,
        "slot_time": slot_time[:5],
        "duration_mins": _duration(slot_time, payload.end_time, payload.duration_mins),
        "max_patients": payload.max_patients or payload.capacity or 1,
        "is_available": True,
    }
    try:
        result = db.table(TABLE_APPOINTMENT_SLOTS).insert(data).execute()
    except Exception as exc:
        logger.error("Slot creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create slot")
    return {"ok": True, "slot": (result.data or [data])[0]}


@router.get("/slots")
def list_slots(
    slot_date: Optional[str] = Query(None),
    date: Optional[str] = Query(None),
    department: Optional[str] = Query(None),
    doctor_name: Optional[str] = Query(None),
    provider_name: Optional[str] = Query(None),
    available_only: bool = Query(True),
    doctor_id: Optional[str] = Query(None),
    mine: bool = Query(False),
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_APPOINTMENT_SLOTS).select("*").order("slot_date").order("slot_time").limit(limit)
    scope = _doctor_scope(user, mine)
    if scope or doctor_id:
        query = query.eq("doctor_id", scope or doctor_id)
    if slot_date or date:
        query = query.eq("slot_date", slot_date or date)
    if department:
        query = query.eq("department", _department(department))
    if doctor_name or provider_name:
        query = query.eq("doctor_name", doctor_name or provider_name)
    if available_only:
        query = query.eq("is_available", True).eq("made_by_booking", False)
    result = query.execute()
    raw_slots = result.data or []
    booked_counts = _slot_booked_counts([s["id"] for s in raw_slots])
    slots = []
    for slot in raw_slots:
        slots.append({
            **slot,
            "date": slot.get("slot_date"),
            "start_time": slot.get("slot_time"),
            "end_time": _compute_end_time(slot.get("slot_time"), slot.get("duration_mins")),
            "provider_name": slot.get("doctor_name"),
            "capacity": slot.get("max_patients"),
            "booked_count": booked_counts.get(slot["id"], 0),
        })
    return {"slots": slots, "count": len(slots)}


@router.delete("/slots/{slot_id}")
def delete_slot(slot_id: int, user=Depends(require_role("admin", "receptionist", "ops", "management"))):
    booked = db.table(TABLE_APPOINTMENTS).select("id").eq("slot_id", slot_id).neq("status", "cancelled").execute()
    if booked.data:
        raise HTTPException(status_code=409, detail="Cannot delete slot with active bookings")
    db.table(TABLE_APPOINTMENT_SLOTS).update({"is_available": False}).eq("id", slot_id).execute()
    return {"ok": True, "slot_id": slot_id, "status": "unavailable"}


def _calendar_appointments_core(
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    doctor_name: Optional[str] = None,
    doctor_id: Optional[str] = None,
    department: Optional[str] = None,
    limit: int = 500,
) -> dict:
    """Plain (undecorated) core so it's safe to call directly from other
    functions in this module — a `Query(...)`-defaulted parameter left
    unspecified in a direct Python call stays a `Query` sentinel object
    (FastAPI only resolves it to `None` when a real HTTP request goes
    through dependency injection), which broke `.eq("doctor_id", ...)`
    with a psycopg2 "can't adapt type 'Query'" error whenever this was
    called internally without every param spelled out."""
    slots_query = db.table(TABLE_APPOINTMENT_SLOTS).select("*").limit(limit)
    if date_from:
        slots_query = slots_query.gte("slot_date", date_from)
    if date_to:
        slots_query = slots_query.lte("slot_date", date_to)
    if doctor_id:
        # Preferred: royan_staff.id FK (migration 146) — exact match, unlike the
        # free-text doctor_name below which only works if the caller knows the
        # exact display string a slot was booked under.
        slots_query = slots_query.eq("doctor_id", doctor_id)
    elif doctor_name:
        slots_query = slots_query.eq("doctor_name", doctor_name)
    if department:
        slots_query = slots_query.eq("department", _department(department))
    slots = slots_query.execute().data or []
    if not slots:
        return {"appointments": [], "count": 0}
    slot_ids = [s["id"] for s in slots]
    appointments = db.table(TABLE_APPOINTMENTS).select("*").in_("slot_id", slot_ids).limit(limit).execute().data or []
    enriched = _enrich(appointments, slots)
    enriched.sort(key=lambda row: (row.get("slot_date") or "", row.get("slot_time") or ""))
    return {"appointments": enriched, "count": len(enriched)}


@router.get("/calendar")
def calendar_appointments(
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    doctor_name: Optional[str] = Query(None),
    doctor_id: Optional[str] = Query(None),
    department: Optional[str] = Query(None),
    mine: bool = Query(False),
    limit: int = Query(500, ge=1, le=1000),
    user=Depends(verify_jwt),
):
    scope = _doctor_scope(user, mine)
    return {**_calendar_appointments_core(
        date_from=date_from, date_to=date_to, doctor_name=None if scope else doctor_name,
        doctor_id=scope or doctor_id, department=department, limit=limit,
    ), "scope": "mine" if scope else "all"}


@router.get("/doctors")
def list_doctors(user=Depends(verify_jwt)):
    # The database picks out the ~200 names. This used to read all 280,000 past slots into the app for it, which held up
    # everyone on the same server process for three seconds each time (16 Dec 2026). Hope's numeric names are not names.
    from src.fin.db import q, tx
    with tx() as conn:
        # hops from one name to the next along the index (migration 329) instead of going through every slot
        doctors = q(conn, """
            WITH RECURSIVE t AS (
                (SELECT doctor_name, department FROM royan_appointment_slots ORDER BY doctor_name, department LIMIT 1)
                UNION ALL
                SELECT n.doctor_name, n.department FROM t CROSS JOIN LATERAL (
                    SELECT s.doctor_name, s.department FROM royan_appointment_slots s
                    WHERE (s.doctor_name, s.department) > (t.doctor_name, t.department)
                    ORDER BY s.doctor_name, s.department LIMIT 1) n)
            SELECT DISTINCT trim(doctor_name) AS doctor_name, department FROM t
            WHERE trim(COALESCE(doctor_name, '')) !~ '^[0-9]*$' ORDER BY 1, 2""")
    return {"doctors": doctors, "count": len(doctors)}


@router.get("/next-slot")
def next_available_slot(
    doctor_name: Optional[str] = Query(None),
    department: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    today = Date.today().isoformat()
    query = db.table(TABLE_APPOINTMENT_SLOTS).select("*").eq("is_available", True).eq("made_by_booking", False).gte("slot_date", today).order("slot_date").order("slot_time").limit(1)
    if doctor_name:
        query = query.eq("doctor_name", doctor_name)
    if department:
        query = query.eq("department", _department(department))
    result = query.execute()
    return {"slot": (result.data or [None])[0]}


# ─── Doctors' clinic hours, and booking into them (services/doctor_hours.py) ──────────────────────────────────────

class HoursLine(BaseModel):
    weekday: int = Field(..., ge=1, le=7)
    starts: Time
    ends: Time
    visit_mins: int = Field(20, ge=5, le=240)


class HoursWeek(BaseModel):
    lines: list[HoursLine] = Field(default_factory=list, max_length=28)


class HoursDay(BaseModel):
    on_date: Date
    starts: Time
    ends: Time
    visit_mins: int = Field(20, ge=5, le=240)


class DaysOff(BaseModel):
    day_from: Date
    day_to: Date
    reason: Optional[str] = Field(None, max_length=200)


class TimeBook(BaseModel):
    patient_id: int | str
    doctor_id: str
    date: Date
    time: Time
    length_mins: Optional[int] = Field(None, ge=5, le=240)
    any_time: bool = False                  # outside the doctor's hours, or no hours set yet: the desk has agreed it
    repeat: Optional[Literal["week", "2weeks", "4weeks"]] = None
    times: int = Field(1, ge=1, le=26)
    reason: Optional[str] = Field(None, max_length=1000)
    appointment_type: Optional[str] = Field(None, max_length=100)


def _hours_of(user: dict, doctor_id: str) -> str:
    """Whose hours may be changed: a doctor their own, the desk / nurses / management anyone's."""
    roles = {str(r).lower() for r in (user.get("roles") or [])}
    mine = _my_staff_id(user)
    if doctor_id == "me":
        if not mine:
            raise HTTPException(status_code=404, detail="Your sign-in is not linked to a staff record yet. Ask the front desk or an administrator.")
        return mine
    if roles & DIARY_ROLES or (mine and mine == doctor_id):
        return doctor_id
    raise HTTPException(status_code=403, detail="You can only change your own hours")


def _hours_call(fn, *args, **kw):
    from src.fin.db import tx
    from src.services import doctor_hours
    try:
        with tx() as conn:
            return fn(conn, *args, **kw)
    except doctor_hours.Refused as e:
        raise HTTPException(status_code=409, detail=str(e))


def _tell_doctor(doctor: dict, title: str, body: str, user: dict) -> None:
    """A note on the doctor's bell when somebody else books or cancels with them. Never stops the booking."""
    try:
        from src.fin.db import tx
        from src.services.staff_workspace import notify
        with tx() as conn:
            notify(conn, [doctor.get("user_id")], "appointment", "info", title, body, link_type="url",
                   link_id="/hospital/appointments", actor=user.get("sub"))
    except Exception as exc:
        logger.warning("Could not tell the doctor about an appointment: %s", exc)


@router.get("/bookable-doctors")
def bookable_doctors(user=Depends(verify_jwt)):
    """Doctors for the booking window, with their clinic days and next free time."""
    from src.services import doctor_hours
    return {"doctors": _hours_call(doctor_hours.doctors), "me": _my_staff_id(user)}


@router.get("/free-times")
def free_times(doctor_id: str, date_from: Optional[Date] = None, days: int = Query(14, ge=1, le=62), user=Depends(verify_jwt)):
    from src.services import doctor_hours
    return {"days": _hours_call(doctor_hours.free_times, doctor_id, date_from or doctor_hours.now().date(), days)}


@router.get("/hours/{doctor_id}")
def doctor_hours_get(doctor_id: str, user=Depends(verify_jwt)):
    from src.services import doctor_hours
    return _hours_call(doctor_hours.get_hours, _hours_of(user, "me") if doctor_id == "me" else doctor_id)


@router.put("/hours/{doctor_id}")
def doctor_hours_set(doctor_id: str, payload: HoursWeek, user=Depends(verify_jwt)):
    from src.services import doctor_hours
    doctor_id = _hours_of(user, doctor_id)
    _hours_call(doctor_hours.set_weekly, doctor_id, [x.model_dump() for x in payload.lines], user.get("sub"))
    audit_event("doctor_hours_set", {"lines": len(payload.lines)}, actor_id=user.get("sub"), subject_type="staff", subject_id=doctor_id)
    return _hours_call(doctor_hours.get_hours, doctor_id)


@router.post("/hours/{doctor_id}/day", status_code=201)
def doctor_hours_add_day(doctor_id: str, payload: HoursDay, user=Depends(verify_jwt)):
    from src.services import doctor_hours
    doctor_id = _hours_of(user, doctor_id)
    _hours_call(doctor_hours.add_day, doctor_id, payload.on_date, payload.starts, payload.ends, payload.visit_mins, user.get("sub"))
    return _hours_call(doctor_hours.get_hours, doctor_id)


@router.post("/hours/{doctor_id}/off", status_code=201)
def doctor_hours_add_off(doctor_id: str, payload: DaysOff, user=Depends(verify_jwt)):
    """Days off. Comes back with the patients already booked on them, to be called and moved."""
    from src.services import doctor_hours
    doctor_id = _hours_of(user, doctor_id)
    booked = _hours_call(doctor_hours.add_day_off, doctor_id, payload.day_from, payload.day_to, payload.reason, user.get("sub"))
    return {**_hours_call(doctor_hours.get_hours, doctor_id), "already_booked": booked}


@router.delete("/hours/{doctor_id}/{kind}/{row_id}")
def doctor_hours_remove(doctor_id: str, kind: Literal["day", "off"], row_id: int, user=Depends(verify_jwt)):
    from src.fin.db import ex
    from src.services import doctor_hours
    doctor_id = _hours_of(user, doctor_id)
    sql = ("DELETE FROM royan_doctor_hours WHERE id=%s AND doctor_id=%s AND on_date IS NOT NULL" if kind == "day"
           else "DELETE FROM royan_doctor_days_off WHERE id=%s AND doctor_id=%s")
    _hours_call(ex, sql, (row_id, doctor_id))
    return _hours_call(doctor_hours.get_hours, doctor_id)


# ─── The doctors' rota (services/rota.py) ────────────────────────────────────────────────────────────────────────

class RotaDay(BaseModel):
    doctor_id: str
    date: Date
    code: Optional[Literal["morning", "afternoon", "night", "on_call"]] = None      # empty: off


class RotaFill(BaseModel):
    doctor_ids: list[str] = Field(..., min_length=1, max_length=60)
    code: Literal["morning", "afternoon", "night", "on_call"] = "morning"
    first: Date
    last: Date
    on: int = Field(2, ge=1, le=31)
    off: int = Field(2, ge=0, le=31)
    take_turns: bool = True


class RotaDuty(BaseModel):
    code: Literal["morning", "afternoon", "night", "on_call"]
    label: str = Field(..., min_length=1, max_length=40)
    starts: Time
    ends: Time
    needed: int = Field(1, ge=0, le=50)
    bookable: bool = False
    active: bool = True


def _makes_rota(user: dict) -> bool:
    from src.services.rota import MANAGERS
    return bool({str(r).lower() for r in (user.get("roles") or [])} & MANAGERS)


def _rota_manager(user=Depends(verify_jwt)) -> dict:
    if not _makes_rota(user):
        raise HTTPException(status_code=403, detail="The rota is made by the front desk, HR or management")
    return user


def _tell_rota(doctor_ids: list[str], body: str, user: dict) -> None:
    try:
        from src.fin.db import q, tx
        from src.services.staff_workspace import notify
        with tx() as conn:
            who = q(conn, "SELECT user_id::text AS u FROM royan_staff WHERE id::text = ANY(%s) AND user_id IS NOT NULL", (doctor_ids,))
            notify(conn, [w["u"] for w in who], "rota", "info", "Your rota has changed", body, link_type="url",
                   link_id="/hospital/appointments?tab=rota", actor=user.get("sub"))
    except Exception as exc:
        logger.warning("Could not tell doctors about the rota: %s", exc)


@router.get("/rota")
def rota_month(month: Optional[str] = Query(None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$"), user=Depends(verify_jwt)):
    from src.services import doctor_hours, rota
    y, m = (int(x) for x in month.split("-")) if month else (doctor_hours.now().year, doctor_hours.now().month)
    out = _hours_call(rota.month, y, m)
    return {**out, "can_edit": _makes_rota(user), "me": _my_staff_id(user),
            "booked_when_off": _hours_call(rota.booked_when_off, out["first"], out["last"]) if _makes_rota(user) else []}


@router.get("/rota/mine")
def rota_mine(user=Depends(verify_jwt)):
    from src.services import rota
    me = _my_staff_id(user)
    return {"duties": _hours_call(rota.mine, me) if me else []}


@router.post("/rota/day")
def rota_day(payload: RotaDay, user=Depends(verify_jwt)):
    """Put a doctor on a day or take them off. A doctor can do it for themselves, on days that still need somebody."""
    from src.services import doctor_hours, rota
    manager = _makes_rota(user)
    if not manager and _my_staff_id(user) != payload.doctor_id:
        raise HTTPException(status_code=403, detail="You can only choose your own days")
    _hours_call(rota.set_day, payload.doctor_id, payload.date, payload.code, user.get("sub"), own=not manager)
    if manager:
        _tell_rota([payload.doctor_id], f"{doctor_hours.say(payload.date)}: {'on duty' if payload.code else 'off'}", user)
    audit_event("rota_day_set", {"date": str(payload.date), "duty": payload.code}, actor_id=user.get("sub"), subject_type="staff", subject_id=payload.doctor_id)
    return {"ok": True}


@router.post("/rota/fill")
def rota_fill(payload: RotaFill, user=Depends(_rota_manager)):
    from src.services import doctor_hours, rota
    out = _hours_call(rota.fill, **payload.model_dump(), actor=user.get("sub"))
    _tell_rota(payload.doctor_ids, f"From {doctor_hours.say(payload.first)} to {doctor_hours.say(payload.last)}", user)
    audit_event("rota_filled", {"doctors": len(payload.doctor_ids), "from": str(payload.first), "to": str(payload.last), "days": out["made"]},
                actor_id=user.get("sub"), subject_type="rota", subject_id=str(payload.first))
    return {"ok": True, **out}


@router.put("/rota/duties")
def rota_duties(payload: list[RotaDuty], user=Depends(_rota_manager)):
    from src.services import rota
    _hours_call(rota.save_duties, [d.model_dump() for d in payload])
    return {"ok": True}


@router.post("/book-time", status_code=201)
def book_time(payload: TimeBook, user=Depends(verify_jwt)):
    """Book a patient with a doctor at a time, once or repeating."""
    from src.services import doctor_hours
    patient_id = _resolve_patient_id(payload.patient_id)
    r = _hours_call(doctor_hours.book, patient_id=patient_id, doctor_id=payload.doctor_id, day=payload.date, at=payload.time,
                    length=payload.length_mins, any_time=payload.any_time, repeat=payload.repeat, times=payload.times,
                    reason=(payload.reason or "").strip() or None, appointment_type=payload.appointment_type, actor=user.get("sub"))
    made = _enrich(r["appointments"])
    audit_event("appointment_booked", {"patient_id": patient_id, "doctor_id": payload.doctor_id, "visits": len(made)},
                actor_id=user.get("sub"), subject_type="appointment", subject_id=str(made[0]["id"]))
    realtime_hub.publish("appointment_updates", {"event": "appointment_booked", "appointment_id": made[0]["id"], "slot_date": str(payload.date)})
    _tell_doctor(r["doctor"], f"Booked: {made[0]['patient_name']}, {doctor_hours.say(payload.date)} {payload.time:%H:%M}",
                 f"{len(made)} visits" if len(made) > 1 else (payload.reason or ""), user)
    return {"ok": True, "appointments": made, "missed": r["missed"], "doctor": {"id": r["doctor"]["id"], "full_name": r["doctor"]["full_name"]}}


@router.post("/book", status_code=201)
def book_appointment(payload: AppointmentBook, user=Depends(verify_jwt)):
    patient_id = _resolve_patient_id(payload.patient_id)
    slot = _get_slot(payload.slot_id)
    max_patients = int(slot.get("max_patients") or 1)
    booked_count = _slot_booked_counts([payload.slot_id]).get(payload.slot_id, 0)
    if not slot.get("is_available") or booked_count >= max_patients:
        raise HTTPException(status_code=409, detail="Slot is no longer available")
    data = {
        "patient_id": patient_id,
        "slot_id": payload.slot_id,
        "reason": payload.reason or payload.notes,
        "appointment_type": payload.appointment_type,
        "booked_by": payload.booked_by or user.get("sub") or "system",
        "status": "booked",
    }
    try:
        result = db.table(TABLE_APPOINTMENTS).insert(data).execute()
    except Exception as exc:
        logger.error("Appointment booking failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to book appointment")
    if booked_count + 1 >= max_patients:
        db.table(TABLE_APPOINTMENT_SLOTS).update({"is_available": False}).eq("id", payload.slot_id).execute()
    appointment = (result.data or [data])[0]
    audit_event("appointment_booked", {"patient_id": patient_id, "slot_id": payload.slot_id}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appointment.get("id") or ""))
    realtime_hub.publish("appointment_updates", {
        "event": "appointment_booked",
        "appointment_id": appointment.get("id"),
        "slot_date": slot.get("slot_date"),
    })
    return {"ok": True, "appointment": _enrich([appointment], [slot])[0]}


@router.get("")
def list_appointments(
    patient_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    slot_date: Optional[str] = Query(None),
    date: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None, description="End of the date range — defaults to `date`/`slot_date` (single day) when omitted"),
    mine: bool = Query(False),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    # a patient's own appointments (their chart) are not narrowed to one doctor
    scope = None if patient_id else _doctor_scope(user, mine)
    if slot_date or date or scope:
        start = slot_date or date or Date.today().isoformat()
        out = _calendar_appointments_core(date_from=start, date_to=date_to or (slot_date or date) or None,
                                          doctor_id=scope, limit=max(limit, 200) if scope else limit)
        return {**out, "scope": "mine" if scope else "all"}
    query = db.table(TABLE_APPOINTMENTS).select("*").order("booked_at", desc=True).limit(limit)
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if status:
        normalized = "booked" if status == "scheduled" else status
        if normalized not in APPOINTMENT_STATUS_ALLOWED:
            raise HTTPException(status_code=422, detail=f"Unknown status '{status}'")
        query = query.eq("status", normalized)
    appointments = query.execute().data or []
    enriched = _enrich(appointments)
    return {"appointments": enriched, "count": len(enriched)}


@router.get("/{appointment_id}")
def get_appointment(appointment_id: int, user=Depends(verify_jwt)):
    return {"appointment": _enrich([_get_appointment(appointment_id)])[0]}


@router.patch("/{appointment_id}/arrive")
def mark_arrived(appointment_id: int, user=Depends(verify_jwt)):
    """Marking an appointment arrived used to just flip its status column —
    nothing put the patient on the clinical queue, so "arrived" was a dead
    end front desk had to work around by separately opening an encounter
    from scratch. This now does what the status name implies: land the
    patient on the live queue (or attach to their existing active encounter,
    if front desk already opened one), same as walking up to the front desk
    in person."""
    appt = _get_appointment(appointment_id)
    if appt["status"] not in ("booked", "confirmed"):
        raise HTTPException(status_code=409, detail=f"Cannot mark arrived from status '{appt['status']}'")

    slot = _get_slot(appt["slot_id"]) if appt.get("slot_id") else {}
    department = _department(slot.get("department"))

    encounter, already_active = open_encounter_for_patient(
        appt["patient_id"],
        encounter_type="outpatient",
        department=department,
        chief_complaint=appt.get("reason"),
        actor_sub=user.get("sub"),
        # the same visit the front desk opens for someone who walks in: to the doctor they are booked with (and that
        # doctor's room today), ready for vitals
        priority="normal",
        doctor_id=str(slot["doctor_id"]) if slot.get("doctor_id") else None,
    )
    encounter_id = encounter.get("id")
    bill = None
    if encounter_id and not already_active:
        try:
            from src.services import stage_billing
            bill = stage_billing.bill_front_desk(int(encounter_id), user)
        except Exception as exc:    # on the queue all the same; the cashier can bill from the visit
            logger.exception("Check-in bill failed for encounter %s: %s", encounter_id, exc)
            bill = {"error": "The bill could not be created - the cashier can raise it from the encounter."}

    db.table(TABLE_APPOINTMENTS).update({"status": "arrived", "encounter_id": encounter_id}).eq("id", appointment_id).execute()
    audit_event(
        "appointment_arrived",
        {"encounter_id": encounter_id, "already_active": already_active},
        actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appointment_id),
    )
    realtime_hub.publish("appointment_updates", {
        "event": "appointment_arrived",
        "appointment_id": appointment_id,
        "encounter_id": encounter_id,
    })
    return {
        "ok": True,
        "appointment_id": appointment_id,
        "status": "arrived",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "already_active": already_active,
        "consulting_room": encounter.get("consulting_room"),
        "doctor_name": slot.get("doctor_name"),
        **({"bill": bill} if bill else {}),
    }


@router.patch("/{appointment_id}/complete")
def complete_appointment(appointment_id: int, user=Depends(verify_jwt)):
    appt = _get_appointment(appointment_id)
    if appt["status"] not in ("arrived", "confirmed", "booked"):
        raise HTTPException(status_code=409, detail=f"Cannot complete appointment from status '{appt['status']}'")
    db.table(TABLE_APPOINTMENTS).update({"status": "completed"}).eq("id", appointment_id).execute()
    audit_event("appointment_completed", {}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appointment_id))
    realtime_hub.publish("appointment_updates", {"event": "appointment_completed", "appointment_id": appointment_id})
    return {"ok": True, "appointment_id": appointment_id, "status": "completed"}


@router.patch("/{appointment_id}/cancel")
def cancel_appointment(appointment_id: int, payload: AppointmentCancel, user=Depends(verify_jwt)):
    appt = _get_appointment(appointment_id)
    if appt["status"] in ("completed", "cancelled", "no_show"):
        raise HTTPException(status_code=409, detail=f"Cannot cancel appointment with status '{appt['status']}'")
    reason = payload.cancellation_reason or payload.reason
    updates = {"status": "cancelled"}
    if reason:
        updates["cancellation_reason"] = reason
    db.table(TABLE_APPOINTMENTS).update(updates).eq("id", appointment_id).execute()
    slot = _get_slot(appt["slot_id"])
    max_patients = int(slot.get("max_patients") or 1)
    booked_count = _slot_booked_counts([appt["slot_id"]]).get(appt["slot_id"], 0)
    db.table(TABLE_APPOINTMENT_SLOTS).update({"is_available": booked_count < max_patients}).eq("id", appt["slot_id"]).execute()
    if slot.get("doctor_id"):
        doc = db.table(TABLE_STAFF).select("user_id").eq("id", str(slot["doctor_id"])).limit(1).execute().data
        who = _enrich([appt], [slot])[0]
        _tell_doctor(doc[0] if doc else {}, f"Cancelled: {who['patient_name']}, {slot.get('slot_date')} {str(slot.get('slot_time'))[:5]}", reason or "", user)
    audit_event("appointment_cancelled", {"reason": reason}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appointment_id))
    realtime_hub.publish("appointment_updates", {"event": "appointment_cancelled", "appointment_id": appointment_id})
    return {"ok": True, "appointment_id": appointment_id, "status": "cancelled"}


@router.patch("/{appointment_id}/no-show")
def mark_no_show(appointment_id: int, user=Depends(verify_jwt)):
    appt = _get_appointment(appointment_id)
    if appt["status"] in ("completed", "cancelled", "no_show"):
        raise HTTPException(status_code=409, detail=f"Cannot mark no-show from status '{appt['status']}'")
    db.table(TABLE_APPOINTMENTS).update({"status": "no_show"}).eq("id", appointment_id).execute()
    slot = _get_slot(appt["slot_id"])
    max_patients = int(slot.get("max_patients") or 1)
    booked_count = _slot_booked_counts([appt["slot_id"]]).get(appt["slot_id"], 0)
    db.table(TABLE_APPOINTMENT_SLOTS).update({"is_available": booked_count < max_patients}).eq("id", appt["slot_id"]).execute()
    audit_event("appointment_no_show", {}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appointment_id))
    realtime_hub.publish("appointment_updates", {"event": "appointment_no_show", "appointment_id": appointment_id})
    return {"ok": True, "appointment_id": appointment_id, "status": "no_show"}


@router.post("/{appointment_id}/remind")
def send_appointment_reminder(appointment_id: int, user=Depends(verify_jwt)):
    appt = _get_appointment(appointment_id)
    db.table(TABLE_APPOINTMENTS).update({"reminder_sent": True}).eq("id", appointment_id).execute()
    audit_event("appointment_reminder_marked", {}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appointment_id))
    return {"sent": True, "channel": "marked_only", "appointment_id": appt["id"]}
