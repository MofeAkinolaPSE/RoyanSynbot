"""The ten QA reports (8.6; q&S requirement.txt s3), in the report library (report_subjects).

Each is gathered from the QA records for a chosen day, week or month - inspections and findings (8.2), incidents,
maintenance, complaints, infection prevention and staff compliance (8.3, via qa_monitoring), corrective actions (8.4),
audits, training and policies (8.5) - into a dossier of facts and tables. The report library then writes it up (or
the figures alone are downloaded) and keeps it, exactly like its other reports.

  qa_daily       Daily Quality Assurance Inspection Report        a day
  qa_weekly      Weekly Departmental Inspection Report            a week (Monday to Sunday)
  qa_monthly     Monthly Quality Assurance Report                 a month
  qa_maintenance Maintenance and Facility Defect Report           a month
  qa_complaints  Patient Complaint and Feedback Report            a month
  qa_incidents   Incident and Adverse Event Report                a month
  qa_ipc         Infection Prevention and Control Report          a month
  qa_staff       Staff Compliance Report                          a month
  qa_capa        Corrective and Preventive Action (CAPA) Report   a month
  qa_management  Monthly Quality Performance Report for Management a month

Patients are never named; complaints and feedback are reported by category, department and text only.
"""
from __future__ import annotations

import datetime as dt
import math
import re
from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import q, q1, tx
from src.services import qa_monitoring as mon
from src.services.qa_dashboard import CATEGORIES as COMPLAINT_CATEGORIES, INCIDENT_LABEL, today

QA_ROLES = {"quality_assurance", "management", "admin", "ops"}

TYPES: List[Dict[str, Any]] = [
    {"type": "qa_daily", "name": "Daily QA inspection report", "kinds": ["qa_day"],
     "about": "One day: inspections done and their scores, items that failed, findings raised and fixed, rounds missed, and the day's incidents, complaints and faults."},
    {"type": "qa_weekly", "name": "Weekly departmental inspection report", "kinds": ["qa_week"],
     "about": "One week, department by department: inspections, scores against the week before, what failed most, findings and rounds done against rounds due."},
    {"type": "qa_monthly", "name": "Monthly quality assurance report", "kinds": ["qa_month"],
     "about": "A month of quality work: inspections, incidents, complaints, maintenance, infection prevention, staff compliance, corrective actions, audits and training."},
    {"type": "qa_maintenance", "name": "Maintenance and facility defect report", "kinds": ["qa_month"],
     "about": "A month of faults and repairs: reported, fixed, days to fix, overdue, repeat faults, servicing on time, and defects found on inspection."},
    {"type": "qa_complaints", "name": "Patient complaint and feedback report", "kinds": ["qa_month"],
     "about": "A month of complaints and patient feedback: by category, department and channel, time to resolve, ratings and low-rated comments. No patient names."},
    {"type": "qa_incidents", "name": "Incident and adverse event report", "kinds": ["qa_month"],
     "about": "A month of incidents: by category, severity and ward, medication errors, investigation and closure, serious incidents still open."},
    {"type": "qa_ipc", "name": "Infection prevention and control report", "kinds": ["qa_month"],
     "about": "A month of infection prevention: infection events and hospital-acquired infections, organisms, hand hygiene, IPC spot checks, audits and training."},
    {"type": "qa_staff", "name": "Staff compliance report", "kinds": ["qa_month"],
     "about": "A month of staff compliance: punctuality from the rota and clock-ins, dress code, ID cards, conduct, hand hygiene, repeat concerns, training and policy reading."},
    {"type": "qa_capa", "name": "Corrective and preventive action (CAPA) report", "kinds": ["qa_month"],
     "about": "Corrective actions raised and closed in a month, whether they worked and were on time, and every action still open, overdue or escalated."},
    {"type": "qa_management", "name": "Monthly quality performance report for management", "kinds": ["qa_month"],
     "about": "Quality indicators for a month against the month before and the targets, departments in red, escalated actions and the decisions needed."},
]
for t in TYPES:
    t["group"] = "Quality assurance"
KIND_LABEL = {"qa_day": "a day", "qa_week": "a week", "qa_month": "a month"}


def _pct(v) -> Optional[str]:
    return None if v is None else f"{v}%"


def _rate(good, total) -> Optional[float]:
    return round(100 * good / total, 1) if total else None


def _rs():
    from src.services import report_subjects as rs
    return rs


# ---------------------------------------------------------------------------
# Periods
# ---------------------------------------------------------------------------

def _day(id_: str) -> dt.date:
    try:
        return dt.date.fromisoformat(id_)
    except (TypeError, ValueError):
        raise ValueError("Choose a day (YYYY-MM-DD)")


def _week(id_: str) -> Tuple[dt.date, dt.date]:
    a = _day(id_)
    a -= dt.timedelta(days=a.weekday())
    return a, a + dt.timedelta(days=6)


def _month(id_: str) -> Tuple[dt.date, dt.date]:
    return _rs()._month(id_)


def list_days(search: str):
    t = today()
    out = []
    with tx() as c:
        done = {r["d"]: r["n"] for r in q(c, """SELECT inspected_on AS d, COUNT(*) AS n FROM royan_qa_inspections
                                                WHERE status='submitted' AND inspected_on >= %s GROUP BY 1""", (t - dt.timedelta(days=45),))}
    for i in range(45):
        d = t - dt.timedelta(days=i)
        title = d.strftime("%A %d %B %Y")
        if search and search.lower() not in title.lower() and search not in d.isoformat():
            continue
        out.append({"id": d.isoformat(), "title": title, "subtitle": f"{done.get(d, 0)} inspection(s)", "date": d,
                    "status": "today" if i == 0 else ""})
    return out


def list_weeks(search: str):
    t = today()
    mon_ = t - dt.timedelta(days=t.weekday())
    out = []
    for i in range(26):
        a = mon_ - dt.timedelta(weeks=i)
        b = a + dt.timedelta(days=6)
        title = f"Week of {a:%d %b} to {b:%d %b %Y}"
        if search and search.lower() not in title.lower():
            continue
        out.append({"id": a.isoformat(), "title": title, "subtitle": "this week, so far" if i == 0 else "", "date": a,
                    "status": "in progress" if i == 0 else ""})
    return out


def list_months(search: str):
    t = today()
    m = t.replace(day=1)
    out = []
    for i in range(24):
        title = m.strftime("%B %Y")
        if not search or search.lower() in title.lower() or search in f"{m:%Y-%m}":
            out.append({"id": f"{m:%Y-%m}", "title": title, "subtitle": "this month, so far" if i == 0 else "", "date": m,
                        "status": "in progress" if i == 0 else ""})
        m = (m - dt.timedelta(days=1)).replace(day=1)
    return out


LISTERS = {"qa_day": list_days, "qa_week": list_weeks, "qa_month": list_months}


def _partial(a: dt.date, b: dt.date) -> List[str]:
    t = today()
    if b > t:
        return [f"The period is not over: figures run to {t:%d %b %Y}"]
    return []


# ---------------------------------------------------------------------------
# Shared pieces
# ---------------------------------------------------------------------------

def _rounds(c, a: dt.date, b: dt.date) -> List[Dict[str, Any]]:
    """Each active round: how many inspections it called for in the period, and how many were submitted."""
    end = min(b, today())
    out = []
    for r in q(c, """SELECT r.id, r.area, r.department, r.frequency, r.created_at::date AS since, k.name AS checklist
                     FROM royan_qa_rounds r JOIN royan_qa_checklists k ON k.id=r.checklist_id WHERE r.active ORDER BY r.area"""):
        start = max(a, r["since"])
        if start > end:
            continue
        days = (end - start).days + 1
        due = days if r["frequency"] == "daily" else math.ceil(days / 7) if r["frequency"] == "weekly" else max(1, round(days / 30))
        done = q1(c, """SELECT COUNT(DISTINCT inspected_on) AS n FROM royan_qa_inspections
                        WHERE round_id=%s AND status='submitted' AND inspected_on BETWEEN %s AND %s""", (r["id"], start, end))["n"]
        out.append({**r, "due": due, "done": min(done, due)})
    return out


