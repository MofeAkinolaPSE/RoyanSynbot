"""Scancare referrals (Scancare meeting, 11 Dec 2026).

Outside doctors send clients to Scancare and earn a rebate: a share (setting `scancare_rebate_percent`, 5 to start)
of what the client actually paid for the study, due once the Scancare bill is settled. Clients sent by Royan
Hospital and clients who walked in on their own earn nobody a rebate, but they are on the referrals report too.

    /radiology/scancare/referrers           the referring doctors (marketers / the funders add them, with bank details)
    /radiology/scancare/referrals           every Scancare study in a period, who referred it, billed / paid / rebate
    /radiology/scancare/dues                each doctor's rebate for a period: due, already paid, to pay
    /radiology/scancare/referrers/{id}/pay  finance pays a doctor's dues: the studies are marked, and a draft journal
                                            (Referral Rebates / Bank or Cash) goes to Scancare Books to be posted
    /radiology/scancare/rebate-settings     the rebate percentage
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.db import audit_event
from src.middleware import verify_jwt

router = APIRouter(prefix="/radiology/scancare", tags=["Scancare referrals"])

MANAGERS = {"admin", "finance", "management", "accountant", "cfo"}
REBATE_ACCOUNT = "62650"
PAID_FROM = {"bank": "10300", "cash": "10100"}


def _roles(user: Dict[str, Any]) -> set:
    return {str(r).lower() for r in (user.get("roles") or [])}


def _rate(conn) -> Decimal:
    from src.fin.db import q1
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key='scancare_rebate_percent'")
    try:
        return Decimal(str(r["value"])) if r and r.get("value") not in (None, "") else Decimal("5")
    except Exception:
        return Decimal("5")


def _period(date_from: Optional[str], date_to: Optional[str]) -> tuple[dt.date, dt.date]:
    today = dt.date.today()
    f = dt.date.fromisoformat(date_from[:10]) if date_from else today.replace(day=1)
    t = dt.date.fromisoformat(date_to[:10]) if date_to else today
    if f > t:
        raise HTTPException(status_code=422, detail="The start date is after the end date")
    return f, t


def _rows(conn, f: dt.date, t: dt.date, referrer_id: Optional[int] = None, source: Optional[str] = None,
          unpaid_only: bool = False) -> List[Dict[str, Any]]:
    """One row per Scancare study in the period: who referred it, what it was billed, what was paid on it, and the
    rebate. Paid = the study's share of the money received on its bill (waivers are not money)."""
    from src.fin.db import q
    where = ["o.external_source IS NULL", "coalesce(o.status, '') <> 'cancelled'",
             "(coalesce(o.ordered_at, o.created_at) AT TIME ZONE 'Africa/Lagos')::date BETWEEN %(f)s AND %(t)s"]
    if referrer_id:
        where.append("o.referrer_id = %(rid)s")
    if source:
        where.append("o.referral_source = %(src)s")
    if unpaid_only:
        where.append("o.rebate_payment_id IS NULL")
    rows = q(conn, f"""
        WITH o AS (SELECT o.* FROM royan_radiology_orders o WHERE {' AND '.join(where)}),
        items AS (
            SELECT DISTINCT ON (bi.source_id) bi.source_id::bigint AS order_id, b.id AS bill_id, b.bill_number,
                   b.status AS bill_status, bi.gross_amount AS amount
              FROM royan_bill_items bi JOIN royan_billing b ON b.id = bi.billing_id
             WHERE bi.source = 'radiology_order' AND b.status <> 'void'
               AND bi.source_id IN (SELECT id::text FROM o)
             ORDER BY bi.source_id, b.id DESC),
        bp AS (
            SELECT b.id AS bill_id,
                   (SELECT coalesce(sum(x.gross_amount), 0) FROM royan_bill_items x WHERE x.billing_id = b.id)
                       - coalesce(b.discount, 0) AS total,
                   (SELECT coalesce(sum(p.amount), 0) FROM royan_payments p WHERE p.billing_id = b.id
                       AND coalesce(p.status, 'posted') <> 'void' AND p.payment_method <> 'waiver') AS received
              FROM royan_billing b WHERE b.id IN (SELECT bill_id FROM items))
        SELECT o.id AS order_id, o.patient_id, pt.mrn, trim(coalesce(pt.first_name, '') || ' ' || coalesce(pt.last_name, '')) AS patient_name,
               pt.registered_entity, o.test_name, o.modality, coalesce(o.ordered_at, o.created_at) AS ordered_at,
               coalesce(o.referral_source, CASE WHEN o.encounter_id IS NOT NULL THEN 'royan' ELSE 'self' END) AS referral_source,
               o.referrer_id, r.name AS referrer_name, r.facility AS referrer_facility, o.rebate_payment_id,
               i.bill_id, i.bill_number, i.bill_status, coalesce(i.amount, 0) AS amount,
               CASE WHEN bp.total > 0 THEN round(i.amount * least(1, bp.received / bp.total), 2) ELSE 0 END AS paid
          FROM o
          JOIN royan_patients pt ON pt.id = o.patient_id
          LEFT JOIN scancare_referrers r ON r.id = o.referrer_id
          LEFT JOIN items i ON i.order_id = o.id
          LEFT JOIN bp ON bp.bill_id = i.bill_id
         ORDER BY coalesce(o.ordered_at, o.created_at) DESC""", {"f": f, "t": t, "rid": referrer_id, "src": source})
    rate = _rate(conn)
    for r in rows:
        r["lab_amount"], r["lab_paid"] = 0, 0          # Scancare lab tests: filled once they are billed in Synbot
        earns = r["referral_source"] == "doctor" and r["referrer_id"]
        settled = r["bill_status"] == "paid"
        r["rebate"] = float((Decimal(str(r["paid"] or 0)) * rate / 100).quantize(Decimal("0.01"))) if earns and settled else 0.0
        r["rebate_status"] = ("paid" if r["rebate_payment_id"] else "due" if r["rebate"] > 0
                              else "awaiting payment" if earns and r["bill_id"] else "not billed" if earns else "none")
    return rows


