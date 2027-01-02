"""Roy fixes, stage 2 (client, 2 Jan 2027): Roy checks the records himself.

Every 30 minutes (leader only) each check below reads the records for one kind of problem. A problem found is kept in
royan_roy_problems while it lasts; for a check with a fix of Roy's (roy_fixes.REGISTRY) the fix is prepared, with its
preview, for an admin to confirm. A check without one (it touches money, so a person does it on its page for now) points
to that page. When the records no longer show a problem it is closed: fixed (its fix was confirmed) or gone.
The admins and the Roy fixes right are told of new problems, and get a morning summary once a day from 07:30.

The antenatal visits of 8 Dec 2026 (they acted as admitted for three weeks) would have been found by the first check.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

LAGOS = ZoneInfo("Africa/Lagos")
EVERY = dt.timedelta(minutes=30)
SUMMARY_AT = dt.time(7, 30)
LAST_RUN_KEY = "roy_checks_last_run"
SUMMARY_KEY = "roy_checks_summary_on"
SYSTEM = {"sub": "system", "roles": ["admin"], "email": "Roy's check"}


@dataclass
class Check:
    key: str
    title: str
    about: str
    find: Callable[[Any], List[Dict[str, Any]]]     # conn -> [{subject, target, note, fix_key?, params?, link?}]


CHECKS: List[Check] = []


def _check(key: str, title: str, about: str):
    def wrap(fn):
        CHECKS.append(Check(key, title, about, fn))
        return fn
    return wrap


def _when(t: Any) -> str:
    return t.astimezone(LAGOS).strftime("%d %b %H:%M") if isinstance(t, dt.datetime) else str(t or "")


# ── The checks ───────────────────────────────────────────────────────────────

@_check("not_admitted", "Marked inpatient, no bed",
        "A visit opened as Inpatient (or Emergency with nothing on the Emergency board) with no bed: it acts as admitted.")
def _not_admitted(conn):
    from src.services.care_setting import not_admitted
    out = []
    for v in not_admitted(conn):
        note = f"Opened as {v['label']} on {_when(v['created_at'])}, no bed"
        if v.get("bed_asked_at"):
            note += f"; an admission request has waited since {_when(v['bed_asked_at'])} (if the patient is staying, a nurse gives the bed)"
        out.append({"subject": f"encounter:{v['encounter_id']}", "target": f"{v['patient_name']} ({v['mrn']}), visit {v['queue_number'] or v['encounter_id']}",
                    "note": note, "fix_key": "make_outpatient", "params": {"encounter_id": v["encounter_id"]}})
    return out


@_check("ward_rx_off_ward", "Ward prescription for a patient not on a ward",
        "A drug given shift by shift and signed for at discharge, for a patient with no bed: the claims form is never offered.")
def _ward_rx_off_ward(conn):
    rows = q(conn, """
        SELECT p.id, p.drug_name, e.id AS encounter_id, e.queue_number, pt.mrn, concat_ws(' ', pt.first_name, pt.last_name) AS name, p.prescribed_at
        FROM royan_prescriptions p JOIN royan_encounters e ON e.id = p.encounter_id JOIN royan_patients pt ON pt.id = e.patient_id
        WHERE p.is_open AND p.status = 'pending' AND p.external_source IS NULL AND e.external_source IS NULL
          AND COALESCE(e.status, '') NOT IN ('discharged', 'completed', 'cancelled')
          AND COALESCE(e.encounter_type, 'outpatient') NOT IN ('inpatient', 'emergency') AND e.bed_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id)
          AND NOT EXISTS (SELECT 1 FROM royan_dispensing d WHERE d.prescription_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                          WHERE i.source = 'prescription' AND i.source_id = p.id::text AND b.status <> 'void')
        ORDER BY p.id LIMIT 200""")
    return [{"subject": f"prescription:{r['id']}", "target": f"{r['drug_name']} for {r['name']} ({r['mrn']}), visit {r['queue_number'] or r['encounter_id']}",
             "note": f"Prescribed {_when(r['prescribed_at'])} as a ward prescription", "fix_key": "ward_rx_one_off",
             "params": {"prescription_id": r["id"]}} for r in rows]


@_check("request_on_closed_visit", "Admission request on a closed visit",
        "The visit ended but its admission request still waits on the Admission requests board.")
def _request_on_closed_visit(conn):
    rows = q(conn, """
        SELECT r.id, r.requested_at, e.id AS encounter_id, e.queue_number, e.status, pt.mrn, concat_ws(' ', pt.first_name, pt.last_name) AS name
        FROM royan_admission_requests r JOIN royan_encounters e ON e.id = r.encounter_id JOIN royan_patients pt ON pt.id = e.patient_id
        WHERE r.status = 'pending' AND e.status IN ('discharged', 'completed', 'cancelled')
          AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id)
        ORDER BY r.id LIMIT 200""")
    return [{"subject": f"admission_request:{r['id']}", "target": f"{r['name']} ({r['mrn']}), visit {r['queue_number'] or r['encounter_id']}",
             "note": f"Requested {_when(r['requested_at'])}; the visit is {r['status']}", "fix_key": "cancel_admission_request",
             "params": {"request_id": r["id"]}} for r in rows]


@_check("next_fiscal_year", "Next financial year not open",
        "Roy Books has no year after the coming weeks: from its first day bills and payments cannot post.")
def _next_fiscal_year(conn):
    soon = dt.date.today() + dt.timedelta(days=30)
    rows = q(conn, """SELECT l.id::text AS id, l.name, (SELECT max(end_date) FROM fin_fiscal_years y WHERE y.legal_entity_id = l.id) AS last_end
                      FROM fin_legal_entities l""")
    return [{"subject": f"entity:{r['id']}", "target": r["name"], "note": f"The last financial year ends {r['last_end']:%d %b %Y}",
             "fix_key": "open_next_fiscal_year", "params": {"entity_id": r["id"]}}
            for r in rows if r["last_end"] and r["last_end"] < soon]


@_check("ward_stay_in_pieces", "Ward stay billed in pieces",
        "Bills made during a ward stay on another visit, still to pay: they belong on the stay bill.")
def _split_stays(conn):
    from src.services.stay_visit import split_stays
    return [{"subject": f"stay:{s['stay_id']}", "target": f"{s['patient_name']} ({s['mrn']})",
             "note": f"{len(s['bills'])} bill(s) on other visits, ₦{s['owed']:,.0f} to pay ({', '.join(b['bill_number'] for b in s['bills'][:3])}). "
                     "Billing & Cashier, Ward stays billed in pieces: Bring onto the stay bill.",
             "link": "/hospital/billing"} for s in split_stays(conn)]


@_check("not_in_books", "Not posted to the books",
        "Bills, payments or dispensing from before today that are not in Roy Books (they retry every 5 minutes).")
def _not_in_books(conn):
    from src.fin.integrations import unposted
    out = []
    for ent in q(conn, "SELECT id::text AS id, name FROM fin_legal_entities ORDER BY name"):
        rows = [r for r in unposted(conn, ent["id"]) if r.get("doc_date") and r["doc_date"] < dt.date.today()]
        if rows:
            oldest = min(r["doc_date"] for r in rows)
            out.append({"subject": f"unposted:{ent['id']}", "target": ent["name"],
                        "note": f"{len(rows)} record(s) from before today not in the books, the oldest of {oldest:%d %b %Y}. "
                                "Billing & Cashier: the banner at the top posts them.",
                        "link": "/hospital/billing"})
    return out


# ── Running them ─────────────────────────────────────────────────────────────

def _setting(conn, key: str) -> Optional[str]:
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key = %s", (key,))
    return (r or {}).get("value")


def _put(conn, key: str, value: str) -> None:
    q(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value RETURNING key""", (key, value))


