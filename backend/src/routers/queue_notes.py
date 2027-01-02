"""A visit's notes: writing, listing, addenda and corrections, and notes not finished yet (drafts).

Moved unchanged out of queue_clinical.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; queue_clinical re-exports everything here, so imports from it keep working."""
from __future__ import annotations

from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field
from typing import Optional

from src.constants import TABLE_ENCOUNTER_NOTES, TABLE_NOTE_ADDENDA, TABLE_NOTE_TITLES
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt
from src.services.patient_context import invalidate_patient_context
from src.services.signatures import attach_signatures

from src.routers.queue_clinical import EncounterNoteCreate, _get_encounter, _only_the_writer, _resolve_author_name, _resolve_staff_id_for_user, logger, mark_mine, router  # noqa: F401


# ─── Encounter Notes ──────────────────────────────────────────────────────────

_LAGOS = ZoneInfo("Africa/Lagos")


def _lagos_day(value) -> Optional[date]:
    """The calendar day, in Lagos, of a timestamp (a datetime or its ISO text); None when there is none."""
    if not value:
        return None
    try:
        t = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).astimezone(_LAGOS).date()


@router.post("/encounters/{encounter_id}/notes", status_code=201)
def add_encounter_note(encounter_id: int, payload: EncounterNoteCreate, user=Depends(verify_jwt)):
    """Add a clinical note to an encounter, either free-text (note_type) or
    picked from the Notes Master catalog (note_title_id — resolves note_type
    from the title's category and denormalizes the title text onto the row)."""
    encounter = _get_encounter(encounter_id)
    visit_day = _lagos_day(encounter.get("created_at"))
    late = visit_day is not None and visit_day < _lagos_day(datetime.now(timezone.utc))
    if late:       # a note on a day gone by: a clinician's, and it says it was written later (client, 2 Jan 2027)
        from src.services.note_drafts import CLINICIANS
        if not {str(r).lower() for r in user.get("roles") or []} & CLINICIANS:
            raise HTTPException(status_code=403, detail="A doctor, nurse or physiotherapist adds a note to an earlier visit.")

    note_type = payload.note_type
    note_title = payload.note_title
    if payload.note_title_id is not None:
        title_row = db.table(TABLE_NOTE_TITLES).select("title,category").eq("id", payload.note_title_id).execute()
        if title_row.data:
            note_type = title_row.data[0]["category"]
            note_title = note_title or title_row.data[0]["title"]

    content = payload.content
    if not content:
        content = " | ".join(filter(None, [
            f"S: {payload.subjective}" if payload.subjective else "",
            f"O: {payload.objective}" if payload.objective else "",
            f"A: {payload.assessment}" if payload.assessment else "",
            f"P: {payload.plan}" if payload.plan else "",
        ]))
    if not content:
        raise HTTPException(status_code=422, detail="Note must have content or at least one SOAP field")

    signed_by = _resolve_staff_id_for_user(user) if payload.sign else None   # whoever writes it signs it, never another name

    data = {
        "encounter_id": encounter_id,
        "patient_id": encounter["patient_id"],
        "note_type": note_type,
        "note_title_id": payload.note_title_id,
        "note_title": note_title,
        "content": content,
        "subjective": payload.subjective,
        "objective": payload.objective,
        "assessment": payload.assessment,
        "plan": payload.plan,
        "icd10_codes": payload.icd10_codes,
        "vitals_id": payload.vitals_id,
        "author_id": user.get("sub"),
        "author_name": _resolve_author_name(user),
    }
    if signed_by:
        data["signed_by"] = signed_by
        data["signed_at"] = datetime.now(timezone.utc).isoformat()
    try:
        result = db.table(TABLE_ENCOUNTER_NOTES).insert(data).execute()
    except Exception as exc:
        logger.error("Encounter note insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save encounter note")
    if note_type == "soap" and payload.subjective:      # signed: it is no longer one to finish
        try:
            from src.services import note_drafts
            begun = note_drafts.begun_by(encounter_id, str(user.get("sub")))
            if begun and payload.sign and (result.data or [{}])[0].get("id"):
                # carried on from a colleague's note not signed yet: the note says who began it
                db.table(TABLE_NOTE_ADDENDA).insert({"note_id": result.data[0]["id"], "kind": "addendum", "reason": "Note handed over",
                                                     "content": f"Begun by {begun} (not signed by them); continued and signed by {data['author_name']}.",
                                                     "author_id": user.get("sub"), "author_name": data["author_name"]}).execute()
            note_drafts.drop(encounter_id, str(user.get("sub")))
        except Exception:
            logger.warning("The draft of visit %s stayed after signing", encounter_id, exc_info=True)
    note = (result.data or [data])[0]
    if late:
        # stands under the note on every screen and print: when it was written and for which day. The visit is not begun
        # again nor put back on a queue (client, 2 Jan 2027)
        written = datetime.now(timezone.utc).astimezone(_LAGOS)
        try:
            if note.get("id"):
                db.table(TABLE_NOTE_ADDENDA).insert({
                    "note_id": note["id"], "kind": "addendum", "reason": "Late entry",
                    "content": f"Late entry: written on {written.day} {written:%b %Y at %H:%M} for the visit of {visit_day.day} {visit_day:%b %Y}.",
                    "author_id": user.get("sub"), "author_name": data["author_name"]}).execute()
        except Exception:
            logger.warning("The late-entry line of note %s was not kept", note.get("id"), exc_info=True)
    else:
        from src.services.visit_doctor import begin_by_note      # the doctor's note begins a visit not begun yet
        begin_by_note(encounter_id, user)
    invalidate_patient_context(encounter["patient_id"])
    audit_event(
        "encounter_note_added",
        {"note_type": note_type, "note_title": note_title, **({"late_entry_for": visit_day.isoformat()} if late else {})},
        actor_id=user.get("sub"),
        subject_type="encounter",
        subject_id=str(encounter_id),
    )
    return {"ok": True, "note": note}


