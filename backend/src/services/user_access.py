"""User Access: logins, their roles, and the HR profile each login always has (reportGUide.md s4).

  catalog()      roles with what each opens, and the HR units, so HR and User Access agree
  users()        every login with the person's name, team, unit and job title from HR
  create()       login + HR profile in one step - the person appears in HR and on the Team tab at once
  set_roles()    reason required, cannot remove your own admin; the HR team follows the new roles; also saves the
                 pages unticked from the roles' page template (hidden_pages)
  update_details() sign-in email + HR name, unit, job title, phone, personal email - all editable after creation
  delete_login() deletes the login; the HR record is kept (deactivated) or, when asked, taken out of HR too

Routers stay thin (app.py /users*); the audit event is written by the caller with the reason.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from src import roles as role_catalog
from src.fin.company_access import default_for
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
            r = q1(conn, "SELECT hidden_pages, roles FROM royan_users WHERE id::text=%s", (str(user_id),)) or {}
            from src.fin import company_access
            books = company_access.allowed(conn, str(user_id), r.get("roles") or [])
        return company_access.menu(list(r.get("hidden_pages") or []), books)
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
                                 s.role AS staff_role, s.personal_email, s.phone, u.must_change_password, u.credentials_sent_at,
                                 u.hidden_pages, u.books_companies, u.grants,
                                 u.credentials_sent_to, u.password_changed_at, u.temp_password_expires_at,
                                 (u.must_change_password AND u.temp_password_expires_at < now()) AS temp_password_expired
                          FROM royan_users u
                          LEFT JOIN royan_staff s ON s.user_id=u.id AND s.quarantined_at IS NULL
                          ORDER BY u.created_at DESC LIMIT %s""", (limit,))
    for r in rows:
        r["roles"] = list(r["roles"] or [])
        r["hidden_pages"] = list(r["hidden_pages"] or [])
        r["grants"] = list(r.get("grants") or [])
        r["books_companies"] = default_for(r["roles"]) if r["books_companies"] is None else list(r["books_companies"])
        r["team"] = dept_for_roles([r["staff_role"]] if r["staff_role"] else r["roles"])
        r["has_profile"] = r["staff_id"] is not None
    return rows


def _role_for_team(roles: List[str]) -> Optional[str]:
    """The HR record's canonical role: the one that decides the person's team."""
    team = dept_for_roles(roles)
    hit = DEPT_ROLES.get(team, set()) & set(roles)
    return min(hit, default=None)       # "lab" before "lab_senior": the team's plain role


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


# ---- Edit every detail of a login, and delete a login (client, 8 Dec 2026) -----------------------------------------

_DETAIL_COLS = {"full_name": "full_name", "unit": "department", "job_title": "designation", "phone": "phone",
                "personal_email": "personal_email"}


