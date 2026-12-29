"""'My details' on My Account (client request with item 4.3, 5 Dec).

Every member of staff fills in their own phone number and essentials once, in Workspace > My Account, and it is
written straight onto their HR record (royan_staff), so HR does not have to type it in. It is also what makes doctor
prompts by SMS (item 4.2) possible: no staff record had a phone number when this was added.

The phone, specialty and licence number go in their own columns (HR's list, the doctor picker and the SMS sender read
them there). The rest - second phone, date of birth, gender, home address, next of kin - sits under
royan_staff.metadata.personal, which the HR profile shows as "filled in by the staff member".
"""
from __future__ import annotations
from src.constants import client_name

import datetime as dt
import json
import re
from typing import Any, Dict, Optional

from src.fin.db import ex, q1, tx

CLINICAL_ROLES = {"doctor", "nurse", "midwife", "pharmacist", "lab", "radiology", "physiotherapist", "matron"}
PERSONAL_FIELDS = ("alt_phone", "date_of_birth", "gender", "address", "next_of_kin_name", "next_of_kin_relationship",
                   "next_of_kin_phone")


class DetailsError(Exception):
    pass


def clean_phone(raw: Optional[str], label: str = "Phone number") -> Optional[str]:
    """A Nigerian or international number, stored the way it is dialled: 0803 123 4567 -> 08031234567,
    +234 803 123 4567 -> +2348031234567. None when blank."""
    s = (raw or "").strip()
    if not s:
        return None
    plus = s.startswith("+")
    digits = re.sub(r"\D", "", s)
    if plus:
        if not 10 <= len(digits) <= 15:
            raise DetailsError(f"{label}: an international number has 10 to 15 digits after the +")
        return "+" + digits
    if digits.startswith("234") and len(digits) == 13:
        return "+" + digits
    if len(digits) == 11 and digits.startswith("0"):
        return digits
    if len(digits) == 10 and digits[0] in "789":
        return "0" + digits
    raise DetailsError(f"{label}: enter an 11-digit number such as 0803 123 4567, or +234...")


def _staff(conn, user_id: str) -> Dict[str, Any]:
    from src.services.staff_workspace import ensure_profile
    staff_id = ensure_profile(conn, user_id)
    return q1(conn, """SELECT s.id::text AS staff_id, s.full_name, s.phone, s.email, s.personal_email, s.role, s.specialty, s.license_number,
                              s.designation, s.department, COALESCE(s.metadata, '{}'::jsonb) AS metadata,
                              u.email AS login_email, u.roles
                       FROM royan_staff s LEFT JOIN royan_users u ON u.id = s.user_id WHERE s.id = %s::uuid""", (staff_id,))


def _out(s: Dict[str, Any]) -> Dict[str, Any]:
    meta = s["metadata"] if isinstance(s["metadata"], dict) else json.loads(s["metadata"] or "{}")
    personal = meta.get("personal") or {}
    roles = set(s.get("roles") or []) | ({s["role"]} if s.get("role") else set())
    clinical = bool(roles & CLINICAL_ROLES)
    missing = [k for k, ok in (("phone", s.get("phone")), ("next of kin", personal.get("next_of_kin_phone"))) if not ok]
    return {
        "staff_id": s["staff_id"], "full_name": s["full_name"], "email": s.get("login_email") or s.get("email"),
        "role": s.get("role"), "designation": s.get("designation"), "department": s.get("department"),
        "phone": s.get("phone"), "specialty": s.get("specialty"), "license_number": s.get("license_number"),
        "personal_email": s.get("personal_email"),
        **{k: personal.get(k) for k in PERSONAL_FIELDS},
        "sms_prompts": personal.get("sms_prompts", True),
        "updated_at": personal.get("updated_at"),
        "clinical": clinical, "is_doctor": "doctor" in roles,
        "missing": missing,
    }


def get_details(user_id: str) -> Dict[str, Any]:
    with tx() as conn:
        return _out(_staff(conn, user_id))


def save_details(user_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    phone = clean_phone(data.get("phone"))
    if not phone:
        raise DetailsError("Your phone number is needed: it is how the hospital reaches you (and how doctors get prompts)")
    alt = clean_phone(data.get("alt_phone"), "Second phone")
    nok_phone = clean_phone(data.get("next_of_kin_phone"), "Next of kin's phone")
    dob = (data.get("date_of_birth") or "").strip() or None
    if dob:
        try:
            d = dt.date.fromisoformat(dob)
        except ValueError:
            raise DetailsError("Date of birth: use the date picker")
        if not dt.date(1930, 1, 1) <= d <= dt.date.today() - dt.timedelta(days=365 * 16):
            raise DetailsError("Date of birth looks wrong")
    gender = (data.get("gender") or "").strip().lower() or None
    if gender and gender not in ("male", "female"):
        raise DetailsError("Gender: male or female")
    personal_email = (data.get("personal_email") or "").strip().lower() or None
    from src.services.credentials import EMAIL_RE
    if personal_email and not EMAIL_RE.match(personal_email):
        raise DetailsError("Personal email: that address does not look right")

    def txt(k: str, n: int = 200) -> Optional[str]:
        v = (data.get(k) or "").strip()
        return v[:n] or None

    with tx() as conn:
        s = _staff(conn, user_id)
        meta = s["metadata"] if isinstance(s["metadata"], dict) else json.loads(s["metadata"] or "{}")
        personal = {**(meta.get("personal") or {}),
                    "alt_phone": alt, "date_of_birth": dob, "gender": gender, "address": txt("address", 300),
                    "next_of_kin_name": txt("next_of_kin_name"), "next_of_kin_relationship": txt("next_of_kin_relationship", 60),
                    "next_of_kin_phone": nok_phone, "sms_prompts": bool(data.get("sms_prompts", True)),
                    "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(), "updated_by": "self"}
        meta["personal"] = personal
        specialty = txt("specialty", 120) if "specialty" in data else s.get("specialty")
        licence = txt("license_number", 60) if "license_number" in data else s.get("license_number")
        if specialty:
            meta["specialty"] = specialty
        if licence:
            meta["medical_council_number"] = licence
        ex(conn, """UPDATE royan_staff SET phone = %s, specialty = %s, license_number = %s, metadata = %s::jsonb, updated_at = now()
                    WHERE id = %s::uuid""", (phone, specialty, licence, json.dumps(meta, default=str), s["staff_id"]))
        if "personal_email" in data:   # item 5.1
            if personal_email and personal_email == (s.get("login_email") or "").lower():
                raise DetailsError("Personal email: use your own email (e.g. Gmail), not your {client_name()} sign-in email")
            ex(conn, "UPDATE royan_staff SET personal_email = %s WHERE id = %s::uuid", (personal_email, s["staff_id"]))
        return _out(_staff(conn, user_id))


def personal_for_hr(staff_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """The details a staff member filled in about themselves, for their HR profile."""
    if not staff_id:
        return None
    with tx() as conn:
        r = q1(conn, "SELECT metadata->'personal' AS p, license_number, personal_email FROM royan_staff WHERE id::text = %s", (staff_id,))
    p = (r or {}).get("p")
    p = p if isinstance(p, dict) else (json.loads(p) if p else None)
    if r and r.get("license_number"):
        p = {**(p or {}), "license_number": r["license_number"]}
    if r and r.get("personal_email"):
        p = {**(p or {}), "personal_email": r["personal_email"]}
    return p
