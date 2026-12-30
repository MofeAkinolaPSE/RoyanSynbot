"""Whose books a person may open (client, 17 Dec 2026): Roy Books (RHL) and Scancare Books (SCN) are given one by one
on User Access. Royan's staff do not see Scancare's books, nor Scancare's staff Royan's, unless they were given them.
The check is made in fin.context.build_context, so every /fin request passes through it; menus only follow.
Clinical Follow-up (CLF) keeps its own per-person grant (services/clinical_access)."""
from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional

from src.fin.db import ex, q1, tx

def books_companies() -> List[str]:
    """The companies with books of their own (Settings › Hospital identity), given one by one. Urology's (CLF) follow
    its own per-person grant instead."""
    from src.services import companies as co
    gated = co.books_code(co.running("urology"))
    return [r["books_code"] for r in co.rows() if r["books_code"] and r["books_code"] != gated]


def main_books() -> str:
    from src.services import companies as co
    return co.main().get("books_code") or "RHL"


def page(code: str) -> str:
    return f"/finance/books?company={code}"
BOTH_BY_ROLE = {"admin", "management"}
# Scancare's accountant (client, 30 Dec 2026: "he doesn't need to have access to Royan data, just Scancare"). An account
# holding Scancare Accounts and nothing beyond Scancare's own roles opens Scancare's books only, whatever was ticked.
SCANCARE_ONLY_ROLES = {"scancare_accounts", "scancare_marketing", "radiology", "viewer"}


def scancare_only(roles: Iterable[str]) -> bool:
    r = {str(x).lower() for x in roles or []}
    return "scancare_accounts" in r and r <= SCANCARE_ONLY_ROLES


def scancare_books() -> Optional[str]:
    """Scancare's books code (the company that runs imaging), when it keeps books of its own."""
    from src.services import companies as co
    code = co.books_code(co.running("imaging"))
    return code if code in books_companies() else None


def default_for(roles: Iterable[str]) -> List[str]:
    """Until somebody decides: the hospital's books, and both for the admin and management; Scancare's for its accountant."""
    r = {str(x).lower() for x in roles or []}
    if r & BOTH_BY_ROLE:
        return books_companies()
    scn = scancare_books() if "scancare_accounts" in r else None
    if scancare_only(r):
        return [scn] if scn else []
    return [main_books()] + ([scn] if scn and scn != main_books() else [])


def allowed(conn, user_id: str, roles: Iterable[str]) -> List[str]:
    r = q1(conn, "SELECT books_companies FROM royan_users WHERE id::text=%s", (str(user_id),))
    given = (r or {}).get("books_companies")
    out = default_for(roles) if given is None else [c for c in books_companies() if c in given]
    if scancare_only(roles):
        scn = scancare_books()
        return [c for c in out if c == scn] or ([scn] if scn else [])
    return out


def allowed_for(user: Dict[str, Any]) -> List[str]:
    with tx() as conn:
        return allowed(conn, str(user.get("sub") or ""), user.get("roles") or [])


def menu(hidden: List[str], companies: List[str]) -> List[str]:
    """The pages left out of a person's menu, with the books they were not given added and those they were given shown."""
    out = [h for h in hidden if h not in {page(c) for c in companies}]
    return out + [page(c) for c in books_companies() if c not in companies and page(c) not in out]


def save(user_id: str, companies: List[str]) -> Dict[str, Optional[List[str]]]:
    bad = [c for c in companies if c not in books_companies()]
    if bad:
        raise ValueError(f"Not a company: {', '.join(bad)}")
    new = [c for c in books_companies() if c in companies]
    with tx() as conn:
        r = q1(conn, "SELECT books_companies, roles FROM royan_users WHERE id::text=%s FOR UPDATE", (str(user_id),))
        if not r:
            raise LookupError("User not found")
        before = r["books_companies"] if r["books_companies"] is not None else default_for(r["roles"])
        ex(conn, "UPDATE royan_users SET books_companies=%s, updated_at=now() WHERE id::text=%s", (new, str(user_id)))
    return {"before": list(before), "after": new}
