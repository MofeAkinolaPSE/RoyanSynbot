from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Any, Dict, Optional
import logging

from datetime import datetime, timezone

from src.db import db
from src.constants import TABLE_STAFF
from src.middleware import verify_jwt
from src.services.staff_ops import get_my_profile, update_my_profile, get_staff_by_email, resolve_department_id
from src.services.signatures import SIG_TABLE, validate_signature_data_url

router = APIRouter(prefix="/staff", tags=["staff-me"])
logger = logging.getLogger("staff_me")


class ProfilePatch(BaseModel):
    full_name: Optional[str] = None
    department: Optional[str] = None
    designation: Optional[str] = None
    phone: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = None


def _email_for(user: dict) -> Optional[str]:
    email = (user or {}).get("email")
    if email or not (user or {}).get("sub"):
        return email
    try:
        r = db.table("royan_users").select("email").eq("id", user["sub"]).limit(1).execute().data
        return r[0]["email"] if r else None
    except Exception:
        return None


@router.get("/me")
def get_me(user: dict = Depends(verify_jwt)):
    email = _email_for(user)
    if not email:
        raise HTTPException(status_code=400, detail="This sign-in is not linked to an account")
    profile = get_my_profile(email)
    if not profile:
        # Return a minimal shell so the frontend knows to trigger onboarding
        return {"data": None, "profile_complete": False}
    meta = profile.get("metadata") or {}
    return {"data": profile, "profile_complete": bool(meta.get("profile_complete"))}


@router.get("/me/grants")
def my_grants(user: dict = Depends(verify_jwt)):
    """The admin features this person has (an admin: all), and what each is, for the pages to show or hide them."""
    from src.services import grants
    return {"grants": grants.mine(user), "catalog": grants.GRANTS}


@router.post("/me/ensure-profile")
def ensure_profile(body: ProfilePatch, user: dict = Depends(verify_jwt)):
    """Create the calling user's own royan_staff row if they don't have one yet.

    This is distinct from public self-registration (see public_registration.py) —
    it only ever runs for a caller who already holds a valid JWT, i.e. someone
    whose royan_users row was already created (either through the approval flow
    or directly by an admin/seed script). It never grants access; it just fills
    in the missing profile row for an account that already has it. `role` is
    taken from the trusted JWT claim, never from the request body, so it can't
    be spoofed to something the account wasn't actually granted.
    """
    email = (user or {}).get("email")
    user_id = user.get("sub") or user.get("id")
    if not email:
        raise HTTPException(status_code=400, detail="JWT has no email claim")
    existing = get_my_profile(email)
    if existing:
        meta = existing.get("metadata") or {}
        return {"data": existing, "profile_complete": bool(meta.get("profile_complete"))}
    if not body.department or not body.department.strip():
        raise HTTPException(status_code=400, detail="Department is required to complete your profile")

    roles = user.get("roles") or []
    role = roles[0] if roles else None
    department = body.department.strip()
    metadata = body.metadata or {}
    record = {
        "email": email,
        "full_name": body.full_name or email.split("@")[0],
        "department": department,
        "department_id": resolve_department_id(department),
        "designation": body.designation or "Staff",
        "role": role,
        "user_id": user_id,
        "staff_number": f"SELF-{email.split('@')[0].upper()}",
        "metadata": metadata,
        "specialty": metadata.get("specialty"),
        "license_number": metadata.get("medical_council_number"),
    }
    try:
        resp = db.table(TABLE_STAFF).insert(record).execute()
        created = resp.data[0] if resp.data else None
    except Exception as exc:
        logger.error(f"ensure_profile insert failed: {exc}")
        raise HTTPException(status_code=500, detail="Could not create staff profile")
    if not created:
        raise HTTPException(status_code=500, detail="Could not create staff profile")
    meta = created.get("metadata") or {}
    return {"data": created, "profile_complete": bool(meta.get("profile_complete"))}


@router.patch("/me/profile")
def patch_me(body: ProfilePatch, user: dict = Depends(verify_jwt)):
    email = (user or {}).get("email")
    if not email:
        raise HTTPException(status_code=400, detail="JWT has no email claim")
    patch_data = body.model_dump(exclude_none=True)
    updated = update_my_profile(email, patch_data)
    if not updated:
        raise HTTPException(status_code=404, detail="Staff record not found — contact admin")
    meta = updated.get("metadata") or {}
    return {"data": updated, "profile_complete": bool(meta.get("profile_complete"))}


class SignatureUpload(BaseModel):
    image: str  # a data URL, e.g. "data:image/png;base64,...."


