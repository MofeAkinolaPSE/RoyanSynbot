"""Policies and SOPs library (8.5; services/qa_policies.py).

Reading published documents: everyone signed in. Keeping them: QA, admin, management.

  GET    /quality/policies                     library (?status=active|draft|retired|all&kind&category&department&search&review=due|unread)
  POST   /quality/policies                     multipart: data (JSON), file (optional)
  GET    /quality/policies/{id}
  PATCH  /quality/policies/{id}                edit details
  POST   /quality/policies/{id}/versions       multipart: data {version, change_note, body?}, file
  POST   /quality/policies/{id}/publish        {effective_from?}
  POST   /quality/policies/{id}/reviewed       {note?} reviewed, no change: the next review date moves on
  POST   /quality/policies/{id}/retire         {note}
  POST   /quality/policies/{id}/read           "I have read this" (current version)
  GET    /quality/policies/{id}/file           current file (?version_id for an earlier one; QA only)
"""
import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from src.middleware import verify_jwt
from src.services import qa_policies as qp
from src.services.qa_dashboard import QAError

router = APIRouter(prefix="/quality/policies", tags=["Quality & Safety"])


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


async def _form(data: str, file: Optional[UploadFile]):
    try:
        body = json.loads(data)
    except ValueError:
        raise HTTPException(400, "Bad form")
    up = None
    if file is not None and file.filename:
        up = {"data": await file.read(qp.MAX_FILE + 1), "name": file.filename, "mime": file.content_type or ""}
    return body, up


@router.get("")
async def library(request: Request, status: str = "active", kind: str = "", category: str = "", department: str = "",
                  search: str = "", review: str = ""):
    return await _call(qp.library, verify_jwt(request), status, kind, category, department, search, review)


@router.post("", status_code=201)
async def create(request: Request, data: str = Form(...), file: Optional[UploadFile] = File(None)):
    u = verify_jwt(request)
    body, up = await _form(data, file)
    return await _call(qp.create, u, body, up)


@router.get("/{pid}")
async def get(pid: int, request: Request):
    return await _call(qp.get, verify_jwt(request), pid)


@router.patch("/{pid}")
async def update(pid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qp.update, verify_jwt(request), pid, body)


@router.post("/{pid}/versions")
async def new_version(pid: int, request: Request, data: str = Form(...), file: Optional[UploadFile] = File(None)):
    u = verify_jwt(request)
    body, up = await _form(data, file)
    return await _call(qp.new_version, u, pid, body, up)


@router.post("/{pid}/publish")
async def publish(pid: int, request: Request, body: Dict[str, Any] = Body(default={})):
    return await _call(qp.publish, verify_jwt(request), pid, body)


@router.post("/{pid}/reviewed")
async def reviewed(pid: int, request: Request, body: Dict[str, Any] = Body(default={})):
    return await _call(qp.reviewed, verify_jwt(request), pid, body)


@router.post("/{pid}/retire")
async def retire(pid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(qp.retire, verify_jwt(request), pid, body)


@router.post("/{pid}/read")
async def read(pid: int, request: Request):
    return await _call(qp.acknowledge, verify_jwt(request), pid)


@router.get("/{pid}/file")
async def file(pid: int, request: Request, version_id: Optional[int] = None, download: bool = False):
    f = await _call(qp.file, verify_jwt(request), pid, version_id)
    if not f:
        raise HTTPException(404, "No file")
    name = (f["name"] or "document").replace('"', "")
    return Response(content=bytes(f["data"]), media_type=f["mime"] or "application/octet-stream",
                    headers={"Content-Disposition": f'{"attachment" if download else "inline"}; filename="{name}"',
                             "Cache-Control": "private, no-store"})