def _fixers(conn) -> List[str]:
    return [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]", (["admin", "roy_fixer"],))]


def _tell(conn, title: str, body: str, level: str = "action") -> None:
    from src.services.staff_workspace import notify
    ex(conn, "SAVEPOINT roy_checks_tell")
    try:
        notify(conn, _fixers(conn), "system", level, title, body, link_type="url", link_id="/admin/roy-fixes")
        ex(conn, "RELEASE SAVEPOINT roy_checks_tell")
    except Exception:
        ex(conn, "ROLLBACK TO SAVEPOINT roy_checks_tell")
        log.exception("Roy checks: notice failed")


def _prepare(found: Dict[str, Any], row: Dict[str, Any]) -> Optional[int]:
    """The fix for a problem, prepared if it is not already waiting or done."""
    from src.services import roy_fixes
    if not found.get("fix_key"):
        return None
    if row.get("fix_id"):
        with tx() as conn:
            f = q1(conn, "SELECT status FROM royan_roy_fixes WHERE id = %s", (row["fix_id"],))
        # waiting, running, done, or "Not now" from an admin: not prepared again for this problem (failed or expired: again)
        if f and f["status"] in ("proposed", "running", "done", "rejected", "undone"):
            return row["fix_id"]
    try:
        return int(roy_fixes.propose(found["fix_key"], found.get("params") or {}, SYSTEM, reason=found.get("note") or "", via="check")["id"])
    except HTTPException:
        return row.get("fix_id")      # nothing to fix now (the preview refused), or fixes are off