def _inspections(c, a, b):
    return q(c, """SELECT id, ref, checklist_name, area, COALESCE(department, area) AS department, inspected_on, score, passed, failed,
                          critical_failed, inspector_name, results
                   FROM royan_qa_inspections WHERE status='submitted' AND inspected_on BETWEEN %s AND %s
                   ORDER BY inspected_on, area""", (a, b))


def _findings_summary(c, a, b) -> Dict[str, Any]:
    t = today()
    r = q1(c, """SELECT COUNT(*) FILTER (WHERE created_at::date BETWEEN %(a)s AND %(b)s) AS raised,
                        COUNT(*) FILTER (WHERE created_at::date BETWEEN %(a)s AND %(b)s AND severity='high') AS raised_high,
                        COUNT(*) FILTER (WHERE fixed_at::date BETWEEN %(a)s AND %(b)s) AS fixed,
                        COUNT(*) FILTER (WHERE fixed_at::date BETWEEN %(a)s AND %(b)s AND fixed_at::date <= due_on) AS fixed_on_time,
                        COUNT(*) FILTER (WHERE verified_at::date BETWEEN %(a)s AND %(b)s) AS verified,
                        COUNT(*) FILTER (WHERE status='open') AS open_now,
                        COUNT(*) FILTER (WHERE status='open' AND due_on < %(t)s) AS overdue_now
                 FROM royan_qa_findings""", {"a": a, "b": b, "t": t})
    r["fixed_on_time_pct"] = _rate(r["fixed_on_time"], r["fixed"])
    return r


def _capa_summary(c, a, b) -> Dict[str, Any]:
    t = today()
    r = q1(c, """SELECT COUNT(*) FILTER (WHERE created_at::date BETWEEN %(a)s AND %(b)s) AS raised,
                        COUNT(*) FILTER (WHERE closed_at::date BETWEEN %(a)s AND %(b)s) AS closed,
                        COUNT(*) FILTER (WHERE closed_at::date BETWEEN %(a)s AND %(b)s AND effective) AS effective,
                        COUNT(*) FILTER (WHERE closed_at::date BETWEEN %(a)s AND %(b)s AND completed_at::date <= due_on) AS on_time,
                        COUNT(*) FILTER (WHERE completed_at::date BETWEEN %(a)s AND %(b)s) AS completed,
                        COUNT(*) FILTER (WHERE effective = false AND updated_at::date BETWEEN %(a)s AND %(b)s) AS sent_back,
                        COUNT(*) FILTER (WHERE status IN ('open','in_progress')) AS open_now,
                        COUNT(*) FILTER (WHERE status IN ('open','in_progress') AND due_on < %(t)s) AS overdue_now,
                        COUNT(*) FILTER (WHERE status IN ('open','in_progress') AND escalated_at IS NOT NULL) AS escalated_now,
                        COUNT(*) FILTER (WHERE status='completed') AS awaiting_check,
                        ROUND(AVG(EXTRACT(epoch FROM closed_at - created_at) / 86400) FILTER (WHERE closed_at::date BETWEEN %(a)s AND %(b)s), 1) AS avg_days
                 FROM royan_qa_capas""", {"a": a, "b": b, "t": t})
    r["effective_pct"] = _rate(r["effective"], r["closed"])
    r["on_time_pct"] = _rate(r["on_time"], r["closed"])
    return r


def _audit_summary(c, a, b) -> Dict[str, Any]:
    r = q1(c, """SELECT COUNT(*) FILTER (WHERE status='completed' AND completed_at::date BETWEEN %(a)s AND %(b)s) AS completed,
                        ROUND(AVG(score) FILTER (WHERE status='completed' AND completed_at::date BETWEEN %(a)s AND %(b)s), 1) AS avg_score,
                        COALESCE(SUM(major_nc) FILTER (WHERE status='completed' AND completed_at::date BETWEEN %(a)s AND %(b)s), 0) AS major,
                        COALESCE(SUM(minor_nc) FILTER (WHERE status='completed' AND completed_at::date BETWEEN %(a)s AND %(b)s), 0) AS minor,
                        COUNT(*) FILTER (WHERE scheduled_date BETWEEN %(a)s AND %(b)s) AS planned,
                        COUNT(*) FILTER (WHERE status <> 'completed' AND scheduled_date < %(t)s) AS overdue_now
                 FROM royan_facility_audits""", {"a": a, "b": b, "t": today()})
    r["avg_score"] = float(r["avg_score"]) if r["avg_score"] is not None else None
    return r


def _training_summary(c, a, b) -> Dict[str, Any]:
    from src.services import qa_training
    s = q1(c, """SELECT COUNT(DISTINCT s.id) AS sessions, COALESCE(SUM(s.hours), 0) AS hours,
                        COUNT(r.id) FILTER (WHERE r.status='attended') AS attended, COUNT(r.id) FILTER (WHERE r.status='absent') AS absent
                 FROM royan_qa_training_sessions s LEFT JOIN royan_qa_training_records r ON r.session_id=s.id
                 WHERE s.status='held' AND s.held_on BETWEEN %s AND %s""", (a, b))
    comp = qa_training.compliance()
    return {**s, "attendance_pct": _rate(s["attended"], (s["attended"] or 0) + (s["absent"] or 0)),
            "compliance_pct": comp["pct"], "required_topics": len(comp["topics"]), "by_topic": comp["by_topic"], "totals": comp["totals"]}


def _rag(v, green, amber, higher_is_better=True) -> str:
    if v is None:
        return "no data"
    if higher_is_better:
        return "green" if v >= green else "amber" if v >= amber else "red"
    return "green" if v <= green else "amber" if v <= amber else "red"


# ---------------------------------------------------------------------------
# 1. Daily QA inspection report
# ---------------------------------------------------------------------------

def daily(id_: str):
    rs = _rs()
    d = _day(id_)
    with tx() as c:
        ins = _inspections(c, d, d)
        fnd = q(c, """SELECT f.area, f.item_text, f.critical, f.comment, f.severity, f.due_on, f.status FROM royan_qa_findings f
                      JOIN royan_qa_inspections i ON i.id=f.inspection_id WHERE i.inspected_on=%s ORDER BY f.severity DESC, f.area""", (d,))
        fixed = q(c, """SELECT area, item_text, fix_note, fixed_by, status FROM royan_qa_findings WHERE fixed_at::date=%s OR verified_at::date=%s""",
                  (d, d))
        rounds = [r for r in _rounds(c, d, d) if r["frequency"] == "daily"]
        overdue = q1(c, "SELECT COUNT(*) AS n FROM royan_qa_findings WHERE status='open' AND due_on < %s", (today(),))["n"]
        inc = q(c, """SELECT category, severity, ward, status FROM royan_incident_reports WHERE COALESCE(incident_date, created_at::date)=%s""", (d,))
        cmp_ = q(c, "SELECT ref, category, department, severity, status FROM royan_qa_complaints WHERE received_on=%s", (d,))
        flt = q(c, """SELECT equipment_name, equipment_type, location, maintenance_type, status FROM royan_equipment_maintenance
                      WHERE maintenance_type IN ('corrective','emergency') AND created_at::date=%s""", (d,))
    failed_items = [[i["area"], it.get("section") or "", it.get("text"), "yes" if it.get("critical") else "", it.get("comment") or ""]
                    for i in ins for it in (i["results"] or []) if it.get("result") == "fail"]
    scores = [float(i["score"]) for i in ins if i["score"] is not None]
    missed = [r for r in rounds if r["done"] < r["due"]]
    gaps = _partial(d, d)
    if not ins:
        gaps.append("No inspections were submitted on this day")
    if not rounds:
        gaps.append("No daily inspection rounds are set up, so missed rounds cannot be counted")
    return rs._dossier("qa_day", id_, f"Daily QA inspection report - {d:%A %d %B %Y}", f"{d:%d %b %Y}",
                       [("Inspections submitted", len(ins)), ("Average score", _pct(round(sum(scores) / len(scores), 1)) if scores else None),
                        ("Lowest score", _pct(min(scores)) if scores else None), ("Items failed", len(failed_items)),
                        ("Safety-critical items failed", sum(1 for x in failed_items if x[3])),
                        ("Findings raised", len(fnd)), ("Findings fixed or checked this day", len(fixed)),
                        ("Daily rounds due", len(rounds)), ("Daily rounds not done", len(missed)),
                        ("Findings overdue (now)", overdue), ("Incidents reported", len(inc)), ("Complaints received", len(cmp_)),
                        ("Faults reported", len(flt))],
                       tables=[rs._table("Inspections", ["Reference", "Checklist", "Area", "Inspector", "Score", "Failed", "Critical failed"],
                                         [[i["ref"], i["checklist_name"], i["area"], i["inspector_name"], _pct(i["score"]), i["failed"],
                                           i["critical_failed"]] for i in ins]),
                               rs._table("Items that failed", ["Area", "Section", "Item", "Safety-critical", "Comment"], failed_items),
                               rs._table("Findings raised", ["Area", "Item", "Severity", "Fix by", "Status"],
                                         [[f["area"], f["item_text"], f["severity"], f["due_on"], f["status"]] for f in fnd]),
                               rs._table("Findings fixed or checked", ["Area", "Item", "What was done", "By", "Status"],
                                         [[f["area"], f["item_text"], f["fix_note"], f["fixed_by"], f["status"]] for f in fixed]),
                               rs._table("Daily rounds not done", ["Area", "Checklist", "Department"],
                                         [[r["area"], r["checklist"], r["department"]] for r in missed]),
                               rs._table("Incidents reported", ["Category", "Severity", "Ward", "Status"],
                                         [[INCIDENT_LABEL.get(i["category"], i["category"]), i["severity"], i["ward"], i["status"]] for i in inc]),
                               rs._table("Complaints received", ["Reference", "Category", "Department", "Severity", "Status"],
                                         [[x["ref"], COMPLAINT_CATEGORIES.get(x["category"], x["category"]), x["department"], x["severity"], x["status"]]
                                          for x in cmp_]),
                               rs._table("Faults reported", ["Equipment", "Kind", "Location", "Urgency", "Status"],
                                         [[x["equipment_name"], x["equipment_type"], x["location"], x["maintenance_type"], x["status"]] for x in flt])],
                       gaps=gaps, links=[("Inspections", "/quality/inspections"), ("QA dashboard", "/quality/dashboard")])


