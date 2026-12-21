"""The QA dashboard (8.1) and the patient complaints register.

The QA manager asked for one page that shows the hospital's quality position without walking round for verbal
reports: pending issues, resolved issues, inspections due and open complaints (q&S requirement.txt, s1). Every count
here is read from the record the work is done in - nothing is typed in twice:

- incidents ............ royan_incident_reports (Quality & Safety page); open = any status but closed
- repairs .............. royan_equipment_maintenance, corrective and emergency jobs (Audits & Maintenance page)
- servicing ............ royan_equipment_maintenance, preventive and calibration jobs - scheduled, so "due", not "issues"
- facility audits ...... royan_facility_audits (Audits & Maintenance page)
- complaints ........... royan_qa_complaints (this module)
- poor feedback ........ royan_feedback_responses rated 2 or below and not yet reviewed (Digital Engagement page)
- inspection findings .. royan_qa_findings, failed checklist items (Inspections page, 8.2); open until fixed
- inspection rounds .... royan_qa_rounds due today or overdue (services/qa_inspections.py); submitted inspections count as done

Complaints are confidential: the register and its detail are for QA, management and admin. Anyone on the staff can
log one (a receptionist takes most of them), and sees only the reference number afterwards.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

DASHBOARD_ROLES = {"admin", "management", "quality_assurance", "ops"}
COMPLAINT_ROLES = {"admin", "management", "quality_assurance"}

CHANNELS = {"in_person": "In person", "phone": "Phone", "email": "E-mail", "letter": "Letter", "feedback_form": "Feedback form",
            "social_media": "Social media", "whatsapp": "WhatsApp", "other": "Other"}
CATEGORIES = {"waiting_time": "Waiting time", "staff_attitude": "Staff attitude", "clinical_care": "Clinical care",
              "billing": "Billing and charges", "cleanliness": "Cleanliness", "facilities": "Facilities and equipment",
              "communication": "Communication", "food": "Food", "privacy": "Privacy and confidentiality",
              "service": "Service", "other": "Other"}
SEVERITIES = {"low": "Low", "medium": "Medium", "high": "High"}
STATUSES = {"open": "Open", "investigating": "Investigating", "resolved": "Resolved", "closed": "Closed"}
# days to resolve a complaint, by severity, when no due date is given
DUE_DAYS = {"high": 2, "medium": 7, "low": 14}

SERIOUS_INCIDENT = ("major", "sentinel")
REPAIR = ("corrective", "emergency")
SERVICING = ("preventive", "calibration")
INSPECT_AHEAD = 7  # "inspections due" looks a week ahead, and counts what is overdue

INCIDENT_LABEL = {"medication_error": "Medication error", "patient_fall": "Patient fall", "pressure_injury": "Pressure injury",
                  "surgical_complication": "Surgical complication", "equipment_failure": "Equipment failure",
                  "infection": "Infection", "documentation_error": "Documentation error",
                  "delay_in_treatment": "Delay in treatment", "violence_aggression": "Violence or aggression", "other": "Other"}


class QAError(ValueError):
    pass


def today() -> dt.date:
    return (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).date()  # Lagos


def _roles(user: Dict[str, Any]) -> set:
    return set(user.get("roles") or [])


def _name(conn, user: Dict[str, Any]) -> str:
    sub = str(user.get("sub") or "")
    r = q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text=%s AND full_name IS NOT NULL LIMIT 1", (sub,)) if sub else None
    if r:
        return r["full_name"]
    r = q1(conn, "SELECT email FROM royan_users WHERE id::text=%s", (sub,)) if sub else None
    return (r or {}).get("email") or "staff member"


def _event(conn, subject_type: str, subject_id: Any, action: str, note: Optional[str], user: Dict[str, Any], name: str):
    ex(conn, "INSERT INTO royan_qa_events (subject_type, subject_id, action, note, by_user, by_name) VALUES (%s,%s,%s,%s,%s,%s)",
       (subject_type, str(subject_id), action, (note or "").strip()[:2000] or None, str(user.get("sub") or ""), name))


def _notify(conn, roles: List[str], title: str, body: str, link: str, actor: Optional[str], users: Optional[List[str]] = None):
    """Never lose the record over a notification."""
    ex(conn, "SAVEPOINT qa_notify")
    try:
        from src.services.staff_workspace import notify
        ids = list(users or [])
        if roles == ["*"]:   # everyone with a login (a policy all staff must read)
            ids += [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active")]
        elif roles:
            sql = "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]"
            found = [r["id"] for r in q(conn, sql, (roles,))]
            # no QA account yet: admin hears instead, so a complaint is never logged into silence
            ids += found or [r["id"] for r in q(conn, sql, (["admin"],))]
        notify(conn, ids, "system", "action" if any(w in title.lower() for w in ("high", "overdue", "escalated")) else "info", title, body, link_type="url",
               link_id=link, actor=actor)
        ex(conn, "RELEASE SAVEPOINT qa_notify")
    except Exception:
        ex(conn, "ROLLBACK TO SAVEPOINT qa_notify")
        log.exception("QA notification failed")


# ---------------------------------------------------------------------------
# Every QA issue as one list
# ---------------------------------------------------------------------------

# One row per issue across the source records: kind, id, title, department, raised, due, status, severity, closed_at.
_ISSUES = """
WITH t AS (SELECT %(today)s::date AS d)
SELECT 'incident' AS kind, i.id::text AS id, i.category AS sub, i.description AS title, NULLIF(trim(i.ward), '') AS department,
       i.incident_date AS raised, NULL::date AS due, i.status, i.severity, i.closed_at