# ── Referring doctors ────────────────────────────────────────────────────────

class ReferrerIn(BaseModel):
    name: str = Field(..., min_length=2)
    facility: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    bank_name: Optional[str] = None
    account_name: Optional[str] = None
    account_number: Optional[str] = None
    notes: Optional[str] = None
    is_active: Optional[bool] = None


class ReferrerPatch(ReferrerIn):
    name: Optional[str] = Field(None, min_length=2)


@router.get("/referrers")
def list_referrers(search: Optional[str] = None, include_inactive: bool = False, user=Depends(verify_jwt)):
    from src.fin.db import q, tx
    where, args = ["true"], []
    if not include_inactive:
        where.append("r.is_active")
    if search and search.strip():
        where.append("(r.name ILIKE %s OR coalesce(r.facility, '') ILIKE %s OR coalesce(r.phone, '') ILIKE %s)")
        args += [f"%{search.strip()}%"] * 3
    with tx() as conn:
        rows = q(conn, f"""SELECT r.*, (SELECT count(*) FROM royan_radiology_orders o WHERE o.referrer_id = r.id) AS referrals,
                                  (SELECT max(coalesce(o.ordered_at, o.created_at)) FROM royan_radiology_orders o WHERE o.referrer_id = r.id) AS last_referral,
                                  (SELECT coalesce(sum(p.amount), 0) FROM scancare_rebate_payments p WHERE p.referrer_id = r.id) AS rebates_paid
                             FROM scancare_referrers r WHERE {' AND '.join(where)}
                            ORDER BY r.is_active DESC, upper(r.name)""", args)
    return {"referrers": rows, "count": len(rows)}


@router.post("/referrers", status_code=201)
def create_referrer(payload: ReferrerIn, user=Depends(verify_jwt)):
    from src.fin.db import q1, tx
    d = {k: (v.strip() if isinstance(v, str) else v) for k, v in payload.model_dump().items()}
    with tx() as conn:
        dup = q1(conn, """SELECT id, name, facility FROM scancare_referrers
                           WHERE upper(trim(name)) = upper(%s) AND upper(trim(coalesce(facility, ''))) = upper(%s)""",
                 (d["name"], d.get("facility") or ""))
        if dup:
            raise HTTPException(status_code=409, detail=f"{dup['name']}{' (' + dup['facility'] + ')' if dup.get('facility') else ''} is already on the list")
        r = q1(conn, """INSERT INTO scancare_referrers (name, facility, phone, email, bank_name, account_name, account_number, notes, created_by)
                        VALUES (%(name)s, %(facility)s, %(phone)s, %(email)s, %(bank_name)s, %(account_name)s, %(account_number)s, %(notes)s, %(by)s)
                        RETURNING *""", {**d, "by": user.get("email") or user.get("sub")})
    audit_event("scancare_referrer_added", {"name": r["name"], "facility": r.get("facility")}, actor_id=user.get("sub"),
                subject_type="scancare_referrer", subject_id=str(r["id"]))
    return {"ok": True, "referrer": r}


