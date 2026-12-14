"""Transform + load the 4 previously-empty entities (payments,
insurance_claims, dispensing, lab_results) from the tables staged by
extract_missing_entities.py.

Usage:
    python scripts/load_missing_entities.py --dry-run
    python scripts/load_missing_entities.py --execute
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from staging.sqlite_store import StagingStore
import transformers.dispensing as t_dispensing
import transformers.insurance_claims as t_insurance_claims
import transformers.lab_results as t_lab_results
import transformers.patients as t_patients
import transformers.payments as t_payments
from loaders.db_loader import (
    get_conn,
    load_dispensing,
    load_insurance_claims,
    load_lab_results,
    load_payments,
    log_run,
)


def _build_item_catalog(rows: list[dict]) -> dict[str, str]:
    catalog: dict[str, str] = {}
    for row in rows:
        raw = {k.lower(): v for k, v in row.items()}
        item_id = str(raw.get("id") or "").strip()
        if not item_id:
            continue
        name = (
            (raw.get("product_name") or "").strip()
            or (raw.get("name") or "").strip()
            or (raw.get("generic") or "").strip()
            or (raw.get("genericdrugname") or "").strip()
        )
        if name:
            catalog[item_id] = name
    return catalog


def _build_pid_canonical(store: StagingStore) -> dict[str, str]:
    """Hope keeps multiple patient rows per MRN (one per historical
    registration event); only the latest-per-MRN is loaded into
    royan_patients. Rows from other staged entities can carry any of
    those historical Hope patient ids, so they need remapping to the one
    canonical id that was actually loaded -- otherwise most direct
    patient_id lookups silently fail (confirmed: without this, only
    ~25% of payments resolved; with it, 99.999% do)."""
    # From royan_hope_patient_alias (DB) - the in-memory rebuild of all 379k
    # Hope patient rows was OOM-killed in the ETL container (see hope_ids.py).
    from hope_ids import canonical_pid_map
    return canonical_pid_map()


def _remap_patient_ids(rows: list[dict], pid_canonical: dict[str, str]) -> list[dict]:
    out = []
    for row in rows:
        old_val = str(row.get("patient_id") or "")
        canonical = pid_canonical.get(old_val)
        if canonical and canonical != old_val:
            row = {**row, "patient_id": canonical}
        out.append(row)
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--execute", action="store_true")
    parser.add_argument("--entities", help="comma list: payments,insurance_claims,dispensing,lab_results (default all)")
    args = parser.parse_args()
    dry_run = args.dry_run

    store = StagingStore()

    # One entity at a time - read, remap, transform, load, free. Holding all
    # five raw + transformed at once was OOM-killed in the 2.6 GB ETL
    # container (2026-12-02).
    import gc

    item_catalog = _build_item_catalog(store.read_latest_run("hope_pharmacy_catalog"))
    print(f"resolved {len(item_catalog)} drug names from catalog")
    pid_canonical = _build_pid_canonical(store)
    print(f"patient-id remap: {len(pid_canonical)} Hope ids -> {len(set(pid_canonical.values()))} patients")

    conn = None
    if not dry_run:
        from config import DATABASE_URL
        conn = get_conn(DATABASE_URL)
        print("Connected to PostgreSQL.")

    lab_seen: set = set()  # first-result-per-order must hold across chunks
    plan = [
        ("payments", "hope_payments", True, lambda raw: t_payments.transform(raw), load_payments),
        ("insurance_claims", "hope_claims", False, lambda raw: t_insurance_claims.transform(raw), load_insurance_claims),
        ("dispensing", "hope_dispensing_lines", False,
         lambda raw: t_dispensing.transform(raw, item_catalog=item_catalog), load_dispensing),
        ("lab_results", "hope_lab_results", True,
         lambda raw: t_lab_results.transform(raw, seen_order_ids=lab_seen), load_lab_results),
    ]
    only = set(args.entities.split(",")) if args.entities else None
    for entity, staged, remap, transform, loader in plan:
        if only and entity not in only:
            continue
        # Chunked (50k raw rows at a time): lab_results was OOM-killed whole
        # after payments + dispensing had run (2026-12-02).
        seen = upserted = raw_total = n_payloads = 0
        for raw in store.iter_latest_run(staged, chunk=50_000):
            raw_total += len(raw)
            if remap:
                raw = _remap_patient_ids(raw, pid_canonical)
            data = transform(raw)
            del raw
            n_payloads += len(data)
            s, u = loader(conn, data, dry_run=dry_run)
            seen += s
            upserted += u
            del data
            gc.collect()
        print(f"\n{entity}: {n_payloads} payloads ready ({raw_total} raw)")
        if conn and not dry_run:
            log_run(conn, entity, seen, upserted)
        print(f"  {entity}: {seen} seen, {upserted} {'would upsert' if dry_run else 'upserted'}", flush=True)

    if conn and not dry_run and (not only or "dispensing" in only):
        # A prescription sent again by a later load went back to 'pending'; it may already be dispensed here.
        with conn.cursor() as cur:
            cur.execute("""UPDATE royan_prescriptions p SET status = 'dispensed', dispensed_at = COALESCE(p.dispensed_at, d.at)
                           FROM (SELECT prescription_id, max(dispensed_at) AS at FROM royan_dispensing GROUP BY 1) d
                           WHERE d.prescription_id = p.id AND p.status = 'pending' AND p.external_source = 'hope'""")
            print(f"dispensed prescriptions put back to dispensed: {cur.rowcount}")
        conn.commit()
    if conn:
        conn.close()
    print("\nDone.")


if __name__ == "__main__":
    main()
