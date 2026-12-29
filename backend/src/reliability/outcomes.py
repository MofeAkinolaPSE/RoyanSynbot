"""What the Reliability Console needs to re-check a finding (29 Dec 2026).

A finding is fixed when the same thing that failed has been used again and worked. So the backend keeps, per
request route ("POST /pharmacy/inventory/drugs"), the times of its recent successes and failures, and remembers
which route an error came from:

- an unhandled exception: its fingerprint (the one the log watcher makes) -> the route;
- a database error caught in local_db: the table, action and message -> the route.

All of it lives in Redis, bounded (the last 200 times per route, the last 300 database errors, 15 days), and holds
no patient data: route templates only ("/patients/{patient_id}"), never the real path or any value.
Recording never fails a request: with no Redis it does nothing.
"""
from __future__ import annotations

import contextvars
import json
import logging
import re
import time
import uuid
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

OK_KEY = "rel:ok:{}"
FAIL_KEY = "rel:fail:{}"
EXC_ROUTES_KEY = "rel:exc_routes"
DB_ERRORS_KEY = "rel:db_errors"
_KEEP_PER_ROUTE = 200
_TTL = 15 * 86400
_NOT_COUNTED = {401, 403, 404, 405}     # refused or unknown: says nothing about whether the code works

_current_scope: contextvars.ContextVar[Optional[dict]] = contextvars.ContextVar("rel_scope", default=None)
_UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_NUM_RE = re.compile(r"\b\d{3,}\b")


def _redis():
    try:
        from src.cache import get_redis_client
        return get_redis_client()
    except Exception:
        return None


def route_label(scope: Optional[dict]) -> Optional[str]:
    """'POST /fin/items/{item_id}/price' for a matched route; the path with ids taken out when unmatched."""
    if not scope or scope.get("type") != "http":
        return None
    method = scope.get("method", "")
    route = scope.get("route")
    path = getattr(route, "path", None)
    if not path:
        path = _NUM_RE.sub("{n}", _UUID_RE.sub("{id}", scope.get("path", "")))
    return f"{method} {path}"


def current_route() -> Optional[str]:
    return route_label(_current_scope.get())


class RouteOutcomeMiddleware:
    """Pure ASGI (no BaseHTTPMiddleware cost): notes each request's outcome against its route."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or not str(scope.get("path", "")).startswith("/") \
                or scope.get("method") == "OPTIONS":
            await self.app(scope, receive, send)
            return
        token = _current_scope.set(scope)
        status = {"code": 500}

        async def _send(message):
            if message.get("type") == "http.response.start":
                status["code"] = int(message.get("status", 500))
            await send(message)

        try:
            await self.app(scope, receive, _send)
        except Exception:
            status["code"] = 500
            raise
        finally:
            _current_scope.reset(token)
            _note(route_label(scope), status["code"])


def _note(label: Optional[str], code: int) -> None:
    if not label or code in _NOT_COUNTED or label.endswith(("/health", "/healthz")):
        return
    r = _redis()
    if r is None:
        return
    key = (FAIL_KEY if code >= 500 else OK_KEY).format(label)
    now = time.time()
    try:
        p = r.pipeline(transaction=False)
        p.zadd(key, {f"{now:.3f}-{uuid.uuid4().hex[:6]}": now})
        p.zremrangebyrank(key, 0, -(_KEEP_PER_ROUTE + 1))
        p.expire(key, _TTL)
        p.execute()
    except Exception:
        pass


def outcomes_since(label: str, since_ts: float) -> Dict[str, int]:
    """How many times the route worked / failed after `since_ts` (unix seconds)."""
    r = _redis()
    if r is None or not label:
        return {"ok": 0, "fail": 0, "known": False}
    try:
        return {"ok": int(r.zcount(OK_KEY.format(label), f"({since_ts}", "+inf")),
                "fail": int(r.zcount(FAIL_KEY.format(label), f"({since_ts}", "+inf")), "known": True}
    except Exception:
        return {"ok": 0, "fail": 0, "known": False}


# ── Where an error came from ────────────────────────────────────────────────────────────────────────────────────────

def _root_exception(exc: BaseException) -> BaseException:
    """The first exception Python prints for a chain: the one the log watcher's traceback block ends on."""
    seen = set()
    while id(exc) not in seen:
        seen.add(id(exc))
        nxt = exc.__cause__ or (None if exc.__suppress_context__ else exc.__context__)
        if nxt is None:
            break
        exc = nxt
    return exc


def exception_fingerprint(exc: BaseException) -> str:
    """The same text the log watcher puts in the signal's description: class and the app's innermost frame."""
    root = _root_exception(exc)
    cls = type(root)
    name = cls.__qualname__ if cls.__module__ in ("builtins", "__main__") else f"{cls.__module__}.{cls.__qualname__}"
    last = app = None
    tb = root.__traceback__
    while tb is not None:
        fn = tb.tb_frame.f_code.co_filename
        last = f"{fn}:{tb.tb_lineno}"
        if "/backend/" in fn and not fn.endswith("/middleware.py"):
            app = last
        tb = tb.tb_next
    return f"backend_exception: {name} at {app or last or 'unknown_location'}"


def note_exception(exc: BaseException, scope: Optional[dict]) -> None:
    label = route_label(scope)
    r = _redis()
    if r is None or not label:
        return
    try:
        r.hset(EXC_ROUTES_KEY, exception_fingerprint(exc), label)
        r.expire(EXC_ROUTES_KEY, _TTL)
    except Exception:
        pass


def note_db_error(table: str, action: str, error: Any) -> None:
    """Called where local_db logs a failed query: which route asked for it."""
    r = _redis()
    if r is None:
        return
    first = str(error).strip().splitlines()[0][:300] if str(error).strip() else ""
    try:
        r.lpush(DB_ERRORS_KEY, json.dumps({"ts": time.time(), "table": table, "action": action,
                                           "route": current_route(), "error": first}))
        r.ltrim(DB_ERRORS_KEY, 0, 299)
        r.expire(DB_ERRORS_KEY, _TTL)
    except Exception:
        pass


def exception_route(fingerprint: str) -> Optional[str]:
    r = _redis()
    if r is None:
        return None
    try:
        return r.hget(EXC_ROUTES_KEY, fingerprint)
    except Exception:
        return None


def recent_db_errors() -> List[Dict[str, Any]]:
    r = _redis()
    if r is None:
        return []
    try:
        return [json.loads(x) for x in r.lrange(DB_ERRORS_KEY, 0, -1)]
    except Exception:
        return []