# ---------------------------------------------------------------------------
# 2. Weekly departmental inspection report
# ---------------------------------------------------------------------------

def weekly(id_: str):
    rs = _rs()
    a, b = _week(id_)
    pa, pb = a - dt.timedelta(days=7), a - dt.timedelta(days=1)
    with tx() as c:
        ins = _inspections(c, a, b)
        prev = {r["d"]: float(r["avg"]) for r in q(c, """SELECT COALESCE(department, area) AS d, AVG(score) AS avg FROM royan_qa_inspections
                                                         WHERE status='submitted' AND inspected_on BETWEEN %s AND %s AND score IS NOT NULL
                                                         GROUP BY 1""", (pa, pb))}
        fnd = q(c, """SELECT COALESCE(f.department, f.area) AS d, f.area, f.item_text, f.severity, f.due_on, f.status, f.fixed_at
                      FROM royan_qa_findings f JOIN royan_qa_inspections i ON i.id=f.inspection_id
                      WHERE i.inspected_on BETWEEN %s AND %s ORDER BY 1, f.area""", (a, b))
        open_by = {r["d"]: r for r in q(c, """SELECT COALESCE(department, area) AS d, COUNT(*) AS n, COUNT(*) FILTER (WHERE due_on < %s) AS overdue
                                              FROM royan_qa_findings WHERE status='open' GROUP BY 1""", (today(),))}
        rounds = _rounds(c, a, b)
        fs = _findings_summary(c, a, b)
    depts: Dict[str, Dict[str, Any]] = {}
    fails: Dict[Tuple[str, str], int] = {}
    for i in ins:
        x = depts.setdefault(i["department"], {"n": 0, "scores": [], "failed": 0, "critical": 0, "areas": set()})
        x["n"] += 1
        x["areas"].add(i["area"])
        if i["score"] is not None:
            x["scores"].append(float(i["score"]))
        x["failed"] += i["failed"] or 0
        x["critical"] += i["critical_failed"] or 0
        for it in i["results"] or []:
            if it.get("result") == "fail":
                k = (it.get("text") or "", i["checklist_name"])
                fails[k] = fails.get(k, 0) + 1
    rows = []
    for k, x in sorted(depts.items(), key=lambda kv: (sum(kv[1]["scores"]) / len(kv[1]["scores"])) if kv[1]["scores"] else 101):
        avg = round(sum(x["scores"]) / len(x["scores"]), 1) if x["scores"] else None
        p = prev.get(k)
        o = open_by.get(k) or {}
        rows.append([k, x["n"], _pct(avg), _pct(min(x["scores"])) if x["scores"] else None, _pct(round(p, 1)) if p is not None else "none",
                     (f"{avg - p:+.1f} points" if avg is not None and p is not None else ""), x["failed"], x["critical"],
                     sum(1 for f in fnd if f["d"] == k), o.get("n", 0), o.get("overdue", 0)])
    scores = [float(i["score"]) for i in ins if i["score"] is not None]
    due, done = sum(r["due"] for r in rounds), sum(r["done"] for r in rounds)
    gaps = _partial(a, b)
    if not ins:
        gaps.append("No inspections were submitted in this week")
    if not rounds:
        gaps.append("No inspection rounds are set up, so rounds done against rounds due cannot be shown")
    return rs._dossier("qa_week", id_, f"Weekly departmental inspection report - week of {a:%d %b %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Inspections submitted", len(ins)), ("Departments and areas inspected", len(depts)),
                        ("Average score", _pct(round(sum(scores) / len(scores), 1)) if scores else None),
                        ("Rounds done / due", f"{done} of {due}" if due else None), ("Rounds completion", _pct(_rate(done, due))),
                        ("Findings raised", fs["raised"]), ("Of which high priority", fs["raised_high"]),
                        ("Findings fixed", fs["fixed"]), ("Fixed on time", _pct(fs["fixed_on_time_pct"])),
                        ("Findings open now", fs["open_now"]), ("Findings overdue now", fs["overdue_now"])],
                       tables=[rs._table("By department (lowest score first)",
                                         ["Department", "Inspections", "Average score", "Lowest", "Week before", "Change", "Items failed",
                                          "Critical failed", "Findings raised", "Findings open now", "Overdue now"], rows),
                               rs._table("Items failed most", ["Item", "Checklist", "Times failed"],
                                         [[k[0], k[1], n] for k, n in sorted(fails.items(), key=lambda kv: -kv[1])[:15]]),
                               rs._table("Rounds", ["Area", "Checklist", "Frequency", "Due", "Done"],
                                         [[r["area"], r["checklist"], r["frequency"], r["due"], r["done"]] for r in rounds]),
                               rs._table("Findings raised", ["Department", "Area", "Item", "Severity", "Fix by", "Status"],
                                         [[f["d"], f["area"], f["item_text"], f["severity"], f["due_on"], f["status"]] for f in fnd])],
                       gaps=gaps, links=[("Inspections", "/quality/inspections"), ("Monitoring", "/quality/monitoring")])


# ---------------------------------------------------------------------------
# Monthly reports
# ---------------------------------------------------------------------------

def _tally_rows(xs, key="label"):
    return [[x[key], x["n"]] for x in xs]


