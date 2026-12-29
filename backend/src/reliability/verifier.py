"""The Reliability Console checks its own findings (29 Dec 2026).

Each open finding is checked again the way it was found, and lands in one of three states:

- open (shown as "Not fixed"): still happening, or a check run again now still fails;
- watching ("Fix in, watching"): it has stopped, and the console waits for proof;
- fixed: proven gone; it leaves the list. If it happens again, record_signal puts it back as open ("came back").

How each kind is proven:
- digital twin: the node's check is run again now; healthy -> fixed, and its open anomaly events are resolved.
- maintenance incidents: fixed when no incident for it is still open.
- log errors: the request it came from (when known) must have worked 3 times since it last failed. A database
  error that a check can answer now (the table or column exists, the permission is granted) is fixed by that check.
  With no request to watch, the error must stay quiet for three times its usual gap (1 hour to 8 days), and a
  traceback whose failing line has since been changed needs only an hour.

Findings a person reported by hand are left for a person to close.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import inspect
import logging
import os
import re
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

from src.constants import TABLE_CAPABILITY_PROPOSALS, TABLE_CAPABILITY_SIGNALS
from src.db import audit_event, db
from src.reliability import outcomes

logger = logging.getLogger(__name__)

OK_NEEDED = 3                       # times the same request must work after the last failure
RECENT = 15 * 60                    # seen this recently: still happening
CODE_CHANGED_QUIET = 3600
UNUSED_ROUTE_LIMIT = 14 * 86400     # a request nobody uses can't prove anything; after this, quiet is enough
LAST_RUN_KEY = "rel:last_verify"
REVIEWER = "Reliability Console"

_INFRA_BLIPS = ("could not be resolved", "connect() failed", "no live upstreams", "upstream timed out")


def _ts(v: Any) -> float:
    if v is None:
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, dt.datetime):
        return (v if v.tzinfo else v.replace(tzinfo=dt.timezone.utc)).timestamp()
    try:
        d = dt.datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return (d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)).timestamp()
    except Exception:
        return 0.0


def _span(seconds: float) -> str:
    s = max(int(seconds), 0)
    if s < 90:
        return f"{s} seconds" if s != 1 else "1 second"
    if s < 5400:
        return f"{round(s / 60)} minutes"
    if s < 36 * 3600:
        h = round(s / 3600)
        return f"{h} hour" + ("s" if h != 1 else "")
    d = round(s / 86400)
    return f"{d} day" + ("s" if d != 1 else "")


def _cadence(sig: Dict[str, Any]) -> Tuple[Optional[float], str]:
    freq = int(sig.get("frequency") or 1)
    if freq <= 1:
        return None, "once"
    gap = max(_ts(sig.get("last_seen_at")) - _ts(sig.get("first_seen_at")), 1) / (freq - 1)
    if gap < 60:
        return gap, "every few seconds" if gap < 20 else "about every minute"
    return gap, f"about every {_span(gap)}"


def _quiet_window(sig: Dict[str, Any]) -> float:
    excerpt = _excerpt(sig)
    if sig.get("component") == "nginx" and any(b in excerpt for b in _INFRA_BLIPS):
        return 3600.0                    # nginx losing the backend for a moment: a restart during an update
    gap, _ = _cadence(sig)
    if gap is None:
        return 86400.0
    return float(min(max(3 * gap, 3600), 8 * 86400))


def _excerpt(sig: Dict[str, Any]) -> str:
    md = sig.get("metadata") or {}
    return str(md.get("raw_excerpt") or "") if isinstance(md, dict) else ""


# ── Which request a finding came from ───────────────────────────────────────────────────────────────────────────────

def _app():
    mod = sys.modules.get("app")
    return getattr(mod, "app", None)


def _match_route(method: str, path: str) -> Optional[str]:
    app = _app()
    if app is None:
        return None
    try:
        from starlette.routing import Match
        scope = {"type": "http", "path": path, "method": method, "root_path": ""}
        for r in app.routes:
            if not hasattr(r, "matches"):
                continue
            match, _ = r.matches(scope)
            if match == Match.FULL and getattr(r, "path", None):
                return f"{method} {r.path}"
    except Exception:
        pass
    return None


_ENDPOINTS: Optional[List[Tuple[str, int, int, str]]] = None


def _endpoint_map() -> List[Tuple[str, int, int, str]]:
    """(file, first line, last line, 'METHOD /path') for every route's function."""
    global _ENDPOINTS
    if _ENDPOINTS is not None:
        return _ENDPOINTS
    out: List[Tuple[str, int, int, str]] = []
    app = _app()
    for r in getattr(app, "routes", []) or []:
        fn = getattr(r, "endpoint", None)
        methods = sorted(getattr(r, "methods", None) or [])
        if fn is None or not methods or not getattr(r, "path", None):
            continue
        try:
            fn = inspect.unwrap(fn)
            lines, start = inspect.getsourcelines(fn)
            out.append((inspect.getsourcefile(fn) or "", start, start + len(lines) - 1, f"{methods[0]} {r.path}"))
        except Exception:
            continue
    if app is not None:
        _ENDPOINTS = out
    return out


