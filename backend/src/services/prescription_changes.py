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
import logging
from datetime import datetime, timezone
from typing import Any, Dict, Optional, List

from fastapi import HTTPException

from src.constants import TABLE_PRESCRIPTIONS
from src.db import audit_event, db

FIELDS = ("drug_name", "formulary_id", "dosage", "frequency", "duration", "route", "quantity", "unit", "special_instructions")
logger = logging.getLogger(__name__)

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
    if line["has_payment"] or line["status"] == "paid":
        # changed before, after it was paid: a difference nobody paid yet is dropped and worked out again, one paid counts
        from src.fin.db import q, tx
        with tx() as conn:
            extra = q(conn, """SELECT b.id, b.status, i.quantity * i.unit_price AS amount,
                                      EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void') AS has_payment
                               FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                               WHERE i.source = 'prescription_change' AND i.source_id LIKE %s AND b.status <> 'void'""", (f"{rx_id}:%",))
        for e in extra:
            if e["has_payment"] or e["status"] == "paid":
                old_amount += float(e["amount"] or 0)
            else:
                void_bill(int(e["id"]), VoidRequest(reason=f"Changed again: {why}"), user)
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
    _name_on_paid_line(line, after)
    if diff > 0.009:
        out = create_coverage_bill(line["encounter_id"], int(line["patient_id"]),
                                   [{"description": f"{after['drug_name']} - difference (changed from {line['description']})",
                                     "category": "pharmacy", "quantity": 1, "unit_price": diff,
                                     "source": "prescription_change", "source_id": f"{rx_id}:{datetime.now(timezone.utc).timestamp():.0f}"}],
                                   user, stage="services", notes=f"Pharmacy change: {why}")
        return f"Bill {line['bill_number']} was already paid: extra bill {out['bill'].get('bill_number')} for ₦{diff:,.2f}."
    if diff < -0.009:
        from src.services import refunds
        refunds.suggest(line["billing_id"], -diff, f"{line['description']} " + (f"changed to {after['drug_name']}" if after else "not given or came back")
                        + f" after it was paid. {why}", "pharmacy", f"rx:{rx_id}:{line['item_id']}:{-diff:.2f}", user.get("sub"))
        tell(None, f"₦{-diff:,.2f} to refund or keep as credit", f"Bill {line['bill_number']}: {line['description']} "
             + (f"was changed to {after['drug_name']} x {float(after['quantity']):g}" if after else "came back") + f" after it was paid. This is the total for this medicine, counting any earlier change. {why}", user, ("cashier",),
             bill_id=line["billing_id"])
        return (f"Bill {line['bill_number']} was already paid: ₦{-diff:,.2f} less than paid in all - refund it or keep it as "
                "credit at the cashier, who has been told.")
    return f"Bill {line['bill_number']} unchanged (same amount)."


def _name_on_paid_line(line: Dict[str, Any], after: Optional[Dict[str, Any]]) -> None:
    """A paid bill keeps its amounts; the line says what the patient has in the end, and what it was."""
    from src.fin.db import ex, tx
    text = str(line["description"] or "")
    was = text.split(" (was ", 1)[1].split(")")[0] if " (was " in text else text
    if after is None:
        now = f"{text} (came back)"
    else:
        now = f"{after['drug_name']} (was {was})" if (after.get("drug_name") or "").lower() != was.lower() else was
    if now != text:
        with tx() as conn:
            ex(conn, "UPDATE royan_bill_items SET description = %s WHERE id = %s", (now[:500], line["item_id"]))


