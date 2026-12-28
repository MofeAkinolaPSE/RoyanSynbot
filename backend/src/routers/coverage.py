"""HMO / insurance coverage router for RoyanHealth."""
from __future__ import annotations

import datetime as dt
import logging
from typing import List, Optional

import psycopg2.extras
import io

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from src.constants import (
    COVERAGE_TYPES_ALLOWED,
    LIMIT_TYPES_ALLOWED,
    TABLE_COVERAGE_AUTHORIZATIONS,
    TABLE_COVERAGE_RULES,
    TABLE_HMO_PLANS,
    TABLE_HMOS,
    TABLE_INSURANCE_CLAIMS,
    TABLE_PATIENT_INSURANCE,
    TABLE_PATIENTS,
    TABLE_SERVICE_CATALOG,
    TABLE_RADIOLOGY_CATALOG,
    TABLE_LAB_CATALOG,
    TABLE_PAYER_SERVICE_PRICES,
)

CLAIM_STATUS_ALLOWED = {"submitted", "pre_authorised", "approved", "rejected", "paid", "disputed"}
from src.cache import invalidate_cache_tags
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt
from src.services.coverage import CoverageInput, calculate_coverage, estimate_bill_coverage

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/coverage", tags=["Coverage"])

# who keeps the HMOs, their plans, cover and prices: the HMO desk does it every day (client, 17 Dec 2026)
_HMO_TEAM = ("admin", "hmo", "finance", "management")


class HMOCreate(BaseModel):
    name: str = Field(..., min_length=1)
    code: Optional[str] = None
    contact_phone: Optional[str] = None
    contact_email: Optional[str] = None
    notes: Optional[str] = None


class HMOUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1)
    code: Optional[str] = None
    contact_phone: Optional[str] = None
    contact_email: Optional[str] = None
    notes: Optional[str] = None
    is_active: Optional[bool] = None


class HMOPlanCreate(BaseModel):
    name: str = Field(..., min_length=1)
    plan_code: Optional[str] = None
    notes: Optional[str] = None


class ServiceCreate(BaseModel):
    service_code: Optional[str] = None      # left empty: numbered by the system
    name: str = Field(..., min_length=2)
    category: str = "misc"
    base_price: float = Field(0.0, ge=0)
    hmo_id: Optional[int] = None            # an HMO's charge for it, saved with it
    hmo_price: Optional[float] = Field(None, ge=0)


class ServiceUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1)
    category: Optional[str] = None
    base_price: Optional[float] = Field(None, ge=0)
    is_active: Optional[bool] = None
    # who bills it: a company code from Settings › Hospital identity (e.g. the urology clinic), or "" for the main company
    company: Optional[str] = Field(None, pattern="^([A-Z][A-Z0-9_]{1,19})?$")


class PatientInsuranceCreate(BaseModel):
    patient_id: int
    hmo_id: int
    plan_id: Optional[int] = None
    membership_id: str = Field(..., min_length=1)
    status: str = "active"
    valid_from: Optional[str] = None
    valid_to: Optional[str] = None
    is_primary: bool = True
    source: str = "synbot"
    notes: Optional[str] = None
    # Flexible bucket for per-HMO identity fields (employer, dependent
    # relationship, etc.) — exact fields vary by HMO and are still pending
    # from the client, so this ships now without forcing a schema change
    # once they arrive.
    identity_data: Optional[dict] = None


class CoverageRuleCreate(BaseModel):
    hmo_id: int
    service_id: int
    plan_id: Optional[int] = None
    coverage_type: str = "none"
    coverage_value: float = Field(0.0, ge=0)
    requires_approval: bool = False
    limit_type: str = "none"
    limit_value: Optional[float] = Field(None, ge=0)
    notes: Optional[str] = None


class CoverageRuleUpdate(BaseModel):
    coverage_type: Optional[str] = None
    coverage_value: Optional[float] = Field(None, ge=0)
    requires_approval: Optional[bool] = None
    limit_type: Optional[str] = None
    limit_value: Optional[float] = Field(None, ge=0)
    is_active: Optional[bool] = None
    notes: Optional[str] = None


class PatientInsuranceUpdate(BaseModel):
    hmo_id: Optional[int] = None
    plan_id: Optional[int] = None
    membership_id: Optional[str] = None
    status: Optional[str] = None
    valid_from: Optional[str] = None
    valid_to: Optional[str] = None
    is_primary: Optional[bool] = None
    notes: Optional[str] = None
    identity_data: Optional[dict] = None


class ClaimUpdate(BaseModel):
    status: Optional[str] = None
    approved_amount: Optional[float] = Field(None, ge=0)
    authorisation_code: Optional[str] = None
    notes: Optional[str] = None


class BillCoverageEstimateRequest(BaseModel):
    patient_id: int
    consultation_fee: float = Field(0.0, ge=0)
    lab_charges: float = Field(0.0, ge=0)
    pharmacy_charges: float = Field(0.0, ge=0)
    ward_charges: float = Field(0.0, ge=0)
    procedure_charges: float = Field(0.0, ge=0)
    miscellaneous: float = Field(0.0, ge=0)


class CoverageQuoteRequest(BaseModel):
    patient_id: int
    service_id: Optional[int] = None
    service_code: Optional[str] = None
    service_name: Optional[str] = None
    category: str = "misc"
    quantity: float = Field(1.0, gt=0)
    unit_price: Optional[float] = Field(None, ge=0)
    amount: Optional[float] = Field(None, ge=0)
    encounter_id: Optional[int] = None


@router.get("/hmos")
def list_hmos(active_only: bool = True, user=Depends(verify_jwt)):
    query = db.table(TABLE_HMOS).select("*").order("name")
    if active_only:
        query = query.eq("is_active", True)
    result = query.execute()
    hmos = result.data or []
    # price lists for patients who pay themselves, not insurers (Private, Scancare Radiology and Lab): marked so they are
    # not offered as an HMO to bill
    from src.fin.db import q as _q, tx as _tx
    from src.services.coverage import SELF_PAY
    with _tx() as conn:
        own = {r["hmo_id"] for r in _q(conn, f"SELECT hmo_id FROM fin_hope_payers WHERE {SELF_PAY} AND hmo_id IS NOT NULL", ())}
    for h in hmos:
        h["self_pay"] = h["id"] in own
    return {"hmos": hmos, "count": len(hmos)}


@router.post("/hmos", status_code=201)
def create_hmo(payload: HMOCreate, user=Depends(require_role(*_HMO_TEAM))):
    data = payload.model_dump(exclude_none=True)
    try:
        result = db.table(TABLE_HMOS).insert(data).execute()
    except Exception as exc:
        logger.error("HMO create failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create HMO")
    hmo = (result.data or [data])[0]
    audit_event("hmo_created", {"hmo_id": hmo.get("id"), "name": payload.name}, actor_id=user.get("sub"), subject_type="hmo", subject_id=str(hmo.get("id") or ""))
    return {"ok": True, "hmo": hmo}


@router.patch("/hmos/{hmo_id}")
def update_hmo(hmo_id: int, payload: HMOUpdate, user=Depends(require_role(*_HMO_TEAM))):
    existing = db.table(TABLE_HMOS).select("id").eq("id", hmo_id).limit(1).execute()
    if not existing.data:
        raise HTTPException(status_code=404, detail=f"HMO {hmo_id} not found")
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    try:
        result = db.table(TABLE_HMOS).update(updates).eq("id", hmo_id).execute()
    except Exception as exc:
        logger.error("HMO update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to update HMO")
    hmo = (result.data or [{"id": hmo_id, **updates}])[0]
    audit_event("hmo_updated", {"hmo_id": hmo_id, "fields": list(updates.keys())}, actor_id=user.get("sub"), subject_type="hmo", subject_id=str(hmo_id))
    return {"ok": True, "hmo": hmo}


@router.get("/hmos/{hmo_id}/plans")
def list_hmo_plans(hmo_id: int, active_only: bool = True, user=Depends(verify_jwt)):
    query = db.table(TABLE_HMO_PLANS).select("*").eq("hmo_id", hmo_id).order("name")
    if active_only:
        query = query.eq("is_active", True)
    result = query.execute()
    return {"plans": result.data or [], "count": len(result.data or [])}


@router.post("/hmos/{hmo_id}/plans", status_code=201)
def create_hmo_plan(hmo_id: int, payload: HMOPlanCreate, user=Depends(require_role(*_HMO_TEAM))):
    hmo = db.table(TABLE_HMOS).select("id").eq("id", hmo_id).limit(1).execute()
    if not hmo.data:
        raise HTTPException(status_code=404, detail=f"HMO {hmo_id} not found")
    data = {**payload.model_dump(exclude_none=True), "hmo_id": hmo_id}
    try:
        result = db.table(TABLE_HMO_PLANS).insert(data).execute()
    except Exception as exc:
        logger.error("HMO plan create failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create HMO plan")
    plan = (result.data or [data])[0]
    audit_event("hmo_plan_created", {"hmo_id": hmo_id, "plan_id": plan.get("id")}, actor_id=user.get("sub"), subject_type="hmo_plan", subject_id=str(plan.get("id") or ""))
    return {"ok": True, "plan": plan}


@router.get("/services")
def list_services(
    category: Optional[str] = Query(None),
    q: Optional[str] = Query(None),
    limit: int = Query(500, ge=1, le=2000),
    company: Optional[str] = Query(None, pattern="^[A-Z][A-Z0-9_]{1,19}$", description="only the services a company bills (urology's own)"),
    user=Depends(verify_jwt),
):
    """The service catalogue, with a count of negotiated payer rates per row.

    The count matters because a service can look priced while still quoting
    differently for every HMO — and because a service with no negotiated rates
    quotes its list price to everyone, which is worth being able to see.
    """
    query = db.table(TABLE_SERVICE_CATALOG).select("*").eq("is_active", True).order("name")
    if category:
        query = query.eq("category", category)
    if q:
        query = query.ilike("name", f"%{q.strip()}%")
    if company:
        query = query.eq("company", company)
    result = query.limit(limit).execute()
    services = result.data or []

    # One pass over the override table rather than a query per row.
    try:
        ids = [s["id"] for s in services if s.get("id")]
        if ids:
            rows = (
                db.table(TABLE_PAYER_SERVICE_PRICES)
                .select("service_id,price")
                .in_("service_id", ids)
                .execute()
                .data
                or []
            )
            agg: dict = {}
            for r in rows:
                a = agg.setdefault(r["service_id"], {"n": 0, "min": None, "max": None})
                p = float(r.get("price") or 0)
                a["n"] += 1
                a["min"] = p if a["min"] is None else min(a["min"], p)
                a["max"] = p if a["max"] is None else max(a["max"], p)
            for s_ in services:
                a = agg.get(s_.get("id"))
                s_["payer_rate_count"] = (a or {}).get("n", 0)
                s_["payer_rate_min"] = (a or {}).get("min")
                s_["payer_rate_max"] = (a or {}).get("max")
    except Exception as exc:
        logger.warning("payer rate aggregation failed: %s", exc)
        for s_ in services:
            s_.setdefault("payer_rate_count", 0)

    return {"services": services, "count": len(services)}


class HmoTerm(BaseModel):
    kind: str = Field(..., pattern="^(service|lab|drug)$")
    id: int
    price: float = Field(..., ge=0)
    payer_name: Optional[str] = Field(None, max_length=200)
    payer_code: Optional[str] = Field(None, max_length=60)
    covered: bool = True                    # False: the patient pays for it, at our list price


_TERMS = """SELECT 'service' AS kind, s.id, s.service_code AS code, s.name, s.category, s.base_price AS list_price, p.price, p.payer_name, p.payer_code, p.covered
            FROM royan_service_catalog s LEFT JOIN royan_payer_service_prices p ON p.service_id = s.id AND p.hmo_id = %(h)s
            WHERE s.is_active
            UNION ALL
            SELECT 'lab', c.id, c.code, c.name, 'lab test', c.base_price, p.price, p.payer_name, p.payer_code, p.covered
            FROM royan_lab_catalog c LEFT JOIN royan_payer_service_prices p ON p.lab_catalog_id = c.id AND p.hmo_id = %(h)s
            WHERE c.is_active
            UNION ALL
            SELECT 'drug', f.id, f.code, COALESCE(f.generic_name, f.brand_name), 'drug',
                   (SELECT COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) FROM royan_pharmacy_item_rates r
                     WHERE r.formulary_id = f.id AND r.is_active ORDER BY r.created_at DESC, r.id DESC LIMIT 1), p.price, p.payer_name, p.payer_code, p.covered
            FROM royan_drug_formulary f LEFT JOIN royan_payer_service_prices p ON p.formulary_id = f.id AND p.hmo_id = %(h)s
            WHERE f.is_active"""
