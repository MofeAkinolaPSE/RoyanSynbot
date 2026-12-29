"""
Laboratory Router — RoyanHealth / Royan Hospital
===================================================
Manages lab test orders, sample collection, results entry, and turnaround metrics.

Endpoints:
  POST /lab/orders                       – Place a lab order
  GET  /lab/orders                       – List orders (filter by status/patient)
  GET  /lab/orders/{order_id}            – Get order detail
  POST /lab/orders/{order_id}/collect    – Mark sample collected
  POST /lab/orders/{order_id}/result     – Record lab result
  GET  /lab/turnaround                   – Turnaround time summary
  GET  /lab/critical                     – List unacknowledged critical results
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional

import os
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from src.db import db, audit_event
from src.middleware import verify_jwt, require_role
from src.services.event_service import emit_clinical_event
from src.cache import invalidate_cache_tags
from src.services.clinical_shared import attach_staff_names
from src.services.realtime import realtime_hub
from src.constants import (
    LAB_INTERPRETATION_ALLOWED,
    LAB_ORDER_STATUS_ALLOWED,
    LAB_URGENCY_ALLOWED,
    TABLE_LAB_CATALOG,
    TABLE_HMOS,
    TABLE_PAYER_SERVICE_PRICES,
    TABLE_LAB_ORDERS,
    TABLE_LAB_RESULTS,
    TABLE_LAB_REFERENCE_RANGES,
    TABLE_LAB_SPECIMENS,
    TABLE_LAB_TEST_TEMPLATES,
    TABLE_PATIENTS,
    TABLE_ENCOUNTERS,
    TABLE_PRESCRIPTIONS,
    TABLE_RADIOLOGY_ORDERS,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/lab", tags=["Laboratory"])

ORDER_STATUSES   = LAB_ORDER_STATUS_ALLOWED
URGENCY_LEVELS   = LAB_URGENCY_ALLOWED
INTERPRETATIONS  = LAB_INTERPRETATION_ALLOWED
SPECIMEN_TYPES   = {"blood", "urine", "stool", "sputum", "csf", "swab", "tissue", "serum", "plasma", "other"}


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class LabOrderCreate(BaseModel):
    # Optional so the lab can raise a test itself from the Laboratory page (P13f):
    # when omitted we attach it to the patient's open visit so it still bills.
    encounter_id: Optional[int] = None
    patient_id: int
    test_name: str = Field(..., min_length=1, max_length=200)
    test_code: Optional[str] = None
    loinc_code: Optional[str] = None
    urgency: str = "routine"
    sample_type: Optional[str] = None
    notes: Optional[str] = None
    ordered_by: Optional[str] = None
    external_lab: Optional[str] = None


class SampleCollectedRequest(BaseModel):
    notes: Optional[str] = None
    specimen_type: Optional[str] = None
    container: Optional[str] = None
    volume: Optional[str] = None
    specimen_label: Optional[str] = None
    collected_by: Optional[str] = None


class ReceiveRequest(BaseModel):
    notes: Optional[str] = None
    specimen_id: Optional[int] = None


class RejectRequest(BaseModel):
    rejection_reason: str = Field(..., min_length=1)
    specimen_id: Optional[int] = None


class VerifyRequest(BaseModel):
    notes: Optional[str] = None


class AnalyteValue(BaseModel):
    """One filled-in row of a structured result pop-up (see AnalyteDef for the
    template shape this is validated against)."""
    name: str = Field(..., min_length=1)
    observed_value: Optional[str] = None
    unit: Optional[str] = None
    is_abnormal: Optional[bool] = None     # auto-computed from the template's range if omitted
    comment: Optional[str] = None

    model_config = {"extra": "ignore"}


class ResultParameter(BaseModel):
    """One line of the printed report when the test has no template: e.g. Sodium 138 mg/dl, 135 - 150."""
    name: str = Field(..., min_length=1)
    value: Optional[str] = None
    unit: Optional[str] = None
    reference_range: Optional[str] = None
    is_abnormal: Optional[bool] = None
    section: Optional[str] = None          # the sub-heading it prints under (Macroscopy, Culture, ...)

    model_config = {"extra": "ignore"}


class LabResultCreate(BaseModel):
    result_data: Optional[dict] = None         # flexible: {"haemoglobin": "12.4 g/dL"}
    parameters: Optional[List[ResultParameter]] = None    # report lines for a test with no template
    result_value: Optional[str] = None
    result_unit: Optional[str] = None
    analyte_values: Optional[List[AnalyteValue]] = None   # structured, per-test-template entry
    result_summary: Optional[str] = None
    reference_range: Optional[str] = None
    interpretation: Optional[str] = None
    is_critical: bool = False
    resulted_by: Optional[str] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


class ResultAmendRequest(LabResultCreate):
    """Corrects a verified result. Authenticated results are immutable, so
    this always produces a new row referencing the one it supersedes."""
    amendment_reason: str = Field(..., min_length=1)


class AnalyteDef(BaseModel):
    """One named field in a lab test template, e.g. "Total Bilirubin"."""
    name: str = Field(..., min_length=1)
    unit: Optional[str] = None
    normal_low: Optional[float] = None
    normal_high: Optional[float] = None
    critical_low: Optional[float] = None
    critical_high: Optional[float] = None
    # A free-text normal range ("Male: 40-52", "Negative", "< 5"), for the many
    # analytes whose range isn't a simple numeric low/high. report_parameters
    # prefers this over the computed low-high when present.
    reference_range: Optional[str] = None
    options: Optional[List[str]] = None       # answers to choose from; an empty list = typed, whatever the standard template says
    section: Optional[str] = None             # the sub-heading it prints under

    model_config = {"extra": "ignore"}


class LabTemplateCreate(BaseModel):
    test_name: str = Field(..., min_length=1)
    catalog_id: Optional[int] = None
    analytes: List[AnalyteDef] = Field(..., min_length=1)

    model_config = {"extra": "ignore"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _get_order(order_id: int) -> dict:
    result = db.table(TABLE_LAB_ORDERS).select("*").eq("id", order_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Lab order {order_id} not found")
    return result.data[0]


def _get_active_template(test_name: str) -> Optional[dict]:
    result = (
        db.table(TABLE_LAB_TEST_TEMPLATES)
        .select("*")
        .eq("test_name", test_name)
        .eq("is_active", True)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def _apply_template(template: dict, analyte_values: List["AnalyteValue"]) -> tuple[list, bool, bool]:
    """Validate/enrich submitted analyte values against a template.

    Returns (analytes_out, any_abnormal, any_critical) — analytes_out is what
    gets stored in result_data; the two flags drive the overall
    interpretation/is_critical when the caller didn't set them explicitly.
    """
    defs_by_name = {d["name"].strip().lower(): d for d in (template.get("analytes") or [])}
    analytes_out = []
    any_abnormal = False
    any_critical = False

    for av in analyte_values:
        key = av.name.strip().lower()
        adef = defs_by_name.get(key)
        if adef is None:
            raise HTTPException(
                status_code=422,
                detail=f"'{av.name}' is not a field on the '{template['test_name']}' template (v{template['version']})",
            )
        unit = av.unit or adef.get("unit")
        is_abnormal = av.is_abnormal
        is_critical_flag = False
        numeric_value: Optional[float] = None
        if av.observed_value is not None:
            try:
                numeric_value = float(av.observed_value)
            except ValueError:
                numeric_value = None
        if numeric_value is not None:
            lo, hi = adef.get("normal_low"), adef.get("normal_high")
            if is_abnormal is None and (lo is not None or hi is not None):
                is_abnormal = (lo is not None and numeric_value < lo) or (hi is not None and numeric_value > hi)
            clo, chi = adef.get("critical_low"), adef.get("critical_high")
            if (clo is not None and numeric_value < clo) or (chi is not None and numeric_value > chi):
                is_critical_flag = True

        if is_abnormal:
            any_abnormal = True
        if is_critical_flag:
            any_critical = True

        analytes_out.append({
            "name": adef["name"],
            "observed_value": av.observed_value,
            "unit": unit,
            "normal_low": adef.get("normal_low"),
            "normal_high": adef.get("normal_high"),
            "is_abnormal": bool(is_abnormal),
            "is_critical": is_critical_flag,
            "comment": av.comment,
        })

    return analytes_out, any_abnormal, any_critical


def _get_latest_result(order_id: int) -> Optional[dict]:
    """Most recent result row for an order — an order can have more than one
    once amendments exist, so callers must never fetch unordered."""
    result = (
        db.table(TABLE_LAB_RESULTS)
        .select("*")
        .eq("lab_order_id", order_id)
        .order("id", desc=True)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def _advance_encounter_after_result(encounter_id: Optional[int]) -> None:
    """Move an encounter out of `lab_ordered` once its last lab is resulted.

    THE BUG THIS FIXES, as reported: "on the lab dashboard, it showed resulted.
    But on the OPD dashboard, it still showed lab ordered."

    end_consultation() parks an encounter in `lab_ordered` while results are
    outstanding, but nothing ever moved it back -- resulting a lab updated the
    ORDER and left the ENCOUNTER untouched. So the two screens disagreed
    permanently, and the doctor had no signal that results had arrived.

    The encounter lands in `awaiting_results`, not `billing_pending`: results
    being ready is not the same as the doctor having read them. That distinction
    is what makes the results-review queue possible.

    Best-effort. A lab result must never fail because a queue move failed.
    """
    if not encounter_id:
        return
    try:
        enc = (
            db.table(TABLE_ENCOUNTERS).select("id,status,review_after_results")
            .eq("id", encounter_id).limit(1).execute().data
        )
        if not enc or enc[0].get("status") != "lab_ordered":
            return

        still_pending = (
            db.table(TABLE_LAB_ORDERS).select("id")
            .eq("encounter_id", encounter_id)
            .not_in("status", ["resulted", "sent_out", "cancelled"])
            .limit(1).execute().data
        )
        if still_pending:
            return
        # Scans count too (4 Dec 2026): a visit with a lab back but a CT still out is not "results ready".
        # The radiology report calls this same function, so whichever comes back last moves the visit.
        scans_pending = (
            db.table(TABLE_RADIOLOGY_ORDERS).select("id")
            .eq("encounter_id", encounter_id)
            .not_in("status", ["reported", "completed", "cancelled"])
            .limit(1).execute().data
        )
        if scans_pending:
            return

        # The doctor asked to see the patient again with the results -> back for review ("Results ready").
        # Otherwise the consultation is over: on to the pharmacy if drugs are waiting, else to payment / discharge.
        target = "awaiting_results"
        if enc[0].get("review_after_results") is False:
            rx_pending = [r for r in (
                db.table(TABLE_PRESCRIPTIONS).select("id,status,is_open").eq("encounter_id", encounter_id)
                .in_("status", ["pending", "partially_dispensed"]).execute().data or []
            ) if not (r.get("is_open") and r["status"] == "partially_dispensed")]
            target = "pharmacy_dispensing" if rx_pending else "billing_pending"
        db.table(TABLE_ENCOUNTERS).update({
            "status": target,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", encounter_id).execute()

        invalidate_cache_tags("hospital", "queue", "encounters", "patient_flow")
        realtime_hub.publish("encounter_updates", {
            "event": "results_ready",
            "encounter_id": encounter_id,
            "status": target,
        })
        logger.info("Encounter %s -> %s (all labs resulted)", encounter_id, target)
    except Exception as exc:
        logger.warning("Could not advance encounter %s after result: %s", encounter_id, exc)


def _build_result_row(order: dict, payload: "LabResultCreate", resulted_by: str) -> dict:
    """Build a royan_lab_results row from a result payload — shared by
    record_result (insert/update) and amend_result (always insert)."""
    if payload.interpretation and payload.interpretation not in INTERPRETATIONS:
        raise HTTPException(status_code=422, detail=f"interpretation must be one of {INTERPRETATIONS}")

    data = payload.model_dump(exclude_none=True)
    data.pop("analyte_values", None)
    data.pop("parameters", None)
    params = [p for p in (payload.parameters or []) if p.name.strip() and (p.value or "").strip()]

    if payload.analyte_values:
        template = _get_active_template(order["test_name"])
        if template is None:
            raise HTTPException(
                status_code=422,
                detail=f"No active result template for test '{order['test_name']}' — record a template first or use result_value/result_data instead.",
            )
        analytes_out, any_abnormal, any_critical = _apply_template(template, payload.analyte_values)
        data["result_data"] = {**(payload.result_data or {}), "analytes": analytes_out}
        data["template_id"] = template["id"]
        if not payload.result_summary:
            data["result_summary"] = "; ".join(
                f"{a['name']}: {a['observed_value']}{(' ' + a['unit']) if a.get('unit') else ''}"
                for a in analytes_out if a.get("observed_value") is not None
            )
        if not payload.interpretation:
            data["interpretation"] = "critical" if any_critical else ("abnormal" if any_abnormal else "normal")
        if not payload.is_critical:
            data["is_critical"] = any_critical
        data.pop("result_value", None)
        data.pop("result_unit", None)
    elif params:
        # the lab's own report lines (Scancare report: investigation / observed value / units / normal range)
        from src.services.result_reports import _flag
        analytes_out = [{"name": p.name.strip(), "observed_value": p.value.strip(), "unit": (p.unit or "").strip() or None,
                         "reference_range": (p.reference_range or "").strip() or None,
                         "is_abnormal": bool(p.is_abnormal) if p.is_abnormal is not None
                         else _flag(p.value, p.reference_range, None) in ("H", "L", "A"),
                         "is_critical": False, **({"section": p.section.strip()} if (p.section or "").strip() else {})}
                        for p in params]
        data["result_data"] = {**(payload.result_data or {}), "analytes": analytes_out}
        if not payload.result_summary:
            data["result_summary"] = "; ".join(
                f"{a['name']}: {a['observed_value']}{(' ' + a['unit']) if a.get('unit') else ''}" for a in analytes_out)
        if not payload.interpretation:
            data["interpretation"] = "abnormal" if any(a["is_abnormal"] for a in analytes_out) else "normal"
        data.pop("result_value", None)
        data.pop("result_unit", None)
    elif payload.result_value or payload.result_unit:
        data["result_data"] = {
            **(payload.result_data or {}),
            "value": payload.result_value,
            "unit": payload.result_unit,
        }
        data["result_summary"] = payload.result_summary or " ".join(
            part for part in [payload.result_value, payload.result_unit] if part
        )
        data.pop("result_value", None)
        data.pop("result_unit", None)

    data["lab_order_id"] = order["id"]
    data["patient_id"] = order["patient_id"]
    data["resulted_by"] = resulted_by
    return data


def _mark_critical(order: dict, data: dict, pressed: bool) -> list:
    """Item 4.1: the lines beyond their critical limits (Laboratory > Reference ranges). Marks those lines critical, and
    the result critical when any line is or when the scientist pressed the red button. Returns the critical lines."""
    from src.fin.db import tx as _tx
    from src.services.lab_alerts import critical_lines
    rd = data.get("result_data") if isinstance(data.get("result_data"), dict) else {}
    analytes = rd.get("analytes") or ([{"name": order.get("test_name"), "observed_value": rd.get("value"), "unit": rd.get("unit"),
                                        "reference_range": data.get("reference_range")}] if rd.get("value") is not None else [])
    try:
        with _tx() as conn:
            lines = critical_lines(conn, order.get("test_name"), analytes)
    except Exception as exc:  # a limits lookup failure never blocks a result
        logger.warning("critical-limit check failed for order %s: %s", order.get("id"), exc)
        lines = []
    crit_names = {str(l["name"]).strip().lower() for l in lines}
    for a in rd.get("analytes") or []:
        if str(a.get("name") or "").strip().lower() in crit_names:
            a["is_critical"] = True
            a["is_abnormal"] = True
    if pressed or lines or data.get("is_critical"):
        data["is_critical"] = True
        data["interpretation"] = "critical"
    return lines


def _get_specimen_for_order(order_id: int, specimen_id: Optional[int], statuses: tuple) -> Optional[dict]:
    """Resolve the specimen a receive/reject call applies to: an explicit
    specimen_id if given, else the most recent specimen in one of `statuses`."""
    query = db.table(TABLE_LAB_SPECIMENS).select("*").eq("lab_order_id", order_id)
    if specimen_id:
        query = query.eq("id", specimen_id)
    else:
        query = query.in_("status", list(statuses))
    result = query.order("id", desc=True).limit(1).execute()
    return result.data[0] if result.data else None


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

class LabTestPick(BaseModel):
    test_name: str = Field(..., min_length=1, max_length=200)
    test_code: Optional[str] = None
    sample_type: Optional[str] = None


class LabOrderBatch(BaseModel):
    patient_id: int
    tests: List[LabTestPick] = Field(..., min_length=1, max_length=40)
    urgency: str = "routine"
    notes: Optional[str] = None


@router.post("/orders/batch", status_code=201)
def place_lab_orders(payload: LabOrderBatch, user=Depends(verify_jwt)):
    """The lab raises several tests for a patient at once: one visit, one bill (client, 18 Dec 2026)."""
    placed, seen = [], set()
    for t in payload.tests:
        if t.test_name.strip().lower() in seen:
            continue
        seen.add(t.test_name.strip().lower())
        placed.append(_place(LabOrderCreate(patient_id=payload.patient_id, urgency=payload.urgency, notes=payload.notes,
                                            **t.model_dump(exclude_none=True)), user, bill=False))
    ids = [p["order"]["id"] for p in placed]
    return {"ok": True, "orders": [p["order"] for p in placed], "count": len(ids), "queue_number": placed[0].get("queue_number"),
            **_bill_raised(placed[0]["order"]["encounter_id"], ids, user)}


@router.post("/orders", status_code=201)
def place_lab_order(payload: LabOrderCreate, user=Depends(verify_jwt)):
    """Place a new lab order for a patient encounter."""
    return _place(payload, user)


def _bill_raised(encounter_id: int, ids: list, user: dict) -> dict:
    """Bill the tests the lab itself raised on one bill. An admitted patient's go on the running bill of the stay."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services.stage_billing import bill_these
    out: dict = {}
    with _tx() as conn:
        visit = _q1(conn, "SELECT encounter_type, bed_id, queue_number FROM royan_encounters WHERE id=%s", (encounter_id,)) or {}
    out["queue_number"] = visit.get("queue_number")
    if (visit.get("encounter_type") or "outpatient") == "outpatient" and not visit.get("bed_id"):
        try:
            billed = bill_these("lab_order", ids, user)
            out.update({"bill": billed.get("bill"), "unpriced": billed.get("unpriced")})
        except Exception as exc:   # the orders stand; they show on the cashier's "to bill" list
            logger.error("Billing lab orders %s failed: %s", ids, exc)
    held = [p for p in (_payment(i) for i in ids) if not p["ok"]]
    out["payment"] = held[0] if held else _payment(ids[0])
    return out


