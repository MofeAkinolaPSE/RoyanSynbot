"""Roy fixes, stage 2 (client, 2 Jan 2027): Roy's checks find problems, prepare the fix, tell the admins, close what is
fixed, and send a morning summary once a day."""
import datetime as dt

from src.fin.db import q1
from src.services import roy_checks as RC
from src.services import roy_fixes as RF

from .conftest import uid


def _problem(conn, check, subject):
    return q1(conn, "SELECT * FROM royan_roy_problems WHERE check_key = %s AND subject = %s ORDER BY id DESC LIMIT 1", (check, subject))


def test_a_visit_marked_inpatient_is_found_its_fix_prepared_and_closed_when_fixed(conn, make):
    p = make.patient()
    visit = make.visit(p, kind="inpatient", status="consulting")
    admin = make.user(("admin",))
    out = RC.run()
    assert out["new"] >= 1
    prob = _problem(conn, "not_admitted", f"encounter:{visit}")
    assert prob and prob["resolved_at"] is None and prob["fix_id"]
    fix = q1(conn, "SELECT * FROM royan_roy_fixes WHERE id = %s", (prob["fix_id"],))
    assert fix["via"] == "check" and fix["fix_key"] == "make_outpatient" and fix["status"] == "proposed"
    told = q1(conn, "SELECT title FROM staff_notifications WHERE user_id::text = %s ORDER BY id DESC LIMIT 1", (admin["sub"],))
    assert told and told["title"].startswith("Roy found")
    page = RF.overview(admin)
    assert any(x["id"] == prob["id"] and x["fix"]["id"] == fix["id"] for x in page["problems"])
    assert fix["id"] not in [w["id"] for w in page["waiting"]]          # shown on its problem, not twice

    RC.run()                                                             # the same problem, the same fix: nothing new
    assert _problem(conn, "not_admitted", f"encounter:{visit}")["fix_id"] == fix["id"]

    RF.confirm(fix["id"], admin)
    RC.run()
    closed = _problem(conn, "not_admitted", f"encounter:{visit}")
    assert closed["resolved_at"] is not None and closed["resolved_how"] == "fixed"


def test_not_now_is_not_prepared_again_and_a_ward_drug_off_the_ward_is_found(conn, make):
    p = make.patient()
    anc = make.visit(p, kind="maternity", status="pharmacy_dispensing")
    rx = q1(conn, """INSERT INTO royan_prescriptions (encounter_id, patient_id, drug_name, quantity, unit, status, dosage, frequency, prescribed_by, is_open)
                     VALUES (%s, %s, %s, 10, 'tabs', 'pending', '1 tab', 'daily', 'test', true) RETURNING id""", (anc, p, "FERROUS " + uid()))["id"]
    admin = make.user(("admin",))
    RC.run()
    prob = _problem(conn, "ward_rx_off_ward", f"prescription:{rx}")
    assert prob and prob["fix_id"]
    RF.reject(prob["fix_id"], admin)
    RC.run()
    assert _problem(conn, "ward_rx_off_ward", f"prescription:{rx}")["fix_id"] == prob["fix_id"]      # not prepared again
    assert q1(conn, "SELECT count(*) AS n FROM royan_roy_fixes WHERE params->>'prescription_id' = %s", (str(rx),))["n"] == 1


def test_the_chat_lists_the_problems_for_an_admin_only(conn, make):
    p = make.patient()
    make.visit(p, kind="inpatient", status="consulting")
    RC.run()
    note, cards = RC.for_chat("Roy, are there any problems today?", make.user(("admin",)))
    assert "problem(s) open" in note and "Marked inpatient, no bed" in note and cards
    assert RC.for_chat("Roy, are there any problems today?", make.user(("nurse",))) == ("", [])
    assert RC.for_chat("how many patients are waiting?", make.user(("admin",))) == ("", [])


def test_the_morning_summary_comes_once_a_day_from_half_past_seven(conn, make):
    admin = make.user(("admin",))
    q1(conn, "DELETE FROM royan_billing_settings WHERE key = %s RETURNING key", (RC.SUMMARY_KEY,))
    early = dt.datetime(2027, 1, 3, 6, 0, tzinfo=dt.timezone.utc)        # 07:00 in Lagos
    assert RC.morning_summary(early) is False
    later = dt.datetime(2027, 1, 3, 7, 0, tzinfo=dt.timezone.utc)        # 08:00 in Lagos
    assert RC.morning_summary(later) is True
    assert RC.morning_summary(later + dt.timedelta(hours=3)) is False
    told = q1(conn, "SELECT title FROM staff_notifications WHERE user_id::text = %s ORDER BY id DESC LIMIT 1", (admin["sub"],))
    assert told["title"].startswith("Roy's morning check")


def test_checks_run_every_half_hour(conn, make):
    now = dt.datetime.now(dt.timezone.utc)
    q1(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
                RETURNING key""", (RC.LAST_RUN_KEY, (now - dt.timedelta(minutes=10)).isoformat()))
    assert "new" not in RC.tick(now)
    assert "new" in RC.tick(now + dt.timedelta(minutes=25))
