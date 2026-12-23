"""Cheques taken at the till (client, 23 Dec 2026).

A cheque payment keeps the cheque number in its reference, with the bank on the cheque after a dot ("001234 · GTBank").
The number is required. The same cheque already taken for another patient is refused unless the cashier confirms that
one cheque pays for more than one patient; for the same patient it is allowed (one cheque over several bills). A bounced
cheque is a voided receipt, and its number can then be used again.
"""
from __future__ import annotations

from typing import Any, Optional

from src.fin.db import q1


def number(reference: Optional[str]) -> str:
    return (reference or "").split("·")[0].strip()


def used_elsewhere(conn, reference: Optional[str], patient_id: Any) -> Optional[str]:
    """The receipt that already holds this cheque for another patient, if any."""
    n = number(reference)
    if not n:
        return None
    row = q1(conn, """SELECT COALESCE(receipt_number, 'PAY-' || id) AS r FROM royan_payments
                      WHERE payment_method = 'cheque' AND COALESCE(status, 'posted') <> 'void' AND patient_id::text <> %s::text
                        AND lower(trim(split_part(COALESCE(reference, ''), '·', 1))) = lower(%s) LIMIT 1""", (str(patient_id), n))
    if row:
        return row["r"]
    row = q1(conn, """SELECT r.receipt_number AS r FROM fin_customer_receipts r
                      LEFT JOIN fin_customers c ON c.id = r.customer_id
                      WHERE r.method = 'CHEQUE' AND r.status <> 'VOID' AND COALESCE(r.source_type, '') = 'WALLET_TOPUP'
                        AND COALESCE(c.patient_id::text, '') <> %s::text
                        AND lower(trim(split_part(COALESCE(r.reference, ''), '·', 1))) = lower(%s) LIMIT 1""", (str(patient_id), n))
    return row["r"] if row else None


def problem(conn, method: Optional[str], reference: Optional[str], patient_id: Any, confirmed: bool = False) -> Optional[str]:
    """Why this cheque cannot be taken as it is, or None."""
    if (method or "").lower() != "cheque":
        return None
    n = number(reference)
    if not n:
        return "Write the cheque number."
    if not confirmed:
        r = used_elsewhere(conn, reference, patient_id)
        if r:
            return (f"Cheque {n} was already taken for another patient on receipt {r}. If this one cheque pays for both, "
                    "confirm it; if the cheque bounced, void that receipt first.")
    return None
