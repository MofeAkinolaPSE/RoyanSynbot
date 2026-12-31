"""Billing an admitted patient's stay: the nights in the bed, the charges the ward added, and everything ordered or
issued, put on a bill with a link to where each line came from so nothing is billed twice.

The nights are worked out from the bed, and the bed forgets the patient the moment it is freed. So a stay is billed
before the bed is freed or changed; until 12 Dec 2026 nothing did, and a discharge lost the room charge.
"""
from __future__ import annotations
from src.services.companies import swap_names

import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

ROOM, LINE = "room_nights", "inpatient_line"


class StayError(ValueError):
    """Something the ward can put right; shown to them as it is."""


LAGOS = dt.timezone(dt.timedelta(hours=1))      # no summer time


def nights_between(start: dt.datetime, end: dt.datetime) -> int:
    """A bed is charged for the night as soon as the patient is in it, and for another at every 12 noon after that day (the
    admin manager, 21 Dec 2026; until then every 24 hours from the admission). A start still to come (tonight was paid for
    in the bed they moved from) is no night yet."""
    if end < start:
        return 0
    if _every_24h():                     # Settings > Hospital rules: 1 up to 24 hours, then 2, and so on
        return max(1, -(-int((end - start).total_seconds()) // 86400))
    a, b = start.astimezone(LAGOS), end.astimezone(LAGOS)
    return max(1, (b.date() - a.date()).days + (1 if b.hour >= 12 else 0))


def _every_24h() -> bool:
    from src.services.hospital_settings import get as setting
    return setting("bed_night_rule") == "every_24h"


def nursing_days(start: dt.datetime, end: dt.datetime) -> int:
    """The daily nursing fee: the day they came in, and another at every 12 midnight (the admin manager, 21 Dec 2026)."""
    return (end.astimezone(LAGOS).date() - start.astimezone(LAGOS).date()).days + 1


def night_starts(start: dt.datetime, nights: int) -> dt.datetime:
    """When the night after so many nights begins: the start itself, or 12 noon that many days later."""
    if not nights:
        return start
    if _every_24h():
        return start + dt.timedelta(days=nights)
    return dt.datetime.combine(start.astimezone(LAGOS).date() + dt.timedelta(days=nights), dt.time(12), LAGOS)


def _room(conn, encounter_id: int) -> Optional[Dict[str, Any]]:
    """The bed this visit holds, its nightly rate (bed, else room, else ward), and the nights not billed yet."""
    b = q1(conn, """SELECT b.id, b.ward_id, b.bed_number, b.admitted_at, w.name AS ward, r.name AS room, e.discharge_at,
                           COALESCE(NULLIF(b.daily_rate, 0), NULLIF(r.daily_rate, 0), NULLIF(w.daily_rate, 0), 0) AS rate
                    FROM royan_beds b JOIN royan_encounters e ON e.id = b.current_encounter_id
                    LEFT JOIN royan_rooms r ON r.id = b.room_id LEFT JOIN royan_wards w ON w.id = b.ward_id
                    WHERE b.current_encounter_id = %s AND b.admitted_at IS NOT NULL ORDER BY b.admitted_at DESC LIMIT 1""", (encounter_id,))
    if not b:
        return None
    now = dt.datetime.now(dt.timezone.utc)
    until = min(now, b["discharge_at"]) if b["discharge_at"] else now
    b["nights"], b["nursing_days"] = nights_between(b["admitted_at"], until), nursing_days(b["admitted_at"], until)
    b["key"] = f"{encounter_id}:{b['id']}:{int(b['admitted_at'].timestamp())}"
    b["billed"] = int(q1(conn, """SELECT COALESCE(SUM(i.quantity), 0) AS n FROM royan_bill_items i JOIN royan_billing l ON l.id = i.billing_id
                                  WHERE i.source = %s AND i.source_id LIKE %s AND l.status <> 'void'""", (ROOM, b["key"] + ":%"))["n"])
    place = " · ".join(dict.fromkeys(x for x in (b["ward"], b["room"]) if x))
    b["label"] = f"{place or 'Ward'} bed {b['bed_number'] or ''}".strip()
    return b


def _room_item(room: Dict[str, Any], nights: int) -> Dict[str, Any]:
    # the key ends in the time it was billed: a voided bill's line never blocks billing the same nights again
    return {"description": f"{room['label']} - {nights} night{'' if nights == 1 else 's'}" + ("" if room["rate"] else " (no nightly rate set)"),
            "tariff_name": room.get("room"), "category": "ward", "quantity": nights, "unit_price": float(room["rate"]), "source": ROOM,
            "source_id": f"{room['key']}:{int(dt.datetime.now().timestamp() * 1000)}", "priced": bool(room["rate"])}


def _at_visit_prices(conn, visit: Dict[str, Any], items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    from src.services.stage_billing import _at_visit_prices as priced      # imported late: the two files use each other
    return priced(conn, visit, items)


def rooms_of(conn, encounter_ids: List[int]) -> Dict[int, Dict[str, Any]]:
    """The room each admitted patient is in, its price a night, the nights so far and those on no bill yet, for the cashier's
    lists (client, 19 Dec 2026). A patient who has left the bed: the room as it was billed."""
    ids = [int(i) for i in encounter_ids if i]
    if not ids:
        return {}
    out: Dict[int, Dict[str, Any]] = {}
    for r in q(conn, """SELECT COALESCE(i.encounter_id, b.encounter_id) AS e, i.description, i.unit_price, SUM(i.quantity) OVER (PARTITION BY COALESCE(i.encounter_id, b.encounter_id)) AS nights
                        FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                        WHERE i.source = %s AND b.status <> 'void' AND COALESCE(i.encounter_id, b.encounter_id) = ANY(%s) ORDER BY i.id""", (ROOM, ids)):
        out[int(r["e"])] = {"label": str(r["description"]).rsplit(" - ", 1)[0], "rate": float(r["unit_price"] or 0), "nights": int(r["nights"]),
                            "not_billed": 0, "here": False}
    for h in q(conn, "SELECT b.current_encounter_id AS e, e.patient_id FROM royan_beds b JOIN royan_encounters e ON e.id = b.current_encounter_id WHERE b.current_encounter_id = ANY(%s)", (ids,)):
        room = _room(conn, int(h["e"]))
        if not room:
            continue
        line = _at_visit_prices(conn, {"id": int(h["e"]), "patient_id": h["patient_id"]}, [_room_item(room, max(room["nights"], 1))])[0]
        due = max(room["nights"] - room["billed"], 0)
        if due:            # less the nights the cashier left off for good
            from src.services.bill_left_off import without
            due = int(sum(i["quantity"] for i in without(conn, int(h["e"]), [_room_item(room, due)])))
        earlier = out.get(int(h["e"]), {}).get("nights", 0) - room["billed"]      # nights already billed in a bed they moved from
        out[int(h["e"])] = {"label": room["label"], "rate": float(line["unit_price"] or 0), "nights": room["nights"] + max(earlier, 0),
                            "not_billed": due, "here": True}
    return out


def unbilled(conn, encounter_id: int, every: bool = False) -> Dict[str, List[Dict[str, Any]]]:
    """What this stay has run up that is on no bill yet, by company (Royan, Scancare)."""
    from src.services.stage_billing import main_company, not_charged, unbilled_order_items
    from src.services.bill_left_off import without
    if not_charged(conn, encounter_id):
        return unbilled_order_items(conn, encounter_id, every)      # nothing charged: every company's list is empty
    groups, stay = unbilled_order_items(conn, encounter_id, every), []
    room = _room(conn, encounter_id)
    if room and room["nights"] > room["billed"]:
        stay.insert(0, _room_item(room, room["nights"] - room["billed"]))
    from src.services.stay_services import nursing_item
    nursing = nursing_item(conn, encounter_id, room)
    if nursing:
        stay.append(nursing)
    stay = without(conn, encounter_id, stay, every)
    if stay:
        visit = q1(conn, "SELECT id, patient_id FROM royan_encounters WHERE id = %s", (encounter_id,)) or {}
        main = main_company()
        groups[main] = _at_visit_prices(conn, visit, stay) + groups.get(main, [])
    return groups


def summary(encounter_id: int) -> Dict[str, Any]:
    with tx() as conn:
        items = [i for g in unbilled(conn, encounter_id).values() for i in g]
    return {"unbilled": items, "unbilled_total": round(sum(i["quantity"] * i["unit_price"] for i in items), 2)}


KINDS = [   # how the stay's bill is laid out, and what each part is in plain words
    ("room", "Bed and room", "Each night in the bed; a new night is added at 12 noon"),
    ("pharmacy", "Drugs", "What the pharmacy has given this patient"),
    ("lab", "Laboratory tests", "Tests ordered on this stay"),
    ("imaging", "Scans (Scancare)", "Scans ordered on this stay, billed by Scancare"),
    ("procedure", "Surgery and procedures", "Booked in theatre or on the ward"),
    ("immunisation", "Vaccines", "Vaccines given on this stay"),
    ("consultation", "Doctors' fees", "Consultations and reviews"),
    ("nursing", "Nursing care", "The daily nursing fee; a new day is added at 12 midnight"),
    ("support", "Oxygen and equipment", "Oxygen, nebuliser, phototherapy and the like"),
    ("meals", "Meals", "Breakfast, lunch, dinner"),
    ("consumable", "Consumables", "Items used for this patient"),
    ("other", "Other services", "Added by the ward, the front desk or the cashier"),
]


def _kind(i: Dict[str, Any]) -> str:
    from src.services.stay_services import heading
    own = heading(i)
    if own:
        return own[0]
    if i.get("source") == ROOM or (i.get("category") == "ward"):
        return "room"
    c = i.get("category")
    if c == "procedure" and (i.get("source") or None) in _BY_HAND:
        # a service the cashier or front desk added (client, 24 Dec 2026: a blood transfusion added under Other services
        # showed under Surgery and procedures because the price list calls it a procedure)
        return "other"
    return c if c in {k for k, _, _ in KINDS} else "other"


# lines put on the bill by hand at the cashier or the front desk (Service / Other services), not booked in theatre or the ward
_BY_HAND = {None, "inpatient_line", "front_desk_service", "front_desk_extra", "counter_service", "manual"}


def _lab_order(i: Dict[str, Any]) -> Optional[int]:
    """The lab test a line charges, so the ward can take off one ordered wrongly (client, 22 Dec 2026)."""
    s = str(i.get("source_id") or "")
    return int(s) if i.get("source") == "lab_order" and s.isdigit() else None


def running_bill(encounter_id: int) -> Dict[str, Any]:
    """The whole stay in one list, whether it is on a bill already or not, so the ward, the doctor and the cashier read
    the same figure: what each line is, when, and where it stands. `asked` is what the pharmacy has been asked for and
    not given yet: it is charged when it is given (client, 14 Dec 2026)."""
    from src.services.stage_billing import _drug_price
    with tx() as conn:
        lines: List[Dict[str, Any]] = []
        for i in q(conn, """SELECT i.description, i.category, i.quantity, i.unit_price, i.gross_amount, i.source, i.source_id, i.created_at,
                                   b.bill_number, b.status, b.entity FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                            WHERE COALESCE(i.encounter_id, b.encounter_id) = %s AND b.status <> 'void' ORDER BY i.created_at, i.id""", (encounter_id,)):
            lines.append({"kind": _kind(i), "description": i["description"], "quantity": float(i["quantity"]), "unit_price": float(i["unit_price"]),
                          "total": round(float(i["gross_amount"] or 0), 2), "at": i["created_at"], "bill_number": i["bill_number"],
                          "state": "paid" if i["status"] == "paid" else "billed", "priced": True, "lab_order_id": _lab_order(i)})
        added = {str(r["id"]): r for r in q(conn, "SELECT id, notes, charged_at FROM royan_inpatient_bill_lines WHERE encounter_id = %s", (encounter_id,))}
        for i in (x for g in unbilled(conn, encounter_id).values() for x in g):
            own = added.get(str(i["source_id"]), {}) if i["source"] == LINE else {}
            lines.append({"kind": _kind(i), "description": i["description"], "quantity": float(i["quantity"]), "unit_price": float(i["unit_price"]),
                          "total": round(float(i["quantity"]) * float(i["unit_price"]), 2), "at": own.get("charged_at"), "notes": own.get("notes"), "bill_number": None,
                          "state": "open", "priced": i["priced"], "removable_id": int(i["source_id"]) if i["source"] == LINE else None,
                          "lab_order_id": _lab_order(i)})
        asked: List[Dict[str, Any]] = []
        for p in q(conn, """SELECT p.id, p.drug_name, p.formulary_id, p.quantity, p.unit, p.prescribed_at, p.asked_by_name,
                                   COALESCE((SELECT SUM(d.quantity_dispensed) FROM royan_dispensing d WHERE d.prescription_id = p.id), 0) AS given
                            FROM royan_prescriptions p WHERE p.encounter_id = %s AND p.external_source IS NULL AND p.is_open
                              AND p.status IN ('pending', 'partially_dispensed') ORDER BY p.prescribed_at""", (encounter_id,)):
            left = float(p["quantity"]) - float(p["given"])
            if left > 0:
                asked.append({"description": p["drug_name"], "quantity": left, "unit": p["unit"], "at": p["prescribed_at"], "by": p["asked_by_name"],
                              "unit_price": _drug_price(conn, p["formulary_id"], p["drug_name"]), "why": "prescription"})
        for l in q(conn, """SELECT l.item_name, l.formulary_id, l.quantity - l.qty_issued AS left, l.unit, r.requested_at, r.requested_by_name
                            FROM royan_requisition_lines l JOIN royan_requisitions r ON r.id = l.requisition_id
                            WHERE l.encounter_id = %s AND l.charge_patient AND l.qty_issued < l.quantity AND r.status IN ('requested', 'part_issued')
                            ORDER BY r.requested_at""", (encounter_id,)):
            asked.append({"description": l["item_name"], "quantity": float(l["left"]), "unit": l["unit"], "at": l["requested_at"],
                          "by": l["requested_by_name"], "unit_price": _drug_price(conn, l["formulary_id"], l["item_name"]), "why": "requisition"})
        paid = float(q1(conn, """SELECT COALESCE(SUM(p.amount), 0) AS n FROM royan_payments p JOIN royan_billing b ON b.id = p.billing_id
                                 WHERE b.encounter_id = %s AND b.status <> 'void' AND COALESCE(p.status, 'posted') <> 'void'""", (encounter_id,))["n"])
        owed = q1(conn, """SELECT COALESCE(SUM(b.hmo_covered), 0) AS hmo, COALESCE(SUM(b.discount), 0) AS discount FROM royan_billing b
                           WHERE b.encounter_id = %s AND b.status <> 'void'""", (encounter_id,))
    for a in asked:
        a["total"] = round(a["quantity"] * float(a["unit_price"] or 0), 2)
    groups = [{"kind": k, "label": swap_names(label), "about": swap_names(about), "total": round(sum(x["total"] for x in mine), 2), "lines": mine}
              for k, label, about in KINDS if (mine := [x for x in lines if x["kind"] == k])]
    total = round(sum(x["total"] for x in lines), 2)
    on_bills = round(sum(x["total"] for x in lines if x["state"] != "open"), 2)
    from src.fin import wallet
    with tx() as conn:
        pid = (q1(conn, "SELECT patient_id FROM royan_encounters WHERE id = %s", (encounter_id,)) or {}).get("patient_id")
        deposit = wallet.balances(conn, [pid]).get(pid, 0.0) if pid else 0.0
    return {"deposit": round(deposit, 2), "groups": groups, "total": total, "on_bills": on_bills, "not_billed": round(total - on_bills, 2), "paid": round(paid, 2),
            "bills": stay_bills(encounter_id), "hmo_covered": float(owed["hmo"]), "discount": float(owed["discount"]), "asked": asked,
            "asked_total": round(sum(a["total"] for a in asked), 2),
            "no_room_rate": any(x["kind"] == "room" and not x["priced"] for x in lines)}


def open_stays() -> List[Dict[str, Any]]:
    """Everyone in a bed now with what their stay has run up and not been billed: the cashier's running list."""
    with tx() as conn:
        stays = q(conn, """SELECT b.current_encounter_id AS encounter_id, b.current_patient_id AS patient_id, b.bed_number, b.admitted_at,
                                  w.name AS ward, p.mrn AS patient_mrn, p.first_name || ' ' || p.last_name AS patient_name, e.payer_type,
                                  EXISTS (SELECT 1 FROM royan_monthly_accounts m WHERE m.patient_id = p.id AND m.active) AS monthly
                           FROM royan_beds b JOIN royan_encounters e ON e.id = b.current_encounter_id
                           JOIN royan_patients p ON p.id = e.patient_id LEFT JOIN royan_wards w ON w.id = b.ward_id
                           ORDER BY upper(p.first_name), upper(p.last_name), b.id""")
        from src.services.hope_inpatients import first_admitted
        came_in = first_admitted([s["encounter_id"] for s in stays])      # carried over from Hope: when they really came in
        for s in stays:
            s["hope_admitted_at"] = came_in.get(s["encounter_id"])
            items = [i for g in unbilled(conn, s["encounter_id"]).values() for i in g]
            s["items"] = len(items)
            s["not_billed"] = round(sum(i["quantity"] * i["unit_price"] for i in items), 2)
            s["unpriced"] = sum(1 for i in items if not i["priced"])
            s["to_pay"] = 0.0
        owed = {int(r["encounter_id"]): float(r["owed"]) for r in q(conn, """SELECT b.encounter_id, SUM(GREATEST(b.patient_balance - COALESCE(p.paid, 0), 0)) AS owed
                    FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                         WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') p ON TRUE
                    WHERE b.encounter_id = ANY(%s) AND b.status NOT IN ('void', 'waived', 'written_off') GROUP BY 1""",
                    ([s["encounter_id"] for s in stays],))}
        from src.fin import wallet
        cards = wallet.balances(conn, [s["patient_id"] for s in stays])
        rooms = rooms_of(conn, [s["encounter_id"] for s in stays])
        for s in stays:
            s["room"] = rooms.get(int(s["encounter_id"]))
            s["deposit"] = round(cards.get(s["patient_id"], 0.0), 2)
            s["to_pay"] = round(owed.get(int(s["encounter_id"]), 0.0), 2)
    return stays


def voided_hint(encounter_id: int) -> str:
    """Said when Discharge finds a stay unpaid whose bill was voided: a void corrects a bill, it does not cancel the stay."""
    owing = (" If the patient may go home and pay later, an admin, finance or management opens the bill on Billing & Cashier"
             " and presses Discharge, balance owed: the bed is freed and the balance stays on the patient's account.")
    with tx() as conn:
        if not q1(conn, "SELECT 1 AS x FROM royan_billing WHERE encounter_id = %s AND status = 'void' LIMIT 1", (encounter_id,)):
            return owing
    return " If nothing should be charged for this stay, an admin, finance or management opens the bill on Billing & Cashier and presses Void all and discharge." + owing


def _joinable(conn, encounter_id: int, entity: str) -> List[int]:
    """The stay's bills that can still be rewritten: not paid in part, no discount, no claim sent, not released."""
    return [int(r["id"]) for r in q(conn, """SELECT b.id FROM royan_billing b WHERE b.encounter_id = %s AND b.entity = %s
                    AND b.status IN ('pending', 'disputed') AND b.external_source IS NULL AND b.released_at IS NULL
                    AND COALESCE(b.discount, 0) = 0 AND COALESCE(b.discount_status, 'none') <> 'pending'
                    AND NOT EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void')
                    AND NOT EXISTS (SELECT 1 FROM royan_insurance_claims c WHERE c.billing_id = b.id)
                    ORDER BY b.id""", (encounter_id, entity))]


def stay_bills(encounter_id: int) -> List[Dict[str, Any]]:
    """The stay's bills that stand, with what is still to pay on each."""
    with tx() as conn:
        rows = q(conn, """SELECT b.id, b.bill_number, b.status, b.entity, b.patient_id, b.encounter_id, b.patient_balance,
                                 COALESCE(b.hmo_covered, 0) AS hmo_covered, COALESCE(p.paid, 0) AS amount_paid,
                                 CASE WHEN b.status IN ('waived', 'written_off') THEN 0 ELSE GREATEST(b.patient_balance - COALESCE(p.paid, 0), 0) END AS outstanding
                          FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                               WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') p ON TRUE
                          WHERE b.encounter_id = %s AND b.status <> 'void' ORDER BY b.id""", (encounter_id,))
    for r in rows:
        for k in ("patient_balance", "hmo_covered", "amount_paid", "outstanding"):
            r[k] = round(float(r[k] or 0), 2)
    return rows


def came_in(conn, encounter_id: int) -> Optional[dt.datetime]:
    """When the patient was admitted: the bed's time, a stay carried over from Hope, or (bed freed since) the nights billed."""
    return q1(conn, """SELECT LEAST(
        (SELECT min(admitted_at) FROM royan_beds WHERE current_encounter_id = %(e)s),
        (SELECT min(COALESCE(first_admitted_at, admitted_at))::timestamptz FROM royan_ward_stay_history WHERE encounter_id = %(e)s),
        (SELECT to_timestamp(min(split_part(source_id, ':', 3)::bigint)) FROM royan_bill_items
          WHERE source = %(room)s AND source_id LIKE %(e)s || ':%%' AND split_part(source_id, ':', 3) ~ '^[0-9]+$')) AS at""",
              {"e": str(encounter_id), "room": ROOM})["at"]


def paid_on_stay(encounter_id: int, payments: List[Dict[str, Any]], on_card: float, outstanding: float) -> Dict[str, Any]:
    """What an inpatient has paid, as the cashier reads it (client, 19 Dec 2026): the deposit (money put on the patient card)
    and what was paid on admission count together; what was paid at OPD before the admission stands apart. The deposit still
    on the card is taken off the balance, though it is drawn only when the bill is settled."""
    with tx() as conn:
        since = came_in(conn, encounter_id)
    def at(p):
        v = p["received_at"]
        v = v if isinstance(v, dt.datetime) else dt.datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return v if v.tzinfo else v.replace(tzinfo=dt.timezone.utc)
    stand = [p for p in payments if (p.get("status") or "posted") != "void" and p.get("payment_method") not in ("waiver", "hmo")]
    before = [p for p in stand if since and p.get("received_at") and at(p) < since]
    during = [p for p in stand if p not in before]
    drawn = sum(float(p["amount"]) for p in during if p.get("payment_method") == "wallet")
    direct = [p for p in during if p.get("payment_method") != "wallet"]
    deposit = round(on_card + drawn, 2)
    return {"opd": round(sum(float(p["amount"]) for p in before), 2), "deposit": deposit,
            "payments": [{"at": p["received_at"], "method": p["payment_method"], "amount": float(p["amount"]), "receipt_number": p.get("receipt_number")} for p in direct],
            "total": round(deposit + sum(float(p["amount"]) for p in direct), 2),
            "balance": round(max(outstanding - on_card, 0), 2), "left": round(max(on_card - outstanding, 0), 2)}


def open_items(encounter_id: int, entity: Optional[str] = None) -> List[Dict[str, Any]]:
    """What the stay has used that is on no bill yet, for the printed invoice."""
    from src.services.stage_billing import main_company
    with tx() as conn:
        return [{k: i.get(k) for k in ("description", "category", "quantity", "unit_price", "source", "source_id", "service_code", "service_id", "not_covered", "patient_pays")}
                for i in unbilled(conn, encounter_id).get(entity or main_company(), [])]


def rest_of_stay(encounter_id: int, bill_id: int) -> Optional[Dict[str, Any]]:
    """For the cashier with one bill of an admitted patient open: what the stay owes besides it. None for a visit
    without a bed."""
    with tx() as conn:
        e = q1(conn, "SELECT bed_id, encounter_type FROM royan_encounters WHERE id = %s", (encounter_id,))
        if not e or not (e["bed_id"] or (e["encounter_type"] or "") == "inpatient"):
            return None
        waiting = [i for g in unbilled(conn, encounter_id).values() for i in g]
    others = [b for b in stay_bills(encounter_id) if b["id"] != bill_id and b["outstanding"] > 0.009]
    new = round(sum(i["quantity"] * i["unit_price"] for i in waiting), 2)
    return {"encounter_id": encounter_id, "not_billed": new, "waiting": len(waiting), "bills": others,
            "more": round(new + sum(b["outstanding"] for b in others), 2)}


def _join(encounter_id: int, entity: str, bill_ids: List[int], new: List[Dict[str, Any]], user: Dict[str, Any], notes: str) -> Dict[str, Any]:
    """One bill in place of several: the old ones are voided (the books follow) and their lines raised again on one."""
    from src.routers import billing_hospital as bh
    with tx() as conn:
        old = q(conn, "SELECT * FROM royan_bill_items WHERE billing_id = ANY(%s) ORDER BY billing_id, id", (bill_ids,))
        first = q1(conn, "SELECT patient_id, stage FROM royan_billing WHERE id = %s", (bill_ids[0],))
    items = [bh.line_again(i) for i in old]
    for b in bill_ids:
        bh.void_bill(b, bh.VoidRequest(reason="Joined into one bill for the stay"), user)
    out = bh.create_coverage_bill(encounter_id, int(first["patient_id"]), items + new, user, entity=entity, stage=first["stage"] or "services", notes=notes)
    if out["bill"].get("id"):
        bh._lines_moved([int(i["id"]) for i in old], out["bill"]["id"])
    return out["bill"]


def bill_stay(encounter_id: int, user: Dict[str, Any], notes: str = "Ward stay") -> Dict[str, Any]:
    """One bill for the whole stay (one for Royan, one for Scancare): what is new joins the bill not paid yet, and
    several unpaid bills become one (client, 17 Dec 2026: the cashier saw one drug, not the stay). A bill with money on
    it stays as it is, and what came after goes on the next. Nothing new and one bill already: nothing is done."""
    from src.routers.billing_hospital import create_coverage_bill
    from src.services.stay_visit import gather
    try:     # what went on another visit of theirs during the stay comes onto it first (client, 31 Dec 2026)
        gather(encounter_id, user)
    except Exception:
        import logging
        logging.getLogger(__name__).exception("gathering the other visits onto stay %s", encounter_id)
    with tx() as conn:
        enc = q1(conn, "SELECT id, patient_id FROM royan_encounters WHERE id = %s", (encounter_id,))
        if not enc:
            raise LookupError(f"Visit {encounter_id} not found")
        groups = unbilled(conn, encounter_id)
        held = {entity: _joinable(conn, encounter_id, entity) for entity in groups}
    bills = []
    for entity, items in groups.items():
        new = [{k: v for k, v in i.items() if k != "priced"} for i in items]
        if held[entity] and (new or len(held[entity]) > 1):
            bills.append(_join(encounter_id, entity, held[entity], new, user, notes))
        elif new:
            bills.append(create_coverage_bill(encounter_id, int(enc["patient_id"]), new, user, entity=entity, stage="services", notes=notes)["bill"])
    if bills:
        with tx() as conn:   # left owing: the amount said on the bill follows what is owed now
            ex(conn, """UPDATE royan_encounters SET discharge_owing_amount = (SELECT COALESCE(SUM(GREATEST(b.patient_balance - COALESCE((SELECT SUM(p.amount)
                                FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void'), 0), 0)), 0)
                                FROM royan_billing b WHERE b.encounter_id = %s AND b.status IN ('pending', 'partial', 'disputed'))
                        WHERE id = %s AND discharge_owing_at IS NOT NULL""", (encounter_id, encounter_id))
    return {"bills": bills, "total": round(sum(i["quantity"] * i["unit_price"] for g in groups.values() for i in g), 2),
            "unpriced": [i["description"] for g in groups.values() for i in g if not i["priced"]]}


def move_bed(bed_id: int, to_bed_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """Move the patient to another bed on the same stay. Full days in the old bed become a ward charge at its rate; the
    day that is running goes with the patient, so the nights add up to the length of the stay."""
    with tx() as conn:
        beds = {b["id"]: b for b in q(conn, "SELECT * FROM royan_beds WHERE id = ANY(%s) ORDER BY id FOR UPDATE", ([bed_id, to_bed_id],))}
        old, new = beds.get(bed_id), beds.get(to_bed_id)
        if not old or not new or bed_id == to_bed_id:
            raise LookupError("Bed not found")
        if not old["current_encounter_id"]:
            raise StayError("No patient with an open visit is in this bed.")
        if new["status"] != "available":
            raise StayError(f"That bed is {new['status']}. Choose a free one.")
        enc = int(old["current_encounter_id"])
        start, room = old["admitted_at"], _room(conn, enc)
        if room and room["id"] == bed_id:
            full = max(room["nights"] - 1, 0)        # the night running now is charged at the new bed
            rest = full - room["billed"]
            if rest > 0:
                visit = q1(conn, "SELECT id, patient_id FROM royan_encounters WHERE id = %s", (enc,)) or {}
                item = _at_visit_prices(conn, visit, [_room_item(room, rest)])[0]
                ex(conn, """INSERT INTO royan_inpatient_bill_lines (encounter_id, patient_id, description, category, quantity, unit_price, total, charged_at, added_by)
                            VALUES (%s, %s, %s, 'ward', %s, %s, %s, %s, %s)""",
                   (enc, old["current_patient_id"], item["description"], rest, item["unit_price"], rest * item["unit_price"], start, user.get("sub")))
            # tonight was already billed in the old bed: the new bed starts with the next night
            start = night_starts(start, max(full, room["billed"]))
        ex(conn, """UPDATE royan_beds SET status = 'occupied', current_patient_id = %s, current_encounter_id = %s, admitted_at = %s, notes = %s
                    WHERE id = %s""", (old["current_patient_id"], enc, start, old.get("notes"), to_bed_id))
        ex(conn, """UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL, admitted_at = NULL, notes = NULL
                    WHERE id = %s""", (bed_id,))
        ex(conn, "UPDATE royan_encounters SET bed_id = %s, ward_id = %s WHERE id = %s", (to_bed_id, new["ward_id"], enc))
        return {"ok": True, "encounter_id": enc, "bed_id": to_bed_id, "ward_id": new["ward_id"]}


# ─── Left the bed owing (client, 28 Dec 2026) ──────────────────────────────────────────────────────────────────────
# The ward discharges a patient who has not paid: the bed is freed for the next admission, the bills stay as they are,
# and the patient waits on "Awaiting payment" (wards, IPD queue) until what they owe is paid; then they leave the list.

_STILL_OWED = """SELECT b.encounter_id, b.id, b.bill_number, GREATEST(b.patient_balance - COALESCE(p.paid, 0), 0) AS owed
                 FROM royan_billing b LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                      WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') p ON TRUE
                 WHERE b.encounter_id = ANY(%s) AND b.external_source IS NULL AND b.status IN ('pending', 'partial', 'disputed')
                   AND b.patient_balance - COALESCE(p.paid, 0) > 0.009"""


def left_owing(encounter_id: int, owed: float, user: Dict[str, Any], reason: str = "Discharged by the ward before paying") -> None:
    """The patient leaves the bed with money owed: kept on the visit (who, when, how much) and the cashier, finance and
    management are told. An admin's Discharge, balance owed already set it; that is kept."""
    from src.db import audit_event
    from src.services.staff_workspace import notify
    me = user.get("sub") or "system"
    with tx() as conn:
        who = q1(conn, """SELECT COALESCE(s.full_name, u.email) AS name FROM royan_users u LEFT JOIN royan_staff s ON s.user_id = u.id
                          WHERE u.id::text = %s""", (str(me),))
        who = (who or {}).get("name") or user.get("email") or me
        row = q1(conn, """UPDATE royan_encounters SET discharge_owing_at = now(), discharge_owing_by = %s, discharge_owing_reason = %s,
                                 discharge_owing_amount = %s WHERE id = %s AND discharge_owing_at IS NULL
                          RETURNING patient_id, (SELECT mrn FROM royan_patients WHERE id = patient_id) AS mrn,
                                    (SELECT concat_ws(' ', first_name, last_name) FROM royan_patients WHERE id = patient_id) AS name""",
                 (who, reason[:500], round(owed, 2), encounter_id))
        if not row:
            return
        people = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]",
                                     (["admin", "finance", "management", "cashier"],))]
        try:
            notify(conn, people, "system", "info", f"Left the bed owing \u20a6{owed:,.2f}: {row['name']} ({row['mrn']})",
                   f"Discharged by {who}; the bed is free. Take the payment at the cashier: they stay on Awaiting payment until it is paid.",
                   link_type="url", link_id=f"/hospital/billing?status=all&q={row['mrn']}", actor=str(me))
        except Exception:
            pass
    audit_event("visit_left_owing", {"encounter_id": encounter_id, "owed": round(owed, 2), "by": who, "reason": reason},
                actor_id=me, subject_type="encounter", subject_id=str(encounter_id))


def awaiting_payment() -> List[Dict[str, Any]]:
    """Discharged with money owed and not yet paid, oldest first. Paid (or the bill voided, waived or written off): gone."""
    with tx() as conn:
        visits = q(conn, """SELECT e.id AS encounter_id, e.patient_id, e.discharge_at, e.discharge_owing_at, e.discharge_owing_by,
                                   e.discharge_owing_reason, e.discharge_owing_amount, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name,
                                   p.phone, w.name AS ward, bd.bed_number
                            FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
                            LEFT JOIN royan_wards w ON w.id = e.ward_id LEFT JOIN royan_beds bd ON bd.id = e.bed_id
                            WHERE e.discharge_owing_at IS NOT NULL AND e.status = 'discharged' ORDER BY e.discharge_owing_at""")
        if not visits:
            return []
        bills: Dict[int, List[Dict[str, Any]]] = {}
        for b in q(conn, _STILL_OWED, ([v["encounter_id"] for v in visits],)):
            bills.setdefault(int(b["encounter_id"]), []).append({"bill_id": b["id"], "bill_number": b["bill_number"], "owed": round(float(b["owed"]), 2)})
        from src.services.stay_visit import owed_elsewhere
        for v in visits:       # a bill of the stay left on another visit is still owed (client, 31 Dec 2026)
            mine = bills.setdefault(int(v["encounter_id"]), [])
            seen = {b["bill_id"] for b in mine}
            mine += [{k: o[k] for k in ("bill_id", "bill_number", "owed")} for o in owed_elsewhere(conn, int(v["encounter_id"])) if o["bill_id"] not in seen]
    out = []
    for v in visits:
        owing = bills.get(int(v["encounter_id"]))
        if owing:
            out.append({**v, "discharge_owing_amount": float(v["discharge_owing_amount"] or 0), "bills": owing,
                        "owed": round(sum(b["owed"] for b in owing), 2)})
    return out
