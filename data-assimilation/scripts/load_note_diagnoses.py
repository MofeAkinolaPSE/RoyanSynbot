"""Hope's `note_diagnosis` -> royan_clinical_diagnoses: what the doctors diagnosed, with its ICD-10 code when one was picked.

Its patient_id is Hope's patients.id, which Hope creates anew for every visit. `diagnoses` (the rows our visits were made
from) carries the same id, so a diagnosis goes to its own visit. About 4% have no such row and go to the patient's nearest
visit by date. Deleted ones are left out, and taken out again if Hope deleted them since the last load.

    python scripts/load_note_diagnoses.py --dry-run
    python scripts/load_note_diagnoses.py --execute
"""
from __future__ import annotations

import argparse
import csv
import io
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from loaders.db_loader import get_conn, log_run
from staging.sqlite_store import StagingStore



def stamp(v) -> str | None:
    v = str(v or "")
    return v if re.match(r"^[12]\d{3}-\d\d-\d\d", v) and not v.startswith("1970") else None


def icd(v) -> str | None:
    """B509 -> B50.9, the way the ICD-10 list writes it."""
    v = re.sub(r"\s", "", str(v or "")).upper()
    return (v[:3] + "." + v[3:] if re.fullmatch(r"[A-Z]\d[0-9A-Z]{2,5}", v) else v) or None


def copy(cur, table: str, rows) -> None:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerows([["" if x is None else x for x in r] for r in rows])
    buf.seek(0)
    cur.copy_expert(f"COPY {table} FROM STDIN WITH (FORMAT csv, NULL '')", buf)


def main() -> None:
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--execute", action="store_true")
    args = ap.parse_args()

    store = StagingStore()
    visits = [(str(r["id"]), str(r["patient_id"]), stamp(r.get("create_time")))
              for part in store.iter_latest_run("hope_diagnoses", chunk=20_000) for r in part if r.get("patient_id")]
    live, gone = [], []
    for part in store.iter_latest_run("hope_note_diagnosis", chunk=20_000):
        for r in part:
            name = re.sub(r"\s+", " ", str(r.get("diagnoses_name") or "")).strip()
            at = stamp(r.get("created")) or stamp(r.get("modified"))
            if str(r.get("is_deleted")) == "1":
                gone.append((str(r["id"]),))
            elif (name or r.get("icd_id")) and r.get("patient_id") and at:
                note = " / ".join(str(x).strip() for x in (r.get("disease_status"), r.get("comment")) if x and str(x).strip())
                live.append((str(r["id"]), str(r["patient_id"]), icd(r.get("icd_id")), name or icd(r.get("icd_id")), note or None, at))
    print(f"note_diagnosis: {len(live):,} diagnoses, {len(gone):,} deleted in Hope, {len(visits):,} visits")
    if args.dry_run:
        return

    from config import DATABASE_URL
    conn = get_conn(DATABASE_URL)
    with conn.cursor() as cur:
        cur.execute("CREATE TEMP TABLE s_visit (hope_row_id text, hope_visit_id text, seen_at timestamptz) ON COMMIT DROP")
        copy(cur, "s_visit", visits)
        cur.execute("""INSERT INTO royan_hope_visit_encounter SELECT DISTINCT ON (hope_row_id) * FROM s_visit
                       ON CONFLICT (hope_row_id) DO UPDATE SET hope_visit_id = EXCLUDED.hope_visit_id, seen_at = EXCLUDED.seen_at""")
        cur.execute("CREATE TEMP TABLE s_dx (id text, visit text, code text, name text, note text, at timestamptz) ON COMMIT DROP")
        copy(cur, "s_dx", live)
        cur.execute("ANALYZE s_dx; ANALYZE royan_hope_visit_encounter")
        cur.execute("""
            INSERT INTO royan_clinical_diagnoses (encounter_id, patient_id, icd_code, description, diagnosis_type, diagnosed_by,
                                                  diagnosed_at, notes, created_at, external_source, external_id, hope_visit_id, visit_matched_by)
            SELECT coalesce(own.id, near.id), al.patient_id, d.code, d.name, 'primary', 'hope_ingest',
                   d.at, d.note, d.at, 'hope', d.id, d.visit, CASE WHEN own.id IS NULL THEN 'date' ELSE 'visit' END
            FROM s_dx d
            JOIN royan_hope_patient_alias al ON al.hope_patient_id = d.visit
            LEFT JOIN LATERAL (SELECT e.id FROM royan_hope_visit_encounter v
                               JOIN royan_encounters e ON e.external_source = 'hope' AND e.external_id = v.hope_row_id
                               WHERE v.hope_visit_id = d.visit AND e.patient_id = al.patient_id
                               ORDER BY abs(extract(epoch FROM v.seen_at - d.at)) NULLS LAST, v.hope_row_id LIMIT 1) own ON true
            LEFT JOIN LATERAL (SELECT e.id FROM royan_encounters e
                               WHERE own.id IS NULL AND e.patient_id = al.patient_id AND e.external_source = 'hope'
                               ORDER BY abs(extract(epoch FROM e.created_at - d.at)), e.external_id LIMIT 1) near ON true
            WHERE coalesce(own.id, near.id) IS NOT NULL
            ON CONFLICT (external_source, external_id) DO UPDATE SET
                encounter_id = EXCLUDED.encounter_id, patient_id = EXCLUDED.patient_id, icd_code = EXCLUDED.icd_code,
                description = EXCLUDED.description, notes = EXCLUDED.notes, diagnosed_at = EXCLUDED.diagnosed_at,
                hope_visit_id = EXCLUDED.hope_visit_id, visit_matched_by = EXCLUDED.visit_matched_by""")
        upserted = cur.rowcount
        cur.execute("DELETE FROM royan_clinical_diagnoses WHERE external_source = 'hope' AND external_id = ANY(%s)", ([g[0] for g in gone],))
        # The first one the doctor entered on a visit is the main one; Hope says so itself for only a few.
        cur.execute("""UPDATE royan_clinical_diagnoses d SET diagnosis_type = r.kind
                       FROM (SELECT id, CASE WHEN row_number() OVER (PARTITION BY hope_visit_id ORDER BY external_id::bigint) = 1
                                             THEN 'primary' ELSE 'secondary' END AS kind
                             FROM royan_clinical_diagnoses WHERE external_source = 'hope'
                               AND hope_visit_id IN (SELECT visit FROM s_dx)) r
                       WHERE r.id = d.id AND d.diagnosis_type <> r.kind""")
    conn.commit()
    log_run(conn, "note_diagnoses", len(live), upserted)
    conn.close()
    print(f"note_diagnoses: {len(live):,} seen, {upserted:,} upserted")


if __name__ == "__main__":
    main()
