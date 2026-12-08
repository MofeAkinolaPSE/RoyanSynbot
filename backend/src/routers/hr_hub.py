"""HR API (services/hr_hub.py): live workforce overview, the staff directory built from
User Access, timesheet review and the monthly payroll run that feeds Roy Books.
HR and admin act; management can read and approve payroll; finance can pay it.

Shares the /hr prefix with routers/hr_shifts.py (shifts, leave, payroll records);
no path here overlaps one of those."""
from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from src.middleware import verify_jwt
from src.services import hr_hub as hr
from src.services.staff_workspace import WorkspaceError

log = logging.getLogger(__name__)
router = APIRouter(prefix="/hr", tags=["hr"])

READ = {"admin", "hr", "management"}
WRITE = {"admin", "hr"}


def _need(allowed: set):
    def dep(request: Request) -> Dict[str, Any]:
        u = verify_jwt(request)
        if not {str(r).lower() for r in (u.get("roles") or [])} & allowed:
            raise HTTPException(403, "HR role required")
        return u
    return dep


def _call(fn, *a, **k):
    try:
        return fn(*a, **k)
    except HTTPException:
        raise
    except WorkspaceError as e:
        raise HTTPException(409, str(e))
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception:
        log.exception("hr endpoint failed")
        raise HTTPException(500, "Internal server error")


@router.get("/overview")
def overview(week: Optional[str] = Query(None), _u=Depends(_need(READ))):
    return _call(hr.overview, week)


@router.get("/people")
def directory(_u=Depends(_need(READ))):
    return _call(hr.directory)


@router.post("/people")
def add_person(data: Dict[str, Any] = Body(...), u=Depends(_need(WRITE))):
    return _call(hr.create_person, u, data)


@router.post("/link-login")
def link_login(data: Dict[str, Any] = Body(...), u=Depends(_need(WRITE))):
    """Join an HR record without a login to the login that is the same person (directory 'possible duplicates')."""
    return _call(hr.link_login, u, str(data.get("staff_key") or ""), str(data.get("user_id") or ""))


@router.get("/people/{key:path}")
def person(key: str, _u=Depends(_need(READ))):
    return _call(hr.person, key)


@router.patch("/people/{key:path}")
def update_person(key: str, data: Dict[str, Any] = Body(...), u=Depends(_need(WRITE))):
    return _call(hr.update_person, u, key, data)


@router.get("/timesheets")
def timesheets(week: Optional[str] = Query(None), person: Optional[str] = Query(None), status: Optional[str] = Query(None),
               _u=Depends(_need(READ))):
    return _call(hr.timesheets, week, person, status)


@router.get("/timesheets.csv")
def timesheets_csv(week: Optional[str] = Query(None), _u=Depends(_need(READ))):
    body = _call(hr.timesheets_csv, week)
    return Response(body, media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="timesheets-{week or "this-week"}.csv"'})


@router.post("/timesheets")
def add_entry(data: Dict[str, Any] = Body(...), u=Depends(_need(WRITE))):
    return _call(hr.add_entry, u, data)


@router.post("/timesheets/approve-week")
def approve_week(data: Dict[str, Any] = Body(default={}), u=Depends(_need(WRITE))):
    return _call(hr.approve_week, u, (data or {}).get("person"), (data or {}).get("week"))


@router.post("/timesheets/{entry_id}/{action}")
def review(entry_id: str, action: str, data: Dict[str, Any] = Body(default={}), u=Depends(_need(WRITE))):
    return _call(hr.review, u, entry_id, action, data or {})


# Payroll run ---------------------------------------------------------------------

PAYROLL_READ = READ | {"finance"}


@router.get("/payroll-run")
def payroll_run(period: Optional[str] = Query(None, description="YYYY-MM; last month when omitted"),
                _u=Depends(_need(PAYROLL_READ))):
    return _call(hr.payroll_run, period)


@router.post("/payroll-run/prepare")
def prepare_payroll(data: Dict[str, Any] = Body(default={}), u=Depends(_need(WRITE))):
    return _call(hr.prepare_payroll, u, (data or {}).get("period"))


@router.post("/payroll-run/{action}")
def payroll_bulk(action: str, data: Dict[str, Any] = Body(default={}), u=Depends(_need(PAYROLL_READ))):
    """approve or pay every record of a month in the right state (role checked per record)."""
    return _call(hr.payroll_bulk, u, (data or {}).get("period"), action, data or {})


@router.patch("/payroll-records/{rec_id}")
def update_payroll(rec_id: str, data: Dict[str, Any] = Body(...), u=Depends(_need(WRITE))):
    return _call(hr.update_payroll, u, rec_id, data)


@router.post("/payroll-records/{rec_id}/{action}")
def payroll_action(rec_id: str, action: str, data: Dict[str, Any] = Body(default={}), u=Depends(_need(PAYROLL_READ))):
    return _call(hr.payroll_action, u, rec_id, action, data or {})


# For the executive dashboard --------------------------------------------------------

@router.get("/people-summary")
def people_summary(_u=Depends(_need(READ))):
    return _call(hr.people_summary)
