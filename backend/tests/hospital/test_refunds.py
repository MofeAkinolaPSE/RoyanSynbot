"""Refunds (client, 26 Dec 2026): the cashier starts one on a paid bill, finance pays it, the bill and the books follow."""
import pytest
from fastapi import HTTPException

from src.fin.db import q, q1
from src.services import refunds as RF


@pytest.fixture
def paid_bill(conn, make):
    p = make.patient()
    b = make.bill(p, make.visit(p), [("Full blood count", 1, 4000), ("Paracetamol", 2, 500)], paid=5000)
    return b


def _fails(fn, code):
    with pytest.raises(HTTPException) as e:
        fn()
    assert e.value.status_code == code, e.value.detail
    return e.value.detail


def test_a_refund_needs_a_reason_and_cannot_exceed_the_bill(conn, make, paid_bill):
    cashier = make.user(("cashier",))
    line = paid_bill["lines"][1]
    _fails(lambda: RF.request(paid_bill["id"], [{"bill_item_id": line, "quantity": 1}], None, "", cashier), 422)
    assert "Only 2 of" in _fails(lambda: RF.request(paid_bill["id"], [{"bill_item_id": line, "quantity": 5}], None, "Not given", cashier), 422)
    assert RF.refundable(conn, paid_bill["id"]) == 5000


def test_cashier_starts_finance_pays_and_the_bill_follows(conn, make, paid_bill):
    cashier, finance = make.user(("cashier",)), make.user(("finance",))
    r = RF.request(paid_bill["id"], [{"bill_item_id": paid_bill["lines"][1], "quantity": 2}], None, "Drug not given", cashier)
    assert (r["status"], float(r["amount"]), r["reduce_charge"]) == ("requested", 1000.0, True)
    assert RF.refundable(conn, paid_bill["id"]) == 4000            # what is asked for is held back
    _fails(lambda: RF.request(paid_bill["id"], [], 4500, "again", cashier), 422)

    _fails(lambda: RF.pay(r["id"], "transfer", "", None, finance), 422)   # a transfer needs its reference
    RF.pay(r["id"], "transfer", "TRF123", None, finance)
    row = q1(conn, "SELECT status, method, reference FROM royan_refunds WHERE id = %s", (r["id"],))
    assert (row["status"], row["method"], row["reference"]) == ("refunded", "transfer", "TRF123")
    kinds = [a["adjustment_type"] for a in q(conn, "SELECT adjustment_type FROM royan_bill_adjustments WHERE billing_id = %s ORDER BY id", (paid_bill["id"],))]
    assert kinds == ["reduction", "refund"]                         # the charge comes down, then the money goes back
    assert RF.refundable(conn, paid_bill["id"]) == 4000
    assert r["id"] in [x["id"] for x in RF.listing("done")["refunds"]]
    assert r["id"] not in [x["id"] for x in RF.listing("open")["refunds"]]


def test_finance_can_decline_and_a_suggestion_is_listed_once(conn, make, paid_bill):
    cashier, finance = make.user(("cashier",)), make.user(("finance",))
    RF.suggest(paid_bill["id"], 500, "Drug not given", "pharmacy", "test:1", cashier["sub"])
    RF.suggest(paid_bill["id"], 500, "Drug not given", "pharmacy", "test:1", cashier["sub"])
    s = q(conn, "SELECT id, status FROM royan_refunds WHERE source_key = 'test:1'")
    assert [x["status"] for x in s] == ["suggested"]
    RF.suggested_start(s[0]["id"], None, cashier)
    _fails(lambda: RF.decline(s[0]["id"], "", finance), 422)
    assert RF.decline(s[0]["id"], "Patient took another drug", finance)["status"] == "declined"
    _fails(lambda: RF.pay(s[0]["id"], "cash", None, None, finance), 409)   # a declined refund is never paid

    RF.suggest(paid_bill["id"], 300, "Ward return", "ward", "test:2", cashier["sub"])
    s2 = q1(conn, "SELECT id FROM royan_refunds WHERE source_key = 'test:2'")["id"]
    assert RF.dismiss(s2, "Kept as credit", cashier)["status"] == "dismissed"


def test_money_paid_over_the_bill_is_listed_but_not_a_deposit_on_the_ward(conn, make):
    p = make.patient()
    over = make.bill(p, make.visit(p, status="discharged"), [("Consultation", 1, 3000)], paid=5000)
    ward = make.bill(p, make.visit(p, kind="inpatient", status="admitted"), [("Bed", 1, 3000)], paid=5000)
    found = RF._overpaid(conn)
    assert found.get(over["id"]) == 2000
    assert ward["id"] not in found
