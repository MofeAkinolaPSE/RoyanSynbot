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
import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)


def bed_stay_id(conn, patient_id: Any) -> Optional[int]:
    """The open visit of the bed the patient is in, if they are in one."""
    s = q1(conn, """SELECT e.id FROM royan_beds b JOIN royan_encounters e ON e.id = b.current_encounter_id
                    WHERE b.current_patient_id = %s AND e.status NOT IN ('discharged', 'cancelled') AND e.external_source IS NULL
                    ORDER BY b.admitted_at DESC NULLS LAST LIMIT 1""", (patient_id,))
    return int(s["id"]) if s else None


def stay_for(conn, encounter_id: int) -> Optional[int]:
    """The stay to put this visit's charges on: the open visit of the bed the patient is in, when that is another visit
    and this one is not itself on the ward. None: this visit is the one."""
    e = q1(conn, "SELECT id, patient_id, bed_id, encounter_type FROM royan_encounters WHERE id = %s", (encounter_id,))
    if not e or e["bed_id"] or (e["encounter_type"] or "outpatient") == "inpatient":
        return None
    s = bed_stay_id(conn, e["patient_id"])
    return s if s and s != int(encounter_id) else None


def onto_stay(conn, encounter_id: Optional[int], patient_id: Any) -> Optional[int]:
    """The guardrail every new bill passes (billing_hospital.create_coverage_bill): the stay a bill for this patient goes
    on instead of the visit it was asked for. A patient in a bed is billed on their stay, whoever bills them and from
    whatever page, so the stay keeps one bill and one invoice (client, 31 Dec 2026). None: bill it as asked (no bed, the
    visit is the stay or is itself on the ward, or the visit is from before the stay: an old debt, a monthly bill)."""
    stay = bed_stay_id(conn, patient_id)
    if not stay or (encounter_id and int(encounter_id) == stay):
        return None
    s = _stay(conn, stay)
    if not s:
        return None
    if encounter_id:
        e = q1(conn, "SELECT bed_id, encounter_type, created_at, external_source FROM royan_encounters WHERE id = %s", (encounter_id,))
        if not e or e["external_source"] or e["bed_id"] or (e["encounter_type"] or "outpatient") == "inpatient":
            return None
        if e["created_at"] and e["created_at"] < s["from"] - dt.timedelta(hours=24):
            return None
    return stay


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
                              (SELECT string_agg(i.description, ', ' ORDER BY i.id) FROM royan_bill_items i WHERE i.billing_id = b.id) AS what,
                              CASE WHEN b.status IN ('waived', 'written_off') THEN 0 ELSE GREATEST(b.patient_balance - COALESCE((SELECT SUM(pm.amount)
                                   FROM royan_payments pm WHERE pm.billing_id = b.id AND COALESCE(pm.status, 'posted') <> 'void'), 0), 0) END AS owed
                       FROM royan_billing b LEFT JOIN royan_encounters o ON o.id = b.encounter_id
                       WHERE b.patient_id = %(p)s AND (b.encounter_id IS NULL OR (o.id <> %(s)s AND o.external_source IS NULL AND o.bed_id IS NULL
                                                                                AND COALESCE(o.encounter_type, 'outpatient') <> 'inpatient'))
                         AND b.external_source IS NULL AND b.status <> 'void' AND COALESCE(b.entity, royan_main_company()) = %(main)s
                         AND b.monthly_bill_at IS NULL
                         AND b.billed_at >= %(from)s - interval '24 hours' AND (%(to)s::timestamptz IS NULL OR b.billed_at <= %(to)s::timestamptz + interval '2 hours')
                       ORDER BY b.id""", {"p": s["patient_id"], "s": stay_id, "main": companies.main_code(), "from": s["from"], "to": s["to"]})


def owed_elsewhere(conn, stay_id: int) -> List[Dict[str, Any]]:
    """What the patient still owes on bills of the stay that are not on it (one paid in part stays where it is): counted
    in what they owe at discharge, so nobody leaves "paid" with a bill of the stay still open."""
    return [{"bill_id": b["id"], "bill_number": b["bill_number"], "what": b["what"], "owed": round(float(b["owed"] or 0), 2)}
            for b in bills_of_stay(conn, stay_id) if b["status"] in ("pending", "partial", "disputed") and float(b["owed"] or 0) > 0.009]


def split_stays(conn, days: int = 60, as_of: Optional[dt.date] = None) -> List[Dict[str, Any]]:
    """Ward stays of the last `days` days with bills made during them on another visit or on none and still to pay:
    the cashier brings each onto its stay bill (the Billing page lists them; the books' close checklist warns)."""
    end = as_of or dt.date.today()
    stays = q(conn, """SELECT e.id, e.patient_id, e.status, e.discharge_at, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name
                       FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
                       WHERE e.external_source IS NULL AND e.status <> 'cancelled'
                         AND (e.bed_id IS NOT NULL OR e.encounter_type = 'inpatient')
                         AND e.created_at < %(end)s::date + 1 AND (e.discharge_at IS NULL OR e.discharge_at >= %(end)s::date - %(days)s)
                         AND EXISTS (SELECT 1 FROM royan_billing b LEFT JOIN royan_encounters o ON o.id = b.encounter_id
                                     WHERE b.patient_id = e.patient_id AND b.status IN ('pending', 'partial', 'disputed')
                                       AND b.external_source IS NULL AND b.billed_at >= e.created_at - interval '48 hours'
                                       AND (b.encounter_id IS NULL OR (o.bed_id IS NULL AND COALESCE(o.encounter_type, 'outpatient') <> 'inpatient')))
                       ORDER BY e.id DESC LIMIT 200""", {"end": end, "days": days})
    out = []
    for s in stays:
        owing = owed_elsewhere(conn, int(s["id"]))
        if not owing:
            continue
        movable = {int(o["id"]) for o in others(conn, int(s["id"])) if o["can_move"]}
        stay_bill = q1(conn, """SELECT id, bill_number FROM royan_billing WHERE encounter_id = %s AND status <> 'void'
                                AND external_source IS NULL ORDER BY id DESC LIMIT 1""", (s["id"],))
        out.append({"stay_id": s["id"], "patient_id": s["patient_id"], "mrn": s["mrn"], "patient_name": s["patient_name"],
                    "on_ward": s["status"] != "discharged", "discharge_at": s["discharge_at"],
                    "stay_bill": stay_bill, "bills": [{**o, "can_move": int(o["bill_id"]) in movable} for o in owing],
                    "owed": round(sum(o["owed"] for o in owing), 2), "can_move": bool(movable)})
    return out


def paid_before_admission(conn, stay_id: int, bill_ids: List[int]) -> set:
    """Of these bills, the ones made and settled at OPD before the patient was admitted (client, 31 Dec 2026: the labs paid
    as an outpatient, ₦193,000, were counted again in the stay's lab charges). They print apart on the stay invoice, not in
    its charges, its total or its payments."""
    from src.services.stay_billing import came_in
    at = came_in(conn, stay_id)
    if not at or not bill_ids:
        return set()
    rows = q(conn, """SELECT b.id FROM royan_billing b
                       LEFT JOIN LATERAL (SELECT SUM(p.amount) AS paid, max(p.received_at) AS last FROM royan_payments p
                                          WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void') p ON TRUE
                       WHERE b.id = ANY(%s) AND b.status NOT IN ('void', 'waived', 'written_off') AND b.billed_at < %s
                         AND (p.last IS NULL OR p.last < %s) AND COALESCE(b.patient_balance, 0) - COALESCE(p.paid, 0) <= 0.009
                         AND NOT EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.billing_id = b.id AND i.source = 'room_nights')""",
             (list(bill_ids), at, at))
    return {int(r["id"]) for r in rows}


def stay_lines(conn, stay_id: int, bill_id: int) -> List[Dict[str, Any]]:
    """Every line of the stay's other bills (its own visit's and those made during it elsewhere), with its bill, what is
    still owed on that bill, and whether it was paid at OPD before the admission: the bill panel shows them under each
    charge (Lab, Pharmacy...), so the cashier sees what was paid already (client, 31 Dec 2026)."""
    from src.services import companies
    if not _stay(conn, stay_id):
        return []
    ids = [int(r["id"]) for r in q(conn, """SELECT id FROM royan_billing WHERE encounter_id = %s AND id <> %s AND status <> 'void'
                                              AND external_source IS NULL AND COALESCE(entity, royan_main_company()) = %s""",
                                    (stay_id, bill_id, companies.main_code()))]
    ids += [int(b["id"]) for b in bills_of_stay(conn, stay_id) if int(b["id"]) != int(bill_id) and int(b["id"]) not in ids]
    if not ids:
        return []
    before = paid_before_admission(conn, stay_id, ids)
    rows = q(conn, """SELECT i.id, i.description, COALESCE(i.category, 'misc') AS category, i.quantity, i.unit_price, i.patient_amount,
                              i.covered_amount, b.id AS bill_id, b.bill_number, b.status, b.billed_at,
                              CASE WHEN b.status IN ('waived', 'written_off') THEN 0 ELSE GREATEST(b.patient_balance - COALESCE((SELECT SUM(pm.amount)
                                   FROM royan_payments pm WHERE pm.billing_id = b.id AND COALESCE(pm.status, 'posted') <> 'void'), 0), 0) END AS bill_owed
                       FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                       WHERE b.id = ANY(%s) ORDER BY b.id, i.id""", (ids,))
    for r in rows:
        for k in ("quantity", "unit_price", "patient_amount", "covered_amount", "bill_owed"):
            r[k] = round(float(r[k] or 0), 2)
        r["paid_before_admission"] = int(r["bill_id"]) in before
        r["paid"] = r["bill_owed"] < 0.01
    return rows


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
