"""Run the whole Hope dump -> Royan ETL in dependency order (resumable).

Meant to run inside the royan-etl container (see run_etl.ps1) so each DB
round-trip is ~0.3 ms instead of ~2.3 ms from Windows.

    python run_full_etl.py                 # run every step not yet OK
    python run_full_etl.py --from load_notes
    python run_full_etl.py --only load_notes load_vitals
    python run_full_etl.py --list
    python run_full_etl.py --redo          # ignore previous OK status

Each step logs to logs/etl/<NN>_<step>.log; logs/etl/status.json records
OK / FAILED / duration so a re-run resumes where it stopped. A failed step
does not stop the run - later independent steps still run; fix and re-run
with --only.

The Sage finance import and the backend's Hope finance/inventory loaders run
in the backend image afterwards (run_etl.ps1 -Finance).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOG_DIR = Path(os.environ.get("ETL_LOG_DIR") or ROOT / "logs" / "etl")  # run_etl.ps1 -LogDir
STATUS = LOG_DIR / "status.json"
PY = sys.executable
SELF_MTIME = Path(__file__).stat().st_mtime

sys.path.insert(0, str(ROOT))
from hope_paths import HOPE_DUMP_PATH  # noqa: E402

# ── Phase 1: core entities via pipeline.py (patients loaded separately first) ──
# "hmo" removed 2026-12-02: its source is Hope's bundled US payer list
# (insurance_companies), not Royan's payers - see etl_policy.SKIPPED_TABLES.
PIPELINE_ENTITIES = ["patients", "appointments", "admissions", "patient_insurance",
                     "lab", "pharmacy", "billing", "radiology", "theatre", "operations"]

# ── Phase 2: stage everything else (one dump pass each) ──────────────────────
EXTRACTS = [
    "extract_staff", "extract_tariff_standards", "extract_hmo_corporate",
    "extract_missing_entities", "extract_notes", "extract_shift_notes",
    "extract_lab_hl7_results", "extract_locations_radiology_templates",
    "extract_inventory_remainder", "extract_pharmacy_pricing",
    "extract_phase_a_reference_data", "extract_phase_a2_audit_findings",
    "extract_phase_a3_audit_findings", "extract_final_sweep",
    "extract_phase_d_pricing_identity", "stage_fin_tables_from_hopefull",
    "extract_remaining_valuable",
]

# ── Phase 3: reference data & templates (no patient dependency) ──────────────
REFERENCE_LOADS = [
    "load_persons_only",   # people registered in `persons` with no visit row
    # load_tariff_pricing is NOT here: it needs royan_hmos (load_hmo), the
    # radiology catalog (load_catalogs_and_archive) and the service catalog
    # that migration 197 derives - so it runs after replay_data_migrations.
    "load_staff", "load_tariff_catalog", "load_lab_catalog",
    "load_pharmacy_catalog", "load_pharmacy_item_rates", "load_diagnosis_catalog",
    "load_icd10_codes", "load_allergen_catalog",
    # templates: exam (ROS/PE), SOAP note + doctor templates, radiology report
    # templates (all scans), order sets, smart phrases
    "load_exam_templates", "load_note_templates", "load_radiology_report_templates",
    "load_order_sets", "load_smart_phrases",
]

# ── Phase 4: patient-linked history ──────────────────────────────────────────
HISTORY_LOADS = [
    "load_hmo", "load_patient_insurance", "load_missing_entities", "load_lab_hl7_results",
    "load_radiology_orders", "load_radiology_results",
    # doctors' notes, nursing notes, ward/ICU progress notes, ICU flowsheet
    "load_notes", "load_nursing_notes", "load_progress_notes", "load_nursing_flowsheet",
    "load_vitals", "load_immunisation", "load_discharge_records", "load_ward_stay_history",
    "load_billing_archive", "load_phase_a3", "load_purchase_batches", "load_purchase_order_batches",
    # LAST: archives every staged Hope table without a dedicated loader
    "load_note_diagnoses", "load_catalogs_and_archive",
]


def steps() -> list[tuple[str, list[str]]]:
    out: list[tuple[str, list[str]]] = []
    for e in PIPELINE_ENTITIES:
        out.append((f"pipeline_{e}", [PY, "pipeline.py", "--source", "dump", "--file", HOPE_DUMP_PATH,
                                      "--entity", e, "--mode", "full"]))
        if e == "patients":
            # every Hope patients.id -> royan_patients row; without it child
            # records on a non-canonical registration id are silently skipped
            out.append(("build_patient_alias", [PY, "scripts/build_patient_alias.py"]))
    # row count of every table in the dump(s): the reference reconcile.py checks against
    out.append(("inventory_dump", [PY, "scripts/inventory_dump.py", "--json", "scan_reports/dump_inventory.json",
                                   "--out", "scan_reports/dump_coverage.md"]))
    out += [(s, [PY, f"scripts/{s}.py"]) for s in EXTRACTS]
    out += [(s, [PY, f"scripts/{s}.py", "--execute"]) for s in REFERENCE_LOADS + HISTORY_LOADS]
    # ── Phase 5: finishing passes ──
    out += [
        ("backfill_dispensing_formulary", [PY, "scripts/backfill_dispensing_formulary.py", "--execute"]),
        # after the step above (it writes dispensed_by back to a placeholder), before run_enrichment (it matches names to HR)
        ("load_staff_names", [PY, "scripts/load_staff_names.py", "--execute"]),
        ("run_enrichment", [PY, "scripts/run_enrichment.py"]),
        # run_gold_etl retired 2026-12-02: loaders/gold_etl.py targets a schema
        # that no longer exists (royan_encounters.admitted_at, triage_started_at,
        # lab is_abnormal, ON CONFLICT keys missing on fact_*), it only loads
        # one day, and nothing in backend/src reads fact_* tables. Rewrite it
        # against the live schema before re-adding.
        # LAST: every Hope table with rows must be staged in full or skipped by
        # etl_policy - fails the step otherwise (scan_reports/reconciliation.md)
        ("reconcile", [PY, "scripts/reconcile.py"]),
    ]
    return out


_LOW = re.compile(r"Low yield: (.+)")
_SEEN_UP = [
    re.compile(r"seen=([\d,]+)\s+upserted=([\d,]+)"),
    re.compile(r"([\d,]+)\s+seen,\s+([\d,]+)\s+(?:upserted|loaded|inserted)"),
]


def yield_problems(text: str) -> list[str]:
    """A step can exit 0 and still drop most of its rows (2026-12-01:
    appointments wrote 33,236 of 286,827). Read the step's own numbers."""
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)  # structlog colours split the key=value pairs
    out = [m.group(1).strip() for m in _LOW.finditer(text)]
    # loaders.check_yield prints "!! <name>: 0 of 21,335 rows written -- LOAD FAILED"
    for m in re.finditer(r"!! (\S+): ([\d,]+ of [\d,]+ rows written[^\n/]*)", text):
        out.append(f"{m.group(1)} {m.group(2).strip()}")
    for pat in _SEEN_UP:
        for m in pat.finditer(text):
            seen, up = (int(x.replace(",", "")) for x in m.groups())
            if seen >= 100 and up < 0.5 * seen:
                msg = f"{up:,} of {seen:,} written ({up / seen:.0%})"
                if not any(msg in o for o in out):
                    out.append(msg)
    # pipeline.py skips an entity whose source table it cannot find, and exits 0
    for m in re.finditer(r"entity\.skipped\W+.*?entity\W*=\W*(\w+).*?reason\W*=\W*(\w+)", text):
        out.append(f"entity {m.group(1)} skipped ({m.group(2)}) - loaded nothing")
    if "Traceback (most recent call last)" in text:
        out.append("traceback in output although the step exited 0")
    return out


