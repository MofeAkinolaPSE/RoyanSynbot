"""Settings › Processes: the outpatient visit as steps. Where the Payment steps stand decides when a private patient
pays; the pharmacy check is a step; the default is how Royan runs."""
import pytest

from src.services import stage_billing as sb
from src.services import workflows as wf


@pytest.fixture(autouse=True)
def fresh(conn):
    wf.clear_cache()
    yield
    wf.clear_cache()


def s(t, **k):
    return {"type": t, **k}


def test_royans_visit_is_the_default(conn):
    assert [x["type"] for x in wf.steps()] == ["register", "vitals", "pay", "consult", "pharmacy_check", "pay", "services", "review", "checkout"]
    assert wf.gates() == {"pay_before_consult": True, "pay_before_services": True, "pay_at_end": False, "pharmacy_check": True}
    assert "pay before the doctor and before each service" in wf.describe()


def test_paying_at_the_end_lets_the_patient_be_seen_first(conn, make):
    p = make.patient()
    v = make.visit(p)
    make.bill(p, v, [("Consultation", 1, 5000)])
    conn.cursor().execute("UPDATE royan_bill_items SET source = 'consultation' WHERE billing_id IN (SELECT id FROM royan_billing WHERE encounter_id = %s)", (v,))
    conn.cursor().execute("INSERT INTO royan_billing_settings (key, value) VALUES ('pay_first', 'private_outpatient') ON CONFLICT (key) DO UPDATE SET value = 'private_outpatient'")
    assert sb.visit_clearance(v)["ok"] is False                      # Royan: the consultation is paid first
    wf.save(conn, "outpatient_visit", [s("register"), s("consult"), s("services"), s("pay", label="Pay for everything"), s("checkout")], "test")
    assert wf.gates() == {"pay_before_consult": False, "pay_before_services": False, "pay_at_end": True, "pharmacy_check": False}
    assert sb.visit_clearance(v)["ok"] is True and "later in the visit" in sb.visit_clearance(v)["reason"]
    assert sb.pays_before_service(v) is False and sb.pharmacy_checks_first(conn, v) is False
    assert "once, at the end" in wf.describe()
    wf.reset(conn, "outpatient_visit")
    assert wf.gates()["pay_before_consult"] is True and sb.visit_clearance(v)["ok"] is False


def test_a_process_must_make_sense(conn):
    ok = [s("register"), s("vitals"), s("consult"), s("custom", label="Counselling", who="Counsellor"), s("services")]
    saved = wf.save(conn, "outpatient_visit", ok, "test")
    assert saved[3]["label"] == "Counselling" and saved[3]["who"] == "Counsellor" and len({x["id"] for x in saved}) == 5
    for bad in ([s("consult"), s("register"), s("services")],                                   # registration first
                [s("register"), s("services"), s("consult")],                                   # services after the doctor
                [s("register"), s("consult")],                                                  # services required
                [s("register"), s("consult"), s("consult"), s("services")],                     # once only
                [s("register"), s("pay"), s("pay"), s("consult"), s("services")],               # two payments in a row
                [s("register"), s("pharmacy_check"), s("consult"), s("services")],              # pharmacy after the doctor
                [s("register"), s("consult"), s("services"), s("checkout"), s("review")],       # closed is last
                [s("register"), s("consult"), s("services"), s("teleport")],                    # unknown step
                [s("register"), s("consult"), s("services"), s("custom", label=" ")]):         # a name
        with pytest.raises(wf.WorkflowError):
            wf.validate("outpatient_visit", bad)
