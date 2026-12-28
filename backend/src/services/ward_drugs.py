"""An admitted patient's drugs, from the pharmacy's shelf to the discharge (client, 17 Dec 2026).

The pharmacy knows what it issued to a nurse; only the nurse knows what the patient received. Before a patient goes home
the nurse confirms, drug by drug, how much was given. What was not given comes back: it leaves the bill, and goes back
on the shelf when it can be used again. Then the pharmacist closes the drugs and the bill is right.

    state            every drug of the visit: prescribed, issued, confirmed by the nurse
    confirm          the nurse's count is kept (nothing moves yet)
    finish           the pharmacist closes the drugs on that count: stock, bill and books follow
    take_off_bill    an issue that came back, off whatever bill it is on
    discharge_steps  where a patient stands on the way home, one line per step
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from src.db import audit_event
from src.fin.db import ex, q, q1, tx

OVER = ("cancelled", "returned")


def _f(v: Any) -> float:
    return float(v or 0)


def _issues(conn, rx_ids: List[int]) -> Dict[int, List[Dict[str, Any]]]:
    """Each issue, newest first, with what is left of it after returns."""
    out: Dict[int, List[Dict[str, Any]]] = {}
    for r in q(conn, """SELECT d.*, COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r WHERE r.dispensing_id = d.id), 0) AS returned
                        FROM royan_dispensing d WHERE d.prescription_id = ANY(%s) AND d.quantity_dispensed > 0
                        ORDER BY d.id DESC""", (rx_ids or [0],)):
        r["net"] = max(0.0, _f(r["quantity_dispensed"]) - _f(r["returned"]))
        out.setdefault(int(r["prescription_id"]), []).append(r)
    return out


def state(encounter_id: int) -> List[Dict[str, Any]]:
    with tx() as conn:
        rxs = q(conn, """SELECT id, drug_name, formulary_id, dosage, frequency, quantity, unit, status, is_open, paper_prescriber,
                                approval_status, given_confirmed_qty, given_confirmed_by, given_confirmed_at
                         FROM royan_prescriptions WHERE encounter_id = %s AND external_source IS NULL AND status <> ALL(%s) ORDER BY id""",
                (encounter_id, list(OVER)))
        ids = [int(r["id"]) for r in rxs]
        issues = _issues(conn, ids)
        doses: Dict[int, int] = {}
        for r in q(conn, """SELECT prescription_id AS id, count(*) AS n FROM royan_medication_admin WHERE prescription_id = ANY(%s) AND status = 'given' GROUP BY 1
                            UNION ALL
                            SELECT prescription_id, count(*) FROM royan_mar_entries WHERE prescription_id = ANY(%s) AND status = 'administered' GROUP BY 1""",
                   (ids or [0], ids or [0])):
            doses[int(r["id"])] = doses.get(int(r["id"]), 0) + int(r["n"])
    out = []
    for r in rxs:
        mine = issues.get(int(r["id"]), [])
        issued = sum(i["net"] for i in mine)
        out.append({
            "id": r["id"], "drug_name": r["drug_name"], "formulary_id": r["formulary_id"], "unit": r["unit"], "status": r["status"],
            "directions": " · ".join(x for x in (r["dosage"], r["frequency"]) if x and x != "as directed"),
            "is_open": bool(r["is_open"]), "prescribed": _f(r["quantity"]), "issued": issued, "remaining": max(0.0, _f(r["quantity"]) - issued),
            "approval_status": r["approval_status"],
            "collected": [{"by": i["collected_by"], "at": i["dispensed_at"], "quantity": i["net"]} for i in reversed(mine) if i["net"] > 0],
            "doses_recorded": doses.get(int(r["id"]), 0),
            "confirmed": None if r["given_confirmed_at"] is None else
                {"quantity": _f(r["given_confirmed_qty"]), "by": r["given_confirmed_by"], "at": r["given_confirmed_at"]},
        })
    return out


def _counts(drugs: List[Dict[str, Any]], lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The nurse's count matched to the drugs: never more than the pharmacy issued."""
    known = {int(d["id"]): d for d in drugs if d["is_open"] and d["issued"] > 0}
    out = []
    for l in lines:
        d = known.get(int(l["prescription_id"]))
        if not d:
            raise HTTPException(status_code=422, detail="One of these drugs has not been issued on this visit. Close this box and open it again.")
        if _f(l["given"]) > d["issued"] + 1e-9:
            raise HTTPException(status_code=422, detail=f"{d['drug_name']}: the pharmacy issued {d['issued']:g}, so {_f(l['given']):g} cannot have been given. "
                                                        "If more was given, the pharmacy issues the rest first.")
        out.append({**d, "given": _f(l["given"]), "back": d["issued"] - _f(l["given"]), "restock": bool(l.get("restock", True))})
    return out


