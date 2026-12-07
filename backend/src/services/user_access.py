"""User Access: logins, their roles, and the HR profile each login always has (reportGUide.md s4).

  catalog()      roles with what each opens, and the HR units, so HR and User Access agree
  users()        every login with the person's name, team, unit and job title from HR
  create()       login + HR profile in one step - the person appears in HR and on the Team tab at once
  set_roles()    reason required, cannot remove your own admin; the HR team follows the new roles; also saves the
                 pages unticked from the roles' page template (hidden_pages)

Routers stay thin (app.py /users*); the audit event is written by the caller with the reason.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from src import roles as role_catalog
from src.fin.db import ex, q, q1, tx
from src.services.staff_workspace import DEPARTMENTS, DEPT_ROLES, dept_for_roles, ensure_profile

log = logging.getLogger(__name__)


class AccessError(ValueError):
    pass


# Page templates (client, 7 Dec 2026): a person's roles tick the pages those roles open; the admin can untick some.
# The unticked ones are kept as sidebar hrefs and hidden from that person's menu and routes. A page that must stay
# reachable for an admin managing access is never hidden from themselves.
_HREF_RE = __import__("re").compile(r"^/[A-Za-z0-9_\-/?=&.]{0,120}$")


def clean_hidden_pages(pages: Optional[List[str]]) -> List[str]:
    out = sorted({p.strip() for p in (pages or []) if isinstance(p, str) and p.strip()})
    bad = [p for p in out if not _HREF_RE.match(p) or p == "/"]
    if bad:
        raise AccessError(f"Not a page: {', '.join(bad[:3])}")
    if len(out) > 200:
        raise AccessError("Too many hidden pages")
    return out


def hidden_pages(user_id: str) -> List[str]:
    """For the sign-in response: the pages this person's roles open but the admin unticked."""
    try:
        with tx() as conn:
            r = q1(conn, "SELECT hidden_pages FROM royan_users WHERE id::text=%s", (str(user_id),))
        return list((r or {}).get("hidden_pages") or [])
    except Exception as exc:          # before migration 291, or a DB blip: show the full role template
        log.warning("user_access: hidden_pages unavailable for %s: %s", user_id, exc)
        return []


def set_hidden_pages(user_id: str, pages: List[str]) -> None:
    with tx() as conn:
        ex(conn, "UPDATE royan_users SET hidden_pages=%s, updated_at=now() WHERE id::text=%s", (pages, str(user_id)))


def catalog() -> Dict[str, Any]:
    with tx() as conn:
        units = [r["u"] for r in q(conn, """SELECT DISTINCT trim(department) AS u FROM royan_staff
                                           WHERE quarantined_at IS NULL AND COALESCE(trim(department),'') <> ''
                                           ORDER BY 1""")]
    return {"roles": role_catalog.ROLE_CATALOG, "units": units, "teams": DEPARTMENTS}


def users(limit: int = 500) -> List[Dict[str, Any]]:
    with tx() as conn:
        rows = q(conn, """SELECT u.id::text AS id, u.email, u.roles, u.is_active, u.created_at, u.updated_at,
                                 s.id::text AS staff_id, s.full_name, s.department AS unit, s.designation AS job_title,
                                 s.role AS staff_role, s.personal_email, u.must_change_password, u.credentials_sent_at,
                                 u.hidden_pages,
                                 u.credentials_sent_to, u.password_changed_at, u.temp_password_expires_at,
                                 (u.must_change_password AND u.temp_password_expires_at < now()) AS temp_password_expired
                          FROM royan_users u
                          LEFT JOIN royan_staff s ON s.user_id=u.id AND s.quarantined_at IS NULL
                          ORDER BY u.created_at DESC LIMIT %s""", (limit,))
    for r in rows:
        r["roles"] = list(r["roles"] or [])
        r["hidden_pages"] = list(r["hidden_pages"] or [])
        r["team"] = dept_for_roles([r["staff_role"]] if r["staff_role"] else r["roles"])
        r["has_profile"] = r["staff_id"] is not None
    return rows


