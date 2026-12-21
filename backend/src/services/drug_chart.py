"""The inpatient drug chart (client, 17 Dec 2026).

The pharmacy issues a ward drug; the nurse says it has arrived, then presses Given at each dose. The chart works out when
the next dose is due from how often the drug is taken and when it was last given. Every dose given also keeps the count the
discharge needs (services/ward_drugs.py), so nobody has to remember at the end what the patient received.

    chart       one stay: each ward drug, its doses, what is left on the ward, when the next is due
    round_      every patient in a bed with a dose due now or soon
    give        a dose given, or not given and why
    undo        a dose pressed by mistake
    receive     what the pharmacy sent is on the ward
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from src.db import audit_event
from src.fin.db import ex, q, q1, tx

COUNTED = {"tablet", "capsule", "suppository", "sachet", "ampoule", "vial", "injection", "patch", "pessary"}
SOON = timedelta(minutes=30)          # a dose may be given this long before its time
LATE = timedelta(minutes=60)          # and counts as late this long after it
UNDO = timedelta(minutes=30)
LAGOS = timezone(timedelta(hours=1))
ROUTES = {"oral", "iv", "im", "sc", "topical", "inhaled", "sublingual", "rectal"}
NOT_GIVEN = {"refused": "Patient refused", "held": "Held", "not_available": "Not available", "omitted": "Missed"}


def _f(v: Any) -> float:
    return float(v or 0)


def how_often(frequency: Optional[str]) -> Tuple[str, Optional[float]]:
    """('regular', hours) | ('once', None) | ('needed', None) | ('unknown', None) from what the doctor wrote."""
    t = re.sub(r"[^a-z0-9/ ]+", "", (frequency or "").lower()).strip()
    if not t:
        return "unknown", None
    if re.search(r"\b(prn|sos)\b|needed|required", t):
        return "needed", None
    if re.search(r"\bstat\b|single|one dose|immediately", t):
        return "once", None
    m = re.search(r"(?:every|each|q)\s*(\d+)\s*(?:h|hr|hrs|hour|hours|hourly)\b", t) or re.search(r"\b(\d+)\s*(?:/24|h|hr|hrly|hourly)\b", t)
    if m and 0 < int(m.group(1)) <= 168:
        return "regular", float(m.group(1))
    if re.search(r"week", t):
        return "regular", 168.0
    if re.search(r"every other day|alternate day", t):
        return "regular", 48.0
    if re.search(r"morning and (at )?(night|evening)", t):
        return "regular", 12.0
    for pat, h in ((r"\b(qds|qid)\b|four times|\b4 times|\b4x", 6), (r"\b(tds|tid)\b|three times|thrice|\b3 times|\b3x", 8),
                   (r"\b(bd|bid)\b|twice|two times|\b2 times|\b2x|12 hourly", 12),
                   (r"\b(od|daily|nocte|mane|dly)\b|once|every day|at night|morning|bedtime|\b1x", 24)):
        if re.search(pat, t):
            return "regular", float(h)
    return "unknown", None


def time_of_day(frequency: Optional[str]) -> Optional[int]:
    """The hour a once-a-day drug belongs to: 21 for a night dose, 8 for a morning one, None when any time will do."""
    if how_often(frequency) != ("regular", 24.0):
        return None
    t = (frequency or "").lower()
    return 21 if re.search(r"night|nocte|bedtime|evening", t) else 8 if re.search(r"morning|\bmane\b", t) else None


def at_its_hour(base: datetime, hour: int) -> datetime:
    """The first `hour` o'clock (Lagos) from `base`; one that passed less than three hours ago is still today's."""
    here = base.astimezone(LAGOS)
    slot = here.replace(hour=hour, minute=0, second=0, microsecond=0)
    if slot < here - timedelta(hours=3):
        slot += timedelta(days=1)
    return max(slot, here)


def per_dose(dosage: Optional[str], unit: Optional[str]) -> Optional[float]:
    """How many tablets, ampoules... one dose uses. None when the drug is not counted (a bottle, a tube)."""
    u = re.sub(r"s$|\(s\)$", "", (unit or "").strip().lower())
    if u not in COUNTED:
        return None
    t = (dosage or "").strip().lower().replace("½", ".5")
    m = re.match(r"^(\d*\.?\d+)\s*(tab|cap|amp|vial|sachet|supp|pess|patch|inj|$|\()", t)
    n = float(m.group(1)) if m else 1.0
    return n if 0 < n <= 20 else 1.0


def course_doses(duration: Optional[str], hours: Optional[float]) -> Optional[int]:
    """How many doses the whole course is: "5 days" every 8 hours is 15. None when the doctor left it open."""
    m = re.search(r"(\d+)\s*(/7|/52|/12|day|week|month)", (duration or "").lower())
    if not m or not hours:
        return None
    days = int(m.group(1)) * {"/7": 1, "day": 1, "/52": 7, "week": 7, "/12": 30, "month": 30}[m.group(2)]
    return max(1, round(days * 24 / hours))


def _load(encounter_ids: List[int]) -> Dict[int, List[Dict[str, Any]]]:
    from src.services.clinical_shared import attach_staff_names
    if not encounter_ids:
        return {}
    with tx() as conn:
        rxs = q(conn, """SELECT id, encounter_id, patient_id, drug_name, dosage, frequency, duration, route, quantity, unit, status, special_instructions,
                                prescribed_at, discontinue_reason, given_confirmed_qty, given_confirmed_at
                         FROM royan_prescriptions WHERE encounter_id = ANY(%s) AND is_open AND external_source IS NULL
                           AND status NOT IN ('cancelled', 'returned') ORDER BY id""", (encounter_ids,))
        ids = [int(r["id"]) for r in rxs] or [0]
        issues = q(conn, """SELECT d.id, d.prescription_id, d.dispensed_at, d.collected_by, d.received_by, d.received_at,
                                   d.quantity_dispensed - COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r WHERE r.dispensing_id = d.id), 0) AS net
                            FROM royan_dispensing d WHERE d.prescription_id = ANY(%s) AND d.quantity_dispensed > 0 ORDER BY d.id""", (ids,))
        doses = q(conn, """SELECT id, 'dose' AS kind, prescription_id, admin_time AS at, status, units_given, dose_given, omission_reason AS reason, notes, administered_by
                           FROM royan_medication_admin WHERE prescription_id = ANY(%s)
                           UNION ALL
                           SELECT id, 'mar', prescription_id, COALESCE(NULLIF(administered_at, '')::timestamptz, created_at),
                                  CASE status WHEN 'administered' THEN 'given' WHEN 'missed' THEN 'omitted' ELSE status END,
                                  NULL, dose, override_reason, notes, administered_by
                           FROM royan_mar_entries WHERE prescription_id = ANY(%s) AND status <> 'scheduled'
                           ORDER BY 4""", (ids, ids))
    attach_staff_names(doses, {"administered_by": "by"})
    now = datetime.now(timezone.utc)
    out: Dict[int, List[Dict[str, Any]]] = {}
    for r in rxs:
        mine = [i for i in issues if int(i["prescription_id"]) == int(r["id"]) and _f(i["net"]) > 0]
        given = [d for d in doses if int(d["prescription_id"]) == int(r["id"])]
        out.setdefault(int(r["encounter_id"]), []).append(_row(r, mine, given, now))
    return out


def _row(r: Dict[str, Any], issues: List[Dict[str, Any]], doses: List[Dict[str, Any]], now: datetime) -> Dict[str, Any]:
    kind, hours = how_often(r["frequency"])
    each = per_dose(r["dosage"], r["unit"])
    course = course_doses(r["duration"], hours)
    issued = sum(_f(i["net"]) for i in issues)
    taken = [d for d in doses if d["status"] == "given"]
    used = min(max(sum(_f(d["units_given"]) for d in taken), _f(r["given_confirmed_qty"])), issued) if each else None
    left = round(issued - used, 2) if each else None
    state, due = "due", None
    if r["status"] == "discontinued":
        state = "stopped"
    elif not issues:
        state = "pharmacy"                                       # nothing has come from the pharmacy yet
    elif not each and course and len(taken) >= course:
        state = "finished"
    elif each and left <= 0:
        state = "more" if _f(r["quantity"]) - issued > 1e-9 else "finished"
    elif kind == "once":
        state = "finished" if taken else "due"
        due = None if taken else issues[0]["dispensed_at"]
    elif kind == "regular":
        # a dose refused or held has had its turn: the next one is due at its own time
        due = doses[-1]["at"] + timedelta(hours=hours) if doses else issues[0]["dispensed_at"]
        hour = time_of_day(r["frequency"])
        if hour is not None:                                     # a night dose is due at night, whenever it was issued
            due = at_its_hour(doses[-1]["at"] + timedelta(hours=12) if doses else due, hour)
        state = "late" if now > due + LATE and doses else "due" if now >= due - SOON else "later"
    else:
        state = "needed"
    return {
        "id": r["id"], "drug_name": r["drug_name"], "dosage": r["dosage"], "frequency": r["frequency"], "route": r["route"], "duration": r["duration"],
        "instructions": r["special_instructions"], "unit": r["unit"], "ordered": _f(r["quantity"]), "issued": issued, "used": used, "left": left,
        "per_dose": each, "course": course, "given_count": len(taken), "every_hours": hours, "state": state, "due_at": due, "stopped_why": r["discontinue_reason"],
        "to_receive": [{"id": i["id"], "quantity": _f(i["net"]), "at": i["dispensed_at"], "collected_by": i["collected_by"]} for i in issues if not i["received_at"]],
        "doses": [{"id": d["id"], "kind": d["kind"], "at": d["at"], "status": d["status"], "units": None if d["units_given"] is None else _f(d["units_given"]),
                   "by": d.get("by") or d["administered_by"], "reason": d["reason"],
                   "can_undo": d["kind"] == "dose" and d["at"] is not None and now - d["at"] < UNDO} for d in doses],
        "patient_id": r["patient_id"], "encounter_id": r["encounter_id"],
    }


def chart(encounter_id: int) -> Dict[str, Any]:
    drugs = _load([encounter_id]).get(encounter_id, [])
    return {"encounter_id": encounter_id, "drugs": drugs, "to_receive": sum(len(d["to_receive"]) for d in drugs),
            "due": sum(1 for d in drugs if d["state"] in ("due", "late"))}


def round_(hours_ahead: float = 2) -> Dict[str, Any]:
    """Who needs a drug now: every patient in a bed, the latest first, with the bed to walk to."""
    with tx() as conn:
        beds = q(conn, """SELECT b.current_encounter_id AS encounter_id, b.id AS bed_id, b.ward_id, b.bed_number, w.name AS ward_name, p.mrn AS patient_mrn,
                                 trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name
                          FROM royan_beds b JOIN royan_patients p ON p.id = b.current_patient_id LEFT JOIN royan_wards w ON w.id = b.ward_id
                          WHERE b.current_encounter_id IS NOT NULL""")
    charts = _load([int(b["encounter_id"]) for b in beds])
    until = datetime.now(timezone.utc) + timedelta(hours=hours_ahead)
    rows: List[Dict[str, Any]] = []
    arrived: List[Dict[str, Any]] = []
    for b in beds:
        drugs = charts.get(int(b["encounter_id"]), [])
        rows += [{**b, "drug": d} for d in drugs if d["state"] in ("due", "late") or (d["state"] == "later" and d["due_at"] and d["due_at"] <= until)]
        n = sum(len(d["to_receive"]) for d in drugs)
        if n:
            arrived.append({**b, "count": n})
    rank = {"late": 0, "due": 1, "later": 2}
    rows.sort(key=lambda x: (rank[x["drug"]["state"]], x["drug"]["due_at"]))
    return {"doses": rows, "arrived": arrived, "now": sum(1 for r in rows if r["drug"]["state"] != "later"), "late": sum(1 for r in rows if r["drug"]["state"] == "late")}


def _one(prescription_id: int) -> Dict[str, Any]:
    with tx() as conn:
        rx = q1(conn, "SELECT encounter_id FROM royan_prescriptions WHERE id = %s", (prescription_id,))
    d = next((x for x in _load([int(rx["encounter_id"])]).get(int(rx["encounter_id"]), []) if int(x["id"]) == prescription_id), None) if rx and rx["encounter_id"] else None
    if not d:
        raise HTTPException(status_code=404, detail="This drug is not on an inpatient's chart")
    return d


def _count(conn, prescription_id: int, given: Optional[float], by: str) -> None:
    """The running count of what the patient has had, which the discharge reads."""
    if given is None:
        return
    ex(conn, "UPDATE royan_prescriptions SET given_confirmed_qty = %s, given_confirmed_by = %s, given_confirmed_at = now() WHERE id = %s", (given, by, prescription_id))


def give(prescription_id: int, p: Dict[str, Any], nurse: str, user: Dict[str, Any]) -> Dict[str, Any]:
    d, status = _one(prescription_id), p.get("status") or "given"
    if status != "given" and status not in NOT_GIVEN:
        raise HTTPException(status_code=422, detail="Say whether it was refused, held, not available or missed")
    if d["state"] == "stopped":
        raise HTTPException(status_code=409, detail=f"{d['drug_name']} was stopped: {d['stopped_why'] or 'ask the doctor'}")
    if not d["issued"]:
        raise HTTPException(status_code=409, detail=f"The pharmacy has not issued {d['drug_name']} yet. Once they do, it can be given and recorded here.")
    at = p.get("at") or datetime.now(timezone.utc)
    if at > datetime.now(timezone.utc) + timedelta(minutes=5):
        raise HTTPException(status_code=422, detail="That time has not come yet. Enter when it was given.")
    units = None
    if status == "given" and d["per_dose"]:
        units = float(p.get("units") or d["per_dose"])
        if units > d["left"] + 1e-9:
            raise HTTPException(status_code=422, detail=f"Only {d['left']:g} {d['unit'] or ''} of {d['drug_name']} left on the ward. The pharmacy issues more first.".replace("  ", " "))
    route = (d["route"] or "").strip().lower()
    with tx() as conn:
        # two presses on one dose count once
        ex(conn, "SELECT pg_advisory_xact_lock(%s, %s)", (345, prescription_id % 2147483647))
        if status == "given" and q1(conn, """SELECT 1 FROM royan_medication_admin WHERE prescription_id = %s AND status = 'given'
                                              AND abs(extract(epoch FROM admin_time - %s)) < 60""", (prescription_id, at)):
            raise HTTPException(status_code=409, detail="This dose has just been recorded")
        row = q1(conn, """INSERT INTO royan_medication_admin (prescription_id, patient_id, encounter_id, drug_name, dose_given, route, status, omission_reason,
                                                              administered_by, admin_time, notes, units_given)
                          VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
                 (prescription_id, d["patient_id"], d["encounter_id"], d["drug_name"], d["dosage"], None if not route else route if route in ROUTES else "other",
                  status, None if status == "given" else (p.get("reason") or "").strip() or NOT_GIVEN[status], user.get("sub") or nurse, at, (p.get("notes") or "").strip() or None, units))
        if status == "given":
            _count(conn, prescription_id, d["issued"] if not d["per_dose"] else round(d["used"] + units, 2), nurse)
            ex(conn, "UPDATE royan_dispensing SET received_at = now(), received_by = %s WHERE prescription_id = %s AND received_at IS NULL", (nurse, prescription_id))
    audit_event("medication_administered", {"drug": d["drug_name"], "status": status, "units": units, "at": at.isoformat(), "nurse": nurse},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(prescription_id))
    return {"ok": True, "dose_id": row["id"], "drug": _one(prescription_id)}


