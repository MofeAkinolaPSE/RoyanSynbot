"""One stay, one visit, one bill (client, 31 Dec 2026).

A patient on the ward had six bills, one per meal and one per drug, each marked Outpatient. The ward board showed the
patient's newest open visit, not the stay: once a pharmacy sale opened a visit of its own for the patient, every meal
and service the ward added went on that visit, and an outpatient's services are billed as they are added.

Now a patient in a bed is on their stay everywhere (queue_clinical.bed_stay); what is added from any of their visits
goes on the stay (stay_for); and before the stay is billed, what went on another visit of theirs during the stay and
was not paid comes onto it (gather), so the discharge bill is one bill.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)


def stay_for(conn, encounter_id: int) -> Optional[int]:
    """The stay to put this visit's charges on: the open visit of the bed the patient is in, when that is another visit
    and this one is not itself on the ward. None: this visit is the one."""
    e = q1(conn, "SELECT id, patient_id, bed_id, encounter_type FROM royan_encounters WHERE id = %s", (encounter_id,))
    if not e or e["bed_id"] or (e["encounter_type"] or "outpatient") == "inpatient":
        return None
    s = q1(conn, """SELECT e.id FROM royan_beds b JOIN royan_encounters e ON e.id = b.current_encounter_id
                    WHERE b.current_patient_id = %s AND e.status NOT IN ('discharged', 'cancelled') AND e.external_source IS NULL
                    ORDER BY b.admitted_at DESC NULLS LAST LIMIT 1""", (e["patient_id"],))
    return int(s["id"]) if s and int(s["id"]) != int(encounter_id) else None


# Where each kind of bill line comes from, so it can move to the stay. A service the cashier billed (counter_service, on a
# visit or on none) is put on the stay as a ward line at the price billed. A bill with any other line (a scan, which
# Scancare bills itself, a consultation, a desk fee, an operation) is left as it is.
_TABLES = {"lab_order": "royan_lab_orders", "requisition_line": "royan_requisition_lines", "inpatient_line": "royan_inpatient_bill_lines",
           "prescription": "royan_prescriptions"}
_MOVABLE = (*_TABLES, "rx_issue", "counter_service")
_CATEGORIES = {"ward", "nursing", "consultation", "lab", "imaging", "pharmacy", "procedure", "consumable", "ambulance", "immunisation", "misc"}


def _stay(conn, stay_id: int) -> Optional[Dict[str, Any]]:
    """The stay and the time it covers: from a day before the admission (casualty, the clinic) to its discharge, or now."""
    from src.services.stay_billing import came_in
    s = q1(conn, """SELECT id, patient_id, created_at, discharge_at, bed_id, encounter_type FROM royan_encounters
                    WHERE id = %s AND external_source IS NULL AND status <> 'cancelled'""", (stay_id,))
    if not s or not (s["bed_id"] or (s["encounter_type"] or "outpatient") == "inpatient"):
        return None
    start = min(x for x in (came_in(conn, stay_id), s["created_at"]) if x)
    s["from"], s["to"] = start, s["discharge_at"]
    return s


def others(conn, stay_id: int) -> List[Dict[str, Any]]:
    """The patient's unpaid bills made during the stay on another visit of theirs or on no visit (the cashier's "a patient
    to bill" for a patient Roy did not find on a visit), each with whether it can come onto the stay (every line a drug,
    test, ward item or service, and nothing done to the bill yet). A bill with nothing left to pay is not listed."""
    from src.services import companies
    from src.services.visit_bill import _UNTOUCHED
    s = _stay(conn, stay_id)
    if not s:
        return []
    rows = q(conn, f"""SELECT b.id, b.bill_number, b.encounter_id, b.billed_at, b.patient_balance, {_UNTOUCHED} AS untouched,
                              (SELECT string_agg(i.description, ', ' ORDER BY i.id) FROM royan_bill_items i WHERE i.billing_id = b.id) AS what,
                              NOT EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.billing_id = b.id AND COALESCE(i.source, '') <> ALL(%(movable)s)) AS movable
                       FROM royan_billing b LEFT JOIN royan_encounters o ON o.id = b.encounter_id
                       WHERE b.patient_id = %(p)s AND (b.encounter_id IS NULL OR (o.id <> %(s)s AND o.external_source IS NULL AND o.bed_id IS NULL
                                                                                AND COALESCE(o.encounter_type, 'outpatient') <> 'inpatient'))
                         AND b.patient_balance - COALESCE((SELECT SUM(pm.amount) FROM royan_payments pm WHERE pm.billing_id = b.id
                                                            AND COALESCE(pm.status, 'posted') <> 'void'), 0) > 0.009
                         AND b.external_source IS NULL AND b.status IN ('pending', 'disputed') AND COALESCE(b.entity, royan_main_company()) = %(main)s
                         AND b.billed_at >= %(from)s - interval '24 hours' AND (%(to)s::timestamptz IS NULL OR b.billed_at <= %(to)s::timestamptz + interval '2 hours')
                       ORDER BY b.id""",
             {"movable": list(_MOVABLE), "p": s["patient_id"], "s": stay_id, "main": companies.main_code(), "from": s["from"], "to": s["to"]})
    for r in rows:
        r["patient_balance"] = round(float(r["patient_balance"] or 0), 2)
        r["can_move"] = bool(r["untouched"] and r["movable"])
    return rows


def bills_of_stay(conn, stay_id: int) -> List[Dict[str, Any]]:
    """Every bill of the stay's company made during the stay on another visit of the patient's or on no visit, paid or
    not: they print on the stay's one invoice with their payments, so it shows everything the stay used and what is
    still owed (client, 31 Dec 2026: the patient paid from the card on several small bills; nobody could see the balance)."""
    from src.services import companies
    s = _stay(conn, stay_id)
    if not s:
        return []
    return q(conn, """SELECT b.id, b.bill_number, b.status,
                              (SELECT string_agg(i.description, ', ' ORDER BY i.id) FROM royan_bill_items i WHERE i.billing_id = b.id) AS what
                       FROM royan_billing b LEFT JOIN royan_encounters o ON o.id = b.encounter_id
                       WHERE b.patient_id = %(p)s AND (b.encounter_id IS NULL OR (o.id <> %(s)s AND o.external_source IS NULL AND o.bed_id IS NULL
                                                                                AND COALESCE(o.encounter_type, 'outpatient') <> 'inpatient'))
                         AND b.external_source IS NULL AND b.status <> 'void' AND COALESCE(b.entity, royan_main_company()) = %(main)s
                         AND b.monthly_bill_at IS NULL
                         AND b.billed_at >= %(from)s - interval '24 hours' AND (%(to)s::timestamptz IS NULL OR b.billed_at <= %(to)s::timestamptz + interval '2 hours')
                       ORDER BY b.id""", {"p": s["patient_id"], "s": stay_id, "main": companies.main_code(), "from": s["from"], "to": s["to"]})


def _move_source(conn, item: Dict[str, Any], stay_id: int, patient_id: int, bill_number: str, actor: str) -> None:
    source, sid = item["source"], str(item["source_id"] or "").split(":void:")[0]
    if source == "counter_service":
        cat = item["category"] if item["category"] in _CATEGORIES else "misc"
        qty, price = float(item["quantity"] or 1), float(item["unit_price"] or 0)
        ex(conn, """INSERT INTO royan_inpatient_bill_lines (encounter_id, patient_id, description, category, quantity, unit_price, total,
                                                         service_id, patient_pays, added_by, notes, charged_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, false, %s, %s, COALESCE(%s, now()))""",
           (stay_id, patient_id, item["description"], cat, qty, price, round(qty * price, 2), item["service_id"], actor,
            f"From bill {bill_number}", item["created_at"]))
    elif source == "rx_issue":
        ex(conn, """UPDATE royan_prescriptions SET encounter_id = %s
                    WHERE id = (SELECT prescription_id FROM royan_dispensing WHERE id::text = %s)""", (stay_id, sid))
    elif source in _TABLES:
        ex(conn, f"UPDATE {_TABLES[source]} SET encounter_id = %s WHERE id::text = %s", (stay_id, sid))


def gather(stay_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """Bring onto the stay what was billed during it on the patient's other visits: each bill that can move is voided and
    its drugs, tests, meals and services move to the stay, to be billed with it. Works after the discharge too. What is
    not billed yet on another visit opened during the stay moves as well, and a visit left with nothing owed is closed."""
    from src.db import audit_event
    from src.routers import billing_hospital as bh
    with tx() as conn:
        s = _stay(conn, stay_id)
        if not s:
            return {"visits": [], "voided": []}
        bills = [b for b in others(conn, stay_id) if b["can_move"]]
        opened = [r["id"] for r in q(conn, """SELECT id FROM royan_encounters WHERE patient_id = %s AND id <> %s AND external_source IS NULL
                                               AND status NOT IN ('discharged', 'cancelled') AND bed_id IS NULL
                                               AND COALESCE(encounter_type, 'outpatient') <> 'inpatient' AND created_at >= %s - interval '24 hours'""",
                                       (s["patient_id"], stay_id, s["from"]))]
    voided: List[str] = []
    visits = set(opened)
    for b in bills:
        with tx() as conn:
            items = q(conn, """SELECT source, source_id, description, category, quantity, unit_price, service_id, created_at
                             FROM royan_bill_items WHERE billing_id = %s""", (b["id"],))
        try:
            bh.void_bill(int(b["id"]), bh.VoidRequest(reason="Moved onto the patient's ward stay, to be billed with it"), user)
        except Exception:
            log.exception("voiding bill %s to move it onto stay %s", b["id"], stay_id)
            continue
        with tx() as conn:
            for i in items:
                _move_source(conn, i, stay_id, int(s["patient_id"]), b["bill_number"], user.get("sub") or "system")
        voided.append(b["bill_number"])
        if b["encounter_id"]:
            visits.add(int(b["encounter_id"]))
    with tx() as conn:
        for v in opened:          # what is not billed yet on a visit opened during the stay
            for source, table in (("lab_order", "royan_lab_orders"), ("requisition_line", "royan_requisition_lines"), ("inpatient_line", "royan_inpatient_bill_lines")):
                ex(conn, f"""UPDATE {table} t SET encounter_id = %s WHERE t.encounter_id = %s AND NOT EXISTS (SELECT 1 FROM royan_bill_items i
                             JOIN royan_billing b ON b.id = i.billing_id WHERE b.status <> 'void' AND i.source = %s AND i.source_id = t.id::text)""",
                   (stay_id, v, source))
            ex(conn, """UPDATE royan_prescriptions p SET encounter_id = %s WHERE p.encounter_id = %s
                          AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id WHERE b.status <> 'void'
                                          AND ((i.source = 'prescription' AND i.source_id = p.id::text)
                                               OR (i.source = 'rx_issue' AND i.source_id IN (SELECT d.id::text FROM royan_dispensing d WHERE d.prescription_id = p.id))))""",
               (stay_id, v))
        for v in visits:
            owed = q1(conn, """SELECT COALESCE(SUM(GREATEST(b.patient_balance - COALESCE((SELECT SUM(p.amount) FROM royan_payments p WHERE p.billing_id = b.id
                                                     AND COALESCE(p.status, 'posted') <> 'void'), 0), 0)), 0) AS owed
                               FROM royan_billing b WHERE b.encounter_id = %s AND b.status NOT IN ('void', 'waived', 'written_off')""", (v,))
            if float(owed["owed"] or 0) < 0.01:
                ex(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = COALESCE(discharge_at, now()), discharge_by = COALESCE(discharge_by, %s),
                                   updated_at = now(), discharge_summary = COALESCE(NULLIF(discharge_summary, ''), 'Brought onto the patient''s ward stay.')
                            WHERE id = %s AND status NOT IN ('discharged', 'cancelled')""", (user.get("sub") or "system", v))
    if voided or visits:
        audit_event("visits_gathered_onto_stay", {"stay": stay_id, "visits": sorted(visits), "bills_voided": voided},
                    actor_id=user.get("sub"), subject_type="encounter", subject_id=str(stay_id))
    return {"visits": sorted(visits), "voided": voided}
