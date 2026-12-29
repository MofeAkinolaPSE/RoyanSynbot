"""Stage billing and the price settings: the front-desk quote, release and clearance, visit purposes, consultation tariffs, doctors' fees, billing settings, a patient's account.

Moved unchanged out of billing_hospital.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; billing_hospital re-exports everything here, so imports from it keep working."""
from __future__ import annotations

import datetime as dt
from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import List, Optional

from src.constants import TABLE_BILLING
from src.db import db
from src.middleware import require_role, verify_jwt

from src.routers.billing_hospital import _audit, _get_bill, router  # noqa: F401
from src.routers.billing_documents import SIGNATORY_KEYS


# ── Stage billing: front-desk quote, release, clearance, consultation fees ────────────────────────────

@router.get("/encounters/{encounter_id}/front-desk-quote")
def front_desk_quote(encounter_id: int, specialty: Optional[str] = None, kind: Optional[str] = None, user=Depends(verify_jwt)):
    """What the front desk will bill: registration (new patients) and the consultation, pre-filled."""
    from src.fin.db import q1 as _q1, tx as _tx
    from src.services import stage_billing as sb
    with _tx() as conn:
        enc = _q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc:
            raise HTTPException(status_code=404, detail="Encounter not found")
        return {"items": sb.front_desk_items(conn, enc, specialty, kind), "consultation": sb.consultation_quote(conn, enc, specialty, kind),
                "new_patient": sb.is_new_patient(conn, enc["patient_id"], encounter_id)}


@router.get("/visit-purposes")
def list_visit_purposes(user=Depends(verify_jwt)):
    """The visit types the front desk offers (items 2.2 / 2.3), each with its fee rule and the services it can pick."""
    from src.fin.db import tx as _tx
    from src.services import stage_billing as sb
    with _tx() as conn:
        return {"purposes": sb.visit_purposes(conn)}


class VisitPurposeUpdate(BaseModel):
    label: Optional[str] = Field(None, min_length=2)
    description: Optional[str] = None
    charge_registration: Optional[bool] = None
    charge_consultation: Optional[bool] = None
    needs_specialty: Optional[bool] = None
    default_department: Optional[str] = None
    is_active: Optional[bool] = None
    desk_service_ids: Optional[List[int]] = None   # the short list the desk picks from (procedures)


@router.get("/visit-purposes/all")
def list_all_visit_purposes(user=Depends(verify_jwt)):
    """Every visit type, switched off ones included - for the fee schedule page."""
    from src.fin.db import tx as _tx
    from src.services import stage_billing as sb
    with _tx() as conn:
        rows = sb.visit_purpose_rows(conn, active_only=False)
    for r in rows:   # the page shows the rule; a short desk list (procedures) is shown and edited there
        svcs = r.pop("services", [])
        r["service_count"] = len(svcs)
        r["desk_services"] = svcs if r.get("desk_service_ids") else []
    return {"purposes": rows}


@router.put("/visit-purposes/{code}")
def update_visit_purpose(code: str, payload: VisitPurposeUpdate, user=Depends(require_role("admin", "finance", "management"))):
    """Finance changes a visit type's fee rule: whether new patients pay registration, whether a consultation is
    charged, whether it needs a specialist clinic, its department, or switches it off."""
    from src.constants import HOSPITAL_DEPARTMENTS
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    data = {k: v for k, v in payload.model_dump().items() if v is not None}
    if data.get("default_department") and data["default_department"] not in HOSPITAL_DEPARTMENTS:
        raise HTTPException(status_code=422, detail=f"Unknown department '{data['default_department']}'")
    if code == "consultation" and data.get("is_active") is False:
        raise HTTPException(status_code=422, detail="The doctor consultation visit type cannot be switched off")
    with _tx() as conn:
        if data.get("desk_service_ids") is not None:
            ids = list(dict.fromkeys(int(x) for x in data["desk_service_ids"]))
            found = {r["id"] for r in _q(conn, "SELECT id FROM royan_service_catalog WHERE id = ANY(%s) AND category <> 'imaging'", (ids,))}
            if set(ids) - found:
                raise HTTPException(status_code=422, detail=f"Not on the price list: {sorted(set(ids) - found)}")
            data["desk_service_ids"] = ids
        if not data:
            row = _q1(conn, "SELECT * FROM royan_visit_purposes WHERE code=%s", (code,))
        else:
            sets = ", ".join(f"{k}=%s" for k in data)
            row = _q1(conn, f"UPDATE royan_visit_purposes SET {sets}, updated_by=%s, updated_at=now() WHERE code=%s RETURNING *",
                      list(data.values()) + [user.get("sub"), code])
    if not row:
        raise HTTPException(status_code=404, detail="Visit type not found")
    _audit("visit_purpose_saved", data, user, "visit_purpose", code)
    return row


