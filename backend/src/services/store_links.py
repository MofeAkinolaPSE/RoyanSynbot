"""Department stores tied to the work (client, 23 Dec 2026).

1. What a service uses (urology's first; any store but the lab, whose tests have their own list in store_use):
   royan_service_items says which items of a store a service uses, and how many. When the service is charged to a
   patient (a line on a bill that is not void), the items come off the store's shelf by themselves - from the batch that
   expires first, through the store's own ledger, so the books follow - and the use is recorded with the patient. If the
   charge is taken off the bill, or the bill is voided, they go back on the shelf. Nothing is taken for charges made
   before the link was agreed. Runs every two minutes, and whenever the store or the urology desk is opened.

2. The pharmacy items each department uses: the pharmacy keeps them (still the hospital's central stock); the department
   sees them, with what the pharmacy has, in its own store. Suggested from what the data shows - given to patients on a
   ward (Hope's stays), named like the department's things, on the department's old store list in Hope - and the
   department agrees, removes or adds items. Suggestions are looked at again each day; a decision is never undone by it.
"""
from __future__ import annotations

import logging
import time
from typing import Any, Dict, List, Optional

from src.fin import dept_stock
from src.fin.db import ex, q, q1
from src.fin.errors import invalid
from src.services import store_use

logger = logging.getLogger(__name__)

# ── 1. What a service uses ──────────────────────────────────────────────────────────────────────────────────────────
OWN_SERVICES = {"UROLOGY": "UROLOGY"}       # a store whose company has its own services: those come first


def services(conn, department: str) -> Dict[str, Any]:
    """The store's items, the services that use them and, for choosing, every active service (the store's company's first)."""
    dept = department.upper()
    links = q(conn, """SELECT r.id, r.service_id, s.name AS service_name, s.category, r.item_name, r.quantity, r.since, r.decided_by,
                              (SELECT COUNT(*) FROM royan_store_item_uses u JOIN royan_bill_items i ON i.id = u.bill_item_id
                               WHERE i.service_id = r.service_id AND u.department = r.department AND upper(u.item_name) = upper(r.item_name)
                                 AND u.status = 'taken' AND u.created_at >= now() - interval '30 days') AS taken_30d
                       FROM royan_service_items r JOIN royan_service_catalog s ON s.id = r.service_id
                       WHERE r.department = %s AND r.status = 'agreed' ORDER BY s.name, r.id""", (dept,))
    own = OWN_SERVICES.get(dept)
    choices = q(conn, """SELECT id, name, category, company FROM royan_service_catalog WHERE is_active
                         ORDER BY (company IS NOT DISTINCT FROM %s) DESC, name""", (own,))
    return {"links": links, "items": store_use.store_items(conn, dept), "services": choices, "own_company": own}