@router.get("/encounters/{encounter_id}/notes")
def list_encounter_notes(encounter_id: int, user=Depends(verify_jwt)):
    """List all clinical notes for an encounter, ordered chronologically.

    Each note carries its addenda inline so the reader always sees a
    correction alongside the text it corrects — never the original alone.
    """
    _get_encounter(encounter_id)
    result = (
        db.table(TABLE_ENCOUNTER_NOTES)
        .select("*")
        .eq("encounter_id", encounter_id)
        .order("created_at", desc=False)
        .execute()
    )
    notes = result.data or []

    if notes:
        try:
            addenda = (
                db.table(TABLE_NOTE_ADDENDA)
                .select("id,note_id,content,reason,author_name,created_at,kind")
                .in_("note_id", [n["id"] for n in notes])
                .order("created_at")
                .execute()
                .data
                or []
            )
            by_note: dict[int, list] = {}
            for a in addenda:
                by_note.setdefault(a["note_id"], []).append(a)
            for n in notes:
                n["addenda"] = by_note.get(n["id"], [])
        except Exception as exc:
            # An addendum-table failure must never hide the notes themselves.
            logger.error("Addendum fetch failed for encounter %s: %s", encounter_id, exc)
            for n in notes:
                n.setdefault("addenda", [])

    return {"notes": mark_mine(notes, user), "count": len(notes), "signatures": attach_signatures(notes)}


class NoteAddendumCreate(BaseModel):
    content: str = Field(..., min_length=1)
    reason: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.post("/encounters/{encounter_id}/notes/{note_id}/addendum", status_code=201)
def add_note_addendum(
    encounter_id: int,
    note_id: int,
    payload: NoteAddendumCreate,
    user=Depends(verify_jwt),
):
    """Add to a clinical note without touching its words: separately dated and signed by whoever adds it, often not the
    writer. Any clinician may, on any note, Hope's and earlier visits' included (client, 18 Dec 2026); changing the words
    themselves stays with the writer (correct_note)."""
    from src.services.note_drafts import CLINICIANS
    if not {str(r).lower() for r in user.get("roles") or []} & CLINICIANS:
        raise HTTPException(status_code=403, detail="A doctor, nurse or physiotherapist adds an addendum.")
    _get_encounter(encounter_id)

    note = (
        db.table(TABLE_ENCOUNTER_NOTES)
        .select("id,encounter_id,author_id,author_name,signed_by")
        .eq("id", note_id)
        .execute()
        .data
    )
    if not note:
        raise HTTPException(status_code=404, detail=f"Note {note_id} not found")
    if note[0]["encounter_id"] != encounter_id:
        raise HTTPException(status_code=400, detail="Note does not belong to this encounter")

    row = {
        "note_id": note_id,
        "content": payload.content,
        "reason": payload.reason,
        "author_id": user.get("sub"),
        "author_name": _resolve_author_name(user),
    }
    signed_by = _resolve_staff_id_for_user(user)
    if signed_by:
        row["signed_by"] = signed_by

    try:
        created = db.table(TABLE_NOTE_ADDENDA).insert(row).execute()
    except Exception as exc:
        logger.error("Addendum insert failed for note %s: %s", note_id, exc)
        raise HTTPException(status_code=500, detail="Failed to record addendum")
    invalidate_patient_context(_get_encounter(encounter_id)["patient_id"])

    audit_event(
        "clinical_note_amended",
        {"note_id": note_id, "encounter_id": encounter_id, "reason": payload.reason},
        actor_id=user.get("sub"),
        subject_type="encounter",
        subject_id=str(encounter_id),
    )
    return {"ok": True, "addendum": (created.data or [row])[0]}