FROM royan_incident_reports i
UNION ALL
SELECT CASE WHEN m.maintenance_type IN ('corrective','emergency') THEN 'repair' ELSE 'servicing' END, m.id::text, m.maintenance_type,
       m.equipment_name || COALESCE(' - ' || NULLIF(m.description, ''), ''), NULLIF(trim(m.location), ''),
       m.created_at::date, m.due_date, m.status, CASE m.maintenance_type WHEN 'emergency' THEN 'high' ELSE 'medium' END, m.completed_at
FROM royan_equipment_maintenance m
UNION ALL
SELECT 'audit', a.id::text, a.risk_level, a.audit_title, NULLIF(trim(a.department), ''), a.created_at::date, a.scheduled_date,
       a.status, a.risk_level, a.completed_at
FROM royan_facility_audits a
UNION ALL
SELECT 'complaint', c.id::text, c.category, COALESCE(c.ref || ': ', '') || c.summary, NULLIF(trim(c.department), ''), c.received_on,
       c.due_on, c.status, c.severity, c.resolved_at
FROM royan_qa_complaints c
UNION ALL
SELECT 'feedback', r.id::text, f.title, COALESCE(NULLIF(r.comment, ''), 'Rated ' || r.rating || ' out of 5'), NULL, r.submitted_at::date,
       (r.submitted_at + interval '2 days')::date, r.status, CASE WHEN r.rating <= 1 THEN 'high' ELSE 'medium' END, r.reviewed_at
FROM royan_feedback_responses r JOIN royan_feedback_forms f ON f.id = r.form_id
WHERE r.rating <= 2 AND NOT EXISTS (SELECT 1 FROM royan_qa_complaints c WHERE c.feedback_response_id = r.id)
UNION ALL
SELECT 'finding', f.id::text, f.section, f.item_text || COALESCE(' - ' || NULLIF(f.comment, ''), ''), COALESCE(f.department, f.area),
       f.created_at::date, f.due_on, f.status, f.severity, f.fixed_at
FROM royan_qa_findings f
UNION ALL
SELECT 'inspection', i.id::text, i.checklist_name, i.checklist_name || ' - ' || i.area, COALESCE(i.department, i.area),
       i.inspected_on, i.inspected_on, i.status, 'medium', i.submitted_at