def _role_for_team(roles: List[str]) -> Optional[str]:
    """The HR record's canonical role: the one that decides the person's team."""
    team = dept_for_roles(roles)
    hit = DEPT_ROLES.get(team, set()) & set(roles)
    return next(iter(hit), None)


def attach_profile(user_id: str, full_name: Optional[str] = None, unit: Optional[str] = None,
                   job_title: Optional[str] = None) -> str:
    """Create (or link) the HR profile for a new login and fill what User Access was told."""
    if full_name and full_name.strip():
        _link_by_name(user_id, full_name.strip())
    with tx() as conn:
        staff_id = ensure_profile(conn, user_id)
        sets, args = [], []
        for col, v in (("full_name", full_name), ("department", unit), ("designation", job_title)):
            if v and v.strip():
                sets.append(f"{col}=%s")
                args.append(v.strip())
        if sets:
            ex(conn, f"UPDATE royan_staff SET {', '.join(sets)}, updated_at=now() WHERE id=%s", (*args, staff_id))
    return staff_id


def _link_by_name(user_id: str, full_name: str) -> None:
    """HR may hold the person without an email. Link the login to their record when exactly one HR
    record has the same name (titles and order ignored) and no login yet - never a second record."""
    from src.services.staff_onboarding import hr_matches
    with tx() as conn:
        if q1(conn, "SELECT 1 FROM royan_staff WHERE user_id=%s AND quarantined_at IS NULL", (user_id,)):
            return
        email = q1(conn, "SELECT email FROM royan_users WHERE id=%s", (user_id,))["email"]
    exact = [m for m in hr_matches({"email": email, "full_name": full_name}) if m["score"] >= 0.95 and not m["has_login"]]
    if len(exact) == 1 and exact[0]["why"] != "same email":       # same email is already handled by ensure_profile
        with tx() as conn:
            ex(conn, """UPDATE royan_staff SET user_id=%s, email=COALESCE(NULLIF(email,''), %s), updated_at=now()
                        WHERE id::text=%s AND user_id IS NULL""", (user_id, email, exact[0]["id"]))


def set_roles(actor_id: str, user_id: str, new_roles: List[str], reason: str,
              hidden: Optional[List[str]] = None) -> Dict[str, Any]:
    """hidden: the pages unticked from the roles' template (None = leave them as they are)."""
    if not (reason or "").strip():
        raise AccessError("Give a reason for the change - it is kept in the audit log")
    try:
        cleaned = role_catalog.normalize(new_roles)
    except ValueError as e:
        raise AccessError(str(e))
    pages = clean_hidden_pages(hidden) if hidden is not None else None
    if pages and str(actor_id) == user_id and "/admin/users" in pages:
        raise AccessError("You cannot hide User Access from yourself - ask another admin")
    with tx() as conn:
        u = q1(conn, "SELECT id::text AS id, email, roles, hidden_pages FROM royan_users WHERE id=%s FOR UPDATE", (user_id,))
        if not u:
            raise LookupError("User not found")
        before = sorted(u["roles"] or [])
        if str(actor_id) == user_id and "admin" in before and "admin" not in cleaned:
            raise AccessError("You cannot remove your own admin role - ask another admin")
        hidden_before = sorted(u["hidden_pages"] or [])
        ex(conn, "UPDATE royan_users SET roles=%s, hidden_pages=%s, updated_at=now() WHERE id=%s",
           (cleaned, pages if pages is not None else hidden_before, user_id))
        # the HR team follows the roles, so routing ("For your role", team channels) stays right
        staff_role = _role_for_team(cleaned)
        if staff_role:
            ex(conn, """UPDATE royan_staff SET role=%s, updated_at=now()
                        WHERE user_id=%s AND quarantined_at IS NULL""", (staff_role, user_id))
    try:
        attach_profile(user_id)   # older logins created before profiles were automatic
    except Exception as exc:
        log.warning("user_access: could not attach HR profile for %s: %s", user_id, exc)
    return {"user_id": user_id, "email": u["email"], "roles": cleaned, "before": before,
            "hidden_pages": pages if pages is not None else hidden_before, "hidden_before": hidden_before}