_TERM_TARGET = {"service": ("service_id", "royan_service_catalog", "name"), "lab": ("lab_catalog_id", "royan_lab_catalog", "name"),
                "drug": ("formulary_id", "royan_drug_formulary", "COALESCE(generic_name, brand_name) AS name")}
_TERMS_EDIT = ("admin", "finance", "hmo", "management")


@router.get("/hmos/{hmo_id}/terms")
def hmo_terms(hmo_id: int, q: Optional[str] = None, own_only: bool = False, limit: int = Query(200, ge=1, le=500), user=Depends(verify_jwt)):
    """What one HMO pays for each service and lab test, and the HMO's own name and code for it (client, 17 Dec 2026)."""
    from src.fin.db import plain, q as _q, q1 as _q1, tx
    args = {"h": hmo_id, "q": f"%{(q or '').strip()}%", "n": limit}
    where = "(x.name ILIKE %(q)s OR x.code ILIKE %(q)s OR x.payer_name ILIKE %(q)s OR x.payer_code ILIKE %(q)s)" if (q or "").strip() else "true"
    if own_only:
        where += " AND x.price IS NOT NULL"
    with tx() as conn:
        rows = _q(conn, f"SELECT x.*, COUNT(*) OVER () AS total FROM ({_TERMS}) x WHERE {where} ORDER BY (x.price IS NULL), x.name LIMIT %(n)s", args)
        own = _q1(conn, f"SELECT COUNT(*) AS n FROM ({_TERMS}) x WHERE x.price IS NOT NULL", args)["n"]
    total = rows[0]["total"] if rows else 0
    roles = {str(r).lower() for r in user.get("roles") or []}
    return plain({"rows": [{k: v for k, v in r.items() if k != "total"} for r in rows], "total": total, "own": own,
                  "can_edit": bool(roles & set(_TERMS_EDIT))})


@router.put("/hmos/{hmo_id}/terms")
def save_hmo_term(hmo_id: int, payload: HmoTerm, user=Depends(require_role(*_TERMS_EDIT))):
    """This HMO's price, name and code for one service or test. New bills use it; bills already made do not change."""
    from src.fin.db import plain, q1 as _q1, tx
    col, table, name = _TERM_TARGET[payload.kind]
    tidy = lambda v: (v or "").strip() or None
    with tx() as conn:
        item = _q1(conn, f"SELECT {name} FROM {table} WHERE id = %s", (payload.id,))
        if not item or not _q1(conn, "SELECT 1 FROM royan_hmos WHERE id = %s", (hmo_id,)):
            raise HTTPException(status_code=404, detail="That service or HMO is not on record")
        old = _q1(conn, f"SELECT id, price FROM royan_payer_service_prices WHERE hmo_id = %s AND {col} = %s FOR UPDATE", (hmo_id, payload.id))
        if old:
            row = _q1(conn, """UPDATE royan_payer_service_prices SET price = %s, previous_price = CASE WHEN price <> %s THEN price ELSE previous_price END,
                                   payer_name = %s, payer_code = %s, covered = %s, updated_by = %s, updated_at = now() WHERE id = %s RETURNING *""",
                      (payload.price, payload.price, tidy(payload.payer_name), tidy(payload.payer_code), payload.covered, user.get("sub"), old["id"]))
        else:
            row = _q1(conn, f"""INSERT INTO royan_payer_service_prices (hmo_id, {col}, price, payer_name, payer_code, covered, source, updated_by)
                                VALUES (%s, %s, %s, %s, %s, %s, 'manual', %s) RETURNING *""",
                      (hmo_id, payload.id, payload.price, tidy(payload.payer_name), tidy(payload.payer_code), payload.covered, user.get("sub")))
    audit_event("hmo_terms_saved", {"hmo_id": hmo_id, "item": item["name"], "price_before": float(old["price"]) if old else None, **payload.model_dump()},
                actor_id=user.get("sub"), subject_type="hmo", subject_id=str(hmo_id))
    return plain({"ok": True, "term": row})


@router.delete("/hmos/{hmo_id}/terms")
def drop_hmo_term(hmo_id: int, kind: str = Query(..., pattern="^(service|lab|drug)$"), id: int = Query(...), user=Depends(require_role(*_TERMS_EDIT))):
    """This HMO no longer has terms of its own for the service: it is charged at our list price again."""
    from src.fin.db import q1 as _q1, tx
    col = _TERM_TARGET[kind][0]
    with tx() as conn:
        old = _q1(conn, f"DELETE FROM royan_payer_service_prices WHERE hmo_id = %s AND {col} = %s RETURNING price, payer_name, payer_code", (hmo_id, id))
    if not old:
        raise HTTPException(status_code=404, detail="This HMO has no terms of its own for it")
    audit_event("hmo_terms_removed", {"hmo_id": hmo_id, "kind": kind, "id": id, "price_before": float(old["price"])}, actor_id=user.get("sub"),
                subject_type="hmo", subject_id=str(hmo_id))
    return {"ok": True}


@router.get("/patients/{patient_id}/hmo-terms")
def patient_hmo_terms(patient_id: int, encounter_id: Optional[int] = None, q: Optional[str] = None, user=Depends(verify_jwt)):
    """What this patient's HMO (or staff scheme) pays for, at its price: for the desk, the doctor and the HMO team."""
    from src.services.coverage import insurance_for_visit
    ins = insurance_for_visit(patient_id, encounter_id)
    if not ins or not ins.get("hmo_id"):
        return {"hmo": None, "rows": [], "not_covered": []}
    from src.fin.db import plain, q as _q, tx
    args = {"h": int(ins["hmo_id"]), "q": f"%{(q or '').strip()}%"}
    with tx() as conn:
        rows = _q(conn, f"""SELECT * FROM ({_TERMS}) x WHERE x.name ILIKE %(q)s OR x.code ILIKE %(q)s OR x.payer_name ILIKE %(q)s OR x.payer_code ILIKE %(q)s
                            ORDER BY x.name LIMIT 30""", args) if (q or "").strip() else []
        out = _q(conn, f"SELECT * FROM ({_TERMS}) x WHERE x.covered IS FALSE ORDER BY x.name", args)
    return plain({"hmo": {"id": ins["hmo_id"], "name": ins.get("hmo_name"), "plan": ins.get("plan_name"), "card": ins.get("membership_id")},
                  "rows": rows, "not_covered": out})


@router.get("/services/{service_id}/payer-prices")
def list_service_payer_prices(service_id: int, kind: str = Query("service", pattern="^(service|lab|drug)$"), user=Depends(verify_jwt)):
    """Every HMO's agreed price for one service or lab test, with the HMO's own name and code for it."""
    from src.fin.db import plain, q as _q, tx
    col = _TERM_TARGET[kind][0]
    with tx() as conn:
        rows = _q(conn, f"""SELECT p.id, p.hmo_id, p.price, p.source, p.updated_at, p.payer_name, p.payer_code, p.covered, h.name AS hmo_name, h.code AS hmo_code
                              FROM royan_payer_service_prices p JOIN royan_hmos h ON h.id = p.hmo_id
                             WHERE p.{col} = %s ORDER BY h.name""", (service_id,))
    roles = {str(r).lower() for r in user.get("roles") or []}
    return plain({"prices": rows, "count": len(rows), "can_edit": bool(roles & set(_TERMS_EDIT))})


@router.post("/services", status_code=201)
def create_service(payload: ServiceCreate, user=Depends(require_role(*_TERMS_EDIT))):
    """A service the hospital starts to offer. With `hmo_id`, that HMO's charge for it is saved at the same time."""
    from src.fin.db import plain, q1 as _q1, tx
    name = " ".join(payload.name.split())
    code = (payload.service_code or "").strip().upper()
    with tx() as conn:
        same = _q1(conn, "SELECT name FROM royan_service_catalog WHERE is_active AND (upper(trim(name)) = upper(%s) OR upper(service_code) = %s)", (name, code))
        if same:
            raise HTTPException(status_code=409, detail=f"{same['name']} is already on the list. Change its price there.")
        if not code:
            code = "SVC-" + str(_q1(conn, "SELECT coalesce(max(id), 0) + 1 AS n FROM royan_service_catalog")["n"])
        service = _q1(conn, "INSERT INTO royan_service_catalog (service_code, name, category, base_price) VALUES (%s, %s, %s, %s) RETURNING *",
                      (code, name, payload.category, payload.base_price))
        if payload.hmo_id:
            if not _q1(conn, "SELECT 1 AS x FROM royan_hmos WHERE id = %s", (payload.hmo_id,)):
                raise HTTPException(status_code=404, detail="That HMO is not on record")
            _q1(conn, """INSERT INTO royan_payer_service_prices (hmo_id, service_id, price, source, updated_by) VALUES (%s, %s, %s, 'manual', %s) RETURNING id""",
                (payload.hmo_id, service["id"], payload.hmo_price if payload.hmo_price is not None else payload.base_price, user.get("sub")))
    audit_event("service_catalog_created", {"service_id": service["id"], "code": code, "hmo_id": payload.hmo_id, "hmo_price": payload.hmo_price},
                actor_id=user.get("sub"), subject_type="service", subject_id=str(service["id"]))
    return plain({"ok": True, "service": service})


@router.patch("/services/{service_id}")
def update_service(service_id: int, payload: ServiceUpdate, user=Depends(verify_jwt)):
    """Price/edit an existing catalog row — the seeded rows (CONSULT-GEN etc.)
    ship with base_price=0, and there was previously no way to fix that
    short of deleting and re-adding under a now-conflicting service_code.
    An admin or Can change prices (22 Dec 2026); urology's own services also whoever has the Urology department.
    Which company bills a service (Royan or urology) only an admin or Can change prices decides."""
    from src.services.grants import require_prices, urology_prices
    existing = db.table(TABLE_SERVICE_CATALOG).select("id,company").eq("id", service_id).limit(1).execute()
    if not existing.data:
        raise HTTPException(status_code=404, detail=f"Service {service_id} not found")

    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    if "company" in updates:
        updates["company"] = updates["company"] or None
        from src.services import companies as _co
        if updates["company"] and updates["company"] not in _co.codes():
            raise HTTPException(status_code=422, detail=f"No company {updates['company']} in Settings › Hospital identity")
        require_prices(user)
    elif not (existing.data[0].get("company") == _uro_company() and urology_prices(user)):
        require_prices(user)

    try:
        result = db.table(TABLE_SERVICE_CATALOG).update(updates).eq("id", service_id).execute()
    except Exception as exc:
        logger.error("Service update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to update service")
    service = (result.data or [{"id": service_id, **updates}])[0]
    audit_event("service_catalog_updated", {"service_id": service_id, "fields": list(updates.keys())}, actor_id=user.get("sub"), subject_type="service", subject_id=str(service_id))
    return {"ok": True, "service": service}


@router.post("/patient-insurance", status_code=201)
def create_patient_insurance(payload: PatientInsuranceCreate, user=Depends(verify_jwt)):
    data = payload.model_dump(exclude_none=True)
    try:
        result = db.table(TABLE_PATIENT_INSURANCE).insert(data).execute()
    except Exception as exc:
        logger.error("Patient insurance create failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create patient insurance")
    policy = (result.data or [data])[0]
    audit_event("patient_insurance_created", {"patient_id": payload.patient_id, "hmo_id": payload.hmo_id}, actor_id=user.get("sub"), subject_type="patient", subject_id=str(payload.patient_id))
    return {"ok": True, "insurance": policy}


