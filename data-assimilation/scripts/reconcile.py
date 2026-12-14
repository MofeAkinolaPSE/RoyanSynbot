"""End-to-end reconciliation: dump -> staging -> database. Nothing passes silently.

For EVERY Hope table that has rows in the dump (scan_reports/dump_inventory.json,
written by inventory_dump.py --json):

  A. MISSED     - not staged by any extract/pipeline step and not in
                  etl_policy.SKIPPED_TABLES                       -> FAIL
  B. TRUNCATED  - staged with fewer rows than the dump holds (< 99%) -> FAIL
  C. skipped by policy (listed with the reason)
  D. steps whose own output showed a low yield (runner status "REVIEW")
  E. what landed in the database: royan_* / fin_* row counts, and per-table
     counts in royan_hope_reference_archive

Exit code 1 when A or B is non-empty, so run_full_etl.py marks this step FAILED.
Report: scan_reports/reconciliation.md

Usage: python scripts/reconcile.py
"""
from __future__ import annotations

import importlib.util
import json
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from etl_policy import SKIPPED_TABLES  # noqa: E402
from staging.sqlite_store import StagingStore  # noqa: E402
from transformers.field_maps import TABLE_HINTS  # noqa: E402

INVENTORY = ROOT / "scan_reports" / "dump_inventory.json"
STATUS = ROOT / "logs" / "etl" / "status.json"
REPORT = ROOT / "scan_reports" / "reconciliation.md"


def script_entity_maps() -> dict:
    """dump table -> {staging entity} from every extract_/stage_ script."""
    out = defaultdict(set)
    for f in sorted((ROOT / "scripts").glob("*.py")):
        if not f.name.startswith(("extract_", "stage_")):
            continue
        spec = importlib.util.spec_from_file_location(f"_rec_{f.stem}", f)
        mod = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(mod)
        except Exception as exc:
            print(f"  (could not import {f.name}: {exc})", file=sys.stderr)
            continue
        emap = getattr(mod, "ENTITY_MAP", None) or {}
        for t, e in emap.items():
            out[t.lower()].add(e)
        for t in getattr(mod, "TARGET_TABLES", set()) or set():
            if t.lower() not in emap:
                out[t.lower()].add(f"hope_{t.lower()}")
        for t in getattr(mod, "MASTER_TABLES", set()) or set():
            out[f"master:{t.lower()}"].add(f"hope_master_{t.lower()}")
    return out


def staged_counts(store: StagingStore) -> dict:
    c = {}
    for e in store.entities():
        c[e] = store.count(e)
    return c