def set_links(conn, actor: str, department: str, links: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Agree, change or turn off what services use: [{service_id, item_name, quantity, status: agreed | off}]."""
    dept = department.upper()
    if dept in ("LAB", "PHARMACY"):
        raise invalid("The laboratory's tests have their own list (Tests and items); pharmacy stock is the pharmacy's")
    for l in links:
        name = str(l.get("item_name") or "").strip()
        status = l.get("status") or "agreed"
        if not name or not l.get("service_id") or status not in ("agreed", "off"):
            raise invalid("Choose the service and the item")
        try:
            n = round(float(l.get("quantity") or 1), 3)
        except (TypeError, ValueError):
            raise invalid("The quantity must be a number")
        if n <= 0:
            raise invalid("The quantity must be more than nothing")
        if not q1(conn, "SELECT 1 AS x FROM royan_service_catalog WHERE id=%s", (l["service_id"],)):
            raise invalid("That service is not in the price list")
        if status == "agreed" and not q1(conn, """SELECT 1 AS x FROM royan_department_stock WHERE department=%s
                                                    AND upper(trim(item_name))=upper(trim(%s)) LIMIT 1""", (dept, name)):
            raise invalid(f"{name} is not an item of this store")
        ex(conn, """INSERT INTO royan_service_items (service_id, department, item_name, quantity, status, decided_by)
                    VALUES (%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (service_id, department, upper(item_name)) DO UPDATE
                    SET quantity=EXCLUDED.quantity, status=EXCLUDED.status, decided_by=EXCLUDED.decided_by, decided_at=now(),
                        since = CASE WHEN royan_service_items.status = 'off' AND EXCLUDED.status = 'agreed' THEN now()
                                     ELSE royan_service_items.since END""",
           (l["service_id"], dept, name, n, status, actor))
    return {"ok": True, "saved": len(links)}


def _take_one(conn, ctx, t: Dict[str, Any], actor: str) -> Dict[str, Any]:
    need = float(t["quantity"]) * max(float(t["times"] or 1), 1)
    taken, first = 0.0, None
    for b in q(conn, """SELECT id, quantity FROM royan_department_stock WHERE department=%s AND is_active AND quantity > 0
                          AND upper(trim(item_name))=upper(trim(%s)) AND (expiry_date IS NULL OR expiry_date >= current_date)
                        ORDER BY expiry_date NULLS LAST, id FOR UPDATE""", (t["department"], t["item_name"])):
        n = min(float(b["quantity"]), need - taken)
        m = dept_stock.adjust(conn, ctx, b["id"], {"move_type": "ISSUE", "quantity": n,
                                                   "reason": f"{t['description']} - charged on bill line #{t['bill_item_id']}"})
        first = first or m["id"]
        taken += n
        if taken >= need:
            break
    status = "taken" if taken else "none_left"
    ex(conn, """INSERT INTO royan_store_item_uses (move_id, department, item_name, patient_id, service, quantity, automatic, status,
                created_by, bill_item_id) VALUES (%s,%s,%s,%s,%s,%s,true,%s,%s,%s)""",
       (first, t["department"], t["item_name"], t["patient_id"], t["description"], taken or need, status, actor, t["bill_item_id"]))
    return {"item_name": t["item_name"], "taken": taken, "none_left": not taken}


def sync(conn, ctx, department: Optional[str] = None, actor: str = "Roy (service charged)", limit: int = 300) -> Dict[str, Any]:
    """Take what newly charged services use off the shelf; put back what a removed charge had taken."""
    d = department.upper() if department else None
    out = {"taken": 0, "none_left": 0, "returned": 0}
    todo = q(conn, """SELECT i.id AS bill_item_id, i.patient_id, i.description, i.quantity AS times, r.department, r.item_name, r.quantity
                      FROM royan_service_items r
                      JOIN royan_bill_items i ON i.service_id = r.service_id AND i.created_at >= r.since
                      JOIN royan_billing b ON b.id = i.billing_id
                      WHERE r.status = 'agreed' AND (%(d)s::text IS NULL OR r.department = %(d)s)
                        AND COALESCE(b.status, '') NOT IN ('void', 'cancelled') AND b.voided_at IS NULL
                        AND NOT EXISTS (SELECT 1 FROM royan_store_item_uses u WHERE u.bill_item_id = i.id AND u.department = r.department
                                          AND upper(u.item_name) = upper(r.item_name))
                      ORDER BY i.id LIMIT %(n)s""", {"d": d, "n": limit})
    for t in todo:
        ex(conn, "SAVEPOINT store_take")
        try:
            # one at a time: the line is locked and checked again, so two runs never take twice
            if not q1(conn, "SELECT id FROM royan_bill_items WHERE id=%s FOR UPDATE", (t["bill_item_id"],)) or q1(conn, """
                    SELECT 1 AS x FROM royan_store_item_uses WHERE bill_item_id=%s AND department=%s AND upper(item_name)=upper(%s)""",
                    (t["bill_item_id"], t["department"], t["item_name"])):
                ex(conn, "RELEASE SAVEPOINT store_take")
                continue
            r = _take_one(conn, ctx, t, actor)
            out["none_left" if r["none_left"] else "taken"] += 1
            ex(conn, "RELEASE SAVEPOINT store_take")
        except Exception as exc:
            ex(conn, "ROLLBACK TO SAVEPOINT store_take")
            logger.warning("Store use for bill line %s was not recorded: %s", t["bill_item_id"], exc)
    back = q(conn, """SELECT u.id, u.department, u.item_name, u.quantity, u.status, u.service, m.stock_id
                      FROM royan_store_item_uses u
                      LEFT JOIN royan_department_stock_moves m ON m.id = u.move_id
                      LEFT JOIN royan_bill_items i ON i.id = u.bill_item_id
                      LEFT JOIN royan_billing b ON b.id = i.billing_id
                      WHERE u.bill_item_id IS NOT NULL AND u.automatic AND u.status IN ('taken', 'none_left')
                        AND (%(d)s::text IS NULL OR u.department = %(d)s)
                        AND (i.id IS NULL OR COALESCE(b.status, '') IN ('void', 'cancelled') OR b.voided_at IS NOT NULL)
                      LIMIT %(n)s""", {"d": d, "n": limit})
    for u in back:
        ex(conn, "SAVEPOINT store_back")
        try:
            if not q1(conn, "SELECT id FROM royan_store_item_uses WHERE id=%s AND status IN ('taken','none_left') FOR UPDATE", (u["id"],)):
                ex(conn, "RELEASE SAVEPOINT store_back")
                continue
            if u["status"] == "taken" and u["stock_id"]:
                dept_stock.adjust(conn, ctx, u["stock_id"], {"move_type": "CORRECTION", "quantity": u["quantity"],
                                                             "reason": f"{u['service'] or 'Service'}: the charge was taken off - put back"})
            ex(conn, "UPDATE royan_store_item_uses SET status='returned' WHERE id=%s", (u["id"],))
            out["returned"] += 1
            ex(conn, "RELEASE SAVEPOINT store_back")
        except Exception as exc:
            ex(conn, "ROLLBACK TO SAVEPOINT store_back")
            logger.warning("Store use %s was not put back: %s", u["id"], exc)
    return out


_LAST: Dict[str, float] = {}


def sync_safely(department: Optional[str] = None, every: float = 30.0) -> Dict[str, Any]:
    """sync() in its own transaction, at most every `every` seconds for a store: a stock problem never stops a page."""
    key = (department or "*").upper()
    if time.monotonic() - _LAST.get(key, 0) < every:
        return {}
    _LAST[key] = time.monotonic()
    try:
        from src.fin.context import system_context
        from src.fin.db import tx
        with tx() as conn:
            if not q1(conn, "SELECT 1 AS x FROM royan_service_items WHERE status='agreed' LIMIT 1"):
                return {}
            return sync(conn, system_context(conn, actor="Roy (service charged)"), department)
    except Exception as exc:
        logger.warning("Store sync failed: %s", exc)
        return {}


# ── 2. The pharmacy items each department uses ──────────────────────────────────────────────────────────────────────
_NAMED = {
    "THEATRE": r"propofol|ketamine|suxameth|halothane|isoflurane|sevoflurane|bupivac|marcaine|atracurium|vecuronium|pancuronium|"
               r"rocuronium|neostigmine|thiopent|diathermy|sutur|vicryl|chromic|catgut|prolene|surgical blade|scalpel|theatre|"
               r"endotracheal|laryngeal mask|spinal needle|surgicel|bone wax|skin stapler|surgical gown|drape|cautery",
    "UROLOGY": r"catheter|urine bag|urinary bag|foley|nelaton|\mstent|cystoscop|ureter|urethr|instillagel|lignocaine gel|xylocaine gel|suprapubic",
    "IMMUNISATION": r"vaccin|\mbcg\M|\mopv\M|\mipv\M|pentaval|measles|yellow fever|tetanus toxoid|\mpcv|rotavirus|\mhpv\M",
    "WARD": r"cannula|giving set|infusion set|\miv set|blood giving|syringe pump|bed ?pan|incontinence|diaper|adult pad",
    "LAB": r"specimen|sample bottle|\medta\M|vacutainer|lancet|reagent|microscope slide|cover slip",
}
_LABEL = {"THEATRE": "theatre", "UROLOGY": "urology", "IMMUNISATION": "immunisation", "WARD": "the wards", "LAB": "the laboratory"}


def refresh(conn) -> Dict[str, int]:
    """Look again at which pharmacy items each department uses. Decisions (agreed, off) are kept as they are."""
    ex(conn, "CREATE TEMP TABLE _pd (formulary_id bigint, department text, source text, why text) ON COMMIT DROP")
    # given to patients on a ward: 60% or more of at least 5 issues in two years went to someone admitted at the time
    ex(conn, """INSERT INTO _pd
                SELECT f, 'WARD', 'use', round(100.0 * w / n) || '% of the ' || n || ' times it was given in two years went to patients on a ward'
                FROM (SELECT x.formulary_id AS f, COUNT(*) AS n,
                             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM royan_ward_stay_history s WHERE s.patient_id = x.patient_id
                                               AND x.dispensed_at >= s.admitted_at AND x.dispensed_at < COALESCE(s.discharged_at, now()))) AS w
                      FROM royan_dispensing x WHERE x.dispensed_at > now() - interval '24 months' AND x.formulary_id IS NOT NULL
                        AND x.quantity_dispensed > 0 GROUP BY 1) a
                WHERE n >= 5 AND w >= 0.6 * n""")
    for dept, rx in _NAMED.items():
        ex(conn, """INSERT INTO _pd SELECT f.id, %s, 'name', 'Named like things for ' || %s
                    FROM royan_drug_formulary f WHERE f.is_active AND (f.generic_name ~* %s OR (%s = 'IMMUNISATION' AND f.category = 'vaccine'))""",
           (dept, _LABEL[dept], rx, dept))
    ex(conn, """INSERT INTO _pd SELECT DISTINCT f.id, h.department, 'hope', 'On the ' || lower(h.department) || ' store list in Hope'
                FROM royan_hope_store_items h JOIN royan_drug_formulary f ON f.is_active
                 AND regexp_replace(upper(trim(f.generic_name)), '\\s+', ' ', 'g') = regexp_replace(upper(trim(h.name)), '\\s+', ' ', 'g')
                WHERE h.department IN (SELECT code FROM royan_stores WHERE code <> 'PHARMACY')""")
    found = q1(conn, """WITH s AS (SELECT DISTINCT ON (formulary_id, department) * FROM _pd
                                   ORDER BY formulary_id, department, CASE source WHEN 'use' THEN 0 WHEN 'hope' THEN 1 ELSE 2 END),
                        up AS (INSERT INTO royan_pharmacy_item_departments (formulary_id, department, source, why)
                               SELECT formulary_id, department, source, why FROM s
                               ON CONFLICT (formulary_id, department) DO UPDATE SET source = EXCLUDED.source, why = EXCLUDED.why, updated_at = now()
                               WHERE royan_pharmacy_item_departments.status = 'suggested' RETURNING 1),
                        gone AS (DELETE FROM royan_pharmacy_item_departments d WHERE d.status = 'suggested'
                                 AND NOT EXISTS (SELECT 1 FROM s WHERE s.formulary_id = d.formulary_id AND s.department = d.department) RETURNING 1)
                   SELECT (SELECT COUNT(*) FROM up) AS suggested, (SELECT COUNT(*) FROM gone) AS dropped""")
    ex(conn, "DROP TABLE _pd")
    return {"suggested": int(found["suggested"]), "dropped": int(found["dropped"])}


_REFRESHED = [0.0]


def refresh_if_old(conn) -> Optional[Dict[str, int]]:
    """Look again once a day (the leader does it; a page only when nobody has for a day)."""
    if time.monotonic() - _REFRESHED[0] < 3600:
        return None
    _REFRESHED[0] = time.monotonic()
    fresh = q1(conn, "SELECT max(updated_at) > now() - interval '1 day' AS fresh FROM royan_pharmacy_item_departments WHERE source <> 'set'")
    return None if fresh and fresh["fresh"] else refresh(conn)


def pharmacy_items(conn, department: str) -> Dict[str, Any]:
    """The pharmacy items this department uses, with what the pharmacy has of each."""
    dept = department.upper()
    refresh_if_old(conn)
    rows = q(conn, """SELECT d.formulary_id, f.generic_name AS name, f.category, f.unit, f.strength, d.source, d.why, d.status, d.decided_by,
                             COALESCE(b.on_hand, 0) AS at_pharmacy, b.nearest_expiry, COALESCE(b.price, f.unit_cost) AS price,
                             COALESCE(u.given, 0) AS given_30d
                      FROM royan_pharmacy_item_departments d
                      JOIN royan_drug_formulary f ON f.id = d.formulary_id AND f.is_active
                      LEFT JOIN LATERAL (SELECT SUM(x.quantity_on_hand) AS on_hand,
                                                MIN(x.expiry_date) FILTER (WHERE x.quantity_on_hand > 0) AS nearest_expiry,
                                                MAX(x.selling_price) AS price
                                         FROM royan_inventory_batches x WHERE x.formulary_id = f.id AND x.status = 'AVAILABLE'
                                           AND x.archived_at IS NULL AND (x.expiry_date IS NULL OR x.expiry_date >= current_date)) b ON true
                      LEFT JOIN LATERAL (SELECT SUM(x.quantity_dispensed) AS given FROM royan_dispensing x
                                         WHERE x.formulary_id = f.id AND x.dispensed_at >= now() - interval '30 days') u ON true
                      WHERE d.department = %s AND d.status <> 'off'
                      ORDER BY (d.status = 'agreed') DESC, f.generic_name""", (dept,))
    off = q1(conn, "SELECT COUNT(*) AS n FROM royan_pharmacy_item_departments WHERE department=%s AND status='off'", (dept,))
    return {"items": rows, "removed": int(off["n"])}


def set_pharmacy_item(conn, actor: str, department: str, formulary_id: int, status: str) -> Dict[str, Any]:
    """The department says a pharmacy item is (agreed) or is not (off) one of its own."""
    dept = department.upper()
    if status not in ("agreed", "off"):
        raise invalid("Say whether the item is this department's or not")
    if not q1(conn, "SELECT 1 AS x FROM royan_stores WHERE code=%s AND code <> 'PHARMACY'", (dept,)):
        raise invalid("No such department store")
    if not q1(conn, "SELECT 1 AS x FROM royan_drug_formulary WHERE id=%s", (formulary_id,)):
        raise invalid("That item is not in the pharmacy's list")
    ex(conn, """INSERT INTO royan_pharmacy_item_departments (formulary_id, department, source, why, status, decided_by, decided_at)
                VALUES (%s,%s,'set','Added by ' || %s,%s,%s,now())
                ON CONFLICT (formulary_id, department) DO UPDATE SET status=EXCLUDED.status, decided_by=EXCLUDED.decided_by,
                    decided_at=now(), updated_at=now()""", (formulary_id, dept, actor, status, actor))
    return {"ok": True}


def pharmacy_search(conn, text: str) -> List[Dict[str, Any]]:
    words = [w for w in (text or "").split() if w][:4]
    if not words:
        return []
    where = " AND ".join(["generic_name ILIKE %s"] * len(words))
    return q(conn, f"SELECT id, generic_name AS name, category, strength FROM royan_drug_formulary WHERE is_active AND {where} ORDER BY generic_name LIMIT 25",
             [f"%{w}%" for w in words])
