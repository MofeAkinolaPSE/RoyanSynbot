"""Daily inspections (8.2; services/qa_inspections.py).

Inspecting and fixing findings: QA, admin, ops, management and nurses (ward sisters do the daily ward round).
Checklists, rounds, and checking a fix: QA and admin.

  GET    /quality/inspections/today                    rounds due, done today, drafts, findings counts
  GET    /quality/inspections/checklists               (?all=true for stopped ones)
  POST   /quality/inspections/checklists               new checklist
  PUT    /quality/inspections/checklists/{id}          edit items, name, area type, stop or restart
  GET    /quality/inspections/rounds                   (?all=true)
  POST   /quality/inspections/rounds                   which checklist, where, how often
  PATCH  /quality/inspections/rounds/{id}
  GET    /quality/inspections/areas                    suggestions for "where"
  GET    /quality/inspections                          history (?from&to&area&checklist_id)
  POST   /quality/inspections                          start (or resume) an inspection
  GET    /quality/inspections/{id}
  PUT    /quality/inspections/{id}                     save answers (draft)
  POST   /quality/inspections/{id}/submit
  DELETE /quality/inspections/{id}                     discard a draft
  POST   /quality/inspections/{id}/photos              multipart: file, item_id, stage (before | after | general), finding_id
  GET    /quality/inspections/photos/{pid}
  DELETE /quality/inspections/photos/{pid}
  GET    /quality/inspections/findings                 (?status=open|fixed|verified|all&area&search)
  GET    /quality/inspections/findings/{id}
  PATCH  /quality/inspections/findings/{id}            assign, fix, verify, reopen, note
"""
import datetime as dt
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from src.middleware import verify_jwt
from src.services import qa_inspections as qi
from src.services.qa_dashboard import QAError

router = APIRouter(prefix="/quality/inspections", tags=["Quality & Safety"])


def _user(request: Request, manage: bool = False) -> Dict[str, Any]:
    u = verify_jwt(request)
    roles = set(u.get("roles") or [])
    if manage and not qi.MANAGE_ROLES & roles:
        raise HTTPException(403, "Checklists and rounds are set up by quality assurance")
    if not qi.INSPECT_ROLES & roles:
        raise HTTPException(403, "Inspections are for quality assurance, ward and department leads")
    return u


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


def _date(v: Optional[str], name: str) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return dt.date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, f"{name} must be YYYY-MM-DD")


@router.get("/today")
async def today(request: Request):
    return await _call(qi.today_view, _user(request))


@router.get("/checklists")
async def checklists(request: Request, all: bool = False):
    _user(request)
    return await _call(qi.checklists, all)


@router.post("/checklists", status_code=201)
async def new_checklist(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.save_checklist, _user(request, True), None, body)


@router.put("/checklists/{cid}")
async def edit_checklist(cid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.save_checklist, _user(request, True), cid, body)


@router.get("/rounds")
async def rounds(request: Request, all: bool = False):
    _user(request)
    return {"rounds": await _call(qi.rounds, all)}


@router.post("/rounds", status_code=201)
async def new_round(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.add_round, _user(request, True), body)


@router.patch("/rounds/{rid}")
async def edit_round(rid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.update_round, _user(request, True), rid, body)


@router.get("/areas")
async def areas(request: Request):
    _user(request)
    return await _call(qi.areas)


@router.get("/findings")
async def findings(request: Request, status: Optional[str] = "open", area: Optional[str] = None, search: str = ""):
    _user(request)
    return await _call(qi.findings, None if status == "all" else status, area, search)


@router.get("/findings/{fid}")
async def finding(fid: int, request: Request):
    _user(request)
    return await _call(qi.finding, fid)


@router.patch("/findings/{fid}")
async def update_finding(fid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.update_finding, _user(request), fid, body)


@router.get("/photos/{pid}")
async def get_photo(pid: int, request: Request):
    _user(request)
    p = await _call(qi.photo, pid)
    return Response(content=bytes(p["content"]), media_type=p["content_type"], headers={"Cache-Control": "private, max-age=86400"})


@router.delete("/photos/{pid}")
async def delete_photo(pid: int, request: Request):
    return await _call(qi.delete_photo, _user(request), pid)


@router.get("")
async def history(request: Request, date_from: Optional[str] = None, date_to: Optional[str] = None, area: Optional[str] = None,
                  checklist_id: Optional[int] = None):
    _user(request)
    return await _call(qi.inspections, _date(date_from, "from"), _date(date_to, "to"), area, checklist_id)


@router.post("", status_code=201)
async def start(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.start, _user(request), body)


@router.get("/{iid}")
async def get(iid: int, request: Request):
    return await _call(qi.get, iid, _user(request))


@router.put("/{iid}")
async def save(iid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qi.save, _user(request), iid, body)


@router.post("/{iid}/submit")
async def submit(iid: int, request: Request, body: Dict[str, Any] = Body(default={})):
    return await _call(qi.submit, _user(request), iid, body or {})


@router.delete("/{iid}")
async def discard(iid: int, request: Request):
    return await _call(qi.delete_draft, _user(request), iid)


@router.post("/{iid}/photos", status_code=201)
async def upload_photo(iid: int, request: Request, file: UploadFile = File(...), item_id: Optional[str] = Form(None),
                       stage: str = Form("before"), finding_id: Optional[int] = Form(None)):
    u = _user(request)
    data = await file.read(qi.MAX_PHOTO + 1)
    return await _call(qi.add_photo, u, iid, item_id or None, stage, finding_id, file.content_type or "", data)
