"""Monthly billing (client, 17 Dec 2026): a patient who comes in through the month on a running tab and gets one bill at
the end of it. The other way round from the patient card, which is paid before.

While a patient is on it nothing is held at the till: the doctor, the lab, the pharmacy and Scancare serve them, and a
visit closes without a payment. What every visit has run up gathers on one line under Billing > Awaiting Generation. When
the bill is generated, all of it becomes one bill (one for Royan, one for Scancare), each item with its own date, and it is
paid like any other. A patient in a bed is billed for the stay as every inpatient is; the stay joins the tab when they go home.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional

from src.services import companies
from src.fin.db import ex, q, q1, tx

LAGOS = dt.timezone(dt.timedelta(hours=1))
LOOK_BACK = "180 days"       # orders on no bill at all are looked for this far back; what is on a bill is found however old

# A bill still on the tab: the patient's own, untouched, and not generated as a month's bill yet (b = bill, e = its visit)
ON_TAB = """b.external_source IS NULL AND b.monthly_bill_at IS NULL AND b.released_at IS NULL AND b.status IN ('pending', 'disputed')
    AND COALESCE(b.discount, 0) = 0 AND COALESCE(b.discount_status, 'none') <> 'pending' AND COALESCE(e.payer_type, 'private') NOT IN ('hmo', 'staff')
    AND (COALESCE(b.hmo_covered, 0) = 0 OR b.hmo_id IS NULL)
    AND EXISTS (SELECT 1 FROM royan_monthly_accounts ma WHERE ma.patient_id = b.patient_id AND ma.active)
    AND NOT EXISTS (SELECT 1 FROM royan_payments mp WHERE mp.billing_id = b.id AND COALESCE(mp.status, 'posted') <> 'void')
    AND NOT EXISTS (SELECT 1 FROM royan_insurance_claims mc WHERE mc.billing_id = b.id)"""
IN_BED = "EXISTS (SELECT 1 FROM royan_beds bd WHERE bd.current_encounter_id = e.id)"


def on_account(conn, patient_id: Any) -> bool:
    return bool(patient_id and q1(conn, "SELECT 1 AS x FROM royan_monthly_accounts WHERE patient_id = %s AND active", (patient_id,)))


def members(conn, patient_ids: List[Any]) -> set:
    """Which of these patients are on monthly billing, for the tag beside their name."""
    ids = [int(p) for p in patient_ids if p]
    return {int(r["patient_id"]) for r in q(conn, "SELECT patient_id FROM royan_monthly_accounts WHERE active AND patient_id = ANY(%s)", (ids,))} if ids else set()


def price_list(conn, patient_id: Any) -> Any:
    """The prices agreed with this patient, kept from Hope; None: our own list."""
    return (q1(conn, "SELECT price_hmo_id FROM royan_monthly_accounts WHERE patient_id = %s AND active", (patient_id,)) or {}).get("price_hmo_id")


def switch(conn, patient_id: int, on: bool, by: Any) -> None:
    """Put a patient on monthly billing or take them off. Off: what is on the tab goes to the cashier's bills to collect."""
    if on:
        ex(conn, """INSERT INTO royan_monthly_accounts (patient_id, opened_by) VALUES (%s, %s)
                    ON CONFLICT (patient_id) DO UPDATE SET active = true, opened_at = now(), opened_by = EXCLUDED.opened_by, closed_at = NULL, closed_by = NULL
                    WHERE NOT royan_monthly_accounts.active""", (patient_id, str(by or "")))
    else:
        ex(conn, "UPDATE royan_monthly_accounts SET active = false, closed_at = now(), closed_by = %s WHERE patient_id = %s AND active", (str(by or ""), patient_id))


def _end(upto: Optional[dt.date]) -> Optional[dt.datetime]:
    return dt.datetime.combine(upto + dt.timedelta(days=1), dt.time(), LAGOS) if upto else None


