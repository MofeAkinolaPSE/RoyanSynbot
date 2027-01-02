"""Rooms and beds: consulting-room assignments, admission requests and their decisions, the inpatient queue.

Moved unchanged out of queue_clinical.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; queue_clinical re-exports everything here, so imports from it keep working."""
from __future__ import annotations

from datetime import datetime, timezone
from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import Optional

from src.cache import invalidate_cache_tags
from src.constants import TABLE_ADMISSION_REQUESTS, TABLE_BEDS, TABLE_ENCOUNTERS, TABLE_INPATIENT_BILL_LINES, TABLE_PATIENTS, TABLE_ROOM_ASSIGNMENTS, TABLE_STAFF, TABLE_WARDS
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt
from src.services.realtime import realtime_hub

from src.routers.queue_clinical import _get_encounter, format_patient_age, logger, router  # noqa: F401


# ── Consulting-room assignment ───────────────────────────────────────────────
#
# "once the doctor registers and signs up, they are assigned a room by the front
# desk... the front desk wants that ability to designate what consulting rooms
# belong to a particular doctor on the ground."
#
# Per day, not per doctor: room allocation follows the shift rota, and
# yesterday's allocation should not silently apply this morning.

class RoomAssignmentCreate(BaseModel):
    doctor_id: str
    room: str = Field(..., min_length=1, max_length=100)
    assigned_on: Optional[str] = None
    notes: Optional[str] = None


@router.get("/room-assignments")
def list_room_assignments(
    assigned_on: Optional[str] = Query(None, description="ISO date; defaults to today"),
    user=Depends(verify_jwt),
):
    """Who is in which consulting room, for a given day."""
    day = assigned_on or datetime.now().date().isoformat()
    try:
        rows = (
            db.table(TABLE_ROOM_ASSIGNMENTS)
            .select("id,doctor_id,room,assigned_on,notes,created_at")
            .eq("assigned_on", day)
            .order("room")
            .execute().data or []
        )
    except Exception:
        return {"assignments": [], "count": 0, "assigned_on": day}

    doctor_ids = [r["doctor_id"] for r in rows if r.get("doctor_id")]
    names: dict = {}
    if doctor_ids:
        try:
            staff = db.table(TABLE_STAFF).select("id,full_name,department").in_("id", doctor_ids).execute()
            names = {x["id"]: x for x in staff.data or []}
        except Exception:
            names = {}
    for r in rows:
        info = names.get(r.get("doctor_id")) or {}
        r["doctor_name"] = info.get("full_name")
        r["department"] = info.get("department")
    return {"assignments": rows, "count": len(rows), "assigned_on": day}


@router.post("/room-assignments", status_code=201)
def assign_room(payload: RoomAssignmentCreate, user=Depends(verify_jwt)):
    """Assign a doctor to a consulting room for a day.

    Re-assigning the same doctor replaces their room rather than adding a
    second one, so a correction is one action instead of delete-then-create.
    A room already taken by someone else that day is rejected outright: two
    doctors in one room sends two patients to the same door.
    """
    day = payload.assigned_on or datetime.now().date().isoformat()
    room = payload.room.strip()

    try:
        clash = (
            db.table(TABLE_ROOM_ASSIGNMENTS)
            .select("id,doctor_id")
            .eq("assigned_on", day)
            .eq("room", room)
            .execute().data or []
        )
    except Exception:
        clash = []
    for c in clash:
        if str(c.get("doctor_id")) != str(payload.doctor_id):
            raise HTTPException(
                status_code=409,
                detail=f"{room} is already assigned to another doctor on {day}.",
            )

    # assigned_by references royan_staff: the assigner's staff record, or none (an admin login without one -
    # passing the login id here broke every assignment made from such an account)
    assigner = None
    try:
        me = db.table(TABLE_STAFF).select("id").eq("user_id", user.get("sub")).limit(1).execute().data
        assigner = me[0]["id"] if me else None
    except Exception:
        assigner = None
    row = {
        "doctor_id": payload.doctor_id,
        "room": room,
        "assigned_on": day,
        "notes": payload.notes or (None if assigner else f"assigned by {user.get('email') or user.get('sub')}"),
        "assigned_by": assigner,
    }
    try:
        existing = (
            db.table(TABLE_ROOM_ASSIGNMENTS)
            .select("id").eq("assigned_on", day).eq("doctor_id", payload.doctor_id)
            .limit(1).execute().data
        )
        if existing:
            db.table(TABLE_ROOM_ASSIGNMENTS).update(
                {"room": room, "notes": payload.notes, "updated_at": datetime.now(timezone.utc).isoformat()}
            ).eq("id", existing[0]["id"]).execute()
            result = {**row, "id": existing[0]["id"]}
        else:
            created = db.table(TABLE_ROOM_ASSIGNMENTS).insert(row).execute()
            result = (created.data or [row])[0]
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Room assignment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not save the room assignment")

    invalidate_cache_tags("queue", "encounters")
    return {"ok": True, "assignment": result}


