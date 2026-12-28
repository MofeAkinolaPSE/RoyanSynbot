"""Pharmacy > Sales returns (client, 28 Dec 2026): the register of every drug a patient brought back, what can still come
back (to start a return without opening the prescription), and the second person's check that it really came back.

Recording a return itself stays in prescription_changes.sales_return (stock, bill, Roy Books, audit)."""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from src.db import audit_event
from src.fin.db import q, q1, ex, tx

# the price the patient was charged per unit (what the bill comes down by), else the cost
_UNIT_PRICE = "COALESCE(NULLIF(d.total_cost, 0) / NULLIF(d.quantity_dispensed, 0), d.unit_cost, 0)"


def _names(conn, ids) -> Dict[str, str]:
    ids = [i for i in {str(x) for x in ids if x} if len(i) == 36]
    if not ids:
        return {}
    rows = q(conn, """SELECT u.id::text AS id, COALESCE(s.full_name, u.email) AS name FROM royan_users u
                      LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.id::text = ANY(%s)""", (ids,))
    return {r["id"]: r["name"] for r in rows}


def register(date_from: Optional[str], date_to: Optional[str], search: Optional[str], status: str = "all",
             me: Optional[str] = None, limit: int = 500) -> Dict[str, Any]:
    d_to = date.fromisoformat(date_to) if date_to else date.today()
    d_from = date.fromisoformat(date_from) if date_from else d_to - timedelta(days=30)
    where = ["r.processed_at >= %s", "r.processed_at < %s"]
    args: List[Any] = [d_from, d_to + timedelta(days=1)]
    if search and search.strip():
        s = f"%{search.strip()}%"
        where.append("(d.drug_name ILIKE %s OR p.mrn ILIKE %s OR concat_ws(' ', p.first_name, p.middle_name, p.last_name) ILIKE %s"
                     " OR concat_ws(' ', p.last_name, p.first_name) ILIKE %s)")
        args += [s, s, s, s]
    with tx() as conn:
        rows = q(conn, f"""
            SELECT r.id, r.dispensing_id, r.patient_id, r.quantity_returned, r.reason, r.restocked, r.processed_by,
                   r.processed_at, r.bill_note, r.confirmed_by, r.confirmed_at, r.confirm_note,
                   d.prescription_id, d.drug_name, d.unit, d.batch_number, d.dispensed_at,
                   ROUND(r.quantity_returned * {_UNIT_PRICE}, 2) AS value,
                   p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name
              FROM royan_sales_returns r
              JOIN royan_dispensing d ON d.id = r.dispensing_id
              LEFT JOIN royan_patients p ON p.id = r.patient_id
             WHERE {' AND '.join(where)}
             ORDER BY r.processed_at DESC LIMIT %s""", (*args, limit))
        names = _names(conn, [r["processed_by"] for r in rows] + [r["confirmed_by"] for r in rows])
    out = []
    for r in rows:
        out.append({**r, "quantity_returned": float(r["quantity_returned"]), "value": float(r["value"] or 0),
                    "processed_by_name": names.get(str(r["processed_by"]), r["processed_by"]),
                    "own_check": bool(r["confirmed_by"]) and str(r["confirmed_by"]) == str(r["processed_by"]),
                    "confirmed_by_name": names.get(str(r["confirmed_by"]), r["confirmed_by"]) if r["confirmed_by"] else None})
    totals = {
        "count": len(out),
        "value": round(sum(r["value"] for r in out), 2),
        "restocked": sum(1 for r in out if r["restocked"]),
        "not_restocked": sum(1 for r in out if not r["restocked"]),
        "not_restocked_value": round(sum(r["value"] for r in out if not r["restocked"]), 2),
        "awaiting_check": sum(1 for r in out if not r["confirmed_at"]),
    }
    if status == "awaiting":
        out = [r for r in out if not r["confirmed_at"]]
    elif status == "checked":
        out = [r for r in out if r["confirmed_at"]]
    return {"from": d_from.isoformat(), "to": d_to.isoformat(), "returns": out, "totals": totals}


def returnable(search: str, days: int = 120, limit: int = 40) -> Dict[str, Any]:
    """Drugs given in Roy (not Hope, not a ward drug given shift by shift) that are still with the patient, by patient name,
    MRN or drug: the start of a return from the Sales returns page."""
    s = (search or "").strip()
    if len(s) < 2:
        return {"items": []}
    like = f"%{s}%"
    with tx() as conn:
        rows = q(conn, f"""
            SELECT d.id AS dispensing_id, d.prescription_id, d.drug_name, COALESCE(d.unit, rx.unit) AS unit, d.batch_number,
                   d.dispensed_at, d.quantity_dispensed,
                   COALESCE((SELECT SUM(t.quantity_returned) FROM royan_sales_returns t WHERE t.dispensing_id = d.id), 0) AS returned,
                   ROUND({_UNIT_PRICE}, 2) AS unit_price,
                   p.id AS patient_id, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name
              FROM royan_dispensing d
              JOIN royan_prescriptions rx ON rx.id = d.prescription_id
              LEFT JOIN royan_patients p ON p.id = d.patient_id
             WHERE d.quantity_dispensed > 0 AND rx.external_source IS NULL AND COALESCE(rx.is_open, false) = false
               AND d.dispensed_at >= now() - make_interval(days => %s)
               AND (d.drug_name ILIKE %s OR p.mrn ILIKE %s OR concat_ws(' ', p.first_name, p.middle_name, p.last_name) ILIKE %s
                    OR concat_ws(' ', p.last_name, p.first_name) ILIKE %s)
             ORDER BY d.dispensed_at DESC LIMIT %s""", (days, like, like, like, like, limit * 2))
    items = []
    for r in rows:
        left = float(r["quantity_dispensed"]) - float(r["returned"])
        if left > 1e-9:
            items.append({**r, "quantity_dispensed": float(r["quantity_dispensed"]), "returned": float(r["returned"]),
                          "left": left, "unit_price": float(r["unit_price"] or 0)})
    return {"items": items[:limit]}


CHECKERS = {"admin", "pharmacist"}


def confirm(return_id: int, user: Dict[str, Any], note: Optional[str]) -> Dict[str, Any]:
    """The check that the drug really came back (and is on the shelf if it was put back), by an admin or the pharmacist
    (client, 28 Dec 2026). They may check their own return: they are usually the one who records it. A pharmacy
    technician's return is checked by one of them. Who checked, and whether it was their own return, is kept."""
    me = user.get("sub")
    if not {str(r).lower() for r in user.get("roles") or []} & CHECKERS:
        raise HTTPException(status_code=403, detail="An admin or the pharmacist confirms a sales return")
    with tx() as conn:
        r = q1(conn, "SELECT id, processed_by, confirmed_at FROM royan_sales_returns WHERE id = %s FOR UPDATE", (return_id,))
        if not r:
            raise HTTPException(status_code=404, detail="Sales return not found")
        if r["confirmed_at"]:
            raise HTTPException(status_code=409, detail="This return was already checked")
        own = str(r["processed_by"]) == str(me)
        ex(conn, "UPDATE royan_sales_returns SET confirmed_by = %s, confirmed_at = now(), confirm_note = %s WHERE id = %s",
           (me, (note or "").strip() or None, return_id))
    audit_event("sales_return_confirmed", {"return_id": return_id, "note": note, "own_return": own}, actor_id=me,
                subject_type="sales_return", subject_id=str(return_id))
    return {"ok": True, "own_return": own}
