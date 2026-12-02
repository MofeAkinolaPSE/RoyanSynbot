"""Link imported Hope lab orders to the person who ordered them (re-runnable).

Same problem and rule as link_slot_doctors.py: Hope stored the orderer as its
numeric user id (e.g. "410"), imported as royan_lab_orders.ordered_by, so
screens showed a number. Each code is resolved to a name through Hope's users
table (staging copy) and matched to an HR record (royan_staff, titles and word
order ignored). Writes:

    ordered_by     the real name instead of the number
    ordered_by_id  the HR record, when exactly one staff member matches

Only rows whose ordered_by is still a bare number are touched, so a re-run
never overwrites names entered through the app.

    python scripts/link_lab_order_doctors.py --staging /staging/hope_staging.db [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("JWT_SECRET", "link-lab-order-doctors-script-not-used-for-auth-0")

import psycopg2  # noqa: E402
from psycopg2.extras import RealDictCursor  # noqa: E402

from src.services.staff_onboarding import _name_score  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--staging", required=True)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    lite = sqlite3.connect(f"file:{a.staging}?mode=ro", uri=True)
    users = {}
    for (raw,) in lite.execute("SELECT data FROM raw_hope_users"):
        u = json.loads(raw)
        users[str(u["id"])] = " ".join(x for x in (u.get("first_name"), u.get("last_name")) if x).strip()

    pg = psycopg2.connect(os.environ["DATABASE_URL"])
    pg.autocommit = False
    cur = pg.cursor(cursor_factory=RealDictCursor)
    cur.execute("""SELECT trim(ordered_by) AS code, COUNT(*) AS n FROM royan_lab_orders
                   WHERE ordered_by ~ '^\\s*[0-9]+\\s*$' GROUP BY 1""")
    codes = cur.fetchall()
    cur.execute("SELECT id::text AS id, full_name FROM royan_staff WHERE quarantined_at IS NULL")
    staff_rows = cur.fetchall()

    linked = named = unknown = 0
    report = []
    for c in codes:
        name = users.get(c["code"])
        if not name:
            unknown += c["n"]
            report.append((c["code"], c["n"], "-", "no Hope user with this id"))
            continue
        scored = sorted(((_name_score(name, s["full_name"]), s) for s in staff_rows), key=lambda x: -x[0])
        best = [s for sc, s in scored if sc >= 0.85 and sc == scored[0][0]] if scored else []
        sid = best[0]["id"] if len(best) == 1 else None
        if sid:
            linked += c["n"]
        else:
            named += c["n"]
        report.append((c["code"], c["n"], name, best[0]["full_name"] if sid else ("ambiguous" if len(best) > 1 else "not in HR")))
        if not a.dry_run:
            cur.execute("""UPDATE royan_lab_orders SET ordered_by=%s,
                                  ordered_by_id=COALESCE(ordered_by_id, %s::uuid)
                           WHERE trim(ordered_by)=%s""", (name, sid, c["code"]))
    for r in sorted(report, key=lambda r: -r[1])[:40]:
        print(f"{r[0]:>6} {r[1]:>7}  {r[2][:30]:<30} -> {r[3]}")
    print(f"\nlab orders linked to an HR record: {linked:,} | named but not linked: {named:,} | unknown code: {unknown:,}")
    if a.dry_run:
        pg.rollback()
        print("dry run - nothing written")
    else:
        pg.commit()
        print("written")


if __name__ == "__main__":
    main()
