"""Customer and supplier ledgers ("every patient, every HMO, every supplier is a ledger" - finance meeting, Oct 2026).

Three sources, never mixed into one total:
  * books   - Roy Books since go-live: invoices, receipts, credit notes, refunds per customer (the audited figures);
  * hope    - each patient's Hope history: bills less receipts as Hope recorded them (not reconciled - Hope's receipts
              include deposits and HMO settlements, so a patient can look over-paid or owing);
  * payers  - HMOs and companies: Hope billing less the receipts Sage booked, aged (what Credit Control uses).
"""
from __future__ import annotations
from src.constants import client_name

import datetime as dt
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin import payers
from src.fin.db import ZERO, money, q, q1

AGE_LABELS = ["0-30", "31-60", "61-90", "91-180", "181-365", "Over 1 year"]


def _status(balance: Decimal) -> str:
    return "OWING" if balance > Decimal("0.5") else "IN_CREDIT" if balance < Decimal("-0.5") else "PAID"


def _is_royan(conn, entity_id: str) -> bool:
    """Hope and the pre-go-live Sage balances are Royan Hospital's history; another company's books (Scancare) never show them."""
    e = q1(conn, "SELECT code FROM fin_legal_entities WHERE id=%s", (entity_id,))
    return not e or e["code"] == "RHL"


