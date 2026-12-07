"""Requests to finance (8.7; services/finance_requests.py).

Anyone signed in raises and follows their own requests; finance, management and admin decide; auditor, ops and QA see
every request.

  GET    /finance/requests/meta
  GET    /finance/requests                          register (?scope=mine|all&status=open|decide|all|<status>&department&search)
  GET    /finance/requests/source                   prefill (?source_type=maintenance|capa|finding|audit&source_id)
  GET    /finance/requests/for                      requests raised from a record (?source_type&source_id)
  POST   /finance/requests                          multipart: data (JSON, with files: [{kind, supplier, amount}] per file), files[]
  GET    /finance/requests/{id}
  PATCH  /finance/requests/{id}                     edit (requester, before the decision)
  POST   /finance/requests/{id}/act                 {action: message|ask|reply|approve|reject|order|deliver|cancel, note, ...}
  POST   /finance/requests/{id}/files               multipart: data {kind, supplier, amount}, file
  GET    /finance/requests/{id}/files/{fid}
  DELETE /finance/requests/{id}/files/{fid}
"""
import json
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Body, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from src.middleware import verify_jwt
from src.services import finance_requests as fr
from src.services.qa_dashboard import QAError

router = APIRouter(prefix="/finance/requests", tags=["Finance"])


async def _call(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except QAError as e:
        raise HTTPException(400, str(e))


def _json(data: str) -> Dict[str, Any]:
    try:
        body = json.loads(data or "{}")
    except ValueError:
        raise HTTPException(400, "Bad form")
    if not isinstance(body, dict):
        raise HTTPException(400, "Bad form")
    return body


async def _read(f: UploadFile) -> Dict[str, Any]:
    return {"data": await f.read(fr.MAX_FILE + 1), "name": f.filename or "file", "mime": f.content_type or ""}


@router.get("/meta")
async def meta(request: Request):
    verify_jwt(request)
    return fr.meta()


@router.get("")
async def listing(request: Request, scope: str = "", status: str = "open", department: str = "", search: str = ""):
    return await _call(fr.listing, verify_jwt(request), scope, status, department, search)


@router.get("/source")
async def source(request: Request, source_type: str, source_id: str):
    return await _call(fr.source, verify_jwt(request), source_type, source_id)


@router.get("/for")
async def for_source(request: Request, source_type: str, source_id: str):
    return await _call(fr.for_source, verify_jwt(request), source_type, source_id)


@router.post("", status_code=201)
async def create(request: Request, data: str = Form(...), files: Optional[List[UploadFile]] = File(None)):
    u = verify_jwt(request)
    body = _json(data)
    ups = [await _read(f) for f in (files or []) if f is not None and f.filename]
    return await _call(fr.create, u, body, ups)


@router.get("/{rid}")
async def get(rid: int, request: Request):
    return await _call(fr.get, verify_jwt(request), rid)


@router.patch("/{rid}")
async def update(rid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(fr.update, verify_jwt(request), rid, body)


@router.post("/{rid}/act")
async def act(rid: int, request: Request, body: Dict[str, Any] = Body(...)):
    return await _call(fr.act, verify_jwt(request), rid, body)


@router.post("/{rid}/files")
async def add_file(rid: int, request: Request, data: str = Form("{}"), file: UploadFile = File(...)):
    u = verify_jwt(request)
    return await _call(fr.add_file, u, rid, _json(data), await _read(file))


@router.get("/{rid}/files/{fid}")
async def get_file(rid: int, fid: int, request: Request):
    f = await _call(fr.file, verify_jwt(request), rid, fid)
    return Response(f["data"], media_type=f["mime"],
                    headers={"Content-Disposition": f"inline; filename*=UTF-8''{quote(f['name'])}", "Cache-Control": "private, no-store"})


@router.delete("/{rid}/files/{fid}")
async def delete_file(rid: int, fid: int, request: Request):
    return await _call(fr.delete_file, verify_jwt(request), rid, fid)
