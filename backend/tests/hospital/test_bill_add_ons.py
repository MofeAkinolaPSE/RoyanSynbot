"""A private patient pays for some of the bill now and comes back for the rest (client, 30 Dec 2026): what is unticked
waits on the visit, on no bill, held until paid; when they come back it is added to the same bill, showing only what is
still to pay."""
import pytest
from fastapi import HTTPException

from src.fin.db import q1
from src.routers import billing_hospital as bh
from src.services import stage_billing as sb

from .conftest import uid


def _order(conn, p, v, price):
    name = "Test lab " + uid()
    q1(conn, "INSERT INTO royan_lab_catalog (code, name, base_price, is_active) VALUES (%s, %s, %s, TRUE) RETURNING id", ("L" + uid(), name, price))
    return q1(conn, "INSERT INTO royan_lab_orders (encounter_id, patient_id, test_name, ordered_by) VALUES (%s, %s, %s, 'test') RETURNING id",
              (v, p, name))["id"]


def test_untick_one_pay_the_rest_and_add_it_when_the_patient_comes_back(conn, make):
    conn.cursor().execute("INSERT INTO royan_billing_settings (key, value) VALUES ('pay_first', 'private_outpatient') ON CONFLICT (key) DO UPDATE SET value = 'private_outpatient'")
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    fbc, tft = _order(conn, p, v, 3000), _order(conn, p, v, 8000)
    items = sb.unbilled_order_items(conn, v)[bh._companies.main_code()]
    b = bh.create_coverage_bill(v, p, items, cashier)["bill"]
    lines = {i["source_id"]: i["id"] for i in bh.get_bill(b["id"], cashier)["items"]}

    # all ticked; TFT unticked: the bill is made for the FBC only, the TFT waits on the visit, on no bill
    now = bh.revise_bill(b["id"], bh.BillReviseRequest(keep={lines[str(fbc)]: 1}, leave_off=False, reason="paying for these now"), cashier)["bill"]
    assert float(now["patient_balance"]) == 3000
    waiting = bh.bill_addable_lines(now["id"], cashier)["items"]
    assert [w["source_id"] for w in waiting] == [str(tft)] and not waiting[0].get("left_off")
    assert sb.clearance("lab_order", tft)["ok"] is False                  # not given until paid

    bh.record_payment(now["id"], bh.PaymentCreate(amount=3000, payment_method="cash"), cashier)
    assert sb.clearance("lab_order", fbc)["ok"] is True
    with pytest.raises(HTTPException):                                     # money received: the bill itself is not changed
        bh.revise_bill(now["id"], bh.BillReviseRequest(keep={}, add=[], reason="x"), cashier)

    # the patient comes back: the TFT is added to the paid bill, showing only what is still to pay
    on = bh.add_on_bill(now["id"], bh.AddOnRequest(items=[{"source": "lab_order", "source_id": str(tft)}]), cashier)
    add = on["bill"]
    assert add["outstanding"] == 8000 and add["added_to_bill_id"] == now["id"] and on["added_to"]["id"] == now["id"]
    first = bh.get_bill(now["id"], cashier)["bill"]
    assert first["status"] == "paid" and [a["id"] for a in first["add_ons"]] == [add["id"]] and first["add_ons"][0]["to_pay"] == 8000
    assert bh.get_bill(add["id"], cashier)["bill"]["added_to"]["id"] == now["id"]
    assert bh.bill_addable_lines(now["id"], cashier)["items"] == []
    with pytest.raises(HTTPException) as e:                                # billed once only
        bh.add_on_bill(now["id"], bh.AddOnRequest(items=[{"source": "lab_order", "source_id": str(tft)}]), cashier)
    assert e.value.status_code == 409

    assert sb.clearance("lab_order", tft)["ok"] is False
    bh.record_payment(add["id"], bh.PaymentCreate(amount=8000, payment_method="cash"), cashier)
    assert sb.clearance("lab_order", tft)["ok"] is True                   # paid: it goes to the lab
    assert bh.get_bill(now["id"], cashier)["bill"]["add_ons"][0]["to_pay"] == 0


def test_an_add_on_revised_stays_an_add_on(conn, make):
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    a, c = _order(conn, p, v, 2000), _order(conn, p, v, 5000)
    first = bh.create_coverage_bill(v, p, [i for i in sb.unbilled_order_items(conn, v)[bh._companies.main_code()] if i["source_id"] == str(a)], cashier)["bill"]
    bh.record_payment(first["id"], bh.PaymentCreate(amount=2000, payment_method="cash"), cashier)
    add = bh.add_on_bill(first["id"], bh.AddOnRequest(items=[{"source": "lab_order", "source_id": str(c)}]), cashier)["bill"]
    line = bh.get_bill(add["id"], cashier)["items"][0]["id"]
    again = bh.revise_bill(add["id"], bh.BillReviseRequest(keep={line: 1}, prices={line: 4500}, reason="price agreed"), make.user(("admin",)))["bill"]
    assert bh.get_bill(again["id"], cashier)["bill"]["added_to_bill_id"] == first["id"]
    assert [x["id"] for x in bh.get_bill(first["id"], cashier)["bill"]["add_ons"]] == [again["id"]]