def customers(conn, entity_id: str, *, source: str = "books", search: str = "", status: str = "", party_type: str = "",
              limit: int = 300) -> Dict[str, Any]:
    like = f"%{search}%"
    if source in ("hope", "patients", "payers") and not _is_royan(conn, entity_id):
        return {"source": source, "rows": [], "note": f"Patient and HMO history belongs to {client_name()}'s books."}
    if source in ("hope", "patients"):
        # One continuous ledger per patient: every bill raised less every payment taken, Hope history and Roy
        # Books together (no external_source filter), so a patient billed before OR after go-live shows here.
        rows = q(conn, """
            WITH b AS (SELECT patient_id, SUM(patient_balance) AS invoiced, COUNT(*) AS invoices, MAX(billed_at)::date AS last_bill
                       FROM royan_billing WHERE patient_id IS NOT NULL AND status <> 'void' GROUP BY 1),
                 p AS (SELECT patient_id, SUM(amount) AS received, MAX(received_at)::date AS last_receipt
                       FROM royan_payments WHERE patient_id IS NOT NULL AND amount <= 50000000 GROUP BY 1)
            SELECT pt.id AS patient_id, trim(coalesce(pt.first_name,'') || ' ' || coalesce(pt.last_name,'')) AS name, 'PATIENT' AS party_type,
                   pt.mrn, b.invoices, b.invoiced, COALESCE(p.received,0) AS received, 0 AS credited, 0 AS refunded,
                   b.invoiced - COALESCE(p.received,0) AS balance, GREATEST(b.last_bill, p.last_receipt) AS last_activity
            FROM b JOIN royan_patients pt ON pt.id=b.patient_id LEFT JOIN p ON p.patient_id=b.patient_id
            WHERE (%s = '' OR pt.first_name ILIKE %s OR pt.last_name ILIKE %s OR pt.mrn ILIKE %s
                   OR (pt.first_name || ' ' || pt.last_name) ILIKE %s)
              AND (%s = '' OR (%s = 'OWING' AND b.invoiced - COALESCE(p.received,0) > 0.5)
                   OR (%s = 'IN_CREDIT' AND b.invoiced - COALESCE(p.received,0) < -0.5)
                   OR (%s = 'PAID' AND abs(b.invoiced - COALESCE(p.received,0)) <= 0.5))
            ORDER BY lower(trim(coalesce(pt.first_name,'') || ' ' || coalesce(pt.last_name,''))), pt.id
            LIMIT %s""", (search, like, like, like, like, status, status, status, status, limit))
        for r in rows:
            r["status"] = _status(Decimal(str(r["balance"])))
            r["source"] = "Patient account"
        return {"source": "patients", "rows": rows, "note": "Each patient's full account — every bill raised less every "
                "payment taken, Hope history and Roy Books together. Hope's receipts include deposits and HMO settlements, "
                "so older balances are history to reconcile, not hard debts."}
    if source == "payers":
        s = q1(conn, "SELECT cutover_date FROM fin_settings WHERE legal_entity_id=%s", (entity_id,)) or {}
        on = (s.get("cutover_date") or dt.date.today()) - dt.timedelta(days=1)
        rows = []
        for r in payers.hmo_ageing(conn, entity_id, on):
            if search and search.lower() not in str(r["hmo"] or "").lower():
                continue
            if party_type and str(r["payer_type"] or "").upper() != party_type.upper():
                continue
            bal = money(r["billed"]) - money(r["received"])
            row = {"payer_id": r["payer_id"], "id": r["customer_id"], "name": r["hmo"], "party_type": r["payer_type"],
                   "invoiced": r["billed"], "received": r["received"], "credited": ZERO, "refunded": ZERO, "balance": bal,
                   "owed_aged": r["owed"], "unapplied": r["unapplied"], "buckets": r["buckets"], "oldest_open": r["oldest_open"],
                   "status": _status(bal), "source": "Hope billing less Sage receipts"}
            if not status or row["status"] == status.upper():
                rows.append(row)
        rows.sort(key=lambda r: str(r["name"] or "").lower())   # A-Z
        return {"source": "payers", "as_of": on, "rows": rows[:limit], "age_labels": AGE_LABELS,
                "note": f"HMOs and companies to {on:%d %b %Y}: what Hope billed them less what Sage recorded as received."}
    rows = q(conn, """
        WITH inv AS (SELECT customer_id, SUM(total) AS invoiced, MAX(invoice_date) AS last_invoice, COUNT(*) AS invoices
                     FROM fin_sales_invoices WHERE legal_entity_id=%s AND status NOT IN ('DRAFT','VOID') GROUP BY 1),
             rec AS (SELECT customer_id, SUM(amount + wht_amount) AS received, MAX(receipt_date) AS last_receipt
                     FROM fin_customer_receipts WHERE legal_entity_id=%s AND status <> 'VOID' GROUP BY 1),
             cn AS (SELECT customer_id, SUM(total) AS credited FROM fin_credit_notes
                    WHERE legal_entity_id=%s AND status NOT IN ('DRAFT','VOID') GROUP BY 1),
             ref AS (SELECT customer_id, SUM(amount) AS refunded FROM fin_customer_refunds
                     WHERE legal_entity_id=%s AND status <> 'VOID' GROUP BY 1)
        SELECT c.id, c.patient_id, c.name, c.party_type, c.customer_code, c.mrn, COALESCE(inv.invoices,0) AS invoices,
               COALESCE(inv.invoiced,0) AS invoiced, COALESCE(rec.received,0) AS received, COALESCE(cn.credited,0) AS credited,
               COALESCE(ref.refunded,0) AS refunded,
               COALESCE(inv.invoiced,0) + COALESCE(ref.refunded,0) - COALESCE(rec.received,0) - COALESCE(cn.credited,0) AS balance,
               GREATEST(inv.last_invoice, rec.last_receipt) AS last_activity
        FROM fin_v_customers c LEFT JOIN inv ON inv.customer_id=c.id LEFT JOIN rec ON rec.customer_id=c.id
        LEFT JOIN cn ON cn.customer_id=c.id LEFT JOIN ref ON ref.customer_id=c.id
        WHERE c.id IS NOT NULL AND (inv.customer_id IS NOT NULL OR rec.customer_id IS NOT NULL OR cn.customer_id IS NOT NULL)
          AND (%s = '' OR c.name ILIKE %s OR c.customer_code ILIKE %s OR c.mrn ILIKE %s)
          AND (%s = '' OR c.party_type = %s)
        ORDER BY lower(c.name) LIMIT %s""",
             (entity_id,) * 4 + (search, like, like, like, party_type, party_type, limit))
    for r in rows:
        r["status"] = _status(Decimal(str(r["balance"])))
        r["source"] = "Roy Books"
    if status:
        rows = [r for r in rows if r["status"] == status.upper()]
    owing = sum((Decimal(str(r["balance"])) for r in rows if r["status"] == "OWING"), ZERO)
    credit = sum((-Decimal(str(r["balance"])) for r in rows if r["status"] == "IN_CREDIT"), ZERO)
    return {"source": "books", "rows": rows, "owing": owing, "in_credit": credit}