def undo(dose_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """A dose pressed by mistake, within half an hour. The audit log keeps that it was there."""
    with tx() as conn:
        r = q1(conn, "SELECT * FROM royan_medication_admin WHERE id = %s FOR UPDATE", (dose_id,))
        if not r:
            raise HTTPException(status_code=404, detail="That dose is not on the chart any more")
        if datetime.now(timezone.utc) - r["created_at"] > UNDO:
            raise HTTPException(status_code=409, detail="A dose can be taken back within 30 minutes of recording it. After that, write a nursing note.")
        if r["status"] == "given":
            rx = q1(conn, "SELECT given_confirmed_qty FROM royan_prescriptions WHERE id = %s FOR UPDATE", (r["prescription_id"],))
            others = q1(conn, "SELECT count(*) AS n FROM royan_medication_admin WHERE prescription_id = %s AND status = 'given' AND id <> %s", (r["prescription_id"], dose_id))["n"]
            now_given = max(0.0, _f(rx["given_confirmed_qty"]) - _f(r["units_given"])) if r["units_given"] is not None else (_f(rx["given_confirmed_qty"]) if others else 0.0)
            if not others and now_given <= 0:
                ex(conn, "UPDATE royan_prescriptions SET given_confirmed_qty = NULL, given_confirmed_by = NULL, given_confirmed_at = NULL WHERE id = %s", (r["prescription_id"],))
            else:
                ex(conn, "UPDATE royan_prescriptions SET given_confirmed_qty = %s WHERE id = %s", (now_given, r["prescription_id"]))
        ex(conn, "DELETE FROM royan_medication_admin WHERE id = %s", (dose_id,))
    audit_event("medication_dose_undone", {"drug": r["drug_name"], "status": r["status"], "at": r["admin_time"].isoformat() if r["admin_time"] else None, "by": r["administered_by"]},
                actor_id=user.get("sub"), subject_type="prescription", subject_id=str(r["prescription_id"]))
    return {"ok": True, "encounter_id": r["encounter_id"]}


def receive(encounter_id: int, nurse: str, user: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as conn:
        got = q(conn, """UPDATE royan_dispensing d SET received_at = now(), received_by = %s FROM royan_prescriptions r
                         WHERE r.id = d.prescription_id AND r.encounter_id = %s AND r.is_open AND d.received_at IS NULL AND d.quantity_dispensed > 0
                         RETURNING d.drug_name, d.quantity_dispensed""", (nurse, encounter_id))
    audit_event("ward_drugs_received", {"nurse": nurse, "drugs": [{"drug": g["drug_name"], "quantity": _f(g["quantity_dispensed"])} for g in got]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "received": len(got)}
