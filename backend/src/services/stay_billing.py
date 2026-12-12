"""Billing an admitted patient's stay: the nights in the bed, the charges the ward added, and everything ordered or
issued, put on a bill with a link to where each line came from so nothing is billed twice.

The nights are worked out from the bed, and the bed forgets the patient the moment it is freed. So a stay is billed
before the bed is freed or changed; until 12 Dec 2026 nothing did, and a discharge lost the room charge.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

DAY = 86400
ROOM, LINE = "room_nights", "inpatient_line"


class StayError(ValueError):
    """Something the ward can put right; shown to them as it is."""


def nights_between(start: dt.datetime, end: dt.datetime) -> int:
    """A bed is charged for the night as soon as the patient is in it: 1 up to 24 hours, then 2, and so on. A start still
    to come (tonight was paid for in the bed they moved from) is no night yet."""
    if end < start:
        return 0
    return max(1, -(-int((end - start).total_seconds()) // DAY))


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
    b["nights"] = nights_between(b["admitted_at"], min(now, b["discharge_at"]) if b["discharge_at"] else now)
    b["key"] = f"{encounter_id}:{b['id']}:{int(b['admitted_at'].timestamp())}"
    b["billed"] = int(q1(conn, """SELECT COALESCE(SUM(i.quantity), 0) AS n FROM royan_bill_items i JOIN royan_billing l ON l.id = i.billing_id
                                  WHERE i.source = %s AND i.source_id LIKE %s AND l.status <> 'void'""", (ROOM, b["key"] + ":%"))["n"])
    place = " · ".join(dict.fromkeys(x for x in (b["ward"], b["room"]) if x))
    b["label"] = f"{place or 'Ward'} bed {b['bed_number'] or ''}".strip()
    return b


def _room_item(room: Dict[str, Any], nights: int) -> Dict[str, Any]:
    # the key ends in the time it was billed: a voided bill's line never blocks billing the same nights again
    return {"description": f"{room['label']} - {nights} night{'' if nights == 1 else 's'}" + ("" if room["rate"] else " (no nightly rate set)"),
            "category": "ward", "quantity": nights, "unit_price": float(room["rate"]), "source": ROOM,
            "source_id": f"{room['key']}:{int(dt.datetime.now().timestamp() * 1000)}", "priced": bool(room["rate"])}


def unbilled(conn, encounter_id: int) -> Dict[str, List[Dict[str, Any]]]:
    """What this stay has run up that is on no bill yet, by company (Royan, Scancare)."""
    from src.services.stage_billing import unbilled_order_items
    groups = unbilled_order_items(conn, encounter_id)
    for l in q(conn, """SELECT l.* FROM royan_inpatient_bill_lines l WHERE l.encounter_id = %s AND l.quantity > 0
                          AND NOT EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.source = %s AND i.source_id = l.id::text)
                        ORDER BY l.charged_at, l.id""", (encounter_id, LINE)):
        groups["ROYAN"].append({"description": l["description"], "category": l["category"], "quantity": float(l["quantity"]),
                                "unit_price": float(l["unit_price"]), "source": LINE, "source_id": str(l["id"]), "priced": l["unit_price"] > 0})
    room = _room(conn, encounter_id)
    if room and room["nights"] > room["billed"]:
        groups["ROYAN"].insert(0, _room_item(room, room["nights"] - room["billed"]))
    return groups


def summary(encounter_id: int) -> Dict[str, Any]:
    with tx() as conn:
        items = [i for g in unbilled(conn, encounter_id).values() for i in g]
    return {"unbilled": items, "unbilled_total": round(sum(i["quantity"] * i["unit_price"] for i in items), 2)}


def bill_stay(encounter_id: int, user: Dict[str, Any], notes: str = "Ward stay") -> Dict[str, Any]:
    """Put everything not billed yet on a bill (one for Royan, one for Scancare). Nothing new: no bill."""
    from src.routers.billing_hospital import create_coverage_bill
    with tx() as conn:
        enc = q1(conn, "SELECT id, patient_id FROM royan_encounters WHERE id = %s", (encounter_id,))
        if not enc:
            raise LookupError(f"Visit {encounter_id} not found")
        groups = unbilled(conn, encounter_id)
    bills = [create_coverage_bill(encounter_id, int(enc["patient_id"]), [{k: v for k, v in i.items() if k != "priced"} for i in items],
                                  user, entity=entity, stage="services", notes=notes)["bill"]
             for entity, items in groups.items() if items]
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
            full = int((dt.datetime.now(dt.timezone.utc) - start).total_seconds() // DAY)
            rest = full - room["billed"]
            if rest > 0:
                item = _room_item(room, rest)
                ex(conn, """INSERT INTO royan_inpatient_bill_lines (encounter_id, patient_id, description, category, quantity, unit_price, total, charged_at, added_by)
                            VALUES (%s, %s, %s, 'ward', %s, %s, %s, %s, %s)""",
                   (enc, old["current_patient_id"], item["description"], rest, item["unit_price"], rest * item["unit_price"], start, user.get("sub")))
            # tonight was already billed in the old bed: the new bed starts with the next night
            start = start + dt.timedelta(days=max(full, room["billed"]))
        ex(conn, """UPDATE royan_beds SET status = 'occupied', current_patient_id = %s, current_encounter_id = %s, admitted_at = %s, notes = %s
                    WHERE id = %s""", (old["current_patient_id"], enc, start, old.get("notes"), to_bed_id))
        ex(conn, """UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL, admitted_at = NULL, notes = NULL
                    WHERE id = %s""", (bed_id,))
        ex(conn, "UPDATE royan_encounters SET bed_id = %s, ward_id = %s WHERE id = %s", (to_bed_id, new["ward_id"], enc))
        return {"ok": True, "encounter_id": enc, "bed_id": to_bed_id, "ward_id": new["ward_id"]}
