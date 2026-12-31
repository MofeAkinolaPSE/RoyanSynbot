"""
Wards & Beds Router — RoyanHealth / Royan Hospital
=====================================================
Manages ward configuration and real-time bed occupancy.

Endpoints:
  GET  /wards                           – List all wards with occupancy summary
  POST /wards                           – Create a new ward (admin)
  GET  /wards/{ward_id}/beds            – List beds in a ward
  POST /wards/{ward_id}/beds            – Add a bed to a ward (admin)
  POST /wards/{ward_id}/beds/{bed_id}/admit    – Admit patient to bed
  POST /wards/{ward_id}/beds/{bed_id}/discharge – Free a bed
  PATCH /wards/{ward_id}/beds/{bed_id}/status  – Set bed to available/reserved/maintenance
  GET  /wards/occupancy                 – Aggregated bed occupancy view
  GET  /wards/carry-over                – Patients on the ward in Hope, waiting to be confirmed here (go-live)
  POST /wards/carry-over/{stay_id}/confirm | gone-home | undo
"""
from __future__ import annotations

import logging
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from src.db import db, audit_event
from src.middleware import verify_jwt, require_role
from src.services.event_service import emit_clinical_event
from src.constants import TABLE_WARDS, TABLE_BEDS, TABLE_ENCOUNTERS, TABLE_PATIENTS, TABLE_BILLING

logger = logging.getLogger(__name__)


def _natural_sort_key(bed_number: object):
    """Sort key that treats embedded digit runs as numbers, not characters —
    bed_number is a text column, so a plain ORDER BY sorts lexicographically
    ("1", "10", "2", "3", ...) instead of numerically. Splits "10" into
    [10] and "ICU-2" into ["icu-", 2] so mixed alphanumeric bed labels still
    compare consistently within a ward."""
    s = str(bed_number or "")
    return [int(chunk) if chunk.isdigit() else chunk.lower() for chunk in re.split(r"(\d+)", s)]


def _sort_beds_naturally(beds: list) -> list:
    """Room first, then bed number, both naturally.

    Sorting on bed_number alone put Room101 bed 1 next to Room108 bed 1 and
    scattered each room's beds through the list. Rooms are how staff navigate a
    ward, so they group first. Natural ordering on both keeps Room2 before
    Room10 and bed 2 before bed 10 — plain string sort gets each of those
    backwards.

    Run AFTER _enrich_bed_rooms, which is what puts room_name on the row.
    """
    try:
        return sorted(
            beds,
            key=lambda b: (
                _natural_sort_key(b.get("room_name") or "￿"),  # unroomed last
                _natural_sort_key(b.get("bed_number")),
            ),
        )
    except TypeError:
        # Mixed key shapes that don't compare (rare) — fall back to the
        # original (already lexicographically-ordered) sequence rather than
        # raising and breaking the endpoint.
        return beds

router = APIRouter(prefix="/wards", tags=["Wards & Beds"])

WARD_TYPES = {"general", "surgical", "icu", "maternity", "paediatric", "isolation", "emergency", "private"}
BED_TYPES  = {"standard", "icu", "isolation", "maternity", "recovery"}
BED_STATUSES = {"available", "occupied", "reserved", "maintenance"}
# The department of a visit is one of a fixed list (royan_encounters_department_check), so it cannot be the ward's own
# name: "First Floor" was refused and the patient could not be admitted. The ward is on the visit as ward_id.
INPATIENT_DEPARTMENT = "Inpatient Ward"


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class WardCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    ward_type: str
    floor: Optional[str] = None
    total_beds: int = Field(0, ge=0)
    description: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class BedCreate(BaseModel):
    bed_number: str = Field(..., min_length=1, max_length=20)
    bed_type: str = "standard"
    notes: Optional[str] = None


class AdmitRequest(BaseModel):
    patient_id: int
    encounter_id: Optional[int] = None
    notes: Optional[str] = None


class BedStatusUpdate(BaseModel):
    status: str
    notes: Optional[str] = None


class BedDischargeRequest(BaseModel):
    """Optional body for discharging an inpatient from the bedside. A summary is
    recorded on the encounter when given; none is required so the bed can always
    be freed in one click."""
    discharge_summary: Optional[str] = None

    model_config = {"extra": "ignore"}

    # formatted text from the summary editor keeps formatting tags only (services/rich_text)
    @field_validator("discharge_summary")
    @classmethod
    def _clean_formatting(cls, v):
        from src.services.rich_text import sanitize
        return sanitize(v)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/occupancy")