_FRAME_RE = re.compile(r'File "(/backend/[^"]+)", line (\d+)')
_LOC_RE = re.compile(r" at (/backend/\S+):(\d+)$")


def _route_from_frames(sig: Dict[str, Any]) -> Optional[str]:
    frames = [(f, int(n)) for f, n in _FRAME_RE.findall(_excerpt(sig))]
    m = _LOC_RE.search(sig.get("description") or "")
    if m:
        frames.append((m.group(1), int(m.group(2))))
    for f, n in frames:                                        # outermost first: the route's own function
        for file, a, b, label in _endpoint_map():
            if file == f and a <= n <= b:
                return label
    return None


_LOCAL_DB_RE = re.compile(r"local_db TableQuery execute error on '([^']+)' \(action=(\w+)\): (.*)")
_PG_ERROR_RE = re.compile(r"ERROR:\s+(.*)$")


def _route_for(sig: Dict[str, Any]) -> Optional[str]:
    if sig.get("route"):
        return sig["route"]
    desc = sig.get("description") or ""
    excerpt = _excerpt(sig)
    if desc.startswith("backend_exception:"):
        r = outcomes.exception_route(desc)
        if r:
            return r
        m = re.search(r"^Request: (\w+) (\S+)", excerpt, re.M)
        if m:
            r = _match_route(m.group(1), m.group(2))
            if r:
                return r
        return _route_from_frames(sig)
    m = _LOCAL_DB_RE.search(excerpt)
    if m:
        table, action, err = m.group(1), m.group(2), m.group(3).strip()
        for e in outcomes.recent_db_errors():
            if e.get("route") and e.get("table") == table and e.get("action") == action:
                return e["route"]
        return None
    m = _PG_ERROR_RE.search(excerpt.splitlines()[0] if excerpt else "")
    if m and sig.get("component") == "db":
        msg = m.group(1).strip()
        msg = re.sub(r" at character \d+$", "", msg)
        for e in outcomes.recent_db_errors():
            if e.get("route") and (e.get("error") or "").strip() == msg:
                return e["route"]
    return None


# ── Checks that can be answered now ─────────────────────────────────────────────────────────────────────────────────

def _probe(sig: Dict[str, Any]) -> Optional[str]:
    """A database error that can be checked again now. Returns what proves it fixed, or None (cannot tell)."""
    excerpt = _excerpt(sig)
    if not excerpt:
        return None
    try:
        from src.fin.db import q, tx
        with tx() as conn:
            m = re.search(r'relation "([\w.]+)" does not exist', excerpt)
            if m:
                ok = q(conn, "SELECT to_regclass(%s) IS NOT NULL AS ok", (m.group(1),))[0]["ok"]
                return f"the table {m.group(1)} exists now" if ok else None
            m = re.search(r'permission denied for (?:table|relation) (\w+)', excerpt)
            if m:
                ok = q(conn, """SELECT to_regclass(%s) IS NOT NULL
                                       AND has_table_privilege(current_user, %s, 'SELECT') AS ok""",
                       (m.group(1), m.group(1)))[0]["ok"]
                return f"the app can read {m.group(1)} now" if ok else None
            lm = _LOCAL_DB_RE.search(excerpt)
            m = re.search(r'column "(\w+)" does not exist', excerpt)
            if m and lm:
                ok = q(conn, """SELECT EXISTS (SELECT 1 FROM information_schema.columns
                                               WHERE table_name = %s AND column_name = %s) AS ok""",
                       (lm.group(1), m.group(1)))[0]["ok"]
                return f"{lm.group(1)} has the column {m.group(1)} now" if ok else None
    except Exception as exc:
        logger.debug("reliability probe failed: %s", exc)
    return None


def _code_changed(sig: Dict[str, Any]) -> Optional[bool]:
    """For a traceback: is the line that failed still in the file? None when the excerpt doesn't show the line."""
    m = _LOC_RE.search(sig.get("description") or "")
    if not m:
        return None
    path, line = m.group(1), m.group(2)
    em = re.search(r'File "' + re.escape(path) + r'", line ' + line + r"[^\n]*\n +(\S[^\n]*)", _excerpt(sig))
    if not em:
        return None
    code = em.group(1).strip()
    if not os.path.exists(path):
        return True
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return all(l.strip() != code for l in fh)
    except Exception:
        return None