def _tab(conn, patient_id: Optional[int] = None, upto: Optional[dt.date] = None) -> Dict[int, Dict[str, Any]]:
    """Per patient: the lines on the tab, from bills already written and from orders on no bill yet."""
    from src.services.cashier_list import ORDERS_NOT_BILLED, where_seen
    from src.services.stage_billing import unbilled_order_items
    args = {"pid": patient_id, "end": _end(upto)}
    out: Dict[int, Dict[str, Any]] = {}

    def add(pid, at, enc, seen, line):
        out.setdefault(int(pid), {"lines": [], "bills": {}})["lines"].append({"encounter_id": enc, "at": at, "seen_at": seen or "Outpatient visit", **line})

    for i in q(conn, f"""SELECT i.*, b.entity, b.bill_number, b.stage AS bill_stage, b.patient_id AS pid, COALESCE(i.encounter_id, b.encounter_id) AS enc,
                                COALESCE(e.created_at, b.billed_at) AS at, e.clinic_specialty, e.visit_purpose
                         FROM royan_billing b JOIN royan_bill_items i ON i.billing_id = b.id LEFT JOIN royan_encounters e ON e.id = b.encounter_id
                         WHERE {ON_TAB} AND NOT COALESCE({IN_BED}, false) AND (%(pid)s::bigint IS NULL OR b.patient_id = %(pid)s)
                           AND (%(end)s::timestamptz IS NULL OR COALESCE(e.created_at, b.billed_at) < %(end)s)
                         ORDER BY COALESCE(e.created_at, b.billed_at), b.id, i.id""", args):
        entity = i["entity"] or companies.main()["code"]
        add(i["pid"], i["at"], i["enc"], where_seen(i), {
            "description": i["description"], "category": i["category"], "quantity": float(i["quantity"]), "unit_price": float(i["unit_price"]),
            "entity": entity, "bill_id": i["billing_id"], "row": i})
        out[int(i["pid"])]["bills"].setdefault(entity, set()).add(int(i["billing_id"]))
    for c in q(conn, f"""SELECT c.id, c.patient_id, c.created_at, c.clinic_specialty, c.visit_purpose FROM (
                             SELECT e.* FROM royan_encounters e JOIN royan_monthly_accounts m ON m.patient_id = e.patient_id AND m.active
                             WHERE e.external_source IS NULL AND e.created_at > now() - interval '{LOOK_BACK}' AND COALESCE(e.payer_type, 'private') NOT IN ('hmo', 'staff')
                               AND COALESCE(e.status, '') NOT IN ('cancelled', 'removed') AND NOT {IN_BED}
                               AND (%(pid)s::bigint IS NULL OR e.patient_id = %(pid)s) AND (%(end)s::timestamptz IS NULL OR e.created_at < %(end)s)) c
                         CROSS JOIN LATERAL (SELECT count(*) AS n FROM ({ORDERS_NOT_BILLED}) w) o WHERE o.n > 0 ORDER BY c.created_at, c.id""", args):
        for entity, items in unbilled_order_items(conn, c["id"]).items():
            for i in items:
                add(c["patient_id"], c["created_at"], c["id"], where_seen(c), {
                    "description": i["description"], "category": i["category"], "quantity": float(i["quantity"]), "unit_price": float(i["unit_price"]),
                    "entity": entity, "bill_id": None, "new": i})
    for t in out.values():
        for line in t["lines"]:
            line["total"] = round(line["quantity"] * line["unit_price"], 2)
        t["lines"].sort(key=lambda x: (x["at"], x["bill_id"] is None))
    return out


