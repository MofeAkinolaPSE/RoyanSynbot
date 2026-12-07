"""Staff sign-in details by email (items 5.1 and 5.2, walkthrough rec 153).

"Once the credentials are created, we need the option to send their details to their email directly from the user
access page."

- 5.1: each staff member can have a personal email on their HR profile (royan_staff.personal_email). The sign-in
  email stays the @royanhospital.com one.
- 5.2: "Send sign-in details" emails the sign-in address, a password and the app's address to the personal or the
  work email. Two ways, chosen per installation by SIGN_IN_TEMP_PASSWORDS:

  off (default - Royan, 6 Dec: "the client's IT guy will determine that password"):
  - IT types the password; the email carries exactly that password, and it stays their password.
  - No change is forced at sign-in; to change it later they go to IT.

  on (kept for other hospitals, "hibernated" rather than deleted):
  - The server makes a temporary password the admin never sees.
  - The person must choose their own at first sign-in. Until then the access token carries `pwc` and every API
    call except changing the password is refused (middleware.verify_jwt).
  - An unused temporary password stops working after TEMP_PASSWORD_HOURS (default 72).

  Either way:
  - The password is saved only if the email was accepted, so a failed send never locks anyone out.
  - It is stored only as a hash.
  - Sending signs the person out everywhere else.
"""
from __future__ import annotations

import os
import re
import secrets
import string
from typing import Any, Dict, Optional

from src.fin.db import ex, q1, tx

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")


def forget_cached_users() -> None:
    """Sign-in reads users through a 30-second shared cache (db.get_user_by_email); a password change must not wait
    for it, or the old password keeps working and the new one is refused for half a minute."""
    try:
        from src.cache import invalidate_cache_tags
        invalidate_cache_tags("user_lookup")
    except Exception:
        pass


class CredentialError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def temp_mode() -> bool:
    """The temporary-password way (see the module notes). Off unless SIGN_IN_TEMP_PASSWORDS is on/true/1/yes."""
    return (os.getenv("SIGN_IN_TEMP_PASSWORDS") or "").strip().lower() in ("1", "true", "on", "yes")


def _hours() -> int:
    try:
        return max(1, int(os.getenv("TEMP_PASSWORD_HOURS", "72")))
    except ValueError:
        return 72


def temp_password() -> str:
    """Easy to type from a phone, and passes validate_password_strength: e.g. Royan-kq7m-4hx2!"""
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"                 # no l/1/o/0 confusion
    while True:
        a = "".join(secrets.choice(alphabet) for _ in range(4))
        b = "".join(secrets.choice(alphabet) for _ in range(4))
        pwd = f"Royan-{a}-{b}!"
        if any(c.isdigit() for c in pwd):
            return pwd


def app_url(origin: Optional[str] = None) -> Optional[str]:
    base = (os.getenv("PUBLIC_APP_URL") or os.getenv("APP_URL") or "").strip() or (origin or "").strip()
    return base.rstrip("/") or None


def set_personal_email(user_id: str, email: Optional[str]) -> Dict[str, Any]:
    from src.services.staff_workspace import ensure_profile
    email = (email or "").strip().lower() or None
    if email and not EMAIL_RE.match(email):
        raise CredentialError(422, "That email address does not look right")
    with tx() as conn:
        u = q1(conn, "SELECT email FROM royan_users WHERE id::text = %s", (user_id,))
        if not u:
            raise CredentialError(404, "User not found")
        if email and email == (u["email"] or "").lower():
            raise CredentialError(422, "That is their sign-in email. The personal email is a different one (e.g. Gmail).")
        staff_id = ensure_profile(conn, user_id)
        ex(conn, "UPDATE royan_staff SET personal_email = %s, updated_at = now() WHERE id = %s", (email, staff_id))
    return {"personal_email": email}


def _body(name: str, sign_in: str, pwd: str, url: Optional[str], hours: int, temporary: bool) -> str:
    where = f"Open {url} on a computer or phone" if url else "Open the Royan Hospital app"
    head = (f"Dear {name},\n\n"
            "Your account on the Royan Hospital system is ready. These are your sign-in details:\n\n"
            f"    Sign-in email:  {sign_in}\n"
            f"    {'Temporary password' if temporary else 'Password'}:  {pwd}\n\n")
    if temporary:
        days = f"{hours // 24} days" if hours % 24 == 0 and hours >= 48 else f"{hours} hours"
        middle = (f"{where} and sign in with them. You will then be asked to choose your own password.\n\n"
                  f"The temporary password works only until you change it, and stops working after {days} if it is not used. "
                  "If it has expired, ask the IT team to send new sign-in details.\n\n"
                  "Keep these details to yourself, and delete this email once you have chosen your password. ")
    else:
        middle = (f"{where} and sign in with them. If you need to change your password, contact the IT team.\n\n"
                  "Keep these details to yourself and do not share your password with anyone, including colleagues. ")
    return head + middle + "Royan Hospital will never ask you for your password by phone or message.\n\nRoyan Hospital IT"


