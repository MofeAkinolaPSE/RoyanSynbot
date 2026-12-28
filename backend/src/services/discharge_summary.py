"""Discharge summary drafted from the visit (item 4.4, meeting recording 156).

"If you want it to be automated, everything that's happened in that encounter is summarized in the discharge summary...
 So it should come in both ways." The doctor presses "Draft from this visit" and gets the summary written out from what
the visit already holds: complaint, diagnoses, history and findings from the notes, last vitals, every investigation and
its result, procedures, ward stay and medicines. They edit it, or ignore it and write their own; what they save is what
goes on the encounter (royan_encounters.discharge_summary), as before.

Condition at discharge and follow-up are written in too (client, 17 Dec 2026): the condition from the last vital signs and
where the patient is going, the follow-up from the appointment booked, the plan or the surgeon's note. Results that are not back yet are listed, since the client
expects discharge to come after everything requested has returned.
"""
from __future__ import annotations

import datetime as dt
import html
import re
from typing import Any, Dict, List, Optional

from src.fin.db import q, q1, tx
from src.services.rich_text import is_rich, to_plain

LAGOS = dt.timezone(dt.timedelta(hours=1))
TO_FILL = "[to complete]"
PLACEHOLDER = re.compile(r"\[(?:to complete|condition at discharge|follow-up)[^\]]*\]", re.I)


def _clean(s: Any) -> str:
    """Hope's free text: <br />, literal \\r\\n escapes and HTML entities -> plain lines."""
    t = html.unescape(str(s or ""))
    t = re.sub(r"<br\s*/?>", "\n", t, flags=re.I)
    t = re.sub(r"<[^>]+>", "", t)
    for sep in ("\\r\\n", "\\n", "\\r", "\r\n", "\r"):
        t = t.replace(sep, "\n")
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in t.split("\n")]
    return "\n".join(ln for ln in lines if ln).strip()


def _one_line(s: Any) -> str:
    return "; ".join(_clean(s).split("\n"))


def _day(v: Any, with_time: bool = False) -> str:
    if not v:
        return ""
    if isinstance(v, dt.datetime):
        v = v.astimezone(LAGOS) if v.tzinfo else v
        return v.strftime("%d %b %Y %H:%M" if with_time else "%d %b %Y")
    if isinstance(v, dt.date):
        return v.strftime("%d %b %Y")
    return str(v)


def _age(born: Optional[dt.date]) -> Optional[int]:
    if not born:
        return None
    t = dt.date.today()
    return t.year - born.year - ((t.month, t.day) < (born.month, born.day))


def _staff_name(conn, *ids: Any) -> Optional[str]:
    want = [str(i) for i in ids if i]
    if not want:
        return None
    r = q1(conn, """SELECT full_name FROM royan_staff WHERE id::text = ANY(%s) OR user_id::text = ANY(%s)
                    ORDER BY (id::text = ANY(%s)) DESC LIMIT 1""", (want, want, want))
    return (r or {}).get("full_name")


