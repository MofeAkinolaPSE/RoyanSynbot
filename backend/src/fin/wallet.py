"""Patient card / prepaid wallet — backed by the patient's advance credit in Roy Books.

Per the finance decision (Option A): the card is NOT a parallel money store. Loading
the card books an on-account customer receipt (DR cash/bank, CR the patient's AR), so
the money sits as the patient's credit balance in the very books the finance team already
runs. The wallet BALANCE is that unapplied credit. Paying a bill from the card ALLOCATES
the existing credit to the bill's invoice — no new cash entry, so cash is never double
counted. Everything reconciles with the patient ledger because it IS the patient ledger.

No new GL account, no parallel ledger table — the receipts and their allocations are the
record.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin.db import ZERO, money, q, q1
from src.fin import sales
from src.fin.errors import FinError, invalid


def customer_id_for(conn, patient_id: Any) -> int:
    """The patient's Roy Books customer id (created on first use)."""
    return sales.ensure_patient_customer(conn, patient_id)


def balance(conn, entity_id: str, patient_id: Any) -> Decimal:
    """Available card balance = the patient's unapplied credit (on-account receipts
    not yet applied to a bill)."""
    cid = customer_id_for(conn, patient_id)
    row = q1(conn, """SELECT COALESCE(SUM(amount + wht_amount - amount_allocated), 0) AS v
                      FROM fin_customer_receipts
                      WHERE legal_entity_id=%s AND customer_id=%s AND status='POSTED'""", (entity_id, cid))
    return money(row["v"])


def balances(conn, patient_ids: List[int]) -> Dict[int, float]:
    """What is on several patients' cards at once, at the hospital (read only: nobody gets a customer record by it)."""
    if not patient_ids:
        return {}
    from src.fin.context import resolve_entity
    return {int(r["patient_id"]): float(r["v"]) for r in q(conn, """
        SELECT c.patient_id, SUM(r.amount + r.wht_amount - r.amount_allocated) AS v FROM fin_customer_receipts r JOIN fin_customers c ON c.id = r.customer_id
        WHERE r.legal_entity_id = %s AND r.status = 'POSTED' AND c.patient_id = ANY(%s) GROUP BY 1""", (resolve_entity(conn, None), list(patient_ids)))}


def statement(conn, entity_id: str, patient_id: Any, limit: int = 50) -> Dict[str, Any]:
    """Card balance plus a combined list of loads and spends. Money received straight on a bill is not a load: only what
    was left over from it is on the card (client, 19 Dec 2026: a bill's receipt showed as "Loaded")."""
    cid = customer_id_for(conn, patient_id)
    loads = q(conn, """SELECT r.receipt_date AS on, r.amount, r.method, r.reference, r.notes,
                              r.id AS receipt_id, r.receipt_number, r.source_type, (r.amount + r.wht_amount - r.amount_allocated) AS unapplied
                       FROM fin_customer_receipts r
                       WHERE r.legal_entity_id=%s AND r.customer_id=%s AND r.status='POSTED'
                         AND (r.source_type IN ('WALLET_TOPUP', 'HOPE_CARD') OR r.amount + r.wht_amount - r.amount_allocated > 0)
                       ORDER BY r.receipt_date DESC, r.id DESC LIMIT %s""", (entity_id, cid, limit))
    spends = q(conn, """SELECT a.created_at::date AS on, a.amount, i.invoice_number, i.source_id AS bill_id
                        FROM fin_ar_allocations a
                        JOIN fin_customer_receipts r ON r.id = a.source_id AND a.source_type='RECEIPT'
                        JOIN fin_sales_invoices i ON i.id = a.invoice_id
                        WHERE r.legal_entity_id=%s AND r.customer_id=%s AND r.status='POSTED' AND r.source_type IN ('WALLET_TOPUP', 'HOPE_CARD')
                        ORDER BY a.created_at DESC LIMIT %s""", (entity_id, cid, limit))
    entries: List[Dict[str, Any]] = []
    for r in loads:
        own = r["source_type"] in ("WALLET_TOPUP", "HOPE_CARD")
        entries.append({"on": str(r["on"]), "kind": "load", "left_over": not own, "hope": r["source_type"] == "HOPE_CARD", "amount": str(money(r["amount"] if own else r["unapplied"])),
                        "method": r.get("method"), "reference": r.get("reference"),
                        "note": r.get("notes"), "document": r.get("receipt_number"), "receipt_id": str(r["receipt_id"])})
    for sp in spends:
        entries.append({"on": str(sp["on"]), "kind": "spend", "amount": str(money(sp["amount"])),
                        "document": sp.get("invoice_number"), "bill_id": sp.get("bill_id")})
    entries.sort(key=lambda e: e["on"], reverse=True)
    return {"balance": str(balance(conn, entity_id, patient_id)), "entries": entries[:limit]}