@router.get("/consultation-quote")
def consultation_quote_for(patient_id: int, department: Optional[str] = None, doctor_id: Optional[str] = None,
                           specialty: Optional[str] = None, kind: Optional[str] = None, purpose: Optional[str] = None,
                           service_ids: Optional[str] = Query(None, description="comma-separated catalogue ids"),
                           payer_type: Optional[str] = None, payer_hmo_id: Optional[int] = None, user=Depends(verify_jwt)):
    """Before the encounter exists: what the front desk will bill for this patient and visit type - registration
    (new patients), the consultation (doctor / specialist visits), the ANC booking or follow-up and each service
    picked - line by line."""
    from src.fin.db import tx as _tx
    from src.services import stage_billing as sb
    from src.services.coverage import counter_insurance
    def _ids(s):
        return [int(x) for x in (s or "").split(",") if x.strip().isdigit()]
    ids = _ids(service_ids)
    with _tx() as conn:
        p = sb.purpose(conn, purpose)
        fake = {"id": 0, "patient_id": patient_id, "department": department, "doctor_id": doctor_id, "visit_purpose": p["code"]}
        payer = counter_insurance(patient_id, payer_type, payer_hmo_id, None) if payer_type else None
        fake["payer_hmo"] = (payer or {}).get("hmo_id")          # the price agreed with whoever pays this visit
        from src.services.monthly_billing import on_account
        monthly = on_account(conn, patient_id)
        c = sb.consultation_quote(conn, fake, specialty, kind) if p["charge_consultation"] else None
        new = sb.is_new_patient(conn, patient_id, 0)
        lines = sb.front_desk_items(conn, fake, specialty, kind, None, ids)
        reg = next(({"name": i["description"], "base_price": i["unit_price"]} for i in lines if i["source"] == "registration"), None)
        owners = sb.company_services(conn)      # a service another company bills (urology here) shows on its bill
        out = [{"description": i["description"], "service_id": i.get("service_id"), "amount": float(i["unit_price"]) * float(i["quantity"]), "source": i["source"],
                "list_price": i.get("list_price"), "not_covered": bool(i.get("not_covered")),
                "entity": sb.company_of(owners, i)} for i in lines]
        # a new patient's registration goes on the clinic company's bill, as bill_front_desk does it (29 Dec 2026)
        reg_co = sb.registration_company(conn, (specialty if specialty and specialty != "General Practice" else None)
                                         or sb.company_clinic_of_doctor(conn, doctor_id))
        for l in out:
            if reg_co and l["source"] == "registration":
                l["entity"] = reg_co
        total = round(sum(l["amount"] for l in out), 2)
        return {"purpose": {"code": p["code"], "label": p["label"]}, "consultation": c, "new_patient": new,
                "registration": reg, "lines": out, "monthly_billing": monthly,
                "total": total}


class ReleaseRequest(BaseModel):
    reason: str = Field(..., min_length=3)


@router.post("/bills/{bill_id}/release")
def release_bill(bill_id: int, payload: ReleaseRequest, user=Depends(verify_jwt)):
    """Cashier: a part-paid bill's services may go ahead (the balance stays on the patient's account)."""
    bill = _get_bill(bill_id)
    if bill["status"] not in ("partial", "pending"):
        raise HTTPException(status_code=409, detail=f"Bill is '{bill['status']}' - nothing to release")
    db.table(TABLE_BILLING).update({"released_at": dt.datetime.now(dt.timezone.utc).isoformat(), "released_by": user.get("sub"),
                                    "release_reason": payload.reason}).eq("id", bill_id).execute()
    _audit("bill_released", {"reason": payload.reason, "status": bill["status"]}, user, "bill", bill_id)
    return {"ok": True, "bill_id": bill_id}


class OrderRelease(BaseModel):
    source: str = Field(..., pattern="^(lab_order|radiology_order|prescription|theatre_case)$")
    source_id: str
    reason: str = Field(..., min_length=3)


class OrderToBill(BaseModel):
    source: str = Field(..., pattern="^(lab_order|radiology_order|prescription|theatre_case)$")
    source_id: str


