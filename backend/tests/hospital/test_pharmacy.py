"""The pharmacy (client, 18-26 Dec 2026): a drug is paid for before it leaves the shelf, comes off the batch that expires
first, never more than is prescribed or on the shelf; a drug brought back goes back on the shelf and the money owed back
waits on the refunds list."""
import datetime as dt

import pytest
from fastapi import HTTPException

from src.fin.db import q, q1
from src.routers import billing_hospital as bh, pharmacy_dispensing as PD
from src.services.stage_billing import bill_these

from .conftest import uid


def _fails(fn, code=None):
    with pytest.raises(HTTPException) as e:
        fn()
    if code:
        assert e.value.status_code == code, e.value.detail
    return e.value.detail


@pytest.fixture
def shop(conn, make):
    """A drug at ₦500 a tablet in two batches: 5 expiring soon, 20 expiring next year."""
    f = q1(conn, "INSERT INTO royan_drug_formulary (code, generic_name, category, is_active, unit_cost) VALUES (%s, %s, 'drug', TRUE, 200) RETURNING id, generic_name",
           ("D" + uid(), "Testamol " + uid()))
    soon, later = [q1(conn, """INSERT INTO royan_inventory_batches (formulary_id, batch_number, quantity_on_hand, quantity_received, expiry_date, selling_price, unit_cost)
                               VALUES (%s, %s, %s, %s, %s, 500, 200) RETURNING id""",
                      (f["id"], "B" + uid(), n, n, dt.date.today() + dt.timedelta(days=d)))["id"] for n, d in ((5, 60), (20, 400))]
    p = make.patient(); v = make.visit(p)
    return {"drug": f, "soon": soon, "later": later, "patient": p, "visit": v,
            "doctor": make.user(("doctor",)), "cashier": make.user(("cashier",)), "pharmacist": make.user(("pharmacist",))}


def _prescribe(s, n):
    out = PD.create_prescription(PD.PrescriptionCreate(encounter_id=s["visit"], patient_id=s["patient"], drug_name=s["drug"]["generic_name"],
                                                       formulary_id=s["drug"]["id"], dosage="1 tab", frequency="tds", quantity=n), s["doctor"])
    return int((out.get("prescription") or out)["id"])


def _bill_and_pay(s, rx):
    b = bill_these("prescription", [rx], s["cashier"])["bill"]
    bh.record_payment(b["id"], bh.PaymentCreate(amount=float(b["patient_balance"]), payment_method="cash"), s["cashier"])
    return b


def _on_shelf(conn, batch):
    return float(q1(conn, "SELECT quantity_on_hand FROM royan_inventory_batches WHERE id = %s", (batch,))["quantity_on_hand"])


def _give(s, rx, n):
    return PD.dispense_prescription(rx, PD.DispenseRequest(quantity_dispensed=n, counselling_given=True), s["pharmacist"])


def test_paid_first_then_from_the_batch_that_expires_first(conn, shop):
    rx = _prescribe(shop, 4)
    _fails(lambda: _give(shop, rx, 4))                                         # not paid yet: nothing leaves the shelf
    assert float(_bill_and_pay(shop, rx)["patient_balance"]) == 2000             # 4 x ₦500, the batch's price
    _give(shop, rx, 4)
    assert (_on_shelf(conn, shop["soon"]), _on_shelf(conn, shop["later"])) == (1, 20)


def test_never_more_than_was_prescribed(conn, shop):
    rx = _prescribe(shop, 4)
    _bill_and_pay(shop, rx)
    _fails(lambda: _give(shop, rx, 6))
    assert _on_shelf(conn, shop["soon"]) == 5


def test_a_drug_brought_back_goes_back_on_the_shelf_and_waits_to_be_refunded(conn, shop):
    rx = _prescribe(shop, 4)
    b = _bill_and_pay(shop, rx)
    _give(shop, rx, 4)
    PD.record_sales_return(rx, PD.SalesReturn(quantity=2, reason="Patient stopped the drug"), shop["pharmacist"])
    assert _on_shelf(conn, shop["soon"]) + _on_shelf(conn, shop["later"]) == 23
    owed = q(conn, "SELECT amount, status FROM royan_refunds WHERE billing_id = %s", (b["id"],))
    assert [(float(r["amount"]), r["status"]) for r in owed] == [(1000, "suggested")]


def test_a_paid_drug_not_given_waits_to_be_refunded(conn, shop):
    rx = _prescribe(shop, 4)
    b = _bill_and_pay(shop, rx)
    PD.prescription_not_given(rx, PD.NotGivenRequest(reason="Patient declined the drug"), shop["pharmacist"])
    owed = q(conn, "SELECT amount, status FROM royan_refunds WHERE billing_id = %s", (b["id"],))
    assert [(float(r["amount"]), r["status"]) for r in owed] == [(2000, "suggested")]
    assert _on_shelf(conn, shop["soon"]) == 5                                     # nothing left the shelf


def test_a_drug_given_cannot_be_marked_not_given(conn, shop):
    rx = _prescribe(shop, 4)
    _bill_and_pay(shop, rx)
    _give(shop, rx, 4)
    _fails(lambda: PD.prescription_not_given(rx, PD.NotGivenRequest(reason="Changed mind"), shop["pharmacist"]), 409)
