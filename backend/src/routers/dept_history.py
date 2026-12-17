"""Every department's history, and what happened around each entry (client, 17 Dec 2026).

    /clinical/history/{dept}                       pharmacy, lab, radiology, theatre, immunisation, clinics: newest first
    /clinical/history/patient/{patient_id}/orders  what Hope's doctors ordered for a patient (drug, days, doctor)

Ten years came over from Hope beside what is done in Roy. Each row carries its patient and visit, so the screen opens the
visit story (EncounterStoryPanel) to show what was found, ordered, given and paid around it.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from src.fin.db import ex, q, q1, tx
from src.middleware import verify_jwt
from src.services.clinical_shared import attach_staff_names

router = APIRouter(prefix="/clinical/history", tags=["Department history"])

# One query per department. {w} takes the filters on x.at / x.patient_id / the item's name.
# at: when; item: what it was; detail: one line under it; who: staff id, uuid or name; status
_PHARMACY = """
    SELECT p.id::text AS id, p.prescribed_at AS at, p.patient_id, p.encounter_id, p.drug_name AS item,
           CASE WHEN p.external_source IS NULL THEN concat_ws(' · ', nullif(p.dosage, ''), nullif(p.frequency, ''), nullif(p.duration, ''),
                'x' || trim(to_char(p.quantity, 'FM999999990.##'))) END AS detail,
           coalesce(p.paper_prescriber, nullif(p.prescribed_by, 'hope_ingest')) AS who, p.status, p.external_source
    FROM royan_prescriptions p
    WHERE p.drug_name <> 'Imported prescription' {w} ORDER BY p.prescribed_at DESC, p.id DESC"""
_LAB = """
    SELECT o.id::text AS id, o.ordered_at AS at, o.patient_id, o.encounter_id, o.test_name AS item, NULL::text AS detail,
           o.ordered_by AS who, o.status, o.external_source
    FROM royan_lab_orders o WHERE o.status <> 'cancelled' {w} ORDER BY o.ordered_at DESC, o.id DESC"""
_RAD = """
    SELECT o.id::text AS id, o.ordered_at AS at, o.patient_id, o.encounter_id,
           coalesce(nullif(o.test_name, ''), concat_ws(' ', upper(o.modality), o.body_part)) AS item,
           left(regexp_replace(coalesce(o.impression, ''), '<[^>]+>', ' ', 'g'), 240) AS detail,
           coalesce(o.ordering_doctor, o.ordered_by) AS who, o.status, o.external_source
    FROM royan_radiology_orders o WHERE coalesce(o.status, '') <> 'cancelled' {w} ORDER BY o.ordered_at DESC, o.id DESC"""
_CHARGE = """
    SELECT 'h' || c.id AS id, c.charge_date::timestamptz AS at, c.patient_id, NULL::bigint AS encounter_id, c.service AS item,
           NULL::text AS detail, NULL::text AS who, 'done' AS status, 'hope' AS external_source
    FROM fin_hope_charges c WHERE c.patient_id IS NOT NULL AND c.category IN ({cats})"""
_THEATRE = """
    SELECT * FROM (
      SELECT 't' || t.id AS id, coalesce(t.actual_start_time, t.scheduled_date::timestamptz, t.created_at) AS at, t.patient_id, t.encounter_id,
             t.procedure_name AS item, concat_ws(' · ', t.theatre_name, t.urgency) AS detail, t.surgeon_id AS who, t.status, NULL::text AS external_source
      FROM royan_theatre_cases t
      UNION ALL """ + _CHARGE.format(cats="'Surgery', 'OPERATION THEATER CHARGE', 'ANAESTHESIA'") + """
    ) x WHERE true {w} ORDER BY at DESC, id DESC"""
_IMM = """
    SELECT i.id::text AS id, i.date_given::timestamptz AS at, i.patient_id, i.encounter_id, i.vaccine_name AS item,
           concat_ws(' · ', 'dose ' || i.dose_number, 'batch ' || nullif(i.batch_number, '')) AS detail,
           i.administered_by::text AS who, 'given' AS status, i.external_source
    FROM royan_immunisation i WHERE i.date_given IS NOT NULL {w} ORDER BY i.date_given DESC, i.id DESC"""
# the clinics Hope billed by name ("GYNAECOLOGIST FOLLOW UP CONSULTATION"), by the clinic's name here
_HOPE_CLINICS = [("ob-gyn", "GYNA|ANTENATAL|FAMILY PLAN"), ("gyn|obst", "GYNA"), ("antenat", "ANTENATAL"), ("family plan", "FAMILY PLAN"),
                 ("paediatric surg", "^$"), ("paed|pedia", "PAED"), ("ent|ear", "^ENT "), ("urol", "UROLOG"),
                 ("ortho", "ORTHOP"), ("neurosurg", "NEUROSURG"), ("neuro", "NEUROLOG"), ("psych", "PSYCHIAT"), ("onco", "ONCOLOG"),
                 ("cardiothor", "CARDIOTHOR"), ("cardio", "CARDIOLOG"), ("physio", "PHYSIOTH"), ("haem|hemat", "H(A|E)+MATOLOG"),
                 ("endocr", "ENDOCRIN"), ("neph", "NEPHROL"), ("plastic", "PLASTIC"), ("gastro", "GASTRO"), ("surg", "^SURGEON"),
                 ("physician|internal", "^PHYSICIAN")]


def _hope_clinic(specialty: str) -> str:
    """The pattern of Hope's consultation names for this clinic; one that matches nothing when Hope had no such clinic."""
    return next((h for ours, h in _HOPE_CLINICS if re.search(rf"\b({ours})", specialty, re.I)), "^$")


