"""Supplier invoices recorded where stock is received (item 6.1; rec 160, walkthrough).

A store reorder or a pharmacy delivery is received with the supplier's invoice: number, date, amount, supplier and a
scan or photo. One record per invoice (royan_supplier_invoices), whatever happens in the books:

  * the receipt went into the books (DR stock / CR goods-received-not-invoiced) and the supplier is on file
    -> the supplier bill is posted at once and appears in Purchases & Payables and the supplier ledger:
         DR GRNI  quantity x unit cost        (clears the receipt)
         DR purchase expense  the rest        (delivery, tax or other charges on the invoice, if any)
         CR accounts payable  invoice amount
  * otherwise (the store is not in the books yet, the supplier isn't on file, or the receipt posting didn't go through)
    -> the invoice waits for Finance as AWAITING_FINANCE, file included, so it is never keyed in twice or lost.
"""
from __future__ import annotations

import datetime as dt
import re
from decimal import Decimal
from typing import Any, Dict, List, Optional

import psycopg2

from src.fin import rules
from src.fin.db import ex, money, q, q1
from src.fin.errors import FinError, invalid, not_found

MAX_FILE = 10 * 1024 * 1024
FILE_TYPES = {"application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
              "image/heic": ".heic", "image/heif": ".heif"}


def _norm(n: str) -> str:
    return re.sub(r"[^0-9a-z]", "", (n or "").lower())


def check(conn, *, supplier_id: Optional[str], supplier_name: Optional[str], invoice_number: Optional[str],
          amount: Any, goods_value: Optional[Decimal]) -> Dict[str, Any]:
    """Validate an invoice before anything is received, so a mistake stops the whole receipt."""
    inv_no = (invoice_number or "").strip()
    if not inv_no:
        raise invalid("Enter the supplier's invoice number")
    name = (supplier_name or "").strip()
    if supplier_id:
        s = q1(conn, "SELECT id, name FROM suppliers WHERE id=%s", (str(supplier_id),))
        if not s:
            raise not_found("Supplier", supplier_id)
        name = s["name"]
    if not name:
        raise invalid("Choose the supplier the invoice is from")
    amt = money(amount) if amount not in (None, "") else (money(goods_value) if goods_value else None)
    if not amt or amt <= 0:
        raise invalid("Enter the invoice amount")
    if goods_value is not None and amt < money(goods_value) - Decimal("1"):
        raise invalid(f"The invoice amount (N{amt:,.2f}) is less than the stock received at its unit cost "
                      f"(N{money(goods_value):,.2f}) - check the quantity, unit cost and amount")
    dup = q1(conn, """SELECT id, department FROM royan_supplier_invoices
                      WHERE lower(supplier_name)=lower(%s)
                        AND lower(regexp_replace(invoice_number, '[^[:alnum:]]', '', 'g'))=%s""", (name, _norm(inv_no)))
    if dup:
        raise FinError("DUPLICATE_INVOICE", f"{name} invoice {inv_no} has already been recorded ({dup['department'].title()})")
    return {"supplier_id": str(supplier_id) if supplier_id else None, "supplier_name": name, "invoice_number": inv_no,
            "amount": amt}