def bed_occupancy(user=Depends(verify_jwt)):
    """Return bed occupancy summary per ward from the royan_bed_occupancy view."""
    # Query the view directly; if unavailable, callers still get a clear 500.
    try:
        import psycopg2, psycopg2.extras, os
        conn = db.pool.getconn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cur.execute("SELECT * FROM public.royan_bed_occupancy ORDER BY ward_name")
        rows = [dict(r) for r in cur.fetchall()]
        cur.close()
        db.pool.putconn(conn)
        return {"wards": rows, "count": len(rows)}
    except Exception as exc:
        logger.error("Occupancy query failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to fetch occupancy data")


@router.get("")
def list_wards(user=Depends(verify_jwt)):
    result = db.table(TABLE_WARDS).select("*").order("name").execute()
    wards = result.data or []
    try:
        beds = db.table(TABLE_BEDS).select("ward_id,status").execute().data or []
        counts: dict = {}
        for bed in beds:
            ward_id = bed.get("ward_id")
            counts.setdefault(ward_id, {"total": 0, "occupied": 0, "available": 0})
            counts[ward_id]["total"] += 1
            if bed.get("status") == "occupied":
                counts[ward_id]["occupied"] += 1
            if bed.get("status") == "available":
                counts[ward_id]["available"] += 1
        for ward in wards:
            summary = counts.get(ward.get("id"), {})
            ward["total_beds"] = summary.get("total", ward.get("total_beds") or 0)
            ward["occupied_beds"] = summary.get("occupied", 0)
            ward["available_beds"] = summary.get("available", max((ward.get("total_beds") or 0) - summary.get("occupied", 0), 0))
            ward["description"] = ward.get("notes")
    except Exception:
        for ward in wards:
            ward["occupied_beds"] = 0
            ward["available_beds"] = ward.get("total_beds") or 0
            ward["description"] = ward.get("notes")
    return {"wards": wards, "count": len(wards)}


@router.post("", status_code=201)
def create_ward(payload: WardCreate, user=Depends(require_role("admin", "ops", "management"))):
    ward_type = "paediatric" if payload.ward_type == "pediatrics" else payload.ward_type
    if ward_type not in WARD_TYPES:
        raise HTTPException(status_code=422, detail=f"ward_type must be one of {WARD_TYPES}")
    data = payload.model_dump(exclude_none=True)
    data["ward_type"] = ward_type
    if data.get("description") and not data.get("notes"):
        data["notes"] = data.pop("description")
    data.pop("description", None)
    try:
        result = db.table(TABLE_WARDS).insert(data).execute()
    except Exception as exc:
        logger.error("Ward create failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create ward")
    ward = result.data[0] if result.data else data
    ward_id = ward.get("id")

    # Auto-provision `total_beds` real royan_beds rows. Previously only
    # add_bed() (POST /{ward_id}/beds) could create a real bed, and nothing
    # in the frontend ever called it — every new ward was permanently
    # admission-dead. bed_number is a simple zero-padded sequence; uniqueness
    # is guaranteed since this is a brand-new ward with no prior beds.
    beds_created: list = []
    total_beds = payload.total_beds or 0
    if ward_id and total_beds > 0:
        bed_rows = [
            {"ward_id": ward_id, "bed_number": f"{i:03d}", "bed_type": "standard", "status": "available"}
            for i in range(1, total_beds + 1)
        ]
        try:
            bed_result = db.table(TABLE_BEDS).insert(bed_rows).execute()
            beds_created = bed_result.data or []
        except Exception as exc:
            logger.error("Bed auto-provisioning failed for ward %s: %s", ward_id, exc)
            # db.table() has no cross-call transaction — compensate manually
            # rather than leaving a half-provisioned, admission-dead ward.
            try:
                db.table(TABLE_WARDS).delete().eq("id", ward_id).execute()
            except Exception:
                logger.error("Ward %s left behind after failed bed provisioning — needs manual cleanup", ward_id)
            raise HTTPException(status_code=500, detail="Ward created but bed provisioning failed; ward was rolled back")

    audit_event(
        "ward_created",
        {"name": payload.name, "beds_provisioned": len(beds_created)},
        actor_id=user.get("sub"), subject_type="ward", subject_id=str(ward_id or ""),
    )
    return {"ok": True, "ward": ward, "beds": beds_created}