def _lab_lines(conn, encounter_id: int) -> tuple:
    """(done, pending): one line per test - abnormal values spelled out, otherwise 'within normal limits'."""
    from src.services.result_reports import _rows
    orders = q(conn, """SELECT id, test_name, status, ordered_at FROM royan_lab_orders
                        WHERE encounter_id = %s AND coalesce(status, '') NOT IN ('cancelled', 'void', 'rejected')
                        ORDER BY ordered_at NULLS LAST, id""", (encounter_id,))
    if not orders:
        return [], []
    results = q(conn, "SELECT * FROM royan_lab_results WHERE lab_order_id = ANY(%s) ORDER BY lab_order_id, id",
                ([o["id"] for o in orders],))
    by: Dict[int, List[Dict[str, Any]]] = {}
    for r in results:
        by.setdefault(r["lab_order_id"], []).append(r)
    done, pending = [], []
    for o in orders:
        rs = by.get(o["id"]) or []
        native = [r for r in rs if not r.get("external_source")]
        use = [native[-1]] if native else rs
        name = (o["test_name"] or "Test").strip()
        if not use:
            pending.append(name)
            continue
        rows, notes = _rows(use, name)
        flagged = [r for r in rows if r.get("flag")]
        if flagged:
            word = {"H": "high", "L": "low", "C": "CRITICAL", "*": "abnormal"}
            vals = ", ".join(f"{r['name']} {r['value']}{(' ' + r['unit']) if r.get('unit') else ''} ({word.get(r['flag'], 'abnormal')})"
                             for r in flagged)
            text = vals + (f"; other values within normal limits" if len(rows) > len(flagged) else "")
        elif len(rows) == 1 and not rows[0].get("range"):
            r = rows[0]
            text = f"{r['value']}{(' ' + r['unit']) if r.get('unit') else ''}"
        elif rows:
            text = "within normal limits"
        else:
            text = _one_line(" ".join(notes))[:240] or "result recorded"
        unverified = "" if any(r.get("verified_at") for r in use) else " (not yet verified)"
        done.append(f"{name}: {text}{unverified}")
    return done, pending


def _scan_lines(conn, encounter_id: int) -> tuple:
    rows = q(conn, """SELECT test_name, status, impression, findings, report FROM royan_radiology_orders
                      WHERE encounter_id = %s AND coalesce(status, '') NOT IN ('cancelled', 'void') ORDER BY id""", (encounter_id,))
    done, pending = [], []
    for r in rows:
        name = (r["test_name"] or "Scan").strip()
        said = to_plain(r.get("impression") or r.get("findings") or r.get("report"))   # formatted reports: the words
        if said:
            done.append(f"{name}: {_one_line(said)[:300]}")
        else:
            pending.append(name)
    return done, pending


_RANGES = (("temperature", "temperature", 36.0, 37.5, "°C"), ("pulse", "pulse", 50, 100, " bpm"), ("respiratory_rate", "breathing rate", 10, 22, "/min"),
           ("bp_systolic", "systolic BP", 90, 140, " mmHg"), ("bp_diastolic", "diastolic BP", 55, 90, " mmHg"), ("spo2", "SpO2", 94, 100, "%"))


def _condition(vit: Optional[Dict[str, Any]], age: Optional[int], disposition: Optional[str]) -> str:
    """The patient's condition as the record shows it. Only what was measured is said; a value out of range is named."""
    if disposition == "deceased":
        return "Deceased"
    going = {"refer": "Referred to another hospital", "admit": "Admitted to the ward"}.get(disposition or "", "Discharged home")
    measured, out = 0, []
    for key, label, low, high, unit in _RANGES:
        try:
            v = float((vit or {}).get(key))
        except (TypeError, ValueError):
            continue
        if age is not None and age < 13 and key not in ("temperature", "spo2"):
            continue                # a child's pulse, breathing and BP have their own ranges by age
        measured += 1
        if v < low or v > high:
            out.append(f"{label} {v:g}{unit} ({'low' if v < low else 'high'})")
    if not measured:
        return f"{going}; no vital signs were recorded on this visit"
    when = _day(vit.get("recorded_at"), True)
    if out:
        return f"{going}. At the last check ({when}): {', '.join(out)}"
    return f"{going}, stable: vital signs within normal limits at the last check ({when})"


_REVIEW = re.compile(r"follow.?up|review|come back|return|see (?:again|in)|clinic in|\b\d+\s*/\s*(?:7|52|12)\b|appointment", re.I)


def _follow_up(booked: List[Dict[str, Any]], surgeon_said: Optional[str], plan: str) -> str:
    parts = [f"{_day(b['slot_date'])} at {str(b['slot_time'])[:5]}" + (f" with {b['doctor_name']}" if b.get("doctor_name") else "")
             + (f" ({b['reason']})" if b.get("reason") else "") for b in booked]
    if parts:
        return "Appointment booked: " + "; ".join(parts)
    if surgeon_said:
        return surgeon_said
    said = [ln.strip(" -") for ln in re.split(r"\n|(?<=[.;])\s", plan or "") if _REVIEW.search(ln)]
    if said:
        return " ".join(said)[:300]
    return "No appointment booked; come back if symptoms return or get worse"


