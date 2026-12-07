"""Data checks (services/data_flags.py): the flags a signed-in user's roles are affected by; admin sees them all."""
from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import data_flags

router = APIRouter(prefix="/controls/data-flags", tags=["Data checks"])


@router.get("")
async def my_flags(status: str = "OPEN", refs: Optional[str] = None, user=Depends(verify_jwt)):
    if status not in ("OPEN", "RESOLVED", "DISMISSED"):
        raise HTTPException(400, "status must be OPEN, RESOLVED or DISMISSED")
    ref_list = [r for r in (refs or "").split(",") if r] or None
    return await run_in_threadpool(data_flags.list_flags, user.get("roles") or [], status, ref_list)


@router.post("/check")
async def check_now(user=Depends(verify_jwt)):
    if not {"admin", "ops", "management"} & set(user.get("roles") or []):
        raise HTTPException(403, "Only admin can run the checks on demand")
    await run_in_threadpool(data_flags.ensure_fresh, True)
    return await run_in_threadpool(data_flags.list_flags, user.get("roles") or [])


@router.post("/{flag_id}/dismiss")
async def dismiss(flag_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    if not {"admin", "ops", "management", "finance", "pharmacist", "store"} & set(user.get("roles") or []):
        raise HTTPException(403, "Your role cannot dismiss data checks")
    try:
        return await run_in_threadpool(data_flags.dismiss, flag_id, user, payload.get("note") or "")
    except ValueError as e:
        raise HTTPException(400, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
