"""Roy reads the patient's record before answering "this patient shows X but should not" (client, 2 Jan 2027).

Mr Nuru asked Roy why an outpatient showed Admitted at the pharmacy. Roy could not see the patient, so it answered from
the admission pages: "the stay needs to be closed (Discharge)". There was no stay: the visit had been opened as Inpatient
with no bed, and the fix was to put it back to outpatient. A guess dressed as steps is worse than no answer.

Now, when a staff member names a patient (their hospital number, or two of their names) Roy reads that patient's open
visits as they are now: the visit type, the bed, an admission request waiting, an open emergency, drugs still to give,
and the stay's bills left on other visits. Each fact comes with what it means and the fix that fits it, so Roy says
what the record shows instead of guessing a workflow.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Dict, Iterable, List

from src.fin.db import q, q1, tx

log = logging.getLogger(__name__)

# Who may read a patient's visit through Roy: the people who can open the patient on their own pages.
STAFF = frozenset({"admin", "management", "ops", "doctor", "nurse", "matron", "pharmacist", "cashier", "finance", "billing",
                   "receptionist", "records", "frontdesk", "front_desk", "lab", "laboratory", "lab_scientist", "radiology",
                   "hmo", "hmo_officer", "customer_care", "physiotherapist", "auditor", "pharm_tech", "lab_tech", "crm"})

_MRN = re.compile(r"\b([A-Z]{1,3}\d{2}-\d{1,7})\b", re.IGNORECASE)
_WORD = re.compile(r"[A-Za-z][A-Za-z'\-]{2,}")
# Words in a question that are never a patient's name.
_NOT_NAMES = frozenset("""
    the and for with this that these those what when where which while why how who whom whose can could would should will shall
    may might must not now new has have had was were are is been being does did doing done get got give given help kindly please
    fix issue issues problem wrong showing shows show shown display displayed admitted admission admit discharge discharged stay
    ward wards bed beds patient patients opd ipd outpatient inpatient emergency pharmacy pharmacist dispense dispensed dispensing
    medication medications medicine medicines drug drugs needs need needed there their they them she her his him you your our
    from into onto over under about after before again also still yet just only even all any some each every other another
    bill bills billing cashier invoice lab labs test tests result results doctor nurse visit visits record records system roy
    today yesterday morning evening sir madam mrs miss mr dr status queue card hmo private paid pay payment money owe owes owing
    one two three first second last same different like look looks see seen know knew think said says tell told why because
