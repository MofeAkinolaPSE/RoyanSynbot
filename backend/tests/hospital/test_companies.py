"""Who this hospital is (stage 3): the companies list and the branding, as data. Royan's three companies are seeded as the
code had them, so every place that now asks the list answers as before; an edit shows everywhere."""
import pytest

from src.fin.db import q1
from src.services import companies as co
from src.services.result_pdf import brand_of


@pytest.fixture(autouse=True)
def fresh(conn):
    co.clear_cache()
    yield
    co.clear_cache()


def test_royans_three_companies_as_the_code_had_them(conn):
    assert co.codes()[:3] == ["ROYAN", "SCANCARE", "UROLOGY"]
    assert co.main()["code"] == "ROYAN"
    assert [co.books_code(c) for c in ("ROYAN", "SCANCARE", "UROLOGY", None, "NOPE")] == [None, "SCN", "CLF", None, None]
    assert co.get("SCN")["code"] == "SCANCARE" and co.get("RHL")["code"] == "ROYAN" and co.get("")["code"] == "ROYAN"
    assert co.letterhead("UROLOGY")["code"] == "ROYAN"            # Urology prints on Royan's paper
    assert [c["code"] for c in co.letterheads()] == ["ROYAN", "SCANCARE"]


def test_the_result_pdf_letterhead_comes_from_the_list(conn):
    b = brand_of("SCANCARE")
    assert b["name"] == "Scancare Diagnostic Centre" and b["contacts"] == "+234 700 722 62273 · info@scancarenigeria.com · www.scancarenigeria.com"
    assert brand_of("UROLOGY")["name"] == "Royan Hospital"
    assert brand_of(None)["contacts"].startswith("+234 700 342 76926")


def test_an_edit_shows_everywhere_and_is_checked(conn):
    co.update_company(conn, "SCANCARE", {"name": "Scancare Imaging", "contacts": ["  +234 1 000 0000 ", "", "hello@scan.example"],
                                         "colour": "#112233"}, "test")
    assert co.name("SCANCARE") == "Scancare Imaging" and co.get("SCANCARE")["contacts"] == ["+234 1 000 0000", "hello@scan.example"]
    assert brand_of("SCANCARE")["colour"] == "#112233"
    for bad in ({"colour": "blue"}, {"name": "  "}, {"logo": "http://elsewhere/logo.png"}):
        with pytest.raises(co.CompanyError):
            co.update_company(conn, "SCANCARE", bad, "test")
    with pytest.raises(co.CompanyError):
        co.update_company(conn, "NOPE", {"name": "x"}, "test")


def test_branding_defaults_to_the_app_and_can_be_changed(conn):
    conn.cursor().execute("DELETE FROM royan_billing_settings WHERE key LIKE 'brand\\_%%'")
    co.clear_cache()
    assert co.branding() == {"assistant_name": "Roy", "app_colour": ""}
    co.update_branding(conn, {"assistant_name": "Ada", "app_colour": "#1957A3"})
    assert co.public()["branding"] == {"assistant_name": "Ada", "app_colour": "#1957A3"}
    with pytest.raises(co.CompanyError):
        co.update_branding(conn, {"app_colour": "red"})


def test_books_postings_follow_the_list(conn, make):
    from src.fin.integrations import entity_for
    p = make.patient()
    v = make.visit(p)
    b = make.bill(p, v, [("Scan", 1, 1000)])
    conn.cursor().execute("UPDATE royan_billing SET entity = 'SCANCARE' WHERE id = %s", (b["id"],))
    scn = q1(conn, "SELECT id FROM fin_legal_entities WHERE code = 'SCN'")
    if not scn:
        pytest.skip("Scancare's books are not set up on this database")
    assert entity_for(conn, "BILL", b["id"]) == str(scn["id"])
    conn.cursor().execute("UPDATE royan_billing SET entity = 'ROYAN' WHERE id = %s", (b["id"],))
    assert entity_for(conn, "BILL", b["id"]) is None


def test_how_each_company_works_is_a_switch(conn):
    """Company rules as features (377): Scancare keeps its own way of working, Urology takes no card; a switch changes it."""
    assert all(co.has("ROYAN", f) for f in co.FEATURES)
    assert not any(co.has("SCANCARE", f) for f in co.FEATURES)
    assert not co.has("UROLOGY", "patient_card") and co.has("UROLOGY", "follows_hmo_cover")
    assert co.has(None, "patient_card")                       # no company = the main company
    with pytest.raises(KeyError):
        co.has("ROYAN", "nope")
    assert co.running("imaging") == "SCANCARE" and co.running("urology") == "UROLOGY" and co.running("pharmacy") == "ROYAN"
    assert co.runs_part("SCANCARE", "imaging") and not co.runs_part("ROYAN", "imaging")
    co.update_company(conn, "SCANCARE", {"patient_card": True}, "test")
    assert co.has("SCANCARE", "patient_card") and co.public()["companies"][1]["patient_card"] is True


def test_a_card_payment_follows_the_switch(conn, make):
    from fastapi import HTTPException
    from src.routers.billing_hospital import PaymentCreate, record_payment
    p = make.patient()
    b = make.bill(p, make.visit(p), [("Consultation", 1, 1000)])
    conn.cursor().execute("UPDATE royan_billing SET entity = 'UROLOGY' WHERE id = %s", (b["id"],))
    with pytest.raises(HTTPException) as e:
        record_payment(b["id"], PaymentCreate(amount=100, payment_method="wallet"), user=make.user(("cashier",)))
    assert e.value.status_code == 409 and "patient card is not used for Urology" in e.value.detail
    co.update_company(conn, "UROLOGY", {"patient_card": True}, "test")
    with pytest.raises(HTTPException) as e:        # now it is the card balance that decides, not the company
        record_payment(b["id"], PaymentCreate(amount=100, payment_method="wallet"), user=make.user(("cashier",)))
    assert "not used for" not in str(e.value.detail)