@router.patch("/referrers/{referrer_id}")
def update_referrer(referrer_id: int, payload: ReferrerPatch, user=Depends(verify_jwt)):
    from src.fin.db import q1, tx
    d = {k: (v.strip() if isinstance(v, str) else v) for k, v in payload.model_dump(exclude_unset=True).items()}
    if not d:
        raise HTTPException(status_code=422, detail="Nothing to change")
    sets = ", ".join(f"{k} = %({k})s" for k in d)
    with tx() as conn:
        r = q1(conn, f"UPDATE scancare_referrers SET {sets}, updated_at = now() WHERE id = %(id)s RETURNING *", {**d, "id": referrer_id})
    if not r:
        raise HTTPException(status_code=404, detail="Referring doctor not found")
    audit_event("scancare_referrer_updated", {"fields": sorted(d)}, actor_id=user.get("sub"),
                subject_type="scancare_referrer", subject_id=str(referrer_id))
    return {"ok": True, "referrer": r}


# ── Reports ──────────────────────────────────────────────────────────────────

@router.get("/referrals")
def referrals(date_from: Optional[str] = None, date_to: Optional[str] = None, referrer_id: Optional[int] = None,
              source: Optional[str] = Query(None, pattern="^(self|royan|doctor)$"), user=Depends(verify_jwt)):
    """Patients referred (old system: "Scancare Patient Referred By Doctor"): every study in the period."""
    from src.fin.db import tx
    f, t = _period(date_from, date_to)
    with tx() as conn:
        rows = _rows(conn, f, t, referrer_id, source)
        rate = float(_rate(conn))
    tot = lambda k: round(sum(float(r[k] or 0) for r in rows), 2)
    by = {s: sum(1 for r in rows if r["referral_source"] == s) for s in ("self", "royan", "doctor")}
    return {"rows": rows, "rate_percent": rate, "date_from": f, "date_to": t, "by_source": by,
            "totals": {"amount": tot("amount"), "paid": tot("paid"), "lab_amount": 0, "lab_paid": 0, "rebate": tot("rebate")}}


@router.get("/dues")
def dues(date_from: Optional[str] = None, date_to: Optional[str] = None, user=Depends(verify_jwt)):
    """Referring doctor dues (old system: "Scancare Referring Doctor Dues"): one row per doctor, with bank details."""
    from src.fin.db import q, tx
    f, t = _period(date_from, date_to)
    with tx() as conn:
        rows = _rows(conn, f, t, source="doctor")
        refs = {r["id"]: r for r in q(conn, "SELECT * FROM scancare_referrers WHERE id = ANY(%s)",
                                       (list({r["referrer_id"] for r in rows if r["referrer_id"]}),))}
        rate = float(_rate(conn))
    out: Dict[int, Dict[str, Any]] = {}
    for r in rows:
        if not r["referrer_id"]:
            continue
        d = out.setdefault(r["referrer_id"], {**refs.get(r["referrer_id"], {}), "referrer_id": r["referrer_id"], "clients": 0,
                                              "amount": 0.0, "paid": 0.0, "lab_amount": 0.0, "lab_paid": 0.0,
                                              "rebate": 0.0, "rebate_paid": 0.0, "rebate_to_pay": 0.0, "awaiting": 0})
        d["clients"] += 1
        d["amount"] += float(r["amount"] or 0)
        d["paid"] += float(r["paid"] or 0)
        d["rebate"] += r["rebate"]
        if r["rebate_payment_id"]:
            d["rebate_paid"] += r["rebate"]
        else:
            d["rebate_to_pay"] += r["rebate"]
        if r["rebate_status"] in ("awaiting payment", "not billed"):
            d["awaiting"] += 1
    doctors = sorted(out.values(), key=lambda d: (-d["rebate_to_pay"], str(d.get("name") or "")))
    for d in doctors:
        for k in ("amount", "paid", "rebate", "rebate_paid", "rebate_to_pay"):
            d[k] = round(d[k], 2)
    tot = lambda k: round(sum(d[k] for d in doctors), 2)
    return {"doctors": doctors, "rate_percent": rate, "date_from": f, "date_to": t,
            "totals": {k: tot(k) for k in ("amount", "paid", "rebate", "rebate_paid", "rebate_to_pay")}}


class PayIn(BaseModel):
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    paid_on: Optional[str] = None
    paid_from: str = Field("bank", pattern="^(bank|cash)$")
    reference: Optional[str] = None