def update_details(user_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    """Change a login's sign-in email and its HR details (name, unit, job title, phone, personal email) in one step.
    Returns {field: [before, after]} for the fields that changed, for the audit log."""
    from src.services.credentials import EMAIL_RE, forget_cached_users
    changes: Dict[str, List[Any]] = {}
    with tx() as conn:
        u = q1(conn, "SELECT id::text AS id, email FROM royan_users WHERE id::text=%s FOR UPDATE", (str(user_id),))
        if not u:
            raise LookupError("User not found")
        staff_id = ensure_profile(conn, str(user_id))
        s = q1(conn, """SELECT full_name, department, designation, phone, personal_email FROM royan_staff
                        WHERE id::text=%s""", (staff_id,))
        sign_in = (u["email"] or "").lower()
        if "email" in data and data["email"] is not None:
            new = str(data["email"]).strip().lower()
            if not EMAIL_RE.match(new):
                raise AccessError("The sign-in email does not look right")
            if new != sign_in:
                if q1(conn, "SELECT 1 FROM royan_users WHERE lower(email)=%s AND id::text<>%s", (new, str(user_id))):
                    raise AccessError("Another login already uses that sign-in email")
                if q1(conn, "SELECT 1 FROM royan_staff WHERE lower(email)=%s AND id::text<>%s", (new, staff_id)):
                    raise AccessError("Another HR record already uses that email. If it is this person, join the two "
                                      "on HR > Staff directory > Possible duplicates first")
                ex(conn, "UPDATE royan_users SET email=%s, updated_at=now() WHERE id::text=%s", (new, str(user_id)))
                ex(conn, "UPDATE royan_staff SET email=%s, updated_at=now() WHERE id::text=%s", (new, staff_id))
                changes["email"] = [sign_in, new]
                sign_in = new
        sets, args = [], []
        for k, col in _DETAIL_COLS.items():
            if k not in data:
                continue
            v = data[k]
            v = (str(v).strip() or None) if v is not None else None
            if k == "full_name" and not v:
                raise AccessError("A name is required")
            if k == "personal_email" and v:
                v = v.lower()
                if not EMAIL_RE.match(v):
                    raise AccessError("The personal email does not look right")
                if v == sign_in:
                    raise AccessError("That is their sign-in email. The personal email is a different one (e.g. Gmail).")
            if (s.get(col) or None) != v:
                sets.append(f"{col}=%s")
                args.append(v)
                changes[k] = [s.get(col), v]
        if sets:
            ex(conn, f"UPDATE royan_staff SET {', '.join(sets)}, updated_at=now() WHERE id::text=%s", (*args, staff_id))
    if "email" in changes:
        forget_cached_users()
    return {"user_id": str(user_id), "email": sign_in, "changes": changes}


def delete_login(actor_id: str, user_id: str, remove_hr: bool = False) -> Dict[str, Any]:
    """Delete a login for good. Its sessions, notifications and chat go with it (ON DELETE CASCADE); timesheets and
    other records keep their rows. The HR record stays, deactivated and without a login, so payroll and leave history
    are kept - unless remove_hr, which takes it out of HR as well (quarantined, never hard-deleted)."""
    if str(actor_id) == str(user_id):
        raise AccessError("You cannot delete your own login - ask another admin")
    with tx() as conn:
        u = q1(conn, "SELECT id::text AS id, email, roles, is_active FROM royan_users WHERE id::text=%s FOR UPDATE",
               (str(user_id),))
        if not u:
            raise LookupError("User not found")
        roles = list(u["roles"] or [])
        if "admin" in roles:
            others = q1(conn, """SELECT COUNT(*) AS n FROM royan_users
                                 WHERE is_active AND 'admin' = ANY(roles) AND id::text<>%s""", (str(user_id),))["n"]
            if not others:
                raise AccessError("This is the only active admin - make someone else an admin first")
        s = q1(conn, """SELECT id::text AS id, full_name, staff_number FROM royan_staff
                        WHERE user_id::text=%s AND quarantined_at IS NULL""", (str(user_id),))
        if s and remove_hr:
            # the email is unique across every row, filed-away ones included: release it so it can be used again
            ex(conn, """UPDATE royan_staff SET user_id=NULL, is_active=false, quarantined_at=now(), quarantine_reason=%s,
                               email='filed-' || id::text || '@placeholder.local', updated_at=now() WHERE id::text=%s""",
               (f"Login {u['email']} deleted on User Access", s["id"]))
        elif s:
            ex(conn, "UPDATE royan_staff SET user_id=NULL, is_active=false, updated_at=now() WHERE id::text=%s", (s["id"],))
        ex(conn, "DELETE FROM royan_users WHERE id::text=%s", (str(user_id),))
    from src.services.credentials import forget_cached_users
    forget_cached_users()
    return {"user_id": str(user_id), "email": u["email"], "roles": roles, "full_name": (s or {}).get("full_name"),
            "staff_id": (s or {}).get("id"), "hr_record": "removed" if (s and remove_hr) else "kept" if s else "none"}