def maintenance(id_: str):
    rs = _rs()
    a, b = _month(id_)
    with tx() as c:
        m = mon.maintenance(c, a, b, mon._months(a, b))
        jobs = q(c, """SELECT equipment_name, equipment_type, location, maintenance_type, created_at::date AS reported, due_date, status,
                              completed_at::date AS done, completion_notes
                       FROM royan_equipment_maintenance WHERE maintenance_type IN ('corrective','emergency') AND created_at::date BETWEEN %s AND %s
                       ORDER BY created_at""", (a, b))
        open_ = q(c, """SELECT equipment_name, location, maintenance_type, created_at::date AS reported, due_date
                        FROM royan_equipment_maintenance WHERE status='pending' AND maintenance_type IN ('corrective','emergency') AND due_date < %s
                        ORDER BY due_date""", (today(),))
        svc = q(c, """SELECT equipment_name, location, maintenance_type, due_date, status, completed_at::date AS done
                      FROM royan_equipment_maintenance WHERE maintenance_type IN ('preventive','calibration') AND due_date BETWEEN %s AND %s
                      ORDER BY due_date""", (a, b))
        defects = q(c, """SELECT f.area, f.item_text, f.comment, f.status, f.due_on FROM royan_qa_findings f
                          JOIN royan_qa_inspections i ON i.id=f.inspection_id
                          WHERE i.inspected_on BETWEEN %s AND %s
                            AND (f.item_text || ' ' || COALESCE(f.comment, '') || ' ' || COALESCE(f.section, ''))
                                ~* '(broken|leak|light|power|electric|socket|plumb|tap|sink|toilet|water|ac\\M|air ?con|fan|door|window|ceiling|floor|wall|paint|bed|equipment|faulty|repair|lift)'
                          ORDER BY i.inspected_on""", (a, b))
    gaps = _partial(a, b)
    if not jobs:
        gaps.append("No faults were reported in the month")
    return rs._dossier("qa_month", id_, f"Maintenance and facility defect report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Faults reported", m["reported"]), ("Faults fixed", m["fixed"]), ("Average days to fix", m["avg_days_to_fix"]),
                        ("Faults open now", m["open_now"]), ("Faults past their fix-by date now", m["overdue_now"]),
                        ("Servicing and calibration due", m["servicing_due"]), ("Servicing done", m["servicing_done"]),
                        ("Servicing done on time", _pct(m["servicing_on_time"])), ("Servicing overdue now", m["servicing_overdue_now"]),
                        ("Repeat faults (same item twice or more)", len(m["repeat_faults"])),
                        ("Facility defects found on inspection", len(defects))],
                       tables=[rs._table("Faults by kind", ["Kind", "Faults"], _tally_rows(m["by_type"])),
                               rs._table("Faults by location", ["Location", "Faults"], _tally_rows(m["by_location"])),
                               rs._table("Repeat faults", ["Equipment", "Location", "Times"], [[x["equipment"], x["location"], x["n"]] for x in m["repeat_faults"]]),
                               rs._table("Faults reported", ["Equipment", "Kind", "Location", "Urgency", "Reported", "Fix by", "Status", "Fixed", "Work done"],
                                         [[j["equipment_name"], j["equipment_type"], j["location"], j["maintenance_type"], j["reported"], j["due_date"],
                                           j["status"], j["done"], j["completion_notes"]] for j in jobs]),
                               rs._table("Past their fix-by date now", ["Equipment", "Location", "Urgency", "Reported", "Fix by"],
                                         [[j["equipment_name"], j["location"], j["maintenance_type"], j["reported"], j["due_date"]] for j in open_]),
                               rs._table("Servicing and calibration due", ["Equipment", "Location", "Kind", "Due", "Status", "Done"],
                                         [[s["equipment_name"], s["location"], s["maintenance_type"], s["due_date"], s["status"], s["done"]] for s in svc]),
                               rs._table("Facility defects found on inspection", ["Area", "Item", "Comment", "Fix by", "Status"],
                                         [[x["area"], x["item_text"], x["comment"], x["due_on"], x["status"]] for x in defects])],
                       gaps=gaps, links=[("Monitoring - maintenance", "/quality/monitoring"), ("Audits & Maintenance", "/hospital/audits-maintenance")])


def complaints(id_: str):
    rs = _rs()
    a, b = _month(id_)
    with tx() as c:
        m = mon.complaints(c, a, b, mon._months(a, b))
        rows = q(c, """SELECT ref, received_on, channel, category, department, severity, status, due_on, resolved_at::date AS resolved, summary
                       FROM royan_qa_complaints WHERE received_on BETWEEN %s AND %s ORDER BY received_on""", (a, b))
        fb = q1(c, """SELECT COUNT(*) AS n, ROUND(AVG(rating), 2) AS avg, COUNT(*) FILTER (WHERE rating <= 2) AS low,
                             COUNT(*) FILTER (WHERE rating >= 4) AS good, COUNT(*) FILTER (WHERE status <> 'new') AS reviewed
                      FROM royan_feedback_responses WHERE submitted_at::date BETWEEN %s AND %s AND rating IS NOT NULL""", (a, b))
        dist = q(c, """SELECT rating, COUNT(*) AS n FROM royan_feedback_responses WHERE submitted_at::date BETWEEN %s AND %s AND rating IS NOT NULL
                       GROUP BY 1 ORDER BY 1 DESC""", (a, b))
        low = q(c, """SELECT r.submitted_at::date AS d, f.title, r.rating, r.comment, r.status,
                             EXISTS (SELECT 1 FROM royan_qa_complaints k WHERE k.feedback_response_id=r.id) AS raised
                      FROM royan_feedback_responses r JOIN royan_feedback_forms f ON f.id=r.form_id
                      WHERE r.submitted_at::date BETWEEN %s AND %s AND r.rating <= 2 ORDER BY r.submitted_at""", (a, b))
        sent = q1(c, "SELECT COUNT(*) AS n FROM royan_feedback_requests WHERE sent_at::date BETWEEN %s AND %s", (a, b)) \
            if q1(c, "SELECT to_regclass('royan_feedback_requests') AS t")["t"] else None
    gaps = _partial(a, b)
    if not rows:
        gaps.append("No complaints were logged in the month")
    if not fb["n"]:
        gaps.append("No patient feedback with a rating was received in the month")
    return rs._dossier("qa_month", id_, f"Patient complaint and feedback report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Complaints received", m["received"]), ("Of which high priority", m["high"]), ("Complaints resolved", m["resolved"]),
                        ("Resolved on time", _pct(m["resolved_on_time"])), ("Average days to resolve", m["avg_days_to_resolve"]),
                        ("Complaints open now", m["open_now"]), ("Open and overdue now", m["overdue_now"]),
                        ("Feedback requests sent", sent["n"] if sent else None), ("Feedback responses with a rating", fb["n"]),
                        ("Average rating (out of 5)", fb["avg"]), ("Rated 4 or 5", fb["good"]), ("Rated 1 or 2", fb["low"]),
                        ("Responses reviewed by staff", fb["reviewed"])],
                       tables=[rs._table("Complaints by category", ["Category", "Complaints"], _tally_rows(m["by_category"])),
                               rs._table("Complaints by department", ["Department", "Complaints"], _tally_rows(m["by_department"])),
                               rs._table("Complaints by channel", ["Channel", "Complaints"], _tally_rows(m["by_channel"])),
                               rs._table("Complaints received", ["Reference", "Received", "Category", "Department", "Priority", "Status", "Due", "Resolved", "Summary"],
                                         [[x["ref"], x["received_on"], COMPLAINT_CATEGORIES.get(x["category"], x["category"]), x["department"], x["severity"],
                                           x["status"], x["due_on"], x["resolved"], (x["summary"] or "")[:160]] for x in rows]),
                               rs._table("Feedback ratings", ["Rating", "Responses"], [[d["rating"], d["n"]] for d in dist]),
                               rs._table("Low-rated feedback (1 or 2)", ["Date", "Form", "Rating", "Comment", "Status", "Raised as complaint"],
                                         [[x["d"], x["title"], x["rating"], (x["comment"] or "")[:200], x["status"], "yes" if x["raised"] else "no"] for x in low])],
                       gaps=gaps, links=[("QA dashboard - complaints", "/quality/dashboard"), ("Digital Engagement - feedback", "/hospital/engagement")])


