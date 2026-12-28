"""Scancare's daily sales report (client, 17 Dec 2026): everything its front desk sold and received on a day, on one
sheet. Sales are the bills raised that day; money received is the receipts of that day, which can be for an older bill.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from typing import Any, Dict, List, Optional

from src.fin.db import q, q1, tx

METHODS = {"cash": "Cash", "pos": "POS", "card": "POS", "transfer": "Bank transfer", "cheque": "Cheque", "wallet": "Patient card", "other": "Other"}
_DAY = "({} AT TIME ZONE 'Africa/Lagos')::date"


def _sum(rows: List[Dict[str, Any]], by: str, amount: str, extra: Optional[str] = None) -> List[Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = defaultdict(lambda: {"count": 0, "amount": 0.0})
    for r in rows:
        at = out[r[by] or "Not recorded"]
        at["count"] += float(r[extra]) if extra else 1
        at["amount"] += float(r[amount] or 0)
    return sorted(({"name": k, "count": round(v["count"], 2), "amount": round(v["amount"], 2)} for k, v in out.items()), key=lambda x: -x["amount"])


def report(date_from: dt.date, date_to: dt.date) -> Dict[str, Any]:
    rng = (date_from, date_to)
    from src.services import companies
    img = companies.running("imaging")     # a company code (A-Z, 0-9, _ only: migration 376), safe in the SQL text
    with tx() as conn:
        sales = q(conn, f"""
            SELECT i.id, b.id AS bill_id, b.bill_number, b.billed_at, b.billed_by, b.status, p.mrn, p.first_name || ' ' || p.last_name AS patient,
                   i.description AS service, i.quantity, i.gross_amount AS amount, i.covered_amount AS covered,
                   CASE WHEN COALESCE(i.payer_type, 'private') = 'private' THEN 'Private' ELSE COALESCE(h.name, initcap(i.payer_type)) END AS payer,
                   CASE WHEN COALESCE(o.referral_source, l.referral_source) = 'doctor'
                             THEN COALESCE('Dr ' || f.name || COALESCE(' (' || NULLIF(f.facility, '') || ')', ''), 'Outside doctor')
                        WHEN COALESCE(o.referral_source, l.referral_source) = 'royan' OR b.encounter_id IS NOT NULL THEN 'Royan Hospital'
                        ELSE 'Walked in' END AS referred_by,
                   CASE WHEN i.source = 'lab_order' THEN 'Lab tests' WHEN i.source = 'radiology_order' OR i.category = 'imaging' THEN 'Scans' ELSE 'Other' END AS kind
            FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id LEFT JOIN royan_patients p ON p.id = b.patient_id
            LEFT JOIN royan_hmos h ON h.id = b.hmo_id
            LEFT JOIN royan_radiology_orders o ON i.source = 'radiology_order' AND o.id::text = i.source_id
            LEFT JOIN royan_lab_orders l ON i.source = 'lab_order' AND l.id::text = i.source_id
            LEFT JOIN scancare_referrers f ON f.id = COALESCE(o.referrer_id, l.referrer_id)
            WHERE b.entity = '{img}' AND b.status <> 'void' AND b.external_source IS NULL AND {_DAY.format('b.billed_at')} BETWEEN %s AND %s
            ORDER BY b.billed_at, b.id, i.id""", rng)
        bills = q1(conn, f"""
            SELECT COUNT(*) AS bills, COUNT(DISTINCT b.patient_id) AS clients, COALESCE(SUM(b.subtotal), 0) AS sold, COALESCE(SUM(b.discount), 0) AS discount,
                   COALESCE(SUM(b.hmo_covered), 0) AS hmo, COALESCE(SUM(b.patient_balance), 0) AS patients,
                   COALESCE(SUM(GREATEST(b.patient_balance - COALESCE(x.paid, 0), 0)) FILTER (WHERE b.status NOT IN ('waived', 'written_off')), 0) AS owing
            FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                 WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') x ON TRUE
            WHERE b.entity = '{img}' AND b.status <> 'void' AND b.external_source IS NULL AND {_DAY.format('b.billed_at')} BETWEEN %s AND %s""", rng)
        money = q(conn, f"""
            SELECT y.id, y.receipt_number, y.received_at, y.received_by, y.amount, y.payment_method, y.reference, b.bill_number, p.mrn,
                   p.first_name || ' ' || p.last_name AS patient, {_DAY.format('b.billed_at')} < %s AS older_bill
            FROM royan_payments y JOIN royan_billing b ON b.id = y.billing_id LEFT JOIN royan_patients p ON p.id = y.patient_id
            WHERE b.entity = '{img}' AND COALESCE(y.status, 'posted') <> 'void' AND y.external_source IS NULL
              AND y.payment_method NOT IN ('waiver', 'hmo') AND {_DAY.format('y.received_at')} BETWEEN %s AND %s
            ORDER BY y.received_at, y.id""", (date_from, *rng))
        work = q1(conn, f"""
            SELECT COUNT(*) FILTER (WHERE {_DAY.format('COALESCE(ordered_at, created_at)')} BETWEEN %s AND %s AND status <> 'cancelled') AS booked,
                   COUNT(*) FILTER (WHERE {_DAY.format('reported_at')} BETWEEN %s AND %s) AS reported
            FROM royan_radiology_orders WHERE external_source IS NULL""", rng * 2)
        voided = q1(conn, f"""SELECT COUNT(*) AS n, COALESCE(SUM(subtotal), 0) AS amount FROM royan_billing
                              WHERE entity = '{img}' AND status = 'void' AND COALESCE(void_reason, '') NOT ILIKE ALL (ARRAY['Revised:%%', 'Joined into%%'])
                                AND external_source IS NULL AND {_DAY.format('voided_at')} BETWEEN %s AND %s""", rng)
    from src.routers.billing_hospital import _people
    people = _people(list({r["billed_by"] for r in sales} | {r["received_by"] for r in money}))
    who = lambda i: (people.get(str(i)) or {}).get("name") or "Roy"
    for r in sales:
        r["staff"] = who(r.pop("billed_by"))
        r["amount"], r["covered"], r["quantity"] = float(r["amount"] or 0), float(r["covered"] or 0), float(r["quantity"] or 0)
    for r in money:
        r["staff"], r["method"], r["amount"] = who(r.pop("received_by")), METHODS.get(r["payment_method"], "Other"), float(r["amount"])
    return {"date_from": date_from, "date_to": date_to, "sales": sales, "receipts": money,
            "totals": {**{k: float(v) if k not in ("bills", "clients") else v for k, v in bills.items()}, "received": round(sum(r["amount"] for r in money), 2),
                       "received_older": round(sum(r["amount"] for r in money if r["older_bill"]), 2), "voided": voided["n"], "voided_amount": float(voided["amount"])},
            "work": work, "by_method": _sum(money, "method", "amount"), "by_kind": _sum(sales, "kind", "amount", "quantity"),
            "by_service": _sum(sales, "service", "amount", "quantity"), "by_payer": _sum(sales, "payer", "amount"),
            "by_referrer": _sum(sales, "referred_by", "amount"), "by_staff": _sum(money, "staff", "amount")}
