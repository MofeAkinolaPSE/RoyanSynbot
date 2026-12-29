"""
Radiology Router — RoyanHealth / Royan Hospital
==================================================
Imaging requests, worklist management, report entry, and TAT analytics.
VistA Reference: Clinical Procedures / Imaging module.

Endpoints:
  POST   /radiology/orders                          – Create imaging request
  GET    /radiology/orders                          – Worklist (filter: status, modality, date)
  GET    /radiology/orders/{id}                     – Single order detail
  PATCH  /radiology/orders/{id}/report              – Radiologist submits report + impression
  PATCH  /radiology/orders/{id}/status              – Advance order status
  GET    /radiology/patients/{patient_id}/history   – Cumulative imaging history
  GET    /radiology/stats                           – TAT + modality volume report
"""
from __future__ import annotations
from src.constants import client_name

import asyncio
import logging
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, field_validator

from src.cache import invalidate_cache_tags
from src.db import db, audit_event
from src.services.clinical_shared import attach_staff_names
from src.middleware import verify_jwt, require_role
from src.services.realtime import realtime_hub
from src.constants import (
    TABLE_PATIENT_INSURANCE,
    TABLE_PAYER_SERVICE_PRICES,
    TABLE_HMOS,
    TABLE_LAB_ORDERS,
    TABLE_RADIOLOGY_ORDERS,
    TABLE_RADIOLOGY_REPORT_TEMPLATE_TEXTS,
    TABLE_RADIOLOGY_REPORT_TEMPLATES,
    TABLE_REPORT_TEMPLATES,
    TABLE_PATIENTS,
    RADIOLOGY_MODALITIES_ALLOWED,
    RADIOLOGY_STATUS_ALLOWED,
    RADIOLOGY_STATUS_TRANSITIONS,
    LAB_URGENCY_ALLOWED,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/radiology", tags=["Radiology"])

MODALITIES  = RADIOLOGY_MODALITIES_ALLOWED
STATUSES    = RADIOLOGY_STATUS_ALLOWED
TRANSITIONS = RADIOLOGY_STATUS_TRANSITIONS
URGENCIES   = LAB_URGENCY_ALLOWED      # routine | urgent | stat


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class RadiologyOrderCreate(BaseModel):
    # Optional, because radiology also takes WALK-INS.
    #
    # Requiring an encounter meant every study had to originate from a
    # consultation, so a client arriving at ScanCare asking for a scan could not
    # be booked at all — the department could only wait for work to be sent to
    # it. The column has always been nullable in the database; only this model
    # forced it.
    encounter_id: Optional[int] = None
    patient_id: int
    modality: str                          # xray | ultrasound | ct | mri | ecg | echo | …
    body_part: Optional[str] = None
    clinical_indication: Optional[str] = None
    urgency: str = "routine"
    ordered_by: Optional[str] = None
    notes: Optional[str] = None
    pacs_study_uid: Optional[str] = None
    # A walk-in asks for a named study, not a modality code. Both are accepted:
    # the catalogue supplies the name and price, modality stays for filtering.
    radiology_catalog_id: Optional[int] = None
    test_name: Optional[str] = None
    ordering_doctor: Optional[str] = None
    # How the client came to Scancare: self (walked in), royan (a Royan doctor), doctor (an outside referring
    # doctor - referrer_id - who earns a rebate). Defaults: from a consultation = royan, else self.
    referral_source: Optional[str] = Field(None, pattern="^(self|royan|doctor)$")
    referrer_id: Optional[int] = None

    model_config = {"extra": "ignore"}


class ReportSubmit(BaseModel):
    report: str = Field(..., min_length=1)
    impression: Optional[str] = None
    radiologist_id: Optional[str] = None
    findings: Optional[str] = None        # structured findings JSON string

    model_config = {"extra": "ignore"}

    # Formatted report text (bold, alignment, lists from the report editor) keeps formatting tags only - never a
    # script or a link - before it is saved; plain text passes through untouched.
    @field_validator("report", "impression", "findings")
    @classmethod
    def _clean_formatting(cls, v):
        from src.services.rich_text import sanitize
        return sanitize(v)


class StatusAdvance(BaseModel):
    status: str
    notes: Optional[str] = None
    scheduled_at: Optional[str] = None   # ISO datetime — used when advancing to "scheduled"

    model_config = {"extra": "ignore"}


class RadiologyVerifyRequest(BaseModel):
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class ReportAmend(ReportSubmit):
    """Corrects a verified report. Verified reports are immutable in place —
    this snapshots the current version into report_history and resets
    verified_by/verified_at, mirroring Lab's ResultAmendRequest."""
    amendment_reason: str = Field(..., min_length=1)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _get_order(order_id: int) -> dict:
    r = db.table(TABLE_RADIOLOGY_ORDERS).select("*").eq("id", order_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Radiology order {order_id} not found")
    return r.data[0]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _jsonable(v):
    """The db layer returns timestamptz columns as native datetime objects —
    stringify them before embedding in a jsonb column (json.dumps can't
    serialize datetime directly)."""
    return v.isoformat() if isinstance(v, datetime) else v


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/orders", status_code=201)
def create_order(payload: RadiologyOrderCreate, user=Depends(verify_jwt)):
    """Create a new imaging request."""
    mod = payload.modality.lower()
    if mod not in MODALITIES:
        raise HTTPException(status_code=422, detail=f"modality must be one of {MODALITIES}")
    if payload.urgency not in URGENCIES:
        raise HTTPException(status_code=422, detail=f"urgency must be one of {URGENCIES}")

    data = payload.model_dump(exclude_none=True)
    data.setdefault("referral_source", "royan" if payload.encounter_id else "self")
    if data["referral_source"] == "doctor" and not payload.referrer_id:
        raise HTTPException(status_code=422, detail="Choose the referring doctor")
    if data["referral_source"] != "doctor":
        data.pop("referrer_id", None)
    data["modality"]   = mod
    data["ordered_by"] = payload.ordered_by or user.get("sub") or "system"
    data["status"]     = "ordered"

    # A walk-in has no referring clinician. Said plainly on the record rather
    # than left as an empty field someone later reads as missing data.
    if not payload.encounter_id:
        data.setdefault("ordering_doctor", "Walk-in (no referral)")
        note = (payload.notes or "").strip()
        marker = "Walk-in booked at radiology."
        data["notes"] = f"{marker} {note}".strip() if note else marker

    try:
        result = db.table(TABLE_RADIOLOGY_ORDERS).insert(data).execute()
    except Exception as exc:
        logger.error("Radiology order creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create radiology order")

    order = result.data[0] if result.data else data
    audit_event(
        "radiology_order_created",
        {"modality": mod, "urgency": payload.urgency},
        actor_id=user.get("sub"),
        subject_type="radiology_order",
        subject_id=str(order.get("id") or ""),
    )
    return {"ok": True, "order": order}


@router.get("/orders")
def list_orders(
    status: Optional[str]   = Query(None),
    modality: Optional[str] = Query(None),
    patient_id: Optional[int] = Query(None),
    encounter_id: Optional[int] = Query(None),
    urgency: Optional[str]  = Query(None),
    date: Optional[str]     = Query(None),   # ISO date prefix filter on ordered_at
    ordered_by: Optional[str] = Query(None, description="Filter to orders placed by this user (JWT sub)"),
    view: Optional[str]     = Query(None, pattern="^(active|done)$", description="active: still to do (any day); done: reported today"),
    limit: int              = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    """Radiology worklist with optional filters."""
    if view != "done":
        try:   # images just in -> their orders move to awaiting report
            from src.services.pacs import sync_arrivals
            sync_arrivals()
        except Exception as exc:
            logger.info("Image arrival check skipped: %s", exc)
    # Live worklist = native orders only (external_source IS NULL). The ~24k
    # Hope-imported historical rows must never count as active queue entries —
    # same rule as queue_clinical.py's encounter queue and lab.py's /orders.
    query = (
        db.table(TABLE_RADIOLOGY_ORDERS)
        .select("*")
        .is_("external_source", None)
        .order("ordered_at", desc=True)
        .limit(limit)
    )
    from src.services.worklist import apply_view
    query = apply_view(query, view, {"ordered", "scheduled", "in_progress"}, {"reported"}, "reported_at")
    if status:
        query = query.eq("status", status)
    if modality:
        query = query.eq("modality", modality.lower())
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if encounter_id:
        query = query.eq("encounter_id", encounter_id)
    if urgency:
        query = query.eq("urgency", urgency)
    if date:
        query = query.gte("ordered_at", date).lt("ordered_at", date + "T99")
    if ordered_by:
        query = query.eq("ordered_by", ordered_by)
    result = query.execute()
    orders: list = list(result.data or [])

    # Batch-enrich each order with basic patient demographics (1 extra query for all)
    if orders:
        try:
            pid_set = list({o["patient_id"] for o in orders if o.get("patient_id") is not None})
            if pid_set:
                pt_rows = db.table(TABLE_PATIENTS).select(
                    "id,mrn,first_name,last_name,gender,date_of_birth,blood_group,hmo_provider,phone"
                ).in_("id", pid_set).execute()
                pt_map = {p["id"]: p for p in (pt_rows.data or [])}
                for order in orders:
                    p = pt_map.get(order.get("patient_id"))
                    if p:
                        fn = (p.get("first_name") or "").strip()
                        ln = (p.get("last_name") or "").strip()
                        order["patient_name"]   = f"{fn} {ln}".strip() or None
                        order["patient_mrn"]    = p.get("mrn")
                        order["patient_gender"] = p.get("gender")
                        order["patient_dob"]    = p.get("date_of_birth")
                        order["patient_blood_group"] = p.get("blood_group")
                        order["patient_phone"]  = p.get("phone")
        except Exception as exc:
            logger.warning("radiology order patient enrichment failed: %s", exc)

    # Who ordered it, as a name not a raw JWT sub (the worklist, Scancare billing and the doctor dashboard all read this).
    from src.services.who_pays import attach as _who_pays
    _who_pays(orders)
    attach_staff_names(orders, {"ordered_by": "ordered_by_name"})
    _attach_payment(orders)
    return {"orders": orders, "count": len(orders)}


def _attach_payment(orders: list) -> None:
    """Pay before the scan (Scancare, 11 Dec 2026): register, pay, then join the queue - a Royan referral too. Each
    order not yet scanned carries payment = {ok, reason, bill_id, bill_number} from the pay-first rule (stage_billing:
    private outpatients pay first; HMO / staff scheme and admitted patients are not held), so the queue shows
    "Awaiting payment" and Start scan stays locked until the bill is paid."""
    from src.services.stage_billing import clearance
    for o in orders:
        if o.get("status") in ("ordered", "scheduled") and not o.get("pacs_study_uid"):
            try:
                c = clearance("radiology_order", o["id"])
                o["payment"] = {"ok": bool(c.get("ok")), "reason": c.get("reason"),
                                "bill_id": c.get("bill_id"), "bill_number": c.get("bill_number")}
            except Exception as exc:
                logger.info("payment check skipped for radiology order %s: %s", o.get("id"), exc)


@router.get("/orders/{order_id}")
def get_order(order_id: int, user=Depends(verify_jwt)):
    order = _get_order(order_id)
    # Same uuid-instead-of-a-name problem as lab: the panel prints whoever
    # verified the report, and the column holds a JWT subject.
    attach_staff_names([order], {
        "ordered_by": "ordered_by_name",
        "verified_by": "verified_by_name",
        "radiologist_id": "radiologist_name",
    })
    _attach_payment([order])
    return {"order": order}


@router.patch("/orders/{order_id}/status")
def advance_status(order_id: int, payload: StatusAdvance, user=Depends(verify_jwt)):
    """Advance the order through the status state machine."""
    order = _get_order(order_id)
    current = order["status"]

    if payload.status not in STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {STATUSES}")
    if payload.status not in TRANSITIONS.get(current, set()):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot transition '{current}' → '{payload.status}'. Allowed: {TRANSITIONS.get(current)}",
        )

    if payload.status == "in_progress":
        from src.services.stage_billing import require_clearance   # pay before the scan (private outpatients)
        require_clearance("radiology_order", order_id)
    updates: dict = {"status": payload.status}
    if payload.notes:
        updates["notes"] = payload.notes
    if payload.status == "scheduled":
        updates["scheduled_at"] = payload.scheduled_at or _now()
    if payload.status == "in_progress":
        updates["started_at"] = _now()

    db.table(TABLE_RADIOLOGY_ORDERS).update(updates).eq("id", order_id).execute()
    audit_event(
        "radiology_status_advanced",
        {"from": current, "to": payload.status},
        actor_id=user.get("sub"),
        subject_type="radiology_order",
        subject_id=str(order_id),
    )
    return {"ok": True, "order_id": order_id, "status": payload.status}


@router.patch("/orders/{order_id}/report", status_code=200)
def submit_report(order_id: int, payload: ReportSubmit, user=Depends(verify_jwt)):
    """Radiologist submits the report and impression. An unverified report is
    updated in place on re-submission; a verified report must go through
    /report/amend instead, since authenticated reports are immutable."""
    order = _get_order(order_id)
    if order["status"] == "cancelled":
        raise HTTPException(status_code=409, detail="Cannot report a cancelled order")
    if order["status"] in ("ordered", "scheduled") and not order.get("pacs_study_uid"):
        # a report straight onto a scan nobody started: the payment is checked here as it is on "Start scan"
        from src.services.stage_billing import require_clearance
        require_clearance("radiology_order", order_id)
    if order["status"] == "reported" and order.get("verified_at"):
        raise HTTPException(
            status_code=409,
            detail="Report already verified — use PATCH /radiology/orders/{order_id}/report/amend to correct it",
        )

    # Calculate TAT in minutes if ordered_at is available — only computed
    # once, so a pre-verify edit doesn't distort turnaround-time metrics.
    tat_minutes = order.get("tat_minutes")
    if tat_minutes is None and order.get("ordered_at"):
        try:
            ordered_ts = order["ordered_at"]
            # The db layer returns timestamptz columns as native datetime
            # objects, not strings — only string responses need parsing.
            if isinstance(ordered_ts, str):
                ordered_ts = datetime.fromisoformat(ordered_ts.replace("Z", "+00:00"))
            tat_minutes = round((datetime.now(timezone.utc) - ordered_ts).total_seconds() / 60)
        except Exception:
            pass

    updates = {
        "status": "reported",
        "report": payload.report,
        "impression": payload.impression,
        "radiologist_id": payload.radiologist_id or user.get("sub") or "system",
    }
    if order.get("reported_at") is None:
        updates["reported_at"] = _now()
    if payload.findings:
        updates["findings"] = payload.findings
    if tat_minutes is not None:
        updates["tat_minutes"] = tat_minutes

    db.table(TABLE_RADIOLOGY_ORDERS).update(updates).eq("id", order_id).execute()
    audit_event(
        "radiology_report_submitted",
        {"modality": order.get("modality"), "tat_minutes": tat_minutes},
        actor_id=user.get("sub"),
        subject_type="radiology_order",
        subject_id=str(order_id),
    )
    if order.get("encounter_id"):
        realtime_hub.publish("encounter_updates", {
            "event": "radiology_result_ready",
            "encounter_id": order.get("encounter_id"),
            "order_id": order_id,
            "modality": order.get("modality"),
        })
        # The visit waits for every lab AND scan; the last one back moves it on (4 Dec 2026 - a reported scan
        # used to leave the OPD queue saying "lab ordered").
        from src.routers.lab import _advance_encounter_after_result
        _advance_encounter_after_result(order.get("encounter_id"))
    return {"ok": True, "order_id": order_id, "tat_minutes": tat_minutes}


@router.post("/orders/{order_id}/verify")
def verify_report(order_id: int, payload: RadiologyVerifyRequest, user=Depends(verify_jwt)):
    """Finalize and sign off a submitted report. Once verified, corrections
    go through /report/amend instead of PATCH /report directly."""
    order = _get_order(order_id)
    if order["status"] != "reported":
        raise HTTPException(
            status_code=409,
            detail=f"Order is '{order['status']}'; verification requires a submitted report",
        )
    if order.get("verified_at"):
        raise HTTPException(
            status_code=409,
            detail=f"Already verified by {order.get('verified_by') or 'unknown'} at {order['verified_at']}",
        )

    now_iso = _now()
    verified_by = user.get("sub") or "system"
    updates = {"verified_by": verified_by, "verified_at": now_iso}
    if payload.notes:
        updates["notes"] = payload.notes
    db.table(TABLE_RADIOLOGY_ORDERS).update(updates).eq("id", order_id).execute()

    audit_event(
        "radiology_report_verified",
        {"modality": order.get("modality")},
        actor_id=user.get("sub"),
        subject_type="radiology_order",
        subject_id=str(order_id),
    )
    return {"ok": True, "order_id": order_id, "verified_by": verified_by, "verified_at": now_iso}


@router.patch("/orders/{order_id}/report/amend")
def amend_report(order_id: int, payload: ReportAmend, user=Depends(verify_jwt)):
    """Correct a verified report. Snapshots the current version into
    report_history and resets verified_by/verified_at — the amendment starts
    its own verify cycle, mirroring Lab's amend_result."""
    order = _get_order(order_id)
    if order["status"] != "reported" or not order.get("verified_at"):
        raise HTTPException(
            status_code=409,
            detail="No verified report exists to amend — unverified reports can be corrected directly via PATCH /radiology/orders/{order_id}/report",
        )

    now_iso = _now()
    history = list(order.get("report_history") or [])
    history.append({
        "report": order.get("report"),
        "impression": order.get("impression"),
        "findings": order.get("findings"),
        "radiologist_id": order.get("radiologist_id"),
        "reported_at": _jsonable(order.get("reported_at")),
        "verified_by": order.get("verified_by"),
        "verified_at": _jsonable(order.get("verified_at")),
        "amendment_reason": order.get("amendment_reason"),
        "superseded_at": now_iso,
    })

    updates = {
        "report": payload.report,
        "impression": payload.impression,
        "radiologist_id": payload.radiologist_id or user.get("sub") or "system",
        "reported_at": now_iso,
        "verified_by": None,
        "verified_at": None,
        "amendment_reason": payload.amendment_reason,
        "report_history": history,
    }
    if payload.findings:
        updates["findings"] = payload.findings

    db.table(TABLE_RADIOLOGY_ORDERS).update(updates).eq("id", order_id).execute()
    audit_event(
        "radiology_report_amended",
        {"prior_reported_at": history[-1]["reported_at"], "reason": payload.amendment_reason},
        actor_id=user.get("sub"),
        subject_type="radiology_order",
        subject_id=str(order_id),
    )
    return {"ok": True, "order_id": order_id, "amended": True}


@router.get("/orders/{order_id}/report-template")
def scan_report_template(order_id: int, user=Depends(verify_jwt)):
    """What the report form starts with: Scancare's standard wording for this study, measurements blanked,
    this order's indication (services/radiology_prefill)."""
    from src.services.radiology_prefill import report_template
    try:
        return report_template(order_id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/report/{order_id}")
def scan_report(order_id: int, user=Depends(verify_jwt)):
    """The scan result as Scancare's printed report (services/result_reports)."""
    from src.services.result_reports import scan_report as build
    try:
        out = build(order_id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    audit_event("scan_report_viewed", {"order_id": order_id}, actor_id=user.get("sub"), subject_type="radiology_order",
                subject_id=str(order_id))
    return out


@router.get("/patients/{patient_id}/history")
def patient_history(
    patient_id: int,
    modality: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    """Cumulative imaging history for a patient.

    Unlike GET /radiology/orders (the live worklist, which is deliberately
    restricted to native orders so 56k Hope-imported rows never appear as
    active queue entries), this INCLUDES migrated history — that is the whole
    point of a patient's cumulative record. 41,536 of those rows carry a real
    report, and the patient chart is where they belong.

    test_name/report/findings/radiologist_id are selected so the chart can show
    the actual result rather than just a row saying a study happened.
    """
    query = (
        db.table(TABLE_RADIOLOGY_ORDERS)
        .select(
            "id,test_name,modality,body_part,clinical_indication,urgency,status,"
            "ordered_at,reported_at,impression,findings,report,radiologist_id,tat_minutes"
        )
        .eq("patient_id", patient_id)
        .order("ordered_at", desc=True)
        .limit(limit)
    )
    if modality:
        query = query.eq("modality", modality.lower())
    result = query.execute()
    return {"history": result.data or [], "count": len(result.data or []), "patient_id": patient_id}


@router.get("/templates")
def list_report_templates(
    modality: Optional[str] = Query(None),
    search: Optional[str] = Query(None, description="Match against variant_name"),
    limit: int = Query(100, ge=1, le=500),
    test_name: Optional[str] = Query(None, description="The order's study: its standard report comes first"),
    user=Depends(verify_jwt),
):
    """List canned-findings report templates, e.g. to populate a study-type
    picker before the radiologist edits and submits their report."""
    # Search (11 Dec 2026): the name, the study type and the wording, hyphens ignored ("xray" finds "X-RAY -
    # ..."), this study's standard report first, then names matching. Scancare's standard reports (one per study,
    # from its past reports) are built the first time on a new server (services/standard_templates).
    from src.fin.db import q, tx
    try:
        from src.services.standard_templates import ensure
        ensure()
    except Exception as exc:
        logger.warning("standard report templates not built: %s", exc)
    s = (search or "").strip()
    norm = "%" + s.replace("-", "").replace(" ", "%") + "%" if s else None
    with tx() as conn:
        rows = q(conn, f"""
            SELECT id, modality, body_part, variant_name, template_text, source_file FROM {TABLE_REPORT_TEMPLATES}
             WHERE is_active
               AND (%(mod)s::text IS NULL OR modality = %(mod)s)
               AND (%(s)s::text IS NULL OR replace(variant_name, '-', '') ILIKE %(s)s OR modality ILIKE %(s)s
                    OR template_text ILIKE %(s)s OR (%(s)s ILIKE '%%xray%%' AND modality = 'xray'))
             ORDER BY (source_file = 'standard:' || upper(trim(COALESCE(%(test)s, '')))) DESC,
                      (%(s)s::text IS NOT NULL AND replace(variant_name, '-', '') ILIKE %(s)s) DESC,
                      (source_file LIKE 'standard:%%') DESC, variant_name
             LIMIT %(lim)s""", {"mod": modality.lower() if modality else None, "s": norm, "lim": limit, "test": test_name})
    from src.services.report_columns import tidy
    for r in rows:
        r["template_text"] = tidy(r["template_text"])
    return {"templates": rows, "count": len(rows)}


@router.get("/templates/{template_id}")
def get_report_template(template_id: int, user=Depends(verify_jwt)):
    """Fetch one template's full text — the 'load template' action pre-fills
    the report/impression form fields from this before the radiologist edits."""
    r = db.table(TABLE_REPORT_TEMPLATES).select("*").eq("id", template_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Report template {template_id} not found")
    from src.services.report_columns import tidy
    return {"template": {**r.data[0], "template_text": tidy(r.data[0].get("template_text"))}}


# ─── Royan's own section templates (migrated from Hope, migration 184) ───────
# DELIBERATELY SEPARATE from /templates above. Two different real datasets:
#
#   royan_report_templates          (42)  — licensed canned-findings library,
#                                           shaped modality / body_part /
#                                           variant_name / template_text
#   royan_radiology_report_templates (175) — Royan's OWN section templates,
#                                           shaped exam_type / section
#                                           (FINDINGS | OPINIONS | IMPRESSION)
#                                           with 181 selectable phrase texts
#
# Repointing /templates at the migrated table would have silently broken the
# radiology workspace, which depends on the variant_name shape. Both are
# served, under names that say which is which.

@router.get("/section-templates")
def list_radiology_section_templates(
    exam_type_ref: Optional[str] = Query(None, description="Hope radiology_id of the exam type"),
    section: Optional[str] = Query(None, description="e.g. FINDINGS / OPINIONS / IMPRESSION"),
    user=Depends(verify_jwt),
):
    """Royan's own per-exam-type report section templates."""
    try:
        query = (
            db.table(TABLE_RADIOLOGY_REPORT_TEMPLATES)
            .select("id,exam_type_ref,section,location_ref")
            .eq("is_active", True)
        )
        if exam_type_ref:
            query = query.eq("exam_type_ref", str(exam_type_ref).strip())
        if section:
            query = query.ilike("section", f"%{section.strip()}%")
        rows = query.order("section").execute().data or []
        return {"templates": rows, "count": len(rows)}
    except Exception as exc:
        logger.error("Radiology section template list failed: %s", exc)
        return {"templates": [], "count": 0}


@router.get("/section-templates/{template_id}/texts")
def list_radiology_section_template_texts(template_id: int, user=Depends(verify_jwt)):
    """Selectable phrase snippets for one report section."""
    try:
        rows = (
            db.table(TABLE_RADIOLOGY_REPORT_TEMPLATE_TEXTS)
            .select("id,template_id,text,sort_order")
            .eq("template_id", template_id)
            .order("sort_order")
            .execute()
            .data
            or []
        )
        return {"texts": rows, "count": len(rows)}
    except Exception as exc:
        logger.error("Radiology section template text lookup failed: %s", exc)
        return {"texts": [], "count": 0}


@router.get("/stats")
def radiology_stats(user=Depends(verify_jwt)):
    """TAT summary and modality volume counts."""
    # Same native-only rule as list_orders() above — otherwise these stats are
    # dominated by ~24k historical Hope-imported rows instead of live department activity.
    result = (
        db.table(TABLE_RADIOLOGY_ORDERS)
        .select("modality,status,tat_minutes,urgency")
        .is_("external_source", None)
        .execute()
    )
    rows = result.data or []

    modality_counts: dict = {}
    tat_by_modality: dict = {}
    pending = 0
    in_progress = 0
    reported = 0
    stat_pending = 0

    for r in rows:
        mod = r.get("modality") or "other"
        modality_counts[mod] = modality_counts.get(mod, 0) + 1
        status = r.get("status")
        if status in ("ordered", "scheduled"):
            pending += 1
        if status == "in_progress":
            in_progress += 1
        if status == "reported":
            reported += 1
            if r.get("tat_minutes") is not None:
                tat_by_modality.setdefault(mod, []).append(r["tat_minutes"])
        if r.get("urgency") == "stat" and status not in ("reported", "cancelled"):
            stat_pending += 1

    avg_tat = {
        mod: round(sum(vals) / len(vals), 1)
        for mod, vals in tat_by_modality.items()
    }

    return {
        "pending": pending,
        "in_progress": in_progress,
        "reported": reported,
        "stat_pending": stat_pending,
        "modality_counts": modality_counts,
        "avg_tat_minutes": avg_tat,
        "pending_count": pending + in_progress,  # back-compat with existing consumers
        "reported_count": reported,
        "total": len(rows),
    }


# ── Scancare image server (PACS) link ────────────────────────────────────────
# The written report is captured in-app; the scan images themselves live on the
# client's image server. We store a viewer-URL template here so the report can
# offer "Open image viewer" per study. The actual server address is set on the
# client site; placeholders {study_uid} {mrn} {order_id} {patient_id} are
# substituted when the link is opened.
class PacsConfig(BaseModel):
    viewer_url: Optional[str] = None
    model_config = {"extra": "ignore"}


@router.get("/pacs-config")
def get_pacs_config(user=Depends(verify_jwt)):
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        row = _q(conn, "SELECT value FROM royan_billing_settings WHERE key='scancare_pacs_viewer_url'")
    return {"viewer_url": (row[0]["value"] if row else None) or None}


@router.put("/pacs-config")
def set_pacs_config(payload: PacsConfig, user=Depends(require_role("admin", "management"))):
    from src.fin.db import q1 as _q1, tx as _tx
    url = (payload.viewer_url or "").strip()
    with _tx() as conn:
        _q1(conn, """INSERT INTO royan_billing_settings (key, value) VALUES ('scancare_pacs_viewer_url', %s)
                     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value RETURNING value""", (url,))
    audit_event("scancare_pacs_config_saved", {"has_url": bool(url)}, actor_id=user.get("sub"),
                subject_type="billing_settings", subject_id="scancare_pacs_viewer_url")
    return {"ok": True, "viewer_url": url or None}


# ── ScanCare billing ─────────────────────────────────────────────────────────
#
# "as a standalone company, they should be able to bill clients based on the
# services they provide."
#
# Radiology is both a hospital department and ScanCare, a separate company. A
# walk-in who is not a hospital patient still needs a receipt, so this prices a
# study from the radiology catalogue (209 of 211 priced) and applies the
# patient's HMO rate when they have one (7,143 negotiated radiology rates).
#
# Deliberately NOT a second billing system: the charge is written to the same
# royan_billing the rest of the hospital uses, so the money reconciles in one
# place. What is different is the presentation — a ScanCare receipt rather than
# a hospital invoice.

class RadiologyChargeCreate(BaseModel):
    patient_id: int
    order_id: Optional[int] = None
    radiology_catalog_id: Optional[int] = None
    description: Optional[str] = None
    amount: Optional[float] = None
    payment_method: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.get("/orders/{order_id}/charge-preview")
def radiology_charge_preview(order_id: int, user=Depends(verify_jwt)):
    """What this study costs for this patient, before anything is charged.

    Returns the list price and the patient's negotiated rate separately rather
    than only the final figure: a receptionist quoting a walk-in needs to see
    which one is being applied, and why it differs from the wall price.
    """
    order = _get_order(order_id)

    study, list_price = {}, 0.0
    cid = order.get("radiology_catalog_id")
    if cid:
        try:
            found = db.table("royan_radiology_catalog").select(
                "id,name,modality,base_price").eq("id", cid).limit(1).execute().data
            study = found[0] if found else {}
            list_price = float(study.get("base_price") or 0)
        except Exception as exc:
            logger.warning("Radiology catalogue lookup failed for %s: %s", cid, exc)

    if not list_price and order.get("test_name"):
        # Fall back to a name match: migrated orders carry a test_name and no
        # catalogue id.
        try:
            found = db.table("royan_radiology_catalog").select(
                "id,name,modality,base_price").ilike("name", order["test_name"]).limit(1).execute().data
            if found:
                study = found[0]
                list_price = float(study.get("base_price") or 0)
        except Exception:
            pass

    payer_price, payer_name = None, None
    try:
        ins = (
            db.table(TABLE_PATIENT_INSURANCE)
            .select("hmo_id").eq("patient_id", order["patient_id"])
            .eq("is_primary", True).eq("status", "active").limit(1).execute().data
        )
        if ins and study.get("id"):
            hmo_id = ins[0]["hmo_id"]
            rate = (
                db.table(TABLE_PAYER_SERVICE_PRICES).select("price")
                .eq("hmo_id", hmo_id).eq("radiology_catalog_id", study["id"])
                .limit(1).execute().data
            )
            if rate:
                payer_price = float(rate[0]["price"])
            h = db.table(TABLE_HMOS).select("name").eq("id", hmo_id).limit(1).execute().data
            payer_name = h[0]["name"] if h else None
    except Exception as exc:
        logger.warning("Radiology payer price lookup failed: %s", exc)

    return {
        "order_id": order_id,
        "patient_id": order.get("patient_id"),
        "study": study or {"name": order.get("test_name")},
        "list_price": list_price,
        "payer_name": payer_name,
        "payer_price": payer_price,
        "amount_due": payer_price if payer_price is not None else list_price,
        "is_walk_in": not order.get("encounter_id"),
        # Stated so nobody quotes a zero as if it were free.
        "unpriced": list_price <= 0 and payer_price is None,
    }



# ── Scancare: its own dashboard and billing ───────────────────────────────────
#
def _opens_scancare_books(user: dict) -> bool:
    from src.fin import company_access
    from src.fin.context import permissions_for
    return bool(permissions_for(user.get("roles") or [])) and "SCN" in company_access.allowed_for(user)


# Scancare is a separate business with its own books (finance meeting, 10 Oct 2026). Every study it performs is
# billed on a Scancare bill - one visit can carry a Royan invoice and a Scancare invoice - and its revenue, cash and
# receivables land in Scancare's books. This is the department's own view of its work and its money.

@router.get("/scancare/overview")
def scancare_overview(date_from: Optional[str] = None, date_to: Optional[str] = None, include_history: bool = False,
                      user=Depends(verify_jwt)):
    import datetime as _dt
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    d_to = _dt.date.fromisoformat(date_to) if date_to else _dt.date.today()
    d_from = _dt.date.fromisoformat(date_from) if date_from else d_to.replace(day=1)
    rng = (d_from, d_to)
    with _tx() as conn:
        work = _q1(conn, """SELECT COUNT(*) AS studies,
                                   COUNT(*) FILTER (WHERE encounter_id IS NULL) AS walk_ins,
                                   COUNT(*) FILTER (WHERE encounter_id IS NOT NULL) AS referrals,
                                   COUNT(*) FILTER (WHERE status='reported') AS reported,
                                   COUNT(*) FILTER (WHERE status='cancelled') AS cancelled,
                                   ROUND(AVG(tat_minutes) FILTER (WHERE status='reported' AND tat_minutes IS NOT NULL)::numeric, 1) AS avg_tat
                            FROM royan_radiology_orders
                            WHERE (%s OR external_source IS NULL) AND COALESCE(ordered_at, created_at, order_date::timestamptz)::date BETWEEN %s AND %s""", (include_history, *rng))
        queue = _q1(conn, """SELECT COUNT(*) FILTER (WHERE status IN ('ordered','scheduled')) AS waiting,
                                    COUNT(*) FILTER (WHERE status='in_progress') AS in_progress,
                                    COUNT(*) FILTER (WHERE urgency='stat' AND status NOT IN ('reported','cancelled')) AS stat_open,
                                    COUNT(*) FILTER (WHERE status IN ('ordered','scheduled','in_progress')
                                                     AND COALESCE(ordered_at, created_at) < now() - interval '24 hours') AS over_24h
                             FROM royan_radiology_orders WHERE external_source IS NULL""")
        modalities = _q(conn, """SELECT COALESCE(NULLIF(modality,'other'), CASE
                                            WHEN test_name ILIKE '%%x%%ray%%' OR test_name ILIKE 'xr%%' THEN 'xray'
                                            WHEN test_name ILIKE '%%ultras%%' OR test_name ILIKE '%%uss%%' OR test_name ILIKE '%%doppler%%' OR test_name ILIKE '%%scan%%' THEN 'ultrasound'
                                            WHEN test_name ILIKE '%%mri%%' THEN 'mri'
                                            WHEN test_name ILIKE '%%ct %%' OR test_name ILIKE 'ct%%' THEN 'ct'
                                            WHEN test_name ILIKE '%%mammo%%' THEN 'mammography'
                                            WHEN test_name ILIKE '%%ecg%%' THEN 'ecg'
                                            WHEN test_name ILIKE '%%echo%%' THEN 'echo'
                                            ELSE 'other' END) AS modality, COUNT(*) AS studies,
                                        ROUND(AVG(tat_minutes) FILTER (WHERE status='reported')::numeric, 1) AS avg_tat
                                 FROM royan_radiology_orders
                                 WHERE (%s OR external_source IS NULL) AND COALESCE(ordered_at, created_at, order_date::timestamptz)::date BETWEEN %s AND %s
                                 GROUP BY 1 ORDER BY 2 DESC""", (include_history, *rng))
        from src.services import companies
        img = companies.running("imaging")      # the company that runs the scan counter (Settings › Hospital identity)
        money = _q1(conn, """SELECT COUNT(*) AS bills, COALESCE(SUM(subtotal),0) AS billed, COALESCE(SUM(hmo_covered),0) AS hmo,
                                    COALESCE(SUM(patient_balance),0) AS patient_due,
                                    COUNT(*) FILTER (WHERE status IN ('pending','partial','disputed')) AS awaiting_payment
                             FROM royan_billing WHERE entity=%s AND status <> 'void' AND billed_at::date BETWEEN %s AND %s""", (img, *rng))
        lab = _q1(conn, """SELECT COUNT(*) AS lab_tests, COALESCE(SUM(i.gross_amount),0) AS lab_billed
                           FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                           WHERE b.entity=%s AND b.status <> 'void' AND i.source='lab_order' AND b.billed_at::date BETWEEN %s AND %s""", (img, *rng))
        paid = _q1(conn, """SELECT COALESCE(SUM(p.amount),0) AS collected FROM royan_payments p JOIN royan_billing b ON b.id=p.billing_id
                            WHERE b.entity=%s AND COALESCE(p.status,'posted') <> 'void'
                              AND p.payment_method NOT IN ('waiver','hmo') AND p.received_at::date BETWEEN %s AND %s""", (img, *rng))
        owing = _q1(conn, """SELECT COALESCE(SUM(b.patient_balance - COALESCE(x.paid,0)),0) AS outstanding, COUNT(*) AS bills
                             FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) paid FROM royan_payments
                                 WHERE billing_id=b.id AND COALESCE(status,'posted') <> 'void') x ON true
                             WHERE b.entity=%s AND b.status IN ('pending','partial','disputed')""", (img,))
        top = _q(conn, """SELECT i.description, COUNT(*) AS studies, SUM(i.gross_amount) AS revenue
                          FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                          WHERE b.entity=%s AND b.status <> 'void' AND b.billed_at::date BETWEEN %s AND %s
                          GROUP BY 1 ORDER BY 3 DESC NULLS LAST LIMIT 10""", (img, *rng))
        payers = _q(conn, """SELECT COALESCE(i.payer_type,'private') AS payer, SUM(i.gross_amount) AS revenue, COUNT(DISTINCT b.id) AS bills
                             FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                             WHERE b.entity=%s AND b.status <> 'void' AND b.billed_at::date BETWEEN %s AND %s
                             GROUP BY 1 ORDER BY 2 DESC""", (img, *rng))
        unbilled = _q(conn, """SELECT o.id, o.test_name, o.modality, o.patient_id, o.status, o.encounter_id,
                                      COALESCE(o.ordered_at, o.created_at) AS ordered_at, c.base_price AS price,
                                      p.first_name || ' ' || p.last_name AS patient_name, p.mrn
                               FROM royan_radiology_orders o LEFT JOIN royan_patients p ON p.id=o.patient_id
                               LEFT JOIN LATERAL (SELECT base_price FROM royan_radiology_catalog rc WHERE rc.id::text = o.radiology_catalog_id::text
                                                     OR upper(rc.name) = upper(o.test_name) ORDER BY (rc.id::text = o.radiology_catalog_id::text) DESC NULLS LAST LIMIT 1) c ON true
                               WHERE o.external_source IS NULL AND o.status <> 'cancelled'
                                 AND COALESCE(o.ordered_at, o.created_at) >= now() - interval '30 days'
                                 AND NOT EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.source='radiology_order' AND i.source_id=o.id::text)
                               ORDER BY COALESCE(o.ordered_at, o.created_at) DESC LIMIT 50""")
        books = _q1(conn, "SELECT id, code, name FROM fin_legal_entities WHERE code='SCN' AND status='ACTIVE'")
        ledger = None
        if books:
            ledger = _q1(conn, """SELECT COALESCE(SUM(credit-debit) FILTER (WHERE account_type='REVENUE'),0) AS revenue,
                                         COALESCE(SUM(debit-credit) FILTER (WHERE account_type IN ('EXPENSE','COGS')),0) AS expenses
                                  FROM fin_v_ledger WHERE legal_entity_id=%s AND journal_date BETWEEN %s AND %s""",
                          (books["id"], d_from, d_to))
    return {"date_from": d_from, "date_to": d_to, "work": {**work, **lab}, "queue": queue, "modalities": modalities,
            "money": {**money, **paid, "outstanding": owing["outstanding"], "outstanding_bills": owing["bills"]},
            "top_studies": top, "payers": payers, "unbilled": unbilled,
            # the books' own figures only for somebody who was given Scancare's books (client, 17 Dec 2026)
            "books": {"live": bool(books), **(ledger or {})} if _opens_scancare_books(user) else None}


@router.get("/scancare/daily-report")
def scancare_daily_report(date_from: Optional[str] = None, date_to: Optional[str] = None,
                          user=Depends(require_role("admin", "management", "ops", "finance", "auditor", "radiology", "cashier", "receptionist"))):
    """Everything Scancare sold and received on a day (or between two), for its front desk to print or send."""
    import datetime as _dt
    from src.services.scancare_day import report
    try:
        first = _dt.date.fromisoformat(date_from) if date_from else (_dt.datetime.utcnow() + _dt.timedelta(hours=1)).date()
        last = _dt.date.fromisoformat(date_to) if date_to else first
    except ValueError:
        raise HTTPException(status_code=422, detail="Choose a date")
    if last < first or (last - first).days > 92:
        raise HTTPException(status_code=422, detail="Choose up to three months, the first day before the last")
    return report(first, last)


class StudyBill(BaseModel):
    catalog_id: Optional[int] = None                                  # which study it was, when the order did not say
    price: Optional[float] = Field(None, gt=0, le=100_000_000)        # what this client is charged, when not the list's


@router.post("/orders/{order_id}/bill")
def bill_study(order_id: int, payload: Optional[StudyBill] = None, user=Depends(verify_jwt)):
    """Raise the Scancare bill for one study - a walk-in client, or a referral not billed yet. Priced from the
    radiology tariff (the patient's HMO rate applies through their cover)."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.routers.billing_hospital import create_coverage_bill
    order = _get_order(order_id)
    payload = payload or StudyBill()
    cid = str(payload.catalog_id or order.get("radiology_catalog_id") or "")
    with _tx() as conn:
        if _q1(conn, "SELECT 1 FROM royan_bill_items WHERE source='radiology_order' AND source_id=%s", (str(order_id),)):
            raise HTTPException(status_code=409, detail="This study is already on a bill")
        if payload.catalog_id:      # ordered as just "X-RAY": the order, the report and the bill now name the study
            study = _q1(conn, "SELECT id, name, modality FROM royan_radiology_catalog WHERE id = %s", (payload.catalog_id,))
            if not study:
                raise HTTPException(status_code=404, detail="That study is not on the list")
            _q1(conn, "UPDATE royan_radiology_orders SET radiology_catalog_id = %s, test_name = %s WHERE id = %s RETURNING id", (study["id"], study["name"], order_id))
            order = {**order, "radiology_catalog_id": study["id"], "test_name": study["name"]}
        price = _q1(conn, """SELECT id, name, base_price FROM royan_radiology_catalog
                             WHERE id::text=%s OR upper(name)=upper(%s) ORDER BY (id::text=%s) DESC LIMIT 1""",
                    (cid, order.get("test_name") or "", cid))
    if not price or not (payload.price or float(price.get("base_price") or 0)):
        raise HTTPException(status_code=422, detail="The order does not say which study it was. Choose it under Awaiting Generation in Scancare's billing, then bill it")
    amount = float(price["base_price"] or 0)
    if not order.get("encounter_id") and order.get("referral_source") != "royan":   # Scancare's own client: Scancare's prices
        from src.services.coverage import catalogue_prices, scancare_price_list
        own = catalogue_prices((scancare_price_list() or {}).get("id"), labs=[], scans=[price["id"]])
        amount = own["scan"].get(int(price["id"])) or amount
    amount = payload.price or amount
    item = {"description": order.get("test_name") or price["name"], "category": "imaging", "quantity": 1,
            "unit_price": amount, "source": "radiology_order", "source_id": str(order_id)}
    return create_coverage_bill(order.get("encounter_id"), int(order["patient_id"]), [item], user, entity=_imaging(),
                                stage="services", notes="Scancare study" + ("" if order.get("encounter_id") else " (walk-in)"))


class SpecialTest(BaseModel):
    """A test that is not on either list: Scancare names it and prices it (client, 14 Dec 2026)."""
    name: str = Field(..., min_length=2, max_length=200)
    price: float = Field(..., gt=0, le=100_000_000)
    kind: str = Field("scan", pattern="^(scan|lab)$")     # who does it: Scancare, or the laboratory


class ScancareWalkIn(BaseModel):
    patient_id: int
    special: list[SpecialTest] = Field(default_factory=list, max_length=20)
    # The price charged to this client when it is not the list's: {"scan:12": 15000, "lab:7": 4000}
    prices: dict[str, float] = Field(default_factory=dict)
    studies: list[int] = Field(default_factory=list)          # radiology catalogue ids
    lab_tests: list[int] = Field(default_factory=list)        # laboratory catalogue ids (12 Dec 2026): scans, lab tests or both
    urgency: str = "routine"
    clinical_indication: Optional[str] = None
    referred_by: Optional[str] = None
    referral_source: str = Field("self", pattern="^(self|royan|doctor)$")
    referrer_id: Optional[int] = None
    # Who pays, picked at the counter; not given -> the payer on the record. Whoever pays, the prices are Scancare's own
    # list ("Scancare Radiology and Lab"): Scancare and Royan are separate businesses (user, 12 Dec 2026).
    payer_type: Optional[str] = Field(None, pattern="^(private|scancare|hmo|staff)$")
    payer_hmo_id: Optional[int] = None
    membership_id: Optional[str] = None


@router.get("/scancare/price-list")
def scancare_prices(user=Depends(verify_jwt)):
    """Scancare's own price list, for everyone who comes through Scancare: the walk-in shows what will be charged."""
    from src.services.coverage import catalogue_prices, scancare_price_list
    own = scancare_price_list()
    return {"scancare": own, **catalogue_prices((own or {}).get("id"))}


PRICE_EDITORS = ("radiology", "ops", "management", "finance", "admin")


@router.get("/scancare/prices")
def scancare_price_page(user=Depends(verify_jwt)):
    """Every scan and lab test with Scancare's own price and the hospital's list price: Scancare > Prices."""
    from src.fin.db import q as _q, tx as _tx
    from src.services.coverage import scancare_price_list
    own = scancare_price_list()
    with _tx() as conn:
        rows = _q(conn, """
            SELECT 'scan' AS kind, c.id, c.name, COALESCE(NULLIF(c.modality, ''), 'other') AS grp, c.base_price AS list_price,
                   p.price, p.previous_price, p.updated_by, p.updated_at
              FROM royan_radiology_catalog c LEFT JOIN royan_payer_service_prices p ON p.radiology_catalog_id = c.id AND p.hmo_id = %(h)s
             WHERE c.is_active
            UNION ALL
            SELECT 'lab', c.id, c.name, c.category, c.base_price, p.price, p.previous_price, p.updated_by, p.updated_at
              FROM royan_lab_catalog c LEFT JOIN royan_payer_service_prices p ON p.lab_catalog_id = c.id AND p.hmo_id = %(h)s
             WHERE c.is_active
             ORDER BY 1 DESC, 3""", {"h": (own or {}).get("id") or 0})
    for r in rows:
        for k in ("list_price", "price", "previous_price"):
            r[k] = float(r[k]) if r[k] is not None else None
        if not r["updated_by"]:
            r["updated_at"] = None      # only a price somebody changed here has a date worth showing
    can_edit = bool(set(user.get("roles") or []) & set(PRICE_EDITORS))
    return {"scancare": own, "rows": rows, "can_edit": can_edit}


class PriceChange(BaseModel):
    kind: str = Field(..., pattern="^(scan|lab)$")
    id: int
    price: Optional[float] = Field(None, ge=0, le=100_000_000)     # empty: back to the hospital's list price


class PriceChanges(BaseModel):
    items: list[PriceChange] = Field(..., min_length=1, max_length=500)


def _who(user: dict) -> str:
    from src.routers.requisitions import _name
    return _name(user)


@router.put("/scancare/prices", dependencies=[Depends(require_role(*PRICE_EDITORS))])
def set_scancare_prices(payload: PriceChanges, user=Depends(verify_jwt)):
    """Scancare changes its own prices. The next invoice charges the new one; invoices already raised keep theirs."""
    from src.services.grants import SCANCARE, require_prices
    require_prices(user, SCANCARE)      # unless switched off for them on User Access (22 Dec 2026)
    from src.fin.db import ex as _ex, q1 as _q1, tx as _tx
    from src.services.coverage import scancare_price_list
    own = scancare_price_list()
    if not own:
        raise HTTPException(status_code=409, detail="Scancare's price list is not set up (the payer 'SCANCARE RADIOLOGY AND LAB' is missing)")
    who, changed = _who(user), []
    with _tx() as conn:
        for i in payload.items:
            col, table = ("radiology_catalog_id", "royan_radiology_catalog") if i.kind == "scan" else ("lab_catalog_id", "royan_lab_catalog")
            t = _q1(conn, f"SELECT name FROM {table} WHERE id = %s", (i.id,))
            if not t:
                raise HTTPException(status_code=404, detail=f"Test {i.id} is not on the list")
            old = _q1(conn, f"SELECT id, price FROM royan_payer_service_prices WHERE hmo_id = %s AND {col} = %s FOR UPDATE", (own["id"], i.id))
            before = float(old["price"]) if old else None
            if not i.price:
                if old:
                    _ex(conn, "DELETE FROM royan_payer_service_prices WHERE id = %s", (old["id"],))
            elif old:
                _ex(conn, """UPDATE royan_payer_service_prices SET price = %s, previous_price = %s, updated_by = %s, updated_at = now(), source = 'scancare'
                             WHERE id = %s""", (i.price, before, who, old["id"]))
            else:
                _ex(conn, f"""INSERT INTO royan_payer_service_prices (hmo_id, {col}, price, source, updated_by) VALUES (%s, %s, %s, 'scancare', %s)""",
                    (own["id"], i.id, i.price, who))
            changed.append({"kind": i.kind, "id": i.id, "name": t["name"], "from": before, "to": i.price or None})
    audit_event("scancare_prices_changed", {"changes": changed}, actor_id=user.get("sub"), subject_type="price_list", subject_id=str(own["id"]))
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True, "changed": len(changed)}


class NewScan(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    modality: str = Field("other", max_length=40)
    price: float = Field(..., gt=0, le=100_000_000)


@router.post("/scancare/scans", status_code=201, dependencies=[Depends(require_role(*PRICE_EDITORS))])
def add_scan(payload: NewScan, user=Depends(verify_jwt)):
    """A scan Scancare starts to offer: on the list for the doctors and the counter, at this price."""
    from src.services.grants import SCANCARE, require_prices
    require_prices(user, SCANCARE)      # unless switched off for them on User Access (22 Dec 2026)
    from src.fin.db import q1 as _q1, tx as _tx
    name = " ".join(payload.name.split())
    with _tx() as conn:
        if _q1(conn, "SELECT 1 AS x FROM royan_radiology_catalog WHERE upper(name) = upper(%s) AND is_active", (name,)):
            raise HTTPException(status_code=409, detail=f"{name} is already on the list")
        r = _q1(conn, "INSERT INTO royan_radiology_catalog (name, modality, base_price, is_active) VALUES (%s, %s, %s, true) RETURNING id",
                (name, payload.modality.lower(), payload.price))
    audit_event("scancare_scan_added", {"name": name, "price": payload.price}, actor_id=user.get("sub"), subject_type="radiology_catalog", subject_id=str(r["id"]))
    invalidate_cache_tags("billing", "hospital")
    return set_scancare_prices(PriceChanges(items=[PriceChange(kind="scan", id=r["id"], price=payload.price)]), user) | {"id": r["id"]}


@router.post("/scancare/walk-in", status_code=201)
def scancare_walk_in(payload: ScancareWalkIn, user=Depends(verify_jwt)):
    """Scancare's own front desk: a client walks in (or is referred from outside) for scans, lab tests or both. The
    scans go on Scancare's list; the lab tests open a lab-only visit, so they are on the hospital laboratory's queue
    (the sample is taken once the bill is paid); and one Scancare invoice is raised for everything - paid at Scancare,
    in Scancare's books, numbered in Scancare's own series."""
    from src.fin.db import q as _q, tx as _tx
    from src.routers.billing_hospital import create_coverage_bill
    from src.services.coverage import (catalogue_prices, counter_insurance, get_active_patient_insurance,
                                       scancare_price_list, staff_schemes)
    studies, lab_tests = list(dict.fromkeys(payload.studies)), list(dict.fromkeys(payload.lab_tests))
    special_labs = [s for s in payload.special if s.kind == "lab"]
    if not studies and not lab_tests and not payload.special:
        raise HTTPException(status_code=422, detail="Choose at least one scan or lab test")
    with _tx() as conn:
        if not _q(conn, "SELECT 1 FROM royan_patients WHERE id = %s", (payload.patient_id,)):
            raise HTTPException(status_code=404, detail="Client not found")
        cat = {r["id"]: r for r in _q(conn, "SELECT id, name, modality, base_price FROM royan_radiology_catalog WHERE id = ANY(%s)",
                                      (studies or [0],))}
        labs = {r["id"]: r for r in _q(conn, """SELECT id, code, name, specimen_type, base_price FROM royan_lab_catalog
                                               WHERE id = ANY(%s) AND is_active""", (lab_tests or [0],))}
    referrer = None
    if payload.referral_source == "doctor":
        if not payload.referrer_id:
            raise HTTPException(status_code=422, detail="Choose the doctor who referred the client")
        with _tx() as conn:
            referrer = (_q(conn, "SELECT id, name, facility FROM scancare_referrers WHERE id = %s", (payload.referrer_id,)) or [None])[0]
        if not referrer:
            raise HTTPException(status_code=404, detail="Referring doctor not found")
    referred_by = (f"Dr {referrer['name']}" + (f" ({referrer['facility']})" if referrer.get("facility") else "")) if referrer \
        else client_name() if payload.referral_source == "royan" else (payload.referred_by or None)
    missing = [s for s in studies if s not in cat]
    if missing:
        raise HTTPException(status_code=404, detail=f"Studies not in the radiology tariff: {missing}")
    missing = [t for t in lab_tests if t not in labs]
    if missing:
        raise HTTPException(status_code=404, detail=f"Tests not in the laboratory list: {missing}")

    # Who pays, and the prices - settled before anything is booked, so a problem leaves nothing half done.
    payer = None
    if payload.payer_type:
        if payload.payer_type == "staff":
            schemes = {int(s["id"]) for s in staff_schemes()}
            own = (get_active_patient_insurance(payload.patient_id) or {}).get("hmo_id")
            if int(payload.payer_hmo_id or own or 0) not in schemes:
                raise HTTPException(status_code=422, detail="Choose the staff scheme (Royan, Placeware or Scancare staff)")
        insurance = counter_insurance(payload.patient_id, payload.payer_type, payload.payer_hmo_id, payload.membership_id)
        if payload.payer_type == "hmo" and not insurance:
            raise HTTPException(status_code=422, detail="Choose the HMO")
        payer = {"insurance": insurance}
    own_prices = catalogue_prices((scancare_price_list() or {}).get("id"), labs=lab_tests, scans=studies)
    price = {("scan", s): own_prices["scan"].get(s) or float(cat[s]["base_price"] or 0) for s in studies}
    price |= {("lab", t): own_prices["lab"].get(t) or float(labs[t]["base_price"] or 0) for t in lab_tests}
    changed = {}
    for (k, i), listed in list(price.items()):
        asked = payload.prices.get(f"{k}:{i}")
        if asked is not None and asked > 0 and round(asked, 2) != round(listed, 2):
            price[(k, i)] = round(asked, 2)
            changed[cat[i]["name"] if k == "scan" else labs[i]["name"]] = {"list": listed, "charged": round(asked, 2)}
    unpriced = [cat[i]["name"] if k == "scan" else labs[i]["name"] for (k, i), v in price.items() if not v]
    if unpriced:
        raise HTTPException(status_code=422, detail=f"No price on file for: {', '.join(unpriced)}")

    orders, lab_orders, items, encounter = [], [], [], None
    if lab_tests or special_labs:
        from src.routers.queue_clinical import open_encounter_for_patient
        encounter, _ = open_encounter_for_patient(
            payload.patient_id, department="Laboratory & Diagnostics", chief_complaint=payload.clinical_indication,
            payer_type="private" if payload.payer_type == "scancare" else payload.payer_type,
            membership_id=payload.membership_id,
            payer_hmo_id=payload.payer_hmo_id if payload.payer_type == "staff" else None,
            actor_sub=user.get("sub"), visit_purpose="lab")
        note = "Booked and billed at Scancare" + (f" - referred by {referred_by}" if referred_by else "") \
            + (f". {payload.clinical_indication.strip()}" if (payload.clinical_indication or "").strip() else "")
        for t, charge in [(labs[tid], price[("lab", tid)]) for tid in lab_tests] + [({"name": s.name.strip()}, s.price) for s in special_labs]:
            row = db.table(TABLE_LAB_ORDERS).insert({
                "encounter_id": encounter["id"], "patient_id": payload.patient_id, "test_name": t["name"], "test_code": t.get("code"),
                "catalog_id": t.get("id"), "sample_type": t.get("specimen_type"),
                "urgency": payload.urgency if payload.urgency in ("routine", "urgent", "stat") else "routine",
                "status": "ordered", "ordered_by": user.get("sub") or "Scancare",
                "referral_source": payload.referral_source, "referrer_id": payload.referrer_id if referrer else None,
                "notes": note if t.get("id") else f"Special test, priced at Scancare. {note}",
            }).execute().data[0]
            lab_orders.append(row["id"])
            items.append({"description": t["name"], "category": "lab", "quantity": 1, "unit_price": charge,
                          "source": "lab_order", "source_id": str(row["id"])})
    for c, charge in [(cat[sid], price[("scan", sid)]) for sid in studies] \
            + [({"name": s.name.strip(), "modality": "other"}, s.price) for s in payload.special if s.kind == "scan"]:
        o = create_order(RadiologyOrderCreate(patient_id=payload.patient_id, modality=(c["modality"] or "other").lower(),
                                              radiology_catalog_id=c.get("id"), test_name=c["name"], urgency=payload.urgency,
                                              clinical_indication=payload.clinical_indication,
                                              ordered_by=referred_by or "Walk-in (Scancare)",
                                              ordering_doctor=referred_by or None,
                                              referral_source=payload.referral_source,
                                              referrer_id=payload.referrer_id if referrer else None), user)
        oid = (o.get("order") or o)["id"]
        orders.append(oid)
        items.append({"description": c["name"], "category": "imaging", "quantity": 1, "unit_price": charge,
                      "source": "radiology_order", "source_id": str(oid)})
    # With lab tests the invoice is on the lab visit, so the hospital's cashier never bills those tests again.
    bill = create_coverage_bill((encounter or {}).get("id"), payload.patient_id, items, user, entity=_imaging(), stage="services",
                                notes="Scancare walk-in" + (f" - referred by {referred_by}" if referred_by else ""), payer=payer)
    if changed or payload.special:
        audit_event("scancare_counter_prices", {"changed": changed, "special": [s.model_dump() for s in payload.special]}, actor_id=user.get("sub"),
                    subject_type="bill", subject_id=str((bill.get("bill") or {}).get("id") or ""))
    if encounter:
        invalidate_cache_tags("hospital", "queue", "encounters", "patient_flow")
        realtime_hub.publish("encounter_updates", {"event": "service_visit", "encounter_id": encounter["id"]})
    return {"ok": True, "orders": orders, "lab_orders": lab_orders, "encounter": encounter, **bill}


def _imaging() -> str:
    """The company whose bills a scan sold at the counter goes on: the one that runs imaging (Settings › Hospital identity)."""
    from src.services import companies
    return companies.running("imaging")
