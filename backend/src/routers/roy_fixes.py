"""Roy fixes (client, 2 Jan 2027): the proposals waiting for a decision, the history, and Confirm / Not now / Undo.
Only an admin or someone given the Roy fixes right (roles.ROY_FIXER). The fixes themselves: services/roy_fixes.py.

  GET  /admin/roy/fixes                  waiting, history, the list of fixes, the mode
  POST /admin/roy/fixes                  propose a fix from the list (preview only)
  POST /admin/roy/fixes/{id}/confirm     run it, if the record is still as previewed
  POST /admin/roy/fixes/{id}/reject      not now
  POST /admin/roy/fixes/{id}/undo        within 24 hours, for a fix that can be undone
  POST /admin/roy/fixes/checks/run       Roy checks the records now (stage 2: services/roy_checks.py)
  PUT  /admin/roy/fixes/mode             on | suggest | off (admin only)
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from src.middleware import require_role
from src.services import roy_fixes as svc

router = APIRouter(prefix="/admin/roy/fixes", tags=["Admin - Roy fixes"])
_fixer = require_role("admin", "roy_fixer")


class Propose(BaseModel):
    fix_key: str = Field(..., min_length=2, max_length=80)
    params: Dict[str, Any] = Field(default_factory=dict)
    reason: Optional[str] = Field(None, max_length=500)


class Decide(BaseModel):
    reason: Optional[str] = Field(None, max_length=500)


class Undo(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


class Mode(BaseModel):
    mode: str


@router.get("")
def list_fixes(user=Depends(_fixer)):
    return svc.overview(user)


@router.post("")
def propose_fix(payload: Propose, user=Depends(_fixer)):
    return svc.propose(payload.fix_key, payload.params, user, payload.reason or "", via="page")


@router.post("/{fix_id}/confirm")
def confirm_fix(fix_id: int, payload: Decide | None = None, user=Depends(_fixer)):
    return svc.confirm(fix_id, user, (payload.reason if payload else "") or "")


@router.post("/{fix_id}/reject")
def reject_fix(fix_id: int, payload: Decide | None = None, user=Depends(_fixer)):
    return svc.reject(fix_id, user, (payload.reason if payload else "") or "")


@router.post("/{fix_id}/undo")
def undo_fix(fix_id: int, payload: Undo, user=Depends(_fixer)):
    return svc.undo(fix_id, user, payload.reason)


@router.post("/checks/run")
def run_checks(user=Depends(_fixer)):
    """Check now, instead of waiting for the next run (every 30 minutes)."""
    from src.services import roy_checks
    return roy_checks.run()


@router.put("/mode")
def set_mode(payload: Mode, user=Depends(require_role("admin"))):
    return svc.set_mode(payload.mode, user)
