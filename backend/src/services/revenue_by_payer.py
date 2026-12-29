"""Revenue by department x payer (tracker 6.6, recording 150: "the department versus the different payers").

Each charge is counted against the payer it was billed to at the time, not the patient's cover today:
  - Hope charge lines (fin_v_hope_charges, to the cutover): billed = gross less discount, payer from the tariff the
    line was priced on (fin_hope_payers.payer_type).
  - Go-live bills (royan_bill_items on bills that are not void): the line's own department and payer_type, less the
    bill's discount shared across its lines.
Payer groups: Private, HMO, Corporate, Staff (RHS), Paid by Royan (Scancare referrals), Other / not recorded.
"""
from __future__ import annotations
from src.services.companies import swap_names

import datetime as dt
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin.db import q, tx

GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "INTERNAL", "OTHER"]
LABEL = {"PRIVATE": "Private", "HMO": "HMO", "CORPORATE": "Corporate", "STAFF": "Staff (RHS)",
         "INTERNAL": "Paid by Royan", "OTHER": "Other / not recorded"}

# One department name for Hope's categories and the go-live line categories alike.
_DEPT = """CASE
    WHEN {x} ~ 'LAB' THEN 'Laboratory'
    WHEN {x} ~ 'PHARM|DRUG' THEN 'Pharmacy'
    WHEN {x} ~ 'RADIO|IMAG|SCAN|X-?RAY|ULTRA' THEN 'Radiology'
    WHEN {x} ~ 'ROOM|WARD|BED|ADMI' THEN 'Ward (room and bed)'
    WHEN {x} ~ 'CONSULT' THEN 'Consultation'
    WHEN {x} ~ 'SURG|THEAT|PROCED|ANAES' THEN 'Surgery and procedures'
    WHEN {x} ~ 'IMMUN|VACC' THEN 'Immunisation'
    WHEN {x} ~ 'MANDATORY|REGIST' THEN 'Nursing and registration'
    WHEN {x} ~ 'SPECIAL' THEN 'Special services'
    ELSE 'Other services' END"""

_GROUP = """CASE upper(COALESCE({x}, ''))
    WHEN 'PRIVATE' THEN 'PRIVATE' WHEN 'SELF' THEN 'PRIVATE' WHEN 'CASH' THEN 'PRIVATE'
    WHEN 'HMO' THEN 'HMO' WHEN 'CORPORATE' THEN 'CORPORATE' WHEN 'STAFF' THEN 'STAFF' WHEN 'RHS' THEN 'STAFF'
    WHEN 'INTERNAL' THEN 'INTERNAL' ELSE 'OTHER' END"""

# Every charge in the period as (department, group, payer name, service, patient, amount, source).
_LINES = f"""
WITH lines AS (
    SELECT {_DEPT.format(x="upper(COALESCE(NULLIF(c.category, ''), c.source))")} AS department,
           {_GROUP.format(x="c.payer_type")} AS grp, c.payer AS payer_name, c.service, c.patient_id,
           (c.gross - c.discount) AS amount, 'hope' AS src, c.charge_date AS day
    FROM fin_v_hope_charges c
    WHERE c.charge_date BETWEEN %(frm)s AND %(to)s AND (c.gross - c.discount) <> 0
    UNION ALL
    SELECT {_DEPT.format(x="upper(COALESCE(NULLIF(i.category, ''), i.department, ''))")},
           {_GROUP.format(x="i.payer_type")}, COALESCE(h.name, initcap(i.payer_type)), i.description, i.patient_id,
           i.gross_amount * CASE WHEN COALESCE(b.subtotal, 0) > 0
                                 THEN (b.subtotal - COALESCE(b.discount, 0)) / b.subtotal ELSE 1 END,
           'live', (b.billed_at AT TIME ZONE 'Africa/Lagos')::date
    FROM royan_bill_items i
    JOIN royan_billing b ON b.id = i.billing_id
    LEFT JOIN royan_hmos h ON h.id = b.hmo_id
    WHERE b.external_source IS NULL AND b.voided_at IS NULL AND COALESCE(b.status, '') <> 'void'
      AND (b.billed_at AT TIME ZONE 'Africa/Lagos')::date BETWEEN %(frm)s AND %(to)s AND i.gross_amount <> 0
)"""


def _f(v: Any) -> float:
    return float(v or 0)


def _split_cols() -> str:
    return ", ".join(f"SUM(amount) FILTER (WHERE grp = '{g}') AS {g.lower()}" for g in GROUPS)


