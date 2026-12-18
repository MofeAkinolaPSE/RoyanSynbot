"""Stock spend by department, and what is left (tracker 6.7 parts 2 and 3; rec 150, staff meeting 2).

Part 2 - where stock went, at cost, by department:
  * Given to patients: every pharmacy dispensing in the window (the same at-cost dispensings as the payer view,
    services/stock_consumption.py), placed in the department the patient was in. Hope recorded every dispensing's visit
    as "Pharmacy", so this is read from where the patient was that day, as the stores' quick-add does (fin/dept_stock):
    in theatre (a surgery charge or theatre case that day), on a ward (inside a ward stay), in A&E (an emergency charge
    that day), urology or physiotherapy (a visit or procedure that day); otherwise the go-live visit's department;
    otherwise the pharmacy counter (outpatients).
  * Used from the department stores: issues, expiries and damage in each store's own ledger
    (royan_department_stock_moves), at the cost recorded on the movement. Empty until the stores record them.
Part 3 - what is on the shelf, at cost: in date, expiring within 90 days, no expiry recorded (expired stock is history), and
recalled or quarantined; and what was written off (expired, damaged) in the window.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from src.fin.db import q, tx
from src.fin.dept_stock import _DAY_SOURCES, _PHYSIO, _UROLOGY
from src.services.stock_consumption import GROUPS, LABEL, _BASE, _f, _window

_ALLOCATE = _BASE + f""",
theatre AS (SELECT DISTINCT patient_id, day FROM ({_DAY_SOURCES['THEATRE'][1]}) x(patient_id, day)
            WHERE patient_id IS NOT NULL AND day BETWEEN %(start)s AND %(to)s),
uro AS (SELECT DISTINCT patient_id, charge_date AS day FROM fin_hope_charges
        WHERE service ~* '{_UROLOGY}' AND charge_date BETWEEN %(start)s AND %(to)s),
physio AS (SELECT DISTINCT patient_id, charge_date AS day FROM fin_hope_charges
           WHERE (service ~* '{_PHYSIO}' OR category ~* '{_PHYSIO}') AND charge_date BETWEEN %(start)s AND %(to)s),
ae AS (SELECT DISTINCT patient_id, charge_date AS day FROM fin_hope_charges
       WHERE service ~* 'emergenc|casualty|a ?& ?e' AND charge_date BETWEEN %(start)s AND %(to)s),