class NoteCorrection(BaseModel):
    subjective: Optional[str] = None
    objective: Optional[str] = None
    assessment: Optional[str] = None
    plan: Optional[str] = None
    content: Optional[str] = None
    reason: Optional[str] = None      # said only if the writer wants to (client, 18 Dec 2026)
    sign: bool = True                 # False keeps a note not signed yet as it is; a signed one is always signed again

    model_config = {"extra": "ignore"}


@router.post("/encounters/{encounter_id}/notes/{note_id}/correct")
def correct_note(encounter_id: int, note_id: int, payload: NoteCorrection, user=Depends(verify_jwt)):
    """Correct a note in place and mark it Corrected (client walkthrough, 8 Dec 2026: "Amend" should edit the
    original). Nothing is lost: the wording before the correction is saved first in the note's history (kind
    'original'), with the reason, the person and the time, so the record can still show what was first written."""
    import json as _json
    _get_encounter(encounter_id)
    rows = db.table(TABLE_ENCOUNTER_NOTES).select("*").eq("id", note_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail=f"Note {note_id} not found")
    note = rows[0]
    if note["encounter_id"] != encounter_id:
        raise HTTPException(status_code=400, detail="Note does not belong to this encounter")
    _only_the_writer(note, user)
    fields = ("subjective", "objective", "assessment", "plan", "content")
    changes = {k: getattr(payload, k) for k in fields if getattr(payload, k) is not None and getattr(payload, k) != note.get(k)}
    who = _resolve_author_name(user)
    now = datetime.now(timezone.utc).isoformat()
    # a note saved without a signature is completed here: saving it signs it (client, 18 Dec 2026)
    # and whoever changes a note signs it as it now reads, one from Hope too (client, 18 Dec 2026)
    unfinished = not note.get("signed_at") and not note.get("external_source")
    staff_id = None if unfinished and not payload.sign else _resolve_staff_id_for_user(user) if changes or (not note.get("signed_at") and not note.get("external_source")) else None
    sign = {"signed_by": staff_id, "signed_at": now} if staff_id else {}
    if not changes:
        if not sign:
            raise HTTPException(status_code=422, detail="Nothing was changed")
        db.table(TABLE_ENCOUNTER_NOTES).update(sign).eq("id", note_id).execute()
        invalidate_patient_context(note["patient_id"])
        audit_event("clinical_note_signed", {"note_id": note_id, "encounter_id": encounter_id}, actor_id=user.get("sub"),
                    subject_type="encounter", subject_id=str(encounter_id))
        return {"ok": True, "signed": True}
    if unfinished and note.get("mine") and not note.get("corrected_at"):   # the writer still writing it: nothing to mark as modified
        db.table(TABLE_ENCOUNTER_NOTES).update({**changes, **sign}).eq("id", note_id).execute()
        invalidate_patient_context(note["patient_id"])
        audit_event("clinical_note_signed" if sign else "clinical_note_saved", {"note_id": note_id, "encounter_id": encounter_id, "fields": sorted(changes)},
                    actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
        return {"ok": True, "signed": bool(sign)}
    reason = (payload.reason or "").strip() or ("Modified by the writer" if note.get("mine") else f"Modified by {who}")
    before = {k: note.get(k) for k in fields if note.get(k)}
    try:
        db.table(TABLE_NOTE_ADDENDA).insert({
            "note_id": note_id, "kind": "original", "reason": reason,
            "content": _json.dumps(before, ensure_ascii=False),
            "author_id": user.get("sub"), "author_name": who,
        }).execute()
    except Exception as exc:
        logger.error("Saving the original before a correction failed for note %s: %s", note_id, exc)
        raise HTTPException(status_code=500, detail="Could not keep the original wording - the note was not changed")
    db.table(TABLE_ENCOUNTER_NOTES).update({**changes, **sign, "corrected_at": now, "corrected_by": who,
                                            "correction_reason": reason}).eq("id", note_id).execute()
    invalidate_patient_context(note["patient_id"])
    audit_event("clinical_note_corrected", {"note_id": note_id, "encounter_id": encounter_id, "reason": reason,
                                            "fields": sorted(changes), "written_by": note.get("author_name"),
                                            "signed_before_by": note.get("signed_by"), "signed_before_at": str(note.get("signed_at") or "") or None},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "corrected_at": now, "corrected_by": who, "signed": bool(sign or note.get("signed_at"))}


# ── Notes not finished yet ───────────────────────────────────────────────────
class NoteDraft(BaseModel):
    draft: dict
    missing: list[str] = Field(default_factory=list, max_length=10)


@router.get("/note-drafts/mine")
def my_notes_to_finish(user=Depends(verify_jwt)):
    """My notes waiting to be signed, and my visits with no note (client, 18 Dec 2026)."""
    from src.services import note_drafts
    return note_drafts.to_finish(str(user.get("sub")), _resolve_staff_id_for_user(user))


def _reads_colleagues_notes(user: dict) -> bool:
    return bool({str(r).lower() for r in user.get("roles") or []} & {"doctor", "admin"})


@router.get("/encounters/{encounter_id}/note-draft")
def get_note_draft(encounter_id: int, user=Depends(verify_jwt)):
    from src.services import note_drafts
    return note_drafts.of_visit(encounter_id, str(user.get("sub")), _reads_colleagues_notes(user))


class NoteTakeOver(BaseModel):
    from_user_id: str
    draft: dict


@router.post("/encounters/{encounter_id}/note-draft/take-over")
def take_over_note_draft(encounter_id: int, payload: NoteTakeOver, user=Depends(require_role("doctor", "admin"))):
    """Carry on a colleague's note not signed yet on this visit (client, 24 Dec 2026): the doctor who reviews the results
    adds the plan and the prescription to it and signs it; the note says who began it."""
    import json as _json
    from src.services import note_drafts
    if len(_json.dumps(payload.draft)) > 300_000:
        raise HTTPException(status_code=413, detail="This note is too long to save")
    try:
        r = note_drafts.take_over(encounter_id, payload.from_user_id, str(user.get("sub")), _resolve_author_name(user), payload.draft)
    except LookupError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    audit_event("note_draft_taken_over", {"from_user": payload.from_user_id, "begun_by": r["begun_by"]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, **r}


@router.get("/patients/{patient_id}/note-drafts")
def patient_note_drafts(patient_id: int, encounter_id: Optional[int] = None, user=Depends(require_role("doctor", "admin"))):
    """The patient's notes not signed yet, on any visit (not the one being written on `encounter_id`): Copy forward offers them."""
    from src.services import note_drafts
    return {"drafts": note_drafts.of_patient(patient_id, str(user.get("sub")), encounter_id)}


@router.put("/encounters/{encounter_id}/note-draft")
def save_note_draft(encounter_id: int, payload: NoteDraft, user=Depends(verify_jwt)):
    """The note as it stands, saved while it is written: it can be finished on any computer."""
    import json as _json
    from src.services import note_drafts
    if len(_json.dumps(payload.draft)) > 300_000:
        raise HTTPException(status_code=413, detail="This note is too long to save")
    try:
        saved = note_drafts.save(encounter_id, str(user.get("sub")), _resolve_author_name(user), payload.draft, payload.missing)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    from src.services.visit_doctor import begin_by_note      # writing the note begins a visit not begun yet (client, 29 Dec 2026)
    return {"ok": True, "saved_at": saved, "begun": begin_by_note(encounter_id, user)}


@router.delete("/encounters/{encounter_id}/note-draft")
def drop_note_draft(encounter_id: int, user=Depends(verify_jwt)):
    from src.services import note_drafts
    note_drafts.drop(encounter_id, str(user.get("sub")))
    return {"ok": True}
