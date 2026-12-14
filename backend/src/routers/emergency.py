"""The emergency board: services/emergency.py has the rules. Anyone signed in to a hospital team can open one and act on it."""
from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from src.fin.db import tx
from src.middleware import require_role, verify_jwt
from src.services import emergency as svc

router = APIRouter(prefix="/emergency", tags=["Emergency"])


def staff(user=Depends(verify_jwt)) -> dict:
    if not svc.my_teams(user):
        raise HTTPException(status_code=403, detail="The emergency board is for the hospital's teams")
    return user


def _do(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except svc.EmergencyError as e:
        raise HTTPException(status_code=e.status, detail=e.detail)


class Open(BaseModel):
    patient_id: Optional[int | str] = None
    first_name: Optional[str] = Field(None, max_length=80)
    last_name: Optional[str] = Field(None, max_length=80)
    gender: Optional[Literal["male", "female"]] = None
    age_about: Optional[str] = Field(None, max_length=40)
    complaint: Optional[str] = Field(None, max_length=1000)
    type_code: Optional[str] = Field(None, max_length=40)
    place: Optional[str] = Field(None, max_length=120)


class Answer(BaseModel):
    answer: Literal["coming", "cannot"]


class Ask(BaseModel):
    code: str = Field(..., max_length=40)
    text: Optional[str] = Field(None, max_length=300)


class AskState(BaseModel):
    state: Literal["waiting", "on_it", "done", "cannot"]


class Text(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)


class Check(Text):
    done: bool = True


class TypeOf(BaseModel):
    code: str = Field(..., max_length=40)


class Identify(BaseModel):
    patient_id: Optional[int | str] = None
    first_name: Optional[str] = Field(None, max_length=80)
    last_name: Optional[str] = Field(None, max_length=80)
    gender: Optional[Literal["male", "female"]] = None
    date_of_birth: Optional[str] = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    phone: Optional[str] = Field(None, max_length=40)
    next_of_kin_name: Optional[str] = Field(None, max_length=120)
    next_of_kin_phone: Optional[str] = Field(None, max_length=40)


class Details(BaseModel):
    complaint: Optional[str] = Field(None, max_length=1000)
    place: Optional[str] = Field(None, max_length=120)
    age_about: Optional[str] = Field(None, max_length=40)
    gender: Optional[Literal["male", "female"]] = None


class Close(BaseModel):
    outcome: str = Field(..., max_length=40)
    text: Optional[str] = Field(None, max_length=1000)


class TypeSave(BaseModel):
    label: str = Field(..., min_length=2, max_length=80)
    active: bool = True
    suggest: Dict[str, List[str]] = {}


@router.post("", status_code=201)
def open_(payload: Open, user=Depends(staff)):
    return _do(svc.open_emergency, user, **payload.model_dump())


@router.get("/live")
def live(user=Depends(verify_jwt)):
    return svc.live(user)


@router.get("/recent")
def recent(user=Depends(staff)):
    with tx() as conn:
        return {"emergencies": svc.recent(conn), "outcomes": svc.OUTCOMES}


@router.get("/types")
def types(user=Depends(staff)):
    with tx() as conn:
        return {"types": svc.types(conn, everything=True), "asks": [{"code": c, "label": a["label"]} for c, a in svc.ASKS.items()]}


@router.put("/types/{code}")
def save_type(code: str, payload: TypeSave, user=Depends(require_role("admin", "management"))):
    if not code.replace("_", "").isalnum() or len(code) > 40:
        raise HTTPException(status_code=422, detail="Unknown kind of emergency")
    svc.save_type(code, payload.label, payload.suggest, payload.active)
    return {"ok": True}


@router.get("/{eid}")
def board(eid: int, user=Depends(staff)) -> Dict[str, Any]:
    return _do(svc.board, eid, user)


@router.post("/{eid}/answer")
def answer(eid: int, payload: Answer, user=Depends(staff)):
    _do(svc.answer, eid, user, payload.answer)
    return {"ok": True}


@router.post("/{eid}/ask", status_code=201)
def ask(eid: int, payload: Ask, user=Depends(staff)):
    return _do(svc.ask, eid, user, payload.code, payload.text)


@router.post("/{eid}/ask/{ask_id}")
def ask_state(eid: int, ask_id: int, payload: AskState, user=Depends(staff)):
    _do(svc.answer_ask, eid, ask_id, user, payload.state)
    return {"ok": True}


@router.post("/{eid}/note", status_code=201)
def note(eid: int, payload: Text, user=Depends(staff)):
    _do(svc.say, eid, user, payload.text)
    return {"ok": True}


@router.post("/{eid}/advice", status_code=201)
def advise(eid: int, payload: Text, user=Depends(staff)):
    return _do(svc.advise, eid, user, payload.text)


@router.post("/{eid}/advice/{advice_id}")
def advice_seen(eid: int, advice_id: int, user=Depends(staff)):
    _do(svc.advice_seen, eid, advice_id, user)
    return {"ok": True}


@router.post("/{eid}/details")
def details(eid: int, payload: Details, user=Depends(staff)):
    _do(svc.details, eid, user, payload.model_dump(exclude_unset=True))
    return {"ok": True}


@router.post("/{eid}/check")
def check(eid: int, payload: Check, user=Depends(staff)):
    _do(svc.check, eid, user, payload.text, payload.done)
    return {"ok": True}


@router.post("/{eid}/type")
def set_type(eid: int, payload: TypeOf, user=Depends(staff)):
    _do(svc.set_type, eid, user, payload.code)
    return {"ok": True}


@router.post("/{eid}/identify")
def identify(eid: int, payload: Identify, user=Depends(staff)):
    d = payload.model_dump()
    return {"ok": True, "patient": _do(svc.identify, eid, user, patient_id=d.pop("patient_id"), fields=d)}


@router.post("/{eid}/close")
def close(eid: int, payload: Close, user=Depends(staff)):
    _do(svc.close, eid, user, payload.outcome, payload.text)
    return {"ok": True}
