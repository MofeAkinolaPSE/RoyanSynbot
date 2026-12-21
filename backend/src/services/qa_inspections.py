"""Daily inspections (8.2): standard checklists, inspection rounds, inspections, findings, before-and-after photos.

How it works:
- A checklist is a list of items in sections; "critical" items are safety items.
- A round says which checklist is done where and how often (daily, weekly, monthly). A round with no inspection
  in its period is due; past its period it is overdue. Due rounds count in the dashboard's "Inspections due".
- An inspection answers every item pass / fail / not applicable, with a comment and "before" photos where useful.
  On submit it is scored (passed / (passed + failed)) and every failed item becomes a finding.
- A finding is followed until it is fixed (with what was done, and an "after" photo) and QA has checked the fix.
  Open findings count as pending issues on the dashboard.

Photos are shrunk on the phone before upload (about 1600 px, JPEG), and kept in the database with the inspection.
"""
from __future__ import annotations

import datetime as dt
import json
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.qa_dashboard import QAError, _event, _name, _notify, today

INSPECT_ROLES = {"admin", "quality_assurance", "ops", "management", "nurse"}
MANAGE_ROLES = {"admin", "quality_assurance"}
FREQ_DAYS = {"daily": 1, "weekly": 7, "monthly": 30}
FREQ_LABEL = {"daily": "Daily", "weekly": "Weekly", "monthly": "Monthly"}
AREA_TYPES = {"ward": "Ward", "toilet": "Toilet / washroom", "department": "Department", "theatre": "Theatre", "any": "Any area"}
RESULTS = ("pass", "fail", "na")
PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"}
MAX_PHOTO = 6 * 1024 * 1024
MAX_PHOTOS_PER_ITEM = 4
# a failed critical (safety) item is high priority and due the next day; anything else in three days
FINDING_DUE = {"high": 1, "medium": 3}


def _roles(user) -> set:
    return set(user.get("roles") or [])


def _manager(user) -> bool:
    return bool(MANAGE_ROLES & _roles(user))


# ---------------------------------------------------------------------------
# Checklists
# ---------------------------------------------------------------------------

def checklists(include_inactive: bool = False) -> Dict[str, Any]:
    with tx() as c:
        rows = q(c, f"""SELECT k.id, k.code, k.name, k.area_type, k.description, k.items, k.active, k.updated_at,
                               (SELECT COUNT(*) FROM royan_qa_rounds r WHERE r.checklist_id=k.id AND r.active) AS rounds,
                               (SELECT COUNT(*) FROM royan_qa_inspections i WHERE i.checklist_id=k.id AND i.status='submitted') AS inspections,
                               (SELECT COUNT(*) FROM royan_qa_inspections i WHERE i.checklist_id=k.id AND i.status='draft') AS in_progress
                        FROM royan_qa_checklists k {'' if include_inactive else 'WHERE k.active'} ORDER BY k.id""")
    return {"checklists": rows, "area_types": AREA_TYPES}


