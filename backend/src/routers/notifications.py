"""
Notifications Router — RoyanHealth / Royan Hospital
======================================================
SMS (Termii) and email (SMTP) to patients - see services/messaging.py. Bulk campaigns: services/campaigns.py.
When a channel is not set up nothing is sent and the log says "not_sent".

Endpoints:
  POST   /notifications/send               – Send single SMS or WhatsApp
  POST   /notifications/bulk               – Bulk send to list of recipients
  POST   /notifications/appointment-reminder – Trigger reminders for upcoming appointments
  GET    /notifications/logs               – Notification delivery history
  GET    /notifications/logs/{log_id}      – Single log entry

  GET    /notifications/templates          – List SMS templates
  POST   /notifications/templates          – Create template
  PATCH  /notifications/templates/{id}     – Update template
  DELETE /notifications/templates/{id}     – Soft-delete template
"""
from __future__ import annotations
from src.constants import client_name

import logging
import os
from datetime import datetime, timezone, timedelta
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from src.db import db, audit_event
from src.middleware import require_role, verify_jwt
from src.constants import (
    TABLE_NOTIFICATION_LOGS,
    TABLE_SMS_TEMPLATES,
    NOTIFICATION_CHANNELS_ALLOWED,
    NOTIFICATION_STATUS_ALLOWED,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/notifications", tags=["Notifications / SMS"])



# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class SendMessage(BaseModel):
    channel: str = "sms"               # sms | whatsapp | email
    recipient: str = Field(..., min_length=3, max_length=120)   # phone OR email address
    message: str = Field(..., min_length=1, max_length=1600)
    subject: Optional[str] = None      # used for email
    patient_id: Optional[int] = None
    appointment_id: Optional[int] = None
    template_id: Optional[int] = None

    model_config = {"extra": "ignore"}


class PatientNotify(BaseModel):
    """Notify a patient directly (e.g. 'your investigation result is ready')."""
    channels: List[str] = Field(default_factory=lambda: ["sms", "email"])  # any of sms | whatsapp | email
    kind: str = "result_ready"         # result_ready | general
    message: Optional[str] = None      # overrides the built-in message for `kind`
    subject: Optional[str] = None
    test_name: Optional[str] = None    # woven into the default result_ready message

    model_config = {"extra": "ignore"}


class BulkSend(BaseModel):
    channel: str = "sms"
    recipients: List[str] = Field(..., min_length=1)
    message: str = Field(..., min_length=1, max_length=1600)
    campaign_name: Optional[str] = None

    model_config = {"extra": "ignore"}


class ReminderTrigger(BaseModel):
    days_ahead: int = Field(1, ge=0, le=7)   # send for appointments N days from now
    message_template: Optional[str] = None   # override default template

    model_config = {"extra": "ignore"}


class TemplateCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    channel: str = "sms"
    body: str = Field(..., min_length=1, max_length=1600)
    variables: Optional[str] = None   # comma-separated variable names e.g. "patient_name,date,time"
    category: Optional[str] = None    # appointment | discharge | result | general

    model_config = {"extra": "ignore"}


class TemplateUpdate(BaseModel):
    name: Optional[str] = None
    body: Optional[str] = None
    variables: Optional[str] = None
    category: Optional[str] = None
    active: Optional[bool] = None

    model_config = {"extra": "ignore"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _dispatch(channel: str, recipient: str, message: str, subject: Optional[str] = None, bulk: bool = False,
              headers: Optional[dict] = None, link_label: Optional[str] = None) -> dict:
    """Send one message: SMS through Termii, email through SMTP (item 4.5). Returns {status, provider_message_id,
    error?, stub?}. When the channel is not set up nothing is sent and the status is "not_sent" (stub=True) - it used to
    say "sent", which hid the missing set-up. WhatsApp is not offered (client: SMS and email only)."""
    from src.services import messaging
    ch = (channel or "sms").lower()
    try:
        if ch == "email":
            if not messaging.EMAIL_RE.match((recipient or "").strip()):
                return {"status": "failed", "provider_message_id": "", "error": f"Not an email address: {recipient}"}
            mid = messaging.send_email(recipient.strip(), subject or client_name(), message, bulk=bulk, headers=headers,
                                       link_label=link_label)
            return {"status": "sent", "provider_message_id": mid or ""}
        if ch == "sms":
            resp = messaging.send_sms(recipient, message)
            return {"status": "sent", "provider_message_id": str(resp.get("message_id") or resp.get("messageId") or "")}
        return {"status": "failed", "provider_message_id": "", "error": f"Channel {ch} is not used - send by SMS or email"}
    except ValueError as exc:
        text = str(exc)
        if "not set" in text or "must be set" in text:
            logger.info("[%s NOT SET UP] -> %s", ch.upper(), recipient)
            return {"status": "not_sent", "provider_message_id": "", "stub": True,
                    "error": f"{'SMS' if ch == 'sms' else 'Email'} is not set up on this server"}
        return {"status": "failed", "provider_message_id": "", "error": text}
    except Exception as exc:
        logger.error("%s send to %s failed: %s", ch, recipient, exc)
        return {"status": "failed", "provider_message_id": "", "error": str(exc)[:300]}


def _log_message(
    channel: str,
    recipient: str,
    message: str,
    status: str,
    provider_message_id: str,
    patient_id: Optional[int] = None,
    appointment_id: Optional[int] = None,
    template_id: Optional[int] = None,
    actor_id: Optional[str] = None,
    campaign_name: Optional[str] = None,
    error: Optional[str] = None,
) -> dict:
    row = {
        "channel":             channel,
        "recipient":           recipient,
        "message":             message,
        "status":              status,
        "provider_message_id": provider_message_id,
        "sent_at":             _now(),
    }
    if patient_id:    row["patient_id"]    = patient_id
    if appointment_id: row["appointment_id"] = appointment_id
    if template_id:   row["template_id"]   = template_id
    if actor_id:      row["sent_by"]       = actor_id
    if campaign_name: row["campaign_name"] = campaign_name
    if error and status != "sent": row["error"] = str(error)[:300]   # why it was not sent (Message Logs)

    try:
        result = db.table(TABLE_NOTIFICATION_LOGS).insert(row).execute()
        return result.data[0] if result.data else row
    except Exception as exc:
        logger.error("Failed to persist notification log: %s", exc)
        return row


# ---------------------------------------------------------------------------
# Send endpoints
# ---------------------------------------------------------------------------

@router.post("/send", status_code=201)
def send_message(payload: SendMessage, user=Depends(verify_jwt)):
    """Send a single SMS or WhatsApp message."""
    if payload.channel not in NOTIFICATION_CHANNELS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"channel must be one of {NOTIFICATION_CHANNELS_ALLOWED}")

    result = _dispatch(payload.channel, payload.recipient, payload.message, payload.subject)
    log = _log_message(
        channel=payload.channel,
        recipient=payload.recipient,
        message=payload.message,
        status=result["status"],
        provider_message_id=result.get("provider_message_id", ""),
        error=result.get("error"),
        patient_id=payload.patient_id,
        appointment_id=payload.appointment_id,
        template_id=payload.template_id,
        actor_id=user.get("sub"),
    )
    audit_event(
        "notification_sent",
        {"channel": payload.channel, "status": result["status"], "recipient_suffix": payload.recipient[-4:]},
        actor_id=user.get("sub"),
        subject_type="notification",
        subject_id=str(log.get("id") or ""),
    )
    return {"ok": result["status"] == "sent", "status": result["status"], "error": result.get("error"), "log": log}


@router.post("/patient/{patient_id}/notify", status_code=201)
def notify_patient(patient_id: int, payload: PatientNotify, user=Depends(verify_jwt)):
    """Tell a patient their result is ready (or a custom message), over the chosen
    channels — SMS/WhatsApp via Termii, email via SMTP. Uses the phone/email on the
    patient record and skips any channel with no contact detail on file."""
    pat = db.table("royan_patients").select("id,first_name,last_name,phone,email").eq("id", patient_id).execute()
    if not pat.data:
        raise HTTPException(status_code=404, detail=f"Patient {patient_id} not found")
    p = pat.data[0]
    name = f"{p.get('first_name', '')} {p.get('last_name', '')}".strip() or "patient"

    if payload.message:
        body = payload.message
    elif payload.kind == "result_ready":
        test = f" ({payload.test_name})" if payload.test_name else ""
        body = (f"Dear {name}, your investigation result{test} at {client_name()} is ready. "
                f"Please visit the hospital or call us to collect it. - {client_name()}")
    else:
        raise HTTPException(status_code=422, detail="Provide a message, or use kind='result_ready'.")
    subject = payload.subject or f"Your result is ready - {client_name()}"

    channels = [c.lower() for c in (payload.channels or []) if c]
    if not channels:
        raise HTTPException(status_code=422, detail="Choose at least one channel (sms, whatsapp or email).")

    results: List[dict] = []
    any_sent = False
    for ch in channels:
        if ch not in NOTIFICATION_CHANNELS_ALLOWED:
            results.append({"channel": ch, "status": "failed", "reason": "unsupported channel"})
            continue
        recipient = ((p.get("email") if ch == "email" else p.get("phone")) or "").strip()
        if not recipient or (ch == "email" and "@" not in recipient):
            results.append({"channel": ch, "status": "skipped",
                            "reason": f"no {'email address' if ch == 'email' else 'phone number'} on file"})
            continue
        r = _dispatch(ch, recipient, body, subject)
        _log_message(channel=ch, recipient=recipient, message=body, status=r["status"],
                     provider_message_id=r.get("provider_message_id", ""), patient_id=patient_id,
                     actor_id=user.get("sub"), campaign_name=payload.kind, error=r.get("error"))
        entry = {"channel": ch, "status": r["status"]}
        if r.get("stub"):
            entry["stub"] = True
        elif r.get("error"):
            entry["reason"] = r["error"][:160]
        results.append(entry)
        any_sent = any_sent or r["status"] == "sent"

    audit_event("patient_notified",
                {"kind": payload.kind, "channels": channels,
                 "results": [f"{x['channel']}:{x['status']}" for x in results]},
                actor_id=user.get("sub"), subject_type="patient", subject_id=str(patient_id))
    return {"ok": any_sent, "patient_id": patient_id, "message": body, "results": results}


@router.post("/bulk", status_code=201)
def bulk_send(payload: BulkSend, user=Depends(verify_jwt)):
    """Send the same message to multiple recipients."""
    if payload.channel not in NOTIFICATION_CHANNELS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"channel must be one of {NOTIFICATION_CHANNELS_ALLOWED}")
    if len(payload.recipients) > 50:
        raise HTTPException(status_code=422, detail="Up to 50 typed numbers here - for more, use a campaign (Bulk messages), which sends in batches")

    results = []
    sent = failed = 0
    for recipient in payload.recipients:
        r = _dispatch(payload.channel, recipient, payload.message)
        _log_message(
            channel=payload.channel,
            recipient=recipient,
            message=payload.message,
            status=r["status"],
            provider_message_id=r.get("provider_message_id", ""),
            error=r.get("error"),
            actor_id=user.get("sub"),
            campaign_name=payload.campaign_name,
        )
        results.append({"recipient": recipient, "status": r["status"]})
        if r["status"] == "sent":
            sent += 1
        else:
            failed += 1

    audit_event(
        "bulk_notification_sent",
        {"channel": payload.channel, "total": len(payload.recipients), "sent": sent, "failed": failed, "campaign": payload.campaign_name},
        actor_id=user.get("sub"),
        subject_type="notification_bulk",
        subject_id="",
    )
    return {"ok": True, "total": len(payload.recipients), "sent": sent, "failed": failed, "results": results}


