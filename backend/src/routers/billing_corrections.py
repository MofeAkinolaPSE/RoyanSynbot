"""Correcting a bill after the fact: refunds (cashier -> finance -> books) and the correction pen (reduce, reallocate, refund, reverse).

Moved unchanged out of billing_hospital.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; billing_hospital re-exports everything here, so imports from it keep working."""
from __future__ import annotations

from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import Optional

from src.cache import invalidate_cache_tags
from src.constants import TABLE_PAYMENTS
from src.db import db
from src.fin.integrations import after_commit as post_to_books
from src.middleware import require_role, verify_jwt

from src.routers.billing_hospital import _audit, _get_bill, _num, logger, router  # noqa: F401


# -- Refunds (client, 26 Dec 2026) ---------------------------------------------
# The cashier starts a refund on a paid bill; the accounts team pays it and marks it done; the books follow. See services/refunds.

class RefundLine(BaseModel):
    bill_item_id: int
    quantity: float = Field(..., gt=0)


class RefundStart(BaseModel):
    lines: list[RefundLine] = Field(default_factory=list)
    amount: Optional[float] = Field(None, gt=0)
    reason: str = Field(..., min_length=3, max_length=500)


class RefundNote(BaseModel):
    reason: Optional[str] = Field(None, max_length=500)


class RefundPaid(BaseModel):
    method: str
    reference: Optional[str] = Field(None, max_length=120)
    note: Optional[str] = Field(None, max_length=500)


_REFUND_DESK = ("admin", "management", "cashier", "finance", "accountant", "accounts", "cfo")
_REFUND_PAYERS = ("admin", "management", "finance", "accountant", "accounts", "cfo")


