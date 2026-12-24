"""Department stores other than the pharmacy (lab, immunisation, urology, ward, theatre...).

Each batch on a department's shelf is a row in royan_department_stock and every change to it is a movement in
royan_department_stock_moves with its reason - the store's own stock ledger. Hope's department stock was last
maintained years ago, so a store is first counted; when finance confirms the count the store is put in the books:
each item becomes a Roy Books product of that department (fin_products.department) with its batches as cost layers,
exactly like the pharmacy's, and the stock is posted Dr the department's inventory account / Cr opening balance
equity. From then on every movement moves the cost layers (FIFO) and posts a journal: stock used or written off to the
department's cost account, a delivery to goods-received-not-invoiced (cleared by the supplier's bill), a count
difference to stock adjustments. So every Stock page - status, valuation, unit activity, batches - reads each
department the same way.
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import re
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin import audit, inventory, posting, rules
from src.fin.db import ZERO, ex, money, q, q1, qty
from src.fin.errors import FinError, invalid, not_found

# inventory account and the account stock used / written off is charged to, per department
DEPT_ACCOUNTS = {
    "LAB": ("12200", "50200"),
    "UROLOGY": ("12100", "50100"),
    "IMMUNISATION": ("12100", "5400"),      # Sage's "Direct Cost of Vaccines"
}
DEFAULT_ACCOUNTS = ("12100", "50100")
REDUCING = {"ISSUE", "EXPIRED", "DAMAGED", "RETURN_TO_SUPPLIER"}
MOVE_TYPES = {"RECEIVE", "ISSUE", "COUNT", "EXPIRED", "DAMAGED", "RETURN_TO_SUPPLIER", "CORRECTION"}
# the Roy Books inventory movement each kind of store movement is
TXN_TYPE = {"RECEIVE": "PURCHASE", "ISSUE": "CONSUMPTION", "EXPIRED": "EXPIRY", "DAMAGED": "DAMAGE",
            "RETURN_TO_SUPPLIER": "RETURN_OUT", "COUNT": "STOCK_COUNT", "CORRECTION": "ADJUSTMENT"}


def _account(conn, entity_id: str, code: str) -> Dict[str, Any]:
    a = q1(conn, "SELECT id, code, status FROM fin_accounts WHERE legal_entity_id=%s AND code=%s", (entity_id, code))
    if not a:
        raise FinError("MAPPING_MISSING", f"Account {code} is not in the chart of accounts")
    if a["status"] != "ACTIVE":
        ex(conn, "UPDATE fin_accounts SET status='ACTIVE' WHERE id=%s", (a["id"],))
    return a


def _accounts(conn, entity_id: str, department: str):
    inv, use = DEPT_ACCOUNTS.get(department, DEFAULT_ACCOUNTS)
    return _account(conn, entity_id, inv), _account(conn, entity_id, use)


# Stores another company runs (client, 23 Dec 2026): each company's books show its own store, Royan Hospital's every
# store. A store's movements post in the books that hold its stock: where it was put in the books, else its company's.
STORE_COMPANY = {"UROLOGY": "CLF", "SCANCARE": "SCN"}


def _entity_code(conn, entity_id: Optional[str]) -> str:
    e = q1(conn, "SELECT code FROM fin_legal_entities WHERE id::text=%s", (str(entity_id),)) if entity_id else None
    return (e or {}).get("code") or "RHL"


def _is_hospital(conn, entity_id: str) -> bool:
    return _entity_code(conn, entity_id) == "RHL"


def stores_of(conn, entity_id: Optional[str]) -> Optional[List[str]]:
    """The stores a company's books show: Royan Hospital every one (None), another company only its own."""
    code = _entity_code(conn, entity_id)
    return None if code == "RHL" else [d for d, c in STORE_COMPANY.items() if c == code]


def for_store(conn, ctx, department: str):
    """The context a store's movement posts in: the company whose books hold the store's stock."""
    dept = (department or "").upper()
    held = q1(conn, """SELECT p.legal_entity_id FROM royan_department_stock s
                       JOIN fin_products p ON p.sku = s.fin_sku AND p.department = s.department
                       WHERE s.department=%s AND s.in_books AND s.fin_sku IS NOT NULL LIMIT 1""", (dept,))
    if held:
        entity = held["legal_entity_id"]
    elif dept in STORE_COMPANY:     # another company's store; any other posts in the books it was opened from
        e = q1(conn, "SELECT id FROM fin_legal_entities WHERE code=%s", (STORE_COMPANY[dept],))
        entity = e["id"] if e else None
    else:
        return ctx
    if not entity or str(entity) == str(ctx.entity_id):
        return ctx
    return dataclasses.replace(ctx, entity_id=str(entity))