@router.post("/appointment-reminder", status_code=201)
def send_appointment_reminders(payload: ReminderTrigger, user=Depends(verify_jwt)):
    """
    Query appointments N days ahead and send SMS reminders.
    Looks up patient phone from royan_patients via appointment.patient_id.

    Date/time/department/doctor live on royan_appointment_slots, not on
    royan_appointments itself — joined here via slot_id. "confirmed" is kept
    alongside "booked" in the status filter because hope_sync.py writes that
    status on appointments synced from the legacy Hope system, even though
    the internal booking flow only ever uses "booked".
    """
    from src.constants import TABLE_APPOINTMENTS, TABLE_APPOINTMENT_SLOTS
    target_date = (datetime.now(timezone.utc) + timedelta(days=payload.days_ahead)).date().isoformat()

    slot_result = db.table(TABLE_APPOINTMENT_SLOTS).select(
        "id,slot_date,slot_time,department,doctor_name"
    ).eq("slot_date", target_date).execute()
    slots_by_id = {s["id"]: s for s in (slot_result.data or [])}
    if not slots_by_id:
        return {"ok": True, "sent": 0, "message": f"No appointment slots on {target_date}"}

    appt_result = (
        db.table(TABLE_APPOINTMENTS)
        .select("id,patient_id,slot_id,status,reminder_sent")
        .in_("slot_id", list(slots_by_id.keys()))
        .in_("status", ["booked", "confirmed"])
        .eq("reminder_sent", False)
        .execute()
    )
    appointments = appt_result.data or []
    if not appointments:
        return {"ok": True, "sent": 0, "message": f"No confirmed appointments on {target_date}"}

    default_template = (
        payload.message_template
        or "Dear patient, reminder: you have an appointment at " + client_name() + " on {date} at {time} ({department}). Reply STOP to opt out."
    )

    sent = 0
    skipped = 0
    for appt in appointments:
        slot = slots_by_id.get(appt["slot_id"], {})
        # Fetch patient phone
        pat = db.table("royan_patients").select("phone,first_name,last_name").eq("id", appt["patient_id"]).execute()
        if not pat.data or not pat.data[0].get("phone"):
            skipped += 1
            continue
        p = pat.data[0]
        phone = p["phone"]
        msg = default_template.format(
            date=slot.get("slot_date", target_date),
            time=slot.get("slot_time", ""),
            department=slot.get("department", ""),
            provider=slot.get("doctor_name", ""),
            name=f"{p.get('first_name', '')} {p.get('last_name', '')}".strip(),
        )
        r = _dispatch("sms", phone, msg)
        _log_message(
            channel="sms",
            recipient=phone,
            message=msg,
            status=r["status"],
            provider_message_id=r.get("provider_message_id", ""),
            error=r.get("error"),
            patient_id=appt["patient_id"],
            appointment_id=appt["id"],
            actor_id=user.get("sub"),
            campaign_name=f"reminder_{target_date}",
        )
        if r["status"] == "sent":
            sent += 1
            db.table(TABLE_APPOINTMENTS).update({
                "reminder_sent": True,
                "reminder_sent_at": _now(),
            }).eq("id", appt["id"]).execute()
        else:
            skipped += 1

    audit_event(
        "appointment_reminders_sent",
        {"date": target_date, "sent": sent, "skipped": skipped},
        actor_id=user.get("sub"),
        subject_type="notification_bulk",
        subject_id="",
    )
    return {"ok": True, "sent": sent, "skipped": skipped, "target_date": target_date}


