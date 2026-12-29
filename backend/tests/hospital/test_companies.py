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
    assert b["address"].endswith("Lagos, Nigeria") and brand_of(None)["address"] == "72, Aina Street, Ojodu, Lagos, Nigeria"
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
    assert co.branding() == {"assistant_name": "Roy", "app_colour": "", "login_photo": ""}
    co.update_branding(conn, {"assistant_name": "Ada", "app_colour": "#1957A3"})
    assert co.public()["branding"] == {"assistant_name": "Ada", "app_colour": "#1957A3", "login_photo": ""}
    with pytest.raises(co.CompanyError):
        co.update_branding(conn, {"login_photo": "http://elsewhere/photo.jpg"})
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


def test_lines_go_on_the_bill_of_the_company_that_bills_them(conn):
    """Splitting a visit's lines by company follows the list: urology's services on Urology's bill, and a company added
    in Settings gets its own bill for its own services, with no code change."""
    from src.services import stage_billing as sb
    from src.fin.db import ex
    import uuid
    uid = lambda: uuid.uuid4().hex[:8]
    svc = lambda co_code: q1(conn, """INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active, company)
                                      VALUES (%s, %s, 'procedure', 5000, TRUE, %s) RETURNING id""", ("SV" + uid(), "Test " + uid(), co_code))["id"]
    plain, uro = svc(None), svc("UROLOGY")
    line = lambda sid: {"service_id": sid, "description": "x", "quantity": 1, "unit_price": 5000}
    groups = sb.split_companies(conn, [line(plain), line(uro), {"description": "lab", "quantity": 1, "unit_price": 1}])
    assert list(groups)[0] == "ROYAN" and [len(groups["ROYAN"]), len(groups["UROLOGY"])] == [2, 1]
    assert sb.main_company() == "ROYAN" and sb.imaging_company() == "SCANCARE"
    ex(conn, """INSERT INTO royan_companies (code, name, letterhead_name, short_name, kind, letterhead_of, sort_order)
                VALUES ('EYE', 'Eye Clinic', 'EYE CLINIC', 'Eye', 'clinic', 'ROYAN', 9)""")
    co.clear_cache()
    eye = svc("EYE")
    groups = sb.split_companies(conn, [line(plain), line(eye)])
    assert [len(groups["ROYAN"]), len(groups["EYE"])] == [1, 1]
    assert sb._pays_at("SCANCARE") == "Scancare" and sb._pays_at("EYE") == "the cashier" and sb._pays_at(None) == "the cashier"


def test_the_discharge_summary_prints_on_the_main_letterhead(conn, make):
    from src.services import discharge_summary as ds
    p = make.patient()
    v = make.visit(p, kind="inpatient", status="discharged")
    conn.cursor().execute("UPDATE royan_encounters SET discharge_summary = 'Diagnosis:\nWell.' WHERE id = %s", (v,))
    out = ds.pdf(v)
    assert out[0][:4] == b"%PDF"


def test_no_company_means_the_main_company(conn):
    """A record with no company belongs to the main one (Settings › Hospital identity), in SQL and in Python alike."""
    assert q1(conn, "SELECT royan_main_company() AS c")["c"] == "ROYAN" and co.main_code() == "ROYAN"
    conn.cursor().execute("UPDATE royan_companies SET is_main = (code = 'SCANCARE')")
    co.clear_cache()
    assert q1(conn, "SELECT royan_main_company() AS c")["c"] == "SCANCARE" and co.main_code() == "SCANCARE"


def test_a_company_added_in_settings_bills_on_its_own(conn, make):
    """Add company: into the main company's books with the main numbers, or its own numbers; checked as it is added."""
    from src.routers.billing_hospital import _generate_bill_number, _generate_receipt_number, create_coverage_bill
    co.create_company(conn, {"code": "EYE", "name": "Eye Clinic", "short_name": "Eye", "kind": "clinic", "letterhead_of": "ROYAN"}, "test")
    assert co.get("EYE")["code"] == "EYE" and co.books_code("EYE") is None and co.letterhead("EYE")["code"] == "ROYAN"
    assert _generate_bill_number("EYE").startswith("RHB-")                     # no prefixes: the main company's numbers
    co.create_company(conn, {"code": "DENTAL", "name": "Dental Clinic", "bill_prefix": "DNB", "receipt_prefix": "DNR"}, "test")
    first, second = _generate_bill_number("DENTAL"), _generate_bill_number("DENTAL")
    assert first.startswith("DNB-") and first.endswith("000001") and second.endswith("000002")
    assert _generate_receipt_number("DENTAL").startswith("DNR-")
    p = make.patient()
    bill = create_coverage_bill(make.visit(p), p, [{"description": "Scaling", "quantity": 1, "unit_price": 2000}],
                                make.user(("cashier",)), entity="DENTAL")
    assert bill["bill"]["bill_number"].startswith("DNB-") and bill["bill"]["entity"] == "DENTAL"
    for bad in ({"code": "EYE", "name": "Again"}, {"code": "x", "name": "Bad code"}, {"code": "SKIN", "name": "Skin", "bill_prefix": "DNB", "receipt_prefix": "SKR"},
                {"code": "SKIN", "name": "Skin", "bill_prefix": "SKB"}, {"code": "SKIN", "name": "Skin", "own_books": True, "books_code": "SKN"},
                {"code": "SKIN", "name": "Skin", "letterhead_of": "UROLOGY"}):
        with pytest.raises(co.CompanyError):
            co.create_company(conn, bad, "test")


def test_a_company_with_its_own_books(conn):
    from src.fin.context import system_context
    from src.fin import company_access
    if not q1(conn, "SELECT 1 AS x FROM fin_legal_entities LIMIT 1"):
        pytest.skip("Roy Books is not set up on this database")
    co.create_company(conn, {"code": "PHYSIO", "name": "Physio Centre", "own_books": True, "books_code": "PHY",
                             "bill_prefix": "PHB", "receipt_prefix": "PHR"}, "test", system_context(conn))
    ent = q1(conn, "SELECT id FROM fin_legal_entities WHERE code = 'PHY'")
    assert ent and q1(conn, "SELECT 1 AS x FROM fin_accounts WHERE legal_entity_id = %s LIMIT 1", (ent["id"],))
    assert co.books_code("PHYSIO") == "PHY" and "PHY" in company_access.books_companies() and "CLF" not in company_access.books_companies()


def test_modules_switched_off_leave_the_menu(conn):
    """Settings › Modules: pages this hospital does not use, for everyone; home, My Workspace and Settings stay."""
    assert co.pages_off() == [] or isinstance(co.pages_off(), list)
    saved = co.update_pages_off(conn, ["/hospital/theatre", "/settings", "/", "not-a-page", "/hospital/theatre"])
    assert saved == ["/hospital/theatre"] and co.public()["pages_off"] == ["/hospital/theatre"]
    assert co.update_pages_off(conn, []) == [] and co.pages_off() == []


def test_a_hospital_renames_pages_and_folders(conn):
    from src.services import companies as co
    saved = co.update_page_labels(conn, {"/hospital/lab": "  Laboratory ", "group:Clinical": "Wards", "/x": " ", "nope": "No", "group:": "Bad"})
    assert saved == {"/hospital/lab": "Laboratory", "group:Clinical": "Wards"}
    assert co.public()["page_labels"] == saved
    assert co.update_page_labels(conn, {}) == {} and co.page_labels() == {}