def _place(payload: LabOrderCreate, user: dict, bill: bool = True) -> dict:
    if payload.urgency not in URGENCY_LEVELS:
        raise HTTPException(status_code=422, detail=f"urgency must be one of {URGENCY_LEVELS}")

    data = payload.model_dump(exclude_none=True)

    # The lab raised it (no encounter supplied): it goes on the patient's open visit here - never on an old visit
    # imported from Hope - or opens a lab-only visit, and it is billed at once so the patient pays at the cashier
    # before the specimen is taken (12 Dec 2026).
    by_lab = not data.get("encounter_id")
    if by_lab:
        from src.routers.queue_clinical import SERVICE_ONLY_PURPOSES, open_encounter_for_patient
        enc, already = open_encounter_for_patient(payload.patient_id, department="Laboratory & Diagnostics",
                                                  actor_sub=user.get("sub"), visit_purpose="lab")
        data["encounter_id"] = enc["id"]
        if already and enc.get("visit_purpose") in SERVICE_ONLY_PURPOSES and enc.get("status") != "lab_ordered":
            db.table("royan_encounters").update({"status": "lab_ordered"}).eq("id", enc["id"]).execute()

    data["ordered_by"] = payload.ordered_by or user.get("sub") or "system"
    data["status"] = "ordered"

    try:
        result = db.table(TABLE_LAB_ORDERS).insert(data).execute()
    except Exception as exc:
        logger.error("Lab order creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to place lab order")

    order = result.data[0] if result.data else data
    audit_event(
        "lab_order_placed",
        {"test": payload.test_name, "urgency": payload.urgency},
        actor_id=user.get("sub"),
        subject_type="lab_order",
        subject_id=str(order.get("id") or ""),
    )
    out = {"ok": True, "order": order}
    if bill and by_lab and order.get("id"):
        out.update(_bill_raised(data["encounter_id"], [order["id"]], user))
    return out


def _attach_prices(orders: list) -> None:
    """What each test costs, shown when the lab points at it (client, 22 Dec 2026): the amount on its bill, or the price
    list's when it is not billed yet. One query for the whole queue."""
    ids = [int(o["id"]) for o in orders if str(o.get("id") or "").isdigit()]
    if not ids:
        return
    try:
        from src.fin.db import q as _q, tx as _tx
        with _tx() as conn:
            rows = _q(conn, """SELECT o.id, bl.gross_amount AS billed, bl.bill_number, c.base_price
                               FROM royan_lab_orders o
                               LEFT JOIN LATERAL (SELECT i.gross_amount, b.bill_number FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                                  WHERE i.source = 'lab_order' AND i.source_id = o.id::text AND b.status <> 'void'
                                                  ORDER BY i.id DESC LIMIT 1) bl ON TRUE
                               LEFT JOIN LATERAL (SELECT base_price FROM royan_lab_catalog lc
                                                  WHERE lc.is_active AND (lc.id = o.catalog_id OR lc.code = o.test_code
                                                        OR upper(lc.name) = upper(o.test_name) OR upper(lc.abbreviation) = upper(o.test_name))
                                                  ORDER BY (lc.id = o.catalog_id) DESC LIMIT 1) c ON TRUE
                               WHERE o.id = ANY(%s)""", (ids,))
        got = {int(r["id"]): r for r in rows}
        for o in orders:
            r = got.get(int(o["id"])) if str(o.get("id") or "").isdigit() else None
            if not r:
                continue
            amount = r["billed"] if r["billed"] is not None else r["base_price"]
            o["price"] = float(amount) if amount is not None else None
            o["price_bill"] = r["bill_number"]
    except Exception as exc:  # the price is a nicety; the queue must still load
        logger.warning("lab order prices failed: %s", exc)


