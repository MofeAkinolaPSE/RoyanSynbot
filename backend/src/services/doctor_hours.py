"""When a doctor can be seen, and booking a patient into one of those times.

Hours are set once (Monday 9 to 2, a visit every 20 minutes) by the doctor or by the desk for them; the free times of a
day are worked out from them, less what is booked, the doctor's approved leave and days off. Nothing is made in advance:
the slot an appointment needs is written when it is booked. Slots put up by hand before this still count as free times.
"""
from __future__ import annotations

import datetime as dt
import uuid
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from src.fin.db import ex, q, q1

LAGOS = ZoneInfo("Africa/Lagos")
DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
NOT_HELD = ("cancelled", "no_show", "rescheduled")      # these no longer take up the time


class Refused(Exception):
    """Cannot be done; the message is for the person at the screen."""


def now() -> dt.datetime:
    return dt.datetime.now(LAGOS)


def mins(t: dt.time) -> int:
    return t.hour * 60 + t.minute


def clock(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


def say(d: dt.date) -> str:
    return f"{d:%a} {d.day} {d:%b}"


def doctor(conn, doctor_id: str) -> Dict[str, Any]:
    try:
        uuid.UUID(str(doctor_id))
    except ValueError:
        raise Refused("Choose a doctor from the list")
    d = q1(conn, "SELECT id::text AS id, full_name, specialty, user_id::text AS user_id, role FROM royan_staff WHERE id=%s AND quarantined_at IS NULL",
           (doctor_id,))
    if not d or d["role"] != "doctor":
        raise Refused("Choose a doctor from the list")
    return d


# ---------------------------------------------------------------- hours

def usual_in_hope(conn, doctor_id: str) -> List[Dict[str, Any]]:
    """The days and times the doctor usually saw patients in Hope's last two months: offered, never applied by itself."""
    rows = q(conn, """
        WITH last AS (SELECT max(slot_date) d FROM royan_appointment_slots WHERE external_source = 'hope'),
        day AS (SELECT s.slot_date, extract(isodow FROM s.slot_date)::int wd, min(s.slot_time) a, max(s.slot_time) b
                FROM royan_appointment_slots s, last
                WHERE s.doctor_id = %s AND s.external_source = 'hope' AND s.slot_date > last.d - 60
                  AND s.slot_time BETWEEN '07:00' AND '20:00' GROUP BY 1, 2)
        SELECT wd AS weekday, percentile_disc(0.5) WITHIN GROUP (ORDER BY a) AS a, percentile_disc(0.5) WITHIN GROUP (ORDER BY b) AS b
        FROM day GROUP BY wd HAVING count(*) >= 4 ORDER BY wd""", (doctor_id,))
    out = []
    for r in rows:
        a, b = mins(r["a"]) // 30 * 30, min(-(-mins(r["b"]) // 30) * 30, 20 * 60)
        if b - a >= 60:
            out.append({"weekday": r["weekday"], "starts": clock(a), "ends": clock(b), "visit_mins": 20})
    return out


def get_hours(conn, doctor_id: str) -> Dict[str, Any]:
    d = doctor(conn, doctor_id)
    rows = q(conn, """SELECT id, weekday, on_date, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, visit_mins
                      FROM royan_doctor_hours WHERE doctor_id = %s AND (on_date IS NULL OR on_date >= %s)
                      ORDER BY weekday NULLS LAST, on_date, starts""", (doctor_id, now().date()))
    weekly = [r for r in rows if r["weekday"]]
    return {"doctor": {k: d[k] for k in ("id", "full_name", "specialty")}, "weekly": weekly,
            "extra_days": [r for r in rows if r["on_date"]],
            "days_off": q(conn, """SELECT id, day_from, day_to, reason FROM royan_doctor_days_off
                                   WHERE doctor_id = %s AND day_to >= %s ORDER BY day_from""", (doctor_id, now().date())),
            "leave": q(conn, """SELECT start_date AS day_from, end_date AS day_to FROM royan_leave_requests
                                WHERE staff_id::text = %s AND status = 'approved' AND end_date >= %s ORDER BY 1""", (str(doctor_id), now().date())),
            "usual_in_hope": [] if weekly else usual_in_hope(conn, doctor_id)}


def _check(lines: List[Dict[str, Any]]) -> None:
    seen: Dict[Any, List[tuple]] = {}
    for h in lines:
        if h["starts"] >= h["ends"]:
            raise Refused("The finish time must be after the start time")
        key = h.get("weekday") or h.get("on_date")
        for a, b in seen.get(key, []):
            if h["starts"] < b and a < h["ends"]:
                raise Refused(f"{DAYS[key] if isinstance(key, int) else say(key)} has two sets of hours that overlap")
        seen.setdefault(key, []).append((h["starts"], h["ends"]))


def set_weekly(conn, doctor_id: str, lines: List[Dict[str, Any]], actor: Optional[str]) -> None:
    """The whole week at once: what is sent replaces what was there. Appointments already booked stay."""
    doctor(conn, doctor_id)
    _check(lines)
    ex(conn, "DELETE FROM royan_doctor_hours WHERE doctor_id = %s AND weekday IS NOT NULL", (doctor_id,))
    for h in lines:
        ex(conn, "INSERT INTO royan_doctor_hours (doctor_id, weekday, starts, ends, visit_mins, set_by) VALUES (%s,%s,%s,%s,%s,%s)",
           (doctor_id, h["weekday"], h["starts"], h["ends"], h["visit_mins"], actor))


def add_day(conn, doctor_id: str, on_date: dt.date, starts: dt.time, ends: dt.time, visit_mins: int, actor: Optional[str]) -> None:
    doctor(conn, doctor_id)
    if on_date < now().date():
        raise Refused("That day has passed")
    same = q(conn, "SELECT starts, ends, on_date FROM royan_doctor_hours WHERE doctor_id=%s AND on_date=%s", (doctor_id, on_date))
    _check([*same, {"on_date": on_date, "starts": starts, "ends": ends}])
    ex(conn, "INSERT INTO royan_doctor_hours (doctor_id, on_date, starts, ends, visit_mins, set_by) VALUES (%s,%s,%s,%s,%s,%s)",
       (doctor_id, on_date, starts, ends, visit_mins, actor))


def add_day_off(conn, doctor_id: str, day_from: dt.date, day_to: dt.date, reason: Optional[str], actor: Optional[str]) -> List[Dict[str, Any]]:
    """Returns the patients already booked on those days: somebody has to call them."""
    doctor(conn, doctor_id)
    if day_to < day_from:
        raise Refused("The last day must not be before the first")
    if day_to < now().date():
        raise Refused("Those days have passed")
    ex(conn, "INSERT INTO royan_doctor_days_off (doctor_id, day_from, day_to, reason, set_by) VALUES (%s,%s,%s,%s,%s)",
       (doctor_id, day_from, day_to, reason or None, actor))
    return q(conn, """SELECT a.id, s.slot_date, to_char(s.slot_time, 'HH24:MI') AS slot_time, p.mrn, p.phone,
                             concat_ws(' ', p.first_name, p.last_name) AS patient_name
                      FROM royan_appointments a JOIN royan_appointment_slots s ON s.id = a.slot_id JOIN royan_patients p ON p.id = a.patient_id
                      WHERE s.doctor_id = %s AND s.slot_date BETWEEN %s AND %s AND a.status IN ('booked', 'confirmed')
                      ORDER BY s.slot_date, s.slot_time""", (doctor_id, max(day_from, now().date()), day_to))


# ---------------------------------------------------------------- free times

def free_times(conn, doctor_id: str, first: dt.date, days: int) -> List[Dict[str, Any]]:
    """Each day: its free times, or why there are none."""
    last = first + dt.timedelta(days=days - 1)
    here = now()
    hours = q(conn, "SELECT weekday, on_date, starts, ends, visit_mins FROM royan_doctor_hours WHERE doctor_id = %s", (doctor_id,))
    rota = q(conn, """SELECT h.shift_date, h.start_time AS starts, h.end_time AS ends, h.picked_by_self, d.label, d.bookable FROM royan_staff_shifts h
                      JOIN royan_rota_duties d ON d.shift_type = h.shift_type
                      WHERE h.staff_id = %s AND h.status <> 'swapped' AND h.shift_date BETWEEN date_trunc('month', %s::date)
                        AND date_trunc('month', %s::date) + interval '1 month - 1 day'""", (doctor_id, first, last))
    # a day the doctor picked adds to their own clinic days; only days the hospital set replace them
    rota_months = {(r["shift_date"].year, r["shift_date"].month) for r in rota if not r["picked_by_self"]}
    off = q(conn, """SELECT day_from, day_to, COALESCE(reason, 'day off') AS why FROM royan_doctor_days_off WHERE doctor_id = %s AND day_to >= %s AND day_from <= %s
                     UNION ALL
                     SELECT start_date, end_date, 'on leave' FROM royan_leave_requests
                     WHERE staff_id::text = %s AND status = 'approved' AND end_date >= %s AND start_date <= %s""",
            (doctor_id, first, last, str(doctor_id), first, last))
    slots = q(conn, """SELECT s.slot_date, s.slot_time, s.duration_mins, s.made_by_booking, s.is_available, s.max_patients,
                              (SELECT count(*) FROM royan_appointments a WHERE a.slot_id = s.id AND a.status <> ALL(%s)) AS held
                       FROM royan_appointment_slots s WHERE s.doctor_id = %s AND s.slot_date BETWEEN %s AND %s AND s.external_source IS NULL""",
              (list(NOT_HELD), doctor_id, first, last))
    out = []
    for n in range(days):
        day = first + dt.timedelta(days=n)
        today = [s for s in slots if s["slot_date"] == day]
        taken = [(mins(s["slot_time"]), mins(s["slot_time"]) + s["duration_mins"]) for s in today if s["held"] >= s["max_patients"]]
        why = next((o["why"] for o in off if o["day_from"] <= day <= o["day_to"]), None)
        times: Dict[int, int] = {}
        working, why_not = False, "not a clinic day" if hours else "no hours set"
        weekly = [h for h in hours if h["weekday"] == day.isoweekday()]
        duty = [r for r in rota if r["shift_date"] == day]
        if duty or (day.year, day.month) in rota_months:
            # on the rota: it says the days; clinic hours for that weekday, if any, say the times
            on = [r for r in duty if r["bookable"]]
            if not on:
                why_not = f"on {duty[0]['label'].lower()} duty" if duty else "off on the rota"
            weekly = (weekly or [{**r, "visit_mins": hours[0]["visit_mins"] if hours else 20} for r in on if r["starts"] < r["ends"]]) if on else []
        if not why and day >= here.date():
            for h in [*weekly, *(h for h in hours if h["on_date"] == day)]:
                working = True
                t = mins(h["starts"])
                while t + h["visit_mins"] <= mins(h["ends"]):
                    times.setdefault(t, h["visit_mins"])
                    t += h["visit_mins"]
            for s in today:
                if s["is_available"] and not s["made_by_booking"]:
                    working = True
                    times.setdefault(mins(s["slot_time"]), s["duration_mins"])
        earliest = mins(here.time()) if day == here.date() else -1
        free = [{"time": clock(t), "mins": m} for t, m in sorted(times.items())
                if t > earliest and not any(t < b and a < t + m for a, b in taken)]
        out.append({"date": day, "free": free, "booked": sum(s["held"] for s in today),
                    "closed": why or (None if working else why_not)})
    return out


def doctors(conn) -> List[Dict[str, Any]]:
    """Every doctor, with whether their hours are set and their next free time: those who can be booked come first."""
    rows = q(conn, """SELECT s.id::text AS id, s.full_name, s.specialty,
                             EXISTS (SELECT 1 FROM royan_doctor_hours h WHERE h.doctor_id = s.id AND (h.on_date IS NULL OR h.on_date >= %s))
                               OR EXISTS (SELECT 1 FROM royan_staff_shifts h JOIN royan_rota_duties d ON d.shift_type = h.shift_type AND d.bookable
                                          WHERE h.staff_id = s.id AND h.shift_date >= %s) AS has_hours,
                             (SELECT string_agg(DISTINCT h.weekday::text, ',') FROM royan_doctor_hours h WHERE h.doctor_id = s.id) AS days
                      FROM royan_staff s WHERE s.role = 'doctor' AND s.quarantined_at IS NULL AND COALESCE(s.is_active, true)
                      ORDER BY s.full_name""", (now().date(), now().date()))
    for r in rows:
        r["days"] = sorted(int(x) for x in (r["days"] or "").split(",") if x)
        r["next_free"] = None
        if r["has_hours"]:
            day = next((d for d in free_times(conn, r["id"], now().date(), 21) if d["free"]), None)
            r["next_free"] = {"date": day["date"], "time": day["free"][0]["time"]} if day else None
    return sorted(rows, key=lambda r: (not r["has_hours"], r["full_name"]))


# ---------------------------------------------------------------- booking

def _book_one(conn, d: Dict[str, Any], patient_id: int, day: dt.date, at: dt.time, length: Optional[int], any_time: bool,
              fields: Dict[str, Any]) -> Dict[str, Any]:
    doctor_id = d["id"]
    ex(conn, "SELECT pg_advisory_xact_lock(hashtext(%s))", (f"doctor-day:{doctor_id}:{day}",))
    if dt.datetime.combine(day, at, LAGOS) < now() - dt.timedelta(minutes=30):
        raise Refused("That time has passed")
    same = q1(conn, """SELECT to_char(s.slot_time, 'HH24:MI') AS t FROM royan_appointments a JOIN royan_appointment_slots s ON s.id = a.slot_id
                       WHERE a.patient_id = %s AND s.doctor_id = %s AND s.slot_date = %s AND a.status IN ('booked', 'confirmed')""",
              (patient_id, doctor_id, day))
    if same:
        raise Refused(f"Already booked with {d['full_name']} that day, at {same['t']}")
    info = free_times(conn, doctor_id, day, 1)[0]
    t = clock(mins(at))
    slot = next((f for f in info["free"] if f["time"] == t), None)
    if not slot:
        if info["closed"] and info["closed"] not in ("not a clinic day", "no hours set", "off on the rota"):
            raise Refused(f"{d['full_name']} is away on {say(day)} ({info['closed']})")
        length = length or 20
        clash = q1(conn, """SELECT to_char(s.slot_time, 'HH24:MI') AS t FROM royan_appointment_slots s
                            WHERE s.doctor_id = %s AND s.slot_date = %s AND s.external_source IS NULL
                              AND s.slot_time < %s::time + make_interval(mins => %s) AND s.slot_time + make_interval(mins => s.duration_mins) > %s::time
                              AND (SELECT count(*) FROM royan_appointments a WHERE a.slot_id = s.id AND a.status <> ALL(%s)) >= s.max_patients""",
                   (doctor_id, day, at, length, at, list(NOT_HELD)))
        if clash:
            raise Refused(f"{t} on {say(day)} is already taken")
        if not any_time:
            raise Refused(f"{t} on {say(day)} is outside {d['full_name']}'s hours")
    s = q1(conn, """INSERT INTO royan_appointment_slots AS s (doctor_name, doctor_id, department, slot_date, slot_time, duration_mins, max_patients, is_available, made_by_booking)
                    VALUES (%s, %s, 'OPD', %s, %s, %s, 1, false, true)
                    ON CONFLICT (doctor_name, slot_date, slot_time) DO UPDATE SET doctor_id = EXCLUDED.doctor_id,
                        is_available = (SELECT count(*) + 1 < s.max_patients FROM royan_appointments a WHERE a.slot_id = s.id AND a.status <> ALL(%s))
                    RETURNING s.*""", (d["full_name"], doctor_id, day, at, slot["mins"] if slot else length, list(NOT_HELD)))
    return q1(conn, """INSERT INTO royan_appointments (patient_id, slot_id, reason, notes, appointment_type, booked_by, status, series_id)
                       VALUES (%s, %s, %s, %s, %s, %s, 'booked', %s) RETURNING *""",
              (patient_id, s["id"], fields.get("reason"), fields.get("reason"), fields.get("appointment_type"), fields.get("actor"), fields.get("series_id")))


EVERY = {"week": 1, "2weeks": 2, "4weeks": 4}      # weeks, so a repeat visit always lands on the same clinic day


def book(conn, *, patient_id: int, doctor_id: str, day: dt.date, at: dt.time, length: Optional[int] = None, any_time: bool = False,
         repeat: Optional[str] = None, times: int = 1, reason: Optional[str] = None, appointment_type: Optional[str] = None,
         actor: Optional[str] = None) -> Dict[str, Any]:
    """Book one visit, or the same time every week / two weeks / four weeks. The first must be possible; later ones that are
    not (a day off, a time taken) are left out and said so, for the desk to place by hand."""
    d = doctor(conn, doctor_id)
    if not repeat:
        times = 1
    fields = {"reason": reason, "appointment_type": appointment_type, "actor": actor, "series_id": str(uuid.uuid4()) if times > 1 else None}
    made, missed = [], []
    for n in range(times):
        when = day + dt.timedelta(weeks=EVERY[repeat or "week"] * n)
        try:
            made.append(_book_one(conn, d, patient_id, when, at, length, any_time, fields))
        except Refused as e:
            if n == 0:
                raise
            missed.append({"date": when, "why": str(e)})
    return {"doctor": d, "appointments": made, "missed": missed}
