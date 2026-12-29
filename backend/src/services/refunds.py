"""Refunds (client, 26 Dec 2026): the cashier sees every patient owed money back in one place, starts the refund on the bill,
and the accounts team pays it.

  suggested  Roy found it: a drug changed, returned or not given after its bill was paid. The cashier talks to the patient
             and starts it, or marks it not needed (kept as credit, say).
  requested  the cashier started it: what comes back and why. Finance is told.
  refunded   finance paid it (cash or transfer, with the reference): the charge comes down and the refund is paid out of it
             in Roy Books. The cashier is told; it leaves both lists.
  declined   finance would not pay it, and said why. The cashier is told.
  dismissed  not needed after all.
  to_card    the patient keeps the money for another service (client, 28 Dec 2026): the service comes off the bill and what
             was paid for it goes on the patient card at once. No cash goes out, so the cashier does it; finance is told.

A bill paid for more than it charges shows by itself (overpaid): it is worked out each time, not stored, until started.
The cashier never pays the money out: only finance does, and the books follow.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

OPEN = ("suggested", "requested")
FINANCE = ["finance", "accountant", "accounts", "cfo", "management"]
METHODS = {"cash": "Cash", "transfer": "Bank transfer", "pos": "POS reversal", "cheque": "Cheque",
           "imprest": "Cash from the imprest"}      # paid by the imprest's custodian, out of the petty cash (29 Dec 2026)


def _num(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _tell(conn, roles: List[str], title: str, body: str, actor: Any, to: Optional[List[str]] = None, link: str = "/hospital/billing?tab=refunds") -> None:
    try:
        from src.services.staff_workspace import notify
        ids = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]", (roles,))] if roles else []
        notify(conn, ids + [t for t in (to or []) if t], "refund", "action", title, body, link_type="url", link_id=link, actor=actor)
    except Exception:
        log.exception("could not tell staff about a refund")


def _bill(conn, bill_id: int) -> Dict[str, Any]:
    b = q1(conn, """SELECT b.id, b.bill_number, b.patient_id, b.status, b.entity, b.patient_balance,
                           TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS patient_name, p.mrn
                    FROM royan_billing b LEFT JOIN royan_patients p ON p.id = b.patient_id WHERE b.id = %s""", (bill_id,))
    if not b:
        raise HTTPException(status_code=404, detail="Bill not found")
    return b


def refundable(conn, bill_id: int) -> float:
    """What can still be given back on this bill: what was paid, less what has been refunded or asked for already."""
    paid = _num(q1(conn, "SELECT COALESCE(SUM(amount), 0) AS n FROM royan_payments WHERE billing_id = %s AND COALESCE(status, 'posted') <> 'void'",
                   (bill_id,))["n"])
    done = _num(q1(conn, """SELECT COALESCE(SUM(a.amount), 0) AS n FROM royan_bill_adjustments a WHERE a.billing_id = %s AND a.adjustment_type = 'refund'
                           AND NOT EXISTS (SELECT 1 FROM royan_bill_adjustments r WHERE r.reverses_id = a.id)""", (bill_id,))["n"])
    asked = _num(q1(conn, "SELECT COALESCE(SUM(amount), 0) AS n FROM royan_refunds WHERE billing_id = %s AND status IN ('requested', 'to_card')",
                    (bill_id,))["n"])
    return round(paid - done - asked, 2)


def suggest(bill_id: Any, amount: float, reason: str, source: str, key: str, actor: Any = None) -> None:
    """Roy found money owed back on a paid bill (a drug changed, returned or not given): it waits on the cashier's list.
    Never stops what caused it."""
    if not bill_id or amount <= 0.009:
        return
    try:
        with tx() as conn:
            b = _bill(conn, int(bill_id))
            ex(conn, """INSERT INTO royan_refunds (billing_id, patient_id, amount, reason, source, source_key, status, created_by)
                        VALUES (%s, %s, %s, %s, %s, %s, 'suggested', %s) ON CONFLICT DO NOTHING""",
               (b["id"], b["patient_id"], round(amount, 2), reason[:500], source, key[:200], str(actor or "system")))
    except Exception:
        log.exception("refund suggestion not saved")


def _chosen(conn, bill_id: int, lines: List[Dict[str, Any]], amount: Optional[float]):
    """The lines that come back (and how many) with what the patient paid for them, or a plain sum."""
    taken: List[Dict[str, Any]] = []
    if lines:
        items = {int(r["id"]): r for r in q(conn, """SELECT id, description, quantity, unit_price, patient_amount, gross_amount, source, source_id FROM royan_bill_items
                                                       WHERE billing_id = %s""", (bill_id,))}
        for ln in lines:
            it = items.get(int(ln.get("bill_item_id") or 0))
            n = _num(ln.get("quantity"))
            if not it or n <= 0:
                continue
            if n > _num(it["quantity"]) + 1e-9:
                raise HTTPException(status_code=422, detail=f"Only {_num(it['quantity']):g} of {it['description']} is on the bill")
            each = _num(it["patient_amount"]) / _num(it["quantity"]) if _num(it["quantity"]) else 0.0
            taken.append({"bill_item_id": it["id"], "description": it["description"], "quantity": n, "amount": round(each * n, 2),
                          "source": it["source"], "source_id": it["source_id"], "whole": n >= _num(it["quantity"]) - 1e-9})
        total = round(sum(t["amount"] for t in taken), 2)
        if total <= 0:
            raise HTTPException(status_code=422, detail="Choose what comes back: the patient paid nothing for those lines")
    else:
        total = round(_num(amount), 2)
        if total <= 0:
            raise HTTPException(status_code=422, detail="Choose the items that come back, or give the amount")
    return taken, total


def _stop_orders(conn, taken: List[Dict[str, Any]], reason: str) -> Dict[str, List[str]]:
    """A test or scan the patient will not have comes off the lab's or radiology's list too (client, 28 Dec 2026), when no
    work was done on it yet. One already started is left alone and named, so the cashier can tell the department."""
    from src.services.bill_left_off import CASHIER_NOTE, follow_lab
    whole = [t for t in taken if t.get("whole") and t.get("source") in ("lab_order", "radiology_order")]
    def oid(t):
        v = str(t.get("source_id") or "").split(":void:")[0]
        return int(v) if v.isdigit() else None
    labs = [i for i in (oid(t) for t in whole if t["source"] == "lab_order") if i]
    scans = [i for i in (oid(t) for t in whole if t["source"] == "radiology_order") if i]
    note = f"{CASHIER_NOTE}: {reason}"[:300]
    if labs:
        follow_lab(conn, [{"source": "lab_order", "source_id": i} for i in labs], [], reason)
    if scans:
        ex(conn, """UPDATE royan_radiology_orders SET status = 'cancelled', updated_at = now(), notes = concat_ws(' · ', NULLIF(notes, ''), %s)
                     WHERE id = ANY(%s) AND status = 'ordered' AND started_at IS NULL AND images_received_at IS NULL""", (note, scans))
    gone = [r["n"] for r in q(conn, "SELECT test_name AS n FROM royan_lab_orders WHERE id = ANY(%s) AND status = 'cancelled'", (labs,))] if labs else []
    gone += [r["n"] for r in q(conn, "SELECT test_name AS n FROM royan_radiology_orders WHERE id = ANY(%s) AND status = 'cancelled'", (scans,))] if scans else []
    done = [r["n"] for r in q(conn, "SELECT test_name AS n FROM royan_lab_orders WHERE id = ANY(%s) AND status <> 'cancelled'", (labs,))] if labs else []
    done += [r["n"] for r in q(conn, "SELECT test_name AS n FROM royan_radiology_orders WHERE id = ANY(%s) AND status <> 'cancelled'", (scans,))] if scans else []
    return {"cancelled": gone, "already_started": done}


def _left_over(conn, bill_id: int, cut: float, skip_id: Optional[int] = None) -> float:
    """What the patient has paid on this bill beyond what it charges, once `cut` more comes off it."""
    r = q1(conn, """
        SELECT COALESCE((SELECT SUM(amount) FROM royan_payments WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void'), 0) AS paid,
               COALESCE((SELECT SUM(a.amount) FILTER (WHERE a.adjustment_type = 'refund') FROM royan_bill_adjustments a WHERE a.billing_id = b.id
                         AND NOT EXISTS (SELECT 1 FROM royan_bill_adjustments x WHERE x.reverses_id = a.id)), 0) AS back,
               COALESCE((SELECT SUM(a.amount) FILTER (WHERE a.adjustment_type IN ('reduction', 'reallocation')) FROM royan_bill_adjustments a
                         WHERE a.billing_id = b.id AND NOT EXISTS (SELECT 1 FROM royan_bill_adjustments x WHERE x.reverses_id = a.id)), 0) AS cut,
               COALESCE((SELECT SUM(f.amount) FROM royan_refunds f WHERE f.billing_id = b.id AND f.status IN ('suggested', 'requested', 'to_card')
                         AND f.id IS DISTINCT FROM %s), 0) AS held,
               COALESCE(b.patient_balance, 0) AS charge
        FROM royan_billing b WHERE b.id = %s""", (skip_id, bill_id))
    if not r:
        return 0.0
    return round(_num(r["paid"]) - _num(r["back"]) - max(_num(r["charge"]) - _num(r["cut"]) - cut, 0) - _num(r["held"]), 2)


def to_card(bill_id: int, lines: List[Dict[str, Any]], amount: Optional[float], reason: str, user: Dict[str, Any],
            from_id: Optional[int] = None, overpaid: bool = False) -> Dict[str, Any]:
    """The patient paid for a service and will not have it, and keeps the money for another service (client, 28 Dec 2026).
    The service comes off the bill and what was paid for it goes on the patient card at once. No cash goes out, so the
    cashier does it; finance is told. Money paid over the bill can go on the card the same way."""
    from src.routers.billing_hospital import BillAdjustmentCreate, adjust_bill
    from src.services import companies
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise HTTPException(status_code=422, detail="Say why (for example: the patient did another test instead)")
    me = str(user.get("sub") or "")
    with tx() as conn:
        b = _bill(conn, bill_id)
        if b["status"] == "void":
            raise HTTPException(status_code=409, detail="This bill was voided: use the bill that replaced it")
        if not companies.has(b.get("entity"), "patient_card"):
            raise HTTPException(status_code=409, detail=f"The patient card is not used for {companies.short(b.get('entity'))} bills: refund the patient instead")
        if q1(conn, "SELECT 1 FROM royan_billing WHERE id = %s AND external_source IS NOT NULL", (bill_id,)):
            raise HTTPException(status_code=409, detail="This bill came from the old system and is not in Roy Books: refund the patient instead")
        if overpaid:
            taken, cut = [], 0.0
            total = _left_over(conn, bill_id, 0.0, from_id)
            if total <= 0.009:
                raise HTTPException(status_code=409, detail="Nothing was paid over this bill")
        else:
            taken, cut = _chosen(conn, bill_id, lines, amount)
            total = min(cut, _left_over(conn, bill_id, cut, from_id))
            if total <= 0.009:
                raise HTTPException(status_code=409, detail="That part of the bill is not paid yet, so there is nothing to put on the card: "
                                                            "take it off the bill instead")
        total = round(total, 2)
        if from_id:
            r = q1(conn, """UPDATE royan_refunds SET status = 'to_card', amount = %s, lines = %s::jsonb, reason = %s, reduce_charge = %s, method = 'card',
                                   requested_by = %s, requested_at = now(), decided_by = %s, decided_at = now() WHERE id = %s AND status = 'suggested' RETURNING *""",
                   (total, json.dumps(taken), reason, not overpaid, me, me, from_id))
            if not r:
                raise HTTPException(status_code=409, detail="This refund was already started or closed")
        else:
            r = q1(conn, """INSERT INTO royan_refunds (billing_id, patient_id, amount, lines, reduce_charge, reason, source, status, method,
                                                       requested_by, requested_at, decided_by, decided_at, created_by)
                            VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s, 'to_card', 'card', %s, now(), %s, now(), %s) RETURNING *""",
                   (bill_id, b["patient_id"], total, json.dumps(taken), not overpaid, reason, "overpaid" if overpaid else "cashier", me, me, me))
    admin = {**user, "roles": list(set((user.get("roles") or []) + ["admin"]))}
    why = f"Refund #{r['id']} to the patient card: {reason}"
    made: List[int] = []
    try:
        if not overpaid:
            for ln in taken or [{"bill_item_id": None, "description": None, "amount": cut}]:
                out = adjust_bill(bill_id, BillAdjustmentCreate(adjustment_type="reduction", amount=_num(ln["amount"]), reason=why[:500],
                                                                bill_item_id=ln.get("bill_item_id"), line_label=ln.get("description")), admin)
                made.append(int(out["adjustment"]["id"]))
            from src.fin import wallet
            from src.fin.context import resolve_entity, system_context
            with tx() as conn:
                ctx = system_context(conn, resolve_entity(conn, None), me or "system")
                moved = float(wallet.credit_from_bill(conn, ctx, bill_id, total))
                if moved < total - 0.009:
                    raise HTTPException(status_code=409, detail="Roy Books could not put this on the card (the bill is not fully in the books): "
                                                                "refund the patient instead, or ask finance")
    except Exception:
        with tx() as conn:       # nothing half done: the row goes back and the reductions are reversed
            if from_id:
                ex(conn, """UPDATE royan_refunds SET status = 'suggested', method = NULL, requested_by = NULL, requested_at = NULL, decided_by = NULL,
                            decided_at = NULL WHERE id = %s""", (from_id,))
            else:
                ex(conn, "DELETE FROM royan_refunds WHERE id = %s", (r["id"],))
            undo = [q1(conn, """INSERT INTO royan_bill_adjustments (billing_id, patient_id, adjustment_type, amount, reason, reverses_id, adjusted_by)
                                SELECT billing_id, patient_id, 'reversal', amount, 'Not put on the card', id, %s FROM royan_bill_adjustments WHERE id = %s
                                RETURNING id""", (me, a))["id"] for a in made]
        from src.fin.integrations import after_commit      # the books charge it again too
        for a in undo:
            after_commit("BILL_ADJUSTMENT", a, me)
        raise
    with tx() as conn:
        ex(conn, "UPDATE royan_refunds SET adjustment_ids = %s::jsonb WHERE id = %s", (json.dumps(made), r["id"]))
        orders = _stop_orders(conn, taken, reason)
        _tell(conn, FINANCE, f"Put on the patient card: ₦{total:,.2f} for {b['patient_name'] or 'a patient'}",
              f"Bill {b['bill_number']}: {reason}. The service came off the bill; no cash went out.", me)
    _audit("refund_to_card", {**r, "method": "card", "orders": orders}, user)
    return {**dict(r), "amount": total, "cut": cut, "orders": orders}


def request(bill_id: int, lines: List[Dict[str, Any]], amount: Optional[float], reason: str, user: Dict[str, Any],
            from_id: Optional[int] = None) -> Dict[str, Any]:
    """The cashier starts a refund: the lines that come back (and how many), or a sum of money paid over the bill."""
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise HTTPException(status_code=422, detail="Say why the patient is being refunded")
    me = str(user.get("sub") or "")
    with tx() as conn:
        b = _bill(conn, bill_id)
        if b["status"] == "void":
            raise HTTPException(status_code=409, detail="This bill was voided: refund on the bill that replaced it")
        taken, total = _chosen(conn, bill_id, lines, amount)
        left = refundable(conn, bill_id)
        if total > left + 0.009:
            raise HTTPException(status_code=422, detail=f"Only ₦{max(left, 0):,.2f} paid on this bill is left to refund")
        reduce = bool(taken) or not (from_id and q1(conn, "SELECT 1 FROM royan_refunds WHERE id = %s AND source = 'overpaid'", (from_id,)))
        if from_id:
            r = q1(conn, """UPDATE royan_refunds SET status = 'requested', amount = %s, lines = %s::jsonb, reason = %s, reduce_charge = %s,
                                   requested_by = %s, requested_at = now() WHERE id = %s AND status = 'suggested' RETURNING *""",
                   (total, json.dumps(taken), reason, reduce, me, from_id))
            if not r:
                raise HTTPException(status_code=409, detail="This refund was already started or closed")
        else:
            r = q1(conn, """INSERT INTO royan_refunds (billing_id, patient_id, amount, lines, reduce_charge, reason, source, status, requested_by, requested_at, created_by)
                            VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s, 'requested', %s, now(), %s) RETURNING *""",
                   (bill_id, b["patient_id"], total, json.dumps(taken), bool(taken), reason, "cashier" if taken else "overpaid", me, me))
        orders = _stop_orders(conn, taken, reason)
        _tell(conn, FINANCE, f"Refund to pay: ₦{total:,.2f} to {b['patient_name'] or 'a patient'}",
              f"Bill {b['bill_number']}: {reason}. Pay it, then press Refund paid on Refunds.", me, link="/finance/books/sales?tab=refunds")
    _audit("refund_requested", {**r, "orders": orders}, user)
    return {**dict(r), "orders": orders}


def suggested_start(refund_id: int, reason: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as conn:
        r = q1(conn, "SELECT * FROM royan_refunds WHERE id = %s", (refund_id,))
    if not r or r["status"] != "suggested":
        raise HTTPException(status_code=409, detail="This refund was already started or closed")
    return request(int(r["billing_id"]), [], _num(r["amount"]), (reason or "").strip() or r["reason"], user, from_id=refund_id)


def suggested_to_card(refund_id: int, reason: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as conn:
        r = q1(conn, "SELECT * FROM royan_refunds WHERE id = %s", (refund_id,))
    if not r or r["status"] != "suggested":
        raise HTTPException(status_code=409, detail="This refund was already started or closed")
    return to_card(int(r["billing_id"]), [], _num(r["amount"]), (reason or "").strip() or r["reason"], user, from_id=refund_id,
                   overpaid=r["source"] == "overpaid")


def start_overpaid(bill_id: int, reason: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    """A bill paid for more than it charges: the difference goes back, the charge stays."""
    with tx() as conn:
        over = _overpaid(conn, bill_id)
        if over <= 0.009:
            raise HTTPException(status_code=409, detail="Nothing was paid over this bill")
        key = f"overpaid:{bill_id}:{over:.2f}"
        r = q1(conn, """INSERT INTO royan_refunds (billing_id, patient_id, amount, reason, source, source_key, status, created_by)
                        SELECT id, patient_id, %s, %s, 'overpaid', %s, 'suggested', %s FROM royan_billing WHERE id = %s
                        ON CONFLICT DO NOTHING RETURNING id""",
               (over, "Paid more than the bill", key, str(user.get("sub") or ""), bill_id))
        if not r:
            r = q1(conn, "SELECT id FROM royan_refunds WHERE source = 'overpaid' AND source_key = %s", (key,))
    return suggested_start(int(r["id"]), reason or "Paid more than the bill", user)


def dismiss(refund_id: int, reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise HTTPException(status_code=422, detail="Say why no refund is needed (for example: kept as credit on the patient card)")
    with tx() as conn:
        r = q1(conn, """UPDATE royan_refunds SET status = 'dismissed', decided_by = %s, decided_at = now(), decision_note = %s
                        WHERE id = %s AND status = 'suggested' RETURNING *""", (str(user.get("sub") or ""), reason, refund_id))
    if not r:
        raise HTTPException(status_code=409, detail="Only a refund not started yet can be set aside")
    _audit("refund_dismissed", r, user)
    return dict(r)


def pay(refund_id: int, method: str, reference: Optional[str], note: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    """Finance paid it: the charge comes down (unless it was money paid over the bill) and the refund is paid out of it."""
    from src.routers.billing_hospital import BillAdjustmentCreate, adjust_bill
    method = (method or "").lower()
    if method not in METHODS:
        raise HTTPException(status_code=422, detail="Say how it was paid back: cash, bank transfer, POS reversal or cheque")
    if method not in ("cash", "imprest") and not (reference or "").strip():
        raise HTTPException(status_code=422, detail="Give the transfer or POS reference, so the bank statement matches")
    with tx() as conn:
        r = q1(conn, "SELECT * FROM royan_refunds WHERE id = %s FOR UPDATE", (refund_id,))
        if not r or r["status"] != "requested":
            raise HTTPException(status_code=409, detail="Only a refund the cashier started can be paid")
        ex(conn, "UPDATE royan_refunds SET status = 'refunded', method = %s, reference = %s, decided_by = %s, decided_at = now(), decision_note = %s WHERE id = %s",
           (method, (reference or "").strip() or None, str(user.get("sub") or ""), (note or "").strip() or None, refund_id))
    # the correction pen does the books: a reduction (credit note) per line, then the refund out of the patient's credit
    admin = {**user, "roles": list(set((user.get("roles") or []) + ["admin"]))}
    made: List[int] = []
    why = f"Refund #{refund_id}: {r['reason']}"
    try:
        if r["reduce_charge"]:
            lines = r["lines"] or [{"bill_item_id": None, "description": None, "amount": _num(r["amount"])}]
            for ln in lines:
                out = adjust_bill(int(r["billing_id"]), BillAdjustmentCreate(adjustment_type="reduction", amount=_num(ln["amount"]), reason=why[:500],
                                                                              bill_item_id=ln.get("bill_item_id"), line_label=ln.get("description")), admin)
                made.append(int(out["adjustment"]["id"]))
        out = adjust_bill(int(r["billing_id"]), BillAdjustmentCreate(adjustment_type="refund", amount=_num(r["amount"]),
                                                                      reason=f"{why} ({METHODS[method]}{', ' + reference.strip() if reference and reference.strip() else ''})"[:500]), admin)
        made.append(int(out["adjustment"]["id"]))
    except Exception:
        with tx() as conn:       # nothing half done: back to waiting, and the corrections made so far reversed
            ex(conn, "UPDATE royan_refunds SET status = 'requested', method = NULL, reference = NULL, decided_by = NULL, decided_at = NULL WHERE id = %s", (refund_id,))
            for a in made:
                ex(conn, """INSERT INTO royan_bill_adjustments (billing_id, patient_id, adjustment_type, amount, reason, reverses_id, adjusted_by)
                            SELECT billing_id, patient_id, 'reversal', amount, 'Refund not completed', id, %s FROM royan_bill_adjustments WHERE id = %s""",
                   (str(user.get("sub") or ""), a))
        raise
    with tx() as conn:
        ex(conn, "UPDATE royan_refunds SET adjustment_ids = %s::jsonb WHERE id = %s", (json.dumps(made), refund_id))
        b = _bill(conn, int(r["billing_id"]))
        _tell(conn, ["cashier"], f"Refund paid: ₦{_num(r['amount']):,.2f} to {b['patient_name'] or 'a patient'}",
              f"Bill {b['bill_number']}, {METHODS[method]}{' ' + reference.strip() if reference and reference.strip() else ''}. It has left the Refunds list.",
              user.get("sub"), to=[r["requested_by"]])
    _audit("refund_paid", {**r, "method": method, "reference": reference}, user)
    return {"ok": True, "id": refund_id, "adjustments": made}


def decline(refund_id: int, reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise HTTPException(status_code=422, detail="Say why the refund is not paid")
    with tx() as conn:
        r = q1(conn, """UPDATE royan_refunds SET status = 'declined', decided_by = %s, decided_at = now(), decision_note = %s
                        WHERE id = %s AND status = 'requested' RETURNING *""", (str(user.get("sub") or ""), reason, refund_id))
        if not r:
            raise HTTPException(status_code=409, detail="Only a refund waiting for payment can be declined")
        b = _bill(conn, int(r["billing_id"]))
        _tell(conn, ["cashier"], f"Refund not paid: {b['patient_name'] or 'a patient'}", f"Bill {b['bill_number']}: {reason}", user.get("sub"), to=[r["requested_by"]])
    _audit("refund_declined", r, user)
    return dict(r)


def _overpaid(conn, bill_id: Optional[int] = None) -> Any:
    rows = q(conn, f"""
        WITH paid AS (SELECT billing_id, SUM(amount) AS n FROM royan_payments WHERE COALESCE(status, 'posted') <> 'void'
                      {"AND billing_id = %(b)s" if bill_id else ""} GROUP BY billing_id),
             adj AS (SELECT a.billing_id, SUM(a.amount) FILTER (WHERE a.adjustment_type IN ('reduction', 'reallocation')) AS cut,
                            SUM(a.amount) FILTER (WHERE a.adjustment_type = 'refund') AS back
                     FROM royan_bill_adjustments a WHERE a.adjustment_type <> 'reversal'
                       AND NOT EXISTS (SELECT 1 FROM royan_bill_adjustments r WHERE r.reverses_id = a.id) GROUP BY a.billing_id)
        SELECT b.id, ROUND(p.n - COALESCE(x.back, 0) - GREATEST(COALESCE(b.patient_balance, 0) - COALESCE(x.cut, 0), 0)
                     - COALESCE((SELECT SUM(f.amount) FROM royan_refunds f WHERE f.billing_id = b.id AND f.status IN ('suggested', 'requested', 'to_card')), 0), 2) AS over
        FROM paid p JOIN royan_billing b ON b.id = p.billing_id LEFT JOIN adj x ON x.billing_id = b.id
        WHERE b.status <> 'void' AND b.external_source IS NULL
          -- a patient still on the ward: the deposit runs ahead of the nights billed so far, it is not owed back yet
          AND NOT EXISTS (SELECT 1 FROM royan_encounters e WHERE e.id = b.encounter_id AND COALESCE(e.status, '') <> 'discharged'
                          AND (e.bed_id IS NOT NULL OR COALESCE(e.encounter_type, 'outpatient') <> 'outpatient'))""", {"b": bill_id})
    if bill_id:
        return _num(rows[0]["over"]) if rows else 0.0
    return {int(r["id"]): _num(r["over"]) for r in rows if _num(r["over"]) > 0.009}


def listing(state: str = "open", limit: int = 200) -> Dict[str, Any]:
    """The refunds list: open (waiting on the cashier or on finance, and bills paid over) or done (paid, declined, set aside)."""
    with tx() as conn:
        rows = q(conn, f"""SELECT f.*, b.bill_number, b.entity, TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS patient_name, p.mrn, p.phone,
                                  COALESCE(rq.name, f.requested_by) AS requested_by_name, COALESCE(dc.name, f.decided_by) AS decided_by_name
                           FROM royan_refunds f LEFT JOIN royan_billing b ON b.id = f.billing_id LEFT JOIN royan_patients p ON p.id = f.patient_id
                           LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(TRIM(s.full_name), ''), u.email) AS name FROM royan_users u
                                              LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.id::text = f.requested_by LIMIT 1) rq ON TRUE
                           LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(TRIM(s.full_name), ''), u.email) AS name FROM royan_users u
                                              LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.id::text = f.decided_by LIMIT 1) dc ON TRUE
                           WHERE f.status {"IN ('suggested', 'requested')" if state == "open" else "NOT IN ('suggested', 'requested')"}
                           ORDER BY COALESCE(f.decided_at, f.requested_at, f.created_at) DESC LIMIT %s""", (limit,))
        over = []
        if state == "open":
            found = _overpaid(conn)
            if found:
                over = q(conn, """SELECT b.id AS billing_id, b.bill_number, b.entity, b.patient_id, TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS patient_name,
                                         p.mrn, p.phone, b.billed_at FROM royan_billing b LEFT JOIN royan_patients p ON p.id = b.patient_id
                                  WHERE b.id = ANY(%s) ORDER BY b.billed_at DESC LIMIT 100""", (list(found),))
                for o in over:
                    o["amount"], o["status"], o["source"], o["reason"] = found[o["billing_id"]], "overpaid", "overpaid", "Paid more than the bill"
    for r in rows:
        r["amount"] = _num(r["amount"])
    return {"refunds": rows, "overpaid": over,
            "counts": {"suggested": sum(1 for r in rows if r["status"] == "suggested") + len(over),
                       "requested": sum(1 for r in rows if r["status"] == "requested")}}


def _audit(kind: str, r: Dict[str, Any], user: Dict[str, Any]) -> None:
    try:
        from src.db import audit_event
        audit_event(kind, {"amount": _num(r.get("amount")), "reason": r.get("reason"), "bill": r.get("billing_id"), "method": r.get("method"),
                           "reference": r.get("reference"), "note": r.get("decision_note"),
                           "orders": r.get("orders")},
                    actor_id=user.get("sub"), subject_type="refund", subject_id=str(r.get("id") or ""))
    except Exception:
        log.exception("refund audit not written")
