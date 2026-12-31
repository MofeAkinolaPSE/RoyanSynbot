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


# Where each kind of bill line comes from, so an unbilled one can move to the stay. Scans (Scancare's own bills),
# consultations, the desk's fees and operations stay on the visit they were made on.
_MOVES = (("lab_order", "royan_lab_orders"), ("requisition_line", "royan_requisition_lines"), ("inpatient_line", "royan_inpatient_bill_lines"))

_LIVE = """EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                   WHERE b.status <> 'void' AND i.source = %s AND i.source_id = {t}.id::text)"""


def strays(conn, stay_id: int) -> List[Dict[str, Any]]:
    """The patient's other open visits opened since the stay began, not on the ward themselves."""
    return q(conn, """SELECT o.id, o.queue_number FROM royan_encounters s JOIN royan_encounters o ON o.patient_id = s.patient_id
                      WHERE s.id = %s AND o.id <> s.id AND o.external_source IS NULL AND o.status NOT IN ('discharged', 'cancelled')
                        AND o.bed_id IS NULL AND COALESCE(o.encounter_type, 'outpatient') <> 'inpatient' AND o.created_at >= s.created_at
                      ORDER BY o.id""", (stay_id,))


def gather(stay_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """Bring onto the stay what went on the patient's other visits during it: bills nothing has happened to are voided
    and their drugs, tests, meals and services move to the stay to be billed with it. A bill with money, a discount or an
    HMO's claim on it stays where it is. A visit left with nothing owed on it is closed."""
    from src.db import audit_event
    from src.routers import billing_hospital as bh
    from src.services import companies
    from src.services.visit_bill import _UNTOUCHED
    with tx() as conn:
        if not q1(conn, """SELECT 1 AS x FROM royan_beds WHERE current_encounter_id = %s""", (stay_id,)):
            return {"visits": [], "voided": []}
        others = strays(conn, stay_id)
    voided: List[str] = []
    moved: List[int] = []
    main = companies.main_code()
    for o in others:
        with tx() as conn:
            bills = q(conn, f"""SELECT b.id, b.bill_number FROM royan_billing b WHERE b.encounter_id = %s AND b.external_source IS NULL
                                AND COALESCE(b.entity, royan_main_company()) = %s AND {_UNTOUCHED}""", (o["id"], main))
        for b in bills:
            try:
                bh.void_bill(int(b["id"]), bh.VoidRequest(reason="Moved onto the patient's ward stay, to be billed with it"), user)
                voided.append(b["bill_number"])
            except Exception:
                log.exception("voiding bill %s to move it onto stay %s", b["id"], stay_id)
        with tx() as conn:
            for source, table in _MOVES:
                ex(conn, f"UPDATE {table} SET encounter_id = %s WHERE encounter_id = %s AND NOT {_LIVE.format(t=table)}",
                   (stay_id, o["id"], source))
            # a drug moves when neither it nor anything given of it is on a live bill
            ex(conn, """UPDATE royan_prescriptions p SET encounter_id = %s WHERE p.encounter_id = %s
                          AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id WHERE b.status <> 'void'
                                          AND ((i.source = 'prescription' AND i.source_id = p.id::text)
                                               OR (i.source = 'rx_issue' AND i.source_id IN (SELECT d.id::text FROM royan_dispensing d WHERE d.prescription_id = p.id))))""",
               (stay_id, o["id"]))
            owed = q1(conn, """SELECT COALESCE(SUM(GREATEST(b.patient_balance - COALESCE((SELECT SUM(p.amount) FROM royan_payments p WHERE p.billing_id = b.id
                                                     AND COALESCE(p.status, 'posted') <> 'void'), 0), 0)), 0) AS owed
                               FROM royan_billing b WHERE b.encounter_id = %s AND b.status NOT IN ('void', 'waived', 'written_off')""", (o["id"],))
            if float(owed["owed"] or 0) < 0.01:
                ex(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = now(), discharge_by = %s, updated_at = now(),
                                   discharge_summary = COALESCE(NULLIF(discharge_summary, ''), 'Brought onto the patient''s ward stay.')
                            WHERE id = %s AND status NOT IN ('discharged', 'cancelled')""", (user.get("sub") or "system", o["id"]))
        moved.append(int(o["id"]))
    if moved:
        audit_event("visits_gathered_onto_stay", {"stay": stay_id, "visits": moved, "bills_voided": voided},
                    actor_id=user.get("sub"), subject_type="encounter", subject_id=str(stay_id))
    return {"visits": moved, "voided": voided}