def load_receipt(conn, entity_id: str, patient_id: Any, receipt_id: str) -> Dict[str, Any]:
    """The receipt for money paid into the patient's card, to print (client, 17 Dec 2026)."""
    from src.routers.billing_hospital import _people
    from src.services.amount_in_words import naira_in_words
    r = q1(conn, """SELECT r.id, r.receipt_number, r.receipt_date, r.created_at, r.amount, r.method, r.reference, r.status, r.void_reason, r.created_by,
                           (SELECT COALESCE(SUM(x.amount + x.wht_amount - x.amount_allocated), 0) FROM fin_customer_receipts x
                             WHERE x.legal_entity_id = r.legal_entity_id AND x.customer_id = r.customer_id AND x.status = 'POSTED') AS balance
                    FROM fin_customer_receipts r WHERE r.legal_entity_id = %s AND r.customer_id = %s AND r.id::text = %s""",
           (entity_id, customer_id_for(conn, patient_id), receipt_id))
    p = q1(conn, "SELECT mrn, card_number, trim(concat_ws(' ', first_name, middle_name, last_name)) AS name FROM royan_patients WHERE id = %s", (patient_id,))
    if not r or not p:
        raise FinError("NOT_FOUND", "No payment into this patient's card matches that receipt", status=404)
    by = str(r.pop("created_by") or "")
    return {**r, "id": str(r["id"]), "amount": str(money(r["amount"])), "balance": str(money(r["balance"])), "patient_name": p["name"], "mrn": p["mrn"],
            "card_number": p["card_number"], "amount_in_words": naira_in_words(float(r["amount"])), "received_by_person": _people([by]).get(by)}


def _bank_account_for_method(conn, entity_id: str, method: str) -> str:
    """The cash/bank account a load lands in, from the method->account settings
    (same mapping the cashier's own payments use)."""
    from src.fin.integrations import PAYMENT_METHOD, receipt_account  # lazy: integrations imports this module
    _rec_method, acct_key = PAYMENT_METHOD.get(method.lower(), ("OTHER", "other"))
    s = q1(conn, "SELECT receipt_accounts FROM fin_settings WHERE legal_entity_id=%s", (entity_id,)) or {}
    bank_id = receipt_account(s, acct_key)
    if not bank_id:
        raise FinError("MAPPING_MISSING", f"No bank/cash account is set for {method} payments (Setup > Settings)")
    return bank_id


def _receipt_method(method: str) -> str:
    from src.fin.integrations import PAYMENT_METHOD
    return PAYMENT_METHOD.get((method or "").lower(), ("OTHER", "other"))[0]


