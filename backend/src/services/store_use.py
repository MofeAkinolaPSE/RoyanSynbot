"""What a store's items are used for: which test uses which item, and which patient each one went to (the lab, 12 Dec 2026).

In Hope the lab logged every cartridge against its patient ("direct consumption", royan_ward_consumption: ~11,000 uses
since 2017). Here the same record makes itself:
  - royan_test_items: the items a test uses and how many. Suggested from Hope's log (the item used for most patients who
    had that test) and from the names; the lab agrees, changes or turns a suggestion off. Nothing is taken off a shelf
    until it is agreed.
  - when a test's first result is recorded, what it uses comes off the shelf (take_for_order) - from the batch that
    expires first - through the store's own ledger, so the books follow once the store is in them.
  - royan_store_item_uses: every use with its patient, test and day, whether taken by itself or recorded by hand.
The stock ledger and the journal name the test and its order number; the patient's name stays in the store's own report.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
import time
from typing import Any, Dict, List, Optional, Tuple

from src.fin import dept_stock
from src.fin.db import ex, q, q1
from src.fin.errors import invalid

logger = logging.getLogger(__name__)

SHARE = 0.4          # a test "uses" an item when at least this share of its patients had it
MIN_TESTS = 3        # ... and it was seen at least this often
# words that say what kind of thing an item is, not what it is for
_KIND = {"CARTRIDGE", "CARTRIDGES", "KIT", "KITS", "STRIP", "STRIPS", "REAGENT", "REAGENTS", "TEST", "TESTS", "QUANTITATIVE", "STANDARD",
         "Q", "AG", "OF", "AND", "THE", "FOR", "BLOOD", "SERUM", "URINE", "COMBI", "10"}
_NAME = "trim(regexp_replace(concat_ws(' ', p.first_name, p.middle_name, p.last_name), '\\s+', ' ', 'g'))"


def _words(s: Optional[str]) -> set:
    t = re.sub(r"(?<=\b[A-Z])\.(?=[A-Z])|-", "", (s or "").upper())        # H.PYLORI -> HPYLORI, D-DIMER -> DDIMER
    t = re.sub(r"\bH PYLORI\b|\bHELICOBACTER PYLORI\b", "HPYLORI", t)
    return {w for w in re.findall(r"[A-Z0-9]+", t) if w not in _KIND}


def store_items(conn, department: str) -> List[Dict[str, Any]]:
    """The items a store keeps, those with usable stock first."""
    return q(conn, """SELECT min(item_name) AS item_name,
                             COALESCE(SUM(quantity) FILTER (WHERE expiry_date IS NULL OR expiry_date >= current_date), 0) AS usable
                      FROM royan_department_stock WHERE department=%s AND is_active
                        AND item_name NOT ILIKE '%%dummy%%' AND item_name !~* '^test (r01|product)'
                      GROUP BY upper(trim(item_name)) ORDER BY 2 DESC, 1""", (department.upper(),))


def _named(item: str, test: str) -> bool:
    """The test's name says it measures what the item is for: "HBA1C CARTRIDGE" and "GLYCOSYLATED HEAMOGLOBIN(HBA1C)"."""
    w, t = _words(item), _words(test)
    return bool(w) and all(x in t or (len(x) >= 3 and any(y.endswith(x) or y.startswith(x) for y in t)) for x in w)


_USE: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}


