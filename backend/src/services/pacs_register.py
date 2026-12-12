"""Images whose patient is not in the app: find who they are, or register them from the images (12 Dec 2026).

Scancare scans people whose hospital number the app does not know yet (registered in Hope after the last import, or
never registered), so Recent studies shows "Patient ID not recognised". The person at the desk first sees everyone on
file who could be this patient; if none is, they are registered with the name, sex and date of birth the console sent.

Which number they get: when the ID on the images is a proper hospital number nobody holds, they are registered with
that same number. The images then match at once, and when Hope's own record for that number arrives it is the same
patient. A mistyped number must never be used: the next number is the highest on file + 1 (migration 255), so one
extra digit would push every later number up. Anything else gets the next number and the images are corrected to it.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any, Dict, List, Optional, Tuple

from src.services import pacs

_STUDY_RE = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{8}){4}$")      # Orthanc's own study id
_MRN_RE = re.compile(r"^RH(\d{2})-(\d{1,7})$")
MAX_AHEAD = 1000          # Hope may be this many registrations ahead of the last import; further is a typing mistake


def study(study_id: str) -> Dict[str, Any]:
    if not _STUDY_RE.match(study_id or ""):
        raise pacs.PacsError(404, "Those images are not on the image server")
    raw = pacs._call("GET", f"/studies/{study_id}")
    s = pacs._study(raw)
    s["dicom_name"] = ((raw.get("PatientMainDicomTags") or {}).get("PatientName") or "").strip()
    return s


def image_mrn(patient_id: Optional[str]) -> str:
    """The Patient ID as the app writes numbers: 'rh26 67640' and 'RH26/67640' are RH26-67640."""
    v = re.sub(r"\s+", " ", (patient_id or "").strip().upper())
    m = re.match(r"^RH ?(\d{2})[ \-/_.]+(\d{1,7})$", v)
    return f"RH{m.group(1)}-{m.group(2)}" if m else v


def holder(conn, mrn: str) -> Optional[Dict[str, Any]]:
    from src.fin.db import q1
    return q1(conn, """SELECT id, mrn, trim(concat_ws(' ', first_name, last_name)) AS name FROM royan_patients
                        WHERE upper(trim(mrn)) = upper(%s)""", (mrn,)) if mrn else None


def usable_number(conn, patient_id: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    """(the number to register them with, None), or (None, why it cannot be used)."""
    from src.fin.db import q1
    mrn = image_mrn(patient_id)
    m = _MRN_RE.match(mrn)
    if not mrn:
        return None, "There is no Patient ID on these images."
    if not m:
        return None, f"\"{patient_id}\" is not a hospital number."
    if holder(conn, mrn):
        return None, f"{mrn} is already another patient's number."
    top = q1(conn, r"""SELECT COALESCE(MAX(split_part(mrn, '-', 2)::bigint), 0) AS n FROM royan_patients
                        WHERE mrn ~ '^RH[0-9]{2}-[0-9]{1,8}$'""")["n"]
    if int(m.group(1)) > dt.date.today().year % 100 or not 0 < int(m.group(2)) <= int(top) + MAX_AHEAD:
        return None, f"{mrn} looks mistyped: the hospital's numbers have only reached about {top}."
    return mrn, None


def _words(name: str) -> List[str]:
    out: List[str] = []
    for w in re.split(r"[^A-Z0-9']+", (name or "").upper()):
        if len(w) >= 2 and w not in out and w not in ("MR", "MRS", "MISS", "MS", "DR", "MASTER", "BABY"):
            out.append(w)
    return out[:6]


def split_name(conn, dicom_name: str) -> Dict[str, str]:
    """First / middle / last name from the console. "SURNAME^FIRST^MIDDLE" says so itself; a name typed in one box does
    not, so the names already on file decide whether its first or its last word is the surname."""
    from src.fin.db import q1
    parts = [" ".join(p.split()) for p in (dicom_name or "").split("=")[0].split("^")]
    if len(parts) > 1 and parts[0] and parts[1]:
        given = parts[1].split(" ")
        middle = " ".join(given[1:] + [p for p in parts[2:3] if p])
        return {"first_name": given[0], "middle_name": middle, "last_name": parts[0]}
    w = " ".join(p for p in parts if p).split()
    if len(w) < 2:
        return {"first_name": w[0] if w else "", "middle_name": "", "last_name": ""}
    c = q1(conn, """SELECT count(*) FILTER (WHERE upper(trim(last_name)) = %(a)s) + count(*) FILTER (WHERE upper(trim(first_name)) = %(b)s) AS surname_first,
                           count(*) FILTER (WHERE upper(trim(last_name)) = %(b)s) + count(*) FILTER (WHERE upper(trim(first_name)) = %(a)s) AS surname_last
                      FROM royan_patients
                     WHERE upper(trim(last_name)) IN (%(a)s, %(b)s) OR upper(trim(first_name)) IN (%(a)s, %(b)s)""",
           {"a": w[0].upper(), "b": w[-1].upper()})
    if c["surname_first"] >= c["surname_last"]:
        return {"first_name": w[1], "middle_name": " ".join(w[2:]), "last_name": w[0]}
    return {"first_name": w[0], "middle_name": " ".join(w[1:-1]), "last_name": w[-1]}


def _dob(v: Optional[str]) -> Optional[str]:
    try:
        d = dt.date(int(v[:4]), int(v[4:6]), int(v[6:8]))          # type: ignore[index]
        return d.isoformat() if dt.date(1900, 1, 1) < d <= dt.date.today() else None
    except (TypeError, ValueError, IndexError):
        return None


def possible_patients(conn, name: str, dob: Optional[str], patient_id: Optional[str], limit: int = 8) -> List[Dict[str, Any]]:
    """Everyone on file who could be this patient: the names in any order and spelled nearly the same, the same number
    under another year, or a nearly identical number with one name in common."""
    from src.fin.db import q
    words, mrn = _words(name), image_mrn(patient_id)
    digits = _MRN_RE.match(mrn).group(2) if _MRN_RE.match(mrn) else None
    if not words and not digits:
        return []
    rows = q(conn, r"""
        WITH p AS MATERIALIZED (
            SELECT id, mrn, first_name, middle_name, last_name, date_of_birth, gender, phone,
                   regexp_split_to_array(upper(trim(concat_ws(' ', first_name, middle_name, last_name))), '[^A-Z0-9'']+') AS t
              FROM royan_patients
        ), alike AS MATERIALIZED (        -- each word with every name on file spelled nearly like it, compared once
            SELECT w, array_append(array_agg(x) FILTER (WHERE x IS NOT NULL), w) AS names
              FROM unnest(%(w)s::text[]) w
              LEFT JOIN (SELECT DISTINCT unnest(t) AS x FROM p) d
                ON length(w) >= 4 AND left(x, 1) = left(w, 1) AND similarity(x, w) >= 0.45
             GROUP BY w
        ), m AS (
            SELECT p.*,
                   (SELECT count(*) FROM unnest(%(w)s::text[]) w WHERE w = ANY(p.t)) AS same,
                   (SELECT count(*) FROM alike WHERE alike.names && p.t) AS near,
                   (%(dob)s::date IS NOT NULL AND date_of_birth = %(dob)s::date) AS same_dob,
                   (%(n)s::text IS NOT NULL AND mrn ~ ('^RH[0-9]{2}-' || %(n)s || '$')) AS same_digits,
                   similarity(upper(mrn), %(mrn)s) AS mrn_like
              FROM p
        )
        SELECT * FROM m
         WHERE near >= %(need)s OR same_digits OR (near >= 1 AND (same_dob OR mrn_like >= 0.6))
         ORDER BY (near * 2 + same + CASE WHEN same_dob THEN 4 ELSE 0 END + CASE WHEN same_digits THEN 2 ELSE 0 END) DESC,
                  mrn_like DESC, id DESC
         LIMIT %(limit)s""",
             {"w": words, "dob": dob, "n": digits, "mrn": mrn, "need": min(2, max(1, len(words))), "limit": limit})
    out = []
    for r in rows:
        why = []
        if words and r["same"] == len(words):
            why.append("same name")
        elif r["near"] >= 2 or (r["near"] and len(words) == 1):
            why.append("similar name")
        elif r["near"]:
            why.append("one name the same")
        if r["same_dob"]:
            why.append("same date of birth")
        if r["same_digits"]:
            why.append("same number, different year")
        elif r["mrn_like"] >= 0.6 and r["near"]:
            why.append("nearly the same number")
        out.append({"id": r["id"], "mrn": r["mrn"], "gender": r["gender"], "phone": r["phone"],
                    "name": " ".join(x.strip() for x in (r["first_name"], r["middle_name"], r["last_name"]) if x and x.strip()),
                    "date_of_birth": str(r["date_of_birth"]) if r["date_of_birth"] else None,
                    "why": why, "likely": bool(r["near"] >= 2 and (r["same_dob"] or (len(words) >= 2 and r["same"] == len(words))))})
    return out


def who_is_this(study_id: str) -> Dict[str, Any]:
    """For the pop-up: what the console sent, who it could be, and the number they would be registered with."""
    from src.fin.db import tx
    s = study(study_id)
    with tx() as conn:
        dob = _dob(s["patient_birth_date"])
        number, why_not = usable_number(conn, s["patient_id"])
        found = holder(conn, (s["patient_id"] or "").strip())
        return {"study": {k: s[k] for k in ("id", "study_uid", "date", "description", "modalities", "patient_id", "patient_name")},
                "already": found,                        # registered meanwhile: nothing left to do
                "suggested": {**split_name(conn, s["dicom_name"]), "date_of_birth": dob,
                              "gender": {"M": "male", "F": "female"}.get((s["patient_sex"] or "").strip().upper())},
                "number": number, "number_problem": why_not,
                "possible": [] if found else possible_patients(conn, s["patient_name"], dob, s["patient_id"])}


def link(study_id: str, mrn: str, current_id: Optional[str]) -> None:
    """The images carry this number. Nothing to rewrite when they already do."""
    if (current_id or "").strip().upper() != mrn.strip().upper():
        pacs.set_patient_id(study_id, mrn)
