"""Roy fixes (client, 2 Jan 2027): Roy finds a problem, proposes the fix, and an admin confirms it.

The rule that makes it safe: Roy never changes records freely. Each fix is a named action written here (REGISTRY), with
  preview  what it will change, read from the records now, and a fingerprint of the state it read;
  apply    the change, through the same code the page's own button uses;
  undo     where it can be reversed (for 24 hours).
Roy (or the page) only picks a fix and its target. Nothing runs until a person who may fix (admin, or the "Roy fixes"
right, roles.ROY_FIXER) presses Confirm on that preview; if the record changed since, it stops and shows the new one.
Every proposal, confirmation, result and undo is kept in royan_roy_fixes and the audit log, and the other admins are told.

Setting roy_fixes (royan_billing_settings): on (default) | suggest (Roy proposes, nobody can run) | off.
Not from Roy, ever: clinical actions, deleting, payments or refunds, amounts, or who has access.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional

from fastapi import HTTPException

from src.fin.db import q, q1, tx

log = logging.getLogger(__name__)

FIXERS = frozenset({"admin", "roy_fixer"})
MODE_KEY = "roy_fixes"
MODES = ("on", "suggest", "off")
PROPOSAL_LIFE = dt.timedelta(hours=24)
UNDO_FOR = dt.timedelta(hours=24)
MAX_CARDS = 5


class Refused(Exception):
    """The fix does not apply to the record as it is now; the message says why, in words for staff."""


@dataclass
class Fix:
    key: str
    title: str
    about: str
    preview: Callable[[Any, Dict[str, Any]], Dict[str, Any]]        # (conn, params) -> {target, changes, state}
    apply: Callable[[Dict[str, Any], Dict[str, Any], str], Dict[str, Any]]   # (params, user, reason) -> {done, undo}
    undo: Optional[Callable[[Dict[str, Any], Dict[str, Any], str], str]] = None
    money: bool = False


REGISTRY: Dict[str, Fix] = {}


def _register(f: Fix) -> Fix:
    REGISTRY[f.key] = f
    return f


def can_fix(user: Optional[Dict[str, Any]]) -> bool:
    return bool(set((user or {}).get("roles") or ()) & FIXERS)


def mode(conn) -> str:
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key = %s", (MODE_KEY,))
    v = ((r or {}).get("value") or "on").strip().lower()
    return v if v in MODES else "on"


def _fingerprint(state: Dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(state, sort_keys=True, default=str).encode()).hexdigest()[:32]


def _who(conn, user_id: Any) -> str:
    if not user_id:
        return ""
    r = q1(conn, """SELECT COALESCE(NULLIF(TRIM(s.full_name), ''), u.email) AS n FROM royan_users u
                    LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.id::text = %s LIMIT 1""", (str(user_id),))
    return (r or {}).get("n") or str(user_id)


def _card(row: Dict[str, Any], names: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    f = REGISTRY.get(row["fix_key"])
    names = names or {}
    return {"id": row["id"], "fix_key": row["fix_key"], "title": f.title if f else row["fix_key"], "about": f.about if f else "",
            "target": row.get("target"), "changes": (row.get("preview") or {}).get("changes") or [], "status": row["status"],
            "via": row.get("via"), "reason": row.get("reason"), "money": bool(f and f.money),
            "undoable": bool(f and f.undo and row.get("undo") is not None and row["status"] == "done"
                             and row.get("decided_at") and row["decided_at"] > dt.datetime.now(dt.timezone.utc) - UNDO_FOR),
            "can_undo_kind": bool(f and f.undo), "proposed_at": row.get("proposed_at"), "decided_at": row.get("decided_at"),
            "proposed_by": names.get(str(row.get("proposed_by"))) or row.get("proposed_by"),
            "decided_by": names.get(str(row.get("decided_by"))) or row.get("decided_by"),
            "undone_at": row.get("undone_at"), "result": row.get("result"), "error": row.get("error")}


def _need_fixer(user: Dict[str, Any]) -> None:
    if not can_fix(user):
        raise HTTPException(status_code=403, detail="Only an admin, or someone given the Roy fixes right, can do this")


def _preview(conn, f: Fix, params: Dict[str, Any]) -> Dict[str, Any]:
    try:
        p = f.preview(conn, params)
    except Refused as e:
        raise HTTPException(status_code=409, detail=str(e))
    p["fingerprint"] = _fingerprint(p.get("state") or {})
    return p


def propose(fix_key: str, params: Dict[str, Any], user: Dict[str, Any], reason: str = "", via: str = "page") -> Dict[str, Any]:
    """The preview of a fix, kept as a proposal for someone who may fix to confirm. The same open proposal is reused."""
    _need_fixer(user)
    f = REGISTRY.get(fix_key)
    if not f:
        raise HTTPException(status_code=404, detail="Roy has no such fix")
    with tx() as conn:
        if mode(conn) == "off":
            raise HTTPException(status_code=409, detail="Roy fixes are turned off (Roy fixes page)")
        p = _preview(conn, f, params)
        same = q1(conn, """SELECT * FROM royan_roy_fixes WHERE fix_key = %s AND params = %s::jsonb AND status = 'proposed'
                             AND proposed_at > now() - %s::interval ORDER BY id DESC LIMIT 1""",
                  (fix_key, json.dumps(params, sort_keys=True), f"{int(PROPOSAL_LIFE.total_seconds())} seconds"))
        if same and same["fingerprint"] == p["fingerprint"]:
            return _card(same)
        row = q1(conn, """INSERT INTO royan_roy_fixes (fix_key, params, target, preview, fingerprint, via, reason, proposed_by)
                          VALUES (%s, %s::jsonb, %s, %s::jsonb, %s, %s, %s, %s) RETURNING *""",
                 (fix_key, json.dumps(params, sort_keys=True), p.get("target"), json.dumps({"changes": p.get("changes") or []}),
                  p["fingerprint"], via if via in ("chat", "page", "check", "report") else "page", (reason or "")[:500],
                  str(user.get("sub") or "")))
    return _card(row)


def _tell_admins(conn, row: Dict[str, Any], actor: Dict[str, Any], what: str) -> None:
    from src.fin.db import ex
    from src.services.staff_workspace import notify
    ex(conn, "SAVEPOINT roy_fix_tell")
    try:
        people = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]", (list(FIXERS),))]
        f = REGISTRY.get(row["fix_key"])
        notify(conn, people, "system", "info", f"Roy fix {what}: {f.title if f else row['fix_key']}",
               f"{row.get('target') or ''}. By {_who(conn, actor.get('sub'))}. See Roy fixes for what changed.",
               link_type="url", link_id="/admin/roy-fixes", actor=str(actor.get("sub") or "") or None)
        ex(conn, "RELEASE SAVEPOINT roy_fix_tell")
    except Exception:
        ex(conn, "ROLLBACK TO SAVEPOINT roy_fix_tell")
        log.exception("Telling the admins about Roy fix %s failed", row.get("id"))


def confirm(fix_id: int, user: Dict[str, Any], reason: str = "") -> Dict[str, Any]:
    """Run a proposed fix, if the record is still as previewed. Once only: the proposal is taken before it runs."""
    from src.db import audit_event
    _need_fixer(user)
    with tx() as conn:
        if mode(conn) != "on":
            raise HTTPException(status_code=409, detail="Roy fixes are set to suggest only: nobody can run them (Roy fixes page)")
        row = q1(conn, "SELECT * FROM royan_roy_fixes WHERE id = %s FOR UPDATE", (fix_id,))
        if not row:
            raise HTTPException(status_code=404, detail="That fix was not found")
        if row["status"] != "proposed":
            raise HTTPException(status_code=409, detail=f"That fix is already {row['status']}")
        if row["proposed_at"] < dt.datetime.now(dt.timezone.utc) - PROPOSAL_LIFE:
            q(conn, "UPDATE royan_roy_fixes SET status = 'expired' WHERE id = %s RETURNING id", (fix_id,))
            raise HTTPException(status_code=409, detail="That proposal is more than a day old. Ask Roy again for a fresh preview.")
        f = REGISTRY.get(row["fix_key"])
        if not f:
            raise HTTPException(status_code=409, detail="Roy no longer has that fix")
        try:
            p = f.preview(conn, row["params"])
        except Refused as e:
            q(conn, "UPDATE royan_roy_fixes SET status = 'expired', error = %s WHERE id = %s RETURNING id", (str(e), fix_id))
            raise HTTPException(status_code=409, detail=f"Nothing to fix any more: {e}")
        if _fingerprint(p.get("state") or {}) != row["fingerprint"]:
            q(conn, """UPDATE royan_roy_fixes SET preview = %s::jsonb, fingerprint = %s, target = %s, proposed_at = now() WHERE id = %s
                       RETURNING id""", (json.dumps({"changes": p.get("changes") or []}), _fingerprint(p.get("state") or {}), p.get("target"), fix_id))
            raise HTTPException(status_code=409, detail="The record changed since the preview. Check the new preview and confirm again.")
        q(conn, "UPDATE royan_roy_fixes SET status = 'running', decided_by = %s, decided_at = now() WHERE id = %s RETURNING id",
          (str(user.get("sub") or ""), fix_id))
    why = (reason or row.get("reason") or "").strip()
    why = f"Roy fix: {why}"[:480] if why else "Roy fix, confirmed by an admin"
    try:
        out = f.apply(row["params"], user, why) or {}
    except (HTTPException, Refused, Exception) as e:
        msg = e.detail if isinstance(e, HTTPException) else str(e)
        with tx() as conn:
            q(conn, "UPDATE royan_roy_fixes SET status = 'failed', error = %s WHERE id = %s RETURNING id", (str(msg)[:1000], fix_id))
        audit_event("roy_fix_failed", {"fix": row["fix_key"], "params": row["params"], "error": str(msg)[:300]},
                    actor_id=user.get("sub"), subject_type="roy_fix", subject_id=str(fix_id))
        if isinstance(e, HTTPException):
            raise
        log.exception("Roy fix %s failed", fix_id)
        raise HTTPException(status_code=500, detail="The fix did not go through; nothing was changed by it. It is listed on Roy fixes.")
    with tx() as conn:
        done = q1(conn, """UPDATE royan_roy_fixes SET status = 'done', result = %s::jsonb, undo = %s::jsonb WHERE id = %s RETURNING *""",
                  (json.dumps({"done": out.get("done")}, default=str), json.dumps(out["undo"], default=str) if out.get("undo") is not None else None, fix_id))
        _tell_admins(conn, done, user, "done")
    audit_event("roy_fix_done", {"fix": row["fix_key"], "params": row["params"], "target": row.get("target"),
                                 "changes": (row.get("preview") or {}).get("changes"), "done": out.get("done"), "via": row.get("via")},
                actor_id=user.get("sub"), subject_type="roy_fix", subject_id=str(fix_id))
    return _card(done)


def reject(fix_id: int, user: Dict[str, Any], reason: str = "") -> Dict[str, Any]:
    _need_fixer(user)
    with tx() as conn:
        row = q1(conn, """UPDATE royan_roy_fixes SET status = 'rejected', decided_by = %s, decided_at = now(), error = %s
                          WHERE id = %s AND status = 'proposed' RETURNING *""", (str(user.get("sub") or ""), (reason or "")[:500] or None, fix_id))
    if not row:
        raise HTTPException(status_code=409, detail="That fix is not waiting for a decision")
    return _card(row)


def undo(fix_id: int, user: Dict[str, Any], reason: str) -> Dict[str, Any]:
    from src.db import audit_event
    _need_fixer(user)
    with tx() as conn:
        row = q1(conn, "SELECT * FROM royan_roy_fixes WHERE id = %s FOR UPDATE", (fix_id,))
        f = REGISTRY.get((row or {}).get("fix_key") or "")
        if not row or row["status"] != "done" or row.get("undo") is None or not f or not f.undo:
            raise HTTPException(status_code=409, detail="That fix cannot be undone")
        if row["decided_at"] < dt.datetime.now(dt.timezone.utc) - UNDO_FOR:
            raise HTTPException(status_code=409, detail="A fix can be undone for 24 hours only")
    try:
        said = f.undo(row["undo"], user, f"Undo of Roy fix: {reason.strip()}"[:480])
    except Refused as e:
        raise HTTPException(status_code=409, detail=str(e))
    with tx() as conn:
        done = q1(conn, """UPDATE royan_roy_fixes SET status = 'undone', undone_by = %s, undone_at = now(),
                           result = COALESCE(result, '{}'::jsonb) || jsonb_build_object('undone', %s::text) WHERE id = %s RETURNING *""",
                  (str(user.get("sub") or ""), said, fix_id))
        _tell_admins(conn, done, user, "undone")
    audit_event("roy_fix_undone", {"fix": row["fix_key"], "params": row["params"], "reason": reason.strip(), "said": said},
                actor_id=user.get("sub"), subject_type="roy_fix", subject_id=str(fix_id))
    return _card(done)


def overview(user: Dict[str, Any]) -> Dict[str, Any]:
    _need_fixer(user)
    with tx() as conn:
        q(conn, """UPDATE royan_roy_fixes SET status = 'expired' WHERE status = 'proposed' AND proposed_at < now() - %s::interval
                   RETURNING id""", (f"{int(PROPOSAL_LIFE.total_seconds())} seconds",))
        rows = q(conn, "SELECT * FROM royan_roy_fixes ORDER BY id DESC LIMIT 200")
        ids = {str(r[k]) for r in rows for k in ("proposed_by", "decided_by") if r.get(k)}
        names = {i: _who(conn, i) for i in ids}
        names["system"] = "Roy's check"
        m = mode(conn)
        from src.services import roy_checks
        problems = roy_checks.open_problems(conn)
        last_check = roy_checks.last_run(conn)
    cards = [_card(r, names) for r in rows]
    on_problems = {p["fix"]["id"] for p in problems if p.get("fix")}
    return {"mode": m, "can_set_mode": "admin" in (user.get("roles") or []),
            "problems": problems, "last_check": last_check, "checks": roy_checks.catalogue(),
            "waiting": [c for c in cards if c["status"] == "proposed" and c["id"] not in on_problems],
            "history": [c for c in cards if c["status"] != "proposed"],
            "catalogue": [{"key": f.key, "title": f.title, "about": f.about, "undoable": bool(f.undo), "money": f.money}
                          for f in REGISTRY.values()]}


def set_mode(value: str, user: Dict[str, Any]) -> Dict[str, Any]:
    from src.db import audit_event
    if "admin" not in (user.get("roles") or []):
        raise HTTPException(status_code=403, detail="Only an admin can turn Roy fixes on or off")
    v = (value or "").strip().lower()
    if v not in MODES:
        raise HTTPException(status_code=422, detail="Choose on, suggest or off")
    with tx() as conn:
        was = mode(conn)
        q(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value RETURNING key""", (MODE_KEY, v))
    audit_event("roy_fixes_mode", {"from": was, "to": v}, actor_id=user.get("sub"), subject_type="setting", subject_id=MODE_KEY)
    return {"mode": v}


