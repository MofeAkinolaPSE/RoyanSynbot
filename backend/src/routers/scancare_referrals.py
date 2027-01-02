"""Scancare referrals (Scancare meeting, 11 Dec 2026).

Outside doctors send clients to Scancare and earn a rebate: a share (setting `scancare_rebate_percent`, 5 to start)
of what the client actually paid for each scan and lab test, due once the Scancare bill is settled. Clients sent by Royan
Hospital and clients who walked in on their own earn nobody a rebate, but they are on the referrals report too.

    /radiology/scancare/referrers           the referring doctors (marketers / the funders add them, with bank details)
    /radiology/scancare/referrals           every Scancare scan and lab test in a period, who referred it, price / paid / rebate
    /radiology/scancare/dues                each doctor's rebate for a period, client by client: to pay now, waiting on the client, paid
    /radiology/scancare/referrers/{id}/pay  finance pays a doctor's dues: the studies are marked, and a draft journal
                                            (Referral Rebates / Bank or Cash) goes to Scancare Books to be posted
    /radiology/scancare/rebate-settings     the general percentage, and one for lab tests when it differs
A doctor can have their own percentage (client, 17 Dec 2026): it stands in for the general one.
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
RATE_SETTERS = MANAGERS | {"scancare_marketing"}      # in charge of the doctors' rebates (client, 18 Dec 2026); paying stays with finance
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


def _lab_rate(conn) -> Optional[Decimal]:
    """Lab tests' own percentage, for every doctor; None = they earn what scans earn."""
    from src.fin.db import q1
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key='scancare_lab_rebate_percent'")
    try:
        return Decimal(str(r["value"])) if r and r.get("value") not in (None, "") else None
    except Exception:
        return None


def _paid_before(conn) -> Optional[dt.date]:
    """Rebates on the old system's work before this day were paid outside Roy (deploy/load_old_rebates.sh sets it)."""
    from src.fin.db import q1
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key='scancare_rebates_paid_before'")
    try:
        return dt.date.fromisoformat(str(r["value"])[:10]) if r and r.get("value") else None
    except Exception:
        return None


def _period(date_from: Optional[str], date_to: Optional[str]) -> tuple[dt.date, dt.date]:
    today = dt.date.today()
    f = dt.date.fromisoformat(date_from[:10]) if date_from else today.replace(day=1)
    t = dt.date.fromisoformat(date_to[:10]) if date_to else today
    if f > t:
        raise HTTPException(status_code=422, detail="The start date is after the end date")
    return f, t


