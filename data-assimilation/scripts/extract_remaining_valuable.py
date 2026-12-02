"""Stage the valuable Hope tables no other extract script covers (2026-12-01).

Found by scripts/inventory_dump.py: 95 tables with data were not extracted.
This stages the ones with clinical, financial, inventory or reference value.
Once staged as raw_hope_<table>, load_catalogs_and_archive.py sweeps each into
royan_hope_reference_archive (it archives every staged entity without a
dedicated loader), so nothing here is lost from the database dump.

Deliberately NOT staged - the authoritative list with reasons is
etl_policy.SKIPPED_TABLES (scripts/reconcile.py flags anything else). Summary:
  snomed_masters / snomed_mapping_masters / snomed_sct_hl7 - user: skip SNOMED
  pharmacy_masters, zips      - US pharmacy directory / US zip codes
  inboxes, outboxes           - internal staff messages; bodies are encrypted
                                ("U2FsdGVkX1..." = CryptoJS AES), unreadable
  audits, error_service_logs  - Hope's own system logs
  aros/acos/aros_acos, session/package/module permissions, linked_modules,
  widgets, user_dashboard_charts, configurations, opts, opt_tables,
  login_attempts, cake_sessions - Hope application internals (CakePHP ACL/UI)
  drug_dosageform_routes      - US vendor drug database (undecided; add here if wanted)

Usage: python scripts/extract_remaining_valuable.py
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from extractors.mysql_dump import parse_dump
from hope_paths import HOPE_DUMP_PATH as DUMP_PATH, hope_master_dump_path
from staging.sqlite_store import StagingStore

# db_drmnigeria tables
MAIN_TABLES = {
    # demographics master: 40 people are registered here with no `patients`
    # (visit) row - load_persons_only.py adds them as patients
    "persons",
    # patient activity / clinical history
    "new_crop_prescription",            # 543k e-prescriptions (drug, dose, route, frequency, doctor, visit)
    "orderset_other_categories",        # 43k per-patient orders placed from order sets
    "multiple_order_containts",         # order contents (drug sentences) per patient order
    "other_treatments",                 # chemo / radiation therapy records
    "patient_audits",
    "past_medical_records_28jan",
    "pregnancy_counts",
    # lab coding (LOINC) and specimen reference data
    "loinc_masters", "loinc_maps", "loinc_ln_hl7", "panel_mappings",
    "specimen_collection_options", "specimen_addictives", "specimen_rejections",
    "specimen_reject_reason_0490", "specimen_role", "specimen_condition_0493",
    "specimen_conditions", "specimen_action_code_0065", "specimen_actions",
    "hl7_laboratory_coded_observation", "hl7_units", "ucums",
    "observation_interpretation_0078", "observation_result_status_0085", "result_status_0123s",
    "hl7_v3_observation_method",
    # immunisation / clinical code sets
    "phvs_immunizationinformationsource", "phvs_vaccines_mvxs", "phvs_adminsroutes",
    "phvs_adminsites", "phvs_measureofunit", "phvs_icd9cms", "riskcategoryassesment_masters",
    "smoking_status_oncs",
    # pricing history and billing options
    "tariff_amount_logs", "tariff_amount_types", "settlement_billing_options",
    # inventory: returns and replacements
    "inventory_pharmacy_sales_returns", "inventory_pharmacy_sales_returns_details",
    "purchase_returns", "inventory_purchase_returns", "inventory_purchase_return_items",
    "ot_replaces", "ot_replace_details",
    # staff
    "hr_details", "staff_plans",
    # demographics lookups
    "religions", "races", "languages", "countries", "states", "cities", "districts",
}

# hope_master_nigeria tables (staged as hope_master_<table> to avoid clashing names)
MASTER_TABLES = {"icds", "currencies", "hospital_rates", "facilities", "facilities_new", "states", "cities",
                 "countries", "users", "roles", "initials", "languages",
                 "testmaster24", "testmaster25", "testmaster26"}


def _stage(store: StagingStore, data: dict, tables: set, prefix: str, run_id: str) -> int:
    total = 0
    for t in sorted(tables):
        rows = data.get(t, [])
        entity = f"{prefix}{t}"
        store.clear(entity)
        n = store.write(entity, rows, run_id=run_id)
        store.record_run(entity, "dump", n, run_id=run_id)
        total += n
        print(f"  {t:42} -> raw_{entity}: {n:,}")
    return total


def main() -> None:
    store = StagingStore()
    run_id = f"remaining_{int(time.time())}"

    print(f"Streaming {DUMP_PATH} for {len(MAIN_TABLES)} tables")
    t0 = time.time()
    data = parse_dump(DUMP_PATH, target_tables=MAIN_TABLES)
    print(f"Parse complete in {time.time() - t0:.0f}s")
    total = _stage(store, data, MAIN_TABLES, "hope_", run_id)
    del data

    master = hope_master_dump_path()
    if master:
        print(f"\nStreaming {master} for {len(MASTER_TABLES)} tables")
        data = parse_dump(master, target_tables=MASTER_TABLES)
        total += _stage(store, data, MASTER_TABLES, "hope_master_", run_id)
    else:
        print("\n(no hope_master_nigeria dump in data-dump/ - skipped ICD codes etc.)")

    print(f"\nTOTAL staged: {total:,} rows")


if __name__ == "__main__":
    main()
