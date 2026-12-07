"""Monitoring (8.3): incidents, maintenance, complaints, staff compliance, infection prevention, department scorecards.

The working pages record things (Quality & Safety, Audits & Maintenance, the complaints register, Inspections). This
module reads all of them over a period and answers the QA manager's monitoring questions: how many, where, how fast
they are dealt with, and which department needs attention (q&S requirement.txt s2 and s5).

Staff compliance has two sources:
- punctuality, measured: each rota shift (royan_staff_shifts) against that person's first clock-in that day
  (staff_time_sessions). More than LATE_MINUTES after the shift start is late; a past shift with no clock-in is missed.
- dress code, ID cards, conduct, hand hygiene, observed: royan_qa_staff_observations, recorded by QA or a lead.

Department scorecards rate each measure green / amber / red against the thresholds in RAG below, and take the worst
as the department's overall rating, so every red can be traced to the measure behind it.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import q, q1, tx
from src.services.qa_dashboard import CATEGORIES, INCIDENT_LABEL, QAError, _name, _notify, today

VIEW_ROLES = {"admin", "management", "quality_assurance", "ops"}
OBS_ROLES = {"admin", "management", "quality_assurance", "ops", "nurse", "hr"}
LATE_MINUTES = 15
OBS_CATEGORIES = {"punctuality": "Punctuality", "dress_code": "Dress code", "id_card": "ID card", "conduct": "Conduct and attitude",
                  "hand_hygiene": "Hand hygiene", "other": "Other"}
ACTIONS = {"none": "None", "advised": "Advised on the spot", "verbal_warning": "Verbal warning", "written_warning": "Written warning",
           "referred_hr": "Referred to HR"}
SERIOUS = ("major", "sentinel")

# green at or above the first figure, amber at or above the second, red below
RAG = {"inspection_score": (90, 75), "staff_compliance": (90, 75), "punctuality": (90, 80)}


def period(frm: Optional[dt.date], to: Optional[dt.date]) -> Tuple[dt.date, dt.date]:
    t = today()
    b = min(to or t, t)
    if frm:
        a = frm
    else:  # the last six months, from the first of the month
        m = (b.year * 12 + b.month - 1) - 5
        a = dt.date(m // 12, m % 12 + 1, 1)
    if a > b:
        raise QAError("The start is after the end")
    if (b - a).days > 731:
        raise QAError("Choose at most two years")
    return a, b


def _months(a: dt.date, b: dt.date) -> List[str]:
    out, y, m = [], a.year, a.month
    while (y, m) <= (b.year, b.month):
        out.append(f"{y}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def _series(months: List[str], rows: List[Dict[str, Any]], keys: List[str]) -> List[Dict[str, Any]]:
    by = {r["m"]: r for r in rows}
    return [{"month": m, **{k: int(by.get(m, {}).get(k) or 0) for k in keys}} for m in months]


def _rate(good, total) -> Optional[float]:
    return round(100 * good / total, 1) if total else None


def _avg_days(rows, start: str, end: str) -> Optional[float]:
    xs = [(r[end] - r[start]).total_seconds() / 86400 for r in rows if r.get(end) and r.get(start)]
    return round(sum(xs) / len(xs), 1) if xs else None


def _dept(v: Optional[str]) -> str:
    return (v or "").strip() or "Not stated"


# ---------------------------------------------------------------------------
# The five monitoring areas
# ---------------------------------------------------------------------------

def incidents(c, a, b, months) -> Dict[str, Any]:
    rows = q(c, """SELECT id, category, severity, status, ward, incident_date, created_at, closed_at, reached_patient
                   FROM royan_incident_reports WHERE incident_date BETWEEN %s AND %s""", (a, b))
    open_now = q1(c, "SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE severity IN ('major','sentinel')) AS serious "
                     "FROM royan_incident_reports WHERE status <> 'closed'")
    closed = q(c, "SELECT created_at, closed_at FROM royan_incident_reports WHERE closed_at::date BETWEEN %s AND %s", (a, b))
    by_m = q(c, """SELECT to_char(incident_date, 'YYYY-MM') AS m, COUNT(*) AS reported,
                          COUNT(*) FILTER (WHERE severity IN ('major','sentinel')) AS serious
                   FROM royan_incident_reports WHERE incident_date BETWEEN %s AND %s GROUP BY 1""", (a, b))
    count = lambda key, label=lambda x: x: sorted(
        [{"label": label(k), "key": k, "n": n} for k, n in _tally(rows, key).items()], key=lambda x: -x["n"])
    return {"reported": len(rows), "serious": sum(1 for r in rows if r["severity"] in SERIOUS),
            "open_now": open_now["n"], "open_serious": open_now["serious"], "closed": len(closed),
            "avg_days_to_close": _avg_days(closed, "created_at", "closed_at"),
            "medication_reached_patient": sum(1 for r in rows if r["category"] == "medication_error" and r["reached_patient"]),
            "months": _series(months, by_m, ["reported", "serious"]),
            "by_category": count("category", lambda k: INCIDENT_LABEL.get(k, k)),
            "by_severity": count("severity", lambda k: k.replace("_", " ").capitalize()),
            "by_department": count("ward", _dept)[:12]}


def _tally(rows, key) -> Dict[str, int]:
    out: Dict[str, int] = defaultdict(int)
    for r in rows:
        out[r[key] if key != "ward" else _dept(r[key])] += 1
    return dict(out)


def maintenance(c, a, b, months) -> Dict[str, Any]:
    t = today()
    faults = q(c, """SELECT id, equipment_name, equipment_type, location, maintenance_type, status, due_date, created_at, completed_at
                     FROM royan_equipment_maintenance
                     WHERE maintenance_type IN ('corrective','emergency') AND created_at::date BETWEEN %s AND %s""", (a, b))
    open_now = q1(c, """SELECT COUNT(*) FILTER (WHERE maintenance_type IN ('corrective','emergency')) AS faults,
                               COUNT(*) FILTER (WHERE maintenance_type IN ('corrective','emergency') AND due_date < %s) AS faults_overdue,
                               COUNT(*) FILTER (WHERE maintenance_type IN ('preventive','calibration') AND due_date < %s) AS servicing_overdue
                        FROM royan_equipment_maintenance WHERE status='pending'""", (t, t))
    fixed = q(c, """SELECT created_at, completed_at FROM royan_equipment_maintenance
                    WHERE maintenance_type IN ('corrective','emergency') AND completed_at::date BETWEEN %s AND %s""", (a, b))
    svc = q1(c, """SELECT COUNT(*) AS due, COUNT(*) FILTER (WHERE status='completed' AND completed_at::date <= due_date + 7) AS on_time,
                          COUNT(*) FILTER (WHERE status='completed') AS done
                   FROM royan_equipment_maintenance WHERE maintenance_type IN ('preventive','calibration') AND due_date BETWEEN %s AND %s""",
             (a, min(b, t)))
    by_m = q(c, """SELECT m, SUM(reported) AS reported, SUM(fixed) AS fixed FROM (
                     SELECT to_char(created_at, 'YYYY-MM') AS m, 1 AS reported, 0 AS fixed FROM royan_equipment_maintenance
                     WHERE maintenance_type IN ('corrective','emergency') AND created_at::date BETWEEN %(a)s AND %(b)s
                     UNION ALL
                     SELECT to_char(completed_at, 'YYYY-MM'), 0, 1 FROM royan_equipment_maintenance
                     WHERE maintenance_type IN ('corrective','emergency') AND completed_at::date BETWEEN %(a)s AND %(b)s) x GROUP BY 1""",
             {"a": a, "b": b})
    kinds: Dict[str, int] = defaultdict(int)
    places: Dict[str, int] = defaultdict(int)
    repeat: Dict[Tuple[str, str], int] = defaultdict(int)
    for r in faults:
        kinds[(r["equipment_type"] or "Not stated").strip() or "Not stated"] += 1
        places[_dept(r["location"])] += 1
        repeat[(r["equipment_name"].strip(), _dept(r["location"]))] += 1
    return {"reported": len(faults), "fixed": len(fixed), "open_now": open_now["faults"], "overdue_now": open_now["faults_overdue"],
            "avg_days_to_fix": _avg_days(fixed, "created_at", "completed_at"),
            "servicing_due": svc["due"], "servicing_done": svc["done"], "servicing_on_time": _rate(svc["on_time"], svc["due"]),
            "servicing_overdue_now": open_now["servicing_overdue"],
            "months": _series(months, by_m, ["reported", "fixed"]),
            "by_type": sorted([{"label": k, "n": n} for k, n in kinds.items()], key=lambda x: -x["n"]),
            "by_location": sorted([{"label": k, "n": n} for k, n in places.items()], key=lambda x: -x["n"])[:12],
            "repeat_faults": sorted([{"equipment": k[0], "location": k[1], "n": n} for k, n in repeat.items() if n >= 2],
                                    key=lambda x: -x["n"])}


def complaints(c, a, b, months) -> Dict[str, Any]:
    t = today()
    rows = q(c, """SELECT id, category, channel, department, severity, status, received_on, due_on, resolved_at
                   FROM royan_qa_complaints WHERE received_on BETWEEN %s AND %s""", (a, b))
    open_now = q1(c, "SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE due_on < %s) AS overdue FROM royan_qa_complaints "
                     "WHERE status IN ('open','investigating')", (t,))
    resolved = q(c, """SELECT received_on, due_on, resolved_at FROM royan_qa_complaints WHERE resolved_at::date BETWEEN %s AND %s""", (a, b))
    days = [(r["resolved_at"].date() - r["received_on"]).days for r in resolved]
    on_time = sum(1 for r in resolved if not r["due_on"] or r["resolved_at"].date() <= r["due_on"])
    by_m = q(c, """SELECT m, SUM(received) AS received, SUM(resolved) AS resolved FROM (
                     SELECT to_char(received_on, 'YYYY-MM') AS m, 1 AS received, 0 AS resolved FROM royan_qa_complaints
                     WHERE received_on BETWEEN %(a)s AND %(b)s
                     UNION ALL SELECT to_char(resolved_at, 'YYYY-MM'), 0, 1 FROM royan_qa_complaints
                     WHERE resolved_at::date BETWEEN %(a)s AND %(b)s) x GROUP BY 1""", {"a": a, "b": b})
    from src.services.qa_dashboard import CHANNELS
    tally = lambda key, labels: sorted([{"label": labels.get(k, k) if labels else _dept(k), "n": n}
                                        for k, n in _tally_raw(rows, key).items()], key=lambda x: -x["n"])
    return {"received": len(rows), "high": sum(1 for r in rows if r["severity"] == "high"), "resolved": len(resolved),
            "open_now": open_now["n"], "overdue_now": open_now["overdue"],
            "avg_days_to_resolve": round(sum(days) / len(days), 1) if days else None,
            "resolved_on_time": _rate(on_time, len(resolved)),
            "months": _series(months, by_m, ["received", "resolved"]),
            "by_category": tally("category", CATEGORIES), "by_channel": tally("channel", CHANNELS),
            "by_department": tally("department", None)[:12]}


def _tally_raw(rows, key) -> Dict[Any, int]:
    out: Dict[Any, int] = defaultdict(int)
    for r in rows:
        out[r[key]] += 1
    return dict(out)


_PUNCTUALITY = """
WITH s AS (
  SELECT sh.id, sh.staff_id, sh.shift_date, sh.start_time, sh.status, COALESCE(NULLIF(sh.department, ''), st.department) AS department,
         st.full_name, (sh.shift_date + sh.start_time) AS starts
  FROM royan_staff_shifts sh JOIN royan_staff st ON st.id = sh.staff_id
  WHERE sh.shift_date BETWEEN %(a)s AND %(b)s AND sh.status <> 'swapped'
)
SELECT s.*, ci.first_in
FROM s LEFT JOIN LATERAL (
  SELECT MIN(ts.started_at AT TIME ZONE 'Africa/Lagos') AS first_in FROM staff_time_sessions ts
  JOIN royan_staff st2 ON st2.id = s.staff_id
  WHERE (ts.staff_id = s.staff_id OR ts.user_id = st2.user_id)
    AND ts.started_at AT TIME ZONE 'Africa/Lagos' BETWEEN s.starts - interval '3 hours' AND s.starts + interval '6 hours'
) ci ON true
"""


def punctuality(c, a, b) -> Dict[str, Any]:
    t = today()
    rows = q(c, _PUNCTUALITY, {"a": a, "b": min(b, t)})
    out = []
    for r in rows:
        if r["first_in"]:
            late = (r["first_in"] - r["starts"]).total_seconds() / 60
            state = "late" if late > LATE_MINUTES else "on_time"
        elif r["status"] == "missed" or r["shift_date"] < t:
            state, late = "missed", None
        else:
            continue  # today's shift, not clocked in yet
        out.append({**r, "state": state, "minutes_late": round(late) if late and late > 0 else 0})
    n = len(out)
    on = sum(1 for r in out if r["state"] == "on_time")
    by_d: Dict[str, Dict[str, int]] = defaultdict(lambda: {"shifts": 0, "on_time": 0, "late": 0, "missed": 0})
    by_p: Dict[str, Dict[str, Any]] = {}
    for r in out:
        d = by_d[_dept(r["department"])]
        d["shifts"] += 1
        d[r["state"]] += 1
        p = by_p.setdefault(str(r["staff_id"]), {"staff_id": str(r["staff_id"]), "name": r["full_name"], "department": _dept(r["department"]),
                                                  "shifts": 0, "late": 0, "missed": 0, "minutes_late": 0})
        p["shifts"] += 1
        if r["state"] != "on_time":
            p[r["state"]] += 1
        p["minutes_late"] += r["minutes_late"] if r["state"] == "late" else 0
    return {"shifts": n, "on_time": on, "late": sum(1 for r in out if r["state"] == "late"),
            "missed": sum(1 for r in out if r["state"] == "missed"), "rate": _rate(on, n), "late_after_minutes": LATE_MINUTES,
            "by_department": sorted([{"department": k, **v, "rate": _rate(v["on_time"], v["shifts"])} for k, v in by_d.items()],
                                    key=lambda x: (x["rate"] if x["rate"] is not None else 101)),
            "people": sorted([p for p in by_p.values() if p["late"] + p["missed"] >= 2], key=lambda x: -(x["late"] + x["missed"]))[:25],
            "rota_in_use": bool(q1(c, "SELECT 1 FROM royan_staff_shifts LIMIT 1")),
            "clock_in_use": bool(q1(c, "SELECT 1 FROM staff_time_sessions LIMIT 1"))}


def staff_compliance(c, a, b, months) -> Dict[str, Any]:
    obs = q(c, """SELECT o.*, COALESCE(s.full_name, o.staff_name) AS name FROM royan_qa_staff_observations o
                  LEFT JOIN royan_staff s ON s.id = o.staff_id WHERE o.observed_on BETWEEN %s AND %s""", (a, b))
    cats = []
    for k, label in OBS_CATEGORIES.items():
        xs = [o for o in obs if o["category"] == k]
        if xs:
            good = sum(1 for o in xs if o["compliant"])
            cats.append({"key": k, "label": label, "observed": len(xs), "compliant": good, "rate": _rate(good, len(xs))})
    by_d: Dict[str, List[Any]] = defaultdict(list)
    for o in obs:
        by_d[_dept(o["department"])].append(o)
    depts = sorted([{"department": k, "observed": len(v), "compliant": sum(1 for o in v if o["compliant"]),
                     "rate": _rate(sum(1 for o in v if o["compliant"]), len(v))} for k, v in by_d.items()],
                   key=lambda x: x["rate"] if x["rate"] is not None else 101)
    by_m = defaultdict(lambda: {"observed": 0, "compliant": 0})
    for o in obs:
        x = by_m[f"{o['observed_on']:%Y-%m}"]
        x["observed"] += 1
        x["compliant"] += int(o["compliant"])
    people: Dict[str, Dict[str, Any]] = {}
    for o in obs:
        if o["compliant"]:
            continue
        key = str(o["staff_id"] or o["name"] or "?")
        p = people.setdefault(key, {"name": o["name"] or "Not named", "department": _dept(o["department"]), "n": 0, "categories": set(),
                                    "last": o["observed_on"]})
        p["n"] += 1
        p["categories"].add(OBS_CATEGORIES[o["category"]])
        p["last"] = max(p["last"], o["observed_on"])
    repeat = sorted([{**p, "categories": sorted(p["categories"])} for p in people.values() if p["n"] >= 2], key=lambda x: -x["n"])
    actions = _tally_raw([o for o in obs if not o["compliant"]], "action_taken")
    return {"observed": len(obs), "compliant": sum(1 for o in obs if o["compliant"]),
            "rate": _rate(sum(1 for o in obs if o["compliant"]), len(obs)), "categories": cats, "by_department": depts,
            "months": [{"month": m, **by_m[m], "rate": _rate(by_m[m]["compliant"], by_m[m]["observed"])} for m in months],
            "repeat": repeat, "actions": [{"label": ACTIONS[k], "n": n} for k, n in actions.items()],
            "punctuality": punctuality(c, a, b)}


def infection(c, a, b, months) -> Dict[str, Any]:
    ev = q(c, """SELECT event_type, healthcare_associated, pathogen, ward, antibiotic_resistant, onset_date, outcome
                 FROM royan_infection_control WHERE onset_date BETWEEN %s AND %s""", (a, b))
    by_m = defaultdict(lambda: {"events": 0, "hai": 0})
    for e in ev:
        x = by_m[f"{e['onset_date']:%Y-%m}"]
        x["events"] += 1
        x["hai"] += int(e["healthcare_associated"])
    # hand hygiene, seen two ways: checklist items about hand hygiene in submitted inspections, and observations
    hh = q1(c, """SELECT COUNT(*) FILTER (WHERE r->>'result'='pass') AS pass, COUNT(*) FILTER (WHERE r->>'result'='fail') AS fail
                  FROM royan_qa_inspections i, jsonb_array_elements(i.results) r
                  WHERE i.status='submitted' AND i.inspected_on BETWEEN %s AND %s
                    AND (r->>'text') ~* '(hand|sanitiser|soap)'""", (a, b))
    ipc = q1(c, """SELECT COUNT(*) AS n, ROUND(AVG(i.score), 1) AS avg_score FROM royan_qa_inspections i
                   JOIN royan_qa_checklists k ON k.id=i.checklist_id
                   WHERE i.status='submitted' AND k.code='ipc_spot' AND i.inspected_on BETWEEN %s AND %s""", (a, b))
    obs = q1(c, """SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE compliant) AS ok FROM royan_qa_staff_observations
                   WHERE category='hand_hygiene' AND observed_on BETWEEN %s AND %s""", (a, b))
    tally = lambda key: sorted([{"label": (k or "Not stated") if key != "ward" else _dept(k), "n": n}
                                for k, n in _tally_raw(ev, key).items()], key=lambda x: -x["n"])
    return {"events": len(ev), "hai": sum(1 for e in ev if e["healthcare_associated"]),
            "resistant": sum(1 for e in ev if e["antibiotic_resistant"]),
            "months": [{"month": m, **by_m[m]} for m in months],
            "by_type": tally("event_type"), "by_ward": tally("ward")[:12],
            "pathogens": [x for x in tally("pathogen") if x["label"] != "Not stated"][:10],
            "hand_hygiene": {"checked": (hh["pass"] or 0) + (hh["fail"] or 0), "passed": hh["pass"] or 0,
                             "rate": _rate(hh["pass"] or 0, (hh["pass"] or 0) + (hh["fail"] or 0)),
                             "observed": obs["n"], "observed_rate": _rate(obs["ok"], obs["n"])},
            "ipc_spot_checks": {"n": ipc["n"], "avg_score": float(ipc["avg_score"]) if ipc["avg_score"] is not None else None}}


# ---------------------------------------------------------------------------
# Department scorecards
# ---------------------------------------------------------------------------

def _rag_high(v: Optional[float], key: str) -> Optional[str]:
    if v is None:
        return None
    g, am = RAG[key]
    return "green" if v >= g else "amber" if v >= am else "red"


def _rag_count(n: int, red_at: int = 1, amber_at: Optional[int] = None) -> str:
    if n >= red_at:
        return "red"
    if amber_at is not None and n >= amber_at:
        return "amber"
    return "green"


def scorecards(c, a, b) -> Dict[str, Any]:
    t = today()
    D: Dict[str, Dict[str, Any]] = {}

    def row(name):
        k = _dept(name)
        return D.setdefault(k.lower(), {"department": k})

    for r in q(c, """SELECT COALESCE(department, area) AS d, COUNT(*) AS n, AVG(score) AS avg FROM royan_qa_inspections
                     WHERE status='submitted' AND inspected_on BETWEEN %s AND %s GROUP BY 1""", (a, b)):
        x = row(r["d"])
        x["inspections"] = r["n"]
        x["inspection_score"] = round(float(r["avg"]), 1) if r["avg"] is not None else None
    for r in q(c, """SELECT COALESCE(department, area) AS d, COUNT(*) AS n, COUNT(*) FILTER (WHERE due_on < %s) AS overdue
                     FROM royan_qa_findings WHERE status='open' GROUP BY 1""", (t,)):
        x = row(r["d"])
        x["findings_open"], x["findings_overdue"] = r["n"], r["overdue"]
    for r in q(c, """SELECT ward AS d, COUNT(*) AS n, COUNT(*) FILTER (WHERE severity IN ('major','sentinel')) AS serious
                     FROM royan_incident_reports WHERE incident_date BETWEEN %s AND %s GROUP BY 1""", (a, b)):
        x = row(r["d"])
        x["incidents"], x["incidents_serious"] = r["n"], r["serious"]
    for r in q(c, """SELECT department AS d, COUNT(*) FILTER (WHERE received_on BETWEEN %s AND %s) AS n,
                            COUNT(*) FILTER (WHERE status IN ('open','investigating') AND due_on < %s) AS overdue
                     FROM royan_qa_complaints GROUP BY 1""", (a, b, t)):
        if r["n"] or r["overdue"]:
            x = row(r["d"])
            x["complaints"], x["complaints_overdue"] = r["n"], r["overdue"]
    for r in q(c, """SELECT department AS d, COUNT(*) AS n, COUNT(*) FILTER (WHERE compliant) AS ok FROM royan_qa_staff_observations
                     WHERE observed_on BETWEEN %s AND %s GROUP BY 1""", (a, b)):
        x = row(r["d"])
        x["observations"], x["staff_compliance"] = r["n"], _rate(r["ok"], r["n"])
    for p in punctuality(c, a, b)["by_department"]:
        x = row(p["department"])
        x["shifts"], x["punctuality"] = p["shifts"], p["rate"]
    for r in q(c, """SELECT ward AS d, COUNT(*) FILTER (WHERE healthcare_associated) AS hai FROM royan_infection_control
                     WHERE onset_date BETWEEN %s AND %s GROUP BY 1""", (a, b)):
        if r["hai"]:
            row(r["d"])["hai"] = r["hai"]
    for r in q(c, """SELECT location AS d, COUNT(*) AS n, COUNT(*) FILTER (WHERE due_date < %s) AS overdue FROM royan_equipment_maintenance
                     WHERE status='pending' AND maintenance_type IN ('corrective','emergency') GROUP BY 1""", (t,)):
        x = row(r["d"])
        x["faults_open"], x["faults_overdue"] = r["n"], r["overdue"]

    out = []
    for x in D.values():
        g = lambda k: x.get(k) or 0
        rag = {
            "inspection_score": _rag_high(x.get("inspection_score"), "inspection_score"),
            "findings": _rag_count(g("findings_overdue"), 1, None) if "findings_open" in x else None,
            "incidents": ("red" if g("incidents_serious") else "amber" if g("incidents") else "green") if "incidents" in x else None,
            "complaints": ("red" if g("complaints_overdue") else "amber" if g("complaints") else "green") if "complaints" in x else None,
            "staff_compliance": _rag_high(x.get("staff_compliance"), "staff_compliance"),
            "punctuality": _rag_high(x.get("punctuality"), "punctuality"),
            "hai": "red" if g("hai") else None,
            "faults": ("amber" if g("faults_overdue") else "green") if "faults_open" in x else None,
        }
        rag = {k: v for k, v in rag.items() if v}
        worst = "red" if "red" in rag.values() else "amber" if "amber" in rag.values() else "green" if rag else None
        out.append({**x, "rag": rag, "overall": worst,
                    "reasons": [REASON[k] for k, v in rag.items() if v == worst and worst != "green"]})
    order = {"red": 0, "amber": 1, "green": 2, None: 3}
    out.sort(key=lambda x: (order[x["overall"]], x["department"] == "Not stated", x["department"]))
    return {"departments": out, "thresholds": {"inspection_score": RAG["inspection_score"], "staff_compliance": RAG["staff_compliance"],
                                               "punctuality": RAG["punctuality"]}}


REASON = {"inspection_score": "inspection score", "findings": "overdue inspection findings", "incidents": "incidents",
          "complaints": "complaints", "staff_compliance": "staff compliance", "punctuality": "punctuality",
          "hai": "hospital-acquired infections", "faults": "overdue repairs"}


def overview(frm: Optional[dt.date] = None, to: Optional[dt.date] = None) -> Dict[str, Any]:
    a, b = period(frm, to)
    months = _months(a, b)
    with tx() as c:
        return {"from": a, "to": b, "months": months,
                "incidents": incidents(c, a, b, months), "maintenance": maintenance(c, a, b, months),
                "complaints": complaints(c, a, b, months), "staff": staff_compliance(c, a, b, months),
                "infection": infection(c, a, b, months), "scorecards": scorecards(c, a, b)}


def department_detail(department: str, frm: Optional[dt.date] = None, to: Optional[dt.date] = None,
                      show_complaints: bool = False) -> Dict[str, Any]:
    """What sits behind one department's scorecard."""
    a, b = period(frm, to)
    t = today()
    dn = None if department == "Not stated" else department
    m = "lower(COALESCE(NULLIF(trim({col}), ''), 'Not stated')) = lower(%(d)s)"
    p = {"a": a, "b": b, "d": department, "t": t}
    with tx() as c:
        ins = q(c, f"""SELECT id, ref, checklist_name, area, inspected_on, score, failed, critical_failed, inspector_name
                       FROM royan_qa_inspections WHERE status='submitted' AND inspected_on BETWEEN %(a)s AND %(b)s
                         AND {m.format(col="COALESCE(department, area)")} ORDER BY inspected_on DESC LIMIT 50""", p)
        fnd = q(c, f"""SELECT id, item_text, comment, area, severity, due_on, assigned_to, (due_on < %(t)s) AS overdue FROM royan_qa_findings
                       WHERE status='open' AND {m.format(col="COALESCE(department, area)")} ORDER BY due_on""", p)
        inc = q(c, f"""SELECT id::text AS id, category, severity, status, incident_date, left(description, 160) AS description
                       FROM royan_incident_reports WHERE incident_date BETWEEN %(a)s AND %(b)s AND {m.format(col="ward")}
                       ORDER BY incident_date DESC LIMIT 50""", p)
        cmp = q(c, f"""SELECT id, ref, category, severity, status, received_on, due_on, summary FROM royan_qa_complaints
                       WHERE (received_on BETWEEN %(a)s AND %(b)s OR status IN ('open','investigating'))
                         AND {m.format(col="department")} ORDER BY received_on DESC LIMIT 50""", p)
        obs = q(c, f"""SELECT o.observed_on, COALESCE(s.full_name, o.staff_name) AS name, o.category, o.compliant, o.details, o.action_taken
                       FROM royan_qa_staff_observations o LEFT JOIN royan_staff s ON s.id=o.staff_id
                       WHERE o.observed_on BETWEEN %(a)s AND %(b)s AND {m.format(col="o.department")}
                       ORDER BY o.observed_on DESC LIMIT 50""", p)
        flt = q(c, f"""SELECT id::text AS id, equipment_name, maintenance_type, description, due_date, (due_date < %(t)s) AS overdue
                       FROM royan_equipment_maintenance WHERE status='pending' AND maintenance_type IN ('corrective','emergency')
                         AND {m.format(col="location")} ORDER BY due_date""", p)
    for r in inc:
        r["category_label"] = INCIDENT_LABEL.get(r["category"], r["category"])
    for r in cmp:
        r["category_label"] = CATEGORIES.get(r["category"], r["category"])
        if not show_complaints:
            r["summary"] = "Details restricted to QA"
    for r in obs:
        r["category_label"] = OBS_CATEGORIES[r["category"]]
        r["action_label"] = ACTIONS[r["action_taken"]]
    return {"department": department, "from": a, "to": b, "inspections": ins, "findings": fnd, "incidents": inc,
            "complaints": cmp, "observations": obs, "faults": flt}


