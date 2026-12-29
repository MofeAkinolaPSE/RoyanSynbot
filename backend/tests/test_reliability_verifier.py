"""The Reliability Console's own check of its findings (29 Dec 2026): how a log finding is judged."""
import time

from src.reliability import outcomes, verifier


def _sig(minutes_ago, freq=5, span_minutes=60, **kw):
    now = time.time()
    last = now - minutes_ago * 60
    return {"signal_type": "log_error", "component": kw.pop("component", "backend_exception"),
            "description": kw.pop("description", "backend_exception: KeyError at /nowhere.py:1"),
            "frequency": freq, "first_seen_at": last - span_minutes * 60, "last_seen_at": last,
            "metadata": {"raw_excerpt": kw.pop("excerpt", "")}, **kw}


def _no_db(monkeypatch, ok=0, fail=0, route=None):
    monkeypatch.setattr(verifier, "_probe", lambda s: None)
    monkeypatch.setattr(verifier, "_route_for", lambda s: route)
    monkeypatch.setattr(verifier, "outcomes_since_safe", lambda r, t: {"ok": ok, "fail": fail, "known": True})


def test_recent_is_not_fixed(monkeypatch):
    _no_db(monkeypatch)
    status, verdict, _ = verifier._decide_log(_sig(2), time.time())
    assert status == "open" and verdict.startswith("Still happening")


def test_request_that_worked_three_times_is_fixed(monkeypatch):
    _no_db(monkeypatch, ok=3, route="POST /pharmacy/inventory/drugs")
    status, verdict, route = verifier._decide_log(_sig(30), time.time())
    assert status == "fixed" and "worked 3 times" in verdict and route == "POST /pharmacy/inventory/drugs"


def test_request_not_used_enough_is_watched(monkeypatch):
    _no_db(monkeypatch, ok=1, route="POST /x")
    status, verdict, _ = verifier._decide_log(_sig(30), time.time())
    assert status == "watching" and "(1 so far)" in verdict


def test_request_failing_again_is_not_cleared(monkeypatch):
    _no_db(monkeypatch, ok=9, fail=2, route="POST /x")
    assert verifier._decide_log(_sig(30), time.time())[0] == "watching"


def test_no_request_waits_three_gaps(monkeypatch):
    _no_db(monkeypatch)
    # 5 times over 4 hours: about hourly, so 3 hours of quiet are needed
    assert verifier._decide_log(_sig(60, freq=5, span_minutes=240), time.time())[0] == "watching"
    assert verifier._decide_log(_sig(200, freq=5, span_minutes=240), time.time())[0] == "fixed"


def test_weekly_error_waits_at_most_eight_days(monkeypatch):
    _no_db(monkeypatch)
    s = _sig(60, freq=3, span_minutes=14 * 24 * 60)
    assert verifier._quiet_window(s) == 8 * 86400


def test_probe_proves_fixed(monkeypatch):
    _no_db(monkeypatch)
    monkeypatch.setattr(verifier, "_probe", lambda s: "the table x exists now")
    status, verdict, _ = verifier._decide_log(_sig(30), time.time())
    assert status == "fixed" and "exists now" in verdict


def test_fingerprint_matches_the_watcher():
    def inner():
        raise ValueError("v")
    try:
        try:
            inner()
        except ValueError as e:
            raise KeyError("k") from e
    except KeyError as e:
        fp = outcomes.exception_fingerprint(e)
    # Python prints the cause first, and the watcher's block ends on it
    assert fp.startswith("backend_exception: ValueError at ") and fp.endswith(":" + str(inner.__code__.co_firstlineno + 1))
