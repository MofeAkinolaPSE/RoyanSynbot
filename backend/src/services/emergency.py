"""The emergency board (12 Dec 2026).

The Emergency button opens the visit in A&E at once, with or without a name, and calls every team that is in. From then
the board is where they meet: who is coming, what is needed and who is on it, what has been ordered and done, and what
still has to be written down. Nothing on it is a gate: nobody has to fill anything in before treating, and an emergency
is never held for payment (stage_billing.visit_clearance / clearance).
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from src.cache import invalidate_cache_tags
from src.constants import PRESENCE_STALE_SECONDS
from src.db import audit_event
from src.fin.db import ex, q, q1, tx
from src.services.realtime import realtime_hub

logger = logging.getLogger(__name__)
LAGOS = ZoneInfo("Africa/Lagos")

TEAMS: Dict[str, Dict[str, Any]] = {
    "doctor": {"label": "Doctors", "roles": ["doctor"]},
    "nurse": {"label": "Nurses", "roles": ["nurse"]},
    "pharmacy": {"label": "Pharmacy", "roles": ["pharmacist", "pharm_tech"]},
    "lab": {"label": "Laboratory", "roles": ["lab"]},
    "radiology": {"label": "Scancare", "roles": ["radiology"]},
    "desk": {"label": "Front desk", "roles": ["receptionist"]},
    "cashier": {"label": "Cashier and HMO", "roles": ["cashier", "hmo"]},
    "ops": {"label": "Operations", "roles": ["ops"]},
    "admin": {"label": "Management", "roles": ["admin", "management"]},
}
# What the bedside can call for, and who hears it
ASKS: Dict[str, Dict[str, Any]] = {
    "doctor": {"label": "A doctor", "teams": ["doctor"]},
    "hands": {"label": "More nurses", "teams": ["nurse"]},
    "iv": {"label": "IV line and fluids", "teams": ["nurse", "pharmacy"]},
    "medicine": {"label": "Medicine", "teams": ["pharmacy"]},
    "oxygen": {"label": "Oxygen", "teams": ["nurse", "ops"]},
    "blood": {"label": "Blood", "teams": ["lab"]},
    "vaccine": {"label": "Vaccine or tetanus", "teams": ["nurse", "pharmacy"]},
    "lab": {"label": "Lab to the bedside", "teams": ["lab"]},
    "scan": {"label": "Urgent scan", "teams": ["radiology"]},
    "theatre": {"label": "Theatre ready", "teams": ["doctor", "nurse"]},
    "bed": {"label": "A bed", "teams": ["nurse"]},
    "ambulance": {"label": "Ambulance or transfer", "teams": ["ops", "desk"]},
    "family": {"label": "Reach the family", "teams": ["desk"]},
}
OUTCOMES = {"treated": "Treated, carries on as a normal visit", "admitted": "Admitted", "theatre": "Gone to theatre",
            "home": "Treated and gone home", "transferred": "Transferred to another hospital", "died": "Died",
            "left": "Left before treatment was finished", "false_alarm": "Not an emergency"}


class EmergencyError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


# ------------------------------------------------------------------ people

def my_teams(user: Dict[str, Any]) -> List[str]:
    roles = {str(r).lower() for r in (user.get("roles") or [])}
    return [k for k, t in TEAMS.items() if roles & set(t["roles"])]


def _name(conn, user: Dict[str, Any]) -> str:
    r = q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text = %s AND quarantined_at IS NULL LIMIT 1", (str(user.get("sub")),))
    return (r and r["full_name"]) or str(user.get("email") or "Staff").split("@")[0]


def _on_duty(conn, teams: List[str]) -> Dict[str, List[str]]:
    """Who is in, by team: signed in and active in the last minutes, or clocked in."""
    out: Dict[str, List[str]] = {}
    for t in teams:
        roles = TEAMS[t]["roles"]
        out[t] = [r["u"] for r in q(conn, """
            SELECT u.id::text AS u FROM royan_users u
            WHERE u.is_active AND (u.roles && %s::text[] OR EXISTS (SELECT 1 FROM royan_staff s WHERE s.user_id = u.id AND s.quarantined_at IS NULL AND s.role = ANY(%s)))
              AND (EXISTS (SELECT 1 FROM royan_presence_sessions p WHERE p.user_id::text = u.id::text AND p.last_seen_at > now() - make_interval(secs => %s))
                   OR EXISTS (SELECT 1 FROM staff_time_sessions t WHERE t.user_id = u.id AND t.ended_at IS NULL))""",
                                    (roles, roles, PRESENCE_STALE_SECONDS))]
    return out


def _push(event: str, emergency_id: Any, users: Optional[List[str]] = None) -> None:
    try:
        realtime_hub.publish("workspace_updates", {"event": event, "emergency_id": emergency_id, "users": users or []})
    except Exception as exc:
        logger.warning("emergency push failed: %s", exc)


def _bell(conn, users: List[str], eid: Any, title: str, body: Optional[str], actor: Any) -> int:
    from src.services.staff_workspace import notify
    return notify(conn, users, "emergency", "critical", title, body, link_type="url", link_id=f"/hospital/emergency/{eid}", actor=actor)


def _event(conn, eid: int, user: Dict[str, Any], kind: str, *, code: Optional[str] = None, text: Optional[str] = None,
           state: Optional[str] = None) -> Dict[str, Any]:
    return q1(conn, """INSERT INTO royan_emergency_events (emergency_id, by_user, by_name, kind, code, text, state)
                       VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *""",
              (eid, user.get("sub"), _name(conn, user), kind, code, (text or "").strip() or None, state))


def _get(conn, eid: int, *, open_only: bool = False) -> Dict[str, Any]:
    e = q1(conn, """SELECT e.*, cardinality(e.told) AS called, concat_ws(' ', p.first_name, p.last_name) AS patient_name, p.mrn, p.gender, p.phone, p.allergies, p.blood_group,
                           p.date_of_birth, n.queue_number, n.status AS visit_status, t.label AS type_label
                    FROM royan_emergencies e JOIN royan_patients p ON p.id = e.patient_id JOIN royan_encounters n ON n.id = e.encounter_id
                    LEFT JOIN royan_emergency_types t ON t.code = e.type_code WHERE e.id = %s""", (eid,))
    if not e:
        raise EmergencyError(404, "This emergency was not found")
    if open_only and e["closed_at"]:
        raise EmergencyError(409, "This emergency is already closed")
    return e


# ------------------------------------------------------------------ opening

def open_emergency(user: Dict[str, Any], *, patient_id: Any = None, first_name: Optional[str] = None, last_name: Optional[str] = None,
                   gender: Optional[str] = None, age_about: Optional[str] = None, complaint: Optional[str] = None,
                   type_code: Optional[str] = None, place: Optional[str] = None) -> Dict[str, Any]:
    """One press. Everything but the press is optional: with no patient and no name, a record is opened to be named later."""
    from src.routers.queue_clinical import _resolve_patient_id, open_encounter_for_patient
    sub, complaint, new = user.get("sub"), (complaint or "").strip() or None, patient_id in (None, "")
    first, last = (first_name or "").strip(), (last_name or "").strip()
    if new:
        from src.routers.patient_registration import _generate_mrn
        if not first and not last:
            first, last = "UNKNOWN", f"{gender or 'patient'} {dt.datetime.now(LAGOS):%d %b %H:%M}".upper()
        mrn = _generate_mrn()
        with tx() as conn:
            patient_id = q1(conn, """INSERT INTO royan_patients (mrn, first_name, last_name, gender, patient_type, registered_by)
                                     VALUES (%s, %s, %s, %s, 'private', %s) RETURNING id""",
                            (mrn, first or "UNKNOWN", last or "UNKNOWN", gender if gender in ("male", "female") else None, str(sub or "emergency")))["id"]
        audit_event("patient_registered", {"mrn": mrn, "emergency": True}, actor_id=sub, subject_type="patient", subject_id=str(patient_id))
    else:
        patient_id = _resolve_patient_id(patient_id)
    named = not new or "UNKNOWN" not in (first or "UNKNOWN", last or "UNKNOWN")
    enc, already = open_encounter_for_patient(patient_id, encounter_type="emergency", department="A&E", priority="emergency",
                                              chief_complaint=complaint, actor_sub=sub, visit_purpose="consultation")
    if already:
        with tx() as conn:
            ex(conn, """UPDATE royan_encounters SET arrival_priority = 'emergency', triage_level = 'immediate',
                               status = CASE WHEN status = 'patient_registered' THEN 'triaged' ELSE status END,
                               triage_at = COALESCE(triage_at, now()), triage_by = COALESCE(triage_by, %s),
                               chief_complaint = CASE WHEN %s::text IS NULL THEN chief_complaint
                                                      ELSE concat_ws('; ', NULLIF(chief_complaint, ''), 'EMERGENCY: ' || %s::text) END
                        WHERE id = %s""", (sub, complaint, complaint, enc["id"]))
        realtime_hub.publish("encounter_updates", {"event": "encounter_updated", "encounter_id": enc["id"]})
    bill = None
    if not new and not already:      # for a new record the bill waits until we know who it is (identify / close)
        bill = _bill_visit(int(enc["id"]), user)
    with tx() as conn:
        e = q1(conn, "SELECT id FROM royan_emergencies WHERE encounter_id = %s AND closed_at IS NULL", (enc["id"],))
        again = bool(e)
        if not e:
            e = q1(conn, """INSERT INTO royan_emergencies (encounter_id, patient_id, type_code, complaint, place, age_about, new_patient, identified,
                                                           visit_billed, opened_by, opened_by_name)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
                   (enc["id"], patient_id, type_code or None, complaint, (place or "").strip() or None, (age_about or "").strip() or None, new,
                    named, not new, sub, _name(conn, user)))
            _event(conn, e["id"], user, "opened", code=type_code or None, text=complaint)
        full = _get(conn, e["id"])
        duty = _on_duty(conn, list(TEAMS))
        people = [u for u in dict.fromkeys(u for us in duty.values() for u in us) if u != str(sub)]
        ex(conn, "UPDATE royan_emergencies SET told = %s::uuid[] WHERE id = %s", (people, e["id"]))
        what = " · ".join(x for x in (full["type_label"] if type_code and type_code != "unknown" else None, complaint, place) if x)
        told = _bell(conn, people, e["id"], f"EMERGENCY: {full['patient_name']} ({enc.get('queue_number') or full['mrn']})", what or None, sub)
        mine = my_teams(user)
        nobody = [TEAMS[t]["label"] for t in ("doctor", "nurse", "pharmacy", "lab") if t not in mine and not duty[t]]
    _push("emergency", e["id"], people)
    invalidate_cache_tags("hospital", "patient_flow", "queue", "encounters", "executive")
    audit_event("emergency_opened", {"patient_id": patient_id, "already_here": already, "new_record": new}, actor_id=sub,
                subject_type="encounter", subject_id=str(enc.get("id") or ""))
    return {"ok": True, "emergency_id": e["id"], "encounter": enc, "already_active": already, "again": again, "told": told,
            "nobody_from": nobody, "patient": {"id": patient_id, "mrn": full["mrn"], "name": full["patient_name"]}, **({"bill": bill} if bill else {})}


