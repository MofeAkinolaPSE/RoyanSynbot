"""Inventory every table in a Hope MySQL dump and show which ones our ETL covers.

One streaming pass, nothing held in memory: row counts are taken by counting
tuples on each extended-INSERT line ("),(" separators + 1), which is exact for
mysqldump output except in the rare case a string value contains "),(".

Coverage = the table is a TARGET_TABLES / ENTITY_MAP key of some extract_* /
stage_* script, or a TABLE_HINTS source of pipeline.py.

Usage (from data-assimilation/):
    .venv\\Scripts\\python.exe scripts\\inventory_dump.py [dump.sql ...] [--out report.md]
Default dump: newest db_drmnigeria-*.sql in data-dump/ (see hope_paths.py).
"""
from __future__ import annotations

import argparse
import importlib.util
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

def _open(path: str):
    import gzip
    if path.endswith(".gz"):
        return gzip.open(path, "rt", encoding="utf-8", errors="replace")
    return open(path, "rt", encoding="utf-8", errors="replace")


_INSERT = re.compile(r"INSERT\s+INTO\s+[`\"]?(\w+)[`\"]?", re.IGNORECASE)
_CREATE = re.compile(r"CREATE\s+TABLE\s+[`\"]?(\w+)[`\"]?", re.IGNORECASE)


def count_rows(path: str) -> dict:
    counts: dict = {}
    with _open(path) as fh:
        for line in fh:
            if line.startswith("INSERT"):
                m = _INSERT.match(line)
                if m:
                    t = m.group(1).lower()
                    counts[t] = counts.get(t, 0) + line.count("),(") + 1
            elif line.startswith("CREATE TABLE"):
                m = _CREATE.match(line)
                if m:
                    counts.setdefault(m.group(1).lower(), 0)
    return counts


def coverage() -> dict:
    cov: dict = defaultdict(set)
    from transformers.field_maps import TABLE_HINTS
    for entity, tables in TABLE_HINTS.items():
        for t in tables:
            cov[t.lower()].add(f"pipeline:{entity}")
    for f in sorted((ROOT / "scripts").glob("*.py")):
        if not f.name.startswith(("extract_", "stage_")):
            continue
        spec = importlib.util.spec_from_file_location(f"_inv_{f.stem}", f)
        mod = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(mod)  # main() is __main__-guarded in every one
        except Exception as exc:  # a missing dump path etc. must not hide the rest
            print(f"  (could not import {f.name}: {exc})", file=sys.stderr)
            continue
        names = set(getattr(mod, "TARGET_TABLES", set()) or set())
        names |= set((getattr(mod, "ENTITY_MAP", {}) or {}).keys())
        for t in names:
            cov[t.lower()].add(f.stem)
    return cov


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("dumps", nargs="*")
    ap.add_argument("--out")
    ap.add_argument("--json", help="also write {dump_name: {table: rows}} here (read by reconcile.py)")
    args = ap.parse_args()
    if not args.dumps:
        from hope_paths import HOPE_DUMP_PATH, hope_master_dump_path
        args.dumps = [HOPE_DUMP_PATH] + ([hope_master_dump_path()] if hope_master_dump_path() else [])

    cov = coverage()
    lines = []
    all_counts = {}
    for d in args.dumps:
        counts = count_rows(d)
        all_counts[Path(d).name] = counts
        nonempty = {t: n for t, n in counts.items() if n}
        covered = {t: n for t, n in nonempty.items() if t in cov}
        missing = {t: n for t, n in nonempty.items() if t not in cov}
        lines += [
            f"# {Path(d).name}",
            "",
            f"- tables: {len(counts)}  |  with data: {len(nonempty)}  |  empty: {len(counts) - len(nonempty)}",
            f"- with data AND extracted: {len(covered)} ({sum(covered.values()):,} rows)",
            f"- with data, NOT extracted: {len(missing)} ({sum(missing.values()):,} rows)",
            "",
            "## Not extracted (largest first)",
            "",
            "| table | rows |",
            "|---|---:|",
        ]
        lines += [f"| {t} | {n:,} |" for t, n in sorted(missing.items(), key=lambda x: -x[1])]
        lines += ["", "## Extracted", "", "| table | rows | by |", "|---|---:|---|"]
        lines += [f"| {t} | {n:,} | {', '.join(sorted(cov[t]))} |"
                  for t, n in sorted(covered.items(), key=lambda x: -x[1])]
        lines.append("")
    text = "\n".join(lines)
    if args.json:
        import json
        Path(args.json).write_text(json.dumps(all_counts, indent=1), encoding="utf-8")
        print(f"wrote {args.json}")
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"wrote {args.out}")
    print("\n".join(l for l in lines if l.startswith(("#", "- "))))


if __name__ == "__main__":
    main()