def _my_staff(user: dict) -> dict:
    """The acting user's own royan_staff row, or a clear 4xx if they have none.
    A signature belongs to a staff member — signed_by on a note is a staff id."""
    email = _email_for(user)
    if not email:
        raise HTTPException(status_code=400, detail="This sign-in is not linked to an account")
    staff = get_my_profile(email)
    if not staff or not staff.get("id"):
        raise HTTPException(status_code=404, detail="Staff record not found — ask an administrator to link your login")
    return staff


@router.get("/me/signature")
def get_my_signature(user: dict = Depends(verify_jwt)):
    """The calling clinician's own signature, or null if none is on file yet."""
    staff = _my_staff(user)
    try:
        rows = db.table(SIG_TABLE).select("image_data,mime_type,updated_at").eq("staff_id", staff["id"]).execute().data or []
    except Exception as exc:
        logger.error("Signature fetch failed: %s", exc)
        rows = []
    return {"signature": rows[0] if rows else None, "show_name": staff.get("show_name_on_documents", True) is not False}


class SignaturePreferences(BaseModel):
    show_name: bool


@router.put("/me/signature/preferences")
def put_my_signature_preferences(body: SignaturePreferences, user: dict = Depends(verify_jwt)):
    """Whether my NAME prints on receipts and reports; my signature and role always do (walkthrough, 9 Dec 2026)."""
    staff = _my_staff(user)
    db.table("royan_staff").update({"show_name_on_documents": body.show_name}).eq("id", staff["id"]).execute()
    return {"ok": True, "show_name": body.show_name}


@router.put("/me/signature")
def put_my_signature(body: SignatureUpload, user: dict = Depends(verify_jwt)):
    """Upload or replace the calling clinician's signature. Validated to be a
    small PNG/JPEG/WebP data URL; it is then applied to anything they sign."""
    staff = _my_staff(user)
    try:
        normalised, mime = validate_signature_data_url(body.image)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    now = datetime.now(timezone.utc).isoformat()
    try:
        existing = db.table(SIG_TABLE).select("id").eq("staff_id", staff["id"]).execute().data or []
        if existing:
            db.table(SIG_TABLE).update({"image_data": normalised, "mime_type": mime, "updated_at": now}).eq("staff_id", staff["id"]).execute()
        else:
            db.table(SIG_TABLE).insert({"staff_id": staff["id"], "image_data": normalised, "mime_type": mime, "created_at": now, "updated_at": now}).execute()
    except Exception as exc:
        logger.error("Signature save failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not save your signature")
    return {"ok": True, "updated_at": now}


@router.delete("/me/signature")
def delete_my_signature(user: dict = Depends(verify_jwt)):
    """Remove the calling clinician's signature. Documents already signed keep
    the signature that was stamped on them at signing time."""
    staff = _my_staff(user)
    try:
        db.table(SIG_TABLE).delete().eq("staff_id", staff["id"]).execute()
    except Exception as exc:
        logger.error("Signature delete failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not remove your signature")
    return {"ok": True}


@router.patch("/me/tour")
def patch_tour_state(body: Dict[str, Any], user: dict = Depends(verify_jwt)):
    """Merge-update the calling staff member's tour progress (completed/skipped/current_step)."""
    email = (user or {}).get("email")
    if not email:
        raise HTTPException(status_code=400, detail="JWT has no email claim")
    profile = get_my_profile(email)
    if not profile:
        raise HTTPException(status_code=404, detail="Staff record not found")
    merged_tour_state = {**(profile.get("tour_state") or {}), **body}
    updated = update_my_profile(email, {"tour_state": merged_tour_state})
    return {"data": updated.get("tour_state") if updated else merged_tour_state}


# ─── My details (client request, 5 Dec): staff fill in their own phone and essentials; HR reads them ─────────

@router.get("/me/details")
def get_my_details(user: dict = Depends(verify_jwt)):
    from src.services.my_details import get_details
    sub = str((user or {}).get("sub") or "")
    if len(sub) != 36:
        raise HTTPException(status_code=400, detail="This sign-in is not linked to a staff account")
    try:
        return get_details(sub)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.put("/me/details")
def put_my_details(body: Dict[str, Any], user: dict = Depends(verify_jwt)):
    from src.db import audit_event
    from src.services.my_details import DetailsError, save_details
    sub = str((user or {}).get("sub") or "")
    if len(sub) != 36:
        raise HTTPException(status_code=400, detail="This sign-in is not linked to a staff account")
    try:
        out = save_details(sub, body or {})
    except DetailsError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    audit_event("staff_details_self_updated", {"fields": sorted(k for k, v in (body or {}).items() if v not in (None, ""))},
                actor_id=sub, subject_type="staff", subject_id=out["staff_id"])
    return out