@router.get("/patient-insurance")
def list_patient_insurance(patient_id: int = Query(...), user=Depends(verify_jwt)):
    """Full policy history for one patient (not just the active/primary one
    get_active_patient_insurance() uses internally) -- for the patient HMO
    workpanel, which needs to show and let staff change enrollment."""
    result = db.table(TABLE_PATIENT_INSURANCE).select("*").eq("patient_id", patient_id).order("created_at", desc=True).execute()
    rows = result.data or []
    hmo_ids = list({r["hmo_id"] for r in rows if r.get("hmo_id")})
    if hmo_ids:
        hmos = db.table(TABLE_HMOS).select("id,name").in_("id", hmo_ids).execute()
        hmos_by_id = {h["id"]: h["name"] for h in (hmos.data or [])}
        for r in rows:
            r["hmo_name"] = hmos_by_id.get(r.get("hmo_id"))
    return {"policies": rows, "count": len(rows)}


@router.patch("/patient-insurance/{policy_id}")
def update_patient_insurance(policy_id: int, payload: PatientInsuranceUpdate, user=Depends(verify_jwt)):
    existing = db.table(TABLE_PATIENT_INSURANCE).select("id,patient_id").eq("id", policy_id).limit(1).execute()
    if not existing.data:
        raise HTTPException(status_code=404, detail=f"Patient insurance record {policy_id} not found")
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    try:
        result = db.table(TABLE_PATIENT_INSURANCE).update(updates).eq("id", policy_id).execute()
    except Exception as exc:
        logger.error("Patient insurance update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to update patient insurance (e.g. another active primary policy already exists for this patient)")
    policy = (result.data or [{"id": policy_id, **updates}])[0]
    audit_event("patient_insurance_updated", {"policy_id": policy_id, "fields": list(updates.keys())}, actor_id=user.get("sub"), subject_type="patient", subject_id=str(existing.data[0].get("patient_id")))
    return {"ok": True, "insurance": policy}


@router.post("/rules", status_code=201)
def create_coverage_rule(payload: CoverageRuleCreate, user=Depends(require_role(*_HMO_TEAM))):
    if payload.coverage_type not in COVERAGE_TYPES_ALLOWED:
        raise HTTPException(status_code=422, detail=f"coverage_type must be one of {sorted(COVERAGE_TYPES_ALLOWED)}")
    if payload.limit_type not in LIMIT_TYPES_ALLOWED:
        raise HTTPException(status_code=422, detail=f"limit_type must be one of {sorted(LIMIT_TYPES_ALLOWED)}")
    data = payload.model_dump(exclude_none=True)
    try:
        result = db.table(TABLE_COVERAGE_RULES).insert(data).execute()
    except Exception as exc:
        logger.error("Coverage rule create failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to create coverage rule")
    rule = (result.data or [data])[0]
    audit_event("coverage_rule_created", {"rule_id": rule.get("id"), "hmo_id": payload.hmo_id, "service_id": payload.service_id}, actor_id=user.get("sub"), subject_type="coverage_rule", subject_id=str(rule.get("id") or ""))
    return {"ok": True, "rule": rule}


@router.get("/rules")
def list_coverage_rules(hmo_id: Optional[int] = None, service_id: Optional[int] = None, user=Depends(verify_jwt)):
    query = db.table(TABLE_COVERAGE_RULES).select("*").order("created_at", desc=True).limit(500)
    if hmo_id:
        query = query.eq("hmo_id", hmo_id)
    if service_id:
        query = query.eq("service_id", service_id)
    result = query.execute()
    return {"rules": result.data or [], "count": len(result.data or [])}


@router.patch("/rules/{rule_id}")
def update_coverage_rule(rule_id: int, payload: CoverageRuleUpdate, user=Depends(require_role(*_HMO_TEAM))):
    if payload.coverage_type and payload.coverage_type not in COVERAGE_TYPES_ALLOWED:
        raise HTTPException(status_code=422, detail=f"coverage_type must be one of {sorted(COVERAGE_TYPES_ALLOWED)}")
    if payload.limit_type and payload.limit_type not in LIMIT_TYPES_ALLOWED:
        raise HTTPException(status_code=422, detail=f"limit_type must be one of {sorted(LIMIT_TYPES_ALLOWED)}")
    existing = db.table(TABLE_COVERAGE_RULES).select("id").eq("id", rule_id).limit(1).execute()
    if not existing.data:
        raise HTTPException(status_code=404, detail=f"Coverage rule {rule_id} not found")
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    try:
        result = db.table(TABLE_COVERAGE_RULES).update(updates).eq("id", rule_id).execute()
    except Exception as exc:
        logger.error("Coverage rule update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to update coverage rule")
    rule = (result.data or [{"id": rule_id, **updates}])[0]
    audit_event("coverage_rule_updated", {"rule_id": rule_id, "fields": list(updates.keys())}, actor_id=user.get("sub"), subject_type="coverage_rule", subject_id=str(rule_id))
    return {"ok": True, "rule": rule}


def _lagos_range(col: str) -> str:
    return (f"{col} >= (%(d1)s::date)::timestamp AT TIME ZONE 'Africa/Lagos' "
            f"AND {col} < (%(d2)s::date + 1)::timestamp AT TIME ZONE 'Africa/Lagos'")


# The HMO (or staff / company scheme) policy that applies: the active one, the main one first.
_POLICY = """LEFT JOIN LATERAL (SELECT i.* FROM royan_patient_insurance i WHERE i.patient_id = p.id AND i.status = 'active'
                                ORDER BY i.is_primary DESC, i.id DESC LIMIT 1) pi ON true
             LEFT JOIN royan_hmos h ON h.id = pi.hmo_id"""

# Who pays for each visit. A visit opened in Synbot: what the front desk chose, else the patient's policy. A visit from
# Hope: who Hope billed that day, else the patient's policy. So an HMO patient who came privately is not listed as an HMO
# visit, and the other way round.
_ATTENDED = f"""
    WITH v AS (
      SELECT e.id, e.patient_id, e.created_at, e.external_source IS NOT NULL AS old, e.payer_type, e.payer_hmo_id,
             CASE WHEN e.external_source IS NULL THEN 'e' || e.id ELSE 'd' || (e.created_at AT TIME ZONE 'UTC')::date END AS vkey,
             (e.created_at AT TIME ZONE 'UTC')::date AS hope_day
      FROM royan_encounters e
      WHERE {_lagos_range("e.created_at")} AND COALESCE(e.status, '') NOT IN ('removed', 'cancelled')),
    one AS (SELECT patient_id, vkey, old, min(created_at) AS at, max(payer_type) AS payer_type, max(payer_hmo_id) AS payer_hmo_id, min(hope_day) AS hope_day
            FROM v GROUP BY 1, 2, 3)
    SELECT p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.date_of_birth, p.gender, p.registered_at, p.patient_type,
           COALESCE((array_agg(COALESCE(sh.name, hope.name) ORDER BY one.at DESC))[1], max(h.name), max(p.hmo_provider)) AS hmo_name,
           COALESCE((array_agg(COALESCE(sh.id, hope.hmo_id) ORDER BY one.at DESC))[1], max(pi.hmo_id)) AS hmo_id,
           COALESCE(max(pi.membership_id), max(p.hmo_id::text)) AS membership_id, COALESCE(max(pi.status), 'no policy') AS status,
           count(*) AS visits, max(one.at) AS last_visit, count(*) OVER () AS total
    FROM one JOIN royan_patients p ON p.id = one.patient_id
    {_POLICY}
    LEFT JOIN royan_hmos sh ON sh.id = one.payer_hmo_id AND one.payer_type = 'staff'
    LEFT JOIN LATERAL (SELECT y.name, y.hmo_id, y.payer_type FROM fin_hope_charges c JOIN fin_hope_payers y ON y.tariff_id = c.payer_tariff_id
                       WHERE one.old AND c.patient_id = p.id AND c.charge_date = one.hope_day
                       ORDER BY (y.payer_type IN ('HMO', 'STAFF', 'CORPORATE')) DESC, c.id LIMIT 1) hope ON true
    WHERE CASE WHEN one.old THEN COALESCE(hope.payer_type IN ('HMO', 'STAFF', 'CORPORATE'), pi.id IS NOT NULL)
               ELSE one.payer_type IN ('hmo', 'staff')
                    OR (one.payer_type IS NULL AND (pi.id IS NOT NULL OR NULLIF(trim(p.hmo_provider), '') IS NOT NULL)) END
"""


def _days(date_from: Optional[dt.date], date_to: Optional[dt.date], most: int = 366) -> tuple:
    d1, d2 = date_from or date_to, date_to or date_from
    if d1 and d2 < d1:
        raise HTTPException(status_code=422, detail="The end date is before the start date")
    if d1 and (d2 - d1).days > most:
        raise HTTPException(status_code=422, detail="Choose up to a year at a time")
    return d1, d2


@router.get("/patients")
def list_covered_patients(
    hmo_id: Optional[int] = Query(None),
    search: Optional[str] = Query(None),
    date_from: Optional[dt.date] = Query(None, description="only those attended to from this day"),
    date_to: Optional[dt.date] = Query(None, description="to this day"),
    limit: int = Query(100, ge=1, le=2000),
    user=Depends(verify_jwt),
):
    """The HMO patients. With dates: those attended to in that period as HMO patients, latest first, with how many visits
    they made (client, 16 Dec 2026). Without: everyone under cover, A-Z - by their policy, or the HMO typed on the
    patient's record before policies were kept."""
    from src.fin.db import q as _q, tx as _tx
    d1, d2 = _days(date_from, date_to)
    args: dict = {"d1": d1, "d2": d2, "limit": limit, "hmo": hmo_id}
    words = ""
    for n, w in enumerate((search or "").split()[:5]):   # every word, so first and last name in either order
        args[f"w{n}"] = f"%{w}%"
        words += (f" AND (p.first_name ILIKE %(w{n})s OR p.last_name ILIKE %(w{n})s OR p.middle_name ILIKE %(w{n})s"
                  f" OR p.mrn ILIKE %(w{n})s OR pi.membership_id ILIKE %(w{n})s)")
    with _tx() as conn:
        if d1:
            hmo = " AND COALESCE(sh.id, hope.hmo_id, pi.hmo_id) = %(hmo)s" if hmo_id else ""
            rows = _q(conn, f"{_ATTENDED}{words}{hmo} GROUP BY p.id ORDER BY max(one.at) DESC LIMIT %(limit)s", args)
        else:
            hmo = " AND pi.hmo_id = %(hmo)s" if hmo_id else ""
            # every patient's policy worked out once, not looked up patient by patient (67,000 of them)
            rows = _q(conn, f"""
                WITH pi AS MATERIALIZED (SELECT DISTINCT ON (i.patient_id) i.patient_id, i.id, i.hmo_id, i.membership_id, i.status
                                         FROM royan_patient_insurance i WHERE i.status = 'active'
                                         ORDER BY i.patient_id, i.is_primary DESC, i.id DESC)
                SELECT p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.date_of_birth, p.gender, p.registered_at, p.patient_type,
                       COALESCE(h.name, NULLIF(trim(p.hmo_provider), ''), 'HMO not recorded') AS hmo_name, pi.hmo_id AS hmo_id,
                       COALESCE(pi.membership_id, p.hmo_id::text) AS membership_id, COALESCE(pi.status, 'no policy') AS status, count(*) OVER () AS total
                FROM royan_patients p LEFT JOIN pi ON pi.patient_id = p.id LEFT JOIN royan_hmos h ON h.id = pi.hmo_id
                WHERE (pi.id IS NOT NULL OR NULLIF(trim(p.hmo_provider), '') IS NOT NULL OR p.patient_type = 'hmo') {words}{hmo}
                ORDER BY upper(p.first_name), upper(p.last_name), p.id LIMIT %(limit)s""", args)
    total = rows[0]["total"] if rows else 0
    for r in rows:
        r.pop("total", None)
        r["patient_name"] = f"{r.pop('first_name', '') or ''} {r.pop('last_name', '') or ''}".strip() or None
    return {"patients": rows, "count": len(rows), "total": total, "visits": sum(int(r.get("visits") or 0) for r in rows)}


