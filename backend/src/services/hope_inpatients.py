"""Going live: the patients who are on the ward in Hope.

Hope's open ward stays come over with its data. For each one the nurse sees who the patient is, the bed, the last
doctor's and nurse's notes, vitals, the drugs given on the stay, results and what is still pending, with the fields the
visit needs already filled in. She checks it and confirms: the patient goes into the bed here, the inpatient visit opens
with those fields, and the stay's notes and vitals move onto it.

What does NOT happen on confirm, on purpose:
- Hope's drugs, tests and bills stay on their Hope visits. Moving them onto the new visit would bill them a second time.
- No drug order is created. Hope keeps the dose as a code whose meaning is not in its database, and most ward drugs were
  never ordered electronically, so the doctor writes the orders again from the list.
- The room is charged here from the moment of confirming; the nights before that were charged in Hope.

Hope wrote its local time without a zone and it is stored as if it were UTC, so times from Hope are sent out without a
zone: the screen then shows the time Hope showed.
"""
from __future__ import annotations

import datetime as dt
import html
import re
from typing import Any, Dict, List, Optional

from src.fin.db import ex, jsonb, q, q1, tx

# Notes are written in casualty or the clinic before the bed is given, so the stay's record starts a day earlier.
BEFORE = dt.timedelta(hours=24)


class CarryError(ValueError):
    """Something the nurse has to sort out first; the text is shown to her."""


