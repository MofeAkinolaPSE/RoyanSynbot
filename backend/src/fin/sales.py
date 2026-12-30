"""Sales & Accounts Receivable (patients, HMOs, corporates).

Invoice posting (one transaction):
    DR AR control                 total                (debtor dimension; HMOs -> AR_HMO)
    CR service-line revenue       gross line value     (consultation, lab, radiology ...; department dimension)
    DR Sales discount             line / invoice discounts  (own head)
    CR Other charge income        non-medical charges
    CR Output tax                 only if configured (tax rules are a research gate)
    DR COGS / CR Inventory        FIFO / batch cost of stock items sold
A hospital bill becomes up to two invoices: the patient's share (BILLING) and
the HMO's share (BILLING_HMO), see fin.integrations.
Receipts:
    DR Bank/Cash  amount  +  DR WHT suffered  wht  /  CR AR control  amount+wht
Credit notes: the mirror, optionally bringing stock back at its original cost.
Refunds pay an unapplied credit back out (DR AR / CR Bank).
Debtor balances are never stored: open items = invoice total - allocations.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin import numbering
from src.fin import audit, inventory, posting, rules
from src.fin.db import ZERO, ex, jsonb, money, q, q1, qty
from src.fin.errors import FinError, invalid, not_found
from src.fin.numbering import next_number

LINE_TYPES = ("ITEM", "SERVICE", "CHARGE", "DISCOUNT")
METHODS = ("CASH", "TRANSFER", "CHEQUE", "POS", "OTHER")


# ---------------------------------------------------------------------------
# Customers & exposure
# ---------------------------------------------------------------------------

def customer(conn, customer_id: Any) -> Dict[str, Any]:
    c = q1(conn, """SELECT id, name, customer_code, mrn, party_type, patient_id, hmo_id, credit_limit, payment_terms_days,
                           contact_details, status FROM fin_v_customers WHERE id=%s""", (int(customer_id),))
    if not c:
        raise not_found("Patient / payer account", customer_id)
    return c


# Default payment terms by party: patients settle at the till, HMOs on their
# contract (60 days is the common Nigerian HMO term; Finance edits per HMO).
DEFAULT_TERMS = {"PATIENT": 0, "HMO": 60, "CORPORATE": 30, "OTHER": 0}


def ensure_patient_customer(conn, patient_id: Any, actor: str = "system") -> int:
    """The AR account of a patient, created the first time they owe anything."""
    pid = int(patient_id)
    row = q1(conn, "SELECT id FROM fin_customers WHERE patient_id=%s", (pid,))
    if row:
        return int(row["id"])
    p = q1(conn, "SELECT id, first_name, last_name, mrn FROM royan_patients WHERE id=%s", (pid,))
    if not p:
        raise not_found("Patient", pid)
    name = " ".join(x for x in (p["first_name"], p["last_name"]) if x) or p["mrn"] or f"Patient {pid}"
    row = q1(conn, """INSERT INTO fin_customers (party_type, patient_id, name, payment_terms_days, created_by)
                      VALUES ('PATIENT', %s, %s, %s, %s)
                      ON CONFLICT (patient_id) DO UPDATE SET name = fin_customers.name RETURNING id""",
             (pid, name, DEFAULT_TERMS["PATIENT"], actor))
    return int(row["id"])


def ensure_hmo_customer(conn, hmo_id: Any, actor: str = "system") -> int:
    """The AR account of an HMO / insurer, created the first time it is billed."""
    hid = int(hmo_id)
    row = q1(conn, "SELECT id FROM fin_customers WHERE hmo_id=%s", (hid,))
    if row:
        return int(row["id"])
    h = q1(conn, "SELECT id, name FROM royan_hmos WHERE id=%s", (hid,))
    if not h:
        raise not_found("HMO", hid)
    row = q1(conn, """INSERT INTO fin_customers (party_type, hmo_id, name, payment_terms_days, created_by)
                      VALUES ('HMO', %s, %s, %s, %s)
                      ON CONFLICT (hmo_id) DO UPDATE SET name = fin_customers.name RETURNING id""",
             (hid, h["name"], DEFAULT_TERMS["HMO"], actor))
    return int(row["id"])


def customer_exposure(conn, entity_id: str, customer_id: int) -> Decimal:
    """What the customer owes right now: open invoices minus unapplied credits."""
    inv = q1(conn, """SELECT COALESCE(SUM(total - amount_settled),0) v FROM fin_sales_invoices
                      WHERE legal_entity_id=%s AND customer_id=%s AND status IN ('POSTED','PARTIALLY_PAID')""",
             (entity_id, customer_id))["v"]
    rc = q1(conn, """SELECT COALESCE(SUM(amount + wht_amount - amount_allocated),0) v FROM fin_customer_receipts
                     WHERE legal_entity_id=%s AND customer_id=%s AND status='POSTED'""", (entity_id, customer_id))["v"]
    cn = q1(conn, """SELECT COALESCE(SUM(total - amount_settled),0) v FROM fin_credit_notes
                     WHERE legal_entity_id=%s AND customer_id=%s AND status='POSTED'""", (entity_id, customer_id))["v"]
    return money(inv) - money(rc) - money(cn)


def credit_check(conn, entity_id: str, customer_id: int, amount: Decimal) -> Dict[str, Any]:
    c = customer(conn, customer_id)
    limit = money(c["credit_limit"]) if c["credit_limit"] is not None else ZERO
    exposure = customer_exposure(conn, entity_id, customer_id)
    projected = exposure + amount
    return {"customer": c["name"], "credit_limit": str(limit), "current_exposure": str(exposure),
            "this_invoice": str(amount), "projected_exposure": str(projected),
            "exceeds": bool(limit > 0 and projected > limit),
            "excess": str(max(projected - limit, ZERO)) if limit > 0 else "0.00"}


# ---------------------------------------------------------------------------
# Invoices
# ---------------------------------------------------------------------------

def _line_account(conn, entity_id: str, l: Dict[str, Any]) -> Optional[str]:
    if l.get("account_id"):
        a = q1(conn, "SELECT id FROM fin_accounts WHERE id=%s AND legal_entity_id=%s", (l["account_id"], entity_id))
        if not a:
            raise not_found("Account", l["account_id"])
        return str(a["id"])
    t = l["line_type"]
    if t == "ITEM":
        return rules.product_accounts(conn, entity_id, l["sku"])["revenue_account_id"]
    if t == "SERVICE":
        return str(rules.revenue_account(conn, entity_id, l.get("category"))["id"])
    if t == "CHARGE":
        key = "DELIVERY_INCOME" if "deliver" in (l.get("description") or "").lower() or l.get("charge_kind") == "DELIVERY" \
            else "OTHER_CHARGE_INCOME"
        acct = rules.optional(conn, entity_id, key) or rules.account(conn, entity_id, "DELIVERY_INCOME")
        return str(acct["id"])
    return str(rules.account(conn, entity_id, "SALES_DISCOUNT")["id"])


def _price_lines(conn, entity_id: str, raw: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out = []
    for i, l in enumerate(raw, start=1):
        t = str(l.get("line_type") or ("ITEM" if l.get("sku") else "SERVICE")).upper()
        if t not in LINE_TYPES:
            raise invalid(f"Line {i}: unknown line type {t}")
        quantity = qty(l.get("quantity") if l.get("quantity") not in (None, "") else 1)
        price = money(l.get("unit_price"))
        disc = money(l.get("discount_amount"))
        if t in ("ITEM", "SERVICE") and quantity <= 0:
            raise invalid(f"Line {i}: quantity must be positive")
        if price < 0 or disc < 0:
            raise invalid(f"Line {i}: prices and discounts are entered as positive amounts")
        if t == "ITEM":
            if not l.get("sku"):
                raise invalid(f"Line {i}: a stock line needs a product")
            p = rules.product(conn, entity_id, str(l["sku"]).strip())
            l = {**l, "sku": p["sku"], "description": l.get("description") or p["name"]}
        gross = money(quantity * price)
        if disc > gross and t != "DISCOUNT":
            raise invalid(f"Line {i}: discount is larger than the line value")
        net = gross - disc
        if t == "DISCOUNT":
            net = -(gross if gross > 0 else disc)
            gross, disc = ZERO, -net
        row = {**l, "line_no": i, "line_type": t, "quantity": quantity, "unit_price": price, "gross": gross,
               "discount_amount": disc, "line_total": net}
        if l.get("category") and not l.get("department_id"):
            row["department_id"] = rules.department_id(conn, entity_id, l.get("category"))
        row["account_id"] = _line_account(conn, entity_id, row)
        out.append(row)
    return out


def create_invoice(conn, ctx, data: Dict[str, Any], *, source_type: str = "MANUAL", source_id: Optional[str] = None,
                   number: Optional[str] = None) -> Dict[str, Any]:
    ctx.require("sales.invoice.create")
    c = customer(conn, data["customer_id"])
    lines = _price_lines(conn, ctx.entity_id, data.get("lines") or [])
    if not lines:
        raise invalid("An invoice needs at least one line")
    inv_date = data["invoice_date"]
    terms = int(data["terms_days"]) if data.get("terms_days") not in (None, "") else int(c["payment_terms_days"] or 0)
    due = data.get("due_date") or inv_date + dt.timedelta(days=terms)
    subtotal = sum((l["gross"] for l in lines if l["line_type"] in ("ITEM", "SERVICE")), ZERO)
    discount = sum((l["discount_amount"] for l in lines), ZERO)
    charges = sum((l["line_total"] for l in lines if l["line_type"] == "CHARGE"), ZERO)
    tax = money(data.get("tax_total"))
    total = subtotal - discount + charges + tax
    if total <= 0:
        raise invalid("Invoice total must be positive")
    if tax > 0:
        rules.account(conn, ctx.entity_id, "OUTPUT_TAX")  # refuse until tax treatment is configured
    number = number or next_number(conn, ctx.entity_id, "SALES_INVOICE")
    inv = q1(conn, """
        INSERT INTO fin_sales_invoices (legal_entity_id, invoice_number, customer_id, invoice_date, due_date, terms_days,
            subtotal, discount_total, charge_total, tax_total, total, source_type, source_id, reference, notes, created_by)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *
    """, (ctx.entity_id, number, c["id"], inv_date, due, terms, subtotal, discount, charges, tax, total,
          source_type, source_id, data.get("reference"), data.get("notes"), ctx.actor_id))
    for l in lines:
        batch_id = l.get("batch_id") or (inventory.ensure_batch(conn, ctx.entity_id, l["sku"], l.get("batch_number"))
                                         if l["line_type"] == "ITEM" and l.get("batch_number") else None)
        ex(conn, """INSERT INTO fin_sales_invoice_lines (invoice_id, line_no, line_type, sku, batch_id, description,
                    quantity, unit_price, discount_amount, line_total, account_id, category, department_id)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
           (inv["id"], l["line_no"], l["line_type"], l.get("sku"), batch_id, l.get("description"), l["quantity"],
            l["unit_price"], l["discount_amount"], l["line_total"], l["account_id"], l.get("category"),
            l.get("department_id")))
    audit.record(conn, ctx, "INVOICE_CREATED", "sales_invoice", inv["id"], ref=number,
                 after={"customer": c["name"], "total": total})
    return get_invoice(conn, ctx.entity_id, inv["id"])


