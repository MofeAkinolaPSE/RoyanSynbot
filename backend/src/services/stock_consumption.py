"""Stock in, and which payers it went to (executive overview; items 6.5 / 6.7; rec 150, staff meeting 2).

The MD's question: what did we spend on drugs, and how much of it went to HMO, private and staff (RHS) patients - at
what cost and what we charged. For each month of the 12 to the last day of dispensing:

    bought      pharmacy deliveries at cost (Hope's goods-received notes + batches received in this system)
    used        what was dispensed, at cost, split by payer; and what it was charged at (the dispensing's price)

Cost of a dispensing: its batch's unit cost when the dispensing names its batch (this system); for Hope's dispensings,
which name no delivery, the drug's average purchase cost over the window (weighted by quantity), else its formulary cost.
Payer: the visit's payer for this system's dispensings; for Hope's, the payer on Hope's bill for that patient that day
(pharmacy lines first). Payers are grouped Private, HMO, Corporate, Staff (RHS), and Other (internal / not recorded).

detail(month, payer, item) is the click-through: the drugs behind a bar, the patients, and the deliveries that month
(each opens its story in Procurement & Stores).
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import q, q1, tx

GROUPS = ("PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER")
LABEL = {"PRIVATE": "Private", "HMO": "HMO", "CORPORATE": "Corporate", "STAFF": "Staff (RHS)", "OTHER": "Other / not recorded"}


def _f(v: Any) -> float:
    return float(v or 0)


def _window(conn, months: int):
    to = (q1(conn, "SELECT MAX(dispensed_at)::date AS d FROM royan_dispensing WHERE dispensed_at <= now()") or {}).get("d") or dt.date.today()
    if to.day < 7:                                   # a few days into a month: end at the last full month
        to = to.replace(day=1) - dt.timedelta(days=1)
    start = to.replace(day=1)
    for _ in range(months - 1):
        start = (start - dt.timedelta(days=1)).replace(day=1)
    return start, to


# The dispensings in the window with cost, price, payer group, drug - one CTE shared by the summary and the detail.
_BASE = """
WITH cost AS (
    SELECT formulary_id, SUM(quantity_received * unit_cost) / NULLIF(SUM(quantity_received), 0) AS avg_cost
    FROM royan_inventory_batches
    WHERE unit_cost > 0 AND quantity_received > 0 AND received_at > %(start)s::date - 365 AND received_at <= %(to)s
    GROUP BY formulary_id),
cost_all AS (
    SELECT formulary_id, SUM(quantity_received * unit_cost) / NULLIF(SUM(quantity_received), 0) AS avg_cost
    FROM royan_inventory_batches WHERE unit_cost > 0 AND quantity_received > 0 GROUP BY formulary_id),
pd AS (
    SELECT patient_id, charge_date,
           (array_agg(payer_type ORDER BY (category ILIKE '%%pharm%%' OR category ILIKE '%%drug%%') DESC, gross DESC))[1] AS payer_type,
           (array_agg(payer ORDER BY (category ILIKE '%%pharm%%' OR category ILIKE '%%drug%%') DESC, gross DESC))[1] AS payer
    FROM fin_v_hope_charges WHERE charge_date BETWEEN %(start)s AND %(to)s GROUP BY 1, 2),
