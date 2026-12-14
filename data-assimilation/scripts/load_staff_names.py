"""Who wrote, prescribed, dispensed, billed or received it - by name.

Hope keeps a staff number (users.id) on each record. The other loaders wrote that number, 'hope_ingest' or nothing, so a
note had no writer and a payment was "received by 472". This puts the person's name there. Only those placeholders are
replaced, so it can run again after every load.

    python scripts/load_staff_names.py --dry-run
    python scripts/load_staff_names.py --execute
"""
from __future__ import annotations

import argparse
import io
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from loaders.db_loader import get_conn, log_run
from staging.sqlite_store import StagingStore

# our column already holds Hope's staff number
BY_NUMBER = [("royan_vitals", "recorded_by"), ("royan_payments", "received_by"), ("royan_radiology_orders", "ordered_by"),
             ("royan_lab_orders", "ordered_by"), ("royan_operations_events", "performed_by"), ("royan_immunisation", "administered_by"),
             ("royan_medication_administration", "performed_by"), ("royan_discount_requests", "requested_by")]

# Hope's table, its staff columns (first one filled wins), how its id appears in our external_id, our table and column
BY_RECORD = [
    ("notes", ("signed_by", "created_by"), "", "royan_encounter_notes", "author_name"),
    ("progresstbls", ("seen_by",), "", "royan_encounter_notes", "author_name"),
    ("shift_notes", ("seen_by",), "shift_note:", "royan_encounter_notes", "author_name"),
    ("nurse_notes", ("seen_by",), "nurse_note:", "royan_encounter_notes", "author_name"),
    ("patient_profiles", ("created_by",), "patient_profile:", "royan_encounter_notes", "author_name"),
    # royan_prescriptions holds Hope's pharmacy_sales_bills and royan_billing its service_bills (staged as "billing"), NOT
    # new_crop_prescription and billings: those are numbered separately, and using them put other people's names here (12 Dec).
    ("pharmacy_sales_bills", ("doctor_id",), "", "royan_prescriptions", "prescribed_by"),
    ("note_diagnosis", ("created_by",), "", "royan_clinical_diagnoses", "diagnosed_by"),
    ("billing", ("created_by",), "", "royan_billing", "billed_by"),
]
PLACEHOLDER = "(t.{c} IS NULL OR t.{c} = 'hope_ingest' OR t.{c} ~ '^[0-9]+$')"


def who(row: dict, cols) -> str | None:
    return next((str(row[c]) for c in cols if str(row.get(c) or "0") != "0"), None)


def main() -> None:
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--execute", action="store_true")
    ap.add_argument("--redo", action="store_true", help="first put the names on prescriptions and bills back to the placeholder "
                    "(needs staging of a FULL dump: only staged rows get a name again)")
    args = ap.parse_args()

    store = StagingStore()

    def rows(table):
        for part in store.iter_latest_run(table if table == "billing" else f"hope_{table}", chunk=20_000):
            yield from part

    names = {}
    for u in rows("users"):
        name = re.sub(r"\s+", " ", f"{u.get('first_name') or ''} {u.get('last_name') or ''}").strip()
        if name:
            names[str(u["id"])] = name
    print(f"{len(names)} Hope staff names")

    from config import DATABASE_URL
    conn = get_conn(DATABASE_URL)
    cur = conn.cursor()
    cur.execute("SET jit = off")
    cur.execute("CREATE TEMP TABLE s_name (id text PRIMARY KEY, name text)")
    cur.executemany("INSERT INTO s_name VALUES (%s, %s)", list(names.items()))
    total = 0

    def update(table, col, source, join, label):
        nonlocal total
        cur.execute(f"UPDATE {table} t SET {col} = n.name FROM {source} WHERE t.external_source = 'hope' AND {join} "
                    f"AND {PLACEHOLDER.format(c=col)}")
        total += cur.rowcount
        print(f"  {label:44} {cur.rowcount:>9,}")
        conn.rollback() if args.dry_run else None

    def stage(pairs):
        cur.execute("CREATE TEMP TABLE IF NOT EXISTS s_who (ext text, staff text)")
        cur.execute("TRUNCATE s_who")
        buf = io.StringIO()
        for ext, staff in pairs:
            buf.write(f"{ext}\t{staff}\n")
        buf.seek(0)
        cur.copy_expert("COPY s_who FROM STDIN", buf)
        cur.execute("ANALYZE s_who")

    if args.redo:
        cur.execute("UPDATE royan_prescriptions SET prescribed_by = 'hope_ingest', prescribed_by_id = NULL WHERE external_source = 'hope'")
        cur.execute("UPDATE royan_billing SET billed_by = 'hope_ingest' WHERE external_source = 'hope'")
    conn.rollback() if args.dry_run else conn.commit()
    for table, cols, prefix, target, col in BY_RECORD:
        # notes and progresstbls both use the bare number as external_id: tell them apart by the note's type
        more = {"notes": " AND t.note_type <> 'progress'", "progresstbls": " AND t.note_type = 'progress'"}.get(table, "")
        stage((prefix + str(r["id"]), w) for r in rows(table) if (w := who(r, cols)) in names)
        update(target, col, "s_who s JOIN s_name n ON n.id = s.staff", "t.external_id = s.ext" + more, f"{target}.{col} < {table}")
        conn.commit()

    # a dispensed line carries no one; the pharmacy bill it is on does
    bill = {str(r["id"]): who(r, ("created_by",)) for r in rows("pharmacy_sales_bills")}
    stage((str(r["id"]), w) for r in rows("dispensing_lines") if (w := bill.get(str(r.get("pharmacy_sales_bill_id")))) in names)
    update("royan_dispensing", "dispensed_by", "s_who s JOIN s_name n ON n.id = s.staff", "t.external_id = s.ext",
           "royan_dispensing.dispensed_by < sales bills")
    conn.commit()

    # a lab result line carries no one either; its result was authenticated by someone: a:1:{i:0;s:3:"177";}
    signed = {}
    for r in rows("lab_results"):
        found = re.findall(r's:\d+:\\*"(\d+)', str(r.get("authenticated_by") or ""))
        if found:
            signed[str(r["id"])] = found[-1]
    stage((str(r["id"]), w) for r in rows("lab_hl7_results") if (w := signed.get(str(r.get("laboratory_result_id")))) in names)
    update("royan_lab_results", "resulted_by", "s_who s JOIN s_name n ON n.id = s.staff", "t.external_id = s.ext",
           "royan_lab_results.resulted_by < lab results")
    conn.commit()

    stage({str(r["radiology_test_order_id"]): w for r in rows("radiology_results") if (w := who(r, ("user_id",))) in names}.items())
    update("royan_radiology_orders", "radiologist_id", "s_who s JOIN s_name n ON n.id = s.staff",
           "t.external_id = s.ext AND t.report IS NOT NULL", "royan_radiology_orders.radiologist_id < results")
    conn.commit()

    for table, col in BY_NUMBER:
        update(table, col, "s_name n", f"t.{col} = n.id", f"{table}.{col}")
        conn.commit()

    if not args.dry_run:
        log_run(conn, "staff_names", total, total)
    conn.close()
    print(f"staff_names: {total:,} seen, {total:,} upserted")


if __name__ == "__main__":
    main()
