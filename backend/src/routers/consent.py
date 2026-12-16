"""Consent Records Router — capture and retrieve patient consent forms."""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from src.constants import TABLE_CONSENT_RECORDS, TABLE_PATIENTS
from src.db import audit_event, db
from src.middleware import verify_jwt

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/patients", tags=["Consent"])

# Consent is a legal document for one named thing (client, 16 Dec 2026): a biopsy is not "surgery". `procedure` = the form
# must name the procedure it is for. The list the form offers, grouped; old records keep the types they were saved with.
CONSENT_CATALOG = [
    {"key": "surgery", "label": "Surgery / operation", "group": "Procedures", "procedure": True},
    {"key": "biopsy", "label": "Biopsy", "group": "Procedures", "procedure": True},
    {"key": "minor_procedure", "label": "Minor procedure (suturing, drainage, removal…)", "group": "Procedures", "procedure": True},
    {"key": "endoscopy", "label": "Endoscopy / scope", "group": "Procedures", "procedure": True},
    {"key": "caesarean", "label": "Caesarean section", "group": "Procedures", "procedure": True},
    {"key": "delivery", "label": "Labour, vaginal delivery or induction", "group": "Procedures", "procedure": True},
    {"key": "family_planning", "label": "Family planning procedure (implant, IUD, tubal ligation)", "group": "Procedures", "procedure": True},
    {"key": "dialysis_line", "label": "Line, drain or catheter insertion", "group": "Procedures", "procedure": True},
    {"key": "imaging_contrast", "label": "Scan with contrast or a guided injection", "group": "Procedures", "procedure": True},
    {"key": "anaesthesia", "label": "Anaesthesia / sedation", "group": "Treatment", "procedure": True},
    {"key": "blood_transfusion", "label": "Blood transfusion", "group": "Treatment", "procedure": False},
    {"key": "general_treatment", "label": "General treatment / admission", "group": "Treatment", "procedure": False},
    {"key": "hiv_testing", "label": "HIV test", "group": "Tests and information", "procedure": False},
    {"key": "photography", "label": "Clinical photographs or video", "group": "Tests and information", "procedure": False},
    {"key": "data_processing", "label": "Use and sharing of health information", "group": "Tests and information", "procedure": False},
    {"key": "research", "label": "Research or teaching", "group": "Tests and information", "procedure": False},
    {"key": "other", "label": "Other (type it)", "group": "Other", "procedure": False},
]
_BY_KEY = {t["key"]: t for t in CONSENT_CATALOG}
CONSENT_TYPES = set(_BY_KEY)


class ConsentCreate(BaseModel):
    consent_type: str = "general_treatment"
    other_type: Optional[str] = Field(None, max_length=200)       # what it is, when the type is "other"
    procedure_name: Optional[str] = Field(None, max_length=300)
    procedure_site: Optional[str] = Field(None, max_length=200)
    risks_explained: Optional[str] = Field(None, max_length=3000)
    benefits: Optional[str] = Field(None, max_length=3000)
    alternatives: Optional[str] = Field(None, max_length=3000)
    explained_by: Optional[str] = Field(None, max_length=200)
    signed_by_name: Optional[str] = Field(None, max_length=200)
    signer_relationship: Optional[str] = Field(None, max_length=60)
    signature: Optional[str] = None                               # data:image/png;base64,... signed on the screen
    theatre_case_id: Optional[int] = None
    consented: bool = True
    encounter_id: Optional[int] = None
    notes: Optional[str] = None
    witness_name: Optional[str] = None

    model_config = {"extra": "ignore", "str_strip_whitespace": True}