FROM royan_qa_inspections i WHERE i.status = 'submitted'
UNION ALL
SELECT 'capa', k.id::text, k.kind, COALESCE(k.ref || ': ', '') || k.title, NULLIF(trim(k.department), ''), k.created_at::date,
       k.due_on, k.status, k.priority, CASE WHEN k.status = 'cancelled' THEN k.updated_at ELSE COALESCE(k.completed_at, k.closed_at) END
FROM royan_qa_capas k
"""

KIND_LABEL = {"incident": "Incident", "repair": "Repair", "servicing": "Equipment servicing", "audit": "Facility audit",
              "complaint": "Complaint", "feedback": "Poor feedback", "finding": "Inspection finding",
              "inspection": "Inspection", "round": "Inspection round", "capa": "Corrective action"}
LINKS = {"incident": "/hospital/quality?incident={id}", "repair": "/hospital/audits-maintenance?tab=maintenance",
         "servicing": "/hospital/audits-maintenance?tab=maintenance",
         "audit": "/quality/audits?audit={id}", "complaint": "/quality/dashboard?complaint={id}", "feedback": "/hospital/engagement?tab=feedback",
         "finding": "/quality/inspections?tab=findings&finding={id}", "inspection": "/quality/inspections?inspection={id}",
         "round": "/quality/inspections", "capa": "/quality/capa?capa={id}"}


def _is_open(r) -> bool:
    k, s = r["kind"], r["status"]
    if k == "incident":
        return s != "closed"
    if k in ("repair", "servicing"):
        return s == "pending"
    if k == "audit":
        return s != "completed"
    if k == "complaint":
        return s in ("open", "investigating")
    if k == "finding":
        return s == "open"
    if k == "round":
        return True  # only due rounds are listed
    if k == "inspection":
        return False
    if k == "capa":
        return s in ("open", "in_progress")
    return s == "new"  # feedback


def _row(r, t: dt.date) -> Dict[str, Any]:
    open_ = _is_open(r)
    due = r["due"]
    if r["kind"] == "incident" and open_ and r["severity"] in SERIOUS_INCIDENT:
        due = r["raised"] + dt.timedelta(days=7)  # a serious incident should be investigated within a week
    sub = r["sub"]
    if r["kind"] == "incident":
        sub = INCIDENT_LABEL.get(sub, sub)
    elif r["kind"] == "complaint":
        sub = CATEGORIES.get(sub, sub)
    return {"kind": r["kind"], "kind_label": KIND_LABEL[r["kind"]], "id": r["id"], "type": (sub or "").replace("_", " "),
            "title": (r["title"] or "")[:200], "department": r["department"] or "Not stated", "raised": r["raised"], "due": due,
            "status": r["status"], "severity": r["severity"], "open": open_,
            "overdue": bool(open_ and due and due < t), "closed_at": r["closed_at"],
            "link": LINKS[r["kind"]].format(id=r["id"])}


def _all(t: dt.date) -> List[Dict[str, Any]]:
    with tx() as c:
        rows = q(c, _ISSUES, {"today": t})
    out = [_row(r, t) for r in rows]
    from src.services import qa_inspections
    for r in qa_inspections.due_rounds():
        out.append(_row({"kind": "round", "id": str(r["id"]), "sub": r["frequency_label"], "title": f"{r['checklist']} - {r['area']}",
                         "department": r["department"] or r["area"], "raised": r["created_at"].date(), "due": r["due_on"],
                         "status": "due", "severity": "medium", "closed_at": None}, t))
    return out


def _bucket(r, t: dt.date, since: dt.date) -> Optional[str]:
    """Which tile an issue counts in: pending (an open problem), inspection (scheduled checks due within a week),
    resolved (closed in the period). Open complaints are pending issues too - the tile shows them on their own as well."""
    if r["kind"] in ("audit", "servicing", "round", "inspection"):
        # a daily round is always due tomorrow - count it only on the day it is due (or once it is late)
        ahead = 0 if r["kind"] == "round" else INSPECT_AHEAD
        if r["open"] and r["due"] and r["due"] <= t + dt.timedelta(days=ahead):
            return "inspection"
        if not r["open"] and r["closed_at"] and r["closed_at"].date() >= since:
            return "done_inspection"
        return None
    if r["open"]:
        return "pending"
    if r["closed_at"] and r["closed_at"].date() >= since:
        return "resolved"
    return None


def overview(days: int = 30) -> Dict[str, Any]:
    t = today()
    days = max(7, min(int(days or 30), 365))
    since = t - dt.timedelta(days=days - 1)
    rows = _all(t)
    for r in rows:
        r["bucket"] = _bucket(r, t, since)

    def count(bucket, kind=None):
        return sum(1 for r in rows if r["bucket"] == bucket and (kind is None or r["kind"] == kind))

    pending = [r for r in rows if r["bucket"] == "pending"]
    complaints = [r for r in pending if r["kind"] == "complaint"]
    inspections = [r for r in rows if r["bucket"] == "inspection"]
    by_kind = lambda lst: {k: sum(1 for r in lst if r["kind"] == k) for k in KIND_LABEL if any(r["kind"] == k for r in lst)}

    tiles = {
        "pending": {"count": len(pending), "overdue": sum(r["overdue"] for r in pending), "by_kind": by_kind(pending),
                    "serious": sum(1 for r in pending if r["severity"] in SERIOUS_INCIDENT + ("high",))},
        "resolved": {"count": count("resolved"), "by_kind": by_kind([r for r in rows if r["bucket"] == "resolved"]),
                     "inspections_done": count("done_inspection"), "days": days},
        "inspections": {"count": len(inspections), "overdue": sum(r["overdue"] for r in inspections), "by_kind": by_kind(inspections),
                        "ahead": INSPECT_AHEAD},
        "complaints": {"count": len(complaints), "overdue": sum(r["overdue"] for r in complaints),
                       "high": sum(1 for r in complaints if r["severity"] == "high"),
                       "received": sum(1 for r in rows if r["kind"] == "complaint" and r["raised"] >= since)},
    }

    # what to deal with first: overdue, then serious, oldest first
    attention = sorted([r for r in rows if r["bucket"] in ("pending", "inspection") and
                        (r["overdue"] or r["severity"] in SERIOUS_INCIDENT + ("high",))],
                       key=lambda r: (not r["overdue"], r["due"] or r["raised"]))[:25]

    # departments: open issues by where they are, and what was resolved in the period
    depts: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        if r["bucket"] not in ("pending", "inspection", "resolved", "done_inspection"):
            continue
        d = depts.setdefault(r["department"], {"department": r["department"], "open": 0, "overdue": 0, "resolved": 0,
                                               "incidents": 0, "complaints": 0, "repairs": 0, "inspections": 0, "findings": 0})
        if r["bucket"] in ("pending", "inspection"):
            d["open"] += 1
            d["overdue"] += int(r["overdue"])
            key = {"incident": "incidents", "complaint": "complaints", "repair": "repairs", "audit": "inspections",
                   "servicing": "inspections", "round": "inspections", "finding": "findings"}.get(r["kind"])
            if key:
                d[key] += 1
        else:
            d["resolved"] += 1
    departments = sorted(depts.values(), key=lambda d: (-d["overdue"], -d["open"], d["department"]))

    # raised against resolved, week by week (weeks start Monday), twelve weeks
    start = t - dt.timedelta(days=t.weekday()) - dt.timedelta(weeks=11)
    weeks = [{"week": start + dt.timedelta(weeks=i), "raised": 0, "resolved": 0} for i in range(12)]
    for r in rows:
        if r["kind"] in ("audit", "servicing", "round", "inspection"):
            continue
        for key, when in (("raised", r["raised"]), ("resolved", r["closed_at"].date() if r["closed_at"] else None)):
            if when and when >= start:
                i = (when - start).days // 7
                if 0 <= i < 12:
                    weeks[i][key] += 1

    with tx() as c:
        recent = q(c, """SELECT e.subject_type, e.subject_id, e.action, e.note, e.by_name, e.at,
                                c.ref, c.summary
                         FROM royan_qa_events e LEFT JOIN royan_qa_complaints c ON e.subject_type='complaint' AND c.id::text=e.subject_id
                         WHERE e.subject_type='complaint'  -- findings and inspections come in from their own rows below
                         ORDER BY e.at DESC LIMIT 15""")
    recent_rows = [r for r in rows if r["kind"] != "complaint"]
    activity = [{"at": e["at"], "what": f"Complaint {e['ref'] or e['subject_id']} {e['action']}", "detail": e["summary"],
                 "by": e["by_name"], "kind": "complaint", "link": LINKS["complaint"].format(id=e["subject_id"])} for e in recent]
    for r in recent_rows:
        if r["closed_at"]:
            activity.append({"at": r["closed_at"], "what": f"{r['kind_label']} " + ("completed" if r["kind"] in ("audit", "servicing", "repair", "inspection")
                                                                                   else "fixed" if r["kind"] == "finding" else "closed"),
                             "detail": r["title"], "by": None, "kind": r["kind"], "link": r["link"]})
        if r["kind"] in ("incident", "repair", "feedback", "finding"):
            activity.append({"at": dt.datetime.combine(r["raised"], dt.time(), tzinfo=dt.timezone.utc),
                             "what": f"{r['kind_label']} {'received' if r['kind'] == 'feedback' else 'reported'}",
                             "detail": r["title"], "by": None, "kind": r["kind"], "link": r["link"]})
    activity = sorted(activity, key=lambda a: a["at"], reverse=True)[:15]

    sources = {
        "incidents": sum(1 for r in rows if r["kind"] == "incident"),
        "maintenance": sum(1 for r in rows if r["kind"] in ("repair", "servicing")),
        "audits": sum(1 for r in rows if r["kind"] == "audit"),
        "complaints": sum(1 for r in rows if r["kind"] == "complaint"),
        "poor_feedback": sum(1 for r in rows if r["kind"] == "feedback"),
        "inspections": sum(1 for r in rows if r["kind"] in ("inspection", "finding", "round")),
    }
    return {"as_of": t, "since": since, "days": days, "tiles": tiles, "attention": attention, "departments": departments,
            "weeks": weeks, "activity": activity, "sources": sources, "kind_labels": KIND_LABEL,
            "empty": not any(sources.values())}


def issues(tile: str, days: int = 30, kind: Optional[str] = None, department: Optional[str] = None) -> Dict[str, Any]:
    """The rows behind one tile (pending, resolved, inspections, complaints), or behind one department."""
    if tile not in ("pending", "resolved", "inspections", "complaints", "department"):
        raise QAError("Unknown list")
    t = today()
    days = max(7, min(int(days or 30), 365))
    since = t - dt.timedelta(days=days - 1)
    out = []
    for r in _all(t):
        b = _bucket(r, t, since)
        keep = {"pending": b == "pending", "resolved": b in ("resolved", "done_inspection"), "inspections": b == "inspection",
                "complaints": b == "pending" and r["kind"] == "complaint",
                "department": b is not None and r["department"] == (department or "")}[tile]
        if keep and (not kind or r["kind"] == kind):
            out.append(r)
    out.sort(key=lambda r: (not r["overdue"], r["due"] or r["raised"]) if tile != "resolved" else (r["closed_at"] or dt.datetime.min.replace(tzinfo=dt.timezone.utc)),
             reverse=(tile == "resolved"))
    return {"tile": tile, "rows": out, "since": since}


def attention_items() -> List[Dict[str, Any]]:
    """For the QA manager's workspace: what is overdue."""
    t = today()
    return [r for r in _all(t) if r["overdue"]]


