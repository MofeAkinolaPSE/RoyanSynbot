"""Only what is in stock is offered or billed, and an HMO member paying privately pays private prices (client, 26 Dec 2026)."""
import datetime as dt

import pytest

from src.fin.db import q1
from src.services import coverage as CV, pharmacy_inventory_service as pinv, stage_billing as SB

from .conftest import uid


@pytest.fixture
def drug(conn):
    def _drug(on_shelf=0, expired=False, category="drug"):
        f = q1(conn, "INSERT INTO royan_drug_formulary (code, generic_name, category, is_active) VALUES (%s, %s, %s, TRUE) RETURNING id, generic_name",
               ("D" + uid(), "Testdrug " + uid(), category))
        if on_shelf:
            q1(conn, """INSERT INTO royan_inventory_batches (formulary_id, batch_number, quantity_on_hand, expiry_date)
                        VALUES (%s, %s, %s, %s) RETURNING id""",
               (f["id"], "B" + uid(), on_shelf, dt.date.today() + dt.timedelta(days=-5 if expired else 365)))
        return f
    return _drug


def test_an_item_with_nothing_on_the_shelf_is_not_offered(conn, drug):
    empty, gone_off, stocked = drug(), drug(on_shelf=10, expired=True), drug(on_shelf=10)
    assert pinv.not_offered(empty["generic_name"], empty["id"])
    assert pinv.not_offered(gone_off["generic_name"], gone_off["id"])          # expired stock is not stock
    assert pinv.not_offered(stocked["generic_name"], stocked["id"]) is None


def test_consumables_follow_the_same_rule(conn, drug):
    plaster = drug(category="consumable")
    assert pinv.not_offered(plaster["generic_name"], plaster["id"])


def test_a_name_not_on_our_list_is_not_refused(conn):
    assert pinv.not_offered("Some outside herb " + uid()) is None


def test_an_out_of_stock_prescription_is_never_billed(conn, make, drug):
    p = make.patient(); v = make.visit(p)
    empty, stocked = drug(), drug(on_shelf=10)
    for f in (empty, stocked):
        q1(conn, """INSERT INTO royan_prescriptions (encounter_id, patient_id, drug_name, formulary_id, quantity, status, dosage, frequency, prescribed_by)
                    VALUES (%s, %s, %s, %s, 1, 'pending', '1 tab', 'daily', 'test') RETURNING id""", (v, p, f["generic_name"], f["id"]))
    billed = [i["description"] for g in SB.unbilled_order_items(conn, v).values() for i in g if i.get("source") == "prescription"]
    assert any(stocked["generic_name"] in d for d in billed)
    assert not any(empty["generic_name"] in d for d in billed)


def test_paying_privately_means_our_own_list_price(conn, make):
    svc = q1(conn, "INSERT INTO royan_service_catalog (service_code, name, category, base_price) VALUES (%s, %s, 'procedure', 6000) RETURNING id, name",
             ("SV" + uid(), "Test dressing " + uid()))
    lines = [{"service_id": svc["id"], "description": svc["name"], "category": "procedure", "unit_price": 2500, "source": "front_desk_service"},
             {"description": "Chest X-ray", "category": "imaging", "unit_price": 9000, "source": "imaging"},
             {"description": "Typed by hand", "unit_price": 700, "source": "manual"}]
    out = CV.at_own_prices(conn, lines)
    assert [i["unit_price"] for i in out] == [6000, 9000, 700]                # scans keep Scancare's list; a typed line stays


def test_a_private_visit_is_charged_at_nobodys_agreed_prices(conn, make):
    hmo = q1(conn, "INSERT INTO royan_hmos (name, code) VALUES (%s, %s) RETURNING id", ("Test HMO " + uid(), "H" + uid()))["id"]
    p = make.patient()
    q1(conn, "INSERT INTO royan_patient_insurance (patient_id, hmo_id, membership_id, is_primary, status) VALUES (%s, %s, %s, TRUE, 'active') RETURNING id",
       (p, hmo, "M" + uid()))
    hmo_visit = q1(conn, "INSERT INTO royan_encounters (patient_id, encounter_type, status, payer_type) VALUES (%s, 'outpatient', 'consulting', 'hmo') RETURNING id", (p,))["id"]
    own_visit = q1(conn, "INSERT INTO royan_encounters (patient_id, encounter_type, status, payer_type) VALUES (%s, 'outpatient', 'consulting', 'private') RETURNING id", (p,))["id"]
    assert str(CV.price_payer_id(hmo_visit, p)) == str(hmo)
    assert CV.price_payer_id(own_visit, p) is None