# ---------------------------------------------------------------------------
# Notification logs
# ---------------------------------------------------------------------------

@router.get("/logs")
def list_logs(
    channel: Optional[str] = Query(None),
    status: Optional[str]  = Query(None),
    patient_id: Optional[int] = Query(None),
    campaign_name: Optional[str] = Query(None),
    date: Optional[str] = Query(None),   # ISO date prefix filter on sent_at
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_NOTIFICATION_LOGS).select("*").order("sent_at", desc=True).limit(limit)
    if channel:       query = query.eq("channel", channel)
    if status:        query = query.eq("status", status)
    if patient_id:    query = query.eq("patient_id", patient_id)
    if campaign_name: query = query.eq("campaign_name", campaign_name)
    if date:
        query = query.gte("sent_at", date).lt("sent_at", date + "T99")
    result = query.execute()
    return {"logs": result.data or [], "count": len(result.data or [])}


@router.get("/logs/{log_id}")
def get_log(log_id: int, user=Depends(verify_jwt)):
    r = db.table(TABLE_NOTIFICATION_LOGS).select("*").eq("id", log_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail="Notification log not found")
    return {"log": r.data[0]}


# ---------------------------------------------------------------------------
# SMS Templates
# ---------------------------------------------------------------------------

@router.get("/templates")
def list_templates(
    channel: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_SMS_TEMPLATES).select("*").eq("active", True).order("name")
    if channel:  query = query.eq("channel", channel)
    if category: query = query.eq("category", category)
    result = query.execute()
    return {"templates": result.data or [], "count": len(result.data or [])}


