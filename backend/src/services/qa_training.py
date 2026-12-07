"""Training records (8.5; migration 288).

Topics (what training exists, how often it must be renewed, which staff roles must have it), sessions with attendance,
and individual records - from a session, or training done elsewhere with its certificate. A record is valid until
completed_on + the topic's renew_months (none: valid for good). Each active staff member's status per required topic is
the latest attended record: current, due (expires within DUE_SOON days), expired, or never.

People who are not on the staff register (most nurses and support staff are not, yet) can still be recorded by name;
they count in attendance but not in the compliance matrix, which is built from royan_staff.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.qa_dashboard import QAError, _event, _name, _notify, today

MANAGE_ROLES = {"admin", "quality_assurance", "management", "hr"}
VIEW_ROLES = MANAGE_ROLES | {"ops"}
CATEGORIES = {"mandatory": "Mandatory", "infection_control": "Infection control", "health_safety": "Health and safety",
              "clinical": "Clinical", "patient_safety": "Patient safety", "compliance": "Compliance", "service": "Customer service",
              "induction": "Induction", "other": "Other"}
STATUSES = {"invited": "Invited", "attended": "Attended", "absent": "Absent", "excused": "Excused"}
DUE_SOON = 30
MAX_CERT = 6 * 1024 * 1024
CERT_TYPES = {"application/pdf", "image/jpeg", "image/png", "image/webp"}


def _roles(user) -> set:
    return set(user.get("roles") or [])


def _need(user, manage=True):
    if not (MANAGE_ROLES if manage else VIEW_ROLES) & _roles(user):
        raise QAError("Training records are kept by quality assurance and HR")


def _date(v, name, required=True) -> Optional[dt.date]:
    if not v:
        if required:
            raise QAError(f"{name} is needed")
        return None
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except ValueError:
        raise QAError(f"{name} must be a date")


def _add_months(d: dt.date, m: int) -> dt.date:
    y, mo = divmod(d.month - 1 + m, 12)
    y += d.year
    mo += 1
    import calendar
    return dt.date(y, mo, min(d.day, calendar.monthrange(y, mo)[1]))


def staff_roles() -> List[str]:
    with tx() as c:
        return [r["role"] for r in q(c, "SELECT DISTINCT role FROM royan_staff WHERE is_active AND role IS NOT NULL AND role <> '' ORDER BY 1")]


# ---------------------------------------------------------------------------
# Topics
# ---------------------------------------------------------------------------

def topics(include_inactive: bool = False) -> List[Dict[str, Any]]:
    with tx() as c:
        return q(c, """SELECT t.*, (SELECT COUNT(*) FROM royan_qa_training_records r WHERE r.topic_id=t.id AND r.status='attended') AS records,
                              (SELECT MAX(r.completed_on) FROM royan_qa_training_records r WHERE r.topic_id=t.id AND r.status='attended') AS last_held
                       FROM royan_qa_training_topics t WHERE %s OR t.active ORDER BY t.name""", (include_inactive,))


def save_topic(user, tid: Optional[int], body: Dict[str, Any]) -> Dict[str, Any]:
    _need(user)
    name = (body.get("name") or "").strip()
    if len(name) < 3:
        raise QAError("Name the training")
    cat = body.get("category") or "other"
    if cat not in CATEGORIES:
        raise QAError("Unknown category")
    renew = body.get("renew_months")
    renew = int(renew) if renew not in (None, "", 0, "0") else None
    if renew is not None and not 1 <= renew <= 120:
        raise QAError("Renewal must be between 1 and 120 months")
    req = sorted({str(x).strip() for x in (body.get("required_for") or []) if str(x).strip()})
    vals = (name[:150], cat, renew, req, (body.get("description") or "").strip() or None, bool(body.get("active", True)))
    with tx() as c:
        if q1(c, "SELECT 1 AS x FROM royan_qa_training_topics WHERE lower(name)=lower(%s) AND id IS DISTINCT FROM %s", (name, tid)):
            raise QAError("A topic with that name already exists")
        if tid:
            r = q1(c, """UPDATE royan_qa_training_topics SET name=%s, category=%s, renew_months=%s, required_for=%s, description=%s, active=%s,
                         updated_at=now() WHERE id=%s RETURNING *""", (*vals, tid))
            if not r:
                raise QAError("Topic not found")
            # a changed renewal period moves the expiry of what was already recorded
            ex(c, """UPDATE royan_qa_training_records SET valid_until = CASE WHEN %s::int IS NULL THEN NULL
                                                                         ELSE completed_on + make_interval(months => %s::int) END
                     WHERE topic_id=%s AND completed_on IS NOT NULL AND status='attended'""", (renew, renew, tid))
        else:
            r = q1(c, """INSERT INTO royan_qa_training_topics (name, category, renew_months, required_for, description, active)
                         VALUES (%s,%s,%s,%s,%s,%s) RETURNING *""", vals)
    return r


# ---------------------------------------------------------------------------
# Sessions and attendance
# ---------------------------------------------------------------------------

def sessions(status: str = "all", year: Optional[int] = None, topic_id: Optional[int] = None, search: str = "") -> Dict[str, Any]:
    t = today()
    where, args = ["TRUE"], []
    if status == "upcoming":
        where.append("s.status='planned' AND s.held_on >= %s")
        args.append(t)
    elif status in ("planned", "held", "cancelled"):
        where.append("s.status=%s")
        args.append(status)
    if year:
        where.append("EXTRACT(year FROM s.held_on)=%s")
        args.append(year)
    if topic_id:
        where.append("s.topic_id=%s")
        args.append(topic_id)
    if search.strip():
        where.append("(s.title ILIKE %s OR s.facilitator ILIKE %s OR s.audience ILIKE %s OR s.ref ILIKE %s)")
        args += [f"%{search.strip()}%"] * 4
    with tx() as c:
        rows = q(c, f"""SELECT s.*, t.name AS topic, t.category,
                               COUNT(r.id) FILTER (WHERE r.status='attended') AS attended,
                               COUNT(r.id) FILTER (WHERE r.status='absent') AS absent,
                               COUNT(r.id) AS listed
                        FROM royan_qa_training_sessions s JOIN royan_qa_training_topics t ON t.id=s.topic_id
                        LEFT JOIN royan_qa_training_records r ON r.session_id=s.id
                        WHERE {' AND '.join(where)} GROUP BY s.id, t.name, t.category
                        ORDER BY (s.status='planned' AND s.held_on >= %s) DESC, s.held_on DESC LIMIT 400""", (*args, t))
    return {"rows": rows}


def create_session(user, body: Dict[str, Any]) -> Dict[str, Any]:
    _need(user)
    tid = body.get("topic_id")
    held = _date(body.get("held_on"), "The date")
    with tx() as c:
        topic = q1(c, "SELECT * FROM royan_qa_training_topics WHERE id=%s", (tid,))
        if not topic:
            raise QAError("Choose the training topic")
        who = _name(c, user)
        hours = body.get("hours")
        r = q1(c, """INSERT INTO royan_qa_training_sessions (topic_id, title, held_on, start_time, hours, facilitator, venue, audience, notes,
                                                             status, created_by, created_by_name)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
               (tid, (body.get("title") or "").strip() or topic["name"], held, body.get("start_time") or None,
                float(hours) if hours not in (None, "") else None, (body.get("facilitator") or "").strip() or None,
                (body.get("venue") or "").strip() or None, (body.get("audience") or "").strip() or None,
                (body.get("notes") or "").strip() or None, "held" if held <= today() else "planned", str(user.get("sub") or ""), who))
        ref = f"TRN-{held:%Y}-{r['id']:04d}"
        ex(c, "UPDATE royan_qa_training_sessions SET ref=%s WHERE id=%s", (ref, r["id"]))
        _event(c, "training", r["id"], "planned" if held > today() else "recorded", f"{topic['name']} · {held:%d %b %Y}", user, who)
    return {"id": r["id"], "ref": ref}