def tell(rx: Optional[Dict[str, Any]], title: str, body: str, user: Dict[str, Any], roles: tuple = (), bill_id: Any = None) -> None:
    """The doctor who wrote it (rx), and these roles, hear of a change. Never stops the change itself."""
    try:
        from src.fin.db import q, tx
        from src.services.staff_workspace import notify
        with tx() as conn:
            ids = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND (roles && %s::text[] OR id::text = %s)",
                                      (list(roles), str((rx or {}).get("prescribed_by") or "")))]
            notify(conn, ids, "prescription_changed", "action", title, body, link_type="bill" if bill_id else "prescription",
                   link_id=str(bill_id or (rx or {}).get("id") or ""), actor=user.get("sub"))
    except Exception as exc:
        logger.warning("Could not tell staff about a changed drug: %s", exc)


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
    if stock_moves:
        tell(rx, f"Changed after it was given: {before['drug_name']}", f"Now {after['drug_name']} x {after['quantity']:g}. {reason}", user)
    return {"ok": True, "before": before, "after": after, "bill_note": bill_note}


def take_back(rx: Dict[str, Any], reason: str, user: Dict[str, Any], restock: bool = True) -> Dict[str, Any]:
    """Given by mistake, and nothing is given in its place (client, 19 Dec 2026): all of it comes back, the charge goes, and the
    prescription is closed as returned. What was given, by whom and why it came back stay on record."""
    from src.fin.db import ex, q, tx
    if rx.get("external_source"):
        raise HTTPException(status_code=409, detail="This was given in Hope - its record is kept as it was")
    if rx.get("is_open"):
        raise HTTPException(status_code=409, detail="A ward drug is given shift by shift - change the issue that was wrong")
    if rx.get("status") not in ("dispensed", "partially_dispensed"):
        raise HTTPException(status_code=409, detail="None of it has been given")
    if not {str(r).lower() for r in user.get("roles") or []} & {"pharmacist", "admin"}:
        raise HTTPException(status_code=403, detail="It has been given: only the pharmacist can take it back")
    before, me = _snapshot(rx), user.get("sub") or "pharmacy"
    bill_note = _follow_bill(int(rx["id"]), None, user, reason)
    put_back: List[Dict[str, Any]] = []
    with tx() as conn:
        rows = q(conn, """SELECT d.*, COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r WHERE r.dispensing_id = d.id), 0) AS returned
                          FROM royan_dispensing d WHERE d.prescription_id = %s AND d.quantity_dispensed > 0 ORDER BY d.id FOR UPDATE OF d""", (rx["id"],))
        for r in rows:
            put_back += _back(conn, r, float(r["quantity_dispensed"]) - float(r["returned"]), me, reason, restock)
        ex(conn, """UPDATE royan_prescriptions SET status = 'returned', not_given_reason = %s, modified_at = now(), modified_by = %s, modification_reason = %s,
                     original_order = COALESCE(original_order, %s::jsonb) WHERE id = %s""", (reason, me, reason, json.dumps(before, default=str), rx["id"]))
    _to_books(put_back, [], me)
    _record(int(rx["id"]), "taken_back", reason, {**before, "given": [{"drug_name": r["drug_name"], "quantity": float(r["quantity_dispensed"]),
            "batch_number": r["batch_number"], "dispensed_at": r["dispensed_at"], "dispensed_by": r["dispensed_by"]} for r in rows]}, None, bill_note, user)
    audit_event("prescription_taken_back", {"drug": rx.get("drug_name"), "reason": reason, "bill": bill_note, "restocked": restock},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(rx["id"]))
    tell(rx, f"Given by mistake and taken back: {before['drug_name']}", reason, user)
    return {"ok": True, "before": before, "after": None, "bill_note": bill_note}


