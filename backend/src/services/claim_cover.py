"""An HMO claim raised on a bill (the bill's Claims tab, Submit HMO Claim) puts that amount on the HMO's side of the bill.

Client, 28 Dec 2026: a patient paid part of a bill privately and the HMO was to pay the rest. The claim was submitted and
approved on the bill, but the HMO desk and the Coverage page never showed it. The claim was saved with the HMO's name as
typed and no link to the HMO, and the bill still said the patient owed the rest, so nothing about the HMO's pages saw a
share for that HMO. Now a claim on a bill:

- is tied to a real HMO from the HMO list: the name typed ("LEADWAY" finds "Leadway Health"), else the patient's own HMO;
- moves the part of the claim the HMO does not already carry from what the patient still owes to the HMO, line by line,
  the same way the HMO team's "covered" decision does (royan_hmo_service_reviews, posted to Roy Books as BILL_COVER, so
  the patient's account and the HMO's account in the books move with it);
- never takes back money the patient already paid: a claim larger than what is still owed is refused with the most it
  can be. Money already paid is refunded, not claimed.

repair() does the same for claims raised that way before this fix (once each, at start-up).
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from src.fin.db import q, q1, tx

logger = logging.getLogger(__name__)
LIVE = ("submitted", "pre_authorised", "approved", "paid")
SYSTEM = {"sub": "system", "email": "system (claim repair)"}


class ClaimError(ValueError):
    pass


def _f(v: Any) -> float:
    return round(float(v or 0), 2)


def naira(v: float) -> str:
    return f"\u20a6{v:,.2f}"


def resolve_hmo(conn, patient_id: Any, name: Optional[str] = None, hmo_id: Any = None) -> Optional[Dict[str, Any]]:
    """The HMO a claim is for: the one named (exactly, or the only one whose name contains it), else the patient's own."""
    if hmo_id not in (None, "", "unknown") and str(hmo_id).isdigit():
        h = q1(conn, "SELECT id, name FROM royan_hmos WHERE id = %s", (int(hmo_id),))
        if h:
            return h
    own = q1(conn, """SELECT h.id, h.name FROM royan_patient_insurance i JOIN royan_hmos h ON h.id = i.hmo_id
                      WHERE i.patient_id = %s AND i.status = 'active' ORDER BY i.is_primary DESC, i.id LIMIT 1""", (patient_id,))
    n = " ".join((name or "").split())
    if not n:
        return own
    exact = q1(conn, "SELECT id, name FROM royan_hmos WHERE lower(name) = lower(%s) OR lower(code) = lower(%s) LIMIT 1", (n, n))
    if exact:
        return exact
    found = q(conn, "SELECT id, name FROM royan_hmos WHERE name ILIKE %s ORDER BY name", (f"%{n}%",))
    if own and any(int(h["id"]) == int(own["id"]) for h in found):
        return own
    return found[0] if len(found) == 1 else None


