"""QA dashboard and complaints register (8.1; services/qa_dashboard.py).

  GET   /quality/qa/dashboard              the four tiles, what needs attention, departments, weekly trend, activity
  GET   /quality/qa/issues                 the rows behind a tile or a department
  GET   /quality/qa/complaints             the register (QA, management, admin - complaints are confidential)
  GET   /quality/qa/complaints/{id}        one complaint with its trail
  POST  /quality/qa/complaints             log a complaint (any member of staff)
  PATCH /quality/qa/complaints/{id}        assign, investigate, resolve, close, reopen, note, edit
  GET   /quality/qa/departments            the department list for the forms
"""
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import qa_dashboard as qa

router = APIRouter(prefix="/quality/qa", tags=["Quality & Safety"])


def _need(request: Request, roles: set, what: str) -> Dict[str, Any]:
    u = verify_jwt(request)
    if not roles & set(u.get("roles") or []):
        raise HTTPException(403, f"{what} is for quality assurance, management and admin")
    return u


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except qa.QAError as e:
        raise HTTPException(400, str(e))


@router.get("/dashboard")
async def dashboard(request: Request, response: Response, days: int = 30):
    u = _need(request, qa.DASHBOARD_ROLES, "The QA dashboard")
    response.headers["Cache-Control"] = "no-store"
    d = await _call(qa.overview, days)
    if not qa.COMPLAINT_ROLES & set(u.get("roles") or []):
        for r in d["attention"]:
            if r["kind"] == "complaint":
                r["title"] = "Complaint (details restricted to QA)"
        for a in d["activity"]:
            if a["kind"] == "complaint":
                a["detail"] = None
    return d


@router.get("/issues")
async def issues(request: Request, tile: str, days: int = 30, kind: Optional[str] = None, department: Optional[str] = None):
    u = _need(request, qa.DASHBOARD_ROLES, "The QA dashboard")
    d = await _call(qa.issues, tile, days, kind, department)
    if not qa.COMPLAINT_ROLES & set(u.get("roles") or []):
        # complaints are confidential: others see that there is one, not what it says
        for r in d["rows"]:
            if r["kind"] == "complaint":
                r["title"] = "Complaint (details restricted to QA)"
    return d


@router.get("/complaints")
async def complaints(request: Request, status: Optional[str] = None, search: str = ""):
    _need(request, qa.COMPLAINT_ROLES, "The complaints register")
    return await _call(qa.complaints, status, search)


@router.get("/complaints/{cid}")
async def complaint(cid: int, request: Request):
    _need(request, qa.COMPLAINT_ROLES, "The complaints register")
    return await _call(qa.complaint, cid)


@router.post("/complaints", status_code=201)
async def log_complaint(request: Request, body: Dict[str, Any] = Body(...)):
    u = verify_jwt(request)
    if body.get("feedback_response_id") and not qa.COMPLAINT_ROLES & set(u.get("roles") or []):
        raise HTTPException(403, "Raising feedback as a complaint is for quality assurance")
    return await _call(qa.create_complaint, u, body)


@router.patch("/complaints/{cid}")
async def update_complaint(cid: int, request: Request, body: Dict[str, Any] = Body(...)):
    u = _need(request, qa.COMPLAINT_ROLES, "The complaints register")
    return await _call(qa.update_complaint, u, cid, body)


@router.get("/departments")
async def departments(request: Request):
    verify_jwt(request)
    return {"departments": await _call(qa.departments), "options": {"channels": qa.CHANNELS, "categories": qa.CATEGORIES,
                                                                    "severities": qa.SEVERITIES}}