_CLINICS = """
    SELECT * FROM (
      SELECT e.id::text AS id, e.created_at AS at, e.patient_id, e.id AS encounter_id,
             initcap(replace(coalesce(e.clinic_specialty, e.visit_purpose, e.department), '_', ' ')) AS item,
             left(coalesce(e.chief_complaint, e.diagnosis_notes, ''), 200) AS detail, e.consulting_doctor AS who, e.status, e.external_source
      FROM royan_encounters e WHERE e.external_source IS NULL AND (e.clinic_specialty IS NOT NULL OR e.visit_purpose = 'antenatal') {own}
      UNION ALL
      SELECT 'h' || c.id, c.charge_date::timestamptz, c.patient_id, NULL::bigint, initcap(c.service), NULL, NULL, 'done', 'hope'
      FROM fin_hope_charges c WHERE c.patient_id IS NOT NULL AND c.category = 'CONSULTATION' AND c.service NOT LIKE 'GENERAL%%' {hope}
    ) x WHERE true {w} ORDER BY at DESC, id DESC"""

# dept -> sql, date column, patient column, item column
_DEPTS: Dict[str, tuple] = {
    "pharmacy": (_PHARMACY, "p.prescribed_at", "p.patient_id", "p.drug_name"),
    "lab": (_LAB, "o.ordered_at", "o.patient_id", "o.test_name"),
    "radiology": (_RAD, "o.ordered_at", "o.patient_id", "o.test_name"),
    "theatre": (_THEATRE, "x.at", "x.patient_id", "x.item"),
    "immunisation": (_IMM, "i.date_given", "i.patient_id", "i.vaccine_name"),
    "clinics": (_CLINICS, "x.at", "x.patient_id", "x.item"),
}


def _patients_like(conn, text: str) -> List[int]:
    words = [w for w in text.split() if w]
    cond = " AND ".join("(first_name ILIKE %s OR last_name ILIKE %s OR middle_name ILIKE %s OR mrn ILIKE %s OR replace(card_number, ' ', '') ILIKE %s)" for _ in words)
    vals = [f"%{w}%" for w in words for _ in range(5)]
    return [r["id"] for r in q(conn, f"SELECT id FROM royan_patients WHERE {cond} LIMIT 400", tuple(vals))]