@router.delete("/room-assignments/{assignment_id}")
def clear_room_assignment(assignment_id: int, user=Depends(verify_jwt)):
    """Free a room — the doctor has gone off shift or moved."""
    try:
        db.table(TABLE_ROOM_ASSIGNMENTS).delete().eq("id", assignment_id).execute()
    except Exception as exc:
        logger.error("Clearing room assignment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not clear the assignment")
    invalidate_cache_tags("queue", "encounters")
    return {"ok": True}


# -- Admission requests -------------------------------------------------------
#
# "when a doctor requests admission for a particular patient, the nurse
# dashboard needs to have a card that pops up that says one patient waiting
# admission."
#
# Kept OFF the encounter status deliberately (see migration 206). The patient
# stays on the clinical queue while the request is open, and a decline has to
# leave them exactly where they were.

class AdmissionRequestCreate(BaseModel):
    ward_preference: Optional[str] = None
    reason: Optional[str] = None
    urgency: str = "routine"


class AdmissionDecision(BaseModel):
    accept: bool
    bed_id: Optional[int] = None
    note: Optional[str] = None


@router.post("/encounters/{encounter_id}/request-admission", status_code=201)
def request_admission(
    encounter_id: int, payload: AdmissionRequestCreate, user=Depends(verify_jwt)
):
    """Doctor asks for a bed. Raises the ticket the nursing board reads."""
    encounter = _get_encounter(encounter_id)
    if encounter["status"] == "discharged":
        raise HTTPException(status_code=409, detail="This patient has already been discharged.")
    in_bed = db.table("royan_beds").select("id,bed_number").eq("current_encounter_id", encounter_id).limit(1).execute().data
    if in_bed:
        raise HTTPException(status_code=409, detail=f"This patient is already admitted (bed {in_bed[0].get('bed_number') or in_bed[0]['id']}).")
    if payload.urgency not in ("routine", "urgent", "immediate"):
        raise HTTPException(status_code=422, detail="urgency must be routine, urgent or immediate")

    existing = (
        db.table(TABLE_ADMISSION_REQUESTS).select("id")
        .eq("encounter_id", encounter_id).eq("status", "pending").limit(1).execute().data
    )
    if existing:
        # Not an error: the doctor pressed it twice, or a colleague already
        # asked. Returning the open ticket beats a 409 nobody can act on.
        return {"ok": True, "already_requested": True, "request_id": existing[0]["id"]}

    row = {
        "encounter_id": encounter_id,
        "patient_id": encounter["patient_id"],
        "requested_by": user.get("sub"),
        "ward_preference": payload.ward_preference,
        "reason": payload.reason,
        "urgency": payload.urgency,
    }
    try:
        created = db.table(TABLE_ADMISSION_REQUESTS).insert(row).execute()
    except Exception as exc:
        logger.error("Admission request failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not raise the admission request")

    audit_event(
        "admission_requested",
        {"encounter_id": encounter_id, "urgency": payload.urgency},
        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id),
    )
    invalidate_cache_tags("queue", "encounters", "hospital")
    realtime_hub.publish("encounter_updates", {
        "event": "admission_requested",
        "encounter_id": encounter_id,
        "urgency": payload.urgency,
    })
    return {"ok": True, "request": (created.data or [row])[0]}