def incidents(id_: str):
    rs = _rs()
    a, b = _month(id_)
    with tx() as c:
        m = mon.incidents(c, a, b, mon._months(a, b))
        rows = q(c, """SELECT i.id, COALESCE(i.incident_date, i.created_at::date) AS d, i.category, i.severity, i.ward, i.status,
                              i.closed_at::date AS closed, (i.root_cause IS NOT NULL AND i.root_cause <> '') AS rc,
                              (SELECT string_agg(k.ref, ', ') FROM royan_qa_capas k WHERE k.source_type='incident' AND k.source_id=i.id::text) AS capas,
                              i.description
                       FROM royan_incident_reports i WHERE COALESCE(i.incident_date, i.created_at::date) BETWEEN %s AND %s ORDER BY 2""", (a, b))
        med = q(c, """SELECT COALESCE(incident_date, created_at::date) AS d, drug_name, med_error_type, med_stage, reached_patient, severity
                      FROM royan_incident_reports WHERE category='medication_error' AND COALESCE(incident_date, created_at::date) BETWEEN %s AND %s""", (a, b))
        serious_open = q(c, """SELECT COALESCE(incident_date, created_at::date) AS d, category, severity, ward, status,
                                      (CURRENT_DATE - COALESCE(incident_date, created_at::date)) AS days
                               FROM royan_incident_reports WHERE status <> 'closed' AND severity IN ('major','sentinel') ORDER BY 1""")
    gaps = _partial(a, b)
    if not rows:
        gaps.append("No incidents were reported in the month")
    no_rc = sum(1 for r in rows if r["severity"] in ("major", "sentinel") and not r["rc"])
    if no_rc:
        gaps.append(f"{no_rc} serious incident(s) in the month have no root cause recorded")
    return rs._dossier("qa_month", id_, f"Incident and adverse event report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Incidents reported", m["reported"]), ("Serious (major or sentinel)", m["serious"]),
                        ("Closed in the month", m["closed"]), ("Average days to close", m["avg_days_to_close"]),
                        ("Medication errors", len(med)), ("Medication errors that reached the patient", m["medication_reached_patient"]),
                        ("Open now", m["open_now"]), ("Serious and open now", m["open_serious"]),
                        ("With a corrective action raised", sum(1 for r in rows if r["capas"]))],
                       tables=[rs._table("By category", ["Category", "Incidents"], _tally_rows(m["by_category"])),
                               rs._table("By severity", ["Severity", "Incidents"], _tally_rows(m["by_severity"])),
                               rs._table("By ward or department", ["Ward / department", "Incidents"], _tally_rows(m["by_department"])),
                               rs._table("Incidents reported", ["Date", "Category", "Severity", "Ward", "Status", "Closed", "Root cause recorded",
                                                                 "Corrective actions", "Description"],
                                         [[r["d"], INCIDENT_LABEL.get(r["category"], r["category"]), r["severity"], r["ward"], r["status"], r["closed"],
                                           "yes" if r["rc"] else "no", r["capas"] or "", (r["description"] or "")[:180]] for r in rows]),
                               rs._table("Medication errors", ["Date", "Drug", "Error", "Stage", "Reached the patient", "Severity"],
                                         [[x["d"], x["drug_name"], x["med_error_type"], x["med_stage"], "yes" if x["reached_patient"] else "no", x["severity"]] for x in med]),
                               rs._table("Serious incidents still open (any month)", ["Date", "Category", "Severity", "Ward", "Status", "Days open"],
                                         [[x["d"], INCIDENT_LABEL.get(x["category"], x["category"]), x["severity"], x["ward"], x["status"], x["days"]] for x in serious_open])],
                       gaps=gaps, links=[("Quality & Safety - incidents", "/hospital/quality"), ("Monitoring", "/quality/monitoring")])


IPC_WORDS = r"(hand|soap|sanitis|sanitiz|glove|ppe|apron|mask|sharps|waste|bin|clean|infect|isolat|steril|autoclave|linen|spill)"


def ipc(id_: str):
    rs = _rs()
    a, b = _month(id_)
    with tx() as c:
        m = mon.infection(c, a, b, mon._months(a, b))
        ev = q(c, """SELECT onset_date, event_type, ward, healthcare_associated, pathogen, antibiotic_resistant, isolation_precautions, outcome
                     FROM royan_infection_control WHERE onset_date BETWEEN %s AND %s ORDER BY onset_date""", (a, b))
        spots = q(c, """SELECT i.inspected_on, i.area, i.score, i.failed FROM royan_qa_inspections i JOIN royan_qa_checklists k ON k.id=i.checklist_id
                        WHERE i.status='submitted' AND k.code='ipc_spot' AND i.inspected_on BETWEEN %s AND %s ORDER BY 1""", (a, b))
        fails = q(c, """SELECT r->>'text' AS item, COUNT(*) AS n FROM royan_qa_inspections i, jsonb_array_elements(i.results) r
                        WHERE i.status='submitted' AND i.inspected_on BETWEEN %s AND %s AND r->>'result'='fail' AND (r->>'text') ~* %s
                        GROUP BY 1 ORDER BY 2 DESC LIMIT 15""", (a, b, IPC_WORDS))
        audits = q(c, """SELECT ref, audit_title, department, completed_at::date AS d, score, major_nc, minor_nc FROM royan_facility_audits
                         WHERE status='completed' AND audit_type='ipc' AND completed_at::date BETWEEN %s AND %s""", (a, b))
        hh_obs = q(c, """SELECT COALESCE(department, 'Not stated') AS d, COUNT(*) AS n, COUNT(*) FILTER (WHERE compliant) AS ok
                         FROM royan_qa_staff_observations WHERE category='hand_hygiene' AND observed_on BETWEEN %s AND %s GROUP BY 1""", (a, b))
        tr = _training_summary(c, a, b)
    ipc_topics = [t for t in tr["by_topic"] if re.search(r"(hygiene|infection|waste)", t["topic"], re.I)]
    hh = m["hand_hygiene"]
    gaps = _partial(a, b)
    if not ev:
        gaps.append("No infection events were recorded in the month")
    if not spots and not hh["checked"] and not hh["observed"]:
        gaps.append("No IPC spot checks or hand hygiene checks were recorded in the month")
    return rs._dossier("qa_month", id_, f"Infection prevention and control report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Infection events", m["events"]), ("Hospital-acquired", m["hai"]), ("Resistant organisms", m["resistant"]),
                        ("Hand hygiene items checked on inspection", hh["checked"]), ("Hand hygiene items passed", _pct(hh["rate"])),
                        ("Hand hygiene observations", hh["observed"]), ("Hand hygiene observed compliant", _pct(hh["observed_rate"])),
                        ("IPC spot checks", m["ipc_spot_checks"]["n"]), ("IPC spot check average score", _pct(m["ipc_spot_checks"]["avg_score"])),
                        ("IPC audits completed", len(audits))],
                       tables=[rs._table("Infection events by type", ["Type", "Events"], _tally_rows(m["by_type"])),
                               rs._table("By ward", ["Ward", "Events"], _tally_rows(m["by_ward"])),
                               rs._table("Organisms", ["Organism", "Events"], _tally_rows(m["pathogens"])),
                               rs._table("Infection events", ["Onset", "Type", "Ward", "Hospital-acquired", "Organism", "Resistant", "Isolation", "Outcome"],
                                         [[e["onset_date"], e["event_type"], e["ward"], "yes" if e["healthcare_associated"] else "no", e["pathogen"],
                                           "yes" if e["antibiotic_resistant"] else "no", e["isolation_precautions"], e["outcome"]] for e in ev]),
                               rs._table("IPC spot checks", ["Date", "Area", "Score", "Items failed"],
                                         [[s["inspected_on"], s["area"], _pct(s["score"]), s["failed"]] for s in spots]),
                               rs._table("Infection-control items failed on inspection", ["Item", "Times failed"], [[f["item"], f["n"]] for f in fails]),
                               rs._table("Hand hygiene observed, by department", ["Department", "Observed", "Compliant", "Rate"],
                                         [[h["d"], h["n"], h["ok"], _pct(_rate(h["ok"], h["n"]))] for h in hh_obs]),
                               rs._table("IPC audits", ["Reference", "Audit", "Department", "Completed", "Score", "Major NC", "Minor NC"],
                                         [[x["ref"], x["audit_title"], x["department"], x["d"], _pct(x["score"]), x["major_nc"], x["minor_nc"]] for x in audits]),
                               rs._table("Infection-control training (staff up to date now)", ["Topic", "Required of", "Up to date", "Expired", "Not done"],
                                         [[t["topic"], t["required"], t["current"] + t["due"], t["expired"], t["never"]] for t in ipc_topics])],
                       gaps=gaps, links=[("Monitoring - infection prevention", "/quality/monitoring"), ("Inspections", "/quality/inspections")])