# ---------------------------------------------------------------------------
# Complaints register
# ---------------------------------------------------------------------------

_COLS = """c.id, c.ref, c.received_on, c.channel, c.department, c.category, c.severity, c.patient_id, c.complainant_name,
           c.complainant_contact, c.summary, c.details, c.feedback_response_id, c.status, c.assigned_to, c.due_on, c.resolution,
           c.resolved_at, c.resolved_by, c.created_by, c.created_at, c.updated_at,
           NULLIF(trim(concat_ws(' ', p.first_name, p.last_name)), '') AS patient_name, p.mrn"""


def _shape(r: Dict[str, Any], t: dt.date) -> Dict[str, Any]:
    open_ = r["status"] in ("open", "investigating")
    return {**r, "channel_label": CHANNELS.get(r["channel"], r["channel"]), "category_label": CATEGORIES.get(r["category"], r["category"]),
            "status_label": STATUSES.get(r["status"], r["status"]), "open": open_,
            "overdue": bool(open_ and r["due_on"] and r["due_on"] < t),
            "days_open": ((r["resolved_at"].date() if r["resolved_at"] else t) - r["received_on"]).days}


def complaints(status: Optional[str] = None, search: str = "", limit: int = 300) -> Dict[str, Any]:
    t = today()
    where, args = ["TRUE"], []
    if status == "open":
        where.append("c.status IN ('open','investigating')")
    elif status in STATUSES:
        where.append("c.status=%s")
        args.append(status)
    if search.strip():
        where.append("(c.ref ILIKE %s OR c.summary ILIKE %s OR c.details ILIKE %s OR c.complainant_name ILIKE %s OR p.mrn ILIKE %s "
                     "OR concat_ws(' ', p.first_name, p.last_name) ILIKE %s OR c.department ILIKE %s)")
        args += [f"%{search.strip()}%"] * 7
    with tx() as c:
        rows = q(c, f"""SELECT {_COLS} FROM royan_qa_complaints c LEFT JOIN royan_patients p ON p.id=c.patient_id
                        WHERE {' AND '.join(where)}
                        ORDER BY (c.status IN ('open','investigating')) DESC, c.due_on NULLS LAST, c.received_on DESC LIMIT %s""",
                 (*args, min(int(limit), 1000)))
        counts = q(c, "SELECT status, COUNT(*) AS n FROM royan_qa_complaints GROUP BY 1")
    return {"rows": [_shape(r, t) for r in rows], "counts": {r["status"]: r["n"] for r in counts},
            "options": {"channels": CHANNELS, "categories": CATEGORIES, "severities": SEVERITIES, "statuses": STATUSES}}