def claim_visits(conn, patient_id: int, date_from: Optional[dt.date] = None, date_to: Optional[dt.date] = None) -> list[dict]:
    """The patient's visits, newest first, one row each whatever was done (consultation, tests, scans, drugs), with who
    paid and how much was billed. main_encounter_id opens the one claims form for all of it."""
    from src.fin.db import q as _q
    from src.routers.clinical_docs import list_patient_visits
    visits = list_patient_visits(patient_id, 1000, None)["visits"]
    if date_from:
        lagos = dt.timezone(dt.timedelta(hours=1))
        visits = [v for v in visits if date_from <= v["started_at"].astimezone(lagos).date() <= date_to]
    if not visits:
        return []
    own = [i for v in visits if not v["is_migrated"] for i in v["encounter_ids"]]
    encs = {r["id"]: r for r in _q(conn, """
        SELECT e.id, e.payer_type, e.claim_signed_at, e.hmo_verified_at, e.visit_purpose, sh.name AS scheme, b.bills, b.billed, b.hmo_share
        FROM royan_encounters e LEFT JOIN royan_hmos sh ON sh.id = e.payer_hmo_id AND e.payer_type = 'staff'
        LEFT JOIN LATERAL (SELECT string_agg(b.bill_number, ', ' ORDER BY b.id) AS bills, sum(b.subtotal - COALESCE(b.discount, 0)) AS billed,
                                  sum(b.hmo_covered) AS hmo_share
                           FROM royan_billing b WHERE b.encounter_id = e.id AND b.status <> 'void') b ON true
        WHERE e.id = ANY(%s)""", (own or [-1],))}
    policy = _q(conn, """SELECT h.name FROM royan_patient_insurance i JOIN royan_hmos h ON h.id = i.hmo_id
                         WHERE i.patient_id = %s AND i.status = 'active' ORDER BY i.is_primary DESC, i.id DESC LIMIT 1""", (patient_id,))
    hmo = policy[0]["name"] if policy else None
    hope: dict = {}
    for r in _q(conn, """SELECT c.charge_date, y.name, COALESCE(y.payer_type, 'PRIVATE') AS kind, sum(c.gross - c.discount) AS amount
                         FROM fin_hope_charges c LEFT JOIN fin_hope_payers y ON y.tariff_id = c.payer_tariff_id
                         WHERE c.patient_id = %s GROUP BY 1, 2, 3""", (patient_id,)):
        hope.setdefault(r["charge_date"], []).append(r)
    for v in visits:
        if v["is_migrated"]:
            day = hope.get(v["started_at"].astimezone(dt.timezone.utc).date(), [])
            claimed = [r for r in day if r["kind"] not in ("PRIVATE", "INTERNAL")]
            v["payer"] = claimed[0]["name"] if claimed else ("Private" if day else hmo)
            v["private"] = bool(day) and not claimed
            v["billed"] = float(sum(r["amount"] or 0 for r in (claimed or day))) if day else None
            continue
        e = encs.get(v["main_encounter_id"], {})
        v["private"] = e.get("payer_type") == "private" or (not e.get("payer_type") and not hmo and not e.get("hmo_share"))
        v["payer"] = "Private" if v["private"] else (e.get("scheme") or hmo or "HMO not recorded")
        v.update(bills=e.get("bills"), billed=float(e["billed"]) if e.get("billed") is not None else None,
                 claim_signed_at=e.get("claim_signed_at"), hmo_verified_at=e.get("hmo_verified_at"))
    return visits


@router.get("/patients/{patient_id}/visits")
def covered_patient_visits(patient_id: int, user=Depends(verify_jwt)):
    from src.fin.db import tx as _tx
    with _tx() as conn:
        return {"visits": claim_visits(conn, patient_id)}


@router.post("/quote")
def quote_coverage(payload: CoverageQuoteRequest, user=Depends(verify_jwt)):
    quote = calculate_coverage(CoverageInput(**payload.model_dump()))
    return {"ok": True, "quote": quote}


@router.post("/estimate-bill")
def estimate_bill(payload: BillCoverageEstimateRequest, user=Depends(verify_jwt)):
    """Auto-suggest the HMO-covered portion of a flat-category bill (the
    GenerateBillPanel form) so staff see the discount already applied
    instead of typing it in by hand — matches Hope's behavior where an
    HMO-attached patient's bill template already reflects their coverage."""
    result = estimate_bill_coverage(payload.patient_id, {
        "consultation_fee": payload.consultation_fee,
        "lab_charges": payload.lab_charges,
        "pharmacy_charges": payload.pharmacy_charges,
        "ward_charges": payload.ward_charges,
        "procedure_charges": payload.procedure_charges,
        "miscellaneous": payload.miscellaneous,
    })
    return result


# ─── Claims ───────────────────────────────────────────────────────────────────

@router.get("/claims")
def list_claims(
    patient_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    hmo_provider_id: Optional[int] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_INSURANCE_CLAIMS).select("*").order("submitted_at", desc=True).limit(limit)
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if status:
        query = query.eq("status", status)
    if hmo_provider_id:
        query = query.eq("hmo_provider_id", hmo_provider_id)
    result = query.execute()
    claims = result.data or []

    patient_ids = list({c["patient_id"] for c in claims if c.get("patient_id")})
    patients_by_id: dict[int, dict] = {}
    if patient_ids:
        patients = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", patient_ids).execute()
        patients_by_id = {p["id"]: p for p in (patients.data or [])}
    for c in claims:
        p = patients_by_id.get(c.get("patient_id"))
        c["patient_name"] = f"{p['first_name']} {p['last_name']}" if p else None
        c["mrn"] = p.get("mrn") if p else None

    return {"claims": claims, "count": len(claims)}


