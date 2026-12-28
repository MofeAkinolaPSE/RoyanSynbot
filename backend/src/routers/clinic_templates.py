"""
Specialist Clinic Templates Router — RoyanHealth / Royan Hospital
====================================================================
A hospital's clinic templates (services/clinic_templates.py): added from Roy's library of specialty templates
(services/clinic_library.py), copied, or written from the screen; sections of fields, the usual tests and scans, the
common diagnoses and the follow-up. Changing a template needs admin, management or doctor.

Endpoints:
  GET    /specialist/library                          – Roy's library of specialty templates
  POST   /specialist/templates                        – A new template (blank or written from the screen)
  POST   /specialist/templates/from-library           – Add one from the library
  POST   /specialist/templates/{id}/copy              – Copy one under a new name
  POST   /specialist/templates/{id}/reset             – Back to the library's version
  GET    /specialist/templates                        – List templates (filter by specialty)
  GET    /specialist/templates/{id}                   – Template detail (full JSONB fields schema)
  PATCH  /specialist/templates/{id}                   – Update template
  DELETE /specialist/templates/{id}                   – Soft-delete (active=False)

  POST   /specialist/notes                            – Submit a completed specialist note
  GET    /specialist/notes                            – List notes (filter: patient, encounter, specialty)
  GET    /specialist/notes/{id}                       – Note detail
  PATCH  /specialist/notes/{id}                       – Amend note

  POST   /specialist/seed                             – Add every library template not yet here
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.db import db, audit_event
from src.middleware import require_role
from src.constants import (
    TABLE_STAFF,
    TABLE_SPECIALIST_NOTES,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/specialist", tags=["Specialist Clinics"])

# Nav gates the whole page to this role set (nav-items.ts) — patient
# clinical notes, no sub-feature here is more sensitive than another.
SPECIALIST_ROLES = ("admin", "ops", "nurse", "doctor", "management")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _resolve_staff_id_for_user(user: dict) -> Optional[str]:
    """Map the acting JWT subject (an auth user id) to their own royan_staff.id,
    via royan_staff.user_id — the two are different uuid spaces, `sub` is never
    itself a valid royan_staff.id, so it can't be passed through directly."""
    sub = user.get("sub")
    if not sub:
        return None
    r = db.table(TABLE_STAFF).select("id").eq("user_id", sub).limit(1).execute()
    return r.data[0]["id"] if r.data else None


DESIGN_ROLES = ("admin", "management", "doctor")


def _tx_call(fn, *args):
    """Run a template change in one transaction; a template problem is a 422."""
    from src.fin.db import tx
    from src.services import clinic_templates as ct
    try:
        with tx() as conn:
            return fn(conn, *args)
    except ct.TemplateError as e:
        raise HTTPException(status_code=422, detail=str(e))


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class TemplateCreate(BaseModel):
    """A template written from the screen (blank or changed); the specialty is a short code, made from the name if empty."""
    template_name:      str = Field(..., min_length=3, max_length=80)
    specialty:          Optional[str] = Field(None, max_length=40)
    about:              str = Field("", max_length=300)
    fields:             List[Dict[str, Any]] = Field(default_factory=list, max_length=150)
    default_order_sets: List[str] = Field(default_factory=list, max_length=40)
    diagnoses:          List[Dict[str, Any]] = Field(default_factory=list, max_length=60)
    follow_up_weeks:    Optional[int] = None

    model_config = {"extra": "ignore"}


class TemplateUpdate(BaseModel):
    template_name:      Optional[str] = Field(None, max_length=80)
    specialty:          Optional[str] = Field(None, max_length=40)
    about:              Optional[str] = Field(None, max_length=300)
    fields:             Optional[List[Dict[str, Any]]] = Field(None, max_length=150)
    default_order_sets: Optional[List[str]] = Field(None, max_length=40)
    diagnoses:          Optional[List[Dict[str, Any]]] = Field(None, max_length=60)
    follow_up_weeks:    Optional[int] = None
    active:             Optional[bool] = None

    model_config = {"extra": "ignore"}


class FromLibrary(BaseModel):
    key: str = Field(..., max_length=40)
    template_name: Optional[str] = Field(None, max_length=80)


class CopyTemplate(BaseModel):
    template_name: str = Field(..., min_length=3, max_length=80)


class SpecialistNote(BaseModel):
    patient_id:    int
    encounter_id:  Optional[int]  = None
    template_id:   Optional[str]  = None
    specialty:     str
    note_data:     Dict[str, Any] = Field(default_factory=dict)
    icd10_codes:   Optional[List[str]] = None
    assessment:    Optional[str]  = None
    plan:          Optional[str]  = None
    noted_by:      Optional[str]  = None

    model_config = {"extra": "ignore"}


