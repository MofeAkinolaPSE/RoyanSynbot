"""Map EVERY Hope patients.id to its royan_patients row (2026-12-01 fix).

Hope keeps one `patients` row per registration/visit (379,428 rows for 67,338
people, same MRN). royan_patients holds one row per MRN whose external_id is
just one of those Hope ids. Child records (appointments, admissions, lab,
pharmacy, billing ...) point at whichever Hope id their visit used, so
looking them up by royan_patients.external_id alone silently dropped ~88% of
them (appointments: 33,236 of 286,827 written).

ingest.py solved this with an in-memory canonical remap; pipeline.py never
had it. This builds the same mapping once, as a table that
loaders.db_loader._patient_id_by_external() consults:

    royan_hope_patient_alias(hope_patient_id text PK, patient_id -> royan_patients.id, mrn)

Each raw patients row is mapped with the patients transformer's own field map
(id -> external_id, MRN), then joined to royan_patients by MRN. Streams the
staged rows from SQLite (no 2 GB list in memory). Re-runnable (upsert).

Usage: python scripts/build_patient_alias.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import psycopg2
from psycopg2.extras import execute_values

from config import DATABASE_URL
from staging.sqlite_store import StagingStore
from transformers._helpers import EXTERNAL_SOURCE, apply_map, safe_str
from transformers.field_maps import PATIENT_MAP

DDL = """
CREATE TABLE IF NOT EXISTS royan_hope_patient_alias (
    hope_patient_id text PRIMARY KEY,
    patient_id      bigint NOT NULL REFERENCES royan_patients(id) ON DELETE CASCADE,
    mrn             text
);
CREATE INDEX IF NOT EXISTS ix_royan_hope_patient_alias_patient ON royan_hope_patient_alias (patient_id);
COMMENT ON TABLE royan_hope_patient_alias IS
  'Every Hope patients.id (one per registration) -> its royan_patients row (one per MRN). Used by the Hope ETL.';
"""


def main() -> None:
    store = StagingStore()
    run_id = store._latest_run_id("patients")
    if run_id is None:
        sys.exit("raw_patients is not staged - run pipeline.py --entity patients first")

    conn = psycopg2.connect(DATABASE_URL)
    cur = conn.cursor()
    cur.execute(DDL)
    # royan_patients.id type may be uuid or bigint depending on schema version - match it.
    cur.execute("""SELECT data_type FROM information_schema.columns
                   WHERE table_name='royan_patients' AND column_name='id'""")
    id_type = cur.fetchone()[0]
    if id_type != "bigint":
        cur.execute("DROP TABLE royan_hope_patient_alias")
        cur.execute(DDL.replace("bigint NOT NULL", f"{id_type} NOT NULL"))
    cur.execute("SELECT mrn, id FROM royan_patients WHERE external_source = %s", (EXTERNAL_SOURCE,))
    by_mrn = {m: i for m, i in cur.fetchall() if m}
    print(f"royan_patients (hope): {len(by_mrn):,} MRNs")

    seen = mapped = unmatched = 0
    batch = []
    sql = """INSERT INTO royan_hope_patient_alias (hope_patient_id, patient_id, mrn) VALUES %s
             ON CONFLICT (hope_patient_id) DO UPDATE SET patient_id = EXCLUDED.patient_id, mrn = EXCLUDED.mrn"""
    for (data,) in store._conn.execute("SELECT data FROM raw_patients WHERE run_id = ?", (run_id,)):
        row = json.loads(data)
        seen += 1
        m = apply_map(row, PATIENT_MAP)
        ext = safe_str(m.get("external_id"))
        if not ext:
            for col in ("patient_id", "id", "patientid"):
                ext = safe_str(row.get(col) or row.get(col.upper()))
                if ext:
                    break
        mrn = safe_str(m.get("mrn"))
        pid = by_mrn.get(mrn) if mrn else None
        if not ext or pid is None:
            unmatched += 1
            continue
        batch.append((ext, pid, mrn))
        mapped += 1
        if len(batch) >= 5000:
            execute_values(cur, sql, batch, page_size=5000)
            batch.clear()
    if batch:
        execute_values(cur, sql, batch, page_size=5000)
    conn.commit()
    cur.execute("SELECT COUNT(*), COUNT(DISTINCT patient_id) FROM royan_hope_patient_alias")
    n, people = cur.fetchone()
    conn.close()
    print(f"raw patients rows: {seen:,}  mapped: {mapped:,}  unmatched: {unmatched:,}")
    print(f"royan_hope_patient_alias: {n:,} Hope ids -> {people:,} patients")


if __name__ == "__main__":
    main()