def staff(id_: str):
    rs = _rs()
    a, b = _month(id_)
    with tx() as c:
        s = mon.staff_compliance(c, a, b, mon._months(a, b))
        tr = _training_summary(c, a, b)
        pol = q(c, """SELECT p.ref, p.title, p.version, (SELECT COUNT(*) FROM royan_qa_policy_reads x WHERE x.policy_id=p.id AND x.version=p.version) AS reads
                      FROM royan_qa_policies p WHERE p.status='active' AND p.ack_required ORDER BY p.title""")
        users = q1(c, "SELECT COUNT(*) AS n FROM royan_users WHERE is_active")["n"]
    p = s["punctuality"]
    gaps = _partial(a, b)
    if not p["rota_in_use"]:
        gaps.append("The duty rota is not in use, so punctuality cannot be measured")
    elif not p["clock_in_use"]:
        gaps.append("Nobody clocks in yet, so punctuality cannot be measured")
    if not s["observed"]:
        gaps.append("No staff observations (dress code, ID card, conduct, hand hygiene) were recorded in the month")
    if not tr["required_topics"]:
        gaps.append("No training is marked as required, so training compliance cannot be measured")
    return rs._dossier("qa_month", id_, f"Staff compliance report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Rota shifts measured", p["shifts"]), ("On time", _pct(p["rate"])), ("Late (over %d minutes)" % p["late_after_minutes"], p["late"]),
                        ("Missed (no clock-in)", p["missed"]), ("Staff observations", s["observed"]), ("Observed compliant", _pct(s["rate"])),
                        ("Staff with repeat concerns (2 or more)", len(s["repeat"])),
                        ("Training sessions held", tr["sessions"]), ("Training attendance", _pct(tr["attendance_pct"])),
                        ("Staff up to date with required training (now)", _pct(tr["compliance_pct"])),
                        ("Policies staff must confirm reading", len(pol))],
                       tables=[rs._table("Observations by standard", ["Standard", "Observed", "Compliant", "Rate"],
                                         [[x["label"], x["observed"], x["compliant"], _pct(x["rate"])] for x in s["categories"]]),
                               rs._table("Observations by department (lowest first)", ["Department", "Observed", "Compliant", "Rate"],
                                         [[x["department"], x["observed"], x["compliant"], _pct(x["rate"])] for x in s["by_department"]]),
                               rs._table("Action taken when the standard was not met", ["Action", "Times"], _tally_rows(s["actions"])),
                               rs._table("Staff with repeat concerns", ["Name", "Department", "Times", "Standards", "Last"],
                                         [[x["name"], x["department"], x["n"], ", ".join(x["categories"]), x["last"]] for x in s["repeat"]]),
                               rs._table("Punctuality by department (lowest first)", ["Department", "Shifts", "On time", "Late", "Missed", "Rate"],
                                         [[x["department"], x["shifts"], x["on_time"], x["late"], x["missed"], _pct(x["rate"])] for x in p["by_department"]]),
                               rs._table("Late or missed twice or more", ["Name", "Department", "Shifts", "Late", "Missed", "Minutes late"],
                                         [[x["name"], x["department"], x["shifts"], x["late"], x["missed"], x["minutes_late"]] for x in p["people"]]),
                               rs._table("Required training (staff up to date now)", ["Topic", "Required of", "Up to date", "Due soon", "Expired", "Not done"],
                                         [[t["topic"], t["required"], t["current"], t["due"], t["expired"], t["never"]] for t in tr["by_topic"]]),
                               rs._table("Policies staff must confirm reading", ["Reference", "Title", "Version", "Confirmed by", f"Of {users} staff logins"],
                                         [[x["ref"], x["title"], x["version"], x["reads"], _pct(_rate(x["reads"], users))] for x in pol])],
                       gaps=gaps, links=[("Monitoring - staff", "/quality/monitoring"), ("Training records", "/quality/training")])


def capa(id_: str):
    rs = _rs()
    a, b = _month(id_)
    t = today()
    with tx() as c:
        s = _capa_summary(c, a, b)
        raised = q(c, """SELECT ref, kind, title, source_type, department, priority, owner_name, due_on, status FROM royan_qa_capas
                         WHERE created_at::date BETWEEN %s AND %s ORDER BY created_at""", (a, b))
        closed = q(c, """SELECT ref, title, owner_name, due_on, completed_at::date AS done, closed_at::date AS closed, effective, effectiveness_note
                         FROM royan_qa_capas WHERE closed_at::date BETWEEN %s AND %s ORDER BY closed_at""", (a, b))
        open_ = q(c, """SELECT ref, title, department, priority, owner_name, due_on, status, escalated_at::date AS escalated, escalation_reason
                        FROM royan_qa_capas WHERE status IN ('open','in_progress','completed') ORDER BY (due_on < %s) DESC, due_on""", (t,))
        by_src = q(c, """SELECT COALESCE(source_type, 'other') AS s, COUNT(*) AS n FROM royan_qa_capas WHERE created_at::date BETWEEN %s AND %s
                         GROUP BY 1 ORDER BY 2 DESC""", (a, b))
        by_dept = q(c, """SELECT COALESCE(NULLIF(department, ''), 'Not stated') AS d, COUNT(*) FILTER (WHERE status IN ('open','in_progress')) AS open,
                                 COUNT(*) FILTER (WHERE status IN ('open','in_progress') AND due_on < %s) AS overdue
                          FROM royan_qa_capas GROUP BY 1 HAVING COUNT(*) FILTER (WHERE status IN ('open','in_progress')) > 0 ORDER BY 3 DESC, 2 DESC""", (t,))
    from src.services.qa_capa import SOURCES, STATUS
    gaps = _partial(a, b)
    if not raised and not closed and not open_:
        gaps.append("No corrective actions have been raised yet")
    return rs._dossier("qa_month", id_, f"Corrective and preventive action report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Raised in the month", s["raised"]), ("Marked done in the month", s["completed"]), ("Closed in the month", s["closed"]),
                        ("Closed as effective", _pct(s["effective_pct"])), ("Done by the deadline", _pct(s["on_time_pct"])),
                        ("Sent back as not effective", s["sent_back"]), ("Average days from raised to closed", s["avg_days"]),
                        ("Open now", s["open_now"]), ("Overdue now", s["overdue_now"]), ("Escalated to management now", s["escalated_now"]),
                        ("Done, waiting for QA to check", s["awaiting_check"])],
                       tables=[rs._table("Raised, by what caused them", ["Source", "Actions"], [[SOURCES.get(x["s"], x["s"]), x["n"]] for x in by_src]),
                               rs._table("Open now, by department", ["Department", "Open", "Overdue"], [[x["d"], x["open"], x["overdue"]] for x in by_dept]),
                               rs._table("Raised in the month", ["Reference", "Kind", "Action", "From", "Department", "Priority", "Owner", "Deadline", "Status"],
                                         [[x["ref"], x["kind"], x["title"], SOURCES.get(x["source_type"] or "", ""), x["department"], x["priority"],
                                           x["owner_name"], x["due_on"], STATUS[x["status"]]] for x in raised]),
                               rs._table("Closed in the month", ["Reference", "Action", "Owner", "Deadline", "Done", "Closed", "Effective", "How checked"],
                                         [[x["ref"], x["title"], x["owner_name"], x["due_on"], x["done"], x["closed"], "yes" if x["effective"] else "no",
                                           x["effectiveness_note"]] for x in closed]),
                               rs._table("Still open (overdue first)", ["Reference", "Action", "Department", "Priority", "Owner", "Deadline", "Status",
                                                                         "Days overdue", "Escalated"],
                                         [[x["ref"], x["title"], x["department"], x["priority"], x["owner_name"], x["due_on"], STATUS[x["status"]],
                                           max(0, (t - x["due_on"]).days) if x["status"] != "completed" else 0,
                                           f"{x['escalated']}: {x['escalation_reason']}" if x["escalated"] else ""] for x in open_])],
                       gaps=gaps, links=[("Corrective actions", "/quality/capa")])


# ---------------------------------------------------------------------------
# Monthly QA report, and the performance report for management
# ---------------------------------------------------------------------------