def _enrich_bed_rooms(beds: list) -> None:
    """Attach room name and nightly rate to bed rows in place.

    Beds carried only a number, so the ward page could show "bed 3" but never
    "Room104" — the names Royan actually uses, and the ones their prices are
    keyed to. Batched: one query for every room on the page, not one per bed.
    """
    if not beds:
        return
    room_ids = list({b["room_id"] for b in beds if b.get("room_id") is not None})
    if not room_ids:
        return
    try:
        rows = db.table("royan_rooms").select("id,name,daily_rate,room_type").in_("id", room_ids).execute()
        rmap = {r["id"]: r for r in (rows.data or [])}
    except Exception as exc:
        logger.warning("Room enrichment failed: %s", exc)
        return
    for b in beds:
        r = rmap.get(b.get("room_id"))
        if r:
            b["room_name"] = r.get("name")
            b["room_daily_rate"] = r.get("daily_rate")
            b["room_type"] = r.get("room_type")


def _enrich_bed_patients(beds: list) -> None:
    """Batch-merge patient identity and the occupant's active encounter onto bed
    rows in place, keyed off current_patient_id — royan_beds has no patient
    identity columns of its own.

    current_encounter_id matters because nursing notes are written against an
    encounter, not a patient. Without it the ward view can show a patient's
    record but not add to it, which is a worse offer than not opening it at all.
    """
    if not beds:
        return
    try:
        pid_set = list({b["current_patient_id"] for b in beds if b.get("current_patient_id") is not None})
        if not pid_set:
            return
        pt_rows = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", pid_set).execute()
        pt_map = {p["id"]: p for p in (pt_rows.data or [])}
        for b in beds:
            p = pt_map.get(b.get("current_patient_id"))
            if p:
                fn, ln = (p.get("first_name") or "").strip(), (p.get("last_name") or "").strip()
                b["patient_name"] = f"{fn} {ln}".strip() or None
                b["patient_mrn"] = p.get("mrn")

        # The visit the bed holds, while it is open; else the occupant's newest non-discharged native encounter. The
        # newest alone (before 31 Dec 2026) let a visit opened later - a pharmacy sale, a lab-only visit - take the
        # ward's place, and every meal and service the ward added was billed on its own as an outpatient's.
        try:
            enc_rows = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,patient_id,status,created_at")
                .in_("patient_id", pid_set)
                .neq("status", "discharged")
                .is_("external_source", None)
                .order("created_at", desc=True)
                .execute()
                .data
                or []
            )
            enc_map: dict = {}
            live = {(e["patient_id"], e["id"]) for e in enc_rows}
            for e in enc_rows:
                enc_map.setdefault(e["patient_id"], e["id"])
            for b in beds:
                held = b.get("current_encounter_id")
                if not (held and (b.get("current_patient_id"), held) in live):
                    b["current_encounter_id"] = enc_map.get(b.get("current_patient_id"))
        except Exception as exc:
            logger.warning("bed encounter enrichment failed: %s", exc)

        # Carried over from Hope: admitted_at is when they were confirmed here, so say when they really came in.
        try:
            from src.services.hope_inpatients import first_admitted
            came_in = first_admitted([int(b["current_encounter_id"]) for b in beds if b.get("current_encounter_id")])
            for b in beds:
                b["hope_admitted_at"] = came_in.get(b.get("current_encounter_id"))
        except Exception as exc:
            logger.warning("bed Hope admission lookup failed: %s", exc)
    except Exception as exc:
        logger.warning("bed patient enrichment failed: %s", exc)


