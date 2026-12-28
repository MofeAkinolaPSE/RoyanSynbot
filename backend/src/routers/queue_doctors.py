"""Doctors and nurses on duty: prompting a doctor about a patient, the doctors seeing patients today, who is listed, the nurses online.

Moved unchanged out of queue_clinical.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; queue_clinical re-exports everything here, so imports from it keep working."""
from __future__ import annotations

import uuid
from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import Optional

from src.constants import PRESENCE_STALE_SECONDS
from src.db import audit_event
from src.middleware import require_role, verify_jwt

from src.routers.queue_clinical import router  # noqa: F401


# ─── Prompt doctor (item 4.2) ────────────────────────────────────────────────

class DoctorPromptCreate(BaseModel):
    reason: str = Field(..., description="waiting | urgent_result | attention | other")
    message: Optional[str] = None
    channels: list[str] = Field(default_factory=lambda: ["app", "sms"])
    doctor_staff_id: Optional[str] = None
    doctor_user_id: Optional[str] = None


class DoctorPromptReply(BaseModel):
    response: str = Field(..., description="coming | ten_minutes | seen | cannot")


def _prompt_call(fn, *args, **kwargs):
    from src.services.doctor_prompts import PromptError
    try:
        return fn(*args, **kwargs)
    except PromptError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