def send(user_id: str, to: str, actor: Dict[str, Any], origin: Optional[str] = None, password: Optional[str] = None) -> Dict[str, Any]:
    """Email the sign-in details. `to` is 'personal' or 'work'. With temporary passwords off (the default), `password`
    is the one IT chose and becomes their password; with them on, the server makes a temporary one."""
    from fastapi import HTTPException
    from src.auth_utils import hash_password, validate_password_strength
    from src.services import messaging
    if to not in ("personal", "work"):
        raise CredentialError(422, "Send to 'personal' or 'work'")
    temporary = temp_mode()
    if not temporary:
        if not password:
            raise CredentialError(422, "Type the password to send")
        try:
            validate_password_strength(password)
        except HTTPException as e:
            raise CredentialError(400, str(e.detail))
    if not messaging.email_configured():
        raise CredentialError(503, "Email is not set up on this server yet")
    hours = _hours()
    with tx() as conn:
        u = q1(conn, """SELECT u.id::text AS id, u.email, u.is_active, s.full_name, s.personal_email
                        FROM royan_users u LEFT JOIN royan_staff s ON s.user_id = u.id AND s.quarantined_at IS NULL
                        WHERE u.id::text = %s""", (user_id,))
        if not u:
            raise CredentialError(404, "User not found")
        if not u["is_active"]:
            raise CredentialError(409, "This account is switched off. Activate it first.")
        dest = (u["personal_email"] if to == "personal" else u["email"]) or ""
        if not dest:
            raise CredentialError(422, "No personal email on file. Add it first, or send to their work email.")
        pwd = temp_password() if temporary else password
        # Saved in the same transaction as the send: if the email is refused, nothing changes.
        ex(conn, """UPDATE royan_users SET hashed_password = %s, must_change_password = %s,
                           temp_password_expires_at = CASE WHEN %s THEN now() + make_interval(hours => %s) END,
                           credentials_sent_at = now(), credentials_sent_to = %s, updated_at = now()
                    WHERE id::text = %s""", (hash_password(pwd), temporary, temporary, hours, dest, user_id))
        ex(conn, "UPDATE royan_refresh_tokens SET revoked_at = now() WHERE user_id::text = %s AND revoked_at IS NULL", (user_id,))
        name = (u["full_name"] or "").strip() or "colleague"
        try:
            messaging.send_email(dest, "Your Royan Hospital sign-in details",
                                 _body(name, u["email"], pwd, app_url(origin), hours, temporary))
        except Exception as exc:
            raise CredentialError(502, f"The email could not be sent, so the password was not changed: {exc}")
    forget_cached_users()
    return {"ok": True, "to": dest, "valid_hours": hours if temporary else None, "temporary": temporary}


# ── Sign-in ───────────────────────────────────────────────────────────────────

def login_state(user_id: str) -> Dict[str, Any]:
    """must_change: sign in only to choose a password. expired: the temporary password is no longer accepted.
    Both are always False while temporary passwords are switched off."""
    if not temp_mode():
        return {"must_change": False, "expired": False}
    with tx() as conn:
        r = q1(conn, """SELECT must_change_password AS must_change,
                               (must_change_password AND temp_password_expires_at IS NOT NULL AND temp_password_expires_at < now()) AS expired
                        FROM royan_users WHERE id::text = %s""", (user_id,))
    return r or {"must_change": False, "expired": False}


def change_own(user_id: str, current: str, new: str) -> None:
    from fastapi import HTTPException
    from src.auth_utils import hash_password, validate_password_strength, verify_password
    with tx() as conn:
        u = q1(conn, "SELECT hashed_password, email FROM royan_users WHERE id::text = %s AND is_active", (user_id,))
        if not u or not verify_password(current or "", u["hashed_password"]):
            raise CredentialError(400, "Your current password is not right")
        if new == current:
            raise CredentialError(400, "Choose a new password, different from the temporary one")
        if u["email"] and u["email"].split("@")[0].lower() in (new or "").lower():
            raise CredentialError(400, "Don't use your email name in your password")
        try:
            validate_password_strength(new)
        except HTTPException as e:
            raise CredentialError(400, str(e.detail))
        ex(conn, """UPDATE royan_users SET hashed_password = %s, must_change_password = false, temp_password_expires_at = NULL,
                           password_changed_at = now(), updated_at = now() WHERE id::text = %s""", (hash_password(new), user_id))
    forget_cached_users()
