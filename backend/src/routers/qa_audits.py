"""Internal quality audits (8.5; services/qa_audits.py).

Planning and conducting: QA, admin, management, ops (and the named auditor). Templates, reopening, removing: QA, admin, management.

  GET    /quality/audits                 register (?status=open|overdue|scheduled|in_progress|completed|all&year&search&department)
  GET    /quality/audits/templates       (?all=true)
  POST   /quality/audits/templates
  PUT    /quality/audits/templates/{id}
  POST   /quality/audits                 plan an audit (template_id or criteria)
  GET    /quality/audits/{id}
  PUT    /quality/audits/{id}            save grades, evidence, criteria (before it starts), scope, summary
  POST   /quality/audits/{id}/complete   {summary, recommendations}
  POST   /quality/audits/{id}/reopen     {note}
  DELETE /quality/audits/{id}            a planned audit not started
"""
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import qa_audits as qa
from src.services.qa_dashboard import QAError

router = APIRouter(prefix="/quality/audits", tags=["Quality & Safety"])


def _user(request: Request) -> Dict[str, Any]:
    u = verify_jwt(request)
    if not qa.AUDIT_ROLES & set(u.get("roles") or []):
        raise HTTPException(403, "Audits are for quality assurance, management and operations")
    return u


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


@router.get("")
async def register(request: Request, status: str = "open", year: Optional[int] = None, search: str = "", department: str = ""):
    _user(request)
    return await _call(qa.audits, status, year, search, department)


@router.get("/templates")
async def templates(request: Request, all: bool = False):
    _user(request)
    return await _call(qa.templates, all)


@router.post("/templates", status_code=201)
async def add_template(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qa.save_template, _user(request), None, body)


@router.put("/templates/{tid}")
async def edit_template(tid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qa.save_template, _user(request), tid, body)


@router.post("", status_code=201)
async def plan(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qa.plan, _user(request), body)


@router.get("/{aid}")
async def get(aid: str, request: Request):
    return await _call(qa.get, _user(request), aid)


@router.put("/{aid}")
async def save(aid: str, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qa.save, _user(request), aid, body)


@router.post("/{aid}/complete")
async def complete(aid: str, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qa.complete, _user(request), aid, body)


@router.post("/{aid}/reopen")
async def reopen(aid: str, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qa.reopen, _user(request), aid, body.get("note") or "")


@router.delete("/{aid}")
async def delete(aid: str, request: Request):
    await _call(qa.delete, _user(request), aid)
    return {"ok": True}