def _payment(order_id: int) -> dict:
    """The pay-first answer for a test: {ok, reason, bill_number} - private outpatients pay before any of the work."""
    from src.services.stage_billing import clearance
    c = clearance("lab_order", order_id)
    return {"ok": bool(c.get("ok")), "reason": c.get("reason"), "bill_id": c.get("bill_id"), "bill_number": c.get("bill_number")}


def _require_paid(order_id: int) -> None:
    """Nothing is done on a test that is not paid for: not the specimen, the send-out, the result or the report."""
    from src.services.stage_billing import require_clearance
    require_clearance("lab_order", order_id)


@router.get("/stats")
def lab_stats(user=Depends(verify_jwt)):
    """Return aggregate counts per status for the KPI dashboard cards."""
    result = db.table(TABLE_LAB_ORDERS).select("status, urgency, ordered_at").is_("external_source", None).execute()
    rows = result.data or []

    now = datetime.now(timezone.utc)

    pending          = sum(1 for r in rows if r.get("status") in ("ordered", "pending"))
    sample_collecting= sum(1 for r in rows if r.get("status") == "sample_collected")
    processing       = sum(1 for r in rows if r.get("status") == "processing")

    def _when(v) -> Optional[datetime]:
        """ordered_at comes as a datetime from the database (a string only from older code): read either. Read as a
        string only, it always failed, so STAT and urgent overdue were always 0 (found 29 Dec 2026)."""
        try:
            d = v if isinstance(v, datetime) else datetime.fromisoformat(str(v).replace("Z", "+00:00"))
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
        except Exception:
            return None

    def _secs(r: dict) -> float:
        d = _when(r.get("ordered_at"))
        return (now - d).total_seconds() if d else 0.0

    stat_overdue = sum(
        1 for r in rows
        if r.get("urgency") == "stat" and r.get("status") in ("ordered", "pending")
        and r.get("ordered_at") and _secs(r) > 1800
    )
    urgent_overdue = sum(
        1 for r in rows
        if r.get("urgency") == "urgent" and r.get("status") in ("ordered", "pending")
        and r.get("ordered_at") and _secs(r) > 7200
    )

    # The cards count every open test from every day, while the queue shows only the newest; say how much is from earlier
    # days so the number explains itself, and /lab/open lists them (client, 29 Dec 2026: "174 pending" no one could find).
    from src.services.worklist import today_start_utc
    midnight = datetime.fromisoformat(today_start_utc())

    def _earlier(r: dict) -> bool:
        d = _when(r.get("ordered_at"))
        return bool(d and d < midnight)

    open_rows = [r for r in rows if r.get("status") in ("ordered", "pending")]
    return {
        "pending": pending,
        "pending_earlier": sum(1 for r in open_rows if _earlier(r)),
        "sample_collecting": sample_collecting,
        "processing": processing,
        "processing_earlier": sum(1 for r in rows if r.get("status") == "processing" and _earlier(r)),
        "stat_overdue": stat_overdue,
        "urgent_overdue": urgent_overdue,
        "total": len(rows),
    }


OPEN_STAGES = {"pending": ("ordered", "pending"), "processing": ("processing",)}     # as the cards count them
CLOSABLE = ("ordered", "pending", "sample_collected", "received", "processing")      # never done: no result on it
CLOSERS = ("lab", "lab_tech", "laboratory", "lab_senior", "admin", "management")
# why a test is still open: each test lands in exactly one, checked in this order (client, 29 Dec 2026)
OPEN_REASONS = ("visit_ended", "awaiting_payment", "ward", "earlier_day", "today")


def _lagos_day(v) -> Optional[date]:
    from src.services.worklist import LAGOS
    if not v:
        return None
    d = v if isinstance(v, datetime) else datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(LAGOS).date()


@router.get("/open")
def lab_open_tests(stage: str = Query("pending", pattern="^(pending|processing)$"), user=Depends(verify_jwt)):
    """Every test behind a Pending or Processing card, from any day, each with why it is still open and what its charge
    is (client, 29 Dec 2026). The reasons, in order: the visit ended (patient discharged); it waits for payment; the
    patient is on the ward; it is from an earlier day; it is today's. Days waiting are calendar days in Lagos."""
    from src.fin.db import q, tx
    from src.routers.record_cleanup import order_charge
    from src.services.worklist import LAGOS
    with tx() as conn:
        rows = q(conn, """SELECT o.id, o.encounter_id, o.patient_id, o.test_name, o.status, o.urgency, o.ordered_at,
                                 o.sample_collected_at, o.ordered_by, p.mrn AS patient_mrn,
                                 trim(concat_ws(' ', p.first_name, p.middle_name, p.last_name)) AS patient_name,
                                 e.status AS visit_status, e.discharge_at, e.encounter_type, e.bed_id,
                                 EXISTS (SELECT 1 FROM royan_lab_results r WHERE r.lab_order_id = o.id) AS has_result
                          FROM royan_lab_orders o
                          LEFT JOIN royan_patients p ON p.id = o.patient_id
                          LEFT JOIN royan_encounters e ON e.id = o.encounter_id
                          WHERE o.external_source IS NULL AND o.status = ANY(%s)
                          ORDER BY o.ordered_at ASC LIMIT 1500""", (list(OPEN_STAGES[stage]),))
        for r in rows:
            try:
                c = order_charge(conn, "lab", int(r["id"]))
                r["charge"] = {"state": c["state"], "why": c.get("why"), "bill_number": c.get("bill_number"), "amount": c.get("amount")}
            except Exception as exc:
                logger.info("charge check skipped for lab order %s: %s", r["id"], exc)
                r["charge"] = None
    today = datetime.now(LAGOS).date()
    for r in rows:
        payment = None
        if stage == "pending":
            try:
                payment = _payment(r["id"])
            except Exception as exc:
                logger.info("payment check skipped for lab order %s: %s", r["id"], exc)
        r["payment"] = payment
        day = _lagos_day(r.get("ordered_at"))
        r["days_waiting"] = (today - day).days if day else 0
        r["on_ward"] = bool(r.get("bed_id")) or r.get("encounter_type") == "inpatient"
        if r.get("visit_status") == "discharged":
            r["reason"] = "visit_ended"
        elif payment and payment.get("ok") is False:
            r["reason"] = "awaiting_payment"
        elif r["days_waiting"] > 0 and r["on_ward"]:
            r["reason"] = "ward"
        elif r["days_waiting"] > 0:
            r["reason"] = "earlier_day"
        else:
            r["reason"] = "today"
    attach_staff_names(rows, {"ordered_by": "ordered_by_name"})
    groups = {k: sum(1 for r in rows if r["reason"] == k) for k in OPEN_REASONS}
    return {"stage": stage, "count": len(rows), "groups": groups, "orders": rows}


class LabCloseRequest(BaseModel):
    ids: List[int] = Field(..., min_length=1, max_length=300)
    reason: str = Field(..., min_length=5, max_length=300)