def _range(frm: Optional[dt.date], to: Optional[dt.date]) -> tuple:
    """Default: the twelve months to today, from the first of the month eleven months back."""
    to = to or dt.date.today()
    if not frm:
        m = to.month - 11
        frm = dt.date(to.year + (m - 1) // 12, (m - 1) % 12 + 1, 1)
    if frm > to:
        raise ValueError("The start date is after the end date")
    return frm, to


def _shape(r: Dict[str, Any]) -> Dict[str, Any]:
    out = {g.lower(): _f(r.get(g.lower())) for g in GROUPS}
    out["total"] = sum(out.values())
    payers = out["hmo"] + out["corporate"] + out["staff"] + out["internal"]
    out["payer_share"] = round(payers / out["total"] * 100, 1) if out["total"] else None
    return out


def summary(frm: Optional[dt.date] = None, to: Optional[dt.date] = None) -> Dict[str, Any]:
    frm, to = _range(frm, to)
    p = {"frm": frm, "to": to}
    with tx() as conn:
        rows = q(conn, f"""{_LINES}
                          SELECT department, COUNT(*) AS lines, COUNT(DISTINCT patient_id) AS patients, {_split_cols()}
                          FROM lines GROUP BY 1""", p)
        tot = q(conn, f"""{_LINES}
                         SELECT COUNT(*) AS lines, COUNT(DISTINCT patient_id) AS patients,
                                COUNT(*) FILTER (WHERE src = 'live') AS live_lines, {_split_cols()} FROM lines""", p)[0]
    depts = [{"department": r["department"], "lines": r["lines"], "patients": r["patients"], **_shape(r)} for r in rows]
    depts.sort(key=lambda r: -r["total"])
    totals = {"lines": tot["lines"], "patients": tot["patients"], **_shape(tot)}
    grand = totals["total"]
    for d in depts:
        d["share"] = round(d["total"] / grand * 100, 1) if grand else None
    groups = [{"key": g.lower(), "label": swap_names(LABEL[g]), "total": totals[g.lower()],
               "share": round(totals[g.lower()] / grand * 100, 1) if grand else None}
              for g in GROUPS if totals[g.lower()]]
    return {"from": frm, "to": to, "groups": groups, "departments": depts, "totals": totals,
            "basis": "Each charge counts against the payer it was billed to at the time: Hope's charge lines to "
                     "the cutover (billed less discount), then the hospital's own bills (void bills left out). "
                     "Revenue billed, not cash collected.",
            "live_lines": tot["live_lines"]}


def detail(department: str, frm: Optional[dt.date] = None, to: Optional[dt.date] = None,
           group: Optional[str] = None) -> Dict[str, Any]:
    """One department: its services by payer group, and the payers (HMOs, companies) behind it."""
    frm, to = _range(frm, to)
    g = (group or "").upper() or None
    if g and g not in GROUPS:
        raise ValueError("Unknown payer group")
    p = {"frm": frm, "to": to, "dept": department, "grp": g}
    where = "WHERE department = %(dept)s AND (%(grp)s::text IS NULL OR grp = %(grp)s)"
    with tx() as conn:
        services = q(conn, f"""{_LINES}
                              SELECT service, COUNT(*) AS lines, {_split_cols()} FROM lines {where}
                              GROUP BY 1 ORDER BY SUM(amount) DESC LIMIT 40""", p)
        payers = q(conn, f"""{_LINES}
                            SELECT payer_name AS payer, grp, COUNT(*) AS lines, COUNT(DISTINCT patient_id) AS patients,
                                   SUM(amount) AS amount
                            FROM lines {where} AND grp <> 'PRIVATE'
                            GROUP BY 1, 2 ORDER BY 5 DESC LIMIT 30""", p)
        months = q(conn, f"""{_LINES}
                            SELECT to_char(day, 'YYYY-MM') AS month, {_split_cols()} FROM lines {where}
                            GROUP BY 1 ORDER BY 1""", p)
    return {"department": department, "group": g, "from": frm, "to": to,
            "services": [{"service": s["service"], "lines": s["lines"], **_shape(s)} for s in services],
            "payers": [{"payer": r["payer"], "group": swap_names(LABEL[r["grp"]]), "lines": r["lines"], "patients": r["patients"],
                        "amount": _f(r["amount"])} for r in payers],
            "months": [{"month": m["month"], **_shape(m)} for m in months]}
