#!/usr/bin/env python3
"""A blank database for a new client (29 Dec 2026).

Run once on the new client's own empty database, before its data (the consultants' ETL) goes in:

    python scripts/new_client_db.py --name "Grace Specialist Hospital" --short Grace [--assistant Ada] --yes

It applies every migration, then takes out what is Royan's own (its other companies, rooms and beds, Hope's lists,
prices, the Scancare rebate) and names the main company after the client. The first admin is created as usual
from ADMIN_EMAIL / ADMIN_PASSWORD when the backend starts, and that admin sees the setup checklist on first sign-in.

It refuses a database that already holds patients, encounters, bills or journals, so it can never change a
hospital that is running. Without --yes it only says what it would do.
"""
from __future__ import annotations

import argparse
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))


def main() -> int:
    ap = argparse.ArgumentParser(description="Make a blank database for a new client.")
    ap.add_argument("--name", required=True, help="The client's full name, as its papers print it")
    ap.add_argument("--short", required=True, help="A short name, e.g. Grace")
    ap.add_argument("--assistant", help="The assistant's name, if not Roy")
    ap.add_argument("--yes", action="store_true", help="Do it (without this, only check and say what would happen)")
    a = ap.parse_args()

    print("Applying the migrations...")
    if subprocess.call([sys.executable, str(HERE / "apply_migrations.py")]) != 0:
        print("The migrations failed; nothing else was changed.")
        return 1

    from src.fin.db import tx
    from src.services import client_setup

    with tx() as conn:
        found = client_setup.in_use(conn)
    if found:
        print("Stopped: this database is in use (" + ", ".join(found) + "). A blank start is only for a new, empty database.")
        return 2
    if not a.yes:
        print(f"Checked: the database is empty. Run again with --yes to set it up for {a.name}.")
        return 0
    try:
        with tx() as conn:
            out = client_setup.make_blank(conn, a.name, a.short, a.assistant)
    except client_setup.SetupError as e:
        print(f"Stopped: {e}")
        return 2
    print(f"Done: the main company ({out['company']}) is now {out['name']}.")
    for label, n in out["removed"].items():
        if n:
            print(f"  {label}: {n}")
    print("Next: start the backend with ADMIN_EMAIL and ADMIN_PASSWORD set, sign in, and follow the setup checklist.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