def overview(conn, entity_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Every store (listed even while empty, so stock can be added), with what is on its shelves - a company's books
    only its own stores. Stock is what is in date; what has expired is given apart, as history (client, 18 Dec 2026)."""
    only = stores_of(conn, entity_id) if entity_id else None
    return q(conn, """SELECT st.code AS department, st.name, COALESCE(s.batches,0) AS batches, COALESCE(s.items,0) AS items,
                             COALESCE(s.value,0) AS value, COALESCE(s.expired_value,0) AS expired_value,
                             COALESCE(s.expired_batches,0) AS expired_batches, COALESCE(s.expiring_90_value,0) AS expiring_90_value,
                             COALESCE(s.expiring_90_batches,0) AS expiring_90_batches, COALESCE(s.in_books,false) AS in_books, s.last_movement
                      FROM royan_stores st LEFT JOIN (
                          SELECT department, COUNT(*) FILTER (WHERE quantity > 0 AND (expiry_date IS NULL OR expiry_date >= current_date)) AS batches,
                                 COUNT(DISTINCT item_name) FILTER (WHERE quantity > 0 AND (expiry_date IS NULL OR expiry_date >= current_date)) AS items,
                                 COALESCE(SUM(quantity * COALESCE(unit_cost,0)) FILTER (WHERE (expiry_date IS NULL OR expiry_date >= current_date)),0) AS value,
                                 COALESCE(SUM(quantity * COALESCE(unit_cost,0)) FILTER (WHERE expiry_date BETWEEN current_date AND current_date + 90),0) AS expiring_90_value,
                                 COUNT(*) FILTER (WHERE quantity > 0 AND expiry_date BETWEEN current_date AND current_date + 90) AS expiring_90_batches,
                                 COALESCE(SUM(quantity * COALESCE(unit_cost,0)) FILTER (WHERE expiry_date < current_date),0) AS expired_value,
                                 COUNT(*) FILTER (WHERE quantity > 0 AND expiry_date < current_date) AS expired_batches,
                                 bool_or(in_books) AS in_books, MAX(updated_at) AS last_movement
                          FROM royan_department_stock WHERE is_active GROUP BY department) s ON s.department=st.code
                      WHERE st.is_active AND st.code <> 'PHARMACY' AND (%s::text[] IS NULL OR st.code = ANY(%s))
                      ORDER BY st.sort, st.name""", (only, only))


# An item's batches as the people on the shelf need them: in-date stock first, the latest received on top, then what has
# expired, then the empty ones. Rows are numbered in the order they came in; the lab's batch "numbers" are the dates it
# received them ("NOV 2", "23 OCT 17"), so neither the batch number nor the expiry date can be sorted on (the lab, 12 Dec 2026).
NEWEST_FIRST = "(quantity > 0 AND (expiry_date IS NULL OR expiry_date >= current_date)) DESC, (quantity > 0) DESC, id DESC"


def batches(conn, department: str, item_name: str) -> List[Dict[str, Any]]:
    return q(conn, f"""SELECT id, batch_number, expiry_date, manufacture_date, quantity, unit_cost, sale_price, in_books, is_free,
                              quantity * COALESCE(unit_cost,0) AS value, COALESCE(expiry_date < current_date, false) AS expired
                       FROM royan_department_stock WHERE department=%s AND item_name=%s AND is_active ORDER BY {NEWEST_FIRST}""",
             (department, item_name))


def items(conn, department: str, include_empty: bool = False, history: bool = False) -> List[Dict[str, Any]]:
    """The batches of a store: those in date with stock, `history` the expired ones, `include_empty` every batch (the store's
    own page, which keeps the expired and the finished apart)."""
    which = ("" if include_empty else "AND s.quantity > 0 AND s.expiry_date < current_date" if history else
             "AND s.quantity > 0 AND (s.expiry_date IS NULL OR s.expiry_date >= current_date)")
    return q(conn, f"""SELECT s.*, s.quantity * COALESCE(s.unit_cost,0) AS value, COALESCE(s.expiry_date < current_date, false) AS expired,
                              (SELECT COUNT(*) FROM royan_department_stock_moves m WHERE m.stock_id=s.id) AS moves
                       FROM royan_department_stock s WHERE s.department=%s AND s.is_active
                       {which} ORDER BY s.item_name, {NEWEST_FIRST}""",
             (department,))


def catalog(conn, department: Optional[str] = None, q_text: Optional[str] = None) -> List[Dict[str, Any]]:
    """Known items for the 'Add item' picker: one row per item ever stocked, with its most recent code, cost and
    reorder level, so staff choose an existing item and the form prefills rather than retyping it. Spans every
    department (an item used in one store is often used in another); `department` only orders its own to the top.
    `q_text` filters by item name / code for the searchable dropdown."""
    rows = q(conn, """SELECT DISTINCT ON (upper(item_name)) item_name, item_code, unit_cost, reorder_level, department
                      FROM royan_department_stock
                      WHERE is_active AND trim(COALESCE(item_name,'')) <> ''
                        AND (%(q)s IS NULL OR item_name ILIKE %(like)s OR item_code ILIKE %(like)s)
                      ORDER BY upper(item_name), updated_at DESC NULLS LAST""",
             {"q": (q_text or None), "like": f"%{q_text or ''}%"})
    if department:
        dept = department.upper()
        rows.sort(key=lambda r: (r.get("department") != dept, (r.get("item_name") or "").upper()))
    return rows


# Quick-add (6.3): what each store is known to use, so no store starts as a blank page. Hope recorded every dispensing's
# visit as "Pharmacy", so a department's use is read from where the patient was when it was dispensed: on a ward stay,
# on the day of their surgery, on the day of a urology or physiotherapy visit (Hope's charge lines, and go-live visits).
_UROLOGY = r"(\murolog|cystoscop|uretero|urethr|prostat|turp|lithotrip|nephrostom|orchid|hydrocele|vasectom|circumcis|catheter)"
_PHYSIO = r"physio"
_DAY_SOURCES = {
    "THEATRE": ("on the day of their surgery",
                """SELECT patient_id, charge_date AS day FROM fin_hope_charges WHERE category = 'Surgery'
                   UNION SELECT patient_id, scheduled_date FROM royan_theatre_cases WHERE scheduled_date IS NOT NULL"""),
    "UROLOGY": ("on the day of a urology visit or procedure",
                f"""SELECT patient_id, charge_date FROM fin_hope_charges WHERE service ~* '{_UROLOGY}'
                    UNION SELECT patient_id, created_at::date FROM royan_encounters
                    WHERE COALESCE(clinic_specialty, '') ~* 'urolog' OR COALESCE(department, '') ~* 'urolog'"""),
    "PHYSIOTHERAPY": ("on the day of a physiotherapy visit",
                      f"""SELECT patient_id, charge_date FROM fin_hope_charges WHERE service ~* '{_PHYSIO}' OR category ~* '{_PHYSIO}'
                          UNION SELECT patient_id, created_at::date FROM royan_encounters
                          WHERE COALESCE(clinic_specialty, '') ~* 'physio' OR COALESCE(department, '') ~* 'physio'"""),
}
_CLINICAL = {"WARD", "THEATRE", "UROLOGY", "PHYSIOTHERAPY", "LAB", "CENTRAL_STORES"}
_ITEM = """trim(f.generic_name || CASE WHEN COALESCE(f.strength,'') <> '' AND f.generic_name NOT ILIKE '%%' || f.strength || '%%'
                                     THEN ' ' || f.strength ELSE '' END)"""
_COST = """COALESCE(NULLIF(f.unit_cost, 0), (SELECT b.unit_cost FROM royan_inventory_batches b WHERE b.formulary_id = f.id
                                             AND b.unit_cost > 0 ORDER BY b.received_at DESC NULLS LAST LIMIT 1))"""


def _used(conn, department: str) -> List[Dict[str, Any]]:
    """Drugs and consumables dispensed to this department's patients in the last year, consumables first."""
    if department == "WARD":
        why = "to patients on a ward"
        found = """SELECT d.formulary_id, d.quantity_dispensed, d.dispensed_at FROM royan_dispensing d
                   WHERE d.dispensed_at >= now() - interval '365 days' AND d.formulary_id IS NOT NULL
                     AND EXISTS (SELECT 1 FROM royan_ward_stay_history w WHERE w.patient_id = d.patient_id
                                 AND d.dispensed_at >= w.admitted_at AND d.dispensed_at < COALESCE(w.discharged_at, now()))"""
    elif department in _DAY_SOURCES:
        why, days = _DAY_SOURCES[department]
        found = f"""WITH days AS (SELECT DISTINCT patient_id, day FROM ({days}) x(patient_id, day)
                                  WHERE patient_id IS NOT NULL AND day >= current_date - 365)
                    SELECT d.formulary_id, d.quantity_dispensed, d.dispensed_at FROM days
                    JOIN royan_dispensing d ON d.patient_id = days.patient_id
                     AND d.dispensed_at >= days.day AND d.dispensed_at < days.day + 1
                    WHERE d.formulary_id IS NOT NULL"""
    else:
        return []
    rows = q(conn, f"""
        WITH used AS ({found})
        SELECT {_ITEM} AS item, f.code AS item_code, {_COST} AS unit_cost, f.category AS kind,
               COUNT(*) AS given, SUM(u.quantity_dispensed) AS quantity, MAX(u.dispensed_at)::date AS last_given
        FROM used u JOIN royan_drug_formulary f ON f.id = u.formulary_id
        GROUP BY f.id ORDER BY (f.category = 'consumable') DESC, COUNT(*) DESC LIMIT 60""")
    for r in rows:
        r["group"], r["why"] = "used", f"Dispensed {why} in the last year"
    return rows


def usage(conn, department: str) -> Dict[str, Any]:
    """What a store is known to use, for its quick-add list: Immunisation the vaccines given; the clinical stores what
    was dispensed to their patients, then the hospital's consumables; Central stores what the other stores stock."""
    department = department.upper()
    if department == "IMMUNISATION":
        rows = q(conn, """SELECT regexp_replace(upper(trim(vaccine_name)), '[[:space:]]+', ' ', 'g') AS item, COUNT(*) AS given,
                                 COUNT(*) FILTER (WHERE date_given >= current_date - 90) AS last_90_days,
                                 COUNT(*) FILTER (WHERE date_given >= date_trunc('year', current_date)) AS this_year,
                                 MAX(date_given) AS last_given, 'used' AS "group"
                          FROM royan_immunisation WHERE trim(COALESCE(vaccine_name,'')) <> '' GROUP BY 1 ORDER BY 2 DESC LIMIT 60""")
        return {"title": "Vaccines from the records", "rows": rows,
                "groups": {"used": "These vaccines have been given here but are not on the shelf yet."}}
    rows = _used(conn, department)
    groups: Dict[str, str] = {}
    if rows:
        groups["used"] = rows[0]["why"] + " but not on this store's shelf."
    if department in _CLINICAL:
        seen = {r["item"].upper() for r in rows}
        cons = [r for r in q(conn, f"""SELECT {_ITEM} AS item, f.code AS item_code, {_COST} AS unit_cost, f.category AS kind
                                       FROM royan_drug_formulary f WHERE f.category = 'consumable' AND f.is_active IS NOT FALSE
                                       ORDER BY 1""") if r["item"].upper() not in seen]
        for r in cons:
            r["group"] = "consumable"
        rows += cons
        groups["consumable"] = "The hospital's consumables (from the pharmacy formulary)."
    if department == "CENTRAL_STORES":
        other = q(conn, """SELECT DISTINCT ON (upper(item_name)) item_name AS item, item_code, unit_cost, department AS kind
                           FROM royan_department_stock WHERE is_active AND department <> 'CENTRAL_STORES'
                             AND trim(COALESCE(item_name,'')) <> '' ORDER BY upper(item_name), updated_at DESC NULLS LAST""")
        for r in other:
            r["group"] = "other_store"
        rows += other
        groups["other_store"] = "Stocked in the department stores, which Central stores supplies."
    titles = {"WARD": "Used on the wards", "THEATRE": "Used in theatre", "UROLOGY": "Used in urology",
              "PHYSIOTHERAPY": "Used in physiotherapy", "LAB": "Laboratory consumables", "CENTRAL_STORES": "Items to stock centrally"}
    return {"title": titles.get(department, "Known items"), "rows": rows, "groups": groups}


def moves(conn, stock_id: int) -> List[Dict[str, Any]]:
    """Every movement on a batch, newest first, with the patients a use was for."""
    return q(conn, """SELECT m.*, j.journal_number,
                             (SELECT string_agg(trim(concat_ws(' ', p.first_name, p.last_name)) || COALESCE(' (' || p.mrn || ')', ''), ', ' ORDER BY u.id)
                              FROM royan_store_item_uses u JOIN royan_patients p ON p.id=u.patient_id WHERE u.move_id=m.id) AS used_for
                      FROM royan_department_stock_moves m
                      LEFT JOIN fin_journals j ON j.id=m.journal_id WHERE m.stock_id=%s ORDER BY m.created_at DESC""", (stock_id,))


def _slug(v: str) -> str:
    return re.sub(r"[^A-Z0-9]+", "-", (v or "").upper()).strip("-")[:28]


def _fin_item(conn, ctx, s: Dict[str, Any]) -> Dict[str, Any]:
    """The Roy Books product + batch for a department batch (created the first time)."""
    if s.get("fin_sku"):
        return {"sku": s["fin_sku"], "batch_id": s.get("fin_batch_id")}
    inv, use = _accounts(conn, ctx.entity_id, s["department"])
    sku = f"{s['department'][:3]}-{_slug(s.get('item_code') or s['item_name'])}"
    same = q1(conn, "SELECT sku, name FROM fin_products WHERE legal_entity_id=%s AND sku=%s", (ctx.entity_id, sku))
    if same and same["name"] != s["item_name"]:
        sku = f"{sku[:30]}-{s['id']}"
    ex(conn, """INSERT INTO fin_products (legal_entity_id, sku, name, product_type, uom, inventory_account_id, cogs_account_id,
                reorder_level, is_batch_tracked, legacy_class, status, department)
                VALUES (%s,%s,%s,'INVENTORY','Each',%s,%s,%s,true,%s,'ACTIVE',%s) ON CONFLICT (legal_entity_id, sku) DO NOTHING""",
       (ctx.entity_id, sku, s["item_name"], inv["id"], use["id"], s.get("reorder_level"), s["department"].title(), s["department"]))
    batch_id = inventory.ensure_batch(conn, ctx.entity_id, sku, s.get("batch_number") or f"ST-{s['id']}", expiry_date=s.get("expiry_date"))
    ex(conn, "UPDATE royan_department_stock SET fin_sku=%s, fin_batch_id=%s WHERE id=%s", (sku, batch_id, s["id"]))
    return {"sku": sku, "batch_id": batch_id}


def _post(conn, ctx, *, department: str, value: Decimal, reduces: bool, move_type: str, ref: str, description: str,
          on: dt.date, source_id: str) -> Optional[str]:
    if value == 0:
        return None
    inv, use = _accounts(conn, ctx.entity_id, department)
    if move_type == "RECEIVE":
        other = rules.account(conn, ctx.entity_id, "GOODS_RECEIVED_NOT_INVOICED")   # cleared by the supplier's bill
    elif move_type in ("COUNT", "CORRECTION"):
        other = rules.account(conn, ctx.entity_id, "INVENTORY_ADJUSTMENT")
    else:
        other = use
    v = abs(value)
    lines = ([{"account_id": other["id"], "debit": v, "description": description}, {"account_id": inv["id"], "credit": v, "description": description}]
             if reduces else
             [{"account_id": inv["id"], "debit": v, "description": description}, {"account_id": other["id"], "credit": v, "description": description}])
    j = posting.post_system(conn, ctx, event_type="DEPARTMENT_STOCK_MOVED", journal_date=on, lines=lines, description=description,
                            source_type="DEPT_STOCK", source_id=source_id, source_ref=ref, journal_type="ADJUSTMENT")
    return str(j["id"])


def adjust(conn, ctx, stock_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """One movement on a batch: received, issued/used, counted (enter the counted quantity), expired, damaged, returned to
    the supplier or corrected. Once the store is in the books it moves the cost layers and posts a journal."""
    ctx.require("inventory.adjustment.create")
    s = q1(conn, "SELECT * FROM royan_department_stock WHERE id=%s FOR UPDATE", (stock_id,))
    if not s:
        raise not_found("Department stock", stock_id)
    ctx = for_store(conn, ctx, s["department"])
    move = str(data.get("move_type") or "").upper()
    if move == "DETAILS":
        return correct_batch(conn, ctx, s, data)
    if move not in MOVE_TYPES:
        raise invalid(f"Choose what happened: {', '.join(sorted(MOVE_TYPES))}")
    reason = (data.get("reason") or "").strip()
    if not reason:
        raise invalid("Give the reason for the movement")
    n = qty(data.get("quantity") or 0)
    cur = qty(s["quantity"])
    if move == "COUNT":
        change = n - cur
    elif move in REDUCING:
        change = -abs(n)
    elif move == "RECEIVE":
        change = abs(n)
    else:
        change = n
    if change == 0:
        raise invalid("Nothing changes: the quantity is the same")
    after = cur + change
    if after < 0:
        raise invalid(f"Only {cur} on the shelf")
    cost = money(data["unit_cost"]) if data.get("unit_cost") not in (None, "") else money(s["unit_cost"] or 0)
    value = money(change * cost)
    on = data.get("move_date") or dt.date.today()
    ex(conn, """UPDATE royan_department_stock SET quantity=%s, unit_cost=COALESCE(%s, unit_cost), updated_at=now(),
                batch_number=COALESCE(%s, batch_number), expiry_date=COALESCE(%s, expiry_date),
                manufacture_date=COALESCE(%s, manufacture_date) WHERE id=%s""",
       (after, cost if data.get("unit_cost") not in (None, "") else None, data.get("batch_number") or None,
        data.get("expiry_date") or None, data.get("manufacture_date") or None, stock_id))
    if data.get("expiry_date"):      # the books read the same date as the shelf
        fb = _books_batch(conn, ctx, s)
        if fb:
            ex(conn, "UPDATE fin_batches SET expiry_date=%s WHERE id=%s", (data["expiry_date"], fb))
    m = q1(conn, """INSERT INTO royan_department_stock_moves (stock_id, department, move_type, quantity, quantity_after, unit_cost,
                    value, reason, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
           (stock_id, s["department"], move, change, after, cost, value, reason, ctx.actor_name or ctx.actor_id))
    jid = None
    # a batch left out of the books when the store was confirmed (expired) has no value there to take out
    if s["in_books"] and not (change < 0 and not s.get("fin_sku")):   # each movement: its own inventory txn + journal
        item = _fin_item(conn, ctx, s)
        ref = f"{s['department']}-{s['id']}"
        common = dict(sku=item["sku"], txn_type=TXN_TYPE[move], txn_date=on, batch_id=item["batch_id"], source_type="DEPT_STOCK",
                      source_id=f"MOVE:{m['id']}", reference=ref, reason=reason, mirror=False)
        if change > 0:
            t = inventory.receive(conn, ctx, quantity=change, unit_cost=cost, **common)
            value = money(t["total_cost"])
        else:
            t = inventory.issue(conn, ctx, quantity=-change, **common)
            value = -money(t["cost"])        # FIFO cost of what left the shelf
        jid = _post(conn, ctx, department=s["department"], value=value, reduces=change < 0, move_type=move, ref=ref, on=on,
                    source_id=f"MOVE:{m['id']}",
                    description=f"{s['department'].title()} store: {s['item_name']} {move.lower().replace('_', ' ')} ({reason})")
        if jid:
            inventory.link_journal(conn, [str(t["id"])], jid)
        ex(conn, "UPDATE royan_department_stock_moves SET journal_id=%s, value=%s WHERE id=%s", (jid, value, m["id"]))
    audit.record(conn, ctx, "DEPARTMENT_STOCK_MOVED", "department_stock", str(stock_id), reason=reason,
                 metadata={"move": move, "change": str(change), "value": str(value)})
    return {**m, "value": value, "posted": bool(jid)}


def _books_batch(conn, ctx, s) -> Optional[int]:
    """The Roy Books batch a shelf batch is: the one it is linked to, else the same item's batch with the same number."""
    if s.get("fin_batch_id"):
        return s["fin_batch_id"]
    if s.get("fin_sku") and s.get("batch_number"):
        r = q1(conn, "SELECT id FROM fin_batches WHERE legal_entity_id=%s AND sku=%s AND lower(batch_number)=lower(%s)",
               (ctx.entity_id, s["fin_sku"], s["batch_number"]))
        return r["id"] if r else None
    return None


def correct_batch(conn, ctx, s: Dict[str, Any], data: Dict[str, Any]) -> Dict[str, Any]:
    """Correct a batch's number, expiry or date made without moving any stock; the books' batch follows (client, 24 Dec
    2026: a new expiry could only be written with a quantity change, so the old date stayed)."""
    reason = (data.get("reason") or "").strip() or "Batch details corrected"
    new: Dict[str, Any] = {}
    for k in ("batch_number", "expiry_date", "manufacture_date"):
        v = data.get(k)
        if v in (None, ""):
            continue
        v = str(v).strip() if k == "batch_number" else v
        if str(v) != str(s.get(k) or ""):
            new[k] = v
    if not new:
        raise invalid("Nothing changes: give the new batch number, expiry or date made")
    exp, made = new.get("expiry_date", s.get("expiry_date")), new.get("manufacture_date", s.get("manufacture_date"))
    if exp and made and str(exp) <= str(made):
        raise invalid("The expiry date must be after the date it was made")
    fb = _books_batch(conn, ctx, s)
    if fb and "batch_number" in new and q1(conn, """SELECT 1 AS x FROM fin_batches o JOIN fin_batches b ON b.legal_entity_id=o.legal_entity_id
                                                  AND b.sku=o.sku AND b.id<>o.id WHERE o.id=%s AND lower(b.batch_number)=lower(%s)""",
                                            (fb, new["batch_number"])):
        raise invalid("Roy Books already has another batch of this item with that number")
    ex(conn, f"UPDATE royan_department_stock SET {', '.join(f'{k}=%s' for k in new)}, updated_at=now() WHERE id=%s", (*new.values(), s["id"]))
    if fb:
        ex(conn, f"UPDATE fin_batches SET {', '.join(f'{k}=%s' for k in new)} WHERE id=%s", (*new.values(), fb))
    before = {k: str(s.get(k)) if s.get(k) is not None else None for k in new}
    audit.record(conn, ctx, "DEPARTMENT_STOCK_BATCH_CORRECTED", "department_stock", str(s["id"]), reason=reason,
                 metadata={"before": before, "after": {k: str(v) for k, v in new.items()}})
    return {"stock_id": s["id"], "move_type": "DETAILS", "before": before, "after": {k: str(v) for k, v in new.items()}, "posted": False}


def add_item(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    """A new item / batch on a department's shelf (a delivery, or an item missed when the store was loaded)."""
    ctx.require("inventory.adjustment.create")
    dept = str(data.get("department") or "").upper().strip()
    name = (data.get("item_name") or "").strip()
    if not dept or not name:
        raise invalid("Name the department and the item")
    if dept == "PHARMACY":
        raise invalid("Pharmacy stock is received in Pharmacy › Inventory")
    ctx = for_store(conn, ctx, dept)
    known = q1(conn, "SELECT bool_or(in_books) b, COUNT(*) n FROM royan_department_stock WHERE department=%s", (dept,))
    in_books = bool(known["b"])
    if not known["n"]:
        # a store's first item once the books are live: the store starts in the books, so this delivery and every
        # movement after it posts (there is no earlier stock to count first)
        live = q1(conn, "SELECT cutover_date FROM fin_settings WHERE legal_entity_id=%s", (ctx.entity_id,))
        in_books = bool(live and live["cutover_date"] and live["cutover_date"] <= dt.date.today())
    # Free stock (a supplier's trial or donation): no invoice, nil cost, marked as free on its batch.
    free = bool(data.get("free"))
    unit_cost = 0 if free else (data.get("unit_cost") or None)
    s = q1(conn, """INSERT INTO royan_department_stock (department, item_code, item_name, batch_number, expiry_date, manufacture_date,
                    quantity, unit_cost, reorder_level, source, in_books, is_free) VALUES (%s,%s,%s,%s,%s,%s,0,%s,%s,'MANUAL',%s,%s) RETURNING *""",
           (dept, data.get("item_code") or None, name, data.get("batch_number") or None, data.get("expiry_date") or None,
            data.get("manufacture_date") or None, unit_cost, data.get("reorder_level") or None, in_books, free))
    if qty(data.get("quantity") or 0) > 0:
        adjust(conn, ctx, s["id"], {"move_type": "RECEIVE", "quantity": data["quantity"], "unit_cost": unit_cost,
                                    "reason": data.get("reason") or ("Received free (trial or donation)" if free else "Added to the store")})
    return q1(conn, "SELECT * FROM royan_department_stock WHERE id=%s", (s["id"],))


def _norm(s: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (s or "").strip().upper())


def edit_item(conn, ctx, department: str, data: Dict[str, Any]) -> Dict[str, Any]:
    """Correct an item of a store - its name, code or reorder level - or take it off the store's list (client, 14 Dec
    2026). The whole item changes, every batch of it, and whatever names it: the tests that use it and its record of
    uses. An item with stock left is not removed: the stock is first used, counted to zero or written off, so that the
    books follow."""
    dept = (department or "").upper()
    name = str(data.get("item_name") or "").strip()
    rows = q(conn, """SELECT id, item_name, item_code, reorder_level, quantity, fin_sku, in_books,
                              COALESCE(expiry_date < current_date, false) AS expired FROM royan_department_stock
                       WHERE department=%s AND upper(trim(item_name))=upper(%s) AND is_active FOR UPDATE""", (dept, name))
    if not rows:
        raise not_found("Item", name)
    ids = [r["id"] for r in rows]
    before = {"item_name": rows[0]["item_name"], "item_code": rows[0]["item_code"],
              "reorder_level": str(rows[0]["reorder_level"]) if rows[0]["reorder_level"] is not None else None}
    if data.get("remove"):
        held = [r for r in rows if r["in_books"] and r["fin_sku"] and r["expired"] and qty(r["quantity"]) > 0]
        if held:
            raise invalid(f"An expired batch of {name} is still in the books. Write it off first (Adjust, Expired), then remove it.")
        left = sum((qty(r["quantity"]) for r in rows if not r["expired"]), ZERO)      # expired stock is history, not stock
        if left > 0:
            raise invalid(f"{left.normalize():f} of {name} are still on the shelf. Use, count to zero or write off the stock first, then remove it.")
        ex(conn, "UPDATE royan_department_stock SET is_active=false, updated_at=now() WHERE id = ANY(%s)", (ids,))
        audit.record(conn, ctx, "STORE_ITEM_REMOVED", "store_item", f"{dept}:{name}", ref=name, before=before, reason=data.get("reason"))
        return {"item_name": name, "removed": True}
    new = str(data.get("new_name") or name).strip()
    if new.upper() != name.upper():
        if q1(conn, "SELECT 1 AS x FROM royan_department_stock WHERE department=%s AND upper(trim(item_name))=upper(%s) AND is_active LIMIT 1", (dept, new)):
            raise invalid(f"{new} is already on this store's list")
    if new != rows[0]["item_name"]:
        for t in ("royan_test_items", "royan_store_item_uses"):
            ex(conn, f"UPDATE {t} SET item_name=%s WHERE department=%s AND upper(trim(item_name))=upper(%s)", (new, dept, name))
        skus = [r["fin_sku"] for r in rows if r["fin_sku"]]
        if skus:
            ex(conn, "UPDATE fin_products SET name=%s WHERE legal_entity_id=%s AND sku = ANY(%s)", (new, ctx.entity_id, skus))
    level = data.get("reorder_level")
    code = str(data["item_code"]).strip() or None if data.get("item_code") is not None else rows[0]["item_code"]
    ex(conn, "UPDATE royan_department_stock SET item_name=%s, item_code=%s, reorder_level=%s, updated_at=now() WHERE id = ANY(%s)",
       (new, code, qty(level) if level not in (None, "") else None, ids))
    audit.record(conn, ctx, "STORE_ITEM_EDITED", "store_item", f"{dept}:{new}", ref=new, before=before,
                 after={"item_name": new, "item_code": code, "reorder_level": str(level) if level not in (None, "") else None}, reason=data.get("reason"))
    return {"item_name": new, "item_code": code, "reorder_level": level}


# ── Reorder queue ──────────────────────────────────────────────────────────
REORDER_STATUSES = {"requested", "approved", "ordered", "received", "cancelled"}


def reorder_get(conn, rid: int) -> Dict[str, Any]:
    r = q1(conn, """SELECT r.*, b.bill_number FROM royan_store_reorder_requests r
                    LEFT JOIN fin_supplier_bills b ON b.id=r.bill_id WHERE r.id=%s""", (rid,))
    if not r:
        raise not_found("Reorder request", rid)
    return r


def reorder_list(conn, status: Optional[str] = None, department: Optional[str] = None) -> List[Dict[str, Any]]:
    where, params = ["1=1"], []
    if status:
        where.append("r.status=%s"); params.append(status)
    if department:
        where.append("r.department=%s"); params.append(department.upper())
    return q(conn, f"""SELECT r.*, b.bill_number FROM royan_store_reorder_requests r
                       LEFT JOIN fin_supplier_bills b ON b.id=r.bill_id
                       WHERE {' AND '.join(where)}
                       ORDER BY (r.status='requested') DESC, (r.urgency='stat') DESC,
                                (r.urgency='urgent') DESC, r.requested_at DESC""", tuple(params))


def reorder_create(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    """Raise a reorder request for a store item that is running low."""
    dept = str(data.get("department") or "").upper().strip()
    name = (data.get("item_name") or "").strip()
    if not dept or not name:
        raise invalid("Name the department and the item")
    qn = qty(data.get("requested_qty") or 0)
    if qn <= 0:
        raise invalid("Enter how many to reorder")
    urg = str(data.get("urgency") or "routine").lower()
    if urg not in ("routine", "urgent", "stat"):
        urg = "routine"
    r = q1(conn, """INSERT INTO royan_store_reorder_requests
                    (department, item_name, item_code, requested_qty, unit, urgency, supplier_name, notes, requested_by)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
           (dept, name, data.get("item_code") or None, qn, data.get("unit") or None, urg,
            data.get("supplier_name") or None, data.get("notes") or None, ctx.actor_name or ctx.actor_id))
    audit.record(conn, ctx, "STORE_REORDER_REQUESTED", "store_reorder", str(r["id"]),
                 metadata={"department": dept, "item": name, "qty": str(qn), "urgency": urg})
    return reorder_get(conn, r["id"])


def reorder_set_status(conn, ctx, rid: int, status: str, note: Optional[str] = None) -> Dict[str, Any]:
    status = (status or "").lower()
    if status not in ("approved", "ordered", "cancelled", "requested"):
        raise invalid("Status must be approved, ordered or cancelled")
    r = q1(conn, "SELECT status FROM royan_store_reorder_requests WHERE id=%s FOR UPDATE", (rid,))
    if not r:
        raise not_found("Reorder request", rid)
    if r["status"] == "received":
        raise invalid("This reorder has already been received")
    ex(conn, """UPDATE royan_store_reorder_requests SET status=%s, decided_by=%s, decided_at=now(),
                notes=COALESCE(%s, notes) WHERE id=%s""", (status, ctx.actor_name or ctx.actor_id, note or None, rid))
    audit.record(conn, ctx, "STORE_REORDER_STATUS", "store_reorder", str(rid), metadata={"status": status})
    return reorder_get(conn, rid)


def reorder_receive(conn, ctx, rid: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """The delivery arrived: put the stock on the store's shelf, and — when a supplier and invoice number
    are given and the store is in the books — post the supplier bill that clears goods-received-not-invoiced
    to payables. The receipt itself posts DR inventory / CR GRNI (in dept_stock.add_item); the bill posts
    DR GRNI / CR AP, so the net is DR inventory / CR payables with nothing double-counted."""
    r = q1(conn, "SELECT * FROM royan_store_reorder_requests WHERE id=%s FOR UPDATE", (rid,))
    if not r:
        raise not_found("Reorder request", rid)
    if r["status"] == "received":
        raise invalid("This reorder has already been received")
    if r["status"] == "cancelled":
        raise invalid("This reorder was cancelled")
    rq = qty(data.get("quantity") if data.get("quantity") not in (None, "") else r["requested_qty"])
    if rq <= 0:
        raise invalid("Enter the quantity received")
    cost = money(data["unit_cost"]) if data.get("unit_cost") not in (None, "") else None
    amount = data.get("invoice_amount")
    if cost is None and amount not in (None, ""):          # only the invoice total given: that is the unit cost
        cost = money(Decimal(str(amount)) / rq)

    # 0) The supplier's invoice (item 6.1), checked before anything moves so a mistake stops the whole receipt.
    from src.fin import supplier_invoices
    inv_no = (data.get("supplier_invoice_number") or "").strip()
    sup_id = data.get("supplier_id") or None
    goods = money(rq * cost) if cost is not None else None
    checked = (supplier_invoices.check(conn, supplier_id=sup_id, supplier_name=data.get("supplier_name") or r.get("supplier_name"),
                                       invoice_number=inv_no, amount=amount, goods_value=goods) if inv_no else None)

    # 1) Stock onto the shelf (its own batch) — the standard receive posting (DR inventory / CR GRNI if in books).
    added = add_item(conn, ctx, {
        "department": r["department"], "item_name": r["item_name"], "item_code": r["item_code"],
        "batch_number": data.get("batch_number"), "expiry_date": data.get("expiry_date"),
        "manufacture_date": data.get("manufacture_date"), "quantity": rq, "unit_cost": cost,
        "reason": f"Reorder #{r['id']} received"})

    # 2) The invoice: posted as the supplier bill (clears GRNI → AP) when the store is in the books and the supplier is
    #    on file; otherwise kept for Finance, file included.
    bill_id = bill_number = invoice = None
    in_books = bool((q1(conn, "SELECT bool_or(in_books) b FROM royan_department_stock WHERE department=%s", (r["department"],)) or {}).get("b"))
    if checked:
        invoice = supplier_invoices.record(
            conn, ctx, department=r["department"], source_type="STORE_REORDER", source_id=str(r["id"]), checked=checked,
            invoice_date=data.get("bill_date") or data.get("invoice_date"), goods_value=goods, receipt_in_books=in_books,
            item_summary=f"{r['department'].title()} store: {rq:g} x {r['item_name']} (reorder #{r['id']})")
        bill_id, bill_number = invoice["bill_id"], invoice["bill_number"]

    ex(conn, """UPDATE royan_store_reorder_requests SET status='received', received_at=now(), received_qty=%s,
                unit_cost=%s, supplier_id=%s, bill_id=%s, decided_by=%s WHERE id=%s""",
       (rq, cost, sup_id, bill_id, ctx.actor_name or ctx.actor_id, rid))
    audit.record(conn, ctx, "STORE_REORDER_RECEIVED", "store_reorder", str(rid),
                 metadata={"qty": str(rq), "bill": bill_number})
    out = reorder_get(conn, rid)
    out["stock_id"] = added.get("id")
    out["bill_number"] = bill_number
    out["invoice"] = invoice
    return out


def consume(conn, ctx, department: str, item_name: str, qty: float = 1, reason: str = "Used in the hospital") -> Optional[Dict[str, Any]]:
    """Auto-decrement a department store when the item is used in the hospital (e.g. a vaccine
    given comes off the Immunisation store). Best-effort: it takes from the in-date batch nearest
    to expiry (FIFO) and, if the store is in the books, adjust() posts the journal. It returns None
    — never raises — when the store simply does not track this item yet, so the clinical action it
    follows is never blocked by a stock gap."""
    dept = (department or "").upper()
    want = _norm(item_name)
    if not dept or not want or qty <= 0:
        return None
    rows = q(conn, """SELECT id, quantity FROM royan_department_stock
                      WHERE department=%s AND is_active AND quantity > 0
                        AND (expiry_date IS NULL OR expiry_date >= current_date)
                        AND regexp_replace(upper(trim(item_name)), '[[:space:]]+', ' ', 'g') = %s
                      ORDER BY expiry_date NULLS LAST, id""", (dept, want))
    if not rows:
        return None
    batch = rows[0]
    take = min(float(qty), float(batch["quantity"]))   # partial auto-issue beats none if the front batch is short
    if take <= 0:
        return None
    return adjust(conn, ctx, batch["id"], {"move_type": "ISSUE", "quantity": take, "reason": reason})


def confirm(conn, ctx, department: str, on: Optional[dt.date] = None) -> Dict[str, Any]:
    """Finance has counted the store: put its stock in the books at cost - each item a product, each batch a cost layer
    (expired batches stay out until written off)."""
    ctx.require("inventory.adjustment.approve")
    dept = department.upper()
    ctx = for_store(conn, ctx, dept)
    if q1(conn, "SELECT 1 FROM royan_department_stock WHERE department=%s AND in_books LIMIT 1", (dept,)):
        raise FinError("DUPLICATE_RESOURCE", f"{dept.title()} stock is already in the books")
    on = on or dt.date.today()
    rows = q(conn, """SELECT * FROM royan_department_stock WHERE department=%s AND is_active AND quantity > 0
                      AND (expiry_date IS NULL OR expiry_date >= current_date)""", (dept,))
    value, txns = ZERO, []
    for r in rows:
        item = _fin_item(conn, ctx, r)
        t = inventory.receive(conn, ctx, sku=item["sku"], quantity=r["quantity"], unit_cost=r["unit_cost"] or 0, txn_type="OPENING_BALANCE",
                              txn_date=on, batch_id=item["batch_id"], source_type="DEPT_STOCK", source_id=f"OPEN:{r['id']}",
                              reference=f"{dept}-OPENING", reason="Store counted and put in the books", mirror=False)
        value += money(t["total_cost"])
        txns.append(str(t["id"]))
    inv, _ = _accounts(conn, ctx.entity_id, dept)
    obe = rules.account(conn, ctx.entity_id, "OPENING_BALANCE_EQUITY")
    j = None
    if value > 0:
        j = posting.post_system(conn, ctx, event_type="DEPARTMENT_STOCK_CONFIRMED", journal_date=on,
                                lines=[{"account_id": inv["id"], "debit": value, "description": f"{dept.title()} stock counted"},
                                       {"account_id": obe["id"], "credit": value, "description": f"{dept.title()} stock counted"}],
                                description=f"{dept.title()} store stock put in the books after the count", source_type="DEPT_STOCK",
                                source_id=f"CONFIRM:{dept}", source_ref=f"{dept}-OPENING", journal_type="ADJUSTMENT")
        inventory.link_journal(conn, txns, str(j["id"]))
    ex(conn, "UPDATE royan_department_stock SET in_books=true, updated_at=now() WHERE department=%s", (dept,))
    for r in rows:
        ex(conn, """INSERT INTO royan_department_stock_moves (stock_id, department, move_type, quantity, quantity_after, unit_cost, value,
                    reason, journal_id, created_by) VALUES (%s,%s,'CONFIRM',0,%s,%s,%s,'Counted and put in the books',%s,%s)""",
           (r["id"], dept, r["quantity"], r["unit_cost"], money(Decimal(str(r["quantity"])) * Decimal(str(r["unit_cost"] or 0))),
            j["id"] if j else None, ctx.actor_name or ctx.actor_id))
    audit.record(conn, ctx, "DEPARTMENT_STOCK_CONFIRMED", "department_stock", dept, metadata={"value": str(value), "batches": len(rows)})
    return {"department": dept, "value": str(value), "batches": len(rows), "journal": j["journal_number"] if j else None}



def confirm_all(conn, ctx, on: Optional[dt.date] = None) -> List[Dict[str, Any]]:
    """Every department store not yet in the books goes in (finance, 9 Dec 2026: "laboratory, immunisation, everything
    should end up in the books"): each one's unexpired stock at cost, Dr the store's inventory / Cr Beginning Balance
    Equity, and from then on every receipt, issue, count and write-off posts a journal - the same as the pharmacy.
    A store with nothing on its shelves goes in at nil, so its first delivery posts. Safe to run again."""
    out = []
    for r in q(conn, """SELECT department FROM royan_department_stock WHERE is_active GROUP BY department
                        HAVING NOT bool_or(in_books) ORDER BY department"""):
        out.append(confirm(conn, ctx, r["department"], on))
    return out


def set_prices(conn, ctx, stock_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """Edit a store batch's unit cost (what the supplier charged: cost when used) and selling price (what a patient
    is charged for it, where it is sold). Changing the cost of a batch the books already hold revalues what is left on
    the shelf: the difference goes Dr / Cr the store's inventory against stock adjustments, with an audit record."""
    ctx.require("inventory.adjustment.create")
    s = q1(conn, "SELECT * FROM royan_department_stock WHERE id=%s FOR UPDATE", (stock_id,))
    if not s:
        raise not_found("Department stock", stock_id)

    def _price(key: str, label: str) -> Optional[Decimal]:
        v = data.get(key)
        if v in (None, ""):
            return None
        try:
            d = money(Decimal(str(v)))
        except Exception:
            raise invalid(f"Enter the {label} as a number")
        if d < 0:
            raise invalid(f"The {label} cannot be negative")
        return d

    uc, sp = _price("unit_cost", "unit cost"), _price("sale_price", "selling price")
    if uc is None and sp is None:
        raise invalid("Enter the unit cost or the selling price")
    reason = (data.get("reason") or "").strip() or None
    diff, jid = ZERO, None
    if uc is not None and s["in_books"] and s.get("fin_batch_id"):
        layers = q(conn, "SELECT id, qty_remaining, unit_cost FROM fin_cost_layers WHERE batch_id=%s AND qty_remaining > 0 FOR UPDATE",
                   (s["fin_batch_id"],))
        diff = money(sum(((uc - Decimal(str(l["unit_cost"]))) * Decimal(str(l["qty_remaining"])) for l in layers), ZERO))
        for l in layers:
            ex(conn, "UPDATE fin_cost_layers SET unit_cost=%s WHERE id=%s", (uc, l["id"]))
        if diff != 0:
            ref = f"{s['department']}-{s['id']}"
            jid = _post(conn, ctx, department=s["department"], value=diff, reduces=diff < 0, move_type="CORRECTION", ref=ref,
                        on=dt.date.today(), source_id=f"REVALUE:{s['id']}:{dt.datetime.now().strftime('%Y%m%d%H%M%S%f')}",
                        description=f"{s['department'].title()} store: {s['item_name']} unit cost {money(s['unit_cost'] or 0)} -> {uc}")
    ex(conn, "UPDATE royan_department_stock SET unit_cost=COALESCE(%s, unit_cost), sale_price=COALESCE(%s, sale_price), updated_at=now() WHERE id=%s",
       (uc, sp, stock_id))
    audit.record(conn, ctx, "DEPARTMENT_STOCK_PRICED", "department_stock", str(stock_id), ref=s["item_name"], reason=reason,
                 before={"unit_cost": str(s["unit_cost"]) if s["unit_cost"] is not None else None,
                         "sale_price": str(s["sale_price"]) if s["sale_price"] is not None else None},
                 after={"unit_cost": str(uc) if uc is not None else None, "sale_price": str(sp) if sp is not None else None,
                        "revaluation": str(diff)})
    return {"stock_id": stock_id, "unit_cost": str(uc if uc is not None else s["unit_cost"]),
            "sale_price": str(sp if sp is not None else s["sale_price"]), "revaluation": str(diff), "posted": bool(jid)}
