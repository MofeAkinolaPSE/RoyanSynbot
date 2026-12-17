"""
Scanned notes and documents (client, 17 Dec 2026)
=================================================
Doctors still write on paper: the page is scanned or photographed, uploaded, and read from the patient's record and the
visit it belongs to. The files are kept in ONE folder, `<year>/<MRN>/`, which the server sees as SCANNED_NOTES_DIR
(deploy/.env); the nightly backup copies that folder with the database dump. Small by rule: the screen shrinks a photo
before it is sent, and nothing above MAX_BYTES is taken, so the disk does not fill with phone pictures.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import logging
import os
import re
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from src.db import audit_event
from src.fin.db import ex, plain, q, q1, tx
from src.middleware import verify_jwt
from src.routers.queue_clinical import _resolve_author_name

log = logging.getLogger(__name__)
router = APIRouter(prefix="/clinical/scanned-notes", tags=["Scanned notes"])

FOLDER = os.getenv("SCANNED_NOTES_PATH", "/app/scanned-notes")
MAX_BYTES = 5 * 1024 * 1024
KINDS = {"physician_note": "Physician note (scanned)", "nursing_note": "Nursing note (scanned)",
         "consent_form": "Signed consent form", "outside_result": "Result from outside", "referral": "Referral letter", "other": "Document"}
COLS = ("id, patient_id, encounter_id, kind, filename, mime_type, size_bytes, description, comment, document_date, written_by, "
        "uploaded_by_name, created_at, (file_path IS NOT NULL) AS has_file")


def _type_of(b: bytes) -> Optional[tuple]:
    """What the file really is, by its first bytes: (mime, extension). Never by the name it came with."""
    if b.startswith(b"%PDF-"):
        return "application/pdf", "pdf"
    if b.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "jpg"
    if b.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


def for_encounter(conn, encounter_id: int) -> list:
    return [{**plain(r), "kind_label": KINDS.get(r["kind"], "Document")} for r in q(
        conn, f"SELECT {COLS} FROM royan_patient_documents WHERE encounter_id = %s AND removed_at IS NULL ORDER BY created_at", (encounter_id,))]


@router.post("", status_code=201)
def upload(patient_id: int = Form(...), encounter_id: Optional[int] = Form(None), kind: str = Form("physician_note"),
           written_by: Optional[str] = Form(None, max_length=200), written_on: Optional[dt.date] = Form(None),
           comment: Optional[str] = Form(None, max_length=500), file: UploadFile = File(...), user=Depends(verify_jwt)):
    if kind not in KINDS:
        raise HTTPException(422, "Choose what the document is")
    if written_on and written_on > dt.date.today() + dt.timedelta(days=1):
        raise HTTPException(422, "The date on the note is in the future")
    body = file.file.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise HTTPException(413, "The file is larger than 5 MB. Scan it at a lower quality (150 dpi, black and white), or one page at a time.")
    found = _type_of(body)
    if not found:
        raise HTTPException(422, "Only a picture (JPG, PNG) or a PDF can be added")
    mime, ext = found
    digest = hashlib.sha256(body).hexdigest()
    with tx() as conn:
        p = q1(conn, "SELECT id, mrn FROM royan_patients WHERE id = %s", (patient_id,))
        if not p:
            raise HTTPException(404, "Patient not found")
        if encounter_id and not q1(conn, "SELECT 1 FROM royan_encounters WHERE id = %s AND patient_id = %s", (encounter_id, patient_id)):
            raise HTTPException(422, "That visit belongs to another patient")
        if q1(conn, "SELECT 1 FROM royan_patient_documents WHERE patient_id = %s AND sha256 = %s AND removed_at IS NULL", (patient_id, digest)):
            raise HTTPException(409, "This same page is already on the patient's record")
        rel = os.path.join(f"{dt.date.today():%Y}", re.sub(r"[^A-Za-z0-9_-]", "_", str(p["mrn"] or p["id"])),
                           f"{dt.date.today():%Y-%m-%d}_{kind}_{uuid.uuid4().hex[:8]}.{ext}")
        path = os.path.join(FOLDER, rel)
        who = _resolve_author_name(user)
        row = q1(conn, f"""INSERT INTO royan_patient_documents (patient_id, encounter_id, kind, filename, mime_type, size_bytes, description,
                              comment, document_date, written_by, uploaded_by, uploaded_by_name, file_path, sha256)
                           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,COALESCE(%s::timestamptz, now()),%s,%s,%s,%s,%s) RETURNING {COLS}""",
                 (patient_id, encounter_id, kind, os.path.basename(rel), mime, len(body), KINDS[kind], comment or None, written_on,
                  (written_by or "").strip() or None, user.get("sub"), who, rel, digest))
        try:                                    # inside the transaction: no row without its file
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path + ".partial", "wb") as fh:
                fh.write(body)
            os.replace(path + ".partial", path)
        except OSError as exc:
            log.error("scanned note not written to %s: %s", path, exc)
            raise HTTPException(507, "The scanned-notes folder on the server cannot be written to. Tell the administrator.")
    audit_event("scanned_note_added", {"document_id": row["id"], "kind": kind, "bytes": len(body), "encounter_id": encounter_id},
                actor_id=user.get("sub"), subject_type="patient", subject_id=str(patient_id))
    return {"document": plain(row)}


@router.get("/{doc_id}/file")
def serve(doc_id: int, user=Depends(verify_jwt)):
    with tx() as conn:
        r = q1(conn, "SELECT file_path, mime_type, filename, removed_at FROM royan_patient_documents WHERE id = %s", (doc_id,))
    if not r or not r["file_path"] or r["removed_at"]:
        raise HTTPException(404, "There is no file for this document")
    path = os.path.realpath(os.path.join(FOLDER, r["file_path"]))
    if not path.startswith(os.path.realpath(FOLDER) + os.sep) or not os.path.isfile(path):
        raise HTTPException(404, "The file is missing from the scanned-notes folder")
    return FileResponse(path, media_type=r["mime_type"], headers={"Content-Disposition": f'inline; filename="{r["filename"]}"', "Cache-Control": "private, max-age=300"})


class Remove(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


@router.post("/{doc_id}/remove")
def remove(doc_id: int, body: Remove, user=Depends(verify_jwt)):
    """Attached to the wrong patient or unreadable: off the record, with the reason. The file itself stays in the folder."""
    with tx() as conn:
        r = q1(conn, "SELECT patient_id, uploaded_by, file_path FROM royan_patient_documents WHERE id = %s AND removed_at IS NULL", (doc_id,))
        if not r or not r["file_path"]:
            raise HTTPException(404, "Document not found")
        if r["uploaded_by"] != user.get("sub") and not {"admin", "super_admin"} & set(user.get("roles") or []):
            raise HTTPException(403, "Only the person who added it, or an administrator, can take it off")
        ex(conn, "UPDATE royan_patient_documents SET removed_at = now(), removed_by = %s, removed_reason = %s WHERE id = %s", (_resolve_author_name(user), body.reason, doc_id))
    audit_event("scanned_note_removed", {"document_id": doc_id, "reason": body.reason}, actor_id=user.get("sub"), subject_type="patient", subject_id=str(r["patient_id"]))
    return {"ok": True}