def _open_emergencies(encounter_ids: list) -> dict:
    """{encounter id: its emergency, while it is open}"""
    if not encounter_ids:
        return {}
    try:
        from src.fin.db import q, tx
        with tx() as conn:
            return {r["encounter_id"]: r["id"] for r in q(conn, "SELECT id, encounter_id FROM royan_emergencies WHERE closed_at IS NULL AND encounter_id = ANY(%s)", (list(encounter_ids),))}
    except Exception as exc:
        logger.warning("Open emergencies lookup failed: %s", exc)
        return {}


@router.get("/admission-requests")
def list_admission_requests(status: str = Query("pending"), user=Depends(verify_jwt)):
    """The nursing admission board."""
    if status == "pending":
        from src.services.admission_requests import settle_safely
        settle_safely()
    try:
        rows = (
            db.table(TABLE_ADMISSION_REQUESTS)
            .select("id,encounter_id,patient_id,requested_by,requested_at,ward_preference,"
                    "reason,urgency,status,decided_at,decision_note,bed_id")
            .eq("status", status)
            .order("requested_at")
            .limit(100).execute().data or []
        )
    except Exception:
        return {"requests": [], "count": 0}

    pids = list({r["patient_id"] for r in rows if r.get("patient_id")})
    pmap = {}
    if pids:
        try:
            pts = (
                db.table(TABLE_PATIENTS)
                .select("id,mrn,first_name,last_name,date_of_birth,gender")
                .in_("id", pids).execute()
            )
            pmap = {x["id"]: x for x in pts.data or []}
        except Exception:
            pmap = {}

    eids = list({r["encounter_id"] for r in rows if r.get("encounter_id")})
    emap = {}
    if eids:
        try:
            encs = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,queue_number,department,chief_complaint,status")
                .in_("id", eids).execute()
            )
            emap = {x["id"]: x for x in encs.data or []}
        except Exception:
            emap = {}

    emergencies = _open_emergencies(eids)
    for r in rows:
        pt = pmap.get(r.get("patient_id")) or {}
        enc = emap.get(r.get("encounter_id")) or {}
        r["emergency_id"] = emergencies.get(r.get("encounter_id"))
        r["patient_name"] = ("%s %s" % (pt.get("first_name", ""), pt.get("last_name", ""))).strip() or None
        r["patient_mrn"] = pt.get("mrn")
        r["age_display"] = format_patient_age(pt.get("date_of_birth"))
        r["gender"] = pt.get("gender")
        r["queue_number"] = enc.get("queue_number")
        r["department"] = enc.get("department")
        r["chief_complaint"] = enc.get("chief_complaint")
        r["encounter_status"] = enc.get("status")
    if status == "pending":      # a visit that is over is not waiting for a bed; an open emergency is at the top
        rows = [r for r in rows if r["encounter_status"] not in ("discharged", "closed", "cancelled")]
        rows.sort(key=lambda r: r["emergency_id"] is None)

    return {"requests": rows, "count": len(rows)}


@router.get("/not-admitted")
def list_not_admitted(user=Depends(verify_jwt)):
    """Visits marked Inpatient, Emergency or Day case with no bed, no open emergency and no admission request waiting
    (client, 2 Jan 2027): Wards & Beds lists them until each is given a bed or put back to outpatient."""
    from src.fin.db import tx
    from src.services.care_setting import not_admitted
    with tx() as conn:
        rows = not_admitted(conn)
    return {"visits": rows, "count": len(rows)}


