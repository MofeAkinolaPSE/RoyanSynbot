"""Admin features given to a person, whatever their roles (client, 22 Dec 2026).

The admin gives a feature to whoever he chooses on User Access (a lab attendant, a cashier, the MD...), and takes it
away again, with a reason kept in the audit log. An admin has every feature. Stored on royan_users.grants (migration
366); checked against the database each time, so a change applies at once, without signing in again.

  prices   changing a price: the price lists (services, consultation fees, doctors' fees, ward and room rates, the fee
           schedule, prices missing from the list) and a price typed on a bill or a charge. Departments keep their own
           lists as before: the laboratory its tests, Scancare its scans, the pharmacy its drugs.
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List

from fastapi import HTTPException

GRANTS: List[Dict[str, str]] = [
    {"key": "prices", "label": "Can change prices",
     "about": "Change prices on the price lists (services, consultation and doctors' fees, ward and room rates, the fee "
              "schedule) and type a price on a bill or a charge. Admins always can. The laboratory keeps its own test prices."},
]
KEYS = {g["key"] for g in GRANTS}
PRICES_DENIED = ("Only an admin, or someone given Can change prices on User Access, changes a price. "
                 "Ask an admin to change it, or to give you the permission.")


def _roles(user: Dict[str, Any]) -> set:
    return {str(r).lower() for r in (user.get("roles") or [])}


def of(user_id: Any) -> List[str]:
    from src.fin.db import q1, tx
    if not user_id:
        return []
    with tx() as conn:
        r = q1(conn, "SELECT grants FROM royan_users WHERE id::text = %s", (str(user_id),))
    return [g for g in (r or {}).get("grants") or [] if g in KEYS]


def has(user: Dict[str, Any], key: str) -> bool:
    if "admin" in _roles(user):
        return True
    try:
        return key in of(user.get("sub"))
    except Exception:          # no column yet (before migration 366): only admins
        return False


def mine(user: Dict[str, Any]) -> List[str]:
    return sorted(KEYS) if "admin" in _roles(user) else of(user.get("sub"))


def require_prices(user: Dict[str, Any], own: Iterable[str] = ()) -> None:
    """Refuse a price change unless the person is an admin, has Can change prices, or holds a role whose own list it is."""
    if _roles(user) & {r.lower() for r in own} or has(user, "prices"):
        return
    raise HTTPException(status_code=403, detail=PRICES_DENIED)


def save(user_id: str, grants: List[str]) -> Dict[str, Any]:
    from src.fin.db import q1, tx
    want = sorted({g for g in grants if g})
    bad = [g for g in want if g not in KEYS]
    if bad:
        raise ValueError(f"Unknown feature: {', '.join(bad)}")
    with tx() as conn:
        was = q1(conn, "SELECT grants FROM royan_users WHERE id::text = %s FOR UPDATE", (user_id,))
        if was is None:
            raise LookupError("No such login")
        q1(conn, "UPDATE royan_users SET grants = %s, updated_at = now() WHERE id::text = %s RETURNING id", (want, user_id))
    return {"before": sorted(was.get("grants") or []), "after": want}