def record(conn, ctx, *, department: str, source_type: str, source_id: str, checked: Dict[str, Any],
           invoice_date: Optional[dt.date], goods_value: Optional[Decimal], receipt_in_books: bool,
           item_summary: str) -> Dict[str, Any]:
    """Save the invoice and, when the receipt is in the books and the supplier is on file, post the bill."""
    on = invoice_date or dt.date.today()
    bill_id = bill_number = None
    note = None
    if receipt_in_books and checked["supplier_id"] and goods_value:
        from src.fin import purchases
        grni = rules.account(conn, ctx.entity_id, "GOODS_RECEIVED_NOT_INVOICED")
        lines: List[Dict[str, Any]] = [{"line_type": "EXPENSE", "account_id": str(grni["id"]), "quantity": 1,
                                        "unit_cost": money(goods_value), "description": item_summary}]
        extra = checked["amount"] - money(goods_value)
        if extra > 0:
            lines.append({"line_type": "EXPENSE", "quantity": 1, "unit_cost": extra,
                          "description": "Other charges on the invoice (delivery, tax or similar)"})
        bill = purchases.create_bill(conn, ctx, {"supplier_id": checked["supplier_id"],
                                                 "supplier_invoice_number": checked["invoice_number"],
                                                 "bill_date": on, "lines": lines,
                                                 "notes": f"Recorded at receipt: {department.title()} ({source_type.lower()} {source_id})"})
        bill_id, bill_number = bill["id"], bill.get("bill_number")
    elif not checked["supplier_id"]:
        note = "The supplier is not on the supplier list - Finance adds them and enters the bill"
    elif not receipt_in_books:
        note = "This store is not in the books yet - Finance enters the bill"
    try:
        with conn.cursor() as cur:
            cur.execute("SAVEPOINT sinv")
        row = q1(conn, """INSERT INTO royan_supplier_invoices (department, source_type, source_id, supplier_id, supplier_name,
                          invoice_number, invoice_date, amount, goods_value, bill_id, status, status_note, item_summary, created_by)
                          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                 (department, source_type, str(source_id), checked["supplier_id"], checked["supplier_name"],
                  checked["invoice_number"], on, checked["amount"], money(goods_value) if goods_value else None, bill_id,
                  "BILLED" if bill_id else "AWAITING_FINANCE", note, item_summary[:300], ctx.actor_name or ctx.actor_id))
        with conn.cursor() as cur:
            cur.execute("RELEASE SAVEPOINT sinv")
    except psycopg2.errors.UniqueViolation:
        with conn.cursor() as cur:
            cur.execute("ROLLBACK TO SAVEPOINT sinv")
        raise FinError("DUPLICATE_INVOICE", f"{checked['supplier_name']} invoice {checked['invoice_number']} has already been recorded")
    return {"invoice_id": row["id"], "bill_id": bill_id, "bill_number": bill_number,
            "status": "BILLED" if bill_id else "AWAITING_FINANCE", "status_note": note}


def add_file(conn, invoice_id: int, filename: str, content_type: str, data: bytes, actor: str) -> Dict[str, Any]:
    if not q1(conn, "SELECT 1 AS x FROM royan_supplier_invoices WHERE id=%s", (invoice_id,)):
        raise not_found("Supplier invoice", invoice_id)
    ctype = (content_type or "").lower().split(";")[0].strip()
    if ctype not in FILE_TYPES:
        raise invalid("Attach a PDF or a photo (JPG, PNG, WEBP or HEIC)")
    if not data:
        raise invalid("The file is empty")
    if len(data) > MAX_FILE:
        raise invalid("The file is larger than 10 MB - take the photo again at a lower size, or scan to PDF")
    n = q1(conn, "SELECT count(*) AS n FROM royan_supplier_invoice_files WHERE invoice_id=%s", (invoice_id,))["n"]
    if n >= 10:
        raise invalid("At most 10 files per invoice")
    name = re.sub(r"[^\w.\- ]", "_", (filename or "invoice").strip())[:120] or "invoice"
    r = q1(conn, """INSERT INTO royan_supplier_invoice_files (invoice_id, filename, content_type, size_bytes, content, uploaded_by)
                    VALUES (%s,%s,%s,%s,%s,%s) RETURNING id, filename, content_type, size_bytes, created_at""",
           (invoice_id, name, ctype, len(data), psycopg2.Binary(data), actor))
    return r


def get_file(conn, invoice_id: int, file_id: int) -> Dict[str, Any]:
    r = q1(conn, """SELECT filename, content_type, content FROM royan_supplier_invoice_files
                    WHERE id=%s AND invoice_id=%s""", (file_id, invoice_id))
    if not r:
        raise not_found("Invoice file", file_id)
    return r


def _files(conn, ids: List[int]) -> Dict[int, List[Dict[str, Any]]]:
    out: Dict[int, List[Dict[str, Any]]] = {}
    if ids:
        for f in q(conn, """SELECT id, invoice_id, filename, content_type, size_bytes, created_at FROM royan_supplier_invoice_files
                            WHERE invoice_id = ANY(%s) ORDER BY id""", (ids,)):
            out.setdefault(f["invoice_id"], []).append(f)
    return out


def list_invoices(conn, *, status: Optional[str] = None, department: Optional[str] = None, bill_id: Optional[str] = None,
                  limit: int = 200) -> List[Dict[str, Any]]:
    w, a = ["true"], []
    if status:
        w.append("i.status=%s"); a.append(status.upper())
    if department:
        w.append("i.department=%s"); a.append(department.upper())
    if bill_id:
        w.append("i.bill_id=%s"); a.append(bill_id)
    rows = q(conn, f"""SELECT i.*, b.bill_number FROM royan_supplier_invoices i
                       LEFT JOIN fin_supplier_bills b ON b.id = i.bill_id
                       WHERE {' AND '.join(w)} ORDER BY i.created_at DESC LIMIT %s""", a + [limit])
    files = _files(conn, [r["id"] for r in rows])
    for r in rows:
        r["files"] = files.get(r["id"], [])
    return rows


def link_bill(conn, ctx, invoice_id: int, bill_number: str) -> Dict[str, Any]:
    """Finance entered the bill themselves (store not in the books, new supplier): link it, so the invoice is closed."""
    ctx.require("payables.bill.create")
    b = q1(conn, "SELECT id FROM fin_supplier_bills WHERE legal_entity_id=%s AND upper(bill_number)=upper(%s) AND status<>'VOID'",
           (ctx.entity_id, (bill_number or "").strip()))
    if not b:
        raise not_found("Bill", bill_number)
    ex(conn, "UPDATE royan_supplier_invoices SET bill_id=%s, status='BILLED', status_note=NULL WHERE id=%s", (b["id"], invoice_id))
    return {"ok": True}
