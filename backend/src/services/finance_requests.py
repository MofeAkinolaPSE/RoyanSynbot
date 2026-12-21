"""Requests to finance (8.7; migration 289): equipment and items, with the quotation attached (rec 152).

Anyone signed in can raise a request for their department ("could be anything": equipment, furniture, a part, supplies,
a service) with what is needed, why, how urgently, and the quotation(s). Finance - and management, admin - see every
request, and decide: approve (the amount and the quotation they went with), ask a question, or decline with a reason.
They then record the order / payment, and when it arrives the requester (or finance) marks it delivered. Both sides can
write on the request's thread at any time; the other side is told. Nothing is handed over on paper.

A request can start from the record that caused it - a repair job (with how often that item has been repaired), a
corrective action, an inspection finding or an audit - and those records show the requests raised from them.

  meta()                       choices for the form
  listing(user, ...)           the register + the figures at the top
  source(user, type, id)       prefill from a repair / CAPA / finding / audit
  for_source(user, type, id)   requests raised from that record
  create(user, body, uploads)  raise it (finance is told)
  get / update / add_file / file / delete_file
  act(user, id, body)          message, ask, reply, approve, reject, order, deliver, cancel
  sweep()                      finance is told once when a request has waited too long for a decision
  waiting(user)                workspace: what is waiting on this person
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.qa_dashboard import QAError, _name, _notify, today

log = logging.getLogger(__name__)

DECIDE_ROLES = {"finance", "management", "admin"}
VIEW_ALL_ROLES = DECIDE_ROLES | {"auditor", "ops", "quality_assurance"}
CATEGORIES = {"equipment": "Medical equipment", "repair": "Repair or replacement part", "furniture": "Furniture and fittings",
              "it": "Computers and IT", "supplies": "Consumables and supplies", "building": "Building and utilities",
              "service": "Service or contractor", "other": "Other"}
URGENCY = {"routine": "Routine", "urgent": "Urgent", "emergency": "Emergency"}
# how long a request may wait for a decision before finance is reminded (hours)
WAIT_HOURS = {"emergency": 4, "urgent": 24, "routine": 24 * 5}
STATUS = {"submitted": "Waiting for finance", "info_requested": "Finance asked a question", "approved": "Approved",
          "rejected": "Declined", "ordered": "Ordered / paid", "delivered": "Delivered", "cancelled": "Withdrawn"}
OPEN = ("submitted", "info_requested", "approved", "ordered")
FILE_KINDS = {"quotation": "Quotation", "invoice": "Invoice", "receipt": "Receipt", "delivery": "Delivery note",
              "photo": "Photo", "other": "Other"}
FILE_TYPES = {"application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "image/jpeg", "image/png", "image/webp"}
MAX_FILE = 10 * 1024 * 1024
MAX_FILES = 10
SOURCES = {"maintenance": "Repair job", "capa": "Corrective action", "finding": "Inspection finding", "audit": "Quality audit"}
LINK = "/requests?request={id}"


def _roles(user) -> set:
    return {str(r).lower() for r in (user.get("roles") or [])}


def _me(user) -> str:
    return str(user.get("sub") or "")


def can_decide(user) -> bool:
    return bool(DECIDE_ROLES & _roles(user))


def _view_all(user) -> bool:
    return bool(VIEW_ALL_ROLES & _roles(user))


def _money(v: Any) -> str:
    return f"₦{float(v or 0):,.0f}"


def _num(v: Any, label: str, minimum: float = 0) -> float:
    try:
        n = float(str(v).replace(",", "")) if v not in (None, "") else 0.0
    except ValueError:
        raise QAError(f"{label} must be a number")
    if n < minimum:
        raise QAError(f"{label} cannot be below {minimum:g}")
    return round(n, 2)


def _date(v: Any, label: str) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except ValueError:
        raise QAError(f"{label} is not a date")


def meta() -> Dict[str, Any]:
    return {"categories": CATEGORIES, "urgency": URGENCY, "statuses": STATUS, "file_kinds": FILE_KINDS, "sources": SOURCES,
            "max_file_mb": MAX_FILE // (1024 * 1024)}


# ---------------------------------------------------------------------------
# Reading
# ---------------------------------------------------------------------------

def _shape(r: Dict[str, Any], user=None) -> Dict[str, Any]:
    now = dt.datetime.now(dt.timezone.utc)
    waited = (now - r["created_at"]).total_seconds() / 3600 if r.get("created_at") else 0
    return {**r, "status_label": STATUS.get(r["status"], r["status"]), "category_label": CATEGORIES.get(r.get("category"), r.get("category")),
            "urgency_label": URGENCY.get(r["urgency"], r["urgency"]),
            "waiting_too_long": r["status"] == "submitted" and waited > WAIT_HOURS.get(r["urgency"], 120),
            "mine": bool(user and r["requested_by"] == _me(user))}


def _visible(user, r) -> bool:
    return _view_all(user) or r["requested_by"] == _me(user)


def _load(conn, rid: int, user, lock: bool = False) -> Dict[str, Any]:
    r = q1(conn, "SELECT * FROM royan_finance_requests WHERE id=%s" + (" FOR UPDATE" if lock else ""), (rid,))
    if not r or not _visible(user, r):
        raise QAError("Request not found")
    return r


def listing(user, scope: str = "", status: str = "open", department: str = "", search: str = "") -> Dict[str, Any]:
    """scope: mine | all (people who see every request default to all)."""
    me = _me(user)
    allv = _view_all(user)
    scope = scope if scope in ("mine", "all") else ("all" if allv else "mine")
    if scope == "all" and not allv:
        scope = "mine"
    where, args = ["TRUE"], []
    if scope == "mine":
        where.append("r.requested_by=%s"); args.append(me)
    if status == "open":
        where.append("r.status = ANY(%s)"); args.append(list(OPEN))
    elif status == "decide":
        where.append("r.status IN ('submitted','info_requested')")
    elif status in STATUS:
        where.append("r.status=%s"); args.append(status)
    if department:
        where.append("r.department=%s"); args.append(department)
    if search.strip():
        where.append("(r.ref ILIKE %s OR r.title ILIKE %s OR r.justification ILIKE %s OR r.supplier ILIKE %s OR r.requester_name ILIKE %s)")
        args += [f"%{search.strip()}%"] * 5
    base = "TRUE" if scope == "all" else "requested_by=%s"
    bargs = [] if scope == "all" else [me]
    m0 = today().replace(day=1)
    with tx() as c:
        rows = q(c, f"""SELECT r.id, r.ref, r.title, r.category, r.department, r.urgency, r.needed_by, r.estimated_total, r.approved_amount,
                              r.status, r.requested_by, r.requester_name, r.supplier, r.source_type, r.source_label, r.created_at, r.updated_at,
                              r.decided_at, r.ordered_at, r.delivered_at,
                              (SELECT COUNT(*) FROM royan_finance_request_files f WHERE f.request_id=r.id AND f.kind='quotation') AS quotations,
                              (SELECT e.by_finance FROM royan_finance_request_events e WHERE e.request_id=r.id ORDER BY e.at DESC, e.id DESC LIMIT 1) AS last_by_finance
                       FROM royan_finance_requests r WHERE {' AND '.join(where)}
                       ORDER BY CASE r.status WHEN 'submitted' THEN 0 WHEN 'info_requested' THEN 1 WHEN 'approved' THEN 2 WHEN 'ordered' THEN 3 ELSE 4 END,
                                CASE r.urgency WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, r.created_at DESC
                       LIMIT 500""", tuple(args))
        s = q1(c, f"""SELECT COUNT(*) FILTER (WHERE status='submitted') AS waiting,
                             COUNT(*) FILTER (WHERE status='info_requested') AS questions,
                             COUNT(*) FILTER (WHERE status='approved') AS to_order,
                             COUNT(*) FILTER (WHERE status='ordered') AS on_order,
                             COALESCE(SUM(estimated_total) FILTER (WHERE status IN ('submitted','info_requested')), 0) AS waiting_value,
                             COALESCE(SUM(approved_amount) FILTER (WHERE decided_at >= %s AND status IN ('approved','ordered','delivered')), 0) AS approved_month,
                             COUNT(*) FILTER (WHERE delivered_at >= %s) AS delivered_month
                      FROM royan_finance_requests WHERE {base}""", tuple([m0, m0] + bargs))
        depts = [r["department"] for r in q(c, f"SELECT DISTINCT department FROM royan_finance_requests WHERE {base} ORDER BY 1", tuple(bargs))]
    return {"scope": scope, "can_view_all": allv, "can_decide": can_decide(user), "rows": [_shape(r, user) for r in rows],
            "summary": {**s, "waiting_value": float(s["waiting_value"]), "approved_month": float(s["approved_month"])},
            "departments": depts}


def get(user, rid: int) -> Dict[str, Any]:
    with tx() as c:
        r = _load(c, rid, user)
        files = q(c, """SELECT id, kind, supplier, amount, filename, mime, size_bytes, uploaded_by, uploaded_by_name, uploaded_at
                        FROM royan_finance_request_files WHERE request_id=%s ORDER BY id""", (rid,))
        events = q(c, "SELECT id, action, note, by_name, by_finance, at FROM royan_finance_request_events WHERE request_id=%s ORDER BY at, id", (rid,))
    me, fin = _me(user), can_decide(user)
    mine = r["requested_by"] == me
    st = r["status"]
    return {**_shape(r, user), "files": [{**f, "kind_label": FILE_KINDS.get(f["kind"], f["kind"]),
                                          "can_delete": f["uploaded_by"] == me and st in ("submitted", "info_requested")} for f in files],
            "events": events, "source_link": _source_link(r["source_type"], r["source_id"]),
            "can": {"edit": mine and st in ("submitted", "info_requested"),
                    "reply": mine and st == "info_requested",
                    "decide": fin and st in ("submitted", "info_requested"),
                    "order": fin and st == "approved",
                    "deliver": (mine or fin) and st in ("approved", "ordered"),
                    "cancel": (mine or "admin" in _roles(user)) and st in ("submitted", "info_requested", "approved"),
                    "attach": (mine or fin) and st not in ("cancelled", "rejected"),
                    "message": st not in ("cancelled",)}}


def _source_link(t: Optional[str], i: Optional[str]) -> Optional[str]:
    if not t or not i:
        return None
    return {"maintenance": "/hospital/audits-maintenance?tab=maintenance", "capa": f"/quality/capa?capa={i}",
            "finding": f"/quality/inspections?finding={i}", "audit": f"/quality/audits?audit={i}"}.get(t)


def file(user, rid: int, fid: int) -> Dict[str, Any]:
    with tx() as c:
        _load(c, rid, user)
        f = q1(c, "SELECT file AS data, filename AS name, mime FROM royan_finance_request_files WHERE id=%s AND request_id=%s", (fid, rid))
    if not f:
        raise QAError("File not found")
    return {**f, "data": bytes(f["data"])}


# ---------------------------------------------------------------------------
# Starting from another record
# ---------------------------------------------------------------------------

def source(user, source_type: str, source_id: str) -> Dict[str, Any]:
    """Prefill a request from the record that caused it."""
    if source_type not in SOURCES:
        raise QAError("Unknown record type")
    with tx() as c:
        if source_type == "maintenance":
            m = q1(c, "SELECT * FROM royan_equipment_maintenance WHERE id::text=%s", (source_id,))
            if not m:
                raise QAError("Repair job not found")
            n = q1(c, """SELECT COUNT(*) AS n FROM royan_equipment_maintenance WHERE lower(equipment_name)=lower(%s)
                         AND maintenance_type IN ('corrective','emergency') AND created_at > now() - interval '12 months'""",
                   (m["equipment_name"],))["n"]
            label = f"{m['equipment_name']}" + (f" ({m['location']})" if m.get("location") else "")
            why = f"{m['equipment_name']}" + (f" at {m['location']}" if m.get("location") else "") + \
                  (f": {m['description']}" if m.get("description") else "") + \
                  (f". Repaired {n} times in the last 12 months." if n >= 2 else "")
            out = {"title": f"Replace / repair {m['equipment_name']}", "category": "repair", "department": m.get("location") or "",
                   "justification": why, "urgency": "urgent" if m["maintenance_type"] == "emergency" else "routine",
                   "items": [{"description": m["equipment_name"], "quantity": 1, "unit": "", "unit_cost": 0}], "repeat_repairs": n}
        elif source_type == "capa":
            k = q1(c, "SELECT * FROM royan_qa_capas WHERE id::text=%s", (source_id,))
            if not k:
                raise QAError("Corrective action not found")
            label = f"{k.get('ref') or 'CAPA'} {k['title']}"
            out = {"title": k["title"], "category": "equipment", "department": k.get("department") or "",
                   "justification": f"Needed for corrective action {k.get('ref') or ''}: {k.get('problem') or k['title']}".strip(),
                   "urgency": "urgent" if k.get("priority") in ("high", "critical") else "routine", "items": []}
        elif source_type == "finding":
            f = q1(c, "SELECT * FROM royan_qa_findings WHERE id::text=%s", (source_id,))
            if not f:
                raise QAError("Finding not found")
            label = f"{f['area']}: {f['item_text']}"
            out = {"title": f"For {f['area']}: {f['item_text']}"[:150], "category": "equipment", "department": f.get("department") or "",
                   "justification": f"Inspection finding at {f['area']}: {f['item_text']}. {f.get('comment') or ''}".strip(),
                   "urgency": "urgent" if f.get("severity") == "high" else "routine", "items": []}
        else:
            a = q1(c, "SELECT * FROM royan_facility_audits WHERE id::text=%s", (source_id,))
            if not a:
                raise QAError("Audit not found")
            label = f"{a.get('ref') or ''} {a['audit_title']}".strip()
            out = {"title": f"For audit: {a['audit_title']}"[:150], "category": "equipment", "department": a.get("department") or "",
                   "justification": f"Raised from audit {label}.", "urgency": "routine", "items": []}
        existing = q(c, """SELECT id, ref, title, status FROM royan_finance_requests WHERE source_type=%s AND source_id=%s
                           AND status <> 'cancelled' ORDER BY id""", (source_type, str(source_id)))
    return {**out, "source_type": source_type, "source_id": str(source_id), "source_label": label[:200],
            "existing": [{**e, "status_label": STATUS[e["status"]]} for e in existing]}


def for_source(user, source_type: str, source_id: str) -> List[Dict[str, Any]]:
    with tx() as c:
        rows = q(c, """SELECT id, ref, title, status, estimated_total, approved_amount, requested_by, created_at FROM royan_finance_requests
                       WHERE source_type=%s AND source_id=%s ORDER BY id""", (source_type, str(source_id)))
    return [{**r, "status_label": STATUS[r["status"]]} for r in rows if _view_all(user) or r["requested_by"] == _me(user)]


# ---------------------------------------------------------------------------
# Raising and editing
# ---------------------------------------------------------------------------

def _items(raw: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw, list):
        raise QAError("List what is needed")
    out = []
    for i, it in enumerate(raw, 1):
        if not isinstance(it, dict):
            continue
        desc = str(it.get("description") or "").strip()
        if not desc and not it.get("unit_cost"):
            continue
        if not desc:
            raise QAError(f"Line {i}: say what the item is")
        qty = _num(it.get("quantity") or 1, f"Line {i} quantity")
        if qty <= 0:
            raise QAError(f"Line {i}: the quantity must be more than 0")
        out.append({"description": desc[:300], "quantity": qty, "unit": str(it.get("unit") or "").strip()[:30],
                    "unit_cost": _num(it.get("unit_cost"), f"Line {i} cost")})
    if not out:
        raise QAError("List at least one item that is needed")
    if len(out) > 50:
        raise QAError("At most 50 lines on one request")
    return out


def _fields(body: Dict[str, Any], partial: bool = False) -> Dict[str, Any]:
    f: Dict[str, Any] = {}
    if not partial or "title" in body:
        t = str(body.get("title") or "").strip()
        if len(t) < 3:
            raise QAError("Give the request a short title, e.g. \"Two wheelchairs for Ward 1\"")
        f["title"] = t[:200]
    if not partial or "category" in body:
        f["category"] = body.get("category") if body.get("category") in CATEGORIES else "other"
    if not partial or "department" in body:
        d = str(body.get("department") or "").strip()
        if not d:
            raise QAError("Say which department it is for")
        f["department"] = d[:120]
    if not partial or "urgency" in body:
        f["urgency"] = body.get("urgency") if body.get("urgency") in URGENCY else "routine"
    if not partial or "needed_by" in body:
        nb = _date(body.get("needed_by"), "Needed by")
        if nb and nb < today() and not partial:
            raise QAError("\"Needed by\" is already past")
        f["needed_by"] = nb
    if not partial or "justification" in body:
        j = str(body.get("justification") or "").strip()
        if len(j) < 10:
            raise QAError("Say why it is needed, in a sentence or two")
        f["justification"] = j[:4000]
    if not partial or "items" in body:
        f["items"] = _items(body.get("items"))
        f["estimated_total"] = round(sum(i["quantity"] * i["unit_cost"] for i in f["items"]), 2)
    return f


def _check_upload(up: Dict[str, Any]):
    if len(up["data"]) > MAX_FILE:
        raise QAError(f"{up['name']} is larger than {MAX_FILE // (1024 * 1024)} MB")
    if not up["data"]:
        raise QAError(f"{up['name']} is empty")
    mime = up["mime"]
    if mime not in FILE_TYPES:
        raise QAError(f"{up['name']}: upload a PDF, Word, Excel or a photo")


def _save_file(conn, rid: int, up: Dict[str, Any], info: Dict[str, Any], user, who: str) -> int:
    _check_upload(up)
    kind = info.get("kind") if info.get("kind") in FILE_KINDS else "quotation"
    amount = _num(info.get("amount"), "The amount on the document") if info.get("amount") not in (None, "") else None
    r = q1(conn, """INSERT INTO royan_finance_request_files (request_id, kind, supplier, amount, file, filename, mime, size_bytes, uploaded_by, uploaded_by_name)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
           (rid, kind, (str(info.get("supplier") or "").strip() or None), amount, up["data"], up["name"][:200], up["mime"],
            len(up["data"]), _me(user), who))
    return r["id"]


