"""A lab test from order to report: paid before any work (private outpatient), result, verification, then only an
amendment can change it; a critical value raises an alert."""
import pytest
from fastapi import HTTPException

from src.fin.db import q, q1
from src.routers import billing_hospital as bh, lab

from .conftest import uid


def _fails(fn, code=None):
    with pytest.raises(HTTPException) as e:
        fn()
    if code:
        assert e.value.status_code == code, e.value.detail
    return e.value.detail


@pytest.fixture
def ordered(conn, make):
    """A private outpatient with a full blood count ordered (₦4,000), not paid yet."""
    doctor, cashier, scientist = make.user(("doctor",)), make.user(("cashier",)), make.user(("lab",))
    name = "Test FBC " + uid()
    q1(conn, "INSERT INTO royan_lab_catalog (code, name, base_price, is_active) VALUES (%s, %s, 4000, TRUE) RETURNING id", ("L" + uid(), name))
    p = make.patient(); v = make.visit(p)
    out = lab.place_lab_order(lab.LabOrderCreate(patient_id=p, encounter_id=v, test_name=name), doctor)
    order_id = (out.get("order") or out)["id"]
    return {"order": order_id, "visit": v, "doctor": doctor, "cashier": cashier, "lab": scientist, "out": out}


def _bill_and_pay(o):
    from src.services.stage_billing import bill_these
    b = bill_these("lab_order", [o["order"]], o["cashier"])["bill"]
    bh.record_payment(b["id"], bh.PaymentCreate(amount=float(b["patient_balance"]), payment_method="cash"), o["cashier"])
    return b


def _to_bench(o):
    """One click: the sample is taken and the test is on the bench."""
    lab.collect_sample(o["order"], lab.SampleCollectedRequest(), o["lab"])


def _result(value, critical=False):
    return lab.LabResultCreate(result_value=value, result_unit="g/dL", reference_range="12 - 16", is_critical=critical)


def test_nothing_is_done_on_a_test_not_paid_for(conn, ordered):
    assert "cashier" in _fails(lambda: lab.collect_sample(ordered["order"], lab.SampleCollectedRequest(), ordered["lab"]))
    b = _bill_and_pay(ordered)
    assert float(b["patient_balance"]) == 4000                                   # billed at the lab list price
    _to_bench(ordered)
    assert q1(conn, "SELECT status FROM royan_lab_orders WHERE id = %s", (ordered["order"],))["status"] == "processing"


def test_a_verified_result_is_changed_only_by_an_amendment(conn, ordered):
    _bill_and_pay(ordered); _to_bench(ordered)
    lab.record_result(ordered["order"], _result("13.1"), ordered["lab"])
    lab.record_result(ordered["order"], _result("13.4"), ordered["lab"])         # before verification: corrected in place
    assert [r["v"] for r in q(conn, "SELECT result_data->>'value' AS v FROM royan_lab_results WHERE lab_order_id = %s", (ordered["order"],))] == ["13.4"]
    lab.verify_result(ordered["order"], lab.VerifyRequest(), ordered["lab"])
    _fails(lambda: lab.verify_result(ordered["order"], lab.VerifyRequest(), ordered["lab"]), 409)
    _fails(lambda: lab.record_result(ordered["order"], _result("14.0"), ordered["lab"]), 409)
    lab.amend_result(ordered["order"], lab.ResultAmendRequest(result_value="14.0", amendment_reason="Keyed wrongly"), ordered["lab"])
    rows = q(conn, "SELECT result_data->>'value' AS v FROM royan_lab_results WHERE lab_order_id = %s ORDER BY id", (ordered["order"],))
    assert [r["v"] for r in rows] == ["13.4", "14.0"]                 # the original is kept


def test_a_critical_result_raises_an_alert(conn, ordered):
    _bill_and_pay(ordered); _to_bench(ordered)
    out = lab.record_result(ordered["order"], _result("5.2", critical=True), ordered["lab"])
    assert out["result"]["is_critical"] and out["alert"]