def get_invoice(conn, entity_id: str, invoice_id: str) -> Dict[str, Any]:
    inv = q1(conn, """SELECT i.*, c.name AS customer_name, c.customer_code, c.party_type, c.patient_id, c.hmo_id, c.mrn,
                             (i.total - i.amount_settled) AS balance_due, j.journal_number
                      FROM fin_sales_invoices i LEFT JOIN fin_v_customers c ON c.id=i.customer_id
                      LEFT JOIN fin_journals j ON j.id=i.journal_id
                      WHERE i.id=%s AND i.legal_entity_id=%s""", (invoice_id, entity_id))
    if not inv:
        raise not_found("Invoice", invoice_id)
    inv["lines"] = q(conn, """SELECT l.*, a.code AS account_code, a.name AS account_name, b.batch_number
                              FROM fin_sales_invoice_lines l LEFT JOIN fin_accounts a ON a.id=l.account_id
                              LEFT JOIN fin_batches b ON b.id=l.batch_id
                              WHERE l.invoice_id=%s ORDER BY l.line_no""", (invoice_id,))
    inv["allocations"] = q(conn, """
        SELECT a.*, COALESCE(r.receipt_number, n.credit_note_number) AS source_number
        FROM fin_ar_allocations a
        LEFT JOIN fin_customer_receipts r ON a.source_type='RECEIPT' AND r.id=a.source_id
        LEFT JOIN fin_credit_notes n ON a.source_type='CREDIT_NOTE' AND n.id=a.source_id
        WHERE a.invoice_id=%s ORDER BY a.allocation_date, a.created_at""", (invoice_id,))
    inv["credit_notes"] = q(conn, """SELECT id, credit_note_number, note_date, reason, total, status FROM fin_credit_notes
                                     WHERE invoice_id=%s ORDER BY note_date, created_at""", (invoice_id,))
    if inv["source_type"] in ("BILLING", "BILLING_HMO") and inv.get("source_id"):
        # The operational bill behind this invoice (lineage back to the cashier's record).
        inv["hospital_bill"] = q1(conn, """SELECT b.id, b.bill_number, b.encounter_id, b.patient_id, b.billed_at, b.status,
                                                  b.subtotal, b.discount, b.hmo_covered, b.patient_balance, b.discount_status
                                           FROM royan_billing b WHERE b.id::text=%s""", (inv["source_id"],))
    return inv


def post_invoice(conn, ctx, invoice_id: str, *, override_credit: bool = False,
                 override_reason: Optional[str] = None) -> Dict[str, Any]:
    ctx.require("sales.invoice.post")
    inv = q1(conn, "SELECT * FROM fin_sales_invoices WHERE id=%s AND legal_entity_id=%s FOR UPDATE",
             (invoice_id, ctx.entity_id))
    if not inv:
        raise not_found("Invoice", invoice_id)
    if inv["status"] != "DRAFT":
        if inv["journal_id"]:
            return get_invoice(conn, ctx.entity_id, invoice_id)  # already posted: idempotent
        raise FinError("INVALID_STATE_TRANSITION", f"A {inv['status'].lower()} invoice cannot be posted")
    total = money(inv["total"])

    # Credit control is a backend rule, not a UI hint (CM V2 §9).
    settings = q1(conn, "SELECT credit_limit_mode FROM fin_settings WHERE legal_entity_id=%s", (ctx.entity_id,))
    mode = (settings or {}).get("credit_limit_mode", "WARN")
    check = credit_check(conn, ctx.entity_id, inv["customer_id"], total)
    if mode != "OFF" and check["exceeds"]:
        if not override_credit:
            raise FinError("CREDIT_LIMIT_EXCEEDED",
                           f"{check['customer']}'s credit limit (₦{Decimal(check['credit_limit']):,.2f}) would be exceeded "
                           f"by ₦{Decimal(check['excess']):,.2f}", check)
        if mode == "BLOCK":
            ctx.require("sales.credit.override")
        if not (override_reason or "").strip():
            raise invalid("Give a reason for going over the credit limit")
        ex(conn, """INSERT INTO fin_validation_events (legal_entity_id, entity_type, entity_id, entity_ref, check_code,
                    severity, message, details, status, created_by) VALUES (%s,'sales_invoice',%s,%s,'CREDIT_LIMIT_EXCEEDED',
                    'WARNING',%s,%s,'ACCEPTED',%s)""",
           (ctx.entity_id, invoice_id, inv["invoice_number"], f"Credit limit exceeded by ₦{Decimal(check['excess']):,.2f}: {override_reason}",
            jsonb(check), ctx.actor_id))

    ar = rules.ar_account(conn, ctx.entity_id, inv["customer_id"])
    cust = inv["customer_id"]
    jl: List[Dict[str, Any]] = [{"account_id": ar["id"], "debit": total, "customer_id": cust,
                                 "description": f"Invoice {inv['invoice_number']}"}]
    txns: List[str] = []
    lines = q(conn, "SELECT * FROM fin_sales_invoice_lines WHERE invoice_id=%s ORDER BY line_no", (invoice_id,))
    disc_acct = None
    for l in lines:
        gross = money(Decimal(str(l["quantity"])) * Decimal(str(l["unit_price"])))
        disc = money(l["discount_amount"])
        dept = str(l["department_id"]) if l.get("department_id") else None
        if l["line_type"] in ("ITEM", "SERVICE"):
            jl.append({"account_id": l["account_id"], "credit": gross, "customer_id": cust, "product_sku": l["sku"],
                       "department_id": dept, "description": l["description"]})
            if disc > 0:
                disc_acct = disc_acct or rules.account(conn, ctx.entity_id, "SALES_DISCOUNT")
                jl.append({"account_id": disc_acct["id"], "debit": disc, "customer_id": cust, "product_sku": l["sku"],
                           "department_id": dept, "description": f"Discount on {l['description']}"})
        elif l["line_type"] == "CHARGE":
            jl.append({"account_id": l["account_id"], "credit": money(l["line_total"]), "customer_id": cust,
                       "description": l["description"]})
        else:  # DISCOUNT
            jl.append({"account_id": l["account_id"], "debit": -money(l["line_total"]), "customer_id": cust,
                       "description": l["description"] or "Discount"})
        if l["line_type"] == "ITEM":
            prod = rules.product(conn, ctx.entity_id, l["sku"])
            if prod["product_type"] == "INVENTORY":
                inventory.require_sellable(conn, ctx.entity_id, str(l["batch_id"]) if l["batch_id"] else None)
                t = inventory.issue(conn, ctx, sku=l["sku"], quantity=l["quantity"], txn_type="SALE",
                                    txn_date=inv["invoice_date"], batch_id=str(l["batch_id"]) if l["batch_id"] else None,
                                    source_type="SALES_INVOICE",
                                    source_id=invoice_id, reference=inv["invoice_number"], customer_id=cust)
                cost = t["cost"]
                txns.append(str(t["id"]))
                ex(conn, "UPDATE fin_sales_invoice_lines SET cost_amount=%s, inventory_txn_id=%s WHERE id=%s",
                   (cost, t["id"], l["id"]))
                if cost > 0:
                    acc = rules.product_accounts(conn, ctx.entity_id, l["sku"])
                    jl += [{"account_id": acc["cogs_account_id"], "debit": cost, "product_sku": l["sku"],
                            "description": f"Cost of {l['description']}"},
                           {"account_id": acc["inventory_account_id"], "credit": cost, "product_sku": l["sku"]}]
    if money(inv["tax_total"]) > 0:
        jl.append({"account_id": rules.account(conn, ctx.entity_id, "OUTPUT_TAX")["id"], "credit": money(inv["tax_total"]),
                   "customer_id": cust, "description": "Tax on sales"})
    j = posting.post_system(conn, ctx, event_type="SALES_INVOICE_POSTED", journal_date=inv["invoice_date"], lines=jl,
                            description=f"Sales invoice {inv['invoice_number']}", source_type="SALES_INVOICE",
                            source_id=invoice_id, source_ref=inv["invoice_number"])
    inventory.link_journal(conn, txns, j["id"])
    ex(conn, """UPDATE fin_sales_invoices SET status='POSTED', journal_id=%s, posted_by=%s, posted_at=now(),
                credit_check=%s, credit_override_by=%s, credit_override_reason=%s WHERE id=%s""",
       (j["id"], ctx.actor_id, jsonb(check), ctx.actor_id if check["exceeds"] else None,
        override_reason if check["exceeds"] else None, invoice_id))
    audit.record(conn, ctx, "INVOICE_POSTED", "sales_invoice", invoice_id, ref=inv["invoice_number"],
                 metadata={"journal": j["journal_number"], "total": str(total), "credit_override": check["exceeds"]})
    return get_invoice(conn, ctx.entity_id, invoice_id)