@router.post("/releases")
def release_order(payload: OrderRelease, user=Depends(require_role("admin", "finance", "management"))):
    """Supervisor: let one order be served before payment (emergency, credit agreed...). Recorded with the reason."""
    from src.fin.db import ex as _ex, tx as _tx
    with _tx() as conn:
        _ex(conn, """INSERT INTO royan_service_releases (source, source_id, reason, released_by) VALUES (%s,%s,%s,%s)
                     ON CONFLICT (source, source_id) DO UPDATE SET reason=EXCLUDED.reason, released_by=EXCLUDED.released_by,
                     released_at=now()""", (payload.source, payload.source_id, payload.reason, user.get("email") or user.get("sub")))
    _audit("order_released_unpaid", payload.model_dump(), user, payload.source, payload.source_id)
    return {"ok": True}


@router.post("/orders/bill", status_code=201)
def bill_order(payload: OrderToBill, user=Depends(verify_jwt)):
    """The department found an order with no bill yet: raise it, so the patient can go and pay at the cashier."""
    from src.services.stage_billing import bill_one
    out = bill_one(payload.source, int(payload.source_id), user)
    if out.get("unpriced"):
        raise HTTPException(status_code=422, detail=f"{out['unpriced']} has no price on file. The cashier sets it when billing the visit.")
    if not out:
        raise HTTPException(status_code=409, detail="This order is already on a bill, or it is not on a visit.")
    return out


@router.get("/clearance")
def order_clearance(source: str, source_id: str, user=Depends(verify_jwt)):
    """May lab / radiology / pharmacy serve this order yet?"""
    from src.services.stage_billing import clearance
    return clearance(source, source_id)


@router.get("/consultation-tariffs")
def list_consultation_tariffs(user=Depends(verify_jwt)):
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        tariffs = _q(conn, """SELECT t.*, a.name AS initial_name, a.base_price AS initial_price, f.name AS follow_up_name,
                                     f.base_price AS follow_up_price, r.name AS review_name, r.base_price AS review_price
                              FROM royan_consultation_tariffs t
                              LEFT JOIN royan_service_catalog a ON a.id=t.initial_service_id
                              LEFT JOIN royan_service_catalog f ON f.id=t.follow_up_service_id
                              LEFT JOIN royan_service_catalog r ON r.id=t.review_service_id ORDER BY t.specialty""")
        doctors = _q(conn, """SELECT s.id::text AS doctor_id, s.full_name, s.specialty AS staff_specialty, s.department,
                                     d.tariff_id, d.initial_fee, d.follow_up_fee
                              FROM royan_staff s LEFT JOIN royan_doctor_consultation_fees d ON d.doctor_id=s.id
                              WHERE royan_sees_patients(s.id) ORDER BY s.full_name""")
        reg = _q(conn, """SELECT s.id, s.name, s.base_price FROM royan_billing_settings k JOIN royan_service_catalog s ON s.id::text=k.value
                          WHERE k.key='registration_service_id'""")
        mode = _q(conn, "SELECT value FROM royan_billing_settings WHERE key='pay_first'")
        sig = {r["key"]: r["value"] for r in _q(conn, "SELECT key, value FROM royan_billing_settings WHERE key = ANY(%s)",
                                               (list(SIGNATORY_KEYS),))}

    # Resolve each doctor's EFFECTIVE specialty + default fee for display, using the same precedence the cashier's
    # quote uses (consultation_quote): their own explicit tariff, else a match on their staff specialty, else their
    # department, else General Practice. So the admin page shows the real specialty + what the patient will actually
    # be charged, instead of a bare "From staff record". The doctor's own fee still overrides when it is set.
    # Most doctors carry their field in `department`, spelled their own way ("General Practitioner", "Pediatric"),
    # so a synonym map folds the common spellings onto the tariff names before matching.
    _SYN = {
        "general practitioner": "general practice", "general medicine": "general practice",
        "general": "general practice", "physician": "general practice", "opd": "general practice",
        "family medicine": "general practice", "gp": "general practice",
        "pediatric": "paediatrics", "pediatrics": "paediatrics", "paediatric": "paediatrics",
        "psychiatrist": "psychiatry", "general surgery": "surgery", "surgeon": "surgery",
        "ent": "ear, nose & throat", "ear nose and throat (ent)": "ear, nose & throat",
        "ear nose and throat": "ear, nose & throat", "ear, nose and throat": "ear, nose & throat",
        "neuro surgery": "neurosurgery", "obs & gyn": "gynaecology", "obstetrics & gynaecology": "gynaecology",
        "obstetrics and gynaecology": "gynaecology", "o&g": "gynaecology", "orthopedics": "orthopaedics",
    }

    def _canon(name):
        k = (name or "").strip().lower()
        return _SYN.get(k, k)

    by_id = {t["id"]: t for t in tariffs}
    by_spec = {(t.get("specialty") or "").strip().lower(): t for t in tariffs if t.get("specialty")}
    by_dept = {(t.get("department_code") or "").strip().lower(): t for t in tariffs if t.get("department_code")}
    gp = by_spec.get("general practice") or by_spec.get("general medicine")
    for doc in doctors:
        rt = by_id.get(doc.get("tariff_id")) if doc.get("tariff_id") else None
        if not rt and doc.get("staff_specialty"):
            rt = by_spec.get(_canon(doc["staff_specialty"]))
        if not rt and doc.get("department"):
            dep = doc["department"].strip().lower()
            rt = by_spec.get(_canon(dep)) or by_dept.get(dep)
        if not rt:
            rt = gp
        doc["resolved_tariff_id"] = rt["id"] if rt else None
        doc["resolved_specialty"] = rt.get("specialty") if rt else None
        doc["resolved_initial_price"] = rt.get("initial_price") if rt else None
        doc["resolved_follow_up_price"] = rt.get("follow_up_price") if rt else None

    return {"tariffs": tariffs, "doctors": doctors, "registration": reg[0] if reg else None,
            "pay_first": mode[0]["value"] if mode else "off", "signatories": sig}