def _clean_items(items: Any, old: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    if not isinstance(items, list) or not items:
        raise QAError("A checklist needs at least one item")
    used = {str(i.get("id")) for i in (old or [])}
    out, seen = [], set()
    n = len(used)
    for it in items:
        text = str((it or {}).get("text") or "").strip()
        if not text:
            continue
        iid = str(it.get("id") or "").strip()
        if not iid or iid in seen:
            # a new item gets a new id, so past inspections' answers never move to a different question
            while True:
                n += 1
                iid = f"c{n:02d}"
                if iid not in used and iid not in seen:
                    break
        seen.add(iid)
        out.append({"id": iid, "section": str(it.get("section") or "General").strip()[:80], "text": text[:300],
                    "critical": bool(it.get("critical"))})
    if not out:
        raise QAError("A checklist needs at least one item")
    return out


def save_checklist(user, cid: Optional[int], body: Dict[str, Any]) -> Dict[str, Any]:
    name = str(body.get("name") or "").strip()
    with tx() as c:
        old = q1(c, "SELECT * FROM royan_qa_checklists WHERE id=%s", (cid,)) if cid else None
        if cid and not old:
            raise QAError("Checklist not found")
        if not name and not old:
            raise QAError("Give the checklist a name")
        items = _clean_items(body["items"], old["items"] if old else None) if "items" in body else (old or {}).get("items")
        if items is None:
            raise QAError("A checklist needs at least one item")
        area_type = body.get("area_type") or (old or {}).get("area_type") or "department"
        if area_type not in AREA_TYPES:
            raise QAError("Unknown area type")
        active = bool(body.get("active", True if not old else old["active"]))
        if old:
            ex(c, """UPDATE royan_qa_checklists SET name=%s, area_type=%s, description=%s, items=%s::jsonb, active=%s, updated_at=now()
                     WHERE id=%s""",
               (name or old["name"], area_type, body.get("description", old["description"]), json.dumps(items), active, cid))
            r = {"id": cid}
        else:
            r = q1(c, """INSERT INTO royan_qa_checklists (name, area_type, description, items, active, created_by)
                         VALUES (%s,%s,%s,%s::jsonb,%s,%s) RETURNING id""",
                   (name, area_type, body.get("description"), json.dumps(items), active, str(user.get("sub") or "")))
        _event(c, "checklist", r["id"], "edited" if old else "created", name or old["name"], user, _name(c, user))
    return {"id": r["id"]}


# ---------------------------------------------------------------------------
# Rounds - what is inspected where, and how often
# ---------------------------------------------------------------------------

_ROUNDS = """
SELECT r.id, r.checklist_id, k.name AS checklist, k.area_type, r.area, r.department, r.frequency, r.active, r.created_at,
       last.inspected_on AS last_on, last.score AS last_score, last.id AS last_id, last.inspector_name AS last_by,
       draft.id AS draft_id, draft.inspector_name AS draft_by
FROM royan_qa_rounds r JOIN royan_qa_checklists k ON k.id = r.checklist_id
LEFT JOIN LATERAL (SELECT i.id, i.inspected_on, i.score, i.inspector_name FROM royan_qa_inspections i
                   WHERE i.round_id = r.id AND i.status = 'submitted' ORDER BY i.inspected_on DESC, i.id DESC LIMIT 1) last ON true
LEFT JOIN LATERAL (SELECT i.id, i.inspector_name FROM royan_qa_inspections i
                   WHERE i.round_id = r.id AND i.status = 'draft' ORDER BY i.id DESC LIMIT 1) draft ON true
"""


def _round_due(r: Dict[str, Any], t: dt.date) -> Dict[str, Any]:
    period = FREQ_DAYS[r["frequency"]]
    lagos = (r["created_at"] + dt.timedelta(hours=1)).date()
    due = (r["last_on"] + dt.timedelta(days=period)) if r["last_on"] else lagos
    done_now = bool(r["last_on"] and r["last_on"] + dt.timedelta(days=period) > t)
    return {**r, "due_on": due, "done": done_now, "overdue": bool(r["active"] and not done_now and due < t),
            "is_due": bool(r["active"] and not done_now), "frequency_label": FREQ_LABEL[r["frequency"]]}


def rounds(include_inactive: bool = False) -> List[Dict[str, Any]]:
    t = today()
    with tx() as c:
        rows = q(c, _ROUNDS + ("" if include_inactive else " WHERE r.active") + " ORDER BY r.area, k.name")
    return [_round_due(r, t) for r in rows]


def due_rounds() -> List[Dict[str, Any]]:
    """For the dashboard: active rounds due today or overdue."""
    return [r for r in rounds() if r["is_due"]]


def add_round(user, body: Dict[str, Any]) -> Dict[str, Any]:
    area = str(body.get("area") or "").strip()
    if not area:
        raise QAError("Say where the inspection is done (the ward, toilet or department)")
    freq = body.get("frequency") or "daily"
    if freq not in FREQ_DAYS:
        raise QAError("Frequency must be daily, weekly or monthly")
    with tx() as c:
        k = q1(c, "SELECT id, name FROM royan_qa_checklists WHERE id=%s AND active", (body.get("checklist_id"),))
        if not k:
            raise QAError("Choose a checklist")
        if q1(c, "SELECT 1 FROM royan_qa_rounds WHERE checklist_id=%s AND lower(area)=lower(%s)", (k["id"], area)):
            raise QAError(f"{area} already has a {k['name'].lower()} round")
        r = q1(c, """INSERT INTO royan_qa_rounds (checklist_id, area, department, frequency, created_by) VALUES (%s,%s,%s,%s,%s)
                     RETURNING id""", (k["id"], area[:120], (body.get("department") or "").strip() or None, freq, str(user.get("sub") or "")))
        _event(c, "round", r["id"], "created", f"{k['name']} · {area} · {FREQ_LABEL[freq]}", user, _name(c, user))
    return {"id": r["id"]}


def update_round(user, rid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as c:
        r = q1(c, "SELECT * FROM royan_qa_rounds WHERE id=%s", (rid,))
        if not r:
            raise QAError("Round not found")
        freq = body.get("frequency", r["frequency"])
        if freq not in FREQ_DAYS:
            raise QAError("Frequency must be daily, weekly or monthly")
        active = bool(body.get("active", r["active"]))
        dept = body.get("department", r["department"])
        ex(c, "UPDATE royan_qa_rounds SET frequency=%s, active=%s, department=%s WHERE id=%s", (freq, active, dept or None, rid))
        _event(c, "round", rid, "edited", f"{FREQ_LABEL[freq]}{'' if active else ', stopped'}", user, _name(c, user))
    return {"id": rid}


# ---------------------------------------------------------------------------
# Inspections
# ---------------------------------------------------------------------------

def start(user, body: Dict[str, Any]) -> Dict[str, Any]:
    """Open a draft for a round (or for any checklist and area). An unfinished draft for the same round is reopened,
    so two people never fill in the same round twice.

    Started from the checklist, it belongs to the round of that checklist and place when there is one, so the round stops
    being due; `repeat` (daily, weekly, monthly) sets that round up on the way (quality, 21 Dec 2026)."""
    area, cid, repeat = str(body.get("area") or "").strip(), body.get("checklist_id"), body.get("repeat")
    if not body.get("round_id") and cid and area:
        find = "SELECT id FROM royan_qa_rounds WHERE checklist_id=%s AND lower(area)=lower(%s) AND active"
        with tx() as c:
            r = q1(c, find, (cid, area))
        if not r and repeat in FREQ_DAYS and _manager(user):
            r = add_round(user, {"checklist_id": cid, "area": area, "department": body.get("department"), "frequency": repeat})
        if r:
            body = {**body, "round_id": r["id"]}
    with tx() as c:
        rnd = None
        if body.get("round_id"):
            rnd = q1(c, "SELECT * FROM royan_qa_rounds WHERE id=%s AND active", (body["round_id"],))
            if not rnd:
                raise QAError("Round not found")
            d = q1(c, "SELECT id FROM royan_qa_inspections WHERE round_id=%s AND status='draft' ORDER BY id DESC LIMIT 1", (rnd["id"],))
            if d:
                return {"id": d["id"], "resumed": True}
        cid = rnd["checklist_id"] if rnd else body.get("checklist_id")
        k = q1(c, "SELECT * FROM royan_qa_checklists WHERE id=%s AND active", (cid,))
        if not k:
            raise QAError("Choose a checklist")
        area = rnd["area"] if rnd else str(body.get("area") or "").strip()
        if not area:
            raise QAError("Say where the inspection is being done")
        results = [{**it, "result": None, "comment": ""} for it in k["items"]]
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_qa_inspections (round_id, checklist_id, checklist_name, area, department, results,
                                                       inspector_id, inspector_name, inspected_on)
                     VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s) RETURNING id""",
               (rnd["id"] if rnd else None, k["id"], k["name"], area[:120],
                (rnd["department"] if rnd else (body.get("department") or "").strip()) or None,
                json.dumps(results), str(user.get("sub") or ""), who, today()))
    return {"id": r["id"], "resumed": False}


def _can_edit(user, ins) -> bool:
    return ins["inspector_id"] == str(user.get("sub") or "") or _manager(user)


def get(iid: int, user: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    with tx() as c:
        ins = q1(c, "SELECT * FROM royan_qa_inspections WHERE id=%s", (iid,))
        if not ins:
            raise QAError("Inspection not found")
        photos = q(c, """SELECT id, item_id, stage, finding_id, uploaded_by_name, created_at, size_bytes FROM royan_qa_photos
                         WHERE inspection_id=%s ORDER BY id""", (iid,))
        findings = q(c, "SELECT * FROM royan_qa_findings WHERE inspection_id=%s ORDER BY id", (iid,))
    t = today()
    return {**ins, "photos": photos, "findings": [_finding_shape(f, t) for f in findings],
            "can_edit": bool(user and ins["status"] == "draft" and _can_edit(user, ins))}


def _apply(results: List[Dict[str, Any]], answers: Any) -> List[Dict[str, Any]]:
    if not isinstance(answers, list):
        return results
    by = {str(a.get("id")): a for a in answers if isinstance(a, dict)}
    out = []
    for it in results:
        a = by.get(it["id"])
        if a is not None:
            res = a.get("result")
            if res not in RESULTS + (None, ""):
                raise QAError("Each answer is pass, fail or not applicable")
            it = {**it, "result": res or None, "comment": str(a.get("comment") or "")[:1000]}
        out.append(it)
    return out


def save(user, iid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as c:
        ins = q1(c, "SELECT * FROM royan_qa_inspections WHERE id=%s FOR UPDATE", (iid,))
        if not ins:
            raise QAError("Inspection not found")
        if ins["status"] != "draft":
            raise QAError("This inspection has been submitted and can no longer be changed")
        if not _can_edit(user, ins):
            raise QAError(f"This inspection is being done by {ins['inspector_name']}")
        results = _apply(ins["results"], body.get("results"))
        ex(c, "UPDATE royan_qa_inspections SET results=%s::jsonb, notes=%s, updated_at=now() WHERE id=%s",
           (json.dumps(results), body.get("notes", ins["notes"]), iid))
    return {"id": iid, "answered": sum(1 for r in results if r["result"]), "items": len(results)}


def submit(user, iid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as c:
        ins = q1(c, "SELECT * FROM royan_qa_inspections WHERE id=%s FOR UPDATE", (iid,))
        if not ins:
            raise QAError("Inspection not found")
        if ins["status"] != "draft":
            raise QAError("This inspection has already been submitted")
        if not _can_edit(user, ins):
            raise QAError(f"This inspection is being done by {ins['inspector_name']}")
        results = _apply(ins["results"], body.get("results"))
        missing = [r for r in results if not r["result"]]
        if missing:
            raise QAError(f"{len(missing)} item(s) not answered yet, e.g. \"{missing[0]['text']}\"")
        fails = [r for r in results if r["result"] == "fail"]
        no_comment = [r for r in fails if not r["comment"].strip()]
        if no_comment:
            raise QAError(f"Say what was wrong for each failed item, e.g. \"{no_comment[0]['text']}\"")
        passed = sum(1 for r in results if r["result"] == "pass")
        failed, na = len(fails), sum(1 for r in results if r["result"] == "na")
        score = round(100 * passed / (passed + failed), 1) if passed + failed else None
        crit = sum(1 for r in fails if r.get("critical"))
        notes = body.get("notes", ins["notes"])
        ref = f"INS-{ins['inspected_on']:%Y}-{iid:04d}"
        ex(c, """UPDATE royan_qa_inspections SET results=%s::jsonb, notes=%s, status='submitted', submitted_at=now(), score=%s,
                 passed=%s, failed=%s, not_applicable=%s, critical_failed=%s, ref=%s, updated_at=now() WHERE id=%s""",
           (json.dumps(results), notes, score, passed, failed, na, crit, ref, iid))
        t = today()
        for r in fails:
            sev = "high" if r.get("critical") else "medium"
            f = q1(c, """INSERT INTO royan_qa_findings (inspection_id, item_id, section, item_text, critical, comment, area, department,
                                                        severity, due_on)
                         VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                   (iid, r["id"], r.get("section"), r["text"], bool(r.get("critical")), r["comment"].strip(), ins["area"],
                    ins["department"], sev, t + dt.timedelta(days=FINDING_DUE[sev])))
            ex(c, "UPDATE royan_qa_photos SET finding_id=%s WHERE inspection_id=%s AND item_id=%s AND stage='before'",
               (f["id"], iid, r["id"]))
        who = _name(c, user)
        _event(c, "inspection", iid, "submitted",
               f"{ins['checklist_name']} · {ins['area']} · score {score if score is not None else '-'}% · {failed} finding(s)", user, who)
        if fails:
            # QA hears of every failed inspection; a failed safety item also goes to management
            _notify(c, ["quality_assurance"] + (["management"] if crit else []),
                    f"{'High: ' if crit else ''}{ins['area']}: {failed} finding(s) on the {ins['checklist_name'].lower()}",
                    "; ".join(r["text"] for r in fails[:3]) + (" …" if failed > 3 else ""),
                    f"/quality/inspections?inspection={iid}", str(user.get("sub") or ""))
    return {"id": iid, "ref": ref, "score": score, "passed": passed, "failed": failed, "not_applicable": na, "critical_failed": crit}