def _bill_visit(encounter_id: int, user: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    try:
        from src.services import stage_billing
        return stage_billing.bill_front_desk(encounter_id, user)
    except Exception as exc:
        logger.exception("Emergency bill failed for encounter %s: %s", encounter_id, exc)
        return None


def settle(encounter_id: int, user: Dict[str, Any]) -> None:
    """The visit bill that waited for a name is made now: once it is known, when the emergency is closed, or at the latest
    when the patient is discharged."""
    with tx() as conn:
        due = ex(conn, "UPDATE royan_emergencies SET visit_billed = true WHERE encounter_id = %s AND NOT visit_billed", (encounter_id,))
    if due:
        _bill_visit(encounter_id, user)


# ------------------------------------------------------------------ the board

def types(conn, *, everything: bool = False) -> List[Dict[str, Any]]:
    return q(conn, "SELECT code, label, sort, active, suggest FROM royan_emergency_types WHERE active OR %s ORDER BY sort, label", (everything,))


def live(user: Dict[str, Any]) -> Dict[str, Any]:
    """The open emergencies for the bar on every page, and what is waiting for an answer from me."""
    mine, sub = my_teams(user), str(user.get("sub"))
    if not mine:
        return {"emergencies": [], "ring": [], "asks": []}
    with tx() as conn:
        rows = q(conn, """SELECT e.id, e.opened_at, e.complaint, e.place, e.opened_by_name, e.identified, t.label AS type_label, e.type_code,
                                 concat_ws(' ', p.first_name, p.last_name) AS patient_name, n.queue_number, %s::uuid = ANY(e.told) AS told_me,
                                 EXISTS (SELECT 1 FROM royan_emergency_events v WHERE v.emergency_id = e.id AND v.kind = 'answer' AND v.by_user = %s::uuid) AS answered
                          FROM royan_emergencies e JOIN royan_patients p ON p.id = e.patient_id JOIN royan_encounters n ON n.id = e.encounter_id
                          LEFT JOIN royan_emergency_types t ON t.code = e.type_code
                          WHERE e.closed_at IS NULL AND n.status NOT IN ('discharged', 'closed', 'cancelled') ORDER BY e.opened_at DESC LIMIT 20""", (sub, sub))
        codes = [c for c, a in ASKS.items() if set(a["teams"]) & set(mine)]
        asks = q(conn, """SELECT v.id, v.emergency_id, v.code, v.text, v.at, v.by_name, concat_ws(' ', p.first_name, p.last_name) AS patient_name, e.place
                          FROM royan_emergency_events v JOIN royan_emergencies e ON e.id = v.emergency_id JOIN royan_patients p ON p.id = e.patient_id
                          JOIN royan_encounters n ON n.id = e.encounter_id AND n.status NOT IN ('discharged', 'closed', 'cancelled')
                          WHERE e.closed_at IS NULL AND v.kind = 'ask' AND v.state = 'waiting' AND v.code = ANY(%s) AND v.by_user IS DISTINCT FROM %s::uuid
                          ORDER BY v.id""", (codes, sub)) if mine != ["admin"] else []
    since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=30)
    for a in asks:
        a["label"] = ASKS[a["code"]]["label"]
    # management sees the bar and the board; the pop-up is for the people who can go
    return {"emergencies": rows, "asks": asks,
            "ring": [r["id"] for r in rows if r["told_me"] and not r["answered"] and r["opened_at"] > since and mine != ["admin"]]}


