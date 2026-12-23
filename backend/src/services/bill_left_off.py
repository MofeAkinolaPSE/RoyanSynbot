"""What the cashier took off a visit's bill and is not to be charged (client, 19 Dec 2026). Without it a line taken off
an inpatient's bill was "not billed yet" again, and came back by itself when the payment was taken."""
from __future__ import annotations

from typing import Any, Dict, List

from src.fin.db import ex, q

BY_THE_DAY = {"room_nights": 3, "nursing_days": 1}      # counted in nights or days: part of it can be left off. The key's parts before the time it was billed


def key(source: str, source_id: Any) -> str:
    parts = str(source_id).split(":void:")[0].split(":")
    return ":".join(parts[:BY_THE_DAY[source]]) if source in BY_THE_DAY else ":".join(parts)


def leave(conn, encounter_id: int, item: Dict[str, Any], quantity: float, reason: str, by: str) -> None:
    ex(conn, """INSERT INTO royan_bill_left_off (encounter_id, source, source_key, quantity, description, amount, reason, left_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
       (encounter_id, item["source"], key(item["source"], item["source_id"]), quantity, item["description"],
        round(quantity * float(item.get("unit_price") or 0), 2), reason, by))


CASHIER_NOTE = "Taken off the bill at the cashier"


def follow_lab(conn, left: List[Dict[str, Any]], back: List[Dict[str, Any]], reason: str) -> None:
    """Lab tests taken off a bill are cancelled in the lab when no work was done on them; put back, they return."""
    def ids(items):
        return [int(str(i["source_id"]).split(":void:")[0]) for i in items
                if i.get("source") == "lab_order" and str(i.get("source_id") or "").split(":void:")[0].isdigit()]
    off, on = ids(left), ids(back)
    if off:
        ex(conn, """UPDATE royan_lab_orders SET status = 'cancelled', updated_at = now(),
                           notes = concat_ws(' · ', NULLIF(notes, ''), %s)
                     WHERE id = ANY(%s) AND status = 'ordered'
                       AND NOT EXISTS (SELECT 1 FROM royan_lab_specimens s WHERE s.lab_order_id = royan_lab_orders.id)""",
           (f"{CASHIER_NOTE}: {reason}"[:300], off))
    if on:
        ex(conn, """UPDATE royan_lab_orders SET status = 'ordered', updated_at = now()
                     WHERE id = ANY(%s) AND status = 'cancelled' AND notes LIKE %s""", (on, f"%{CASHIER_NOTE}%"))


def put_back(conn, encounter_id: int, item: Dict[str, Any]) -> None:
    ex(conn, "DELETE FROM royan_bill_left_off WHERE encounter_id = %s AND source = %s AND source_key = %s",
       (encounter_id, item["source"], key(item["source"], item["source_id"])))


def without(conn, encounter_id: int, items: List[Dict[str, Any]], every: bool = False) -> List[Dict[str, Any]]:
    """The lines still to charge. With `every`, what was left off is given too, marked `left_off`, to be put back."""
    off: Dict[tuple, float] = {}
    for r in q(conn, "SELECT source, source_key, SUM(quantity) AS n FROM royan_bill_left_off WHERE encounter_id = %s GROUP BY 1, 2", (encounter_id,)):
        off[(r["source"], r["source_key"])] = float(r["n"])
    if not off:
        return items
    out: List[Dict[str, Any]] = []
    for i in items:
        n = off.get((i.get("source"), key(i["source"], i["source_id"]))) if i.get("source") and i.get("source_id") is not None else None
        if not n:
            out.append(i)
            continue
        here = min(n, float(i["quantity"])) if i["source"] in BY_THE_DAY else float(i["quantity"])
        rest = float(i["quantity"]) - here
        if rest > 0:
            out.append(_by_days(i, rest))
        if every:
            out.append({**_by_days(i, here), "left_off": True})
    return out


def _by_days(i: Dict[str, Any], n: float) -> Dict[str, Any]:
    if i["source"] not in BY_THE_DAY or n == float(i["quantity"]):
        return i
    n, word = int(n), "night" if i["source"] == "room_nights" else "day"
    return {**i, "quantity": n, "description": f"{str(i['description']).rsplit(' - ', 1)[0]} - {n} {word}{'' if n == 1 else 's'}"}