def _bill_after_return(rx_id: int, back: float, user: Dict[str, Any], why: str) -> str:
    """The bill after a sales return: an unpaid bill (an HMO's too) is reduced at the price it was billed; a paid one keeps its
    amounts and the cashier is told what to refund or keep as credit."""
    from src.routers.billing_hospital import BillReviseRequest, TABLE_BILL_ITEMS, revise_bill, void_bill, VoidRequest
    line = _bill_line(rx_id)
    if not line:
        return "It was not billed yet: the cashier bills only what the patient kept."
    billed = float(line["quantity"] or 0)
    keep_qty = max(0.0, billed - back)
    if not line["has_payment"] and line["status"] != "paid":
        others = [i for i in (db.table(TABLE_BILL_ITEMS).select("id,quantity").eq("billing_id", line["billing_id"]).execute().data or [])
                  if int(i["id"]) != int(line["item_id"])]
        if keep_qty <= 1e-9 and not others:
            void_bill(int(line["billing_id"]), VoidRequest(reason=f"Sales return: {why}"), user)
            return f"Bill {line['bill_number']} voided (it only charged this drug)."
        keep = {int(i["id"]): float(i["quantity"]) for i in others}
        if keep_qty > 1e-9:
            keep[int(line["item_id"])] = keep_qty
        out = revise_bill(int(line["billing_id"]), BillReviseRequest(keep=keep, leave_off=True, reason=f"Sales return: {why}"), user)
        return f"Bill {line['bill_number']} reduced: now {out['bill'].get('bill_number')} (not paid yet)."
    amount = round(min(back, billed) * float(line["unit_price"] or 0), 2)
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, "UPDATE royan_bill_items SET description = %s WHERE id = %s",
           ((f"{line['description']} ({back:g} returned)")[:500], line["item_id"]))
    if amount > 0.009:
        from src.services import refunds
        refunds.suggest(line["billing_id"], amount, f"{back:g} of {line['description']} came back to the pharmacy after it was paid. {why}",
                        "pharmacy", f"return:{rx_id}:{line['item_id']}:{datetime.now(timezone.utc).timestamp():.0f}", user.get("sub"))
        tell(None, f"₦{amount:,.2f} to refund or keep as credit",
             f"Bill {line['bill_number']}: {back:g} of {line['description']} came back to the pharmacy after it was paid. {why}",
             user, ("cashier",), bill_id=line["billing_id"])
        return (f"Bill {line['bill_number']} was already paid: ₦{amount:,.2f} to refund or keep as credit at the cashier, "
                "who has been told.")
    return f"Bill {line['bill_number']} was already paid; nothing to refund."


