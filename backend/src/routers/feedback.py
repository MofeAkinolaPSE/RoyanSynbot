"""Patient feedback forms (item 8.8): staff endpoints under /quality/feedback, and the two public endpoints the form page
uses (/quality/feedback/public/{token}) - no sign-in, rate-limited, one small lookup each. See services/feedback.py."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from src.db import audit_event
from src.middleware import verify_jwt

router = APIRouter(prefix="/quality/feedback", tags=["Patient feedback"])


def _call(fn, *a, **k):
    from src.services.feedback import FeedbackError
    try:
        return fn(*a, **k)
    except FeedbackError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


# ── Public (the patient's phone) ──────────────────────────────────────────────

class Answers(BaseModel):
    answers: Dict[str, Any]


@router.get("/public/{token}")
def public_form(token: str, request: Request):
    from src.services.feedback import limit_public, public_get, relay_mode
    if relay_mode():          # patients use the Google relay; this server takes no patient traffic
        raise HTTPException(status_code=404, detail="Not found")
    limit_public(request, token)
    return _call(public_get, token)


@router.post("/public/{token}")
def public_answer(token: str, payload: Answers, request: Request):
    from src.services.feedback import limit_public, public_submit, relay_mode
    if relay_mode():
        raise HTTPException(status_code=404, detail="Not found")
    limit_public(request, token)
    return _call(public_submit, token, payload.answers)


# ── Staff ─────────────────────────────────────────────────────────────────────

class FormBody(BaseModel):
    title: str = Field(..., max_length=150)
    intro: Optional[str] = None
    questions: List[Dict[str, Any]]
    active: bool = True


class SendOne(BaseModel):
    form_id: int
    patient_id: int
    channel: str = "sms"
    message: Optional[str] = None


class Review(BaseModel):
    status: str
    note: Optional[str] = None


@router.get("/forms")
def forms(user=Depends(verify_jwt)):
    from src.services.feedback import list_forms, link_base, relay_state
    return {"forms": list_forms(), "public_url_set": bool(link_base()), "relay": relay_state()}


@router.post("/sync")
def sync(user=Depends(verify_jwt)):
    """Collect new answers from the Google relay now, instead of waiting for the next automatic collection."""
    from src.services.feedback import relay_sync
    return relay_sync()


@router.post("/forms", status_code=201)
def form_create(payload: FormBody, user=Depends(verify_jwt)):
    from src.services.feedback import save_form
    f = _call(save_form, None, payload.model_dump(), user)
    audit_event("feedback_form_created", {"title": payload.title}, actor_id=user.get("sub"), subject_type="feedback_form", subject_id=str(f["id"]))
    return f


@router.put("/forms/{form_id}")
def form_update(form_id: int, payload: FormBody, user=Depends(verify_jwt)):
    from src.services.feedback import save_form
    return _call(save_form, form_id, payload.model_dump(), user)


@router.post("/send", status_code=201)
def send(payload: SendOne, request: Request, user=Depends(verify_jwt)):
    from src.services.feedback import send_one
    out = _call(send_one, payload.form_id, payload.patient_id, payload.channel, payload.message, request.headers.get("origin"), user)
    audit_event("feedback_form_sent", {"form_id": payload.form_id, "channel": payload.channel}, actor_id=user.get("sub"),
                subject_type="patient", subject_id=str(payload.patient_id))
    return out


class SendQueue(BaseModel):
    form_id: int
    period: str = "today"


@router.get("/queue")
def queue(period: str = Query("today", pattern="^(today|yesterday|7d)$"), user=Depends(verify_jwt)):
    """Patients discharged today / yesterday / in the last 7 days, and whether each has been sent the form."""
    from src.services.feedback import discharge_queue
    return discharge_queue(period)


@router.post("/queue/send", status_code=201)
def queue_send(payload: SendQueue, request: Request, user=Depends(verify_jwt)):
    from src.services.feedback import send_queue
    out = _call(send_queue, payload.form_id, payload.period, user, request.headers.get("origin"))
    audit_event("feedback_queue_sent", {"form_id": payload.form_id, "period": payload.period, "queued": out.get("queued")},
                actor_id=user.get("sub"), subject_type="feedback_form", subject_id=str(payload.form_id))
    return out


@router.get("/responses")
def responses(form_id: Optional[int] = Query(None), status: Optional[str] = Query(None), max_rating: Optional[int] = Query(None),
              user=Depends(verify_jwt)):
    from src.services.feedback import responses as _r
    return _r(form_id, status, max_rating)


@router.post("/responses/{response_id}/review")
def review(response_id: int, payload: Review, user=Depends(verify_jwt)):
    from src.services.feedback import review as _rv
    return _call(_rv, response_id, payload.status, payload.note, user)