def _kpis(c, a, b) -> Dict[str, Any]:
    months = mon._months(a, b)
    ins = _inspections(c, a, b)
    scores = [float(i["score"]) for i in ins if i["score"] is not None]
    rounds = _rounds(c, a, b)
    due, done = sum(r["due"] for r in rounds), sum(r["done"] for r in rounds)
    inc = mon.incidents(c, a, b, months)
    com = mon.complaints(c, a, b, months)
    mnt = mon.maintenance(c, a, b, months)
    inf = mon.infection(c, a, b, months)
    stf = mon.staff_compliance(c, a, b, months)
    return {"inspections": len(ins), "inspection_score": round(sum(scores) / len(scores), 1) if scores else None,
            "rounds_due": due, "rounds_done": done, "rounds_pct": _rate(done, due),
            "findings": _findings_summary(c, a, b), "incidents": inc, "complaints": com, "maintenance": mnt, "infection": inf,
            "staff": stf, "capa": _capa_summary(c, a, b), "audits": _audit_summary(c, a, b)}


def _sumrows(k: Dict[str, Any]) -> List[List[Any]]:
    """The month's indicators as rows (label, value)."""
    f, i, cm, m, inf, s, cp, au = (k[x] for x in ("findings", "incidents", "complaints", "maintenance", "infection", "staff", "capa", "audits"))
    p = s["punctuality"]
    return [
        ["Inspections submitted", k["inspections"]], ["Average inspection score", _pct(k["inspection_score"])],
        ["Rounds done / due", f"{k['rounds_done']} / {k['rounds_due']}" if k["rounds_due"] else None],
        ["Inspection findings raised", f["raised"]], ["Findings fixed on time", _pct(f["fixed_on_time_pct"])],
        ["Findings overdue (now)", f["overdue_now"]],
        ["Incidents reported", i["reported"]], ["Serious incidents", i["serious"]], ["Medication errors that reached a patient", i["medication_reached_patient"]],
        ["Complaints received", cm["received"]], ["Complaints resolved on time", _pct(cm["resolved_on_time"])],
        ["Average days to resolve a complaint", cm["avg_days_to_resolve"]],
        ["Faults reported", m["reported"]], ["Average days to fix a fault", m["avg_days_to_fix"]], ["Servicing on time", _pct(m["servicing_on_time"])],
        ["Infection events", inf["events"]], ["Hospital-acquired infections", inf["hai"]],
        ["Hand hygiene (inspection items passed)", _pct(inf["hand_hygiene"]["rate"])],
        ["Staff observed compliant", _pct(s["rate"])], ["Punctuality (on time)", _pct(p["rate"])],
        ["Corrective actions raised", cp["raised"]], ["Corrective actions closed as effective", _pct(cp["effective_pct"])],
        ["Corrective actions overdue (now)", cp["overdue_now"]], ["Escalated to management (now)", cp["escalated_now"]],
        ["Audits completed", au["completed"]], ["Average audit score", _pct(au["avg_score"])],
        ["Major non-conformities found", au["major"]],
    ]


def monthly(id_: str):
    rs = _rs()
    a, b = _month(id_)
    with tx() as c:
        k = _kpis(c, a, b)
        sc = mon.scorecards(c, a, b)["departments"]
        audits = q(c, """SELECT ref, audit_title, department, completed_at::date AS d, score, major_nc, minor_nc FROM royan_facility_audits
                         WHERE status='completed' AND completed_at::date BETWEEN %s AND %s ORDER BY completed_at""", (a, b))
        tr = _training_summary(c, a, b)
        pol = q1(c, """SELECT COUNT(*) FILTER (WHERE status='active') AS active,
                              COUNT(*) FILTER (WHERE status='active' AND review_due < %s) AS overdue,
                              COUNT(*) FILTER (WHERE approved_at::date BETWEEN %s AND %s) AS published FROM royan_qa_policies""", (today(), a, b))
    gaps = _partial(a, b)
    if not k["inspections"]:
        gaps.append("No inspections were submitted in the month")
    return rs._dossier("qa_month", id_, f"Monthly quality assurance report - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [(r[0], r[1]) for r in _sumrows(k)] + [
                           ("Training sessions held", tr["sessions"]), ("Staff up to date with required training (now)", _pct(tr["compliance_pct"])),
                           ("Policies and SOPs published", pol["active"]), ("Published in the month", pol["published"]),
                           ("Past their review date", pol["overdue"])],
                       tables=[rs._table("Department scorecards (red first)", ["Department", "Overall", "Why", "Inspection score", "Incidents",
                                                                               "Complaints", "Staff compliance", "Punctuality"],
                                         [[d["department"], d["overall"] or "no data", ", ".join(d["reasons"]), _pct(d.get("inspection_score")),
                                           d.get("incidents"), d.get("complaints"), _pct(d.get("staff_compliance")), _pct(d.get("punctuality"))] for d in sc]),
                               rs._table("Incidents by category", ["Category", "Incidents"], _tally_rows(k["incidents"]["by_category"])),
                               rs._table("Complaints by category", ["Category", "Complaints"], _tally_rows(k["complaints"]["by_category"])),
                               rs._table("Audits completed", ["Reference", "Audit", "Department", "Completed", "Score", "Major NC", "Minor NC"],
                                         [[x["ref"], x["audit_title"], x["department"], x["d"], _pct(x["score"]), x["major_nc"], x["minor_nc"]] for x in audits]),
                               rs._table("Required training", ["Topic", "Required of", "Up to date", "Expired", "Not done"],
                                         [[t["topic"], t["required"], t["current"] + t["due"], t["expired"], t["never"]] for t in tr["by_topic"]])],
                       gaps=gaps, links=[("QA dashboard", "/quality/dashboard"), ("Monitoring", "/quality/monitoring")])


# targets: (green at or better, amber at or better, higher is better)
TARGETS = {
    "Average inspection score": (90, 75, True), "Rounds done": (95, 80, True), "Findings fixed on time": (90, 75, True),
    "Serious incidents": (0, 1, False), "Complaints resolved on time": (90, 75, True), "Hospital-acquired infections": (0, 1, False),
    "Hand hygiene (inspection items passed)": (90, 75, True), "Staff observed compliant": (90, 75, True), "Punctuality (on time)": (90, 80, True),
    "Corrective actions overdue (now)": (0, 2, False), "Corrective actions closed as effective": (90, 75, True),
    "Servicing on time": (90, 75, True), "Average audit score": (90, 75, True), "Training up to date": (90, 75, True),
}