def sales_return(rx: Dict[str, Any], quantity: float, reason: str, user: Dict[str, Any], restock: bool = True,
                 dispensing_id: Optional[int] = None) -> Dict[str, Any]:
    """Sales return (client, 22 Dec 2026): the patient brings back some or all of a drug they were given. It goes back on the
    batch it left (unless it cannot be sold again), the bill follows, Roy Books gets it, and who, when and why are kept.
    All of it back: the prescription is closed as returned."""
    from src.fin.db import ex, q, q1, tx
    if rx.get("external_source"):
        raise HTTPException(status_code=409, detail="This was given in Hope - its record is kept as it was")
    if rx.get("is_open"):
        raise HTTPException(status_code=409, detail="A ward drug is given shift by shift - press Wrong drug or amount? on the issue that came back")
    if not {str(r).lower() for r in user.get("roles") or []} & {"pharmacist", "admin"}:
        raise HTTPException(status_code=403, detail="Only the pharmacist records a sales return")
    me = user.get("sub") or "pharmacy"
    with tx() as conn:
        rows = q(conn, """SELECT d.*, d.quantity_dispensed - COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r
                                                                      WHERE r.dispensing_id = d.id), 0) AS net
                          FROM royan_dispensing d WHERE d.prescription_id = %s AND d.quantity_dispensed > 0
                          ORDER BY d.id DESC""", (rx["id"],))
    if dispensing_id is not None:
        rows = [r for r in rows if int(r["id"]) == int(dispensing_id)]
    have = sum(max(0.0, float(r["net"])) for r in rows)
    if have <= 1e-9:
        raise HTTPException(status_code=409, detail="Nothing given on this prescription is left to come back")
    if quantity > have + 1e-9:
        raise HTTPException(status_code=422, detail=f"Only {have:g} {rx.get('unit') or ''} given is left to come back".replace("  ", " "))
    # the bill first: a bill that cannot change (a claim already sent) stops it before the stock moves
    bill_note = _bill_after_return(int(rx["id"]), quantity, user, reason)
    made: List[Dict[str, Any]] = []
    left = quantity
    with tx() as conn:
        for r in rows:
            take = min(left, max(0.0, float(r["net"])))
            if take <= 1e-9:
                continue
            left -= take
            ret = q1(conn, """INSERT INTO royan_sales_returns (dispensing_id, patient_id, quantity_returned, reason, restocked, processed_by, bill_note)
                              VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *""", (r["id"], r["patient_id"], take, reason, restock, me, bill_note))
            if restock:
                batch = r.get("batch_id")
                if not batch and r.get("formulary_id"):
                    b = q1(conn, """SELECT id FROM royan_inventory_batches WHERE formulary_id = %s
                                    ORDER BY (batch_number = %s) DESC, expiry_date DESC NULLS LAST, id DESC LIMIT 1""",
                           (r["formulary_id"], r.get("batch_number") or ""))
                    batch = b and b["id"]
                if batch:
                    ex(conn, "UPDATE royan_inventory_batches SET quantity_on_hand = quantity_on_hand + %s, updated_at = now() WHERE id = %s",
                       (take, batch))
            made.append({**ret, "drug_name": r["drug_name"], "batch_number": r.get("batch_number")})
            if left <= 1e-9:
                break
        all_back = have - quantity <= 1e-9
        if all_back:
            ex(conn, """UPDATE royan_prescriptions SET status = 'returned', not_given_reason = %s, modified_at = now(), modified_by = %s,
                        modification_reason = %s WHERE id = %s""", (f"Sales return: {reason}", me, reason, rx["id"]))
    if restock:
        from src.fin.integrations import after_commit
        for m in made:
            after_commit("DISPENSE_RETURN", m["id"], me)
    _record(int(rx["id"]), "sales_return", reason, _snapshot(rx),
            {"quantity_returned": quantity, "restocked": restock, "all_back": all_back,
             "returns": [{"id": m["id"], "quantity": float(m["quantity_returned"]), "batch_number": m["batch_number"]} for m in made]},
            bill_note, user)
    audit_event("sales_return_recorded", {"prescription_id": rx["id"], "drug": rx.get("drug_name"), "quantity": quantity,
                                          "restocked": restock, "reason": reason, "bill": bill_note},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(rx["id"]))
    tell(rx, f"Brought back to the pharmacy: {rx.get('drug_name')}", f"{quantity:g} came back. {reason}", user)
    return {"ok": True, "quantity": quantity, "all_back": all_back, "restocked": restock, "bill_note": bill_note}


def _back(conn, r: Dict[str, Any], back: float, me: str, reason: str, restock: bool) -> List[Dict[str, Any]]:
    """This much of one issue comes back: off the issue, and on the shelf it left unless it cannot be used again."""
    from src.fin.db import ex
    if back <= 1e-9:
        return []
    left = float(r["quantity_dispensed"]) - back
    ex(conn, """UPDATE royan_dispensing SET quantity_dispensed = %s, discount = LEAST(discount, %s * COALESCE(unit_cost, 0)),
                        amended_at = now(), amended_by = %s, amend_reason = %s WHERE id = %s""", (left, left, me, reason, r["id"]))
    if not restock:
        return []
    if r.get("batch_id"):
        ex(conn, "UPDATE royan_inventory_batches SET quantity_on_hand = quantity_on_hand + %s, updated_at = now() WHERE id = %s", (back, r["batch_id"]))
    return [{"dispensing_id": r["id"], "quantity": back, "drug_name": r["drug_name"], "batch_number": r["batch_number"]}]


