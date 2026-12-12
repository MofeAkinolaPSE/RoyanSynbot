"""The doctors' rota (12 Dec 2026): the hospital turns its doctors round - two days on, two off - and patients can only be
booked with a doctor who is in.

It is kept in the shift roster HR already has (royan_staff_shifts). In a month where the hospital has put a doctor on it, the rota
says which days they can be booked; their clinic hours, if set for that weekday, say at what times (services/doctor_hours).
A doctor may pick open days for themselves: a day that already has the doctors it needs is closed to more, unless the
hospital puts them there.
"""
from __future__ import annotations

import calendar
import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1
from src.services.doctor_hours import Refused, doctor, now, say

MANAGERS = {"admin", "management", "hr", "ops", "receptionist"}     # who makes the rota


def duties(conn) -> List[Dict[str, Any]]:
    return q(conn, """SELECT shift_type AS code, label, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, needed, bookable, active
                      FROM royan_rota_duties ORDER BY array_position(ARRAY['morning','afternoon','night','on_call'], shift_type)""")


def _duty(conn, code: str) -> Dict[str, Any]:
    d = q1(conn, "SELECT * FROM royan_rota_duties WHERE shift_type = %s AND active", (code,))
    if not d:
        raise Refused("That duty is not in use")
    return d


def _away(conn, first: dt.date, last: dt.date) -> List[Dict[str, Any]]:
    return q(conn, """SELECT doctor_id::text AS doctor_id, day_from, day_to, COALESCE(reason, 'Day off') AS why FROM royan_doctor_days_off WHERE day_to >= %s AND day_from <= %s
                      UNION ALL SELECT staff_id::text, start_date, end_date, 'On leave' FROM royan_leave_requests
                      WHERE status = 'approved' AND end_date >= %s AND start_date <= %s""", (first, last, first, last))


def month(conn, year: int, mon: int) -> Dict[str, Any]:
    first, last = dt.date(year, mon, 1), dt.date(year, mon, calendar.monthrange(year, mon)[1])
    return {"first": first, "last": last, "today": now().date(), "duties": duties(conn), "away": _away(conn, first, last),
            "doctors": q(conn, """SELECT s.id::text AS id, s.full_name, s.specialty FROM royan_staff s
                                  WHERE s.role = 'doctor' AND s.quarantined_at IS NULL AND COALESCE(s.is_active, true) ORDER BY s.full_name"""),
            "shifts": q(conn, """SELECT h.staff_id::text AS doctor_id, h.shift_date AS date, h.shift_type AS code, h.picked_by_self
                                 FROM royan_staff_shifts h JOIN royan_staff s ON s.id = h.staff_id AND s.role = 'doctor'
                                 WHERE h.shift_date BETWEEN %s AND %s AND h.status <> 'swapped'""", (first, last)),
            "booked": q(conn, """SELECT s.doctor_id::text AS doctor_id, s.slot_date AS date, count(*) AS n FROM royan_appointments a JOIN royan_appointment_slots s ON s.id = a.slot_id
                                 WHERE s.doctor_id IS NOT NULL AND s.slot_date BETWEEN %s AND %s AND a.status NOT IN ('cancelled', 'no_show') GROUP BY 1, 2""", (first, last))}


def _lock(conn) -> None:
    # two people filling the same day must see each other's entry
    ex(conn, "SELECT pg_advisory_xact_lock(hashtext('doctors-rota'))")


def _put(conn, doctor_id: str, day: dt.date, duty: Dict[str, Any], actor: Optional[str], own: bool) -> None:
    ex(conn, "DELETE FROM royan_staff_shifts WHERE staff_id = %s AND shift_date = %s", (doctor_id, day))
    ex(conn, """INSERT INTO royan_staff_shifts (staff_id, department, shift_type, shift_date, start_time, end_time, set_by, picked_by_self)
                SELECT id, COALESCE(department, 'OPD'), %s, %s, %s, %s, %s, %s FROM royan_staff WHERE id = %s""",
       (duty["shift_type"], day, duty["starts"], duty["ends"], actor, own, doctor_id))


def set_day(conn, doctor_id: str, day: dt.date, code: Optional[str], actor: Optional[str], *, own: bool) -> None:
    """One doctor, one day: on that duty, or off (no code). `own`: a doctor choosing for themselves."""
    _lock(conn)
    doc = doctor(conn, doctor_id)
    if day < now().date():
        raise Refused("That day has passed")
    there = q1(conn, "SELECT shift_type, picked_by_self FROM royan_staff_shifts WHERE staff_id = %s AND shift_date = %s LIMIT 1", (doctor_id, day))
    if own and there and not there["picked_by_self"]:
        raise Refused(f"The hospital put you on {say(day)}. Ask the front desk or management to change it.")
    if not code:
        ex(conn, "DELETE FROM royan_staff_shifts WHERE staff_id = %s AND shift_date = %s", (doctor_id, day))
        return
    duty = _duty(conn, code)
    away = next((a for a in _away(conn, day, day) if a["doctor_id"] == doctor_id), None)
    if away:
        raise Refused(f"{doc['full_name']} is away on {say(day)} ({away['why'].lower()})")
    if own:
        on = q(conn, """SELECT s.full_name FROM royan_staff_shifts h JOIN royan_staff s ON s.id = h.staff_id AND s.role = 'doctor'
                        WHERE h.shift_date = %s AND h.shift_type = %s AND h.staff_id <> %s""", (day, code, doctor_id))
        if len(on) >= duty["needed"]:
            raise Refused(f"{duty['label']} on {say(day)} is already covered by {', '.join(x['full_name'] for x in on) or 'others'}")
    _put(conn, doctor_id, day, duty, actor, own)