class NoteAmend(BaseModel):
    note_data:   Optional[Dict[str, Any]] = None
    icd10_codes: Optional[List[str]]      = None
    assessment:  Optional[str]            = None
    plan:        Optional[str]            = None

    model_config = {"extra": "ignore"}


# ---------------------------------------------------------------------------
# Template Endpoints
# ---------------------------------------------------------------------------

@router.get("/library")
def template_library(user=Depends(require_role(*SPECIALIST_ROLES))):
    """Roy's specialty templates, to add one to this hospital's clinics (services/clinic_library.py)."""
    from src.services import clinic_templates as ct
    return {"library": ct.library_listing()}


@router.post("/templates", status_code=201)
def create_template(payload: TemplateCreate, user=Depends(require_role(*DESIGN_ROLES))):
    from src.services import clinic_templates as ct
    record = _tx_call(lambda conn: ct.create(conn, payload.model_dump(), _resolve_staff_id_for_user(user)))
    audit_event("clinic_template_created", {"name": record["template_name"]}, actor_id=user.get("sub"),
                subject_type="clinic_template", subject_id=record["id"])
    return {"ok": True, "template": record}


@router.post("/templates/from-library", status_code=201)
def add_from_library(payload: FromLibrary, user=Depends(require_role(*DESIGN_ROLES))):
    from src.services import clinic_templates as ct
    record = _tx_call(lambda conn: ct.from_library(conn, payload.key, payload.template_name, _resolve_staff_id_for_user(user)))
    audit_event("clinic_template_created", {"name": record["template_name"], "library": payload.key}, actor_id=user.get("sub"),
                subject_type="clinic_template", subject_id=record["id"])
    return {"ok": True, "template": record}


@router.get("/templates")
def list_templates(
    specialty: Optional[str] = Query(None),
    active_only: bool        = Query(True),
    user=Depends(require_role(*SPECIALIST_ROLES)),
):
    from src.fin.db import tx
    from src.services import clinic_templates as ct
    with tx() as conn:
        templates = ct.rows(conn, active_only, specialty)
    return {"templates": templates, "count": len(templates)}


@router.get("/templates/{template_id}")
def get_template(template_id: str, user=Depends(require_role(*SPECIALIST_ROLES))):
    from src.services import clinic_templates as ct
    try:
        return {"template": _tx_call(lambda conn: ct.get(conn, template_id))}
    except HTTPException:
        raise HTTPException(status_code=404, detail="Template not found")


@router.patch("/templates/{template_id}")
def update_template(template_id: str, payload: TemplateUpdate, user=Depends(require_role(*DESIGN_ROLES))):
    from src.services import clinic_templates as ct
    record = _tx_call(lambda conn: ct.update(conn, template_id, payload.model_dump(exclude_none=True)))
    audit_event("clinic_template_updated", {"name": record["template_name"]}, actor_id=user.get("sub"),
                subject_type="clinic_template", subject_id=str(template_id))
    return {"ok": True, "template_id": template_id, "template": record}


@router.post("/templates/{template_id}/copy", status_code=201)
def copy_template(template_id: str, payload: CopyTemplate, user=Depends(require_role(*DESIGN_ROLES))):
    from src.services import clinic_templates as ct
    record = _tx_call(lambda conn: ct.copy(conn, template_id, payload.template_name, _resolve_staff_id_for_user(user)))
    audit_event("clinic_template_created", {"name": record["template_name"], "copy_of": template_id}, actor_id=user.get("sub"),
                subject_type="clinic_template", subject_id=record["id"])
    return {"ok": True, "template": record}


@router.post("/templates/{template_id}/reset")
def reset_template(template_id: str, user=Depends(require_role(*DESIGN_ROLES))):
    from src.services import clinic_templates as ct
    record = _tx_call(lambda conn: ct.reset(conn, template_id))
    audit_event("clinic_template_reset", {"name": record["template_name"]}, actor_id=user.get("sub"),
                subject_type="clinic_template", subject_id=str(template_id))
    return {"ok": True, "template": record}


@router.delete("/templates/{template_id}")
def delete_template(template_id: str, user=Depends(require_role(*DESIGN_ROLES))):
    from src.services import clinic_templates as ct
    _tx_call(lambda conn: ct.delete(conn, template_id))
    audit_event("clinic_template_deleted", {}, actor_id=user.get("sub"), subject_type="clinic_template", subject_id=str(template_id))
    return {"ok": True, "template_id": template_id}


