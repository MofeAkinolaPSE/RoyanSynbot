"""The version this server runs (29 Dec 2026): deploy/update.sh writes it to src/VERSION at each update, from the
release tag (v2026.12.1), or the release plus the commits since (v2026.12.1-3-gabc1234). Development: none."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Dict

VERSION_FILE = Path(__file__).resolve().parents[1] / "VERSION"
_RELEASE = re.compile(r"^v\d{4}\.\d{2}\.\d+$")


def current() -> Dict[str, object]:
    try:
        v = VERSION_FILE.read_text(encoding="utf-8").strip()[:80]
    except OSError:
        v = ""
    return {"version": v or "development", "release": bool(_RELEASE.match(v))}