# ── The fixes ────────────────────────────────────────────────────────────────

def _int(params: Dict[str, Any], key: str) -> int:
    try:
        return int(params[key])
    except (KeyError, TypeError, ValueError):
        raise Refused(f"Which record? ({key} is missing)")


def _visit(conn, encounter_id: int) -> Dict[str, Any]:
    e = q1(conn, """SELECT e.id, e.queue_number, COALESCE(e.encounter_type, 'outpatient') AS kind, e.status, e.external_source, e.bed_id,
                           p.mrn, concat_ws(' ', p.first_name, p.last_name) AS name,
                           EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id) AS in_bed,
                           EXISTS (SELECT 1 FROM royan_emergencies m WHERE m.encounter_id = e.id AND m.closed_at IS NULL) AS emergency
                    FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id WHERE e.id = %s""", (encounter_id,))
    if not e:
        raise Refused("That visit was not found")
    return e


def _label(e: Dict[str, Any]) -> str:
    return f"{e['name']} ({e['mrn']}), visit {e['queue_number'] or e['id']}"


# 1. Make a visit outpatient: opened as Inpatient (or Emergency, Maternity, Surgical) with no bed.
def _outpatient_preview(conn, params):
    from src.services.care_setting import LABELS
    e = _visit(conn, _int(params, "encounter_id"))
    if e["external_source"] or e["status"] in ("discharged", "completed", "cancelled"):
        raise Refused("This visit is closed")
    if e["in_bed"] or e["bed_id"]:
        raise Refused("The patient is in a bed: to end the stay, discharge them from Wards & Beds")
    if e["emergency"]:
        raise Refused("This is an open emergency: close it on the Emergency board")
    if e["kind"] == "outpatient":
        raise Refused("The visit is already outpatient")
    req = q(conn, "SELECT id, requested_at FROM royan_admission_requests WHERE encounter_id = %s AND status = 'pending' ORDER BY id", (e["id"],))
    rx = q(conn, """SELECT id, drug_name FROM royan_prescriptions WHERE encounter_id = %s AND is_open AND status = 'pending'
                    AND external_source IS NULL ORDER BY id""", (e["id"],))
    changes = [f"Care setting {LABELS.get(e['kind'], e['kind'])} → Outpatient"]
    if req:
        changes.append(f"The admission request of {req[0]['requested_at']:%d %b %H:%M} is cancelled")
    if rx:
        changes.append(f"{len(rx)} ward prescription(s) nothing was given of become ordinary ones ({', '.join(r['drug_name'] for r in rx[:3])})")
    changes.append("What was ordered and not billed goes to the cashier, or to the HMO, as for any outpatient")
    return {"target": _label(e), "changes": changes,
            "state": {"kind": e["kind"], "status": e["status"], "requests": [r["id"] for r in req], "rx": [r["id"] for r in rx]}}