def _to_books(put_back: List[Dict[str, Any]], issued: List[Dict[str, Any]], me: str) -> None:
    from src.fin.integrations import after_commit
    stamp = f"{datetime.now(timezone.utc).timestamp():.0f}"
    for b in put_back:
        after_commit("DISPENSE_CHANGE", f"{b['dispensing_id']}-{stamp}", me, payload=b)
    for r in issued:
        after_commit("DISPENSING", r["id"], me)


def change_issue(issue_id: int, formulary_id: Optional[int], quantity: float, reason: str, user: Dict[str, Any], restock: bool = True) -> Dict[str, Any]:
    """One issue of a ward drug was wrong (client, 19 Dec 2026): another quantity, none at all (0), or another drug. The bill
    goes first. Another drug is written as its own ward drug, already given, so the nurse's count, the bill and the next
    issue stay right; the doctor's order stays, and only a doctor or a nurse stops it."""
    from src.constants import TABLE_PRESCRIPTIONS
    from src.fin.db import ex, q1, tx
    from src.services.pharmacy_inventory_service import apply_fefo_deduction
    from src.services.ward_drugs import take_off_bill
    with tx() as conn:
        d = q1(conn, """SELECT d.*, COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r WHERE r.dispensing_id = d.id), 0) AS returned
                        FROM royan_dispensing d WHERE d.id = %s""", (issue_id,))
        rx = q1(conn, "SELECT * FROM royan_prescriptions WHERE id = %s", (d["prescription_id"],)) if d else None
        sent = q1(conn, """SELECT b.bill_number FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                           JOIN royan_insurance_claims c ON c.billing_id = b.id AND c.status IN ('submitted', 'approved', 'paid')
                           WHERE i.source = 'rx_issue' AND i.source_id = %s AND b.status <> 'void' LIMIT 1""", (str(issue_id),))
    if not d or not rx:
        raise HTTPException(status_code=404, detail="That issue was not found")
    if d.get("external_source") or rx.get("external_source"):
        raise HTTPException(status_code=409, detail="This was given in Hope - its record is kept as it was")
    if not rx.get("is_open"):
        raise HTTPException(status_code=409, detail="This is not a ward drug - use Change what was given")
    if sent:
        raise HTTPException(status_code=409, detail=f"The HMO claim for bill {sent['bill_number']} has already been sent. Ask the HMO desk first.")
    net = float(d["quantity_dispensed"]) - float(d["returned"])
    if net <= 1e-9:
        raise HTTPException(status_code=409, detail="All of this issue came back already")
    was_fid = d.get("formulary_id") or rx.get("formulary_id")
    swapped = bool(formulary_id) and int(formulary_id) != int(was_fid or 0) and quantity > 0
    if not swapped and abs(quantity - net) < 1e-9:
        raise HTTPException(status_code=422, detail="Nothing was changed")
    new = _merged(_snapshot(rx), {"formulary_id": int(formulary_id), "quantity": quantity}) if swapped else {}
    back = net if swapped else max(0.0, net - quantity)
    need = quantity if swapped else max(0.0, quantity - net)
    me = user.get("sub") or "pharmacy"
    notes = take_off_bill({int(issue_id): back}, reason, user) if back > 1e-9 else []
    fid = int(formulary_id) if swapped else was_fid
    name = new["drug_name"] if swapped else d["drug_name"]
    price = _price(fid, name) if swapped else float(d.get("unit_cost") or 0)
    stand_in = str(rx.get("notes") or "").startswith("Given in place of ")      # nobody ordered it: none left, it closes
    put_back: List[Dict[str, Any]] = []
    issued: List[Dict[str, Any]] = []
    rx_id = int(rx["id"])
    if swapped:
        row = {k: rx.get(k) for k in ("encounter_id", "patient_id", "prescribed_by", "frequency", "duration", "patient_pays", "paper_prescriber") if rx.get(k) is not None}
        rx_id = int(db.table(TABLE_PRESCRIPTIONS).insert({**row, "drug_name": name, "formulary_id": fid, "dosage": new.get("dosage") or rx.get("dosage"),
            "route": new.get("route") or "other", "quantity": quantity, "unit": new.get("unit") or rx.get("unit"), "is_open": True, "status": "dispensed",
            "notes": f"Given in place of {d['drug_name']}: {reason}"}).execute().data[0]["id"])
    taken = (apply_fefo_deduction(fid, need) if fid else []) if need > 1e-9 else []
    short = need - sum(float(t["quantity_taken"]) for t in taken)
    if short > 0.0001 and taken:
        taken[-1]["quantity_taken"] = float(taken[-1]["quantity_taken"]) + short
    with tx() as conn:
        put_back = _back(conn, d, back, me, reason, restock)
        for t in (taken or [{"quantity_taken": need}]) if need > 1e-9 else []:
            issued.append(q1(conn, """INSERT INTO royan_dispensing (prescription_id, patient_id, drug_name, quantity_dispensed, unit, unit_cost, batch_number,
                                          expiry_date, formulary_id, batch_id, dispensed_by, dispensed_at, collected_by, notes)
                                      VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id, drug_name, quantity_dispensed, batch_number""",
                             (rx_id, rx["patient_id"], name, t["quantity_taken"], new.get("unit") or d.get("unit") or "unit", price, t.get("batch_number"),
                              t.get("expiry_date"), fid, t.get("batch_id"), me, d["dispensed_at"], d.get("collected_by"), f"Changed after it was given: {reason}")))
        if rx["status"] in ("dispensed", "partially_dispensed"):        # where the doctor's order stands now
            have = float(q1(conn, """SELECT COALESCE(SUM(x.quantity_dispensed - COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r
                                                WHERE r.dispensing_id = x.id), 0)), 0) AS n FROM royan_dispensing x WHERE x.prescription_id = %s""", (rx["id"],))["n"])
            ex(conn, "UPDATE royan_prescriptions SET status = %s, modified_at = now(), modified_by = %s WHERE id = %s",
               ("returned" if have <= 1e-9 and stand_in else "pending" if have <= 1e-9 else "dispensed" if have >= float(rx.get("quantity") or 0) - 1e-9 else "partially_dispensed", me, rx["id"]))
    _to_books(put_back, issued, me)
    before = {**_snapshot(rx), "drug_name": d["drug_name"], "quantity": net}
    after = {**before, **({"drug_name": name, "unit": new.get("unit")} if swapped else {}), "quantity": quantity, "restocked": restock, "put_back": put_back, "given": issued}
    note = " ".join(notes) or "It was not on a bill yet: the bill takes it as changed."
    if need > 1e-9 and notes:
        note += f" {name} x {need:g} goes on the next bill."
    for rid in {int(rx["id"]), rx_id}:
        _record(rid, "taken_back" if quantity <= 0 else "amended_after_dispense", reason, before, None if quantity <= 0 else after, note, user)
    audit_event("ward_issue_changed", {"issue": issue_id, "before": before["drug_name"], "was": net, "after": name, "now": quantity, "reason": reason, "bill": note, "restocked": restock},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(rx["id"]))
    paid = [n for n in notes if "already has a payment" in n]
    if paid:
        tell(None, "A ward drug was changed after it was paid", f"{' '.join(paid)} {reason}", user, ("cashier",))
    tell(rx, f"Ward drug corrected: {d['drug_name']}", (f"{name} x {quantity:g} was given instead." if swapped else f"{quantity:g} given, not {net:g}.") + f" {reason}", user)
    return {"ok": True, "before": before, "after": after, "bill_note": note, "still_ordered": rx["drug_name"] if (swapped or quantity <= 0) and not stand_in and rx["status"] != "discontinued" else None}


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
    if after.get("formulary_id") != before.get("formulary_id") or after.get("drug_name") != before.get("drug_name"):
        upd.update({"price_confirmed_at": None, "price_confirmed_by": None})        # another drug has another price to check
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
