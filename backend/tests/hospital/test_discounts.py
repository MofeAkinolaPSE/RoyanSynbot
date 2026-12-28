"""Discounts (pharmacy meeting, Dec 2026): the department asks, someone else approves (finance, management or an admin);
the cashier gives none, and no money is taken while one waits."""
import pytest
from fastapi import HTTPException

from src.fin.db import q1
from src.routers import billing_hospital as bh


def _fails(fn, code):
    with pytest.raises(HTTPException) as e:
        fn()
    assert e.value.status_code == code, e.value.detail


@pytest.fixture
def bill(conn, make):
    p = make.patient()
    return make.bill(p, make.visit(p), [("Scan review", 1, 10000)])


def _ask(bill, amount, user):
    return bh.request_discount(bill["id"], bh.DiscountRequest(amount=amount, reason="Staff relative"), user)


def _decide(bill, yes, user):
    return bh.decide_discount(bill["id"], bh.DiscountDecision(approve=yes, note="ok"), user)


def _balance(conn, bill):
    return float(q1(conn, "SELECT patient_balance FROM royan_billing WHERE id = %s", (bill["id"],))["patient_balance"])


def test_the_cashier_cannot_give_a_discount(conn, make, bill):
    _fails(lambda: _ask(bill, 1000, make.user(("cashier",))), 403)


def test_a_discount_cannot_exceed_the_bill(conn, make, bill):
    _fails(lambda: _ask(bill, 20000, make.user(("pharmacist",))), 422)


def test_whoever_asked_cannot_approve_it(conn, make, bill):
    boss = make.user(("admin",))
    _ask(bill, 2000, boss)
    _fails(lambda: _decide(bill, True, boss), 403)
    _fails(lambda: _decide(bill, True, make.user(("nurse",))), 403)          # only finance, management or an admin


def test_approved_it_comes_off_the_bill_and_rejected_it_is_cleared(conn, make, bill):
    asker, finance, cashier = make.user(("pharmacist",)), make.user(("finance",)), make.user(("cashier",))
    _ask(bill, 2000, asker)
    _fails(lambda: bh.record_payment(bill["id"], bh.PaymentCreate(amount=8000, payment_method="cash"), cashier), 409)
    _decide(bill, True, finance)
    assert _balance(conn, bill) == 8000
    assert bh.record_payment(bill["id"], bh.PaymentCreate(amount=8000, payment_method="cash"), cashier)["bill_status"] == "paid"

    p = make.patient()
    other = make.bill(p, make.visit(p), [("Scan review", 1, 10000)])
    _ask(other, 3000, asker)
    _decide(other, False, finance)
    assert _balance(conn, other) == 10000