def void_invoice(conn, ctx, invoice_id: str, reason: str, on: Optional[dt.date] = None) -> Dict[str, Any]:
    ctx.require("sales.invoice.void")
    inv = q1(conn, "SELECT * FROM fin_sales_invoices WHERE id=%s AND legal_entity_id=%s FOR UPDATE",
             (invoice_id, ctx.entity_id))
    if not inv:
        raise not_found("Invoice", invoice_id)
    if not (reason or "").strip():
        raise invalid("A reason is required to void an invoice")
    if inv["status"] == "DRAFT":
        ex(conn, "UPDATE fin_sales_invoices SET status='VOID', voided_by=%s, voided_at=now(), void_reason=%s WHERE id=%s",
           (ctx.actor_id, reason, invoice_id))
        audit.record(conn, ctx, "INVOICE_VOIDED", "sales_invoice", invoice_id, ref=inv["invoice_number"], reason=reason)
        return get_invoice(conn, ctx.entity_id, invoice_id)
    if inv["status"] == "VOID":
        raise FinError("INVALID_STATE_TRANSITION", "Invoice is already void")
    if inv["is_opening"]:
        raise FinError("INVALID_STATE_TRANSITION", "Opening-balance items are corrected with a credit note")
    if money(inv["amount_settled"]) > 0:
        raise FinError("INVALID_STATE_TRANSITION",
                       "Payments are applied to this invoice; unapply them or issue a credit note instead")
    rev = posting.reverse(conn, ctx, str(inv["journal_id"]), reversal_date=on or inv["invoice_date"],
                          reason=f"Void invoice {inv['invoice_number']}: {reason}", allow_system=True)
    for l in q(conn, "SELECT * FROM fin_sales_invoice_lines WHERE invoice_id=%s AND inventory_txn_id IS NOT NULL", (invoice_id,)):
        t = inventory.restore(conn, ctx, original_txn_id=str(l["inventory_txn_id"]), quantity=l["quantity"],
                              txn_type="RETURN_IN", txn_date=on or inv["invoice_date"], source_type="SALES_INVOICE_VOID",
                              source_id=invoice_id, reference=inv["invoice_number"], customer_id=inv["customer_id"],
                              reason="Invoice voided")
        inventory.link_journal(conn, [str(t["id"])], rev["id"])
    ex(conn, """UPDATE fin_sales_invoices SET status='VOID', void_journal_id=%s, voided_by=%s, voided_at=now(),
                void_reason=%s WHERE id=%s""", (rev["id"], ctx.actor_id, reason, invoice_id))
    released = numbering.release_if_last(conn, ctx, "SALES_INVOICE", inv["invoice_number"], "fin_sales_invoices",
                                         "invoice_number", invoice_id)
    audit.record(conn, ctx, "INVOICE_VOIDED", "sales_invoice", invoice_id, ref=inv["invoice_number"], reason=reason,
                 metadata={"reversal": rev["journal_number"], "number_released": bool(released)})
    return get_invoice(conn, ctx.entity_id, invoice_id)


def list_invoices(conn, entity_id: str, *, customer_id: Any = None, status: Optional[str] = None,
                  search: Optional[str] = None, date_from=None, date_to=None, open_only: bool = False,
                  limit: int = 100, offset: int = 0) -> Dict[str, Any]:
    where, params = ["i.legal_entity_id=%s"], [entity_id]
    if customer_id:
        where.append("i.customer_id=%s")
        params.append(int(customer_id))
    if status:
        where.append("i.status = ANY(%s)")
        params.append(status.split(","))
    if open_only:
        where.append("i.status IN ('POSTED','PARTIALLY_PAID')")
    if date_from:
        where.append("i.invoice_date >= %s")
        params.append(date_from)
    if date_to:
        where.append("i.invoice_date <= %s")
        params.append(date_to)
    if search:
        where.append("(i.invoice_number ILIKE %s OR c.name ILIKE %s OR i.reference ILIKE %s)")
        params += [f"%{search}%"] * 3
    w = " AND ".join(where)
    total = q1(conn, f"SELECT COUNT(*) n FROM fin_sales_invoices i LEFT JOIN fin_v_customers c ON c.id=i.customer_id WHERE {w}", params)["n"]
    rows = q(conn, f"""SELECT i.id, i.invoice_number, i.invoice_date, i.due_date, i.customer_id, c.name AS customer_name,
                              i.total, i.amount_settled, CASE WHEN i.status='VOID' THEN 0 ELSE i.total - i.amount_settled END AS balance_due, i.status,
                              i.source_type, i.is_opening, i.reference
                       FROM fin_sales_invoices i LEFT JOIN fin_v_customers c ON c.id=i.customer_id
                       WHERE {w} ORDER BY i.invoice_date DESC, i.invoice_number DESC LIMIT %s OFFSET %s""",
             params + [limit, offset])
    return {"items": rows, "total": total}


# ---------------------------------------------------------------------------
# Allocations
# ---------------------------------------------------------------------------

def _refresh_invoice_status(conn, invoice_id: str) -> None:
    ex(conn, """UPDATE fin_sales_invoices SET status = CASE
                    WHEN amount_settled >= total THEN 'PAID'
                    WHEN amount_settled > 0 THEN 'PARTIALLY_PAID' ELSE 'POSTED' END
                WHERE id=%s AND status IN ('POSTED','PARTIALLY_PAID','PAID')""", (invoice_id,))
    from src.fin import hospital   # Royan: an HMO invoice's settlement drives the claim for that bill
    hospital.sync_hmo_claim(conn, invoice_id)


def _apply(conn, ctx, *, source_type: str, source_id: str, customer_id: int, allocations: List[Dict[str, Any]],
           available: Decimal, on: dt.date) -> Decimal:
    used = ZERO
    for a in allocations or []:
        amt = money(a.get("amount"))
        if amt <= 0:
            continue
        inv = q1(conn, """SELECT * FROM fin_sales_invoices WHERE id=%s AND legal_entity_id=%s FOR UPDATE""",
                 (a["invoice_id"], ctx.entity_id))
        if not inv:
            raise not_found("Invoice", a["invoice_id"])
        if inv["customer_id"] != customer_id:
            raise invalid(f"Invoice {inv['invoice_number']} belongs to another customer")
        if inv["status"] not in ("POSTED", "PARTIALLY_PAID"):
            raise FinError("INVALID_STATE_TRANSITION", f"Invoice {inv['invoice_number']} is {inv['status'].lower()}")
        open_amt = money(inv["total"]) - money(inv["amount_settled"])
        if amt > open_amt:
            raise FinError("OVER_ALLOCATION", f"Only ₦{open_amt:,.2f} is outstanding on {inv['invoice_number']}",
                           {"invoice": inv["invoice_number"], "outstanding": str(open_amt)})
        if used + amt > available:
            raise FinError("OVER_ALLOCATION", f"Allocations exceed the ₦{available:,.2f} available",
                           {"available": str(available)})
        ex(conn, """INSERT INTO fin_ar_allocations (legal_entity_id, source_type, source_id, invoice_id, amount,
                    allocation_date, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s)""",
           (ctx.entity_id, source_type, source_id, inv["id"], amt, on, ctx.actor_id))
        ex(conn, "UPDATE fin_sales_invoices SET amount_settled = amount_settled + %s WHERE id=%s", (amt, inv["id"]))
        _refresh_invoice_status(conn, str(inv["id"]))
        used += amt
    return used