def payer_aging(conn, entity_id: str, as_of: Optional[dt.date] = None) -> Dict[str, Any]:
    """HMO and company balances before go-live, FIFO-aged (Hope billing less Sage receipts)."""
    if not _is_royan(conn, entity_id):
        return {"as_of": as_of, "labels": AGE_LABELS, "rows": [], "totals": [], "total": ZERO, "source": f"{client_name()} only"}
    s = q1(conn, "SELECT cutover_date FROM fin_settings WHERE legal_entity_id=%s", (entity_id,)) or {}
    cut = s.get("cutover_date")
    on = as_of or ((cut - dt.timedelta(days=1)) if cut else dt.date.today())
    if cut and on >= cut:
        on = cut - dt.timedelta(days=1)
    rows = [r for r in payers.hmo_ageing(conn, entity_id, on) if r["owed"] > 0]
    totals = [sum((r["buckets"][i] for r in rows), ZERO) for i in range(len(AGE_LABELS))]
    return {"as_of": on, "labels": AGE_LABELS, "rows": rows, "totals": totals, "total": sum(totals, ZERO),
            "source": "Hope billing less Sage receipts (before go-live)"}


def payer_story(conn, entity_id: str, *, customer_id: Optional[int] = None, payer_id: Optional[int] = None) -> Dict[str, Any]:
    """The story behind one debtor's balance, month by month from the first bill to today: before go-live what Hope
    billed the HMO / company and what Sage recorded as received; from go-live what Roy Books invoiced, received and
    credited. A running balance and a plain-words explanation go with it (finance: 'show me the story behind that
    payer - what they were billed and what they paid over the period')."""
    cust = q1(conn, "SELECT id, name, party_type, customer_code FROM fin_v_customers WHERE id=%s", (customer_id,)) if customer_id else None
    if payer_id is None and customer_id and _is_royan(conn, entity_id):
        t = q1(conn, """SELECT tariff_id FROM fin_hope_payer_accounts WHERE customer_id=%s
                        UNION ALL SELECT tariff_id FROM fin_hope_payers WHERE customer_id=%s LIMIT 1""", (customer_id, customer_id))
        payer_id = t["tariff_id"] if t else None
    payer = q1(conn, "SELECT tariff_id, name, customer_id, payer_type FROM fin_hope_payers WHERE tariff_id=%s", (payer_id,)) if payer_id else None
    ids = [customer_id] if customer_id else []
    if payer:
        ids += [r["customer_id"] for r in q(conn, "SELECT customer_id FROM fin_hope_payer_accounts WHERE tariff_id=%s", (payer_id,))]
        if payer["customer_id"]:
            ids.append(payer["customer_id"])
        if not cust and payer["customer_id"]:
            cust = q1(conn, "SELECT id, name, party_type, customer_code FROM fin_v_customers WHERE id=%s", (payer["customer_id"],))
    ids = sorted({int(i) for i in ids if i is not None})
    cut = (q1(conn, "SELECT cutover_date FROM fin_settings WHERE legal_entity_id=%s", (entity_id,)) or {}).get("cutover_date")
    months: Dict[dt.date, Dict[str, Any]] = {}

    def add(rows, key):
        for r in rows:
            m = months.setdefault(r["m"], {"month": r["m"], "hope_billed": ZERO, "sage_received": ZERO, "books_billed": ZERO,
                                           "books_received": ZERO, "books_credited": ZERO})
            m[key] += money(r["v"])

    if payer and cut:
        add(q(conn, """SELECT date_trunc('month', charge_date)::date m, SUM(outstanding) v FROM fin_v_hope_charges
                       WHERE payer_tariff_id=%s AND charge_date < %s GROUP BY 1""", (payer_id, cut)), "hope_billed")
        if ids:
            add(q(conn, """SELECT date_trunc('month', receipt_date)::date m, SUM(amount) v FROM fin_sage_receipts
                           WHERE legal_entity_id=%s AND customer_id = ANY(%s) AND receipt_date < %s
                             AND receipt_date >= (SELECT MIN(charge_date) FROM fin_hope_charges) GROUP BY 1""",
                  (entity_id, ids, cut)), "sage_received")
    if ids:
        add(q(conn, """SELECT date_trunc('month', invoice_date)::date m, SUM(total) v FROM fin_sales_invoices
                       WHERE legal_entity_id=%s AND customer_id = ANY(%s) AND status NOT IN ('DRAFT','VOID') GROUP BY 1""",
              (entity_id, ids)), "books_billed")
        add(q(conn, """SELECT date_trunc('month', receipt_date)::date m, SUM(amount + wht_amount) v FROM fin_customer_receipts
                       WHERE legal_entity_id=%s AND customer_id = ANY(%s) AND status='POSTED' GROUP BY 1""",
              (entity_id, ids)), "books_received")
        add(q(conn, """SELECT date_trunc('month', note_date)::date m, SUM(total) v FROM fin_credit_notes
                       WHERE legal_entity_id=%s AND customer_id = ANY(%s) AND status='POSTED' GROUP BY 1""",
              (entity_id, ids)), "books_credited")
    rows, bal = [], ZERO
    for k in sorted(months):
        m = months[k]
        m["billed"] = m["hope_billed"] + m["books_billed"]
        m["collected"] = m["sage_received"] + m["books_received"] + m["books_credited"]
        bal += m["billed"] - m["collected"]
        m["balance"] = bal
        m["before_go_live"] = bool(cut and k < cut)
        rows.append(m)
    pre = [r for r in rows if r["before_go_live"]]
    post = [r for r in rows if not r["before_go_live"]]
    sm = lambda rs, f: sum((r[f] for r in rs), ZERO)
    t = {"hope_billed": sm(rows, "hope_billed"), "sage_received": sm(rows, "sage_received"), "books_billed": sm(rows, "books_billed"),
         "books_received": sm(rows, "books_received"), "books_credited": sm(rows, "books_credited"),
         "billed": sm(rows, "billed"), "collected": sm(rows, "collected"), "balance": bal}
    name = (cust or {}).get("name") or (payer or {}).get("name") or "This debtor"
    open_months = []
    if payer and cut:
        from src.fin import payers as _p
        hit = next((p for p in _p.hmo_open_months(conn, entity_id, cut - dt.timedelta(days=1)) if p["payer_id"] == payer_id), None)
        open_months = [{"month": m, "open": a} for m, a in (hit or {}).get("open_months", [])]
        unapplied = (hit or {}).get("unapplied", ZERO)
    else:
        unapplied = ZERO
    naira = lambda v: f"₦{v:,.0f}"
    story: List[str] = []
    if pre:
        b, r = sm(pre, "hope_billed"), sm(pre, "sage_received")
        pct = f" ({r / b * 100:.0f}% of it)" if b > 0 else ""
        story.append(f"From {pre[0]['month']:%B %Y} to {cut - dt.timedelta(days=1):%d %B %Y}, Hope billed {name} {naira(b)}; "
                     f"Sage recorded {naira(r)} received{pct}.")
        if open_months:
            story.append(f"Paying the oldest month first, {naira(sum((m['open'] for m in open_months), ZERO))} was still open at go-live, "
                         f"the oldest from {open_months[0]['month']:%B %Y}.")
        if unapplied > 0:
            story.append(f"{naira(unapplied)} more was received than Hope billed (capitation, advances or pre-Hope bills); it is not set against later months.")
        last_r = next((x for x in reversed(pre) if x["sage_received"] > 0), None)
        if last_r:
            story.append(f"The last money Sage recorded from them was {naira(last_r['sage_received'])} in {last_r['month']:%B %Y}. "
                         "Sage's receipts stop at 31 December 2024, so anything paid after that and before go-live is not here yet.")
    if post:
        story.append(f"Since go-live on {cut:%d %B %Y}, Roy Books invoiced {naira(sm(post, 'books_billed'))}, received "
                     f"{naira(sm(post, 'books_received'))}" + (f" and credited {naira(sm(post, 'books_credited'))}" if sm(post, 'books_credited') else "") + ".")
    elif cut:
        story.append(f"Nothing has been invoiced to or received from {name} in Roy Books since go-live on {cut:%d %B %Y}.")
    story.append(f"Balance today: {naira(bal)}." if bal >= 0 else f"They are in credit by {naira(-bal)} today.")
    return {"name": name, "customer_id": (cust or {}).get("id"), "payer_id": payer_id, "party_type": (cust or payer or {}).get("party_type") or (payer or {}).get("payer_type"),
            "cutover": cut, "months": rows, "totals": t, "open_at_go_live": open_months, "unapplied": unapplied, "story": story,
            "first": rows[0]["month"] if rows else None}


