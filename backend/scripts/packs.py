#!/usr/bin/env python3
"""Data packs from the command line (29 Dec 2026, src/services/packs.py).

    python scripts/packs.py list                         the packs this version ships, and what is installed
    python scripts/packs.py check <pack>                 what installing would add, update and keep (changes nothing)
    python scripts/packs.py install <pack>               install or update it
    python scripts/packs.py export <list> <file.json> [--where "SQL filter"]
                                                         write one list from this database as a pack file

A new client: run new_client_db.py, then install the packs it needs, then load its own data (the ETL), then dump.
Making a pack: export each list from a database that has it, put the files in src/packs/<key>/ with a pack.json.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))


def main() -> int:
    ap = argparse.ArgumentParser(description="Data packs: list, check, install, export.")
    ap.add_argument("action", choices=("list", "check", "install", "export"))
    ap.add_argument("name", nargs="?", help="the pack (check, install) or the list (export)")
    ap.add_argument("file", nargs="?", help="export: the file to write")
    ap.add_argument("--where", help="export: an SQL filter on the list's table")
    a = ap.parse_args()

    from src.fin.db import tx
    from src.services import packs

    try:
        if a.action == "list":
            with tx() as conn:
                for p in packs.listing(conn)["packs"]:
                    got = p["installed"]
                    state = f"installed {got['version']}" if got else "not installed"
                    print(f"{p['key']}  {p['version']}  ({state})  {p['name']}")
                    for l in p["lists"]:
                        print(f"    {l['label']}: {l['rows']} rows")
            return 0
        if not a.name:
            ap.error("name the pack or the list")
        if a.action in ("check", "install"):
            with tx() as conn:
                out = packs.install(conn, a.name, who="scripts/packs.py", dry_run=a.action == "check")
            print(("Would do" if out["dry_run"] else "Done") + f": {a.name} {out['version']}")
            for name, c in out["lists"].items():
                print(f"    {packs.LISTS[name]['label']}: {c['added']} added, {c['updated']} updated, {c['same']} already the same, "
                      f"{c['kept']} kept as the hospital has them")
            return 0
        if not a.file:
            ap.error("export needs the file to write")
        with tx() as conn:
            rows = packs.export(conn, a.name, a.where)
        pathlib.Path(a.file).write_text(json.dumps(rows, indent=1, ensure_ascii=False, default=str) + "\n", encoding="utf-8")
        print(f"Wrote {len(rows)} rows of {packs.LISTS[a.name]['label']} to {a.file}")
        return 0
    except packs.PackError as e:
        print(f"Stopped: {e}")
        return 2


if __name__ == "__main__":
    sys.exit(main())