@router.post("/orders/close")
def close_lab_orders(body: LabCloseRequest, user=Depends(require_role(*CLOSERS))):
    """Close tests that were never done (client, 29 Dec 2026): the patient left without the sample, did not pay, or the
    doctor dropped the test. Each stays on the record as cancelled with the reason. An unpaid charge comes off its bill
    (the bill is raised again without it, or voided, so the books reverse it); a paid or claimed one is left as it is and
    reported, as the patient may be owed a refund. A test with a result is not closed: verify it, or amend it."""
    from src.fin.db import ex, q1, tx
    from src.routers.record_cleanup import _take_off_bill, order_charge
    who = user.get("name") or user.get("email") or user.get("sub") or "lab"
    closed, skipped, refunds = [], [], []
    for oid in dict.fromkeys(body.ids):
        with tx() as conn:
            o = q1(conn, "SELECT id, patient_id, encounter_id, test_name, status, rebate_payment_id FROM royan_lab_orders WHERE id = %s FOR UPDATE", (oid,))
            if not o or o["status"] not in CLOSABLE:
                skipped.append({"id": oid, "why": "not open any more"})
                continue
            if q1(conn, "SELECT 1 AS x FROM royan_lab_results WHERE lab_order_id = %s LIMIT 1", (oid,)):
                skipped.append({"id": oid, "test_name": o["test_name"], "why": "it has a result: verify it instead"})
                continue
            if o["rebate_payment_id"]:
                skipped.append({"id": oid, "test_name": o["test_name"], "why": "the referring doctor's rebate on it was paid"})
                continue
            charge = order_charge(conn, "lab", oid)
        if charge["state"] == "open":
            try:
                _take_off_bill(charge, o["test_name"] or f"order {oid}", user, "lab")
            except Exception as exc:
                why = exc.detail if isinstance(exc, HTTPException) else "an error"
                logger.warning("lab close: bill change failed for order %s: %s", oid, exc)
                skipped.append({"id": oid, "test_name": o["test_name"], "why": f"its bill could not be changed ({why})"})
                continue
        note = f"Not done: {body.reason.strip()} (closed by {who})"
        with tx() as conn:
            ex(conn, """UPDATE royan_lab_orders SET status = 'cancelled', updated_at = now(),
                               notes = concat_ws(' · ', NULLIF(notes, ''), %s) WHERE id = %s""", (note[:400], oid))
            ex(conn, """INSERT INTO royan_lab_closures (lab_order_id, patient_id, encounter_id, test_name, stage, reason,
                                                        bill_state, bill_why, bill_number, amount, closed_by)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
               (oid, o["patient_id"], o["encounter_id"], o["test_name"], o["status"], body.reason.strip(),
                charge["state"], charge.get("why"), charge.get("bill_number"), charge.get("amount"), who))
        closed.append(oid)
        if charge["state"] == "settled":
            refunds.append({"id": oid, "test_name": o["test_name"], "bill_number": charge.get("bill_number"),
                            "amount": charge.get("amount"), "why": charge.get("why")})
        audit_event("lab_order_closed_not_done", {"test_name": o["test_name"], "reason": body.reason, "charge": charge},
                    actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(oid))
    try:
        invalidate_cache_tags("hospital", "lab", "queue", "billing", "executive")
    except Exception:
        pass
    return {"ok": True, "closed": len(closed), "closed_ids": closed, "skipped": skipped, "paid_not_done": refunds}


@router.get("/closed")
def lab_closed_tests(days: int = Query(30, ge=1, le=365), user=Depends(verify_jwt)):
    """Tests closed as not done in the last days, newest first, with who closed them and their charge."""
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, """SELECT c.*, p.mrn AS patient_mrn, trim(concat_ws(' ', p.first_name, p.middle_name, p.last_name)) AS patient_name,
                                 o.status AS order_status, o.ordered_at
                          FROM royan_lab_closures c
                          LEFT JOIN royan_patients p ON p.id = c.patient_id
                          LEFT JOIN royan_lab_orders o ON o.id = c.lab_order_id
                          WHERE c.closed_at >= now() - (%s || ' days')::interval
                          ORDER BY c.closed_at DESC LIMIT 500""", (str(days),))
    for r in rows:
        # it can come back only as it was: the bill untouched (paid, claimed, or no charge). One taken off a bill is ordered again.
        r["can_reopen"] = not r["reopened_at"] and r["order_status"] == "cancelled" and r["bill_state"] != "open"
    return {"closed": rows}


@router.post("/closed/{closure_id}/reopen")
def reopen_lab_test(closure_id: int, user=Depends(require_role(*CLOSERS))):
    """The patient came back for a test closed as not done: it is open again, as it was."""
    from src.fin.db import ex, q1, tx
    who = user.get("name") or user.get("email") or user.get("sub") or "lab"
    with tx() as conn:
        c = q1(conn, "SELECT * FROM royan_lab_closures WHERE id = %s FOR UPDATE", (closure_id,))
        if not c:
            raise HTTPException(status_code=404, detail="Not found")
        if c["reopened_at"]:
            raise HTTPException(status_code=409, detail="Already reopened")
        if c["bill_state"] == "open":
            raise HTTPException(status_code=409, detail="Its charge was taken off the bill when it was closed. Order the test again, so it is billed.")
        o = q1(conn, "SELECT status FROM royan_lab_orders WHERE id = %s FOR UPDATE", (c["lab_order_id"],))
        if not o or o["status"] != "cancelled":
            raise HTTPException(status_code=409, detail="The test is not closed any more")
        back = c["stage"] if c["stage"] in CLOSABLE else "ordered"
        ex(conn, """UPDATE royan_lab_orders SET status = %s, updated_at = now(),
                           notes = concat_ws(' · ', NULLIF(notes, ''), %s) WHERE id = %s""",
           (back, f"Reopened by {who}"[:200], c["lab_order_id"]))
        ex(conn, "UPDATE royan_lab_closures SET reopened_by = %s, reopened_at = now() WHERE id = %s", (who, closure_id))
    audit_event("lab_order_reopened", {"closure_id": closure_id}, actor_id=user.get("sub"), subject_type="lab_order",
                subject_id=str(c["lab_order_id"]))
    try:
        invalidate_cache_tags("hospital", "lab", "queue")
    except Exception:
        pass
    return {"ok": True, "order_id": c["lab_order_id"], "status": back}


def _midnight(day: date) -> str:
    """The start of that day in Lagos."""
    from src.services.worklist import LAGOS
    return datetime(day.year, day.month, day.day, tzinfo=LAGOS).isoformat()


def _find_orders(text: str, limit: int, date_from: Optional[date] = None, date_to: Optional[date] = None) -> list:
    """The lab's search box looks through every order, not only those on the screen (client, 17 Dec 2026)."""
    from src.fin.db import q as _q, tx as _tx
    from src.routers.dept_history import _patients_like
    text = " ".join(text.split())
    words = text.split()[:6]
    with _tx() as conn:
        people = _patients_like(conn, text)
        tight = "".join(ch for ch in text if ch.isdigit())
        if len(tight) >= 7:
            people += [r["id"] for r in _q(conn, "SELECT id FROM royan_patients WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') LIKE %s LIMIT 50", (f"%{tight[-10:]}",))]
        return [r["id"] for r in _q(conn, f"""
            SELECT id FROM royan_lab_orders WHERE external_source IS NULL
               AND (patient_id = ANY(%s) OR id::text = %s OR ({' AND '.join(['test_name ILIKE %s'] * len(words))}))
               AND ordered_at >= COALESCE(%s::timestamptz, '-infinity') AND ordered_at < COALESCE(%s::timestamptz, 'infinity')
            ORDER BY ordered_at DESC LIMIT %s""", (people, text.lstrip('#'), *[f"%{w}%" for w in words],
                                                   _midnight(date_from) if date_from else None,
                                                   _midnight(date_to + timedelta(days=1)) if date_to else None, limit))]


@router.get("/orders")
def list_lab_orders(
    status: Optional[str] = Query(None),
    patient_id: Optional[int] = Query(None),
    encounter_id: Optional[int] = Query(None),
    urgency: Optional[str] = Query(None),
    ordered_by: Optional[str] = Query(None, description="Filter to orders placed by this user (JWT sub)"),
    view: Optional[str] = Query(None, pattern="^(active|done)$", description="active: still to do (any day); done: resulted today"),
    search: Optional[str] = Query(None, max_length=80, description="patient name, MRN, card number or phone, the test, or the order number: any day, any status"),
    date_from: Optional[date] = Query(None, description="ordered on or after this day (Lagos)"),
    date_to: Optional[date] = Query(None, description="ordered on or before this day (Lagos)"),
    limit: int = Query(50, ge=1, le=500),
    user=Depends(verify_jwt),
):
    found = _find_orders(search, limit, date_from, date_to) if (search or "").strip() else None
    query = db.table(TABLE_LAB_ORDERS).select("*").is_("external_source", None).order("ordered_at", desc=True).limit(limit)
    from src.services.worklist import apply_view
    if found is not None:
        query, view = query.in_("id", found or [0]), None      # whatever its state: the box finds it
    query = apply_view(query, view, {"ordered", "sample_collected", "processing", "sent_out"}, {"resulted"}, "updated_at")
    if date_from:
        query = query.gte("ordered_at", _midnight(date_from))
    if date_to:
        query = query.lt("ordered_at", _midnight(date_to + timedelta(days=1)))
    if status:
        query = query.eq("status", status)
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if encounter_id:
        query = query.eq("encounter_id", encounter_id)
    if urgency:
        query = query.eq("urgency", urgency)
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
                    "id,mrn,first_name,middle_name,last_name,gender,date_of_birth,blood_group,phone"
                ).in_("id", pid_set).execute()
                pt_map = {p["id"]: p for p in (pt_rows.data or [])}
                for order in orders:
                    p = pt_map.get(order.get("patient_id"))
                    if p:
                        fn = " ".join(x for x in ((p.get("first_name") or "").strip(), (p.get("middle_name") or "").strip()) if x)
                        ln = (p.get("last_name") or "").strip()
                        order["patient_name"]        = f"{fn} {ln}".strip() or None
                        order["patient_mrn"]         = p.get("mrn")
                        order["patient_gender"]      = p.get("gender")
                        order["patient_dob"]         = p.get("date_of_birth")
                        order["patient_blood_group"] = p.get("blood_group")
                        order["patient_phone"]       = p.get("phone")
        except Exception as exc:
            logger.warning("lab order patient enrichment failed: %s", exc)

    from src.services.who_pays import attach as _who_pays
    _who_pays(orders)
    _attach_prices(orders)

    # "Req. By" on the worklist is a name, not a raw JWT sub.
    attach_staff_names(orders, {"ordered_by": "ordered_by_name"})
    for o in orders:
        if o.get("status") in ("ordered", "sample_collected", "processing", "sent_out"):
            try:
                o["payment"] = _payment(o["id"])
            except Exception as exc:
                logger.info("payment check skipped for lab order %s: %s", o.get("id"), exc)
    # A private patient's test reaches the lab's list once it is paid (lab, 23 Dec 2026: a test the patient then would not
    # pay for was already on the list, and was done free). Untouched ones wait apart; the search box still finds them.
    waiting: list = []
    if view == "active" and found is None:
        waiting = [o for o in orders if o.get("status") == "ordered" and (o.get("payment") or {}).get("ok") is False]
        if waiting:
            held = {o["id"] for o in waiting}
            orders = [o for o in orders if o["id"] not in held]
    return {"orders": orders, "count": len(orders),
            "awaiting_payment": [{k: o.get(k) for k in ("id", "test_name", "patient_name", "patient_mrn", "ordered_at")}
                                 | {"bill_number": (o.get("payment") or {}).get("bill_number"), "reason": (o.get("payment") or {}).get("reason")}
                                 for o in waiting]}


@router.get("/orders/{order_id}")
def get_lab_order(order_id: int, user=Depends(verify_jwt)):
    order = _get_order(order_id)
    result = _get_latest_result(order_id)
    specimens = (
        db.table(TABLE_LAB_SPECIMENS)
        .select("*")
        .eq("lab_order_id", order_id)
        .order("id", desc=True)
        .execute()
    )
    # "the test should show who authenticated that result" — these columns hold a
    # JWT uuid, so the panel was printing one. Resolved to names on read.
    if result:
        attach_staff_names([result], {
            "resulted_by": "resulted_by_name",
            "verified_by": "verified_by_name",
        })
    attach_staff_names(specimens.data or [], {"collected_by": "collected_by_name", "received_by": "received_by_name"})
    attach_staff_names([order], {"ordered_by": "ordered_by_name"})   # a name on the panel, never the login id
    if not result and order.get("status") != "cancelled" and not order.get("external_source"):
        order["payment"] = _payment(order_id)
    return {"order": order, "result": result, "specimens": specimens.data or []}


@router.post("/orders/{order_id}/collect")
def collect_sample(order_id: int, payload: SampleCollectedRequest, user=Depends(verify_jwt)):
    """Mark a sample as collected and log the specimen."""
    order = _get_order(order_id)
    if order["status"] != "ordered":
        raise HTTPException(status_code=409, detail=f"Order is '{order['status']}'; sample collection requires 'ordered' status")
    _require_paid(order_id)   # pay before the sample is taken (private outpatients)

    now_iso = datetime.now(timezone.utc).isoformat()
    specimen_type = payload.specimen_type or order.get("sample_type") or "blood"
    if specimen_type not in SPECIMEN_TYPES:
        specimen_type = "other"
    collected_by = payload.collected_by or user.get("sub") or "system"

    specimen = None
    try:
        specimen_result = db.table(TABLE_LAB_SPECIMENS).insert({
            "lab_order_id": order_id,
            "patient_id": order["patient_id"],
            "specimen_type": specimen_type,
            "specimen_label": payload.specimen_label,
            "volume": payload.volume,
            "container": payload.container,
            # One click (client walkthrough, 8 Dec 2026): the lab collects at its own bench, so a collected sample is
            # received at once and the order goes straight to results - no separate "Receive specimen" step.
            "status": "received",
            "collected_by": collected_by,
            "collected_at": now_iso,
            "received_at": now_iso,
            "notes": payload.notes,
        }).execute()
        specimen = specimen_result.data[0] if specimen_result.data else None
    except Exception as exc:
        logger.error("Lab specimen insert failed: %s", exc)

    db.table(TABLE_LAB_ORDERS).update({
        "status": "processing",
        "sample_collected_at": now_iso,
        "notes": payload.notes or order.get("notes"),
    }).eq("id", order_id).execute()

    audit_event(
        "lab_sample_collected",
        {"specimen_id": specimen.get("id") if specimen else None},
        actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id),
    )
    emit_clinical_event(
        event_type="LAB_SAMPLE_COLLECTED",
        encounter_id=order.get("encounter_id"),
        patient_id=order.get("patient_id"),
        entity_type="lab_order", entity_id=order_id,
        performed_by=user.get("sub"),
        event_data={"test_name": order.get("test_name")},
    )
    if specimen:
        emit_clinical_event(
            event_type="SPECIMEN_COLLECTED",
            encounter_id=order.get("encounter_id"),
            patient_id=order.get("patient_id"),
            entity_type="lab_specimen", entity_id=specimen["id"],
            performed_by=user.get("sub"),
            event_data={"specimen_type": specimen_type},
        )
    return {"ok": True, "order_id": order_id, "status": "processing", "specimen": specimen}


