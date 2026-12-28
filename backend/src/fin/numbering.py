"""Gap-free document numbers per entity and document type.

The UPDATE ... RETURNING takes a row lock, so concurrent postings queue for
the next number instead of colliding; a rolled-back transaction gives its
number back.
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from src.fin.db import q, q1

DEFAULT_PREFIX = {
    "JOURNAL": "JV-",
    "SALES_INVOICE": "SI-",
    "CREDIT_NOTE": "CN-",
    "RECEIPT": "RCP-",
    "REFUND": "RF-",
    "BILL": "BILL-",
    "DEBIT_NOTE": "DN-",
    "SUPPLIER_PAYMENT": "PV-",
    "CASH_VOUCHER": "CV-",
    "INVENTORY": "STK-",
    "STOCK_LOAN": "LN-",
    "RECALL": "RC-",
    "STOCK_COUNT": "SC-",
    "ASSET": "FA-",
    "DEPRECIATION": "DEP-",
    "RECONCILIATION": "REC-",
    "DATA_CORRECTION": "FIX-",
}


def next_number(conn, entity_id: str, doc_type: str) -> str:
    row = q1(conn, """
        INSERT INTO fin_number_sequences (legal_entity_id, doc_type, prefix, next_value)
        VALUES (%s, %s, %s, 2)
        ON CONFLICT (legal_entity_id, doc_type)
        DO UPDATE SET next_value = fin_number_sequences.next_value + 1
        RETURNING prefix, next_value - 1 AS value, pad
    """, (entity_id, doc_type, DEFAULT_PREFIX.get(doc_type, doc_type[:3] + "-")))
    return f"{row['prefix']}{int(row['value']):0{int(row['pad'])}d}"


def next_preview(conn, entity_id: str, doc_type: str) -> str:
    """The number the next document of this type will take (nothing is reserved)."""
    row = q1(conn, "SELECT prefix, next_value, pad FROM fin_number_sequences WHERE legal_entity_id=%s AND doc_type=%s",
             (entity_id, doc_type))
    if not row:
        return f"{DEFAULT_PREFIX.get(doc_type, doc_type[:3] + '-')}{1:06d}"
    return f"{row['prefix']}{int(row['next_value']):0{int(row['pad'])}d}"


def last_invoice(conn, entity_id: str) -> Optional[Dict[str, Any]]:
    """The last invoice raised - in Roy Books (including hospital bills posted to the books) or, before that, Sage -
    so staff know where numbering stands each morning."""
    roy = q1(conn, """SELECT i.invoice_number AS number, i.invoice_date AS date, c.name AS customer, i.total, i.id::text AS id
                      FROM fin_sales_invoices i LEFT JOIN fin_v_customers c ON c.id=i.customer_id
                      WHERE i.legal_entity_id=%s AND i.status NOT IN ('DRAFT') AND i.invoice_number NOT LIKE '%%-VOID%%'
                      ORDER BY i.created_at DESC LIMIT 1""", (entity_id,))
    # The latest hospital bill of this company (incl. the Hope history) - a bill is the hospital's invoice, whether or
    # not it has been posted to the books yet. Sage's register is no longer the reference.
    from src.services import companies
    company = companies.get((q1(conn, "SELECT code FROM fin_legal_entities WHERE id=%s", (entity_id,)) or {}).get("code"))["code"]
    bill = q1(conn, """SELECT b.bill_number AS number, b.billed_at::date AS date, b.subtotal AS total, b.id::text AS id,
                              b.billed_at,
                              NULLIF(trim(COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')), '') AS customer
                       FROM royan_billing b LEFT JOIN royan_patients p ON p.id = b.patient_id
                       WHERE COALESCE(b.entity, royan_main_company()) = %s AND b.voided_at IS NULL AND b.external_source IS NULL
                       ORDER BY b.billed_at DESC NULLS LAST, b.id DESC LIMIT 1""", (company,))
    if not bill and companies.get(company)["is_main"] and q1(conn, "SELECT to_regclass('public.royan_billing_summaries') AS r")["r"]:
        # before the first bill raised here: Hope's last invoice (final_billings), the hospital's own numbering
        bill = q1(conn, """SELECT h.bill_number AS number, h.bill_date::date AS date, h.total_amount AS total,
                                  'h' || h.id::text AS id, h.bill_date AS billed_at,
                                  NULLIF(trim(COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')), '') AS customer
                           FROM royan_billing_summaries h LEFT JOIN royan_patients p ON p.id = h.patient_id
                           WHERE h.bill_number IS NOT NULL ORDER BY h.bill_date DESC, h.id DESC LIMIT 1""")
    if roy and bill and roy.get("date") and bill.get("date") and bill["date"] > roy["date"]:
        roy = None
    if roy:
        return {**roy, "source": "roy"}
    if bill:
        bill.pop("billed_at", None)
        return {**bill, "source": "bill"}
    return None


def next_bill_number_preview(conn, entity_id: str) -> str:
    """The number the next hospital bill of this company will take - RHB-YYYY-nnnnnn (Royan) or SCB-YYYY-nnnnnn
    (Scancare), the same series generate_bill_number() / generate_scancare_bill_number() issue. Nothing is reserved."""
    code = (q1(conn, "SELECT code FROM fin_legal_entities WHERE id=%s", (entity_id,)) or {}).get("code")
    from src.services import companies
    co = companies.get(code)
    if code not in ("RHL", "SCN", "CLF") and co.get("books_code") == code and co.get("bill_prefix"):
        # a company added in Settings › Hospital identity numbers its bills with its own prefix (royan_next_bill_number)
        n = (q1(conn, "SELECT last_no FROM royan_bill_counters WHERE prefix=%s", (co["bill_prefix"],)) or {}).get("last_no") or 0
        y = q1(conn, "SELECT to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYYY') AS y")["y"]
        return f"{co['bill_prefix']}-{y}-{int(n) + 1:06d}"
    seq, prefix = {"SCN": ("scancare_bill_seq", "SCB"), "CLF": ("urology_bill_seq", "URB")}.get(code, ("royan_bill_seq", "RHB"))
    if not q1(conn, "SELECT to_regclass(%s) AS r", (f"public.{seq}",))["r"]:
        return next_preview(conn, entity_id, "SALES_INVOICE")
    s = q1(conn, f"SELECT last_value, is_called, to_char(now(), 'YYYY') AS y FROM public.{seq}")
    n = int(s["last_value"]) + (1 if s["is_called"] else 0)
    return f"{prefix}-{s['y']}-{n:06d}"


def release_if_last(conn, ctx, doc_type: str, number: str, table: str, column: str, row_id: str) -> Optional[str]:
    """A voided document gives its number back when it is the last one issued, so the next document takes it and
    the sequence has no gap. The voided record keeps everything else and is renamed "<number>-VOID" (it stays in
    the audit trail and the registers). A number with later documents after it is not reused - that would leave a
    gap elsewhere. Returns the voided record's new name, or None when the number was not released."""
    from src.fin import audit
    from src.fin.db import ex
    seq = q1(conn, """SELECT prefix, next_value, pad FROM fin_number_sequences WHERE legal_entity_id=%s AND doc_type=%s
                      FOR UPDATE""", (ctx.entity_id, doc_type))
    if not seq:
        return None
    prefix, pad = seq["prefix"] or "", int(seq["pad"] or 0)
    raw = str(number)
    if not raw.startswith(prefix) or not raw[len(prefix):].isdigit():
        return None   # e.g. a hospital bill number: not from this sequence
    value = int(raw[len(prefix):])
    if f"{prefix}{value:0{pad}d}" != raw or int(seq["next_value"]) != value + 1:
        return None   # not the last number issued
    renamed, k = f"{raw}-VOID", 1
    while q1(conn, f"SELECT 1 FROM {table} WHERE {column}=%s AND legal_entity_id=%s", (renamed, ctx.entity_id)):
        k += 1   # the number was voided before
        renamed = f"{raw}-VOID-{k}"
    ex(conn, f"UPDATE {table} SET {column}=%s WHERE id=%s", (renamed, row_id))
    ex(conn, "UPDATE fin_number_sequences SET next_value=%s WHERE legal_entity_id=%s AND doc_type=%s", (value, ctx.entity_id, doc_type))
    audit.record(conn, ctx, "DOCUMENT_NUMBER_RELEASED", table, row_id, ref=raw, metadata={"renamed_to": renamed, "next_number": raw})
    return renamed