def _rows(conn, f: dt.date, t: dt.date, referrer_id: Optional[int] = None, source: Optional[str] = None,
          unpaid_only: bool = False) -> List[Dict[str, Any]]:
    """One row per Scancare scan or lab test in the period: who referred it, its price (the bill's; the list's while it
    is not billed), what was paid on it, and the rebate.
      paid     = its share of the money received on its bill (waivers are not money)
      rebate   = the rate on what was paid, once the bill is settled
      expected = the rate on what is still to be paid: earned when the client settles
    The old system's scans (loaded by deploy/load_old_rebates.sh) carry its price and what was paid there; their day is
    the old system's own (stored as UTC). Those before scancare_rebates_paid_before were paid outside Roy, at its rate."""
    from src.fin.db import q
    from src.services.coverage import scancare_price_list
    where = ["coalesce(o.status, '') <> 'cancelled'", "{day} BETWEEN %(f)s AND %(t)s"]
    if referrer_id:
        where.append("o.referrer_id = %(rid)s")
    if source:
        where.append("o.referral_source = %(src)s")
    if unpaid_only:
        where.append("o.rebate_payment_id IS NULL")
    cond = " AND ".join(where)
    lagos = "(coalesce(o.ordered_at, {made}) AT TIME ZONE 'Africa/Lagos')::date"
    scan_day = ("(CASE WHEN o.old_paid IS NOT NULL THEN coalesce(o.ordered_at, o.created_at) AT TIME ZONE 'UTC'"
                " ELSE coalesce(o.ordered_at, o.created_at) AT TIME ZONE 'Africa/Lagos' END)::date")
    # a lab test is Scancare's when it was booked at Scancare's counter (it then carries who sent the client)
    rows = q(conn, f"""
        WITH o AS (
            SELECT CASE WHEN o.old_is_lab THEN 'lab' ELSE 'scan' END AS kind, 'radiology_order' AS src, o.id::bigint AS id, o.patient_id, o.test_name, o.modality,
                   coalesce(o.ordered_at, o.created_at) AS ordered_at, o.referrer_id, o.rebate_payment_id, o.rebate_amount,
                   coalesce(o.referral_source, CASE WHEN o.encounter_id IS NOT NULL THEN 'royan' ELSE 'self' END) AS referral_source,
                   coalesce(nullif((SELECT max(p.price) FROM royan_payer_service_prices p WHERE p.hmo_id = %(list)s
                                      AND p.radiology_catalog_id::text = o.radiology_catalog_id), 0),
                            (SELECT c.base_price FROM royan_radiology_catalog c WHERE c.id::text = o.radiology_catalog_id)) AS list_price,
                   o.old_amount, o.old_paid, o.old_rate, {scan_day} AS day
              FROM royan_radiology_orders o WHERE (o.external_source IS NULL OR o.old_paid IS NOT NULL) AND {cond.format(day=scan_day)}
            UNION ALL
            SELECT 'lab', 'lab_order', o.id, o.patient_id, o.test_name, 'lab', o.ordered_at, o.referrer_id, o.rebate_payment_id, o.rebate_amount, o.referral_source,
                   coalesce(nullif((SELECT max(p.price) FROM royan_payer_service_prices p WHERE p.hmo_id = %(list)s
                                      AND p.lab_catalog_id = o.catalog_id), 0),
                            (SELECT c.base_price FROM royan_lab_catalog c WHERE c.id = o.catalog_id)),
                   NULL::numeric, NULL::numeric, NULL::numeric, {lagos.format(made='o.ordered_at')}
              FROM royan_lab_orders o WHERE o.external_source IS NULL AND o.referral_source IS NOT NULL
               AND {cond.format(day=lagos.format(made='o.ordered_at'))}),
        items AS (
            SELECT DISTINCT ON (bi.source, bi.source_id) bi.source AS src, bi.source_id, b.id AS bill_id, b.bill_number,
                   b.status AS bill_status, bi.gross_amount AS amount
              FROM royan_bill_items bi JOIN royan_billing b ON b.id = bi.billing_id
             WHERE bi.source IN ('radiology_order', 'lab_order') AND b.status <> 'void'
               AND bi.source_id IN (SELECT id::text FROM o)
             ORDER BY bi.source, bi.source_id, b.id DESC),
        bp AS (
            SELECT b.id AS bill_id,
                   (SELECT coalesce(sum(x.gross_amount), 0) FROM royan_bill_items x WHERE x.billing_id = b.id) AS gross,
                   coalesce(b.discount, 0) AS discount,
                   (SELECT coalesce(sum(p.amount), 0) FROM royan_payments p WHERE p.billing_id = b.id
                       AND coalesce(p.status, 'posted') <> 'void' AND p.payment_method <> 'waiver') AS received
              FROM royan_billing b WHERE b.id IN (SELECT bill_id FROM items))
        SELECT o.kind, o.src, o.day, o.id AS order_id, o.old_paid IS NOT NULL AS old, o.old_rate, o.patient_id, pt.mrn, trim(coalesce(pt.first_name, '') || ' ' || coalesce(pt.last_name, '')) AS patient_name,
               pt.registered_entity, o.test_name, o.modality, o.ordered_at, o.referral_source,
               o.referrer_id, r.name AS referrer_name, r.facility AS referrer_facility, o.rebate_payment_id, o.rebate_amount, r.rebate_percent AS own_rate, rp.rate_percent AS paid_rate,
               i.bill_id, i.bill_number, CASE WHEN o.old_paid IS NOT NULL THEN 'paid' ELSE i.bill_status END AS bill_status,
               coalesce(o.old_amount, i.amount, o.list_price, 0) AS amount,
               CASE WHEN o.old_paid IS NOT NULL THEN o.old_amount WHEN bp.gross > 0 THEN round(i.amount * greatest(0, bp.gross - bp.discount) / bp.gross, 2) ELSE coalesce(i.amount, o.list_price, 0) END AS net,
               CASE WHEN o.old_paid IS NOT NULL THEN o.old_paid WHEN bp.gross > bp.discount THEN round(i.amount * (bp.gross - bp.discount) / bp.gross
                                                           * least(1, bp.received / (bp.gross - bp.discount)), 2) ELSE 0 END AS paid
          FROM o
          JOIN royan_patients pt ON pt.id = o.patient_id
          LEFT JOIN scancare_referrers r ON r.id = o.referrer_id
          LEFT JOIN scancare_rebate_payments rp ON rp.id = o.rebate_payment_id
          LEFT JOIN items i ON i.src = o.src AND i.source_id = o.id::text
          LEFT JOIN bp ON bp.bill_id = i.bill_id
         ORDER BY o.ordered_at DESC, o.id DESC""",
             {"f": f, "t": t, "rid": referrer_id, "src": source, "list": (scancare_price_list() or {}).get("id")})
    general, lab_rate, before = _rate(conn), _lab_rate(conn), _paid_before(conn)
    share = lambda v, pct: float((Decimal(str(v or 0)) * Decimal(str(pct)) / 100).quantize(Decimal("0.01")))
    for r in rows:
        earns = r["referral_source"] == "doctor" and r["referrer_id"]
        settled = r["bill_status"] == "paid"
        r["paid_before_roy"] = bool(r["old"] and before and r["day"] < before and not r["rebate_payment_id"])
        rate = (r["old_rate"] if r["paid_before_roy"] and r["old_rate"] is not None
                else lab_rate if r["kind"] == "lab" and lab_rate is not None else r["own_rate"] if r["own_rate"] is not None else general)
        r["rate"] = float(rate) if earns else None
        r["rebate"] = 0.0 if not (earns and settled) else float(r["rebate_amount"]) if r["rebate_payment_id"] and r["rebate_amount"] is not None \
            else share(r["paid"], r["paid_rate"] if r["rebate_payment_id"] else rate)
        waiting = earns and not settled and not r["rebate_payment_id"] and r["bill_status"] != "written_off"
        r["expected"] = share(r["net"], rate) if waiting else 0.0
        r["rebate_status"] = ("paid" if r["rebate_payment_id"] else "paid before Roy" if r["paid_before_roy"] and r["rebate"] > 0
                              else "due" if r["rebate"] > 0
                              else "awaiting payment" if waiting and r["bill_id"] else "not billed" if waiting else "none")
    return [r for r in rows if not r["paid_before_roy"]] if unpaid_only else rows


