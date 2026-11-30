"""Doctor signatures — one image per clinician, stamped on what they sign.

Stored as a small data URL in royan_staff_signatures, keyed by royan_staff.id
(the same id royan_encounter_notes.signed_by records). These helpers validate an
uploaded signature and batch-resolve signatures for a set of signers so a note
list can render each signed note with its signer's signature without a query
per row.
"""
from __future__ import annotations

import base64
import re
from typing import Dict, Iterable, Optional, Tuple

from src.db import db

SIG_TABLE = "royan_staff_signatures"

ALLOWED_SIGNATURE_MIME = {"image/png", "image/jpeg", "image/webp"}
MAX_SIGNATURE_BYTES = 1_000_000  # 1 MB — a signature is a few KB; this is a sanity cap, not a target
_DATA_URL_RE = re.compile(r"^data:(image/[a-zA-Z0-9.+-]+);base64,(.+)$", re.DOTALL)


def validate_signature_data_url(image: str) -> Tuple[str, str]:
    """Return (normalised_data_url, mime) or raise ValueError with a human reason.

    Rejects anything that is not a base64 PNG/JPEG/WebP data URL, decodes the
    payload to confirm it is real and within the size cap. SVG is deliberately
    not allowed — it can carry script.
    """
    s = (image or "").strip()
    m = _DATA_URL_RE.match(s)
    if not m:
        raise ValueError("Signature must be an image file (PNG, JPEG or WebP).")
    mime = m.group(1).lower()
    if mime not in ALLOWED_SIGNATURE_MIME:
        raise ValueError("Signature image must be PNG, JPEG or WebP.")
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except Exception:
        raise ValueError("Signature image could not be read.")
    if not raw:
        raise ValueError("Signature image is empty.")
    if len(raw) > MAX_SIGNATURE_BYTES:
        raise ValueError("Signature image is larger than 1 MB — please use a smaller image.")
    return s, mime


def signatures_for(staff_ids: Iterable[Optional[str]]) -> Dict[str, str]:
    """Map {staff_id -> data URL} for the given signers, in one query. Missing or
    empty ids are ignored; signers with no signature on file are simply absent."""
    ids = sorted({str(s) for s in staff_ids if s})
    if not ids:
        return {}
    try:
        rows = db.table(SIG_TABLE).select("staff_id,image_data").in_("staff_id", ids).execute().data or []
    except Exception:
        return {}
    return {str(r["staff_id"]): r["image_data"] for r in rows if r.get("image_data")}


def attach_signatures(notes: list) -> Dict[str, str]:
    """Build the {staff_id -> data URL} map for a list of note rows' signers.
    Returned separately (not inlined per note) so the same signature is not
    duplicated across every row of a long list."""
    return signatures_for(n.get("signed_by") for n in (notes or []))