def _ev(conn, rid: int, action: str, note: Optional[str], user, who: str):
    ex(conn, "INSERT INTO royan_finance_request_events (request_id, action, note, by_user, by_name, by_finance) VALUES (%s,%s,%s,%s,%s,%s)",
       (rid, action, (note or "").strip()[:4000] or None, _me(user), who, can_decide(user)))


def _qa_note(conn, r: Dict[str, Any], text: str, user, who: str):
    """A request raised from a corrective action is noted on the action's own history."""
    if r.get("source_type") == "capa" and r.get("source_id"):
        try:
            from src.services.qa_dashboard import _event
            ex(conn, "SAVEPOINT fr_capa")
            _event(conn, "capa", r["source_id"], "note", text, user, who)
            ex(conn, "RELEASE SAVEPOINT fr_capa")
        except Exception:
            ex(conn, "ROLLBACK TO SAVEPOINT fr_capa")


def create(user, body: Dict[str, Any], uploads: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    f = _fields(body)
    uploads = uploads or []
    if len(uploads) > MAX_FILES:
        raise QAError(f"At most {MAX_FILES} files at a time")
    for up in uploads:
        _check_upload(up)
    infos = body.get("files") if isinstance(body.get("files"), list) else []
    st, sid = body.get("source_type"), body.get("source_id")
    if st and st not in SOURCES:
        st, sid = None, None
    with tx() as c:
        who = _name(c, user)
        r = q1(c, """INSERT INTO royan_finance_requests (title, category, department, urgency, needed_by, items, estimated_total, justification,
                                                         source_type, source_id, source_label, requested_by, requester_name)
                     VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
               (f["title"], f["category"], f["department"], f["urgency"], f["needed_by"], json.dumps(f["items"]), f["estimated_total"],
                f["justification"], st, str(sid) if sid else None, (str(body.get("source_label") or "")[:200] or None) if st else None,
                _me(user), who))
        rid = r["id"]
        ref = f"REQ-{r['created_at']:%Y}-{rid:04d}"
        ex(c, "UPDATE royan_finance_requests SET ref=%s WHERE id=%s", (ref, rid))
        for i, up in enumerate(uploads):
            _save_file(c, rid, up, infos[i] if i < len(infos) and isinstance(infos[i], dict) else {}, user, who)
        quotes = len(uploads)
        _ev(c, rid, "submitted", f"{len(f['items'])} item(s), estimated {_money(f['estimated_total'])}"
            + (f", {quotes} file(s) attached" if quotes else ", no quotation attached yet"), user, who)
        _qa_note(c, {**r, "source_type": st, "source_id": sid}, f"Request to finance {ref} raised: {f['title']} ({_money(f['estimated_total'])})", user, who)
        _notify(c, list(DECIDE_ROLES - {"admin"}),
                f"{'Urgent request' if f['urgency'] != 'routine' else 'Request'} to finance: {f['title'][:80]}",
                f"{ref} from {who} ({f['department']}) · {_money(f['estimated_total'])}" + ("" if quotes else " · no quotation yet"),
                LINK.format(id=rid), _me(user))
    return get(user, rid)


def update(user, rid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    f = _fields(body, partial=True)
    if not f:
        return get(user, rid)
    with tx() as c:
        r = _load(c, rid, user, lock=True)
        if r["requested_by"] != _me(user):
            raise QAError("Only the person who raised the request can change it; write on its thread instead")
        if r["status"] not in ("submitted", "info_requested"):
            raise QAError("Finance has already decided on this request, so it can no longer be changed")
        sets = ", ".join(f"{k}=%s" + ("::jsonb" if k == "items" else "") for k in f)
        vals = [json.dumps(v) if k == "items" else v for k, v in f.items()]
        ex(c, f"UPDATE royan_finance_requests SET {sets}, updated_at=now() WHERE id=%s", tuple(vals + [rid]))
        who = _name(c, user)
        changed = ", ".join({"title": "title", "category": "type", "department": "department", "urgency": "urgency",
                             "needed_by": "needed-by date", "justification": "reason", "items": "items and costs"}.get(k, k)
                            for k in f if k != "estimated_total")
        _ev(c, rid, "edited", f"Changed: {changed}" + (f". New estimate {_money(f['estimated_total'])}" if "estimated_total" in f else ""), user, who)
    return get(user, rid)


def add_file(user, rid: int, info: Dict[str, Any], up: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as c:
        r = _load(c, rid, user, lock=True)
        mine, fin = r["requested_by"] == _me(user), can_decide(user)
        if not (mine or fin):
            raise QAError("Only the requester or finance can attach files to a request")
        if r["status"] in ("cancelled", "rejected"):
            raise QAError("This request is closed")
        if q1(c, "SELECT COUNT(*) AS n FROM royan_finance_request_files WHERE request_id=%s", (rid,))["n"] >= 30:
            raise QAError("This request already has 30 files")
        who = _name(c, user)
        _save_file(c, rid, up, info, user, who)
        kind = FILE_KINDS.get(info.get("kind") or "quotation", "File")
        _ev(c, rid, "file", f"{kind} attached: {up['name'][:120]}" + (f" ({info['supplier']})" if info.get("supplier") else "")
            + (f", {_money(info['amount'])}" if info.get("amount") not in (None, "") else ""), user, who)
        ex(c, "UPDATE royan_finance_requests SET updated_at=now() WHERE id=%s", (rid,))
        if mine and r["status"] in ("submitted", "info_requested") and info.get("kind", "quotation") == "quotation":
            _notify(c, list(DECIDE_ROLES - {"admin"}), f"Quotation added to {r['ref']}", f"{r['title'][:80]} · {who}", LINK.format(id=rid), _me(user))
    return get(user, rid)


def delete_file(user, rid: int, fid: int) -> Dict[str, Any]:
    with tx() as c:
        r = _load(c, rid, user, lock=True)
        f = q1(c, "SELECT id, filename, uploaded_by FROM royan_finance_request_files WHERE id=%s AND request_id=%s", (fid, rid))
        if not f:
            raise QAError("File not found")
        if f["uploaded_by"] != _me(user) or r["status"] not in ("submitted", "info_requested"):
            raise QAError("Only the person who attached it can remove it, and only before finance decides")
        ex(c, "DELETE FROM royan_finance_request_files WHERE id=%s", (fid,))
        _ev(c, rid, "file", f"Removed: {f['filename'][:120]}", user, _name(c, user))
    return get(user, rid)


# ---------------------------------------------------------------------------
# The steps
# ---------------------------------------------------------------------------

def act(user, rid: int, body: Dict[str, Any]) -> Dict[str, Any]:
    action = str(body.get("action") or "")
    note = str(body.get("note") or "").strip()
    me, fin = _me(user), can_decide(user)
    with tx() as c:
        r = _load(c, rid, user, lock=True)
        who = _name(c, user)
        mine = r["requested_by"] == me
        st = r["status"]
        link = LINK.format(id=rid)
        tell_requester = lambda title, text: _notify(c, [], title, text, link, me, users=[r["requested_by"]]) if r["requested_by"] != me else None
        tell_finance = lambda title, text: _notify(c, list(DECIDE_ROLES - {"admin"}), title, text, link, me)

        if action == "message":
            if len(note) < 2:
                raise QAError("Write a message")
            if st == "cancelled":
                raise QAError("This request was withdrawn")
            _ev(c, rid, "message", note, user, who)
            if mine:
                tell_finance(f"Message on {r['ref']}", f"{who}: {note[:140]}")
            else:
                tell_requester(f"Message from finance on {r['ref']}", f"{who}: {note[:140]}")

        elif action == "ask":
            if not fin:
                raise QAError("Only finance can ask for more information on a request")
            if st != "submitted":
                raise QAError("Questions are asked before finance decides")
            if len(note) < 5:
                raise QAError("Write the question for the requester")
            ex(c, "UPDATE royan_finance_requests SET status='info_requested', updated_at=now() WHERE id=%s", (rid,))
            _ev(c, rid, "info_requested", note, user, who)
            tell_requester(f"Finance has a question on {r['ref']}", f"{who}: {note[:160]}")

        elif action == "reply":
            if not mine:
                raise QAError("Only the person who raised the request can answer finance's question")
            if st != "info_requested":
                raise QAError("Finance has not asked anything on this request")
            if len(note) < 2:
                raise QAError("Write your answer")
            ex(c, "UPDATE royan_finance_requests SET status='submitted', updated_at=now() WHERE id=%s", (rid,))
            _ev(c, rid, "replied", note, user, who)
            tell_finance(f"Answer on {r['ref']}", f"{who}: {note[:160]}")

        elif action == "approve":
            if not fin:
                raise QAError("Requests are approved by finance or management")
            if st not in ("submitted", "info_requested"):
                raise QAError("This request has already been decided")
            chosen = body.get("chosen_file_id") or None
            qf = None
            if chosen:
                qf = q1(c, "SELECT id, supplier, amount FROM royan_finance_request_files WHERE id=%s AND request_id=%s", (int(chosen), rid))
                if not qf:
                    raise QAError("That quotation is not on this request")
            amt = body.get("approved_amount")
            amount = _num(amt, "The approved amount") if amt not in (None, "") else float((qf or {}).get("amount") or r["estimated_total"] or 0)
            if amount <= 0:
                raise QAError("Give the amount approved")
            supplier = str(body.get("supplier") or "").strip() or (qf or {}).get("supplier") or r["supplier"]
            ex(c, """UPDATE royan_finance_requests SET status='approved', decided_by=%s, decided_by_name=%s, decided_at=now(), decision_note=%s,
                     approved_amount=%s, chosen_file_id=%s, supplier=%s, updated_at=now() WHERE id=%s""",
               (me, who, note or None, amount, qf["id"] if qf else None, supplier, rid))
            _ev(c, rid, "approved", f"Approved {_money(amount)}" + (f" with {supplier}" if supplier else "") + (f". {note}" if note else ""), user, who)
            tell_requester(f"Approved: {r['ref']} {r['title'][:70]}", f"{_money(amount)} approved by {who}" + (f" · {note[:100]}" if note else ""))
            _qa_note(c, r, f"Request to finance {r['ref']} approved ({_money(amount)})", user, who)

        elif action == "reject":
            if not fin:
                raise QAError("Requests are declined by finance or management")
            if st not in ("submitted", "info_requested"):
                raise QAError("This request has already been decided")
            if len(note) < 5:
                raise QAError("Say why the request is declined, so the department knows what to do next")
            ex(c, """UPDATE royan_finance_requests SET status='rejected', decided_by=%s, decided_by_name=%s, decided_at=now(), decision_note=%s,
                     updated_at=now() WHERE id=%s""", (me, who, note, rid))
            _ev(c, rid, "rejected", note, user, who)
            tell_requester(f"Declined: {r['ref']} {r['title'][:70]}", f"{who}: {note[:160]}")
            _qa_note(c, r, f"Request to finance {r['ref']} declined: {note}", user, who)

        elif action == "order":
            if not fin:
                raise QAError("Finance records the order or payment")
            if st != "approved":
                raise QAError("Only an approved request can be ordered")
            supplier = str(body.get("supplier") or "").strip() or r["supplier"]
            ref = str(body.get("order_ref") or "").strip()[:80] or None
            ex(c, "UPDATE royan_finance_requests SET status='ordered', supplier=%s, order_ref=%s, ordered_at=now(), updated_at=now() WHERE id=%s",
               (supplier, ref, rid))
            _ev(c, rid, "ordered", "Ordered / paid" + (f" from {supplier}" if supplier else "") + (f", ref {ref}" if ref else "")
                + (f". {note}" if note else ""), user, who)
            tell_requester(f"Ordered: {r['ref']} {r['title'][:70]}", ("From " + supplier if supplier else "Ordered") + (f" · {note[:100]}" if note else "")
                           + " · mark it delivered when it arrives")

        elif action == "deliver":
            if not (mine or fin):
                raise QAError("The requester or finance marks a request delivered")
            if st not in ("approved", "ordered"):
                raise QAError("Only an approved or ordered request can be marked delivered")
            ex(c, "UPDATE royan_finance_requests SET status='delivered', delivered_at=now(), delivered_note=%s, updated_at=now() WHERE id=%s",
               (note or None, rid))
            _ev(c, rid, "delivered", note or "Received", user, who)
            if mine:
                tell_finance(f"Delivered: {r['ref']}", f"{who} has received it" + (f" · {note[:100]}" if note else ""))
            else:
                tell_requester(f"Delivered: {r['ref']}", f"Marked delivered by {who}" + (f" · {note[:100]}" if note else ""))
            _qa_note(c, r, f"Request to finance {r['ref']} delivered" + (f": {note}" if note else ""), user, who)

        elif action == "cancel":
            if not (mine or "admin" in _roles(user)):
                raise QAError("Only the person who raised the request can withdraw it")
            if st not in ("submitted", "info_requested", "approved"):
                raise QAError("This request can no longer be withdrawn")
            ex(c, "UPDATE royan_finance_requests SET status='cancelled', updated_at=now() WHERE id=%s", (rid,))
            _ev(c, rid, "cancelled", note or "Withdrawn", user, who)
            if st != "submitted" or q1(c, "SELECT 1 FROM royan_finance_request_events WHERE request_id=%s AND by_finance LIMIT 1", (rid,)):
                tell_finance(f"Withdrawn: {r['ref']}", f"{who}" + (f": {note[:120]}" if note else ""))
        else:
            raise QAError("Unknown step")
    return get(user, rid)


# ---------------------------------------------------------------------------
# Reminders and the workspace
# ---------------------------------------------------------------------------

def sweep() -> int:
    """Finance is told once when a request has waited longer than its urgency allows (4 h emergency, 1 day urgent,
    5 days routine) without a decision."""
    n = 0
    with tx() as c:
        rows = q(c, """SELECT id, ref, title, urgency, department, requester_name, estimated_total, created_at FROM royan_finance_requests
                       WHERE status='submitted' AND reminded_at IS NULL AND created_at < now() - (CASE urgency
                             WHEN 'emergency' THEN interval '4 hours' WHEN 'urgent' THEN interval '24 hours' ELSE interval '5 days' END)
                       FOR UPDATE SKIP LOCKED""")
        for r in rows:
            ex(c, "UPDATE royan_finance_requests SET reminded_at=now() WHERE id=%s", (r["id"],))
            _notify(c, list(DECIDE_ROLES - {"admin"}), f"Overdue request to finance: {r['ref']}",
                    f"{r['title'][:80]} · {r['department']} · {_money(r['estimated_total'])} · waiting since {r['created_at']:%d %b}",
                    LINK.format(id=r["id"]), None)
            n += 1
    return n


def waiting(user) -> List[Dict[str, Any]]:
    """What is waiting on this person: finance - requests to decide and approved ones to order; anyone - finance's
    questions on their own requests, and their ordered items to confirm."""
    me = _me(user)
    out = []
    with tx() as c:
        mine = q(c, """SELECT id, ref, title, status, updated_at FROM royan_finance_requests
                       WHERE requested_by=%s AND status IN ('info_requested','ordered') ORDER BY updated_at""", (me,))
        for r in mine:
            out.append({"id": r["id"], "title": (f"Finance asked about {r['ref']}" if r["status"] == "info_requested" else f"Has it arrived? {r['ref']}"),
                        "detail": r["title"], "due": r["updated_at"], "overdue": False, "link": LINK.format(id=r["id"])})
        if can_decide(user):
            rows = q(c, """SELECT id, ref, title, status, urgency, department, estimated_total, created_at FROM royan_finance_requests
                           WHERE status IN ('submitted','approved') ORDER BY CASE urgency WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, created_at""")
            for r in rows:
                late = _shape({**r, "requested_by": ""})["waiting_too_long"]
                out.append({"id": r["id"], "title": (f"To decide: {r['ref']} {r['title'][:70]}" if r["status"] == "submitted" else f"To order: {r['ref']} {r['title'][:70]}"),
                            "detail": f"{r['department']} · {_money(r['estimated_total'])} · {URGENCY[r['urgency']]}", "due": r["created_at"],
                            "overdue": late, "link": LINK.format(id=r["id"])})
    return out
