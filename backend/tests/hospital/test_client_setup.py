"""A new client's database: the blank start takes out what is Royan's own and refuses a database in use; the setup
checklist is absent on Royan's database and ticks, finishes and reopens on a new one."""
import pytest

from src.fin.db import q, q1
from src.services import client_setup as cs
from src.services import companies as co


@pytest.fixture(autouse=True)
def fresh(conn):
    co.clear_cache()
    yield
    co.clear_cache()


def test_royan_has_no_checklist(conn):
    assert cs.status(conn) == {"pending": False, "steps": []}
    from src.constants import client_name
    assert client_name() == "Royan Hospital" and co.branding()["login_photo"] == "/brand/royan-reception.jpg"
    with pytest.raises(cs.SetupError):
        cs.mark(conn, "identity", True)


def test_a_database_in_use_is_refused(conn):
    q1(conn, "INSERT INTO royan_patients (mrn, first_name, last_name) VALUES ('T-SETUP-1', 'Test', 'Patient') RETURNING 1")
    with pytest.raises(cs.SetupError, match="in use"):
        cs.make_blank(conn, "Grace Specialist Hospital", "Grace")
    assert q1(conn, "SELECT count(*) AS n FROM royan_companies")["n"] >= 3      # nothing was changed


def _as_if_new(conn):
    """A new server's database has no bills. This one may (a laptop's own, or a test's): the other companies' bills go on
    the main company inside the test's transaction, which is rolled back, so the blank start can take those companies out."""
    q(conn, """UPDATE royan_billing SET entity = (SELECT code FROM royan_companies WHERE is_main ORDER BY sort_order LIMIT 1)
               WHERE entity IS DISTINCT FROM (SELECT code FROM royan_companies WHERE is_main ORDER BY sort_order LIMIT 1) AND entity IS NOT NULL
               RETURNING 1""")


def test_the_blank_start(conn):
    _as_if_new(conn)
    with pytest.raises(cs.SetupError):
        cs.make_blank(conn, "  ", "Grace", check=False)
    out = cs.make_blank(conn, "Grace  Specialist Hospital", "Grace", assistant="Ada", check=False)
    assert out["name"] == "Grace Specialist Hospital" and out["removed"]["other companies"] == 2
    assert [c["code"] for c in co.rows()] == [out["company"]]
    main = co.main()
    assert (main["name"], main["letterhead_name"], main["short_name"]) == ("Grace Specialist Hospital", "GRACE SPECIALIST HOSPITAL", "Grace")
    assert (main["bill_prefix"], main["receipt_prefix"], main["address"], main["logo"]) == ("GRB", "GRR", "", None)
    assert co.assistant_name() == "Ada" and co.branding()["login_photo"] == ""
    from src.constants import bot_name, client_name
    from src.services.credentials import temp_password
    assert (client_name(), bot_name()) == ("Grace Specialist Hospital", "Ada") and temp_password().startswith("Grace-")
    assert co.swap_names("Royan Hospital sends scans to Scancare; Royan pays") == "Grace Specialist Hospital sends scans to Imaging; Grace pays"
    for table in ("royan_beds", "royan_rooms", "royan_wards", "royan_hope_lab_tests", "royan_hope_store_items"):
        assert q1(conn, f"SELECT count(*) AS n FROM {table}")["n"] == 0
    stores = [r["code"] for r in q(conn, "SELECT code FROM royan_stores")]
    assert "PHARMACY" in stores and "SCANCARE" not in stores and "UROLOGY" not in stores
    assert q1(conn, "SELECT count(*) AS n FROM royan_service_catalog WHERE base_price <> 0")["n"] == 0
    assert not q1(conn, "SELECT 1 FROM royan_billing_settings WHERE key = 'scancare_rebate_percent'")
    assert q1(conn, "SELECT name FROM fin_legal_entities LIMIT 1")["name"] == "Grace Specialist Hospital"
    names = " ".join(r["t"] for r in q(conn, """SELECT name AS t FROM fin_legal_entities UNION ALL SELECT name FROM fin_organizations
        UNION ALL SELECT legal_name FROM clinical_organisations UNION ALL SELECT name FROM clinical_facilities
        UNION ALL SELECT label FROM royan_visit_purposes UNION ALL SELECT name FROM royan_companies"""))
    assert "Royan" not in names and "Scancare" not in names and "ScanCare" not in names


def test_the_checklist(conn):
    _as_if_new(conn)
    cs.make_blank(conn, "Grace Specialist Hospital", "Grace", check=False)
    s = cs.status(conn)
    assert s["pending"] and s["name"] == "Grace Specialist Hospital"
    assert [x["key"] for x in s["steps"]] == list(cs.STEP_KEYS) and not any(x["done"] for x in s["steps"])
    s = cs.mark(conn, "modules", True)
    s = cs.mark(conn, "identity", True)
    assert [x["key"] for x in s["steps"] if x["done"]] == ["identity", "modules"]
    assert [x["key"] for x in cs.mark(conn, "modules", False)["steps"] if x["done"]] == ["identity"]
    with pytest.raises(cs.SetupError):
        cs.mark(conn, "teleport", True)
    assert cs.finish(conn)["pending"] is False
    assert cs.finish(conn, pending=True)["pending"] is True


def test_the_version_this_server_runs(tmp_path, monkeypatch):
    from src.services import app_version as av
    monkeypatch.setattr(av, "VERSION_FILE", tmp_path / "VERSION")
    assert av.current() == {"version": "development", "release": False}
    (tmp_path / "VERSION").write_text("v2026.12.1\n")
    assert av.current() == {"version": "v2026.12.1", "release": True}
    (tmp_path / "VERSION").write_text("v2026.12.1-3-gabc1234\n")
    assert av.current() == {"version": "v2026.12.1-3-gabc1234", "release": False}