def _outpatient_apply(params, user, reason):
    from src.routers import queue_clinical  # noqa: F401  (loads queue_admissions in order)
    from src.routers.queue_admissions import BackToOutpatient, back_to_outpatient
    out = back_to_outpatient(_int(params, "encounter_id"), BackToOutpatient(reason=reason), user)
    bills = [b for b in (out.get("bills") or []) if b]
    return {"done": f"Outpatient (was {out.get('was')})" + (f"; billed on {', '.join(bills)}" if bills else ""), "undo": None}


_register(Fix("make_outpatient", "Make the visit outpatient",
              "A visit opened as Inpatient, Emergency, Maternity or Surgical with no bed goes back to outpatient.",
              _outpatient_preview, _outpatient_apply))


# 2. A ward prescription on a visit that is not on a ward becomes a one-off (the claims form can then be signed).
def _one_off_preview(conn, params):
    from src.services.care_setting import on_ward
    pid = _int(params, "prescription_id")
    rx = q1(conn, """SELECT p.id, p.drug_name, p.quantity, p.unit, p.is_open, p.status, p.encounter_id FROM royan_prescriptions p
                     WHERE p.id = %s AND p.external_source IS NULL""", (pid,))
    if not rx:
        raise Refused("That prescription was not found")
    if not rx["is_open"]:
        raise Refused("It is already a one-off prescription")
    if rx["status"] != "pending" or q1(conn, "SELECT 1 FROM royan_dispensing WHERE prescription_id = %s LIMIT 1", (pid,)):
        raise Refused("Some of it has already been given: it stays a ward prescription")
    e = _visit(conn, rx["encounter_id"])
    if on_ward(e["kind"], e["bed_id"] or e["in_bed"]):
        raise Refused("The patient is on the ward: a ward prescription is right for them")
    qty = f"{rx['quantity']:g}" if isinstance(rx["quantity"], (int, float)) else str(rx["quantity"])
    return {"target": f"{rx['drug_name']} for {_label(e)}",
            "changes": [f"Ward prescription (given shift by shift, signed for at discharge) → one-off: {qty} {rx['unit'] or ''}, billed whole".strip(),
                        "The pharmacy gives it as for any outpatient, and an HMO patient signs the claims form there"],
            "state": {"is_open": True, "status": rx["status"], "kind": e["kind"]}}