def delete_draft(user, iid: int) -> Dict[str, Any]:
    with tx() as c:
        ins = q1(c, "SELECT * FROM royan_qa_inspections WHERE id=%s", (iid,))
        if not ins:
            raise QAError("Inspection not found")
        if ins["status"] != "draft":
            raise QAError("A submitted inspection is kept; it cannot be deleted")
        if not _can_edit(user, ins):
            raise QAError("Only the inspector can discard this draft")
        ex(c, "DELETE FROM royan_qa_inspections WHERE id=%s", (iid,))
    return {"deleted": iid}


def inspections(date_from: Optional[dt.date] = None, date_to: Optional[dt.date] = None, area: Optional[str] = None,
                checklist_id: Optional[int] = None, limit: int = 300) -> Dict[str, Any]:
    t = today()
    a, b = date_from or t - dt.timedelta(days=30), date_to or t
    where, args = ["i.inspected_on BETWEEN %s AND %s"], [a, b]
    if area:
        where.append("i.area=%s")
        args.append(area)
    if checklist_id:
        where.append("i.checklist_id=%s")
        args.append(checklist_id)
    with tx() as c:
        rows = q(c, f"""SELECT i.id, i.ref, i.round_id, i.checklist_id, i.checklist_name, i.area, i.department, i.inspected_on, i.status,
                               i.score, i.passed, i.failed, i.not_applicable, i.critical_failed, i.inspector_name, i.submitted_at,
                               (SELECT COUNT(*) FROM royan_qa_photos p WHERE p.inspection_id=i.id) AS photos,
                               (SELECT COUNT(*) FROM royan_qa_findings f WHERE f.inspection_id=i.id AND f.status='open') AS open_findings
                        FROM royan_qa_inspections i WHERE {' AND '.join(where)}
                        ORDER BY i.inspected_on DESC, i.id DESC LIMIT %s""", (*args, min(int(limit), 1000)))
    done = [r for r in rows if r["status"] == "submitted"]
    scores = [float(r["score"]) for r in done if r["score"] is not None]
    return {"from": a, "to": b, "rows": rows,
            "summary": {"inspections": len(done), "average_score": round(sum(scores) / len(scores), 1) if scores else None,
                        "findings": sum(r["failed"] or 0 for r in done), "critical": sum(r["critical_failed"] or 0 for r in done)}}