class TariffUpdate(BaseModel):
    specialty: Optional[str] = None
    department_code: Optional[str] = None
    initial_service_id: Optional[int] = None
    follow_up_service_id: Optional[int] = None
    review_service_id: Optional[int] = None
    follow_up_days: Optional[int] = None
    is_active: Optional[bool] = None
    # prices: set on the specialty's consultation items in the service catalogue (created when missing)
    initial_price: Optional[float] = Field(None, ge=0)
    follow_up_price: Optional[float] = Field(None, ge=0)


def _price_tariff(conn, tariff: dict, initial_price: Optional[float], follow_up_price: Optional[float], actor: Optional[str]) -> dict:
    """Put the consultation prices on the specialty's catalogue items, creating the items when the specialty has none."""
    from src.fin.db import q1 as _q1
    for col, price, label, code in (("initial_service_id", initial_price, "Consultation", "INIT"),
                                     ("follow_up_service_id", follow_up_price, "Follow-up Consultation", "FUP")):
        if price is None:
            continue
        sid = tariff.get(col)
        if sid:
            _q1(conn, "UPDATE royan_service_catalog SET base_price=%s WHERE id=%s RETURNING id", (price, sid))
        else:
            name = f"{tariff['specialty']} {label}"
            svc_code = f"CONS-{''.join(ch for ch in tariff['specialty'].upper() if ch.isalnum())[:12]}-{code}"
            row = _q1(conn, """INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active)
                               VALUES (%s,%s,'consultation',%s,true)
                               ON CONFLICT (service_code) DO UPDATE SET base_price=EXCLUDED.base_price RETURNING id""",
                      (svc_code, name, price))
            tariff = _q1(conn, f"UPDATE royan_consultation_tariffs SET {col}=%s, updated_by=%s, updated_at=now() WHERE id=%s RETURNING *",
                         (row["id"], actor, tariff["id"]))
    return tariff


class TariffImport(BaseModel):
    rows: list[dict]