def _one_off_set(pid: int, is_open: bool, user) -> None:
    from src.routers.pharmacy_dispensing import OpenRequest, set_prescription_open
    set_prescription_open(pid, OpenRequest(is_open=is_open), user)


def _one_off_apply(params, user, reason):
    pid = _int(params, "prescription_id")
    _one_off_set(pid, False, user)
    return {"done": "One-off prescription", "undo": {"prescription_id": pid}}


def _one_off_undo(data, user, reason):
    try:
        _one_off_set(int(data["prescription_id"]), True, user)
    except HTTPException as e:
        raise Refused(str(e.detail))
    return "Ward prescription again"


_register(Fix("ward_rx_one_off", "Make the drug a one-off prescription",
              "A drug made a ward prescription for a patient who is not on a ward becomes an ordinary one.",
              _one_off_preview, _one_off_apply, _one_off_undo))


# 3. An admission request nobody is acting on: the visit is closed, or it has waited more than a day.
def _cancel_req_preview(conn, params):
    rid = _int(params, "request_id")
    r = q1(conn, "SELECT id, encounter_id, status, requested_at, requested_by FROM royan_admission_requests WHERE id = %s", (rid,))
    if not r:
        raise Refused("That admission request was not found")
    if r["status"] != "pending":
        raise Refused(f"The request is already {r['status']}")
    e = _visit(conn, r["encounter_id"])
    if e["in_bed"]:
        raise Refused("The patient is already in a bed")
    closed = e["status"] in ("discharged", "completed", "cancelled")
    if not closed and r["requested_at"] > dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=24):
        raise Refused("The request is less than a day old: the nurses may still give the bed")
    changes = [f"The admission request of {r['requested_at']:%d %b %H:%M} is cancelled and leaves the Admission requests board"]
    if not closed and e["kind"] != "outpatient":
        changes.append("The visit stays marked inpatient: if the patient is not staying, use Make the visit outpatient instead")
    return {"target": _label(e), "changes": changes, "state": {"status": r["status"], "visit": e["status"], "in_bed": e["in_bed"]}}


