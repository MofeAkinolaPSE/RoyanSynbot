"""An HMO claim raised on a bill (client, 28 Dec 2026): the patient paid part privately and the HMO pays the rest. The
claim is tied to the HMO, the HMO carries the amount, and the HMO's pages (Coverage, month-end claims) show it."""
import pytest
from fastapi import HTTPException

from src.fin.db import q, q1
from src.routers import billing_hospital as bh
from src.routers import coverage as cov
from src.services import claim_cover

from .conftest import uid


@pytest.fixture
def leadway(conn, make):
    hmo = q1(conn, "INSERT INTO royan_hmos (name, code) VALUES (%s, %s) RETURNING id", (f"Leadway Health {uid()}", "LW" + uid()))["id"]
    p = make.patient()
    q1(conn, """INSERT INTO royan_patient_insurance (patient_id, hmo_id, membership_id, is_primary, status)
                VALUES (%s, %s, 'LDW-1', TRUE, 'active') RETURNING id""", (p, hmo))
    v = make.visit(p, kind="inpatient", status="admitted")
    return {"hmo": hmo, "patient": p, "visit": v}


def _bill(conn, bill_id):
    return q1(conn, "SELECT hmo_covered::float AS hmo, patient_balance::float AS owed, status, hmo_id FROM royan_billing WHERE id = %s", (bill_id,))


def test_part_paid_privately_rest_claimed_from_the_hmo(conn, make, leadway):
    cashier = make.user(("cashier",))
    b = make.bill(leadway["patient"], leadway["visit"], [("Ward stay", 1, 10000), ("Drugs", 1, 5000)], paid=11000)
    out = bh.submit_claim(bh.ClaimCreate(bill_id=b["id"], insurer_name="LEADWAY", claim_amount=4000), cashier)
    assert out["claim"]["hmo_provider_id"] == leadway["hmo"] and out["claim"]["hmo_id"] == "LDW-1"
    after = _bill(conn, b["id"])
    assert after["hmo"] == 4000 and after["owed"] == 11000 and after["status"] == "paid" and after["hmo_id"] == leadway["hmo"]
    # the Coverage page's list for that HMO now has it
    listed = cov.list_claims(patient_id=None, status=None, hmo_provider_id=leadway["hmo"], limit=100, user=cashier)["claims"]
    assert [c["billing_id"] for c in listed] == [b["id"]]
    # and the lines say the HMO carries it, recorded like the HMO team's "covered" decision
    assert q1(conn, "SELECT SUM(amount)::float AS s FROM royan_hmo_service_reviews WHERE billing_id = %s", (b["id"],))["s"] == 4000


def test_a_claim_cannot_take_back_what_the_patient_paid(conn, make, leadway):
    cashier = make.user(("cashier",))
    b = make.bill(leadway["patient"], leadway["visit"], [("Ward stay", 1, 10000)], paid=8000)
    with pytest.raises(HTTPException) as e:
        bh.submit_claim(bh.ClaimCreate(bill_id=b["id"], insurer_name="Leadway", claim_amount=5000), cashier)
    assert e.value.status_code == 422 and "at most" in e.value.detail
    assert _bill(conn, b["id"])["hmo"] == 0
    assert not q(conn, "SELECT id FROM royan_insurance_claims WHERE billing_id = %s", (b["id"],))


def test_an_unknown_hmo_name_is_refused(conn, make, leadway):
    cashier = make.user(("cashier",))
    b = make.bill(leadway["patient"], leadway["visit"], [("Ward stay", 1, 10000)])
    with pytest.raises(HTTPException) as e:
        bh.submit_claim(bh.ClaimCreate(bill_id=b["id"], insurer_name="No Such Insurer Ltd", claim_amount=1000), cashier)
    assert e.value.status_code == 422


def test_an_old_claim_on_a_bill_is_repaired_once(conn, make, leadway):
    b = make.bill(leadway["patient"], leadway["visit"], [("Ward stay", 1, 10000), ("Drugs", 1, 5000)], paid=11000)
    q1(conn, """INSERT INTO royan_insurance_claims (billing_id, patient_id, hmo_provider, hmo_id, claim_amount, status)
                VALUES (%s, %s, 'LEADWAY', 'unknown', 4000, 'approved') RETURNING id""", (b["id"], leadway["patient"]))
    done = [d for d in claim_cover.repair() if d["billing_id"] == b["id"]]
    assert done and done[0]["moved"] == 4000
    assert _bill(conn, b["id"])["hmo"] == 4000 and _bill(conn, b["id"])["status"] == "paid"
    assert not [d for d in claim_cover.repair() if d["billing_id"] == b["id"]]       # once