def _from_use(conn, department: str) -> List[Dict[str, Any]]:
    """Test and item pairs from the last 18 months of use: how many of a test's patients had the item. A use is put to
    the test the item is named after when the patient had that one too: a T3 cartridge on the day of a thyroid test and
    a vitamin B12 is the thyroid test's. (Kept for an hour: the log it reads is Hope's.)"""
    hit = _USE.get(department.upper())
    if hit and time.time() - hit[0] < 3600:
        return hit[1]
    tests = q(conn, "SELECT id, name FROM royan_lab_catalog WHERE is_active")
    items = [r["k"] for r in q(conn, "SELECT DISTINCT upper(trim(name)) AS k FROM royan_hope_store_items WHERE department=%s", (department.upper(),))]
    named = [(t["id"], k) for k in items for t in tests if _named(k, t["name"])]
    rows = q(conn, """
        WITH u AS (
            SELECT w.patient_id, w.issued_at AS at, upper(trim(i.name)) AS item
            FROM royan_ward_consumption w JOIN royan_hope_store_items i ON i.product_id = w.product_ref
            WHERE i.department = %(d)s AND w.patient_id IS NOT NULL AND w.issued_at >= now() - interval '18 months'
        ), span AS (SELECT min(at) AS a, max(at) AS b FROM u),
        o AS (
            SELECT o.id, c.id AS catalog_id, o.patient_id, o.ordered_at FROM royan_lab_orders o
            JOIN royan_lab_catalog c ON c.id = o.catalog_id OR (o.catalog_id IS NULL AND c.name = o.test_name), span
            WHERE o.ordered_at >= span.a AND o.ordered_at <= span.b AND o.status <> 'cancelled' AND c.is_active
        ), n AS (SELECT catalog_id, COUNT(*) AS tests FROM o GROUP BY 1),
        nm AS (SELECT * FROM unnest(%(cids)s::bigint[], %(keys)s::text[]) AS t(catalog_id, item)),
        pair AS (SELECT o.id, o.catalog_id, u.item, u.patient_id, u.at, (nm.item IS NOT NULL) AS named
                 FROM o JOIN u ON u.patient_id = o.patient_id AND u.at >= o.ordered_at - interval '1 day' AND u.at < o.ordered_at + interval '4 days'
                 LEFT JOIN nm ON nm.catalog_id = o.catalog_id AND nm.item = u.item),
        best AS (SELECT *, bool_or(named) OVER (PARTITION BY patient_id, item, at) AS explained FROM pair),
        hit AS (SELECT catalog_id, item, bool_or(named) AS named, COUNT(DISTINCT id) AS k FROM best WHERE named OR NOT explained GROUP BY 1, 2)
        SELECT hit.*, n.tests FROM hit JOIN n USING (catalog_id)
        WHERE hit.named OR (n.tests >= %(min)s AND hit.k >= %(share)s * n.tests)""",
             {"d": department.upper(), "min": MIN_TESTS, "share": SHARE, "cids": [x[0] for x in named], "keys": [x[1] for x in named]})
    _USE[department.upper()] = (time.time(), rows)
    return rows


def recipes(conn, department: str = "LAB") -> Dict[str, Any]:
    """Every test in the catalogue with the items it uses: agreed ones, and suggestions waiting for the lab."""
    dept = department.upper()
    items = store_items(conn, dept)
    by_key = {i["item_name"].strip().upper(): i for i in items}
    tests = q(conn, "SELECT id, name, category FROM royan_lab_catalog WHERE is_active ORDER BY name")
    out = {t["id"]: {**t, "items": []} for t in tests}
    seen = set()
    for r in q(conn, "SELECT * FROM royan_test_items WHERE department=%s ORDER BY id", (dept,)):
        key = r["item_name"].strip().upper()
        seen.add((r["catalog_id"], key))
        if r["catalog_id"] in out and r["status"] == "agreed":
            out[r["catalog_id"]]["items"].append({"item_name": r["item_name"], "quantity": r["quantity"], "status": "agreed",
                                                  "decided_by": r["decided_by"], "decided_at": r["decided_at"],
                                                  "usable": (by_key.get(key) or {}).get("usable")})
    used = {(r["catalog_id"], r["item"]): r for r in _from_use(conn, dept)}
    for (cid, key), r in used.items():
        if cid in out and key in by_key and (cid, key) not in seen:
            pct = round(100 * r["k"] / r["tests"])
            out[cid]["items"].append({"item_name": by_key[key]["item_name"], "quantity": 1, "status": "suggested", "share": pct,
                                      "why": f"Used for {r['k']} of the {r['tests']} patients who had this test", "usable": by_key[key]["usable"]})
            seen.add((cid, key))
    # named after the test: items in stock that the log does not tie to it (e.g. one only just bought)
    for key, i in by_key.items():
        for t in tests if i["usable"] else []:
            if (t["id"], key) not in seen and _named(key, t["name"]):
                out[t["id"]]["items"].append({"item_name": i["item_name"], "quantity": 1, "status": "suggested",
                                              "why": "Named after this test", "usable": i["usable"]})
    rows = list(out.values())
    return {"tests": rows, "items": items,
            "agreed": sum(1 for t in rows for x in t["items"] if x["status"] == "agreed"),
            "suggested": sum(1 for t in rows for x in t["items"] if x["status"] == "suggested")}