def today_view(user) -> Dict[str, Any]:
    t = today()
    rs = rounds()
    with tx() as c:
        done = q(c, """SELECT id, ref, checklist_name, area, score, failed, critical_failed, inspector_name, submitted_at
                       FROM royan_qa_inspections WHERE status='submitted' AND inspected_on=%s ORDER BY submitted_at DESC""", (t,))
        drafts = q(c, """SELECT id, checklist_name, area, inspector_name, inspected_on, updated_at,
                                (SELECT COUNT(*) FROM jsonb_array_elements(results) e WHERE e->>'result' IS NOT NULL) AS answered,
                                jsonb_array_length(results) AS items
                         FROM royan_qa_inspections WHERE status='draft' ORDER BY updated_at DESC""")
        open_f = q1(c, "SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE due_on < %s) AS overdue, COUNT(*) FILTER (WHERE status='fixed') AS to_verify "
                       "FROM royan_qa_findings WHERE status IN ('open','fixed')", (t,))
    return {"date": t, "due": [r for r in rs if r["is_due"]], "rounds": len(rs), "done": done, "drafts": drafts,
            "findings": {"open": open_f["n"] - open_f["to_verify"], "overdue": open_f["overdue"], "to_verify": open_f["to_verify"]}}


# ---------------------------------------------------------------------------
# Photos
# ---------------------------------------------------------------------------