def put_on_hmo(conn, bill_id: int, hmo_id: int, amount: float, note: str, user: Dict[str, Any], cap: bool = False) -> Dict[str, Any]:
    """Make the HMO carry `amount` of the bill. Returns what moved and the review rows to post to the books.
    cap: move what can be moved instead of refusing (the repair of old claims)."""
    from src.services.hmo_review import _move
    b = q1(conn, """SELECT id, bill_number, encounter_id, patient_id, status, voided_at, hmo_id,
                           COALESCE(hmo_covered, 0) AS hmo_covered, COALESCE(patient_balance, 0) AS patient_balance
                    FROM royan_billing WHERE id = %s FOR UPDATE""", (bill_id,))
    if not b:
        raise ClaimError("Bill not found")
    if b["status"] in ("void", "waived", "written_off", "cancelled") or b["voided_at"]:
        raise ClaimError(f"Bill {b['bill_number']} is {b['status'] if not b['voided_at'] else 'void'}: nothing to claim")
    if not b["hmo_id"]:
        q(conn, "UPDATE royan_billing SET hmo_id = %s WHERE id = %s RETURNING id", (hmo_id, bill_id))
    carried = _f(b["hmo_covered"])
    extra = round(float(amount) - carried, 2)
    if extra <= 0.009:
        return {"moved": 0.0, "review_ids": []}
    paid = _f((q1(conn, """SELECT SUM(amount) AS p FROM royan_payments WHERE billing_id = %s
                           AND COALESCE(status, 'posted') <> 'void'""", (bill_id,)) or {}).get("p"))
    unpaid = max(round(_f(b["patient_balance"]) - paid, 2), 0.0)
    if extra > unpaid + 0.009:
        if not cap:
            raise ClaimError(f"The patient still owes {naira(unpaid)} on bill {b['bill_number']}"
                             + (f" and the HMO already carries {naira(carried)}" if carried else "")
                             + f", so the claim can be at most {naira(carried + unpaid)}. Money the patient has paid is refunded, not claimed.")
        extra = unpaid
    left, reviews = extra, []
    for it in q(conn, """SELECT id, billing_id, encounter_id, COALESCE(patient_amount, 0) AS patient_amount FROM royan_bill_items
                         WHERE billing_id = %s AND COALESCE(patient_amount, 0) > 0 ORDER BY id""", (bill_id,)):
        if left <= 0.009:
            break
        take = round(min(left, _f(it["patient_amount"])), 2)
        reviews.append(_move(conn, it, "covered", take, note, user))
        left = round(left - take, 2)
    if left > 0.009:
        raise ClaimError(f"The services on bill {b['bill_number']} do not add up to the claim. Correct the bill first.")
    return {"moved": round(extra - left, 2), "review_ids": reviews}


def repair() -> List[Dict[str, Any]]:
    """Claims raised on a bill before 28 Dec 2026 that name no HMO from the list: tie each to its HMO and, on a bill the
    HMO carried nothing of, move what the patient still owes of the claim to the HMO. Each claim once (it then has its HMO)."""
    from src.db import audit_event
    from src.fin.integrations import after_commit
    with tx() as conn:
        todo = q(conn, """SELECT c.id FROM royan_insurance_claims c JOIN royan_billing b ON b.id = c.billing_id
                          WHERE c.hmo_provider_id IS NULL AND c.external_source IS NULL AND c.status = ANY(%s)
                            AND b.external_source IS NULL AND b.voided_at IS NULL ORDER BY c.id""", (list(LIVE),))
    done = []
    for row in todo:
        try:
            with tx() as conn:
                c = q1(conn, "SELECT * FROM royan_insurance_claims WHERE id = %s FOR UPDATE", (row["id"],))
                hmo = resolve_hmo(conn, c["patient_id"], c.get("hmo_provider"), None)
                if not hmo:
                    continue
                b = q1(conn, "SELECT COALESCE(hmo_covered, 0) AS hmo_covered, status FROM royan_billing WHERE id = %s", (c["billing_id"],))
                moved = {"moved": 0.0, "review_ids": []}
                if b and _f(b["hmo_covered"]) == 0 and b["status"] not in ("void", "waived", "written_off", "cancelled"):
                    moved = put_on_hmo(conn, int(c["billing_id"]), int(hmo["id"]), _f(c["claim_amount"]),
                                       f"HMO claim on the bill ({hmo['name']})", SYSTEM, cap=True)
                q(conn, "UPDATE royan_insurance_claims SET hmo_provider_id = %s, hmo_provider = %s WHERE id = %s RETURNING id",
                  (hmo["id"], hmo["name"], c["id"]))
            for r in moved["review_ids"]:
                after_commit("BILL_COVER", r, "system")
            done.append({"claim_id": c["id"], "billing_id": c["billing_id"], "hmo": hmo["name"], "moved": moved["moved"]})
            try:
                audit_event("hmo_claim_repaired", done[-1], actor_id="system", subject_type="bill", subject_id=str(c["billing_id"]))
            except Exception:
                pass
        except Exception:
            logger.exception("claim repair: claim %s left as it was", row["id"])
    if done:
        logger.info("claim repair: %s", done)
    return done
