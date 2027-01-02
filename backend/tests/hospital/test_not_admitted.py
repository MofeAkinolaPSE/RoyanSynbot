"""Admitted means in a bed (client, 2 Jan 2027): two outpatients showed Admitted at the pharmacy, their visits opened as
Inpatient with no bed, and their drugs held off the cashier's bills. Such a visit can be put back to outpatient."""
import pytest
from fastapi import HTTPException

from src.fin.db import q1
from src.routers import queue_clinical  # noqa: F401  (loads queue_admissions in order)
from src.routers import pharmacy_dispensing as PD
from src.routers.queue_admissions import BackToOutpatient, back_to_outpatient

from .conftest import uid


def _rx(conn, visit, patient):
    return dict(q1(conn, """INSERT INTO royan_prescriptions (encounter_id, patient_id, drug_name, quantity, status, dosage, frequency, prescribed_by)
                            VALUES (%s, %s, %s, 1, 'pending', '1 tab', 'daily', 'test') RETURNING id, encounter_id, patient_id""",
                  (visit, patient, "RANFERON " + uid())))


def test_an_outpatient_marked_inpatient_is_not_shown_admitted_and_can_be_put_back(conn, make):
    p = make.patient()
    visit = make.visit(p, kind="inpatient", status="pharmacy_dispensing")        # opened as Inpatient, never given a bed
    rx = _rx(conn, visit, p)
    rows = [rx]
    PD._attach_hmo_state(rows)
    assert rows[0]["inpatient"] is False and rows[0]["care"] == "not_admitted"

    q1(conn, "INSERT INTO royan_admission_requests (encounter_id, patient_id, requested_by, urgency, reason) VALUES (%s, %s, 'desk', 'routine', 'test') RETURNING id", (visit, p))
    rows = [dict(rx)]
    PD._attach_hmo_state(rows)
    assert rows[0]["care"] == "waiting_bed"

    out = back_to_outpatient(visit, BackToOutpatient(reason="Opened as inpatient by mistake"), make.user(("pharmacist",)))
    assert out["was"] == "inpatient"
    assert q1(conn, "SELECT encounter_type FROM royan_encounters WHERE id = %s", (visit,))["encounter_type"] == "outpatient"
    assert q1(conn, "SELECT status FROM royan_admission_requests WHERE encounter_id = %s", (visit,))["status"] == "cancelled"
    rows = [dict(rx)]
    PD._attach_hmo_state(rows)
    assert rows[0]["care"] is None and rows[0]["inpatient"] is False


def test_a_patient_in_a_bed_is_admitted_and_is_not_put_back_from_the_pharmacy(conn, make):
    p = make.patient()
    stay = make.visit(p, kind="inpatient", status="admitted")
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                VALUES (%s, '1', 'occupied', %s, %s, now()) RETURNING id""", (w, stay, p))
    rows = [_rx(conn, stay, p)]
    PD._attach_hmo_state(rows)
    assert rows[0]["inpatient"] is True and rows[0]["care"] == "ward"
    with pytest.raises(HTTPException) as e:
        back_to_outpatient(stay, BackToOutpatient(reason="Trying"), make.user(("pharmacist",)))
    assert e.value.status_code == 409


def test_a_visit_marked_inpatient_with_no_bed_is_listed_and_whoever_opened_it_is_told(conn, make):
    from src.fin.db import tx
    from src.routers.queue_admissions import list_not_admitted
    from src.services.care_setting import opened_not_outpatient
    desk = make.user(("receptionist",))
    p = make.patient()
    visit = make.visit(p, kind="emergency", status="consulting")      # chosen from the list: no emergency on the board
    with tx() as c:
        opened_not_outpatient(c, {"id": visit, "patient_id": p, "encounter_type": "emergency"}, desk)
    told = q1(conn, "SELECT title FROM staff_notifications WHERE user_id::text = %s ORDER BY id DESC LIMIT 1", (str(desk["sub"]),))
    assert told and told["title"].startswith("Opened as Emergency")
    listed = [v for v in list_not_admitted(desk)["visits"] if v["encounter_id"] == visit]
    assert listed and listed[0]["label"] == "Emergency"
    back_to_outpatient(visit, BackToOutpatient(reason="Not an emergency"), desk)
    assert visit not in [v["encounter_id"] for v in list_not_admitted(desk)["visits"]]


def test_the_books_open_the_next_year_when_the_first_posting_of_it_comes(conn, make):
    """2 Jan 2027: Royan's books had years up to 2026, so every bill and payment of the new year failed to post."""
    import datetime as dt
    from src.fin.db import tx
    from src.fin import periods
    with tx() as c:
        ent = q1(c, """SELECT legal_entity_id AS id, max(end_date) AS last FROM fin_fiscal_years GROUP BY legal_entity_id
                       ORDER BY max(end_date) LIMIT 1""")
        nxt = ent["last"] + dt.timedelta(days=40)
        p = periods.period_for(c, ent["id"], nxt)
        assert p["start_date"] <= nxt <= p["end_date"]
        with pytest.raises(Exception):
            periods.period_for(c, ent["id"], ent["last"] + dt.timedelta(days=800))      # further off: finance creates it


def test_an_antenatal_visit_is_an_outpatients_its_drugs_ordinary_and_the_old_ones_are_put_back(conn, make):
    """Antenatal visits opened as Maternity by the front desk's visit type acted as admitted: ward prescriptions (no claims
    signature), orders held off the cashier (client, 2 Jan 2027)."""
    from src.services import care_setting as CS
    from src.services import stage_billing as SB
    p = make.patient()
    anc = make.visit(p, kind="maternity", status="pharmacy_dispensing")
    rx = _rx(conn, anc, p)
    assert q1(conn, "SELECT is_open FROM royan_prescriptions WHERE id = %s", (rx["id"],))["is_open"] is False
    assert not CS.on_ward("maternity") and CS.on_ward("inpatient") and CS.on_ward("maternity", 5) and CS.on_ward("emergency")
    rows = [dict(rx)]
    PD._attach_hmo_state(rows)
    assert rows[0]["inpatient"] is False and rows[0]["care"] is None
    assert anc not in [v["encounter_id"] for v in CS.not_admitted(conn)]

    # a visit opened so before the fix, its drug made a ward prescription: the repair puts it back once
    q1(conn, "UPDATE royan_prescriptions SET is_open = true WHERE id = %s RETURNING id", (rx["id"],))
    q1(conn, "DELETE FROM royan_billing_settings WHERE key = %s RETURNING key", (CS.REPAIR_KEY,))
    called = []
    orig, SB.bill_orders = SB.bill_orders, lambda eid, user: called.append(eid) or {}
    try:
        done = CS.repair()
    finally:
        SB.bill_orders = orig
    assert anc in [d["encounter_id"] for d in done] and anc in called
    assert q1(conn, "SELECT encounter_type FROM royan_encounters WHERE id = %s", (anc,))["encounter_type"] == "outpatient"
    assert q1(conn, "SELECT is_open FROM royan_prescriptions WHERE id = %s", (rx["id"],))["is_open"] is False
    assert CS.repair() == []          # once


def test_an_inpatient_drug_is_still_a_ward_prescription(conn, make):
    p = make.patient()
    rx = _rx(conn, make.visit(p, kind="inpatient", status="admitted"), p)
    assert q1(conn, "SELECT is_open FROM royan_prescriptions WHERE id = %s", (rx["id"],))["is_open"] is True
