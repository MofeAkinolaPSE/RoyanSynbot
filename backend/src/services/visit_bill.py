"""One visit, one bill (client, 18 Dec 2026): a patient billed at each stage of a visit has several small bills. When the
cashier takes the money, those still untouched become one bill, so there is one payment, one receipt and one invoice."""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import q, tx
from src.services import companies as _companies

# A bill nothing has happened to yet, all of it the patient's to pay (an HMO's lines and claims are left where they are).
_UNTOUCHED = """(b.status = 'pending' AND COALESCE(b.discount, 0) = 0 AND COALESCE(b.discount_status, 'none') <> 'pending' AND COALESCE(b.hmo_covered, 0) = 0
                   AND b.released_at IS NULL AND b.monthly_bill_at IS NULL AND NOT EXISTS (SELECT 1 FROM royan_insurance_claims c WHERE c.billing_id = b.id)
                   AND NOT EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void'))"""
_OPEN = f"""SELECT b.id, b.bill_number, b.patient_id, b.stage, {_UNTOUCHED} AS untouched
           FROM royan_billing b
           WHERE b.encounter_id = %s AND COALESCE(b.entity, royan_main_company()) = %s AND b.external_source IS NULL AND b.status IN ('pending', 'partial')
             AND b.patient_balance - COALESCE((SELECT SUM(p.amount) FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void'), 0) > 0.009
           ORDER BY b.id"""


def join(encounter_id: int, entity: Optional[str], user: Dict[str, Any]) -> Tuple[Optional[int], List[str]]:
    """The bill to take money on, and the bills joined into it (none when there was only one to collect)."""
    from src.routers import billing_hospital as bh
    with tx() as conn:
        rows = q(conn, _OPEN, (encounter_id, entity or _companies.main_code()))
        mine = [r for r in rows if r["untouched"]]
        items = q(conn, "SELECT * FROM royan_bill_items WHERE billing_id = ANY(%s) ORDER BY billing_id, id", ([r["id"] for r in mine],))
    if len(mine) < 2:
        return (rows[0]["id"] if rows else None), []
    numbers = [r["bill_number"] for r in mine]
    lines = [bh.line_again(i) for i in items]
    for r in mine:
        bh.void_bill(r["id"], bh.VoidRequest(reason="Joined into one bill for the visit"), user)
    new = bh.create_coverage_bill(encounter_id, int(mine[0]["patient_id"]), lines, user, entity=entity,
                                  stage="registration" if any(r["stage"] == "registration" for r in mine) else "services",      # still pay-first when it was
                                  notes=f"One bill for the visit ({', '.join(numbers)})")["bill"]["id"]
    bh._lines_moved([int(i["id"]) for i in items], new)
    return new, numbers


_DESK = ("registration", "consultation")


def split(bill_id: int, item_ids: List[int], user: Dict[str, Any]) -> Tuple[int, Optional[int]]:
    """The patient pays for some of the items today (client, 19 Dec 2026): those go on a bill of their own, the rest stay
    to pay on another. Returns (the bill to take the money on, the bill left open). What is paid for can then be given,
    what is not is held until it is."""
    from src.routers import billing_hospital as bh
    with tx() as conn:
        b = (q(conn, f"SELECT b.*, {_UNTOUCHED} AS untouched FROM royan_billing b WHERE b.id = %s", (bill_id,)) or [None])[0]
        items = q(conn, "SELECT * FROM royan_bill_items WHERE billing_id = %s ORDER BY id", (bill_id,))
    if not b:
        raise LookupError("Bill not found")
    if not b["untouched"]:
        raise ValueError("Money, a discount or an HMO's share is already on this bill. Take part of the money instead.")
    wanted = {int(i) for i in item_ids}
    now, later = [i for i in items if i["id"] in wanted], [i for i in items if i["id"] not in wanted]
    if not now or len(now) != len(wanted):
        raise ValueError("Choose the items the patient is paying for. If the bill has just changed, open it again.")
    if not later:
        return bill_id, None
    bh.void_bill(bill_id, bh.VoidRequest(reason="Split: the patient pays for some of the items now"), user)
    made = []
    for part, notes in ((now, f"Items paid for now (from {b['bill_number']})"), (later, f"Still to pay (from {b['bill_number']})")):
        # the desk's fees keep the bill the doctor waits for; drugs and tests never hold the patient from the doctor
        stage = "services" if b["stage"] == "registration" and not any(i["category"] in _DESK or i["source"] in _DESK for i in part) else b["stage"]
        new = bh.create_coverage_bill(b["encounter_id"], int(b["patient_id"]), [bh.line_again(i) for i in part], user,
                                      entity=b["entity"] or _companies.main_code(), stage=stage, notes=notes)["bill"]["id"]
        bh._lines_moved([int(i["id"]) for i in part], new)
        made.append(new)
    return made[0], made[1]