def set_recipe(conn, actor: str, department: str, links: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Agree, change or turn off which items tests use: [{catalog_id, item_name, quantity, status: agreed | off}]."""
    dept = department.upper()
    for l in links:
        name = str(l.get("item_name") or "").strip()
        status = l.get("status") or "agreed"
        if not name or not l.get("catalog_id") or status not in ("agreed", "off"):
            raise invalid("Choose the test and the item")
        try:
            n = round(float(l.get("quantity") or 1), 3)
        except (TypeError, ValueError):
            raise invalid("The quantity must be a number")
        if n <= 0:
            raise invalid("The quantity must be more than nothing")
        if not q1(conn, "SELECT 1 AS x FROM royan_lab_catalog WHERE id=%s", (l["catalog_id"],)):
            raise invalid("That test is not in the catalogue")
        if status == "agreed" and not q1(conn, "SELECT 1 AS x FROM royan_department_stock WHERE department=%s AND upper(trim(item_name))=upper(%s) LIMIT 1", (dept, name)):
            raise invalid(f"{name} is not an item of this store")
        ex(conn, """INSERT INTO royan_test_items (catalog_id, department, item_name, quantity, status, decided_by)
                    VALUES (%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (catalog_id, department, upper(item_name))
                    DO UPDATE SET quantity=EXCLUDED.quantity, status=EXCLUDED.status, decided_by=EXCLUDED.decided_by, decided_at=now()""",
           (l["catalog_id"], dept, name, n, status, actor))
    return {"ok": True, "saved": len(links)}


def _catalog_id(conn, order: Dict[str, Any]) -> Optional[int]:
    if order.get("catalog_id"):
        return order["catalog_id"]
    r = q1(conn, "SELECT id FROM royan_lab_catalog WHERE upper(name)=upper(%s) ORDER BY is_active DESC LIMIT 1", (order.get("test_name"),))
    return r["id"] if r else None


def log_use(conn, *, move_id: Optional[int], department: str, item_name: str, patient_id: int, quantity: Any, service: Optional[str] = None,
            lab_order_id: Optional[int] = None, automatic: bool = False, status: str = "taken", actor: Optional[str] = None) -> None:
    ex(conn, """INSERT INTO royan_store_item_uses (move_id, department, item_name, patient_id, lab_order_id, service, quantity, automatic, status, created_by)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
       (move_id, department.upper(), item_name, patient_id, lab_order_id, service, quantity, automatic, status, actor))


def take_for_order(conn, ctx, order_id: int, actor: str) -> List[Dict[str, Any]]:
    """A test was done here: take what it uses off the shelf, once. Returns what was taken, or could not be."""
    o = q1(conn, "SELECT * FROM royan_lab_orders WHERE id=%s FOR UPDATE", (order_id,))
    if not o or o.get("external_lab") or o.get("external_source"):      # run by another laboratory, or before go-live
        return []
    cid = _catalog_id(conn, o)
    out = []
    for l in q(conn, "SELECT * FROM royan_test_items WHERE catalog_id=%s AND status='agreed' ORDER BY id", (cid,)) if cid else []:
        if q1(conn, """SELECT 1 AS x FROM royan_store_item_uses WHERE lab_order_id=%s AND department=%s AND upper(item_name)=upper(%s)
                         AND status='taken' LIMIT 1""", (order_id, l["department"], l["item_name"])):
            continue                                                    # already recorded, by hand or by itself
        need, taken = l["quantity"], 0
        for b in q(conn, """SELECT id, quantity FROM royan_department_stock WHERE department=%s AND is_active AND quantity > 0
                              AND upper(trim(item_name))=upper(trim(%s)) AND (expiry_date IS NULL OR expiry_date >= current_date)
                            ORDER BY expiry_date NULLS LAST, id FOR UPDATE""", (l["department"], l["item_name"])):
            n = min(b["quantity"], need - taken)
            m = dept_stock.adjust(conn, ctx, b["id"], {"move_type": "ISSUE", "quantity": n, "reason": f"{o['test_name']} - lab order #{order_id}"})
            # one line per test: the few times a test spans two batches, the second batch's movement still shows on its bin card
            if not taken:
                first = m["id"]
            taken += n
            if taken >= need:
                break
        if taken:
            log_use(conn, move_id=first, department=l["department"], item_name=l["item_name"], patient_id=o["patient_id"], quantity=taken,
                    service=o["test_name"], lab_order_id=order_id, automatic=True, actor=actor)
        else:
            log_use(conn, move_id=None, department=l["department"], item_name=l["item_name"], patient_id=o["patient_id"], quantity=need,
                    service=o["test_name"], lab_order_id=order_id, automatic=True, status="none_left", actor=actor)
        out.append({"item_name": l["item_name"], "quantity": taken, "none_left": not taken})
    return out


def take_for_order_safely(order_id: int, actor: str) -> List[Dict[str, Any]]:
    """take_for_order in its own transaction: a stock problem never stops a result."""
    try:
        from src.fin.context import system_context
        from src.fin.db import tx
        with tx() as conn:
            return take_for_order(conn, system_context(conn, actor=actor), order_id, actor)
    except Exception as exc:
        logger.warning("Store use for lab order %s was not recorded: %s", order_id, exc)
        return []


def adjust_for(conn, ctx, stock_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """dept_stock.adjust, keeping the patients a use was for: data["uses"] = [{patient_id, lab_order_id, service}]."""
    uses = data.get("uses") or []
    if uses:
        if str(data.get("move_type") or "").upper() != "ISSUE":
            raise invalid("Patients are recorded on stock that was used")
        if len({(u.get("patient_id"), u.get("lab_order_id")) for u in uses}) != len(uses):
            raise invalid("A patient is on the list twice")
        ids = [int(u["patient_id"]) for u in uses if u.get("patient_id")]
        if len(ids) != len(uses) or q1(conn, "SELECT COUNT(*) AS n FROM royan_patients WHERE id = ANY(%s)", (list(set(ids)),))["n"] != len(set(ids)):
            raise invalid("One of the patients was not found")
        if not (data.get("reason") or "").strip():
            names = sorted({str(u.get("service") or "").strip() for u in uses} - {""})
            data = {**data, "reason": f"Used for {len(uses)} patient{'s' if len(uses) > 1 else ''}{': ' + ', '.join(names) if names else ''}"}
    short = 0
    if uses:
        # more was used than the shelf shows: take what is there and write down the rest, rather than refuse the record
        s = q1(conn, "SELECT department, item_name, quantity FROM royan_department_stock WHERE id=%s FOR UPDATE", (stock_id,))
        try:
            asked = round(abs(float(data.get("quantity") or 0)), 3)
        except (TypeError, ValueError):
            raise invalid("The quantity must be a number")
        have = float(s["quantity"]) if s else asked
        if s and asked > have:
            short = round(asked - have, 3)
            if have <= 0:
                use_unlisted(conn, s["department"], s["item_name"], asked, uses, ctx.actor_name or ctx.actor_id)
                return {"stock_id": stock_id, "quantity": 0, "quantity_after": 0, "value": 0, "posted": False, "not_in_stock": short}
            use_unlisted(conn, s["department"], s["item_name"], short, uses[:1], ctx.actor_name or ctx.actor_id)
            data = {**data, "quantity": have}
    m = dept_stock.adjust(conn, ctx, stock_id, data)
    if short:
        m["not_in_stock"] = short
    if uses:
        each = round(abs(m["quantity"]) / len(uses), 3)
        for u in uses:
            log_use(conn, move_id=m["id"], department=s["department"], item_name=s["item_name"], patient_id=int(u["patient_id"]), quantity=each,
                    service=u.get("service"), lab_order_id=u.get("lab_order_id"), actor=ctx.actor_name or ctx.actor_id)
    return m


# ── Used, but not in stock here: never stops the work, and the store is asked how many it has (client, 17 Dec 2026) ─────
_TIGHT_NAME = "regexp_replace(upper(trim({})), '[[:space:]]+', ' ', 'g')"


def missing_stock(conn, department: str, item: Optional[str] = None) -> Any:
    """Items used for patients that the store has none of on its books: what it should be asked to count."""
    rows = q(conn, f"""SELECT min(u.item_name) AS item_name, SUM(u.quantity) AS used, MAX(u.created_at) AS last_used,
                              EXISTS (SELECT 1 FROM royan_department_stock s WHERE s.department = %(d)s AND s.is_active
                                        AND {_TIGHT_NAME.format('s.item_name')} = {_TIGHT_NAME.format('min(u.item_name)')}) AS known
                       FROM royan_store_item_uses u
                       WHERE u.department = %(d)s AND u.status = 'none_left' AND u.created_at > now() - interval '60 days'
                         AND (%(i)s::text IS NULL OR {_TIGHT_NAME.format('u.item_name')} = {_TIGHT_NAME.format('%(i)s::text')})
                         AND NOT EXISTS (SELECT 1 FROM royan_department_stock s WHERE s.department = %(d)s AND s.is_active
                                           AND {_TIGHT_NAME.format('s.item_name')} = {_TIGHT_NAME.format('u.item_name')}
                                           AND (s.quantity > 0 OR s.updated_at > u.created_at))
                       GROUP BY {_TIGHT_NAME.format('u.item_name')} ORDER BY 3 DESC""", {"d": department.upper(), "i": item})
    for r in rows:
        r["department"], r["used"] = department.upper(), float(r["used"])
    return (rows[0] if rows else None) if item else rows


def use_unlisted(conn, department: str, item_name: str, quantity: Any, uses: List[Dict[str, Any]], actor: str) -> Optional[Dict[str, Any]]:
    """An item used for a patient that this store has none of on its list: written down, nothing taken off a shelf."""
    item, uses = " ".join((item_name or "").split()), [u for u in uses if u.get("patient_id")]
    if not item or not uses:
        raise invalid("Name the item and the patient it was used for")
    try:
        each = round(float(quantity or 1) / len(uses), 3)
    except (TypeError, ValueError):
        raise invalid("The quantity must be a number")
    if each <= 0:
        raise invalid("The quantity must be more than nothing")
    for u in uses:
        log_use(conn, move_id=None, department=department, item_name=item, patient_id=int(u["patient_id"]), quantity=each, service=u.get("service"),
                lab_order_id=u.get("lab_order_id"), status="none_left", actor=actor)
    return missing_stock(conn, department, item)


# ── Who an item can have been used for (the Reason box) ─────────────────────
def _tests_of(conn, department: str, item_name: str) -> set:
    key = item_name.strip().upper()
    return {t["id"] for t in recipes(conn, department)["tests"] if any(x["item_name"].strip().upper() == key for x in t["items"])}


def candidates(conn, department: str, item_name: str, search: Optional[str] = None) -> Dict[str, Any]:
    """Patients this item may have been used for: in the lab, the tests of the last two weeks - those that use the item
    first; in the other departments, the patients they have seen. A search reaches back further."""
    dept, words = department.upper(), [w for w in re.split(r"\s+", (search or "").strip()) if w]
    days = 120 if words else 14
    who = " AND ".join(["(" + _NAME + " || ' ' || COALESCE(p.mrn,'') || ' ' || x.service) ILIKE %s"] * len(words)) or "TRUE"
    like = [f"%{w}%" for w in words]
    if dept == "LAB":
        fits = list(_tests_of(conn, dept, item_name)) or [-1]
        src = f"""SELECT o.patient_id, o.id AS lab_order_id, o.test_name AS service, o.ordered_at AS at,
                         (c.id = ANY(%s)) AS fits,
                         EXISTS (SELECT 1 FROM royan_store_item_uses u WHERE u.lab_order_id = o.id AND u.status='taken' AND upper(u.item_name)=upper(%s)) AS used
                  FROM royan_lab_orders o LEFT JOIN LATERAL (SELECT id FROM royan_lab_catalog c WHERE c.id = o.catalog_id OR (o.catalog_id IS NULL AND c.name = o.test_name) LIMIT 1) c ON true
                  WHERE o.ordered_at >= now() - interval '{days} days' AND o.status <> 'cancelled'"""
        params: list = [fits, item_name]
    elif dept == "IMMUNISATION":
        src = f"""SELECT patient_id, NULL::bigint AS lab_order_id, vaccine_name AS service, created_at AS at, false AS fits, false AS used
                  FROM royan_immunisation WHERE date_given >= current_date - {days}"""
        params = []
    elif dept == "THEATRE":
        src = f"""SELECT patient_id, NULL::bigint AS lab_order_id, procedure_name AS service, COALESCE(scheduled_date::timestamptz, created_at) AS at, false AS fits, false AS used
                  FROM royan_theatre_cases WHERE COALESCE(scheduled_date, created_at::date) >= current_date - {days}"""
        params = []
    else:
        cond = {"WARD": "e.encounter_type = 'inpatient' OR e.ward_id IS NOT NULL", "UROLOGY": "COALESCE(e.clinic_specialty,'') ILIKE '%%urolog%%'",
                "PHYSIOTHERAPY": "COALESCE(e.clinic_specialty,'') ILIKE '%%physio%%'"}.get(dept, "TRUE")
        src = f"""SELECT e.patient_id, NULL::bigint AS lab_order_id, COALESCE(NULLIF(e.clinic_specialty,''), e.department, 'Visit') AS service, e.created_at AS at, false AS fits, false AS used
                  FROM royan_encounters e WHERE e.created_at >= now() - interval '{days} days' AND ({cond if not words else 'TRUE'})"""
        params = []
    rows = q(conn, f"""SELECT x.*, {_NAME} AS patient_name, p.mrn FROM ({src}) x JOIN royan_patients p ON p.id = x.patient_id
                       WHERE {who} ORDER BY x.used, x.fits DESC NULLS LAST, x.at DESC LIMIT 60""", params + like)
    return {"rows": rows, "days": days}


# ── The report: item -> patient -> test -> day ──────────────────────────────
def _uses_sql() -> str:
    return f"""
        SELECT u.created_at AS at, u.item_name, u.department, u.quantity, u.patient_id, u.service, u.lab_order_id, u.automatic, u.status,
               u.created_by AS by, s.batch_number,
               CASE WHEN u.status = 'taken' THEN COALESCE(m.unit_cost, 0) * u.quantity END AS cost, j.journal_number, false AS hope
        FROM royan_store_item_uses u LEFT JOIN royan_department_stock_moves m ON m.id = u.move_id
        LEFT JOIN royan_department_stock s ON s.id = m.stock_id LEFT JOIN fin_journals j ON j.id = m.journal_id
        WHERE u.department = %(d)s AND u.created_at >= %(a)s AND u.created_at < %(b)s
        UNION ALL
        SELECT w.issued_at, i.name, i.department, w.issued_qty, w.patient_id, NULL, NULL, false, 'taken', NULL, NULL, c.unit_cost * w.issued_qty, NULL, true
        FROM royan_ward_consumption w JOIN royan_hope_store_items i ON i.product_id = w.product_ref
        LEFT JOIN (SELECT DISTINCT ON (upper(trim(item_name))) upper(trim(item_name)) AS k, unit_cost FROM royan_department_stock   -- Hope kept no
                   WHERE department = %(d)s AND unit_cost > 0 ORDER BY 1, id DESC) c ON c.k = upper(trim(i.name))                  -- cost per use: today's
        WHERE i.department = %(d)s AND w.issued_at >= %(a)s AND w.issued_at < %(b)s AND i.name !~* '^(test|drm dummy) '"""


def report(conn, department: str, date_from: Optional[dt.date] = None, date_to: Optional[dt.date] = None, item: Optional[str] = None,
           search: Optional[str] = None, patient_id: Optional[int] = None, limit: int = 500) -> Dict[str, Any]:
    """Every use of a store's items in a period - what, for whom, which test, which day - with the totals by item, test
    and month. Hope's log is in it, with the test read from what the patient had done that day."""
    dept = department.upper()
    b = date_to or dt.date.today()
    a = date_from or (b - dt.timedelta(days=30))
    p: Dict[str, Any] = {"d": dept, "a": a, "b": b + dt.timedelta(days=1), "item": (item or "").strip().upper() or None, "pid": patient_id,
                         "s": f"%{search.strip()}%" if (search or "").strip() else None, "n": limit}
    ex(conn, f"""CREATE TEMP TABLE _uses ON COMMIT DROP AS
                 SELECT x.*, {_NAME} AS patient_name, p.mrn FROM ({_uses_sql()}) x LEFT JOIN royan_patients p ON p.id = x.patient_id
                 WHERE (%(item)s::text IS NULL OR upper(trim(x.item_name)) = %(item)s) AND (%(pid)s::bigint IS NULL OR x.patient_id = %(pid)s)""", p)
    ex(conn, "ALTER TABLE _uses ADD COLUMN rid serial")
    if dept == "LAB":
        # the test each of Hope's uses was for: the patient's test of those days that uses the item
        pairs = [(t["id"], x["item_name"].strip().upper()) for t in recipes(conn, dept)["tests"] for x in t["items"]]
        if pairs:
            ex(conn, """UPDATE _uses u SET service = f.test_name, lab_order_id = f.id FROM (
                            SELECT DISTINCT ON (u.rid) u.rid, o.test_name, o.id FROM _uses u
                            JOIN royan_lab_orders o ON o.patient_id = u.patient_id AND o.ordered_at >= u.at - interval '4 days' AND o.ordered_at < u.at + interval '1 day'
                            JOIN royan_lab_catalog c ON c.id = o.catalog_id OR (o.catalog_id IS NULL AND c.name = o.test_name)
                            JOIN unnest(%s::bigint[], %s::text[]) AS t(cid, item) ON t.cid = c.id AND t.item = upper(trim(u.item_name))
                            WHERE u.hope ORDER BY u.rid, o.ordered_at DESC) f WHERE f.rid = u.rid""",
               ([x[0] for x in pairs], [x[1] for x in pairs]))
    if p["s"]:
        ex(conn, """DELETE FROM _uses WHERE (COALESCE(patient_name,'') || ' ' || COALESCE(mrn,'') || ' ' || COALESCE(service,'') || ' ' || item_name)
                    NOT ILIKE %(s)s""", p)
    # what the patient was charged for the test (billed here; Hope's bills are not split by test)
    rows = q(conn, """SELECT u.*, b.gross_amount AS charged, b.bill_number FROM _uses u LEFT JOIN LATERAL (
                          SELECT i.gross_amount, h.bill_number FROM royan_bill_items i JOIN royan_billing h ON h.id = i.billing_id
                          WHERE u.lab_order_id IS NOT NULL AND NOT u.hope AND i.source = 'lab_order' AND i.source_id = u.lab_order_id::text ORDER BY i.id DESC LIMIT 1) b ON true
                      ORDER BY u.at DESC, u.rid DESC LIMIT %(n)s""", p)
    agg = "COUNT(*) AS uses, COALESCE(SUM(quantity) FILTER (WHERE status='taken'),0) AS quantity, COUNT(DISTINCT patient_id) AS patients, COALESCE(SUM(cost),0) AS cost"
    left = {r["k"]: r["usable"] for r in q(conn, """SELECT upper(trim(item_name)) AS k, COALESCE(SUM(quantity) FILTER (WHERE expiry_date IS NULL OR expiry_date >= current_date),0) AS usable
                                                    FROM royan_department_stock WHERE department=%s AND is_active GROUP BY 1""", (dept,))}
    by_item = q(conn, f"SELECT min(item_name) AS item_name, {agg}, MAX(at) AS last_used FROM _uses GROUP BY upper(trim(item_name)) ORDER BY 2 DESC")
    for r in by_item:
        r["left"] = left.get(r["item_name"].strip().upper())
    out = {"from": a, "to": b, "rows": rows, "total": q1(conn, f"SELECT {agg}, COUNT(*) FILTER (WHERE status='none_left') AS none_left FROM _uses"),
           "by_item": by_item,
           "by_test": q(conn, f"SELECT COALESCE(service, 'Test not recorded') AS service, {agg} FROM _uses GROUP BY 1 ORDER BY 2 DESC"),
           "by_month": q(conn, f"SELECT to_char(at, 'YYYY-MM') AS month, {agg} FROM _uses GROUP BY 1 ORDER BY 1")}
    ex(conn, "DROP TABLE _uses")
    return out