def complaint(cid: int) -> Dict[str, Any]:
    with tx() as c:
        r = q1(c, f"SELECT {_COLS} FROM royan_qa_complaints c LEFT JOIN royan_patients p ON p.id=c.patient_id WHERE c.id=%s", (cid,))
        if not r:
            raise QAError("Complaint not found")
        events = q(c, "SELECT action, note, by_name, at FROM royan_qa_events WHERE subject_type='complaint' AND subject_id=%s ORDER BY at",
                   (str(cid),))
        fb = q1(c, """SELECT r.id, r.rating, r.comment, r.answers, r.submitted_at, f.title FROM royan_feedback_responses r
                      JOIN royan_feedback_forms f ON f.id=r.form_id WHERE r.id=%s""", (r["feedback_response_id"],)) \
            if r["feedback_response_id"] else None
    return {**_shape(r, today()), "events": events, "feedback": fb}


def _choice(v, allowed: Dict[str, str], name: str, default: Optional[str] = None) -> str:
    v = (v or default or "").strip()
    if v not in allowed:
        raise QAError(f"{name} must be one of: {', '.join(allowed)}")
    return v


def _date(v, name: str) -> Optional[dt.date]:
    if v in (None, ""):
        return None
    if isinstance(v, dt.date):
        return v
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except ValueError:
        raise QAError(f"{name} must be a date (YYYY-MM-DD)")


