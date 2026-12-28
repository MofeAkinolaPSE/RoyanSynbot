"""Who this hospital is: its companies (royan_companies, migration 376) and its branding (Settings > Hospital identity).

Every place that names a company, prints its letterhead or lists the companies asks here, so a new client is a few
rows and a few settings, never a code change. code is what records carry (royan_billing.entity); books_code is its
company in Roy Books. The main company is the hospital itself: a record with no company belongs to it.

Branding (the assistant's name, the app's colour) lives in the settings store (royan_billing_settings), keys brand_*.
An empty value means "as the app ships", so a server that never sets them looks exactly as before.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Any, Dict, List, Optional

_TTL = 30.0
_lock = threading.Lock()
_cache: Dict[str, Any] = {"at": 0.0, "rows": None, "brand": None}

FEATURES = ("patient_card", "follows_hmo_cover", "cashier_edits", "hmo_receipt_signature")     # migration 377
EDITABLE = ("name", "letterhead_name", "short_name", "address", "contacts", "logo", "colour", *FEATURES)
BRANDING = {
    "assistant_name": {"label": "The assistant's name", "default": "Roy", "max": 24},
    "app_colour": {"label": "The app's main colour", "default": "", "max": 7},     # #rrggbb; empty: as the app ships
}
_HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")
_LOGO_MAX = 400_000          # characters of a data: URL (about 300 KB of image)
_NONE = {"code": "MAIN", "books_code": None, "name": "Hospital", "letterhead_name": "HOSPITAL", "short_name": "Hospital", "kind": "hospital",
         "is_main": True, "letterhead_of": None, "address": "", "contacts": [], "logo": None, "colour": None, "active": True,
         "patient_card": True, "follows_hmo_cover": True, "cashier_edits": True, "hmo_receipt_signature": True, "runs": []}   # no company listed yet


class CompanyError(ValueError):
    pass


def clear_cache() -> None:
    with _lock:
        _cache.update(at=0.0, rows=None, brand=None)


def _load() -> None:
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, """SELECT code, books_code, name, letterhead_name, short_name, kind, is_main, letterhead_of, bill_prefix,
                                 address, contacts, logo, colour, sort_order, active, patient_card, follows_hmo_cover, cashier_edits,
                                 hmo_receipt_signature, runs
                          FROM royan_companies ORDER BY sort_order, code""")
        brand = {r["key"][6:]: r["value"] for r in q(conn, "SELECT key, value FROM royan_billing_settings WHERE key LIKE 'brand\\_%%'")}
    with _lock:
        _cache.update(at=time.monotonic(), rows=[dict(r, contacts=list(r["contacts"] or []), runs=list(r["runs"] or [])) for r in rows], brand=brand)


def _fresh() -> None:
    with _lock:
        if _cache["rows"] is not None and time.monotonic() - _cache["at"] < _TTL:
            return
    _load()


def rows(active_only: bool = True) -> List[Dict[str, Any]]:
    _fresh()
    return [dict(r) for r in _cache["rows"] if r["active"] or not active_only]


def codes() -> List[str]:
    return [r["code"] for r in rows()]


def main() -> Dict[str, Any]:
    listed = rows()
    return next((r for r in listed if r["is_main"]), listed[0] if listed else _NONE)


def main_code() -> str:
    """The company a record with no company belongs to (Royan here)."""
    return main()["code"]


def get(code: Optional[str]) -> Dict[str, Any]:
    """The company a record names; the main company when it names none (or one no longer listed)."""
    c = str(code or "").strip().upper()
    return next((r for r in rows(active_only=False) if r["code"] == c or (r["books_code"] or "") == c), None) or main()


def name(code: Optional[str]) -> str:
    return get(code)["name"]


def short(code: Optional[str]) -> str:
    return get(code)["short_name"]


def books_code(code: Optional[str]) -> Optional[str]:
    """Its company in Roy Books; None for the main company (the books' default company)."""
    c = get(code)
    return None if c["is_main"] else c["books_code"]


def letterhead(code: Optional[str]) -> Dict[str, Any]:
    """The company whose letterhead a company's papers print on (its own unless letterhead_of says otherwise)."""
    c = get(code)
    return get(c["letterhead_of"]) if c.get("letterhead_of") else c


def letterheads() -> List[Dict[str, Any]]:
    """The companies with a letterhead of their own: the choices of the letterhead switch."""
    return [r for r in rows() if not r.get("letterhead_of")]


def has(code: Optional[str], feature: str) -> bool:
    """Whether a company does this (FEATURES, migration 377): a record with no company asks the main company."""
    if feature not in FEATURES:
        raise KeyError(feature)
    return bool(get(code).get(feature, True))


def running(part: str) -> str:
    """The company that runs a part of Roy as its own business ('imaging', 'urology'); the main company when none does,
    so a hospital without a separate scan company keeps its scans on its own bills and reports."""
    return next((r["code"] for r in rows() if part in (r.get("runs") or [])), main()["code"])


def label(code: Optional[str], main_word: str = "Hospital") -> str:
    """How a bill's company is named in a list: "Scancare", "Urology"; the main company as main_word."""
    c = get(code)
    return main_word if c["is_main"] else c["short_name"]


def branding() -> Dict[str, str]:
    _fresh()
    stored = _cache["brand"] or {}
    return {k: (stored.get(k) or spec["default"]) for k, spec in BRANDING.items()}


def assistant_name() -> str:
    try:
        return branding()["assistant_name"]
    except Exception:
        return BRANDING["assistant_name"]["default"]


def public() -> Dict[str, Any]:
    """What every screen needs, before and after signing in: the branding, and each company's letterhead details."""
    keep = ("code", "books_code", "name", "letterhead_name", "short_name", "kind", "is_main", "letterhead_of", "address",
            "contacts", "logo", "colour", *FEATURES, "runs")
    return {"branding": branding(), "companies": [{k: r.get(k) for k in keep} for r in rows()]}


def update_company(conn, code: str, fields: Dict[str, Any], who: str) -> Dict[str, Any]:
    from src.fin.db import q1
    row = q1(conn, "SELECT code FROM royan_companies WHERE code = %s FOR UPDATE", (code,))
    if not row:
        raise CompanyError(f"There is no company {code}.")
    clean: Dict[str, Any] = {}
    for k, v in fields.items():
        if k not in EDITABLE or v is None:
            continue
        if k in FEATURES:
            v = bool(v)
        elif k == "contacts":
            v = [" ".join(str(x).split()) for x in (v or []) if str(x).strip()][:8]
        elif k == "logo":
            v = str(v).strip() or None
            if v and not (v.startswith("/") or v.startswith("data:image/")):
                raise CompanyError("The logo must be an uploaded picture.")
            if v and len(v) > _LOGO_MAX:
                raise CompanyError("That picture is too large. Use one under 300 KB.")
        elif k == "colour":
            v = str(v).strip() or None
            if v and not _HEX.match(v):
                raise CompanyError("The colour must look like #0A1F45.")
        else:
            v = " ".join(str(v).split())
            if k in ("name", "letterhead_name", "short_name") and not v:
                raise CompanyError("A company needs a name, a letterhead name and a short name.")
            v = v[:160]
        clean[k] = v
    if clean:
        sets = ", ".join(f"{k} = %s" for k in clean)
        q1(conn, f"UPDATE royan_companies SET {sets}, updated_by = %s, updated_at = now() WHERE code = %s RETURNING code",
           (*clean.values(), who, code))
    clear_cache()
    return clean


def update_branding(conn, fields: Dict[str, Any]) -> Dict[str, str]:
    from src.fin.db import ex
    out = {}
    for k, v in fields.items():
        spec = BRANDING.get(k)
        if spec is None or v is None:
            continue
        v = " ".join(str(v).split())[: spec["max"]]
        if k == "app_colour" and v and not _HEX.match(v):
            raise CompanyError("The colour must look like #1957A3.")
        if k == "assistant_name" and v and not re.match(r"^[A-Za-z][A-Za-z0-9 .'-]*$", v):
            raise CompanyError("The assistant's name takes letters, numbers and spaces only.")
        ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (f"brand_{k}", v))
        out[k] = v
    clear_cache()
    return out


def runs_part(code: Optional[str], part: str) -> bool:
    """Whether this company itself runs that part of Roy (not merely the main company standing in for nobody)."""
    return part in (get(code).get("runs") or [])