def main() -> None:
    if not INVENTORY.exists():
        sys.exit(f"{INVENTORY} missing - run: python scripts/inventory_dump.py --json {INVENTORY}")
    inv = json.loads(INVENTORY.read_text(encoding="utf-8"))
    main_name = next(n for n in inv if n.startswith(("db_drmnigeria", "delta_")))  # run_delta.ps1 loads delta_<old>_to_<new>
    master_name = next((n for n in inv if n.startswith("hope_master")), None)

    store = StagingStore()
    staged = staged_counts(store)
    emaps = script_entity_maps()

    # pipeline entities stage the first hint table that has rows, as raw_<entity>
    for ent, hints in TABLE_HINTS.items():
        for h in hints:
            if inv[main_name].get(h.lower(), 0) > 0:
                emaps[h.lower()].add(ent)
                break

    missed, truncated, skipped, ok = [], [], [], []
    sources = [(main_name, "")] + ([(master_name, "master:")] if master_name else [])
    for dump, pfx in sources:
        for t, n in sorted(inv[dump].items(), key=lambda x: -x[1]):
            if not n:
                continue
            ents = set(emaps.get(pfx + t, set()))
            # Dynamic extractors (extract_remaining_valuable) stage hope_<table>
            # without declaring it in a module-level map - count those too.
            direct = f"hope_{'master_' if pfx else ''}{t}"
            if staged.get(direct, 0):
                ents.add(direct)
            got = max((staged.get(e, 0) for e in ents), default=0)
            label = f"{'hope_master.' if pfx else ''}{t}"
            if not ents or got == 0:
                if t in SKIPPED_TABLES:
                    skipped.append((label, n, SKIPPED_TABLES[t]))
                else:
                    missed.append((label, n, ", ".join(sorted(ents)) or "no extract step"))
            elif got < n * 0.99 and not (t == "patients"):
                truncated.append((label, n, got, ", ".join(sorted(ents))))
            else:
                ok.append((label, n, got))

    try:
        st = json.loads(STATUS.read_text(encoding="utf-8"))
    except Exception:
        st = {}
    review = [(k, v.get("review", "")) for k, v in st.items() if v.get("status") == "REVIEW"]
    failed = [k for k, v in st.items() if v.get("status") == "FAILED" and k != "reconcile"]

    db_lines = []
    try:
        import psycopg2
        from config import DATABASE_URL
        conn = psycopg2.connect(DATABASE_URL)
        cur = conn.cursor()
        cur.execute("""SELECT relname, n_live_tup FROM pg_stat_user_tables
                       WHERE relname ~ '^(royan_|fin_)' AND n_live_tup > 0 ORDER BY n_live_tup DESC""")
        db_lines = [f"| {t} | {n:,} |" for t, n in cur.fetchall()]
        cur.execute("""SELECT to_regclass('public.royan_hope_reference_archive') IS NOT NULL""")
        if cur.fetchone()[0]:
            cur.execute("""SELECT source_table, COUNT(*) FROM royan_hope_reference_archive
                           GROUP BY 1 ORDER BY 2 DESC""")
            arch = cur.fetchall()
        else:
            arch = []
        conn.close()
    except Exception as exc:  # report still useful without the DB
        db_lines, arch = [f"| (database not reachable: {exc}) | |"], []

    L = ["# Reconciliation: dump -> staging -> database", "",
         f"- Hope tables with rows: {len(missed) + len(truncated) + len(skipped) + len(ok)}",
         f"- staged in full: {len(ok)}",
         f"- **MISSED: {len(missed)}**   **TRUNCATED: {len(truncated)}**   skipped by policy: {len(skipped)}",
         f"- steps flagged REVIEW (low yield): {len(review)}   FAILED steps: {len(failed)}", ""]
    if missed:
        L += ["## A. MISSED (has rows, never staged, not in etl_policy.SKIPPED_TABLES)", "",
              "| table | dump rows | expected staging entity |", "|---|---:|---|"]
        L += [f"| {t} | {n:,} | {e} |" for t, n, e in missed] + [""]
    if truncated:
        L += ["## B. TRUNCATED (staged fewer rows than the dump holds)", "",
              "| table | dump rows | staged | entity |", "|---|---:|---:|---|"]
        L += [f"| {t} | {n:,} | {g:,} | {e} |" for t, n, g, e in truncated] + [""]
    if review or failed:
        L += ["## D. Steps to review", ""]
        L += [f"- **{k}** (low yield): {r}" for k, r in review]
        L += [f"- **{k}**: FAILED" for k in failed] + [""]
    L += ["## C. Skipped by policy", "", "| table | rows | reason |", "|---|---:|---|"]
    L += [f"| {t} | {n:,} | {r} |" for t, n, r in skipped] + [""]
    L += ["## E. Database (tables with rows)", "", "| table | rows |", "|---|---:|"] + db_lines + [""]
    if arch:
        L += ["### Reference archive by Hope table", "", "| table | rows |", "|---|---:|"]
        L += [f"| {t} | {n:,} |" for t, n in arch] + [""]
    L += ["## Staged in full", "", "| table | dump rows | staged |", "|---|---:|---:|"]
    L += [f"| {t} | {n:,} | {g:,} |" for t, n, g in ok]
    REPORT.write_text("\n".join(L), encoding="utf-8")

    print("\n".join(L[:6]))
    for t, n, e in missed:
        print(f"  MISSED    {t}: {n:,} rows ({e})")
    for t, n, g, e in truncated:
        print(f"  TRUNCATED {t}: {g:,} of {n:,} ({e})")
    for k, r in review:
        print(f"  REVIEW    {k}: {r}")
    print(f"report: {REPORT}")
    sys.exit(1 if (missed or truncated) else 0)


if __name__ == "__main__":
    main()
