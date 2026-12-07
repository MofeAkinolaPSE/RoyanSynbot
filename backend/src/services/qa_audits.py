"""Internal quality audits (8.5). Extends royan_facility_audits (migration 288).

Plan an audit from a template (its criteria are copied onto the audit, and can be changed for that audit), conduct it by
grading each criterion with the evidence, then complete it: every criterion graded, evidence for each non-conformity.
The score is the share of applicable criteria that conform (an observation conforms, with room to improve). Each
non-conformity can raise a corrective action (qa_capa, source 'audit', item = the criterion). A completed audit can be
written up in the report library (report_subjects 'audit').

Audits scheduled the old way on Audits & Maintenance have no criteria; they open here read-only with their text.
"""
from __future__ import annotations

import datetime as dt
import json
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.qa_dashboard import QAError, _event, _name, _notify, today

MANAGE_ROLES = {"admin", "quality_assurance", "management"}
AUDIT_ROLES = MANAGE_ROLES | {"ops"}
GRADES = {"conforms": "Conforms", "observation": "Observation", "minor": "Minor non-conformity", "major": "Major non-conformity",
          "na": "Not applicable"}
TYPES = {"quality": "Quality", "documentation": "Documentation", "medication": "Medication", "patient_safety": "Patient safety",
         "ipc": "Infection prevention", "patient_rights": "Consent and patient rights", "facility": "Facility", "clinical": "Clinical",
         "other": "Other"}
RISK = ("low", "medium", "high", "critical")
LINK = "/quality/audits?audit={id}"


def _roles(user) -> set:
    return set(user.get("roles") or [])


def _criteria(raw) -> List[Dict[str, Any]]:
    out, seen = [], set()
    for i, c in enumerate(raw or []):
        text = (c.get("text") or "").strip()
        if not text:
            continue
        cid = str(c.get("id") or "").strip() or f"c{i + 1}"
        while cid in seen:
            cid += "x"
        seen.add(cid)
        out.append({"id": cid, "section": (c.get("section") or "").strip() or "General", "text": text[:400],
                    "reference": (c.get("reference") or "").strip()[:120]})
    return out


# ---------------------------------------------------------------------------
# Templates
# ---------------------------------------------------------------------------

def templates(include_inactive: bool = False) -> List[Dict[str, Any]]:
    with tx() as c:
        return q(c, "SELECT * FROM royan_qa_audit_templates WHERE %s OR active ORDER BY name", (include_inactive,))


def save_template(user, tid: Optional[int], body: Dict[str, Any]) -> Dict[str, Any]:
    if not MANAGE_ROLES & _roles(user):
        raise QAError("Audit templates are kept by quality assurance")
    name = (body.get("name") or "").strip()
    crit = _criteria(body.get("criteria"))
    if len(name) < 3:
        raise QAError("Name the template")
    if not crit:
        raise QAError("Add at least one criterion")
    typ = body.get("audit_type") or "quality"
    if typ not in TYPES:
        raise QAError("Unknown audit type")
    with tx() as c:
        if tid:
            r = q1(c, """UPDATE royan_qa_audit_templates SET name=%s, audit_type=%s, description=%s, criteria=%s::jsonb,
                         active=%s, updated_at=now() WHERE id=%s RETURNING *""",
                   (name, typ, (body.get("description") or "").strip() or None, json.dumps(crit), bool(body.get("active", True)), tid))
            if not r:
                raise QAError("Template not found")
        else:
            r = q1(c, """INSERT INTO royan_qa_audit_templates (name, audit_type, description, criteria, created_by)
                         VALUES (%s,%s,%s,%s::jsonb,%s) RETURNING *""",
                   (name, typ, (body.get("description") or "").strip() or None, json.dumps(crit), str(user.get("sub") or "")))
    return r


# ---------------------------------------------------------------------------
# Register
# ---------------------------------------------------------------------------