@router.post("/orders/{order_id}/receive")
def receive_specimen(order_id: int, payload: ReceiveRequest, user=Depends(verify_jwt)):
    """Mark a collected specimen as received by the lab and start processing."""
    order = _get_order(order_id)
    if order["status"] != "sample_collected":
        raise HTTPException(status_code=409, detail=f"Order is '{order['status']}'; receiving requires 'sample_collected' status")
    _require_paid(order_id)

    now_iso = datetime.now(timezone.utc).isoformat()
    specimen = _get_specimen_for_order(order_id, payload.specimen_id, ("collected",))
    if specimen:
        db.table(TABLE_LAB_SPECIMENS).update({
            "status": "received",
            "received_at": now_iso,
            "notes": payload.notes or specimen.get("notes"),
        }).eq("id", specimen["id"]).execute()

    db.table(TABLE_LAB_ORDERS).update({"status": "processing"}).eq("id", order_id).execute()

    audit_event(
        "lab_specimen_received",
        {"specimen_id": specimen.get("id") if specimen else None},
        actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id),
    )
    return {"ok": True, "order_id": order_id, "status": "processing", "specimen_id": specimen.get("id") if specimen else None}


@router.post("/orders/{order_id}/reject")
def reject_specimen(order_id: int, payload: RejectRequest, user=Depends(verify_jwt)):
    """Reject a specimen and reopen the order for a redraw."""
    order = _get_order(order_id)
    if order["status"] not in ("sample_collected", "processing"):
        raise HTTPException(status_code=409, detail=f"Order is '{order['status']}'; rejection requires 'sample_collected' or 'processing' status")

    specimen = _get_specimen_for_order(order_id, payload.specimen_id, ("collected", "received"))
    if specimen:
        db.table(TABLE_LAB_SPECIMENS).update({
            "status": "rejected",
            "rejection_reason": payload.rejection_reason,
        }).eq("id", specimen["id"]).execute()

    db.table(TABLE_LAB_ORDERS).update({
        "status": "ordered",
        "sample_collected_at": None,
    }).eq("id", order_id).execute()

    audit_event(
        "lab_specimen_rejected",
        {"reason": payload.rejection_reason, "specimen_id": specimen.get("id") if specimen else None},
        actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id),
    )
    return {"ok": True, "order_id": order_id, "status": "ordered", "specimen_id": specimen.get("id") if specimen else None}


@router.post("/orders/{order_id}/result", status_code=201)
def record_result(order_id: int, payload: LabResultCreate, user=Depends(verify_jwt)):
    """Record the lab result for an order. An unverified result is updated
    in place on re-submission; a verified result must go through
    /result/amend instead, since authenticated results are immutable."""
    order = _get_order(order_id)
    if order["status"] == "cancelled":
        raise HTTPException(status_code=409, detail="Order is cancelled")

    existing = _get_latest_result(order_id)
    if existing and existing.get("verified_at"):
        raise HTTPException(
            status_code=409,
            detail="Result already verified — use POST /lab/orders/{order_id}/result/amend to correct it",
        )
    if not existing:
        _require_paid(order_id)
    if not existing and order["status"] == "sample_collected":   # collected before the one-click change: receive now
        db.table(TABLE_LAB_ORDERS).update({"status": "processing"}).eq("id", order_id).execute()
        order["status"] = "processing"
    if not existing and order["status"] not in ("processing", "sent_out"):
        raise HTTPException(
            status_code=409,
            detail=f"Order is '{order['status']}'; recording a result requires the specimen to be received first ('processing'), or the order to be 'sent_out'",
        )

    resulted_by = payload.resulted_by or user.get("sub") or "system"
    data = _build_result_row(order, payload, resulted_by)
    crit_lines = _mark_critical(order, data, payload.is_critical)
    is_critical = bool(data.get("is_critical"))

    try:
        if existing:
            result = db.table(TABLE_LAB_RESULTS).update(data).eq("id", existing["id"]).execute()
        else:
            result = db.table(TABLE_LAB_RESULTS).insert(data).execute()
    except Exception as exc:
        logger.error("Lab result save failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save result")

    # Update order status
    db.table(TABLE_LAB_ORDERS).update({"status": "resulted", "updated_at": datetime.now(timezone.utc).isoformat()}).eq("id", order_id).execute()
    _advance_encounter_after_result(order.get("encounter_id"))

    # the first result: the test was done, so what it uses comes off the lab's shelf (services/store_use)
    stock_used = []
    if not existing:
        from src.services.store_use import take_for_order_safely
        stock_used = take_for_order_safely(order_id, str(user.get("email") or user.get("sub") or "lab"))

    res_row = result.data[0] if result.data else {**data, "id": existing["id"] if existing else None}
    alert = None
    if is_critical:
        logger.warning("CRITICAL lab result for order %s patient %s", order_id, order["patient_id"])
        from src.services.lab_alerts import raise_critical
        try:
            alert = raise_critical(order, res_row.get("id"), crit_lines, payload.is_critical, user.get("sub"))
        except Exception as exc:
            logger.error("Critical alert for order %s failed: %s", order_id, exc)
        audit_event("lab_critical_result", {"test": order.get("test_name")}, actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id))
        emit_clinical_event(
            event_type="LAB_RESULT_CRITICAL",
            encounter_id=order.get("encounter_id"),
            patient_id=order.get("patient_id"),
            entity_type="lab_order", entity_id=order_id,
            performed_by=user.get("sub"),
            event_data={"test_name": order.get("test_name"), "is_critical": True},
        )
    elif not existing:
        from src.services.lab_alerts import result_back
        result_back(order, data.get("interpretation") == "abnormal", user.get("sub"))

    audit_event("lab_result_recorded", {"interpretation": data.get("interpretation")}, actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id))
    emit_clinical_event(
        event_type="LAB_RESULT_READY",
        encounter_id=order.get("encounter_id"),
        patient_id=order.get("patient_id"),
        entity_type="lab_order", entity_id=order_id,
        performed_by=user.get("sub"),
        event_data={
            "test_name": order.get("test_name"),
            "interpretation": data.get("interpretation"),
            "is_critical": is_critical,
        },
    )
    # emit_clinical_event only writes to the audit log — nothing pushes this
    # to connected clients without it, so the OPD queue/doctor dashboard
    # would only pick a new result up on a manual refresh.
    if order.get("encounter_id"):
        realtime_hub.publish("encounter_updates", {
            "event": "lab_result_ready",
            "encounter_id": order.get("encounter_id"),
            "order_id": order_id,
            "test_name": order.get("test_name"),
            "is_critical": is_critical,
        })
    return {"ok": True, "result": res_row, "alert": alert, "critical_lines": [l["text"] for l in crit_lines], "stock_used": stock_used}


@router.post("/orders/{order_id}/verify")
def verify_result(order_id: int, payload: VerifyRequest, user=Depends(verify_jwt)):
    """Verify and authenticate the current lab result. This also serves as
    critical-result acknowledgement — /lab/critical already filters on
    verified_at IS NULL. Authenticated results are immutable from here on;
    corrections go through /result/amend instead."""
    order = _get_order(order_id)
    result = _get_latest_result(order_id)
    if not result:
        raise HTTPException(status_code=404, detail="No result recorded for this order yet")
    if result.get("verified_at"):
        raise HTTPException(
            status_code=409,
            detail=f"Already verified by {result.get('verified_by') or 'unknown'} at {result['verified_at']}",
        )

    now_iso = datetime.now(timezone.utc).isoformat()
    verified_by = user.get("sub") or "system"
    db.table(TABLE_LAB_RESULTS).update({
        "verified_by": verified_by,
        "verified_at": now_iso,
    }).eq("id", result["id"]).execute()

    audit_event("lab_result_verified", {"test_name": order.get("test_name")}, actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id))
    emit_clinical_event(
        event_type="LAB_RESULT_VERIFIED",
        encounter_id=order.get("encounter_id"),
        patient_id=order.get("patient_id"),
        entity_type="lab_order", entity_id=order_id,
        performed_by=user.get("sub"),
        event_data={"test_name": order.get("test_name"), "result_id": result["id"]},
    )
    return {"ok": True, "order_id": order_id, "result_id": result["id"], "verified_by": verified_by, "verified_at": now_iso}


@router.post("/orders/{order_id}/result/amend", status_code=201)
def amend_result(order_id: int, payload: ResultAmendRequest, user=Depends(verify_jwt)):
    """Correct a verified result. Authenticated results are immutable, so
    this inserts a new row referencing the one it supersedes rather than
    editing verified_by/verified_at in place. The amendment starts its own
    verify cycle — verified_by/verified_at are left null on the new row."""
    order = _get_order(order_id)
    prior = _get_latest_result(order_id)
    if not prior or not prior.get("verified_at"):
        raise HTTPException(status_code=409, detail="No verified result exists to amend")

    resulted_by = payload.resulted_by or user.get("sub") or "system"
    data = _build_result_row(order, payload, resulted_by)
    crit_lines = _mark_critical(order, data, payload.is_critical)
    data["amends_result_id"] = prior["id"]
    data["amendment_reason"] = payload.amendment_reason

    try:
        result = db.table(TABLE_LAB_RESULTS).insert(data).execute()
    except Exception as exc:
        logger.error("Lab result amendment insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save amended result")

    res_row = result.data[0] if result.data else data
    audit_event(
        "lab_result_amended",
        {"prior_result_id": prior["id"], "reason": payload.amendment_reason},
        actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id),
    )
    emit_clinical_event(
        event_type="LAB_RESULT_READY",
        encounter_id=order.get("encounter_id"),
        patient_id=order.get("patient_id"),
        entity_type="lab_order", entity_id=order_id,
        performed_by=user.get("sub"),
        event_data={"test_name": order.get("test_name"), "amended": True, "amends_result_id": prior["id"]},
    )
    alert = None
    if data.get("is_critical"):
        from src.services.lab_alerts import raise_critical
        try:
            alert = raise_critical(order, res_row.get("id"), crit_lines, payload.is_critical, user.get("sub"))
        except Exception as exc:
            logger.error("Critical alert for amended order %s failed: %s", order_id, exc)
    return {"ok": True, "result": res_row, "alert": alert, "critical_lines": [l["text"] for l in crit_lines]}


