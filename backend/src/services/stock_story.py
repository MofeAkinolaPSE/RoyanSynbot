"""The story behind one delivery or one order (Procurement & Stores › By store, item 6.2).

    delivery("hope:GRN/26-17496")   a Hope goods-received note: its lines, the supplier, the money, and where the stock went
    delivery("batch:123")           a batch received in this system (pharmacy), with its supplier invoice / bill
    delivery("move:45")             stock received into a department store, and every move since
    order("pharmacy", 12) / order("store", 7)   one stock order from request to receipt, linked to its delivery

Where the pharmacy's stock went:
  * batches received here are traced exactly: every dispensing names the batch it came from (FEFO deduction);
  * Hope did not record which delivery a dispensing came from (its batch code is the product code), so for a Hope
    delivery the story shows the first units of that drug dispensed after the delivery arrived, up to the quantity
    delivered (first in, first out). The page says it is an estimate.
The payer of a dispensing is the visit's payer for this system's dispensings, and the payer on Hope's bill for that
patient that day for Hope's. Cost is the delivery's unit cost; revenue is the price charged on the dispensing.
"""
from __future__ import annotations

import datetime as dt
import re
from collections import defaultdict
from typing import Any, Dict, List, Optional

from src.fin.db import q, q1, tx

PAYER_LABEL = {"HMO": "HMO", "CORPORATE": "Corporate", "PRIVATE": "Private", "STAFF": "Staff (RHS)", "INTERNAL": "Internal",
               "UNKNOWN": "Not recorded"}
PATIENT_ROWS = 60


class StoryError(LookupError):
    pass


def _f(v: Any) -> float:
    return float(v or 0)


def _payer_key(v: Optional[str]) -> str:
    v = (v or "").upper()
    return {"SELF": "PRIVATE", "CASH": "PRIVATE", "RHS": "STAFF"}.get(v, v) if v else "UNKNOWN"


# ---------------------------------------------------------------------------
# Dispensings for a line, with patient and payer
# ---------------------------------------------------------------------------

_DISP_COLS = """d.id, d.patient_id, d.dispensed_at, d.quantity_dispensed AS qty, d.unit_cost AS price, d.batch_id,
                p.mrn, trim(concat_ws(' ', p.first_name, p.last_name)) AS patient,
                e.department, e.payer_type AS visit_payer, hh.name AS visit_hmo,
                hc.payer_type AS hope_payer_type, hc.payer AS hope_payer"""

_DISP_JOINS = """LEFT JOIN royan_patients p ON p.id = d.patient_id
                 LEFT JOIN royan_prescriptions rx ON rx.id = d.prescription_id
                 LEFT JOIN royan_encounters e ON e.id = rx.encounter_id
                 LEFT JOIN royan_hmos hh ON hh.id = e.payer_hmo_id
                 LEFT JOIN LATERAL (SELECT c.payer_type, c.payer FROM fin_v_hope_charges c
                                    WHERE d.external_source IS NOT NULL AND c.patient_id = d.patient_id
                                      AND c.charge_date = d.dispensed_at::date
                                    ORDER BY (c.category ILIKE '%%pharm%%' OR c.category ILIKE '%%drug%%') DESC, c.id LIMIT 1) hc ON true"""


def _exact(conn, batch_id: int) -> List[Dict[str, Any]]:
    return q(conn, f"""SELECT {_DISP_COLS}, d.quantity_dispensed AS used FROM royan_dispensing d {_DISP_JOINS}
                       WHERE d.batch_id = %s ORDER BY d.dispensed_at, d.id""", (batch_id,))


