"""Policies and SOPs library (8.5; migration 288).

Every member of staff can read the active documents ("Access hospital policies and standard operating procedures").
Quality assurance (and admin, management) keep them: add a document as a draft, upload versions (the file is kept in the
database), publish it (active), retire it. Publishing sets the next review date (review_months on); QA is told once
when a review falls due (sweep). Where ack_required is set, staff confirm "I have read this" per version, and QA sees who
has and who has not.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.qa_dashboard import QAError, _event, _name, _notify, today

MANAGE_ROLES = {"admin", "quality_assurance", "management"}
KINDS = {"policy": "Policy", "sop": "SOP", "guideline": "Guideline", "protocol": "Protocol", "form": "Form"}
CATEGORIES = {"clinical": "Clinical care", "nursing": "Nursing", "pharmacy": "Pharmacy and medicines", "laboratory": "Laboratory",
              "radiology": "Radiology", "ipc": "Infection prevention", "patient_safety": "Patient safety", "patient_rights": "Patient rights",
              "health_safety": "Health and safety", "facility": "Facilities and equipment", "hr": "Human resources", "finance": "Finance",
              "it_data": "IT and data protection", "administration": "Administration", "other": "Other"}
MAX_FILE = 20 * 1024 * 1024
FILE_TYPES = {"application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "image/jpeg", "image/png"}
REVIEW_SOON = 30
LINK = "/quality/policies?policy={id}"


def _roles(user) -> set:
    return set(user.get("roles") or [])


def _manage(user) -> bool:
    return bool(MANAGE_ROLES & _roles(user))


def _need(user):
    if not _manage(user):
        raise QAError("Policies and SOPs are kept by quality assurance")


def _add_months(d: dt.date, m: int) -> dt.date:
    import calendar
    y, mo = divmod(d.month - 1 + m, 12)
    return dt.date(d.year + y, mo + 1, min(d.day, calendar.monthrange(d.year + y, mo + 1)[1]))


def _shape(r: Dict[str, Any], t: dt.date) -> Dict[str, Any]:
    rd = r.get("review_due")
    return {**r, "kind_label": KINDS[r["kind"]], "category_label": CATEGORIES.get(r.get("category") or "", r.get("category") or ""),
            "review_overdue": bool(r["status"] == "active" and rd and rd < t),
            "review_soon": bool(r["status"] == "active" and rd and t <= rd <= t + dt.timedelta(days=REVIEW_SOON))}


def library(user, status: str = "active", kind: str = "", category: str = "", department: str = "", search: str = "",
            review: str = "") -> Dict[str, Any]:
    t = today()
    manage = _manage(user)
    me = str(user.get("sub") or "")
    where, args = ["TRUE"], []
    if not manage or status == "active":
        where.append("p.status='active'")
    elif status in ("draft", "retired"):
        where.append("p.status=%s")
        args.append(status)
    if kind in KINDS:
        where.append("p.kind=%s")
        args.append(kind)
    if category:
        where.append("p.category=%s")
        args.append(category)
    if department.strip():
        where.append("(p.department ILIKE %s OR p.department IS NULL)")
        args.append(department.strip())
    if review == "due" and manage:
        where.append("p.status='active' AND p.review_due <= %s")
        args.append(t + dt.timedelta(days=REVIEW_SOON))
    if review == "unread":
        where.append("p.ack_required AND NOT EXISTS (SELECT 1 FROM royan_qa_policy_reads x WHERE x.policy_id=p.id AND x.version=p.version AND x.user_id::text=%s)")
        args.append(me)
    if search.strip():
        where.append("(p.title ILIKE %s OR p.ref ILIKE %s OR p.summary ILIKE %s OR p.body ILIKE %s)")
        args += [f"%{search.strip()}%"] * 4
    with tx() as c:
        rows = q(c, f"""SELECT p.id, p.ref, p.title, p.kind, p.category, p.department, p.owner_name, p.status, p.version, p.effective_from,
                               p.review_due, p.summary, p.ack_required, p.updated_at,
                               (SELECT v.filename FROM royan_qa_policy_versions v WHERE v.policy_id=p.id ORDER BY v.id DESC LIMIT 1) AS filename,
                               EXISTS (SELECT 1 FROM royan_qa_policy_reads x WHERE x.policy_id=p.id AND x.version=p.version AND x.user_id::text=%s) AS read_by_me,
                               (SELECT COUNT(*) FROM royan_qa_policy_reads x WHERE x.policy_id=p.id AND x.version=p.version) AS reads
                        FROM royan_qa_policies p WHERE {' AND '.join(where)}
                        ORDER BY p.title LIMIT 1000""", (me, *args))
        s = q1(c, """SELECT COUNT(*) FILTER (WHERE status='active') AS active, COUNT(*) FILTER (WHERE status='draft') AS drafts,
                            COUNT(*) FILTER (WHERE status='active' AND review_due < %(t)s) AS review_overdue,
                            COUNT(*) FILTER (WHERE status='active' AND review_due BETWEEN %(t)s AND %(t)s + %(soon)s) AS review_soon,
                            COUNT(*) FILTER (WHERE status='active' AND ack_required AND NOT EXISTS (SELECT 1 FROM royan_qa_policy_reads x
                                              WHERE x.policy_id=royan_qa_policies.id AND x.version=royan_qa_policies.version AND x.user_id::text=%(me)s)) AS unread_by_me
                     FROM royan_qa_policies""", {"t": t, "soon": REVIEW_SOON, "me": me})
    return {"rows": [_shape(r, t) for r in rows], "summary": s, "kinds": KINDS, "categories": CATEGORIES, "can_manage": manage}


def _ref(c, kind: str) -> str:
    prefix = {"policy": "POL", "sop": "SOP", "guideline": "GDL", "protocol": "PRT", "form": "FRM"}[kind]
    n = q1(c, "SELECT COUNT(*) AS n FROM royan_qa_policies WHERE ref LIKE %s", (prefix + "-%",))["n"]
    ref = f"{prefix}-{n + 1:03d}"
    while q1(c, "SELECT 1 AS x FROM royan_qa_policies WHERE ref=%s", (ref,)):
        n += 1
        ref = f"{prefix}-{n + 1:03d}"
    return ref


def _fields(body: Dict[str, Any], partial: bool) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    if not partial or "title" in body:
        title = (body.get("title") or "").strip()
        if len(title) < 3:
            raise QAError("Give the document a title")
        out["title"] = title[:250]
    if not partial or "kind" in body:
        if (body.get("kind") or "policy") not in KINDS:
            raise QAError("Unknown document type")
        out["kind"] = body.get("kind") or "policy"
    if "category" in body or not partial:
        cat = body.get("category") or None
        if cat and cat not in CATEGORIES:
            raise QAError("Unknown category")
        out["category"] = cat
    for k in ("department", "owner_name", "summary", "body"):
        if k in body or not partial:
            out[k] = (body.get(k) or "").strip() or None
    if "review_months" in body or not partial:
        m = int(body.get("review_months") or 24)
        if not 1 <= m <= 120:
            raise QAError("Review every 1 to 120 months")
        out["review_months"] = m
    if "ack_required" in body or not partial:
        out["ack_required"] = bool(body.get("ack_required"))
    return out


def create(user, body: Dict[str, Any], upload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    _need(user)
    f = _fields(body, False)
    _check_file(upload)
    with tx() as c:
        who = _name(c, user)
        ref = _ref(c, f["kind"])
        version = (body.get("version") or "").strip() or "1.0"
        r = q1(c, """INSERT INTO royan_qa_policies (ref, title, kind, category, department, owner_name, summary, body, review_months, ack_required,
                                                    version, status, created_by, created_by_name)
                     VALUES (%(ref)s,%(title)s,%(kind)s,%(category)s,%(department)s,%(owner_name)s,%(summary)s,%(body)s,%(review_months)s,
                             %(ack_required)s,%(version)s,'draft',%(by)s,%(who)s) RETURNING id""",
               {**f, "ref": ref, "version": version, "by": str(user.get("sub") or ""), "who": who})
        if upload:
            _store(c, r["id"], version, upload, "First version", user, who)
        _event(c, "policy", r["id"], "added as draft", f"{KINDS[f['kind']]} {ref}, version {version}", user, who)
    if body.get("publish"):
        return publish(user, r["id"], {"effective_from": body.get("effective_from")})
    return get(user, r["id"])


def _check_file(upload):
    if not upload:
        return
    if len(upload["data"]) > MAX_FILE:
        raise QAError("The file is over 20 MB")
    if upload["mime"] not in FILE_TYPES:
        raise QAError("Upload a PDF, Word or Excel file, or a photo")


def _store(c, pid, version, upload, note, user, who):
    ex(c, """INSERT INTO royan_qa_policy_versions (policy_id, version, file, filename, mime, size_bytes, change_note, uploaded_by, uploaded_by_name)
             VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
       (pid, version, upload["data"], upload["name"][:200], upload["mime"], len(upload["data"]), note, str(user.get("sub") or ""), who))


