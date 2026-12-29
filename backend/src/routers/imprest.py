"""The imprest (petty-cash float) API, under /fin/imprest so the edge allows the old workbook's upload (client, 29 Dec 2026).

Not behind Roy Books' own roles: the custodian (the admin officer) and the approver (the MD) are chosen people, who may
have no other access to the books. Each call checks who may do what (src/fin/imprest.py: rights).

  GET  /fin/imprest                     the state: balance, books balance, spent since the top-up, what is waiting, my rights
  GET  /fin/imprest/options             for Setup: accounts, expense accounts, staff
  POST /fin/imprest/setup               create or change it
  POST /fin/imprest/opening             the cash in the box on day one
  GET  /fin/imprest/types  POST/PATCH   the spend types (the drop-down) and their accounts
  POST /fin/imprest/spend               a spend: posts at once in Roy Books
  POST /fin/imprest/entries/{id}/void   void a spend (the books reverse it)
  GET  /fin/imprest/book?month=         the month's cash book, as the old chart
  POST /fin/imprest/retire              retire the spends since the top-up, for approval
  GET  /fin/imprest/retirements[/{id}]  the retirements, one with its lines and summary
  POST /fin/imprest/retirements/{id}/approve|reject
  GET  /fin/imprest/refunds  POST /fin/imprest/refunds/{id}/pay   patient refunds paid from the imprest
  POST /fin/imprest/history/upload      the old workbook;  GET history/months, history?month=, report?year=
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, UploadFile

from src.fin import imprest as imp
from src.fin.db import plain, tx
from src.middleware import verify_jwt

router = APIRouter(prefix="/fin/imprest", tags=["Imprest (petty cash)"])


def _do(fn) -> Any:
    with tx() as conn:
        return plain(fn(conn))


@router.get("")
def imprest_state(user=Depends(verify_jwt)):
    return _do(lambda c: imp.state(c, user))


@router.get("/mine")
def imprest_mine(user=Depends(verify_jwt)):
    """Whether this person keeps or approves the imprest: their menu and My Workspace show it whatever their role."""
    return _do(lambda c: imp.mine(c, user))


@router.get("/options")
def imprest_options(entity: Optional[str] = None, user=Depends(verify_jwt)):
    def run(c):
        if not imp.rights(imp.current(c), user)["setup"]:
            raise HTTPException(status_code=403, detail="Finance, admin or management sets up the imprest")
        return imp.options(c, entity)
    return _do(run)


@router.post("/setup")
def imprest_setup(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return _do(lambda c: imp.setup(c, payload, user))


@router.post("/opening")
def imprest_opening(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return _do(lambda c: imp.add_opening(c, payload, user))


@router.get("/types")
def imprest_types(user=Depends(verify_jwt)):
    def run(c):
        i = imp._imp(c)
        if not imp.rights(i, user)["view"]:
            raise HTTPException(status_code=403, detail="No access to the imprest")
        return imp.types(c, i)
    return _do(run)


@router.post("/types")
def imprest_add_type(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return _do(lambda c: imp.save_type(c, payload, user))


@router.patch("/types/{type_id}")
def imprest_change_type(type_id: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return _do(lambda c: imp.save_type(c, payload, user, type_id))


@router.get("/guess")
def imprest_guess(text: str = Query("", max_length=300), user=Depends(verify_jwt)):
    def run(c):
        i = imp._imp(c)
        return {"type_id": imp.guess_type(imp.types(c, i), text)}
    return _do(run)


@router.post("/spend")
def imprest_spend(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return _do(lambda c: imp.spend(c, payload, user))


@router.post("/entries/{entry_id}/void")
def imprest_void(entry_id: str, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    return _do(lambda c: imp.void(c, entry_id, payload.get("reason") or "", user))


@router.get("/book")
def imprest_book(month: Optional[str] = Query(None, pattern=r"^\d{4}-\d{2}$"), user=Depends(verify_jwt)):
    return _do(lambda c: imp.book(c, month or dt.date.today().isoformat()[:7], user))


@router.post("/retire")
def imprest_retire(payload: Dict[str, Any] = Body(default={}), user=Depends(verify_jwt)):
    return _do(lambda c: imp.retire(c, payload, user))


@router.get("/retirements")
def imprest_retirements(user=Depends(verify_jwt)):
    return _do(lambda c: {"retirements": imp.retirements(c, user)})


@router.get("/retirements/{ret_id}")
def imprest_retirement(ret_id: str, user=Depends(verify_jwt)):
    return _do(lambda c: imp.retirement(c, ret_id, user))


@router.post("/retirements/{ret_id}/approve")
def imprest_approve(ret_id: str, payload: Dict[str, Any] = Body(default={}), user=Depends(verify_jwt)):
    return _do(lambda c: imp.decide(c, ret_id, True, payload, user))


@router.post("/retirements/{ret_id}/reject")
def imprest_reject(ret_id: str, payload: Dict[str, Any] = Body(default={}), user=Depends(verify_jwt)):
    return _do(lambda c: imp.decide(c, ret_id, False, payload, user))


@router.get("/refunds")
def imprest_refunds(user=Depends(verify_jwt)):
    return _do(lambda c: {"refunds": imp.refunds_waiting(c, user)})


@router.post("/refunds/{refund_id}/pay")
def imprest_pay_refund(refund_id: int, payload: Dict[str, Any] = Body(default={}), user=Depends(verify_jwt)):
    return plain(imp.pay_refund(refund_id, payload.get("note"), user))


@router.post("/history/upload")
async def imprest_history_upload(file: UploadFile = File(...), user=Depends(verify_jwt)):
    data = await file.read()
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="The workbook is over 20 MB")
    return _do(lambda c: imp.import_history(c, data, file.filename or "workbook.xlsx", user))


@router.get("/history/months")
def imprest_history_months(user=Depends(verify_jwt)):
    return _do(lambda c: {"months": imp.history_months(c, user)})


@router.get("/history")
def imprest_history(month: str = Query(..., pattern=r"^\d{4}-\d{2}$"), user=Depends(verify_jwt)):
    return _do(lambda c: imp.history_month(c, month, user))


@router.get("/report")
def imprest_report(year: int = Query(..., ge=2000, le=2100), user=Depends(verify_jwt)):
    return _do(lambda c: imp.report(c, year, user))