def add_photo(user, iid: int, item_id: Optional[str], stage: str, finding_id: Optional[int], content_type: str,
              data: bytes) -> Dict[str, Any]:
    ctype = (content_type or "").lower().split(";")[0].strip()
    if ctype not in PHOTO_TYPES:
        raise QAError("Upload a photo (JPEG, PNG, WEBP or HEIC)")
    if not data:
        raise QAError("The photo is empty")
    if len(data) > MAX_PHOTO:
        raise QAError("The photo is larger than 6 MB")
    if stage not in ("before", "after", "general"):
        raise QAError("Stage must be before, after or general")
    with tx() as c:
        ins = q1(c, "SELECT id, status, inspector_id, inspector_name, results FROM royan_qa_inspections WHERE id=%s", (iid,))
        if not ins:
            raise QAError("Inspection not found")
        if stage in ("before", "general"):
            if ins["status"] != "draft":
                raise QAError("Photos of what was found are taken during the inspection")
            if not _can_edit(user, ins):
                raise QAError(f"This inspection is being done by {ins['inspector_name']}")
            if item_id and item_id not in {r["id"] for r in ins["results"]}:
                raise QAError("Unknown checklist item")
            finding_id = None
        else:
            f = q1(c, "SELECT id, item_id, status FROM royan_qa_findings WHERE id=%s AND inspection_id=%s", (finding_id, iid))
            if not f:
                raise QAError("Finding not found")
            if f["status"] == "verified":
                raise QAError("This finding has been checked and closed")
            item_id = f["item_id"]
        n = q1(c, "SELECT COUNT(*) AS n FROM royan_qa_photos WHERE inspection_id=%s AND item_id IS NOT DISTINCT FROM %s AND stage=%s",
               (iid, item_id, stage))["n"]
        if n >= MAX_PHOTOS_PER_ITEM:
            raise QAError(f"Up to {MAX_PHOTOS_PER_ITEM} {stage} photos per item")
        r = q1(c, """INSERT INTO royan_qa_photos (inspection_id, finding_id, item_id, stage, content_type, size_bytes, content,
                                                  uploaded_by, uploaded_by_name)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id, item_id, stage, finding_id, created_at, size_bytes""",
               (iid, finding_id, item_id, stage, ctype, len(data), data, str(user.get("sub") or ""), _name(c, user)))
    return r