def _cancel_req_apply(params, user, reason):
    from src.db import audit_event
    rid = _int(params, "request_id")
    with tx() as conn:
        r = q1(conn, """UPDATE royan_admission_requests SET status = 'cancelled', decided_by = %s, decided_at = now(), decision_note = %s,
                        updated_at = now() WHERE id = %s AND status = 'pending' RETURNING id, encounter_id""",
               (user.get("sub"), reason[:500], rid))
    if not r:
        raise Refused("The request is no longer waiting")
    audit_event("admission_request_cancelled", {"reason": reason}, actor_id=user.get("sub"), subject_type="admission_request", subject_id=str(rid))
    return {"done": "Admission request cancelled", "undo": {"request_id": rid}}


def _cancel_req_undo(data, user, reason):
    rid = int(data["request_id"])
    with tx() as conn:
        r = q1(conn, """UPDATE royan_admission_requests r SET status = 'pending', decided_by = NULL, decided_at = NULL, decision_note = NULL,
                        updated_at = now() WHERE r.id = %s AND r.status = 'cancelled'
                          AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = r.encounter_id) RETURNING id""", (rid,))
    if not r:
        raise Refused("The request cannot be put back: it changed, or the patient is in a bed")
    return "Admission request waiting again"


_register(Fix("cancel_admission_request", "Cancel the admission request",
              "An admission request nobody is acting on (the visit is closed, or it waited more than a day) leaves the board.",
              _cancel_req_preview, _cancel_req_apply, _cancel_req_undo))


