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
        return "Not billed yet - the cashier bills it as changed." if after else "It was not billed yet."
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


def _merged(before: Dict[str, Any], changes: Dict[str, Any]) -> Dict[str, Any]:
    """The prescription as changed: the fields given, and a newly picked product's own name and unit."""
    after = dict(before)
    for k in FIELDS:
        if k in changes and changes[k] is not None and changes[k] != "":
            after[k] = changes[k]
    if after.get("formulary_id") and after["formulary_id"] != before.get("formulary_id"):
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
    return after


def amend_given(rx: Dict[str, Any], changes: Dict[str, Any], reason: str, user: Dict[str, Any], restock: bool = True) -> Dict[str, Any]:
    """A medicine already given is corrected (client, 17 Dec 2026): another quantity, another product, or the dose and
    instructions. What comes back goes to the batch it left (unless it cannot be used again), what is given instead
    leaves the stock, the bill follows, Roy Books gets both movements, and the change is kept with who, when and why."""
    from src.fin.db import ex, q, q1, tx
    from src.services.pharmacy_inventory_service import apply_fefo_deduction, resolve_formulary_id
    if rx.get("external_source"):
        raise HTTPException(status_code=409, detail="This was given in Hope - its record is kept as it was")
    if rx.get("is_open"):
        raise HTTPException(status_code=409, detail="An open prescription is given shift by shift - record a return on the issue that was wrong")
    roles = {str(r).lower() for r in user.get("roles") or []}
    before = _snapshot(rx)
    after = _merged(before, changes)
    swapped = after.get("formulary_id") != before.get("formulary_id") or (after["drug_name"] or "").lower() != (before["drug_name"] or "").lower()
    stock_moves = swapped or after["quantity"] != before["quantity"]
    if stock_moves and not roles & {"pharmacist", "admin"}:
        raise HTTPException(status_code=403, detail="It has been given: only the pharmacist can change the drug or the quantity now")
    # the bill first: a bill that cannot be changed (a claim already sent) stops everything before the stock moves
    bill_note = _follow_bill(int(rx["id"]), after, user, reason) if stock_moves else "The bill stays the same."
    if stock_moves and rx.get("encounter_id"):
        with tx() as conn:
            signed = q1(conn, "SELECT 1 AS x FROM royan_encounters WHERE id = %s AND claim_signature_url IS NOT NULL", (rx["encounter_id"],))
        if signed:
            bill_note = f"{bill_note or ''} The patient signed the claims form before this change: ask them to sign it again.".strip()
    me = user.get("sub") or "pharmacy"
    upd = {k: after[k] for k in FIELDS if after.get(k) != before.get(k)}
    put_back, issued = [], []
    with tx() as conn:
        rows = q(conn, """SELECT d.*, COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r WHERE r.dispensing_id = d.id), 0) AS returned
                          FROM royan_dispensing d WHERE d.prescription_id = %s AND d.quantity_dispensed > 0 ORDER BY d.id DESC FOR UPDATE OF d""", (rx["id"],))
        given = sum(float(r["quantity_dispensed"]) for r in rows)
        less = given if swapped else max(0.0, given - after["quantity"])
        if stock_moves:
            for r in rows:
                cut = min(less, float(r["quantity_dispensed"]))
                if cut <= 0:
                    break
                less -= cut
                left = float(r["quantity_dispensed"]) - cut
                ex(conn, """UPDATE royan_dispensing SET quantity_dispensed = %s, discount = LEAST(discount, %s * COALESCE(unit_cost, 0)),
                            amended_at = now(), amended_by = %s, amend_reason = %s WHERE id = %s""", (left, left, me, reason, r["id"]))
                back = max(0.0, cut - float(r["returned"]))          # what the patient had already brought back is in the stock
                if restock and back > 0:
                    if r.get("batch_id"):
                        ex(conn, "UPDATE royan_inventory_batches SET quantity_on_hand = quantity_on_hand + %s, updated_at = now() WHERE id = %s",
                           (back, r["batch_id"]))
                    put_back.append({"dispensing_id": r["id"], "quantity": back, "drug_name": r["drug_name"], "batch_number": r["batch_number"]})
        ex(conn, f"""UPDATE royan_prescriptions SET {', '.join(f'{k} = %s' for k in upd)}{', ' if upd else ''}status = 'dispensed', modified_at = now(),
                     modified_by = %s, modification_reason = %s, original_order = COALESCE(original_order, %s::jsonb) WHERE id = %s""",
           (*upd.values(), me, reason, json.dumps(before, default=str), rx["id"]))
        first = rows[0] if rows else {}
        snapshot = [{"drug_name": r["drug_name"], "quantity": float(r["quantity_dispensed"]), "batch_number": r["batch_number"],
                     "dispensed_at": r["dispensed_at"], "dispensed_by": r["dispensed_by"]} for r in rows]
    need = (after["quantity"] if swapped else max(0.0, after["quantity"] - given)) if stock_moves else 0.0
    if need > 0:
        fid = resolve_formulary_id(after["drug_name"], after.get("formulary_id"))
        price = _price(fid, after["drug_name"]) if swapped else float(first.get("unit_cost") or 0)
        taken = apply_fefo_deduction(fid, need) if fid else []
        short = need - sum(float(t["quantity_taken"]) for t in taken)
        if short > 0.0001 and taken:
            taken[-1]["quantity_taken"] = float(taken[-1]["quantity_taken"]) + short      # handed over, though the count says less was there
        with tx() as conn:
            for t in taken or [{"quantity_taken": need}]:
                issued.append(q1(conn, """INSERT INTO royan_dispensing (prescription_id, patient_id, drug_name, quantity_dispensed, unit, unit_cost, batch_number,
                                              expiry_date, formulary_id, batch_id, counselling_given, dispensed_by, notes)
                                          VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id, drug_name, quantity_dispensed, batch_number""",
                                 (rx["id"], rx["patient_id"], after["drug_name"], t["quantity_taken"], after.get("unit") or "tablet", price, t.get("batch_number"),
                                  t.get("expiry_date"), fid, t.get("batch_id"), bool(first.get("counselling_given")), me, f"Changed after it was given: {reason}")))
    from src.fin.integrations import after_commit
    stamp = f"{datetime.now(timezone.utc).timestamp():.0f}"
    for b in put_back:
        after_commit("DISPENSE_CHANGE", f"{b['dispensing_id']}-{stamp}", me, payload=b)
    for r in issued:
        after_commit("DISPENSING", r["id"], me)
    _record(int(rx["id"]), "amended_after_dispense", reason, {**before, "given": snapshot},
            {**after, "put_back": put_back if restock else [], "given": issued, "restocked": restock}, bill_note, user)
    audit_event("prescription_amended_after_dispense", {"before": before, "after": after, "reason": reason, "bill": bill_note, "restocked": restock},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(rx["id"]))
    return {"ok": True, "before": before, "after": after, "bill_note": bill_note}