def get(user, pid: int) -> Dict[str, Any]:
    t = today()
    manage = _manage(user)
    me = str(user.get("sub") or "")
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_policies WHERE id=%s", (pid,))
        if not r or (r["status"] != "active" and not manage):
            raise QAError("Document not found")
        versions = q(c, """SELECT id, version, filename, mime, size_bytes, change_note, uploaded_by_name, uploaded_at
                           FROM royan_qa_policy_versions WHERE policy_id=%s ORDER BY id DESC""", (pid,))
        mine = q1(c, "SELECT read_at FROM royan_qa_policy_reads WHERE policy_id=%s AND version=%s AND user_id::text=%s", (pid, r["version"], me))
        out = _shape(r, t)
        out.update({"versions": versions if manage else versions[:1], "read_at": mine and mine["read_at"], "can_manage": manage})
        if manage:
            out["events"] = q(c, "SELECT action, note, by_name, at FROM royan_qa_events WHERE subject_type='policy' AND subject_id=%s ORDER BY at",
                              (str(pid),))
            out["reads"] = q(c, "SELECT name, read_at FROM royan_qa_policy_reads WHERE policy_id=%s AND version=%s ORDER BY read_at DESC",
                             (pid, r["version"]))
    return out


def file(user, pid: int, vid: Optional[int] = None) -> Optional[Dict[str, Any]]:
    with tx() as c:
        p = q1(c, "SELECT status FROM royan_qa_policies WHERE id=%s", (pid,))
        if not p or (p["status"] != "active" and not _manage(user)):
            return None
        if vid and not _manage(user):
            vid = None   # staff read the current version only
        return q1(c, f"""SELECT file AS data, filename AS name, mime FROM royan_qa_policy_versions WHERE policy_id=%s AND file IS NOT NULL
                         {'AND id=%s' if vid else ''} ORDER BY id DESC LIMIT 1""", (pid, vid) if vid else (pid,))


