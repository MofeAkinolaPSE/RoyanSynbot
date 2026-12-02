"""Single source of truth for where the Hope (DRM) MySQL dump lives.

Resolution order:
  1. HOPE_DUMP_PATH environment variable, if set.
  2. The newest db_drmnigeria-*.sql / .sql.gz in the repo's data-dump/ folder
     (by the date in the filename, e.g. db_drmnigeria-2026-12-01.sql).

So a fresh dump only has to be dropped into data-dump/ — no script edits.
"""
from __future__ import annotations

import os
from pathlib import Path

DATA_DUMP_DIR = Path(__file__).resolve().parent.parent / "data-dump"


def _newest_dump() -> Path:
    candidates = sorted(
        list(DATA_DUMP_DIR.glob("db_drmnigeria-*.sql")) + list(DATA_DUMP_DIR.glob("db_drmnigeria-*.sql.gz")),
        key=lambda p: p.name.replace(".sql.gz", "").replace(".sql", ""),
    )
    if not candidates:
        raise FileNotFoundError(
            f"No db_drmnigeria-*.sql(.gz) found in {DATA_DUMP_DIR}. "
            "Put the Hope dump there or set HOPE_DUMP_PATH."
        )
    return candidates[-1]


def hope_dump_path() -> str:
    env = os.environ.get("HOPE_DUMP_PATH")
    return env if env else str(_newest_dump())


HOPE_DUMP_PATH: str = hope_dump_path()


def hope_master_dump_path() -> str | None:
    """Hope's config database (facilities, users, ICD codes): newest
    hope_master_nigeria-*.sql(.gz) in data-dump/, or $HOPE_MASTER_DUMP_PATH."""
    env = os.environ.get("HOPE_MASTER_DUMP_PATH")
    if env:
        return env
    c = sorted(list(DATA_DUMP_DIR.glob("hope_master_nigeria-*.sql")) + list(DATA_DUMP_DIR.glob("hope_master_nigeria-*.sql.gz")))
    return str(c[-1]) if c else None