dd AS (
    SELECT d.*, CASE
        WHEN EXISTS (SELECT 1 FROM theatre t WHERE t.patient_id = d.patient_id AND t.day = d.day) THEN 'Theatre'
        WHEN EXISTS (SELECT 1 FROM royan_ward_stay_history w WHERE w.patient_id = d.patient_id
                     AND w.admitted_at::date <= d.day AND COALESCE(w.discharged_at::date, current_date) >= d.day) THEN 'Wards'
        WHEN EXISTS (SELECT 1 FROM ae WHERE ae.patient_id = d.patient_id AND ae.day = d.day) THEN 'A&E'
        WHEN EXISTS (SELECT 1 FROM uro u WHERE u.patient_id = d.patient_id AND u.day = d.day) THEN 'Urology'
        WHEN EXISTS (SELECT 1 FROM physio p WHERE p.patient_id = d.patient_id AND p.day = d.day) THEN 'Physiotherapy'
        WHEN NULLIF(trim(enc.department), '') IS NOT NULL AND enc.department !~* '^(pharmacy|general)$' THEN initcap(enc.department)
        ELSE 'Outpatients (pharmacy counter)' END AS dept
    FROM d
    LEFT JOIN royan_dispensing rd ON rd.id = d.id AND rd.external_source IS NULL
    LEFT JOIN royan_prescriptions rx ON rx.id = rd.prescription_id
    LEFT JOIN royan_encounters enc ON enc.id = rx.encounter_id
)"""

_STORE_NAMES = {"LAB": "Laboratory", "WARD": "Wards", "THEATRE": "Theatre", "UROLOGY": "Urology", "IMMUNISATION": "Immunisation",
                "PHYSIOTHERAPY": "Physiotherapy", "A_AND_E": "A&E", "AE": "A&E", "EMERGENCY": "A&E",
                "CENTRAL_STORES": "Central stores"}


def _store(code: str) -> str:
    return _STORE_NAMES.get((code or "").upper(), (code or "").replace("_", " ").title())


def departments(months: int = 12) -> Dict[str, Any]:
    with tx() as conn:
        start, to = _window(conn, months)
        p = {"start": start, "to": to}
        given = q(conn, _ALLOCATE + """
            SELECT dept, grp, SUM(qty * unit_cost) AS cost, SUM(qty * price) AS charged, COUNT(*) AS n,
                   COUNT(DISTINCT patient_id) AS patients FROM dd GROUP BY 1, 2""", p)
        moves = q(conn, """SELECT department, move_type, SUM(abs(COALESCE(value, quantity * COALESCE(unit_cost, 0)))) AS value,
                                  COUNT(*) AS n
                           FROM royan_department_stock_moves
                           WHERE move_type IN ('ISSUE', 'EXPIRED', 'DAMAGED') AND created_at::date BETWEEN %(start)s AND %(to)s
                           GROUP BY 1, 2""", p)
    out: Dict[str, Dict[str, Any]] = {}

    def row(name: str) -> Dict[str, Any]:
        return out.setdefault(name, {"department": name, "given": 0.0, "charged": 0.0, "dispensings": 0, "patients": 0,
                                     "store_used": 0.0, "written_off": 0.0, **{g.lower(): 0.0 for g in GROUPS}})
    for r in given:
        x = row(r["dept"])
        x[r["grp"].lower()] += _f(r["cost"])
        x["given"] += _f(r["cost"]); x["charged"] += _f(r["charged"])
        x["dispensings"] += int(r["n"]); x["patients"] += int(r["patients"])   # patients: summed over payer groups
    for m in moves:
        x = row(_store(m["department"]))
        x["store_used" if m["move_type"] == "ISSUE" else "written_off"] += _f(m["value"])
    rows = list(out.values())
    for r in rows:
        r["total"] = r["given"] + r["store_used"] + r["written_off"]
        for k in list(r):
            if isinstance(r[k], float):
                r[k] = round(r[k], 2)
    rows.sort(key=lambda r: -r["total"])
    tot = sum(r["total"] for r in rows)
    for r in rows:
        r["share"] = round(100 * r["total"] / tot, 1) if tot else None
    return {"from": start, "to": to, "departments": rows,
            "groups": [{"key": g.lower(), "label": LABEL[g]} for g in GROUPS],
            "totals": {k: round(sum(r[k] for r in rows), 2) for k in ("given", "charged", "store_used", "written_off", "total")},
            "store_moves": sum(int(m["n"]) for m in moves)}


def department_items(department: str, months: int = 12) -> Dict[str, Any]:
    """The drugs and consumables behind one department's figure, with the payer split, and its store's movements."""
    with tx() as conn:
        start, to = _window(conn, months)
        p = {"start": start, "to": to, "dept": department}
        items = q(conn, _ALLOCATE + """
            SELECT formulary_id, MAX(item) AS item, SUM(qty) AS qty, SUM(qty * unit_cost) AS cost, SUM(qty * price) AS charged,
                   COUNT(*) AS n, """ + ", ".join(f"SUM(qty * unit_cost) FILTER (WHERE grp = '{g}') AS {g.lower()}" for g in GROUPS) + """
            FROM dd WHERE dept = %(dept)s GROUP BY 1 ORDER BY 4 DESC NULLS LAST LIMIT 60""", p)
        codes = [c for c, n in _STORE_NAMES.items() if n == department] or [department.upper().replace(" ", "_")]
        moves = q(conn, """SELECT m.created_at::date AS day, m.move_type, s.item_name AS item, abs(m.quantity) AS qty,
                                  abs(COALESCE(m.value, m.quantity * COALESCE(m.unit_cost, 0))) AS value, m.reason
                           FROM royan_department_stock_moves m JOIN royan_department_stock s ON s.id = m.stock_id
                           WHERE m.department = ANY(%(codes)s) AND m.move_type IN ('ISSUE', 'EXPIRED', 'DAMAGED')
                             AND m.created_at::date BETWEEN %(start)s AND %(to)s
                           ORDER BY m.created_at DESC LIMIT 100""", {**p, "codes": codes})
    return {"department": department, "from": start, "to": to,
            "items": [{**r, **{k: round(_f(r[k]), 2) for k in ("qty", "cost", "charged", *[g.lower() for g in GROUPS])}} for r in items],
            "moves": [{**m, "qty": _f(m["qty"]), "value": round(_f(m["value"]), 2)} for m in moves]}


_STATE = """CASE WHEN {s} IN ('RECALLED', 'QUARANTINED') THEN 'held'
                 WHEN {e} IS NULL THEN 'no_expiry'
                 WHEN {e} < current_date + 90 THEN 'expiring' ELSE 'in_date' END"""
STATES = {"in_date": "In date", "expiring": "Expires within 90 days",
          "no_expiry": "No expiry recorded", "held": "Recalled or quarantined"}


def shelf(months: int = 12) -> Dict[str, Any]:
    """Stock on hand now, at cost, per store and expiry state; and what was written off in the window."""
    with tx() as conn:
        start, to = _window(conn, months)
        pharm = q(conn, f"""
            WITH ca AS (SELECT formulary_id, SUM(quantity_received * unit_cost) / NULLIF(SUM(quantity_received), 0) AS c
                        FROM royan_inventory_batches WHERE unit_cost > 0 AND quantity_received > 0 GROUP BY 1)
            SELECT {_STATE.format(s='b.status', e='b.expiry_date')} AS state, COUNT(*) AS batches,
                   SUM(b.quantity_on_hand * COALESCE(NULLIF(b.unit_cost, 0), ca.c, f.unit_cost, 0)) AS value,
                   COUNT(*) FILTER (WHERE COALESCE(NULLIF(b.unit_cost, 0), ca.c, f.unit_cost, 0) = 0) AS no_cost
            FROM royan_inventory_batches b LEFT JOIN ca ON ca.formulary_id = b.formulary_id
            LEFT JOIN royan_drug_formulary f ON f.id = b.formulary_id
            WHERE b.quantity_on_hand > 0 AND (b.expiry_date IS NULL OR b.expiry_date >= current_date) GROUP BY 1""")
        stores = q(conn, f"""SELECT department, {_STATE.format(s="'AVAILABLE'", e='expiry_date')} AS state, COUNT(*) AS batches,
                                    SUM(quantity * COALESCE(unit_cost, 0)) AS value, COUNT(*) FILTER (WHERE COALESCE(unit_cost, 0) = 0) AS no_cost
                             FROM royan_department_stock WHERE is_active AND quantity > 0
                               AND (expiry_date IS NULL OR expiry_date >= current_date) GROUP BY 1, 2""")
        written = q(conn, """SELECT department, move_type, SUM(abs(COALESCE(value, quantity * COALESCE(unit_cost, 0)))) AS value,
                                    COUNT(*) AS n
                             FROM royan_department_stock_moves WHERE move_type IN ('EXPIRED', 'DAMAGED')
                               AND created_at::date BETWEEN %s AND %s GROUP BY 1, 2""", (start, to))
    places: Dict[str, Dict[str, Any]] = {}

    def place(name: str) -> Dict[str, Any]:
        return places.setdefault(name, {"store": name, "batches": 0, "no_cost": 0, "total": 0.0, **{s: 0.0 for s in STATES}})
    for r in pharm:
        x = place("Pharmacy")
        x[r["state"]] += _f(r["value"]); x["batches"] += int(r["batches"]); x["no_cost"] += int(r["no_cost"])
    for r in stores:
        x = place(_store(r["department"]))
        x[r["state"]] += _f(r["value"]); x["batches"] += int(r["batches"]); x["no_cost"] += int(r["no_cost"])
    rows = list(places.values())
    for r in rows:
        r["total"] = round(sum(r[s] for s in STATES), 2)
        for s in STATES:
            r[s] = round(r[s], 2)
    rows.sort(key=lambda r: -r["total"])
    return {"from": start, "to": to, "states": [{"key": k, "label": v} for k, v in STATES.items()], "stores": rows,
            "totals": {s: round(sum(r[s] for r in rows), 2) for s in [*STATES, "total"]},
            "no_cost": sum(r["no_cost"] for r in rows),
            "written_off": [{"store": _store(w["department"]), "kind": w["move_type"].lower(), "value": round(_f(w["value"]), 2),
                             "moves": int(w["n"])} for w in written]}


def overview(months: int = 12) -> Dict[str, Any]:
    return {"departments": departments(months), "shelf": shelf(months)}
