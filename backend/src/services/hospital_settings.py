"""Hospital settings: the rules one hospital runs one way and another may run another way.

Each setting is listed here once, with its choices and its default. The default is what Royan runs today, so a server
that never opens Settings keeps behaving exactly as before. The chosen value is kept in royan_billing_settings (key,
value), which every server already has. Code asks get("key"); admins change values on Settings > Hospital rules.

Keeping the list manageable as it grows (user, 28 Dec 2026):
- every setting sits in one of the fixed CATEGORIES below; a new category is a deliberate change, not a whim;
- a two-way rule is a switch: its label says what "on" means ("Lock a nurses' note once it is signed"), and "off"
  says the other way in one line. Only a rule with three or more ways is a dropdown;
- before adding a setting, ask whether hospitals really differ on it. If every hospital wants it, it is simply how Roy
  works; if it is a hospital's own list (prices, HMOs, templates), it is data, not a setting.

To add a setting: add it to SETTINGS, read it with get() where the rule lives, and test both choices.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Dict, List, Optional

CATEGORIES: List[Dict[str, str]] = [
    {"name": "Billing and prices", "about": "Who pays what, and at which prices."},
    {"name": "Clinical", "about": "Notes, orders and results."},
    {"name": "Ward and admissions", "about": "Beds, nights and nursing on the ward."},
    {"name": "Pharmacy", "about": "Dispensing, stock and returns."},
    {"name": "Laboratory and radiology", "about": "Tests, scans and their results."},
    {"name": "Front desk", "about": "Registration, the queue and appointments."},
    {"name": "Staff and HR", "about": "The work clock, timesheets and leave."},   # 29 Dec 2026: shift lengths differ
    {"name": "Finance", "about": "The books, petty cash and the imprest."},
]

SETTINGS: Dict[str, Dict[str, Any]] = {
    "hmo_member_paying_privately": {
        "group": "Billing and prices",
        "label": "An HMO member paying for a visit themselves pays their HMO's prices",
        "help": "Off: they pay our own list prices, like any private patient.",
        "choices": [("hmo_price", "Their HMO's prices"), ("own_list", "Our own list prices")],
        "on": "hmo_price",
        "default": "own_list",          # Royan, from 26 Dec 2026 (17 to 26 Dec it was the HMO's prices)
    },
    "clinic_company_registration": {
        "group": "Billing and prices",
        "label": "A new patient's registration fee at a clinic another company runs goes on that company's bill",
        "help": "For example a new patient registered for Urology: the registration fee is on Urology's bill, with the "
                "consultation, so the Urology cashier takes it. Off: it stays on the hospital's own bill.",
        "choices": [("clinic_company", "On the clinic company's bill"), ("main", "On the hospital's bill")],
        "on": "clinic_company",
        "default": "clinic_company",    # Royan, from 29 Dec 2026 (before that the hospital's bill; urology added it by hand)
    },
    "signed_nursing_note": {
        "group": "Clinical",
        "label": "Lock a nurses' note once it is signed",
        "help": "Anything more goes in an addendum under it. Off: nurses can still change it, and it is signed again. The earlier words are always kept.",
        "choices": [("locked", "Locked"), ("editable", "Still editable")],
        "on": "locked",
        "default": "editable",          # Royan, from 28 Dec 2026: nurses modify their notes, signed or not (23 to 28 Dec locked)
    },
    "bed_night_rule": {
        "group": "Ward and admissions",
        "label": "Charge each new bed night at 12 noon",
        "help": "The first night is charged as soon as the patient is in the bed. Off: a new night every 24 hours from the time of admission.",
        "choices": [("noon", "At every 12 noon"), ("every_24h", "Every 24 hours")],
        "on": "noon",
        "default": "noon",              # Royan, from 21 Dec 2026 (before that every 24 hours)
    },
    "imprest": {
        "group": "Finance",
        "label": "Run the imprest (petty-cash float) in Roy",
        "help": "The admin officer enters each small cash spend as it happens and it posts at once to its expense account "
                "in Roy Books. When the float runs low the spends are retired, the MD approves, and the float is topped "
                "up. Finance sets it up on the Imprest page. Off: the page is closed and no spend can be entered.",
        "choices": [("on", "On"), ("off", "Off")],
        "on": "on",
        "default": "on",                # Royan, from 29 Dec 2026 (before that a monthly Excel sheet)
    },
    "clock_out_reminder_hours": {
        "group": "Staff and HR",
        "label": "Remind staff to clock out after",
        "help": "Counted from when they clocked in. Roy shows a reminder on every page and in their notifications, and "
                "asks again when they sign out. A clock still running after 16 hours always asks for the real finish time.",
        "choices": [("8", "8 hours"), ("10", "10 hours"), ("12", "12 hours")],
        "default": "8",                 # Royan, from 29 Dec 2026: clocks were left running for days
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


def listing() -> Dict[str, Any]:
    """The categories, and every setting with its choices and the value in use, for the Settings page."""
    out = []
    for key, spec in SETTINGS.items():
        value = get(key)
        row = {
            "key": key, "group": spec["group"], "label": spec["label"], "help": spec["help"],
            "kind": "toggle" if spec.get("on") else "choice",
            "choices": [{"value": c, "label": text} for c, text in spec["choices"]],
            "default": spec["default"], "value": value, "changed": value != spec["default"],
        }
        if spec.get("on"):
            row["on"] = spec["on"]
            row["off"] = next(c for c, _ in spec["choices"] if c != spec["on"])
        out.append(row)
    return {"categories": CATEGORIES, "settings": out}


def set_value(conn, key: str, value: str) -> Optional[str]:
    """Save a choice; returns the value it had before."""
    spec = SETTINGS.get(key)
    if spec is None:
        raise SettingError(f"There is no setting called {key}.")
    if value not in {c for c, _ in spec["choices"]}:
        raise SettingError(f"{value} is not one of the choices for this setting.")
    from src.fin.db import ex, q1
    before = (q1(conn, "SELECT value FROM royan_billing_settings WHERE key = %s", (key,)) or {}).get("value")
    ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (key, value))
    clear_cache()
    return before