def run(now: Optional[dt.datetime] = None) -> Dict[str, Any]:
    """Every check once. Returns what is new, open and ended."""
    from src.services import roy_fixes
    now = now or dt.datetime.now(dt.timezone.utc)
    with tx() as conn:
        fixes_off = roy_fixes.mode(conn) == "off"
    new: List[Dict[str, Any]] = []
    ended = 0
    for c in CHECKS:
        try:
            with tx() as conn:
                found = c.find(conn)
        except Exception:
            log.exception("Roy check %s failed", c.key)
            continue
        seen = set()
        for f in found:
            seen.add(f["subject"])
            with tx() as conn:
                row = q1(conn, """SELECT * FROM royan_roy_problems WHERE check_key = %s AND subject = %s AND resolved_at IS NULL""", (c.key, f["subject"]))
                if row:
                    row = q1(conn, """UPDATE royan_roy_problems SET last_seen = %s, target = %s, note = %s, link = %s, fix_key = %s, params = %s::jsonb
                                      WHERE id = %s RETURNING *""", (now, f.get("target"), f.get("note"), f.get("link"), f.get("fix_key"),
                                                                     json.dumps(f.get("params")) if f.get("params") else None, row["id"]))
                else:
                    row = q1(conn, """INSERT INTO royan_roy_problems (check_key, subject, target, note, link, fix_key, params, first_seen, last_seen)
                                      VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s) RETURNING *""",
                             (c.key, f["subject"], f.get("target"), f.get("note"), f.get("link"), f.get("fix_key"),
                              json.dumps(f.get("params")) if f.get("params") else None, now, now))
                    new.append({"title": c.title, "target": f.get("target")})
            if not fixes_off:
                fid = _prepare(f, row)
                if fid and fid != row.get("fix_id"):
                    with tx() as conn:
                        q(conn, "UPDATE royan_roy_problems SET fix_id = %s WHERE id = %s RETURNING id", (fid, row["id"]))
        with tx() as conn:
            gone = q(conn, """UPDATE royan_roy_problems p SET resolved_at = %s,
                                     resolved_how = CASE WHEN EXISTS (SELECT 1 FROM royan_roy_fixes f WHERE f.id = p.fix_id AND f.status = 'done') THEN 'fixed' ELSE 'gone' END
                              WHERE p.check_key = %s AND p.resolved_at IS NULL AND NOT (p.subject = ANY(%s::text[])) RETURNING id""",
                       (now, c.key, list(seen)))
            ended += len(gone)
    with tx() as conn:
        _put(conn, LAST_RUN_KEY, now.isoformat())
        if new:
            lines = "; ".join(f"{n['title']}: {n['target']}" for n in new[:3]) + (f"; and {len(new) - 3} more" if len(new) > 3 else "")
            _tell(conn, f"Roy found {len(new)} new problem{'s' if len(new) > 1 else ''}", f"{lines}. See Roy fixes.")
        still = q1(conn, "SELECT count(*) AS n FROM royan_roy_problems WHERE resolved_at IS NULL")["n"]
    return {"new": len(new), "open": int(still), "ended": ended}


