"""Roy fixes (client, 2 Jan 2027): Roy proposes a named fix with its preview; only an admin or the Roy fixes right runs
it, once, and only if the record is still as previewed; some can be undone."""
import pytest
from fastapi import HTTPException

from src.fin.db import q1
from src.services import roy_fixes as RF

from .conftest import uid


def _named(conn, make):
    p = make.patient()
    letters = lambda: "".join(chr(97 + ord(c) % 26) for c in uid()[:8])
    first, last = ("fix" + letters()).upper(), ("roy" + letters()).upper()
    q1(conn, "UPDATE royan_patients SET first_name = %s, last_name = %s WHERE id = %s RETURNING id", (first, last, p))
    return p, f"{first} {last}"


def _rx(conn, visit, patient, is_open=False):
    return q1(conn, """INSERT INTO royan_prescriptions (encounter_id, patient_id, drug_name, quantity, unit, status, dosage, frequency, prescribed_by, is_open)
                       VALUES (%s, %s, %s, 10, 'tabs', 'pending', '1 tab', 'daily', 'test', %s) RETURNING id""",
              (visit, patient, "FOLIC ACID " + uid(), is_open))["id"]


def test_roy_offers_make_outpatient_to_an_admin_only_and_it_runs_once(conn, make):
    p, name = _named(conn, make)
    visit = make.visit(p, kind="inpatient", status="pharmacy_dispensing")
    question = f"{name} is showing admitted at the pharmacy but she is not on the ward"
    assert RF.suggest_from_question(question, make.user(("pharmacist",))) == []

    admin = make.user(("admin",))
    cards = RF.suggest_from_question(question, admin)
    card = next(c for c in cards if c["fix_key"] == "make_outpatient")
    assert "Inpatient → Outpatient" in card["changes"][0] and name.split()[0] in card["target"].upper()
    assert RF.suggest_from_question(question, admin)[0]["id"] == card["id"]          # the same proposal, not a new one

    done = RF.confirm(card["id"], admin)
    assert done["status"] == "done"
    assert q1(conn, "SELECT encounter_type FROM royan_encounters WHERE id = %s", (visit,))["encounter_type"] == "outpatient"
    with pytest.raises(HTTPException) as e:
        RF.confirm(card["id"], admin)
    assert e.value.status_code == 409


def test_a_fix_stops_when_the_record_changed_since_the_preview(conn, make):
    p, _ = _named(conn, make)
    visit = make.visit(p, kind="inpatient", status="consulting")
    fixer = make.user(("matron", "roy_fixer"))
    card = RF.propose("make_outpatient", {"encounter_id": visit}, fixer, "test")
    q1(conn, "INSERT INTO royan_admission_requests (encounter_id, patient_id, requested_by, urgency, reason) VALUES (%s, %s, 'dr', 'routine', 't') RETURNING id",
       (visit, p))
    with pytest.raises(HTTPException) as e:
        RF.confirm(card["id"], fixer)
    assert e.value.status_code == 409 and "changed" in e.value.detail
    again = RF.confirm(card["id"], fixer)                   # the new preview, confirmed
    assert again["status"] == "done"
    assert q1(conn, "SELECT status FROM royan_admission_requests WHERE encounter_id = %s", (visit,))["status"] == "cancelled"


def test_a_ward_prescription_off_the_ward_becomes_a_one_off_and_can_be_undone(conn, make):
    p, name = _named(conn, make)
    anc = make.visit(p, kind="maternity", status="pharmacy_dispensing")
    rx = _rx(conn, anc, p, is_open=True)
    admin = make.user(("admin",))
    card = next(c for c in RF.suggest_from_question(f"{name} cannot sign the claims form", admin) if c["fix_key"] == "ward_rx_one_off")
    done = RF.confirm(card["id"], admin)
    assert done["undoable"] and q1(conn, "SELECT is_open FROM royan_prescriptions WHERE id = %s", (rx,))["is_open"] is False
    undone = RF.undo(card["id"], admin, "testing undo")
    assert undone["status"] == "undone" and q1(conn, "SELECT is_open FROM royan_prescriptions WHERE id = %s", (rx,))["is_open"] is True
    with pytest.raises(HTTPException):
        RF.undo(card["id"], admin, "again")


def test_a_stale_admission_request_is_cancelled_and_put_back_by_undo(conn, make):
    p, _ = _named(conn, make)
    visit = make.visit(p, kind="outpatient", status="discharged")
    req = q1(conn, """INSERT INTO royan_admission_requests (encounter_id, patient_id, requested_by, urgency, reason, requested_at)
                      VALUES (%s, %s, 'dr', 'routine', 't', now() - interval '3 days') RETURNING id""", (visit, p))["id"]
    admin = make.user(("admin",))
    card = RF.propose("cancel_admission_request", {"request_id": req}, admin)
    RF.confirm(card["id"], admin)
    assert q1(conn, "SELECT status FROM royan_admission_requests WHERE id = %s", (req,))["status"] == "cancelled"
    RF.undo(card["id"], admin, "the nurse is giving the bed")
    assert q1(conn, "SELECT status FROM royan_admission_requests WHERE id = %s", (req,))["status"] == "pending"


def test_suggest_only_and_who_may_fix(conn, make):
    p, _ = _named(conn, make)
    visit = make.visit(p, kind="inpatient")
    admin, fixer = make.user(("admin",)), make.user(("nurse", "roy_fixer"))
    with pytest.raises(HTTPException) as e:
        RF.propose("make_outpatient", {"encounter_id": visit}, make.user(("nurse",)))
    assert e.value.status_code == 403
    with pytest.raises(HTTPException) as e:
        RF.set_mode("off", fixer)                            # the right confirms fixes; only an admin sets the mode
    assert e.value.status_code == 403
    RF.set_mode("suggest", admin)
    card = RF.propose("make_outpatient", {"encounter_id": visit}, fixer)
    with pytest.raises(HTTPException) as e:
        RF.confirm(card["id"], admin)
    assert e.value.status_code == 409 and "suggest" in e.value.detail
    RF.set_mode("off", admin)
    with pytest.raises(HTTPException):
        RF.propose("make_outpatient", {"encounter_id": visit}, admin)
    RF.set_mode("on", admin)
    assert card["id"] in [c["id"] for c in RF.overview(admin)["waiting"]]


def test_a_visit_in_a_bed_is_never_made_outpatient(conn, make):
    p, _ = _named(conn, make)
    stay = make.visit(p, kind="inpatient", status="admitted")
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                VALUES (%s, '3', 'occupied', %s, %s, now()) RETURNING id""", (w, stay, p))
    with pytest.raises(HTTPException) as e:
        RF.propose("make_outpatient", {"encounter_id": stay}, make.user(("admin",)))
    assert e.value.status_code == 409 and "bed" in e.value.detail