@router.post("/templates", status_code=201)
def create_template(payload: TemplateCreate, user=Depends(verify_jwt)):
    data = payload.model_dump(exclude_none=True)
    data["active"]     = True
    data["created_by"] = user.get("sub") or "system"
    try:
        result = db.table(TABLE_SMS_TEMPLATES).insert(data).execute()
    except Exception as exc:
        logger.error("Template creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create template")
    template = result.data[0] if result.data else data
    audit_event("sms_template_created", {"name": payload.name}, actor_id=user.get("sub"), subject_type="sms_template", subject_id=str(template.get("id") or ""))
    return {"ok": True, "template": template}


@router.patch("/templates/{template_id}")
def update_template(template_id: int, payload: TemplateUpdate, user=Depends(verify_jwt)):
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    db.table(TABLE_SMS_TEMPLATES).update(updates).eq("id", template_id).execute()
    return {"ok": True, "template_id": template_id}


@router.delete("/templates/{template_id}")
def delete_template(template_id: int, user=Depends(verify_jwt)):
    db.table(TABLE_SMS_TEMPLATES).update({"active": False}).eq("id", template_id).execute()
    return {"ok": True, "template_id": template_id}


# ---------------------------------------------------------------------------
# Stats endpoint
# ---------------------------------------------------------------------------