@router.post("/consultation-tariffs/import")
def import_consultation_tariffs(payload: TariffImport, user=Depends(verify_jwt)):
    """Upload the consultation price list (CSV/Excel rows: specialty, initial_fee, follow_up_fee, follow_up_days).
    An admin or Can change prices (22 Dec 2026).
    Known specialties are re-priced; new ones are added with their own catalogue items."""
    from src.services.grants import require_prices
    require_prices(user)
    from src.fin.db import q1 as _q1, tx as _tx

    def num(v):
        try:
            return None if v in (None, "") else float(str(v).replace(",", "").replace("₦", "").strip())
        except ValueError:
            return None

    done, skipped = [], []
    with _tx() as conn:
        for r in payload.rows:
            k = {str(a).strip().lower().replace(" ", "_"): b for a, b in r.items()}
            spec = str(k.get("specialty") or k.get("clinic") or "").strip()
            if not spec:
                skipped.append({"row": r, "why": "no specialty"})
                continue
            t = _q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE lower(specialty)=lower(%s)", (spec,))
            if not t:
                t = _q1(conn, "INSERT INTO royan_consultation_tariffs (specialty, updated_by) VALUES (%s,%s) RETURNING *", (spec, user.get("sub")))
            days = num(k.get("follow_up_days"))
            if days is not None:
                t = _q1(conn, "UPDATE royan_consultation_tariffs SET follow_up_days=%s WHERE id=%s RETURNING *", (int(days), t["id"]))
            _price_tariff(conn, t, num(k.get("initial_fee") or k.get("initial") or k.get("fee")),
                          num(k.get("follow_up_fee") or k.get("follow_up")), user.get("sub"))
            done.append(spec)
    _audit("consultation_tariffs_imported", {"count": len(done)}, user, "consultation_tariff", "import")
    return {"ok": True, "imported": done, "skipped": skipped}


@router.put("/consultation-tariffs/{tariff_id}")
def upsert_consultation_tariff(tariff_id: str, payload: TariffUpdate, user=Depends(verify_jwt)):
    """Edit a specialty's consultation items (or create one: tariff_id='new')."""
    from src.services.grants import require_prices
    require_prices(user)
    from src.fin.db import q1 as _q1, tx as _tx
    prices = {"initial_price": payload.initial_price, "follow_up_price": payload.follow_up_price}
    data = {k: v for k, v in payload.model_dump(exclude=set(prices)).items() if v is not None}
    with _tx() as conn:
        if tariff_id == "new":
            if not data.get("specialty"):
                raise HTTPException(status_code=422, detail="Name the specialty")
            cols = list(data)
            row = _q1(conn, f"INSERT INTO royan_consultation_tariffs ({', '.join(cols)}, updated_by) VALUES ({', '.join(['%s'] * len(cols))}, %s) RETURNING *",
                      [data[c] for c in cols] + [user.get("sub")])
        elif data:
            sets = ", ".join(f"{k}=%s" for k in data)
            row = _q1(conn, f"UPDATE royan_consultation_tariffs SET {sets}, updated_by=%s, updated_at=now() WHERE id=%s RETURNING *",
                      list(data.values()) + [user.get("sub"), int(tariff_id)])
        else:
            row = _q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE id=%s", (int(tariff_id),))
        if row and any(v is not None for v in prices.values()):
            row = _price_tariff(conn, row, prices["initial_price"], prices["follow_up_price"], user.get("sub"))
    if not row:
        raise HTTPException(status_code=404, detail="Specialty not found")
    _audit("consultation_tariff_saved", data, user, "consultation_tariff", row["id"])
    return row


class DoctorFee(BaseModel):
    tariff_id: Optional[int] = None
    initial_fee: Optional[float] = Field(None, ge=0)
    follow_up_fee: Optional[float] = Field(None, ge=0)


@router.put("/doctor-fees/{doctor_id}")
def set_doctor_fee(doctor_id: str, payload: DoctorFee, user=Depends(verify_jwt)):
    """A doctor's own specialty and consultation fee (blank fee = the specialty's tariff)."""
    from src.services.grants import require_prices
    require_prices(user)
    from src.fin.db import q1 as _q1, tx as _tx
    with _tx() as conn:
        row = _q1(conn, """INSERT INTO royan_doctor_consultation_fees (doctor_id, tariff_id, initial_fee, follow_up_fee, updated_by)
                           VALUES (%s,%s,%s,%s,%s) ON CONFLICT (doctor_id) DO UPDATE SET tariff_id=EXCLUDED.tariff_id,
                           initial_fee=EXCLUDED.initial_fee, follow_up_fee=EXCLUDED.follow_up_fee, updated_by=EXCLUDED.updated_by,
                           updated_at=now() RETURNING *""", (doctor_id, payload.tariff_id, payload.initial_fee, payload.follow_up_fee, user.get("sub")))
    _audit("doctor_consultation_fee_saved", payload.model_dump(), user, "doctor", doctor_id)
    return row


class BillingSetting(BaseModel):
    registration_service_id: Optional[int] = None
    registration_price: Optional[float] = Field(None, ge=0)
    pay_first: Optional[str] = Field(None, pattern="^(off|private_outpatient|all_but_hmo)$")
    # "Name, title" printed on invoices and receipts until staff signatures are on file
    signatory_bill_manager: Optional[str] = Field(None, max_length=120)
    signatory_med_supdt: Optional[str] = Field(None, max_length=120)
    signatory_authorised: Optional[str] = Field(None, max_length=120)