def _text(s: Any) -> str:
    """Hope's note text as plain words (it carries <br />, literal \\r\\n and HTML entities)."""
    s = re.sub(r"<br\s*/?>", "\n", str(s or ""), flags=re.I)
    s = re.sub(r"\\r\\n|\\n|\\r", "\n", s)
    s = html.unescape(re.sub(r"</?[a-zA-Z][^>]*>", "", s)).replace("\r\n", "\n").replace("\r", "\n")
    s = "\n".join(line.rstrip() for line in s.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", s).strip()


def _when(t: Optional[dt.datetime]) -> Optional[str]:
    return t.astimezone(dt.timezone.utc).replace(tzinfo=None, microsecond=0).isoformat() if t else None


def _said(t: Optional[dt.datetime]) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%d %b %Y %H:%M") if t else "time not recorded"


def _n(v: Any) -> str:
    return f"{float(v):g}"


def _stay_start(conn, stay: Dict[str, Any]) -> tuple:
    """When the patient first came in, and the beds before this one: Hope ends a stay and starts another when a patient
    changes bed, at the same moment."""
    start, moves, seen = stay["admitted_at"], [], {stay["id"]}
    while True:
        prev = q1(conn, """SELECT id, ward_name, room_name, bed_label, admitted_at FROM royan_ward_stay_history
                           WHERE patient_id = %s AND id <> ALL(%s) AND admitted_at <= %s
                             AND discharged_at BETWEEN %s::timestamptz - interval '10 minutes' AND %s::timestamptz + interval '10 minutes'
                           ORDER BY admitted_at DESC LIMIT 1""", (stay["patient_id"], list(seen), start, start, start))
        if not prev:
            return start, moves
        seen.add(prev["id"])
        start = prev["admitted_at"]
        moves.insert(0, {"ward": prev["ward_name"], "room": prev["room_name"], "bed": prev["bed_label"], "from": _when(start)})


def _note(n: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not n:
        return None
    parts = [(label, _text(n.get(k))) for k, label in (("subjective", "History"), ("objective", "Examination"),
                                                       ("assessment", "Assessment"), ("plan", "Plan"))]
    parts = [(a, b) for a, b in parts if b]
    return {"id": n["id"], "type": n["note_type"], "at": _when(n["created_at"]), "by": n.get("author_name"),
            "parts": [{"label": a, "text": b} for a, b in parts] or [{"label": "Note", "text": _text(n.get("content"))}]}


def _orders(conn, patient_id: int, since: dt.datetime) -> List[Dict[str, Any]]:
    """Doctors' electronic orders. How often is read from the dose times Hope worked out for the order."""
    rows = q(conn, """SELECT payload FROM royan_hope_reference_archive
                      WHERE source_table = 'new_crop_prescription' AND payload->>'patient_uniqueid' = ANY(
                            (SELECT array_agg(hope_patient_id) FROM royan_hope_patient_alias WHERE patient_id = %s)::text[])
                        AND payload->>'date_of_prescription' >= %s
                        AND coalesce(payload->>'is_deleted', '0') <> '1' AND coalesce(payload->>'archive', 'N') = 'N'
                      ORDER BY payload->>'date_of_prescription' DESC""",
             (patient_id, since.astimezone(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")))
    out = []
    for r in (x["payload"] for x in rows):
        times = re.findall(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d", r.get("timing_to_administer") or "")[:2]
        every = None
        if len(times) == 2:
            gap = dt.datetime.fromisoformat(times[1]) - dt.datetime.fromisoformat(times[0])
            hours = round(gap.total_seconds() / 3600)
            every = "once a day" if hours == 24 else f"every {hours} hours" if 0 < hours < 24 else None
        days = str(r.get("day") or "")
        out.append({"drug": _text(r.get("description") or r.get("drug_name")), "every": every,
                    "days": int(days) if days.isdigit() and int(days) > 0 else None,
                    "form": r.get("dosagetype") or None, "instruction": _text(r.get("instruction")) or None,
                    "stopped": r.get("is_discontinue") == "1",
                    "ordered_at": (r.get("date_of_prescription") or "").replace(" ", "T") or None})
    return out


def _results(conn, patient_id: int, since: dt.datetime) -> tuple:
    rows = q(conn, """SELECT o.id, o.test_name, o.status, o.ordered_at, r.result_data, r.result_summary, r.resulted_at
                      FROM royan_lab_orders o LEFT JOIN royan_lab_results r ON r.lab_order_id = o.id
                      WHERE o.patient_id = %s AND o.ordered_at >= %s AND o.status <> 'cancelled'
                      ORDER BY o.ordered_at DESC, r.id""", (patient_id, since))
    done, pending = [], {}
    for r in rows:
        d = r["result_data"] if isinstance(r["result_data"], dict) else {}
        if d.get("parameter") or r["result_summary"]:
            value = _text(d.get("result")) if d.get("parameter") else _text(r["result_summary"])
            done.append({"name": _text(d.get("parameter")) or None, "value": value, "unit": d.get("uom") or None,
                         "range": d.get("range") or None, "at": _when(r["resulted_at"] or r["ordered_at"])})
        elif r["status"] != "resulted":
            name = r["test_name"] or ""
            pending[r["id"]] = {"name": None if name.lower().startswith("imported") else name, "at": _when(r["ordered_at"])}
    return done, list(pending.values())


def _admission_note(notes: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """The note that admitted the patient: the last one (notes are newest first) whose plan says admit, else the first."""
    for n in notes:
        if re.search(r"\badmit(?!ted|ting)", _text(n.get("plan")) + " " + _text(n.get("content")), re.I):
            return n
    return notes[-1] if notes else None


def _short(s: str, limit: int) -> str:
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[:limit].rsplit(" ", 1)[0] + "…"


def _record(conn, stay: Dict[str, Any]) -> Dict[str, Any]:
    pid = stay["patient_id"]
    start, moves = _stay_start(conn, stay)
    since = start - BEFORE
    p = q1(conn, """SELECT id, mrn, first_name, last_name, date_of_birth, gender, blood_group, hmo_provider
                    FROM royan_patients WHERE id = %s""", (pid,)) or {}
    notes = q(conn, """SELECT id, note_type, content, subjective, objective, assessment, plan, author_name, created_at
                       FROM royan_encounter_notes WHERE patient_id = %s AND external_source = 'hope' AND created_at >= %s
                       ORDER BY created_at DESC, id DESC""", (pid, since))
    doctor = [n for n in notes if n["note_type"] not in ("nursing", "handover")]
    nurse = [n for n in notes if n["note_type"] in ("nursing", "handover")]
    vit = q1(conn, """SELECT bp_systolic, bp_diastolic, pulse, temperature, respiratory_rate, spo2, weight, blood_glucose, recorded_at
                      FROM royan_vitals WHERE patient_id = %s AND recorded_at >= %s ORDER BY recorded_at DESC LIMIT 1""", (pid, since))
    drugs = q(conn, """SELECT drug_name AS drug, sum(quantity_dispensed) AS quantity, count(*) AS times,
                              min(dispensed_at) AS first_at, max(dispensed_at) AS last_at
                       FROM royan_dispensing WHERE patient_id = %s AND dispensed_at >= %s
                       GROUP BY 1 ORDER BY max(dispensed_at) DESC, 1""", (pid, since))
    done, pending = _results(conn, pid, since)
    scans = q(conn, """SELECT test_name, status, ordered_at FROM royan_radiology_orders
                       WHERE patient_id = %s AND coalesce(ordered_at, created_at) >= %s AND reported_at IS NULL
                         AND coalesce(status, '') NOT IN ('cancelled', 'reported', 'completed', 'verified') ORDER BY id""", (pid, since))
    room = q1(conn, """SELECT count(*) AS nights, max(service_date) AS last_at FROM royan_ward_service_charges
                       WHERE patient_id = %s AND service_date >= %s""", (pid, start)) or {}
    bed = q1(conn, """SELECT b.id, b.ward_id, b.status FROM royan_beds b JOIN royan_rooms r ON r.id = b.room_id
                      WHERE b.ward_id = %s AND lower(trim(r.name)) = lower(trim(%s)) AND trim(b.bed_number) = trim(%s) LIMIT 1""",
             (stay["ward_id"], stay["room_name"] or "", stay["bed_label"] or ""))
    admit = _admission_note(doctor) or {}
    dob = p.get("date_of_birth")
    today = dt.date.today()
    diagnosis = _text(admit.get("assessment")) or next((_text(n["assessment"]) for n in doctor if _text(n.get("assessment"))), "")
    return {
        "stay_id": stay["id"], "patient_id": pid,
        "name": " ".join(x.strip() for x in (p.get("first_name"), p.get("last_name")) if x and x.strip()), "mrn": p.get("mrn"),
        "age": (today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))) if dob else None,
        "gender": p.get("gender"), "blood_group": p.get("blood_group"), "hmo": p.get("hmo_provider"),
        "allergies": q(conn, """SELECT allergen, reaction, severity FROM royan_allergies
                                WHERE patient_id = %s AND status = 'active' ORDER BY id""", (pid,)),
        "ward_name": stay["ward_name"], "room_name": stay["room_name"], "bed_label": stay["bed_label"],
        "admitted_at": _when(start), "in_bed_since": _when(stay["admitted_at"]), "moves": moves,
        "bed_id": bed["id"] if bed and bed["status"] == "available" else None,
        "bed_note": None if bed and bed["status"] == "available" else
                    "This bed is not free here: choose the bed the patient is in." if bed else
                    "Hope's bed was not found here: choose the bed the patient is in.",
        "doctor_note": _note(doctor[0] if doctor else None), "doctor_notes": len(doctor),
        "nurse_note": _note(nurse[0] if nurse else None), "nurse_notes": len(nurse),
        "vitals": {**{k: (float(v) if v is not None else None) for k, v in vit.items() if k != "recorded_at"},
                   "at": _when(vit["recorded_at"])} if vit else None,
        "drugs": [{"drug": d["drug"], "quantity": float(d["quantity"]), "times": d["times"], "first_at": _when(d["first_at"]),
                   "last_at": _when(d["last_at"])} for d in drugs],
        "orders": _orders(conn, pid, since),
        "results": done, "results_pending": pending,
        "scans_pending": [{"name": s["test_name"] or None, "at": _when(s["ordered_at"])} for s in scans],
        "room_nights": room.get("nights") or 0, "room_charged_to": _when(room.get("last_at")),
        # What the visit's fields are filled with; the nurse can change them before confirming.
        "fill": {"chief_complaint": _short(_text(admit.get("subjective")) or _text(admit.get("content")), 400),
                 "diagnosis": _short(diagnosis, 400)},
        "_start": start, "_since": since,
    }


def _public(rec: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in rec.items() if not k.startswith("_")}


def waiting() -> Dict[str, Any]:
    """The stays open in Hope that nobody has confirmed yet, and the ones already dealt with."""
    with tx() as conn:
        ex(conn, "SET LOCAL jit = off")      # compiling these small lookups took longer than running them
        stays = q(conn, """SELECT * FROM royan_ward_stay_history
                           WHERE external_source = 'hope' AND discharged_at IS NULL AND NOT is_discharged AND carry_status IS NULL
                           ORDER BY ward_name, room_name, bed_label""")
        done = q(conn, """SELECT s.id AS stay_id, s.patient_id, s.ward_name, s.room_name, s.bed_label, s.carry_status, s.carry_at,
                                 s.carry_by_name, s.carry_note, s.encounter_id, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS name
                          FROM royan_ward_stay_history s JOIN royan_patients p ON p.id = s.patient_id
                          WHERE s.carry_status IS NOT NULL AND s.carry_at > now() - interval '7 days' ORDER BY s.carry_at DESC""")
        return {"waiting": [_public(_record(conn, s)) for s in stays], "done": done}


def _summary(rec: Dict[str, Any], extra: Optional[str]) -> str:
    """The handover note on the new visit: what the next nurse or doctor needs without opening Hope."""
    def day(iso: Optional[str]) -> str:
        return dt.datetime.fromisoformat(iso).strftime("%d %b %H:%M") if iso else "time not recorded"

    out = [f"Admitted in Hope on {_said(rec['_start'])}, {' / '.join(x for x in (rec['ward_name'], rec['room_name'], 'bed ' + str(rec['bed_label'])) if x)}."]
    if rec["moves"]:
        out.append("Before that: " + "; ".join(f"{m['ward']} {m['room']} bed {m['bed']} from {day(m['from'])}" for m in rec["moves"]) + ".")
    out.append("Allergies: " + (", ".join(a["allergen"] + (f" ({a['reaction']})" if a["reaction"] else "") for a in rec["allergies"])
                                or "none recorded in Hope's allergy list. Ask the patient and read the notes."))
    if extra and extra.strip():
        out += ["", "At handover: " + extra.strip()]
    if rec["orders"]:
        out += ["", "Ordered by the doctors in Hope (dose not carried over, see the notes):"]
        out += ["- " + ", ".join(x for x in (o["drug"], o["every"], f"{o['days']} day{'' if o['days'] == 1 else 's'}" if o["days"] else None,
                                             "stopped" if o["stopped"] else None, "ordered " + day(o["ordered_at"])) if x) for o in rec["orders"]]
    if rec["drugs"]:
        out += ["", "Given out by the pharmacy on this stay:"]
        out += [f"- {d['drug']}: {_n(d['quantity'])} in all, last {day(d['last_at'])}" for d in rec["drugs"]]
    waiting_for = [f"{x['name'] or 'lab test (name not recorded)'} (asked {day(x['at'])})" for x in rec["results_pending"]] \
        + [f"{x['name'] or 'scan (name not recorded)'} (asked {day(x['at'])})" for x in rec["scans_pending"]]
    if waiting_for:
        out += ["", "No result yet in Hope:"] + ["- " + x for x in waiting_for]
    out += ["", "The drugs are for information: the doctor prescribes here what should continue."]
    return "\n".join(out)


def _open_stay(conn, stay_id: int) -> Dict[str, Any]:
    s = q1(conn, "SELECT * FROM royan_ward_stay_history WHERE id = %s FOR UPDATE", (stay_id,))
    if not s or s["external_source"] != "hope":
        raise LookupError("This stay was not found")
    if s["carry_status"]:
        raise CarryError("Already confirmed" if s["carry_status"] == "confirmed" else "Already marked as gone home")
    if s["discharged_at"] or s["is_discharged"]:
        raise CarryError("Hope shows this patient as discharged")
    return s


def confirm(stay_id: int, *, bed_id: Optional[int], chief_complaint: Optional[str], diagnosis: Optional[str],
            note: Optional[str], actor: str, actor_name: Optional[str]) -> Dict[str, Any]:
    with tx() as conn:
        # One lock for the whole list: two nurses confirming at once must not put two patients in one bed.
        ex(conn, "SELECT pg_advisory_xact_lock(hashtext('hope_inpatient_carry_over'))")
        stay = _open_stay(conn, stay_id)
        pid = stay["patient_id"]
        rec = _record(conn, stay)
        bed_id = bed_id or rec["bed_id"]
        if not bed_id:
            raise CarryError("Choose the bed the patient is in")
        other = q1(conn, """SELECT b.bed_number, r.name AS room, w.name AS ward FROM royan_beds b LEFT JOIN royan_rooms r ON r.id = b.room_id
                            LEFT JOIN royan_wards w ON w.id = b.ward_id WHERE b.current_patient_id = %s LIMIT 1""", (pid,))
        if other:
            raise CarryError(f"This patient is already in {' / '.join(x for x in (other['ward'], other['room'], 'bed ' + other['bed_number']) if x)} here")
        bed = q1(conn, """SELECT b.*, w.name AS ward_name FROM royan_beds b JOIN royan_wards w ON w.id = b.ward_id
                          WHERE b.id = %s FOR UPDATE OF b""", (bed_id,))
        if not bed:
            raise LookupError("Bed not found")
        if bed["status"] != "available" or bed["current_patient_id"]:
            raise CarryError("That bed is taken: choose another")

        from src.routers.queue_clinical import open_encounter_for_patient
        enc, reused = open_encounter_for_patient(pid, encounter_type="inpatient", department="Inpatient Ward", actor_sub=actor)
        eid = int(enc["id"])
        before = q1(conn, "SELECT encounter_type, chief_complaint, diagnosis_notes, bed_id, ward_id FROM royan_encounters WHERE id = %s", (eid,))
        if before is None:
            raise RuntimeError(f"visit {eid} was opened but cannot be read")
        ex(conn, """UPDATE royan_encounters SET encounter_type = 'inpatient', bed_id = %s, ward_id = %s, results_plan = NULL,
                           chief_complaint = coalesce(nullif(%s, ''), chief_complaint),
                           diagnosis_notes = coalesce(nullif(%s, ''), diagnosis_notes) WHERE id = %s""",
           (bed_id, bed["ward_id"], (chief_complaint or "").strip(), (diagnosis or "").strip(), eid))
        ex(conn, """UPDATE royan_beds SET status = 'occupied', current_patient_id = %s, current_encounter_id = %s, admitted_at = now(),
                           notes = %s WHERE id = %s""", (pid, eid, f"In hospital since {_said(rec['_start'])} (Hope)", bed_id))

        moved: Dict[str, Any] = {}
        for table, col in (("royan_encounter_notes", "created_at"), ("royan_vitals", "recorded_at")):
            rows = q(conn, f"SELECT id, encounter_id FROM {table} WHERE patient_id = %s AND external_source = 'hope' AND {col} >= %s",
                     (pid, rec["_since"]))
            moved[table] = [[r["id"], r["encounter_id"]] for r in rows]
            if rows:
                ex(conn, f"UPDATE {table} SET encounter_id = %s WHERE id = ANY(%s)", (eid, [r["id"] for r in rows]))
        handover = q1(conn, """INSERT INTO royan_encounter_notes (encounter_id, patient_id, note_type, note_title, content, author_id, author_name)
                               VALUES (%s, %s, 'handover', 'Carried over from Hope', %s, %s, %s) RETURNING id""",
                      (eid, pid, _summary(rec, note), actor, actor_name))
        ex(conn, """UPDATE royan_ward_stay_history SET carry_status = 'confirmed', carry_at = now(), carry_by = %s, carry_by_name = %s,
                           carry_note = %s, encounter_id = %s, first_admitted_at = %s, carry_detail = %s WHERE id = %s""",
           (actor, actor_name, (note or "").strip() or None, eid, rec["_start"],
            jsonb({"bed_id": bed_id, "bed_notes": bed["notes"], "reused_visit": reused, "visit_before": before,
                   "handover_note_id": handover["id"], "moved": moved}), stay_id))
        return {"stay_id": stay_id, "patient_id": pid, "name": rec["name"], "encounter_id": eid, "bed_id": bed_id,
                "ward_id": bed["ward_id"], "notes_moved": len(moved["royan_encounter_notes"]), "vitals_moved": len(moved["royan_vitals"])}


def gone_home(stay_id: int, *, reason: str, actor: str, actor_name: Optional[str]) -> Dict[str, Any]:
    """The patient left before anybody confirmed them here: the stay is closed, nothing is opened."""
    with tx() as conn:
        stay = _open_stay(conn, stay_id)
        ex(conn, """UPDATE royan_ward_stay_history SET carry_status = 'left', carry_at = now(), carry_by = %s, carry_by_name = %s,
                           carry_note = %s, discharged_at = now(), is_discharged = true WHERE id = %s""",
           (actor, actor_name, reason.strip(), stay_id))
        return {"stay_id": stay_id, "patient_id": stay["patient_id"]}


def undo(stay_id: int) -> Dict[str, Any]:
    """Back on the list, for a patient confirmed into the wrong bed or marked gone home by mistake. Only while nothing has
    been done on the visit: after that the patient is moved or discharged in the usual way."""
    with tx() as conn:
        ex(conn, "SELECT pg_advisory_xact_lock(hashtext('hope_inpatient_carry_over'))")
        s = q1(conn, "SELECT * FROM royan_ward_stay_history WHERE id = %s FOR UPDATE", (stay_id,))
        if not s or not s["carry_status"]:
            raise LookupError("Nothing to undo for this stay")
        eid, d = s["encounter_id"], s["carry_detail"] or {}
        if s["carry_status"] == "confirmed":
            if s["discharged_at"] or s["is_discharged"]:
                raise CarryError("The patient has since been discharged")
            done = q1(conn, """SELECT (SELECT count(*) FROM royan_encounter_notes WHERE encounter_id = %(e)s AND external_source IS NULL AND id <> %(h)s)
                                    + (SELECT count(*) FROM royan_vitals WHERE encounter_id = %(e)s AND external_source IS NULL)
                                    + (SELECT count(*) FROM royan_prescriptions WHERE encounter_id = %(e)s)
                                    + (SELECT count(*) FROM royan_lab_orders WHERE encounter_id = %(e)s)
                                    + (SELECT count(*) FROM royan_radiology_orders WHERE encounter_id = %(e)s)
                                    + (SELECT count(*) FROM royan_billing WHERE encounter_id = %(e)s)
                                    + (SELECT count(*) FROM royan_inpatient_bill_lines WHERE encounter_id = %(e)s) AS n""",
                      {"e": eid, "h": d.get("handover_note_id") or 0})
            if done["n"]:
                raise CarryError("Something has already been recorded on this visit, so it cannot be undone")
            for table in ("royan_encounter_notes", "royan_vitals"):
                for rid, old in (d.get("moved") or {}).get(table) or []:
                    ex(conn, f"UPDATE {table} SET encounter_id = %s WHERE id = %s", (old, rid))
            ex(conn, "DELETE FROM royan_encounter_notes WHERE id = %s AND encounter_id = %s", (d.get("handover_note_id"), eid))
            ex(conn, """UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL, admitted_at = NULL,
                               notes = %s WHERE id = %s AND current_encounter_id = %s""", (d.get("bed_notes"), d.get("bed_id"), eid))
            b = d.get("visit_before") or {}
            ex(conn, """UPDATE royan_encounters SET encounter_type = %s, chief_complaint = %s, diagnosis_notes = %s, bed_id = %s, ward_id = %s
                        WHERE id = %s""", (b.get("encounter_type") or "inpatient", b.get("chief_complaint"), b.get("diagnosis_notes"),
                                           b.get("bed_id"), b.get("ward_id"), eid))
            if not d.get("reused_visit"):
                ex(conn, """UPDATE royan_encounters SET status = 'discharged', discharge_at = now(), discharge_by = 'system',
                                   discharge_summary = 'Opened by mistake while carrying over the ward from Hope' WHERE id = %s""", (eid,))
        ex(conn, """UPDATE royan_ward_stay_history SET carry_status = NULL, carry_at = NULL, carry_by = NULL, carry_by_name = NULL,
                           carry_note = NULL, carry_detail = NULL, first_admitted_at = NULL, encounter_id = NULL,
                           discharged_at = CASE WHEN carry_status = 'left' THEN NULL ELSE discharged_at END,
                           is_discharged = CASE WHEN carry_status = 'left' THEN false ELSE is_discharged END WHERE id = %s""", (stay_id,))
        return {"stay_id": stay_id, "patient_id": s["patient_id"]}


def first_admitted(encounter_ids: List[int]) -> Dict[int, str]:
    """When a carried-over patient really came in (the bed's own time is when they were confirmed here)."""
    if not encounter_ids:
        return {}
    with tx() as conn:
        return {int(r["encounter_id"]): _when(r["first_admitted_at"]) for r in
                q(conn, """SELECT encounter_id, first_admitted_at FROM royan_ward_stay_history
                           WHERE encounter_id = ANY(%s) AND first_admitted_at IS NOT NULL""", (list(encounter_ids),))}


def close_stay(encounter_id: int) -> None:
    """The bed was freed: the stay carried over from Hope ends too, or it would read as still admitted."""
    with tx() as conn:
        ex(conn, """UPDATE royan_ward_stay_history SET discharged_at = now(), is_discharged = true
                    WHERE encounter_id = %s AND carry_status = 'confirmed' AND discharged_at IS NULL""", (encounter_id,))