@router.get("/stats")
def notification_stats(user=Depends(verify_jwt)):
    result = db.table(TABLE_NOTIFICATION_LOGS).select("channel,status,sent_at").execute()
    rows = result.data or []

    today = datetime.now(timezone.utc).date().isoformat()
    total = len(rows)
    sent_today = sum(1 for r in rows if str(r.get("sent_at") or "")[:10] == today)
    by_channel: dict = {}
    by_status: dict = {}
    for r in rows:
        ch = r.get("channel") or "sms"
        st = r.get("status") or "unknown"
        by_channel[ch] = by_channel.get(ch, 0) + 1
        by_status[st]  = by_status.get(st, 0) + 1

    delivery_rate = round(by_status.get("sent", 0) / total * 100, 1) if total else 0

    return {
        "total": total,
        "sent_today": sent_today,
        "delivery_rate_pct": delivery_rate,
        "by_channel": by_channel,
        "by_status": by_status,
    }


# ─── Results to the patient by email (item 4.3) ───────────────────────────────

class ResultEmailRequest(BaseModel):
    kind: str                       # lab | scan
    order_ids: List[int]
    to_email: Optional[str] = None  # defaults to the email on the patient's record
    save_email: bool = True         # a typed email is saved to the record for next time
    note: Optional[str] = None
    company: Optional[str] = None   # the letterhead chosen on screen (ROYAN | SCANCARE); default: the report's own
    show_names: bool = False        # lab reports: print the laboratory staff's names (off unless chosen on screen)


def _ids(order_ids: str) -> List[int]:
    try:
        return [int(x) for x in order_ids.split(",") if x.strip()]
    except ValueError:
        raise HTTPException(status_code=422, detail="order_ids must be numbers")


@router.get("/results/email")
def result_email_status(kind: str = Query(...), order_ids: str = Query(...), user=Depends(verify_jwt)):
    """The patient's email on file and earlier sends of these results."""
    from src.services.result_email import ResultEmailError, status
    try:
        return status(kind, _ids(order_ids))
    except ResultEmailError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


# Who may send results out of the hospital: the people who handle them (7 Dec 2026). Reading the report is unchanged.
RESULT_EMAIL_ROLES = ("doctor", "nurse", "lab", "radiology", "physiotherapist", "receptionist", "ops", "management", "admin")


@router.post("/results/email", status_code=201)
def email_results(payload: ResultEmailRequest, user=Depends(require_role(*RESULT_EMAIL_ROLES))):
    """Email the verified report to the patient as a PDF."""
    from src.services.result_email import ResultEmailError, send
    try:
        out = send(payload.kind, payload.order_ids, payload.to_email, payload.save_email, payload.note, user, payload.company, payload.show_names)
    except ResultEmailError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    audit_event("results_emailed", {"kind": payload.kind, "order_ids": payload.order_ids, "to": out["to"]},
                actor_id=user.get("sub"), subject_type=f"{payload.kind}_order", subject_id=",".join(map(str, payload.order_ids)))
    return out