def draft(encounter_id: int, disposition: Optional[str] = None) -> Dict[str, Any]:
    with tx() as conn:
        e = q1(conn, "SELECT * FROM royan_encounters WHERE id = %s", (encounter_id,))
        if not e:
            raise LookupError("Visit not found")
        p = q1(conn, "SELECT * FROM royan_patients WHERE id = %s", (e["patient_id"],)) or {}
        doctor = _staff_name(conn, e.get("doctor_id")) or (e.get("consulting_doctor") or "").strip() or None
        notes = q(conn, """SELECT note_type, subjective, objective, assessment, plan, content, author_name, created_at
                           FROM royan_encounter_notes WHERE encounter_id = %s ORDER BY created_at, id""", (encounter_id,))
        vit = q1(conn, """SELECT * FROM royan_vitals WHERE encounter_id = %s ORDER BY recorded_at DESC NULLS LAST, id DESC LIMIT 1""",
                 (encounter_id,))
        try:
            from src.routers.billing_hospital import visit_diagnoses
            dx = visit_diagnoses(conn, encounter_id)
        except Exception:
            dx = []
        labs, labs_pending = _lab_lines(conn, encounter_id)
        scans, scans_pending = _scan_lines(conn, encounter_id)
        theatre = q(conn, """SELECT procedure_name, status, actual_start_time, scheduled_date, surgeon_id, post_op_notes
                             FROM royan_theatre_cases WHERE encounter_id = %s AND coalesce(status, '') NOT IN ('cancelled')
                             ORDER BY id""", (encounter_id,))
        rx = q(conn, """SELECT drug_name, dosage, frequency, duration, route, status FROM royan_prescriptions
                        WHERE encounter_id = %s AND coalesce(status, '') NOT IN ('cancelled', 'void', 'rejected')
                        ORDER BY prescribed_at NULLS LAST, id""", (encounter_id,))
        bed = None
        if e.get("bed_id") or e.get("ward_id"):
            bed = q1(conn, """SELECT w.name AS ward, b.bed_number, b.admitted_at, r.name AS room
                              FROM royan_wards w LEFT JOIN royan_beds b ON b.id = %s LEFT JOIN royan_rooms r ON r.id = b.room_id
                              WHERE w.id = coalesce(%s, b.ward_id) LIMIT 1""", (e.get("bed_id"), e.get("ward_id")))
        if not bed:
            bed = q1(conn, """SELECT w.name AS ward, b.bed_number, b.admitted_at, r.name AS room
                              FROM royan_beds b JOIN royan_wards w ON w.id = b.ward_id LEFT JOIN royan_rooms r ON r.id = b.room_id
                              WHERE b.current_encounter_id = %s LIMIT 1""", (encounter_id,))
        # carried over from Hope at go-live: admitted when they came in, not when they were confirmed here
        came_in = q1(conn, "SELECT first_admitted_at FROM royan_ward_stay_history WHERE encounter_id = %s AND first_admitted_at IS NOT NULL LIMIT 1",
                     (encounter_id,))
        booked = q(conn, """SELECT s.slot_date, s.slot_time, s.doctor_name, a.reason FROM royan_appointments a
                              JOIN royan_appointment_slots s ON s.id = a.slot_id
                              WHERE a.patient_id = %s AND a.status IN ('booked', 'confirmed') AND a.encounter_id IS DISTINCT FROM %s
                                AND (s.slot_date + s.slot_time) > (now() AT TIME ZONE 'Africa/Lagos')
                              ORDER BY s.slot_date, s.slot_time LIMIT 3""", (e["patient_id"], encounter_id))
        surgeons = {str(t["surgeon_id"]): _staff_name(conn, t["surgeon_id"]) for t in theatre if t.get("surgeon_id")}

    # ---- what the notes say: the first history, the latest assessment and plan -------------------------------
    doc_notes = [n for n in notes if (n.get("note_type") or "") != "nursing"]

    def first(field: str) -> str:
        for n in doc_notes:
            if _clean(n.get(field)):
                return _clean(n[field])
        return ""

    def last(field: str) -> str:
        for n in reversed(doc_notes):
            if _clean(n.get(field)):
                return _clean(n[field])
        return ""

    history = first("subjective")
    findings = first("objective")
    assessment = last("assessment")
    plan = last("plan")
    if not (history or assessment or plan):          # notes kept as free text only
        free = [_clean(n.get("content")) for n in doc_notes if _clean(n.get("content"))]
        history = free[0] if free else ""
        if len(free) > 1:
            plan = free[-1]

    # ---- the summary ----------------------------------------------------------------------------------------
    name = " ".join(x for x in (p.get("first_name"), p.get("middle_name"), p.get("last_name")) if x).title() or "Patient"
    age = _age(p.get("date_of_birth"))
    who = ", ".join(x for x in (f"{age} years" if age is not None else "", (p.get("gender") or "").title()) if x)
    arrived = e.get("created_at")
    admitted = (came_in or {}).get("first_admitted_at") or (bed.get("admitted_at") if bed else None)
    kind = "Inpatient" if bed else ("Specialist clinic - " + e["clinic_specialty"] if e.get("clinic_specialty") else "Outpatient")

    out: List[str] = [f"Patient: {name}" + (f" ({p['mrn']})" if p.get("mrn") else "") + (f", {who}" if who else "")]
    out.append(f"Visit: {kind}, seen {_day(arrived)}" + (f"; admitted {_day(admitted)}" if admitted else "")
               + f"; discharged {_day(dt.datetime.now(dt.timezone.utc))}")
    if bed:
        out.append("Ward: " + " / ".join(x for x in (bed.get("ward"), bed.get("room"), f"bed {bed['bed_number']}" if bed.get("bed_number") else None) if x))
    if doctor:
        out.append(f"Doctor: {doctor}")
    allergies = p.get("allergies")
    allergies = ", ".join(_one_line(a) for a in allergies if a) if isinstance(allergies, (list, tuple)) else _one_line(allergies)
    if allergies:
        out.append(f"Allergies: {allergies}")
    out.append("")

    def section(title: str, body: Any) -> None:
        if isinstance(body, list):
            body = "\n".join(f"- {b}" for b in body if b)
        if body:
            out.extend([f"{title}:", str(body), ""])

    section("Presenting complaint", _clean(e.get("chief_complaint")) or history.split("\n")[0] if (e.get("chief_complaint") or history) else "")
    if dx:
        section("Diagnosis", [f"{d.get('description') or d.get('icd_code')}" + (f" ({d['icd_code']})" if d.get("icd_code") and d.get("description") and d["description"] != d["icd_code"] else "")
                              + (" - primary" if d.get("diagnosis_type") == "primary" and len(dx) > 1 else "") for d in dx])
    elif assessment or e.get("diagnosis_notes"):
        section("Diagnosis", assessment or _clean(e.get("diagnosis_notes")))
    if history and _clean(e.get("chief_complaint")):
        section("History", history)
    section("Examination findings", findings)
    if vit:
        parts = []
        if vit.get("bp_systolic") and vit.get("bp_diastolic"):
            parts.append(f"BP {vit['bp_systolic']}/{vit['bp_diastolic']} mmHg")
        for k, label, unit in (("pulse", "pulse", "bpm"), ("temperature", "temp", "°C"), ("respiratory_rate", "RR", "/min"),
                               ("spo2", "SpO2", "%"), ("weight", "weight", "kg")):
            if vit.get(k) is not None:
                v = vit[k]
                v = f"{float(v):g}" if isinstance(v, (int, float)) or hasattr(v, "as_tuple") else v
                parts.append(f"{label} {v}{'' if unit in ('%', '°C', '/min') else ' '}{unit}")
        if parts:
            section(f"Last vital signs ({_day(vit.get('recorded_at'), True)})", ", ".join(parts))
    section("Investigations", labs + scans)
    if theatre:
        section("Procedures", [f"{t['procedure_name']} - {_day(t.get('actual_start_time') or t.get('scheduled_date'))}"
                               + (f", {surgeons[str(t['surgeon_id'])]}" if t.get("surgeon_id") and surgeons.get(str(t["surgeon_id"])) else "")
                               + ("" if (t.get("status") or "") in ("completed", "recovery", "in_recovery") else f" ({t.get('status')})")
                               for t in theatre])
    section("Treatment and course", assessment if dx and assessment else "")
    if rx:
        section("Medicines given / prescribed", [
            " ".join(x for x in (r["drug_name"], r.get("dosage"), r.get("route"), r.get("frequency"),
                                 f"for {r['duration']}" if r.get("duration") else None) if x) for r in rx])
    section("Plan", plan)
    follow = None
    for t in theatre:
        po = t.get("post_op_notes") or {}
        if isinstance(po, dict) and (po.get("follow_up_date") or po.get("follow_up")):
            when = po.get("follow_up_date") or ""
            try:
                when = _day(dt.date.fromisoformat(str(when)[:10])) if when else ""
            except ValueError:
                pass
            follow = f"{po.get('follow_up') or ''} {when}".strip()
    out += [f"Condition at discharge: {_condition(vit, age, disposition)}", f"Follow-up: {'None' if disposition == 'deceased' else _follow_up(booked, follow, plan)}"]

    pending = labs_pending + scans_pending
    if pending:
        out += ["", "Results still awaited at discharge: " + ", ".join(pending)]
    return {"encounter_id": encounter_id, "text": "\n".join(out).strip(), "pending": pending,
            "existing": e.get("discharge_summary"), "to_fill": TO_FILL}


