"""Whose books a person may open (client, 17 Dec 2026): Roy Books (RHL) and Scancare Books (SCN) are given one by one
on User Access. Royan's staff do not see Scancare's books, nor Scancare's staff Royan's, unless they were given them.
The check is made in fin.context.build_context, so every /fin request passes through it; menus only follow.
Clinical Follow-up (CLF) keeps its own per-person grant (services/clinical_access)."""
from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional

from src.fin.db import ex, q1, tx

COMPANIES = ("RHL", "SCN")
PAGES = {"RHL": "/finance/books?company=RHL", "SCN": "/finance/books?company=SCN"}
BOTH_BY_ROLE = {"admin", "management"}


def default_for(roles: Iterable[str]) -> List[str]:
    """Until somebody decides: the hospital's books, and both for the admin and management."""
    return list(COMPANIES) if {str(r).lower() for r in roles or []} & BOTH_BY_ROLE else ["RHL"]


def allowed(conn, user_id: str, roles: Iterable[str]) -> List[str]:
    r = q1(conn, "SELECT books_companies FROM royan_users WHERE id::text=%s", (str(user_id),))
    given = (r or {}).get("books_companies")
    return default_for(roles) if given is None else [c for c in COMPANIES if c in given]


def allowed_for(user: Dict[str, Any]) -> List[str]:
    with tx() as conn:
        return allowed(conn, str(user.get("sub") or ""), user.get("roles") or [])


def menu(hidden: List[str], companies: List[str]) -> List[str]:
    """The pages left out of a person's menu, with the books they were not given added and those they were given shown."""
    out = [h for h in hidden if h not in {PAGES[c] for c in companies}]
    return out + [PAGES[c] for c in COMPANIES if c not in companies and PAGES[c] not in out]


def save(user_id: str, companies: List[str]) -> Dict[str, Optional[List[str]]]:
    bad = [c for c in companies if c not in COMPANIES]
    if bad:
        raise ValueError(f"Not a company: {', '.join(bad)}")
    new = [c for c in COMPANIES if c in companies]
    with tx() as conn:
        r = q1(conn, "SELECT books_companies, roles FROM royan_users WHERE id::text=%s FOR UPDATE", (str(user_id),))
        if not r:
            raise LookupError("User not found")
        before = r["books_companies"] if r["books_companies"] is not None else default_for(r["roles"])
        ex(conn, "UPDATE royan_users SET books_companies=%s, updated_at=now() WHERE id::text=%s", (new, str(user_id)))
    return {"before": list(before), "after": new}