@router.patch("/claims/{claim_id}")
def update_claim(claim_id: int, payload: ClaimUpdate, user=Depends(require_role("admin", "finance", "hmo"))):
    """Confirm/progress a claim (submitted -> pre_authorised/approved/rejected
    -> paid/disputed). Moving to 'paid' auto-stamps settled_at unless the
    caller already knows a specific settlement date -- that's not exposed
    here since staff confirming a claim are marking "this happened now",
    not backdating one."""
    if payload.status and payload.status not in CLAIM_STATUS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"status must be one of {sorted(CLAIM_STATUS_ALLOWED)}")
    existing = db.table(TABLE_INSURANCE_CLAIMS).select("id").eq("id", claim_id).limit(1).execute()
    if not existing.data:
        raise HTTPException(status_code=404, detail=f"Claim {claim_id} not found")
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No fields to update")
    if updates.get("status") == "paid":
        updates["settled_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    try:
        result = db.table(TABLE_INSURANCE_CLAIMS).update(updates).eq("id", claim_id).execute()
    except Exception as exc:
        logger.error("Claim update failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to update claim")
    claim = (result.data or [{"id": claim_id, **updates}])[0]
    audit_event(f"claim_{payload.status or 'updated'}", {"claim_id": claim_id, "fields": list(updates.keys())}, actor_id=user.get("sub"), subject_type="claim", subject_id=str(claim_id))
    return {"ok": True, "claim": claim}


# ─── HMO Authorization Workflow ──────────────────────────────────────────────

class AuthorizationCreate(BaseModel):
    patient_id: int
    service_id: Optional[int] = None
    service_name: Optional[str] = None
    hmo_id: Optional[int] = None
    hmo_name: Optional[str] = None
    requested_by: Optional[str] = None
    notes: Optional[str] = None


class AuthorizationResolve(BaseModel):
    status: str  # "approved" | "rejected"
    approval_code: Optional[str] = None
    notes: Optional[str] = None


@router.post("/authorizations", status_code=201)
def request_authorization(payload: AuthorizationCreate, user=Depends(verify_jwt)):
    """Create a pre-authorization request for a service that requires HMO approval."""
    data = {
        **payload.model_dump(exclude_none=True),
        "status": "requested",
        "requested_by": payload.requested_by or user.get("email") or user.get("sub"),
    }
    result = db.table(TABLE_COVERAGE_AUTHORIZATIONS).insert(data).execute()
    auth = (result.data or [data])[0]
    audit_event("authorization_requested", {"patient_id": payload.patient_id, "service_name": payload.service_name}, actor_id=user.get("sub"), subject_type="authorization", subject_id=str(auth.get("id") or ""))
    return {"ok": True, "authorization": auth}


@router.get("/authorizations")
def list_authorizations(
    status: Optional[str] = None,
    hmo_id: Optional[int] = None,
    limit: int = 100,
    user=Depends(verify_jwt),
):
    query = db.table(TABLE_COVERAGE_AUTHORIZATIONS).select("*").order("requested_at", desc=True).limit(limit)
    if status:
        query = query.eq("status", status)
    if hmo_id:
        query = query.eq("hmo_id", hmo_id)
    result = query.execute()
    authorizations = result.data or []

    patient_ids = list({a["patient_id"] for a in authorizations if a.get("patient_id")})
    patients_by_id: dict[int, dict] = {}
    if patient_ids:
        patients = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").in_("id", patient_ids).execute()
        patients_by_id = {p["id"]: p for p in (patients.data or [])}

    for a in authorizations:
        p = patients_by_id.get(a.get("patient_id"))
        a["patient_name"] = f"{p['first_name']} {p['last_name']}" if p else None
        a["mrn"] = p.get("mrn") if p else None

    return {"authorizations": authorizations, "count": len(authorizations)}


@router.patch("/authorizations/{auth_id}")
def resolve_authorization(auth_id: int, payload: AuthorizationResolve, user=Depends(require_role("admin", "finance", "hmo"))):
    if payload.status not in ("approved", "rejected"):
        raise HTTPException(status_code=422, detail="status must be 'approved' or 'rejected'")
    update = {
        "status": payload.status,
        "decided_by": user.get("email") or user.get("sub"),
    }
    if payload.approval_code:
        update["authorization_code"] = payload.approval_code
    if payload.notes:
        update["notes"] = payload.notes
    result = db.table(TABLE_COVERAGE_AUTHORIZATIONS).update(update).eq("id", auth_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Authorization {auth_id} not found")
    audit_event(f"authorization_{payload.status}", {"approval_code": payload.approval_code}, actor_id=user.get("sub"), subject_type="authorization", subject_id=str(auth_id))
    return {"ok": True, "authorization": result.data[0]}


# -- HMO tariff spreadsheet import -------------------------------------------
#
# "each HMO provider has an Excel file that shows all the tariffs for all the
# services that HMO provides with the pricing... so that if there's a tariff
# change, we can just upload the new Excel file and update the HMO's details."
#
# TWO PHASES ON PURPOSE
# ---------------------
# An import writes negotiated prices for one payer across hundreds of services.
# Get a column wrong and every price for that HMO is wrong, silently, until an
# invoice is disputed. So the upload only ever RETURNS a preview; a separate
# call commits rows the user has seen. Nothing is written by the act of
# uploading.

_TARIFF_NAME_HEADERS = {"service", "service name", "description", "item", "test",
                        "procedure", "name", "tariff", "benefit"}
_TARIFF_PRICE_HEADERS = {"price", "amount", "tariff", "rate", "cost", "fee",
                         "charge", "ngn", "naira", "value"}


def _norm(v) -> str:
    return " ".join(str(v or "").strip().lower().split())


def _parse_tariff_sheet(content: bytes) -> Dict[str, Any]:
    """Pull (service, price) pairs out of a spreadsheet with unknown columns.

    Every HMO formats differently, so the header row is located by looking for
    a row containing both a name-like and a price-like heading rather than
    assuming row 1. Rows above it (titles, logos, blank spacers) are skipped.
    """
    try:
        import openpyxl
    except ImportError:  # pragma: no cover - openpyxl is in requirements
        raise HTTPException(status_code=500, detail="Spreadsheet support unavailable")

    try:
        wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception:
        raise HTTPException(
            status_code=422,
            detail="Could not read that file. Save it as .xlsx and try again.",
        )

    ws = wb[wb.sheetnames[0]]
    rows = list(ws.iter_rows(values_only=True))
    wb.close()
    if not rows:
        raise HTTPException(status_code=422, detail="That spreadsheet is empty.")

    name_col = price_col = header_row = None
    for i, row in enumerate(rows[:25]):
        cells = [_norm(c) for c in row]
        # Substring, not equality. Real sheets head this column "Service
        # Description", "Name of Service", "Test/Procedure" -- an exact match
        # against a fixed list rejects nearly every one of them.
        n_idx = next((j for j, c in enumerate(cells)
                      if c and any(k in c for k in _TARIFF_NAME_HEADERS)), None)
        p_idx = next((j for j, c in enumerate(cells)
                      if c and j != n_idx
                      and any(k in c for k in _TARIFF_PRICE_HEADERS)), None)
        if n_idx is not None and p_idx is not None and n_idx != p_idx:
            name_col, price_col, header_row = n_idx, p_idx, i
            break

    if header_row is None:
        raise HTTPException(
            status_code=422,
            detail=("Could not find the service and price columns. The sheet needs a "
                    "header row with a service/description column and a price/amount "
                    "column."),
        )

    parsed, skipped = [], 0
    for row in rows[header_row + 1:]:
        if name_col >= len(row) or price_col >= len(row):
            continue
        name = str(row[name_col] or "").strip()
        raw = row[price_col]
        if not name:
            continue
        try:
            price = float(str(raw).replace(",", "").replace("N", "").replace("\u20a6", "").strip())
        except (TypeError, ValueError):
            skipped += 1
            continue
        if price <= 0:
            skipped += 1
            continue
        parsed.append({"name": name, "price": price})

    return {"rows": parsed, "unreadable": skipped,
            "header_row": header_row + 1,
            "columns": {"service": name_col + 1, "price": price_col + 1}}


def _match_tariff_rows(rows: List[Dict]) -> List[Dict]:
    """Attach each spreadsheet row to a catalogue entry, or mark it unmatched.

    Matched against all three catalogues because an HMO tariff sheet mixes
    services, lab tests and imaging in one list. Exact name only -- fuzzy
    matching a tariff line is how a cheap test acquires an expensive test's
    price.
    """
    lookup: Dict[str, Dict[str, Any]] = {}
    for table, kind, col in (
        (TABLE_SERVICE_CATALOG, "service", "service_id"),
        (TABLE_LAB_CATALOG, "lab", "lab_catalog_id"),
        (TABLE_RADIOLOGY_CATALOG, "radiology", "radiology_catalog_id"),
    ):
        try:
            for r in db.table(table).select("id,name").execute().data or []:
                key = _norm(r.get("name"))
                # First catalogue wins: a name in two catalogues is ambiguous,
                # and silently preferring the last one read would be arbitrary.
                if key and key not in lookup:
                    lookup[key] = {"id": r["id"], "kind": kind, "column": col,
                                   "matched_name": r.get("name")}
        except Exception as exc:
            logger.warning("Tariff import: could not read %s: %s", table, exc)

    out = []
    for r in rows:
        hit = lookup.get(_norm(r["name"]))
        out.append({**r, "matched": bool(hit), **(hit or {})})
    return out


@router.post("/hmos/{hmo_id}/tariff-import/preview")
def preview_tariff_import(
    hmo_id: int,
    file: UploadFile = File(...),
    user=Depends(require_role(*_HMO_TEAM)),
):
    """Read a tariff spreadsheet and show what WOULD change. Writes nothing."""
    hmo = db.table(TABLE_HMOS).select("id,name").eq("id", hmo_id).limit(1).execute()
    if not hmo.data:
        raise HTTPException(status_code=404, detail=f"HMO {hmo_id} not found")

    content = file.file.read()
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="That file is larger than 5 MB.")

    parsed = _parse_tariff_sheet(content)
    matched = _match_tariff_rows(parsed["rows"])

    # What each price would replace, so the reviewer sees the delta rather than
    # just the incoming number.
    existing: Dict[Any, float] = {}
    try:
        cur = db.table(TABLE_PAYER_SERVICE_PRICES).select(
            "service_id,lab_catalog_id,radiology_catalog_id,price"
        ).eq("hmo_id", hmo_id).execute().data or []
        for c in cur:
            for col in ("service_id", "lab_catalog_id", "radiology_catalog_id"):
                if c.get(col):
                    existing[(col, c[col])] = float(c.get("price") or 0)
    except Exception as exc:
        logger.warning("Tariff import: existing price lookup failed: %s", exc)

    for m in matched:
        if m.get("matched"):
            m["current_price"] = existing.get((m["column"], m["id"]))

    ok = [m for m in matched if m.get("matched")]
    return {
        "hmo": hmo.data[0],
        "filename": file.filename,
        "parsed_from_row": parsed["header_row"],
        "columns": parsed["columns"],
        "total_rows": len(matched),
        "matched": len(ok),
        "unmatched": len(matched) - len(ok),
        "unreadable_price": parsed["unreadable"],
        "changed": sum(1 for m in ok
                       if m.get("current_price") is not None
                       and float(m["current_price"]) != float(m["price"])),
        "new": sum(1 for m in ok if m.get("current_price") is None),
        "rows": matched[:500],
    }


class TariffCommitRow(BaseModel):
    id: int
    column: str
    price: float


class TariffCommit(BaseModel):
    rows: List[TariffCommitRow]


@router.post("/hmos/{hmo_id}/tariff-import/commit")
def commit_tariff_import(
    hmo_id: int,
    payload: TariffCommit,
    user=Depends(require_role(*_HMO_TEAM)),
):
    """Write the rows the user reviewed. Only the three catalogue columns are
    accepted, so a crafted payload cannot write to an arbitrary column."""
    from src.services.grants import HMO, require_prices
    require_prices(user, HMO)      # unless switched off for them on User Access (22 Dec 2026)
    allowed = {"service_id", "lab_catalog_id", "radiology_catalog_id"}
    written = failed = 0
    for r in payload.rows:
        if r.column not in allowed:
            failed += 1
            continue
        try:
            db.table(TABLE_PAYER_SERVICE_PRICES).upsert(
                {"hmo_id": hmo_id, r.column: r.id, "price": r.price,
                 "source": "tariff_upload"},
                on_conflict="hmo_id,%s" % r.column,
            ).execute()
            written += 1
        except Exception as exc:
            logger.warning("Tariff commit failed for %s=%s: %s", r.column, r.id, exc)
            failed += 1

    audit_event("hmo_tariff_imported",
                {"hmo_id": hmo_id, "written": written, "failed": failed},
                actor_id=user.get("sub"), subject_type="hmo", subject_id=str(hmo_id))
    invalidate_cache_tags("coverage", "hospital")
    return {"ok": True, "written": written, "failed": failed}


# ─── HMO desk: the HMO patients on today's queue ──────────────────────────────
# The HMO officer's own queue (finance meeting, Oct 2026): only the HMO patients, where each one is in the visit,
# what has been ordered and dispensed for them (the pharmacy's sign-off shows here as it happens), the bills and the
# HMO's share, the patient's signature on the claims form, and the officer's check before the claim goes out.

_HMO_DESK_ENCOUNTERS = """
    SELECT e.id, e.queue_number, e.status, e.encounter_type, e.created_at, e.discharge_at, e.consulting_doctor,
           e.chief_complaint, e.claim_signature_url, e.claim_signed_at, e.claim_signed_by,
           e.hmo_verified_at, e.hmo_verified_by, e.hmo_verify_note,
           p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.gender, p.date_of_birth, e.payer_type,
           COALESCE(sh.name, h.name, NULLIF(trim(p.hmo_provider), '')) AS hmo_name, COALESCE(sh.id, pi.hmo_id) AS hmo_id,
           COALESCE(pi.membership_id, e.membership_id, p.hmo_id::text) AS membership_id
    FROM royan_encounters e
    JOIN royan_patients p ON p.id = e.patient_id
    LEFT JOIN LATERAL (SELECT * FROM royan_patient_insurance i WHERE i.patient_id = p.id AND i.status = 'active'
                       ORDER BY i.is_primary DESC, i.id LIMIT 1) pi ON true
    LEFT JOIN royan_hmos h ON h.id = pi.hmo_id
    LEFT JOIN royan_hmos sh ON sh.id = e.payer_hmo_id AND e.payer_type = 'staff'   -- RHS: the staff scheme pays
    WHERE e.external_source IS NULL   -- the live queue only, never Hope's imported visits
      AND (e.payer_type IN ('hmo', 'staff') OR (e.payer_type IS NULL AND (pi.id IS NOT NULL OR NULLIF(trim(p.hmo_provider), '') IS NOT NULL)))
      AND (e.status <> 'discharged' OR e.discharge_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') - make_interval(days => %s)) AT TIME ZONE 'Africa/Lagos'
           -- not signed: stays on the desk after they go home, to be signed when they come back (client, 18 Dec 2026)
           OR (e.claim_signed_at IS NULL AND e.hmo_verified_at IS NULL AND e.created_at > now() - interval '92 days'
               AND EXISTS (SELECT 1 FROM royan_billing ub WHERE ub.encounter_id = e.id AND ub.status <> 'void' AND ub.hmo_covered > 0)))
      AND (%s::int IS NULL OR e.id = %s::int)
    ORDER BY (e.status = 'discharged'), e.created_at DESC
    LIMIT 800
"""


def _hmo_desk_rows(days: int, encounter_id: Optional[int] = None) -> list[dict]:
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        encs = _q(conn, _HMO_DESK_ENCOUNTERS, (days, encounter_id, encounter_id))
        ids = [e["id"] for e in encs]
        if not ids:
            return []
        rx = _q(conn, """SELECT p.encounter_id, p.id, p.drug_name, p.dosage, p.frequency, p.duration, p.quantity, p.status,
                                p.approval_status, d.quantity_dispensed, d.total_cost, d.dispensed_at, d.dispensed_by,
                                CASE WHEN COALESCE(trim(d.collected_by), '') = '' THEN d.signature_url END AS signature_url   -- the patient's own
                         FROM royan_prescriptions p
                         LEFT JOIN LATERAL (SELECT * FROM royan_dispensing x WHERE x.prescription_id = p.id
                                            ORDER BY x.dispensed_at DESC LIMIT 1) d ON true
                         WHERE p.encounter_id = ANY(%s) ORDER BY p.prescribed_at""", (ids,))
        labs = _q(conn, """SELECT encounter_id, test_name, status FROM royan_lab_orders
                           WHERE encounter_id = ANY(%s) ORDER BY ordered_at""", (ids,))
        scans = _q(conn, """SELECT encounter_id, COALESCE(NULLIF(test_name, ''), upper(modality)) AS test_name, status FROM royan_radiology_orders
                            WHERE encounter_id = ANY(%s) AND COALESCE(status, '') <> 'cancelled' ORDER BY id""", (ids,))
        # what the doctor wrote, short: the HMO desk reads it beside the services (client, 17 Dec 2026)
        from src.routers.billing_hospital import _clinical_summary_parts, visit_diagnoses
        notes = {n["encounter_id"]: n for n in _q(conn, """SELECT DISTINCT ON (encounter_id) encounter_id, subjective, assessment, plan, content, author_name, created_at
                            FROM royan_encounter_notes WHERE encounter_id = ANY(%s) AND note_type NOT ILIKE '%%nurs%%'
                            ORDER BY encounter_id, (assessment IS NULL AND subjective IS NULL), created_at DESC""", (ids,))}
        dx = [{**d, "encounter_id": i} for i in ids for d in visit_diagnoses(conn, i)]
        bills = _q(conn, """SELECT b.id, b.encounter_id, b.bill_number, b.subtotal, b.discount, b.hmo_covered,
                                   b.patient_balance, b.status, b.stage, b.billed_at,
                                   COALESCE((SELECT SUM(amount) FROM royan_payments x WHERE x.billing_id = b.id
                                             AND COALESCE(x.status, 'posted') <> 'void'), 0) AS paid,
                                   c.id AS claim_id, c.status AS claim_status, c.claim_amount, c.authorisation_code
                            FROM royan_billing b
                            LEFT JOIN LATERAL (SELECT * FROM royan_insurance_claims c WHERE c.billing_id = b.id
                                               ORDER BY c.id DESC LIMIT 1) c ON true
                            WHERE b.encounter_id = ANY(%s) AND b.status <> 'void' ORDER BY b.id""", (ids,))
        auths = _q(conn, """SELECT encounter_id, status, COUNT(*) AS n FROM royan_coverage_authorizations
                            WHERE encounter_id = ANY(%s) GROUP BY 1, 2""", (ids,))
        checks = {r["encounter_id"]: r for r in _q(conn, """
            SELECT b.encounter_id,
                   COUNT(*) FILTER (WHERE i.hmo_decision IS NULL) AS unchecked,
                   COUNT(*) FILTER (WHERE i.hmo_decision = 'covered') AS covered,
                   COUNT(*) FILTER (WHERE i.hmo_decision = 'not_covered') AS not_covered,
                   COUNT(*) FILTER (WHERE i.hmo_approval_status = 'requested') AS approval_requested
            FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
            WHERE b.encounter_id = ANY(%s) AND b.status <> 'void' GROUP BY 1""", (ids,))}

    def by(rows):
        out: dict = {i: [] for i in ids}
        for r in rows:
            out.setdefault(r["encounter_id"], []).append(r)
        return out

    rx_by, lab_by, scan_by, dx_by, bill_by = by(rx), by(labs), by(scans), by(dx), by(bills)
    from src.services.text_tidy import tidy
    money = ("subtotal", "discount", "hmo_covered", "patient_balance", "paid", "claim_amount")
    out = []
    for e in encs:
        drugs = [{"id": r["id"], "drug": r["drug_name"],
                  "dosage": " ".join(x for x in (r.get("dosage"), r.get("frequency")) if x),
                  "duration": r.get("duration"), "quantity": r.get("quantity_dispensed") or r.get("quantity"),
                  "status": r.get("status"), "approval_status": r.get("approval_status"),
                  "dispensed": bool(r.get("dispensed_at")), "dispensed_at": r.get("dispensed_at"),
                  "dispensed_by": r.get("dispensed_by"), "cost": float(r.get("total_cost") or 0),
                  "signed": bool(r.get("signature_url"))} for r in rx_by[e["id"]]]
        bl = [{**b, **{k: float(b[k] or 0) for k in money}} for b in bill_by[e["id"]]]
        a = {r["status"]: int(r["n"]) for r in auths if r["encounter_id"] == e["id"]}
        out.append({
            "encounter_id": e["id"], "queue_number": e["queue_number"], "status": e["status"],
            "encounter_type": e["encounter_type"], "arrived_at": e["created_at"], "discharged_at": e["discharge_at"],
            "doctor": e["consulting_doctor"], "chief_complaint": e["chief_complaint"],
            "patient_id": e["patient_id"], "mrn": e["mrn"],
            "patient_name": " ".join(x for x in (e.get("first_name"), e.get("last_name")) if x) or e["mrn"],
            "gender": e["gender"], "date_of_birth": e["date_of_birth"],
            "hmo_name": e["hmo_name"], "hmo_id": e["hmo_id"], "membership_id": e["membership_id"],
            "diagnoses": [{"code": d["icd_code"], "description": d["description"], "type": d["diagnosis_type"]}
                          for d in dx_by[e["id"]]],
            "labs": [{"test": l["test_name"], "status": l["status"]} for l in lab_by[e["id"]]],
            "scans": [{"test": l["test_name"], "status": l["status"]} for l in scan_by[e["id"]]],
            "note": _clinical_summary_parts(e, notes.get(e["id"]) or {}) or ([{"label": "Note", "text": tidy(notes[e["id"]]["content"])[:600]}] if notes.get(e["id"]) and notes[e["id"]]["content"] else []),
            "note_by": (notes.get(e["id"]) or {}).get("author_name"), "note_at": (notes.get(e["id"]) or {}).get("created_at"),
            "drugs": drugs, "drugs_dispensed": sum(1 for d in drugs if d["dispensed"]),
            "bills": bl, "billed": round(sum(b["subtotal"] - b["discount"] for b in bl), 2),
            "hmo_share": round(sum(b["hmo_covered"] for b in bl), 2),
            "patient_owes": round(sum(max(b["patient_balance"] - b["paid"], 0) for b in bl), 2),
            "claim_bill_id": bl[0]["id"] if bl else None,
            "claim_status": next((b["claim_status"] for b in bl if b.get("claim_status")), None),
            "approvals_pending": a.get("requested", 0) + int((checks.get(e["id"]) or {}).get("approval_requested") or 0),
            "approvals": a,
            "services_check": {k: int((checks.get(e["id"]) or {}).get(k) or 0)
                               for k in ("unchecked", "covered", "not_covered", "approval_requested")},
            "signed": bool(e.get("claim_signature_url") or e.get("hmo_verified_at")) or any(d["signed"] for d in drugs),
            "signed_at": e["claim_signed_at"], "signed_by": e["claim_signed_by"],
            "verified_at": e["hmo_verified_at"], "verified_by": e["hmo_verified_by"], "verify_note": e["hmo_verify_note"],
        })
    return out


@router.get("/hmo-desk")
def hmo_desk(days: int = Query(0, ge=0, le=92, description="also show HMO patients discharged today (0) or N days back"),
             user=Depends(verify_jwt)):
    """The HMO patients on the queue now (and those discharged in the last `days` days)."""
    rows = _hmo_desk_rows(days)
    active = [r for r in rows if r["status"] != "discharged"]
    # "On the queue" follows the same since-midnight rule as every other queue count (services/hospital_ops.py LIVE_QUEUE_SQL;
    # user, 10 Dec 2026). Older open HMO visits stay in the list for claims work but are not counted as on the queue.
    from src.fin.db import q as _q, tx as _tx
    from src.services.hospital_ops import LIVE_QUEUE_SQL
    ids = [r["encounter_id"] for r in active]
    live = set()
    if ids:
        with _tx() as conn:
            live = {x["id"] for x in _q(conn, f"SELECT e.id FROM royan_encounters e WHERE e.id = ANY(%s) AND {LIVE_QUEUE_SQL}", (ids,))}
    return {
        "patients": rows,
        "summary": {
            "on_queue": len(live),
            "open_from_earlier_days": len(active) - len(live),
            "awaiting_pharmacy": sum(1 for r in active if any(not d["dispensed"] for d in r["drugs"])),
            "to_sign": sum(1 for r in rows if r["hmo_share"] > 0 and not r["signed"]),
            "signed": sum(1 for r in rows if r["signed"]),
            "approvals_pending": sum(r["approvals_pending"] for r in rows),
            "hmo_share": round(sum(r["hmo_share"] for r in rows if r["signed"]), 2),
        },
    }


@router.get("/hmo-desk/claims-history")
def hmo_claims_history(q: str = Query("", description="MRN, name or HMO card number"),
                       dob: Optional[dt.date] = Query(None, description="date of birth"),
                       date_from: Optional[dt.date] = Query(None, description="visits from this day"),
                       date_to: Optional[dt.date] = Query(None, description="to this day"),
                       user=Depends(verify_jwt)):
    """Past visits and their claims forms, as far back as the records go (Hope's history included). Found by MRN, name or
    card number, by date of birth, by the day of the visit, or any of them together (client, 16 Dec 2026). One row for a
    visit, whatever was done on it. With a date alone: the HMO patients attended to then."""
    from src.fin.db import q as _q, tx as _tx
    d1, d2 = _days(date_from, date_to)
    term = " ".join(q.split())
    if len(term) < 2 and not dob and not d1:
        raise HTTPException(status_code=422, detail="Type a name, MRN or card number, or choose a date")
    most = 40
    with _tx() as conn:
        args: dict = {"d1": d1, "d2": d2, "dob": dob, "term": term, "limit": most + 1}
        find = " AND p.date_of_birth = %(dob)s" if dob else ""
        if len(term) >= 2:
            words = []
            for n, w in enumerate(term.split()[:5]):
                args[f"w{n}"] = f"%{w}%"
                words.append(f"concat_ws(' ', p.first_name, p.middle_name, p.last_name) ILIKE %(w{n})s")
            find += f""" AND (lower(p.mrn) = lower(%(term)s) OR ({' AND '.join(words)})
                         OR p.id IN (SELECT patient_id FROM royan_patient_insurance WHERE lower(membership_id) = lower(%(term)s)))"""
        if d1 and len(term) < 2 and not dob:
            found = [{**r, "name": f"{r['first_name'] or ''} {r['last_name'] or ''}".strip()} for r in
                     _q(conn, f"{_ATTENDED} GROUP BY p.id ORDER BY max(one.at) DESC LIMIT %(limit)s", args)]
            patients = [{"id": r["patient_id"], "mrn": r["mrn"], "name": r["name"], "date_of_birth": r["date_of_birth"],
                         "hmo": r["hmo_name"], "card": r["membership_id"]} for r in found]
            total = found[0]["total"] if found else 0
        else:
            came = (f" AND EXISTS (SELECT 1 FROM royan_encounters e WHERE e.patient_id = p.id AND {_lagos_range('e.created_at')}"
                    " AND COALESCE(e.status, '') NOT IN ('removed', 'cancelled'))") if d1 else ""
            patients = _q(conn, f"""
                SELECT p.id, p.mrn, trim(concat_ws(' ', p.first_name, p.middle_name, p.last_name)) AS name, p.date_of_birth,
                       COALESCE(h.name, p.hmo_provider) AS hmo, COALESCE(pi.membership_id, p.hmo_id::text) AS card, count(*) OVER () AS total
                FROM royan_patients p {_POLICY} WHERE true {find}{came}
                ORDER BY (lower(p.mrn) = lower(%(term)s)) DESC, p.last_name, p.first_name LIMIT %(limit)s""", args)
            total = patients[0]["total"] if patients else 0
        patients = patients[:most]
        for p in patients:
            p.pop("total", None)
            p["visits"] = claim_visits(conn, p["id"], d1, d2)
            if d1 and len(term) < 2 and not dob:   # a day of HMO patients: their private visits are not claims
                p["visits"] = [v for v in p["visits"] if not v["private"]]
    return {"patients": patients, "total": total}


@router.get("/hmo-desk/claims-forms")
def hmo_claims_forms(date_from: dt.date = Query(...), date_to: Optional[dt.date] = Query(None),
                     user=Depends(verify_jwt)):
    """The claims forms of every HMO visit attended on a day (or a range of days): who, which HMO, the total claimed, and
    who has signed - to view or print together (client, 16 Dec 2026)."""
    from src.fin.db import q as _q, tx as _tx
    end = date_to or date_from
    if end < date_from:
        raise HTTPException(status_code=422, detail="The end date is before the start date")
    if (end - date_from).days > 92:
        raise HTTPException(status_code=422, detail="Choose up to three months at a time")
    with _tx() as conn:
        rows = _q(conn, """
            SELECT e.id AS encounter_id, e.created_at, e.queue_number, e.claim_signed_at, e.claim_pharmacist_signed_at, e.hmo_verified_at,
                   p.mrn, trim(concat_ws(' ', p.first_name, p.middle_name, p.last_name)) AS patient_name,
                   COALESCE(sh.name, bh.name, h.name, NULLIF(trim(p.hmo_provider), ''), 'HMO not recorded') AS hmo_name,
                   COALESCE(pi.membership_id, e.membership_id, p.hmo_id::text) AS card,
                   bl.bills, COALESCE(bl.hmo_share, 0) AS hmo_share, COALESCE(rx.drugs, 0) AS drugs, COALESCE(rx.to_post, 0) AS to_post
            FROM royan_encounters e
            JOIN royan_patients p ON p.id = e.patient_id
            LEFT JOIN LATERAL (SELECT * FROM royan_patient_insurance i WHERE i.patient_id = p.id AND i.status = 'active'
                               ORDER BY i.is_primary DESC, i.id LIMIT 1) pi ON true
            LEFT JOIN royan_hmos h ON h.id = pi.hmo_id
            LEFT JOIN royan_hmos sh ON sh.id = e.payer_hmo_id AND e.payer_type = 'staff'
            LEFT JOIN LATERAL (SELECT string_agg(b.bill_number, ', ' ORDER BY b.id) AS bills, SUM(b.hmo_covered) AS hmo_share,
                                      max(b.hmo_id::text) AS hmo_id
                               FROM royan_billing b WHERE b.encounter_id = e.id AND b.status <> 'void') bl ON true
            LEFT JOIN royan_hmos bh ON bh.id::text = bl.hmo_id
            LEFT JOIN LATERAL (SELECT COUNT(*) FILTER (WHERE x.status <> 'cancelled') AS drugs,
                                      COUNT(*) FILTER (WHERE x.status IN ('pending', 'partially_dispensed') AND NOT x.is_open) AS to_post
                               FROM royan_prescriptions x WHERE x.encounter_id = e.id AND x.external_source IS NULL) rx ON true
            WHERE e.created_at >= (%s::date)::timestamp AT TIME ZONE 'Africa/Lagos'
              AND e.created_at < (%s::date + 1)::timestamp AT TIME ZONE 'Africa/Lagos'
              AND COALESCE(e.status, '') <> 'cancelled'
              AND e.external_source IS NULL   -- Hope's old records split a visit into several; Claims history opens those
              AND (e.payer_type IN ('hmo', 'staff') OR COALESCE(bl.hmo_share, 0) > 0
                   OR (e.payer_type IS NULL AND (pi.id IS NOT NULL OR NULLIF(trim(p.hmo_provider), '') IS NOT NULL)))
            ORDER BY e.created_at LIMIT 2000""", (date_from, end))
    for r in rows:
        r["hmo_share"] = float(r["hmo_share"] or 0)
    return {"forms": rows}


@router.get("/hmo-desk/claims-forms/print")
def hmo_claims_forms_print(visits: str = Query(..., description="visit ids, separated by commas"), user=Depends(verify_jwt)):
    """The chosen visits' claims forms in full, in the order asked for, to print one after another."""
    from src.routers.billing_hospital import get_claims_form_for_encounter
    ids = list(dict.fromkeys(int(x) for x in visits.split(",") if x.strip().isdigit()))
    if not ids or len(ids) > 25:
        raise HTTPException(status_code=422, detail="Ask for 1 to 25 claims forms at a time")
    return {"forms": [get_claims_form_for_encounter(i, False, user) for i in ids]}


@router.get("/hmo-desk/{encounter_id}")
def hmo_desk_patient(encounter_id: int, user=Depends(verify_jwt)):
    rows = _hmo_desk_rows(3650, encounter_id)
    if not rows:
        raise HTTPException(status_code=404, detail="Not an HMO visit")
    return rows[0]


@router.post("/hmo-desk/{encounter_id}/signature")
def hmo_desk_signature(encounter_id: int, file: UploadFile = File(...), also: str = Query("", description="the patient's earlier unsigned visits signed with it"),
                       user=Depends(verify_jwt)):
    """The patient signs the visit's claims form on the signature pad; it prints on the form straight away, and the claim is
    complete (client, 18 Dec 2026)."""
    from src.signatures import ALLOWED_SIGNATURE_TYPES, MAX_SIGNATURE_BYTES, save_signature
    enc = db.table("royan_encounters").select("id").eq("id", encounter_id).limit(1).execute().data
    if not enc:
        raise HTTPException(status_code=404, detail="Visit not found")
    _require_drugs_posted(encounter_id)
    if file.content_type not in ALLOWED_SIGNATURE_TYPES:
        raise HTTPException(status_code=422, detail="The signature must be a PNG, JPEG or WEBP image")
    contents = file.file.read()
    if len(contents) > MAX_SIGNATURE_BYTES:
        raise HTTPException(status_code=413, detail="Signature image too large (max 5 MB)")
    url = save_signature(contents, f"claim{encounter_id}", file.filename, file.content_type)
    me = user.get("email") or user.get("sub")
    both = _sign_together(encounter_id, [int(x) for x in also.split(",") if x.strip().isdigit()], url, by=me, via="staff screen", user=user)
    return {"ok": True, "signature_url": url, "also_signed": both}


def _sign_together(encounter_id: int, also: list[int], url: str, *, by: Optional[str], via: str, user: dict) -> list[int]:
    """One signature for this visit and for the earlier ones the patient agreed to. Returns the earlier ones signed."""
    from src.services.hmo_signed import signed_visits_of
    others = signed_visits_of(encounter_id, also)
    for i in [encounter_id, *others]:
        _claim_signed(i, url, by=by, via=via)
        audit_event("claim_signature_captured", {"encounter_id": i, "via": via, **({"signed_with": encounter_id} if i != encounter_id else {})},
                    actor_id=user.get("sub"), subject_type="encounter", subject_id=str(i))
    return others


@router.get("/hmo-desk/{encounter_id}/earlier-unsigned")
def hmo_earlier_unsigned(encounter_id: int, user=Depends(verify_jwt)):
    """The patient's earlier HMO visits never signed for: shown when they sign again, so one signature can cover them."""
    from src.services.hmo_signed import earlier_unsigned
    return {"visits": earlier_unsigned(encounter_id)}


class HmoVerifyRequest(BaseModel):
    verified: bool = True
    note: Optional[str] = None


@router.post("/hmo-desk/{encounter_id}/verify")
def hmo_desk_verify(encounter_id: int, payload: HmoVerifyRequest, user=Depends(verify_jwt)):
    """The HMO officer has checked the claims form against the visit (or takes the check back)."""
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    res = db.table("royan_encounters").update({
        "hmo_verified_at": now if payload.verified else None,
        "hmo_verified_by": (user.get("email") or user.get("sub")) if payload.verified else None,
        "hmo_verify_note": payload.note,
    }).eq("id", encounter_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Visit not found")
    audit_event("claim_verified" if payload.verified else "claim_verification_withdrawn",
                {"encounter_id": encounter_id, "note": payload.note}, actor_id=user.get("sub"),
                subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "verified_at": now if payload.verified else None}


# -- HMO service check (migration 244, services/hmo_review.py) ----------------
# The HMO team goes through an HMO patient's billed services before the claims form: covered, or not covered (the
# patient pays). A needed service that is not covered can be put to the HMO provider for approval by the doctor, the
# cashier or the HMO team; the HMO team records the answer.

class ServiceDecision(BaseModel):
    decision: str            # covered | not_covered
    note: Optional[str] = None


class ApprovalRequest(BaseModel):
    reason: str = Field(..., min_length=1)


class ApprovalAnswer(BaseModel):
    approved: bool
    authorization_code: Optional[str] = None
    note: Optional[str] = None


def _review_call(fn, *a):
    from src.services import hmo_review
    try:
        return fn(*a)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e))
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except hmo_review.ReviewError as e:
        raise HTTPException(status_code=409, detail=str(e))