def photo(pid: int) -> Dict[str, Any]:
    with tx() as c:
        r = q1(c, "SELECT content, content_type FROM royan_qa_photos WHERE id=%s", (pid,))
    if not r:
        raise QAError("Photo not found")
    return r


def delete_photo(user, pid: int) -> Dict[str, Any]:
    with tx() as c:
        r = q1(c, """SELECT p.id, p.uploaded_by, p.stage, i.status, f.status AS fstatus FROM royan_qa_photos p
                     JOIN royan_qa_inspections i ON i.id=p.inspection_id LEFT JOIN royan_qa_findings f ON f.id=p.finding_id
                     WHERE p.id=%s""", (pid,))
        if not r:
            raise QAError("Photo not found")
        if r["uploaded_by"] != str(user.get("sub") or "") and not _manager(user):
            raise QAError("Only the person who took it can remove a photo")
        if (r["stage"] != "after" and r["status"] != "draft") or (r["stage"] == "after" and r["fstatus"] == "verified"):
            raise QAError("This photo is part of a submitted record and is kept")
        ex(c, "DELETE FROM royan_qa_photos WHERE id=%s", (pid,))
    return {"deleted": pid}


# ---------------------------------------------------------------------------
# Findings
# ---------------------------------------------------------------------------

F_STATUS = {"open": "Open", "fixed": "Fixed - to check", "verified": "Fixed and checked"}