# ---------------------------------------------------------------------------
# Staff observations
# ---------------------------------------------------------------------------

def staff_search(term: str) -> List[Dict[str, Any]]:
    if len(term.strip()) < 2:
        return []
    with tx() as c:
        return q(c, """SELECT id::text AS id, full_name, department, designation, staff_number FROM royan_staff
                       WHERE COALESCE(is_active, true) AND (full_name ILIKE %s OR staff_number ILIKE %s)
                       ORDER BY full_name LIMIT 12""", (f"%{term.strip()}%", f"%{term.strip()}%"))


def observations(frm: Optional[dt.date] = None, to: Optional[dt.date] = None, department: Optional[str] = None,
                 category: Optional[str] = None, only_issues: bool = False) -> Dict[str, Any]:
    a, b = period(frm, to)
    where, args = ["o.observed_on BETWEEN %s AND %s"], [a, b]
    if department:
        where.append("o.department=%s")
        args.append(department)
    if category in OBS_CATEGORIES:
        where.append("o.category=%s")
        args.append(category)
    if only_issues:
        where.append("NOT o.compliant")
    with tx() as c:
        rows = q(c, f"""SELECT o.id, o.observed_on, o.staff_id::text AS staff_id, COALESCE(s.full_name, o.staff_name) AS name, o.department,
                               o.category, o.compliant, o.details, o.action_taken, o.observer_name, o.created_at
                        FROM royan_qa_staff_observations o LEFT JOIN royan_staff s ON s.id=o.staff_id
                        WHERE {' AND '.join(where)} ORDER BY o.observed_on DESC, o.id DESC LIMIT 500""", args)
    for r in rows:
        r["category_label"] = OBS_CATEGORIES[r["category"]]
        r["action_label"] = ACTIONS[r["action_taken"]]
    return {"from": a, "to": b, "rows": rows, "categories": OBS_CATEGORIES, "actions": ACTIONS}


