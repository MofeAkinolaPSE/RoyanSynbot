"""The staff roster as one calendar everyone can see (client, 14 Dec 2026).

It shows what the hospital already keeps: the shifts HR sets (royan_staff_shifts, the same table as the doctors' rota),
a doctor's own clinic hours on days they have no shift, and who is away. Colleagues see that someone is away, not why.
HR, management and operations change it; how each department decides its roster is still to be agreed, so filling is a
plain pattern: days on, days off.
"""
from __future__ import annotations

import calendar
import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1
from src.services.doctor_hours import Refused, now, say
from src.services.rota import _away, duties

EDITORS = ("admin", "hr", "management", "ops")


def staff_of(conn, user_id: Optional[str]) -> Optional[str]:
    r = q1(conn, "SELECT id::text AS id FROM royan_staff WHERE user_id::text = %s AND quarantined_at IS NULL LIMIT 1", (str(user_id or ""),))
    return r["id"] if r else None


def month(conn, year: int, mon: int, user: Dict[str, Any]) -> Dict[str, Any]:
    first = dt.date(year, mon, 1)
    last = dt.date(year, mon, calendar.monthrange(year, mon)[1])
    # the calendar shows whole weeks, so the days either side of the month are filled too
    lo, hi = first - dt.timedelta(days=first.weekday()), last + dt.timedelta(days=6 - last.weekday())
    people = q(conn, """SELECT id::text AS id, full_name AS name, NULLIF(department, '') AS department, designation, role FROM royan_staff
                        WHERE quarantined_at IS NULL AND COALESCE(is_active, true) ORDER BY full_name""")
    shifts = q(conn, """SELECT h.id::text AS id, h.staff_id::text AS staff_id, h.shift_date AS date, h.shift_type AS code, h.department, h.notes, h.picked_by_self,
                               to_char(h.start_time, 'HH24:MI') AS starts, to_char(h.end_time, 'HH24:MI') AS ends
                          FROM royan_staff_shifts h JOIN royan_staff s ON s.id = h.staff_id AND s.quarantined_at IS NULL
                         WHERE h.shift_date BETWEEN %s AND %s AND h.status <> 'swapped' ORDER BY h.shift_date, h.start_time""", (lo, hi))
    has = {(s["staff_id"], s["date"]) for s in shifts}
    known = {p["id"] for p in people}
    away: Dict[tuple, bool] = {}
    for a in _away(conn, lo, hi):
        d = max(a["day_from"], lo)
        while d <= min(a["day_to"], hi):
            if a["doctor_id"] in known:
                away[(a["doctor_id"], d)] = True
            d += dt.timedelta(days=1)
    # a doctor who set their own clinic hours is in on those days, unless they are away or the hospital set their days that
    # month (as for bookings, services/doctor_hours.free_times)
    rostered = {(s["staff_id"], s["date"].year, s["date"].month) for s in shifts if not s["picked_by_self"]}
    clinic = []
    for h in q(conn, """SELECT doctor_id::text AS staff_id, weekday, on_date, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends
                          FROM royan_doctor_hours WHERE on_date IS NULL OR on_date BETWEEN %s AND %s ORDER BY starts""", (lo, hi)):
        if h["staff_id"] not in known:
            continue
        days = [h["on_date"]] if h["on_date"] else [d for d in (lo + dt.timedelta(days=k) for k in range((hi - lo).days + 1))
                                                    if d.isoweekday() == h["weekday"] and (h["staff_id"], d.year, d.month) not in rostered]
        clinic += [{"id": None, "staff_id": h["staff_id"], "date": d, "code": "clinic", "department": None, "starts": h["starts"], "ends": h["ends"]}
                   for d in days if (h["staff_id"], d) not in has and (h["staff_id"], d) not in away]
    roles = {str(r).lower() for r in (user.get("roles") or [])}
    return {"first": first, "last": last, "from": lo, "to": hi, "today": now().date(), "me": staff_of(conn, user.get("sub")),
            "can_edit": bool(roles & set(EDITORS)), "people": people, "shifts": shifts + clinic,
            "away": [{"staff_id": s, "date": d} for s, d in away], "duties": duties(conn)}


def put(conn, *, staff_ids: List[str], code: str, starts: dt.time, ends: dt.time, first: dt.date, last: dt.date, on: int, off: int,
        department: Optional[str], notes: Optional[str], actor: Optional[str]) -> Dict[str, Any]:
    """Put people on a shift for a day or a stretch of days: `on` days in, `off` days out. What they had on those days is
    replaced, and days they are away are left out and reported."""
    if last < first:
        raise Refused("The last day must not be before the first")
    if first < now().date():
        raise Refused("Start from today or later")
    if (last - first).days > 366:
        raise Refused("Fill a year at most")
    ex(conn, "SELECT pg_advisory_xact_lock(hashtext('doctors-rota'))")
    gone = _away(conn, first, last)
    made, skipped = 0, []
    for sid in dict.fromkeys(staff_ids):
        s = q1(conn, "SELECT id::text AS id, full_name, department FROM royan_staff WHERE id::text = %s AND quarantined_at IS NULL", (sid,))
        if not s:
            raise LookupError("Staff member not found")
        for k in range((last - first).days + 1):
            if k % (on + off) >= on:
                continue
            day = first + dt.timedelta(days=k)
            if any(a["doctor_id"] == sid and a["day_from"] <= day <= a["day_to"] for a in gone):
                skipped.append({"name": s["full_name"], "date": day, "said": say(day)})
                continue
            ex(conn, "DELETE FROM royan_staff_shifts WHERE staff_id = %s AND shift_date = %s", (sid, day))
            ex(conn, """INSERT INTO royan_staff_shifts (staff_id, department, shift_type, shift_date, start_time, end_time, notes, set_by)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""", (sid, department or s["department"], code, day, starts, ends, notes, actor))
            made += 1
    return {"made": made, "skipped": skipped}