@router.get("/orders/{order_id}/results")
def list_result_versions(order_id: int, user=Depends(verify_jwt)):
    """All result-row versions for an order, oldest first — the amendment trail."""
    _get_order(order_id)
    result = (
        db.table(TABLE_LAB_RESULTS)
        .select("*")
        .eq("lab_order_id", order_id)
        .order("id")
        .execute()
    )
    return {"results": result.data or [], "count": len(result.data or [])}


# ─── Lab Test Templates ───────────────────────────────────────────────────────
# Per-test structured result templates (item 19: attendants manually
# transcribe Mindray readings into named fields per test, e.g. "Serum
# Bilirubin" → "Total Bilirubin" / "Direct Bilirubin").

@router.get("/templates/overview")
def lab_templates_overview(user=Depends(verify_jwt)):
    """Every test with the lines its result form opens with, whether the lab set them, and what the lab is asked to check."""
    from src.fin.db import plain, tx as _tx
    from src.services.lab_templates import overview
    with _tx() as conn:
        return plain(overview(conn))


@router.get("/templates/editor")
def lab_template_editor(test_name: str = Query(..., min_length=1), catalog_id: Optional[int] = Query(None), user=Depends(verify_jwt)):
    """One test's lines to edit: what is in use, the lines without the lab's changes, and who changed them."""
    from src.fin.db import plain, tx as _tx
    from src.services.lab_templates import editor
    with _tx() as conn:
        return plain(editor(conn, test_name, catalog_id))


@router.post("/templates/reset", dependencies=[Depends(require_role("lab", "lab_tech", "laboratory", "admin", "management"))])
def reset_lab_template(test_name: str = Query(..., min_length=1), user=Depends(verify_jwt)):
    """Back to the lines the test had before the lab changed them. Past versions are kept; the results already written
    take those lines' ranges again (client, 29 Dec 2026)."""
    db.table(TABLE_LAB_TEST_TEMPLATES).update({"is_active": False}).eq("test_name", test_name).eq("is_active", True).execute()
    moved = _ranges_to_past_results(test_name, None, user)
    audit_event("lab_template_reset", {"test_name": test_name, "past_results_updated": moved["results"]},
                actor_id=user.get("sub"), subject_type="lab_test_template", subject_id=test_name)
    return {"ok": True, "past_results_updated": moved["results"]}


def _ranges_to_past_results(test_name: str, lines: Optional[list], user: dict) -> dict:
    """The test's ranges, as now set, on the results already written in Roy (services/lab_templates). Never blocks a save."""
    from src.fin.db import tx as _tx
    from src.services import lab_templates
    try:
        with _tx() as conn:
            if lines is None:
                lines = lab_templates.resolve(conn, test_name).get("parameters") or []
            return lab_templates.apply_to_past_results(conn, test_name, lines, user.get("sub"), user.get("email"))
    except Exception as exc:
        logger.warning("The new ranges of %s did not reach the earlier results: %s", test_name, exc)
        return {"results": 0, "lines": 0}


@router.post("/templates", status_code=201, dependencies=[Depends(require_role("lab", "lab_tech", "laboratory", "admin", "management"))])
def create_lab_template(payload: LabTemplateCreate, user=Depends(verify_jwt)):
    """Create a lab test template, or a new version if one is already active
    for this test_name (the prior version is deactivated, not deleted, so
    existing results keep resolving to the template they were entered against)."""
    names = [a.name.strip().lower() for a in payload.analytes]
    if len(set(names)) != len(names):
        raise HTTPException(status_code=422, detail="Two lines have the same name")
    existing = (
        db.table(TABLE_LAB_TEST_TEMPLATES)
        .select("id,version,is_active")
        .eq("test_name", payload.test_name)
        .execute()
    )
    next_version = max([r["version"] for r in existing.data or []], default=0) + 1
    for row in existing.data or []:
        if row["is_active"]:
            db.table(TABLE_LAB_TEST_TEMPLATES).update({"is_active": False}).eq("id", row["id"]).execute()

    data = {
        "test_name": payload.test_name,
        "catalog_id": payload.catalog_id,
        "version": next_version,
        "analytes": [a.model_dump(exclude_none=True) for a in payload.analytes],
        "created_by": user.get("sub") or "system",
    }
    try:
        result = db.table(TABLE_LAB_TEST_TEMPLATES).insert(data).execute()
    except Exception as exc:
        logger.error("Lab template creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save lab test template")

    template = result.data[0] if result.data else data
    # a changed range reaches the results already written and verified, not only new ones (client, 29 Dec 2026)
    moved = _ranges_to_past_results(payload.test_name, data["analytes"], user)
    audit_event(
        "lab_template_created",
        {"test_name": payload.test_name, "version": next_version, "past_results_updated": moved["results"], "lines_updated": moved["lines"]},
        actor_id=user.get("sub"),
        subject_type="lab_test_template",
        subject_id=str(template.get("id") or ""),
    )
    return {"ok": True, "template": template, "past_results_updated": moved["results"]}


@router.get("/templates")
def list_lab_templates(
    test_name: Optional[str] = Query(None),
    active_only: bool = Query(True),
    user=Depends(verify_jwt),
):
    """List lab test templates, optionally filtered by test name."""
    query = db.table(TABLE_LAB_TEST_TEMPLATES).select("*").order("test_name")
    if test_name:
        query = query.ilike("test_name", f"%{test_name.strip()}%")
    if active_only:
        query = query.eq("is_active", True)
    result = query.execute()
    return {"templates": result.data or [], "count": len(result.data or [])}


@router.get("/templates/for-test")
def get_template_for_test(
    test_name: str = Query(..., min_length=1),
    user=Depends(verify_jwt),
):
    """Fetch the active analyte template for a test name — this is what
    drives the per-patient result entry pop-up card."""
    template = _get_active_template(test_name)
    return {"template": template}


