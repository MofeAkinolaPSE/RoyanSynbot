#!/usr/bin/env python3
"""Log-tail watcher sidecar.

Watches docker logs for the backend/nginx/db containers, normalizes and
fingerprints recurring errors (PHI-scrubbed), and posts them to the backend's
internal signal-ingestion endpoint so they flow into the existing
capability-discovery proposal queue instead of a separate, parallel system.

This is the primary detection layer for this codebase specifically: the
shared DB-query helper (backend/src/local_db.py) only re-raises exceptions
for insert/update/upsert actions — select failures (missing tables/columns,
the majority of real bugs found in this app) are caught and only logged, so
they never reach a Python-exception-based tracker. Matching the literal log
line format here is what actually catches them.

Does not mount the Docker socket directly — talks to a docker-socket-proxy
(tecnativa/docker-socket-proxy) that only allows read-only container/log/
event operations (CONTAINERS, LOGS, EVENTS; POST=0 blocks every mutating
call). See deploy/docker-compose.yml for the isolated network topology.
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from typing import Optional

import docker
import requests

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("log_watcher")

DOCKER_PROXY_URL = os.environ.get("DOCKER_PROXY_URL", "tcp://docker-socket-proxy:2375")
BACKEND_INTERNAL_URL = os.environ.get("BACKEND_INTERNAL_URL", "http://backend:8000")
INTERNAL_SIGNAL_KEY = os.environ.get("INTERNAL_SIGNAL_KEY", "")
POLL_INTERVAL_SECONDS = int(os.environ.get("POLL_INTERVAL_SECONDS", "15"))

WATCHED_CONTAINERS = {"royan_backend", "royan_nginx", "royan_db"}

# Container name -> [(pattern, severity), ...]. First match wins per line.
PATTERNS: dict[str, list[tuple[re.Pattern, str]]] = {
    "royan_backend": [
        (re.compile(r"local_db TableQuery execute error on "), "medium"),
    ],
    "royan_nginx": [
        (re.compile(r"no live upstreams"), "high"),
        (re.compile(r"could not be resolved"), "high"),
        (re.compile(r"upstream timed out"), "medium"),
        (re.compile(r"connect\(\) failed"), "medium"),
        (re.compile(r"SSL_do_handshake\(\) failed"), "low"),
    ],
    "royan_db": [
        (re.compile(r"\bPANIC:  "), "critical"),
        (re.compile(r"\bFATAL:  "), "high"),
        (re.compile(r"\bERROR:  "), "medium"),
    ],
}

TRACEBACK_START = re.compile(r"^Traceback \(most recent call last\):")
FILE_LINE_RE = re.compile(r'File "([^"]+)", line (\d+)')
# Another worker's log line written into the middle of a traceback (three uvicorn workers share one stream): it is not
# the exception line. Before (28 Dec 2026) it ended the block and the finding was named "INFO at ...".
LOG_LINE_RE = re.compile(r"^(INFO|WARNING|DEBUG|ERROR|CRITICAL)(:|\s)")
REQUEST_500_RE = re.compile(r'"(GET|POST|PUT|PATCH|DELETE) ([^ "?]+)[^"]*" 5\d\d')
# The backend's own handler logs this line, then the traceback, in one write: the request the traceback belongs to.
UNHANDLED_RE = re.compile(r"Unhandled exception: (GET|POST|PUT|PATCH|DELETE) (\S+)")
APP_PATH = "/backend/"

# ---------------------------------------------------------------------------
# Normalization / fingerprinting — required both for correct dedup
# (record_signal upserts on exact signal_type+description match) and for PHI
# safety: Postgres/psycopg2 error text quotes the actual failing value
# (e.g. "Key (mrn)=(...) already exists"), so raw error text must never flow
# untouched into royan_capability_signals.description.
# ---------------------------------------------------------------------------
_UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_TS_RE = re.compile(r"\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?")
_QUOTED_SINGLE_RE = re.compile(r"'[^']*'")
_QUOTED_DOUBLE_RE = re.compile(r'"[^"]*"')
_LONG_NUM_RE = re.compile(r"\b\d{3,}\b")
# nginx's own time stamp, worker and connection numbers, and client addresses: before 29 Dec 2026 they were left in,
# so every nginx line was a finding of its own, seen once. A Postgres process id under 100 ("[97]") did the same.
_NGINX_TS_RE = re.compile(r"\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}")
_NGINX_CONN_RE = re.compile(r"\b\d+#\d+: \*\d+")
_IP_RE = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
_PID_RE = re.compile(r"\[\d+\]")


def normalize(text: str) -> str:
    text = _UUID_RE.sub("<uuid>", text)
    text = _TS_RE.sub("<ts>", text)
    text = _NGINX_TS_RE.sub("<ts>", text)
    text = _NGINX_CONN_RE.sub("<num>#<num>: *<num>", text)
    text = _IP_RE.sub("<ip>", text)
    text = _PID_RE.sub("[<num>]", text)
    text = _QUOTED_SINGLE_RE.sub("'<val>'", text)
    text = _QUOTED_DOUBLE_RE.sub('"<val>"', text)
    text = _LONG_NUM_RE.sub("<num>", text)
    return text.strip()


def _excerpt(buf: list, request: Optional[str]) -> str:
    """What an engineer needs, in 2,000 characters: the exception (values scrubbed), the request that failed, and the
    app's own frames with their code lines. Before (28 Dec 2026) the first 2,000 characters were kept, which are the
    framework's frames, and the app's frames and the exception itself were cut off."""
    out = [f"Exception: {normalize(buf[-1].strip())[:400]}"]
    if request:
        out.append(f"Request: {request}")
    frames = []
    for i, line in enumerate(buf):
        m = FILE_LINE_RE.search(line)
        if m and APP_PATH in m.group(1):
            code = buf[i + 1].strip() if i + 1 < len(buf) and not FILE_LINE_RE.search(buf[i + 1]) else ""
            frames.append(f"{line.strip()}\n    {code}" if code else line.strip())
    if frames:
        out.append("App frames (outermost first):")
        out.extend(frames[-12:])
    tail = [l.rstrip() for l in buf[-7:-1] if l.strip() and not l.strip().startswith("^")]
    if tail:
        out.append("Last frames:")
        out.extend(tail)
    text = "\n".join(out)
    return text if len(text) <= 2000 else text[:600] + "\n...\n" + text[-1390:]


def post_signal(component: str, description: str, source_container: str, raw_excerpt: str, severity: str) -> None:
    if not INTERNAL_SIGNAL_KEY:
        logger.error("INTERNAL_SIGNAL_KEY not set — dropping signal instead of posting unauthenticated")
        return
    try:
        resp = requests.post(
            f"{BACKEND_INTERNAL_URL}/internal/reliability/log-signal",
            json={
                "component": component,
                "description": description,
                "source_container": source_container,
                "raw_excerpt": raw_excerpt[:2000],
                "severity": severity,
            },
            headers={"X-Internal-Key": INTERNAL_SIGNAL_KEY},
            timeout=5,
        )
        if resp.status_code != 200:
            logger.warning("post_signal rejected (%s): %s", resp.status_code, resp.text[:300])
        else:
            logger.info("posted signal: %s", description[:120])
    except Exception as exc:
        logger.error("post_signal request failed: %s", exc)


class ContainerFollower(threading.Thread):
    """Follows one container's log stream, matching patterns line-by-line."""

    def __init__(self, client: "docker.DockerClient", container_name: str):
        super().__init__(daemon=True)
        self.client = client
        self.container_name = container_name
        # Named _stop_event, not _stop — threading.Thread has its own internal
        # _stop() method (called from is_alive() once a thread finishes); an
        # attribute named self._stop shadows it and crashes every later
        # is_alive() call on this thread with "'Event' object is not callable".
        self._stop_event = threading.Event()
        self._traceback_buf: list[str] = []
        self._request: Optional[str] = None
        self._last_post: tuple = ("", 0.0)

    def stop(self) -> None:
        self._stop_event.set()

    def _handle_traceback_buffering(self, line: str) -> bool:
        """Returns True if the line was consumed as part of traceback handling."""
        if TRACEBACK_START.match(line):
            self._traceback_buf = [line]
            return True

        if not self._traceback_buf:
            m = UNHANDLED_RE.search(line)
            if m:
                self._request = f"{m.group(1)} {_UUID_RE.sub('<uuid>', _LONG_NUM_RE.sub('<num>', m.group(2)))}"
            return False

        if line.startswith((" ", "\t")):
            # Frame line ("File ...", or the source excerpt) — keep buffering.
            self._traceback_buf.append(line)
            return True

        if LOG_LINE_RE.match(line) and len(self._traceback_buf) < 400:
            # another worker's log line: not the end of this traceback. A failed request is kept as context.
            m = REQUEST_500_RE.search(line)
            if m:
                self._request = f"{m.group(1)} {_LONG_NUM_RE.sub('<num>', m.group(2))}"
            self._match_patterns(line)      # still a finding of its own when it is one
            return True

        # First non-indented line after the traceback start is the exception
        # line — Python's traceback format guarantees exactly one such line
        # terminates the block.
        self._traceback_buf.append(line)
        buf, self._traceback_buf = self._traceback_buf, []

        exception_line = buf[-1].strip()
        exc_class = exception_line.split(":", 1)[0].strip()
        last_frame: Optional[str] = None
        app_frame: Optional[str] = None
        for frame_line in buf:
            m = FILE_LINE_RE.search(frame_line)
            if m:
                last_frame = f"{m.group(1)}:{m.group(2)}"
                if APP_PATH in m.group(1) and not m.group(1).endswith("/middleware.py"):
                    app_frame = last_frame

        # Fingerprint on (exception class, the app's own innermost frame) rather than the free-text message — the
        # message may carry PHI, the type and location don't. The app's frame names the bug; a library's does not.
        description = f"backend_exception: {exc_class} at {app_frame or last_frame or 'unknown_location'}"
        request, self._request = getattr(self, "_request", None), None
        # Starlette logs the same exception again after the backend's handler has ("Exception in ASGI application"):
        # one error, one count. The first copy carries the request; the second would overwrite it.
        last_desc, last_at = self._last_post
        if not request and last_desc == description and time.monotonic() - last_at < 3:
            return True
        self._last_post = (description, time.monotonic())
        post_signal(
            component="backend_exception",
            description=description,
            source_container="royan_backend",
            raw_excerpt=_excerpt(buf, request),
            severity="high",
        )
        return True

    def _handle_line(self, line: str) -> None:
        stripped_name = self.container_name.lstrip("/")

        if stripped_name == "royan_backend" and self._handle_traceback_buffering(line):
            return
        self._match_patterns(line)

    def _match_patterns(self, line: str) -> None:
        stripped_name = self.container_name.lstrip("/")
        for pattern, severity in PATTERNS.get(stripped_name, []):
            if pattern.search(line):
                component = stripped_name.replace("royan_", "")
                fingerprint = normalize(line)
                post_signal(
                    component=component,
                    description=f"{component}: {fingerprint}",
                    source_container=stripped_name,
                    raw_excerpt=line,
                    severity=severity,
                )
                return

    def run(self) -> None:
        try:
            container = self.client.containers.get(self.container_name)
        except Exception as exc:
            logger.warning("could not attach to %s: %s", self.container_name, exc)
            return

        logger.info("following logs for %s", self.container_name)
        try:
            for raw_line in container.logs(stream=True, follow=True, since=int(time.time())):
                if self._stop_event.is_set():
                    break
                try:
                    line = raw_line.decode("utf-8", errors="replace").rstrip("\n")
                except Exception:
                    continue
                if line:
                    self._handle_line(line)
        except Exception as exc:
            logger.warning("log stream for %s ended: %s", self.container_name, exc)


