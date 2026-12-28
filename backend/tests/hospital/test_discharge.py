"""Going home from the ward (client, 17 Dec 2026): a clinical note and a finished summary first, the stay billed and paid,
then the bed is free."""
import datetime as dt

import pytest
from fastapi import HTTPException

from src.fin.db import q1
from src.routers import billing_hospital as bh, queue_clinical as qc
from src.services import stay_billing as SB

from .conftest import uid


def _fails(fn, code):
    with pytest.raises(HTTPException) as e:
        fn()
    assert e.value.status_code == code, e.value.detail
    return e.value.detail


@pytest.fixture
def on_ward(conn, make):
    p = make.patient()
    v = make.visit(p, kind="inpatient", status="admitted")
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 10000) RETURNING id", ("Ward " + uid(),))["id"]
    start = (dt.datetime.now(SB.LAGOS) - dt.timedelta(days=2)).replace(hour=20, minute=0, second=0, microsecond=0)
    bed = q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                      VALUES (%s, '1', 'occupied', %s, %s, %s) RETURNING id""", (w, v, p, start))["id"]
    q1(conn, "UPDATE royan_encounters SET bed_id = %s WHERE id = %s RETURNING id", (bed, v))
    return {"patient": p, "visit": v, "bed": bed, "doctor": make.user(("doctor",)), "cashier": make.user(("cashier",))}


def _go_home(w, summary="Stable. Review in clinic in two weeks."):
    return qc.discharge_encounter(w["visit"], qc.DischargeRequest(discharge_summary=summary), w["doctor"])


def _note(conn, w):
    q1(conn, "INSERT INTO royan_encounter_notes (encounter_id, patient_id, note_type, content, author_id) VALUES (%s, %s, 'progress', 'Ward round', %s) RETURNING id",
       (w["visit"], w["patient"], w["doctor"]["sub"]))


def test_no_discharge_without_a_clinical_note_or_with_gaps_in_the_summary(conn, on_ward):
    assert "note" in _fails(lambda: _go_home(on_ward), 422)
    _note(conn, on_ward)
    _fails(lambda: _go_home(on_ward, "Condition at discharge: [to complete]"), 422)


def test_the_stay_is_billed_and_must_be_paid_before_the_patient_goes(conn, on_ward):
    _note(conn, on_ward)
    assert "unpaid" in _fails(lambda: _go_home(on_ward), 409)
    bill = q1(conn, "SELECT id, patient_balance FROM royan_billing WHERE encounter_id = %s AND status <> 'void'", (on_ward["visit"],))
    assert float(bill["patient_balance"]) >= 20000                               # at least the two nights so far
    bh.record_payment(bill["id"], bh.PaymentCreate(amount=float(bill["patient_balance"]), payment_method="cash"), on_ward["cashier"])
    assert _go_home(on_ward)["status"] == "discharged"
    bed = q1(conn, "SELECT status, current_encounter_id FROM royan_beds WHERE id = %s", (on_ward["bed"],))
    assert (bed["status"], bed["current_encounter_id"]) == ("available", None)