def morning_summary(now: Optional[dt.datetime] = None) -> bool:
    """Once a day, from 07:30 Lagos time: what is open, what waits for a decision and what was fixed in the last day."""
    now = now or dt.datetime.now(dt.timezone.utc)
    local = now.astimezone(LAGOS)
    if local.time() < SUMMARY_AT:
        return False
    with tx() as conn:
        if _setting(conn, SUMMARY_KEY) == local.date().isoformat():
            return False
        open_by = q(conn, """SELECT check_key, count(*) AS n FROM royan_roy_problems WHERE resolved_at IS NULL GROUP BY 1 ORDER BY 2 DESC""")
        waiting = q1(conn, "SELECT count(*) AS n FROM royan_roy_fixes WHERE status = 'proposed'")["n"]
        fixed = q1(conn, "SELECT count(*) AS n FROM royan_roy_fixes WHERE status = 'done' AND decided_at > %s", (now - dt.timedelta(days=1),))["n"]
        titles = {c.key: c.title for c in CHECKS}
        total = sum(int(r["n"]) for r in open_by)
        if total:
            body = ("Open: " + "; ".join(f"{titles.get(r['check_key'], r['check_key'])} {r['n']}" for r in open_by)
                    + f". {waiting} fix(es) wait for your decision; {fixed} done in the last day.")
        else:
            body = f"Nothing open. {fixed} fix(es) done in the last day."
        _tell(conn, f"Roy's morning check: {total} problem{'' if total == 1 else 's'} open", body, level="action" if total else "info")
        _put(conn, SUMMARY_KEY, local.date().isoformat())
    return True


def tick(now: Optional[dt.datetime] = None) -> Dict[str, Any]:
    """Called every few minutes by the leader: the checks every 30 minutes, then the morning summary when due."""
    now = now or dt.datetime.now(dt.timezone.utc)
    with tx() as conn:
        last = _setting(conn, LAST_RUN_KEY)
    out: Dict[str, Any] = {}
    try:
        due = not last or dt.datetime.fromisoformat(last) <= now - EVERY
    except ValueError:
        due = True
    if due:
        out = run(now)
    out["summary"] = morning_summary(now)
    return out


def open_problems(conn) -> List[Dict[str, Any]]:
    """The problems open now, newest first, each with its prepared fix when there is one (the page shows its card)."""
    from src.services.roy_fixes import _card
    titles = {c.key: c.title for c in CHECKS}
    rows = q(conn, """SELECT p.*, f.id AS f_id FROM royan_roy_problems p LEFT JOIN royan_roy_fixes f ON f.id = p.fix_id
                      WHERE p.resolved_at IS NULL ORDER BY p.first_seen DESC LIMIT 300""")
    out = []
    for r in rows:
        fix = None
        if r["f_id"]:
            fr = q1(conn, "SELECT * FROM royan_roy_fixes WHERE id = %s", (r["f_id"],))
            fix = _card(fr, {"system": "Roy's check"}) if fr else None
        out.append({"id": r["id"], "check": r["check_key"], "title": titles.get(r["check_key"], r["check_key"]), "target": r["target"],
                    "note": r["note"], "link": r["link"], "first_seen": r["first_seen"], "last_seen": r["last_seen"], "fix": fix})
    return out


def last_run(conn) -> Optional[str]:
    return _setting(conn, LAST_RUN_KEY)


def catalogue() -> List[Dict[str, Any]]:
    return [{"key": c.key, "title": c.title, "about": c.about} for c in CHECKS]


# ── In the chat: "any problems today?" ───────────────────────────────────────

_ASK = re.compile(r"\b(any|what|which|list|show|are there)\b.{0,40}\b(problems?|issues?|wrong|to fix|fixes|errors?)\b"
                  r"|\b(health|morning|roy'?s?) check\b|\bwhat needs fixing\b", re.I)


def for_chat(question: str, user: Dict[str, Any]) -> Tuple[str, List[Dict[str, Any]]]:
    """For someone who may fix, asking what is wrong: the open problems as context, and the fixes waiting for them as cards."""
    from src.services.roy_fixes import can_fix
    if not can_fix(user) or not _ASK.search(question or ""):
        return "", []
    with tx() as conn:
        probs = open_problems(conn)
        last = last_run(conn)
    if not probs:
        return (f"ROY'S CHECKS (last run {last or 'not yet'}): no problem open.", [])
    lines = [f"ROY'S CHECKS (last run {last or 'not yet'}): {len(probs)} problem(s) open."]
    for p in probs[:12]:
        how = "a fix is ready on a card" if p["fix"] and p["fix"]["status"] == "proposed" else f"fixed by hand on {p['link']}" if p["link"] else "no fix of Roy's yet"
        lines.append(f"- {p['title']}: {p['target']}. {p['note']} ({how})")
    if len(probs) > 12:
        lines.append(f"- and {len(probs) - 12} more on the Roy fixes page")
    cards = [p["fix"] for p in probs if p["fix"] and p["fix"]["status"] == "proposed"][:5]
    return "\n".join(lines), cards