def _shape(r: Dict[str, Any], t: dt.date) -> Dict[str, Any]:
    done = r["status"] == "completed"
    crit = r.get("criteria") or []
    res = r.get("results") or {}
    graded = sum(1 for c in crit if (res.get(c["id"]) or {}).get("grade"))
    return {**{k: v for k, v in r.items() if k not in ("criteria", "results")},
            "id": str(r["id"]), "auditor_user_id": str(r["auditor_user_id"]) if r.get("auditor_user_id") else None,
            "type_label": TYPES.get(r.get("audit_type") or "", "Facility"), "structured": bool(crit),
            "criteria_count": len(crit), "graded": graded,
            "nonconformities": (r.get("minor_nc") or 0) + (r.get("major_nc") or 0),
            "overdue": bool(not done and r["scheduled_date"] and r["scheduled_date"] < t)}


def audits(status: str = "open", year: Optional[int] = None, search: str = "", department: str = "") -> Dict[str, Any]:
    t = today()
    where, args = ["TRUE"], []
    if status == "open":
        where.append("a.status <> 'completed'")
    elif status == "overdue":
        where.append("a.status <> 'completed' AND a.scheduled_date < %s")
        args.append(t)
    elif status in ("scheduled", "in_progress", "completed"):
        where.append("a.status=%s")
        args.append(status)
    if year:
        where.append("EXTRACT(year FROM a.scheduled_date)=%s")
        args.append(year)
    if department.strip():
        where.append("a.department ILIKE %s")
        args.append(department.strip())
    if search.strip():
        where.append("(a.ref ILIKE %s OR a.audit_title ILIKE %s OR a.department ILIKE %s OR a.auditor_name ILIKE %s)")
        args += [f"%{search.strip()}%"] * 4
    y = year or t.year
    with tx() as c:
        rows = q(c, f"""SELECT a.*, (SELECT COUNT(*) FROM royan_qa_capas k WHERE k.source_type='audit' AND k.source_id=a.id::text) AS capas,
                               (SELECT COUNT(*) FROM royan_qa_capas k WHERE k.source_type='audit' AND k.source_id=a.id::text
                                  AND k.status IN ('open','in_progress','completed')) AS capas_open
                        FROM royan_facility_audits a WHERE {' AND '.join(where)}
                        ORDER BY (a.status <> 'completed') DESC,
                                 CASE WHEN a.status <> 'completed' THEN a.scheduled_date END ASC,
                                 a.completed_at DESC NULLS LAST LIMIT 400""", args)
        s = q1(c, """SELECT COUNT(*) FILTER (WHERE EXTRACT(year FROM scheduled_date)=%(y)s) AS planned,
                            COUNT(*) FILTER (WHERE EXTRACT(year FROM scheduled_date)=%(y)s AND status='completed') AS completed,
                            COUNT(*) FILTER (WHERE status <> 'completed' AND scheduled_date < %(t)s) AS overdue,
                            COUNT(*) FILTER (WHERE status <> 'completed' AND scheduled_date BETWEEN %(t)s AND %(t)s + 30) AS next_30,
                            ROUND(AVG(score) FILTER (WHERE status='completed' AND completed_at >= %(t)s - 365), 1) AS avg_score,
                            COALESCE(SUM(major_nc) FILTER (WHERE status='completed' AND completed_at >= %(t)s - 365), 0) AS major_12m,
                            COALESCE(SUM(minor_nc) FILTER (WHERE status='completed' AND completed_at >= %(t)s - 365), 0) AS minor_12m
                     FROM royan_facility_audits""", {"y": y, "t": t})
    return {"rows": [_shape(r, t) for r in rows], "summary": {**s, "year": y}, "types": TYPES, "grades": GRADES}


def _auditor(c, body) -> Dict[str, Any]:
    uid = body.get("auditor_user_id")
    if uid:
        r = q1(c, """SELECT u.id::text AS id, COALESCE(s.full_name, u.email) AS name FROM royan_users u
                     LEFT JOIN royan_staff s ON s.user_id=u.id WHERE u.id::text=%s AND u.is_active""", (str(uid),))
        if not r:
            raise QAError("Auditor not found")
        return {"auditor_user_id": r["id"], "auditor_name": r["name"]}
    return {"auditor_user_id": None, "auditor_name": (body.get("auditor_name") or "").strip() or None}


