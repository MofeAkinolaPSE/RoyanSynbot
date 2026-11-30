"""Stage the clinical result tables from the latest complete extract
(hopefull.sql.gz) so the existing lab/radiology loaders can bring them
current. Like dispensing, these were frozen at the January migration:
royan_lab_results and royan_radiology_orders both stop at ~2026-01-24 on the
hope side because the refresh ETL never re-ran their (staging-fed) loaders.

Run ONE group at a time so peak memory stays bounded to a single big table's
worth of rows (laboratory_hl7_results alone is ~1M rows). Each group does its
own full-dump parse (~20 min) and writes the raw rows straight into the
StagingStore under the entity names the existing scripts already read:

  --group lab        laboratory_hl7_results -> raw_hope_lab_hl7_results
                     laboratory_parameters  -> raw_hope_lab_parameters
       then: python scripts/load_lab_hl7_results.py --execute

  --group radiology  radiology_test_orders  -> raw_hope_radiology_test_orders
                     radiology_results      -> raw_hope_radiology_results
                     patients               -> raw_patients   (for the
                         canonical patient-id remap in load_radiology_orders)
       then: python scripts/load_radiology_orders.py --execute
             python scripts/load_radiology_results.py --execute   (AFTER orders)

All three loaders are idempotent: lab_hl7 and radiology_orders upsert on
(external_source, external_id); radiology_results is UPDATE-shaped on the
already-loaded orders. Safe to re-run. A full DB backup exists at
synbot_before_refresh_20261027.dump.

Usage: DATABASE_URL=... python scripts/stage_clinical_refresh_from_hopefull.py --group lab|radiology
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from extractors.mysql_dump import parse_dump
from staging.sqlite_store import StagingStore

DUMP_PATH = str(Path(__file__).resolve().parent.parent / "datadump" / "latestdata" / "hopefull.sql.gz")

# group -> {hope dump table: staging entity name}
GROUPS = {
    "lab": {
        "laboratory_hl7_results": "hope_lab_hl7_results",
        "laboratory_parameters":  "hope_lab_parameters",
    },
    "radiology": {
        "radiology_test_orders": "hope_radiology_test_orders",
        "radiology_results":     "hope_radiology_results",
        "patients":              "patients",
    },
}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--group", required=True, choices=sorted(GROUPS))
    args = ap.parse_args()

    if not Path(DUMP_PATH).exists():
        print(f"ERROR: dump not found at {DUMP_PATH}")
        sys.exit(1)

    entity_map = GROUPS[args.group]
    targets = set(entity_map)
    print(f"[{args.group}] streaming {DUMP_PATH} for {sorted(targets)} ...")
    t0 = time.time()
    data = parse_dump(DUMP_PATH, target_tables=targets)
    print(f"[{args.group}] parse complete in {time.time() - t0:.0f}s")

    store = StagingStore()
    run_id = f"{args.group}_refresh_{int(time.time())}"
    for hope_table, entity in entity_map.items():
        rows = data.get(hope_table, [])
        store.clear(entity)
        count = store.write(entity, rows, run_id=run_id)
        store.record_run(entity, "hopefull", count, run_id=run_id)
        print(f"  {hope_table:28} -> raw_{entity:28} {count:>9,} rows staged")

    print(f"[{args.group}] staging done. run_id={run_id}")


if __name__ == "__main__":
    main()