def _estimate(conn, formulary_id: int, since: dt.date, quantity: float) -> List[Dict[str, Any]]:
    """The first `quantity` units of the drug dispensed on or after `since` (first in, first out)."""
    return q(conn, f"""
        WITH w AS (
            SELECT d.id, d.quantity_dispensed AS q,
                   SUM(d.quantity_dispensed) OVER (ORDER BY d.dispensed_at, d.id) AS cum
            FROM royan_dispensing d
            WHERE d.formulary_id = %(f)s AND d.dispensed_at >= %(s)s::date AND d.dispensed_at < %(s)s::date + 730
              AND d.quantity_dispensed > 0),
        pick AS (SELECT id, LEAST(cum, %(n)s) - (cum - q) AS used FROM w WHERE cum - q < %(n)s)
        SELECT {_DISP_COLS}, pick.used FROM pick JOIN royan_dispensing d ON d.id = pick.id {_DISP_JOINS}
        ORDER BY d.dispensed_at, d.id""", {"f": formulary_id, "s": since, "n": quantity})


def _went(lines: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Roll each line's dispensings up into the story: who got it, which payer, which department, cost and revenue."""
    by_payer: Dict[str, Dict[str, Any]] = defaultdict(lambda: {"qty": 0.0, "cost": 0.0, "revenue": 0.0, "patients": set()})
    by_dept: Dict[str, Dict[str, Any]] = defaultdict(lambda: {"qty": 0.0, "cost": 0.0, "revenue": 0.0})
    by_month: Dict[str, float] = defaultdict(float)
    patients: List[Dict[str, Any]] = []
    all_patients = set()
    first = last = None
    for ln in lines:
        cost = _f(ln["unit_cost"])
        ln.update({"used": 0.0, "cost_used": 0.0, "revenue": 0.0, "patients": 0, "first_out": None, "last_out": None})
        pset = set()
        for d in ln.pop("_disp"):
            used = _f(d["used"])
            if used <= 0:
                continue
            price = _f(d["price"])
            pk = _payer_key(d["visit_payer"] or d["hope_payer_type"])
            payer_name = d["visit_hmo"] or d["hope_payer"] or PAYER_LABEL.get(pk, pk)
            when = d["dispensed_at"]
            ln["used"] += used
            ln["cost_used"] += used * cost
            ln["revenue"] += used * price
            pset.add(d["patient_id"]); all_patients.add(d["patient_id"])
            ln["first_out"] = ln["first_out"] or when
            ln["last_out"] = when
            first = min(first, when) if first else when
            last = max(last, when) if last else when
            bp = by_payer[pk]; bp["qty"] += used; bp["cost"] += used * cost; bp["revenue"] += used * price; bp["patients"].add(d["patient_id"])
            dept = (d["department"] or "Outpatient pharmacy").title()
            bd = by_dept[dept]; bd["qty"] += used; bd["cost"] += used * cost; bd["revenue"] += used * price
            by_month[when.strftime("%Y-%m")] += used
            patients.append({"patient_id": d["patient_id"], "mrn": d["mrn"], "patient": d["patient"] or "Unknown patient",
                             "date": when, "drug": ln["item"], "qty": used, "price": price, "revenue": round(used * price, 2),
                             "cost": round(used * cost, 2), "payer_type": pk, "payer_label": PAYER_LABEL.get(pk, pk),
                             "payer": payer_name, "department": dept})
        ln["patients"] = len(pset)
        ln["left"] = max(_f(ln["quantity"]) - ln["used"], 0.0)
        for k in ("used", "cost_used", "revenue", "left"):
            ln[k] = round(ln[k], 2)
    patients.sort(key=lambda r: r["date"], reverse=True)
    tot_cost = sum(_f(ln["amount"]) for ln in lines)
    used_cost = sum(ln["cost_used"] for ln in lines)
    revenue = sum(ln["revenue"] for ln in lines)
    return {
        "totals": {"cost": round(tot_cost, 2), "used_cost": round(used_cost, 2), "revenue": round(revenue, 2),
                   "margin": round(revenue - used_cost, 2), "left_cost": round(sum(ln["left"] * _f(ln["unit_cost"]) for ln in lines), 2),
                   "qty": sum(_f(ln["quantity"]) for ln in lines), "used": round(sum(ln["used"] for ln in lines), 2),
                   "patients": len(all_patients), "dispensings": len(patients), "first_out": first, "last_out": last},
        "by_payer": sorted([{"payer_type": k, "label": PAYER_LABEL.get(k, k), "qty": round(v["qty"], 2), "cost": round(v["cost"], 2),
                             "revenue": round(v["revenue"], 2), "patients": len(v["patients"])} for k, v in by_payer.items()],
                           key=lambda r: -r["cost"]),
        "by_department": sorted([{"department": k, **{x: round(y, 2) for x, y in v.items()}} for k, v in by_dept.items()],
                                key=lambda r: -r["cost"]),
        "by_month": [{"month": k, "qty": round(v, 2)} for k, v in sorted(by_month.items())],
        "patients": patients[:PATIENT_ROWS],
        "patients_more": max(len(patients) - PATIENT_ROWS, 0),
    }


def _supplier(conn, supplier_id: Optional[str], name: Optional[str], on: Optional[dt.date]) -> Optional[Dict[str, Any]]:
    if not supplier_id and not name:
        return None
    s = q1(conn, """SELECT id::text AS id, name, contact_name, phone, contact_email, payment_terms FROM suppliers
                    WHERE (%s::uuid IS NOT NULL AND id=%s::uuid) OR (%s::uuid IS NULL AND lower(name)=lower(%s)) LIMIT 1""",
           (supplier_id, supplier_id, supplier_id, name or ""))
    sid = (s or {}).get("id")
    if not sid:
        return {"name": name, "on_file": False}
    h = q1(conn, """SELECT COUNT(DISTINCT grn_number) AS deliveries, SUM(amount) AS spend, MIN(received_date) AS since
                    FROM fin_hist_purchase_lines WHERE supplier_id=%s AND received_date > %s::date - 365 AND received_date <= %s""",
           (sid, on or dt.date.today(), on or dt.date.today()))
    owe = q1(conn, """SELECT COALESCE(SUM(total - amount_settled),0) AS owed,
                             COALESCE(SUM(total - amount_settled) FILTER (WHERE due_date < current_date),0) AS overdue
                      FROM fin_supplier_bills WHERE supplier_id=%s AND status IN ('POSTED','PARTIALLY_PAID')""", (sid,))
    return {**s, "on_file": True, "deliveries_12m": int(h["deliveries"] or 0), "spend_12m": round(_f(h["spend"]), 2),
            "owed": round(_f(owe["owed"]), 2), "overdue": round(_f(owe["overdue"]), 2)}


def _bill(conn, supplier_id: Optional[str], invoice_number: Optional[str], bill_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    if bill_id:
        b = q1(conn, "SELECT * FROM fin_supplier_bills WHERE id=%s", (bill_id,))
    elif supplier_id and invoice_number:
        b = q1(conn, """SELECT * FROM fin_supplier_bills WHERE supplier_id=%s AND lower(supplier_invoice_number)=lower(%s)
                        ORDER BY created_at DESC LIMIT 1""", (supplier_id, invoice_number))
    else:
        b = None
    if not b:
        return None
    return {"bill_number": b["bill_number"], "status": b["status"], "total": _f(b["total"]), "paid": _f(b["amount_settled"]),
            "due_date": b["due_date"], "bill_date": b["bill_date"], "balance": round(_f(b["total"]) - _f(b["amount_settled"]), 2)}


def _flags(conn, refs: List[str]) -> List[Dict[str, Any]]:
    return q(conn, """SELECT id, kind, title, message, severity FROM royan_data_flags WHERE status='OPEN' AND ref = ANY(%s)
                      ORDER BY first_seen""", (refs,))


# ---------------------------------------------------------------------------
# Deliveries
# ---------------------------------------------------------------------------

def _hope(conn, grn: str) -> Dict[str, Any]:
    rows = q(conn, """SELECT h.*, b.id AS batch_id, b.formulary_id, b.quantity_on_hand, b.expiry_date AS batch_expiry,
                             COALESCE(f.generic_name, f.brand_name, h.description) AS item, f.code
                      FROM fin_hist_purchase_lines h
                      LEFT JOIN royan_inventory_batches b ON b.external_id = 'po_item:' || h.source_line_id
                      LEFT JOIN royan_drug_formulary f ON f.id = b.formulary_id
                      WHERE h.grn_number = %s ORDER BY h.amount DESC NULLS LAST""", (grn,))
    if not rows:
        raise StoryError(f"Delivery {grn} was not found")
    h0 = rows[0]
    lines = []
    for r in rows:
        ln = {"item": r["item"], "code": r["code"] or r["sku"], "formulary_id": r["formulary_id"], "batch_id": r["batch_id"],
              "batch_number": r["batch_number"], "expiry_date": r["expiry_date"], "quantity": _f(r["quantity"]),
              "unit_cost": _f(r["unit_cost"]), "amount": _f(r["amount"]), "on_shelf": _f(r["quantity_on_hand"]),
              "expired_on_arrival": bool(r["expiry_date"] and r["received_date"] and r["expiry_date"] < r["received_date"])}
        ln["_disp"] = (_estimate(conn, r["formulary_id"], r["received_date"], _f(r["quantity"]))
                       if r["formulary_id"] and r["received_date"] and r["received_date"] <= dt.date.today() and _f(r["quantity"]) > 0 else [])
        lines.append(ln)
    story = _went(lines)
    refs = [f"hope:{grn}"] + [f"batch:{ln['batch_id']}" for ln in lines if ln["batch_id"]]
    return {"kind": "pharmacy_delivery", "ref": f"hope:{grn}", "store": "PHARMACY", "store_name": "Pharmacy", "source": "Hope",
            "title": f"Delivery {grn}", "date": h0["received_date"], "grn_number": grn, "po_number": h0["po_number"],
            "invoice_number": h0["supplier_invoice"], "supplier": _supplier(conn, h0["supplier_id"] and str(h0["supplier_id"]), h0["supplier_name"], h0["received_date"]),
            "bill": _bill(conn, h0["supplier_id"] and str(h0["supplier_id"]), h0["supplier_invoice"]),
            "books_note": "Delivered before go-live: the supplier was paid through Sage, so there is no supplier bill in Roy Books.",
            "trace": "estimate", "lines": lines, **story, "flags": _flags(conn, refs)}


def _batch(conn, bid: int) -> Dict[str, Any]:
    r = q1(conn, """SELECT b.*, COALESCE(f.generic_name, f.brand_name, f.code) AS item, f.code,
                           i.id AS invoice_id, i.invoice_number, i.invoice_date, i.amount AS invoice_amount, i.status AS invoice_status,
                           i.status_note, i.supplier_id::text AS inv_supplier_id, i.supplier_name AS inv_supplier, i.bill_id,
                           h.grn_number
                    FROM royan_inventory_batches b
                    LEFT JOIN royan_drug_formulary f ON f.id = b.formulary_id
                    LEFT JOIN royan_supplier_invoices i ON i.source_type='PHARMACY_BATCH' AND i.source_id = b.id::text
                    LEFT JOIN fin_hist_purchase_lines h ON b.external_id = 'po_item:' || h.source_line_id
                    WHERE b.id = %s""", (bid,))
    if not r:
        raise StoryError(f"Batch {bid} was not found")
    if r["grn_number"]:
        return _hope(conn, r["grn_number"])
    ln = {"item": r["item"], "code": r["code"], "formulary_id": r["formulary_id"], "batch_id": r["id"], "batch_number": r["batch_number"],
          "expiry_date": r["expiry_date"], "quantity": _f(r["quantity_received"]), "unit_cost": _f(r["unit_cost"]),
          "amount": round(_f(r["quantity_received"]) * _f(r["unit_cost"]), 2), "on_shelf": _f(r["quantity_on_hand"]),
          "expired_on_arrival": bool(r["expiry_date"] and r["expiry_date"] < r["received_at"]), "_disp": _exact(conn, r["id"])}
    story = _went([ln])
    files = q(conn, "SELECT id, filename, content_type FROM royan_supplier_invoice_files WHERE invoice_id=%s ORDER BY id",
              (r["invoice_id"],)) if r["invoice_id"] else []
    sup_id = r["inv_supplier_id"]
    return {"kind": "pharmacy_delivery", "ref": f"batch:{bid}", "store": "PHARMACY", "store_name": "Pharmacy", "source": "Royan",
            "title": f"{r['item']} batch {r['batch_number']}", "date": r["received_at"], "grn_number": None, "po_number": None,
            "invoice_number": r["invoice_number"], "invoice": ({"id": r["invoice_id"], "number": r["invoice_number"], "date": r["invoice_date"],
                                                                 "amount": _f(r["invoice_amount"]), "status": r["invoice_status"],
                                                                 "note": r["status_note"], "files": files} if r["invoice_id"] else None),
            "supplier": _supplier(conn, sup_id, r["inv_supplier"] or r["supplier"], r["received_at"]),
            "bill": _bill(conn, sup_id, r["invoice_number"], r["bill_id"] and str(r["bill_id"])),
            "books_note": None if r["invoice_id"] else "No supplier invoice was entered with this delivery.",
            "received_by": r["created_by"], "trace": "exact", "lines": [ln], **story, "flags": _flags(conn, [f"batch:{bid}"] + ([f"invoice:{r['invoice_id']}"] if r["invoice_id"] else []))}


def _move(conn, mid: int) -> Dict[str, Any]:
    m = q1(conn, """SELECT m.*, d.item_name, d.item_code, d.batch_number, d.expiry_date, d.quantity AS on_shelf, d.in_books,
                           st.name AS store_name
                    FROM royan_department_stock_moves m JOIN royan_department_stock d ON d.id = m.stock_id
                    LEFT JOIN royan_stores st ON st.code = m.department WHERE m.id = %s""", (mid,))
    if not m:
        raise StoryError(f"Receipt {mid} was not found")
    after = q(conn, """SELECT id, move_type, quantity, quantity_after, value, reason, created_by, created_at
                       FROM royan_department_stock_moves WHERE stock_id = %s AND id <> %s ORDER BY created_at, id""", (m["stock_id"], mid))
    reorder = None
    mo = re.search(r"Reorder #(\d+)", m["reason"] or "")
    if mo:
        reorder = q1(conn, """SELECT r.id, r.requested_qty, r.urgency, r.requested_by, r.requested_at, r.received_qty, r.unit_cost,
                                     COALESCE(s.name, r.supplier_name) AS supplier, r.supplier_id::text AS supplier_id, r.bill_id::text AS bill_id,
                                     i.id AS invoice_id, i.invoice_number, i.invoice_date, i.amount AS invoice_amount, i.status AS invoice_status, i.status_note
                              FROM royan_store_reorder_requests r LEFT JOIN suppliers s ON s.id = r.supplier_id
                              LEFT JOIN royan_supplier_invoices i ON i.source_type='STORE_REORDER' AND i.source_id = r.id::text
                              WHERE r.id = %s""", (int(mo.group(1)),))
    used = sum(abs(_f(a["quantity"])) for a in after if a["move_type"] == "ISSUE")
    lost = sum(abs(_f(a["quantity"])) for a in after if a["move_type"] in ("EXPIRED", "DAMAGED", "RETURN_TO_SUPPLIER"))
    unit_cost = _f(m["unit_cost"])
    files = (q(conn, "SELECT id, filename, content_type FROM royan_supplier_invoice_files WHERE invoice_id=%s ORDER BY id",
               (reorder["invoice_id"],)) if reorder and reorder["invoice_id"] else [])
    qty = abs(_f(m["quantity"]))
    by_reason: Dict[str, float] = defaultdict(float)
    for a in after:
        if a["move_type"] == "ISSUE":
            by_reason[(a["reason"] or "Used").strip()] += abs(_f(a["quantity"]))
    return {"kind": "store_delivery", "ref": f"move:{mid}", "store": m["department"], "store_name": m["store_name"] or m["department"].title(),
            "source": "Royan", "title": f"{m['item_name']} into {m['store_name'] or m['department'].title()}", "date": m["created_at"].date(),
            "invoice_number": reorder and reorder["invoice_number"],
            "invoice": ({"id": reorder["invoice_id"], "number": reorder["invoice_number"], "date": reorder["invoice_date"],
                         "amount": _f(reorder["invoice_amount"]), "status": reorder["invoice_status"], "note": reorder["status_note"],
                         "files": files} if reorder and reorder["invoice_id"] else None),
            "supplier": _supplier(conn, reorder and reorder["supplier_id"], reorder and reorder["supplier"], m["created_at"].date()) if reorder else None,
            "bill": _bill(conn, None, None, reorder["bill_id"]) if reorder and reorder["bill_id"] else None,
            "books_note": (None if m["in_books"] else "This store is not in the books: its stock is expensed when bought, so the invoice waits for Finance."),
            "received_by": m["created_by"], "reorder": reorder, "trace": "exact",
            "lines": [{"item": m["item_name"], "code": m["item_code"], "batch_number": m["batch_number"], "expiry_date": m["expiry_date"],
                       "quantity": qty, "unit_cost": unit_cost, "amount": round(_f(m["value"]) or qty * unit_cost, 2),
                       "on_shelf": _f(m["on_shelf"]), "used": used, "left": _f(m["on_shelf"]), "cost_used": round(used * unit_cost, 2),
                       "unit": None}],
            "totals": {"cost": round(_f(m["value"]) or qty * unit_cost, 2), "used_cost": round(used * unit_cost, 2), "used": used,
                       "lost": lost, "left_cost": round(_f(m["on_shelf"]) * unit_cost, 2), "qty": qty},
            "uses": [{"reason": k, "qty": round(v, 2), "cost": round(v * unit_cost, 2)} for k, v in sorted(by_reason.items(), key=lambda x: -x[1])],
            "moves": after, "flags": _flags(conn, [f"move:{mid}"] + ([f"invoice:{reorder['invoice_id']}"] if reorder and reorder["invoice_id"] else []))}


def delivery(ref: str) -> Dict[str, Any]:
    kind, _, key = (ref or "").partition(":")
    with tx() as conn:
        if kind == "hope" and key:
            return _hope(conn, key)
        if kind == "batch" and key.isdigit():
            return _batch(conn, int(key))
        if kind == "move" and key.isdigit():
            return _move(conn, int(key))
    raise StoryError("Unknown delivery")


# ---------------------------------------------------------------------------
# Orders
# ---------------------------------------------------------------------------

def order(kind: str, oid: int) -> Dict[str, Any]:
    with tx() as conn:
        if kind == "pharmacy":
            r = q1(conn, """SELECT r.*, COALESCE(f.generic_name, f.brand_name, r.sku) AS item, s.name AS supplier
                            FROM royan_replenishment_requests r LEFT JOIN royan_drug_formulary f ON f.id=r.formulary_id
                            LEFT JOIN suppliers s ON s.id=r.supplier_id WHERE r.id=%s""", (oid,))
            if not r:
                raise StoryError("Order not found")
            from src.services.stock_orders import _names
            names = _names(conn, [r["created_by"], r["approved_by"], r["ordered_by"]])
            nm = lambda v: names.get(str(v), v if v and len(str(v)) != 36 else None)  # noqa: E731
            steps = [{"step": "Requested", "at": r["created_at"], "by": nm(r["created_by"]),
                      "note": f"{_f(r['requested_qty']):g} {r['unit'] or ''}".strip() + (f" · {r['urgency']}" if r["urgency"] else "")},
                     {"step": "Approved", "at": r["approved_at"], "by": nm(r["approved_by"])},
                     {"step": "Placed with supplier", "at": r["ordered_at"], "by": nm(r["ordered_by"]),
                      "note": (f"{r['supplier']}" + (f", expected {r['expected_date']:%d %b %Y}" if r["expected_date"] else "")) if r["supplier"] else None},
                     {"step": "Received", "at": r["fulfilled_at"], "note": (f"{_f(r['received_qty']):g} via {(r['received_source'] or '').replace('_', ' ')}"
                                                                         if r["fulfilled_at"] else None)}]
            if r["status"] == "cancelled":
                steps.append({"step": "Cancelled", "at": None, "note": r["cancelled_reason"]})
            delivery_ref = None
            if r["fulfilled_at"] and r["received_ref"]:
                b = q1(conn, "SELECT id FROM royan_inventory_batches WHERE formulary_id=%s AND (id::text=%s OR batch_number=%s) ORDER BY id DESC LIMIT 1",
                       (r["formulary_id"], str(r["received_ref"]), str(r["received_ref"])))
                delivery_ref = b and f"batch:{b['id']}"
            return {"kind": "pharmacy", "id": oid, "store": "PHARMACY", "item": r["item"], "status": r["status"], "qty": _f(r["requested_qty"]),
                    "supplier": r["supplier"], "notes": r["notes"], "steps": steps, "delivery_ref": delivery_ref,
                    "overdue": bool(r["status"] == "ordered" and r["expected_date"] and r["expected_date"] < dt.date.today())}
        r = q1(conn, """SELECT r.*, COALESCE(s.name, r.supplier_name) AS supplier, b.bill_number, st.name AS store_name
                        FROM royan_store_reorder_requests r LEFT JOIN suppliers s ON s.id=r.supplier_id
                        LEFT JOIN fin_supplier_bills b ON b.id=r.bill_id LEFT JOIN royan_stores st ON st.code=r.department
                        WHERE r.id=%s""", (oid,))
        if not r:
            raise StoryError("Order not found")
        mv = q1(conn, """SELECT m.id FROM royan_department_stock_moves m WHERE m.department=%s AND m.move_type='RECEIVE'
                         AND m.reason = %s ORDER BY m.id DESC LIMIT 1""", (r["department"], f"Reorder #{oid} received"))
        steps = [{"step": "Requested", "at": r["requested_at"], "by": r["requested_by"],
                  "note": f"{_f(r['requested_qty']):g} {r['unit'] or ''}".strip() + f" · {r['urgency']}"},
                 {"step": "Approved" if r["status"] != "cancelled" else "Cancelled", "at": r["decided_at"] if r["status"] != "received" else None,
                  "by": r["decided_by"] if r["status"] != "received" else None},
                 {"step": "Received", "at": r["received_at"], "by": r["decided_by"] if r["status"] == "received" else None,
                  "note": (f"{_f(r['received_qty']):g} at ₦{_f(r['unit_cost']):,.2f}" + (f" · bill {r['bill_number']}" if r["bill_number"] else ""))
                  if r["received_at"] else None}]
        return {"kind": "store", "id": oid, "store": r["department"], "store_name": r["store_name"], "item": r["item_name"], "status": r["status"],
                "qty": _f(r["requested_qty"]), "supplier": r["supplier"], "notes": r["notes"], "steps": steps,
                "delivery_ref": mv and f"move:{mv['id']}", "overdue": False}