def payer_patients(conn, entity_id: str, payer_id: int, *, search: str = "", limit: int = 1000) -> Dict[str, Any]:
    """The patients billed under one HMO / corporate payer, each with the share billed to that payer, received and
    still outstanding — the breakdown behind a payer's balance (finance meeting: 'show the patients under the HMO,
    not just the total'). Clicking a patient opens their own full continuous ledger (patient_hope_ledger)."""
    if not _is_royan(conn, entity_id):
        return {"rows": [], "note": f"Patient and HMO history belongs to {client_name()}'s books."}
    like = f"%{search}%"
    rows = q(conn, """
        WITH h AS (SELECT patient_id, MAX(mrn) AS mrn, SUM(gross) AS billed, SUM(paid) AS received,
                          SUM(outstanding) AS balance, MAX(charge_date)::date AS last_charge, COUNT(*) AS lines
                   FROM fin_v_hope_charges WHERE payer_tariff_id = %s AND patient_id IS NOT NULL GROUP BY patient_id)
        SELECT h.patient_id, trim(coalesce(pt.first_name,'') || ' ' || coalesce(pt.last_name,'')) AS name, h.mrn,
               h.billed, h.received, h.balance, h.last_charge, h.lines
        FROM h JOIN royan_patients pt ON pt.id = h.patient_id
        WHERE (%s = '' OR pt.first_name ILIKE %s OR pt.last_name ILIKE %s OR pt.mrn ILIKE %s
               OR (pt.first_name || ' ' || pt.last_name) ILIKE %s)
        ORDER BY h.balance DESC NULLS LAST, h.billed DESC LIMIT %s""",
             (payer_id, search, like, like, like, like, limit))
    for r in rows:
        r["status"] = _status(money(r["balance"]))
    return {"rows": rows, "count": len(rows),
            "total_billed": sum((money(r["billed"]) for r in rows), ZERO),
            "total_received": sum((money(r["received"]) for r in rows), ZERO),
            "total_balance": sum((money(r["balance"]) for r in rows), ZERO)}