def _finding_shape(f: Dict[str, Any], t: dt.date) -> Dict[str, Any]:
    return {**f, "status_label": F_STATUS[f["status"]], "overdue": bool(f["status"] == "open" and f["due_on"] and f["due_on"] < t)}


def findings(status: Optional[str] = "open", area: Optional[str] = None, search: str = "") -> Dict[str, Any]:
    t = today()
    where, args = ["TRUE"], []
    if status == "open":
        where.append("f.status IN ('open','fixed')")
    elif status in F_STATUS:
        where.append("f.status=%s")
        args.append(status)
    if area:
        where.append("f.area=%s")
        args.append(area)
    if search.strip():
        where.append("(f.item_text ILIKE %s OR f.comment ILIKE %s OR f.area ILIKE %s OR f.assigned_to ILIKE %s OR i.ref ILIKE %s)")
        args += [f"%{search.strip()}%"] * 5
    with tx() as c:
        rows = q(c, f"""SELECT f.*, i.ref AS inspection_ref, i.checklist_name, i.inspected_on, i.inspector_name,
                               (SELECT COUNT(*) FROM royan_qa_photos p WHERE p.finding_id=f.id AND p.stage='before') AS before_photos,
                               (SELECT COUNT(*) FROM royan_qa_photos p WHERE p.finding_id=f.id AND p.stage='after') AS after_photos
                        FROM royan_qa_findings f JOIN royan_qa_inspections i ON i.id=f.inspection_id
                        WHERE {' AND '.join(where)}
                        ORDER BY (f.status='open') DESC, f.severity='high' DESC, f.due_on, f.id LIMIT 500""", args)
        counts = q(c, "SELECT status, COUNT(*) AS n FROM royan_qa_findings GROUP BY 1")
    return {"rows": [_finding_shape(r, t) for r in rows], "counts": {r["status"]: r["n"] for r in counts}}


