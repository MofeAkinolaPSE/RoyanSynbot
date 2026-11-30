"""Refresh royan_dispensing from the latest complete extract (hopefull.sql.gz).

The standard ETL never wired dispensing correctly in --from-staging mode (it points the
'dispensing' entity at raw_pharmacy, the SALE HEADER, which has no drug/qty/batch, so it emits 0).
The real per-line table is Hope's `pharmacy_sales_bill_details`, which transformers/dispensing.py
already knows how to map. This script feeds that table (and the pharmacy_items catalog for drug
names) straight into the tested transform + load_dispensing, so dispensing comes current through
the dump's cut-off (26 Oct 2026) instead of being stuck at the January migration.

load_dispensing links each line to its parent prescription (royan_prescriptions.external_id =
pharmacy_sales_bill_id, already refreshed through Oct) and to its formulary row
(royan_drug_formulary.external_id = item_id) — the formulary link is what the bin card reads.

Usage: DATABASE_URL=... python scripts/refresh_dispensing_from_hopefull.py [--dry-run]
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import psycopg2

import transformers.dispensing as t_dispensing
from extractors.mysql_dump import parse_dump
from loaders.db_loader import load_dispensing

DUMP_PATH = str(Path(__file__).resolve().parent.parent / "datadump" / "latestdata" / "hopefull.sql.gz")
NAME_FIELDS = ("item_name", "name", "product_name", "generic_name", "brand_name", "description")


def main() -> None:
    dry = "--dry-run" in sys.argv
    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        print("ERROR: set DATABASE_URL")
        sys.exit(1)
    if not Path(DUMP_PATH).exists():
        print(f"ERROR: dump not found at {DUMP_PATH}")
        sys.exit(1)

    print(f"Streaming {DUMP_PATH} for pharmacy_sales_bill_details + pharmacy_items ...")
    t0 = time.time()
    data = parse_dump(DUMP_PATH, target_tables={"pharmacy_sales_bill_details", "pharmacy_items"})
    print(f"Parse complete in {time.time() - t0:.0f}s")

    lines = data.get("pharmacy_sales_bill_details", [])
    items = data.get("pharmacy_items", [])
    print(f"  pharmacy_sales_bill_details: {len(lines):,} lines")
    print(f"  pharmacy_items:              {len(items):,} catalog rows")

    catalog = {}
    for it in items:
        r = {k.lower(): v for k, v in it.items()}
        name = next((r[f] for f in NAME_FIELDS if r.get(f)), None)
        if r.get("id") is not None and name:
            catalog[str(r["id"])] = str(name)
    print(f"  item catalog: {len(catalog):,} names")

    rows = t_dispensing.transform(lines, item_catalog=catalog)
    print(f"  transformed: {len(rows):,} dispensing payloads ready")

    conn = psycopg2.connect(dsn)
    try:
        seen, upserted = load_dispensing(conn, rows, dry_run=dry)
        if dry:
            conn.rollback()
            print(f"DRY RUN — rolled back. dispensing: {seen:,} seen, {upserted:,} would upsert")
        else:
            conn.commit()
            print(f"dispensing: {seen:,} seen, {upserted:,} upserted  (committed)")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