def _keep(conn, counts: List[Dict[str, Any]], nurse: str) -> None:
    for c in counts:
        ex(conn, "UPDATE royan_prescriptions SET given_confirmed_qty = %s, given_confirmed_by = %s, given_confirmed_at = now() WHERE id = %s",
           (c["given"], nurse, c["id"]))


def confirm(encounter_id: int, lines: List[Dict[str, Any]], nurse: str, user: Dict[str, Any]) -> Dict[str, Any]:
    """The nurse says what the patient received. Nothing moves until the pharmacist closes the drugs on it."""
    counts = _counts(state(encounter_id), lines)
    if not counts:
        raise HTTPException(status_code=422, detail="No drug has been issued to this patient yet.")
    with tx() as conn:
        _keep(conn, counts, nurse)
    audit_event("ward_drugs_confirmed", {"nurse": nurse, "drugs": [{"drug": c["drug_name"], "issued": c["issued"], "given": c["given"]} for c in counts]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    back = [{"drug_name": c["drug_name"], "quantity": c["back"], "unit": c["unit"]} for c in counts if c["back"] > 0]
    return {"ok": True, "confirmed": len(counts), "to_return": back}


def take_off_bill(cuts: Dict[int, float], why: str, user: Dict[str, Any]) -> List[str]:
    """Ward issues that came back ({dispensing id: quantity}), off the bill they are on. Not billed yet: nothing to do, the
    bill reads the issue. Unpaid: the bill is revised. Money received: said, for the cashier to refund or keep as credit."""
    from src.routers.billing_hospital import BillReviseRequest, VoidRequest, revise_bill, void_bill
    notes: List[str] = []
    with tx() as conn:
        hit = q(conn, """SELECT i.id, i.billing_id, i.source_id, i.unit_price, b.bill_number, b.status,
                                EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void') AS has_payment,
                                EXISTS (SELECT 1 FROM royan_insurance_claims c WHERE c.billing_id = b.id AND c.status IN ('submitted', 'approved', 'paid')) AS claimed
                         FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                         WHERE i.source = 'rx_issue' AND i.source_id = ANY(%s) AND b.status <> 'void'""", ([str(k) for k in cuts] or ["0"],))
        whole = q(conn, "SELECT id, billing_id, quantity, source, source_id FROM royan_bill_items WHERE billing_id = ANY(%s)",
                  ([h["billing_id"] for h in hit] or [0],))
    for bill_id in dict.fromkeys(h["billing_id"] for h in hit):
        mine = [h for h in hit if h["billing_id"] == bill_id]
        worth = sum(cuts[int(h["source_id"])] * _f(h["unit_price"]) for h in mine)
        if mine[0]["claimed"]:
            notes.append(f"The HMO claim for bill {mine[0]['bill_number']} has already been sent: the HMO desk takes ₦{worth:,.2f} off it for what came back.")
            continue
        if mine[0]["has_payment"] or mine[0]["status"] in ("paid", "waived", "written_off"):
            notes.append(f"Bill {mine[0]['bill_number']} already has a payment: ₦{worth:,.2f} for what came back is for the cashier to refund or keep as credit.")
            from src.services import refunds
            refunds.suggest(bill_id, worth, "Ward drug came back after the bill was paid", "ward",
                            f"ward:{bill_id}:{'-'.join(str(h['source_id']) for h in mine)}:{worth:.2f}")
            continue
        keep = {int(i["id"]): _f(i["quantity"]) - (cuts.get(int(i["source_id"]), 0.0) if i["source"] == "rx_issue" and str(i["source_id"]).isdigit() else 0.0)
                for i in whole if i["billing_id"] == bill_id}
        keep = {k: v for k, v in keep.items() if v > 1e-9}
        if not keep:
            void_bill(int(bill_id), VoidRequest(reason=why), user)
            notes.append(f"Bill {mine[0]['bill_number']} voided: everything on it came back.")
        else:
            new = revise_bill(int(bill_id), BillReviseRequest(keep=keep, add=[], reason=why), user)["bill"]
            notes.append(f"Bill {mine[0]['bill_number']} is now {new.get('bill_number')}, without what came back.")
    return notes


def finish(encounter_id: int, lines: List[Dict[str, Any]], not_given: List[int], nurse: str, user: Dict[str, Any]) -> Dict[str, Any]:
    """Nothing more to give: the ward drugs are closed on what the nurse says the patient received. The bill goes first, so
    if it cannot be changed nothing else moves."""
    from src.constants import TABLE_PRESCRIPTIONS
    from src.db import db
    from src.services import prescription_changes
    drugs = state(encounter_id)
    said = {int(l["prescription_id"]) for l in lines}
    # what the nurse already confirmed in Roy stands, unless a count came with this call
    confirmed = [d for d in drugs if d["is_open"] and d["issued"] > 0 and d["confirmed"] and int(d["id"]) not in said]
    lines = lines + [{"prescription_id": d["id"], "given": min(d["confirmed"]["quantity"], d["issued"])} for d in confirmed]
    nurse = nurse or next((d["confirmed"]["by"] for d in confirmed), "")
    counts = _counts(drugs, lines)
    if counts and not nurse:
        raise HTTPException(status_code=422, detail="Enter the name of the nurse who says what the patient was given.")
    missed = [d["drug_name"] for d in drugs if d["is_open"] and d["issued"] > 0 and d["status"] != "discontinued" and int(d["id"]) not in {int(c["id"]) for c in counts}]
    if missed:
        raise HTTPException(status_code=422, detail=f"Say how much of each drug the patient received: {', '.join(missed)}.")
    never = [d for d in drugs if int(d["id"]) in set(not_given) and d["status"] == "pending"]
    if any(d["issued"] > 0 for d in never):
        raise HTTPException(status_code=422, detail="Some of that drug was issued. Enter how much the patient received instead.")
    why, me = f"Not given to the patient, confirmed by {nurse}", user.get("sub") or "pharmacy"
    with tx() as conn:
        issues = _issues(conn, [int(c["id"]) for c in counts])
    cuts: Dict[int, float] = {}
    for c in counts:
        left = c["back"]
        for i in issues.get(int(c["id"]), []):          # the last issue comes back first
            cut = min(left, i["net"])
            if cut > 1e-9:
                cuts[int(i["id"])] = cut
                left -= cut
    bill_notes = take_off_bill(cuts, why, user) if cuts else []
    restock = {int(i["id"]): c["restock"] for c in counts for i in issues.get(int(c["id"]), [])}
    put_back: List[Dict[str, Any]] = []
    with tx() as conn:
        for did, cut in cuts.items():
            r = q1(conn, "SELECT * FROM royan_dispensing WHERE id = %s FOR UPDATE", (did,))
            left = _f(r["quantity_dispensed"]) - cut
            ex(conn, """UPDATE royan_dispensing SET quantity_dispensed = %s, discount = LEAST(discount, %s * COALESCE(unit_cost, 0)),
                               amended_at = now(), amended_by = %s, amend_reason = %s WHERE id = %s""", (left, left, me, why, did))
            if restock[did]:
                if r.get("batch_id"):
                    ex(conn, "UPDATE royan_inventory_batches SET quantity_on_hand = quantity_on_hand + %s, updated_at = now() WHERE id = %s", (cut, r["batch_id"]))
                put_back.append({"dispensing_id": did, "quantity": cut, "drug_name": r["drug_name"], "batch_number": r["batch_number"]})
        _keep(conn, [c for c in counts if int(c["id"]) in said], nurse)
        for c in counts:
            if c["status"] == "discontinued":
                continue
            if c["given"] > 0:
                ex(conn, "UPDATE royan_prescriptions SET status = 'dispensed', modified_at = now() WHERE id = %s", (c["id"],))
            else:
                ex(conn, "UPDATE royan_prescriptions SET status = 'cancelled', not_given_reason = %s, modified_at = now(), modified_by = %s WHERE id = %s",
                   (why, me, c["id"]))
    from src.fin.integrations import after_commit
    stamp = f"{datetime.now(timezone.utc).timestamp():.0f}"
    for b in put_back:
        after_commit("DISPENSE_CHANGE", f"{b['dispensing_id']}-{stamp}", me, payload=b)
    for d in never:
        rx = db.table(TABLE_PRESCRIPTIONS).select("*").eq("id", d["id"]).execute().data[0]
        prescription_changes.not_given(rx, "Patient going home: not given", user)
    audit_event("ward_drugs_finished", {"nurse": nurse, "drugs": [{"drug": c["drug_name"], "issued": c["issued"], "given": c["given"], "back_on_shelf": c["restock"]}
                                                                  for c in counts], "not_given": [d["drug_name"] for d in never], "bill": bill_notes},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    after = [d for d in state(encounter_id) if d["status"] in ("pending", "partially_dispensed")]
    return {"ok": True, "closed": [{"id": c["id"], "drug_name": c["drug_name"], "given": c["given"]} for c in counts],
            "returned": [{"drug_name": c["drug_name"], "quantity": c["back"], "unit": c["unit"], "restocked": c["restock"]} for c in counts if c["back"] > 0],
            "not_given": [d["drug_name"] for d in never], "bill_notes": bill_notes,
            "waiting": [{"id": d["id"], "drug_name": d["drug_name"], "status": d["status"]} for d in after]}


def discharge_steps(encounter_id: int) -> Dict[str, Any]:
    """The way home, step by step, with where this patient stands. Money owed no longer keeps the bed (28 Dec 2026); the steps before it
    are what make the bill right."""
    from src.routers.queue_clinical import _outstanding_by_encounter
    from src.services.stay_billing import running_bill
    drugs = [d for d in state(encounter_id)]
    ward = [d for d in drugs if d["is_open"] and d["issued"] > 0]
    unsaid = [d for d in ward if not d["confirmed"]]
    waiting = [d for d in drugs if d["status"] in ("pending", "partially_dispensed")]
    to_return = [d for d in ward if d["confirmed"] and d["confirmed"]["quantity"] < d["issued"] - 1e-9]
    open_ids = {int(d["id"]) for d in waiting + to_return}
    bill = running_bill(encounter_id)
    owed = _outstanding_by_encounter([encounter_id]).get(encounter_id, 0.0)
    n = lambda k, what: f"{k} {what}{'' if k == 1 else 's'}"
    confirmed_by = next((d["confirmed"]["by"] for d in ward if d["confirmed"]), None)
    billed = bill["on_bills"] > 0 and bill["not_billed"] <= 0.009
    steps = [
        {"key": "confirm", "who": "Nurse", "label": "Confirm what the patient was given", "done": not unsaid,
         "detail": f"{n(len(unsaid), 'drug')} to confirm" if unsaid else f"Confirmed by {confirmed_by}" if ward else "No ward drugs to confirm"},
        {"key": "pharmacy", "who": "Pharmacy", "label": "Nothing more to give", "done": not open_ids,
         "detail": f"{n(len(open_ids), 'drug')} still open" if open_ids else "The pharmacy is done"},
        {"key": "bill", "who": "Ward or cashier", "label": "Generate the bill", "done": billed,
         "detail": f"₦{bill['not_billed']:,.0f} not on a bill yet" if bill["not_billed"] > 0.009 else "Nothing has been billed yet" if not billed else f"₦{bill['on_bills']:,.0f} billed"},
        {"key": "pay", "who": "Cashier", "label": "Take the payment", "done": billed and owed <= 0.009,
         "detail": f"₦{owed:,.0f} for the patient to pay. If they cannot pay now, Discharge still frees the bed: they wait on Awaiting payment until they pay"
                   if owed > 0.009 else "Nothing owed" if billed else "After the bill is made"},
        {"key": "discharge", "who": "Ward or doctor", "label": "Discharge patient", "done": False,
         "detail": "Writes the summary and frees the bed"},
    ]
    return {"encounter_id": encounter_id, "steps": steps, "owed": owed, "not_billed": bill["not_billed"],
            "next": next((s["key"] for s in steps if not s["done"]), None)}