def update_finding(user, fid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    action = body.get("action")
    note = str(body.get("note") or "").strip()
    with tx() as c:
        f = q1(c, "SELECT f.*, i.inspector_id FROM royan_qa_findings f JOIN royan_qa_inspections i ON i.id=f.inspection_id "
                  "WHERE f.id=%s FOR UPDATE OF f", (fid,))
        if not f:
            raise QAError("Finding not found")
        who = _name(c, user)
        if action == "assign":
            to = str(body.get("assigned_to") or "").strip()
            if not to:
                raise QAError("Say who will fix it")
            due = body.get("due_on")
            try:
                due = dt.date.fromisoformat(str(due)[:10]) if due else f["due_on"]
            except ValueError:
                raise QAError("Due must be a date")
            ex(c, "UPDATE royan_qa_findings SET assigned_to=%s, due_on=%s, updated_at=now() WHERE id=%s", (to, due, fid))
            ev = f"To {to}, due {due:%d %b %Y}" + (f". {note}" if note else "")
        elif action == "fix":
            if f["status"] != "open":
                raise QAError("This finding is not open")
            if len(note) < 5:
                raise QAError("Say what was done to put it right")
            ex(c, "UPDATE royan_qa_findings SET status='fixed', fix_note=%s, fixed_at=now(), fixed_by=%s, updated_at=now() WHERE id=%s",
               (note, who, fid))
            ev = note
            # the inspector (or QA) checks the fix
            _notify(c, ["quality_assurance"], f"Fixed - please check: {f['item_text'][:80]} ({f['area']})", note[:200],
                    f"/quality/inspections?tab=findings&finding={fid}", str(user.get("sub") or ""), users=[f["inspector_id"]])
        elif action == "verify":
            if not _manager(user):
                raise QAError("Quality assurance checks the fix")
            if f["status"] != "fixed":
                raise QAError("Only a fixed finding can be checked")
            ex(c, "UPDATE royan_qa_findings SET status='verified', verified_at=now(), verified_by=%s, updated_at=now() WHERE id=%s",
               (who, fid))
            ev = note or None
        elif action == "reopen":
            if not _manager(user):
                raise QAError("Quality assurance reopens a finding")
            if f["status"] == "open":
                raise QAError("This finding is already open")
            if not note:
                raise QAError("Say why the fix is not good enough")
            ex(c, """UPDATE royan_qa_findings SET status='open', fixed_at=NULL, fixed_by=NULL, verified_at=NULL, verified_by=NULL,
                     updated_at=now() WHERE id=%s""", (fid,))
            ev = note
        elif action == "note":
            if not note:
                raise QAError("Write the note")
            ev = note
        else:
            raise QAError("Action must be assign, fix, verify, reopen or note")
        past = {"assign": "assigned", "fix": "fixed", "verify": "checked and closed", "reopen": "reopened", "note": "note added"}[action]
        _event(c, "finding", fid, past, ev, user, who)
    return finding(fid)


def finding(fid: int) -> Dict[str, Any]:
    with tx() as c:
        f = q1(c, """SELECT f.*, i.ref AS inspection_ref, i.checklist_name, i.inspected_on, i.inspector_name FROM royan_qa_findings f
                     JOIN royan_qa_inspections i ON i.id=f.inspection_id WHERE f.id=%s""", (fid,))
        if not f:
            raise QAError("Finding not found")
        photos = q(c, "SELECT id, stage, uploaded_by_name, created_at FROM royan_qa_photos WHERE finding_id=%s ORDER BY id", (fid,))
        events = q(c, "SELECT action, note, by_name, at FROM royan_qa_events WHERE subject_type='finding' AND subject_id=%s ORDER BY at",
                   (str(fid),))
    return {**_finding_shape(f, today()), "photos": photos, "events": events}


def areas() -> Dict[str, Any]:
    """Suggestions for where an inspection is done: wards, departments, and every area used before."""
    with tx() as c:
        wards = [r["name"] for r in q(c, "SELECT name FROM royan_wards WHERE COALESCE(is_active, true) ORDER BY name")]
        depts = [r["name"] for r in q(c, "SELECT name FROM royan_departments WHERE is_active ORDER BY name")]
        used = [r["area"] for r in q(c, "SELECT DISTINCT area FROM royan_qa_rounds UNION SELECT DISTINCT area FROM royan_qa_inspections")]
    seen, out = set(), []
    for a in wards + depts + used:
        if a and a.lower() not in seen:
            seen.add(a.lower())
            out.append(a)
    return {"areas": out, "wards": wards, "departments": depts}