# 4. The next financial year is missing in Roy Books (bills and payments fail to post from the first day of it).
def _year_preview(conn, params):
    eid = str(params.get("entity_id") or "")
    ent = q1(conn, "SELECT id::text AS id, name FROM fin_legal_entities WHERE id::text = %s", (eid,))
    if not ent:
        raise Refused("That company was not found in Roy Books")
    last = q1(conn, "SELECT end_date FROM fin_fiscal_years WHERE legal_entity_id::text = %s ORDER BY end_date DESC LIMIT 1", (eid,))
    if not last:
        raise Refused("This company has no financial year yet: finance creates the first one in Roy Books, Setup")
    start = last["end_date"] + dt.timedelta(days=1)
    today = dt.date.today()
    if start > today + dt.timedelta(days=45):
        raise Refused(f"The next year starts on {start:%d %b %Y}: it can be opened from 45 days before")
    changes = [f"Roy Books opens the financial year from {start:%d %b %Y}, with its twelve months, for {ent['name']}"]
    if start <= today:
        changes.append("Bills and payments dated in it can post to the books again; the ones that failed are retried every 5 minutes")
    return {"target": ent["name"], "changes": changes, "state": {"last_end": last["end_date"]}}


def _year_apply(params, user, reason):
    from src.fin.periods import _open_next_year
    eid = str(params.get("entity_id"))
    with tx() as conn:
        last = q1(conn, "SELECT end_date FROM fin_fiscal_years WHERE legal_entity_id::text = %s ORDER BY end_date DESC LIMIT 1", (eid,))
        start = last["end_date"] + dt.timedelta(days=1)
        period = _open_next_year(conn, eid, start)
    if not period:
        raise Refused("Roy Books could not open the year: finance can create it in Roy Books, Setup")
    return {"done": f"Financial year from {start:%d %b %Y} opened", "undo": None}