@router.post("/{patient_id}/consent", status_code=201)
def add_consent(patient_id: int, payload: ConsentCreate, user=Depends(verify_jwt)):
    """Record a patient consent event."""
    r = db.table(TABLE_PATIENTS).select("id").eq("id", patient_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Patient {patient_id} not found")

    if payload.consent_type not in CONSENT_TYPES:
        raise HTTPException(status_code=422, detail=f"consent_type must be one of {sorted(CONSENT_TYPES)}")

    if payload.consent_type == "other" and not payload.other_type:
        raise HTTPException(status_code=422, detail="Type what the consent is for")
    if _BY_KEY[payload.consent_type]["procedure"] and not payload.procedure_name:
        raise HTTPException(status_code=422, detail="Name the procedure the consent is for")
    if payload.theatre_case_id and not (db.table("royan_theatre_cases").select("id").eq("id", payload.theatre_case_id)
                                        .eq("patient_id", patient_id).execute().data):
        raise HTTPException(status_code=422, detail="That theatre case belongs to another patient")
    signature_url = None
    if payload.signature:
        import base64
        from src.services.signatures import validate_signature_data_url
        from src.signatures import save_signature
        try:
            image, mime = validate_signature_data_url(payload.signature)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        signature_url = save_signature(base64.b64decode(image.split(",", 1)[1]), f"consent{patient_id}", "signature.png", mime)

    from datetime import datetime, timezone
    data = {
        **{k: getattr(payload, k) or None for k in (
            "other_type", "procedure_name", "procedure_site", "risks_explained", "benefits", "alternatives", "explained_by",
            "signed_by_name", "signer_relationship", "theatre_case_id")},
        "signature_url": signature_url,
        "patient_id": patient_id,
        "encounter_id": payload.encounter_id,
        "consent_type": payload.consent_type,
        "consented": payload.consented,
        "signed_at": datetime.now(timezone.utc).isoformat(),
        "captured_by": user.get("sub") or user.get("email"),
        "notes": payload.notes,
        "witness_name": payload.witness_name,
    }
    try:
        result = db.table(TABLE_CONSENT_RECORDS).insert(data).execute()
    except Exception as exc:
        logger.error("Consent insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to record consent")

    consent = (result.data or [data])[0]
    audit_event(
        "consent_recorded",
        {"consent_type": payload.consent_type, "procedure": payload.procedure_name or payload.other_type, "consented": payload.consented,
         "signed": bool(signature_url)},
        actor_id=user.get("sub"),
        subject_type="patient",
        subject_id=str(patient_id),
    )
    return {"ok": True, "consent": consent}


@router.get("/{patient_id}/consent")
def list_consent(
    patient_id: int,
    user=Depends(verify_jwt),
):
    """List all consent records for a patient."""
    r = db.table(TABLE_PATIENTS).select("id").eq("id", patient_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Patient {patient_id} not found")

    result = (
        db.table(TABLE_CONSENT_RECORDS)
        .select("*")
        .eq("patient_id", patient_id)
        .order("signed_at", desc=True)
        .execute()
    )
    consents = result.data or []
    try:
        from src.services.clinical_shared import attach_staff_names
        attach_staff_names(consents, {"captured_by": "captured_by_name"})
    except Exception:
        pass
    return {"consents": consents, "count": len(consents)}


@router.get("/{patient_id}/consent/options")
def consent_options(patient_id: int, user=Depends(verify_jwt)):
    """What the consent form offers: the kinds of consent, the procedures on the price list, and this patient's booked
    theatre cases (choosing one fills the procedure in)."""
    from src.fin.db import q, tx
    with tx() as conn:
        procedures = [r["name"] for r in q(conn, """SELECT DISTINCT trim(name) AS name FROM royan_service_catalog
                                                    WHERE category IN ('procedure', 'surgery', 'theatre') AND COALESCE(is_active, true)
                                                    ORDER BY 1""")]
        cases = q(conn, """SELECT id, procedure_name, scheduled_date, status FROM royan_theatre_cases
                           WHERE patient_id = %s AND status NOT IN ('cancelled', 'completed') ORDER BY id DESC LIMIT 20""", (patient_id,))
    return {"types": CONSENT_CATALOG, "procedures": procedures, "theatre_cases": cases}


@router.get("/{patient_id}/consent/{consent_id}")
def get_consent(patient_id: int, consent_id: int, user=Depends(verify_jwt)):
    """One consent in full, to print: what it is for, what was explained, who signed, and the signature itself."""
    from src.signatures import signature_data_url
    rows = db.table(TABLE_CONSENT_RECORDS).select("*").eq("id", consent_id).eq("patient_id", patient_id).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Consent not found")
    c = rows[0]
    try:
        from src.services.clinical_shared import attach_staff_names
        attach_staff_names([c], {"captured_by": "captured_by_name"})
    except Exception:
        pass
    try:
        c["signature"] = signature_data_url(c.get("signature_url"))
    except OSError:
        c["signature"] = None
    p = (db.table(TABLE_PATIENTS).select("mrn,first_name,middle_name,last_name,gender,date_of_birth,phone,registered_entity")
         .eq("id", patient_id).execute().data or [{}])[0]
    return {"consent": {**c, "type_label": _BY_KEY.get(c["consent_type"], {}).get("label")}, "patient": p}