def unfinished(text: Optional[str]) -> bool:
    """True while the drafted [to complete] gaps are still in the text."""
    return bool(PLACEHOLDER.search(text or ""))


def pdf(encounter_id: int) -> tuple:
    """The saved summary on the Royan letterhead, for the patient to take home or for the referral letter."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.platypus import SimpleDocTemplate, Spacer
    from src.services import result_pdf as rp
    import io
    with tx() as conn:
        e = q1(conn, """SELECT e.discharge_summary, e.discharge_at, e.discharge_by, p.mrn, p.first_name, p.last_name
                        FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id WHERE e.id = %s""", (encounter_id,))
        if not e:
            raise LookupError("Visit not found")
        by = _staff_name(conn, e.get("discharge_by"))
    text = (e.get("discharge_summary") or "").strip()
    if not text:
        raise ValueError("This visit has no discharge summary yet")
    brand = rp.brand_of(None)         # the main company's letterhead (Settings › Hospital identity)
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=12 * mm, bottomMargin=15 * mm,
                            title=f"Discharge summary - {e.get('first_name') or ''} {e.get('last_name') or ''}", author=brand["name"])
    story = rp._letterhead(brand) + [rp._para("DISCHARGE SUMMARY", "head"), Spacer(1, 2 * mm)]
    heading = re.compile(r"^[A-Z][A-Za-z /()0-9:-]{2,60}:$")
    for line in text.split("\n"):
        if not line.strip():
            story.append(Spacer(1, 2 * mm))
        elif is_rich(line):              # written with formatting (bold, lists, alignment): printed as written
            story += rp._rich_paras(line)
        elif heading.match(line.strip()):
            story.append(rp._para(line.strip()[:-1], "label"))
        else:
            story.append(rp._para(line))
    story += [Spacer(1, 12 * mm), rp._para(f"{(by or '').upper()}\nDischarged {_day(e.get('discharge_at'), True)}".strip(), "small")]
    doc.build(story)
    name = f"Discharge-summary-{(e.get('mrn') or encounter_id)}.pdf".replace("/", "-")
    return buf.getvalue(), name