def _totals(rows: List[Dict[str, Any]]) -> Dict[str, float]:
    """The same sums on both pages, so "Patients referred" and "Referring doctors" always agree."""
    add = lambda k, of=rows: round(sum(float(r[k] or 0) for r in of), 2)
    out = lambda r: r["rebate_payment_id"] or r.get("paid_before_roy")           # paid in Roy, or outside it before Roy
    scans, labs = [r for r in rows if r["kind"] == "scan"], [r for r in rows if r["kind"] == "lab"]
    return {"amount": add("amount"), "paid": add("paid"), "scan_amount": add("amount", scans), "scan_paid": add("paid", scans),
            "lab_amount": add("amount", labs), "lab_paid": add("paid", labs),
            "rebate": add("rebate"), "expected": add("expected"), "total_rebate": round(add("rebate") + add("expected"), 2),
            "rebate_paid": add("rebate", [r for r in rows if out(r)]),
            "rebate_paid_before_roy": add("rebate", [r for r in rows if r.get("paid_before_roy")]),
            "rebate_to_pay": add("rebate", [r for r in rows if not out(r)]),
            "rebate_on": add("paid", [r for r in rows if r["rebate"] and not out(r)]),
            "clients": len({r["patient_id"] for r in rows}), "services": len(rows),
            "clients_settled": len({r["patient_id"] for r in rows if r["rebate"] and not out(r)})}