@router.get("/rooms")
def list_rooms(ward_id: Optional[int] = Query(None), user=Depends(verify_jwt)):
    """Rooms, with their nightly rate and how many beds each holds.

    Seeded in migration 209 from the real ward/room/bed structure in
    royan_ward_stay_history rather than invented, so the names match what staff
    actually say.
    """
    try:
        q = db.table("royan_rooms").select("id,ward_id,name,room_type,daily_rate,is_active").order("name")
        if ward_id:
            q = q.eq("ward_id", ward_id)
        rooms = q.execute().data or []
    except Exception as exc:
        logger.warning("Room listing failed: %s", exc)
        return {"rooms": [], "count": 0}

    try:
        beds = db.table(TABLE_BEDS).select("id,room_id,status,current_patient_id").execute().data or []
    except Exception:
        beds = []
    for r in rooms:
        mine = [b for b in beds if b.get("room_id") == r["id"]]
        r["bed_count"] = len(mine)
        r["occupied_count"] = sum(1 for b in mine if b.get("current_patient_id"))

    ward_ids = list({r["ward_id"] for r in rooms if r.get("ward_id")})
    if ward_ids:
        try:
            wards = db.table(TABLE_WARDS).select("id,name").in_("id", ward_ids).execute()
            wmap = {w["id"]: w.get("name") for w in wards.data or []}
            for r in rooms:
                r["ward_name"] = wmap.get(r.get("ward_id"))
        except Exception:
            pass

    return {"rooms": rooms, "count": len(rooms),
            "unpriced": sum(1 for r in rooms if not r.get("daily_rate"))}


class RoomRateUpdate(BaseModel):
    daily_rate: float = Field(..., ge=0)


@router.patch("/rooms/{room_id}/rate")
def set_room_rate(room_id: int, payload: RoomRateUpdate, user=Depends(verify_jwt)):
    """Set a room's nightly rate."""
    from src.services.grants import require_prices
    require_prices(user)
    try:
        db.table("royan_rooms").update({"daily_rate": payload.daily_rate}).eq("id", room_id).execute()
    except Exception as exc:
        logger.error("Room rate update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not save the room rate")
    return {"ok": True, "room_id": room_id, "daily_rate": payload.daily_rate}


@router.get("/beds/available")
def list_available_beds(user=Depends(verify_jwt)):
    """Every free bed in the hospital, with its ward name.

    Beds were only listable one ward at a time. Admitting a patient means
    picking from whatever is free ANYWHERE, so the client would otherwise fetch
    the ward list and then one request per ward just to populate a dropdown.

    "Free" excludes maintenance beds: a bed out of service is not a placement
    option, and offering it invites a nurse to admit someone into a bed that is
    broken.
    """
    try:
        beds = (
            db.table(TABLE_BEDS)
            .select("id,ward_id,room_id,bed_number,bed_type,status,current_patient_id,notes")
            .is_("current_patient_id", None)
            .order("bed_number")
            .limit(500)
            .execute().data or []
        )
    except Exception as exc:
        logger.warning("Available-bed lookup failed: %s", exc)
        return {"beds": [], "count": 0}

    beds = [b for b in beds if (b.get("status") or "available") not in ("maintenance", "reserved")]

    ward_ids = list({b["ward_id"] for b in beds if b.get("ward_id")})
    ward_names = {}
    if ward_ids:
        try:
            wards = db.table(TABLE_WARDS).select("id,name").in_("id", ward_ids).execute()
            ward_names = {w["id"]: w.get("name") for w in wards.data or []}
        except Exception:
            ward_names = {}
    for b in beds:
        b["ward_name"] = ward_names.get(b.get("ward_id"))

    _enrich_bed_rooms(beds)
    beds = _sort_beds_naturally(beds)
    return {"beds": beds, "count": len(beds)}


# --------------------------------------------------------------------------- carried over from Hope (go-live)

WARD_STAFF = ("nurse", "doctor", "admin")


class CarryConfirm(BaseModel):
    bed_id: Optional[int] = None            # the bed Hope had, unless the nurse picks another
    chief_complaint: Optional[str] = Field(None, max_length=2000)
    diagnosis: Optional[str] = Field(None, max_length=2000)
    note: Optional[str] = Field(None, max_length=4000)