@router.put("/billing-settings")
def set_billing_settings(payload: BillingSetting, user=Depends(require_role("admin", "finance", "management"))):
    from src.fin.db import ex as _ex, tx as _tx
    with _tx() as conn:
        if payload.registration_price is not None:
            _ex(conn, """UPDATE royan_service_catalog SET base_price=%s WHERE id::text=(SELECT value FROM royan_billing_settings
                         WHERE key='registration_service_id')""", (payload.registration_price,))
        for k, v in payload.model_dump(exclude={"registration_price"}).items():
            if v is not None:
                _ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s,%s)
                             ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value""", (k, str(v)))
    _audit("billing_settings_saved", payload.model_dump(), user, "billing_settings", "1")
    return {"ok": True}



@router.get("/patients/{patient_id}/owed")
def patient_owed(patient_id: int, exclude_bill: Optional[int] = None, user=Depends(verify_jwt)):
    """What the patient still owes from bills not fully paid (part payments, released bills), oldest first, so the
    desk and the cashier see it when the patient comes back (walkthrough, 9 Dec 2026). Hope's history is not counted."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """SELECT b.id, b.bill_number, b.billed_at, COALESCE(b.entity, royan_main_company()) AS company, b.status, b.encounter_id,
                                  b.released_at, b.patient_balance - COALESCE(p.paid,0) AS owed,
                                  (SELECT e.discharge_owing_at IS NOT NULL FROM royan_encounters e WHERE e.id = b.encounter_id) AS left_owing
                           FROM royan_billing b
                           LEFT JOIN LATERAL (SELECT SUM(amount) paid FROM royan_payments WHERE billing_id=b.id
                                              AND COALESCE(status,'posted') <> 'void') p ON TRUE
                           WHERE b.patient_id=%s AND b.external_source IS NULL AND b.status IN ('pending','partial','disputed')
                             AND (%s::bigint IS NULL OR b.id <> %s::bigint)
                             AND b.patient_balance - COALESCE(p.paid,0) > 0.009
                           ORDER BY b.billed_at""", (patient_id, exclude_bill, exclude_bill))
    for r in rows:
        r["owed"] = round(float(r["owed"]), 2)
    return {"bills": rows, "total": round(sum(r["owed"] for r in rows), 2)}


@router.get("/patients/{patient_id}/account")
def patient_account(patient_id: int, user=Depends(verify_jwt)):
    """The patient's account at the cashier: every bill (debit) and receipt (credit) with a running balance, per
    company (Royan / Scancare). Voided bills and receipts are listed but do not count. Hope history included."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    with _tx() as conn:
        patient = _q1(conn, "SELECT id, mrn, first_name, last_name, phone FROM royan_patients WHERE id=%s", (patient_id,))
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")
        rows = _q(conn, """
            SELECT 'bill' AS kind, b.id, b.id AS bill_id, b.bill_number AS ref, b.billed_at AS at, COALESCE(b.entity, royan_main_company()) AS company,
                   b.status, COALESCE(b.patient_balance,0) AS debit, 0::numeric AS credit, b.stage, b.void_reason,
                   NULL::text AS method
              FROM royan_billing b WHERE b.patient_id=%s
            UNION ALL
            SELECT 'receipt', p.id, p.billing_id, COALESCE(p.receipt_number, 'PAY-'||p.id), p.received_at, COALESCE(b.entity, royan_main_company()),
                   COALESCE(p.status,'posted'), 0, p.amount, NULL, p.void_reason, p.payment_method
              FROM royan_payments p LEFT JOIN royan_billing b ON b.id=p.billing_id WHERE p.patient_id=%s
            ORDER BY at, kind""", (patient_id, patient_id))
    balances: dict[str, float] = {}
    lines = []
    for r in rows:
        void = r["status"] == "void"
        if not void:
            balances[r["company"]] = round(balances.get(r["company"], 0.0) + float(r["debit"] or 0) - float(r["credit"] or 0), 2)
        lines.append({**r, "debit": float(r["debit"] or 0), "credit": float(r["credit"] or 0), "void": void,
                      "balance": balances.get(r["company"], 0.0)})
    return {"patient": patient, "lines": lines, "balances": balances, "balance": round(sum(balances.values()), 2)}
