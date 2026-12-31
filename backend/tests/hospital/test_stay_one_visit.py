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


def test_after_discharge_owing_the_stay_bill_lists_the_other_bills_and_brings_them_onto_one_bill(conn, make):
    """The case at the hospital: the meals were on a visit opened before the stay, and the patient was discharged owing
    before anyone merged them. The stay bill lists them; one press makes one bill for the whole stay."""
    from src.routers.billing_stay_charges import gather_stay
    cashier = make.user(("cashier",))
    p = make.patient()
    meals_visit = make.visit(p, kind="outpatient", status="consulting")          # opened first
    stay = make.visit(p, kind="outpatient", status="lab_ordered")                # the lab-only visit the patient was admitted on
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    bed = q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                      VALUES (%s, '1', 'occupied', %s, %s, now()) RETURNING id""", (w, stay, p))["id"]
    conn.cursor().execute("UPDATE royan_encounters SET bed_id = %s WHERE id = %s", (bed, stay))
    meal = q1(conn, "INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active) VALUES (%s, %s, 'misc', 9000, TRUE) RETURNING id",
              ("M" + uid(), "DINNER " + uid()))["id"]
    ids = {str(i) for i in cashier_list.add_services(conn, meals_visit, [{"service_id": meal, "quantity": 1}], "nurse")}
    items = [i for i in SB.unbilled(conn, meals_visit)[bh._companies.main_code()] if i["source_id"] in ids]
    meal_bill = bh.create_coverage_bill(meals_visit, p, [{k: v for k, v in i.items() if k != "priced"} for i in items], cashier, stage="services")["bill"]
    # what happened at the hospital: the cashier's "a patient to bill" made bills on no visit, one per meal
    no_visit = bh.create_coverage_bill(None, p, [{"service_id": meal, "description": "LIQUID DIET", "category": "misc", "quantity": 1, "unit_price": 10500,
                                                  "source": "counter_service", "source_id": f"p{p}:{meal}:1"}], cashier, stage="services")["bill"]
    nothing_owed = bh.create_coverage_bill(meals_visit, p, [{"description": "Nothing to pay", "category": "misc", "quantity": 1, "unit_price": 0,
                                                             "source": "counter_service", "source_id": f"z{uid()}"}], cashier)["bill"]
    card_paid = bh.create_coverage_bill(None, p, [{"description": "BREAKFAST", "category": "misc", "quantity": 1, "unit_price": 9000,
                                                   "source": "counter_service", "source_id": f"b{uid()}"}], cashier, stage="services")["bill"]
    bh.record_payment(card_paid["id"], bh.PaymentCreate(amount=9000, payment_method="cash"), cashier)
    stay_bill = bh.create_coverage_bill(stay, p, [{"description": "Ward bed 1", "category": "ward", "quantity": 2, "unit_price": 35000,
                                                   "source": "room_nights", "source_id": f"{stay}:{bed}:1"}], cashier, stage="services")["bill"]
    # discharged owing: the bed is freed, the visit closed
    conn.cursor().execute("UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL, admitted_at = NULL WHERE id = %s", (bed,))
    conn.cursor().execute("UPDATE royan_encounters SET status = 'discharged', discharge_at = now() + interval '1 minute', discharge_owing_at = now(), discharge_owing_amount = 70000 WHERE id = %s", (stay,))

    listed = bh.get_bill(stay_bill["id"], cashier)["bill"]["stay_others"]
    assert [(o["bill_number"], o["can_move"]) for o in listed] == [(meal_bill["bill_number"], True), (no_visit["bill_number"], True)]
    assert nothing_owed["bill_number"] not in [o["bill_number"] for o in listed]      # a bill with nothing to pay is not offered

    out = gather_stay(stay, cashier)
    assert out["voided"] == [meal_bill["bill_number"], no_visit["bill_number"]]
    one = _live_bills(conn, stay)
    assert len(one) == 1 and _live_bills(conn, meals_visit) == [{"id": nothing_owed["id"]}]
    assert q1(conn, "SELECT status FROM royan_billing WHERE id = %s", (no_visit["id"],))["status"] == "void"
    total = q1(conn, "SELECT patient_balance FROM royan_billing WHERE id = %s", (one[0]["id"],))["patient_balance"]
    assert float(total) == 89500                                               # the two nights, the dinner and the liquid diet, on one bill
    assert float(q1(conn, "SELECT discharge_owing_amount FROM royan_encounters WHERE id = %s", (stay,))["discharge_owing_amount"]) == 89500
    shown = bh.get_bill(one[0]["id"], cashier)["bill"]
    assert shown["stay_others"] == [] and card_paid["bill_number"] in [b["bill_number"] for b in shown["stay_on_invoice"]]

    # one invoice for the stay: the paid breakfast is on it with its payment, and the balance is what is still owed
    from src.routers.billing_documents import get_bill_invoice
    inv = get_bill_invoice(one[0]["id"], False, True, cashier)
    assert "BREAKFAST" in [i["description"] for i in inv["items"]] and "LIQUID DIET" in [i["description"] for i in inv["items"]]
    assert float(inv["bill"]["amount_paid"]) == 9000 and float(inv["bill"]["outstanding"]) == 89500
