"""Cashier end of day (services/cashier_day.py): my day's takings by cash / POS / transfer and my count; accounts sees
every cashier's day, reviews or queries the counts."""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from src.middleware import verify_jwt
from src.services import cashier_day as svc

router = APIRouter(prefix="/billing_hospital/day", tags=["Cashier end of day"])

# Accounts: see every cashier, review counts.
ACCOUNTS = {"admin", "finance", "management", "ops", "auditor"}
REVIEW = {"admin", "finance"}


def _roles(user: Dict[str, Any]) -> set:
    return set(user.get("roles") or [])


async def _run(fn, *args):
    try:
        return await run_in_threadpool(fn, *args)
    except svc.DayError as e:
        raise HTTPException(e.status, str(e))


def _day(v: Optional[str]) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return dt.date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, "day must be YYYY-MM-DD")


@router.get("/mine")
async def my_day(day: Optional[str] = None, cashier: Optional[str] = None, user=Depends(verify_jwt)):
    """One cashier's day with every receipt. Anyone sees their own; accounts may pass another cashier."""
    who = user.get("sub")
    if cashier and cashier != who:
        if not ACCOUNTS & _roles(user):
            raise HTTPException(403, "You can only see your own day")
        who = cashier
    return await _run(svc.my_day, who, _day(day))


@router.get("/all")
async def all_cashiers(day: Optional[str] = None, user=Depends(verify_jwt)):
    if not ACCOUNTS & _roles(user):
        raise HTTPException(403, "Only accounts sees every cashier's day")
    return await _run(svc.all_cashiers, _day(day))


@router.post("/close")
async def close_day(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """Submit my count for a day: {day, counted: {cash, pos, transfer, other}, note}."""
    day = _day(payload.get("day")) or svc.today()
    return {"close": await _run(svc.close_day, user.get("sub"), day, payload.get("counted") or {}, payload.get("note"))}


@router.post("/method")
async def correct_method(payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """How a payment was really made: {kind: payment | deposit, id, method: cash | pos | transfer}."""
    return await _run(svc.correct_method, payload.get("kind"), str(payload.get("id") or ""), payload.get("method"), user, bool((ACCOUNTS - {"auditor"}) & _roles(user)))


@router.post("/closes/{close_id}/review")
async def review(close_id: int, payload: Dict[str, Any] = Body(...), user=Depends(verify_jwt)):
    """Accounts: {status: REVIEWED | QUERIED | SUBMITTED (reopen), note}."""
    if not REVIEW & _roles(user):
        raise HTTPException(403, "Only finance or an admin reviews a cashier's count")
    return {"close": await _run(svc.review, close_id, payload.get("status"), payload.get("note"), user.get("sub"))}


@router.get("/closes")
async def closes(day_from: Optional[str] = Query(None, alias="from"), day_to: Optional[str] = Query(None, alias="to"),
                 cashier: Optional[str] = None, user=Depends(verify_jwt)):
    """Submitted counts over a range. A cashier sees only their own."""
    if not ACCOUNTS & _roles(user):
        cashier = user.get("sub")
    to = _day(day_to) or svc.today()
    frm = _day(day_from) or (to - dt.timedelta(days=30))
    return {"closes": await _run(svc.history, frm, to, cashier)}
