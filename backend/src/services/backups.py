"""
Automatic backups - the database dump and the PACS images
=========================================================
User, 10 Dec 2026: "make it automatic - every day, once the time is set, the data dump is saved to a folder on
the server", and back up the PACS images (F:\\RoyanPacs) every night. Modelled on ACE's Settings > Data Backup
(Placewaresynbot routers/backup.py), with two changes: the dump is SAVED on the server by itself instead of waiting
for someone to download it, and the PACS images are copied too.

Where things go (docker-compose.yml mounts these into the backend):

  /backups/main   BACKUP_DIR          the dump, every night - e.g. C:\\RoyanBackups\\db  (/mnt/c/RoyanBackups/db)
  /backups/copy   BACKUP_COPY_DIR     a second copy of the dump on ANOTHER disk - e.g. F:\\RoyanBackups\\db
  /backups/pacs   PACS_BACKUP_DIR     the PACS image mirror - must be a different physical disk from the images
  /pacs/images    PACS_IMAGES_DIR     the images (read-only), and /pacs/index the Orthanc volume, where images
  /pacs/index                         lived before they were moved (read-only)

The *_HOST environment variables carry the same paths as the server sees them, for the screen; an empty one means
"not set up" (the mount then falls back to a hidden Docker volume, which is no backup at all - the screen says so).

The leader worker calls tick() every few minutes. A backup is due once a day at run_hour (Lagos time); one missed
because the server was off is made as soon as it is back. Every run is a row in royan_backups. Runs go in a
background thread so a 5 GB dump or a first 300 GB image copy never holds a web request open.

The database dump is pg_dump's custom format (.dump): compressed, and restored with pg_restore - the same format
deploy/restore_full.sh loads.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

MAIN_DIR = os.getenv("BACKUP_MAIN_PATH", "/backups/main")
COPY_DIR = os.getenv("BACKUP_COPY_PATH", "/backups/copy")
PACS_DIR = os.getenv("PACS_BACKUP_PATH", "/backups/pacs")
PACS_SOURCES = [p for p in os.getenv("PACS_SOURCE_PATHS", "/pacs/images,/pacs/index").split(",") if p]

LAGOS = dt.timezone(dt.timedelta(hours=1), "WAT")      # Nigeria keeps UTC+1 all year
STALE = dt.timedelta(minutes=20)                       # a RUNNING row whose heartbeat is older was interrupted
_NAME = re.compile(r"^royan_backup_\d{4}-\d{2}-\d{2}_\d{4}_(scheduled|manual)\.dump$")
_HEX2 = re.compile(r"^[0-9a-f]{2}$")


def host_path(which: str) -> str:
    """The folder as the server sees it ('' = not set up)."""
    return {"main": os.getenv("BACKUP_MAIN_HOST", ""), "copy": os.getenv("BACKUP_COPY_HOST", ""),
            "pacs": os.getenv("PACS_BACKUP_HOST", "")}[which].strip()


def _now() -> dt.datetime:
    return dt.datetime.now(LAGOS)


def settings(conn) -> Dict[str, Any]:
    return q1(conn, "SELECT * FROM royan_backup_settings WHERE id=1") or {
        "db_enabled": True, "pacs_enabled": True, "run_hour": 21, "keep_last": 14, "updated_at": _now()}


def last_due(s: Dict[str, Any], now: Optional[dt.datetime] = None) -> dt.datetime:
    """The most recent run_hour that has passed (Lagos time)."""
    now = (now or _now()).astimezone(LAGOS)
    at = now.replace(hour=int(s["run_hour"]), minute=0, second=0, microsecond=0)
    return at if at <= now else at - dt.timedelta(days=1)


def next_due(s: Dict[str, Any], now: Optional[dt.datetime] = None) -> dt.datetime:
    return last_due(s, now) + dt.timedelta(days=1)


def _disk(path: str) -> Optional[Dict[str, int]]:
    try:
        u = shutil.disk_usage(path)
        return {"total": u.total, "free": u.free, "used": u.used}
    except OSError:
        return None


def _sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ── starting a run ───────────────────────────────────────────────────────────

def _claim(what: str, kind: str, actor: Optional[str]) -> Optional[str]:
    """Insert the RUNNING row, unless one of the same kind is already running. Returns its id."""
    with tx() as conn:
        ex(conn, "SELECT pg_advisory_xact_lock(72031911)")
        ex(conn, """UPDATE royan_backups SET status='FAILED', finished_at=now(),
                    error='Interrupted - the server restarted while this backup was being made'
                    WHERE status='RUNNING' AND heartbeat_at < now() - %s::interval""", (f"{int(STALE.total_seconds())} seconds",))
        if q1(conn, "SELECT 1 FROM royan_backups WHERE what=%s AND status='RUNNING'", (what,)):
            return None
        return str(q1(conn, "INSERT INTO royan_backups (what, kind, requested_by) VALUES (%s,%s,%s) RETURNING id",
                      (what, kind, actor))["id"])


def _beat(bid: str, **fields: Any) -> None:
    sets = ", ".join(f"{k}=%s" for k in fields)
    with tx() as conn:
        ex(conn, f"UPDATE royan_backups SET heartbeat_at=now(){', ' + sets if sets else ''} WHERE id=%s",
           (*fields.values(), bid))


def _finish(bid: str, status: str, **fields: Any) -> None:
    from src.fin.db import jsonb
    if "saved_to" in fields:
        fields["saved_to"] = jsonb(fields["saved_to"])
    sets = ", ".join(f"{k}=%s" for k in fields)
    with tx() as conn:
        ex(conn, f"UPDATE royan_backups SET status=%s, finished_at=now(), heartbeat_at=now(){', ' + sets if sets else ''} WHERE id=%s",
           (status, *fields.values(), bid))


def start(what: str, kind: str, actor: Optional[str], wait: bool = False) -> Optional[str]:
    """Claim and run a backup in a background thread (or in this one when wait=True). None = one is already running."""
    if what == "PACS" and not host_path("pacs"):
        raise ValueError("No PACS backup disk is set up yet: set PACS_BACKUP_DIR in deploy/.env to a folder on a "
                         "different physical disk from the images, then restart the backend.")
    bid = _claim(what, kind, actor)
    if not bid:
        return None
    job = _dump_database if what == "DATABASE" else _copy_pacs

    def _run():
        try:
            job(bid, kind)
        except Exception as exc:                       # never leave a row RUNNING
            log.exception("backup %s failed", what)
            _finish(bid, "FAILED", error=str(exc)[:500])

    if wait:
        _run()
    else:
        threading.Thread(target=_run, name=f"backup-{what.lower()}", daemon=True).start()
    return bid


# ── the database dump ────────────────────────────────────────────────────────

def _pg_dump() -> Optional[str]:
    return shutil.which("pg_dump")


def _dump_database(bid: str, kind: str) -> None:
    url = os.getenv("DATABASE_URL", "")
    if not _pg_dump() or not url:
        raise RuntimeError("pg_dump is not in the backend image - rebuild the backend (docker compose build backend)")
    os.makedirs(MAIN_DIR, exist_ok=True)
    name = f"royan_backup_{_now():%Y-%m-%d_%H%M}_{kind.lower()}.dump"
    path = os.path.join(MAIN_DIR, name)
    _beat(bid, file_name=name)
    proc = subprocess.Popen([_pg_dump(), "--format=custom", "--compress=6", "--file", path + ".partial", url],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    while proc.poll() is None:                          # keep the heartbeat moving while pg_dump works
        time.sleep(15)
        try:
            _beat(bid, size_bytes=os.path.getsize(path + ".partial"))
        except OSError:
            _beat(bid)
    if proc.returncode != 0:
        err = (proc.stderr.read() if proc.stderr else b"").decode("utf-8", "replace")
        try:
            os.remove(path + ".partial")
        except OSError:
            pass
        raise RuntimeError(err.strip()[:500] or f"pg_dump stopped with code {proc.returncode}")
    os.replace(path + ".partial", path)
    size, digest = os.path.getsize(path), _sha256(path)
    saved: List[Dict[str, Any]] = [{"where": "main", "path": host_path("main") or MAIN_DIR, "ok": True}]
    warning = None
    if host_path("copy"):
        try:
            os.makedirs(COPY_DIR, exist_ok=True)
            shutil.copyfile(path, os.path.join(COPY_DIR, name + ".partial"))
            os.replace(os.path.join(COPY_DIR, name + ".partial"), os.path.join(COPY_DIR, name))
            if os.path.getsize(os.path.join(COPY_DIR, name)) != size:
                raise OSError("the copy is not the same size as the original")
            saved.append({"where": "copy", "path": host_path("copy"), "ok": True})
        except OSError as exc:
            saved.append({"where": "copy", "path": host_path("copy"), "ok": False, "error": str(exc)[:200]})
            warning = f"Saved, but the second copy failed: {exc}"[:500]
    notes_warning = _copy_scanned_notes()
    warning = "; ".join(w for w in (warning, notes_warning) if w)[:500] or None
    _finish(bid, "READY", size_bytes=size, sha256=digest, saved_to=saved, warning=warning)
    with tx() as conn:
        _prune(conn, int(settings(conn)["keep_last"]))


def _copy_scanned_notes() -> Optional[str]:
    """The scanned physician notes go with the dump: new pages are copied into scanned-notes/ beside it, in both places.
    A page never changes once stored and nothing is deleted from the copies. Returns a warning, or None."""
    src = os.getenv("SCANNED_NOTES_PATH", "/app/scanned-notes")
    if not os.path.isdir(src):
        return None
    failed = 0
    for root in (MAIN_DIR, COPY_DIR if host_path("copy") else None):
        if not root:
            continue
        for dirpath, _dirs, files in os.walk(src):
            for f in files:
                full = os.path.join(dirpath, f)
                dst = os.path.join(root, "scanned-notes", os.path.relpath(full, src))
                try:
                    if f.endswith(".partial") or (os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(full)):
                        continue
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    shutil.copyfile(full, dst + ".partial")
                    os.replace(dst + ".partial", dst)
                except OSError:
                    failed += 1
    return f"{failed} scanned note(s) could not be copied" if failed else None


def _prune(conn, keep: int) -> None:
    """Keep the newest `keep` dumps in each folder; older files are removed."""
    for folder in (MAIN_DIR, COPY_DIR if host_path("copy") else None):
        if not folder or not os.path.isdir(folder):
            continue
        names = sorted((n for n in os.listdir(folder) if _NAME.match(n)), reverse=True)
        for n in names[keep:]:
            try:
                os.remove(os.path.join(folder, n))
            except OSError:
                pass
    left = set(os.listdir(MAIN_DIR)) if os.path.isdir(MAIN_DIR) else set()
    for r in q(conn, "SELECT id, file_name FROM royan_backups WHERE what='DATABASE' AND status='READY'"):
        if r["file_name"] not in left:
            ex(conn, "UPDATE royan_backups SET status='DELETED' WHERE id=%s", (r["id"],))


def dump_file(bid: str) -> Optional[str]:
    """Path of a ready dump on the server (the main folder, else the second copy)."""
    with tx() as conn:
        r = q1(conn, "SELECT file_name FROM royan_backups WHERE id::text=%s AND what='DATABASE' AND status='READY'", (bid,))
    if not r or not r["file_name"] or not _NAME.match(r["file_name"]):
        return None
    for folder in (MAIN_DIR, COPY_DIR):
        p = os.path.join(folder, r["file_name"])
        if os.path.isfile(p):
            return p
    return None


# ── the PACS image mirror ────────────────────────────────────────────────────

def _image_files():
    """Every stored image file: Orthanc keeps them in two-letter hex folders (ab/cd/<uuid>)."""
    for root in PACS_SOURCES:
        if not os.path.isdir(root):
            continue
        for top in sorted(os.listdir(root)):
            if not _HEX2.match(top):
                continue
            for dirpath, _dirs, files in os.walk(os.path.join(root, top)):
                for f in files:
                    full = os.path.join(dirpath, f)
                    yield full, os.path.relpath(full, root)


def _copy_pacs(bid: str, kind: str) -> None:
    """Copy every image the backup disk does not have yet. Images never change once stored, so after the first
    full copy a night only copies the new ones. Nothing is ever deleted from the backup."""
    if not os.path.isdir(PACS_DIR):
        raise RuntimeError("The PACS backup folder is not reachable")
    total = copied = failed = 0
    size = 0
    first_error = None
    last_beat = time.monotonic()
    for src, rel in _image_files():
        total += 1
        dst = os.path.join(PACS_DIR, rel)
        try:
            st = os.stat(src)
            if not (os.path.exists(dst) and os.path.getsize(dst) == st.st_size):
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copyfile(src, dst + ".partial")
                os.replace(dst + ".partial", dst)
                copied += 1
                size += st.st_size
        except OSError as exc:
            failed += 1
            first_error = first_error or f"{rel}: {exc}"
        if time.monotonic() - last_beat > 15:
            _beat(bid, files_total=total, files_copied=copied, size_bytes=size)
            last_beat = time.monotonic()
    warning = f"{failed} image(s) could not be copied, e.g. {first_error}"[:500] if failed else None
    if total == 0:
        warning = "No image files were found to back up - check PACS_IMAGES_DIR in deploy/.env"
    _finish(bid, "READY" if not failed or copied else "FAILED", files_total=total, files_copied=copied,
            size_bytes=size, warning=warning, error=first_error if failed and not copied else None,
            saved_to=[{"where": "pacs", "path": host_path("pacs"), "ok": not failed}])


# ── the schedule ─────────────────────────────────────────────────────────────

def tick() -> List[str]:
    """Called every few minutes by the leader worker: start whatever is due. Returns what was started."""
    started: List[str] = []
    with tx() as conn:
        s = settings(conn)
        due = last_due(s)
        # Nothing is caught up from before the schedule was set (a fresh install waits for tonight, a changed hour
        # waits for the new hour) - only backups missed since then.
        if due < s["updated_at"].astimezone(LAGOS):
            return started
        todo = []
        for what, on in (("DATABASE", s["db_enabled"]), ("PACS", s["pacs_enabled"] and bool(host_path("pacs")))):
            if not on:
                continue
            if q1(conn, """SELECT 1 FROM royan_backups WHERE what=%s AND started_at >= %s
                           AND (status IN ('READY','RUNNING','DELETED')
                                OR (status='FAILED' AND finished_at > now() - interval '1 hour'))""", (what, due)):
                continue                                # done, running, or failed within the hour (retry later)
            todo.append(what)
    for what in todo:
        if start(what, "SCHEDULED", "schedule"):
            started.append(what)
    return started


# ── what the screen shows ────────────────────────────────────────────────────

def _fmt(ts: Optional[dt.datetime]) -> str:
    return ts.astimezone(LAGOS).strftime("%d %b %Y %H:%M") if ts else "never"


def summary(conn) -> Dict[str, Any]:
    s = settings(conn)
    now = _now()
    rows = q(conn, """SELECT id, what, kind, status, file_name, size_bytes, sha256, saved_to, files_copied, files_total,
                             error, warning, requested_by, started_at, finished_at, heartbeat_at,
                             download_count, last_downloaded_at, last_downloaded_by
                      FROM royan_backups WHERE status <> 'DELETED' ORDER BY started_at DESC LIMIT 60""")
    for r in rows:
        if r["status"] == "RUNNING" and r["heartbeat_at"] and now - r["heartbeat_at"] > STALE:
            r["status"], r["error"] = "FAILED", "Interrupted - the server restarted while this backup was being made"
    db_rows = [r for r in rows if r["what"] == "DATABASE"]
    pacs_rows = [r for r in rows if r["what"] == "PACS"]
    db_ok = next((r for r in db_rows if r["status"] == "READY"), None)
    pacs_ok = next((r for r in pacs_rows if r["status"] == "READY"), None)
    pacs_bytes = q1(conn, "SELECT count(*) AS n FROM royan_backups WHERE what='PACS' AND status='READY'")

    problems: List[Dict[str, str]] = []                 # what the banner shows administrators (level: red / amber)
    grace = s["updated_at"] + dt.timedelta(hours=26)
    if s["db_enabled"]:
        if db_rows and db_rows[0]["status"] == "FAILED":
            problems.append({"level": "red", "text": f"The last database backup failed: {db_rows[0]['error'] or 'unknown error'}"})
        elif now > grace and (not db_ok or now - db_ok["started_at"] > dt.timedelta(hours=26)):
            problems.append({"level": "red", "text": f"No database backup since {_fmt(db_ok and db_ok['started_at'])}."})
        if db_rows and db_rows[0]["status"] == "READY" and db_rows[0].get("warning"):
            problems.append({"level": "amber", "text": db_rows[0]["warning"]})
    else:
        problems.append({"level": "red", "text": "Automatic database backups are switched off."})
    if not host_path("copy"):
        problems.append({"level": "amber", "text": "The database dump has no second copy on another disk (BACKUP_COPY_DIR)."})
    if not host_path("pacs"):
        problems.append({"level": "red", "text": "PACS images are not backed up: no backup disk is set (PACS_BACKUP_DIR)."})
    elif s["pacs_enabled"]:
        if pacs_rows and pacs_rows[0]["status"] == "FAILED":
            problems.append({"level": "red", "text": f"The last PACS image backup failed: {pacs_rows[0]['error'] or 'unknown error'}"})
        elif now > grace and (not pacs_ok or now - pacs_ok["started_at"] > dt.timedelta(hours=26)):
            problems.append({"level": "red", "text": f"No PACS image backup since {_fmt(pacs_ok and pacs_ok['started_at'])}."})
        elif pacs_rows and pacs_rows[0].get("warning"):
            problems.append({"level": "amber", "text": pacs_rows[0]["warning"]})

    disks = {}
    for key, path in (("main", MAIN_DIR), ("copy", COPY_DIR), ("pacs", PACS_DIR)):
        d = _disk(path) if (key == "main" or host_path(key)) else None
        disks[key] = {"host": host_path(key), "set": key == "main" or bool(host_path(key)), "space": d}
        if d and (d["free"] < 5 * (1 << 30) or d["free"] < d["total"] * 0.05):
            problems.append({"level": "red", "text": f"The backup disk {host_path(key) or path} is nearly full "
                                                     f"({d['free'] / (1 << 30):.1f} GB free)."})
    last_download = max((r["last_downloaded_at"] for r in db_rows if r["last_downloaded_at"]), default=None)
    return {
        "settings": s, "timezone": "Africa/Lagos (WAT)", "next_due": next_due(s, now),
        "restorable": _pg_dump() is not None, "disks": disks, "problems": problems,
        "last_database": db_ok, "last_pacs": pacs_ok, "pacs_runs": pacs_bytes["n"] if pacs_bytes else 0,
        "last_offsite": last_download,
        "offsite_due": bool(db_ok) and (not last_download or now - last_download > dt.timedelta(days=7)),
        "items": rows,
    }