def create_complaint(user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    summary = (body.get("summary") or "").strip()
    if len(summary) < 5:
        raise QAError("Say in a sentence what the complaint is about")
    channel = _choice(body.get("channel"), CHANNELS, "Channel", "in_person")
    category = _choice(body.get("category"), CATEGORIES, "Category", "service")
    severity = _choice(body.get("severity"), SEVERITIES, "Severity", "medium")
    received = _date(body.get("received_on"), "Received on") or today()
    if received > today():
        raise QAError("The complaint cannot be received in the future")
    due = _date(body.get("due_on"), "Due") or received + dt.timedelta(days=DUE_DAYS[severity])
    patient_id = body.get("patient_id") or None
    fb_id = body.get("feedback_response_id") or None
    name_ = (body.get("complainant_name") or "").strip() or None
    if not patient_id and not name_ and not fb_id:
        raise QAError("Give the patient, or the name of the person complaining")
    with tx() as c:
        if patient_id and not q1(c, "SELECT 1 FROM royan_patients WHERE id=%s", (int(patient_id),)):
            raise QAError("Patient not found")
        if fb_id:
            fb = q1(c, "SELECT id, patient_id FROM royan_feedback_responses WHERE id=%s", (int(fb_id),))
            if not fb:
                raise QAError("Feedback reply not found")
            if q1(c, "SELECT ref FROM royan_qa_complaints WHERE feedback_response_id=%s", (int(fb_id),)):
                raise QAError("This feedback has already been raised as a complaint")
            patient_id = patient_id or fb["patient_id"]
            channel = "feedback_form"
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_qa_complaints (received_on, channel, department, category, severity, patient_id, complainant_name,
                                                      complainant_contact, summary, details, feedback_response_id, due_on,
                                                      assigned_to, created_by)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
               (received, channel, (body.get("department") or "").strip() or None, category, severity, patient_id, name_,
                (body.get("complainant_contact") or "").strip() or None, summary[:500], (body.get("details") or "").strip() or None,
                fb_id, due, (body.get("assigned_to") or "").strip() or None, str(user.get("sub") or "")))
        ref = f"CMP-{received.year}-{r['id']:04d}"
        ex(c, "UPDATE royan_qa_complaints SET ref=%s WHERE id=%s", (ref, r["id"]))
        _event(c, "complaint", r["id"], "logged", f"{CHANNELS[channel]} · {CATEGORIES[category]} · {SEVERITIES[severity]}", user, who)
        if body.get("assigned_to"):
            _event(c, "complaint", r["id"], "assigned", f"To {body['assigned_to']}", user, who)
        if fb_id:
            ex(c, "UPDATE royan_feedback_responses SET status='actioned', reviewed_by=%s, reviewed_at=now(), "
                  "staff_note=COALESCE(staff_note || E'\\n', '') || %s WHERE id=%s",
               (who, f"Raised as complaint {ref}", int(fb_id)))
        roles = ["quality_assurance"] + (["management"] if severity == "high" else [])
        _notify(c, roles, f"{'High-priority complaint' if severity == 'high' else 'New complaint'} {ref}: {CATEGORIES[category]}",
                f"{summary[:200]} - due {due:%d %b}" + (f" · {body.get('department')}" if body.get("department") else ""),
                LINKS["complaint"].format(id=r["id"]), str(user.get("sub") or ""))
    return {"id": r["id"], "ref": ref, "due_on": due}


