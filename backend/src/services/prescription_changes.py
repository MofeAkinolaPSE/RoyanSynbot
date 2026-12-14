"""The pharmacist corrects a prescription before dispensing (pharmacy meeting, 11 Dec 2026).

"Human error will always come up": the wrong product picked (paracetamol tablet for injection), a strength the pharmacy
does not stock (two bottles of 125mg/5ml for one 250mg/5ml), the wrong dose or quantity. The pharmacist changes what
is given; the doctor's original stays on the prescription (original_order) and every change is kept with who, when
and why (royan_prescription_changes), so stock, bill and claim all show what was actually handed over.

A drug that cannot be given (out of stock) is recorded as not given, with the reason, and comes off the bill.

The bill follows:
  - not billed yet: nothing to do - the cashier bills what the prescription now says;
  - on an unpaid bill: the bill is revised (void and re-raise, as the cashier's "change lines" does);
  - on a paid bill: an extra bill for the difference when it costs more; when it costs less, the difference is
    reported for the cashier to refund or keep as credit.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import HTTPException

from src.constants import TABLE_PRESCRIPTIONS
from src.db import audit_event, db

FIELDS = ("drug_name", "formulary_id", "dosage", "frequency", "duration", "route", "quantity", "unit", "special_instructions")
ROUTES = ("oral", "iv", "im", "sc", "topical", "inhaled", "sublingual", "rectal", "other")


def _snapshot(rx: Dict[str, Any]) -> Dict[str, Any]:
    return {k: (float(rx[k]) if k == "quantity" and rx.get(k) is not None else rx.get(k)) for k in FIELDS}


def _bill_line(prescription_id: int) -> Optional[Dict[str, Any]]:
    from src.fin.db import q1, tx
    with tx() as conn:
        return q1(conn, """SELECT i.id AS item_id, i.billing_id, i.quantity, i.unit_price, i.description,
                                  b.status, b.encounter_id, b.patient_id, b.bill_number, b.discount_status, b.discount,
                                  EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = b.id
                                          AND COALESCE(p.status, 'posted') <> 'void') AS has_payment
                           FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                           WHERE i.source = 'prescription' AND i.source_id = %s AND b.status <> 'void'
                           ORDER BY i.id DESC LIMIT 1""", (str(prescription_id),))


def _price(formulary_id: Any, drug_name: str) -> float:
    from src.fin.db import tx
    from src.services.stage_billing import _drug_price
    with tx() as conn:
        return round(_drug_price(conn, formulary_id, drug_name or ""), 2)


def _follow_bill(rx_id: int, after: Optional[Dict[str, Any]], user: Dict[str, Any], why: str) -> str:
    """Bring the bill in line with the changed (after) or not-given (after=None) prescription; returns what was done."""
    from src.routers.billing_hospital import (BillItemInput, BillReviseRequest, TABLE_BILL_ITEMS, create_coverage_bill,
                                              revise_bill, void_bill, VoidRequest)
    line = _bill_line(rx_id)
    if not line:
        return "Not billed yet - the cashier bills it as changed."
    old_amount = float(line["quantity"] or 0) * float(line["unit_price"] or 0)
    new_price = _price(after.get("formulary_id"), after.get("drug_name")) if after else 0.0
    new_amount = float(after.get("quantity") or 0) * new_price if after else 0.0
    if not line["has_payment"] and line["status"] not in ("paid",):
        others = [i for i in (db.table(TABLE_BILL_ITEMS).select("id,quantity").eq("billing_id", line["billing_id"]).execute().data or [])
                  if int(i["id"]) != int(line["item_id"])]
        add = []
        if after:
            add.append(BillItemInput(description=after["drug_name"], category="pharmacy", quantity=float(after["quantity"]),
                                     unit_price=new_price, source="prescription", source_id=str(rx_id)))
        if not others and not add:
            void_bill(int(line["billing_id"]), VoidRequest(reason=f"Prescription not given: {why}"), user)
            return f"Bill {line['bill_number']} voided (it only charged this drug)."
        out = revise_bill(int(line["billing_id"]), BillReviseRequest(keep={int(i["id"]): float(i["quantity"]) for i in others},
                                                                     add=add, reason=f"Pharmacy: {why}"), user)
        return f"Bill {line['bill_number']} revised: now {out['bill'].get('bill_number')} (unpaid)."
    diff = round(new_amount - old_amount, 2)
    if diff > 0.009:
        out = create_coverage_bill(line["encounter_id"], int(line["patient_id"]),
                                   [{"description": f"{after['drug_name']} - difference (changed from {line['description']})",
                                     "category": "pharmacy", "quantity": 1, "unit_price": diff,
                                     "source": "prescription_change", "source_id": f"{rx_id}:{datetime.now(timezone.utc).timestamp():.0f}"}],
                                   user, stage="services", notes=f"Pharmacy change: {why}")
        return f"Bill {line['bill_number']} was already paid: extra bill {out['bill'].get('bill_number')} for ₦{diff:,.2f}."
    if diff < -0.009:
        return (f"Bill {line['bill_number']} was already paid: ₦{-diff:,.2f} less than paid - refund it or keep it as "
                "credit at the cashier.")
    return f"Bill {line['bill_number']} unchanged (same amount)."


def _record(rx_id: int, kind: str, reason: str, before: Dict[str, Any], after: Optional[Dict[str, Any]], bill_note: str,
            user: Dict[str, Any]) -> None:
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, """INSERT INTO royan_prescription_changes (prescription_id, changed_by, kind, reason, before, after, bill_note)
                    VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s)""",
           (rx_id, user.get("sub") or "pharmacy", kind, reason, json.dumps(before, default=str),
            json.dumps(after, default=str) if after is not None else None, bill_note))


def modify(rx: Dict[str, Any], changes: Dict[str, Any], reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    if rx.get("status") in ("dispensed", "cancelled", "returned"):
        raise HTTPException(status_code=409, detail=f"This prescription is {rx['status']} - it can no longer be changed")
    before = _snapshot(rx)
    after = dict(before)
    for k in FIELDS:
        if k in changes and changes[k] is not None and changes[k] != "":
            after[k] = changes[k]
    if after.get("formulary_id") and after["formulary_id"] != before.get("formulary_id"):
        if rx.get("status") == "partially_dispensed":
            raise HTTPException(status_code=409, detail="Part of this prescription was already given - change the quantity, "
                                                        "or mark the rest not given and prescribe the other drug")
        from src.fin.db import q1, tx
        with tx() as conn:
            f = q1(conn, "SELECT generic_name, brand_name, strength, unit, route FROM royan_drug_formulary WHERE id=%s AND is_active",
                   (after["formulary_id"],))
        if not f:
            raise HTTPException(status_code=404, detail="That drug is not in the drug list")
        if not changes.get("drug_name"):
            after["drug_name"] = " ".join(x for x in (f.get("generic_name") or f.get("brand_name"), f.get("strength")) if x)
        if not changes.get("unit") and f.get("unit") and f["unit"] not in ("Pack", "unit"):
            after["unit"] = f["unit"]
    after["quantity"] = float(after.get("quantity") or 0)
    if after["quantity"] <= 0:
        raise HTTPException(status_code=422, detail="The quantity must be more than zero")
    if str(after.get("route") or "oral").lower() not in ROUTES:
        after["route"] = "other"
    if after == before:
        raise HTTPException(status_code=422, detail="Nothing was changed")
    upd = {k: after[k] for k in FIELDS if after.get(k) != before.get(k)}
    upd.update({"modified_at": datetime.now(timezone.utc).isoformat(), "modified_by": user.get("sub") or "pharmacy",
                "modification_reason": reason})
    if not rx.get("original_order"):
        upd["original_order"] = before
    db.table(TABLE_PRESCRIPTIONS).update(upd).eq("id", rx["id"]).execute()
    bill_note = _follow_bill(int(rx["id"]), after, user, reason)
    _record(int(rx["id"]), "modified", reason, before, after, bill_note, user)
    audit_event("prescription_modified_by_pharmacy", {"before": before, "after": after, "reason": reason, "bill": bill_note},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(rx["id"]))
    return {"ok": True, "before": before, "after": after, "bill_note": bill_note}


def not_given(rx: Dict[str, Any], reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    if rx.get("status") in ("dispensed", "cancelled", "returned"):
        raise HTTPException(status_code=409, detail=f"This prescription is {rx['status']}")
    if rx.get("status") == "partially_dispensed":
        raise HTTPException(status_code=409, detail="Part of this prescription was given - change its quantity to what was given instead")
    before = _snapshot(rx)
    db.table(TABLE_PRESCRIPTIONS).update({"status": "cancelled", "not_given_reason": reason,
                                          "modified_at": datetime.now(timezone.utc).isoformat(),
                                          "modified_by": user.get("sub") or "pharmacy"}).eq("id", rx["id"]).execute()
    bill_note = _follow_bill(int(rx["id"]), None, user, reason)
    _record(int(rx["id"]), "not_given", reason, before, None, bill_note, user)
    audit_event("prescription_not_given", {"drug": rx.get("drug_name"), "reason": reason, "bill": bill_note},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(rx["id"]))
    return {"ok": True, "bill_note": bill_note}


def bill_state(rx_id: int) -> Optional[Dict[str, Any]]:
    """Where the drug stands on the bill, so the pharmacist sees it before changing anything: billed or not, paid or
    not, for how much, and any difference from an earlier change still to pay."""
    line = _bill_line(rx_id)
    from src.fin.db import q1, tx
    with tx() as conn:
        extra = q1(conn, """SELECT COALESCE(SUM(b.patient_balance), 0) AS due, string_agg(DISTINCT b.bill_number, ', ') AS bills
                            FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                            WHERE i.source='prescription_change' AND i.source_id LIKE %s
                              AND b.status NOT IN ('void','paid','waived')""", (f"{rx_id}:%",))
    if not line and not float((extra or {}).get("due") or 0):
        return None
    out: Dict[str, Any] = {"extra_due": float((extra or {}).get("due") or 0), "extra_bills": (extra or {}).get("bills")}
    if line:
        out.update({"bill_number": line["bill_number"], "quantity": float(line["quantity"] or 0),
                    "unit_price": float(line["unit_price"] or 0),
                    "amount": round(float(line["quantity"] or 0) * float(line["unit_price"] or 0), 2),
                    "paid": bool(line["has_payment"]) or line["status"] == "paid", "status": line["status"],
                    "billing_id": line["billing_id"], "discount_status": line.get("discount_status"),
                    "discount": float(line.get("discount") or 0)})
    return out


def history(rx_id: int) -> list:
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, """SELECT id, changed_at, changed_by, kind, reason, before, after, bill_note
                          FROM royan_prescription_changes WHERE prescription_id=%s ORDER BY changed_at""", (rx_id,))
    try:
        from src.services.clinical_shared import attach_staff_names
        attach_staff_names(rows, {"changed_by": "changed_by_name"})
    except Exception:
        pass
    return rows