@router.get("/{dept}")
def department_history(
    dept: str,
    search: Optional[str] = Query(None, max_length=80, description="patient name, MRN, card number, or the drug / test / procedure"),
    patient_id: Optional[int] = None,
    specialty: Optional[str] = Query(None, max_length=60),
    date_from: Optional[dt.date] = None,
    date_to: Optional[dt.date] = None,
    limit: int = Query(50, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    user=Depends(verify_jwt),
):
    if dept not in _DEPTS:
        raise HTTPException(status_code=404, detail="No history is kept for this department")
    sql, at, pid, item = _DEPTS[dept]
    where, vals = "", {}                           # type: ignore[var-annotated]
    if dept == "clinics":
        own = hope = ""
        if specialty:
            names = ["Antenatal", "Gynaecology", "Family Planning"] if specialty == "OB-GYN" else [specialty]      # the OB-GYN page holds all three
            own = "AND (e.clinic_specialty = ANY(%(spec)s)" + (" OR e.visit_purpose = 'antenatal')" if "Antenatal" in names else ")")
            hope = "AND c.service ~ %(hope)s"
            vals.update(spec=names, hope=_hope_clinic(specialty))
        sql = sql.replace("{own}", own).replace("{hope}", hope)
    if date_from:
        where += f" AND {at} >= %(f)s"; vals["f"] = date_from
    if date_to:
        where += f" AND {at} < %(t)s"; vals["t"] = date_to + dt.timedelta(days=1)
    if patient_id:
        where += f" AND {pid} = %(p)s"; vals["p"] = patient_id
    with tx() as conn:
        ex(conn, "SET LOCAL statement_timeout = '20s'")
        text = (search or "").strip()
        if text:
            vals["ids"] = _patients_like(conn, text)
            vals["like"] = f"%{text}%"
            where += f" AND ({pid} = ANY(%(ids)s) OR {item} ILIKE %(like)s)" if vals["ids"] else f" AND {item} ILIKE %(like)s"
        vals.update(lim=limit + 1, off=offset)
        rows = q(conn, sql.replace("{w}", where) + " LIMIT %(lim)s OFFSET %(off)s", vals)
        more, rows = len(rows) > limit, rows[:limit]
        people = {p["id"]: p for p in q(conn, """SELECT id, mrn, card_number, first_name, last_name, gender, date_of_birth
                                                 FROM royan_patients WHERE id = ANY(%s)""", (list({r["patient_id"] for r in rows}),))} if rows else {}
        if dept == "lab" and rows:
            res: Dict[str, List[str]] = {}
            for r in q(conn, """SELECT lab_order_id::text AS o, result_summary AS s FROM royan_lab_results
                                WHERE lab_order_id = ANY(%s) AND result_summary IS NOT NULL ORDER BY id""", ([int(r["id"]) for r in rows],)):
                res.setdefault(r["o"], []).append(r["s"])
            for r in rows:
                lines = res.get(r["id"]) or []
                r["detail"] = "; ".join(lines)[:600] or None
                if r["external_source"]:                 # Hope never closed its orders
                    r["status"] = "resulted" if lines else "no result kept"
        # a charge carried over from Hope has no visit of its own: the story of that day
        alone = [r for r in rows if not r["encounter_id"]]
        if alone:
            days = {(d["p"], d["d"]): d["id"] for d in q(conn, """
                SELECT w.p, w.d, e.id FROM unnest(%s::bigint[], %s::date[]) AS w(p, d)
                CROSS JOIN LATERAL (SELECT id FROM royan_encounters WHERE patient_id = w.p AND created_at >= w.d AND created_at < w.d + 1
                                    ORDER BY (department = 'OPD') DESC, id LIMIT 1) e""",
                ([r["patient_id"] for r in alone], [r["at"].date() for r in alone]))}
            for r in alone:
                r["encounter_id"] = days.get((r["patient_id"], r["at"].date()))
    for r in rows:
        p = people.get(r["patient_id"]) or {}
        r.update(patient_name=" ".join(x.strip() for x in (p.get("first_name"), p.get("last_name")) if x and x.strip()), mrn=p.get("mrn"),
                 card_number=p.get("card_number"), gender=p.get("gender"), date_of_birth=p.get("date_of_birth"),
                 from_hope=bool(r.pop("external_source")))
    attach_staff_names(rows, {"who": "who_name"})
    for r in rows:
        w = str(r.pop("who") or "")
        named = r.get("who_name")
        r["who_name"] = named or (w if w and not w.isdigit() and len(w) != 36 else None)
    return {"rows": rows, "more": more, "offset": offset}


@router.get("/patient/{patient_id}/orders")
def hope_doctor_orders(patient_id: int, limit: int = Query(300, ge=1, le=1000), user=Depends(verify_jwt)):
    """What the doctors ordered for this patient in Hope. The dose is left out: Hope kept it as a code that its database
    does not explain, and a guessed dose is worse than none."""
    with tx() as conn:
        return {"orders": _orders(conn, patient_id, limit=limit)}


def _orders(conn, patient_id: int, day: Optional[dt.date] = None, limit: int = 300) -> List[Dict[str, Any]]:
    rows = q(conn, """
        SELECT a.payload->>'id' AS id, trim(coalesce(nullif(a.payload->>'description', ''), a.payload->>'drug_name')) AS drug_name,
               a.payload->>'dosagetype' AS form, nullif(a.payload->>'day', '0') AS days, nullif(trim(a.payload->>'instruction'), '') AS instruction,
               a.payload->>'is_discontinue' = '1' AS stopped, a.payload->>'is_discharge_medication' = '1' AS to_take_home,
               a.payload->>'date_of_prescription' AS ordered_at,
               nullif(trim(concat_ws(' ', u.payload->>'first_name', u.payload->>'last_name')), '') AS doctor
        FROM royan_hope_reference_archive a
        LEFT JOIN royan_hope_reference_archive u ON u.source_table = 'users' AND u.payload->>'id' = a.payload->>'doctor_id'
        WHERE a.source_table = 'new_crop_prescription'
          AND a.payload->>'patient_uniqueid' = ANY((SELECT array_agg(hope_patient_id) FROM royan_hope_patient_alias WHERE patient_id = %(p)s)::text[])
          AND coalesce(a.payload->>'is_deleted', '0') <> '1'
          AND (%(d)s::text IS NULL OR a.payload->>'date_of_prescription' LIKE %(d)s || '%%')
        ORDER BY a.payload->>'date_of_prescription' DESC, 1 LIMIT %(n)s""",
             {"p": patient_id, "d": day.isoformat() if day else None, "n": limit})
    return [{**r, "ordered_at": (r["ordered_at"] or "").replace(" ", "T") + "Z" if r["ordered_at"] else None} for r in rows if r["drug_name"]]


def orders_of_day(patient_id: int, day: dt.date) -> List[Dict[str, Any]]:
    with tx() as conn:
        return _orders(conn, patient_id, day, 100)