ACTIONS = {"assign", "investigate", "resolve", "close", "reopen", "note", "edit"}


def update_complaint(user: Dict[str, Any], cid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    action = body.get("action")
    if action not in ACTIONS:
        raise QAError(f"Action must be one of: {', '.join(sorted(ACTIONS))}")
    note = (body.get("note") or "").strip()
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_complaints WHERE id=%s FOR UPDATE", (cid,))
        if not r:
            raise QAError("Complaint not found")
        who = _name(c, user)
        sets, args, ev = [], [], note or None
        if action == "assign":
            to = (body.get("assigned_to") or "").strip()
            if not to:
                raise QAError("Say who will handle it")
            sets += ["assigned_to=%s"]
            args += [to]
            if body.get("due_on"):
                sets += ["due_on=%s"]
                args += [_date(body["due_on"], "Due")]
            if r["status"] == "open":
                sets += ["status='investigating'"]
            ev = f"To {to}" + (f", due {_date(body['due_on'], 'Due'):%d %b %Y}" if body.get("due_on") else "") + (f". {note}" if note else "")
        elif action == "investigate":
            if r["status"] not in ("open",):
                raise QAError("Only an open complaint can be moved to investigating")
            sets += ["status='investigating'"]
        elif action == "resolve":
            res = (body.get("resolution") or note).strip()
            if len(res) < 5:
                raise QAError("Say how it was resolved - what was done and what the complainant was told")
            if r["status"] not in ("open", "investigating"):
                raise QAError("This complaint is already resolved")
            sets += ["status='resolved'", "resolution=%s", "resolved_at=now()", "resolved_by=%s"]
            args += [res, who]
            ev = res
        elif action == "close":
            if r["status"] != "resolved":
                raise QAError("Resolve the complaint before closing it")
            sets += ["status='closed'"]
        elif action == "reopen":
            if r["status"] not in ("resolved", "closed"):
                raise QAError("This complaint is still open")
            if not note:
                raise QAError("Say why it is being reopened")
            sets += ["status='open'", "resolved_at=NULL", "resolved_by=NULL"]
        elif action == "note":
            if not note:
                raise QAError("Write the note")
        elif action == "edit":
            changes = []
            for k, allowed in (("category", CATEGORIES), ("severity", SEVERITIES)):
                if body.get(k) and body[k] != r[k]:
                    sets += [f"{k}=%s"]
                    args += [_choice(body[k], allowed, k.title())]
                    changes.append(f"{k} {r[k]} → {body[k]}")
            for k in ("department", "summary", "details", "complainant_contact"):
                if k in body and (body[k] or None) != r[k]:
                    sets += [f"{k}=%s"]
                    args += [(body[k] or "").strip() or None]
                    changes.append(k)
            if body.get("due_on"):
                d = _date(body["due_on"], "Due")
                if d != r["due_on"]:
                    sets += ["due_on=%s"]
                    args += [d]
                    changes.append(f"due {d:%d %b}")
            if not changes:
                raise QAError("Nothing changed")
            ev = "Changed " + ", ".join(changes)
        if sets:
            ex(c, f"UPDATE royan_qa_complaints SET {', '.join(sets)}, updated_at=now() WHERE id=%s", (*args, cid))
        past = {"assign": "assigned", "investigate": "under investigation", "resolve": "resolved", "close": "closed",
                "reopen": "reopened", "note": "note added", "edit": "edited"}[action]
        _event(c, "complaint", cid, past, ev, user, who)
        if action in ("resolve", "reopen"):
            # the person who logged it hears it was resolved (the QA manager asked for alerts when issues are resolved)
            _notify(c, ["quality_assurance"] if action == "reopen" else [], f"Complaint {r['ref']} {past}",
                    (ev or "")[:200], LINKS["complaint"].format(id=cid), str(user.get("sub") or ""),
                    users=[r["created_by"]] if r["created_by"] else None)
    return complaint(cid)


def departments() -> List[str]:
    with tx() as c:
        return [r["name"] for r in q(c, "SELECT name FROM royan_departments WHERE is_active ORDER BY name")]