# ── Deciding ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _decide_log(sig: Dict[str, Any], now: float) -> Tuple[str, str, Optional[str]]:
    last = _ts(sig.get("last_seen_at"))
    quiet = now - last
    freq = int(sig.get("frequency") or 1)
    route = _route_for(sig)
    if quiet < RECENT:
        return "open", f"Still happening: last seen {_span(quiet)} ago ({freq} times in all).", route
    proof = _probe(sig)
    if proof:
        return "fixed", f"Fixed: checked again now, {proof}.", route
    if route:
        o = outcomes_since_safe(route, last)
        if o["ok"] >= OK_NEEDED and o["fail"] == 0:
            return "fixed", f"Fixed: {route} has worked {o['ok']} times since it last failed {_span(quiet)} ago.", route
        if o["fail"] > 0:
            return ("watching", f"Not seen for {_span(quiet)}, but {route} has failed {o['fail']} times since "
                                f"(look for another finding on it).", route)
        if quiet >= UNUSED_ROUTE_LIMIT:
            return ("fixed", f"Not seen for {_span(quiet)}; {route} has hardly been used since ({o['ok']} times). "
                             f"Cleared: it comes back here if it happens again.", route)
        return ("watching", f"Not seen for {_span(quiet)}. Waiting for {route} to work {OK_NEEDED} times "
                            f"({o['ok']} so far).", route)
    _, cadence = _cadence(sig)
    if _code_changed(sig) and quiet >= CODE_CHANGED_QUIET:
        return "fixed", f"Fixed: the line that failed has been changed, and it has not happened for {_span(quiet)}.", None
    window = _quiet_window(sig)
    if quiet >= window:
        return ("fixed", f"Not seen for {_span(quiet)} (it happened {cadence}). Cleared: it comes back here if it "
                         f"happens again.", None)
    return ("watching", f"Not seen for {_span(quiet)} (it happened {cadence}). Cleared in {_span(window - quiet)} "
                        f"if it stays quiet.", None)


def outcomes_since_safe(route: str, since: float) -> Dict[str, int]:
    try:
        return outcomes.outcomes_since(route, since)
    except Exception:
        return {"ok": 0, "fail": 0, "known": False}


def _decide_twin(sig: Dict[str, Any]) -> Tuple[str, str]:
    from src.services import digital_twin_service as twin
    node_key = (sig.get("description") or "").split(":")[0].strip()
    defn = next((d for d in twin.SYSTEM_NODE_DEFINITIONS if d.get("node_key") == node_key), None)
    if defn is None:
        return "fixed", f"Fixed: the twin no longer checks {node_key}."
    result = twin.compare_states(defn, twin.collect_node_actual_state(defn))
    label = defn.get("label") or node_key
    if result["health_status"] == "healthy":
        twin.resolve_open_anomalies(node_key)
        return "fixed", f"Fixed: checked again now, {label} is healthy."
    return "open", f"Checked again now: {label} is still {result['health_status']} ({'; '.join(result['anomalies'])})."


def _decide_incident(sig: Dict[str, Any]) -> Tuple[str, str]:
    from src.constants import TABLE_INCIDENT_LOG
    component, _, summary = (sig.get("description") or "").partition(": ")
    try:
        rows = (db.table(TABLE_INCIDENT_LOG).select("id").eq("component", component).eq("summary", summary)
                .in_("status", ["open", "escalated"]).limit(50).execute().data or [])
    except Exception:
        return "open", "Could not read the incident log."
    if not rows:
        return "fixed", "Fixed: no incident for it is still open."
    return "open", f"{len(rows)} incident(s) for it are still open."


def check_signal(sig: Dict[str, Any], now: Optional[float] = None) -> Optional[Dict[str, Any]]:
    """The new state of one finding, or None when it is not the console's to check."""
    now = now or time.time()
    kind = sig.get("signal_type")
    route = sig.get("route")
    if kind == "log_error":
        status, verdict, route = _decide_log(sig, now)
    elif kind == "twin_anomaly":
        status, verdict = _decide_twin(sig)
    elif kind == "repeated_failure":
        status, verdict = _decide_incident(sig)
    else:
        return None
    return {"status": status, "verdict": verdict, "route": route}


def _iso(ts: float) -> str:
    return dt.datetime.fromtimestamp(ts, dt.timezone.utc).replace(microsecond=0).isoformat()