def management(id_: str):
    rs = _rs()
    a, b = _month(id_)
    pb = a - dt.timedelta(days=1)
    pa = pb.replace(day=1)
    with tx() as c:
        now, before = _kpis(c, a, b), _kpis(c, pa, pb)
        sc = [d for d in mon.scorecards(c, a, b)["departments"] if d["overall"] == "red"]
        esc = q(c, """SELECT ref, title, owner_name, due_on, escalated_at::date AS d, escalation_reason FROM royan_qa_capas
                      WHERE status IN ('open','in_progress') AND escalated_at IS NOT NULL ORDER BY escalated_at""")
        serious = q(c, """SELECT COALESCE(incident_date, created_at::date) AS d, category, ward, severity, status FROM royan_incident_reports
                          WHERE severity IN ('major','sentinel') AND COALESCE(incident_date, created_at::date) BETWEEN %s AND %s""", (a, b))
        tr = _training_summary(c, a, b)

    def val(k, label):
        f, i, cm, m, inf, s, cp, au = (k[x] for x in ("findings", "incidents", "complaints", "maintenance", "infection", "staff", "capa", "audits"))
        return {"Average inspection score": k["inspection_score"], "Rounds done": k["rounds_pct"], "Findings fixed on time": f["fixed_on_time_pct"],
                "Serious incidents": i["serious"], "Complaints resolved on time": cm["resolved_on_time"], "Hospital-acquired infections": inf["hai"],
                "Hand hygiene (inspection items passed)": inf["hand_hygiene"]["rate"], "Staff observed compliant": s["rate"],
                "Punctuality (on time)": s["punctuality"]["rate"], "Corrective actions overdue (now)": cp["overdue_now"],
                "Corrective actions closed as effective": cp["effective_pct"], "Servicing on time": m["servicing_on_time"],
                "Average audit score": au["avg_score"]}.get(label)

    rows = []
    for label, (g, am, hi) in TARGETS.items():
        if label == "Training up to date":
            v, pv = tr["compliance_pct"], None
        else:
            v, pv = val(now, label), val(before, label)
        pct = label not in ("Serious incidents", "Hospital-acquired infections", "Corrective actions overdue (now)")
        fmt = (lambda x: _pct(x)) if pct else (lambda x: x)
        target = (f"{'at least' if hi else 'at most'} {g}{'%' if pct else ''}")
        rows.append([label, fmt(v), fmt(pv) if pv is not None else "no data", target, _rag(v, g, am, hi)])
    reds = [r[0] for r in rows if r[4] == "red"]
    gaps = _partial(a, b)
    no_data = [r[0] for r in rows if r[4] == "no data"]
    if no_data:
        gaps.append("No data this month for: " + ", ".join(no_data))
    return rs._dossier("qa_month", id_, f"Quality performance report for management - {a:%B %Y}", f"{a:%d %b} to {b:%d %b %Y}",
                       [("Indicators in red", len(reds)), ("Which", ", ".join(reds) or "none"),
                        ("Departments rated red", len(sc)), ("Actions escalated to management, still open", len(esc)),
                        ("Serious incidents in the month", len(serious)),
                        ("Incidents / complaints / faults reported", f"{now['incidents']['reported']} / {now['complaints']['received']} / {now['maintenance']['reported']}"),
                        (f"Same, {pa:%B}", f"{before['incidents']['reported']} / {before['complaints']['received']} / {before['maintenance']['reported']}")],
                       tables=[rs._table("Quality indicators", ["Indicator", f"{a:%B %Y}", f"{pa:%B %Y}", "Target", "Rating"], rows),
                               rs._table("Departments rated red", ["Department", "Why"], [[d["department"], ", ".join(d["reasons"])] for d in sc]),
                               rs._table("Escalated to management and still open", ["Reference", "Action", "Owner", "Deadline", "Escalated", "Why"],
                                         [[x["ref"], x["title"], x["owner_name"], x["due_on"], x["d"], x["escalation_reason"]] for x in esc]),
                               rs._table("Serious incidents", ["Date", "Category", "Ward", "Severity", "Status"],
                                         [[x["d"], INCIDENT_LABEL.get(x["category"], x["category"]), x["ward"], x["severity"], x["status"]] for x in serious])],
                       gaps=gaps, links=[("QA dashboard", "/quality/dashboard"), ("Corrective actions", "/quality/capa")])


BUILDERS = {"qa_daily": daily, "qa_weekly": weekly, "qa_monthly": monthly, "qa_maintenance": maintenance, "qa_complaints": complaints,
            "qa_incidents": incidents, "qa_ipc": ipc, "qa_staff": staff, "qa_capa": capa, "qa_management": management}


def _S(i, t, h):
    return {"id": i, "title": t, "hint": h}


_NOTES = ("Specific actions for the QA manager and department heads, from the figures above, most important first. Then a short "
          "list of the gaps in the data. Never recommend changes to this report or to how it was gathered.")
SECTIONS = {
    "qa_daily": [
        _S("summary", "Summary", "The day in 3-4 sentences: inspections done, the average and lowest score, what failed, rounds missed."),
        _S("inspections", "Inspections and Scores", "Each inspection with its score; which areas did worst."),
        _S("failures", "Items That Failed", "The failed items, safety-critical ones first, with the comments recorded."),
        _S("findings", "Findings Raised and Fixed", "Findings raised with their fix-by dates; findings fixed or checked; findings overdue."),
        _S("other", "Incidents, Complaints and Faults", "What else was reported on the day; say plainly if nothing was."),
        _S("actions", "Actions for Tomorrow", _NOTES)],
    "qa_weekly": [
        _S("summary", "Summary", "The week in one paragraph: inspections, rounds done against due, the average score against the week before."),
        _S("departments", "Department by Department", "Each department's inspections and score against the week before, lowest first."),
        _S("failures", "What Failed Most", "The items failed most often and where."),
        _S("findings", "Findings", "Findings raised, fixed on time, and still open or overdue."),
        _S("rounds", "Rounds Done Against Due", "Which rounds were missed."),
        _S("actions", "Actions for Next Week", _NOTES)],
    "qa_monthly": [
        _S("summary", "Summary", "The month's quality position in one paragraph."),
        _S("inspections", "Inspections and Findings", "Inspections, scores, rounds and findings."),
        _S("safety", "Incidents and Infection Prevention", "Incidents by category and severity; infection events and hand hygiene."),
        _S("patients", "Complaints and Feedback", "Complaints received and resolved, and how quickly."),
        _S("facility", "Maintenance and Facilities", "Faults reported and fixed, servicing on time."),
        _S("staff", "Staff Compliance and Training", "Observations, punctuality, training and policies."),
        _S("improvement", "Corrective Actions and Audits", "Actions raised, closed, effective and overdue; audits completed and their scores."),
        _S("departments", "Departments", "The scorecards: which departments are red or amber and why."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_maintenance": [
        _S("summary", "Summary", "Faults reported and fixed, days to fix, what is overdue, servicing on time."),
        _S("faults", "Faults by Kind and Location", "Where faults came from and what kind."),
        _S("open", "Outstanding and Overdue Repairs", "Repairs past their fix-by date, longest first."),
        _S("repeat", "Repeat Faults", "Equipment that failed twice or more, and whether replacement should be considered."),
        _S("servicing", "Planned Servicing and Calibration", "Due, done and on time."),
        _S("defects", "Defects Found on Inspection", "Facility defects inspectors found."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_complaints": [
        _S("summary", "Summary", "Complaints and feedback in one paragraph. Never name a patient or complainant."),
        _S("complaints", "Complaints", "By category, department and channel; resolved on time; what is still open or overdue."),
        _S("themes", "Themes", "Recurring themes across complaints and low-rated feedback, quoting short comments where useful."),
        _S("feedback", "Patient Feedback", "Ratings, how many were reviewed, and low ratings followed up as complaints."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_incidents": [
        _S("summary", "Summary", "Incidents reported, serious ones, closed, and how quickly."),
        _S("analysis", "By Category, Severity and Ward", "Where and what kind."),
        _S("medication", "Medication Errors", "Each medication error, its stage, and whether it reached the patient."),
        _S("investigation", "Investigation and Follow-up", "Root causes recorded, corrective actions raised, serious incidents still open."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_ipc": [
        _S("summary", "Summary", "Infection events, hospital-acquired infections and hand hygiene in one paragraph."),
        _S("events", "Infection Events", "By type, ward and organism; resistant organisms; isolation."),
        _S("practice", "Hand Hygiene and Infection-Control Practice", "Hand hygiene from inspections and observations; IPC spot checks; items failed."),
        _S("audits", "Audits and Training", "IPC audits and infection-control training."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_staff": [
        _S("summary", "Summary", "Staff compliance in one paragraph."),
        _S("punctuality", "Punctuality", "From the rota and clock-ins; departments and people late or missing most. If it cannot be measured, say why."),
        _S("conduct", "Dress Code, ID Cards, Conduct and Hand Hygiene", "Observations by standard and department; action taken; repeat concerns."),
        _S("training", "Training and Policies", "Required training up to date; policies staff have confirmed reading."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_capa": [
        _S("summary", "Summary", "Actions raised, closed, effective, on time, and what is open, overdue or escalated."),
        _S("raised", "Raised This Month", "What they were raised from and where."),
        _S("closed", "Closed and Effectiveness", "Closed actions, whether they worked, and any sent back."),
        _S("open", "Open, Overdue and Escalated", "Every overdue or escalated action with its owner, longest overdue first."),
        _S("actions", "Recommendations", _NOTES)],
    "qa_management": [
        _S("summary", "Summary", "The month's quality performance for management in one paragraph: what is good, what is red."),
        _S("indicators", "Quality Indicators", "Each indicator against the month before and its target; red ones first."),
        _S("departments", "Departments of Concern", "Departments rated red and why."),
        _S("escalations", "Escalations and Serious Incidents", "Actions escalated to management and serious incidents."),
        _S("decisions", "Decisions Needed from Management",
           "Specific decisions or support needed from management (staff, money, equipment, policy), from the figures above. "
           "Then a short list of the gaps in the data. Never recommend changes to this report.")],
}
