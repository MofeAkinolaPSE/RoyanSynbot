"""A ward stay on the bill (client, 17 and 19 Dec 2026): the nights at the bed's rate, one bill for the stay, never a night
billed twice, and what comes after a payment goes on the next bill."""
import datetime as dt

import pytest

from src.fin.db import q, q1
from src.routers import billing_hospital as bh
from src.services import refunds as RF, stay_billing as SB

from .conftest import uid


@pytest.fixture
def admitted(conn, make):
    """A patient in a bed at ₦10,000 a night, admitted at 8 in the evening some days ago (Lagos time)."""
    def _admit(days_ago=2):
        p = make.patient()
        v = make.visit(p, kind="inpatient", status="admitted")
        w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 10000) RETURNING id", ("Ward " + uid(),))["id"]
        start = (dt.datetime.now(SB.LAGOS) - dt.timedelta(days=days_ago)).replace(hour=20, minute=0, second=0, microsecond=0)
        q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                    VALUES (%s, '1', 'occupied', %s, %s, %s) RETURNING id""", (w, v, p, start))
        return {"patient": p, "visit": v, "start": start}
    return _admit


def _ward_lines(conn, visit):
    """The bed's nights only. The daily nursing fee (21 Dec 2026) is on the bill in the same category; its own tests are elsewhere."""
    return q(conn, """SELECT i.quantity, i.unit_price, b.id AS bill FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                      WHERE b.encounter_id = %s AND i.category = 'ward' AND i.description LIKE 'Ward %%' AND b.status <> 'void'
                      ORDER BY i.id""", (visit,))


def test_the_nights_so_far_go_on_one_bill_at_the_beds_rate(conn, make, admitted):
    a = admitted(days_ago=2)
    nights = SB.nights_between(a["start"], dt.datetime.now(dt.timezone.utc))
    SB.bill_stay(a["visit"], make.user(("cashier",)))
    lines = _ward_lines(conn, a["visit"])
    assert [(float(x["quantity"]), float(x["unit_price"])) for x in lines] == [(nights, 10000)]


def test_billing_the_stay_again_never_bills_a_night_twice(conn, make, admitted):
    a = admitted(days_ago=3)
    cashier = make.user(("cashier",))
    SB.bill_stay(a["visit"], cashier)
    SB.bill_stay(a["visit"], cashier)
    assert len({x["bill"] for x in _ward_lines(conn, a["visit"])}) == 1
    assert sum(float(x["quantity"]) for x in _ward_lines(conn, a["visit"])) == SB.nights_between(a["start"], dt.datetime.now(dt.timezone.utc))


def _two_days_later(monkeypatch):
    """The ward's clock moves two days on (the admission time never changes in Roy)."""
    real = dt.datetime

    class Later(real):
        @classmethod
        def now(cls, tz=None):
            return real.now(tz) + dt.timedelta(days=2)

    monkeypatch.setattr(SB, "dt", type("dt", (), {"datetime": Later, "timezone": dt.timezone, "timedelta": dt.timedelta}))


def test_new_nights_after_a_payment_go_on_the_next_bill(conn, make, admitted, monkeypatch):
    a = admitted(days_ago=2)
    cashier = make.user(("cashier",))
    first = SB.bill_stay(a["visit"], cashier)["bills"][0]
    bh.record_payment(first["id"], bh.PaymentCreate(amount=1000, payment_method="cash"), cashier)
    _two_days_later(monkeypatch)
    SB.bill_stay(a["visit"], cashier)
    bills = [x["bill"] for x in _ward_lines(conn, a["visit"])]
    assert len(set(bills)) == 2 and bills[0] == first["id"]                    # the bill with money on it is left as it is
    assert [float(x["quantity"]) for x in _ward_lines(conn, a["visit"])][1] == 2


def test_a_deposit_on_an_open_stay_is_not_money_owed_back(conn, make, admitted):
    a = admitted(days_ago=1)
    cashier = make.user(("cashier",))
    b = SB.bill_stay(a["visit"], cashier)["bills"][0]
    bh.record_payment(b["id"], bh.PaymentCreate(amount=200000, payment_method="cash"), cashier)
    assert b["id"] not in RF._overpaid(conn)