@router.get("/results/pdf")
def result_pdf(kind: str = Query(...), order_ids: str = Query(...), names: bool = Query(False), user=Depends(verify_jwt)):
    """The report as the PDF the patient receives (to check it, or to send it another way)."""
    from fastapi.responses import Response
    from src.services.result_email import ResultEmailError, _report
    from src.services.result_pdf import render
    try:
        rep = _report(kind, _ids(order_ids), names)
    except ResultEmailError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    return Response(render(rep), media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="results-{order_ids.replace(",", "-")}.pdf"'})


# ─── Set-up and bulk campaigns (item 4.5) ─────────────────────────────────────

@router.get("/setup")
def messaging_setup(user=Depends(verify_jwt)):
    """Whether SMS and email are set up (no secrets) and the bulk ceilings.

    The Termii balance itself is never sent to the page (user, 6 Dec: staff only need to know SMS works). Only whether
    the credit is running low (below SMS_LOW_CREDIT, default 2000) or the account cannot be reached."""
    import os
    from src.services import campaigns, messaging
    bal = messaging.termii_balance()
    credit = None
    if bal is not None:
        if bal.get("error"):
            credit = {"ok": False, "problem": "The SMS account could not be checked - ask IT"}
        else:
            try:
                low = float(bal.get("balance") or 0) < float(os.getenv("SMS_LOW_CREDIT", "2000") or 2000)
            except (TypeError, ValueError):
                low = False
            credit = {"ok": True, "low": low}
    out = messaging.status()
    if out["sms"]["configured"]:
        out["sms"]["sender"] = messaging.sender_status()   # active / pending / not on this account (cached 10 min)
    return {**out, "sms_credit": credit, "limits": campaigns.limits()}


class TestSend(BaseModel):
    channel: str
    to: str = Field(..., min_length=3, max_length=200)
    subject: Optional[str] = None
    message: str = Field(..., min_length=1, max_length=5000)


@router.post("/setup/test", status_code=201)
def messaging_test(payload: TestSend, user=Depends(verify_jwt)):
    """Send one test message to check the set-up (or a campaign's wording)."""
    from src.services.campaigns import CampaignError, send_test
    try:
        out = send_test(payload.channel, payload.to, payload.message, payload.subject or f"Test from {client_name()}")
    except CampaignError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    audit_event("messaging_test_sent", {"channel": payload.channel, "to_suffix": payload.to[-4:]}, actor_id=user.get("sub"),
                subject_type="notification", subject_id="")
    return out


class Audience(BaseModel):
    q: Optional[str] = None
    gender: Optional[str] = None
    age_min: Optional[int] = None
    age_max: Optional[int] = None
    last_visit: Optional[str] = None      # 30 | 90 | 180 | 365 | over365 | never
    hmo: Optional[str] = None             # a provider, __any__ or __self__
    mode: str = "all"                     # all (everyone matching, minus exclude_ids) | picked (only patient_ids)
    patient_ids: List[int] = Field(default_factory=list)
    exclude_ids: List[int] = Field(default_factory=list)

    model_config = {"extra": "ignore"}


class AudienceQuery(Audience):
    channel: str = "sms"
    page: int = 1
    size: int = 50


@router.post("/audience")
def campaign_audience(payload: AudienceQuery, user=Depends(verify_jwt)):
    """Patients a campaign can reach on the channel, filtered, one page at a time, with the full count."""
    from src.services.campaigns import CampaignError, audience
    try:
        return audience(payload.channel, payload.model_dump(exclude={"channel", "page", "size"}), payload.page, payload.size)
    except CampaignError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


class CampaignCreate(BaseModel):
    name: str = Field(..., max_length=120)
    channel: str
    subject: Optional[str] = None
    message: str = Field(..., max_length=5000)
    audience: Audience
    feedback_form_id: Optional[int] = None   # send a feedback form: {link} becomes each person's own link


@router.post("/campaigns/preview")
def campaign_preview(payload: CampaignCreate, user=Depends(verify_jwt)):
    """How many people, SMS parts and how long it will take, before sending."""
    from src.services.campaigns import preview
    return preview(payload.channel, payload.audience.model_dump(), payload.message)


@router.post("/campaigns", status_code=201)
def campaign_create(payload: CampaignCreate, request: Request, user=Depends(verify_jwt)):
    from src.services.campaigns import CampaignError, create
    try:
        c = create(payload.channel, payload.name, payload.message, payload.subject, payload.audience.model_dump(), user,
                   payload.feedback_form_id, request.headers.get("origin"))
    except CampaignError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    audit_event("campaign_created", {"name": payload.name, "channel": payload.channel, "total": c["total"]},
                actor_id=user.get("sub"), subject_type="campaign", subject_id=str(c["id"]))
    return c


@router.get("/campaigns")
def campaign_list(user=Depends(verify_jwt)):
    from src.services.campaigns import list_campaigns
    return {"campaigns": list_campaigns()}


@router.get("/campaigns/{campaign_id}")
def campaign_get(campaign_id: int, user=Depends(verify_jwt)):
    from src.services.campaigns import CampaignError, get
    try:
        return get(campaign_id)
    except CampaignError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


@router.post("/campaigns/{campaign_id}/{action}")
def campaign_action(campaign_id: int, action: str, user=Depends(verify_jwt)):
    """pause | resume | cancel"""
    from src.services.campaigns import CampaignError, set_status
    try:
        c = set_status(campaign_id, action)
    except CampaignError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    audit_event(f"campaign_{action}", {"name": c["name"]}, actor_id=user.get("sub"), subject_type="campaign", subject_id=str(campaign_id))
    return c


class OptOut(BaseModel):
    channel: str
    recipient: str = Field(..., min_length=3, max_length=200)
    reason: Optional[str] = None


@router.get("/optouts")
def optout_list(user=Depends(verify_jwt)):
    from src.services.campaigns import list_optouts
    return {"optouts": list_optouts()}


@router.post("/optouts", status_code=201)
def optout_add(payload: OptOut, user=Depends(verify_jwt)):
    from src.services.campaigns import CampaignError, add_optout
    try:
        return add_optout(payload.channel, payload.recipient, payload.reason, user)
    except CampaignError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


@router.delete("/optouts/{optout_id}")
def optout_remove(optout_id: int, user=Depends(verify_jwt)):
    from src.services.campaigns import remove_optout
    remove_optout(optout_id)
    return {"ok": True}


# ─── Replies inbox (client, 5 Dec): patients' emails back to the hospital, on the platform ─────────────────────

class InboxReply(BaseModel):
    message: str = Field(..., min_length=1, max_length=10000)


class InboxStatus(BaseModel):
    status: str


def _inbox_call(fn, *a):
    from src.services.replies_inbox import InboxError
    try:
        return fn(*a)
    except InboxError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


@router.get("/inbox")
def inbox_list(view: str = Query("open"), q: Optional[str] = Query(None), patient_id: Optional[int] = Query(None), user=Depends(verify_jwt)):
    """open | done | bounces | other | all"""
    from src.services.replies_inbox import list_messages
    return list_messages(view, q, patient_id)


@router.get("/inbox/unread")
def inbox_unread(user=Depends(verify_jwt)):
    from src.services.replies_inbox import unread
    return {"unread": unread()}


@router.post("/inbox/check")
def inbox_check(user=Depends(verify_jwt)):
    """Read the hospital mailbox now instead of waiting for the next automatic check."""
    from src.services.replies_inbox import poll
    return poll()


@router.get("/inbox/{message_id}")
def inbox_thread(message_id: int, user=Depends(verify_jwt)):
    from src.services.replies_inbox import thread
    return _inbox_call(thread, message_id, user)


@router.post("/inbox/{message_id}/reply")
def inbox_reply(message_id: int, payload: InboxReply, user=Depends(verify_jwt)):
    from src.services.replies_inbox import reply
    out = _inbox_call(reply, message_id, payload.message, user)
    audit_event("inbox_replied", {"message_id": message_id}, actor_id=user.get("sub"), subject_type="inbox_message", subject_id=str(message_id))
    return out


@router.post("/inbox/{message_id}/status")
def inbox_status(message_id: int, payload: InboxStatus, user=Depends(verify_jwt)):
    from src.services.replies_inbox import set_status
    return _inbox_call(set_status, message_id, payload.status, user)
