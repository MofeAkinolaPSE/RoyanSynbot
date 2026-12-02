"""SQLite-backed staging store for raw Hope rows.

Layout (matches what the backend reads directly - src/fin/hope_charges.py,
src/fin/hope_history.py, backend/scripts/load_hope_*.py, link_slot_doctors.py
all do `SELECT data FROM raw_<entity>`):

    raw_<entity>   (id INTEGER PRIMARY KEY, run_id TEXT, data TEXT)  -- data = row as JSON
    staging_runs   (id, entity, run_id, source, row_count, recorded_at)

Python callers use exactly this interface:

    store = StagingStore()                     # or StagingStore(path)
    store.clear(entity)                        # drop all staged rows for entity
    n = store.write(entity, rows, run_id=...)  # append rows, returns count
    store.record_run(entity, source, n, run_id=...)
    rows = store.read_latest_run(entity)       # rows of the newest run
    n = store.count(entity)                    # row count of the newest run

Rows are dicts of column -> str | None (what extractors.mysql_dump yields), so
JSON round-trips them exactly.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

_PKG_DIR = Path(__file__).resolve().parent
_DEFAULT_PATH = _PKG_DIR / "hope_staging.db"
_BATCH = 5000
_SAFE = re.compile(r"^[A-Za-z0-9_]+$")


def _resolve_path(path: Optional[str]) -> Path:
    raw = path or os.environ.get("STAGING_DB_PATH")
    if not raw:
        return _DEFAULT_PATH
    p = Path(raw)
    if p.is_absolute():
        return p
    # Relative paths (config default "staging/hope_staging.db") are anchored at
    # data-assimilation/, not the caller's cwd, so scripts and pipeline.py
    # always share one file wherever they're launched from.
    return _PKG_DIR.parent / p


def _table(entity: str) -> str:
    if not _SAFE.match(entity):
        raise ValueError(f"invalid staging entity name: {entity!r}")
    return f"raw_{entity}"


class StagingStore:
    def __init__(self, path: Optional[str] = None) -> None:
        self.path = _resolve_path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(self.path))
        # WAL needs shared memory, which a Docker Desktop bind mount (the ETL
        # container) doesn't support reliably; the container sets DELETE.
        mode = os.environ.get("STAGING_JOURNAL_MODE", "WAL").upper()
        if mode not in {"WAL", "DELETE", "TRUNCATE"}:
            mode = "WAL"
        self._conn.execute(f"PRAGMA journal_mode={mode}")
        self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS staging_runs (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                entity      TEXT NOT NULL,
                run_id      TEXT NOT NULL,
                source      TEXT,
                row_count   INTEGER NOT NULL,
                recorded_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS ix_staging_runs_entity ON staging_runs (entity, id);
            """
        )
        self._conn.commit()
        self._migrate_single_table_layout()

    def _ensure(self, entity: str) -> str:
        t = _table(entity)
        self._conn.execute(f"CREATE TABLE IF NOT EXISTS {t} (id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, data TEXT NOT NULL)")
        self._conn.execute(f"CREATE INDEX IF NOT EXISTS ix_{t}_run ON {t} (run_id)")
        return t

    def _exists(self, entity: str) -> bool:
        return self._conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (_table(entity),)
        ).fetchone() is not None

    def _migrate_single_table_layout(self) -> None:
        """One-off: the first rebuild (2026-12-01) kept every entity in one
        staged_rows table. Move those rows into raw_<entity> tables."""
        if not self._conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='staged_rows'"
        ).fetchone():
            return
        for (entity,) in self._conn.execute("SELECT DISTINCT entity FROM staged_rows").fetchall():
            t = self._ensure(entity)
            self._conn.execute(
                f"INSERT INTO {t} (run_id, data) SELECT run_id, data FROM staged_rows WHERE entity=? ORDER BY run_id, seq",
                (entity,),
            )
        self._conn.execute("DROP TABLE staged_rows")
        self._conn.commit()

    # ── writes ──────────────────────────────────────────────────────────────
    def clear(self, entity: str) -> None:
        if self._exists(entity):
            self._conn.execute(f"DELETE FROM {_table(entity)}")
            self._conn.commit()

    def write(self, entity: str, rows: Iterable[Dict[str, Any]], run_id: Optional[str] = None) -> int:
        run_id = run_id or f"run_{int(time.time() * 1000)}"
        t = self._ensure(entity)
        sql = f"INSERT INTO {t} (run_id, data) VALUES (?, ?)"
        count = 0
        batch: List[tuple] = []
        for row in rows:
            batch.append((run_id, json.dumps(row, ensure_ascii=False, default=str)))
            count += 1
            if len(batch) >= _BATCH:
                self._conn.executemany(sql, batch)
                batch.clear()
        if batch:
            self._conn.executemany(sql, batch)
        self._conn.commit()
        self._last_write_run = {**getattr(self, "_last_write_run", {}), entity: run_id}
        return count

    def record_run(self, entity: str, source: Optional[str], count: int, run_id: Optional[str] = None) -> None:
        run_id = run_id or getattr(self, "_last_write_run", {}).get(entity) or self._newest_run_id(entity) or ""
        self._conn.execute(
            "INSERT INTO staging_runs (entity, run_id, source, row_count, recorded_at) VALUES (?,?,?,?,?)",
            (entity, run_id, source, int(count), time.time()),
        )
        self._conn.commit()

    # ── reads ───────────────────────────────────────────────────────────────
    def _latest_run_id(self, entity: str) -> Optional[str]:
        if not self._exists(entity):
            return None
        row = self._conn.execute(
            "SELECT run_id FROM staging_runs WHERE entity = ? ORDER BY id DESC LIMIT 1", (entity,)
        ).fetchone()
        if row and row[0] and self._conn.execute(
            f"SELECT 1 FROM {_table(entity)} WHERE run_id = ? LIMIT 1", (row[0],)
        ).fetchone():
            return row[0]
        # No recorded run (or it was cleared): fall back to whatever was written last.
        return self._newest_run_id(entity)

    def _newest_run_id(self, entity: str) -> Optional[str]:
        if not self._exists(entity):
            return None
        row = self._conn.execute(f"SELECT run_id FROM {_table(entity)} ORDER BY id DESC LIMIT 1").fetchone()
        return row[0] if row else None

    def read_latest_run(self, entity: str) -> List[Dict[str, Any]]:
        run_id = self._latest_run_id(entity)
        if run_id is None:
            return []
        cur = self._conn.execute(f"SELECT data FROM {_table(entity)} WHERE run_id = ? ORDER BY id", (run_id,))
        return [json.loads(d) for (d,) in cur]

    def iter_latest_run(self, entity: str, chunk: int = 100_000) -> Iterable[List[Dict[str, Any]]]:
        """read_latest_run in chunks (keyset on id), for tables too big to hold
        in the 2.6 GB ETL container (laboratory_hl7_results: 1.25M rows)."""
        run_id = self._latest_run_id(entity)
        if run_id is None:
            return
        last = 0
        while True:
            rows = self._conn.execute(
                f"SELECT id, data FROM {_table(entity)} WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?",
                (run_id, last, chunk),
            ).fetchall()
            if not rows:
                return
            last = rows[-1][0]
            yield [json.loads(d) for (_, d) in rows]

    def count(self, entity: str) -> int:
        run_id = self._latest_run_id(entity)
        if run_id is None:
            return 0
        return self._conn.execute(
            f"SELECT COUNT(*) FROM {_table(entity)} WHERE run_id = ?", (run_id,)
        ).fetchone()[0]

    def entities(self) -> List[str]:
        return [r[0][4:] for r in self._conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'raw\\_%' ESCAPE '\\' ORDER BY 1")]

    def close(self) -> None:
        self._conn.close()

    def __del__(self) -> None:  # best effort; sqlite3 also closes on GC
        try:
            self._conn.close()
        except Exception:
            pass
