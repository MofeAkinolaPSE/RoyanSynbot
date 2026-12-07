"""Training records (8.5; services/qa_training.py).

Viewing: QA, admin, management, HR, ops. Recording: QA, admin, management, HR. Anyone signed in sees their own (/mine).

  GET    /quality/training/overview
  GET    /quality/training/topics                  (?all=true)
  POST   /quality/training/topics
  PUT    /quality/training/topics/{id}
  GET    /quality/training/roles                   staff roles, for "required for"
  GET    /quality/training/sessions                (?status=upcoming|planned|held|cancelled|all&year&topic_id&search)
  POST   /quality/training/sessions
  GET    /quality/training/sessions/{id}           with attendance
  PATCH  /quality/training/sessions/{id}           {action: edit | held | cancel}
  POST   /quality/training/sessions/{id}/people    {people: [...], remove: [...]}
  POST   /quality/training/records                 multipart: training done elsewhere, optional certificate
  DELETE /quality/training/records/{id}
  GET    /quality/training/records/{id}/certificate
  GET    /quality/training/compliance              (?department&role&search)
  GET    /quality/training/person                  (?staff_id or ?name)
  GET    /quality/training/staff                   (?q) search the staff register
  GET    /quality/training/mine                    the signed-in person's required training and record
"""
import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from src.fin.db import q1, tx
from src.middleware import verify_jwt
from src.services import qa_training as qt
from src.services.qa_dashboard import QAError

router = APIRouter(prefix="/quality/training", tags=["Quality & Safety"])


def _user(request: Request, manage: bool = False) -> Dict[str, Any]:
    u = verify_jwt(request)
    if not (qt.MANAGE_ROLES if manage else qt.VIEW_ROLES) & set(u.get("roles") or []):
        raise HTTPException(403, "Training records are kept by quality assurance and HR")
    return u


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


@router.get("/overview")
async def overview(request: Request):
    _user(request)
    return await _call(qt.overview)


@router.get("/topics")
async def topics(request: Request, all: bool = False):
    _user(request)
    return await _call(qt.topics, all)


@router.post("/topics", status_code=201)
async def add_topic(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qt.save_topic, _user(request, True), None, body)


@router.put("/topics/{tid}")
async def edit_topic(tid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qt.save_topic, _user(request, True), tid, body)


@router.get("/roles")
async def roles(request: Request):
    _user(request)
    return await _call(qt.staff_roles)


@router.get("/sessions")
async def sessions(request: Request, status: str = "all", year: Optional[int] = None, topic_id: Optional[int] = None, search: str = ""):
    _user(request)
    return await _call(qt.sessions, status, year, topic_id, search)


@router.post("/sessions", status_code=201)
async def add_session(request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qt.create_session, _user(request, True), body)


@router.get("/sessions/{sid}")
async def session(sid: int, request: Request):
    _user(request)
    return await _call(qt.session, sid)


@router.patch("/sessions/{sid}")
async def update_session(sid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qt.update_session, _user(request, True), sid, body)


@router.post("/sessions/{sid}/people")
async def people(sid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qt.set_attendance, _user(request, True), sid, body)


@router.post("/records", status_code=201)
async def add_record(request: Request, data: str = Form(...), file: Optional[UploadFile] = File(None)):
    u = _user(request, True)
    try:
        body = json.loads(data)
    except ValueError:
        raise HTTPException(400, "Bad form")
    cert = None
    if file is not None and file.filename:
        cert = {"data": await file.read(qt.MAX_CERT + 1), "name": file.filename, "mime": file.content_type or ""}
    return await _call(qt.add_record, u, body, cert)


@router.delete("/records/{rid}")
async def delete_record(rid: int, request: Request):
    await _call(qt.delete_record, _user(request, True), rid)
    return {"ok": True}


@router.get("/records/{rid}/certificate")
async def certificate(rid: int, request: Request):
    u = verify_jwt(request)
    if not qt.VIEW_ROLES & set(u.get("roles") or []):
        with tx() as c:   # staff may open their own certificates
            own = q1(c, """SELECT 1 AS x FROM royan_qa_training_records r JOIN royan_staff s ON s.id=r.staff_id
                           WHERE r.id=%s AND s.user_id::text=%s""", (rid, str(u.get("sub") or "")))
        if not own:
            raise HTTPException(403, "Not your record")
    f = await _call(qt.certificate, rid)
    if not f:
        raise HTTPException(404, "No certificate")
    return Response(content=bytes(f["data"]), media_type=f["mime"] or "application/octet-stream",
                    headers={"Content-Disposition": f'inline; filename="{(f["name"] or "certificate").replace(chr(34), "")}"'})


@router.get("/compliance")
async def compliance(request: Request, department: str = "", role: str = "", search: str = ""):
    _user(request)
    return await _call(qt.compliance, department, role, search)


@router.get("/person")
async def person(request: Request, staff_id: Optional[str] = None, name: Optional[str] = None):
    _user(request)
    if not staff_id and not name:
        raise HTTPException(400, "staff_id or name")
    return await _call(qt.person, staff_id, name)


@router.get("/staff")
async def staff(request: Request, q: str = ""):
    _user(request)
    return await _call(qt.staff_search, q)


@router.get("/mine")
async def mine(request: Request):
    u = verify_jwt(request)
    with tx() as c:
        s = q1(c, "SELECT id::text AS id FROM royan_staff WHERE user_id::text=%s AND is_active LIMIT 1", (str(u.get("sub") or ""),))
    if not s:
        return {"linked": False, "due": [], "records": []}
    due = await _call(qt.my_due, u)
    p = await _call(qt.person, s["id"])
    return {"linked": True, "due": due, "records": p["records"], "name": p["full_name"]}