class CarryGoneHome(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


def _carry(fn, *args, **kwargs):
    from src.services.hope_inpatients import CarryError
    try:
        return fn(*args, **kwargs)
    except CarryError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/carry-over")
def carry_over_list(user=Depends(require_role(*WARD_STAFF))):
    """The patients who were on the ward in Hope, with their stay so far, for the nurse to confirm."""
    from src.services import hope_inpatients
    return hope_inpatients.waiting()


@router.post("/carry-over/{stay_id}/confirm")
def carry_over_confirm(stay_id: int, payload: CarryConfirm, user=Depends(require_role(*WARD_STAFF))):
    from src.services import hope_inpatients
    out = _carry(hope_inpatients.confirm, stay_id, bed_id=payload.bed_id, chief_complaint=payload.chief_complaint,
                 diagnosis=payload.diagnosis, note=payload.note, actor=user.get("sub") or "system",
                 actor_name=user.get("name") or user.get("email"))
    audit_event("hope_inpatient_confirmed", {"stay_id": stay_id, "patient_id": out["patient_id"], "encounter_id": out["encounter_id"]},
                actor_id=user.get("sub"), subject_type="bed", subject_id=str(out["bed_id"]))
    emit_clinical_event(event_type="ENCOUNTER_ADMITTED", encounter_id=out["encounter_id"], patient_id=out["patient_id"],
                        entity_type="bed", entity_id=out["bed_id"], performed_by=user.get("sub"),
                        event_data={"ward_id": out["ward_id"], "bed_id": out["bed_id"], "carried_over": True})
    return {"ok": True, **out}


@router.post("/carry-over/{stay_id}/gone-home")
def carry_over_gone_home(stay_id: int, payload: CarryGoneHome, user=Depends(require_role(*WARD_STAFF))):
    from src.services import hope_inpatients
    out = _carry(hope_inpatients.gone_home, stay_id, reason=payload.reason, actor=user.get("sub") or "system",
                 actor_name=user.get("name") or user.get("email"))
    audit_event("hope_inpatient_gone_home", {**out, "reason": payload.reason}, actor_id=user.get("sub"),
                subject_type="patient", subject_id=str(out["patient_id"]))
    return {"ok": True, **out}


@router.post("/carry-over/{stay_id}/undo")
def carry_over_undo(stay_id: int, user=Depends(require_role(*WARD_STAFF))):
    from src.services import hope_inpatients
    out = _carry(hope_inpatients.undo, stay_id)
    audit_event("hope_inpatient_undone", out, actor_id=user.get("sub"), subject_type="patient", subject_id=str(out["patient_id"]))
    return {"ok": True, **out}


@router.get("/awaiting-payment")
def awaiting_payment_list(user=Depends(verify_jwt)):
    """Discharged from a bed with money owed and not paid yet (client, 28 Dec 2026): they leave the list once paid."""
    from src.services.stay_billing import awaiting_payment
    rows = awaiting_payment()
    return {"patients": rows, "count": len(rows), "total": round(sum(r["owed"] for r in rows), 2)}


@router.get("/{ward_id}/beds")
def list_beds(ward_id: int, user=Depends(verify_jwt)):
    result = db.table(TABLE_BEDS).select("*").eq("ward_id", ward_id).execute()
    beds = result.data or []
    _enrich_bed_patients(beds)
    _enrich_bed_rooms(beds)
    # After enrichment: the sort keys on room_name, which _enrich_bed_rooms adds.
    beds = _sort_beds_naturally(beds)
    return {"beds": beds, "count": len(beds)}


@router.post("/{ward_id}/beds", status_code=201)
def add_bed(ward_id: int, payload: BedCreate, user=Depends(require_role("admin", "ops", "management", "nurse"))):
    if payload.bed_type not in BED_TYPES:
        raise HTTPException(status_code=422, detail=f"bed_type must be one of {BED_TYPES}")
    # Verify ward exists
    ward = db.table(TABLE_WARDS).select("id").eq("id", ward_id).execute()
    if not ward.data:
        raise HTTPException(status_code=404, detail=f"Ward {ward_id} not found")
    data = {**payload.model_dump(exclude_none=True), "ward_id": ward_id, "status": "available"}
    try:
        result = db.table(TABLE_BEDS).insert(data).execute()
    except Exception as exc:
        logger.error("Bed create failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to add bed (bed number may already exist in this ward)")
    bed = result.data[0] if result.data else data
    return {"ok": True, "bed": bed}


@router.post("/{ward_id}/beds/{bed_id}/admit")
def admit_patient(ward_id: int, bed_id: int, payload: AdmitRequest, user=Depends(verify_jwt)):
    """Assign a patient to a bed (marks bed as occupied)."""
    bed = db.table(TABLE_BEDS).select("*").eq("id", bed_id).eq("ward_id", ward_id).execute()
    if not bed.data:
        raise HTTPException(status_code=404, detail="Bed not found in this ward")
    b = bed.data[0]
    if b["status"] != "available":
        raise HTTPException(status_code=409, detail=f"Bed is currently '{b['status']}', cannot admit")

    from datetime import datetime, timezone

    # Resolve the encounter the admission is tied to. An admitted patient is, by
    # definition, in an encounter — vitals, nursing notes and orders are all
    # written against one — so admitting a bed opens (or reuses) an inpatient
    # encounter automatically rather than leaving the ward buttons dead until
    # someone clicks a separate "start encounter". If front desk already picked
    # an encounter it is validated and used; otherwise one is opened here.
    encounter_id = payload.encounter_id
    if encounter_id:
        enc = db.table(TABLE_ENCOUNTERS).select("id,patient_id").eq("id", encounter_id).execute()
        if not enc.data:
            raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")
        if enc.data[0].get("patient_id") != payload.patient_id:
            raise HTTPException(status_code=409, detail="encounter_id does not belong to this patient")
    else:
        from src.routers.queue_clinical import open_encounter_for_patient
        encounter, _reused = open_encounter_for_patient(
            int(payload.patient_id),
            encounter_type="inpatient",
            department=INPATIENT_DEPARTMENT,
            actor_sub=user.get("sub"),
        )
        encounter_id = encounter.get("id")

    updates = {
        "status": "occupied",
        "current_patient_id": payload.patient_id,
        "current_encounter_id": encounter_id,
        "admitted_at": datetime.now(timezone.utc).isoformat(),
    }
    if payload.notes is not None:
        updates["notes"] = payload.notes
    db.table(TABLE_BEDS).update(updates).eq("id", bed_id).execute()

    # Link the encounter to the bed/ward so the stay, the charges and the queue
    # all agree on where the patient is.
    if encounter_id:
        # 'coming back for results' ends: in a bed the patient is here. Left on, the stay was not found as the patient's
        # open visit and the next sale opened a visit of its own (client, 31 Dec 2026)
        db.table(TABLE_ENCOUNTERS).update({"bed_id": bed_id, "ward_id": ward_id, "results_plan": None}).eq("id", encounter_id).execute()

    audit_event(
        "patient_admitted_to_bed",
        {"patient_id": payload.patient_id, "ward_id": ward_id},
        actor_id=user.get("sub"),
        subject_type="bed",
        subject_id=str(bed_id),
    )
    emit_clinical_event(
        event_type="ENCOUNTER_ADMITTED",
        encounter_id=encounter_id,
        patient_id=payload.patient_id,
        entity_type="bed", entity_id=bed_id,
        performed_by=user.get("sub"),
        event_data={"ward_id": ward_id, "bed_id": bed_id},
    )
    return {"ok": True, "bed_id": bed_id, "patient_id": payload.patient_id, "encounter_id": encounter_id, "status": "occupied"}


@router.post("/{ward_id}/beds/{bed_id}/encounter")
def ensure_inpatient_encounter(ward_id: int, bed_id: int, user=Depends(verify_jwt)):
    """Open (or reuse) an encounter for the bed's current occupant and link it to the bed, so ward staff can record
    vitals, nursing notes and orders against it. An admitted patient often has no open encounter — and vitals/notes
    are written against an encounter, not a patient — so without this the ward buttons have nothing to write to.
    Idempotent: reuses the patient's existing non-discharged encounter when there is one (no duplicate queue entry)."""
    bed = db.table(TABLE_BEDS).select("*").eq("id", bed_id).eq("ward_id", ward_id).execute()
    if not bed.data:
        raise HTTPException(status_code=404, detail="Bed not found in this ward")
    b = bed.data[0]
    patient_id = b.get("current_patient_id")
    if not patient_id:
        raise HTTPException(status_code=409, detail="No patient is admitted to this bed")

    from src.routers.queue_clinical import open_encounter_for_patient
    encounter, reused = open_encounter_for_patient(
        int(patient_id),
        encounter_type="inpatient",
        department=INPATIENT_DEPARTMENT,
        actor_sub=user.get("sub"),
    )
    enc_id = encounter.get("id")
    if enc_id:
        db.table(TABLE_ENCOUNTERS).update({"bed_id": bed_id, "ward_id": ward_id, "results_plan": None}).eq("id", enc_id).execute()
        db.table(TABLE_BEDS).update({"current_encounter_id": enc_id}).eq("id", bed_id).execute()

    audit_event("inpatient_encounter_opened",
                {"patient_id": patient_id, "ward_id": ward_id, "reused": reused},
                actor_id=user.get("sub"), subject_type="bed", subject_id=str(bed_id))
    return {"ok": True, "encounter_id": enc_id, "encounter": encounter, "reused": reused}


@router.post("/{ward_id}/beds/{bed_id}/discharge")
def free_bed(ward_id: int, bed_id: int, payload: Optional[BedDischargeRequest] = None, user=Depends(verify_jwt)):
    """Discharge the occupant and free the bed in one action.

    A bedside discharge is the end of the stay, so it does both things the ward
    round expects of a single "Discharge" button: it closes the inpatient
    encounter (so the patient drops off the clinical queue and the room charge
    stops accruing) and it returns the bed to the available pool. Leaving the
    encounter open was the gap that stranded beds as "discharged — bed still
    held". All the clinical record (notes, vitals, orders, charges) stays on the
    encounter; only its status changes.
    """
    from datetime import datetime, timezone

    bed = db.table(TABLE_BEDS).select("*").eq("id", bed_id).eq("ward_id", ward_id).execute()
    if not bed.data:
        raise HTTPException(status_code=404, detail="Bed not found in this ward")
    b = bed.data[0]
    encounter_id = b.get("current_encounter_id")

    # Bill-and-pay gate. A patient is not discharged until the stay has been
    # billed AND that bill settled — the two steps the ward asked for: first the
    # inpatient bill is generated (room nights + any services), then it is paid at
    # the cashier. The HMO's share is not counted against the patient at the till.
    if encounter_id:
        from src.routers.queue_clinical import _outstanding_by_encounter, assert_summary_finished
        assert_summary_finished(payload.discharge_summary if payload else None)
        bill_rows = db.table(TABLE_BILLING).select("id,status").eq("encounter_id", encounter_id).execute().data or []
        # A bill waived or written off was billed and is settled: only a voided one is no bill (client, 23 Dec 2026: the
        # rest of a stay waived at the till left "nothing has been billed" and the nurse could not discharge).
        active_bills = [b for b in bill_rows if (b.get("status") or "").lower() != "void"]
        # The consultation paid before admission is not the stay's bill: whatever the stay ran up and is on no bill yet
        # (nights, ward charges, drugs issued) is billed now, because the nights are gone once the bed is free.
        from src.services.emergency import settle
        from src.services.stay_billing import bill_stay, voided_hint
        settle(int(encounter_id), user)
        raised = bill_stay(int(encounter_id), user)["bills"]
        active_bills += raised
        if not active_bills:
            raise HTTPException(
                status_code=409,
                detail="Generate the patient's bill before discharge — nothing has been billed for this stay yet.",
            )
        owed = _outstanding_by_encounter([encounter_id]).get(encounter_id, 0.0)
        # a bill of the stay left on another visit (paid in part, so it could not move) is owed too (client, 31 Dec 2026)
        from src.fin.db import tx as _tx
        from src.services.stay_visit import owed_elsewhere
        with _tx() as conn:
            owed += sum(o["owed"] for o in owed_elsewhere(conn, int(encounter_id)))
        if owed > 0.009:
            # client, 28 Dec 2026: the bed is freed for the next admission; the bills stay and the patient waits on
            # Awaiting payment until they pay (before, money owed stopped the discharge and the bed stayed taken)
            from src.services.stay_billing import left_owing
            left_owing(int(encounter_id), owed, user)

    # Close the linked encounter first, so the queue and the bed never disagree.
    discharged_encounter = None
    if encounter_id:
        enc = db.table(TABLE_ENCOUNTERS).select("id,status,discharge_summary").eq("id", encounter_id).limit(1).execute().data
        if enc and enc[0].get("status") != "discharged":
            now = datetime.now(timezone.utc).isoformat()
            summary = payload.discharge_summary.strip() if payload and payload.discharge_summary else ""
            if not summary:      # nothing typed: the summary written out from the stay is the one kept
                try:
                    from src.services.discharge_summary import draft
                    summary = (enc[0].get("discharge_summary") or "").strip() or draft(int(encounter_id))["text"]
                except Exception as exc:
                    logger.warning("Discharge summary of encounter %s could not be written: %s", encounter_id, exc)
                    summary = "Discharged from ward"
            try:
                db.table(TABLE_ENCOUNTERS).update({
                    "status": "discharged",
                    "discharge_summary": summary,
                    "discharge_by": user.get("sub") or "system",
                    "discharge_at": now,
                }).eq("id", encounter_id).execute()
                discharged_encounter = encounter_id
            except Exception as exc:
                logger.error("Failed to close encounter %s on bed discharge: %s", encounter_id, exc)
                raise HTTPException(status_code=500, detail="Could not close the patient's encounter")

    db.table(TABLE_BEDS).update({
        "status": "available",
        "current_patient_id": None,
        "current_encounter_id": None,
        "admitted_at": None,
    }).eq("id", bed_id).execute()

    if encounter_id:
        try:
            from src.services.hope_inpatients import close_stay
            close_stay(int(encounter_id))
        except Exception as exc:
            logger.warning("Closing the Hope stay of encounter %s failed: %s", encounter_id, exc)

    audit_event("bed_freed",
                {"ward_id": ward_id, "discharged_encounter": discharged_encounter},
                actor_id=user.get("sub"), subject_type="bed", subject_id=str(bed_id))
    return {"ok": True, "bed_id": bed_id, "status": "available", "discharged_encounter": discharged_encounter,
            "owed": round(owed, 2) if encounter_id and owed > 0.009 else 0.0}


class BedMove(BaseModel):
    to_bed_id: int


@router.post("/{ward_id}/beds/{bed_id}/move")
def move_to_bed(ward_id: int, bed_id: int, payload: BedMove, user=Depends(require_role(*WARD_STAFF))):
    """Move the patient to another bed. The stay goes on: the nights so far are charged at the old bed's rate."""
    from src.services.stay_billing import StayError, move_bed
    try:
        out = move_bed(bed_id, payload.to_bed_id, user)
    except StayError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    audit_event("patient_moved_bed", {"from_bed": bed_id, "to_bed": payload.to_bed_id, "encounter_id": out["encounter_id"]},
                actor_id=user.get("sub"), subject_type="bed", subject_id=str(payload.to_bed_id))
    return out


BED_STATUS_TRANSITIONS = {
    "available":   {"reserved", "maintenance"},
    "reserved":    {"available", "maintenance"},
    "maintenance": {"available", "reserved"},
    "occupied":    set(),
}


@router.patch("/{ward_id}/beds/{bed_id}/status")
def update_bed_status(ward_id: int, bed_id: int, payload: BedStatusUpdate, user=Depends(verify_jwt)):
    """Set a bed to available/reserved/maintenance. Occupying is admit's job;
    freeing an occupied bed is discharge's job — both already own clearing
    current_patient_id/admitted_at correctly."""
    if payload.status not in {"available", "reserved", "maintenance"}:
        raise HTTPException(status_code=422, detail="status must be one of {'available','reserved','maintenance'} — use /admit to occupy a bed")

    bed = db.table(TABLE_BEDS).select("*").eq("id", bed_id).eq("ward_id", ward_id).execute()
    if not bed.data:
        raise HTTPException(status_code=404, detail="Bed not found in this ward")
    current = bed.data[0]["status"]

    if payload.status not in BED_STATUS_TRANSITIONS.get(current, set()):
        if current == "occupied":
            raise HTTPException(status_code=409, detail="Bed is occupied — discharge the patient first")
        raise HTTPException(status_code=409, detail=f"Cannot change bed status from '{current}' to '{payload.status}'")

    updates: dict = {"status": payload.status}
    if payload.notes is not None:
        updates["notes"] = payload.notes
    db.table(TABLE_BEDS).update(updates).eq("id", bed_id).execute()

    audit_event("bed_status_updated", {"from": current, "to": payload.status},
                actor_id=user.get("sub"), subject_type="bed", subject_id=str(bed_id))
    return {"ok": True, "bed_id": bed_id, "status": payload.status}