def hope_purchases(conn, *, date_from: dt.date, date_to: dt.date, supplier_id: Optional[str] = None, search: str = "",
                   limit: int = 500, entity_id: Optional[str] = None) -> Dict[str, Any]:
    """Hope's goods-received records: the purchase history by supplier before go-live (not in the books)."""
    if entity_id and not _is_royan(conn, entity_id):
        return {"rows": [], "count": 0, "value": ZERO}
    like = f"%{search}%"
    rows = q(conn, """SELECT hope_id, po_number, grn_number, supplier_name, supplier_id::text AS supplier_id, supplier_invoice,
                             order_date, received_date, status, store, total, vat, discount, net_amount,
                             (SELECT COUNT(*) FROM fin_hope_purchase_items i WHERE i.purchase_id=p.hope_id) AS items
                      FROM fin_hope_purchases p
                      WHERE COALESCE(received_date, order_date) BETWEEN %s AND %s
                        AND (%s::text IS NULL OR supplier_id::text = %s)
                        AND (%s = '' OR supplier_name ILIKE %s OR supplier_invoice ILIKE %s OR po_number ILIKE %s OR grn_number ILIKE %s)
                      ORDER BY COALESCE(received_date, order_date) DESC, hope_id DESC LIMIT %s""",
             (date_from, date_to, supplier_id, supplier_id, search, like, like, like, like, limit))
    tot = q1(conn, """SELECT COUNT(*) AS n, COALESCE(SUM(net_amount),0) AS value FROM fin_hope_purchases
                      WHERE COALESCE(received_date, order_date) BETWEEN %s AND %s AND (%s::text IS NULL OR supplier_id::text = %s)""",
             (date_from, date_to, supplier_id, supplier_id))
    return {"rows": rows, "count": tot["n"], "value": tot["value"]}


def hope_purchase(conn, hope_id: int) -> Dict[str, Any]:
    p = q1(conn, "SELECT * FROM fin_hope_purchases WHERE hope_id=%s", (hope_id,))
    if not p:
        from src.fin.errors import not_found
        raise not_found("Purchase", hope_id)
    p["lines"] = q(conn, "SELECT * FROM fin_hope_purchase_items WHERE purchase_id=%s ORDER BY hope_id", (hope_id,))
    return p