def correct_method(conn, ctx, receipt_id: str, method: str) -> Optional[Dict[str, Any]]:
    """The money came in another way than was recorded (a transfer kept as cash): the same receipt, in the right account.
    The books reverse the entry and post it again to the account that received it."""
    from src.fin import audit, posting
    from src.fin.db import ex
    r = q1(conn, "SELECT * FROM fin_customer_receipts WHERE id::text = %s AND legal_entity_id = %s FOR UPDATE", (str(receipt_id), ctx.entity_id))
    if not r:
        return None
    if r["status"] != "POSTED":
        raise FinError("INVALID_STATE_TRANSITION", "This receipt is void")
    if r.get("source_type") == "HOPE_CARD":
        raise FinError("INVALID_STATE_TRANSITION", "This is a Hope card balance brought over: no money was received, so it has no payment method")
    bank_id, new = _bank_account_for_method(conn, ctx.entity_id, method), _receipt_method(method)
    journal = r["journal_id"]
    if str(bank_id) != str(r["bank_account_id"]) and journal:
        gl = {str(b["id"]): b["gl_account_id"] for b in q(conn, "SELECT id, gl_account_id FROM fin_bank_accounts WHERE id::text = ANY(%s)",
                                                           ([str(bank_id), str(r["bank_account_id"])],))}
        was, now = gl[str(r["bank_account_id"])], gl[str(bank_id)]
        lines = [{**x, "account_id": now if str(x["account_id"]) == str(was) and x["debit"] else x["account_id"]} for x in posting._lines_of(conn, journal)]
        rev = posting.reverse(conn, ctx, str(journal), reason=f"Receipt {r['receipt_number']}: paid by {new.lower()}, not {str(r['method']).lower()}", allow_system=True)
        journal = posting.post_system(conn, ctx, event_type="CUSTOMER_PAYMENT_RECEIVED", journal_date=r["receipt_date"], lines=lines,
                                      description=f"Receipt {r['receipt_number']}, payment method corrected to {new.lower()}", source_type="CUSTOMER_RECEIPT",
                                      source_id=r["id"], source_ref=r["receipt_number"], idempotency_key=f"RECEIPT_METHOD:{r['id']}:{rev['id']}")["id"]
    ex(conn, "UPDATE fin_customer_receipts SET method = %s, bank_account_id = %s, journal_id = %s WHERE id = %s", (new, bank_id, journal, r["id"]))
    audit.record(conn, ctx, "RECEIPT_METHOD_CORRECTED", "customer_receipt", r["id"], ref=r["receipt_number"], metadata={"from": r["method"], "to": new})
    return {"receipt_number": r["receipt_number"], "from": r["method"], "to": new}


def topup(conn, ctx, patient_id: Any, amount: Any, method: str = "cash",
          reference: Optional[str] = None, notes: Optional[str] = None,
          on: Optional[dt.date] = None, confirmed: bool = False) -> Dict[str, Any]:
    """Load money onto the patient's card: an on-account receipt (advance credit)."""
    amt = money(amount)
    if amt <= 0:
        raise invalid("Top-up amount must be positive")
    from src.fin import cheques
    from src.fin.errors import invalid
    why = cheques.problem(conn, method, reference, patient_id, confirmed)
    if why:
        raise invalid(why)
    cid = customer_id_for(conn, patient_id)
    bank_id = _bank_account_for_method(conn, ctx.entity_id, method)
    receipt = sales.create_receipt(conn, ctx, {
        "customer_id": cid,
        "receipt_date": on or dt.date.today(),
        "method": _receipt_method(method),
        "bank_account_id": bank_id,
        "amount": amt,
        "reference": reference,
        "notes": notes or "Patient card top-up",
        "allocations": [],                 # on-account: the whole amount becomes the patient's credit
        "confirm_duplicate": True,
        "source_type": "WALLET_TOPUP",
        "source_id": f"wallet-{patient_id}-{dt.datetime.utcnow().timestamp()}",
    })
    return {"receipt": receipt, "balance": str(balance(conn, ctx.entity_id, patient_id))}