def _unapply(conn, source_type: str, source_id: str) -> None:
    for a in q(conn, """SELECT * FROM fin_ar_allocations WHERE source_type=%s AND source_id=%s AND NOT reversed""",
               (source_type, source_id)):
        ex(conn, "UPDATE fin_ar_allocations SET reversed=TRUE WHERE id=%s", (a["id"],))
        ex(conn, "UPDATE fin_sales_invoices SET amount_settled = amount_settled - %s WHERE id=%s", (a["amount"], a["invoice_id"]))
        _refresh_invoice_status(conn, str(a["invoice_id"]))


def release_receipts(conn, ctx, invoice_id: str, amount: Any = None) -> Decimal:
    """Take receipts (all, or `amount` of them, newest first) off an invoice. The money stays the customer's credit."""
    left = None if amount is None else money(amount)
    out = ZERO
    for a in q(conn, """SELECT * FROM fin_ar_allocations WHERE invoice_id=%s AND source_type='RECEIPT' AND NOT reversed
                        ORDER BY created_at DESC, id""", (invoice_id,)):
        if left is not None and left <= 0:
            break
        take = money(a["amount"]) if left is None else min(money(a["amount"]), left)
        ex(conn, "UPDATE fin_ar_allocations SET reversed=TRUE WHERE id=%s", (a["id"],))
        rest = money(a["amount"]) - take
        if rest > 0:
            ex(conn, """INSERT INTO fin_ar_allocations (legal_entity_id, source_type, source_id, invoice_id, amount, allocation_date, created_by)
                        VALUES (%s,'RECEIPT',%s,%s,%s,%s,%s)""", (ctx.entity_id, a["source_id"], invoice_id, rest, a["allocation_date"], ctx.actor_id))
        ex(conn, "UPDATE fin_sales_invoices SET amount_settled = amount_settled - %s WHERE id=%s", (take, invoice_id))
        ex(conn, "UPDATE fin_customer_receipts SET amount_allocated = GREATEST(amount_allocated - %s, 0) WHERE id=%s", (take, a["source_id"]))
        out += take
        left = None if left is None else left - take
    _refresh_invoice_status(conn, invoice_id)
    return out


def void_credit_note(conn, ctx, credit_note_id: str, reason: str) -> None:
    """Undo a credit note: its entry is reversed and the invoice owes that amount again."""
    c = q1(conn, "SELECT * FROM fin_credit_notes WHERE id=%s AND legal_entity_id=%s FOR UPDATE", (credit_note_id, ctx.entity_id))
    if not c:
        raise not_found("Credit note", credit_note_id)
    if c["status"] == "VOID":
        return
    if c["return_to_stock"]:
        raise FinError("INVALID_STATE_TRANSITION", f"Credit note {c['credit_note_number']} returned goods to stock; correct it by hand")
    if c["journal_id"]:
        posting.reverse(conn, ctx, str(c["journal_id"]), reversal_date=c["note_date"],
                        reason=f"Void credit note {c['credit_note_number']}: {reason}", allow_system=True)
    _unapply(conn, "CREDIT_NOTE", str(credit_note_id))
    ex(conn, "UPDATE fin_credit_notes SET status='VOID', amount_settled=0 WHERE id=%s", (credit_note_id,))
    audit.record(conn, ctx, "CREDIT_NOTE_VOIDED", "credit_note", credit_note_id, ref=c["credit_note_number"], reason=reason)


def clear_settlements(conn, ctx, invoice_id: str, reason: str) -> None:
    """Everything set against an invoice comes off, so it can be voided: its credit notes are undone, its receipts released."""
    for a in q(conn, "SELECT DISTINCT source_id FROM fin_ar_allocations WHERE invoice_id=%s AND source_type='CREDIT_NOTE' AND NOT reversed", (invoice_id,)):
        void_credit_note(conn, ctx, str(a["source_id"]), reason)
    release_receipts(conn, ctx, invoice_id)


# ---------------------------------------------------------------------------
# Receipts
# ---------------------------------------------------------------------------

def bank_account(conn, entity_id: str, bank_account_id: str) -> Dict[str, Any]:
    b = q1(conn, """SELECT b.*, a.code AS gl_code FROM fin_bank_accounts b JOIN fin_accounts a ON a.id=b.gl_account_id
                    WHERE b.id=%s AND b.legal_entity_id=%s""", (bank_account_id, entity_id))
    if not b:
        raise not_found("Bank/cash account", bank_account_id)
    if b["status"] != "ACTIVE":
        raise FinError("ACCOUNT_INACTIVE", f"{b['name']} is inactive")
    return b


def duplicate_reference(conn, entity_id: str, table: str, reference: Optional[str], exclude_id: Optional[str] = None):
    if not reference or not reference.strip():
        return None
    return q1(conn, f"""SELECT * FROM {table} WHERE legal_entity_id=%s AND lower(reference)=lower(%s)
                        AND status='POSTED' AND (%s::uuid IS NULL OR id <> %s::uuid) LIMIT 1""",
              (entity_id, reference.strip(), exclude_id, exclude_id))


