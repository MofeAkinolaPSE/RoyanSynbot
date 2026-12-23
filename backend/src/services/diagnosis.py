"""The diagnosis in one line, beside the patient on Queue & Flow and in the side panel (client, 18 Dec 2026): the coded
diagnoses of the visit, else the codes on the doctor's notes, else what the doctor wrote as the assessment."""
from __future__ import annotations

from typing import Any, Dict, List

from src.fin.db import q


def on_visits(conn, encounter_ids: List[Any]) -> Dict[int, Dict[str, Any]]:
    """Per visit that has a diagnosis: {text, at, by}."""
    from src.routers.billing_hospital import _clean_text
    ids = [int(i) for i in encounter_ids if i]
    if not ids:
        return {}
    out: Dict[int, Dict[str, Any]] = {}
    for r in q(conn, """SELECT d.encounter_id, string_agg(d.description, ', ' ORDER BY (d.diagnosis_type = 'primary') DESC, d.diagnosed_at) AS said,
                               max(d.diagnosed_at) AS at
                        FROM royan_clinical_diagnoses d WHERE d.encounter_id = ANY(%s) AND COALESCE(trim(d.description), '') <> '' GROUP BY 1""", (ids,)):
        out[int(r["encounter_id"])] = {"text": r["said"], "at": r["at"], "by": None}
    for r in q(conn, """SELECT DISTINCT ON (n.encounter_id) n.encounter_id, n.assessment, n.icd10_codes, n.created_at AS at, n.author_name AS by,
                               (SELECT string_agg(COALESCE(b.description, c.code), ', ' ORDER BY c.ord) FROM unnest(n.icd10_codes) WITH ORDINALITY c(code, ord)
                                  LEFT JOIN LATERAL (SELECT description FROM (SELECT description, 0 AS pref FROM royan_diagnosis_catalog WHERE icd_code = c.code
                                                     UNION ALL SELECT description, 1 FROM royan_icd10_codes WHERE code = c.code) x ORDER BY pref LIMIT 1) b ON true
                                  WHERE COALESCE(c.code, '') <> '') AS coded
                        FROM royan_encounter_notes n WHERE n.encounter_id = ANY(%s)
                          AND (cardinality(n.icd10_codes) > 0 OR length(trim(COALESCE(n.assessment, ''))) > 2)
                        ORDER BY n.encounter_id, n.created_at DESC""", (ids,)):
        have = out.setdefault(int(r["encounter_id"]), {"text": None, "at": r["at"], "by": None})
        have["by"] = r["by"]
        have["text"] = have["text"] or r["coded"] or _written(_clean_text(r["assessment"]))
    for r in q(conn, "SELECT id, diagnosis_notes, updated_at AS at, consulting_doctor AS by FROM royan_encounters WHERE id = ANY(%s) AND length(trim(COALESCE(diagnosis_notes, ''))) > 2", (ids,)):
        have = out.setdefault(int(r["id"]), {"text": None, "at": r["at"], "by": r["by"]})
        have["text"] = have["text"] or _written(_clean_text(r["diagnosis_notes"]))
    return {k: {**v, "text": v["text"] if len(v["text"]) <= 160 else v["text"][:160].rsplit(" ", 1)[0] + "…"} for k, v in out.items() if v["text"]}


def _written(text: str) -> str:
    import re
    text = re.sub(r"\b(Primary|Assessment|Diagnosis)\s*:\s*", "", text or "", flags=re.I).strip(" ,;")
    return "" if text.lower() in ("same", "nil", "none", "no", "n/a") else text


def of_patient(conn, patient_id: int, limit: int = 4) -> List[Dict[str, Any]]:
    """The patient's last diagnoses, newest visit first, the same words only once."""
    # only the visits that have a diagnosis somewhere: a patient's last 25 visits can all be bills and pharmacy sales brought
    # over from Hope, which hid the diagnosis from the side panel (admin, 23 Dec 2026)
    visits = q(conn, """SELECT e.id, e.created_at, e.consulting_doctor, e.status FROM royan_encounters e
                         WHERE e.patient_id = %s
                           AND (length(trim(COALESCE(e.diagnosis_notes, ''))) > 2
                                OR EXISTS (SELECT 1 FROM royan_clinical_diagnoses d WHERE d.encounter_id = e.id)
                                OR EXISTS (SELECT 1 FROM royan_encounter_notes n WHERE n.encounter_id = e.id
                                           AND (cardinality(n.icd10_codes) > 0 OR length(trim(COALESCE(n.assessment, ''))) > 2)))
                         ORDER BY e.created_at DESC LIMIT 25""", (patient_id,))
    found = on_visits(conn, [v["id"] for v in visits])
    out, said = [], set()
    for v in visits:
        d = found.get(int(v["id"]))
        if d and d["text"].lower() not in said:
            said.add(d["text"].lower())
            out.append({"encounter_id": v["id"], "text": d["text"], "at": v["created_at"], "by": d["by"] or v["consulting_doctor"], "open": v["status"] != "discharged"})
    return out[:limit]
