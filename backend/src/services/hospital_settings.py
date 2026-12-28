"""Hospital settings: the rules one hospital runs one way and another may run another way.

Each setting is listed here once, with its choices and its default. The default is what Royan runs today, so a server
that never opens Settings keeps behaving exactly as before. The chosen value is kept in royan_billing_settings (key,
value), which every server already has. Code asks get("key"); admins change values on the Settings page.

To add a setting: add it to SETTINGS, read it with get() where the rule lives, and test both choices.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Dict, List, Optional

SETTINGS: Dict[str, Dict[str, Any]] = {
    "hmo_member_paying_privately": {
        "group": "Billing",
        "label": "An HMO member who pays for a visit themselves",
        "help": "When a patient with an HMO pays for this visit privately, which prices are on their bill.",
        "choices": [
            ("own_list", "Our own list prices, like any private patient"),
            ("hmo_price", "The prices their HMO agreed with us"),
        ],
        "default": "own_list",          # Royan, from 26 Dec 2026 (17 to 26 Dec it was the HMO's prices)
    },
    "signed_nursing_note": {
        "group": "Clinical notes",
        "label": "A nurses' note once it is signed",
        "help": "Whether a signed nurses' note can still have its words changed. The earlier words are always kept.",
        "choices": [
            ("locked", "Locked: anything more goes in an addendum under it"),
            ("editable", "Nurses can still change it, and it is signed again"),
        ],
        "default": "locked",            # Royan, from 23 Dec 2026
    },
    "bed_night_rule": {
        "group": "Ward",
        "label": "When a new night in a bed is charged",
        "help": "The first night is charged as soon as the patient is in the bed. This says when the next ones start.",
        "choices": [
            ("noon", "At every 12 noon after the day of admission"),
            ("every_24h", "Every 24 hours from the time of admission"),
        ],
        "default": "noon",              # Royan, from 21 Dec 2026 (before that every 24 hours)
    },
}

_TTL = 15.0                              # seconds: other server processes see a change within this
_lock = threading.Lock()
_cache: Dict[str, Any] = {"at": 0.0, "values": {}}


class SettingError(ValueError):
    pass


def _load() -> Dict[str, str]:
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, "SELECT key, value FROM royan_billing_settings WHERE key = ANY(%s)", (list(SETTINGS),))
    return {r["key"]: r["value"] for r in rows}


def _values() -> Dict[str, str]:
    now = time.monotonic()
    with _lock:
        if now - _cache["at"] < _TTL:
            return _cache["values"]
    try:
        values = _load()
    except Exception:                    # no database (a unit test, a script): run on the defaults
        return {}
    with _lock:
        _cache.update(at=now, values=values)
    return values


def clear_cache() -> None:
    with _lock:
        _cache.update(at=0.0, values={})


def get(key: str) -> str:
    """The value this hospital chose, or the default. A value no longer among the choices counts as the default."""
    spec = SETTINGS[key]
    value = _values().get(key)
    return value if value in {c for c, _ in spec["choices"]} else spec["default"]


def listing() -> List[Dict[str, Any]]:
    """Every setting with its choices and the value in use, for the Settings page."""
    stored = _values()
    out = []
    for key, spec in SETTINGS.items():
        value = get(key)
        out.append({
            "key": key, "group": spec["group"], "label": spec["label"], "help": spec["help"],
            "choices": [{"value": c, "label": text} for c, text in spec["choices"]],
            "default": spec["default"], "value": value, "changed": key in stored and value != spec["default"],
        })
    return out


def set_value(conn, key: str, value: str) -> Optional[str]:
    """Save a choice; returns the value it had before."""
    spec = SETTINGS.get(key)
    if spec is None:
        raise SettingError(f"There is no setting called {key}.")
    if value not in {c for c, _ in spec["choices"]}:
        raise SettingError(f"{value} is not one of the choices for {spec['label'].lower()}.")
    from src.fin.db import ex, q1
    before = (q1(conn, "SELECT value FROM royan_billing_settings WHERE key = %s", (key,)) or {}).get("value")
    ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (key, value))
    clear_cache()
    return before