def plan(user, body: Dict[str, Any]) -> Dict[str, Any]:
    if not AUDIT_ROLES & _roles(user):
        raise QAError("Audits are planned by quality assurance")
    title = (body.get("audit_title") or "").strip()
    if len(title) < 3:
        raise QAError("Name the audit")
    if not (body.get("department") or "").strip():
        raise QAError("Say which department or area is audited")
    try:
        when = dt.date.fromisoformat(str(body.get("scheduled_date"))[:10])
    except (TypeError, ValueError):
        raise QAError("Choose the date")
    risk = body.get("risk_level") or "medium"
    if risk not in RISK:
        raise QAError("Unknown risk level")
    with tx() as c:
        crit, typ = _criteria(body.get("criteria")), body.get("audit_type")
        if body.get("template_id"):
            tpl = q1(c, "SELECT * FROM royan_qa_audit_templates WHERE id=%s", (body["template_id"],))
            if not tpl:
                raise QAError("Template not found")
            crit = crit or tpl["criteria"]
            typ = typ or tpl["audit_type"]
        if not crit:
            raise QAError("Choose a template or add the criteria")
        typ = typ if typ in TYPES else "quality"
        aud = _auditor(c, body)
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_facility_audits (audit_title, department, scheduled_date, risk_level, status, audit_type, template_id,
                                                       scope, auditor_user_id, auditor_name, criteria, results)
                     VALUES (%s,%s,%s,%s,'scheduled',%s,%s,%s,%s,%s,%s::jsonb,'{}'::jsonb) RETURNING id""",
               (title[:200], body["department"].strip(), when, risk, typ, body.get("template_id") or None,
                (body.get("scope") or "").strip() or None, aud["auditor_user_id"], aud["auditor_name"], json.dumps(crit)))
        n = q1(c, "SELECT COUNT(*) AS n FROM royan_facility_audits WHERE ref LIKE %s", (f"AUD-{when:%Y}-%",))["n"]
        ref = f"AUD-{when:%Y}-{n + 1:04d}"
        while q1(c, "SELECT 1 AS x FROM royan_facility_audits WHERE ref=%s", (ref,)):
            n += 1
            ref = f"AUD-{when:%Y}-{n + 1:04d}"
        ex(c, "UPDATE royan_facility_audits SET ref=%s WHERE id=%s", (ref, r["id"]))
        _event(c, "audit", r["id"], "planned", f"{len(crit)} criteria · {when:%d %b %Y}" + (f" · auditor {aud['auditor_name']}" if aud["auditor_name"] else ""),
               user, who)
        if aud["auditor_user_id"] and aud["auditor_user_id"] != str(user.get("sub") or ""):
            _notify(c, [], f"Audit for you: {ref}", f"{title} - {when:%d %b %Y}", LINK.format(id=r["id"]), str(user.get("sub") or ""),
                    users=[aud["auditor_user_id"]])
    return {"id": str(r["id"]), "ref": ref}


def _load(c, aid: str, lock: bool = False) -> Dict[str, Any]:
    r = q1(c, "SELECT * FROM royan_facility_audits WHERE id::text=%s" + (" FOR UPDATE" if lock else ""), (str(aid),))
    if not r:
        raise QAError("Audit not found")
    return r


def _can_edit(user, r) -> bool:
    return bool(MANAGE_ROLES & _roles(user)) or (bool(r.get("auditor_user_id")) and str(r["auditor_user_id"]) == str(user.get("sub") or "")) \
        or ("ops" in _roles(user) and not r.get("auditor_user_id"))


def get(user, aid: str) -> Dict[str, Any]:
    t = today()
    with tx() as c:
        r = _load(c, aid)
        capas = q(c, """SELECT id, ref, title, status, owner_name, due_on, source_label, source_item FROM royan_qa_capas
                        WHERE source_type='audit' AND source_id=%s ORDER BY id""", (str(r["id"]),))
        events = q(c, "SELECT action, note, by_name, at FROM royan_qa_events WHERE subject_type='audit' AND subject_id=%s ORDER BY at",
                   (str(r["id"]),))
    out = _shape(r, t)
    crit = r.get("criteria") or []
    res = r.get("results") or {}
    out.update({"criteria": crit, "results": res, "capas": capas, "events": events,
                "can_edit": _can_edit(user, r) and r["status"] != "completed", "can_manage": bool(MANAGE_ROLES & _roles(user)),
                "nc_list": [{**cr, **res[cr["id"]], "grade_label": GRADES[res[cr["id"]]["grade"]],
                             "capa": next((k for k in capas if k.get("source_item") == cr["id"]), None)}
                            for cr in crit if (res.get(cr["id"]) or {}).get("grade") in ("minor", "major")]})
    return out


def save(user, aid: str, body: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as c:
        r = _load(c, aid, lock=True)
        if not _can_edit(user, r):
            raise QAError("Only the auditor and quality assurance can record this audit")
        if r["status"] == "completed":
            raise QAError("This audit is complete")
        crit = r.get("criteria") or []
        if "criteria" in body:
            if r["status"] != "scheduled" and not MANAGE_ROLES & _roles(user):
                raise QAError("Criteria can only be changed before the audit starts")
            crit = _criteria(body["criteria"])
            if not crit:
                raise QAError("Add at least one criterion")
        ids = {x["id"] for x in crit}
        res = {k: v for k, v in (r.get("results") or {}).items() if k in ids}
        for k, v in (body.get("results") or {}).items():
            if k not in ids:
                continue
            g = (v or {}).get("grade") or None
            if g and g not in GRADES:
                raise QAError("Unknown grade")
            res[k] = {"grade": g, "evidence": ((v or {}).get("evidence") or "").strip()[:2000]}
        sets = ["criteria=%s::jsonb", "results=%s::jsonb", "updated_at=now()"]
        args: List[Any] = [json.dumps(crit), json.dumps(res)]
        for k in ("scope", "summary", "recommendations", "auditor_name"):
            if k in body:
                sets.append(f"{k}=%s")
                args.append((body[k] or "").strip() or None)
        if "scheduled_date" in body and r["status"] == "scheduled":
            sets.append("scheduled_date=%s")
            args.append(dt.date.fromisoformat(str(body["scheduled_date"])[:10]))
        started = r["status"] == "scheduled" and any((v or {}).get("grade") for v in res.values())
        if started:
            sets += ["status='in_progress'", "started_at=now()"]
        ex(c, f"UPDATE royan_facility_audits SET {', '.join(sets)} WHERE id=%s", (*args, r["id"]))
        if started:
            _event(c, "audit", r["id"], "started", None, user, _name(c, user))
    return get(user, aid)


def _score(crit, res) -> Dict[str, Any]:
    n = {g: sum(1 for x in crit if (res.get(x["id"]) or {}).get("grade") == g) for g in GRADES}
    applicable = len(crit) - n["na"]
    score = round(100 * (n["conforms"] + n["observation"]) / applicable, 1) if applicable else None
    return {"n": n, "score": score}


def complete(user, aid: str, body: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as c:
        r = _load(c, aid, lock=True)
        if not _can_edit(user, r):
            raise QAError("Only the auditor and quality assurance can complete this audit")
        if r["status"] == "completed":
            raise QAError("This audit is already complete")
        crit, res = r.get("criteria") or [], r.get("results") or {}
        if not crit:
            raise QAError("This audit has no criteria - complete it on Audits & Maintenance")
        missing = [x for x in crit if not (res.get(x["id"]) or {}).get("grade")]
        if missing:
            raise QAError(f"{len(missing)} criterion(s) not graded yet")
        bare = [x for x in crit if (res.get(x["id"]) or {}).get("grade") in ("minor", "major", "observation")
                and len((res[x["id"]].get("evidence") or "").strip()) < 3]
        if bare:
            raise QAError(f"Write what was found for each non-conformity and observation ({len(bare)} without)")
        summary = (body.get("summary") or r.get("summary") or "").strip()
        if len(summary) < 10:
            raise QAError("Write a short summary of the audit")
        s = _score(crit, res)
        n = s["n"]
        lines = [f"{'MAJOR' if res[x['id']]['grade'] == 'major' else 'Minor'}: {x['text']} - {res[x['id']]['evidence']}"
                 for x in crit if res[x["id"]]["grade"] in ("major", "minor")]
        lines += [f"Observation: {x['text']} - {res[x['id']]['evidence']}" for x in crit if res[x["id"]]["grade"] == "observation"]
        who = _name(c, user)
        recs = (body.get("recommendations") if "recommendations" in body else r.get("recommendations")) or None
        ex(c, """UPDATE royan_facility_audits SET status='completed', completed_at=now(), completed_by=%s, started_at=COALESCE(started_at, now()),
                 score=%s, conforming=%s, observations=%s, minor_nc=%s, major_nc=%s, not_applicable=%s, summary=%s,
                 findings=%s, recommendations=%s, updated_at=now() WHERE id=%s""",
              (who, s["score"], n["conforms"], n["observation"], n["minor"], n["major"], n["na"], summary,
               "\n".join(lines) or "All criteria conform.", (recs or "").strip() or None, r["id"]))
        _event(c, "audit", r["id"], "completed",
               f"Score {s['score'] if s['score'] is not None else '-'}% · {n['major']} major, {n['minor']} minor non-conformity(ies), {n['observation']} observation(s)",
               user, who)
        title = f"{'High: ' if n['major'] else ''}Audit completed: {r['ref'] or r['audit_title']}"
        _notify(c, ["quality_assurance"] + (["management"] if n["major"] else []), title,
                f"{r['audit_title']} - {s['score']}%, {n['major']} major and {n['minor']} minor non-conformity(ies)",
                LINK.format(id=r["id"]), str(user.get("sub") or ""))
    return get(user, aid)


def reopen(user, aid: str, note: str) -> Dict[str, Any]:
    if not MANAGE_ROLES & _roles(user):
        raise QAError("Quality assurance reopens audits")
    if len((note or "").strip()) < 5:
        raise QAError("Say why it is being reopened")
    with tx() as c:
        r = _load(c, aid, lock=True)
        if r["status"] != "completed" or not r.get("criteria"):
            raise QAError("Only a completed audit with criteria can be reopened")
        ex(c, "UPDATE royan_facility_audits SET status='in_progress', completed_at=NULL, updated_at=now() WHERE id=%s", (r["id"],))
        _event(c, "audit", r["id"], "reopened", note, user, _name(c, user))
    return get(user, aid)


def delete(user, aid: str) -> None:
    if not MANAGE_ROLES & _roles(user):
        raise QAError("Quality assurance removes planned audits")
    with tx() as c:
        r = _load(c, aid, lock=True)
        if r["status"] != "scheduled" or any((v or {}).get("grade") for v in (r.get("results") or {}).values()):
            raise QAError("Only an audit that has not started can be removed")
        ex(c, "DELETE FROM royan_facility_audits WHERE id=%s", (r["id"],))
        ex(c, "DELETE FROM royan_qa_events WHERE subject_type='audit' AND subject_id=%s", (str(r["id"]),))


def criterion(aid: str, item: str) -> Optional[Dict[str, Any]]:
    """For a corrective action raised from one non-conformity."""
    with tx() as c:
        r = _load(c, aid)
    cr = next((x for x in (r.get("criteria") or []) if x["id"] == item), None)
    if not cr:
        return None
    res = (r.get("results") or {}).get(item) or {}
    return {"audit": r, "criterion": cr, "grade": res.get("grade"), "evidence": res.get("evidence")}


def sweep() -> Dict[str, int]:
    """Once per audit: QA is told when a planned audit passes its date without being completed."""
    n = 0
    with tx() as c:
        for r in q(c, """UPDATE royan_facility_audits SET overdue_notified_at=now() WHERE status <> 'completed' AND overdue_notified_at IS NULL
                         AND scheduled_date < %s RETURNING id, ref, audit_title, scheduled_date, auditor_user_id""", (today(),)):
            _notify(c, ["quality_assurance"], f"Overdue audit: {r['ref'] or r['audit_title']}",
                    f"{r['audit_title']} - planned for {r['scheduled_date']:%d %b}", LINK.format(id=r["id"]), None,
                    users=[str(r["auditor_user_id"])] if r["auditor_user_id"] else None)
            n += 1
    return {"audits": n}

