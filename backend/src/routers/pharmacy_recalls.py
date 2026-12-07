"""Pharmacy recalls (services/pharmacy_recalls.py): open from a batch or an invoice's drug line, trace to patients and
their invoices, work the lines, credit returns on the invoice, return stock to the supplier, close or void."""
from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import pharmacy_recalls as svc

router = APIRouter(prefix="/quality/recalls", tags=["Pharmacy recalls"])

READ = {"admin", "ops", "pharmacist", "management", "quality_assurance", "finance", "auditor"}
WORK = {"admin", "ops", "pharmacist", "management", "quality_assurance", "finance"}
# Who sees "recalls on this invoice" on a bill: everyone who opens bills, plus the above.
INVOICE = READ | {"cashier", "receptionist", "doctor", "nurse"}


def _need(user: Dict[str, Any], roles: set) -> str:
    if not roles & set(user.get("roles") or []):
        raise HTTPException(403, "Your role cannot do this on recalls")
    return user.get("sub")


async def _run(fn, *args):
    try:
        return await run_in_threadpool(fn, *args)
    except svc.RecallError as e:
        raise HTTPException(e.status, str(e))


@router.get("")
async def list_recalls(status: Optional[str] = None, user=Depends(verify_jwt)):
    _need(user, READ)
    return {"recalls": await _run(svc.list_recalls, status)}


@router.get("/search/batches")
async def search_batches(q: str = Query("", max_length=80), user=Depends(verify_jwt)):
    _need(user, READ)
    return {"batches": await _run(svc.search_batches, q)}


@router.get("/search/invoices")
async def search_invoices(q: str = Query("", max_length=80), user=Depends(verify_jwt)):
    _need(user, READ)
    return {"invoices": await _run(svc.search_invoices, q)}


@router.get("/invoice/{kind}/{inv_id}")
async def invoice(kind: str, inv_id: str, user=Depends(verify_jwt)):
    _need(user, INVOICE)
    return await _run(svc.invoice, kind, inv_id)


@router.get("/for-invoice/{kind}/{inv_id}")
async def for_invoice(kind: str, inv_id: str, user=Depends(verify_jwt)):
    _need(user, INVOICE)
    return {"recalls": await _run(svc.recalls_for_invoice, kind, inv_id)}


@router.post("", status_code=201)
async def open_recall(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return await _run(svc.open_recall, payload, _need(user, WORK))


@router.get("/{recall_id}")
async def get_recall(recall_id: int, user=Depends(verify_jwt)):
    _need(user, READ)
    return await _run(svc.get_recall, recall_id)


@router.post("/{recall_id}/retrace")
async def retrace(recall_id: int, payload: Dict[str, Any] = Body(default={}), user=Depends(verify_jwt)):
    return await _run(svc.retrace, recall_id, payload or {}, _need(user, WORK))


@router.post("/{recall_id}/lines", status_code=201)
async def add_line(recall_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return await _run(svc.add_line, recall_id, payload, _need(user, WORK))


@router.patch("/lines/{line_id}")
async def update_line(line_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return await _run(svc.update_line, line_id, payload, _need(user, WORK))


@router.post("/lines/{line_id}/return")
async def record_return(line_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return await _run(svc.record_return, line_id, payload, _need(user, WORK))


@router.post("/{recall_id}/supplier-return")
async def supplier_return(recall_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return await _run(svc.supplier_return, recall_id, payload, _need(user, WORK))


@router.post("/{recall_id}/close")
async def close_recall(recall_id: int, payload: Dict[str, Any] = Body(default={}), user=Depends(verify_jwt)):
    return await _run(svc.close_recall, recall_id, payload or {}, _need(user, WORK))


@router.post("/{recall_id}/void")
async def void_recall(recall_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return await _run(svc.void_recall, recall_id, payload, _need(user, WORK))