def modify(rx: Dict[str, Any], changes: Dict[str, Any], reason: str, user: Dict[str, Any], restock: bool = True) -> Dict[str, Any]:
    if rx.get("status") == "dispensed":
        return amend_given(rx, changes, reason, user, restock)
    if rx.get("status") in ("dispensed", "cancelled", "returned"):
        raise HTTPException(status_code=409, detail=f"This prescription is {rx['status']} - it can no longer be changed")
    before = _snapshot(rx)
    after = _merged(before, changes)
    if after.get("formulary_id") != before.get("formulary_id") and rx.get("status") == "partially_dispensed":
        if rx.get("is_open"):
            raise HTTPException(status_code=409, detail="Part of this prescription was already given - stop it and prescribe the other drug")
        return amend_given(rx, changes, reason, user, restock)       # part was given: it comes back, the other drug goes out
    upd = {k: after[k] for k in FIELDS if after.get(k) != before.get(k)}
    upd.update({"modified_at": datetime.now(timezone.utc).isoformat(), "modified_by": user.get("sub") or "pharmacy",
                "modification_reason": reason})
    if not rx.get("original_order"):
        upd["original_order"] = before
    if rx.get("status") == "partially_dispensed":     # the quantity cut to what was given: it is all given
        rows = db.table("royan_dispensing").select("quantity_dispensed").eq("prescription_id", rx["id"]).execute().data or []
        if sum(float(r.get("quantity_dispensed") or 0) for r in rows) >= float(after.get("quantity") or 1):
            upd["status"] = "dispensed"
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