@router.post("/encounters/{encounter_id}/prompt-doctor", status_code=201)
def prompt_doctor(encounter_id: int, payload: DoctorPromptCreate, user=Depends(verify_jwt)):
    """Tell a doctor this patient needs them: in the app, and by SMS and/or email. Defaults to the patient's doctor."""
    from src.services import doctor_prompts as dp
    out = _prompt_call(dp.send_prompt, encounter_id, user, payload.reason, payload.message, payload.channels,
                       payload.doctor_staff_id, payload.doctor_user_id)
    audit_event("doctor_prompted", {"prompt_id": out["prompt_id"], "reason": payload.reason, "doctor": out["doctor"]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return out


@router.get("/encounters/{encounter_id}/doctor-prompts")
def list_doctor_prompts(encounter_id: int, user=Depends(verify_jwt)):
    """Prompts sent about this visit and the doctors' answers, newest first."""
    from src.services import doctor_prompts as dp
    return {"prompts": dp.encounter_prompts(encounter_id)}


@router.get("/doctor-prompts/contact")
def doctor_prompt_contact(staff_id: Optional[str] = Query(None), user_id: Optional[str] = Query(None), user=Depends(verify_jwt)):
    """How a doctor can be reached: in the app (has a login), by SMS (phone on file), by email (email on file)."""
    from src.services import doctor_prompts as dp
    return dp.contact_options(staff_id, user_id)


@router.get("/doctor-prompts/mine")
def my_doctor_prompts(user=Depends(verify_jwt)):
    """Prompts to me that I have not answered: the doctor's pop-up."""
    from src.services import doctor_prompts as dp
    sub = str(user.get("sub") or "")
    return {"prompts": dp.my_open_prompts(sub) if len(sub) == 36 else []}


@router.post("/doctor-prompts/{prompt_id}/respond")
def respond_doctor_prompt(prompt_id: int, payload: DoctorPromptReply, user=Depends(verify_jwt)):
    from src.services import doctor_prompts as dp
    out = _prompt_call(dp.respond, prompt_id, str(user.get("sub") or ""), payload.response)
    audit_event("doctor_prompt_answered", {"prompt_id": prompt_id, "response": payload.response},
                actor_id=user.get("sub"), subject_type="doctor_prompt", subject_id=str(prompt_id))
    return out


@router.get("/doctors-today")
async def doctors_today(user=Depends(verify_jwt)):
    """Doctors on seat today for the check-in picker: in a consulting room, on the work clock, or on
    today's roster - and not on leave. Each with their room and how many patients are waiting for them."""
    from src.fin.db import q, tx
    from fastapi.concurrency import run_in_threadpool

    def build():
        with tx() as conn:
            return q(conn, """
                WITH d AS (
                  SELECT s.id::text AS id, s.full_name, s.department, s.specialty, s.user_id
                  FROM royan_staff s
                  WHERE royan_sees_patients(s.id)),   -- doctors only: managers and administrators are not offered (migration 328)
                room AS (SELECT doctor_id::text AS id, room FROM royan_room_assignments WHERE assigned_on=CURRENT_DATE),
                clock AS (SELECT DISTINCT user_id FROM staff_time_sessions WHERE ended_at IS NULL),
                -- signed in to Roy and active in the last few minutes counts as in today
                online AS (SELECT DISTINCT user_id::text AS uid FROM royan_presence_sessions
                           WHERE last_seen_at > now() - make_interval(secs => %s)),
                roster AS (SELECT DISTINCT staff_id::text AS id, MIN(start_time::text) AS starts, MAX(end_time::text) AS ends
                           FROM royan_staff_shifts WHERE shift_date=CURRENT_DATE AND COALESCE(status,'scheduled') <> 'cancelled'
                           GROUP BY 1),
                leave AS (SELECT DISTINCT staff_id::text AS id FROM royan_leave_requests
                          WHERE status='approved' AND CURRENT_DATE BETWEEN start_date AND end_date),
                load AS (SELECT doctor_id::text AS id, COUNT(*) AS waiting FROM royan_encounters
                         WHERE external_source IS NULL AND created_at::date=CURRENT_DATE
                           AND status NOT IN ('discharged','closed','consulting','in_consultation') GROUP BY 1)
,
                -- Item 2.4: the first-visit fee the desk will charge for this doctor - their own fee, else their
                -- specialty's (or the tariff finance linked them to), else General Practice. Same order as consultation_quote.
                gp AS (SELECT s.base_price FROM royan_consultation_tariffs t JOIN royan_service_catalog s ON s.id=t.initial_service_id
                       WHERE t.specialty='General Practice'),
                fee AS (SELECT d.id, f.initial_fee AS own_fee, t.specialty AS fee_specialty, t.base_price AS tariff_fee
                        FROM d LEFT JOIN royan_doctor_consultation_fees f ON f.doctor_id::text = d.id
                        LEFT JOIN LATERAL (SELECT t.specialty, s.base_price FROM royan_consultation_tariffs t
                                           LEFT JOIN royan_service_catalog s ON s.id=t.initial_service_id
                                           WHERE t.is_active AND (t.id=f.tariff_id OR lower(t.specialty)=lower(d.specialty))
                                           ORDER BY (t.id IS NOT DISTINCT FROM f.tariff_id) DESC LIMIT 1) t ON true)
                SELECT d.id, d.full_name, d.department, d.specialty, room.room, (c.user_id IS NOT NULL) AS on_clock,
                       (o.uid IS NOT NULL) AS online,
                       (r.id IS NOT NULL) AS rostered, r.starts, r.ends, (l.id IS NOT NULL) AS on_leave,
                       COALESCE(load.waiting, 0) AS waiting,
                       COALESCE(fee.own_fee, fee.tariff_fee, (SELECT base_price FROM gp)) AS consultation_fee,
                       COALESCE(fee.fee_specialty, 'General Practice') AS fee_specialty, (fee.own_fee IS NOT NULL) AS own_fee
                FROM d LEFT JOIN room ON room.id=d.id LEFT JOIN clock c ON c.user_id=d.user_id
                LEFT JOIN online o ON o.uid=d.user_id::text
                LEFT JOIN roster r ON r.id=d.id LEFT JOIN leave l ON l.id=d.id LEFT JOIN load ON load.id=d.id
                LEFT JOIN fee ON fee.id=d.id
                ORDER BY (room.room IS NULL), (c.user_id IS NULL AND o.uid IS NULL), (r.id IS NULL), d.full_name""",
                     (PRESENCE_STALE_SECONDS,))

    rows = await run_in_threadpool(build)
    for r in rows:
        r["on_seat"] = bool((r["room"] or r["on_clock"] or r["online"] or r["rostered"]) and not r["on_leave"])
    return {"doctors": rows, "on_seat": sum(1 for r in rows if r["on_seat"]), "total": len(rows)}


class DoctorListing(BaseModel):
    listed: Optional[bool] = None   # true / false: an administrator's decision; null: go by the staff record


@router.get("/doctors-listed")
def doctors_listed(user=Depends(require_role("admin", "management", "hr"))):
    """Who was taken off (or put on) the doctors' list by hand, to undo it."""
    from src.fin.db import q, tx
    with tx() as conn:
        return {"staff": q(conn, """SELECT id::text AS id, full_name, designation, department, listed_as_doctor AS listed FROM royan_staff
                                    WHERE listed_as_doctor IS NOT NULL ORDER BY full_name""")}


@router.patch("/doctors/{staff_id}/listed")
def set_doctor_listed(staff_id: str, payload: DoctorListing, user=Depends(require_role("admin", "management", "hr"))):
    """Take a person off the doctors' list (front desk, rota, booking, emergencies) who is not a doctor, or put them back."""
    from src.fin.db import q1, tx
    try:
        uuid.UUID(staff_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Staff member not found")
    with tx() as conn:
        row = q1(conn, "UPDATE royan_staff SET listed_as_doctor = %s WHERE id = %s RETURNING full_name", (payload.listed, staff_id))
    if not row:
        raise HTTPException(status_code=404, detail="Staff member not found")
    audit_event("doctor_listing_set", {"name": row["full_name"], "listed": payload.listed}, actor_id=user.get("sub"),
                subject_type="staff", subject_id=staff_id)
    return {"ok": True}


@router.get("/nurses-online")
async def nurses_online(user=Depends(verify_jwt)):
    """Nurses who can take a patient now - signed in to Roy and active in the last few minutes, or on the work
    clock - and not on leave. The OPD queue's nurse picker offers only these (client walkthrough, 8 Dec 2026)."""
    from src.fin.db import q, tx
    from fastapi.concurrency import run_in_threadpool

    def build():
        with tx() as conn:
            return q(conn, """
                SELECT s.id::text AS id, s.full_name, s.email
                FROM royan_staff s
                WHERE s.role IN ('nurse', 'nursing') AND s.quarantined_at IS NULL AND COALESCE(s.is_active, true)
                  AND (EXISTS (SELECT 1 FROM royan_presence_sessions p WHERE p.user_id::text = s.user_id::text
                               AND p.last_seen_at > now() - make_interval(secs => %s))
                       OR EXISTS (SELECT 1 FROM staff_time_sessions t WHERE t.user_id = s.user_id AND t.ended_at IS NULL))
                  AND NOT EXISTS (SELECT 1 FROM royan_leave_requests l WHERE l.staff_id::text = s.id::text
                                  AND l.status='approved' AND CURRENT_DATE BETWEEN l.start_date AND l.end_date)
                ORDER BY s.full_name""", (PRESENCE_STALE_SECONDS,))

    def mine():
        # who is signed in, and every nurse: the vitals room names whoever takes the vitals (nurses, 23 Dec 2026)
        with tx() as conn:
            me = q(conn, """SELECT id::text AS id, full_name FROM royan_staff WHERE user_id::text = %s AND quarantined_at IS NULL
                             ORDER BY (role IN ('nurse', 'nursing')) DESC LIMIT 1""", (str(user.get("sub") or ""),))
            every = q(conn, """SELECT id::text AS id, full_name FROM royan_staff WHERE role IN ('nurse', 'nursing')
                                AND quarantined_at IS NULL AND COALESCE(is_active, true) AND full_name IS NOT NULL ORDER BY full_name""")
        return (me[0] if me else None), every

    me, every = await run_in_threadpool(mine)
    return {"nurses": await run_in_threadpool(build), "me": me, "all": every}