def recent(conn) -> List[Dict[str, Any]]:
    return q(conn, """SELECT e.id, e.opened_at, e.closed_at, e.outcome, e.complaint, t.label AS type_label, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name,
                             (SELECT min(a.at) FROM royan_emergency_events a WHERE a.emergency_id = e.id AND a.kind = 'answer' AND a.code = 'coming') AS first_answer
                      FROM royan_emergencies e JOIN royan_patients p ON p.id = e.patient_id LEFT JOIN royan_emergency_types t ON t.code = e.type_code
                      JOIN royan_encounters n ON n.id = e.encounter_id
                      WHERE e.closed_at IS NOT NULL OR n.status IN ('discharged', 'closed', 'cancelled') ORDER BY e.opened_at DESC LIMIT 30""")


def board(eid: int, user: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as conn:
        e = _get(conn, eid)
        enc = (e["encounter_id"],)
        events = q(conn, "SELECT * FROM royan_emergency_events WHERE emergency_id = %s ORDER BY id", (eid,))
        labs = q(conn, "SELECT id, test_name AS name, status FROM royan_lab_orders WHERE encounter_id = %s AND status <> 'cancelled' ORDER BY id", enc)
        scans = q(conn, "SELECT id, test_name AS name, status FROM royan_radiology_orders WHERE encounter_id = %s AND status <> 'cancelled' ORDER BY id", enc)
        drugs = q(conn, "SELECT id, concat_ws(' ', drug_name, dosage) AS name, status FROM royan_prescriptions WHERE encounter_id = %s AND status <> 'cancelled' ORDER BY id", enc)
        items = q(conn, """SELECT l.id, l.item_name AS name, r.status FROM royan_requisition_lines l JOIN royan_requisitions r ON r.id = l.requisition_id
                           WHERE l.encounter_id = %s AND r.status <> 'cancelled' ORDER BY l.id""", enc)
        theatre = q(conn, "SELECT id, procedure_name AS name, status FROM royan_theatre_cases WHERE encounter_id = %s AND status <> 'cancelled' ORDER BY id", enc)
        vitals = q(conn, """SELECT recorded_at AS at, temperature, pulse, respiratory_rate, bp_systolic, bp_diastolic, spo2, gcs, blood_glucose, weight
                            FROM royan_vitals WHERE encounter_id = %s ORDER BY recorded_at DESC LIMIT 5""", enc)
        notes = q1(conn, "SELECT count(*) AS n FROM royan_encounter_notes WHERE encounter_id = %s", enc)["n"]
        bed = q1(conn, "SELECT b.bed_number, w.name AS ward FROM royan_beds b LEFT JOIN royan_wards w ON w.id = b.ward_id WHERE b.current_encounter_id = %s LIMIT 1", enc)
        kinds = types(conn)
        duty = _on_duty(conn, list(TEAMS))
    kind = next((t for t in kinds if t["code"] == (e["type_code"] or "unknown")), None)
    s = (kind or {}).get("suggest") or {}
    asks = [{**v, "label": ASKS.get(v["code"], {}).get("label", v["code"]), "mine": bool(set(ASKS.get(v["code"], {}).get("teams", [])) & set(my_teams(user)))}
            for v in events if v["kind"] == "ask"]
    checks = {v["text"]: v for v in events if v["kind"] == "check"}
    ordered = {str(x["name"] or "").lower() for x in [*labs, *scans]}
    # what has to be on the record before this is finished: shown all the time, never in the way
    missing = []
    if not e["identified"]:
        missing.append("Who the patient is")
    if not e["type_code"] or e["type_code"] == "unknown":
        missing.append("What kind of emergency it was")
    if not vitals:
        missing.append("Vitals")
    if not notes:
        missing.append("A note from the doctor or nurse")
    if any(a["code"] in ("medicine", "iv", "vaccine") and a["state"] in ("on_it", "done") for a in asks) and not drugs and not items:
        missing.append("The medicines and fluids given, so stock and the bill are right")
    answers: Dict[str, Dict[str, Any]] = {}
    for v in events:
        if v["kind"] == "answer":
            answers[str(v["by_user"])] = {"name": v["by_name"], "answer": v["code"], "at": v["at"]}
    return {"emergency": {k: v for k, v in e.items() if k != "told"}, "called": e["called"] or 0,
            "types": [{"code": t["code"], "label": t["label"]} for t in kinds],
            "asks_list": [{"code": c, "label": a["label"], "teams": [TEAMS[t]["label"] for t in a["teams"]]} for c, a in ASKS.items()],
            "suggest": {"check": [{"text": c, "done": checks[c]["by_name"] if c in checks else None} for c in s.get("check", [])],
                        "ask": [c for c in s.get("ask", []) if c in ASKS and not any(a["code"] == c for a in asks)],
                        "labs": [{"name": n, "done": n.lower() in ordered} for n in s.get("labs", [])],
                        "scans": [{"name": n, "done": n.lower() in ordered} for n in s.get("scans", [])]},
            "team": list(answers.values()), "in_now": {TEAMS[t]["label"]: len(us) for t, us in duty.items() if t != "admin"},
            "my_answer": answers.get(str(user.get("sub")), {}).get("answer"),
            "asks": asks, "events": [v for v in events if v["kind"] != "check"], "vitals": vitals, "notes": notes, "bed": bed,
            "orders": {"labs": labs, "scans": scans, "drugs": drugs, "items": items, "theatre": theatre}, "missing": missing, "outcomes": OUTCOMES}


# ------------------------------------------------------------------ what people do on it

def answer(eid: int, user: Dict[str, Any], code: str) -> None:
    with tx() as conn:
        _get(conn, eid, open_only=True)
        _event(conn, eid, user, "answer", code=code)
    _push("emergency_update", eid)


def ask(eid: int, user: Dict[str, Any], code: str, text: Optional[str]) -> Dict[str, Any]:
    if code not in ASKS:
        raise EmergencyError(422, "Choose what is needed")
    detail = (text or "").strip()
    with tx() as conn:
        e = _get(conn, eid, open_only=True)
        _event(conn, eid, user, "ask", code=code, text=detail, state="waiting")
        people = [u for us in _on_duty(conn, ASKS[code]["teams"]).values() for u in us if u != str(user.get("sub"))]
        _bell(conn, people, eid, f"EMERGENCY {e['patient_name']}: {ASKS[code]['label']} needed" + (f" - {detail}" if detail else ""), e["place"], user.get("sub"))
    _push("emergency_ask", eid, people)
    return {"ok": True, "told": len(set(people)), "teams": [TEAMS[t]["label"] for t in ASKS[code]["teams"]]}


def answer_ask(eid: int, ask_id: int, user: Dict[str, Any], state: str) -> None:
    with tx() as conn:
        _get(conn, eid, open_only=True)
        n = ex(conn, "UPDATE royan_emergency_events SET state = %s, state_by = %s, state_at = now() WHERE id = %s AND emergency_id = %s AND kind = 'ask'",
               (state, _name(conn, user), ask_id, eid))
        if not n:
            raise EmergencyError(404, "That request was not found")
    _push("emergency_update", eid)


def say(eid: int, user: Dict[str, Any], text: str) -> None:
    with tx() as conn:
        _get(conn, eid)
        _event(conn, eid, user, "note", text=text)
    _push("emergency_update", eid)


def check(eid: int, user: Dict[str, Any], text: str, done: bool) -> None:
    with tx() as conn:
        _get(conn, eid, open_only=True)
        ex(conn, "DELETE FROM royan_emergency_events WHERE emergency_id = %s AND kind = 'check' AND text = %s", (eid, text))
        if done:
            _event(conn, eid, user, "check", text=text)
    _push("emergency_update", eid)


def set_type(eid: int, user: Dict[str, Any], code: str) -> None:
    with tx() as conn:
        e = _get(conn, eid)
        t = q1(conn, "SELECT label FROM royan_emergency_types WHERE code = %s", (code,))
        if not t:
            raise EmergencyError(422, "Choose the kind of emergency from the list")
        ex(conn, "UPDATE royan_emergencies SET type_code = %s WHERE id = %s", (code, eid))
        if code != "unknown":      # the queue and the doctor see it as the complaint when nobody has typed one
            ex(conn, "UPDATE royan_encounters SET chief_complaint = %s WHERE id = %s AND COALESCE(trim(chief_complaint), '') = ''", (t["label"], e["encounter_id"]))
        _event(conn, eid, user, "type", code=code, text=t["label"])
    _push("emergency_update", eid)


# never moved: the books and copies made from the records, and Hope's own tables
_STAY = ("fin_", "dim_", "fact_", "royan_hope_", "royan_patients")


def _move_visit(conn, old: int, new: int) -> None:
    """The record opened by the button only ever had this one visit: everything on it goes to the patient it turned out to be."""
    cols = q(conn, """SELECT c.table_name AS t, c.column_name AS col FROM information_schema.columns c
                      JOIN information_schema.tables b ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
                      WHERE c.table_schema = 'public' AND c.column_name IN ('patient_id', 'current_patient_id') AND c.data_type IN ('bigint', 'integer')""")
    for c in cols:
        if not c["t"].startswith(_STAY):
            ex(conn, f'UPDATE public."{c["t"]}" SET "{c["col"]}" = %s WHERE "{c["col"]}" = %s', (new, old))


def identify(eid: int, user: Dict[str, Any], *, patient_id: Any = None, fields: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Say who it is: somebody already in the system (the visit moves to their record), or the details of a new patient."""
    with tx() as conn:
        e = _get(conn, eid)
        if patient_id:
            from src.routers.queue_clinical import _resolve_patient_id
            real, old = int(_resolve_patient_id(patient_id)), int(e["patient_id"])
            if not e["new_patient"]:
                raise EmergencyError(409, "This emergency was opened on a patient's own record, so it cannot be moved")
            if real == old:
                raise EmergencyError(409, "That is the record this emergency is already on")
            other = q1(conn, """SELECT queue_number FROM royan_encounters WHERE patient_id = %s AND external_source IS NULL AND discharge_at IS NULL
                                AND status NOT IN ('discharged', 'closed', 'cancelled') LIMIT 1""", (real,))
            if other:
                raise EmergencyError(409, f"That patient already has an open visit ({other['queue_number'] or 'today'}). Close it first, or check it is the right patient.")
            _move_visit(conn, old, real)
            ex(conn, """UPDATE royan_patients SET is_active = false, last_name = 'SEE ' || (SELECT mrn FROM royan_patients WHERE id = %s), updated_at = now()
                        WHERE id = %s""", (real, old))
            ex(conn, "UPDATE royan_emergencies SET new_patient = false, identified = true WHERE id = %s", (eid,))
        else:
            f = {k: (str(v).strip() or None) if v is not None else None for k, v in (fields or {}).items()}
            if not f.get("first_name") or not f.get("last_name"):
                raise EmergencyError(422, "First name and surname are needed")
            ex(conn, """UPDATE royan_patients SET first_name = %s, last_name = %s, gender = COALESCE(%s, gender), date_of_birth = COALESCE(%s::date, date_of_birth),
                               phone = COALESCE(%s, phone), next_of_kin_name = COALESCE(%s, next_of_kin_name), next_of_kin_phone = COALESCE(%s, next_of_kin_phone),
                               updated_at = now()
                        WHERE id = %s""", (f["first_name"], f["last_name"], f.get("gender"), f.get("date_of_birth"), f.get("phone"), f.get("next_of_kin_name"),
                                           f.get("next_of_kin_phone"), e["patient_id"]))
            ex(conn, "UPDATE royan_emergencies SET identified = true WHERE id = %s", (eid,))
        after = _get(conn, eid)
        _event(conn, eid, user, "identified", text=f"{after['patient_name']} ({after['mrn']})")
    settle(int(after["encounter_id"]), user)
    _push("emergency_update", eid)
    realtime_hub.publish("encounter_updates", {"event": "encounter_updated", "encounter_id": after["encounter_id"]})
    invalidate_cache_tags("hospital", "patient_flow", "queue", "encounters")
    audit_event("emergency_identified", {"emergency_id": eid, "patient_id": after["patient_id"], "was": e["patient_id"]}, actor_id=user.get("sub"),
                subject_type="patient", subject_id=str(after["patient_id"]))
    return {"mrn": after["mrn"], "name": after["patient_name"]}


def close(eid: int, user: Dict[str, Any], outcome: str, text: Optional[str]) -> None:
    """Stand the team down. The visit itself goes on, or is discharged, the usual way."""
    if outcome not in OUTCOMES:
        raise EmergencyError(422, "Choose how it ended")
    with tx() as conn:
        e = _get(conn, eid, open_only=True)
        ex(conn, "UPDATE royan_emergencies SET closed_at = now(), closed_by_name = %s, outcome = %s WHERE id = %s", (_name(conn, user), outcome, eid))
        _event(conn, eid, user, "closed", code=outcome, text=text)
    if outcome != "false_alarm":
        settle(int(e["encounter_id"]), user)
    _push("emergency_update", eid)
    audit_event("emergency_closed", {"emergency_id": eid, "outcome": outcome}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(e["encounter_id"]))


def save_type(code: str, label: str, suggest: Dict[str, List[str]], active: bool) -> None:
    clean = {k: [str(x).strip() for x in (suggest.get(k) or []) if str(x).strip()][:20] for k in ("check", "ask", "labs", "scans")}
    clean["ask"] = [a for a in clean["ask"] if a in ASKS]
    with tx() as conn:
        ex(conn, """INSERT INTO royan_emergency_types (code, label, sort, active, suggest) VALUES (%s, %s, 500, %s, %s::jsonb)
                    ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, active = EXCLUDED.active, suggest = EXCLUDED.suggest""",
           (code, label.strip(), active, json.dumps(clean)))
