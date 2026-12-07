"""Monitoring (8.3; services/qa_monitoring.py).

  GET  /quality/monitoring                       ?from&to - incidents, maintenance, complaints, staff compliance,
                                                 infection prevention and department scorecards over the period
  GET  /quality/monitoring/department            ?department&from&to - what sits behind one scorecard
  GET  /quality/monitoring/observations          ?from&to&department&category&issues
  POST /quality/monitoring/observations          record a staff compliance observation
  GET  /quality/monitoring/staff                 ?q= - find a member of staff for an observation
"""
import datetime as dt
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import qa_monitoring as mon
from src.services.qa_dashboard import COMPLAINT_ROLES, QAError

router = APIRouter(prefix="/quality/monitoring", tags=["Quality & Safety"])


def _user(request: Request, roles: set, what: str) -> Dict[str, Any]:
    u = verify_jwt(request)
    if not roles & set(u.get("roles") or []):
        raise HTTPException(403, f"{what} is for quality assurance and management")
    return u


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


def _d(v: Optional[str], name: str) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return dt.date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, f"{name} must be YYYY-MM-DD")


@router.get("")
async def overview(request: Request, date_from: Optional[str] = Query(None, alias="from"), date_to: Optional[str] = Query(None, alias="to")):
    _user(request, mon.VIEW_ROLES, "Monitoring")
    return await _call(mon.overview, _d(date_from, "from"), _d(date_to, "to"))


@router.get("/department")
async def department(request: Request, department: str = Query(..., max_length=120), date_from: Optional[str] = Query(None, alias="from"),
                     date_to: Optional[str] = Query(None, alias="to")):
    u = _user(request, mon.VIEW_ROLES, "Monitoring")
    return await _call(mon.department_detail, department, _d(date_from, "from"), _d(date_to, "to"),
                       bool(COMPLAINT_ROLES & set(u.get("roles") or [])))


@router.get("/observations")
async def observations(request: Request, date_from: Optional[str] = Query(None, alias="from"), date_to: Optional[str] = Query(None, alias="to"),
                       department: Optional[str] = None, category: Optional[str] = None, issues: bool = False):
    _user(request, mon.OBS_ROLES, "Staff compliance")
    return await _call(mon.observations, _d(date_from, "from"), _d(date_to, "to"), department, category, issues)


@router.post("/observations", status_code=201)
async def add_observation(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(mon.add_observation, _user(request, mon.OBS_ROLES, "Staff compliance"), body)


@router.get("/staff")
async def staff(request: Request, q: str = ""):
    _user(request, mon.OBS_ROLES, "Staff compliance")
    return {"staff": await _call(mon.staff_search, q)}
