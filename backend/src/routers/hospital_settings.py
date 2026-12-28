"""/admin/settings: the hospital's own rules (Settings > Hospital rules). Admins only."""
from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from src.db import audit_event
from src.middleware import require_role
from src.services import hospital_settings as svc

router = APIRouter(prefix="/admin/settings", tags=["Admin - hospital settings"])
_admin = require_role("admin")


def _actor(user: Dict[str, Any]) -> str:
    return str(user.get("email") or user.get("name") or user.get("sub") or "admin")


@router.get("")
def list_settings(_u=Depends(_admin)):
    return {"settings": svc.listing()}


class SettingValue(BaseModel):
    value: str = Field(..., min_length=1, max_length=60)


@router.put("/{key}")
def save_setting(key: str, body: SettingValue, user=Depends(_admin)):
    from src.fin.db import tx
    try:
        with tx() as conn:
            before = svc.set_value(conn, key, body.value)
    except svc.SettingError as e:
        raise HTTPException(status_code=422, detail=str(e))
    try:
        audit_event("hospital_setting_changed", {"key": key, "before": before, "after": body.value},
                    actor_id=_actor(user), event_class="security", action="hospital_setting",
                    subject_type="setting", subject_id=key)
    except Exception:
        pass
    return {"settings": svc.listing()}