class BackToOutpatient(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


@router.post("/encounters/{encounter_id}/back-to-outpatient")
def back_to_outpatient(encounter_id: int, payload: BackToOutpatient,
                       user=Depends(require_role("admin", "management", "matron", "nurse", "doctor", "pharmacist", "receptionist"))):
    """A visit marked Inpatient (or Emergency, Day case) with no bed is an outpatient's (client, 2 Jan 2027: two outpatients
    showed Admitted at the pharmacy, their drugs held off the cashier's bills as if on a ward bill). It goes back to
    outpatient: a pending admission request is cancelled, and what was ordered and not billed goes to the cashier."""
    from src.fin.db import ex, q1, tx
    with tx() as conn:
        e = q1(conn, "SELECT id, encounter_type, status, external_source FROM royan_encounters WHERE id = %s FOR UPDATE", (encounter_id,))
        if not e:
            raise HTTPException(status_code=404, detail="Visit not found")
        if q1(conn, "SELECT 1 FROM royan_beds WHERE current_encounter_id = %s", (encounter_id,)):
            raise HTTPException(status_code=409, detail="This patient is in a bed. To end the stay, discharge them from Wards & Beds.")
        if q1(conn, "SELECT 1 FROM royan_emergencies WHERE encounter_id = %s AND closed_at IS NULL", (encounter_id,)):
            raise HTTPException(status_code=409, detail="This is an open emergency. Close it on the Emergency board, choosing how it ended.")
        if e["external_source"] or e["status"] in ("discharged", "cancelled"):
            raise HTTPException(status_code=409, detail="This visit is closed.")
        was = e["encounter_type"] or "outpatient"
        ex(conn, "UPDATE royan_encounters SET encounter_type = 'outpatient', updated_at = now() WHERE id = %s", (encounter_id,))
        from src.services.care_setting import unopen_prescriptions
        unopen_prescriptions(conn, encounter_id)       # ward prescriptions nothing was given of: ordinary ones, signed for at the pharmacy
        ex(conn, """UPDATE royan_admission_requests SET status = 'cancelled', decided_at = now(), decided_by = %s, decision_note = %s, updated_at = now()
                    WHERE encounter_id = %s AND status = 'pending'""", (user.get("sub"), f"Not admitted: {payload.reason.strip()}"[:500], encounter_id))
    billed = {}
    if was != "outpatient":
        try:     # what was held as if on a ward bill now goes to the cashier, as for any outpatient
            from src.services import stage_billing
            billed = stage_billing.bill_orders(encounter_id, user) or {}
        except Exception:
            logger.exception("Billing the orders of visit %s after it went back to outpatient failed", encounter_id)
    audit_event("visit_back_to_outpatient", {"was": was, "reason": payload.reason.strip()}, actor_id=user.get("sub"),
                subject_type="encounter", subject_id=str(encounter_id))
    invalidate_cache_tags("queue", "encounters", "hospital", "pharmacy")
    realtime_hub.publish("encounter_updates", {"event": "encounter_updated", "encounter_id": encounter_id})
    return {"ok": True, "was": was, "bills": [b.get("bill_number") for b in (billed.get("bills") or []) if isinstance(b, dict)]}


@router.post("/admission-requests/{request_id}/decision")
def decide_admission_request(
    request_id: int, payload: AdmissionDecision, user=Depends(verify_jwt)
):
    """Nurse admits the patient to a bed, or declines with a reason.

    Accepting also occupies the bed in the same call, so the ward board and the
    admission board cannot disagree about where the patient is.
    """
    found = db.table(TABLE_ADMISSION_REQUESTS).select("*").eq("id", request_id).limit(1).execute().data
    if not found:
        raise HTTPException(status_code=404, detail="Admission request not found")
    req = found[0]
    if req["status"] != "pending":
        raise HTTPException(status_code=409, detail="This request was already %s." % req["status"])
    if payload.accept and not payload.bed_id:
        # Item 3.5: admitting without a bed left the patient admitted to nowhere - off the card, never on the IPD queue.
        raise HTTPException(status_code=422, detail="Choose a bed to admit the patient. The request stays open until a bed is free.")

    decision = "admitted" if payload.accept else "declined"
    now = datetime.now(timezone.utc).isoformat()
    update = {
        "status": decision,
        "decided_by": user.get("sub"),
        "decided_at": now,
        "decision_note": payload.note,
        "updated_at": now,
    }

    if payload.accept and payload.bed_id:
        bed = db.table("royan_beds").select("id,ward_id,status,current_patient_id").eq("id", payload.bed_id).limit(1).execute().data
        if not bed:
            raise HTTPException(status_code=404, detail="That bed does not exist")
        occupant = bed[0].get("current_patient_id")
        if occupant and str(occupant) != str(req["patient_id"]):
            raise HTTPException(status_code=409, detail="That bed is already occupied.")
        bed_ward_id = bed[0].get("ward_id")
        enc_id = req.get("encounter_id")
        db.table("royan_beds").update({
            "status": "occupied",
            "current_patient_id": req["patient_id"],
            # Carry the doctor's open encounter onto the bed so the IPD panel has a
            # record to write against the moment the patient lands on the ward.
            "current_encounter_id": enc_id,
            "admitted_at": now,
        }).eq("id", payload.bed_id).execute()
        # Link that encounter to the bed/ward, so the stay, the charge and the
        # queue all agree on where the patient is — and so the OPD queue, which
        # now excludes bedded patients, moves them to IPD in one step.
        if enc_id:
            try:
                db.table(TABLE_ENCOUNTERS).update(
                    {"bed_id": payload.bed_id, "ward_id": bed_ward_id, "encounter_type": "inpatient", "results_plan": None}
                ).eq("id", enc_id).execute()
            except Exception as exc:
                logger.warning("Could not link encounter %s to bed %s: %s", enc_id, payload.bed_id, exc)
        update["bed_id"] = payload.bed_id

    if not payload.accept and req.get("encounter_id"):
        # Declined: back on the OPD queue. Left as 'inpatient' with no bed, the patient was on neither queue.
        db.table(TABLE_ENCOUNTERS).update({"encounter_type": "outpatient"}).eq("id", req["encounter_id"]).execute()

    db.table(TABLE_ADMISSION_REQUESTS).update(update).eq("id", request_id).execute()

    audit_event(
        "admission_%s" % decision,
        {"request_id": request_id, "bed_id": payload.bed_id, "note": payload.note},
        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(req["encounter_id"]),
    )
    invalidate_cache_tags("queue", "encounters", "hospital", "wards")
    return {"ok": True, "status": decision}


# -- The inpatient queue ------------------------------------------------------
#
# "let's add it to the queue and flow so staff can alternate between both
# queues... OPD and IPD... and the IPD would be designed just like the OPD queue
# with all the information about the patient easily accessible through the work
# panel."
#
# AN INPATIENT IS SOMEONE IN A BED
# --------------------------------
# Not "encounter_type = inpatient". That field is set at registration and never
# corrected, so it says what someone INTENDED, not where the patient is: an
# outpatient admitted after a bad result keeps encounter_type 'outpatient', and
# an inpatient encounter that was never given a bed would appear on a ward round
# for a patient who went home. Occupancy of royan_beds is the fact on the
# ground, and it is also what drives the room charge, so the queue and the bill
# cannot disagree about who is admitted.

@router.get("/inpatients")
def list_inpatients(user=Depends(verify_jwt)):
    """Everyone currently in a bed, with where they are and what they have run up."""
    try:
        beds = (
            db.table(TABLE_BEDS)
            .select("id,ward_id,room_id,bed_number,admitted_at,current_patient_id,current_encounter_id,notes")
            # This wrapper spells IS NOT NULL as is_(col, <anything non-null>);
            # .not_.is_() is not supported and fails at runtime.
            .is_("current_patient_id", "not.null")
            .execute().data or []
        )
    except Exception as exc:
        logger.warning("Inpatient queue lookup failed: %s", exc)
        return {"inpatients": [], "count": 0}

    if not beds:
        return {"inpatients": [], "count": 0}

    ward_map, room_map, patient_map, enc_map = {}, {}, {}, {}

    ward_ids = list({b["ward_id"] for b in beds if b.get("ward_id")})
    if ward_ids:
        try:
            rows = db.table(TABLE_WARDS).select("id,name,daily_rate").in_("id", ward_ids).execute()
            ward_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    room_ids = list({b["room_id"] for b in beds if b.get("room_id")})
    if room_ids:
        try:
            rows = db.table("royan_rooms").select("id,name,daily_rate").in_("id", room_ids).execute()
            room_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    pids = list({b["current_patient_id"] for b in beds if b.get("current_patient_id")})
    if pids:
        try:
            rows = (
                db.table(TABLE_PATIENTS)
                .select("id,mrn,first_name,last_name,date_of_birth,gender,phone")
                .in_("id", pids).execute()
            )
            patient_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    eids = list({b["current_encounter_id"] for b in beds if b.get("current_encounter_id")})
    if eids:
        try:
            rows = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,status,department,chief_complaint,queue_number,created_at,"
                        "payer_type,membership_id,doctor_id,consulting_doctor")
                .in_("id", eids).execute()
            )
            enc_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    # Ad-hoc charges, one query for the whole ward rather than per patient.
    charge_totals = {}
    if eids:
        try:
            rows = (
                db.table(TABLE_INPATIENT_BILL_LINES)
                .select("encounter_id,total").in_("encounter_id", eids).execute().data or []
            )
            for r in rows:
                eid = r.get("encounter_id")
                charge_totals[eid] = charge_totals.get(eid, 0.0) + float(r.get("total") or 0)
        except Exception:
            charge_totals = {}

    now = datetime.now(timezone.utc)
    emergencies = _open_emergencies(eids)
    try:      # carried over from Hope: the bed's own time is when they were confirmed here
        from src.services.hope_inpatients import first_admitted
        came_in = first_admitted([int(i) for i in eids if i])
    except Exception:
        came_in = {}
    try:      # the daily nursing fee, worked out from the nights like the room
        from src.services.stay_services import nursing_so_far
        nursing = nursing_so_far([int(i) for i in eids if i])
    except Exception as exc:
        logger.warning("Nursing fee on the inpatient list failed: %s", exc)
        nursing = {}
    out = []
    from src.services.stay_billing import nights_between
    for b in beds:
        pt = patient_map.get(b.get("current_patient_id")) or {}
        enc = enc_map.get(b.get("current_encounter_id")) or {}
        ward = ward_map.get(b.get("ward_id")) or {}
        room = room_map.get(b.get("room_id")) or {}

        nights, room_total = 0, 0.0
        rate = float(room.get("daily_rate") or ward.get("daily_rate") or 0)
        if b.get("admitted_at"):
            try:
                adm = datetime.fromisoformat(str(b["admitted_at"]).replace("Z", "+00:00"))
                if adm.tzinfo is None:
                    adm = adm.replace(tzinfo=timezone.utc)
                # night one counts at once, the next at 12 noon
                nights = nights_between(adm, now)
                room_total = round(rate * nights, 2)
            except (ValueError, TypeError):
                pass

        adhoc = round(charge_totals.get(b.get("current_encounter_id"), 0.0) + nursing.get(b.get("current_encounter_id"), 0.0), 2)

        out.append({
            "bed_id": b["id"],
            "ward_id": b.get("ward_id"),
            "encounter_id": b.get("current_encounter_id"),
            "emergency_id": emergencies.get(b.get("current_encounter_id")),
            "patient_id": b.get("current_patient_id"),
            "patient_name": ("%s %s" % (pt.get("first_name", ""), pt.get("last_name", ""))).strip() or None,
            "mrn": pt.get("mrn"),
            "age_display": format_patient_age(pt.get("date_of_birth")),
            "gender": pt.get("gender"),
            "ward_name": ward.get("name"),
            "room_name": room.get("name"),
            "bed_number": b.get("bed_number"),
            "admitted_at": b.get("admitted_at"),
            "hope_admitted_at": came_in.get(b.get("current_encounter_id")),
            "stay_nights": max(nights, (now.date() - datetime.fromisoformat(came_in[b["current_encounter_id"]]).date()).days)
                           if came_in.get(b.get("current_encounter_id")) else nights,
            "nights": nights,
            "daily_rate": rate,
            "room_charges": room_total,
            "other_charges": adhoc,
            "running_total": round(room_total + adhoc, 2),
            # Flagged rather than hidden: an unpriced ward bills nothing for the
            # bed, and the ward round is where somebody would notice.
            "needs_rate": rate <= 0,
            "status": enc.get("status"),
            "department": enc.get("department"),
            "chief_complaint": enc.get("chief_complaint"),
            "queue_number": enc.get("queue_number"),
            "payer_type": enc.get("payer_type"),
            "membership_id": enc.get("membership_id"),
            "doctor_id": enc.get("doctor_id"),
            "consulting_doctor": enc.get("consulting_doctor"),
            # A bed still held by a discharged encounter is a real problem: the
            # bed shows unavailable and the charge keeps running.
            "encounter_closed": enc.get("status") == "discharged",
        })

    from src.services.who_pays import attach as _who_pays
    _who_pays(out)
    out.sort(key=lambda r: (r.get("ward_name") or "", r.get("room_name") or "", r.get("bed_number") or ""))
    return {
        "inpatients": out,
        "count": len(out),
        "running_total": round(sum(r["running_total"] for r in out), 2),
        "unpriced": sum(1 for r in out if r["needs_rate"]),
        "stale_beds": sum(1 for r in out if r["encounter_closed"]),
    }
