"""Going home: the discharge summary (draft and PDF) and the discharge itself, after the note, the summary and the bill.

Moved unchanged out of queue_clinical.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; queue_clinical re-exports everything here, so imports from it keep working."""
from __future__ import annotations

from datetime import datetime, timezone
from fastapi import Depends, HTTPException
from typing import Optional

from src.cache import invalidate_cache_tags
from src.constants import TABLE_APPOINTMENTS, TABLE_ENCOUNTERS, TABLE_ENCOUNTER_NOTES
from src.db import audit_event, db
from src.middleware import verify_jwt
from src.services.realtime import realtime_hub

from src.routers.queue_clinical import DischargeRequest, _assert_transition, _get_encounter, _outstanding_by_encounter, logger, router  # noqa: F401


@router.get("/encounters/{encounter_id}/discharge-summary/draft")
def discharge_summary_draft(encounter_id: int, disposition: Optional[str] = None, user=Depends(verify_jwt)):
    """Item 4.4: the discharge summary written out from the visit, for the doctor to edit (or ignore)."""
    from src.services import discharge_summary as ds
    try:
        return ds.draft(encounter_id, disposition)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/encounters/{encounter_id}/discharge-summary/pdf")
def discharge_summary_pdf(encounter_id: int, user=Depends(verify_jwt)):
    """The saved discharge summary on the letterhead, to print or hand to the patient."""
    from fastapi.responses import Response
    from src.services import discharge_summary as ds
    try:
        body, name = ds.pdf(encounter_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return Response(body, media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="{name}"'})


def assert_summary_finished(text: Optional[str]) -> None:
    """A drafted summary still carrying its [to complete] gaps is not saved: the doctor fills them in or deletes them."""
    from src.services.discharge_summary import unfinished
    if unfinished(text):
        raise HTTPException(status_code=422, detail="The discharge summary still has [to complete] gaps - fill them in (condition at discharge, follow-up) or remove them.")


@router.post("/encounters/{encounter_id}/discharge")
def discharge_encounter(encounter_id: int, payload: DischargeRequest, user=Depends(verify_jwt)):
    encounter = _get_encounter(encounter_id)
    # A patient in a bed can go home from any step: the ward moves back and forth between them all stay (client, 17 Dec 2026)
    if not encounter.get("bed_id") or encounter["status"] == "discharged":
        _assert_transition(encounter["status"], "discharged")
    assert_summary_finished(payload.discharge_summary)

    has_note = db.table(TABLE_ENCOUNTER_NOTES).select("id").eq("encounter_id", encounter_id).limit(1).execute().data
    if not has_note:             # the doctor's own sheet, scanned, is the note
        has_note = db.table("royan_patient_documents").select("id").eq("encounter_id", encounter_id).eq("kind", "physician_note").is_("removed_at", None).limit(1).execute().data
    if not has_note:
        raise HTTPException(status_code=422, detail="At least one clinical note is required before discharge.")
    from src.services.emergency import settle
    settle(encounter_id, user)
    if encounter.get("bed_id"):   # admitted: the nights and what the ward used are billed before the visit closes
        from src.services.stay_billing import bill_stay
        bill_stay(encounter_id, user)
    owed = _outstanding_by_encounter([encounter_id]).get(encounter_id, 0.0)
    if owed > 0.009 and not encounter.get("bed_id"):
        from src.services.stay_billing import voided_hint
        raise HTTPException(status_code=409, detail=f"₦{owed:,.2f} is still unpaid on this visit - the patient pays at the cashier before discharge.{voided_hint(encounter_id)}")
    if owed > 0.009:      # in a bed: the bed is freed, the bills stay and the patient waits on Awaiting payment (client, 28 Dec 2026)
        from src.services.stay_billing import left_owing
        left_owing(encounter_id, owed, user)

    now = datetime.now(timezone.utc).isoformat()
    updates = {
        "status": "discharged",
        "discharge_summary": payload.discharge_summary,
        "discharge_by": user.get("sub") or "system",
        "discharge_at": now,
    }
    db.table(TABLE_ENCOUNTERS).update(updates).eq("id", encounter_id).execute()
    if encounter.get("bed_id"):      # the bed goes with them, as it does when the ward discharges
        db.table("royan_beds").update({"status": "available", "current_patient_id": None, "current_encounter_id": None,
                                       "admitted_at": None}).eq("current_encounter_id", encounter_id).execute()
        try:
            from src.services.hope_inpatients import close_stay
            close_stay(encounter_id)
        except Exception as exc:
            logger.warning("Closing the Hope stay of encounter %s failed: %s", encounter_id, exc)
        invalidate_cache_tags("hospital", "wards", "queue")
    audit_event("encounter_discharged", {"summary_len": len(payload.discharge_summary)}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "encounter_discharged",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "department": encounter.get("department"),
    })

    # If this encounter was opened from an appointment arrival (see
    # appointments.py's mark_arrived), that appointment is still sitting in
    # "arrived" — nothing ever moved it forward, so it lingered on the
    # calendar/appointments list indefinitely even after the visit was
    # actually done. Close the loop: a completed visit completes the booking
    # that brought the patient in.
    try:
        linked = (
            db.table(TABLE_APPOINTMENTS)
            .select("id,status")
            .eq("encounter_id", encounter_id)
            .in_("status", ["arrived", "booked", "confirmed"])
            .execute()
        ).data or []
        for appt in linked:
            db.table(TABLE_APPOINTMENTS).update({"status": "completed"}).eq("id", appt["id"]).execute()
            audit_event("appointment_completed", {"reason": "encounter_discharged"}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appt["id"]))
            realtime_hub.publish("appointment_updates", {
                "event": "appointment_completed",
                "appointment_id": appt["id"],
            })
    except Exception as exc:
        logger.warning("Auto-completing linked appointment failed for encounter %s: %s", encounter_id, exc)

    return {"ok": True, "encounter_id": encounter_id, "status": "discharged", "discharged_at": now, "owed": round(owed, 2) if owed > 0.009 else 0.0}