def fill(conn, *, doctor_ids: List[str], code: str, first: dt.date, last: dt.date, on: int, off: int, take_turns: bool,
         actor: Optional[str]) -> Dict[str, Any]:
    """The same pattern over a stretch of days: `on` days in, `off` days out. Taking turns, the second doctor starts when
    the first goes off, and so on. What these doctors had in those days is replaced; leave and days off are left out."""
    _lock(conn)
    if last < first:
        raise Refused("The last day must not be before the first")
    if first < now().date():
        raise Refused("Start from today or later")
    if (last - first).days > 366:
        raise Refused("Fill a year at most")
    duty, away = _duty(conn, code), _away(conn, first, last)
    made, skipped = 0, []
    for n, doctor_id in enumerate(dict.fromkeys(doctor_ids)):
        doc = doctor(conn, doctor_id)
        ex(conn, "DELETE FROM royan_staff_shifts WHERE staff_id = %s AND shift_date BETWEEN %s AND %s", (doctor_id, first, last))
        shift = n * on if take_turns else 0
        for k in range((last - first).days + 1):
            if (k - shift) % (on + off) >= on:
                continue
            day = first + dt.timedelta(days=k)
            gone = next((a for a in away if a["doctor_id"] == doctor_id and a["day_from"] <= day <= a["day_to"]), None)
            if gone:
                skipped.append({"doctor": doc["full_name"], "date": day, "why": gone["why"]})
                continue
            _put(conn, doctor_id, day, duty, actor, False)
            made += 1
    return {"made": made, "skipped": skipped}


def booked_when_off(conn, first: dt.date, last: dt.date) -> List[Dict[str, Any]]:
    """Patients already booked with a doctor the rota has off that day: somebody has to call them."""
    return q(conn, """SELECT a.id, st.full_name AS doctor, s.slot_date, to_char(s.slot_time, 'HH24:MI') AS slot_time, p.phone, concat_ws(' ', p.first_name, p.last_name) AS patient_name
                      FROM royan_appointments a JOIN royan_appointment_slots s ON s.id = a.slot_id JOIN royan_patients p ON p.id = a.patient_id JOIN royan_staff st ON st.id = s.doctor_id
                      WHERE s.slot_date BETWEEN %s AND %s AND a.status IN ('booked', 'confirmed')
                        AND EXISTS (SELECT 1 FROM royan_staff_shifts h WHERE h.staff_id = s.doctor_id AND NOT h.picked_by_self AND date_trunc('month', h.shift_date) = date_trunc('month', s.slot_date))
                        AND NOT EXISTS (SELECT 1 FROM royan_staff_shifts h JOIN royan_rota_duties d ON d.shift_type = h.shift_type AND d.bookable
                                        WHERE h.staff_id = s.doctor_id AND h.shift_date = s.slot_date)
                      ORDER BY s.slot_date, s.slot_time LIMIT 50""", (max(first, now().date()), last))


def mine(conn, doctor_id: str) -> List[Dict[str, Any]]:
    """A doctor's next duties, for their own page."""
    return q(conn, """SELECT h.shift_date AS date, d.label, to_char(h.start_time, 'HH24:MI') AS starts, to_char(h.end_time, 'HH24:MI') AS ends
                      FROM royan_staff_shifts h JOIN royan_rota_duties d ON d.shift_type = h.shift_type
                      WHERE h.staff_id = %s AND h.shift_date >= %s ORDER BY h.shift_date LIMIT 6""", (doctor_id, now().date()))


def save_duties(conn, lines: List[Dict[str, Any]]) -> None:
    for d in lines:
        ex(conn, "UPDATE royan_rota_duties SET label = %s, starts = %s, ends = %s, needed = %s, bookable = %s, active = %s WHERE shift_type = %s",
           (d["label"].strip(), d["starts"], d["ends"], d["needed"], d["bookable"], d["active"], d["code"]))
        # days to come follow the new times
        ex(conn, """UPDATE royan_staff_shifts h SET start_time = %s, end_time = %s FROM royan_staff s
                    WHERE s.id = h.staff_id AND s.role = 'doctor' AND h.shift_type = %s AND h.shift_date > %s""", (d["starts"], d["ends"], d["code"], now().date()))
