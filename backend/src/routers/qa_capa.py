"""Corrective and preventive actions (8.4; services/qa_capa.py).

Raising: QA, admin, management, ops. Checking, closing, escalating, reassigning, cancelling: QA, admin, management.
Anyone signed in can see and update the actions they own (the register shows them only their own).

  GET    /quality/capa                 register (?status=open|overdue|escalated|completed|closed|cancelled|all&mine&search&source_type&source_id)
  GET    /quality/capa/source          prefill from what caused it (?source_type&source_id, &item for one audit criterion)
  GET    /quality/capa/owners          people who can own one (?q)
  POST   /quality/capa                 raise
  GET    /quality/capa/{id}            with steps and the trail
  PATCH  /quality/capa/{id}            edit, start, complete, close, not_effective, escalate, cancel, reassign, note, add_task, toggle_task
"""
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import qa_capa as qc
from src.services.qa_dashboard import QAError

router = APIRouter(prefix="/quality/capa", tags=["Quality & Safety"])


def _user(request: Request, raise_: bool = False) -> Dict[str, Any]:
    u = verify_jwt(request)
    if raise_ and not qc.CAPA_RAISE & set(u.get("roles") or []):
        raise HTTPException(403, "Corrective actions are raised by quality assurance, management and operations")
    return u


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


@router.get("")
async def list_capas(request: Request, status: Optional[str] = "open", mine: bool = False, search: str = "",
                     source_type: Optional[str] = None, source_id: Optional[str] = None):
    return await _call(qc.capas, _user(request), status, mine, search, source_type, source_id)


@router.get("/source")
async def source(request: Request, source_type: str, source_id: str, item: Optional[str] = None):
    _user(request, True)
    return await _call(qc.source, source_type, source_id, item)


@router.get("/owners")
async def owners(request: Request, q: str = ""):
    _user(request, True)
    return await _call(qc.owners, q)


@router.post("")
async def create(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qc.create, _user(request, True), body)


@router.get("/{cid}")
async def get(request: Request, cid: int):
    return await _call(qc.get, _user(request), cid)


@router.patch("/{cid}")
async def update(request: Request, cid: int, body: Dict[str, Any] = Body(...)):
    return await _call(qc.update, _user(request), cid, body)