def _covers(conn, f: dt.date, t: dt.date, rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """What a report covers: the days asked for, and the first and last day found in each system."""
    part = lambda of: {"from": min(r["day"] for r in of), "to": max(r["day"] for r in of), "count": len(of)} if of else None
    return {"from": f, "to": t, "old_system": part([r for r in rows if r["old"]]), "roy": part([r for r in rows if not r["old"]]),
            "paid_before": _paid_before(conn)}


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
    rebate_percent: Optional[float] = Field(None, ge=0, le=100)      # their own share; blank = the general rate


class ReferrerPatch(ReferrerIn):
    name: Optional[str] = Field(None, min_length=2)


@router.get("/referrers")
def list_referrers(search: Optional[str] = None, include_inactive: bool = False,
                   show: Optional[str] = Query(None, pattern="^(active|never|paid|unpaid)$"), limit: int = Query(100, ge=1, le=5000),
                   user=Depends(verify_jwt)):
    from src.fin.db import q, tx
    where, args = ["true"], []
    if not include_inactive:
        where.append("r.is_active")
    if search and search.strip():
        where.append("(r.name ILIKE %s OR coalesce(r.facility, '') ILIKE %s OR coalesce(r.phone, '') ILIKE %s)")
        args += [f"%{search.strip()}%"] * 3
    # active: sent somebody in the last 12 months; never: on the list only (Hope's old directory); paid / unpaid: a rebate
    # has or has not been paid to them (client, 17 Dec 2026)
    pick = {"active": "s.last_referral > now() - interval '12 months'", "never": "s.referrer_id IS NULL",
            "paid": "coalesce(o.rebates_paid, 0) > 0", "unpaid": "s.referrer_id IS NOT NULL AND coalesce(o.rebates_paid, 0) = 0"}.get(show or "")
    if pick:
        where.append(pick)
    with tx() as conn:
        rows = q(conn, f"""WITH sent AS (
                                SELECT referrer_id, count(DISTINCT patient_id) AS referrals, max(at) AS last_referral FROM (
                                    SELECT referrer_id, patient_id, coalesce(ordered_at, created_at) AS at FROM royan_radiology_orders WHERE referrer_id IS NOT NULL
                                    UNION ALL SELECT referrer_id, patient_id, ordered_at FROM royan_lab_orders WHERE referrer_id IS NOT NULL AND referral_source IS NOT NULL) x
                                GROUP BY 1),
                              out AS (SELECT referrer_id, sum(amount) AS rebates_paid FROM scancare_rebate_payments GROUP BY 1)
                            SELECT r.*, coalesce(s.referrals, 0) AS referrals, s.last_referral, coalesce(o.rebates_paid, 0) AS rebates_paid, count(*) OVER () AS total
                              FROM scancare_referrers r LEFT JOIN sent s ON s.referrer_id = r.id LEFT JOIN out o ON o.referrer_id = r.id
                             WHERE {' AND '.join(where)}
                             ORDER BY r.is_active DESC, (s.referrer_id IS NULL), upper(r.name) LIMIT %s""", args + [limit])
    total = int(rows[0]["total"]) if rows else 0
    for r in rows:
        r.pop("total", None)
    return {"referrers": rows, "count": total}


def _may_set_share(user: Dict[str, Any]) -> None:
    if not _roles(user) & RATE_SETTERS:
        raise HTTPException(status_code=403, detail="Scancare Marketing, finance or management sets a doctor's rebate percentage")


class ReferrerRow(BaseModel):
    name: str
    facility: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    bank_name: Optional[str] = None
    account_name: Optional[str] = None
    account_number: Optional[str] = None


class ReferrerImport(BaseModel):
    rows: List[ReferrerRow] = Field(..., min_length=1, max_length=1000)


@router.post("/referrers/import")
def import_referrers(payload: ReferrerImport, user=Depends(verify_jwt)):
    """The referring doctors from a file (the old system's list). New ones are added; one already on the list only has its
    empty details filled, so nothing the staff typed is changed and loading the file twice does nothing."""
    from src.fin.db import q1, tx
    _may_set_share(user)
    by, n = user.get("email") or user.get("sub"), {"added": 0, "filled": 0, "unchanged": 0}
    fill = ("phone", "email", "bank_name", "account_name", "account_number")
    with tx() as conn:
        for row in payload.rows:
            d = {k: (" ".join(str(v).split()) or None) if v else None for k, v in row.model_dump().items()}
            if not d["name"] or len(d["name"]) < 2:
                continue
            have = q1(conn, """SELECT * FROM scancare_referrers WHERE upper(trim(name)) = upper(%s) AND upper(trim(coalesce(facility, ''))) = upper(%s)""",
                      (d["name"], d["facility"] or ""))
            if not have:
                q1(conn, """INSERT INTO scancare_referrers (name, facility, phone, email, bank_name, account_name, account_number, created_by)
                            VALUES (%(name)s, %(facility)s, %(phone)s, %(email)s, %(bank_name)s, %(account_name)s, %(account_number)s, %(by)s) RETURNING id""", {**d, "by": by})
                n["added"] += 1
                continue
            blank = [k for k in fill if d[k] and not (have[k] or "").strip()]
            if have["account_number"]:            # half of one account is never mixed with half of another
                blank = [k for k in blank if k not in ("bank_name", "account_name")]
            if blank:
                q1(conn, f"UPDATE scancare_referrers SET {', '.join(f'{k} = %({k})s' for k in blank)}, updated_at = now() WHERE id = %(id)s RETURNING id",
                   {**d, "id": have["id"]})
            n["filled" if blank else "unchanged"] += 1
    audit_event("scancare_referrers_imported", n, actor_id=user.get("sub"), subject_type="scancare_referrer", subject_id="import")
    return {"ok": True, **n}


@router.post("/referrers", status_code=201)
def create_referrer(payload: ReferrerIn, user=Depends(verify_jwt)):
    from src.fin.db import q1, tx
    d = {k: (v.strip() if isinstance(v, str) else v) for k, v in payload.model_dump().items()}
    if d.get("rebate_percent") is not None:
        _may_set_share(user)
    with tx() as conn:
        dup = q1(conn, """SELECT id, name, facility FROM scancare_referrers
                           WHERE upper(trim(name)) = upper(%s) AND upper(trim(coalesce(facility, ''))) = upper(%s)""",
                 (d["name"], d.get("facility") or ""))
        if dup:
            raise HTTPException(status_code=409, detail=f"{dup['name']}{' (' + dup['facility'] + ')' if dup.get('facility') else ''} is already on the list")
        r = q1(conn, """INSERT INTO scancare_referrers (name, facility, phone, email, bank_name, account_name, account_number, notes, rebate_percent, created_by)
                        VALUES (%(name)s, %(facility)s, %(phone)s, %(email)s, %(bank_name)s, %(account_name)s, %(account_number)s, %(notes)s, %(rebate_percent)s, %(by)s)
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
        if "rebate_percent" in d:
            now = q1(conn, "SELECT rebate_percent FROM scancare_referrers WHERE id = %s", (referrer_id,)) or {}
            if (None if now.get("rebate_percent") is None else float(now["rebate_percent"])) != d["rebate_percent"]:
                _may_set_share(user)
        r = q1(conn, f"UPDATE scancare_referrers SET {sets}, updated_at = now() WHERE id = %(id)s RETURNING *", {**d, "id": referrer_id})
    if not r:
        raise HTTPException(status_code=404, detail="Referring doctor not found")
    audit_event("scancare_referrer_updated", {"fields": sorted(d), **({"rebate_percent": d["rebate_percent"]} if "rebate_percent" in d else {})}, actor_id=user.get("sub"),
                subject_type="scancare_referrer", subject_id=str(referrer_id))
    return {"ok": True, "referrer": r}


# ── Reports ──────────────────────────────────────────────────────────────────

@router.get("/referrals")
def referrals(date_from: Optional[str] = None, date_to: Optional[str] = None, referrer_id: Optional[int] = None,
              source: Optional[str] = Query(None, pattern="^(self|royan|doctor)$"), user=Depends(verify_jwt)):
    """Patients referred (old system: "Scancare Patient Referred By Doctor"): every scan and lab test in the period."""
    from src.fin.db import tx
    f, t = _period(date_from, date_to)
    with tx() as conn:
        rows = _rows(conn, f, t, referrer_id, source)
        rate, lab, covers = float(_rate(conn)), _lab_rate(conn), _covers(conn, f, t, rows)
    by = {s: sum(1 for r in rows if r["referral_source"] == s) for s in ("self", "royan", "doctor")}
    return {"rows": rows, "rate_percent": rate, "lab_rate_percent": None if lab is None else float(lab), "date_from": f, "date_to": t, "covers": covers, "by_source": by, "totals": _totals(rows)}


@router.get("/dues")
def dues(date_from: Optional[str] = None, date_to: Optional[str] = None, user=Depends(verify_jwt)):
    """Referring doctor dues (old system: "Scancare Referring Doctor Dues"): one line per doctor with bank details, and
    under it every scan and test of every client they sent, so the sum can be checked."""
    from src.fin.db import q, tx
    f, t = _period(date_from, date_to)
    with tx() as conn:
        rows = [r for r in _rows(conn, f, t, source="doctor") if r["referrer_id"]]
        # settled before this period and never paid out: nobody's rebate is lost because the month turned
        earlier = [r for r in _rows(conn, dt.date(2026, 1, 1), f - dt.timedelta(days=1), source="doctor", unpaid_only=True)
                   if r["referrer_id"] and r["rebate"] > 0]
        refs = {r["id"]: r for r in q(conn, "SELECT * FROM scancare_referrers WHERE id = ANY(%s)",
                                       (list({r["referrer_id"] for r in rows + earlier}),))}
        rate, lab, covers = float(_rate(conn)), _lab_rate(conn), _covers(conn, f, t, rows)
    doctors = []
    for rid in {r["referrer_id"] for r in rows + earlier}:
        mine, old = [r for r in rows if r["referrer_id"] == rid], [r for r in earlier if r["referrer_id"] == rid]
        doctors.append({**refs.get(rid, {}), "referrer_id": rid, **_totals(mine), "lines": mine,
                        "earlier": round(sum(r["rebate"] for r in old), 2), "earlier_from": min((r["ordered_at"] for r in old), default=None)})
    doctors.sort(key=lambda d: (-d["rebate_to_pay"], -d["expected"], str(d.get("name") or "")))
    return {"doctors": doctors, "rate_percent": rate, "lab_rate_percent": None if lab is None else float(lab), "date_from": f, "date_to": t, "covers": covers,
            "totals": {**_totals(rows), "earlier": round(sum(d["earlier"] for d in doctors), 2)}}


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
        ref = q1(conn, "SELECT * FROM scancare_referrers WHERE id = %s FOR UPDATE", (referrer_id,))   # one payment at a time
        if not ref:
            raise HTTPException(status_code=404, detail="Referring doctor not found")
        rows = [r for r in _rows(conn, f, t, referrer_id, "doctor", unpaid_only=True) if r["rebate"] > 0]
        if not rows:
            raise HTTPException(status_code=422, detail="Nothing is due to this doctor for the period (only settled bills earn a rebate)")
        amount = round(sum(r["rebate"] for r in rows), 2)
        base = round(sum(float(r["paid"] or 0) for r in rows), 2)
        rate = round(amount / base * 100, 3) if base else float(_rate(conn))      # scans and tests can differ: what it came to
        ent = q1(conn, "SELECT id FROM fin_legal_entities WHERE code = 'SCN'")
        journal_number = None
        if ent:
            try:
                ctx = system_context(conn, entity_id=str(ent["id"]), actor=str(user.get("email") or user.get("sub") or "finance"))
                who = ref["name"] + (f" ({ref['facility']})" if ref.get("facility") else "")
                j = posting.create_manual(conn, ctx, journal_date=paid_on,
                                          description=f"Referral rebate to {who}: {len({r['patient_id'] for r in rows})} client(s), {f:%d %b %Y} - {t:%d %b %Y}"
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
                 (referrer_id, f, t, rate, base, amount, len({r['patient_id'] for r in rows}), paid_on, payload.paid_from, payload.reference,
                  journal_number, user.get("email") or user.get("sub")))
        for src, table in (("radiology_order", "royan_radiology_orders"), ("lab_order", "royan_lab_orders")):
            for r in rows:
                if r["src"] == src:         # an old-system lab job is kept as a scan
                    ex(conn, f"UPDATE {table} SET rebate_payment_id = %s, rebate_amount = %s WHERE id = %s", (pay["id"], r["rebate"], r["order_id"]))
    audit_event("scancare_rebate_paid", {"referrer": ref["name"], "amount": amount, "clients": len({r["patient_id"] for r in rows}), "journal": journal_number},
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
    lab_rate_percent: Optional[float] = Field(None, ge=0, le=100)     # blank = lab tests earn what scans earn


@router.get("/rebate-settings")
def get_rate(user=Depends(verify_jwt)):
    from src.fin.db import tx
    with tx() as conn:
        lab = _lab_rate(conn)
        return {"rate_percent": float(_rate(conn)), "lab_rate_percent": None if lab is None else float(lab)}


@router.put("/rebate-settings")
def set_rate(payload: RateIn, user=Depends(verify_jwt)):
    if not _roles(user) & RATE_SETTERS:
        raise HTTPException(status_code=403, detail="Scancare Marketing, finance or management sets the rebate rate")
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES ('scancare_rebate_percent', %s)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (str(payload.rate_percent),))
        if "lab_rate_percent" in payload.model_fields_set:
            ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES ('scancare_lab_rebate_percent', %s)
                        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
               ("" if payload.lab_rate_percent is None else str(payload.lab_rate_percent),))
    audit_event("scancare_rebate_rate_set", payload.model_dump(exclude_unset=True), actor_id=user.get("sub"),
                subject_type="setting", subject_id="scancare_rebate_percent")
    return {"ok": True, "rate_percent": payload.rate_percent}
