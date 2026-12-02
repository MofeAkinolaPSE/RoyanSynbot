"""Add the people registered in Hope's `persons` (demographics master) who
never got a `patients` (visit) row - 40 people in the 2026-12-01 dump. The
pipeline builds royan_patients from `patients` only, so they were missing.

Reads raw_hope_persons (staged by extract_remaining_valuable.py). A person is
added when their MRN (persons.patient_uid) is not already a royan_patients MRN.
They go through the normal patients transformer + loader; external_id is
"person:<persons.id>" so it can never collide with a patients.id.

Usage:
    python scripts/load_persons_only.py --dry-run
    python scripts/load_persons_only.py --execute
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from staging.sqlite_store import StagingStore
from transformers import patients as t_patients
from transformers._helpers import safe_str


def main() -> None:
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--execute", action="store_true")
    args = ap.parse_args()

    persons = StagingStore().read_latest_run("hope_persons")
    if not persons:
        sys.exit("raw_hope_persons not staged - run scripts/extract_remaining_valuable.py first")

    import psycopg2
    from config import DATABASE_URL
    from loaders.db_loader import load_patients

    conn = psycopg2.connect(DATABASE_URL)
    with conn.cursor() as cur:
        cur.execute("SELECT mrn FROM royan_patients WHERE mrn IS NOT NULL")
        known = {m for (m,) in cur.fetchall()}

    raw = []
    for p in persons:
        mrn = safe_str(p.get("patient_uid"))
        if not mrn or mrn in known or str(p.get("is_deleted") or "0") == "1":
            continue
        row = dict(p)
        row["patient_id"] = mrn                 # PATIENT_MAP: patient_id -> mrn
        row["id"] = f"person:{p.get('id')}"     # external_id, distinct from patients.id
        raw.append(row)

    payload = t_patients.transform(raw)
    print(f"persons staged: {len(persons):,}  not yet patients: {len(raw):,}  to load: {len(payload):,}")
    for p in payload[:5]:
        print(f"  {p['mrn']}: {p['first_name']} {p['last_name']} dob={p['date_of_birth']} gender={p['gender']}")
    if args.dry_run or not payload:
        conn.close()
        return
    seen, up = load_patients(conn, payload)
    conn.commit()
    conn.close()
    print(f"loaded: {up:,} of {seen:,}")


if __name__ == "__main__":
    main()
