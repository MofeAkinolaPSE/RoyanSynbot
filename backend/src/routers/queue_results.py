"""Waiting for a result (client, 17 Dec 2026): the patient called back, the doctor ready to review, the plan, the returns list.

Moved unchanged out of queue_clinical.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; queue_clinical re-exports everything here, so imports from it keep working."""
from __future__ import annotations

from datetime import datetime, timezone
from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field
from typing import Literal, Optional

from src.cache import invalidate_cache_tags
from src.constants import TABLE_ENCOUNTERS, TABLE_PATIENTS
from src.db import audit_event, db
from src.middleware import verify_jwt
from src.services.realtime import realtime_hub

from src.routers.queue_clinical import CallPatientRequest, PRE_DOCTOR_STATUSES, _enrich_encounters, _get_encounter, _hold_until_paid, logger, router  # noqa: F401


# ── Waiting for a result (client, 17 Dec 2026) ──────────────────────────────────────────────────────────────────────
# The patient keeps the same visit and the same number. Waiting in the hospital: they stay on the queue, the doctor reads
# the result and calls them in (the board shows it), nothing more is charged. Gone home: the visit waits under "Coming
# back for results"; when they arrive the desk presses one button and they are on the queue again. Another day, the
# result review is charged; the same day, nothing.

@router.post("/encounters/{encounter_id}/results-call")
def call_for_results(encounter_id: int, payload: CallPatientRequest, user=Depends(verify_jwt)):
    """The doctor has read the result and will see the patient now: it shows on the queue and on the waiting-room board."""
    enc = _get_encounter(encounter_id)
    if enc["status"] not in ("awaiting_results", "lab_ordered"):
        raise HTTPException(status_code=409, detail="This patient is not waiting for a result")
    if enc.get("results_plan") == "returning":
        raise HTTPException(status_code=409, detail="This patient went home and has not come back yet - the front desk marks them as back when they arrive")
    _hold_until_paid(enc)
    up = {"results_called_at": datetime.now(timezone.utc).isoformat(), "results_called_by": user.get("sub")}
    if payload.room:
        up["consulting_room"] = payload.room
    db.table(TABLE_ENCOUNTERS).update(up).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("patient_called_for_results", {"room": payload.room}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    name = _enrich_encounters([enc])[0].get("patient_name")
    realtime_hub.publish("encounter_updates", {
        "event": "results_called", "encounter_id": encounter_id, "queue_number": enc.get("queue_number"), "patient_name": name,
        "room": payload.room or enc.get("consulting_room"), "doctor": enc.get("consulting_doctor"),
    })
    return {"ok": True, "encounter_id": encounter_id, "room": payload.room or enc.get("consulting_room")}


class ReadyToReview(BaseModel):
    room: Optional[str] = None
    test: Optional[str] = Field(None, max_length=200)


@router.post("/encounters/{encounter_id}/results-ready")
def doctor_ready_for_results(encounter_id: int, payload: ReadyToReview, user=Depends(verify_jwt)):
    """The doctor has the result and wants the patient (client, 17 Dec 2026). Waiting in the hospital: called in on the
    board. Gone home, or the visit is over: the front desk rings them. The front desk is told either way."""
    from src.fin.db import q as _q, tx as _tx
    from src.routers.requisitions import _name
    from src.services.staff_workspace import notify
    enc = _get_encounter(encounter_id)
    row = _enrich_encounters([dict(enc)])[0]
    here = enc["status"] in ("awaiting_results", "lab_ordered") and enc.get("results_plan") != "returning"
    if here:
        call_for_results(encounter_id, CallPatientRequest(room=payload.room), user)
    elif enc.get("results_plan") == "returning" and enc["status"] != "discharged":
        db.table(TABLE_ENCOUNTERS).update({"results_called_at": datetime.now(timezone.utc).isoformat(), "results_called_by": user.get("sub")}).eq("id", encounter_id).execute()
        invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    doctor, patient = _name(user), row.get("patient_name") or "the patient"
    room = payload.room or enc.get("consulting_room")
    phone = (db.table(TABLE_PATIENTS).select("phone").eq("id", enc["patient_id"]).limit(1).execute().data or [{}])[0].get("phone") if enc.get("patient_id") else None
    title = f"{doctor} is ready to review {payload.test or 'the result'} with {patient}"
    body = (f"Send {patient} in{f' to {room}' if room else ''}." if here else f"Ring {patient}{f' on {phone}' if phone else ''} and ask them to come in."
            if enc["status"] in ("discharged", "awaiting_results", "lab_ordered") else f"{patient} is still on a visit today.")
    with _tx() as conn:
        desk = [str(r["id"]) for r in _q(conn, "SELECT id FROM royan_users WHERE is_active AND 'receptionist' = ANY(roles)")]
        told = notify(conn, desk, "results_ready", "action", title, body, link_type="url", link_id="/hospital/front-desk", actor=user.get("sub"))
    audit_event("doctor_ready_for_results", {"test": payload.test, "called_in": here}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("workspace_updates", {"event": "notification", "users": desk})
    realtime_hub.publish("encounter_updates", {"event": "doctor_ready", "encounter_id": encounter_id, "title": title, "body": body, "phone": phone})
    return {"ok": True, "called_in": here, "phone": phone, "told": told}


class ResultsPlan(BaseModel):
    plan: Literal["waiting", "returning"]


@router.post("/encounters/{encounter_id}/results-plan")
def set_results_plan(encounter_id: int, payload: ResultsPlan, user=Depends(verify_jwt)):
    """A patient waiting for a result decides to go home and come back for it (or to wait after all)."""
    enc = _get_encounter(encounter_id)
    if enc["status"] not in ("lab_ordered", "awaiting_results"):
        raise HTTPException(status_code=409, detail="This patient is not waiting for a result")
    if payload.plan == "waiting" and enc.get("results_plan") == "returning":
        return results_return(encounter_id, user)
    db.table(TABLE_ENCOUNTERS).update({"results_plan": payload.plan, "review_after_results": True, "results_called_at": None}).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("results_plan_set", {"plan": payload.plan}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {"event": "results_plan", "encounter_id": encounter_id, "queue_number": enc.get("queue_number")})
    return {"ok": True, "encounter_id": encounter_id, "plan": payload.plan}


@router.get("/results-returns")
def list_results_returns(user=Depends(verify_jwt)):
    """Patients who went home to come back for a result: is it out yet, and their phone number to tell them."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """
            SELECT e.id, e.queue_number, e.status, e.created_at, e.consulting_doctor, e.results_called_at, p.id AS patient_id, p.mrn, p.phone,
                   trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name,
                   (e.created_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date AS same_day,
                   (SELECT string_agg(o.test_name, ', ' ORDER BY o.id) FROM royan_lab_orders o WHERE o.encounter_id = e.id
                     AND o.status NOT IN ('resulted','sent_out','cancelled')) AS labs_out,
                   (SELECT string_agg(o.test_name, ', ' ORDER BY o.id) FROM royan_radiology_orders o WHERE o.encounter_id = e.id
                     AND o.status NOT IN ('reported','completed','cancelled')) AS scans_out
            FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
            WHERE e.results_plan = 'returning' AND e.status <> 'discharged' AND e.external_source IS NULL
            ORDER BY (e.results_called_at IS NOT NULL) DESC, (e.status = 'awaiting_results') DESC, e.created_at DESC LIMIT 200""")
    for r in rows:
        r["still_out"] = ", ".join(x for x in (r.pop("labs_out"), r.pop("scans_out")) if x) or None
        r["ready"] = not r["still_out"]
    return {"visits": rows, "count": len(rows), "ready": sum(1 for r in rows if r["ready"])}


@router.post("/encounters/{encounter_id}/results-return")
def results_return(encounter_id: int, user=Depends(verify_jwt)):
    """The patient is back for the result: the same visit goes on, on today's queue. On another day than the visit the
    result review is billed (never a new consultation); the same day nothing is charged."""
    from zoneinfo import ZoneInfo
    enc = _get_encounter(encounter_id)
    if enc.get("results_plan") != "returning" or enc["status"] == "discharged":
        raise HTTPException(status_code=409, detail="This visit is not waiting for the patient to come back")
    lagos = ZoneInfo("Africa/Lagos")
    today = datetime.now(lagos).date()
    other_day = datetime.fromisoformat(str(enc["created_at"]).replace("Z", "+00:00")).astimezone(lagos).date() != today
    number = enc.get("queue_number") or ""
    up = {"results_plan": "waiting", "review_after_results": True, "results_called_at": None, "results_returned_at": datetime.now(timezone.utc).isoformat()}
    if other_day and number and not number.endswith("R"):
        up["queue_number"] = number = f"{number}R"        # today has its own OPD-003: the returning one reads OPD-003R
    db.table(TABLE_ENCOUNTERS).update(up).eq("id", encounter_id).execute()
    bill = None
    if other_day and enc["status"] not in PRE_DOCTOR_STATUSES:       # not seen yet: the consultation they paid for is still to come
        from src.services import stage_billing
        try:
            bill = (stage_billing.bill_result_review(encounter_id, user, today.isoformat()) or {}).get("bill")
        except Exception as exc:
            logger.exception("Result review bill failed for encounter %s: %s", encounter_id, exc)
            bill = {"error": "The result review could not be billed - the cashier can raise it from the visit."}
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("patient_back_for_results", {"other_day": other_day, "bill": (bill or {}).get("bill_number")}, actor_id=user.get("sub"),
                subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {"event": "back_for_results", "encounter_id": encounter_id, "queue_number": number})
    return {"ok": True, "encounter_id": encounter_id, "queue_number": number, "other_day": other_day, "bill": bill}