d AS (
    SELECT d.id, d.patient_id, d.dispensed_at::date AS day, to_char(d.dispensed_at, 'YYYY-MM') AS month,
           d.quantity_dispensed AS qty, COALESCE(d.unit_cost, 0) AS price,
           COALESCE(b.unit_cost, c.avg_cost, ca.avg_cost, f.unit_cost, 0) AS unit_cost,
           (b.id IS NOT NULL AND d.external_source IS NULL) AS exact_cost,
           COALESCE(f.generic_name, f.brand_name, d.drug_name) AS item, d.formulary_id,
           CASE upper(COALESCE(e.payer_type, pd.payer_type, ''))
                WHEN 'PRIVATE' THEN 'PRIVATE' WHEN 'SELF' THEN 'PRIVATE' WHEN 'CASH' THEN 'PRIVATE'
                WHEN 'HMO' THEN 'HMO' WHEN 'CORPORATE' THEN 'CORPORATE'
                WHEN 'STAFF' THEN 'STAFF' WHEN 'RHS' THEN 'STAFF' ELSE 'OTHER' END AS grp,
           COALESCE(h.name, pd.payer) AS payer_name
    FROM royan_dispensing d
    LEFT JOIN royan_inventory_batches b ON b.id = d.batch_id
    LEFT JOIN royan_drug_formulary f ON f.id = d.formulary_id
    LEFT JOIN cost c ON c.formulary_id = d.formulary_id
    LEFT JOIN cost_all ca ON ca.formulary_id = d.formulary_id
    LEFT JOIN royan_prescriptions rx ON rx.id = d.prescription_id
    LEFT JOIN royan_encounters e ON e.id = rx.encounter_id AND d.external_source IS NULL
    LEFT JOIN royan_hmos h ON h.id = e.payer_hmo_id
    LEFT JOIN pd ON pd.patient_id = d.patient_id AND pd.charge_date = d.dispensed_at::date AND d.external_source IS NOT NULL
    WHERE d.dispensed_at >= %(start)s AND d.dispensed_at < %(to)s::date + 1 AND d.quantity_dispensed > 0
)"""


def summary(months: int = 12) -> Dict[str, Any]:
    with tx() as conn:
        start, to = _window(conn, months)
        p = {"start": start, "to": to}
        used = q(conn, _BASE + """
            SELECT month, grp, SUM(qty * unit_cost) AS cost, SUM(qty * price) AS charged, SUM(qty) AS qty,
                   COUNT(DISTINCT patient_id) AS patients, COUNT(*) AS n
            FROM d GROUP BY 1, 2""", p)
        top = q(conn, _BASE + """
            , t AS (SELECT formulary_id, MAX(item) AS item, SUM(qty * unit_cost) AS cost FROM d GROUP BY 1 ORDER BY 3 DESC LIMIT 12)
            SELECT t.formulary_id, t.item, d.grp, SUM(d.qty * d.unit_cost) AS cost, SUM(d.qty * d.price) AS charged, SUM(d.qty) AS qty
            FROM t JOIN d ON d.formulary_id = t.formulary_id GROUP BY 1, 2, 3""", p)
        bought = q(conn, """
            SELECT month, SUM(v) AS value, SUM(n) AS deliveries FROM (
                SELECT to_char(received_date, 'YYYY-MM') AS month, SUM(amount) AS v, COUNT(DISTINCT grn_number) AS n
                FROM fin_hist_purchase_lines WHERE received_date BETWEEN %(start)s AND %(to)s GROUP BY 1
                UNION ALL
                SELECT to_char(received_at, 'YYYY-MM'), SUM(quantity_received * unit_cost), COUNT(*)
                FROM royan_inventory_batches WHERE external_source IS NULL AND received_at BETWEEN %(start)s AND %(to)s GROUP BY 1) x
            GROUP BY 1""", p)
        coverage = q1(conn, _BASE + """
            SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE grp = 'OTHER') AS other, COUNT(*) FILTER (WHERE unit_cost = 0) AS no_cost,
                   COUNT(*) FILTER (WHERE exact_cost) AS exact FROM d""", p)

    # months, each with bought + used/charged by payer group
    keys, m = [], start
    while m <= to:
        keys.append(m.strftime("%Y-%m"))
        m = (m.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    rows = {k: {"month": k, "bought": 0.0, "deliveries": 0, "used": 0.0, "charged": 0.0,
                **{g.lower(): 0.0 for g in GROUPS}, **{f"{g.lower()}_charged": 0.0 for g in GROUPS}} for k in keys}
    for r in bought:
        if r["month"] in rows:
            rows[r["month"]]["bought"] = round(_f(r["value"]), 2)
            rows[r["month"]]["deliveries"] = int(r["deliveries"] or 0)
    payers = {g: {"group": g, "label": LABEL[g], "cost": 0.0, "charged": 0.0, "qty": 0.0, "dispensings": 0} for g in GROUPS}
    for r in used:
        x = rows.get(r["month"])
        if not x:
            continue
        g = r["grp"]
        x[g.lower()] = round(x[g.lower()] + _f(r["cost"]), 2)
        x[f"{g.lower()}_charged"] = round(x[f"{g.lower()}_charged"] + _f(r["charged"]), 2)
        x["used"] = round(x["used"] + _f(r["cost"]), 2)
        x["charged"] = round(x["charged"] + _f(r["charged"]), 2)
        pg = payers[g]
        pg["cost"] += _f(r["cost"]); pg["charged"] += _f(r["charged"]); pg["qty"] += _f(r["qty"]); pg["dispensings"] += int(r["n"])
    tot_cost = sum(p_["cost"] for p_ in payers.values())
    for p_ in payers.values():
        p_["margin"] = round(p_["charged"] - p_["cost"], 2)
        p_["share"] = round(100 * p_["cost"] / tot_cost, 1) if tot_cost else 0
        for k in ("cost", "charged", "qty"):
            p_[k] = round(p_[k], 2)

    items: Dict[int, Dict[str, Any]] = {}
    for r in top:
        it = items.setdefault(r["formulary_id"], {"formulary_id": r["formulary_id"], "item": r["item"], "cost": 0.0, "charged": 0.0,
                                                  "qty": 0.0, **{g.lower(): 0.0 for g in GROUPS}})
        it[r["grp"].lower()] += round(_f(r["cost"]), 2)
        it["cost"] += _f(r["cost"]); it["charged"] += _f(r["charged"]); it["qty"] += _f(r["qty"])
    top_items = sorted(items.values(), key=lambda r: -r["cost"])
    for it in top_items:
        for k in ("cost", "charged", "qty"):
            it[k] = round(it[k], 2)

    bought_tot = sum(r["bought"] for r in rows.values())
    charged_tot = sum(p_["charged"] for p_ in payers.values())
    n = int(coverage["n"] or 0)
    return {"from": start, "to": to, "months": list(rows.values()),
            "payers": [payers[g] for g in GROUPS if payers[g]["dispensings"]],
            "top_items": top_items,
            "totals": {"bought": round(bought_tot, 2), "used": round(tot_cost, 2), "charged": round(charged_tot, 2),
                       "margin": round(charged_tot - tot_cost, 2), "dispensings": n,
                       "deliveries": sum(r["deliveries"] for r in rows.values())},
            "coverage": {"payer_known_pct": round(100 * (n - int(coverage["other"] or 0)) / n, 1) if n else None,
                         "no_cost": int(coverage["no_cost"] or 0), "exact_cost": int(coverage["exact"] or 0)}}


def detail(month: Optional[str] = None, payer: Optional[str] = None, formulary_id: Optional[int] = None, months: int = 12) -> Dict[str, Any]:
    """What is behind one bar or one row: the drugs, the patients, and (for a month) the deliveries that came in."""
    if payer and payer not in GROUPS:
        raise ValueError("Unknown payer group")
    with tx() as conn:
        start, to = _window(conn, months)
        if month:
            try:
                m0 = dt.date.fromisoformat(f"{month}-01")
            except ValueError:
                raise ValueError("month must be YYYY-MM")
            m1 = (m0.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)
            start, to = max(start, m0), min(to, m1)
        p = {"start": start, "to": to, "grp": payer, "fid": formulary_id}
        where = "WHERE (%(grp)s::text IS NULL OR grp = %(grp)s) AND (%(fid)s::bigint IS NULL OR formulary_id = %(fid)s)"
        drugs = q(conn, _BASE + f"""
            SELECT formulary_id, MAX(item) AS item, SUM(qty) AS qty, SUM(qty * unit_cost) AS cost, SUM(qty * price) AS charged,
                   COUNT(DISTINCT patient_id) AS patients, bool_and(exact_cost) AS exact
            FROM d {where} GROUP BY 1 ORDER BY 4 DESC LIMIT 40""", p)
        by_payer = q(conn, _BASE + f"""
            SELECT grp, SUM(qty * unit_cost) AS cost, SUM(qty * price) AS charged, COUNT(DISTINCT patient_id) AS patients
            FROM d {where} GROUP BY 1 ORDER BY 2 DESC""", p)
        payer_names = q(conn, _BASE + f"""
            SELECT COALESCE(payer_name, '—') AS payer, grp, SUM(qty * unit_cost) AS cost, SUM(qty * price) AS charged,
                   COUNT(DISTINCT patient_id) AS patients
            FROM d {where} AND grp IN ('HMO','CORPORATE','STAFF') GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 15""", p)
        patients = q(conn, _BASE + f"""
            SELECT d.patient_id, p.mrn, trim(concat_ws(' ', p.first_name, p.last_name)) AS patient, MAX(d.grp) AS grp,
                   MAX(d.payer_name) AS payer, COUNT(*) AS dispensings, SUM(d.qty * d.unit_cost) AS cost, SUM(d.qty * d.price) AS charged,
                   MAX(d.day) AS last
            FROM d JOIN royan_patients p ON p.id = d.patient_id
            WHERE (%(grp)s::text IS NULL OR d.grp = %(grp)s) AND (%(fid)s::bigint IS NULL OR d.formulary_id = %(fid)s)
            GROUP BY 1, 2, 3 ORDER BY 7 DESC LIMIT 25""", p)
        deliveries = []
        if month:
            deliveries = q(conn, """
                (SELECT 'hope:' || grn_number AS key, grn_number AS ref, received_date AS date, MAX(supplier_name) AS supplier,
                        COUNT(*) AS lines, SUM(amount) AS amount, (array_agg(description ORDER BY amount DESC NULLS LAST))[1] AS first_item
                 FROM fin_hist_purchase_lines
                 WHERE received_date BETWEEN %(start)s AND %(to)s AND grn_number IS NOT NULL
                   AND (%(fid)s::bigint IS NULL OR 'po_item:' || source_line_id IN
                        (SELECT external_id FROM royan_inventory_batches WHERE formulary_id = %(fid)s))
                 GROUP BY grn_number, received_date)
                UNION ALL
                (SELECT 'batch:' || b.id, b.batch_number, b.received_at, b.supplier, 1, b.quantity_received * b.unit_cost,
                        COALESCE(f.generic_name, f.brand_name)
                 FROM royan_inventory_batches b LEFT JOIN royan_drug_formulary f ON f.id = b.formulary_id
                 WHERE b.external_source IS NULL AND b.received_at BETWEEN %(start)s AND %(to)s
                   AND (%(fid)s::bigint IS NULL OR b.formulary_id = %(fid)s))
                ORDER BY 6 DESC NULLS LAST LIMIT 30""", p)
    f2 = lambda rows, keys: [{**r, **{k: round(_f(r[k]), 2) for k in keys}} for r in rows]  # noqa: E731
    return {"from": start, "to": to, "month": month, "payer": payer, "payer_label": LABEL.get(payer or "", None),
            "formulary_id": formulary_id,
            "drugs": f2(drugs, ("qty", "cost", "charged")),
            "by_payer": [{**r, "label": LABEL[r["grp"]], "cost": round(_f(r["cost"]), 2), "charged": round(_f(r["charged"]), 2)} for r in by_payer],
            "payer_names": [{**r, "label": LABEL[r["grp"]], "cost": round(_f(r["cost"]), 2), "charged": round(_f(r["charged"]), 2)} for r in payer_names],
            "patients": [{**r, "label": LABEL[r["grp"]], "cost": round(_f(r["cost"]), 2), "charged": round(_f(r["charged"]), 2)} for r in patients],
            "deliveries": f2(deliveries, ("amount",))}