def create_receipt(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("receivables.receipt.create")
    c = customer(conn, data["customer_id"])
    method = str(data.get("method") or "TRANSFER").upper()
    if method not in METHODS:
        raise invalid(f"Payment method must be one of {', '.join(METHODS)}")
    bank = bank_account(conn, ctx.entity_id, data["bank_account_id"])
    amount, wht = money(data.get("amount")), money(data.get("wht_amount"))
    if amount <= 0:
        raise invalid("Receipt amount must be positive")
    reference = (data.get("reference") or "").strip() or None
    dup = duplicate_reference(conn, ctx.entity_id, "fin_customer_receipts", reference)
    if dup and not data.get("confirm_duplicate"):
        # The accountant's "cheque 001 posted twice" problem (meeting 2).
        raise FinError("DUPLICATE_REFERENCE",
                       f"Reference {reference} was already used on receipt {dup['receipt_number']}",
                       {"existing": dup["receipt_number"], "reference": reference})
    # A cashier payment keeps the hospital's own receipt number (RHR-YYYY-NNNNNN) so the
    # printed receipt and the books quote the same document.
    number = data.get("receipt_number") or next_number(conn, ctx.entity_id, "RECEIPT")
    r = q1(conn, """INSERT INTO fin_customer_receipts (legal_entity_id, receipt_number, customer_id, receipt_date, method,
                    bank_account_id, amount, wht_amount, reference, notes, source_type, source_id, created_by)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
           (ctx.entity_id, number, c["id"], data["receipt_date"], method, bank["id"], amount, wht, reference,
            data.get("notes"), data.get("source_type"), data.get("source_id"), ctx.actor_id))
    if dup:
        ex(conn, """INSERT INTO fin_validation_events (legal_entity_id, entity_type, entity_id, entity_ref, check_code,
                    severity, message, status, created_by) VALUES (%s,'customer_receipt',%s,%s,'DUPLICATE_REFERENCE',
                    'WARNING',%s,'ACCEPTED',%s)""",
           (ctx.entity_id, r["id"], number, f"Reference {reference} also used on {dup['receipt_number']}", ctx.actor_id))
    ar = rules.ar_account(conn, ctx.entity_id, c["id"])
    # debit_account_id: credit carried over from before Roy (a Hope card balance), not money in the bank today
    jl = [{"account_id": data.get("debit_account_id") or bank["gl_account_id"], "debit": amount, "customer_id": c["id"],
           "description": f"{c['name']} {reference or ''}".strip()}]
    if wht > 0:
        jl.append({"account_id": rules.account(conn, ctx.entity_id, "WHT_SUFFERED")["id"], "debit": wht,
                   "customer_id": c["id"], "description": f"WHT deducted by {c['name']}"})
    jl.append({"account_id": ar["id"], "credit": amount + wht, "customer_id": c["id"], "description": f"Receipt {number}"})
    j = posting.post_system(conn, ctx, event_type="CUSTOMER_PAYMENT_RECEIVED", journal_date=data["receipt_date"],
                            lines=jl, description=f"Receipt {number} from {c['name']}", source_type="CUSTOMER_RECEIPT",
                            source_id=r["id"], source_ref=number)
    used = _apply(conn, ctx, source_type="RECEIPT", source_id=str(r["id"]), customer_id=c["id"],
                  allocations=data.get("allocations") or [], available=amount + wht, on=data["receipt_date"])
    ex(conn, "UPDATE fin_customer_receipts SET journal_id=%s, amount_allocated=%s WHERE id=%s", (j["id"], used, r["id"]))
    audit.record(conn, ctx, "RECEIPT_POSTED", "customer_receipt", r["id"], ref=number,
                 metadata={"amount": str(amount), "wht": str(wht), "allocated": str(used), "journal": j["journal_number"]})
    return get_receipt(conn, ctx.entity_id, r["id"])


def get_receipt(conn, entity_id: str, receipt_id: str) -> Dict[str, Any]:
    r = q1(conn, """SELECT r.*, c.name AS customer_name, b.name AS bank_account_name, j.journal_number,
                           (r.amount + r.wht_amount - r.amount_allocated) AS unapplied
                    FROM fin_customer_receipts r LEFT JOIN fin_v_customers c ON c.id=r.customer_id
                    LEFT JOIN fin_bank_accounts b ON b.id=r.bank_account_id LEFT JOIN fin_journals j ON j.id=r.journal_id
                    WHERE r.id=%s AND r.legal_entity_id=%s""", (receipt_id, entity_id))
    if not r:
        raise not_found("Receipt", receipt_id)
    r["allocations"] = q(conn, """SELECT a.*, i.invoice_number FROM fin_ar_allocations a JOIN fin_sales_invoices i
                                  ON i.id=a.invoice_id WHERE a.source_type='RECEIPT' AND a.source_id=%s
                                  ORDER BY a.created_at""", (receipt_id,))
    return r


def allocate_receipt(conn, ctx, receipt_id: str, allocations: List[Dict[str, Any]], on: Optional[dt.date] = None):
    ctx.require("receivables.receipt.create")
    r = q1(conn, "SELECT * FROM fin_customer_receipts WHERE id=%s AND legal_entity_id=%s FOR UPDATE", (receipt_id, ctx.entity_id))
    if not r:
        raise not_found("Receipt", receipt_id)
    if r["status"] != "POSTED":
        raise FinError("INVALID_STATE_TRANSITION", "A void receipt cannot be allocated")
    available = money(r["amount"]) + money(r["wht_amount"]) - money(r["amount_allocated"])
    used = _apply(conn, ctx, source_type="RECEIPT", source_id=receipt_id, customer_id=r["customer_id"],
                  allocations=allocations, available=available, on=on or dt.date.today())
    ex(conn, "UPDATE fin_customer_receipts SET amount_allocated = amount_allocated + %s WHERE id=%s", (used, receipt_id))
    audit.record(conn, ctx, "RECEIPT_ALLOCATED", "customer_receipt", receipt_id, ref=r["receipt_number"],
                 metadata={"allocated": str(used)})
    return get_receipt(conn, ctx.entity_id, receipt_id)


def void_receipt(conn, ctx, receipt_id: str, reason: str, on: Optional[dt.date] = None) -> Dict[str, Any]:
    ctx.require("receivables.receipt.void")
    r = q1(conn, "SELECT * FROM fin_customer_receipts WHERE id=%s AND legal_entity_id=%s FOR UPDATE", (receipt_id, ctx.entity_id))
    if not r:
        raise not_found("Receipt", receipt_id)
    if r["status"] != "POSTED":
        raise FinError("INVALID_STATE_TRANSITION", "Receipt is already void")
    if not (reason or "").strip():
        raise invalid("A reason is required to void a receipt (e.g. bounced cheque)")
    rev = posting.reverse(conn, ctx, str(r["journal_id"]), reversal_date=on or r["receipt_date"],
                          reason=f"Void receipt {r['receipt_number']}: {reason}", allow_system=True)
    _unapply(conn, "RECEIPT", receipt_id)
    numbering.release_if_last(conn, ctx, "RECEIPT", r["receipt_number"], "fin_customer_receipts", "receipt_number", receipt_id)
    ex(conn, "UPDATE fin_customer_receipts SET status='VOID', void_journal_id=%s, void_reason=%s, amount_allocated=0 WHERE id=%s",
       (rev["id"], reason, receipt_id))
    audit.record(conn, ctx, "RECEIPT_VOIDED", "customer_receipt", receipt_id, ref=r["receipt_number"], reason=reason)
    return get_receipt(conn, ctx.entity_id, receipt_id)


def list_receipts(conn, entity_id: str, *, customer_id: Any = None, search: Optional[str] = None,
                  date_from=None, date_to=None, limit: int = 100, offset: int = 0, include_history: bool = True) -> Dict[str, Any]:
    where, params = ["r.legal_entity_id=%s"], [entity_id]
    if customer_id:
        where.append("r.customer_id=%s")
        params.append(int(customer_id))
    if date_from:
        where.append("r.receipt_date >= %s")
        params.append(date_from)
    if date_to:
        where.append("r.receipt_date <= %s")
        params.append(date_to)
    if search:
        where.append("(r.receipt_number ILIKE %s OR c.name ILIKE %s OR r.reference ILIKE %s)")
        params += [f"%{search}%"] * 3
    w = " AND ".join(where)
    union = f"""SELECT r.id::text AS id, r.receipt_number, r.receipt_date, r.customer_id, c.name AS customer_name, r.method,
                       b.name AS bank_account_name, r.amount, r.wht_amount, r.amount_allocated,
                       (r.amount + r.wht_amount - r.amount_allocated) AS unapplied, r.reference, r.status, 'ROY' AS origin,
                       NULL::text AS bill_id
                FROM fin_customer_receipts r LEFT JOIN fin_v_customers c ON c.id=r.customer_id
                LEFT JOIN fin_bank_accounts b ON b.id=r.bank_account_id WHERE {w}"""
    sp: List[Any] = []
    if include_history:
        # Sage's cash receipts (2010 - its last export), so the list is never empty before go-live
        sw, sp = ["s.legal_entity_id=%s"], [entity_id]
        if customer_id:
            sw.append("s.customer_id=%s")
            sp.append(int(customer_id))
        if date_from:
            sw.append("s.receipt_date >= %s")
            sp.append(date_from)
        if date_to:
            sw.append("s.receipt_date <= %s")
            sp.append(date_to)
        if search:
            sw.append("(s.reference ILIKE %s OR s.payer ILIKE %s)")
            sp += [f"%{search}%"] * 2
        union += f"""
                UNION ALL
                SELECT s.id::text, s.reference, s.receipt_date, s.customer_id, COALESCE(c.name, s.payer), 'SAGE',
                       a.name, s.amount, 0, s.amount, 0, s.reference, 'POSTED', 'SAGE', NULL::text
                FROM fin_sage_receipts s LEFT JOIN fin_v_customers c ON c.id=s.customer_id
                LEFT JOIN fin_accounts a ON a.id=s.bank_account_id WHERE {' AND '.join(sw)}"""
        # The cashiers' receipts from the hospital, until they are posted to the books (the books post them once
        # live, under the same RHR-/SCR- number), so the list is never empty for the receipts just issued
        # (walkthrough, 9 Dec 2026). Each opens the printed receipt.
        hw, hp = ["p.receipt_number IS NOT NULL", "p.external_source IS NULL",
                  "NOT EXISTS (SELECT 1 FROM fin_customer_receipts fr WHERE fr.legal_entity_id=%s AND fr.receipt_number=p.receipt_number)"], [entity_id]
        if customer_id:
            hw.append("FALSE")
        if date_from:
            hw.append("(p.received_at AT TIME ZONE 'Africa/Lagos')::date >= %s")
            hp.append(date_from)
        if date_to:
            hw.append("(p.received_at AT TIME ZONE 'Africa/Lagos')::date <= %s")
            hp.append(date_to)
        if search:
            hw.append("(p.receipt_number ILIKE %s OR b.bill_number ILIKE %s OR concat_ws(' ', pt.first_name, pt.last_name) ILIKE %s)")
            hp += [f"%{search}%"] * 3
        union += f"""
                UNION ALL
                SELECT 'H' || p.id::text, p.receipt_number, (p.received_at AT TIME ZONE 'Africa/Lagos')::date, NULL::int,
                       concat_ws(' ', pt.first_name, pt.last_name), upper(COALESCE(p.payment_method, '')), NULL::text,
                       p.amount, 0, p.amount, 0, b.bill_number, upper(COALESCE(p.status, 'posted')), 'HOSPITAL', p.billing_id::text
                FROM royan_payments p LEFT JOIN royan_billing b ON b.id=p.billing_id
                LEFT JOIN royan_patients pt ON pt.id=p.patient_id WHERE {' AND '.join(hw)}"""
        sp += hp
    total = q1(conn, f"SELECT COUNT(*) n FROM ({union}) u", params + sp)["n"]
    rows = q(conn, f"SELECT * FROM ({union}) u ORDER BY receipt_date DESC, receipt_number DESC LIMIT %s OFFSET %s",
             params + sp + [limit, offset])
    return {"items": rows, "total": total}


# ---------------------------------------------------------------------------
# Credit notes / returns inward
# ---------------------------------------------------------------------------

def create_credit_note(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("sales.credit_note.create")
    c = customer(conn, data["customer_id"])
    reason = (data.get("reason") or "").strip()
    if not reason:
        raise invalid("A credit note needs a reason")
    invoice = None
    if data.get("invoice_id"):
        invoice = q1(conn, "SELECT * FROM fin_sales_invoices WHERE id=%s AND legal_entity_id=%s FOR UPDATE",
                     (data["invoice_id"], ctx.entity_id))
        if not invoice or invoice["customer_id"] != c["id"]:
            raise invalid("The credited invoice was not found for this customer")
        if invoice["status"] == "VOID":
            raise FinError("INVALID_STATE_TRANSITION", "That invoice is void")
    return_to_stock = bool(data.get("return_to_stock"))
    lines = _price_lines(conn, ctx.entity_id, data.get("lines") or [])
    if not lines:
        raise invalid("A credit note needs at least one line")
    total = sum((l["line_total"] for l in lines), ZERO)
    if total <= 0:
        raise invalid("Credit note total must be positive")
    number = next_number(conn, ctx.entity_id, "CREDIT_NOTE")
    on = data["note_date"]
    cn = q1(conn, """INSERT INTO fin_credit_notes (legal_entity_id, credit_note_number, customer_id, invoice_id, note_date,
                     reason, return_to_stock, total, source_type, source_id, created_by)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
            (ctx.entity_id, number, c["id"], invoice["id"] if invoice else None, on, reason, return_to_stock, total,
             data.get("source_type"), data.get("source_id"), ctx.actor_id))
    ar = rules.ar_account(conn, ctx.entity_id, c["id"])
    # What the credit is charged to: returns & allowances by default; operational credits name
    # their own head (approved discount -> SALES_DISCOUNT, waiver -> PATIENT_WAIVERS, ...).
    returns_acct = rules.account(conn, ctx.entity_id, data.get("debit_key") or "SALES_RETURNS")
    jl: List[Dict[str, Any]] = [{"account_id": ar["id"], "credit": total, "customer_id": c["id"],
                                 "description": f"Credit note {number}"}]
    txns = []
    for l in lines:
        acct = returns_acct["id"] if l["line_type"] in ("ITEM", "SERVICE") else l["account_id"]
        amt = l["line_total"]
        if amt > 0:
            jl.append({"account_id": acct, "debit": amt, "customer_id": c["id"], "product_sku": l.get("sku"),
                       "description": f"{reason}: {l.get('description') or ''}".strip()})
        elif amt < 0:
            jl.append({"account_id": acct, "credit": -amt, "customer_id": c["id"], "description": reason})
        txn_id, cost = None, None
        if return_to_stock and l["line_type"] == "ITEM":
            prod = rules.product(conn, ctx.entity_id, l["sku"])
            if prod["product_type"] == "INVENTORY":
                src = None
                if invoice:
                    src = q1(conn, """SELECT inventory_txn_id FROM fin_sales_invoice_lines WHERE invoice_id=%s AND sku=%s
                                      AND inventory_txn_id IS NOT NULL ORDER BY line_no LIMIT 1""", (invoice["id"], l["sku"]))
                batch_id = l.get("batch_id") or inventory.ensure_batch(conn, ctx.entity_id, l["sku"], l.get("batch_number"))
                if src:
                    t = inventory.restore(conn, ctx, original_txn_id=str(src["inventory_txn_id"]), quantity=l["quantity"],
                                          txn_type="RETURN_IN", txn_date=on, batch_id=batch_id, source_type="CREDIT_NOTE",
                                          source_id=cn["id"], reference=number, customer_id=c["id"], reason=reason)
                else:
                    t = inventory.receive(conn, ctx, sku=l["sku"], quantity=l["quantity"],
                                          unit_cost=inventory.last_unit_cost(conn, ctx.entity_id, l["sku"]),
                                          txn_type="RETURN_IN", txn_date=on, batch_id=batch_id, source_type="CREDIT_NOTE",
                                          source_id=cn["id"], reference=number, customer_id=c["id"], reason=reason)
                txn_id, cost = str(t["id"]), money(t["total_cost"])
                txns.append(txn_id)
                if cost > 0:
                    acc = rules.product_accounts(conn, ctx.entity_id, l["sku"])
                    jl += [{"account_id": acc["inventory_account_id"], "debit": cost, "product_sku": l["sku"]},
                           {"account_id": acc["cogs_account_id"], "credit": cost, "product_sku": l["sku"],
                            "description": f"Cost reversed: {l.get('description')}"}]
        ex(conn, """INSERT INTO fin_credit_note_lines (credit_note_id, line_no, line_type, sku, batch_id, description,
                    quantity, unit_price, line_total, account_id, cost_amount, inventory_txn_id)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
           (cn["id"], l["line_no"], l["line_type"], l.get("sku"), l.get("batch_id"), l.get("description"),
            l["quantity"], l["unit_price"], l["line_total"], acct, cost, txn_id))
    j = posting.post_system(conn, ctx, event_type="CREDIT_NOTE_POSTED", journal_date=on, lines=jl,
                            description=f"Credit note {number} to {c['name']}: {reason}", source_type="CREDIT_NOTE",
                            source_id=cn["id"], source_ref=number)
    inventory.link_journal(conn, txns, j["id"])
    used = ZERO
    if invoice and invoice["status"] in ("POSTED", "PARTIALLY_PAID"):
        open_amt = money(invoice["total"]) - money(invoice["amount_settled"])
        used = _apply(conn, ctx, source_type="CREDIT_NOTE", source_id=str(cn["id"]), customer_id=c["id"],
                      allocations=[{"invoice_id": invoice["id"], "amount": min(open_amt, total)}], available=total, on=on)
    ex(conn, "UPDATE fin_credit_notes SET journal_id=%s, amount_settled=%s WHERE id=%s", (j["id"], used, cn["id"]))
    audit.record(conn, ctx, "CREDIT_NOTE_POSTED", "credit_note", cn["id"], ref=number, reason=reason,
                 metadata={"total": str(total), "return_to_stock": return_to_stock})
    return get_credit_note(conn, ctx.entity_id, cn["id"])


def get_credit_note(conn, entity_id: str, cn_id: str) -> Dict[str, Any]:
    cn = q1(conn, """SELECT n.*, c.name AS customer_name, i.invoice_number, j.journal_number,
                            (n.total - n.amount_settled) AS unapplied
                     FROM fin_credit_notes n LEFT JOIN fin_v_customers c ON c.id=n.customer_id
                     LEFT JOIN fin_sales_invoices i ON i.id=n.invoice_id LEFT JOIN fin_journals j ON j.id=n.journal_id
                     WHERE n.id=%s AND n.legal_entity_id=%s""", (cn_id, entity_id))
    if not cn:
        raise not_found("Credit note", cn_id)
    cn["lines"] = q(conn, "SELECT * FROM fin_credit_note_lines WHERE credit_note_id=%s ORDER BY line_no", (cn_id,))
    return cn


def list_credit_notes(conn, entity_id: str, limit: int = 100, offset: int = 0) -> Dict[str, Any]:
    total = q1(conn, "SELECT COUNT(*) n FROM fin_credit_notes WHERE legal_entity_id=%s", (entity_id,))["n"]
    rows = q(conn, """SELECT n.id, n.credit_note_number, n.note_date, n.customer_id, c.name AS customer_name,
                             i.invoice_number, n.reason, n.total, n.amount_settled, n.return_to_stock, n.status
                      FROM fin_credit_notes n LEFT JOIN fin_v_customers c ON c.id=n.customer_id
                      LEFT JOIN fin_sales_invoices i ON i.id=n.invoice_id
                      WHERE n.legal_entity_id=%s ORDER BY n.note_date DESC, n.credit_note_number DESC LIMIT %s OFFSET %s""",
             (entity_id, limit, offset))
    return {"items": rows, "total": total}


def allocate_credit_note(conn, ctx, cn_id: str, allocations: List[Dict[str, Any]]) -> Dict[str, Any]:
    ctx.require("sales.credit_note.create")
    cn = q1(conn, "SELECT * FROM fin_credit_notes WHERE id=%s AND legal_entity_id=%s FOR UPDATE", (cn_id, ctx.entity_id))
    if not cn or cn["status"] != "POSTED":
        raise not_found("Credit note", cn_id)
    used = _apply(conn, ctx, source_type="CREDIT_NOTE", source_id=cn_id, customer_id=cn["customer_id"],
                  allocations=allocations, available=money(cn["total"]) - money(cn["amount_settled"]), on=dt.date.today())
    ex(conn, "UPDATE fin_credit_notes SET amount_settled = amount_settled + %s WHERE id=%s", (used, cn_id))
    audit.record(conn, ctx, "CREDIT_NOTE_ALLOCATED", "credit_note", cn_id, ref=cn["credit_note_number"],
                 metadata={"allocated": str(used)})
    return get_credit_note(conn, ctx.entity_id, cn_id)


# ---------------------------------------------------------------------------
# Refunds (the correction pen's "refund": money paid back out of a credit)
# ---------------------------------------------------------------------------

def create_refund(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    """Pay back an unapplied credit (overpayment or credit note):  DR AR / CR Bank.

    The credit is consumed like an allocation, so the debtor's open items and
    the AR control move together and the subledger still reconciles.
    """
    ctx.require("receivables.receipt.void")
    c = customer(conn, data["customer_id"])
    amount = money(data.get("amount"))
    if amount <= 0:
        raise invalid("Refund amount must be positive")
    reason = (data.get("reason") or "").strip()
    if not reason:
        raise invalid("A refund needs a reason")
    if data.get("source_id"):
        done = q1(conn, """SELECT id FROM fin_customer_refunds WHERE legal_entity_id=%s AND source_type=%s AND source_id=%s
                           AND status <> 'VOID'""", (ctx.entity_id, data.get("source_type"), str(data["source_id"])))
        if done:
            return get_refund(conn, ctx.entity_id, done["id"])
    bank = bank_account(conn, ctx.entity_id, data["bank_account_id"])
    ctype = str(data.get("credit_type") or "RECEIPT").upper()
    if ctype == "RECEIPT":
        src = q1(conn, "SELECT * FROM fin_customer_receipts WHERE id=%s AND legal_entity_id=%s FOR UPDATE",
                 (data["credit_id"], ctx.entity_id))
        avail = (money(src["amount"]) + money(src["wht_amount"]) - money(src["amount_allocated"])) if src else ZERO
        ref = src["receipt_number"] if src else None
    elif ctype == "CREDIT_NOTE":
        src = q1(conn, "SELECT * FROM fin_credit_notes WHERE id=%s AND legal_entity_id=%s FOR UPDATE",
                 (data["credit_id"], ctx.entity_id))
        avail = (money(src["total"]) - money(src["amount_settled"])) if src else ZERO
        ref = src["credit_note_number"] if src else None
    else:
        raise invalid("A refund is paid out of a receipt or a credit note")
    if not src or src["customer_id"] != c["id"] or src["status"] != "POSTED":
        raise invalid("The credit being refunded was not found for this patient / payer")
    if amount > avail:
        raise FinError("OVER_ALLOCATION", f"Only ₦{avail:,.2f} of {ref} is unapplied and refundable",
                       {"available": str(avail), "credit": ref})
    number = next_number(conn, ctx.entity_id, "REFUND")
    on = data["refund_date"]
    r = q1(conn, """INSERT INTO fin_customer_refunds (legal_entity_id, refund_number, customer_id, refund_date, bank_account_id,
                    amount, credit_type, credit_id, reason, source_type, source_id, created_by)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
           (ctx.entity_id, number, c["id"], on, bank["id"], amount, ctype, src["id"], reason,
            data.get("source_type"), str(data["source_id"]) if data.get("source_id") else None, ctx.actor_id))
    ar = rules.ar_account(conn, ctx.entity_id, c["id"])
    j = posting.post_system(conn, ctx, event_type="CUSTOMER_REFUND_PAID", journal_date=on, lines=[
        {"account_id": ar["id"], "debit": amount, "customer_id": c["id"], "description": f"Refund {number} of {ref}"},
        {"account_id": bank["gl_account_id"], "credit": amount, "customer_id": c["id"], "description": f"Refund to {c['name']}"}],
        description=f"Refund {number} to {c['name']}: {reason}", source_type="CUSTOMER_REFUND", source_id=r["id"],
        source_ref=number)
    if ctype == "RECEIPT":
        ex(conn, "UPDATE fin_customer_receipts SET amount_allocated = amount_allocated + %s WHERE id=%s", (amount, src["id"]))
    else:
        ex(conn, "UPDATE fin_credit_notes SET amount_settled = amount_settled + %s WHERE id=%s", (amount, src["id"]))
    ex(conn, "UPDATE fin_customer_refunds SET journal_id=%s WHERE id=%s", (j["id"], r["id"]))
    audit.record(conn, ctx, "REFUND_PAID", "customer_refund", r["id"], ref=number, reason=reason,
                 metadata={"amount": str(amount), "credit": ref, "journal": j["journal_number"]})
    return get_refund(conn, ctx.entity_id, r["id"])


def get_refund(conn, entity_id: str, refund_id: str) -> Dict[str, Any]:
    r = q1(conn, """SELECT f.*, c.name AS customer_name, b.name AS bank_account_name, j.journal_number,
                           COALESCE(rc.receipt_number, cn.credit_note_number) AS credit_number
                    FROM fin_customer_refunds f LEFT JOIN fin_v_customers c ON c.id=f.customer_id
                    LEFT JOIN fin_bank_accounts b ON b.id=f.bank_account_id LEFT JOIN fin_journals j ON j.id=f.journal_id
                    LEFT JOIN fin_customer_receipts rc ON f.credit_type='RECEIPT' AND rc.id=f.credit_id
                    LEFT JOIN fin_credit_notes cn ON f.credit_type='CREDIT_NOTE' AND cn.id=f.credit_id
                    WHERE f.id=%s AND f.legal_entity_id=%s""", (refund_id, entity_id))
    if not r:
        raise not_found("Refund", refund_id)
    return r


def list_refunds(conn, entity_id: str, limit: int = 100, offset: int = 0) -> Dict[str, Any]:
    total = q1(conn, "SELECT COUNT(*) n FROM fin_customer_refunds WHERE legal_entity_id=%s", (entity_id,))["n"]
    rows = q(conn, """SELECT f.id, f.refund_number, f.refund_date, f.customer_id, c.name AS customer_name, f.amount,
                             f.credit_type, f.reason, f.status, b.name AS bank_account_name
                      FROM fin_customer_refunds f LEFT JOIN fin_v_customers c ON c.id=f.customer_id
                      LEFT JOIN fin_bank_accounts b ON b.id=f.bank_account_id
                      WHERE f.legal_entity_id=%s ORDER BY f.refund_date DESC, f.refund_number DESC LIMIT %s OFFSET %s""",
             (entity_id, limit, offset))
    return {"items": rows, "total": total}


def _as_date(v: Any) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return v if isinstance(v, dt.date) else dt.date.fromisoformat(str(v)[:10])
    except ValueError:
        return None



# ---------------------------------------------------------------------------
# The invoice register - every invoice ever raised, Sage and Roy Books, in one list
# ---------------------------------------------------------------------------

def scancare_lab_tests(conn, entity_id: str, date_from: dt.date, date_to: dt.date, search: Optional[str] = None) -> Dict[str, Any]:
    """The laboratory tests Scancare sold at its own desk (user, 12 Dec 2026): Scancare takes the money for the scan and
    the lab test on one invoice, in its own books; this says how much of it is the laboratory's, test by test. A client's
    payment covers the whole invoice, so each test carries its share of what was paid; what an HMO or a staff scheme
    covers is shown as their claim."""
    ent = q1(conn, "SELECT code FROM fin_legal_entities WHERE id=%s", (entity_id,))
    from src.services import companies
    img = companies.running("imaging")
    if not ent or ent["code"] != companies.get(img)["books_code"]:
        raise invalid("The lab tests sold at Scancare are in Scancare's books.")
    term = f"%{(search or '').strip()}%"
    rows = q(conn, """
        SELECT i.id, (b.billed_at AT TIME ZONE 'Africa/Lagos')::date AS date, b.id AS bill_id, b.bill_number, b.status AS bill_status,
               b.patient_id, concat_ws(' ', p.first_name, p.middle_name, p.last_name) AS client, p.mrn,
               i.description AS test, i.gross_amount AS amount, i.covered_amount AS claim, i.patient_amount, i.payer_type,
               h.name AS payer_name, o.status AS lab_status, b.patient_balance AS due,
               (SELECT COALESCE(SUM(x.patient_amount), 0) FROM royan_bill_items x WHERE x.billing_id=b.id) AS lines_due,
               (SELECT COALESCE(SUM(pm.amount), 0) FROM royan_payments pm WHERE pm.billing_id=b.id AND COALESCE(pm.status,'posted') <> 'void') AS bill_paid
        FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
        JOIN royan_patients p ON p.id=b.patient_id
        LEFT JOIN royan_hmos h ON h.id=b.hmo_id
        LEFT JOIN royan_lab_orders o ON o.id::text=i.source_id
        WHERE i.source='lab_order' AND b.entity=%s AND b.status <> 'void'
          AND (b.billed_at AT TIME ZONE 'Africa/Lagos')::date BETWEEN %s AND %s
          AND (%s = '%%%%' OR i.description ILIKE %s OR b.bill_number ILIKE %s OR p.mrn ILIKE %s
               OR concat_ws(' ', p.first_name, p.middle_name, p.last_name) ILIKE %s)
        ORDER BY b.billed_at DESC, i.id""", (img, date_from, date_to, term, term, term, term, term))
    by_test: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        due, lines, paid = money(r.pop("due")), money(r.pop("lines_due")), money(r.pop("bill_paid"))
        share = money(r.pop("patient_amount") * due / lines) if lines else money(0)     # less any discount on the invoice
        r["paid"] = money(share * min(paid, due) / due) if due > 0 else money(0)
        r["owed"] = money(0) if r["bill_status"] == "waived" else money(share - r["paid"])
        t = by_test.setdefault(r["test"], {"test": r["test"], "count": 0, "amount": money(0), "paid": money(0), "claim": money(0), "owed": money(0)})
        t["count"] += 1
        for k in ("amount", "paid", "claim", "owed"):
            t[k] += money(r[k])
    totals = {k: sum((money(r[k]) for r in rows), money(0)) for k in ("amount", "paid", "claim", "owed")}
    return {"from": date_from, "to": date_to, "items": rows, "by_test": sorted(by_test.values(), key=lambda t: -t["amount"]),
            "totals": {"tests": len(rows), "clients": len({r["patient_id"] for r in rows}), **totals}}


def invoice_register(conn, entity_id: str, date_from: dt.date, date_to: dt.date, *, search: Optional[str] = None,
                     customer_id: Any = None, status: Optional[str] = None, limit: int = 500, offset: int = 0,
                     source: Optional[str] = None) -> Dict[str, Any]:
    """The hospital's invoices - bills raised after a service or visit (posted to the books or not), Hope's invoice
    history, HMO shares, invoices raised in the books, drafts and voids - newest first, each with what has been paid or
    credited and what is left. A strip on top answers the morning question: the last invoice raised and the next
    number. status: open | paid | credit | void | draft."""
    from src.fin import numbering
    p_roy: List[Any] = [entity_id, date_from, date_to]
    wr: List[str] = []
    if customer_id:
        wr.append("i.customer_id=%s")
        p_roy.append(int(customer_id))
    if search:
        wr.append("(i.invoice_number ILIKE %s OR c.name ILIKE %s OR i.reference ILIKE %s)")
        p_roy += [f"%{search}%"] * 3
    roy = f"""SELECT i.id::text AS id, 'invoice' AS link, i.invoice_number AS number, i.invoice_date AS date, i.due_date,
                     i.customer_id, c.name AS customer,
                     (SELECT pp.mrn FROM royan_billing bb JOIN royan_patients pp ON pp.id = bb.patient_id
                       WHERE i.source_type IN ('BILLING','BILLING_HMO') AND bb.id::text = i.source_id) AS mrn,
                     i.total AS amount, i.amount_settled AS paid,
                     CASE WHEN i.status='VOID' THEN 0 ELSE i.total - i.amount_settled END AS balance,   -- nothing is owed on a void
                     CASE WHEN i.status='VOID' THEN 'void' WHEN i.status='DRAFT' THEN 'draft'
                          WHEN i.total - i.amount_settled <= 0 THEN 'paid' ELSE 'open' END AS status,
                     CASE i.source_type WHEN 'BILLING' THEN 'Hospital bill' WHEN 'BILLING_HMO' THEN 'Hospital bill (HMO share)'
                          ELSE 'Roy Books' END AS raised_in, i.created_at
              FROM fin_sales_invoices i LEFT JOIN fin_v_customers c ON c.id=i.customer_id
              WHERE i.legal_entity_id=%s AND i.invoice_date BETWEEN %s AND %s {''.join(' AND ' + x for x in wr)}"""
    # The hospital's own invoices, not Sage's (Sage stays on the ledger side / Report Center):
    #  - bills raised in this system after a service or visit (royan_billing, RHB-/SCB-), paid from their receipts,
    #    unless already listed above as the book invoice they were posted to;
    #  - for Royan, Hope's invoice history (final_billings -> royan_billing_summaries): the hospital's real numbers
    #    (e.g. BL26-L01/97) with Hope's own total, discount and amount paid, 2016 to go-live.
    # Hope's per-service lines (royan_billing rows HOPE-<n>) are not invoices and are not listed.
    company = _billing_company(conn, entity_id)
    name = "NULLIF(trim(COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')), '')"
    p_bill: List[Any] = [company, date_from, date_to, entity_id]
    wb = []
    if customer_id:
        wb.append("FALSE")   # bills are not tied to a books customer
    if search:
        wb.append(f"(b.bill_number ILIKE %s OR {name} ILIKE %s OR p.mrn ILIKE %s)")
        p_bill += [f"%{search}%"] * 3
    bills = f"""SELECT b.id::text, 'bill', b.bill_number, b.billed_at::date, b.billed_at::date,
                       NULL::bigint, {name}, p.mrn,
                       COALESCE(b.subtotal,0) - COALESCE(b.discount,0), COALESCE(pay.paid,0),
                       CASE WHEN b.voided_at IS NOT NULL OR b.status IN ('void','voided','cancelled') THEN 0
                            ELSE COALESCE(b.subtotal,0) - COALESCE(b.discount,0) - COALESCE(pay.paid,0) END,
                       CASE WHEN b.voided_at IS NOT NULL OR b.status IN ('void','voided','cancelled') THEN 'void'
                            WHEN COALESCE(b.subtotal,0) - COALESCE(b.discount,0) - COALESCE(pay.paid,0) <= 0 THEN 'paid'
                            ELSE 'open' END,
                       'Hospital bill', b.billed_at
                FROM royan_billing b
                LEFT JOIN royan_patients p ON p.id = b.patient_id
                LEFT JOIN (SELECT billing_id, SUM(amount) AS paid FROM royan_payments
                           WHERE voided_at IS NULL AND billing_id IS NOT NULL GROUP BY billing_id) pay ON pay.billing_id = b.id
                WHERE b.external_source IS NULL AND COALESCE(b.entity, royan_main_company()) = %s
                  AND b.billed_at::date BETWEEN %s AND %s
                  AND NOT EXISTS (SELECT 1 FROM fin_sales_invoices i WHERE i.legal_entity_id = %s
                                  AND i.source_type IN ('BILLING','BILLING_HMO') AND i.source_id = b.id::text)
                  {''.join(' AND ' + x for x in wb)}"""
    params_h: List[Any] = [company, date_from, date_to]
    wh = []
    if customer_id:
        wh.append("FALSE")
    if search:
        wh.append(f"(h.bill_number ILIKE %s OR {name} ILIKE %s OR p.mrn ILIKE %s)")
        params_h += [f"%{search}%"] * 3
    # named columns: with source="hope" this is the only (so the first) part of the union, which names the columns
    hope = f"""SELECT 'h' || h.id::text AS id, 'hopebill' AS link, COALESCE(h.bill_number, '(no number)') AS number,
                      h.bill_date::date AS date, h.bill_date::date AS due_date,
                      NULL::bigint AS customer_id, {name} AS customer, p.mrn AS mrn,
                      COALESCE(h.total_amount,0) - COALESCE(h.discount,0) AS amount, COALESCE(h.amount_paid,0) AS paid,
                      GREATEST(COALESCE(h.total_amount,0) - COALESCE(h.discount,0) - COALESCE(h.amount_paid,0), 0) AS balance,
                      -- historical record: always 'closed' - shown for reference (where the hospital's money came
                      -- from), never counted as still open and never actionable
                      'closed' AS status,
                      'Hope (before go-live)' AS raised_in, h.bill_date AS created_at
               FROM royan_billing_summaries h
               LEFT JOIN royan_patients p ON p.id = h.patient_id
               WHERE %s = royan_main_company() AND h.bill_date::date BETWEEN %s AND %s
               {''.join(' AND ' + x for x in wh)}"""
    # source (5 Dec 2026 - finance keeps Hope's old bills but must tell them apart): "app" = raised in this system
    # (Roy Books invoices and RHB-/SCB- bills), "hope" = Hope's history (BL26-...), anything else = both.
    parts = ([(roy, p_roy), (bills, p_bill)] if source != "hope" else []) + ([(hope, params_h)] if source != "app" else [])
    union = "SELECT * FROM (" + " UNION ALL ".join(s for s, _ in parts) + ") u"
    params = [x for _, p in parts for x in p]
    if status:
        union += " WHERE u.status = ANY(%s)"
        params = params + [status.split(",")]
    totals = q1(conn, f"""SELECT COUNT(*) n, COALESCE(SUM(amount) FILTER (WHERE status NOT IN ('void','draft')),0) invoiced,
                                 COALESCE(SUM(balance) FILTER (WHERE status='open'),0) open,
                                 COUNT(*) FILTER (WHERE status='open') n_open FROM ({union}) t""", params)
    rows = q(conn, f"{union} ORDER BY date DESC, created_at DESC NULLS LAST, number DESC LIMIT %s OFFSET %s", params + [limit, offset])
    return {"items": rows, "total": totals["n"], "invoiced": totals["invoiced"], "still_open": totals["open"],
            "open_count": totals["n_open"], "date_from": date_from, "date_to": date_to,
            "last_invoice": numbering.last_invoice(conn, entity_id),
            "next_invoice_number": numbering.next_bill_number_preview(conn, entity_id)}


def _billing_company(conn, entity_id: str) -> str:
    """royan_billing.entity for a legal entity: Scancare's books (code SCN) hold SCANCARE bills, urology's (CLF) UROLOGY
    bills, everything else ROYAN."""
    r = q1(conn, "SELECT code FROM fin_legal_entities WHERE id=%s", (entity_id,))
    from src.services import companies
    return companies.get((r or {}).get("code"))["code"]      # by its books code; the main company for its own books
