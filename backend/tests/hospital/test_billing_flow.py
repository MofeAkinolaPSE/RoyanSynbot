"""A bill from start to finish at the cashier: made, paid in parts, refused when settled, voided only with no receipt."""
import pytest
from fastapi import HTTPException

from src.fin.db import q, q1
from src.routers import billing_hospital as bh

from .conftest import uid


def _fails(fn, code):
    with pytest.raises(HTTPException) as e:
        fn()
    assert e.value.status_code == code, e.value.detail
    return e.value.detail


@pytest.fixture
def service(conn):
    def _svc(price=5000, name=None):
        return q1(conn, "INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active) VALUES (%s, %s, 'procedure', %s, TRUE) RETURNING id, name",
                  ("SV" + uid(), name or "Test service " + uid(), price))
    return _svc


def _line(svc, price, n=1):
    return {"service_id": svc["id"], "description": svc["name"], "category": "procedure", "quantity": n, "unit_price": price,
            "source": "front_desk_service", "source_id": f"t:{uid()}"}


def _pay(bill_id, amount, user, method="cash", **kw):
    return bh.record_payment(bill_id, bh.PaymentCreate(amount=amount, payment_method=method, **kw), user)


def test_a_private_bill_paid_in_two_parts(conn, make, service):
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    svc = service(5000)
    out = bh.create_coverage_bill(v, p, [_line(svc, 5000, 2)], cashier)
    b = out["bill"]
    assert float(b["patient_balance"]) == 10000 and float(b["hmo_covered"]) == 0 and b["status"] == "pending"
    assert _pay(b["id"], 4000, cashier)["bill_status"] == "partial"
    r = _pay(b["id"], 6000, cashier, method="transfer", reference="TRF1")
    assert r["bill_status"] == "paid" and r["payment"]["receipt_number"]
    _fails(lambda: _pay(b["id"], 100, cashier), 409)                      # a settled bill takes no more money


def test_every_line_must_say_what_it_is_for(conn, make):
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    _fails(lambda: bh.create_coverage_bill(v, p, [{"description": "undefined", "unit_price": 100, "quantity": 1}], cashier), 422)


def test_a_wrong_payment_method_and_a_pending_discount_are_refused(conn, make, service):
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    b = bh.create_coverage_bill(v, p, [_line(service(3000), 3000)], cashier)["bill"]
    _fails(lambda: _pay(b["id"], 3000, cashier, method="bitcoin"), 422)
    q1(conn, "UPDATE royan_billing SET discount_status = 'pending' WHERE id = %s RETURNING id", (b["id"],))
    _fails(lambda: _pay(b["id"], 3000, cashier), 409)                     # never take money before the discount is decided


def test_a_bill_with_a_receipt_cannot_be_voided_until_the_receipt_is(conn, make, service):
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    b = bh.create_coverage_bill(v, p, [_line(service(3000), 3000)], cashier)["bill"]
    pay = _pay(b["id"], 1000, cashier)["payment"]
    _fails(lambda: bh.void_bill(b["id"], bh.VoidRequest(reason="Raised twice"), cashier), 409)
    bh.void_payment(pay["id"], bh.VoidRequest(reason="Wrong amount"), cashier)
    assert q1(conn, "SELECT status FROM royan_billing WHERE id = %s", (b["id"],))["status"] == "pending"
    bh.void_bill(b["id"], bh.VoidRequest(reason="Raised twice"), cashier)
    assert q1(conn, "SELECT status FROM royan_billing WHERE id = %s", (b["id"],))["status"] == "void"
    # the order it charged can be billed again
    assert all(":void:" in (i["source_id"] or "") for i in q(conn, "SELECT source_id FROM royan_bill_items WHERE billing_id = %s", (b["id"],)))
    _fails(lambda: _pay(b["id"], 100, cashier), 409)


@pytest.fixture
def hmo_patient(conn, make):
    hmo = q1(conn, "INSERT INTO royan_hmos (name, code) VALUES (%s, %s) RETURNING id", ("Test HMO " + uid(), "H" + uid()))["id"]
    p = make.patient()
    q1(conn, "INSERT INTO royan_patient_insurance (patient_id, hmo_id, membership_id, is_primary, status) VALUES (%s, %s, %s, TRUE, 'active') RETURNING id",
       (p, hmo, "M" + uid()))
    v = q1(conn, "INSERT INTO royan_encounters (patient_id, encounter_type, status, payer_type) VALUES (%s, 'outpatient', 'consulting', 'hmo') RETURNING id", (p,))["id"]
    return {"hmo": hmo, "patient": p, "visit": v}


def _rule(conn, hmo, svc, kind, value, approval=False):
    q1(conn, """INSERT INTO royan_coverage_rules (hmo_id, service_id, coverage_type, coverage_value, requires_approval, is_active)
                VALUES (%s, %s, %s, %s, %s, TRUE) RETURNING id""", (hmo, svc["id"], kind, value, approval))


def test_an_hmo_visit_is_charged_at_the_hmos_agreed_price(conn, make, service, hmo_patient):
    from src.services.stage_billing import _at_visit_prices
    svc = service(6000)
    q1(conn, "INSERT INTO royan_payer_service_prices (hmo_id, service_id, price) VALUES (%s, %s, 2500) RETURNING id", (hmo_patient["hmo"], svc["id"]))
    enc = {"id": hmo_patient["visit"], "patient_id": hmo_patient["patient"]}
    assert [i["unit_price"] for i in _at_visit_prices(conn, enc, [_line(svc, 6000)])] == [2500]


def test_with_no_rule_the_hmo_pays_it_all_and_is_named_on_the_bill(conn, make, service, hmo_patient):
    cashier = make.user(("cashier",))
    b = bh.create_coverage_bill(hmo_patient["visit"], hmo_patient["patient"], [_line(service(6000), 6000)], cashier)["bill"]
    assert (float(b["hmo_covered"]), float(b["patient_balance"]), b["hmo_id"]) == (6000, 0, hmo_patient["hmo"])


def test_a_90_percent_rule_leaves_the_patient_a_ten_percent_co_pay(conn, make, service, hmo_patient):
    cashier = make.user(("cashier",))
    svc = service(6000)
    _rule(conn, hmo_patient["hmo"], svc, "percent", 90)
    out = bh.create_coverage_bill(hmo_patient["visit"], hmo_patient["patient"], [_line(svc, 6000)], cashier)
    assert (float(out["bill"]["hmo_covered"]), float(out["bill"]["patient_balance"])) == (5400, 600)
    assert _pay(out["bill"]["id"], 600, cashier)["bill_status"] == "paid"     # the patient pays only their share


def test_a_service_needing_hmo_approval_holds_the_bill(conn, make, service, hmo_patient):
    cashier = make.user(("cashier",))
    svc = service(6000)
    _rule(conn, hmo_patient["hmo"], svc, "percent", 100, approval=True)
    b = bh.create_coverage_bill(hmo_patient["visit"], hmo_patient["patient"], [_line(svc, 6000)], cashier)["bill"]
    assert b["status"] == "disputed"
