"""The old system's referral rebates in Roy's reports (client, 2 Jan 2027): its scans carry the doctor and the money
(deploy/load_old_rebates.sql), each counted once, those before the paid-before day shown as paid outside Roy, and the
lab rebate switched off in one go. The report says which days it covers."""
import datetime as dt
from pathlib import Path

from src.fin.db import ex, q1

from tests.hospital.conftest import uid

LOADER = Path(__file__).resolve().parents[3] / "deploy" / "load_old_rebates.sql"


def _setting(conn, key, value):
    ex(conn, "DELETE FROM royan_billing_settings WHERE key = %s", (key,))
    if value is not None:
        ex(conn, "INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)", (key, value))


def _hope_scan(conn, patient, hope_id, day, test="ULTRASOUND PELVIC"):
    return q1(conn, """INSERT INTO royan_radiology_orders (external_source, external_id, patient_id, test_name, status, ordered_at)
                       VALUES ('hope', %s, %s, %s, 'completed', %s) RETURNING id""", (hope_id, patient, test, f"{day} 10:00+00"))["id"]


def _load(conn, lines, before="2026-12-01"):
    """What load_old_rebates.sh does, without psql: the file's lines into the temporary table, then the rest of the SQL."""
    sql = LOADER.read_text(encoding="utf-8")
    head, rest = sql.split("COPY old_rebate FROM STDIN WITH (FORMAT csv, HEADER true);\n")
    ex(conn, head.split("BEGIN;\n", 1)[1].replace(" ON COMMIT DROP", ""))
    for x in lines:
        ex(conn, """INSERT INTO old_rebate VALUES (%(hope_order_id)s, %(doctor_id)s, %(first_name)s, '', %(last_name)s, '', '', %(bank_name)s,
                                                   %(account_name)s, %(account_number)s, 20, %(amount)s, %(paid)s, %(is_lab)s, %(order_day)s)""",
           {"bank_name": "", "account_name": "", "account_number": "", "is_lab": "0", **x})
    body = "\n".join(l for l in rest.splitlines() if not l.startswith("\\echo") and l.strip() != "COMMIT;")
    for stmt in body.replace(":'before'", f"'{before}'").replace(" ON COMMIT DROP", "").split(";\n"):
        if stmt.strip():
            ex(conn, stmt)
    ex(conn, "DROP TABLE old_rebate; DROP TABLE old_doc")


def test_old_rebates_load_count_once_and_switch_off_labs(conn, make):
    from src.routers import scancare_referrals as sr

    _setting(conn, "scancare_rebate_percent", "20")
    _setting(conn, "scancare_lab_rebate_percent", None)
    first, facility = f"DR{uid()}".upper(), f"CLINIC {uid()}".upper()
    # Roy already has the doctor (from the old list), with no bank details
    known = q1(conn, "INSERT INTO scancare_referrers (name, facility) VALUES (%s, %s) RETURNING id", (first, facility))["id"]
    p = make.patient()
    h1, h2, h3, h4 = (str(900000000 + int(uid(), 16) % 90000000 + i) for i in range(4))
    _hope_scan(conn, p, h1, "2026-11-20")
    _hope_scan(conn, p, h2, "2026-12-05")
    _hope_scan(conn, p, h3, "2026-12-12", test="Other")
    # h4 was booked in Roy too: the switch kept Roy's copy, so the old one is not in Roy any more
    lines = [{"hope_order_id": h1, "doctor_id": "d1" + uid(), "first_name": first, "last_name": facility, "amount": 10000, "paid": 10000,
              "order_day": "2026-11-20", "bank_name": "Bank", "account_name": "Dr", "account_number": "0123456789"},
             {"hope_order_id": h2, "amount": 15000, "paid": 15000, "order_day": "2026-12-05"},
             {"hope_order_id": h3, "amount": 5000, "paid": 5000, "order_day": "2026-12-12", "is_lab": "1"},
             {"hope_order_id": h4, "amount": 8000, "paid": 8000, "order_day": "2026-12-13"}]
    for x in lines[1:]:
        x.update({k: lines[0][k] for k in ("doctor_id", "first_name", "last_name", "bank_name", "account_name", "account_number")})
    _load(conn, lines)
    _load(conn, lines)                                    # loading again changes nothing

    ref = q1(conn, "SELECT * FROM scancare_referrers WHERE id = %s", (known,))
    assert ref["old_system_id"] == lines[0]["doctor_id"] and ref["account_number"] == "0123456789"
    assert q1(conn, "SELECT count(*) AS n FROM scancare_referrers WHERE upper(name) = %s", (first,))["n"] == 1

    out = sr.dues(date_from="2026-11-01", date_to="2026-12-31", user={"roles": ["admin"]})
    doc = next(d for d in out["doctors"] if d["referrer_id"] == known)
    assert doc["services"] == 3                           # h4 is Roy's copy's: not counted twice
    assert doc["total_rebate"] == 6000                    # 20% of 10,000 + 15,000 + 5,000
    assert doc["rebate_paid"] == 2000 and doc["rebate_paid_before_roy"] == 2000    # November: paid outside Roy
    assert doc["rebate_to_pay"] == 4000
    assert {l["rebate_status"] for l in doc["lines"]} == {"paid before Roy", "due"}
    assert [l["kind"] for l in doc["lines"] if l["test_name"] == "Other"] == ["lab"]
    c = out["covers"]
    assert c["from"] == dt.date(2026, 11, 1) and c["to"] == dt.date(2026, 12, 31)
    assert c["old_system"] == {"from": dt.date(2026, 11, 20), "to": dt.date(2026, 12, 12), "count": 3}
    assert c["paid_before"] == dt.date(2026, 12, 1)

    # nothing from before the paid-before day can be paid again
    due = sr._rows(conn, dt.date(2026, 11, 1), dt.date(2026, 12, 31), known, "doctor", unpaid_only=True)
    assert sorted(float(r["rebate"]) for r in due) == [1000.0, 3000.0]

    # the client says lab tests earn nothing: one switch
    _setting(conn, "scancare_lab_rebate_percent", "0")
    doc = next(d for d in sr.dues(date_from="2026-12-01", date_to="2026-12-31", user={"roles": ["admin"]})["doctors"] if d["referrer_id"] == known)
    assert doc["total_rebate"] == 3000 and doc["lab_paid"] == 5000