def verify_all(actor: str = REVIEWER) -> Dict[str, Any]:
    """Check every finding that is not closed, then close the proposals whose findings are all fixed."""
    now = time.time()
    rows = (db.table(TABLE_CAPABILITY_SIGNALS).select("*").in_("status", ["open", "watching"])
            .order("last_seen_at", desc=True).limit(2000).execute().data or [])
    counts = {"open": 0, "watching": 0, "fixed": 0, "skipped": 0}
    newly_fixed: List[str] = []
    for sig in rows:
        try:
            res = check_signal(sig, now)
        except Exception as exc:
            logger.error("reliability verify %s failed: %s", sig.get("id"), exc)
            res = None
        if res is None:
            counts["skipped"] += 1
            continue
        counts[res["status"]] += 1
        patch: Dict[str, Any] = {"status": res["status"], "verdict": res["verdict"], "verified_at": _iso(now),
                                 "status_by": actor}
        if res.get("route"):
            patch["route"] = res["route"]
        if res["status"] == "fixed":
            patch["fixed_at"] = _iso(now)
            newly_fixed.append(sig.get("description") or "")
        try:
            db.table(TABLE_CAPABILITY_SIGNALS).update(patch).eq("id", sig["id"]).execute()
        except Exception as exc:
            logger.error("reliability verify: saving %s failed: %s", sig.get("id"), exc)
    closed = close_finished_proposals()
    summary = {"checked": len(rows), **counts, "proposals_closed": closed, "checked_at": _iso(now), "by": actor}
    if newly_fixed or closed:
        audit_event("reliability_findings_verified", {**summary, "fixed_findings": newly_fixed[:50]},
                    event_class="reliability", action="verify", outcome="success",
                    subject_type="capability_signal", subject_id="system")
    try:
        import json
        r = outcomes._redis()
        if r is not None:
            r.set(LAST_RUN_KEY, json.dumps(summary), ex=30 * 86400)
    except Exception:
        pass
    return summary


def last_run() -> Optional[Dict[str, Any]]:
    try:
        import json
        r = outcomes._redis()
        raw = r.get(LAST_RUN_KEY) if r is not None else None
        return json.loads(raw) if raw else None
    except Exception:
        return None


# ── Proposals ───────────────────────────────────────────────────────────────────────────────────────────────────────

_ACTIVE_PROPOSALS = ["proposed", "approved", "deferred"]


def _signal_states(ids: List[str]) -> Dict[str, str]:
    ids = [i for i in ids if i]
    if not ids:
        return {}
    rows = db.table(TABLE_CAPABILITY_SIGNALS).select("id,status").in_("id", ids).execute().data or []
    return {str(r["id"]): r.get("status") or "open" for r in rows}


def progress(proposals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Adds verification: how many of each proposal's findings are fixed, watched, open or dismissed."""
    all_ids = sorted({str(i) for p in proposals for i in (p.get("signal_ids") or [])})
    try:
        states = _signal_states(all_ids)
    except Exception:
        states = {}
    for p in proposals:
        ids = [str(i) for i in (p.get("signal_ids") or [])]
        v = {"total": len(ids), "fixed": 0, "watching": 0, "open": 0, "dismissed": 0}
        for i in ids:
            s = states.get(i, "fixed")          # a finding that was deleted is not an open one
            v[s if s in v else "open"] += 1
        p["verification"] = v
    return proposals


def close_finished_proposals() -> int:
    from src.services.capability_engine import update_proposal_status
    try:
        rows = (db.table(TABLE_CAPABILITY_PROPOSALS).select("id,capability_name,signal_ids,status")
                .in_("status", _ACTIVE_PROPOSALS).limit(500).execute().data or [])
    except Exception:
        return 0
    closed = 0
    for p in progress(rows):
        v = p["verification"]
        if v["total"] and v["fixed"] + v["dismissed"] == v["total"]:
            extra = f" ({v['dismissed']} dismissed by a person)" if v["dismissed"] else ""
            update_proposal_status(p["id"], "implemented", reviewer=REVIEWER,
                                   notes=f"Checked automatically: every finding behind it is fixed{extra}.")
            closed += 1
    return closed


# ── Background loop ─────────────────────────────────────────────────────────────────────────────────────────────────

class ReliabilityVerifier:
    """Checks the findings 3 minutes after the app starts (so an update is checked straight away), then every 30."""

    first_delay = 180
    interval = 1800

    async def run_loop(self) -> None:
        await asyncio.sleep(self.first_delay)
        while True:
            try:
                s = await asyncio.to_thread(verify_all)
                logger.info("reliability verify: %s", s)
            except Exception as exc:
                logger.error("reliability verify loop: %s", exc)
            await asyncio.sleep(self.interval)
