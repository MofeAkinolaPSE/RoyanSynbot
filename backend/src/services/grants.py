"""Admin features given to a person, whatever their roles (client, 22 Dec 2026).

The admin gives a feature to whoever he chooses on User Access (a lab attendant, a cashier, the MD...), and takes it
away again, with a reason kept in the audit log. Stored on royan_users.grants (migration 366); checked against the
database each time, so a change applies at once, without signing in again.

Changing prices, two switches on every person's page:
  all prices    the price lists (services, consultation and doctors' fees, ward and room rates, the fee schedule, prices
                missing from the list), a price typed on a bill or a charge, and every department's list. An admin has
                it unless switched off ("no_prices"); anybody else only when given it ("prices").
  own prices    a department's own list: the laboratory its tests, Scancare its scans, the pharmacy its drugs, vaccines,
                store stock, the HMO desk its tariffs. On for those roles unless switched off ("no_own_prices").
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List

from fastapi import HTTPException

GRANTS: List[Dict[str, str]] = [
    {"key": "prices", "label": "Can change all prices",
     "about": "The price lists (services, consultation and doctors' fees, ward and room rates, the fee schedule), a price "
              "typed on a bill or a charge, and every department's own list."},
]
OFF_ALL, OFF_OWN = "no_prices", "no_own_prices"
KEYS = {g["key"] for g in GRANTS} | {OFF_ALL, OFF_OWN}

# a department's own price list, and the roles that keep it (as before 22 Dec 2026)
LAB = ("lab", "lab_senior")
SCANCARE = ("radiology", "ops")
PHARMACY = ("pharmacist",)
VACCINES = ("nurse", "ops", "store", "stores", "pharmacist", "pharmacy")
STORES = ("pharmacist", "pharmacy", "lab", "lab_tech", "laboratory", "nurse", "doctor", "ops", "store", "stores")
HMO = ("hmo",)
OWN_LISTS = [(LAB, "laboratory test prices"), (SCANCARE, "Scancare's scan prices"), (PHARMACY, "drug selling prices"),
             (VACCINES, "vaccine prices"), (STORES, "department stock prices"), (HMO, "HMO tariffs")]

PRICES_DENIED = ("Your account cannot change this price. An admin gives Can change prices on User Access, "
                 "or changes it for you.")


def _roles(user: Dict[str, Any]) -> set:
    return {str(r).lower() for r in (user.get("roles") or [])}


def of(user_id: Any) -> List[str]:
    from src.fin.db import q1, tx
    if not user_id:
        return []
    with tx() as conn:
        r = q1(conn, "SELECT grants FROM royan_users WHERE id::text = %s", (str(user_id),))
    return [g for g in (r or {}).get("grants") or [] if g in KEYS]


def _mine(user: Dict[str, Any]) -> List[str]:
    try:
        return of(user.get("sub"))
    except Exception:          # no column yet (before migration 366): roles alone decide
        return []


def all_prices(roles: Iterable[str], grants: Iterable[str]) -> bool:
    r, g = {str(x).lower() for x in roles}, set(grants)
    return (OFF_ALL not in g) if "admin" in r else ("prices" in g)


def own_lists(roles: Iterable[str]) -> List[str]:
    r = {str(x).lower() for x in roles}
    return [label for keep, label in OWN_LISTS if r & set(keep)]


def own_prices(roles: Iterable[str], grants: Iterable[str]) -> bool:
    return bool(own_lists(roles)) and OFF_OWN not in set(grants)


def has(user: Dict[str, Any], key: str) -> bool:
    return key == "prices" and all_prices(_roles(user), _mine(user))


def urology_prices(user: Dict[str, Any]) -> bool:
    """Urology's own service prices (client, 22 Dec 2026): whoever was given the Urology department on User Access,
    unless their own prices were switched off."""
    if OFF_OWN in set(_mine(user)):
        return False
    try:
        from src.fin.db import tx
        from src.services.clinical_access import is_granted
        with tx() as conn:
            return is_granted(conn, str(user.get("sub") or ""))
    except Exception:
        return False


def mine(user: Dict[str, Any]) -> Dict[str, Any]:
    g, r = _mine(user), _roles(user)
    lists = own_lists(r) + (["urology's service prices"] if urology_prices(user) else [])
    return {"grants": g, "prices": all_prices(r, g), "own_prices": own_prices(r, g) or "urology's service prices" in lists, "own_lists": lists}


def require_prices(user: Dict[str, Any], own: Iterable[str] = ()) -> None:
    """Refuse a price change unless the person may change all prices, or holds a role whose own list it is and that
    has not been switched off for them."""
    g, r = _mine(user), _roles(user)
    if all_prices(r, g) or (r & {x.lower() for x in own} and OFF_OWN not in set(g)):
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