def add_observation(user, body: Dict[str, Any]) -> Dict[str, Any]:
    cat = body.get("category")
    if cat not in OBS_CATEGORIES:
        raise QAError("Choose what was observed")
    if "compliant" not in body:
        raise QAError("Say whether it met the standard")
    compliant = bool(body["compliant"])
    action = body.get("action_taken") or "none"
    if action not in ACTIONS:
        raise QAError("Unknown action")
    details = (body.get("details") or "").strip()
    if not compliant and len(details) < 3:
        raise QAError("Say what was seen")
    try:
        day = dt.date.fromisoformat(str(body.get("observed_on"))[:10]) if body.get("observed_on") else today()
    except ValueError:
        raise QAError("Date must be YYYY-MM-DD")
    if day > today():
        raise QAError("The date cannot be in the future")
    with tx() as c:
        staff = None
        if body.get("staff_id"):
            staff = q1(c, "SELECT id::text AS id, full_name, department FROM royan_staff WHERE id::text=%s", (str(body["staff_id"]),))
            if not staff:
                raise QAError("Staff member not found")
        name = (staff or {}).get("full_name") or (body.get("staff_name") or "").strip() or None
        if not name and not (body.get("department") or "").strip():
            raise QAError("Give the staff member, or at least the department")
        dept = (body.get("department") or "").strip() or (staff or {}).get("department")
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_qa_staff_observations (observed_on, staff_id, staff_name, department, category, compliant, details,
                                                              action_taken, observer_id, observer_name)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
               (day, (staff or {}).get("id"), name, dept, cat, compliant, details or None, action, str(user.get("sub") or ""), who))
        if action in ("written_warning", "referred_hr"):
            _notify(c, ["hr"], f"Staff compliance: {name or dept} - {ACTIONS[action]}",
                    f"{OBS_CATEGORIES[cat]}: {details[:180]}", "/quality/monitoring?tab=staff", str(user.get("sub") or ""))
    return {"id": r["id"]}