@router.get("/refunds")
def list_refunds(state: str = Query("open", pattern="^(open|done)$"), user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    return refunds.listing(state)


@router.get("/bills/{bill_id}/refundable")
def bill_refundable(bill_id: int, user=Depends(require_role(*_REFUND_DESK))):
    from src.fin.db import tx as _tx
    from src.services import refunds
    with _tx() as conn:
        return {"refundable": max(refunds.refundable(conn, bill_id), 0.0), "overpaid": max(refunds._overpaid(conn, bill_id), 0.0)}


@router.post("/bills/{bill_id}/refunds", status_code=201)
def start_refund(bill_id: int, payload: RefundStart, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    out = refunds.request(bill_id, [ln.model_dump() for ln in payload.lines], payload.amount, payload.reason, user)
    invalidate_cache_tags("billing", "hospital")
    return out


@router.post("/bills/{bill_id}/refunds/overpaid", status_code=201)
def start_overpaid_refund(bill_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    out = refunds.start_overpaid(bill_id, payload.reason, user)
    invalidate_cache_tags("billing", "hospital")
    return out


@router.post("/bills/{bill_id}/refunds/to-card", status_code=201)
def refund_to_card(bill_id: int, payload: RefundStart, user=Depends(require_role(*_REFUND_DESK))):
    """The patient keeps the money for another service: the lines come off the bill and what was paid goes on the card."""
    from src.services import refunds
    out = refunds.to_card(bill_id, [ln.model_dump() for ln in payload.lines], payload.amount, payload.reason, user)
    invalidate_cache_tags("billing", "hospital", "executive")
    return out


@router.post("/bills/{bill_id}/refunds/overpaid/to-card", status_code=201)
def overpaid_to_card(bill_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    out = refunds.to_card(bill_id, [], None, payload.reason or "Paid more than the bill", user, overpaid=True)
    invalidate_cache_tags("billing", "hospital", "executive")
    return out


@router.post("/refunds/{refund_id}/to-card")
def suggested_to_card(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    out = refunds.suggested_to_card(refund_id, payload.reason, user)
    invalidate_cache_tags("billing", "hospital", "executive")
    return out


@router.post("/refunds/{refund_id}/start")
def start_suggested_refund(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    return refunds.suggested_start(refund_id, payload.reason, user)


@router.post("/refunds/{refund_id}/dismiss")
def dismiss_refund(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_DESK))):
    from src.services import refunds
    return refunds.dismiss(refund_id, payload.reason or "", user)


@router.post("/refunds/{refund_id}/paid")
def refund_paid(refund_id: int, payload: RefundPaid, user=Depends(require_role(*_REFUND_PAYERS))):
    from src.services import refunds
    out = refunds.pay(refund_id, payload.method, payload.reference, payload.note, user)
    invalidate_cache_tags("billing", "hospital", "executive")
    return out


@router.post("/refunds/{refund_id}/decline")
def decline_refund(refund_id: int, payload: RefundNote, user=Depends(require_role(*_REFUND_PAYERS))):
    from src.services import refunds
    return refunds.decline(refund_id, payload.reason or "", user)


# -- The correction pen -------------------------------------------------------
#
# "the correction pen feature allows the admin to handle refunds, confirm
# discounts, and... if a patient requests a bag of blood which is about 90k and
# doesn't use it, they have to split the bill so the patient doesn't pay the
# full bill. Admin also needs to be able to track that."
#
# Every correction is an ADDED row, never an edit. The bill's own figures are
# left alone and the effective total is derived from the trail, so "it says 40k"
# always comes with "it said 90k until Tuesday, changed by X, because Y".
#
# Admin-only. These move money after the fact, which is exactly the operation
# that needs a name attached to it.

class BillAdjustmentCreate(BaseModel):
    adjustment_type: str = Field(..., description="reduction | reallocation | refund")
    amount: float = Field(..., gt=0)
    reason: str = Field(..., min_length=3, max_length=500)
    bill_item_id: Optional[int] = None
    line_label: Optional[str] = None
    reallocated_to: Optional[str] = None
    payment_id: Optional[int] = None


def _adjustment_totals(billing_id: int) -> dict:
    """What the trail has done to this bill so far."""
    try:
        rows = (
            db.table("royan_bill_adjustments").select("*")
            .eq("billing_id", billing_id).order("adjusted_at").execute().data or []
        )
    except Exception:
        return {"adjustments": [], "reduced": 0.0, "refunded": 0.0, "reallocated": 0.0}

    # A reversal cancels the row it points at, so neither counts toward the
    # effective total. Netting them out here keeps every caller consistent.
    reversed_ids = {r["reverses_id"] for r in rows if r.get("reverses_id")}
    live = [r for r in rows if r["id"] not in reversed_ids and r["adjustment_type"] != "reversal"]

    def total(kind):
        return round(sum(_num(r.get("amount")) for r in live if r["adjustment_type"] == kind), 2)

    return {
        "adjustments": rows,
        "reduced": total("reduction"),
        "refunded": total("refund"),
        "reallocated": total("reallocation"),
    }


@router.get("/bills/{bill_id}/adjustments")
def list_bill_adjustments(bill_id: int, user=Depends(verify_jwt)):
    """The correction trail for one bill, and what it nets to."""
    bill = _get_bill(bill_id)
    totals = _adjustment_totals(bill_id)
    subtotal = _num(bill.get("subtotal"), 0.0)
    # Reductions and reallocations both lower what THIS patient owes; a refund
    # returns money already taken and does not change the charge itself.
    effective = round(subtotal - totals["reduced"] - totals["reallocated"], 2)
    return {
        "bill_id": bill_id,
        **totals,
        "original_subtotal": subtotal,
        "effective_subtotal": max(effective, 0.0),
    }


@router.post("/bills/{bill_id}/adjust", status_code=201)
def adjust_bill(bill_id: int, payload: BillAdjustmentCreate, user=Depends(require_role("admin"))):
    """Reduce, reallocate or refund part of a bill."""
    if payload.adjustment_type not in ("reduction", "reallocation", "refund"):
        raise HTTPException(
            status_code=422,
            detail="adjustment_type must be reduction, reallocation or refund",
        )
    bill = _get_bill(bill_id)
    before = _adjustment_totals(bill_id)
    subtotal = _num(bill.get("subtotal"), 0.0)

    if payload.adjustment_type in ("reduction", "reallocation"):
        headroom = subtotal - before["reduced"] - before["reallocated"]
        if payload.amount > headroom + 0.001:
            raise HTTPException(
                status_code=422,
                detail="Adjustments would exceed the bill. %s remains adjustable." % round(headroom, 2),
            )
        amount_before = round(subtotal - before["reduced"] - before["reallocated"], 2)
        amount_after = round(amount_before - payload.amount, 2)
    else:
        # Refunds are bounded by what was actually taken, not by the bill.
        try:
            paid_rows = db.table(TABLE_PAYMENTS).select("amount").eq("billing_id", bill_id).execute().data or []
        except Exception:
            paid_rows = []
        paid = round(sum(_num(p.get("amount")) for p in paid_rows), 2)
        headroom = paid - before["refunded"]
        if payload.amount > headroom + 0.001:
            raise HTTPException(
                status_code=422,
                detail="Cannot refund more than was paid. %s remains refundable." % round(headroom, 2),
            )
        amount_before = headroom
        amount_after = round(headroom - payload.amount, 2)

    if payload.adjustment_type == "reallocation" and not (payload.reallocated_to or "").strip():
        raise HTTPException(
            status_code=422,
            detail="A reallocation must say who is carrying the amount instead.",
        )

    row = {
        "billing_id": bill_id,
        "patient_id": bill.get("patient_id"),
        "adjustment_type": payload.adjustment_type,
        "amount": payload.amount,
        "amount_before": amount_before,
        "amount_after": amount_after,
        "bill_item_id": payload.bill_item_id,
        "line_label": payload.line_label,
        "reallocated_to": payload.reallocated_to,
        "payment_id": payload.payment_id,
        "reason": payload.reason.strip(),
        "adjusted_by": user.get("sub"),
    }
    try:
        created = db.table("royan_bill_adjustments").insert(row).execute()
    except Exception as exc:
        logger.error("Bill adjustment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not record the adjustment")

    _audit("bill_adjusted", {
        "type": payload.adjustment_type, "amount": payload.amount,
        "reason": payload.reason, "reallocated_to": payload.reallocated_to,
    }, user, "bill", bill_id)
    adj_row = (created.data or [{}])[0]
    if adj_row.get("id"):
        post_to_books("BILL_ADJUSTMENT", adj_row["id"], user.get("sub"))
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "adjustment": (created.data or [row])[0], **_adjustment_totals(bill_id)}


@router.post("/bills/{bill_id}/adjustments/{adjustment_id}/reverse", status_code=201)
def reverse_adjustment(
    bill_id: int, adjustment_id: int, payload: BillAdjustmentCreate, user=Depends(require_role("admin"))
):
    """Undo an adjustment made in error — by adding a reversal, not deleting it.

    Deleting would leave no trace that the first correction ever happened, which
    is precisely what someone covering a mistake would want.
    """
    found = (
        db.table("royan_bill_adjustments").select("*")
        .eq("id", adjustment_id).eq("billing_id", bill_id).limit(1).execute().data
    )
    if not found:
        raise HTTPException(status_code=404, detail="Adjustment not found on this bill")
    original = found[0]

    already = (
        db.table("royan_bill_adjustments").select("id")
        .eq("reverses_id", adjustment_id).limit(1).execute().data
    )
    if already:
        raise HTTPException(status_code=409, detail="That adjustment has already been reversed.")

    row = {
        "billing_id": bill_id,
        "patient_id": original.get("patient_id"),
        "adjustment_type": "reversal",
        "amount": original["amount"],
        "reason": payload.reason.strip(),
        "reverses_id": adjustment_id,
        "adjusted_by": user.get("sub"),
        "line_label": original.get("line_label"),
    }
    try:
        created = db.table("royan_bill_adjustments").insert(row).execute()
    except Exception as exc:
        logger.error("Adjustment reversal failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not record the reversal")

    _audit("bill_adjustment_reversed",
           {"adjustment_id": adjustment_id, "reason": payload.reason}, user, "bill", bill_id)
    rev_row = (created.data or [{}])[0]
    if rev_row.get("id"):
        post_to_books("BILL_ADJUSTMENT", rev_row["id"], user.get("sub"))
    invalidate_cache_tags("billing", "hospital", "executive")
    return {"ok": True, "reversal": (created.data or [row])[0], **_adjustment_totals(bill_id)}