def _books(out: dict, user: dict) -> dict:
    if out.get("review_id"):
        from src.fin.integrations import after_commit
        out["books"] = after_commit("BILL_COVER", out["review_id"], user.get("sub"))
    return out


@router.get("/visits/{encounter_id}/services")
def visit_services(encounter_id: int, user=Depends(verify_jwt)):
    """The visit's billed services with who pays each and where the HMO check stands."""
    from src.services import hmo_review
    out = hmo_review.visit_services(encounter_id)
    return out


@router.post("/bill-items/{item_id}/decision")
def decide_service(item_id: int, payload: ServiceDecision, user=Depends(verify_jwt)):
    from src.services import hmo_review
    out = _review_call(hmo_review.decide, item_id, payload.decision, payload.note, user)
    audit_event(f"hmo_service_{payload.decision}", {"note": payload.note}, actor_id=user.get("sub"),
                subject_type="bill_item", subject_id=str(item_id))
    return _books(out, user)


@router.post("/bill-items/{item_id}/request-approval")
def request_service_approval(item_id: int, payload: ApprovalRequest, user=Depends(verify_jwt)):
    from src.services import hmo_review
    out = _review_call(hmo_review.request_approval, item_id, payload.reason, user)
    audit_event("hmo_approval_requested", {"reason": payload.reason}, actor_id=user.get("sub"),
                subject_type="bill_item", subject_id=str(item_id))
    return out