# ---------------------------------------------------------------------------
# Specialist Notes Endpoints
# ---------------------------------------------------------------------------

@router.post("/notes", status_code=201)
def submit_note(payload: SpecialistNote, user=Depends(require_role(*SPECIALIST_ROLES))):
    import re
    if not re.fullmatch(r"[a-z0-9_]{1,40}", payload.specialty or ""):
        raise HTTPException(status_code=422, detail="The clinic code is a short code of letters, numbers and _.")
    data = payload.model_dump(exclude_none=True)
    data["noted_by"]  = payload.noted_by or _resolve_staff_id_for_user(user)
    if not data["noted_by"]:
        data.pop("noted_by", None)
    data["noted_at"]  = _now()
    try:
        result = db.table(TABLE_SPECIALIST_NOTES).insert(data).execute()
    except Exception as exc:
        logger.error("Specialist note submit failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save specialist note")
    record = result.data[0] if result.data else data
    audit_event("specialist_note_submitted", {"specialty": payload.specialty},
                actor_id=user.get("sub"), subject_type="specialist_note",
                subject_id=str(record.get("id", "")))
    return {"ok": True, "note": record}


@router.get("/notes")
def list_notes(
    patient_id:   Optional[int] = Query(None),
    encounter_id: Optional[int] = Query(None),
    specialty:    Optional[str] = Query(None),
    limit:        int           = Query(50, ge=1, le=200),
    user=Depends(require_role(*SPECIALIST_ROLES)),
):
    q = db.table(TABLE_SPECIALIST_NOTES).select(
        "id,patient_id,encounter_id,specialty,note_data,assessment,plan,noted_by,noted_at,amended_at,icd10_codes"
    ).order("noted_at", desc=True).limit(limit)
    if patient_id:   q = q.eq("patient_id",   patient_id)
    if encounter_id: q = q.eq("encounter_id", encounter_id)
    if specialty:    q = q.eq("specialty",    specialty)
    result = q.execute()
    notes = result.data or []
    # noted_by is a royan_staff.id — resolve to a display name so the chart
    # shows "by <doctor>", not a raw id. (attach_staff_names looks up both the
    # user_id and id columns, so a staff-picker id resolves the same way.)
    try:
        from src.services.clinical_shared import attach_staff_names
        attach_staff_names(notes, {"noted_by": "noted_by_name"})
    except Exception:
        pass
    return {"notes": notes, "count": len(notes)}


@router.get("/notes/{note_id}")
def get_note(note_id: str, user=Depends(require_role(*SPECIALIST_ROLES))):
    r = db.table(TABLE_SPECIALIST_NOTES).select("*").eq("id", note_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail="Note not found")
    return {"note": r.data[0]}


@router.patch("/notes/{note_id}")
def amend_note(note_id: str, payload: NoteAmend, user=Depends(require_role(*SPECIALIST_ROLES))):
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    updates["amended_at"] = _now()
    resolved = _resolve_staff_id_for_user(user)
    if resolved:
        updates["amended_by"] = resolved
    db.table(TABLE_SPECIALIST_NOTES).update(updates).eq("id", note_id).execute()
    audit_event("specialist_note_amended", {}, actor_id=user.get("sub"),
                subject_type="specialist_note", subject_id=str(note_id))
    return {"ok": True, "note_id": note_id}


# ---------------------------------------------------------------------------
# Seed Endpoint
# ---------------------------------------------------------------------------

@router.post("/seed", status_code=201)
def seed_templates(user=Depends(require_role(*DESIGN_ROLES))):
    """Adds every library template this hospital does not have yet (by the library template it came from)."""
    from src.fin.db import q
    from src.services import clinic_library as lib
    from src.services import clinic_templates as ct

    def run(conn):
        have = {r["source"] for r in q(conn, "SELECT source FROM royan_clinic_templates WHERE active AND source IS NOT NULL")}
        names = {r["n"] for r in q(conn, "SELECT lower(template_name) AS n FROM royan_clinic_templates WHERE active")}
        inserted, skipped = [], []
        for t in lib.library():
            if t["key"] in have or t["name"].lower() in names:
                skipped.append(t["key"])
                continue
            ct.from_library(conn, t["key"], None, _resolve_staff_id_for_user(user))
            inserted.append(t["key"])
        return inserted, skipped

    inserted, skipped = _tx_call(run)
    return {"ok": True, "inserted": inserted, "skipped": skipped, "total_templates": len(lib.LIBRARY)}