def main() -> None:
    # Fail closed, but idle rather than exit: with restart: unless-stopped an
    # exit would just churn the container forever. Warn periodically so the
    # missing env var is visible in `docker logs` without restart spam.
    while not INTERNAL_SIGNAL_KEY:
        logger.error(
            "INTERNAL_SIGNAL_KEY is not set — watcher idle. Add it to deploy/.env "
            "(python -c \"import secrets; print(secrets.token_hex(32))\") and "
            "recreate this container."
        )
        time.sleep(600)

    client = docker.DockerClient(base_url=DOCKER_PROXY_URL)
    followers: dict[str, ContainerFollower] = {}

    logger.info("log-tail watcher starting, watching: %s", ", ".join(sorted(WATCHED_CONTAINERS)))

    while True:
        try:
            containers = client.containers.list(filters={"status": "running"})
            live_names = {c.name for c in containers if c.name in WATCHED_CONTAINERS}

            for name in live_names:
                existing = followers.get(name)
                if existing is None or not existing.is_alive():
                    follower = ContainerFollower(client, name)
                    follower.start()
                    followers[name] = follower

            for name in list(followers.keys()):
                if name not in live_names and not followers[name].is_alive():
                    del followers[name]
        except Exception as exc:
            logger.error("container discovery loop failed: %s", exc)

        time.sleep(POLL_INTERVAL_SECONDS)


if __name__ == "__main__":
    main()