""".split())

LABELS = {"inpatient": "Inpatient", "emergency": "Emergency", "maternity": "Maternity", "surgical": "Surgical"}


def _names(question: str) -> List[str]:
    return sorted({w.lower().strip("'-") for w in _WORD.findall(question) if w.lower() not in _NOT_NAMES})


def find_patients(conn, question: str, limit: int = 3) -> List[Dict[str, Any]]:
    """The patients the question names: by hospital number, or by two or more of their names, among patients with a visit
    open in this system (Hope's history is not searched)."""
    mrns = [m.upper() for m in _MRN.findall(question)]
    if mrns:
        return q(conn, """SELECT id, mrn, concat_ws(' ', first_name, middle_name, last_name) AS name, gender FROM royan_patients
                          WHERE upper(mrn) = ANY(%s) LIMIT %s""", (mrns, limit))
    words = _names(question)
    if len(words) < 2:
        return []
    return q(conn, """
        SELECT p.id, p.mrn, concat_ws(' ', p.first_name, p.middle_name, p.last_name) AS name, p.gender
        FROM royan_patients p
        WHERE (SELECT count(*) FROM unnest(%(w)s::text[]) t
               WHERE t IN (lower(p.first_name), lower(COALESCE(p.middle_name, '')), lower(p.last_name))) >= 2
          AND EXISTS (SELECT 1 FROM royan_encounters e WHERE e.patient_id = p.id AND e.external_source IS NULL
                      AND (e.status NOT IN ('discharged', 'cancelled') OR e.updated_at > now() - interval '3 days'))
        ORDER BY (SELECT count(*) FROM unnest(%(w)s::text[]) t
                  WHERE t IN (lower(p.first_name), lower(COALESCE(p.middle_name, '')), lower(p.last_name))) DESC, p.id DESC
        LIMIT %(n)s""", {"w": words, "n": limit})


def _visits(conn, patient_id: int) -> List[Dict[str, Any]]:
    return q(conn, """
        SELECT e.id, e.queue_number, COALESCE(e.encounter_type, 'outpatient') AS kind, e.department, e.status, e.created_at, e.payer_type,
               bd.bed_number, w.name AS ward,
               (SELECT r.created_at FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending' ORDER BY r.id DESC LIMIT 1) AS bed_asked_at,
               EXISTS (SELECT 1 FROM royan_emergencies m WHERE m.encounter_id = e.id AND m.closed_at IS NULL) AS emergency,
               (SELECT count(*) FROM royan_prescriptions x WHERE x.encounter_id = e.id AND x.external_source IS NULL
                  AND x.status IN ('pending', 'partially_dispensed')) AS drugs_to_give
        FROM royan_encounters e
        LEFT JOIN royan_beds bd ON bd.current_encounter_id = e.id LEFT JOIN royan_wards w ON w.id = bd.ward_id
        WHERE e.patient_id = %s AND e.external_source IS NULL AND e.status NOT IN ('discharged', 'cancelled')
        ORDER BY e.id DESC LIMIT 5""", (patient_id,))


def _meaning(conn, v: Dict[str, Any]) -> List[str]:
    """What this visit's state means, and the fix that fits it."""
    label = LABELS.get(v["kind"], v["kind"])
    out: List[str] = []
    if v["bed_number"]:
        out.append(f"ADMITTED: in {v['ward'] or 'a ward'}, bed {v['bed_number']}. It shows as admitted everywhere until a nurse "
                   "or doctor presses **Discharge patient** on the bed (Patients & Ward > Wards & Beds).")
        try:
            from src.services.stay_visit import owed_elsewhere
            apart = owed_elsewhere(conn, int(v["id"]))
            if apart:
                out.append(f"The stay has {len(apart)} bill(s) on another visit ({', '.join(b['bill_number'] for b in apart)}): on the stay "
                           "bill, **Bring them onto this bill**, or Billing & Cashier > **Ward stays billed in pieces**.")
        except Exception:
            log.exception("stay bills of visit %s", v["id"])
    elif v["kind"] != "outpatient" and v["emergency"]:
        out.append(f"OPEN EMERGENCY with no bed: care first, payment after. When it is over, close it on the Emergency board "
                   "choosing how it ended; if the patient goes home the visit becomes outpatient by itself.")
    elif v["kind"] != "outpatient" and v["bed_asked_at"]:
        out.append(f"MARKED {label.upper()}, WAITING FOR A BED (admission requested {v['bed_asked_at']:%d %b %H:%M}), not admitted. "
                   "Its orders are held for a ward bill, not sent to the cashier. If the patient is staying, a nurse gives the bed from "
                   "Patients & Ward > Wards & Beds > **Admission requests**. If not, press **Make outpatient** (the amber button on the "
                   "pharmacy row, or under Admission requests > **Marked inpatient, no bed**) and give the reason.")
    elif v["kind"] in ("maternity", "surgical"):
        out.append(f"{label.upper()} VISIT WITH NO BED: an outpatient's visit (for example an antenatal clinic visit). It is billed "
                   "and claimed like any outpatient visit and its drugs are ordinary prescriptions. If the pharmacy still shows it as a "
                   "ward patient, the prescription was made a ward prescription: on the drug, press **Make it a one-off**.")
    elif v["kind"] != "outpatient":
        out.append(f"MARKED {label.upper()} BUT HAS NO BED AND NO ADMISSION REQUEST: the patient is not admitted. The visit was opened "
                   f"with the care setting {label} (front desk, the queue or the patient's record). Roy treats such a visit as admitted: "
                   "the pharmacy flags it and its orders are held for a ward bill instead of going to the cashier. "
                   "The fix is **Make outpatient**: the amber button on the patient's pharmacy row, or Patients & Ward > Wards & Beds > "
                   "Admission requests > **Marked inpatient, no bed**. Give the reason; the visit becomes outpatient, a waiting request is "
                   "cancelled, and the orders go to the cashier as for any outpatient. Then dispense as usual. Nothing needs discharging. "
                   "If the patient really is being admitted, press **Ask for a bed** there instead.")
    else:
        out.append(f"OUTPATIENT visit, status {str(v['status']).replace('_', ' ')}: not admitted.")
    if int(v["drugs_to_give"] or 0):
        out.append(f"{v['drugs_to_give']} drug(s) still to give at the pharmacy.")
    return out


def patient_status(question: str, roles: Iterable[str]) -> str:
    """The LIVE PATIENT STATUS block for Roy's context, or "" when no patient is named or the user may not see patients."""
    if not (set(roles or ()) & STAFF):
        return ""
    if not _MRN.search(question) and len(_names(question)) < 2:
        return ""
    with tx() as conn:
        people = find_patients(conn, question)
        if not people:
            return ""
        lines = ["LIVE PATIENT STATUS (read from the records just now; answer from this):"]
        for p in people:
            visits = _visits(conn, int(p["id"]))
            sex = {"f": "female", "female": "female", "m": "male", "male": "male"}.get(str(p.get("gender") or "").strip().lower())
            lines.append(f"- {p['name']} ({p['mrn']}{', ' + sex if sex else ''}):")
            if not visits:
                last = q1(conn, """SELECT discharge_at FROM royan_encounters WHERE patient_id = %s AND external_source IS NULL
                                   ORDER BY id DESC LIMIT 1""", (p["id"],))
                lines.append("  No open visit" + (f" (last visit closed {last['discharge_at']:%d %b %H:%M})" if last and last["discharge_at"] else "") + ".")
                continue
            for v in visits:
                head = f"  Visit {v['queue_number'] or v['id']} ({v['department'] or 'OPD'}, opened {v['created_at']:%d %b %H:%M}, care setting {v['kind']}):"
                lines.append(head)
                lines += [f"    {m}" for m in _meaning(conn, v)]
        if len(people) > 1:
            lines.append("More than one patient matches: say which one each fact is for, or ask which patient they meant.")
    return "\n".join(lines)
