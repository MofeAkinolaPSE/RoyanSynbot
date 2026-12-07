"""Restore patients' mobile numbers from Hope (item 4.5).

The go-live import filled royan_patients.phone for only 674 of 67,381 patients; Hope's `persons` table has a mobile for
66,376. Without them bulk SMS reaches almost nobody. This reads `persons` straight out of the Hope MySQL dump, matches
each person to the patient by MRN (persons.patient_uid = royan_patients.mrn) and, only where the patient has no phone and
the first names agree, writes the Hope mobile in Hope's format ("(080) 312-34567"). A phone already in the app is never
overwritten. Every change is recorded in royan_patient_contact_backfill (undo: --undo).

    python scripts/backfill_hope_patient_phones.py /path/to/db_drmnigeria-YYYY-MM-DD.sql [--dry-run]
    python scripts/backfill_hope_patient_phones.py --undo

The dump can also be a file holding only the persons INSERT lines.
"""
from __future__ import annotations

import os
import re
import sys

import psycopg2
import psycopg2.extras

SOURCE = "hope_persons_mobile"
COLS = {"first": 5, "uid": 17, "mobile": 45}      # positions in Hope's persons table


def _tuples(line: str):
    i = line.index("VALUES ") + 7
    n = len(line)
    while i < n:
        if line[i] != "(":
            i += 1
            continue
        i += 1
        row, cur, quoted = [], [], False
        while True:
            c = line[i]
            if quoted:
                if c == "\\":
                    nx = line[i + 1]
                    cur.append({"n": "\n", "r": "\r", "t": "\t", "0": ""}.get(nx, nx))
                    i += 2
                    continue
                if c == "'":
                    if line[i + 1] == "'":
                        cur.append("'")
                        i += 2
                        continue
                    quoted = False
                    i += 1
                    continue
                cur.append(c)
                i += 1
                continue
            if c == "'":
                quoted = True
                i += 1
                continue
            if c in ",)":
                v = "".join(cur)
                row.append(None if v == "NULL" else v)
                cur = []
                i += 1
                if c == ")":
                    break
                continue
            cur.append(c)
            i += 1
        yield row


def persons(path: str):
    seen = False
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if line.startswith("INSERT INTO `persons` "):
                seen = True
                for r in _tuples(line):
                    yield (r[COLS["uid"]] or "").strip().upper(), (r[COLS["first"]] or "").strip(), (r[COLS["mobile"]] or "").strip()
            elif seen and line.startswith("INSERT INTO "):
                break                                      # persons is one block in the dump; stop reading the rest


def main() -> None:
    conn = psycopg2.connect(os.environ["DATABASE_URL"])
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    if "--undo" in sys.argv:
        cur.execute(f"""UPDATE royan_patients p SET phone = b.old_value FROM royan_patient_contact_backfill b
                        WHERE b.patient_id = p.id AND b.field = 'phone' AND b.source = %s AND p.phone = b.new_value""", (SOURCE,))
        print("restored", cur.rowcount)
        cur.execute("DELETE FROM royan_patient_contact_backfill WHERE source = %s", (SOURCE,))
        conn.commit()
        return
    path = sys.argv[1]
    dry = "--dry-run" in sys.argv
    cur.execute("SELECT id, upper(btrim(mrn)) AS mrn, first_name, phone FROM royan_patients")
    by_mrn = {r["mrn"]: r for r in cur.fetchall() if r["mrn"]}
    stats = {"hope_rows": 0, "with_mobile": 0, "no_patient": 0, "has_phone": 0, "name_differs": 0, "not_a_mobile": 0, "filled": 0}
    changes = []
    for uid, first, mobile in persons(path):
        stats["hope_rows"] += 1
        if not mobile:
            continue
        stats["with_mobile"] += 1
        p = by_mrn.get(uid)
        if not p:
            stats["no_patient"] += 1
            continue
        if (p["phone"] or "").strip():
            stats["has_phone"] += 1
            continue
        if (p["first_name"] or "").strip().lower() != first.lower():
            stats["name_differs"] += 1
            continue
        digits = re.sub(r"\D", "", mobile)
        if not (len(digits) == 11 and digits[0] == "0" and digits[1] in "789") and not (len(digits) == 13 and digits.startswith("234")):
            stats["not_a_mobile"] += 1
            continue
        changes.append((p["id"], mobile[:20]))
    stats["filled"] = len(changes)
    print(stats)
    if dry or not changes:
        print("dry run - nothing written" if dry else "nothing to do")
        return
    psycopg2.extras.execute_values(cur, """
        WITH v(id, phone) AS (VALUES %s),
             upd AS (UPDATE royan_patients p SET phone = v.phone, updated_at = now() FROM v
                     WHERE p.id = v.id AND coalesce(btrim(p.phone), '') = '' RETURNING p.id, v.phone)
        INSERT INTO royan_patient_contact_backfill (patient_id, field, old_value, new_value, source)
        SELECT id, 'phone', NULL, phone, '""" + SOURCE + "' FROM upd", changes, page_size=5000)
    conn.commit()
    cur.execute("SELECT count(*) AS n FROM royan_patient_contact_backfill WHERE source = %s", (SOURCE,))
    print("recorded", cur.fetchone()["n"])


if __name__ == "__main__":
    main()