def session(sid: int) -> Dict[str, Any]:
    with tx() as c:
        s = q1(c, """SELECT s.*, t.name AS topic, t.renew_months FROM royan_qa_training_sessions s
                     JOIN royan_qa_training_topics t ON t.id=s.topic_id WHERE s.id=%s""", (sid,))
        if not s:
            raise QAError("Session not found")
        people = q(c, """SELECT r.id, r.staff_id::text AS staff_id, r.person_name, r.department, r.status, r.score, r.passed, r.notes,
                                r.valid_until, s.designation
                         FROM royan_qa_training_records r LEFT JOIN royan_staff s ON s.id=r.staff_id
                         WHERE r.session_id=%s ORDER BY r.person_name""", (sid,))
        events = q(c, "SELECT action, note, by_name, at FROM royan_qa_events WHERE subject_type='training' AND subject_id=%s ORDER BY at", (str(sid),))
    return {**s, "people": people, "events": events, "statuses": STATUSES}


def update_session(user, sid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    _need(user)
    with tx() as c:
        s = q1(c, "SELECT * FROM royan_qa_training_sessions WHERE id=%s FOR UPDATE", (sid,))
        if not s:
            raise QAError("Session not found")
        who = _name(c, user)
        action = body.get("action") or "edit"
        if action == "cancel":
            if s["status"] == "held":
                raise QAError("A session that was held cannot be cancelled")
            ex(c, "UPDATE royan_qa_training_sessions SET status='cancelled', updated_at=now() WHERE id=%s", (sid,))
            ex(c, "DELETE FROM royan_qa_training_records WHERE session_id=%s AND status='invited'", (sid,))
            _event(c, "training", sid, "cancelled", body.get("note"), user, who)
        elif action == "held":
            if s["held_on"] > today():
                raise QAError("The session date is still ahead")
            ex(c, "UPDATE royan_qa_training_sessions SET status='held', updated_at=now() WHERE id=%s", (sid,))
            # whoever was invited and not marked otherwise is taken as attended; mark absences first
            _set_attended(c, sid, s["held_on"])
            _event(c, "training", sid, "marked held", None, user, who)
        elif action == "edit":
            sets, args = [], []
            for k in ("title", "facilitator", "venue", "audience", "notes"):
                if k in body:
                    sets.append(f"{k}=%s")
                    args.append((body[k] or "").strip() or None)
            if "hours" in body:
                sets.append("hours=%s")
                args.append(float(body["hours"]) if body["hours"] not in (None, "") else None)
            if "held_on" in body:
                d = _date(body["held_on"], "The date")
                sets.append("held_on=%s")
                args.append(d)
                ex(c, """UPDATE royan_qa_training_records r SET completed_on=%s,
                                valid_until = CASE WHEN t.renew_months IS NULL THEN NULL ELSE %s + make_interval(months => t.renew_months) END
                         FROM royan_qa_training_topics t WHERE t.id=r.topic_id AND r.session_id=%s AND r.status='attended'""", (d, d, sid))
            if not sets:
                raise QAError("Nothing changed")
            ex(c, f"UPDATE royan_qa_training_sessions SET {', '.join(sets)}, updated_at=now() WHERE id=%s", (*args, sid))
            _event(c, "training", sid, "edited", None, user, who)
        else:
            raise QAError("Unknown action")
    return session(sid)


def _set_attended(c, sid, held_on):
    ex(c, """UPDATE royan_qa_training_records r SET status='attended', completed_on=%s,
                    valid_until = CASE WHEN t.renew_months IS NULL THEN NULL ELSE %s + make_interval(months => t.renew_months) END, updated_at=now()
             FROM royan_qa_training_topics t WHERE t.id=r.topic_id AND r.session_id=%s AND r.status='invited'""", (held_on, held_on, sid))


def set_attendance(user, sid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    """Add people to a session or change their attendance: {people: [{staff_id | person_name, department?, status?, score?, notes?}],
    remove: [record ids]}."""
    _need(user)
    with tx() as c:
        s = q1(c, """SELECT s.*, t.renew_months FROM royan_qa_training_sessions s JOIN royan_qa_training_topics t ON t.id=s.topic_id
                     WHERE s.id=%s FOR UPDATE OF s""", (sid,))
        if not s:
            raise QAError("Session not found")
        if s["status"] == "cancelled":
            raise QAError("This session was cancelled")
        held = s["status"] == "held"
        valid = _add_months(s["held_on"], s["renew_months"]) if s["renew_months"] else None
        who = _name(c, user)
        me = str(user.get("sub") or "")
        added = changed = 0
        for p in body.get("people") or []:
            st = p.get("status") or ("attended" if held else "invited")
            if st not in STATUSES:
                raise QAError("Unknown attendance")
            if st == "invited" and held:
                st = "attended"
            score = p.get("score")
            score = float(score) if score not in (None, "") else None
            vals = dict(status=st, completed_on=s["held_on"] if st == "attended" else None, valid_until=valid if st == "attended" else None,
                        score=score, passed=p.get("passed"), notes=(p.get("notes") or "").strip() or None)
            if p.get("id"):
                r = q1(c, """UPDATE royan_qa_training_records SET status=%(status)s, completed_on=%(completed_on)s, valid_until=%(valid_until)s,
                             score=COALESCE(%(score)s, score), passed=COALESCE(%(passed)s, passed), notes=COALESCE(%(notes)s, notes), updated_at=now()
                             WHERE id=%(id)s AND session_id=%(sid)s RETURNING id""", {**vals, "id": p["id"], "sid": sid})
                if not r:
                    raise QAError("Attendance record not found")
                changed += 1
                continue
            staff = None
            if p.get("staff_id"):
                staff = q1(c, "SELECT id::text AS id, full_name, department FROM royan_staff WHERE id::text=%s", (str(p["staff_id"]),))
                if not staff:
                    raise QAError("Staff member not found")
            name = (staff or {}).get("full_name") or (p.get("person_name") or "").strip()
            if len(name) < 2:
                raise QAError("Give each person's name")
            dup = q1(c, """SELECT id FROM royan_qa_training_records WHERE session_id=%s AND
                           ((%s::uuid IS NOT NULL AND staff_id=%s::uuid) OR (%s::uuid IS NULL AND staff_id IS NULL AND lower(person_name)=lower(%s)))""",
                     (sid, staff and staff["id"], staff and staff["id"], staff and staff["id"], name))
            if dup:
                continue
            ex(c, """INSERT INTO royan_qa_training_records (session_id, topic_id, staff_id, person_name, department, status, completed_on,
                                                            valid_until, score, passed, notes, recorded_by, recorded_by_name)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                  (sid, s["topic_id"], staff and staff["id"], name[:150], (p.get("department") or (staff or {}).get("department") or "").strip() or None,
                   vals["status"], vals["completed_on"], vals["valid_until"], score, p.get("passed"), vals["notes"], me, who))
            added += 1
        removed = 0
        for rid in body.get("remove") or []:
            removed += ex(c, "DELETE FROM royan_qa_training_records WHERE id=%s AND session_id=%s", (rid, sid)) or 0
        if added or changed or removed:
            _event(c, "training", sid, "attendance", ", ".join(x for x in [f"{added} added" if added else "", f"{changed} updated" if changed else "",
                                                                         f"{removed} removed" if removed else ""] if x), user, who)
    return session(sid)


# ---------------------------------------------------------------------------
# Training done elsewhere, certificates
# ---------------------------------------------------------------------------

def add_record(user, body: Dict[str, Any], cert: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    _need(user)
    done = _date(body.get("completed_on"), "Date completed")
    if done > today():
        raise QAError("The date completed is in the future")
    if cert:
        if len(cert["data"]) > MAX_CERT:
            raise QAError("The certificate is over 6 MB")
        if cert["mime"] not in CERT_TYPES:
            raise QAError("Certificates must be PDF or a photo")
    with tx() as c:
        t = q1(c, "SELECT * FROM royan_qa_training_topics WHERE id=%s", (body.get("topic_id"),))
        if not t:
            raise QAError("Choose the training topic")
        staff = None
        if body.get("staff_id"):
            staff = q1(c, "SELECT id::text AS id, full_name, department FROM royan_staff WHERE id::text=%s", (str(body["staff_id"]),))
            if not staff:
                raise QAError("Staff member not found")
        name = (staff or {}).get("full_name") or (body.get("person_name") or "").strip()
        if len(name) < 2:
            raise QAError("Who did the training?")
        valid = _date(body.get("valid_until"), "Valid until", False) or (_add_months(done, t["renew_months"]) if t["renew_months"] else None)
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_qa_training_records (topic_id, staff_id, person_name, department, status, completed_on, valid_until,
                                                            score, passed, provider, certificate, certificate_name, certificate_mime, notes,
                                                            recorded_by, recorded_by_name)
                     VALUES (%s,%s,%s,%s,'attended',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
               (t["id"], staff and staff["id"], name[:150], (body.get("department") or (staff or {}).get("department") or "").strip() or None,
                done, valid, float(body["score"]) if body.get("score") not in (None, "") else None, body.get("passed"),
                (body.get("provider") or "").strip() or None, cert and cert["data"], cert and cert["name"][:200], cert and cert["mime"],
                (body.get("notes") or "").strip() or None, str(user.get("sub") or ""), who))
    return {"id": r["id"]}


def certificate(rid: int) -> Optional[Dict[str, Any]]:
    with tx() as c:
        return q1(c, "SELECT certificate AS data, certificate_name AS name, certificate_mime AS mime FROM royan_qa_training_records WHERE id=%s AND certificate IS NOT NULL", (rid,))


def delete_record(user, rid: int) -> None:
    _need(user)
    with tx() as c:
        if not ex(c, "DELETE FROM royan_qa_training_records WHERE id=%s AND session_id IS NULL", (rid,)):
            raise QAError("Only a record of training done elsewhere can be removed here; change session attendance on the session")


# ---------------------------------------------------------------------------
# Who is up to date
# ---------------------------------------------------------------------------

_LATEST = """
SELECT DISTINCT ON (r.staff_id, r.topic_id) r.staff_id, r.topic_id, r.completed_on, r.valid_until, r.id
FROM royan_qa_training_records r WHERE r.status='attended' AND r.staff_id IS NOT NULL
ORDER BY r.staff_id, r.topic_id, r.completed_on DESC NULLS LAST, r.id DESC
"""


def _status(rec, t) -> str:
    if not rec:
        return "never"
    if rec["valid_until"] is None:
        return "current"
    if rec["valid_until"] < t:
        return "expired"
    if rec["valid_until"] <= t + dt.timedelta(days=DUE_SOON):
        return "due"
    return "current"


def compliance(department: str = "", role: str = "", search: str = "") -> Dict[str, Any]:
    """Each active staff member against each topic required of them."""
    t = today()
    with tx() as c:
        tps = q(c, "SELECT id, name, renew_months, required_for FROM royan_qa_training_topics WHERE active AND required_for <> '{}' ORDER BY name")
        where, args = ["s.is_active"], []
        if department.strip():
            where.append("s.department ILIKE %s")
            args.append(department.strip())
        if role.strip():
            where.append("s.role=%s")
            args.append(role.strip())
        if search.strip():
            where.append("s.full_name ILIKE %s")
            args.append(f"%{search.strip()}%")
        staff = q(c, f"""SELECT s.id::text AS id, s.full_name, s.department, s.designation, s.role FROM royan_staff s
                         WHERE {' AND '.join(where)} ORDER BY s.full_name""", args)
        latest = {(str(r["staff_id"]), r["topic_id"]): r for r in q(c, _LATEST)}
    rows, totals = [], {"current": 0, "due": 0, "expired": 0, "never": 0}
    by_topic = {tp["id"]: {"topic": tp["name"], "required": 0, "current": 0, "due": 0, "expired": 0, "never": 0} for tp in tps}
    for s in staff:
        cells = {}
        for tp in tps:
            if not ("all" in tp["required_for"] or (s["role"] and s["role"] in tp["required_for"])):
                continue
            rec = latest.get((s["id"], tp["id"]))
            st = _status(rec, t)
            cells[str(tp["id"])] = {"status": st, "completed_on": rec and rec["completed_on"], "valid_until": rec and rec["valid_until"]}
            totals[st] += 1
            by_topic[tp["id"]]["required"] += 1
            by_topic[tp["id"]][st] += 1
        if cells:
            n = len(cells)
            ok = sum(1 for x in cells.values() if x["status"] in ("current", "due"))
            rows.append({**s, "cells": cells, "required": n, "up_to_date": ok, "pct": round(100 * ok / n)})
    req = sum(totals.values())
    return {"topics": tps, "rows": rows, "totals": totals, "by_topic": list(by_topic.values()),
            "pct": round(100 * (totals["current"] + totals["due"]) / req) if req else None, "as_of": t}


def person(staff_id: Optional[str] = None, name: Optional[str] = None) -> Dict[str, Any]:
    with tx() as c:
        if staff_id:
            s = q1(c, "SELECT id::text AS id, full_name, department, designation, role FROM royan_staff WHERE id::text=%s", (staff_id,))
            if not s:
                raise QAError("Staff member not found")
            recs = q(c, """SELECT r.id, r.session_id, r.status, r.completed_on, r.valid_until, r.score, r.passed, r.provider, r.notes,
                                  r.certificate_name, (r.certificate IS NOT NULL) AS has_certificate, t.name AS topic, s.ref AS session_ref
                           FROM royan_qa_training_records r JOIN royan_qa_training_topics t ON t.id=r.topic_id
                           LEFT JOIN royan_qa_training_sessions s ON s.id=r.session_id
                           WHERE r.staff_id::text=%s ORDER BY r.completed_on DESC NULLS LAST, r.id DESC""", (staff_id,))
        else:
            s = {"id": None, "full_name": name, "department": None, "designation": None, "role": None}
            recs = q(c, """SELECT r.id, r.session_id, r.status, r.completed_on, r.valid_until, r.score, r.passed, r.provider, r.notes,
                                  r.certificate_name, (r.certificate IS NOT NULL) AS has_certificate, t.name AS topic, s.ref AS session_ref
                           FROM royan_qa_training_records r JOIN royan_qa_training_topics t ON t.id=r.topic_id
                           LEFT JOIN royan_qa_training_sessions s ON s.id=r.session_id
                           WHERE r.staff_id IS NULL AND lower(r.person_name)=lower(%s) ORDER BY r.completed_on DESC NULLS LAST""", (name or "",))
    return {**s, "records": recs}


def staff_search(term: str) -> List[Dict[str, Any]]:
    if len(term.strip()) < 2:
        return []
    with tx() as c:
        return q(c, """SELECT id::text AS id, full_name, department, designation FROM royan_staff
                       WHERE is_active AND full_name ILIKE %s ORDER BY full_name LIMIT 15""", (f"%{term.strip()}%",))


def overview() -> Dict[str, Any]:
    t = today()
    with tx() as c:
        s = q1(c, """SELECT COUNT(*) FILTER (WHERE status='held' AND held_on >= %(t)s - 365) AS sessions_12m,
                            COUNT(*) FILTER (WHERE status='planned' AND held_on >= %(t)s) AS upcoming
                     FROM royan_qa_training_sessions""", {"t": t})
        a = q1(c, """SELECT COUNT(*) FILTER (WHERE r.status='attended') AS attended, COUNT(*) FILTER (WHERE r.status='absent') AS absent,
                            COALESCE(SUM(s.hours) FILTER (WHERE r.status='attended'), 0) AS hours
                     FROM royan_qa_training_records r LEFT JOIN royan_qa_training_sessions s ON s.id=r.session_id
                     WHERE r.completed_on >= %(t)s - 365 OR (r.session_id IS NOT NULL AND s.held_on >= %(t)s - 365)""", {"t": t})
    comp = compliance()
    marked = (a["attended"] or 0) + (a["absent"] or 0)
    return {**s, **a, "attendance_pct": round(100 * a["attended"] / marked) if marked else None,
            "compliance_pct": comp["pct"], "totals": comp["totals"], "required_topics": len(comp["topics"]),
            "categories": CATEGORIES, "statuses": STATUSES}


def my_due(user) -> List[Dict[str, Any]]:
    """For the person's workspace: required training expired, never done, or expiring within DUE_SOON days."""
    t = today()
    with tx() as c:
        s = q1(c, "SELECT id::text AS id, role FROM royan_staff WHERE user_id::text=%s AND is_active LIMIT 1", (str(user.get("sub") or ""),))
        if not s:
            return []
        tps = q(c, """SELECT id, name FROM royan_qa_training_topics WHERE active AND ('all' = ANY(required_for) OR %s = ANY(required_for))""",
                (s["role"] or "",))
        latest = {r["topic_id"]: r for r in q(c, _LATEST.replace("WHERE r.status='attended'", "WHERE r.status='attended' AND r.staff_id::text=%s"),
                                               (s["id"],))}
    out = []
    for tp in tps:
        rec = latest.get(tp["id"])
        st = _status(rec, t)
        if st != "current":
            out.append({"topic_id": tp["id"], "topic": tp["name"], "status": st, "valid_until": rec and rec["valid_until"]})
    return out