def carry_over(conn, ctx, patient_id: Any, amount: Any, note: str) -> Dict[str, Any]:
    """Money a patient still had on their Hope card, confirmed by staff (client, 30 Dec 2026), put on the Roy card: an
    on-account receipt like a top-up, but against opening balance equity, as no money is received today. It is not in
    the cashier's day (source HOPE_CARD), and voiding the receipt takes it off again."""
    amt = money(amount)
    if amt <= 0:
        raise invalid("The amount must be more than nothing")
    from src.fin import rules
    obe = rules.account(conn, ctx.entity_id, "OPENING_BALANCE_EQUITY")
    try:
        bank_id = _bank_account_for_method(conn, ctx.entity_id, "other")
    except FinError:
        row = q1(conn, "SELECT id FROM fin_bank_accounts WHERE legal_entity_id = %s ORDER BY id LIMIT 1", (ctx.entity_id,))
        if not row:
            raise
        bank_id = row["id"]
    receipt = sales.create_receipt(conn, ctx, {
        "customer_id": customer_id_for(conn, patient_id), "receipt_date": dt.date.today(), "method": "OTHER",
        "bank_account_id": bank_id, "debit_account_id": obe["id"], "amount": amt, "reference": None,
        "notes": note[:500], "allocations": [], "source_type": "HOPE_CARD", "source_id": f"hope-card-{patient_id}",
    })
    return {"receipt": receipt, "balance": str(balance(conn, ctx.entity_id, patient_id))}


def apply_to_invoice(conn, ctx, *, patient_id: Any, invoice: Dict[str, Any], amount: Any,
                     ref: Optional[str] = None) -> Decimal:
    """Pay a bill from the card: allocate the patient's unapplied credit (oldest first)
    to the invoice. Moves money within AR only — no new cash entry."""
    remaining = money(amount)
    if remaining <= 0:
        return ZERO
    cid = invoice["customer_id"]
    receipts = q(conn, """SELECT id, (amount + wht_amount - amount_allocated) AS unapplied
                          FROM fin_customer_receipts
                          WHERE legal_entity_id=%s AND customer_id=%s AND status='POSTED'
                            AND (amount + wht_amount - amount_allocated) > 0
                          ORDER BY receipt_date, id""", (ctx.entity_id, cid))
    applied = ZERO
    for r in receipts:
        if remaining <= 0:
            break
        take = min(money(r["unapplied"]), remaining)
        if take <= 0:
            continue
        sales.allocate_receipt(conn, ctx, str(r["id"]),
                               [{"invoice_id": str(invoice["id"]), "amount": str(take)}])
        applied += take
        remaining -= take
    return applied


def credit_from_bill(conn, ctx, bill_id: Any, amount: Any) -> Decimal:
    """Money paid for a service not given goes on the card (client, 28 Dec 2026). The bill's reduction made a credit note
    the paid invoice could not use: it now settles the invoice in place of that much of the money paid, so the money is
    the patient's unapplied credit again, which is the card. No cash moves."""
    inv = q1(conn, """SELECT * FROM fin_sales_invoices WHERE legal_entity_id=%s AND source_type='BILLING' AND source_id=%s
                      AND status <> 'VOID'""", (ctx.entity_id, str(bill_id)))
    left, moved = money(amount), ZERO
    if not inv or left <= 0:
        return ZERO
    for cn in q(conn, """SELECT id, total - amount_settled AS open FROM fin_credit_notes WHERE legal_entity_id=%s AND invoice_id=%s
                         AND status='POSTED' AND total - amount_settled > 0 ORDER BY created_at, id""", (ctx.entity_id, inv["id"])):
        if left <= 0:
            break
        freed = sales.release_receipts(conn, ctx, str(inv["id"]), min(money(cn["open"]), left))
        if freed <= 0:
            break
        sales.allocate_credit_note(conn, ctx, str(cn["id"]), [{"invoice_id": str(inv["id"]), "amount": str(freed)}])
        moved += freed
        left -= freed
    return moved
