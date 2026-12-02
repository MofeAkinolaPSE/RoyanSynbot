"""Load Hope's ICD-10 code list (hope_master_nigeria.icds, 8,620 codes) into
royan_icd10_codes - the table the app's diagnosis search reads, which no
loader filled before (found by scripts/app_coverage.py, 2026-12-01).

Reads raw_hope_master_icds, staged by extract_remaining_valuable.py.
Deleted codes (is_deleted=1) are skipped. Upserts on code, so re-running is safe.

Usage:
    python scripts/load_icd10_codes.py --dry-run
    python scripts/load_icd10_codes.py --execute
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from staging.sqlite_store import StagingStore

# ICD-10 chapters by code range (first letter + two digits).
CHAPTERS = [
    ("A00", "B99", "Certain infectious and parasitic diseases"),
    ("C00", "D48", "Neoplasms"),
    ("D50", "D89", "Diseases of the blood and immune mechanism"),
    ("E00", "E90", "Endocrine, nutritional and metabolic diseases"),
    ("F00", "F99", "Mental and behavioural disorders"),
    ("G00", "G99", "Diseases of the nervous system"),
    ("H00", "H59", "Diseases of the eye and adnexa"),
    ("H60", "H95", "Diseases of the ear and mastoid process"),
    ("I00", "I99", "Diseases of the circulatory system"),
    ("J00", "J99", "Diseases of the respiratory system"),
    ("K00", "K93", "Diseases of the digestive system"),
    ("L00", "L99", "Diseases of the skin and subcutaneous tissue"),
    ("M00", "M99", "Diseases of the musculoskeletal system and connective tissue"),
    ("N00", "N99", "Diseases of the genitourinary system"),
    ("O00", "O99", "Pregnancy, childbirth and the puerperium"),
    ("P00", "P96", "Certain conditions originating in the perinatal period"),
    ("Q00", "Q99", "Congenital malformations and chromosomal abnormalities"),
    ("R00", "R99", "Symptoms, signs and abnormal findings, not elsewhere classified"),
    ("S00", "T98", "Injury, poisoning and other consequences of external causes"),
    ("V01", "Y98", "External causes of morbidity and mortality"),
    ("Z00", "Z99", "Factors influencing health status and contact with health services"),
    ("U00", "U99", "Codes for special purposes"),
]


def chapter(code: str) -> str | None:
    head = code[:3].upper()
    for lo, hi, name in CHAPTERS:
        if lo <= head <= hi:
            return name
    return None


def transform(rows):
    out = {}
    for r in rows:
        if str(r.get("is_deleted") or "0") == "1":
            continue
        code = (r.get("icd_code") or "").strip()
        desc = (r.get("description") or "").strip()
        if not code or not desc:
            continue
        out[code] = (code, desc, chapter(code))  # last one wins on duplicate codes
    return list(out.values())


def main() -> None:
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--execute", action="store_true")
    args = ap.parse_args()

    rows = StagingStore().read_latest_run("hope_master_icds")
    payload = transform(rows)
    print(f"icds staged: {len(rows):,}  ->  codes to load: {len(payload):,}")
    if not payload:
        sys.exit("nothing staged - run scripts/extract_remaining_valuable.py first")
    if args.dry_run:
        for p in payload[:5]:
            print("  ", p)
        return

    import psycopg2
    from psycopg2.extras import execute_values
    from config import DATABASE_URL

    conn = psycopg2.connect(DATABASE_URL)
    with conn, conn.cursor() as cur:
        execute_values(cur, """
            INSERT INTO royan_icd10_codes (code, description, category) VALUES %s
            ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description,
                                             category = EXCLUDED.category""", payload, page_size=2000)
        cur.execute("SELECT COUNT(*) FROM royan_icd10_codes")
        print(f"royan_icd10_codes now: {cur.fetchone()[0]:,}")
    conn.close()


if __name__ == "__main__":
    main()