@router.get("/turnaround")
def lab_turnaround(
    limit: int = Query(50, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """Return TAT data from the royan_lab_turnaround view."""
    try:
        import psycopg2.extras
        conn = db.pool.getconn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cur.execute(
            "SELECT * FROM public.royan_lab_turnaround ORDER BY ordered_at DESC LIMIT %s",
            (limit,)
        )
        rows = [dict(r) for r in cur.fetchall()]
        cur.close()
        db.pool.putconn(conn)
        return {"records": rows, "count": len(rows)}
    except Exception as exc:
        logger.error("Turnaround query failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to fetch turnaround data")


@router.get("/critical")
def critical_results(user=Depends(verify_jwt)):
    """List all critical lab results that have not been verified. Enriched
    with the parent order's test_name and the patient's name/MRN so this can
    drive a clickable worklist — note `id` here is the *result* row id, the
    order to open is `lab_order_id`."""
    result = db.table(TABLE_LAB_RESULTS).select("*") \
        .eq("is_critical", True) \
        .is_("verified_at", None) \
        .order("resulted_at", desc=True) \
        .execute()
    rows = result.data or []

    if rows:
        try:
            order_ids = list({r["lab_order_id"] for r in rows if r.get("lab_order_id") is not None})
            orders = db.table(TABLE_LAB_ORDERS).select("id,test_name,urgency,status").in_("id", order_ids).execute()
            order_map = {o["id"]: o for o in (orders.data or [])}
            pid_set = list({r["patient_id"] for r in rows if r.get("patient_id") is not None})
            pt_rows = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", pid_set).execute()
            pt_map = {p["id"]: p for p in (pt_rows.data or [])}
            for r in rows:
                o = order_map.get(r.get("lab_order_id"))
                if o:
                    r["test_name"] = o.get("test_name")
                    r["urgency"] = o.get("urgency")
                    r["order_status"] = o.get("status")
                p = pt_map.get(r.get("patient_id"))
                if p:
                    fn = (p.get("first_name") or "").strip()
                    ln = (p.get("last_name") or "").strip()
                    r["patient_name"] = f"{fn} {ln}".strip() or None
                    r["patient_mrn"] = p.get("mrn")
        except Exception as exc:
            logger.warning("critical results enrichment failed: %s", exc)

    return {"critical_results": rows, "count": len(rows)}


# ─── Critical-result alerts (item 4.1) ───────────────────────────────────────

class CriticalAlertAck(BaseModel):
    note: Optional[str] = None


@router.get("/critical-alerts/mine")
def my_critical_alerts(user=Depends(verify_jwt)):
    """Critical results sent to me that I have not acknowledged: the pop-up every page shows."""
    from src.services.lab_alerts import my_open_alerts
    sub = str(user.get("sub") or "")
    if len(sub) != 36:
        return {"alerts": []}
    return {"alerts": my_open_alerts(sub)}


@router.get("/critical-alerts")
def list_critical_alerts(hours: int = Query(48, ge=1, le=24 * 30), order_id: Optional[int] = Query(None),
                         user=Depends(verify_jwt)):
    """Critical alerts raised lately (or for one order), with who has and has not seen each one: the lab's follow-up list."""
    from src.services.lab_alerts import recent_alerts
    return {"alerts": recent_alerts(hours, order_id)}


@router.post("/critical-alerts/{alert_id}/ack")
def acknowledge_critical_alert(alert_id: int, payload: CriticalAlertAck, user=Depends(verify_jwt)):
    """I have seen this critical result (with what I am doing about it, optionally)."""
    from src.services.lab_alerts import acknowledge
    sub = str(user.get("sub") or "")
    if len(sub) != 36:
        raise HTTPException(status_code=403, detail="Sign in with a staff account to acknowledge an alert")
    try:
        out = acknowledge(alert_id, sub, user.get("name") or user.get("email"), payload.note)
    except LookupError:
        raise HTTPException(status_code=404, detail="Alert not found")
    audit_event("lab_critical_acknowledged", {"alert_id": alert_id, "note": payload.note}, actor_id=sub,
                subject_type="lab_critical_alert", subject_id=str(alert_id))
    return out


@router.post("/orders/{order_id}/alert")
def alert_critical_now(order_id: int, user=Depends(verify_jwt)):
    """The lab's red button on a result already saved: mark it critical and alert the doctor and the nurse now."""
    from src.services.lab_alerts import raise_critical
    order = _get_order(order_id)
    result = _get_latest_result(order_id)
    if not result:
        raise HTTPException(status_code=409, detail="Enter the result first, then send the alert")
    if not result.get("is_critical"):
        db.table(TABLE_LAB_RESULTS).update({"is_critical": True, "interpretation": "critical"}).eq("id", result["id"]).execute()
    from src.fin.db import tx as _tx
    from src.services.lab_alerts import critical_lines
    rd = result.get("result_data") if isinstance(result.get("result_data"), dict) else {}
    with _tx() as conn:
        lines = critical_lines(conn, order.get("test_name"), rd.get("analytes") or [])
    alert = raise_critical(order, result["id"], lines, True, user.get("sub"))
    audit_event("lab_critical_result", {"test": order.get("test_name"), "button": True}, actor_id=user.get("sub"),
                subject_type="lab_order", subject_id=str(order_id))
    return {"ok": True, "alert": alert}


# ─── Lab Catalog Search ───────────────────────────────────────────────────────

# -- Test catalogue -----------------------------------------------------------
#
# "we need to see the different types of tests, and the cost of those tests, and
# have the ability to add a new test and the information that comes along with
# the test."
#
# Only /catalog/search existed, which serves a typeahead and nothing else --
# there was no way to see the catalogue as a list, and no way to add to it.
# Migration 200 priced 281 of 288 tests, so the cost is now real data rather
# than a column of zeros.

class LabCatalogEntry(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    code: Optional[str] = Field(None, max_length=50)
    category: Optional[str] = Field(None, max_length=60)
    specimen_type: Optional[str] = Field(None, max_length=60)
    unit: Optional[str] = Field(None, max_length=40)
    reference_range: Optional[str] = Field(None, max_length=200)
    turnaround_hours: Optional[int] = Field(None, ge=0, le=720)
    base_price: Optional[float] = Field(None, ge=0)
    loinc_code: Optional[str] = Field(None, max_length=40)
    requires_fasting: Optional[bool] = None
    is_active: Optional[bool] = None


@router.get("/catalog")
def list_lab_catalog(
    q: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    include_inactive: bool = Query(False),
    limit: int = Query(300, ge=1, le=1000),
    user=Depends(verify_jwt),
):
    """The full test catalogue, with prices."""
    try:
        query = db.table(TABLE_LAB_CATALOG).select(
            "id,name,code,loinc_code,category,specimen_type,unit,reference_range,"
            "turnaround_hours,base_price,requires_fasting,is_active,external_source"
        )
        if not include_inactive:
            query = query.eq("is_active", True)
        if category:
            query = query.eq("category", category)
        if q:
            query = query.ilike("name", "%%%s%%" % q)
        rows = query.order("name").limit(limit).execute().data or []
    except Exception as exc:
        logger.warning("Lab catalogue listing failed: %s", exc)
        return {"tests": [], "count": 0, "unpriced": 0, "categories": []}

    # Surfaced rather than left for someone to notice on an invoice: an unpriced
    # test bills at zero.
    unpriced = sum(1 for r in rows if not (r.get("base_price") or 0))

    try:
        all_rows = db.table(TABLE_LAB_CATALOG).select("category").execute().data or []
        categories = sorted({(r.get("category") or "").strip() for r in all_rows if r.get("category")})
    except Exception:
        categories = []

    return {"tests": rows, "count": len(rows), "unpriced": unpriced, "categories": categories}


@router.post("/catalog", status_code=201)
def create_lab_catalog_entry(payload: LabCatalogEntry, user=Depends(verify_jwt)):
    """Add a test to the catalogue."""
    if payload.base_price is not None:      # the laboratory's own prices, an admin, or Can change prices
        from src.services.grants import require_prices
        require_prices(user, ("lab", "lab_senior"))      # unless switched off for them on User Access
    name = payload.name.strip()
    try:
        clash = db.table(TABLE_LAB_CATALOG).select("id,name").ilike("name", name).limit(1).execute().data
    except Exception:
        clash = []
    if clash:
        # A duplicate test splits its results across two catalogue entries, so
        # neither shows the patient's full history for that test.
        raise HTTPException(
            status_code=409,
            detail="A test named '%s' already exists in the catalogue." % clash[0].get("name"),
        )

    row = {k: v for k, v in payload.model_dump().items() if v is not None}
    row["name"] = name
    row.setdefault("is_active", True)
    try:
        created = db.table(TABLE_LAB_CATALOG).insert(row).execute()
    except Exception as exc:
        logger.error("Lab catalogue insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not add the test")

    audit_event("lab_catalog_created", {"name": name, "base_price": payload.base_price},
                actor_id=user.get("sub"), subject_type="lab_catalog", subject_id=name)
    invalidate_cache_tags("lab", "hospital")
    return {"ok": True, "test": (created.data or [row])[0]}


@router.patch("/catalog/{test_id}")
def update_lab_catalog_entry(test_id: int, payload: LabCatalogEntry, user=Depends(verify_jwt)):
    """Correct a test's details or price."""
    row = {k: v for k, v in payload.model_dump().items() if v is not None}
    if "base_price" in row:                 # the laboratory's own prices, an admin, or Can change prices
        from src.services.grants import require_prices
        require_prices(user, ("lab", "lab_senior"))
    if not row:
        raise HTTPException(status_code=422, detail="Nothing to update")
    try:
        db.table(TABLE_LAB_CATALOG).update(row).eq("id", test_id).execute()
    except Exception as exc:
        logger.error("Lab catalogue update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not update the test")

    audit_event("lab_catalog_updated", {"test_id": test_id, **row},
                actor_id=user.get("sub"), subject_type="lab_catalog", subject_id=str(test_id))
    invalidate_cache_tags("lab", "hospital")
    return {"ok": True, "test_id": test_id}


@router.get("/catalog/{test_id}/detail")
def lab_test_detail(test_id: int, user=Depends(verify_jwt)):
    """Configuration, every payer's price, and how the test actually performs.

    Gives the lab an administrative workspace rather than a list: what this test
    is, what each HMO pays for it, how often it is ordered and how long it
    really takes.

    ORDER VOLUME IS MATCHED BY NAME, NOT catalog_id.
    royan_lab_orders.catalog_id is populated on 0 of 203,525 rows -- the FK
    exists but was never written. 237 of the 239 distinct test names on orders
    do match the catalogue, so the name is the only working link. Recorded here
    because it looks like a bug in this endpoint otherwise.
    """
    found = db.table(TABLE_LAB_CATALOG).select("*").eq("id", test_id).limit(1).execute().data
    if not found:
        raise HTTPException(status_code=404, detail="Test %s not found" % test_id)
    test = found[0]
    name = (test.get("name") or "").strip()

    # --- per-payer pricing ---------------------------------------------------
    payer_prices = []
    try:
        rows = (
            db.table(TABLE_PAYER_SERVICE_PRICES)
            .select("id,hmo_id,price").eq("lab_catalog_id", test_id).execute().data or []
        )
        hmo_ids = list({r["hmo_id"] for r in rows if r.get("hmo_id")})
        names = {}
        if hmo_ids:
            hm = db.table(TABLE_HMOS).select("id,name,is_active").in_("id", hmo_ids).execute()
            names = {h["id"]: h for h in hm.data or []}
        for r in rows:
            h = names.get(r.get("hmo_id")) or {}
            # Retired payers still carry historical rates; showing them as
            # current would misrepresent what the hospital can bill today.
            if h.get("is_active") is False:
                continue
            payer_prices.append({
                "id": r["id"], "hmo_id": r["hmo_id"],
                "hmo_name": h.get("name"), "price": r.get("price"),
            })
        payer_prices.sort(key=lambda x: float(x.get("price") or 0), reverse=True)
    except Exception as exc:
        logger.warning("Payer price lookup failed for test %s: %s", test_id, exc)

    # --- activity ------------------------------------------------------------
    stats = {"orders_total": 0, "orders_30d": 0, "resulted": 0, "pending": 0,
             "avg_turnaround_hours": None}
    recent = []
    if name:
        try:
            orders = (
                db.table(TABLE_LAB_ORDERS)
                .select("id,status,ordered_at,patient_id,urgency")
                .ilike("test_name", name).order("ordered_at", desc=True)
                .limit(500).execute().data or []
            )
            stats["orders_total"] = len(orders)
            cutoff = (datetime.now(timezone.utc) - timedelta(days=30))
            for o in orders:
                if o.get("status") in ("resulted", "sent_out"):
                    stats["resulted"] += 1
                elif o.get("status") not in ("cancelled",):
                    stats["pending"] += 1
                ts = o.get("ordered_at")
                if ts:
                    try:
                        d = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
                        if d.tzinfo is None:
                            d = d.replace(tzinfo=timezone.utc)
                        if d >= cutoff:
                            stats["orders_30d"] += 1
                    except (ValueError, TypeError):
                        pass
            recent = orders[:10]
        except Exception as exc:
            logger.warning("Order activity lookup failed for '%s': %s", name, exc)

    # Measured turnaround, rather than the configured target -- the gap between
    # the two is the number a lab manager actually wants.
    try:
        oids = [o["id"] for o in recent if o.get("id")]
        if oids:
            res = (
                db.table(TABLE_LAB_RESULTS).select("lab_order_id,resulted_at")
                .in_("lab_order_id", oids).execute().data or []
            )
            by_order = {r["lab_order_id"]: r.get("resulted_at") for r in res}
            deltas = []
            for o in recent:
                a, b = o.get("ordered_at"), by_order.get(o.get("id"))
                if not a or not b:
                    continue
                try:
                    da = datetime.fromisoformat(str(a).replace("Z", "+00:00"))
                    dbb = datetime.fromisoformat(str(b).replace("Z", "+00:00"))
                    if da.tzinfo is None: da = da.replace(tzinfo=timezone.utc)
                    if dbb.tzinfo is None: dbb = dbb.replace(tzinfo=timezone.utc)
                    hours = (dbb - da).total_seconds() / 3600.0
                    if 0 <= hours < 24 * 30:
                        deltas.append(hours)
                except (ValueError, TypeError):
                    continue
            if deltas:
                stats["avg_turnaround_hours"] = round(sum(deltas) / len(deltas), 1)
    except Exception:
        pass

    return {
        "test": test,
        "payer_prices": payer_prices,
        "payer_count": len(payer_prices),
        "stats": stats,
        "recent_orders": recent,
    }


@router.get("/catalog/search")
def search_lab_catalog(
    q: str = Query(..., min_length=2, description="Code, name, or abbreviation keyword"),
    limit: int = Query(20, ge=1, le=50),
    user=Depends(verify_jwt),
):
    """Search the lab test catalog by code, name, or abbreviation."""
    q = q.strip()
    try:
        results = (
            db.table(TABLE_LAB_CATALOG)
            .select("id,code,name,abbreviation,category,specimen_type,unit,reference_range,turnaround_hours")
            .eq("is_active", True)
            .or_(f"code.ilike.{q}%,name.ilike.%{q}%,abbreviation.ilike.{q}%")
            .order("name")
            .limit(limit)
            .execute()
        )
        return {"tests": results.data or [], "count": len(results.data or [])}
    except Exception as exc:
        logger.error("Lab catalog search failed: %s", exc)
        return {"tests": [], "count": 0}


# ─── Lab Reference Ranges ─────────────────────────────────────────────────────

class ReferenceRangeCreate(BaseModel):
    test_name: str = Field(..., min_length=1)
    loinc_code: Optional[str] = None
    gender: Optional[str] = None       # male | female | all
    age_min: Optional[float] = None
    age_max: Optional[float] = None
    unit: Optional[str] = None
    normal_low: Optional[float] = None
    normal_high: Optional[float] = None
    critical_low: Optional[float] = None
    critical_high: Optional[float] = None
    notes: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.get("/reference-ranges")
def list_reference_ranges(
    test_name: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    """List lab reference ranges, optionally filtered by test name."""
    query = db.table(TABLE_LAB_REFERENCE_RANGES).select("*").order("test_name")
    if test_name:
        query = query.ilike("test_name", f"%{test_name.strip()}%")
    result = query.execute()
    return {"ranges": result.data or [], "count": len(result.data or [])}


@router.post("/reference-ranges", status_code=201)
def create_reference_range(payload: ReferenceRangeCreate, user=Depends(verify_jwt)):
    """Create a lab reference range entry."""
    data = payload.model_dump(exclude_none=True)
    try:
        result = db.table(TABLE_LAB_REFERENCE_RANGES).insert(data).execute()
    except Exception as exc:
        logger.error("Reference range insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save reference range")
    rr = (result.data or [data])[0]
    audit_event("lab_ref_range_created", {"test_name": payload.test_name}, actor_id=user.get("sub"), subject_type="lab_reference_range", subject_id=str(rr.get("id") or ""))
    return {"ok": True, "range": rr}


@router.patch("/reference-ranges/{range_id}")
def update_reference_range(range_id: int, payload: ReferenceRangeCreate, user=Depends(verify_jwt)):
    r = db.table(TABLE_LAB_REFERENCE_RANGES).select("id").eq("id", range_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Reference range {range_id} not found")
    updates = payload.model_dump(exclude_none=True)
    db.table(TABLE_LAB_REFERENCE_RANGES).update(updates).eq("id", range_id).execute()
    return {"ok": True, "range_id": range_id}


@router.delete("/reference-ranges/{range_id}")
def delete_reference_range(range_id: int, user=Depends(verify_jwt)):
    r = db.table(TABLE_LAB_REFERENCE_RANGES).select("id").eq("id", range_id).execute()
    if not r.data:
        raise HTTPException(status_code=404, detail=f"Reference range {range_id} not found")
    db.table(TABLE_LAB_REFERENCE_RANGES).update({"active": False}).eq("id", range_id).execute()
    return {"ok": True, "range_id": range_id}


# ─── Cumulative Patient History ───────────────────────────────────────────────

@router.get("/patients/{patient_id}/history")
def patient_lab_history(
    patient_id: int,
    test_name: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    """Return all lab results for a patient, optionally filtered by test name."""
    # Hope's orders count by having a result, not by their status (the import never closed them)
    from src.fin.db import plain, q as _q, tx as _tx
    with _tx() as conn:
        orders = plain(_q(conn, """SELECT o.id, o.encounter_id, o.test_name, o.test_code, o.urgency, 'resulted' AS status, o.ordered_at, o.external_source
                                   FROM royan_lab_orders o
                                   WHERE o.patient_id = %s AND (o.status = 'resulted' OR (o.external_source IS NOT NULL AND o.status <> 'cancelled'
                                         AND EXISTS (SELECT 1 FROM royan_lab_results r WHERE r.lab_order_id = o.id)))
                                     AND (%s::text IS NULL OR o.test_name ILIKE %s)
                                   ORDER BY o.ordered_at DESC LIMIT %s""",
                          (patient_id, (test_name or "").strip() or None, f"%{(test_name or '').strip()}%", limit)))
    if not orders:
        return {"history": [], "count": 0, "patient_id": patient_id}
    order_ids = [o["id"] for o in orders]
    results = (
        db.table(TABLE_LAB_RESULTS)
        .select("lab_order_id,result_data,result_summary,is_critical,interpretation,reference_range,resulted_at")
        .in_("lab_order_id", order_ids)
        .order("id")
        .execute()
        .data or []
    )
    result_map = {r["lab_order_id"]: r for r in results}
    lines: dict = {}        # Hope kept one row per line of a result
    for r in results:
        if r.get("result_summary"):
            lines.setdefault(r["lab_order_id"], []).append(r["result_summary"])
    history = [{**o, **result_map.get(o["id"], {}),
                **({"result_summary": "; ".join(lines.get(o["id"], []))} if o.get("external_source") else {})} for o in orders]
    from src.services.text_tidy import tidy
    for h in history:       # (client, 17 Dec 2026) read as it was typed; some of Hope's orders were closed with nothing written
        h["test_name"], h["result_summary"] = tidy(h.get("test_name")), tidy(h.get("result_summary"))
        data = h.get("result_data")
        h["has_result"] = bool(h["result_summary"].strip(" ;-") or (any(str(v or "").strip() for v in data.values()) if isinstance(data, dict) else data))
    return {"history": history, "count": len(history), "patient_id": patient_id}


# ─── Send-out Tracking ────────────────────────────────────────────────────────

class SendOutRequest(BaseModel):
    external_lab: str = Field(..., min_length=1)
    notes: Optional[str] = None


@router.post("/orders/{order_id}/send-out")
def mark_sent_out(order_id: int, payload: SendOutRequest, user=Depends(verify_jwt)):
    """Mark a lab order as sent to an external laboratory."""
    order = _get_order(order_id)
    if order["status"] in ("resulted", "cancelled"):
        raise HTTPException(status_code=409, detail=f"Cannot send out order with status '{order['status']}'")
    _require_paid(order_id)
    db.table(TABLE_LAB_ORDERS).update({
        "status": "sent_out",
        "external_lab": payload.external_lab,
        "sent_out_at": datetime.now(timezone.utc).isoformat(),
        "notes": payload.notes or order.get("notes"),
    }).eq("id", order_id).execute()
    audit_event("lab_sent_out", {"external_lab": payload.external_lab}, actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(order_id))
    return {"ok": True, "order_id": order_id, "status": "sent_out", "external_lab": payload.external_lab}


# ─── The printed report (Scancare template) ───────────────────────────────────

@router.get("/report")
def lab_report(orders: str = Query(..., description="lab order ids, comma separated (one patient)"),
               names: bool = Query(False, description="print the laboratory staff's names on it"), user=Depends(verify_jwt)):
    """The lab result as the report the patient receives - built from what the lab entered (services/result_reports)."""
    from src.services.result_reports import lab_report as build
    ids = [int(x) for x in orders.split(",") if x.strip().isdigit()][:30]
    try:
        out = build(ids, names)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    audit_event("lab_report_viewed", {"orders": ids}, actor_id=user.get("sub"), subject_type="lab_order", subject_id=str(ids[0]))
    return out


@router.get("/parameters")
def report_parameters(test_name: str = Query(..., min_length=1), order_id: Optional[int] = Query(None),
                      user=Depends(verify_jwt)):
    """The report lines to fill for a test, so the lab only types values: the test's result template (built from
    Hope's history by migration 245, or set up by the lab) - else the lines used the last time this test was resulted
    here - else the parameter names Hope recorded for it. `locked` = the lines come from a template."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx

    def rng(a):
        if a.get("reference_range"):
            return a["reference_range"]
        lo, hi = a.get("normal_low"), a.get("normal_high")
        return f"{lo:g} - {hi:g}" if isinstance(lo, (int, float)) and isinstance(hi, (int, float)) else None

    with _tx() as conn:
        catalog_id = None
        if order_id:
            o = _q1(conn, "SELECT catalog_id FROM royan_lab_orders WHERE id=%s", (order_id,))
            catalog_id = (o or {}).get("catalog_id")
        # template -> the test's Hope history -> a standard template (services/lab_templates); a previous result here
        # only as a last resort, since a result typed as one pasted line is no template (client walkthrough, 8 Dec 2026)
        from src.services.lab_templates import resolve as _resolve
        found = _resolve(conn, test_name, catalog_id)
        if found["parameters"]:
            return found
        last = _q(conn, """SELECT r.result_data FROM royan_lab_results r JOIN royan_lab_orders o ON o.id = r.lab_order_id
                           WHERE upper(o.test_name) = upper(%s) AND r.external_source IS NULL
                             AND jsonb_typeof(r.result_data->'analytes') = 'array'
                           ORDER BY r.id DESC LIMIT 1""", (test_name,))
        if last:
            return {"source": "last_result", "locked": False, "parameters": [
                {"name": a.get("name"), "unit": a.get("unit"), "reference_range": rng(a)}
                for a in last[0]["result_data"]["analytes"] if a.get("name")]}
    return {"source": "none", "locked": False, "parameters": []}


# ─── Lab Report Upload ────────────────────────────────────────────────────────

LAB_REPORTS_DIR = os.path.join(
    os.path.dirname(__file__), "..", "..", "data", "lab_reports"
)
ALLOWED_CONTENT_TYPES = {"application/pdf", "image/jpeg", "image/png", "image/webp"}


@router.post("/orders/{order_id}/report-upload")
def upload_lab_report(
    order_id: int,
    file: UploadFile = File(...),
    user=Depends(verify_jwt),
):
    """Upload a lab report file (PDF or image) for a resulted lab order.
    Stores the file locally and saves the URL in the lab result record.
    """
    order = _get_order(order_id)
    if not _get_latest_result(order_id):
        _require_paid(order_id)

    if file.content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(
            status_code=422,
            detail=f"File type '{file.content_type}' not allowed. Use PDF or image.",
        )

    contents = file.file.read()
    if len(contents) > 20 * 1024 * 1024:  # 20 MB limit
        raise HTTPException(status_code=413, detail="File too large (max 20 MB)")

    os.makedirs(LAB_REPORTS_DIR, exist_ok=True)
    safe_name = f"{order_id}_{uuid.uuid4().hex[:8]}_{file.filename or 'report'}"
    # Strip path separators from filename for safety
    safe_name = safe_name.replace("/", "_").replace("\\", "_")
    storage_path = os.path.join(LAB_REPORTS_DIR, safe_name)

    with open(storage_path, "wb") as fh:
        fh.write(contents)

    report_url = f"/lab/reports/{safe_name}"

    # Update the lab_results row for this order if it exists; else update the order notes
    existing_result = db.table(TABLE_LAB_RESULTS).select("id").eq("lab_order_id", order_id).execute()
    if existing_result.data:
        db.table(TABLE_LAB_RESULTS).update({"report_file_url": report_url}).eq("lab_order_id", order_id).execute()
    else:
        # Store on the order itself until a result is recorded
        db.table(TABLE_LAB_ORDERS).update({"notes": f"report:{report_url};{order.get('notes') or ''}"}).eq("id", order_id).execute()

    audit_event(
        "lab_report_uploaded",
        {"order_id": order_id, "filename": safe_name},
        actor_id=user.get("sub"),
        subject_type="lab_order",
        subject_id=str(order_id),
    )
    return {"ok": True, "report_file_url": report_url, "filename": safe_name}


@router.get("/reports/{filename}")
def serve_lab_report(filename: str, user=Depends(verify_jwt)):
    """Serve a stored lab report file to authenticated users."""
    # Prevent path traversal
    safe_filename = os.path.basename(filename)
    file_path = os.path.join(LAB_REPORTS_DIR, safe_filename)
    if not os.path.isfile(file_path):
        raise HTTPException(status_code=404, detail="Report file not found")
    return FileResponse(file_path)
