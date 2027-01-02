"""A urology patient from arrival to the doctor's review of the results (client, 2 Jan 2027): the visit and its bill are on
the urology dashboard; a test done at Royan is put on a follow-up; once the laboratory verifies it the follow-up
completes by itself, in the background, and the doctor is emailed once."""
from contextlib import contextmanager

import pytest

from src.fin.db import ex, q1
from src.services import clinical_access as access
from src.services import companies, urology


@pytest.fixture
def scoped(conn, monkeypatch):
    """The follow-up's own database role, undone after each use: in a test everything is one transaction, so SET LOCAL
    ROLE would otherwise last to its end and the hospital's tables would be out of reach."""
    @contextmanager
    def scoped_tx(ctx):
        access.set_tenant(conn, ctx["organisation_id"], ctx["facility_id"])
        try:
            yield conn
        finally:
            with conn.cursor() as cur:
                cur.execute("RESET ROLE")
    monkeypatch.setattr(access, "scoped_tx", scoped_tx)
    return access._default_scope(conn)


def test_a_urology_patient_from_the_visit_to_the_doctors_review(conn, make, scoped, monkeypatch):
    from src.services import clinical_followup as cf
    assert scoped.get("facility_id"), "the launch tenant (Royan Hospital) is made by the migrations"
    doctor = make.user(("doctor",), name="Dr Uro")
    pat = make.patient()
    enc = make.visit(pat, status="nurse_assessment")
    ex(conn, "UPDATE royan_encounters SET clinic_specialty = 'Urology' WHERE id = %s", (enc,))
    bill = make.bill(pat, enc, [("Urology consultation", 1, 15000)])
    ex(conn, "UPDATE royan_billing SET entity = %s, billed_at = now() WHERE id = %s", (companies.running("urology"), bill["id"]))

    # the dashboard: the patient, not seen yet, and urology's money today
    assert any(r["id"] == enc for r in urology.visits(conn))
    assert urology.money(conn)["billed_today"] >= 15000

    # a PSA done at Royan, put on a follow-up
    order = q1(conn, """INSERT INTO royan_lab_orders (encounter_id, patient_id, test_name, ordered_by) VALUES (%s, %s, 'PSA', 'dr')
                        RETURNING id""", (enc, pat))["id"]
    ctx = {**scoped, "user_id": doctor["sub"]}
    with access.scoped_tx(ctx) as c:
        ep = cf.create_episode(c, ctx, {"patient_id": pat, "encounter_id": enc, "title": "PSA follow-up"})
        ep_id = ep["id"] if "id" in ep else ep["episode"]["id"]
        cf.add_investigations(c, ctx, ep_id, [{"type": "laboratory", "test_name": "PSA", "source_table": "royan_lab_orders", "source_id": order}])
    assert next(o for o in urology.patient_orders(ctx, pat)["orders"] if o["source_id"] == order)["tracked"]
    assert urology.sync_all_results() == 0                     # no result yet: it waits
    assert q1(conn, "SELECT status FROM clinical_followup_episodes WHERE id = %s", (ep_id,))["status"] == "waiting_for_results"

    # the laboratory verifies the result; nobody opens the follow-up pages
    ex(conn, "UPDATE royan_lab_orders SET status = 'resulted' WHERE id = %s", (order,))
    ex(conn, """INSERT INTO royan_lab_results (lab_order_id, patient_id, result_summary, verified_at) VALUES (%s, %s, 'PSA 2.1 ng/mL', now())""",
       (order, pat))
    assert urology.sync_all_results() == 1                     # the background job completes it
    assert q1(conn, "SELECT status FROM clinical_followup_episodes WHERE id = %s", (ep_id,))["status"] == "ready_for_review"

    # the doctor is emailed once, with the hospital number and never the name
    sent = []
    monkeypatch.setattr("src.services.messaging.send_email", lambda to, subject, body: sent.append((to, subject, body)))
    assert urology.email_doctors()["sent"] == 1
    assert urology.email_doctors()["sent"] == 0
    assert "Test Patient" not in sent[0][2] and "PSA follow-up" in sent[0][2]