def update(user, pid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    _need(user)
    f = _fields(body, True)
    if not f:
        raise QAError("Nothing changed")
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_policies WHERE id=%s FOR UPDATE", (pid,))
        if not r:
            raise QAError("Document not found")
        changed = [k.replace("_", " ") for k, v in f.items() if v != r[k]]
        if not changed:
            raise QAError("Nothing changed")
        sets = ", ".join(f"{k}=%({k})s" for k in f)
        extra = ""
        if "review_months" in f and r["status"] == "active" and f["review_months"] != r["review_months"]:
            extra = ", review_due=%(due)s, review_notified_at=NULL"
        ex(c, f"UPDATE royan_qa_policies SET {sets}{extra}, updated_at=now() WHERE id=%(id)s",
           {**f, "id": pid, "due": _add_months(r["effective_from"] or today(), f.get("review_months") or 24)})
        _event(c, "policy", pid, "edited", "Changed " + ", ".join(changed), user, _name(c, user))
    return get(user, pid)


def new_version(user, pid: int, body: Dict[str, Any], upload: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """A revised document. If the document is active, the new version is published at once (staff read it from now, and
    anyone who must confirm reading it is asked again); a draft stays a draft."""
    _need(user)
    version = (body.get("version") or "").strip()
    note = (body.get("change_note") or "").strip()
    if not version:
        raise QAError("Give the new version number")
    if len(note) < 3:
        raise QAError("Say what changed")
    if not upload and not body.get("body"):
        raise QAError("Upload the revised file or paste the revised text")
    _check_file(upload)
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_policies WHERE id=%s FOR UPDATE", (pid,))
        if not r:
            raise QAError("Document not found")
        if r["status"] == "retired":
            raise QAError("This document is retired")
        if version == r["version"] or q1(c, "SELECT 1 AS x FROM royan_qa_policy_versions WHERE policy_id=%s AND version=%s", (pid, version)):
            raise QAError(f"Version {version} already exists")
        who = _name(c, user)
        if upload:
            _store(c, pid, version, upload, note, user, who)
        else:
            ex(c, """INSERT INTO royan_qa_policy_versions (policy_id, version, change_note, uploaded_by, uploaded_by_name)
                     VALUES (%s,%s,%s,%s,%s)""", (pid, version, note, str(user.get("sub") or ""), who))
        active = r["status"] == "active"
        t = today()
        ex(c, f"""UPDATE royan_qa_policies SET version=%s, body=COALESCE(%s, body), updated_at=now()
                  {", effective_from=%s, review_due=%s, review_notified_at=NULL, approved_by=%s, approved_at=now()" if active else ""}
                  WHERE id=%s""",
           (version, (body.get("body") or "").strip() or None, *((t, _add_months(t, r["review_months"]), who) if active else ()), pid))
        _event(c, "policy", pid, f"version {version}" + (" published" if active else " added"), note, user, who)
        if active and r["ack_required"]:
            _notify(c, ["*"], f"Updated {KINDS[r['kind']].lower()}: {r['title']}", f"Version {version} - please read it. {note[:150]}",
                    LINK.format(id=pid), str(user.get("sub") or ""))
    return get(user, pid)


def publish(user, pid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    _need(user)
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_policies WHERE id=%s FOR UPDATE", (pid,))
        if not r:
            raise QAError("Document not found")
        if r["status"] == "active":
            raise QAError("Already published")
        has = q1(c, "SELECT 1 AS x FROM royan_qa_policy_versions WHERE policy_id=%s AND file IS NOT NULL", (pid,))
        if not has and not (r["body"] or "").strip():
            raise QAError("Upload the document or paste its text before publishing")
        eff = dt.date.fromisoformat(str(body["effective_from"])[:10]) if body.get("effective_from") else today()
        who = _name(c, user)
        ex(c, """UPDATE royan_qa_policies SET status='active', effective_from=%s, review_due=%s, review_notified_at=NULL, approved_by=%s,
                 approved_at=now(), updated_at=now() WHERE id=%s""", (eff, _add_months(eff, r["review_months"]), who, pid))
        _event(c, "policy", pid, "published" if r["status"] == "draft" else "restored",
               f"Version {r['version']}, effective {eff:%d %b %Y}, review by {_add_months(eff, r['review_months']):%d %b %Y}", user, who)
        if r["ack_required"]:
            _notify(c, ["*"], f"New {KINDS[r['kind']].lower()}: {r['title']}", "Please read it and confirm.", LINK.format(id=pid),
                    str(user.get("sub") or ""))
    return get(user, pid)


def reviewed(user, pid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    """Reviewed with no change needed: the review date moves on."""
    _need(user)
    note = (body.get("note") or "").strip()
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_policies WHERE id=%s FOR UPDATE", (pid,))
        if not r or r["status"] != "active":
            raise QAError("Only a published document is reviewed")
        due = _add_months(today(), r["review_months"])
        ex(c, "UPDATE royan_qa_policies SET review_due=%s, review_notified_at=NULL, updated_at=now() WHERE id=%s", (due, pid))
        _event(c, "policy", pid, "reviewed - no change", (note + " · " if note else "") + f"next review {due:%d %b %Y}", user, _name(c, user))
    return get(user, pid)


def retire(user, pid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    _need(user)
    note = (body.get("note") or "").strip()
    if len(note) < 3:
        raise QAError("Say why it is retired (for example, replaced by another document)")
    with tx() as c:
        r = q1(c, "SELECT status FROM royan_qa_policies WHERE id=%s FOR UPDATE", (pid,))
        if not r or r["status"] == "retired":
            raise QAError("Document not found or already retired")
        ex(c, "UPDATE royan_qa_policies SET status='retired', updated_at=now() WHERE id=%s", (pid,))
        _event(c, "policy", pid, "retired", note, user, _name(c, user))
    return get(user, pid)


def acknowledge(user, pid: int) -> Dict[str, Any]:
    me = str(user.get("sub") or "")
    if not me:
        raise QAError("Sign in to confirm")
    with tx() as c:
        r = q1(c, "SELECT version, status FROM royan_qa_policies WHERE id=%s", (pid,))
        if not r or r["status"] != "active":
            raise QAError("Document not found")
        ex(c, """INSERT INTO royan_qa_policy_reads (policy_id, version, user_id, name) VALUES (%s,%s,%s,%s)
                 ON CONFLICT (policy_id, version, user_id) DO NOTHING""", (pid, r["version"], me, _name(c, user)))
    return get(user, pid)


def unread(user) -> List[Dict[str, Any]]:
    """For the workspace: published documents this person must confirm and has not."""
    with tx() as c:
        return q(c, """SELECT p.id, p.ref, p.title, p.kind, p.version, p.approved_at FROM royan_qa_policies p
                       WHERE p.status='active' AND p.ack_required AND NOT EXISTS (SELECT 1 FROM royan_qa_policy_reads x
                             WHERE x.policy_id=p.id AND x.version=p.version AND x.user_id::text=%s)
                       ORDER BY p.approved_at DESC NULLS LAST LIMIT 30""", (str(user.get("sub") or ""),))


def sweep() -> Dict[str, int]:
    """Once per review cycle: QA is told a published document is due for review (REVIEW_SOON days ahead)."""
    n = 0
    with tx() as c:
        for r in q(c, """UPDATE royan_qa_policies SET review_notified_at=now() WHERE status='active' AND review_notified_at IS NULL
                         AND review_due <= %s RETURNING id, ref, title, review_due""", (today() + dt.timedelta(days=REVIEW_SOON),)):
            _notify(c, ["quality_assurance"], f"Review due: {r['ref']} {r['title'][:80]}", f"Review by {r['review_due']:%d %b %Y}",
                    LINK.format(id=r["id"]), None)
            n += 1
    return {"policies": n}
