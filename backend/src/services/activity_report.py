"""Hospital activity report (tracker 7.1; rec 151, staff meeting 1): numbers only, no names. For a month (or any
period): how many visits and patients, by payer (Private, HMO, Corporate, Staff/RHS); patients per department; how
many were diagnosed with malaria, typhoid and the other common conditions; antenatal bookings and deliveries (normal,
vacuum, caesarean); surgeries by procedure; immunizations by vaccine (BCG, OPV, Penta...). Every row can be opened as
a trend over the twelve months to the period's end.

Where the numbers come from. Hope's encounters carry no visit date, so Hope's history is read from what was charged:
every visit, service and procedure is a dated charge line (fin_hope_charges) with the payer it was priced for. After
go-live, the hospital's own visits (royan_encounters), lab and radiology orders and theatre cases. Diagnoses are the
doctor's assessment on the clinical note (royan_encounter_notes, Hope and go-live alike) and the go-live visit's
diagnosis, matched to common conditions by name; a note can name more than one. Immunizations are the immunization
register, a combined entry ("BCG-HBV-OPV") counting once for each vaccine in it. The payer of anything that is not a
charge (a diagnosis, a vaccine, an admission) is the payer of the patient's charges or visit that day.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import q, tx
from src.services.revenue_by_payer import _DEPT, _GROUP

GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER"]
LABEL = {"PRIVATE": "Private", "HMO": "HMO", "CORPORATE": "Corporate", "STAFF": "Staff (RHS)", "OTHER": "Not recorded"}

DIAGNOSES: List[Tuple[str, str, str]] = [
    ("malaria", "Malaria", r"MALARIA"),
    ("typhoid", "Typhoid (enteric fever)", r"TYPHOID|ENTERIC FEVER"),
    ("urti", "Respiratory infection (URTI, pharyngitis, pneumonia)", r"URTI|RESPIR|PHARYNG|TONSIL|COMMON COLD|CATARRH|RHINIT|SINUSIT|PNEUMON|BRONCH"),
    ("uti", "Urinary tract infection", r"URINARY TRACT INF|\mUTI\M|CYSTITIS|PYELONEPH"),
    ("gastro", "Gastroenteritis / diarrhoea", r"GASTROENT|DIARRH|DYSENT|ENTERITIS"),
    ("pud", "Gastritis / peptic ulcer / dyspepsia", r"PEPTIC|\mPUD\M|GASTRITIS|DYSPEPS|GERD|REFLUX"),
    ("hypertension", "Hypertension", r"HYPERTENS|\mHTN\M|HIGH BLOOD PRESSURE"),
    ("diabetes", "Diabetes", r"DIABET|\mDM\M|\mT2DM\M"),
    ("pregnancy", "Pregnancy (antenatal)", r"CYESIS|PREGNAN|GESTATION|\mANC\M|ANTENATAL|\mGA\M ?[0-9]"),
    ("sickle", "Sickle cell disease", r"SICKLE|\mSCD\M|\mHBSS\M|\mSCA\M"),
    ("anaemia", "Anaemia", r"ANAEMI|ANEMI"),
    ("sepsis", "Sepsis", r"SEPSIS|SEPTIC|SEPTICAEMIA"),
    ("skin", "Skin conditions (fungal, dermatitis, rash)", r"DERMAT|FUNGAL|TINEA|RASH|ECZEMA|SCABIES|URTICARIA|CELLULITIS|FURUNC|ABSCESS"),
    ("msk", "Musculoskeletal pain / arthritis", r"ARTHR|BACK ?PAIN|LUMBAGO|MYALG|SPONDYL|OSTEOARTH|SCIATICA"),
    ("injury", "Injury (laceration, fracture, wound)", r"LACERAT|INJUR|FRACTUR|WOUND|TRAUMA|SPRAIN|\mRTA\M|ROAD TRAFFIC"),
    ("prostate", "Prostate (BPH, LUTS)", r"PROSTAT|\mBPH\M|\mLUTS\M"),
    ("stones", "Kidney / urinary stones", r"CALCUL|LITHIA|URETERIC STONE|RENAL STONE|NEPHROLITH"),
    ("fibroid", "Uterine fibroids", r"FIBROID|LEIOMYOMA|MYOMA"),
    ("infertility", "Infertility", r"INFERTIL|SUBFERTIL"),
    ("pid", "Pelvic inflammatory disease / vaginal infection", r"\mPID\M|PELVIC INFLAM|VAGINOSIS|VAGINITIS|CANDIDIASIS"),
    ("eye", "Eye (conjunctivitis)", r"CONJUNCTIV"),
    ("ear", "Ear (otitis)", r"OTITIS"),
    ("hepatitis", "Hepatitis", r"HEPATITIS"),
    ("hiv", "HIV", r"\mHIV\M|RETROVIRAL|\mRVD\M"),
    ("wellbaby", "Well baby / well child", r"WELL ?BABY|WELL ?CHILD"),
]

VACCINES: List[Tuple[str, str, str]] = [
    ("bcg", "BCG", r"BCG"),
    ("opv", "OPV (oral polio)", r"\mOPV|ORAL POLIO"),
    ("ipv", "IPV (inactivated polio)", r"IPV"),
    ("hbv", "Hepatitis B", r"HBV|HEPATITIS B|HEP B|HEP\. ?B"),
    ("penta", "Pentavalent (DPT-HepB-Hib)", r"PENTA|DPT|DTP"),
    ("pcv", "Pneumococcal (PCV)", r"PCV|PNEUMO"),
    ("rota", "Rotavirus", r"ROTA"),
    ("measles", "Measles / MMR / MR", r"MEASLES|\mMMR\M|\mMR\M"),
    ("yf", "Yellow fever", r"YELLOW"),
    ("mena", "Meningococcal", r"MENING|MENACTRA|MENA"),
    ("rubella", "Rubella", r"RUBELLA"),
    ("flu", "Influenza", r"FLU"),
    ("vita", "Vitamin A", r"VIT(AMIN)?\.? ?A\M"),
    ("hpv", "HPV", r"HPV|GARDASIL|CERVARIX"),
    ("hepa", "Hepatitis A", r"HEPATITIS A|HEP A"),
    ("typhoid", "Typhoid", r"TYPHOID|TYPHIM"),
    ("varicella", "Chickenpox (varicella)", r"VARICELLA|CHICKEN"),
    ("tetanus", "Tetanus (TT / Td)", r"TETANUS|\mTT\M|\mTD\M|TETATOX"),
]

MATERNITY: List[Tuple[str, str, str]] = [
    ("anc", "Antenatal bookings", r"ANTENATAL"),
    ("normal", "Normal deliveries", r"NORMAL DELIVERY|\mSVD\M"),
    ("vacuum", "Vacuum (assisted) deliveries", r"VACUUM|FORCEPS"),
    ("cs", "Caesarean sections", r"CAES|C/SECTION|CESAR"),
    ("twin", "Twin deliveries", r"TWIN"),
    ("episiotomy", "Episiotomies", r"EPISIOTOMY"),
]
_DELIVERY = r"DELIVERY|CAES|C/SECTION|CESAR|\mSVD\M"
_NOT_A_PROCEDURE = r"^(THEATRE FEE|ANAESTHESIA|OPERATION THEAT)"

SECTIONS = {
    "attendance": "Attendance",
    "departments": "Patients by department",
    "diagnoses": "Diagnoses (patients)",
    "maternity": "Maternity",
    "surgeries": "Surgeries",
    "immunisations": "Immunizations",
}
NOTES = {
    "diagnoses": "Patients whose doctor's assessment names the condition. Read from the note's assessment, so a patient "
                 "seen without an assessment written is not counted; one note can name more than one condition.",
    "departments": "Patients who used each department (a patient using two departments counts in both).",
    "surgeries": "Patients operated on, by procedure (theatre and anaesthesia fees are not procedures).",
    "immunisations": "Doses given by vaccine; a combined entry counts once for each vaccine in it.",
    "maternity": "Antenatal bookings and deliveries (patients).",
}


def _values(rows: List[Tuple[str, str, str]]) -> str:
    def esc(s: str) -> str:
        return s.replace("'", "''").replace("%", "%%")
    return ", ".join(f"('{esc(k)}', '{esc(l)}', '{esc(r)}')" for k, l, r in rows)


_LAGOS = "AT TIME ZONE 'Africa/Lagos'"

# (patient, day) -> payer group: Hope charges that day (the line with the most money), else the go-live visit.
_PAYER = f"""
pd AS (
    SELECT DISTINCT ON (patient_id, day) patient_id, day, grp FROM (
        SELECT patient_id, charge_date AS day, {_GROUP.format(x="(array_agg(payer_type ORDER BY gross DESC))[1]")} AS grp, 1 AS pri
        FROM fin_v_hope_charges WHERE charge_date BETWEEN %(frm)s AND %(to)s AND patient_id IS NOT NULL GROUP BY 1, 2
        UNION ALL
        SELECT patient_id, (created_at {_LAGOS})::date, {_GROUP.format(x="max(payer_type)")}, 0
        FROM royan_encounters WHERE external_source IS NULL AND created_at >= %(frm)s AND created_at < %(to)s::date + 1
        GROUP BY 1, 2) x
    ORDER BY patient_id, day, pri)"""

# Each section: rows of (day, patient_id, key, label, unit). `unit` is what is counted (distinct).
_EVENTS: Dict[str, str] = {
    "attendance": f"""
        SELECT charge_date, patient_id, 'visits', 'Visits', 'v' || visit_id FROM fin_hope_charges
          WHERE charge_date BETWEEN %(frm)s AND %(to)s
        UNION ALL SELECT (created_at {_LAGOS})::date, patient_id, 'visits', 'Visits', 'e' || id FROM royan_encounters
          WHERE external_source IS NULL AND created_at >= %(frm)s AND created_at < %(to)s::date + 1
        UNION ALL SELECT charge_date, patient_id, 'patients', 'Patients seen', patient_id::text FROM fin_hope_charges
          WHERE charge_date BETWEEN %(frm)s AND %(to)s
        UNION ALL SELECT (created_at {_LAGOS})::date, patient_id, 'patients', 'Patients seen', patient_id::text FROM royan_encounters
          WHERE external_source IS NULL AND created_at >= %(frm)s AND created_at < %(to)s::date + 1
        UNION ALL SELECT charge_date, patient_id, 'new', 'New patients registered', patient_id::text FROM fin_hope_charges
          WHERE charge_date BETWEEN %(frm)s AND %(to)s AND service ~* 'NEW PATIENT REGISTRATION'
        UNION ALL SELECT (registered_at {_LAGOS})::date, id, 'new', 'New patients registered', id::text FROM royan_patients
          WHERE external_source IS NULL AND registered_at >= %(frm)s AND registered_at < %(to)s::date + 1
        UNION ALL SELECT charge_date, patient_id, 'consult', 'Consultations', 'v' || visit_id FROM fin_hope_charges
          WHERE charge_date BETWEEN %(frm)s AND %(to)s AND category = 'CONSULTATION'
        UNION ALL SELECT (consultation_at {_LAGOS})::date, patient_id, 'consult', 'Consultations', 'e' || id FROM royan_encounters
          WHERE external_source IS NULL AND consultation_at >= %(frm)s AND consultation_at < %(to)s::date + 1
        UNION ALL SELECT (admitted_at {_LAGOS})::date, patient_id, 'admissions', 'Admissions', 'w' || id FROM royan_ward_stay_history
          WHERE admitted_at >= %(frm)s AND admitted_at < %(to)s::date + 1
        UNION ALL SELECT charge_date, patient_id, 'lab', 'Lab tests', 'c' || id FROM fin_hope_charges
          WHERE charge_date BETWEEN %(frm)s AND %(to)s AND source = 'LAB'
        UNION ALL SELECT (ordered_at {_LAGOS})::date, patient_id, 'lab', 'Lab tests', 'o' || id FROM royan_lab_orders
          WHERE external_source IS NULL AND ordered_at >= %(frm)s AND ordered_at < %(to)s::date + 1
            AND COALESCE(status, '') NOT IN ('cancelled', 'void', 'rejected')
        UNION ALL SELECT charge_date, patient_id, 'imaging', 'Radiology examinations', 'c' || id FROM fin_hope_charges
          WHERE charge_date BETWEEN %(frm)s AND %(to)s AND source = 'RADIOLOGY'
        UNION ALL SELECT (COALESCE(ordered_at, created_at) {_LAGOS})::date, patient_id, 'imaging', 'Radiology examinations', 'r' || id
          FROM royan_radiology_orders WHERE external_source IS NULL AND COALESCE(ordered_at, created_at) >= %(frm)s
            AND COALESCE(ordered_at, created_at) < %(to)s::date + 1 AND COALESCE(status, '') NOT IN ('cancelled', 'void')""",
    "departments": f"""
        SELECT charge_date, patient_id, dept, dept, patient_id::text FROM (
            SELECT charge_date, patient_id, {_DEPT.format(x="upper(COALESCE(NULLIF(category, ''), source))")} AS dept
            FROM fin_hope_charges WHERE charge_date BETWEEN %(frm)s AND %(to)s) h
        UNION ALL SELECT (created_at {_LAGOS})::date, patient_id, d, d, patient_id::text FROM (
            SELECT created_at, patient_id, COALESCE(NULLIF(initcap(clinic_specialty), ''), NULLIF(initcap(department), ''), 'General') AS d
            FROM royan_encounters WHERE external_source IS NULL AND created_at >= %(frm)s AND created_at < %(to)s::date + 1) e""",
    "diagnoses": f"""
        SELECT x.day, x.patient_id, b.k, b.l, x.patient_id::text FROM (
            SELECT (created_at {_LAGOS})::date AS day, patient_id, upper(assessment) AS t FROM royan_encounter_notes
            WHERE created_at >= %(frm)s AND created_at < %(to)s::date + 1 AND COALESCE(assessment, '') <> ''
            UNION ALL
            SELECT (created_at {_LAGOS})::date, patient_id, upper(concat_ws(' ', diagnosis_notes, array_to_string(diagnosis_codes, ' ')))
            FROM royan_encounters WHERE external_source IS NULL AND created_at >= %(frm)s AND created_at < %(to)s::date + 1
              AND (COALESCE(diagnosis_notes, '') <> '' OR cardinality(diagnosis_codes) > 0)) x
        JOIN (VALUES {_values(DIAGNOSES)}) b(k, l, rx) ON x.t ~ b.rx
        UNION ALL
        SELECT (created_at {_LAGOS})::date, patient_id, 'any', 'Any diagnosis recorded', patient_id::text FROM royan_encounter_notes
          WHERE created_at >= %(frm)s AND created_at < %(to)s::date + 1 AND COALESCE(assessment, '') <> ''""",
    "maternity": f"""
        SELECT c.charge_date, c.patient_id, b.k, b.l, c.patient_id || ':' || c.charge_date FROM fin_hope_charges c
        JOIN (VALUES {_values(MATERNITY)}) b(k, l, rx) ON upper(c.service) ~ b.rx
        WHERE c.charge_date BETWEEN %(frm)s AND %(to)s AND c.source = 'SERVICE'
        UNION ALL
        SELECT charge_date, patient_id, 'deliveries', 'All deliveries', patient_id || ':' || charge_date FROM fin_hope_charges
        WHERE charge_date BETWEEN %(frm)s AND %(to)s AND source = 'SERVICE' AND upper(service) ~ '{_DELIVERY}'
        UNION ALL
        SELECT scheduled_date, patient_id, 'deliveries', 'All deliveries', patient_id || ':' || scheduled_date FROM royan_theatre_cases
        WHERE scheduled_date BETWEEN %(frm)s AND %(to)s AND upper(COALESCE(procedure_name, '')) ~ '{_DELIVERY}'
          AND COALESCE(status, '') NOT IN ('cancelled', 'void')""",
    "surgeries": f"""
        SELECT charge_date, patient_id, upper(trim(service)), initcap(trim(service)), patient_id || ':' || charge_date FROM fin_hope_charges
        WHERE charge_date BETWEEN %(frm)s AND %(to)s AND category = 'Surgery' AND upper(service) !~ '{_NOT_A_PROCEDURE}'
        UNION ALL
        SELECT scheduled_date, patient_id, upper(trim(procedure_name)), initcap(trim(procedure_name)), 't' || id FROM royan_theatre_cases
        WHERE scheduled_date BETWEEN %(frm)s AND %(to)s AND COALESCE(status, '') NOT IN ('cancelled', 'void')
          AND trim(COALESCE(procedure_name, '')) <> ''
        UNION ALL
        SELECT charge_date, patient_id, '_all', 'Patients operated on', patient_id || ':' || charge_date FROM fin_hope_charges
        WHERE charge_date BETWEEN %(frm)s AND %(to)s AND category = 'Surgery' AND upper(service) !~ '{_NOT_A_PROCEDURE}'
        UNION ALL
        SELECT scheduled_date, patient_id, '_all', 'Patients operated on', 't' || id FROM royan_theatre_cases
        WHERE scheduled_date BETWEEN %(frm)s AND %(to)s AND COALESCE(status, '') NOT IN ('cancelled', 'void')""",
    "immunisations": f"""
        SELECT i.date_given, i.patient_id, b.k, b.l, i.id::text FROM royan_immunisation i
        JOIN (VALUES {_values(VACCINES)}) b(k, l, rx) ON upper(i.vaccine_name) ~ b.rx
        WHERE i.date_given BETWEEN %(frm)s AND %(to)s
        UNION ALL
        SELECT date_given, patient_id, '_doses', 'Immunization visits', patient_id || ':' || date_given FROM royan_immunisation
        WHERE date_given BETWEEN %(frm)s AND %(to)s
        UNION ALL
        SELECT date_given, patient_id, '_people', 'Children and adults immunised', patient_id::text FROM royan_immunisation
        WHERE date_given BETWEEN %(frm)s AND %(to)s""",
}

# Order of the fixed rows; the rest are sorted by count.
_ORDER = {
    "attendance": ["visits", "patients", "new", "consult", "admissions", "lab", "imaging"],
    "maternity": ["anc", "deliveries", "normal", "vacuum", "cs", "twin", "episiotomy"],
    "diagnoses": ["any"],
    "surgeries": ["_all"],
    "immunisations": ["_people", "_doses"],
}


def _query(conn, sections: List[str], frm: dt.date, to: dt.date, per: str, key: Optional[str] = None,
            payer: Optional[str] = None) -> List[Dict[str, Any]]:
    """The counts, shared through the cache: a finished period does not change (6 hours), a running one for 10
    minutes. A year takes several seconds to count, and the page, the Word export and the annual report all ask."""
    import hashlib
    from src.cache import shared_response
    sig = hashlib.sha1(repr((sorted(sections), str(frm), str(to), per, key, payer)).encode()).hexdigest()[:20]
    ttl = 6 * 3600 if to < dt.date.today() else 600
    return shared_response(f"activity:v1:{sig}", ttl, lambda: _count(conn, sections, frm, to, per, key, payer))


def _count(conn, sections: List[str], frm: dt.date, to: dt.date, per: str, key: Optional[str] = None,
           payer: Optional[str] = None) -> List[Dict[str, Any]]:
    events = " UNION ALL ".join(f"SELECT '{s}' AS section, * FROM ({_EVENTS[s]}) {s}_x(day, patient_id, key, label, unit)" for s in sections)
    return q(conn, f"""WITH {_PAYER}, ev AS ({events}),
                       g AS (SELECT ev.*, CASE WHEN pd.grp = 'INTERNAL' OR pd.grp IS NULL THEN 'OTHER' ELSE pd.grp END AS grp
                             FROM ev LEFT JOIN pd ON pd.patient_id = ev.patient_id AND pd.day = ev.day
                             WHERE (%(key)s::text IS NULL OR ev.key = %(key)s))
                       SELECT {per} AS per, section, key, max(label) AS label, grp, COUNT(DISTINCT unit) AS n FROM g
                       WHERE (%(payer)s::text IS NULL OR grp = %(payer)s)
                       GROUP BY 1, 2, 3, 5
                       UNION ALL
                       SELECT {per}, section, key, max(label), 'ALL', COUNT(DISTINCT unit) FROM g
                       WHERE (%(payer)s::text IS NULL OR grp = %(payer)s)
                       GROUP BY 1, 2, 3""",
             {"frm": frm, "to": to, "key": key, "payer": payer})


def _month_range(month: str) -> Tuple[dt.date, dt.date]:
    try:
        y, m = (int(x) for x in month.split("-"))
        frm = dt.date(y, m, 1)
    except Exception:
        raise ValueError("month must be YYYY-MM")
    nxt = dt.date(y + (m == 12), m % 12 + 1, 1)
    return frm, nxt - dt.timedelta(days=1)


def period(month: Optional[str], frm: Optional[dt.date], to: Optional[dt.date]) -> Tuple[dt.date, dt.date, str]:
    """month: "YYYY-MM" for a month, or "YYYY" for the year (the current year runs to today); else from/to; else the
    last full month."""
    if month and len(month) == 4:
        if not month.isdigit():
            raise ValueError("year must be YYYY")
        a, today = dt.date(int(month), 1, 1), dt.date.today()
        b = min(dt.date(a.year, 12, 31), today)
        if b < a:
            raise ValueError("That year has not started")
        return a, b, month if b.month == 12 and b.day == 31 else f"{month} (1 January to {b:%d %B})"
    if month:
        a, b = _month_range(month)
        return a, b, a.strftime("%B %Y")
    if frm and to:
        if frm > to:
            raise ValueError("The start date is after the end date")
        if (to - frm).days > 366 * 2:
            raise ValueError("Choose two years or less")
        return frm, to, f"{frm:%d %b %Y} to {to:%d %b %Y}"
    today = dt.date.today()
    last = today.replace(day=1) - dt.timedelta(days=1)      # default: the last full month
    a, b = _month_range(last.strftime("%Y-%m"))
    return a, b, a.strftime("%B %Y")


def _check_payer(payer: Optional[str]) -> Optional[str]:
    p = (payer or "").upper() or None
    if p and p not in GROUPS:
        raise ValueError("payer must be one of " + ", ".join(GROUPS))
    return p


def report(month: Optional[str] = None, frm: Optional[dt.date] = None, to: Optional[dt.date] = None,
           payer: Optional[str] = None, sections: Optional[List[str]] = None) -> Dict[str, Any]:
    a, b, label = period(month, frm, to)
    payer = _check_payer(payer)
    want = [s for s in (sections or list(SECTIONS)) if s in SECTIONS] or list(SECTIONS)
    with tx() as conn:
        rows = _query(conn, want, a, b, "'all'", payer=payer)
    by: Dict[str, Dict[str, Dict[str, Any]]] = {s: {} for s in want}
    for r in rows:
        x = by[r["section"]].setdefault(r["key"], {"key": r["key"], "label": r["label"], "total": 0,
                                                    **{g.lower(): 0 for g in GROUPS}})
        if r["grp"] == "ALL":
            x["total"] = int(r["n"])
        else:
            x[r["grp"].lower()] = int(r["n"])
    out = []
    for s in want:
        fixed = _ORDER.get(s, [])
        items = list(by[s].values())
        head = [next(i for i in items if i["key"] == k) for k in fixed if any(i["key"] == k for i in items)]
        if s in ("attendance", "maternity"):   # every fixed row shows, zero or not
            have = {i["key"] for i in head}
            names = {"maternity": {k: l for k, l, _ in MATERNITY} | {"deliveries": "All deliveries"},
                     "attendance": {"visits": "Visits", "patients": "Patients seen", "new": "New patients registered",
                                    "consult": "Consultations", "admissions": "Admissions", "lab": "Lab tests",
                                    "imaging": "Radiology examinations"}}[s]
            head = [next((i for i in head if i["key"] == k), {"key": k, "label": names[k], "total": 0,
                                                               **{g.lower(): 0 for g in GROUPS}}) for k in fixed]
            rest = []
        else:
            rest = sorted((i for i in items if i["key"] not in fixed), key=lambda i: (-i["total"], i["label"]))
        out.append({"key": s, "title": SECTIONS[s], "note": NOTES.get(s), "rows": head + rest,
                    "headline": len(head)})
    headline = {}
    for s in out:
        for r in s["rows"]:
            if (s["key"], r["key"]) in {("attendance", "visits"), ("attendance", "patients"), ("attendance", "new"),
                                        ("attendance", "admissions"), ("attendance", "consult"), ("maternity", "deliveries"),
                                        ("maternity", "cs"), ("maternity", "anc"), ("surgeries", "_all"),
                                        ("immunisations", "_people"), ("diagnoses", "malaria")}:
                headline[f"{s['key']}.{r['key']}"] = r["total"]
    return {"from": a, "to": b, "label": label, "payer": payer, "payer_label": LABEL.get(payer or ""),
            "groups": [{"key": g.lower(), "label": LABEL[g]} for g in GROUPS], "sections": out, "headline": headline,
            "basis": "Numbers only, no names. Hope's history is read from what was charged (every visit, test and "
                     "procedure is a dated charge with its payer); go-live from the hospital's own visits, orders and "
                     "theatre cases. Diagnoses are the doctor's written assessment; immunizations the immunization register."}


def trend(section: str, key: str, end_month: Optional[str] = None, months: int = 12,
          payer: Optional[str] = None) -> Dict[str, Any]:
    """One row of the report month by month, by payer: the twelve months to the period's end."""
    if section not in SECTIONS:
        raise ValueError("Unknown section")
    payer = _check_payer(payer)
    _, end = _month_range(end_month) if end_month else period(None, None, None)[:2]
    start = end.replace(day=1)
    for _ in range(max(1, min(months, 36)) - 1):
        start = (start - dt.timedelta(days=1)).replace(day=1)
    with tx() as conn:
        rows = _query(conn, [section], start, end, "to_char(day, 'YYYY-MM')", key=key, payer=payer)
    keys, m = [], start
    while m <= end:
        keys.append(m.strftime("%Y-%m"))
        m = (m.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    series = {k: {"month": k, "total": 0, **{g.lower(): 0 for g in GROUPS}} for k in keys}
    label = key
    for r in rows:
        x = series.get(r["per"])
        if not x:
            continue
        label = r["label"] or label
        if r["grp"] == "ALL":
            x["total"] = int(r["n"])
        else:
            x[r["grp"].lower()] = int(r["n"])
    return {"section": section, "section_title": SECTIONS[section], "key": key, "label": label, "from": start, "to": end,
            "payer": payer, "months": list(series.values())}


# ---------------------------------------------------------------------------
# Monthly and end-of-year reports (7.2): the key figures month by month, and the report as a Word document
# ---------------------------------------------------------------------------

KEY_ROWS = [("attendance", "visits"), ("attendance", "patients"), ("attendance", "new"), ("attendance", "consult"),
            ("attendance", "admissions"), ("attendance", "lab"), ("attendance", "imaging"),
            ("diagnoses", "malaria"), ("diagnoses", "typhoid"), ("diagnoses", "urti"), ("diagnoses", "hypertension"),
            ("maternity", "anc"), ("maternity", "deliveries"), ("maternity", "normal"), ("maternity", "vacuum"), ("maternity", "cs"),
            ("surgeries", "_all"), ("immunisations", "_people"), ("immunisations", "_doses")]


def by_month(frm: dt.date, to: dt.date, payer: Optional[str] = None) -> Dict[str, Any]:
    """The key figures month by month over a period (for the year's report)."""
    payer = _check_payer(payer)
    sections = sorted({s for s, _ in KEY_ROWS})
    with tx() as conn:
        rows = _query(conn, sections, frm, to, "to_char(day, 'YYYY-MM')", payer=payer)
    months, m = [], frm.replace(day=1)
    while m <= to:
        months.append(m.strftime("%Y-%m"))
        m = (m.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    want = {k: i for i, k in enumerate(KEY_ROWS)}
    out: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for r in rows:
        k = (r["section"], r["key"])
        if k not in want or r["grp"] != "ALL":
            continue
        x = out.setdefault(k, {"section": k[0], "key": k[1], "label": r["label"], "values": {}})
        x["values"][r["per"]] = int(r["n"])
    return {"months": months,
            "rows": [out[k] for k in sorted(out, key=lambda k: want[k])]}


def docx(month: Optional[str] = None, frm: Optional[dt.date] = None, to: Optional[dt.date] = None,
         payer: Optional[str] = None) -> Tuple[bytes, str]:
    """The activity report as a laid-out Word document: a month's, a year's (with the figures month by month) or a
    period's. Numbers only."""
    from src.services.word_export import Doc
    rep = report(month, frm, to, payer)
    a, b = rep["from"], rep["to"]
    multi = (a.year, a.month) != (b.year, b.month)
    yearly = bool(month and len(month) == 4)
    title = (f"Annual hospital activity report - {rep['label']}" if yearly else f"Hospital activity report - {rep['label']}")
    sub = f"{a:%d %B %Y} to {b:%d %B %Y}" + (f" · {rep['payer_label']} patients only" if rep.get("payer_label") else " · all payers") \
        + " · numbers only, no names"
    d = Doc(title, subtitle=sub, kind="Activity report", landscape=multi)
    h = rep["headline"]
    d.heading("At a glance", 1)
    # the figures the medical records office files every month (client, 29 Dec 2026), as boxes
    d.tiles([("Visits", f"{h.get('attendance.visits', 0):,}", f"{h.get('attendance.patients', 0):,} patients seen"),
             ("New patients registered", f"{h.get('attendance.new', 0):,}"),
             ("Admissions", f"{h.get('attendance.admissions', 0):,}"),
             ("Consultations", f"{h.get('attendance.consult', 0):,}"),
             ("Deliveries", f"{h.get('maternity.deliveries', 0):,}", f"{h.get('maternity.cs', 0):,} by caesarean section"),
             ("Antenatal bookings", f"{h.get('maternity.anc', 0):,}"),
             ("Patients operated on", f"{h.get('surgeries._all', 0):,}"),
             ("Immunized", f"{h.get('immunisations._people', 0):,}", "children and adults")], per_row=4)
    # visits month by month, by payer: the period's months, or the twelve to a single month
    try:
        from src.services.report_charts import PAYER_COLOURS, stacked_bars
        n = (b.year - a.year) * 12 + b.month - a.month + 1 if multi else 12
        tr = trend("attendance", "visits", b.strftime("%Y-%m"), n, payer)
        labels = [dt.date(int(m["month"][:4]), int(m["month"][5:]), 1).strftime("%b %y") for m in tr["months"]]
        series = [(LABEL[g], PAYER_COLOURS[g], [m[g.lower()] for m in tr["months"]]) for g in GROUPS]
        d.image(stacked_bars(labels, series, "Visits, month by month, by payer", totals=[m["total"] for m in tr["months"]]),
                width_cm=24 if multi else 16, caption=None if multi else "The twelve months to the end of the period.")
    except Exception:
        pass
    if multi:
        bm = by_month(a, b, payer)
        d.heading("Month by month: the key figures", 1)
        d.note("The figures the medical records office returns each month.")
        cols = ["", *[dt.date(int(m[:4]), int(m[5:]), 1).strftime("%b %y") for m in bm["months"]], "Total"]
        tot = {(s["key"], r["key"]): r["total"] for s in rep["sections"] for r in s["rows"]}
        rows = [[r["label"], *[f"{r['values'].get(m, 0):,}" for m in bm["months"]], f"{tot.get((r['section'], r['key']), 0):,}"]
                for r in bm["rows"]]
        d.table(cols, rows, widths=[3.0] + [1] * len(bm["months"]) + [1.1], size=8)
        d.note("Total is for the whole period: a patient seen in several months counts once in the total, once in each month.")
    show = [g for g in GROUPS] if not payer else []
    for s in rep["sections"]:
        d.heading(s["title"], 1)
        if s.get("note"):
            d.note(s["note"])
        rows = [r for r in s["rows"] if r["total"] or s["key"] in ("attendance", "maternity")]
        if not rows:
            d.paragraph("None in this period.")
            continue
        d.table(["", "Total", *[LABEL[g] for g in show]],
                [[r["label"], f"{r['total']:,}", *[f"{r[g.lower()]:,}" if r[g.lower()] else "-" for g in show]] for r in rows],
                widths=[3.6, 1] + [1] * len(show), size=8.5)
    d.heading("How these numbers are counted", 2)
    d.note(rep["basis"])
    name = f"royan_activity_{month or f'{a}_{b}'}{('_' + payer.lower()) if payer else ''}.docx"
    return d.bytes(), name