@router.post("/bill-items/{item_id}/approval")
def answer_service_approval(item_id: int, payload: ApprovalAnswer, user=Depends(verify_jwt)):
    from src.services import hmo_review
    out = _review_call(hmo_review.resolve_approval, item_id, payload.approved, payload.authorization_code, payload.note, user)
    audit_event("hmo_approval_" + ("approved" if payload.approved else "declined"),
                {"code": payload.authorization_code, "note": payload.note}, actor_id=user.get("sub"),
                subject_type="bill_item", subject_id=str(item_id))
    return _books(out, user)


@router.get("/approval-requests")
def approval_requests(user=Depends(verify_jwt)):
    """Services waiting for the HMO provider's approval, oldest first (the HMO team's to-do list)."""
    from src.services import hmo_review
    rows = hmo_review.open_requests()
    return {"requests": rows, "count": len(rows)}


# ─── Signing tablet (walkthrough, 9 Dec 2026) ────────────────────────────────────────────────────────────────────────
# A tablet with a pen stays open on the app's signing page (#/signing-tablet). The pharmacist presses "Send to signing
# tablet"; the tablet shows the patient's name, what they are signing for and a pad; the patient signs with the pen and
# the signature goes on the visit's HMO claims form - the same place "Sign on this screen" puts it.
# Client, 16 Dec 2026: opening the patient's signature sends the form by itself; the tablet has its own account
# (role signing_tablet, src/middleware.py) that opens nothing else; the pharmacist then signs, and the form the patient
# signed is kept as it was (royan_claim_form_copies).

class SignRequestCreate(BaseModel):
    # the visit's HMO claims form, or one receipt (the patient signs the receipt at the cashier)
    encounter_id: Optional[int] = None
    payment_id: Optional[int] = None
    station: str = Field("pharmacy", min_length=1, max_length=40)
    first: bool = False     # show it now: take off the tablet whatever else is waiting there


class SignRequestComplete(BaseModel):
    image_data: str = Field(..., min_length=50)     # data:image/png;base64,...
    also: list[int] = Field(default_factory=list, max_length=10)     # the patient's earlier unsigned visits, ticked on the tablet


def _sign_q(sql: str, params: tuple = ()):
    from src.fin.db import q, tx
    with tx() as conn:
        return q(conn, sql, params)


def _sign_x(sql: str, params: tuple = ()) -> None:
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, sql, params)


# A form nobody signed leaves the tablet after this long.
_WAITING = "status = 'pending' AND created_at > now() - interval '30 minutes'"


def _claim_signed(encounter_id: int, url: str, *, by: Optional[str], via: str) -> None:
    """The patient has signed, which completes the form: put it on the visit, and keep the form exactly as the patient
    signed it. The pharmacist confirms again after a new signature."""
    from fastapi.encoders import jsonable_encoder
    from src.fin.db import ex, tx
    from src.routers.billing_hospital import get_claims_form_for_encounter
    with tx() as conn:
        ex(conn, """UPDATE royan_encounters SET claim_signature_url = %s, claim_signed_at = now(), claim_signed_by = %s,
                           claim_pharmacist_signed_at = NULL, claim_pharmacist_signed_by = NULL
                    WHERE id = %s""", (url, by, encounter_id))
        from src.services.hmo_signed import settle
        settle(encounter_id, conn)
    try:
        form = jsonable_encoder(get_claims_form_for_encounter(encounter_id, False, {}))
        form.pop("signed_copy", None)
        _sign_x("INSERT INTO royan_claim_form_copies (encounter_id, form, total, signed_via) VALUES (%s, %s, %s, %s)",
                (encounter_id, psycopg2.extras.Json(form), form.get("total"), via))
    except Exception:   # the signature itself is saved; the copy can be made again by signing again
        logger.exception("Claims form copy not kept for visit %s", encounter_id)


def _is_hmo_visit(encounter_id: int) -> bool:
    return bool(_sign_q("""
        SELECT 1 FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
        WHERE e.id = %s AND (e.payer_type IN ('hmo', 'staff')
          OR EXISTS (SELECT 1 FROM royan_billing b WHERE b.encounter_id = e.id AND b.status <> 'void' AND b.hmo_covered > 0)
          OR (e.payer_type IS NULL AND (NULLIF(trim(p.hmo_provider), '') IS NOT NULL
              OR EXISTS (SELECT 1 FROM royan_patient_insurance i WHERE i.patient_id = p.id AND i.status = 'active'))))""",
                        (encounter_id,)))


