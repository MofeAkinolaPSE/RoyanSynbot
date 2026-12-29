"""Hospital activity report (7.1; services/activity_report.py): numbers only, no names, so every staff member who
writes reports - front desk included - can produce it."""
from __future__ import annotations

import datetime as dt
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import activity_report as svc

router = APIRouter(prefix="/hospital-reports/activity", tags=["Activity report"])


def _date(v: Optional[str], name: str) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return dt.date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, f"{name} must be YYYY-MM-DD")


@router.get("")
async def activity(month: Optional[str] = Query(None, max_length=7), date_from: Optional[str] = Query(None, alias="from"),
                   date_to: Optional[str] = Query(None, alias="to"), payer: Optional[str] = None,
                   sections: Optional[str] = None, user=Depends(verify_jwt)):
    """The month's (or a period's) activity by payer. Default: the last full month."""
    try:
        return await run_in_threadpool(svc.report, month, _date(date_from, "from"), _date(date_to, "to"), payer,
                                       [s for s in (sections or "").split(",") if s] or None)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/trend")
async def activity_trend(section: str, key: str = Query(..., max_length=200), month: Optional[str] = Query(None, max_length=7),
                         months: int = Query(12, ge=1, le=36), payer: Optional[str] = None, user=Depends(verify_jwt)):
    """One row month by month, by payer, to the given month."""
    try:
        return await run_in_threadpool(svc.trend, section, key, month, months, payer)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/by-month")
async def activity_by_month(month: Optional[str] = Query(None, max_length=7), date_from: Optional[str] = Query(None, alias="from"),
                            date_to: Optional[str] = Query(None, alias="to"), payer: Optional[str] = None, user=Depends(verify_jwt)):
    """The key figures month by month (visits, new patients, admissions, deliveries, caesarean sections, immunized...): the
    medical records office's monthly returns (client, 29 Dec 2026). A year or a period; a single month gives its year to date."""
    def run():
        a, b, _ = svc.period(month, _date(date_from, "from"), _date(date_to, "to"))
        if (a.year, a.month) == (b.year, b.month):
            a = a.replace(month=1, day=1)
        return {"from": a, "to": b, **svc.by_month(a, b, payer)}
    try:
        return await run_in_threadpool(run)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/docx")
async def activity_docx(month: Optional[str] = Query(None, max_length=7), date_from: Optional[str] = Query(None, alias="from"),
                        date_to: Optional[str] = Query(None, alias="to"), payer: Optional[str] = None, user=Depends(verify_jwt)):
    """The activity report as a Word document that keeps its layout: a month (YYYY-MM), a year (YYYY, with the key
    figures month by month) or a period."""
    import io
    from fastapi.responses import StreamingResponse
    try:
        data, name = await run_in_threadpool(svc.docx, month, _date(date_from, "from"), _date(date_to, "to"), payer)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return StreamingResponse(io.BytesIO(data), media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                             headers={"Content-Disposition": f'attachment; filename="{name}"'})