def accounts(patient_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Everyone on monthly billing, A-Z, with what is on the tab now, what is from before this month, and what is still to
    pay on bills already generated."""
    month = dt.datetime.now(LAGOS).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    with tx() as conn:
        rows = q(conn, """SELECT m.patient_id, m.opened_at, m.source, p.mrn AS patient_mrn, p.phone, trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name,
                                 (SELECT max(e.created_at) FROM royan_encounters e WHERE e.patient_id = p.id) AS last_visit,
                                 (SELECT concat_ws(' · bed ', w.name, b.bed_number) FROM royan_beds b LEFT JOIN royan_wards w ON w.id = b.ward_id
                                   WHERE b.current_patient_id = p.id LIMIT 1) AS in_bed
                          FROM royan_monthly_accounts m JOIN royan_patients p ON p.id = m.patient_id
                          WHERE m.active AND (%s::bigint IS NULL OR p.id = %s) ORDER BY upper(p.first_name), upper(p.last_name), p.id""", (patient_id, patient_id))
        tabs = _tab(conn, patient_id)
        owed = {int(r["patient_id"]): float(r["owed"] or 0) for r in q(conn, f"""
            SELECT b.patient_id, SUM(GREATEST(b.patient_balance - COALESCE(p.paid, 0), 0)) AS owed
            FROM royan_billing b LEFT JOIN royan_encounters e ON e.id = b.encounter_id
            LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') p ON true
            WHERE b.patient_id = ANY(%s) AND b.external_source IS NULL AND b.status NOT IN ('void', 'waived', 'written_off') AND NOT ({ON_TAB})
            GROUP BY 1""", ([r["patient_id"] for r in rows],))}
    for r in rows:
        lines = tabs.get(int(r["patient_id"]), {}).get("lines", [])
        r.update(items=len(lines), visits=len({x["encounter_id"] for x in lines}), total=round(sum(x["total"] for x in lines), 2),
                 since=lines[0]["at"] if lines else None, unpriced=sum(1 for x in lines if x["unit_price"] <= 0),
                 earlier=round(sum(x["total"] for x in lines if x["at"] < month), 2), owed=round(owed.get(int(r["patient_id"]), 0.0), 2))
    return rows


def detail(patient_id: int) -> Dict[str, Any]:
    """The tab visit by visit, every item with its price."""
    row = next(iter(accounts(patient_id)), None)
    if not row:
        raise LookupError("This patient is not on monthly billing")
    visits: Dict[Any, Dict[str, Any]] = {}
    with tx() as conn:
        for x in _tab(conn, patient_id).get(int(patient_id), {}).get("lines", []):
            v = visits.setdefault(x["encounter_id"], {"encounter_id": x["encounter_id"], "at": x["at"], "seen_at": x["seen_at"], "total": 0.0, "lines": []})
            v["total"] = round(v["total"] + x["total"], 2)
            v["lines"].append({k: x[k] for k in ("description", "category", "quantity", "unit_price", "total", "entity")})
        bills, payments = _written(conn, patient_id)
    return {**row, "detail": list(visits.values()), "bills": bills, "payments": payments}


def _written(conn, patient_id: int) -> tuple:
    """The patient's last bills (one generated for a month, or written on a visit) and payments, newest first."""
    bills = q(conn, f"""SELECT b.id, b.bill_number, b.billed_at, b.status, COALESCE(b.entity, royan_main_company()) AS entity, b.encounter_id, b.monthly_bill_at, b.notes,
                               b.patient_balance AS due, COALESCE(p.paid, 0) AS paid, COALESCE({ON_TAB}, false) AS on_tab,
                               (SELECT count(*) FROM royan_bill_items i WHERE i.billing_id = b.id) AS items
                        FROM royan_billing b LEFT JOIN royan_encounters e ON e.id = b.encounter_id
                        LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') p ON true
                        WHERE b.patient_id = %s AND b.external_source IS NULL AND b.status <> 'void' ORDER BY b.billed_at DESC, b.id DESC LIMIT 40""", (patient_id,))
    for b in bills:
        b.update(due=float(b["due"] or 0), paid=float(b["paid"]))
        b["owing"] = round(max(b["due"] - b["paid"], 0), 2) if b["status"] in ("pending", "partial", "disputed") else 0.0
    payments = q(conn, """SELECT p.id, p.billing_id, b.bill_number, p.received_at, p.amount, p.payment_method AS method, p.receipt_number
                          FROM royan_payments p LEFT JOIN royan_billing b ON b.id = p.billing_id
                          WHERE p.patient_id = %s AND p.external_source IS NULL AND COALESCE(p.status, 'posted') <> 'void' ORDER BY p.received_at DESC LIMIT 20""", (patient_id,))
    for p in payments:
        p["amount"] = float(p["amount"])
    return bills, payments


def this_month() -> Dict[str, Any]:
    """What has been billed to, and paid by, patients on monthly billing since the 1st."""
    first = dt.datetime.now(LAGOS).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    with tx() as conn:
        r = q1(conn, """SELECT (SELECT COALESCE(SUM(p.amount), 0) FROM royan_payments p JOIN royan_monthly_accounts m ON m.patient_id = p.patient_id AND m.active
                                 WHERE p.received_at >= %(a)s AND p.external_source IS NULL AND COALESCE(p.status, 'posted') <> 'void') AS paid,
                               (SELECT count(*) FROM royan_billing b WHERE b.monthly_bill_at >= %(a)s AND b.status <> 'void') AS bills""", {"a": first})
    return {"paid_this_month": float(r["paid"]), "bills_this_month": int(r["bills"])}


def _day(at: dt.datetime) -> str:
    return f"{at.astimezone(LAGOS):%d %b %Y}".lstrip("0")


def generate(patient_id: int, user: Dict[str, Any], upto: Optional[dt.date] = None) -> Dict[str, Any]:
    """The month's bill: everything on the tab (or on visits up to a day) becomes one bill for Royan and one for Scancare.
    Bills written visit by visit are voided and their lines raised again on it, the books with them."""
    from src.routers import billing_hospital as bh
    with tx() as conn:
        if not on_account(conn, patient_id):
            raise LookupError("This patient is not on monthly billing")
        tab = _tab(conn, patient_id, upto).get(int(patient_id))
    made: List[Dict[str, Any]] = []
    for entity in companies.codes() if tab else ():
        lines = [x for x in tab["lines"] if x["entity"] == entity]
        if not lines:
            continue
        held = sorted(tab["bills"].get(entity, ()))
        old, new = [x for x in lines if x.get("row")], [x for x in lines if x.get("new")]
        n, first, last = len({x["encounter_id"] for x in lines}), _day(lines[0]["at"]), _day(lines[-1]["at"])
        notes = f"Monthly bill: {n} visit{'' if n == 1 else 's'}, {first}" + (f" to {last}" if last != first else "")
        if len(held) == 1 and not new and not any(float(x["row"]["covered_amount"] or 0) or x["unit_price"] <= 0 for x in old):
            bill_id = held[0]                          # one visit's bill is already the month's bill
        else:
            enc = max((x["encounter_id"] for x in lines if x["encounter_id"]), default=None)
            items = [bh.line_again(x["row"]) for x in old] + \
                    [{**{k: v for k, v in x["new"].items() if k != "priced"}, "encounter_id": x["encounter_id"]} for x in new]
            for i in items:                            # the patient pays for all of it: nobody is claimed from
                i.update(not_covered=False, hmo_review=None, patient_pays=False)
            for b in held:
                bh.void_bill(b, bh.VoidRequest(reason="Joined into the monthly bill"), user)
            bill_id = bh.create_coverage_bill(enc, int(patient_id), items, user, entity=entity, stage="services", notes=notes)["bill"]["id"]
            bh._lines_moved([int(x["row"]["id"]) for x in old], bill_id)
        with tx() as conn:
            ex(conn, "UPDATE royan_billing SET monthly_bill_at = now(), notes = %s WHERE id = %s", (notes, bill_id))
        made.append(bh._bill_with_amounts(bh._get_bill(bill_id)))
    return {"bills": made, "unpriced": [x["description"] for x in (tab or {}).get("lines", []) if x["unit_price"] <= 0]}