def load_status() -> dict:
    try:
        return json.loads(STATUS.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_status(st: dict, name: str) -> None:
    """Write only this step's entry, merged into what's on disk, so a side run
    (run_etl.ps1 -Step) and the main run never erase each other's entries."""
    disk = load_status()
    disk[name] = st[name]
    tmp = STATUS.with_suffix(".tmp")
    tmp.write_text(json.dumps(disk, indent=2), encoding="utf-8")
    os.replace(tmp, STATUS)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="start")
    ap.add_argument("--only", nargs="+")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--redo", action="store_true")
    args = ap.parse_args()

    all_steps = steps()
    names = [n for n, _ in all_steps]
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    st = load_status()

    if args.list:
        for i, n in enumerate(names, 1):
            print(f"{i:02d} {n:40} {st.get(n, {}).get('status', '-')}")
        return

    for bad in (args.only or []) + ([args.start] if args.start else []):
        if bad not in names:
            sys.exit(f"unknown step {bad!r}; see --list")

    started = args.start is None
    t_all = time.time()
    for i, (name, cmd) in enumerate(all_steps, 1):
        if args.start and name == args.start:
            started = True
        if not started or (args.only and name not in args.only):
            continue
        # REVIEW = finished but flagged; it stays flagged until re-run with --only
        if not args.redo and not args.only and st.get(name, {}).get("status") in ("OK", "REVIEW"):
            continue
        log = LOG_DIR / f"{i:02d}_{name}.log"
        print(f"[{dt.datetime.now():%H:%M:%S}] {i:02d}/{len(all_steps)} {name} ...", flush=True)
        st[name] = {"status": "RUNNING", "started": dt.datetime.now().isoformat(timespec="seconds"), "log": log.name}
        save_status(st, name)
        t0 = time.time()
        with open(log, "w", encoding="utf-8") as fh:
            rc = subprocess.run(cmd, cwd=ROOT, stdout=fh, stderr=subprocess.STDOUT).returncode
        dur = round(time.time() - t0)
        text = log.read_text(encoding="utf-8", errors="replace")
        problems = yield_problems(text) if rc == 0 else []
        status = "FAILED" if rc != 0 else ("REVIEW" if problems else "OK")
        st[name].update(status=status, exit_code=rc, seconds=dur)
        if problems:
            st[name]["review"] = "; ".join(problems)[:500]
        else:
            st[name].pop("review", None)
        save_status(st, name)
        tail = text.strip().splitlines()[-3:]
        print(f"           -> {status} in {dur}s | " + " / ".join(t[:120] for t in tail), flush=True)
        if problems:
            print(f"           !! REVIEW: {st[name]['review']}", flush=True)

        # Pick up steps added to this file while the run is going (fixes join the
        # run in progress): re-exec; status.json makes it resume where it is.
        if not args.only and Path(__file__).stat().st_mtime > SELF_MTIME:
            print("           (run_full_etl.py changed - reloading step list)", flush=True)
            os.execv(sys.executable, [sys.executable, __file__] + [a for a in sys.argv[1:] if a != "--redo"])

    failed = [n for n in names if st.get(n, {}).get("status") == "FAILED"]
    review = [n for n in names if st.get(n, {}).get("status") == "REVIEW"]
    print(f"\nDone in {round((time.time() - t_all) / 60)} min. Failed: {failed or 'none'}. Review: {review or 'none'}")


if __name__ == "__main__":
    main()