_register(Fix("open_next_fiscal_year", "Open the next financial year",
              "Roy Books has no year for the coming (or current) dates: it opens the next one with its twelve months.",
              _year_preview, _year_apply, money=False))


# ── Which fixes a question asks for ──────────────────────────────────────────

_YEAR_Q = re.compile(r"financial year|fiscal year|no (financial )?period|(books|posting)s?\b.{0,40}\b(fail|not post|didn'?t post|error)", re.I)


def _candidates(conn, question: str) -> List[Dict[str, Any]]:
    from src.services.care_setting import on_ward
    from src.services.roy_diagnose import find_patients
    out: List[Dict[str, Any]] = []
    for p in find_patients(conn, question):
        for e in q(conn, """SELECT e.id, COALESCE(e.encounter_type, 'outpatient') AS kind, e.bed_id,
                                   EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id) AS in_bed,
                                   EXISTS (SELECT 1 FROM royan_emergencies m WHERE m.encounter_id = e.id AND m.closed_at IS NULL) AS emergency,
                                   (SELECT min(r.requested_at) FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending') AS asked
                            FROM royan_encounters e WHERE e.patient_id = %s AND e.external_source IS NULL
                              AND COALESCE(e.status, '') NOT IN ('discharged', 'completed', 'cancelled') ORDER BY e.id DESC LIMIT 5""", (p["id"],)):
            if e["in_bed"] or e["bed_id"] or e["emergency"]:
                continue
            stale = e["asked"] is None or e["asked"] < dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=24)
            if e["kind"] != "outpatient" and stale:
                out.append({"fix_key": "make_outpatient", "params": {"encounter_id": e["id"]}})
            if not on_ward(e["kind"]):
                for rx in q(conn, """SELECT p.id FROM royan_prescriptions p WHERE p.encounter_id = %s AND p.is_open AND p.status = 'pending'
                                       AND p.external_source IS NULL
                                       AND NOT EXISTS (SELECT 1 FROM royan_dispensing d WHERE d.prescription_id = p.id) ORDER BY p.id LIMIT 5""", (e["id"],)):
                    out.append({"fix_key": "ward_rx_one_off", "params": {"prescription_id": rx["id"]}})
    if _YEAR_Q.search(question or ""):
        soon = dt.date.today() + dt.timedelta(days=45)
        for ent in q(conn, """SELECT l.id::text AS id FROM fin_legal_entities l
                              WHERE (SELECT max(end_date) FROM fin_fiscal_years y WHERE y.legal_entity_id = l.id) < %s""", (soon,)):
            out.append({"fix_key": "open_next_fiscal_year", "params": {"entity_id": ent["id"]}})
    return out[:MAX_CARDS]


def suggest_from_question(question: str, user: Dict[str, Any], previous: str = "") -> List[Dict[str, Any]]:
    """Fix cards for the chat: only for someone who may fix, and only for problems the records show now. "Fix it" after a
    question about a patient looks at that question too."""
    if not can_fix(user) or not (question or "").strip():
        return []
    with tx() as conn:
        if mode(conn) == "off":
            return []
        found = _candidates(conn, question)
        if not found and previous and re.search(r"\b(fix|correct|sort|resolve|repair)\b", question, re.I):
            found = _candidates(conn, previous)
    cards = []
    for c in found:
        try:
            cards.append(propose(c["fix_key"], c["params"], user, reason=question, via="chat"))
        except HTTPException:
            continue          # the record does not need it any more
    return cards


def chat_note(cards: Iterable[Dict[str, Any]], can_run: bool) -> str:
    lines = ["FIX CARDS (shown to the user under your answer, each with its preview and a Confirm button):"]
    for c in cards:
        lines.append(f"- {c['title']}: {c['target']}. Changes: {'; '.join(c['changes'])}")
    lines.append("Roy fixes are set to suggest only: say an admin can turn them on on the Roy fixes page." if not can_run else "")
    return "\n".join(l for l in lines if l)
