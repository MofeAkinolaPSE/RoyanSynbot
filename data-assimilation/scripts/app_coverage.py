"""Which tables does the app read, and are they populated?

Uses the app as the guide for "is the data in": every royan_* / fin_* / hms_*
table that the backend code (backend/src, backend/app.py) references is
listed with its exact row count, the number of backend files that use it,
and the loader(s) in data-assimilation/ that write it.

Empty + referenced by many files + no loader  => a page that will show nothing.

Usage (from data-assimilation/, host or ETL container):
    python scripts/app_coverage.py [--out scan_reports/app_coverage.md]
"""
from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT.parent
sys.path.insert(0, str(ROOT))

import psycopg2  # noqa: E402

from config import DATABASE_URL  # noqa: E402

PREFIXES = ("royan_", "fin_", "hms_")


def code_refs(paths, tables) -> dict:
    pat = re.compile(r"\b(" + "|".join(re.escape(t) for t in sorted(tables, key=len, reverse=True)) + r")\b")
    refs = defaultdict(set)
    for base in paths:
        files = [base] if base.is_file() else base.rglob("*.py")
        for f in files:
            if any(p in f.parts for p in (".venv", "tests", "node_modules", "__pycache__")):
                continue
            try:
                txt = f.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            for m in set(pat.findall(txt)):
                refs[m].add(str(f.relative_to(REPO)))
    return refs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out")
    args = ap.parse_args()

    conn = psycopg2.connect(DATABASE_URL)
    cur = conn.cursor()
    cur.execute("""SELECT table_name FROM information_schema.tables
                   WHERE table_schema='public' AND table_type='BASE TABLE'""")
    tables = [t for (t,) in cur.fetchall() if t.startswith(PREFIXES)]
    counts = {}
    for t in tables:
        cur.execute(f'SELECT COUNT(*) FROM "{t}"')
        counts[t] = cur.fetchone()[0]
    conn.close()

    app = code_refs([REPO / "backend" / "src", REPO / "backend" / "app.py"], tables)
    etl = code_refs([ROOT / "loaders", ROOT / "scripts", ROOT / "transformers", ROOT / "pipeline.py",
                     REPO / "backend" / "src" / "fin" / "sage_import.py",
                     REPO / "backend" / "src" / "fin" / "hope_charges.py",
                     REPO / "backend" / "src" / "fin" / "hope_history.py",
                     REPO / "backend" / "scripts"], tables)

    used = sorted((t for t in tables if app.get(t)), key=lambda t: (counts[t] > 0, -len(app[t]), t))
    empty = [t for t in used if counts[t] == 0]
    lines = [
        "# App coverage",
        "",
        f"- app-referenced tables: {len(used)}  |  populated: {len(used) - len(empty)}  |  EMPTY: {len(empty)}",
        "",
        "| table | rows | app files | loaded by |",
        "|---|---:|---:|---|",
    ]
    for t in used:
        loaders = sorted({Path(p).stem for p in etl.get(t, set())})
        lines.append(f"| {t} | {counts[t]:,} | {len(app[t])} | {', '.join(loaders[:4]) or '-'} |")
    text = "\n".join(lines)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"wrote {args.out}")
    print("\n".join(lines[:3]))


if __name__ == "__main__":
    main()