@router.get("/signing/visits/{encounter_id}")
def visit_signing_state(encounter_id: int, user=Depends(verify_jwt)):
    """Everything the pharmacy's signature step shows: is this an HMO visit, which drugs are still to be posted, is the
    form on the tablet now (and is the tablet on), has the patient signed, has the pharmacist."""
    from src.routers.billing_hospital import _hmo_officer
    from src.signatures import signature_data_url
    e = _sign_q("""SELECT id, claim_signature_url, claim_signed_at, claim_pharmacist_signed_at, claim_pharmacist_signed_by
                   FROM royan_encounters WHERE id = %s""", (encounter_id,))
    if not e:
        raise HTTPException(status_code=404, detail="Visit not found")
    e = e[0]
    req = _sign_q("""SELECT id, station, status, created_at, status = 'pending' AND created_at <= now() - interval '30 minutes' AS lapsed
                     FROM royan_signature_requests WHERE encounter_id = %s AND purpose = 'hmo_claim' ORDER BY id DESC LIMIT 1""",
                  (encounter_id,))
    req = req[0] if req else None
    if req and req["status"] == "pending" and not req["lapsed"]:
        req["ahead"] = _sign_q(f"""SELECT patient_name FROM royan_signature_requests WHERE station = %s AND {_WAITING} AND id < %s
                                   ORDER BY id""", (req["station"], req["id"]))
    try:
        image = signature_data_url(e["claim_signature_url"])
    except OSError:
        image = None
    ph = _hmo_officer(e["claim_pharmacist_signed_by"])
    return {
        "is_hmo": _is_hmo_visit(encounter_id),
        "drugs_to_post": _drugs_to_post(encounter_id),
        "signed_at": e["claim_signed_at"] if e["claim_signature_url"] else None, "signature": image,
        "pharmacist_signed_at": e["claim_pharmacist_signed_at"], "pharmacist_name": ph.get("officer_name"),
        "request": req,
        "tablet_on": _tablet_on((req or {}).get("station") or "pharmacy"),
    }


def _tablet_on(station: str) -> bool:
    return bool(_sign_q("SELECT 1 FROM royan_signing_stations WHERE station = %s AND last_seen > now() - interval '30 seconds'", (station,)))


class PharmacistSign(BaseModel):
    signed: bool = True


@router.post("/signing/visits/{encounter_id}/pharmacist")
def pharmacist_sign(encounter_id: int, payload: PharmacistSign, user=Depends(require_role("pharmacist"))):
    """The pharmacist confirms the drugs on the claims form, after the patient signs: who and when, for the record only."""
    e = _sign_q("SELECT claim_signature_url FROM royan_encounters WHERE id = %s", (encounter_id,))
    if not e:
        raise HTTPException(status_code=404, detail="Visit not found")
    if payload.signed and not e[0]["claim_signature_url"]:
        raise HTTPException(status_code=409, detail="The patient signs first, then the pharmacist confirms")
    who = (user.get("email") or user.get("sub")) if payload.signed else None
    _sign_x("UPDATE royan_encounters SET claim_pharmacist_signed_at = CASE WHEN %s THEN now() END, claim_pharmacist_signed_by = %s WHERE id = %s",
            (payload.signed, who, encounter_id))
    audit_event("claim_pharmacist_confirmed" if payload.signed else "claim_pharmacist_confirmation_withdrawn", {"encounter_id": encounter_id},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True}


@router.post("/signing/requests")
def create_sign_request(payload: SignRequestCreate, user=Depends(verify_jwt)):
    if payload.payment_id:
        return _receipt_sign_request(payload, user)
    if not payload.encounter_id:
        raise HTTPException(status_code=422, detail="Say which visit or receipt is to be signed")
    enc = _sign_q("""SELECT e.id, p.first_name, p.last_name, p.mrn FROM royan_encounters e
                     LEFT JOIN royan_patients p ON p.id = e.patient_id WHERE e.id = %s""", (payload.encounter_id,))
    if not enc:
        raise HTTPException(status_code=404, detail="Visit not found")
    e = enc[0]
    _require_drugs_posted(payload.encounter_id)
    drugs = _sign_q("""SELECT drug_name FROM royan_prescriptions WHERE encounter_id = %s AND external_source IS NULL
                       AND status <> 'cancelled' ORDER BY id""", (payload.encounter_id,))
    summary = "HMO claims form for this visit" + (": " + ", ".join(d["drug_name"] for d in drugs if d.get("drug_name")) if drugs else "")
    name = " ".join(x for x in (e.get("first_name"), e.get("last_name")) if x) or "Patient"
    # The tablet shows one form at a time, oldest first: a second patient's form waits its turn and never replaces the one
    # being signed, unless the pharmacist says to show it now. Sent twice = the same request.
    if payload.first:
        _sign_x("UPDATE royan_signature_requests SET status = 'cancelled' WHERE station = %s AND status = 'pending' AND encounter_id IS DISTINCT FROM %s",
                (payload.station, payload.encounter_id))
    waiting = _sign_q(f"""SELECT * FROM royan_signature_requests WHERE station = %s AND encounter_id = %s AND purpose = 'hmo_claim'
                          AND {_WAITING} ORDER BY id DESC LIMIT 1""", (payload.station, payload.encounter_id))
    if waiting:
        return {"request": waiting[0]}
    row = _sign_q("""INSERT INTO royan_signature_requests (station, encounter_id, patient_name, summary, requested_by)
                     VALUES (%s, %s, %s, %s, %s) RETURNING *""",
                  (payload.station, payload.encounter_id, f"{name}{' (' + e['mrn'] + ')' if e.get('mrn') else ''}", summary,
                   user.get("email") or user.get("sub")))[0]
    return {"request": row}


def _drugs_to_post(encounter_id: int) -> list[str]:
    return [r.get("drug_name") or "a drug" for r in _sign_q(
        """SELECT drug_name FROM royan_prescriptions WHERE encounter_id = %s AND external_source IS NULL
           AND status IN ('pending', 'partially_dispensed')
           AND NOT (is_open AND EXISTS (SELECT 1 FROM royan_dispensing d WHERE d.prescription_id = royan_prescriptions.id))
           ORDER BY id""", (encounter_id,))]


def _require_drugs_posted(encounter_id: int) -> None:
    """No signature before the pharmacy has posted what it gave (pharmacy meeting, Dec 2026): the patient signs the
    claims form for the drugs actually dispensed, so every drug on the visit must be dispensed - or recorded not given
    - first. Otherwise the stock never balances (the patient signed, nobody posted)."""
    open_rx = _drugs_to_post(encounter_id)
    if open_rx:
        names = ", ".join(open_rx[:5])
        raise HTTPException(status_code=409, detail=f"Post the drugs first: {names} not yet dispensed. Dispense each (or mark "
                                                    "it not given) so the patient signs for what they actually received.")


def _receipt_sign_request(payload: SignRequestCreate, user: dict) -> dict:
    rows = _sign_q("""SELECT pm.id, pm.amount, pm.receipt_number, b.encounter_id, b.bill_number, pt.first_name, pt.last_name, pt.mrn
                      FROM royan_payments pm LEFT JOIN royan_billing b ON b.id = pm.billing_id
                      LEFT JOIN royan_patients pt ON pt.id = pm.patient_id WHERE pm.id = %s""", (payload.payment_id,))
    if not rows:
        raise HTTPException(status_code=404, detail="Receipt not found")
    pm = rows[0]
    name = " ".join(x for x in (pm.get("first_name"), pm.get("last_name")) if x) or "Patient"
    summary = f"Receipt {pm.get('receipt_number') or pm['id']}: N{float(pm['amount'] or 0):,.2f} paid on bill {pm.get('bill_number') or ''}".strip()
    _sign_q("UPDATE royan_signature_requests SET status = 'cancelled' WHERE station = %s AND status = 'pending' RETURNING id",
            (payload.station,))
    row = _sign_q("""INSERT INTO royan_signature_requests (station, purpose, encounter_id, payment_id, patient_name, summary, requested_by)
                     VALUES (%s, 'receipt', %s, %s, %s, %s, %s) RETURNING *""",
                  (payload.station, pm.get("encounter_id"), pm["id"], f"{name}{' (' + pm['mrn'] + ')' if pm.get('mrn') else ''}",
                   summary, user.get("email") or user.get("sub")))[0]
    return {"request": row}


@router.get("/signing/station/{station}")
def station_request(station: str, user=Depends(verify_jwt)):
    """What the tablet shows: the request waiting for a signature, if any (requests older than 30 minutes lapse)."""
    station = station[:40]
    _sign_x("""INSERT INTO royan_signing_stations (station) VALUES (%s) ON CONFLICT (station) DO UPDATE SET last_seen = now()
               WHERE royan_signing_stations.last_seen < now() - interval '8 seconds'""", (station,))
    rows = _sign_q(f"""SELECT id, encounter_id, purpose, patient_name, summary, created_at FROM royan_signature_requests
                      WHERE station = %s AND {_WAITING} ORDER BY id LIMIT 1""", (station,))
    return {"request": rows[0] if rows else None}


@router.get("/signing/requests/{request_id}/form")
def sign_request_form(request_id: int, user=Depends(verify_jwt)):
    """The claims form for the request on the tablet - only while it is waiting to be signed."""
    from src.routers.billing_hospital import get_claims_form_for_encounter
    rows = _sign_q(f"SELECT encounter_id FROM royan_signature_requests WHERE id = %s AND purpose = 'hmo_claim' AND {_WAITING}", (request_id,))
    if not rows or not rows[0]["encounter_id"]:
        raise HTTPException(status_code=404, detail="This form is no longer waiting for a signature")
    from src.services.hmo_signed import earlier_unsigned
    return {**get_claims_form_for_encounter(rows[0]["encounter_id"], False, user), "earlier_unsigned": earlier_unsigned(rows[0]["encounter_id"])}


@router.post("/signing/requests/{request_id}/decline")
def decline_sign_request(request_id: int, user=Depends(verify_jwt)):
    """"This is not my form" on the tablet: it goes back to the pharmacist unsigned."""
    _sign_x("UPDATE royan_signature_requests SET status = 'cancelled' WHERE id = %s AND status = 'pending'", (request_id,))
    return {"ok": True}


@router.get("/signing/requests/{request_id}")
def get_sign_request(request_id: int, user=Depends(verify_jwt)):
    rows = _sign_q("SELECT id, encounter_id, status, signature_url, signed_at FROM royan_signature_requests WHERE id = %s", (request_id,))
    if not rows:
        raise HTTPException(status_code=404, detail="Request not found")
    return {"request": rows[0]}


@router.post("/signing/requests/{request_id}/cancel")
def cancel_sign_request(request_id: int, user=Depends(verify_jwt)):
    _sign_q("UPDATE royan_signature_requests SET status = 'cancelled' WHERE id = %s AND status = 'pending' RETURNING id", (request_id,))
    return {"ok": True}


@router.post("/signing/requests/{request_id}/sign")
def complete_sign_request(request_id: int, payload: SignRequestComplete, user=Depends(verify_jwt)):
    import base64
    from src.signatures import MAX_SIGNATURE_BYTES, save_signature
    rows = _sign_q("SELECT * FROM royan_signature_requests WHERE id = %s", (request_id,))
    if not rows:
        raise HTTPException(status_code=404, detail="Request not found")
    r = rows[0]
    if r["status"] != "pending":
        raise HTTPException(status_code=409, detail="This request was already signed or cancelled")
    if r.get("purpose") != "receipt":
        _require_drugs_posted(r["encounter_id"])
    try:
        raw = base64.b64decode(payload.image_data.split(",", 1)[-1], validate=False)
    except Exception:
        raise HTTPException(status_code=422, detail="The signature image could not be read")
    if len(raw) > MAX_SIGNATURE_BYTES:
        raise HTTPException(status_code=413, detail="Signature image too large")
    if r.get("purpose") == "receipt" and r.get("payment_id"):
        url = save_signature(raw, f"receipt{r['payment_id']}", "signature.png", "image/png")
        db.table("royan_payments").update({"patient_signature_url": url,
                                           "patient_signed_at": dt.datetime.now(dt.timezone.utc).isoformat()}).eq("id", r["payment_id"]).execute()
        _sign_q("UPDATE royan_signature_requests SET status = 'signed', signature_url = %s, signed_at = now() WHERE id = %s RETURNING id",
                (url, request_id))
        audit_event("receipt_signature_captured", {"payment_id": r["payment_id"], "station": r["station"]},
                    actor_id=user.get("sub"), subject_type="payment", subject_id=str(r["payment_id"]))
        return {"ok": True, "signature_url": url}
    url = save_signature(raw, f"claim{r['encounter_id']}", "signature.png", "image/png")
    _sign_together(r["encounter_id"], payload.also, url, by=f"patient on signing tablet ({r['station']})", via="signing tablet", user=user)
    _sign_q("UPDATE royan_signature_requests SET status = 'signed', signature_url = %s, signed_at = now() WHERE id = %s RETURNING id",
            (url, request_id))
    return {"ok": True, "signature_url": url}


def _uro_company() -> str:
    """The company that runs the urology clinic: its own services are priced by whoever has the Urology department."""
    from src.services import companies
    return companies.running("urology")
