"""A patient on the ward is on their stay everywhere (client, 31 Dec 2026): a ward patient had a bill per meal and per drug,
marked Outpatient, because a pharmacy sale had opened a visit of its own and the ward board followed the newest visit."""
import datetime as dt

from src.fin.db import q, q1
from src.routers import billing_hospital as bh, wards
from src.routers.billing_stay_charges import VisitService, VisitServicesAdd, add_visit_services
from src.routers.queue_clinical import _find_active_encounter
from src.services import cashier_list, stay_billing as SB

from .conftest import uid


def _in_bed_with_a_stray_visit(conn, make):
    p = make.patient()
    stay = make.visit(p, kind="inpatient", status="admitted")
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    bed = q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                      VALUES (%s, '1', 'occupied', %s, %s, %s) RETURNING id""", (w, stay, p, dt.datetime.now(dt.timezone.utc)))["id"]
    stray = make.visit(p, kind="outpatient", status="pharmacy_dispensing")     # opened after the stay, as the pharmacy sale did
    meal = q1(conn, "INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active) VALUES (%s, %s, 'misc', 9000, TRUE) RETURNING id",
              ("M" + uid(), "BREAKFAST " + uid()))["id"]
    return p, stay, stray, bed, meal


def _live_bills(conn, visit):
    return q(conn, "SELECT id FROM royan_billing WHERE encounter_id = %s AND status <> 'void'", (visit,))


def test_a_patient_in_a_bed_is_on_their_stay_and_a_meal_added_on_another_visit_joins_it(conn, make):
    p, stay, stray, bed, meal = _in_bed_with_a_stray_visit(conn, make)
    nurse = make.user(("nurse",))
    # seen in the clinic and sent home for results, then admitted on that visit: the flag must not hide the stay
    conn.cursor().execute("UPDATE royan_encounters SET results_plan = 'returning' WHERE id = %s", (stay,))
    assert _find_active_encounter(p)["id"] == stay                       # the pharmacy, the lab and the desk open nothing new

    rows = [{"id": bed, "current_patient_id": p, "current_encounter_id": stay}]
    wards._enrich_bed_patients(rows)
    assert rows[0]["current_encounter_id"] == stay                       # the ward board keeps the bed's visit, not the newest

    out = add_visit_services(stray, VisitServicesAdd(services=[VisitService(service_id=meal)]), nurse)
    assert out["bill"] is None and _live_bills(conn, stray) == []        # no bill of its own
    assert q1(conn, "SELECT count(*) AS n FROM royan_inpatient_bill_lines WHERE encounter_id = %s AND service_id = %s", (stay, meal))["n"] == 1


def test_bills_already_raised_on_another_visit_come_onto_the_stay_bill(conn, make, monkeypatch):
    p, stay, stray, bed, meal = _in_bed_with_a_stray_visit(conn, make)
    seen = []
    real = bh._audit
    monkeypatch.setattr(bh, "_audit", lambda kind, details, *a, **k: (seen.append((kind, details)), real(kind, details, *a, **k)))
    cashier = make.user(("cashier",))
    for _ in range(2):                                                    # what happened before the fix: a bill per meal
        ids = {str(i) for i in cashier_list.add_services(conn, stray, [{"service_id": meal, "quantity": 1}], "nurse")}
        items = [i for i in SB.unbilled(conn, stray)[bh._companies.main_code()] if i["source_id"] in ids]
        bh.create_coverage_bill(stray, p, [{k: v for k, v in i.items() if k != "priced"} for i in items], cashier, stage="services")
    paid = bh.create_coverage_bill(stray, p, [{"description": "Paid already", "category": "misc", "quantity": 1, "unit_price": 500,
                                               "source": "counter_service", "source_id": f"x{uid()}"}], cashier)["bill"]
    bh.record_payment(paid["id"], bh.PaymentCreate(amount=500, payment_method="cash"), cashier)
    assert len(_live_bills(conn, stray)) == 3
    assert [d["stay"] for k, d in seen if k == "ward_patient_billed_off_stay"] == [stay] * 3      # each split is written down

    SB.bill_stay(stay, cashier)
    assert [b["id"] for b in _live_bills(conn, stray)] == [paid["id"]]   # a paid bill stays as it is
    stay_lines = q(conn, """SELECT i.description FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                            WHERE b.encounter_id = %s AND b.status <> 'void' AND i.description LIKE 'BREAKFAST%%'""", (stay,))
    assert len(stay_lines) == 2 and len(_live_bills(conn, stay)) == 1    # both meals on the one stay bill
    assert q1(conn, "SELECT status FROM royan_encounters WHERE id = %s", (stray,))["status"] == "discharged"
