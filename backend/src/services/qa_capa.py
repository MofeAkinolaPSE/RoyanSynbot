"""Corrective and preventive action (CAPA) tracker (8.4).

Life of a CAPA:
  open -> in_progress -> completed (the owner says it is done, and how) -> closed (QA judged it effective)
                                         \\-> back to in_progress (QA: not effective, with the reason)
  any open state -> cancelled (QA, with the reason)

Alerts and escalation (sweep(), run every 15 minutes by one worker; each step is claimed with a conditional update,
so it fires once however many workers or sweeps there are):
- REMIND_DAYS before the deadline the owner is reminded.
- The day after the deadline the owner and QA are told it is overdue.
- ESCALATE_AFTER days past the deadline (high priority: the first day) it is escalated to management.
- Complaints and inspection findings past their due date get the same one-off overdue alert (to QA, and to whoever
  is following them up).
Anyone with CAPA_MANAGE can also escalate by hand, with a reason. Every step is written to royan_qa_events.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.qa_dashboard import QAError, _event, _name, _notify, today

log = logging.getLogger(__name__)

CAPA_MANAGE = {"admin", "quality_assurance", "management"}
CAPA_RAISE = CAPA_MANAGE | {"ops"}
CAPA_VIEW = CAPA_RAISE | {"nurse", "doctor", "pharmacist", "hr", "finance", "lab", "store"}
REMIND_DAYS = 2
ESCALATE_AFTER = 3
DUE_DAYS = {"high": 7, "medium": 14, "low": 30}
SOURCES = {"incident": "Incident", "complaint": "Complaint", "finding": "Inspection finding", "inspection": "Inspection",
           "repair": "Repair", "audit": "Facility audit", "observation": "Staff observation", "infection": "Infection event",
           "feedback": "Patient feedback", "other": "Other"}
STATUS = {"open": "Open", "in_progress": "In progress", "completed": "Done - to check", "closed": "Closed", "cancelled": "Cancelled"}
OPEN = ("open", "in_progress")
LINK = "/quality/capa?capa={id}"


def _roles(user) -> set:
    return set(user.get("roles") or [])


def _is_owner(user, c) -> bool:
    return bool(c.get("owner_user_id")) and str(c["owner_user_id"]) == str(user.get("sub") or "")


def _shape(c: Dict[str, Any], t: dt.date) -> Dict[str, Any]:
    open_ = c["status"] in OPEN
    return {**c, "owner_user_id": str(c["owner_user_id"]) if c.get("owner_user_id") else None,
            "status_label": STATUS[c["status"]], "source_type_label": SOURCES.get(c.get("source_type") or "", ""),
            "open": open_, "overdue": bool(open_ and c["due_on"] < t), "days_overdue": (t - c["due_on"]).days if open_ and c["due_on"] < t else 0,
            "escalated": bool(c.get("escalated_at")) and open_}


# ---------------------------------------------------------------------------
# What caused it
# ---------------------------------------------------------------------------

def source(source_type: str, source_id: str, item: Optional[str] = None) -> Dict[str, Any]:
    """Prefill a new CAPA from the record that caused it: a label, the department and a description of the problem."""
    if source_type not in SOURCES or source_type == "other":
        raise QAError("Unknown source")
    sql = {
        "incident": """SELECT 'Incident ' || to_char(COALESCE(incident_date, created_at::date), 'DD Mon YYYY') || ': ' || replace(category, '_', ' ') AS label,
                              ward AS department, description AS problem, severity AS sev FROM royan_incident_reports WHERE id::text=%s""",
        "complaint": """SELECT ref || ': ' || summary AS label, department, COALESCE(details, summary) AS problem, severity AS sev
                        FROM royan_qa_complaints WHERE id::text=%s""",
        "finding": """SELECT f.area || ': ' || f.item_text AS label, COALESCE(f.department, f.area) AS department,
                             f.item_text || ' - ' || COALESCE(f.comment, '') || ' (' || i.checklist_name || ', ' || to_char(i.inspected_on, 'DD Mon YYYY') || ')' AS problem,
                             f.severity AS sev
                      FROM royan_qa_findings f JOIN royan_qa_inspections i ON i.id=f.inspection_id WHERE f.id::text=%s""",
        "inspection": """SELECT COALESCE(ref, 'Inspection') || ': ' || checklist_name || ', ' || area AS label, COALESCE(department, area) AS department,
                                'Inspection scored ' || COALESCE(score::text, '-') || '%%, ' || COALESCE(failed, 0) || ' item(s) failed' AS problem,
                                CASE WHEN critical_failed > 0 THEN 'high' ELSE 'medium' END AS sev
                         FROM royan_qa_inspections WHERE id::text=%s""",
        "repair": """SELECT equipment_name || COALESCE(' (' || location || ')', '') AS label, location AS department,
                            COALESCE(description, equipment_name) AS problem, CASE WHEN maintenance_type='emergency' THEN 'high' ELSE 'medium' END AS sev
                     FROM royan_equipment_maintenance WHERE id::text=%s""",
        "audit": """SELECT audit_title AS label, department, COALESCE(findings, audit_title) AS problem, risk_level AS sev
                    FROM royan_facility_audits WHERE id::text=%s""",
        "observation": """SELECT 'Observation ' || to_char(o.observed_on, 'DD Mon YYYY') || ': ' || COALESCE(s.full_name, o.staff_name, o.department, '') AS label,
                                 o.department, replace(o.category, '_', ' ') || ': ' || COALESCE(o.details, '') AS problem, 'medium' AS sev
                          FROM royan_qa_staff_observations o LEFT JOIN royan_staff s ON s.id=o.staff_id WHERE o.id::text=%s""",
        "infection": """SELECT 'Infection ' || to_char(COALESCE(onset_date, created_at::date), 'DD Mon YYYY') || ': ' || event_type AS label, ward AS department,
                               'Infection event: ' || event_type || COALESCE(' - ' || pathogen, '') || COALESCE('. ' || notes, '') AS problem,
                               CASE WHEN healthcare_associated THEN 'high' ELSE 'medium' END AS sev FROM royan_infection_control WHERE id::text=%s""",
        "feedback": """SELECT 'Feedback: ' || f.title || ', rated ' || COALESCE(r.rating::text, '-') AS label, NULL AS department,
                              'Patient feedback: ' || COALESCE(NULLIF(r.comment, ''), 'low rating') AS problem, 'medium' AS sev
                       FROM royan_feedback_responses r JOIN royan_feedback_forms f ON f.id=r.form_id WHERE r.id::text=%s""",
    }[source_type]
    with tx() as c:
        r = q1(c, sql, (str(source_id),))
        if not r:
            raise QAError(f"{SOURCES[source_type]} not found")
        existing = q(c, "SELECT id, ref, status, source_item FROM royan_qa_capas WHERE source_type=%s AND source_id=%s ORDER BY id",
                     (source_type, str(source_id)))
    sev = r["sev"] if r["sev"] in ("low", "medium", "high") else ("high" if r["sev"] in ("major", "sentinel", "critical") else "medium")
    label, problem = r["label"] or "", r["problem"] or ""
    if source_type == "audit" and item:
        from src.services import qa_audits
        one = qa_audits.criterion(str(source_id), item)
        if not one:
            raise QAError("Audit criterion not found")
        sev = "high" if one["grade"] == "major" else "medium"
        label = f"{label}: {one['criterion']['text']}"
        problem = (f"{qa_audits.GRADES.get(one['grade'] or '', 'Finding')}: {one['criterion']['text']}"
                   + (f" - {one['evidence']}" if one.get("evidence") else ""))
        existing = [e for e in existing if e.get("source_item") == item]
    return {"source_type": source_type, "source_id": str(source_id), "source_item": item or None, "source_label": label[:300],
            "department": r["department"], "problem": problem[:2000], "priority": sev,
            "due_on": today() + dt.timedelta(days=DUE_DAYS[sev]), "existing": existing}


def owners(term: str) -> List[Dict[str, Any]]:
    """People who can own a CAPA: staff with a login, so they are told and can update it."""
    if len(term.strip()) < 2:
        return []
    with tx() as c:
        return q(c, """SELECT u.id::text AS user_id, COALESCE(s.full_name, u.email) AS name, s.department, s.designation
                       FROM royan_users u LEFT JOIN royan_staff s ON s.user_id = u.id
                       WHERE u.is_active AND (s.full_name ILIKE %s OR u.email ILIKE %s)
                       ORDER BY 2 LIMIT 12""", (f"%{term.strip()}%", f"%{term.strip()}%"))


# ---------------------------------------------------------------------------
# Register
# ---------------------------------------------------------------------------

_COLS = "c.*, (SELECT COUNT(*) FROM royan_qa_capa_tasks t WHERE t.capa_id=c.id) AS tasks, " \
        "(SELECT COUNT(*) FROM royan_qa_capa_tasks t WHERE t.capa_id=c.id AND t.done_at IS NOT NULL) AS tasks_done"


def capas(user, status: Optional[str] = "open", mine: bool = False, search: str = "", source_type: Optional[str] = None,
          source_id: Optional[str] = None) -> Dict[str, Any]:
    t = today()
    where, args = ["TRUE"], []
    if status == "open":
        where.append("c.status IN ('open','in_progress','completed')")
    elif status == "overdue":
        where.append("c.status IN ('open','in_progress') AND c.due_on < %s")
        args.append(t)
    elif status == "escalated":
        where.append("c.status IN ('open','in_progress') AND c.escalated_at IS NOT NULL")
    elif status in STATUS:
        where.append("c.status=%s")
        args.append(status)
    if mine or not CAPA_RAISE & _roles(user):
        # staff outside QA see the CAPAs they own
        where.append("c.owner_user_id::text=%s")
        args.append(str(user.get("sub") or ""))
    if source_type:
        where.append("c.source_type=%s AND c.source_id=%s")
        args += [source_type, str(source_id or "")]
    if search.strip():
        where.append("(c.ref ILIKE %s OR c.title ILIKE %s OR c.problem ILIKE %s OR c.owner_name ILIKE %s OR c.department ILIKE %s)")
        args += [f"%{search.strip()}%"] * 5
    with tx() as c:
        rows = q(c, f"""SELECT {_COLS} FROM royan_qa_capas c WHERE {' AND '.join(where)}
                        ORDER BY (c.status IN ('open','in_progress')) DESC, c.escalated_at IS NULL, c.due_on, c.id DESC LIMIT 500""", args)
        s = q1(c, """SELECT COUNT(*) FILTER (WHERE status IN ('open','in_progress')) AS open,
                            COUNT(*) FILTER (WHERE status IN ('open','in_progress') AND due_on < %(t)s) AS overdue,
                            COUNT(*) FILTER (WHERE status IN ('open','in_progress') AND escalated_at IS NOT NULL) AS escalated,
                            COUNT(*) FILTER (WHERE status='completed') AS to_check,
                            COUNT(*) FILTER (WHERE status='closed' AND closed_at >= %(t)s - 90) AS closed_90,
                            COUNT(*) FILTER (WHERE status='closed' AND closed_at >= %(t)s - 90 AND effective) AS effective_90,
                            COUNT(*) FILTER (WHERE status='closed' AND closed_at >= %(t)s - 90 AND completed_at::date <= due_on) AS on_time_90
                     FROM royan_qa_capas""" + ("" if CAPA_RAISE & _roles(user) else " WHERE owner_user_id::text=%(me)s"),
               {"t": t, "me": str(user.get("sub") or "")})
    return {"rows": [_shape(r, t) for r in rows], "summary": s, "statuses": STATUS, "sources": SOURCES}


def get(user, cid: int) -> Dict[str, Any]:
    with tx() as c:
        r = q1(c, f"SELECT {_COLS} FROM royan_qa_capas c WHERE c.id=%s", (cid,))
        if not r:
            raise QAError("Corrective action not found")
        if not (CAPA_RAISE & _roles(user) or _is_owner(user, r)):
            raise QAError("Only the owner and quality assurance can see this corrective action")
        tasks = q(c, "SELECT * FROM royan_qa_capa_tasks WHERE capa_id=%s ORDER BY id", (cid,))
        events = q(c, "SELECT action, note, by_name, at FROM royan_qa_events WHERE subject_type='capa' AND subject_id=%s ORDER BY at", (str(cid),))
    t = today()
    out = _shape(r, t)
    roles = _roles(user)
    out.update({"tasks_list": [{**x, "overdue": bool(not x["done_at"] and x["due_on"] and x["due_on"] < t)} for x in tasks], "events": events,
                "can_manage": bool(CAPA_MANAGE & roles), "can_update": bool(CAPA_MANAGE & roles or _is_owner(user, r))})
    return out


def _date(v, name) -> dt.date:
    try:
        return v if isinstance(v, dt.date) else dt.date.fromisoformat(str(v)[:10])
    except (TypeError, ValueError):
        raise QAError(f"{name} must be a date")


def _owner(c, body) -> Dict[str, Any]:
    uid = body.get("owner_user_id")
    if uid:
        r = q1(c, """SELECT u.id::text AS id, COALESCE(s.full_name, u.email) AS name FROM royan_users u
                     LEFT JOIN royan_staff s ON s.user_id=u.id WHERE u.id::text=%s AND u.is_active""", (str(uid),))
        if not r:
            raise QAError("Owner not found")
        return {"owner_user_id": r["id"], "owner_name": r["name"]}
    name = (body.get("owner_name") or "").strip()
    if not name:
        raise QAError("Choose who owns this action")
    return {"owner_user_id": None, "owner_name": name}


def create(user, body: Dict[str, Any]) -> Dict[str, Any]:
    title = (body.get("title") or "").strip()
    problem = (body.get("problem") or "").strip()
    if len(title) < 5:
        raise QAError("Give the action a short title")
    if len(problem) < 5:
        raise QAError("Describe the problem being corrected or prevented")
    kind = body.get("kind") or "corrective"
    if kind not in ("corrective", "preventive"):
        raise QAError("Kind must be corrective or preventive")
    prio = body.get("priority") or "medium"
    if prio not in DUE_DAYS:
        raise QAError("Priority must be low, medium or high")
    st = body.get("source_type") or None
    if st and st not in SOURCES:
        raise QAError("Unknown source")
    due = _date(body.get("due_on"), "Deadline") if body.get("due_on") else today() + dt.timedelta(days=DUE_DAYS[prio])
    if due < today():
        raise QAError("The deadline is in the past")
    with tx() as c:
        own = _owner(c, body)
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_qa_capas (kind, title, problem, root_cause, action_plan, source_type, source_id, source_item, source_label,
                                                 department, priority, owner_user_id, owner_name, due_on, created_by, created_by_name)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
               (kind, title[:200], problem, (body.get("root_cause") or "").strip() or None, (body.get("action_plan") or "").strip() or None,
                st, str(body["source_id"]) if st and body.get("source_id") else None,
                (str(body["source_item"])[:80] if st and body.get("source_item") else None), (body.get("source_label") or "")[:300] or None,
                (body.get("department") or "").strip() or None, prio, own["owner_user_id"], own["owner_name"], due,
                str(user.get("sub") or ""), who))
        ref = f"CAPA-{today():%Y}-{r['id']:04d}"
        ex(c, "UPDATE royan_qa_capas SET ref=%s WHERE id=%s", (ref, r["id"]))
        for tk in body.get("tasks") or []:
            if (tk.get("text") or "").strip():
                ex(c, "INSERT INTO royan_qa_capa_tasks (capa_id, text, owner_name, due_on) VALUES (%s,%s,%s,%s)",
                   (r["id"], tk["text"].strip()[:300], (tk.get("owner_name") or "").strip() or None,
                    _date(tk["due_on"], "Step date") if tk.get("due_on") else None))
        _event(c, "capa", r["id"], "raised", f"{kind.capitalize()} · {prio} priority · owner {own['owner_name']} · due {due:%d %b %Y}"
               + (f" · from {SOURCES[st].lower()}" if st else ""), user, who)
        if own["owner_user_id"]:
            _notify(c, [], f"{'High priority: ' if prio == 'high' else ''}Corrective action for you: {ref}", f"{title} - due {due:%d %b %Y}",
                    LINK.format(id=r["id"]), str(user.get("sub") or ""), users=[own["owner_user_id"]])
    return {"id": r["id"], "ref": ref}


ACTIONS = {"edit", "start", "complete", "close", "not_effective", "escalate", "cancel", "reassign", "note", "add_task", "toggle_task"}


def update(user, cid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    action = body.get("action")
    if action not in ACTIONS:
        raise QAError("Unknown action")
    note = (body.get("note") or "").strip()
    roles = _roles(user)
    manage = bool(CAPA_MANAGE & roles)
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_capas WHERE id=%s FOR UPDATE", (cid,))
        if not r:
            raise QAError("Corrective action not found")
        owner = _is_owner(user, r)
        if not (manage or owner):
            raise QAError("Only the owner and quality assurance can update this action")
        if action in ("close", "not_effective", "escalate", "cancel", "reassign") and not manage:
            raise QAError("Quality assurance or management does this")
        who = _name(c, user)
        me = str(user.get("sub") or "")
        ev, past = note or None, None
        open_ = r["status"] in OPEN
        if action == "edit":
            sets, args, changed = [], [], []
            for k in ("title", "problem", "root_cause", "action_plan", "department"):
                if k in body and (body[k] or None) != r[k]:
                    if k in ("title", "problem") and len((body[k] or "").strip()) < 5:
                        raise QAError(f"{k.replace('_', ' ').capitalize()} is too short")
                    sets.append(f"{k}=%s")
                    args.append((body[k] or "").strip() or None)
                    changed.append(k.replace("_", " "))
            if "priority" in body and body["priority"] != r["priority"]:
                if body["priority"] not in DUE_DAYS:
                    raise QAError("Priority must be low, medium or high")
                sets.append("priority=%s")
                args.append(body["priority"])
                changed.append(f"priority {r['priority']} → {body['priority']}")
            if not changed:
                raise QAError("Nothing changed")
            ex(c, f"UPDATE royan_qa_capas SET {', '.join(sets)}, updated_at=now() WHERE id=%s", (*args, cid))
            past, ev = "edited", "Changed " + ", ".join(changed)
        elif action == "start":
            if r["status"] != "open":
                raise QAError("Only an open action can be started")
            ex(c, "UPDATE royan_qa_capas SET status='in_progress', updated_at=now() WHERE id=%s", (cid,))
            past = "started"
        elif action == "complete":
            if not open_:
                raise QAError("This action is not open")
            if len(note) < 5:
                raise QAError("Say what was done")
            left = q1(c, "SELECT COUNT(*) AS n FROM royan_qa_capa_tasks WHERE capa_id=%s AND done_at IS NULL", (cid,))["n"]
            if left:
                raise QAError(f"{left} step(s) not done yet - tick them off or remove them first")
            ex(c, """UPDATE royan_qa_capas SET status='completed', completed_at=now(), completed_by=%s, completion_note=%s, updated_at=now()
                     WHERE id=%s""", (who, note, cid))
            past = "marked done"
            _notify(c, ["quality_assurance"], f"Corrective action done - please check: {r['ref']}", f"{r['title']}: {note[:180]}",
                    LINK.format(id=cid), me)
        elif action == "close":
            if r["status"] != "completed":
                raise QAError("Only an action marked done can be closed")
            ex(c, """UPDATE royan_qa_capas SET status='closed', closed_at=now(), closed_by=%s, effective=true, effectiveness_note=%s,
                     updated_at=now() WHERE id=%s""", (who, note or None, cid))
            past = "checked effective and closed"
            _notify(c, [], f"Corrective action closed: {r['ref']}", r["title"], LINK.format(id=cid), me,
                    users=[str(r["owner_user_id"])] if r["owner_user_id"] else None)
        elif action == "not_effective":
            if r["status"] != "completed":
                raise QAError("Only an action marked done can be sent back")
            if len(note) < 5:
                raise QAError("Say why it did not work and what more is needed")
            due = _date(body["due_on"], "New deadline") if body.get("due_on") else max(r["due_on"], today() + dt.timedelta(days=7))
            ex(c, """UPDATE royan_qa_capas SET status='in_progress', effective=false, effectiveness_note=%s, completed_at=NULL, due_on=%s,
                     reminder_sent_at=NULL, overdue_notified_at=NULL, updated_at=now() WHERE id=%s""", (note, due, cid))
            past, ev = "sent back - not effective", f"{note} (new deadline {due:%d %b %Y})"
            _notify(c, [], f"Corrective action sent back: {r['ref']}", note[:200], LINK.format(id=cid), me,
                    users=[str(r["owner_user_id"])] if r["owner_user_id"] else None)
        elif action == "escalate":
            if not open_:
                raise QAError("Only an open action can be escalated")
            if len(note) < 5:
                raise QAError("Say why it is being escalated")
            ex(c, "UPDATE royan_qa_capas SET escalated_at=now(), escalated_by=%s, escalation_reason=%s, updated_at=now() WHERE id=%s",
               (who, note, cid))
            past = "escalated to management"
            _notify(c, ["management"], f"Escalated: {r['ref']} - {r['title'][:80]}", f"{note[:160]} · owner {r['owner_name']}, due {r['due_on']:%d %b}",
                    LINK.format(id=cid), me)
        elif action == "cancel":
            if r["status"] in ("closed", "cancelled"):
                raise QAError("This action is already finished")
            if len(note) < 5:
                raise QAError("Say why it is being cancelled")
            ex(c, "UPDATE royan_qa_capas SET status='cancelled', cancelled_reason=%s, updated_at=now() WHERE id=%s", (note, cid))
            past = "cancelled"
        elif action == "reassign":
            own = _owner(c, body) if (body.get("owner_user_id") or body.get("owner_name")) else \
                {"owner_user_id": r["owner_user_id"], "owner_name": r["owner_name"]}
            due = _date(body["due_on"], "Deadline") if body.get("due_on") else r["due_on"]
            ex(c, """UPDATE royan_qa_capas SET owner_user_id=%s, owner_name=%s, due_on=%s, reminder_sent_at=NULL, overdue_notified_at=NULL,
                     updated_at=now() WHERE id=%s""", (own["owner_user_id"], own["owner_name"], due, cid))
            past = "reassigned"
            ev = f"Owner {own['owner_name']}, due {due:%d %b %Y}" + (f". {note}" if note else "")
            if own["owner_user_id"] and str(own["owner_user_id"]) != str(r["owner_user_id"] or ""):
                _notify(c, [], f"Corrective action for you: {r['ref']}", f"{r['title']} - due {due:%d %b %Y}", LINK.format(id=cid), me,
                        users=[str(own["owner_user_id"])])
        elif action == "note":
            if not note:
                raise QAError("Write the note")
            past = "note added"
        elif action == "add_task":
            text = (body.get("text") or "").strip()
            if not text:
                raise QAError("Describe the step")
            if not open_:
                raise QAError("This action is not open")
            ex(c, "INSERT INTO royan_qa_capa_tasks (capa_id, text, owner_name, due_on) VALUES (%s,%s,%s,%s)",
               (cid, text[:300], (body.get("owner_name") or "").strip() or None, _date(body["due_on"], "Step date") if body.get("due_on") else None))
            past, ev = "step added", text
        elif action == "toggle_task":
            tk = q1(c, "SELECT * FROM royan_qa_capa_tasks WHERE id=%s AND capa_id=%s", (body.get("task_id"), cid))
            if not tk:
                raise QAError("Step not found")
            if not open_:
                raise QAError("This action is not open")
            if tk["done_at"]:
                ex(c, "UPDATE royan_qa_capa_tasks SET done_at=NULL, done_by=NULL WHERE id=%s", (tk["id"],))
                past = "step reopened"
            else:
                ex(c, "UPDATE royan_qa_capa_tasks SET done_at=now(), done_by=%s WHERE id=%s", (who, tk["id"]))
                past = "step done"
            ev = tk["text"]
            if r["status"] == "open":
                ex(c, "UPDATE royan_qa_capas SET status='in_progress', updated_at=now() WHERE id=%s", (cid,))
        _event(c, "capa", cid, past, ev, user, who)
    return get(user, cid)


# ---------------------------------------------------------------------------
# Reminders, overdue alerts and escalation
# ---------------------------------------------------------------------------

def sweep() -> Dict[str, int]:
    """Run by one worker every 15 minutes. Each step claims its rows with a conditional update, so nothing fires twice."""
    t = today()
    fired = {"reminders": 0, "overdue": 0, "escalated": 0, "complaints": 0, "findings": 0}
    system = {"sub": "", "roles": []}
    with tx() as c:
        for r in q(c, """UPDATE royan_qa_capas SET reminder_sent_at=now() WHERE status IN ('open','in_progress') AND reminder_sent_at IS NULL
                         AND due_on BETWEEN %s AND %s AND owner_user_id IS NOT NULL RETURNING id, ref, title, due_on, owner_user_id""",
                   (t, t + dt.timedelta(days=REMIND_DAYS))):
            _notify(c, [], f"Due {r['due_on']:%d %b}: {r['ref']}", r["title"], LINK.format(id=r["id"]), None, users=[str(r["owner_user_id"])])
            fired["reminders"] += 1
        for r in q(c, """UPDATE royan_qa_capas SET overdue_notified_at=now() WHERE status IN ('open','in_progress') AND overdue_notified_at IS NULL
                         AND due_on < %s RETURNING id, ref, title, due_on, owner_user_id, owner_name""", (t,)):
            _notify(c, ["quality_assurance"], f"Overdue: {r['ref']} ({r['owner_name']})", f"{r['title']} - was due {r['due_on']:%d %b}",
                    LINK.format(id=r["id"]), None, users=[str(r["owner_user_id"])] if r["owner_user_id"] else None)
            _event(c, "capa", r["id"], "overdue", f"Was due {r['due_on']:%d %b %Y}; owner and QA told", system, "System")
            fired["overdue"] += 1
        for r in q(c, """UPDATE royan_qa_capas SET escalated_at=now(), escalated_by='System',
                                escalation_reason='Not done ' || (%(t)s - due_on) || ' day(s) after the deadline'
                         WHERE status IN ('open','in_progress') AND escalated_at IS NULL
                           AND ((priority='high' AND due_on < %(t)s) OR due_on <= %(t)s - %(after)s)
                         RETURNING id, ref, title, due_on, owner_name, escalation_reason""", {"t": t, "after": ESCALATE_AFTER}):
            _notify(c, ["management", "quality_assurance"], f"Escalated: {r['ref']} - {r['title'][:80]}",
                    f"{r['escalation_reason']} · owner {r['owner_name']}", LINK.format(id=r["id"]), None)
            _event(c, "capa", r["id"], "escalated to management", r["escalation_reason"], system, "System")
            fired["escalated"] += 1
        for r in q(c, """UPDATE royan_qa_complaints SET overdue_notified_at=now() WHERE status IN ('open','investigating')
                         AND overdue_notified_at IS NULL AND due_on < %s RETURNING id, ref, summary, due_on, created_by""", (t,)):
            _notify(c, ["quality_assurance"], f"Overdue complaint {r['ref']}", f"{r['summary'][:160]} - was due {r['due_on']:%d %b}",
                    f"/quality/dashboard?complaint={r['id']}", None)
            _event(c, "complaint", r["id"], "overdue", f"Was due {r['due_on']:%d %b %Y}; QA told", system, "System")
            fired["complaints"] += 1
        for r in q(c, """UPDATE royan_qa_findings f SET overdue_notified_at=now() FROM royan_qa_inspections i
                         WHERE i.id=f.inspection_id AND f.status='open' AND f.overdue_notified_at IS NULL AND f.due_on < %s
                         RETURNING f.id, f.item_text, f.area, f.due_on, i.inspector_id""", (t,)):
            _notify(c, ["quality_assurance"], f"Overdue finding: {r['item_text'][:80]} ({r['area']})", f"Was due {r['due_on']:%d %b}",
                    f"/quality/inspections?tab=findings&finding={r['id']}", None, users=[str(r["inspector_id"])] if r["inspector_id"] else None)
            fired["findings"] += 1
    if any(fired.values()):
        log.info("QA sweep: %s", fired)
    return fired


def my_open(user) -> List[Dict[str, Any]]:
    """For the owner's workspace."""
    t = today()
    with tx() as c:
        rows = q(c, "SELECT * FROM royan_qa_capas WHERE owner_user_id::text=%s AND status IN ('open','in_progress') ORDER BY due_on",
                 (str(user.get("sub") or ""),))
    return [_shape(r, t) for r in rows]
