"""Put the patients' home addresses from Hope on their profiles (client, 18 Dec 2026: the import never carried them).

The file (hospital number, address) is patient data: it is handed over by itself and never kept with the code.

    docker compose exec -T backend python scripts/load_patient_addresses.py < patient_addresses.csv

Matched by hospital number. Only an EMPTY address is filled, so anything the front desk typed stays. Safe to run again.
"""
import csv
import io
import os
import sys

import psycopg2
from psycopg2.extras import execute_values

rows = [(r["mrn"].strip(), r["address"].strip()) for r in csv.DictReader(io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8-sig"))
        if (r.get("mrn") or "").strip() and (r.get("address") or "").strip()]
if not rows:
    sys.exit("No addresses in the file.")
conn = psycopg2.connect(os.environ["DATABASE_URL"])
with conn, conn.cursor() as cur:
    cur.execute("CREATE TEMP TABLE _addr (mrn text, address text) ON COMMIT DROP")
    execute_values(cur, "INSERT INTO _addr VALUES %s", rows, page_size=5000)
    cur.execute("""UPDATE royan_patients p SET address = a.address FROM (SELECT DISTINCT ON (mrn) mrn, address FROM _addr ORDER BY mrn) a
                    WHERE a.mrn = p.mrn AND COALESCE(trim(p.address), '') = ''""")
    filled = cur.rowcount
    cur.execute("SELECT count(*), count(NULLIF(trim(address), '')) FROM royan_patients")
    total, have = cur.fetchone()
print(f"{filled} addresses filled. {have} of {total} patients now have one.")