@router.post("/referrers/{referrer_id}/pay")
def pay_dues(referrer_id: int, payload: PayIn, user=Depends(verify_jwt)):
    """Finance pays a doctor what is due for the period. The studies are marked paid (never paid twice) and a draft
    journal goes to Scancare Books: Referral Rebates (62650) / Bank or Cash, to be reviewed and posted there."""
    if not _roles(user) & MANAGERS:
        raise HTTPException(status_code=403, detail="Finance or management pays referral rebates")
    from src.fin import posting
    from src.fin.context import system_context
    from src.fin.db import ex, q1, tx
    from src.fin.errors import FinError
    f, t = _period(payload.date_from, payload.date_to)
    paid_on = dt.date.fromisoformat(payload.paid_on[:10]) if payload.paid_on else dt.date.today()
    with tx() as conn:
        ref = q1(conn, "SELECT * FROM scancare_referrers WHERE id = %s", (referrer_id,))
        if not ref:
            raise HTTPException(status_code=404, detail="Referring doctor not found")
        rows = [r for r in _rows(conn, f, t, referrer_id, "doctor", unpaid_only=True) if r["rebate"] > 0]
        if not rows:
            raise HTTPException(status_code=422, detail="Nothing is due to this doctor for the period (only settled bills earn a rebate)")
        amount = round(sum(r["rebate"] for r in rows), 2)
        base = round(sum(float(r["paid"] or 0) for r in rows), 2)
        rate = _rate(conn)
        ent = q1(conn, "SELECT id FROM fin_legal_entities WHERE code = 'SCN'")
        journal_number = None
        if ent:
            try:
                ctx = system_context(conn, entity_id=str(ent["id"]), actor=str(user.get("email") or user.get("sub") or "finance"))
                who = ref["name"] + (f" ({ref['facility']})" if ref.get("facility") else "")
                j = posting.create_manual(conn, ctx, journal_date=paid_on,
                                          description=f"Referral rebate to {who}: {len(rows)} client(s), {f:%d %b %Y} - {t:%d %b %Y}"
                                                      + (f", ref {payload.reference}" if payload.reference else ""),
                                          lines=[{"account_code": REBATE_ACCOUNT, "debit": amount, "credit": 0, "description": who},
                                                 {"account_code": PAID_FROM[payload.paid_from], "debit": 0, "credit": amount,
                                                  "description": payload.reference or None}])
                journal_number = j.get("journal_number")
            except FinError as e:
                raise HTTPException(status_code=e.status, detail=f"Scancare Books: {e.message}")
        pay = q1(conn, """INSERT INTO scancare_rebate_payments (referrer_id, date_from, date_to, rate_percent, base_amount, amount, orders,
                                                                paid_on, paid_from, reference, journal_number, paid_by)
                          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
                 (referrer_id, f, t, rate, base, amount, len(rows), paid_on, payload.paid_from, payload.reference,
                  journal_number, user.get("email") or user.get("sub")))
        ex(conn, "UPDATE royan_radiology_orders SET rebate_payment_id = %s WHERE id = ANY(%s)", (pay["id"], [r["order_id"] for r in rows]))
    audit_event("scancare_rebate_paid", {"referrer": ref["name"], "amount": amount, "clients": len(rows), "journal": journal_number},
                actor_id=user.get("sub"), subject_type="scancare_referrer", subject_id=str(referrer_id))
    return {"ok": True, "payment": pay, "journal_number": journal_number}


@router.get("/rebate-payments")
def rebate_payments(referrer_id: Optional[int] = None, user=Depends(verify_jwt)):
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, """SELECT p.*, r.name AS referrer_name, r.facility FROM scancare_rebate_payments p
                            JOIN scancare_referrers r ON r.id = p.referrer_id
                           WHERE (%(rid)s::bigint IS NULL OR p.referrer_id = %(rid)s) ORDER BY p.paid_on DESC, p.id DESC LIMIT 200""",
                 {"rid": referrer_id})
    return {"payments": rows}


# ── Settings ─────────────────────────────────────────────────────────────────

class RateIn(BaseModel):
    rate_percent: float = Field(..., ge=0, le=100)


@router.get("/rebate-settings")
def get_rate(user=Depends(verify_jwt)):
    from src.fin.db import tx
    with tx() as conn:
        return {"rate_percent": float(_rate(conn))}


@router.put("/rebate-settings")
def set_rate(payload: RateIn, user=Depends(verify_jwt)):
    if not _roles(user) & MANAGERS:
        raise HTTPException(status_code=403, detail="Finance or management sets the rebate rate")
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES ('scancare_rebate_percent', %s)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (str(payload.rate_percent),))
    audit_event("scancare_rebate_rate_set", {"rate_percent": payload.rate_percent}, actor_id=user.get("sub"),
                subject_type="setting", subject_id="scancare_rebate_percent")
    return {"ok": True, "rate_percent": payload.rate_percent}
