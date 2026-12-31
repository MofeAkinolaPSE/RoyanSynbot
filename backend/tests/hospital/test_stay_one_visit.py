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


def test_a_bill_for_a_patient_in_a_bed_is_made_on_the_stay_whatever_visit_it_was_asked_for(conn, make, monkeypatch):
    """The guardrail: every bill is made in create_coverage_bill, so a bill for a ward patient asked for on another visit
    of theirs or on none (the cashier's "a patient to bill") goes on the stay, and the person who billed is told."""
    p, stay, stray, bed, meal = _in_bed_with_a_stray_visit(conn, make)
    seen = []
    real = bh._audit
    monkeypatch.setattr(bh, "_audit", lambda kind, details, *a, **k: (seen.append((kind, details)), real(kind, details, *a, **k)))
    cashier = make.user(("cashier",))
    made = []
    for _ in range(2):                                                    # what made a bill per meal before
        ids = {str(i) for i in cashier_list.add_services(conn, stray, [{"service_id": meal, "quantity": 1}], "nurse")}
        items = [i for i in SB.unbilled(conn, stray)[bh._companies.main_code()] if i["source_id"] in ids]
        made.append(bh.create_coverage_bill(stray, p, [{k: v for k, v in i.items() if k != "priced"} for i in items], cashier, stage="services"))
    made.append(bh.create_coverage_bill(None, p, [{"description": "LIQUID DIET", "category": "misc", "quantity": 1, "unit_price": 500,
                                                  "source": "counter_service", "source_id": f"x{uid()}"}], cashier))
    paid = made[-1]["bill"]
    bh.record_payment(paid["id"], bh.PaymentCreate(amount=500, payment_method="cash"), cashier)
    assert _live_bills(conn, stray) == [] and len(_live_bills(conn, stay)) == 3          # all on the stay, none apart
    assert [m["put_on_stay"]["stay"] for m in made] == [stay] * 3
    assert [d["stay"] for k, d in seen if k == "bill_put_on_ward_stay"] == [stay] * 3
    told = q(conn, "SELECT title FROM staff_notifications WHERE user_id::text = %s AND title LIKE 'Put on the ward stay%%'", (str(cashier["sub"]),))
    assert len(told) == 3

    SB.bill_stay(stay, cashier)
    live = _live_bills(conn, stay)
    assert len(live) == 2 and {"id": paid["id"]} in live                 # the two meals joined; the paid bill stays as it is
    stay_lines = q(conn, """SELECT i.description FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                            WHERE b.encounter_id = %s AND b.status <> 'void' AND i.description LIKE 'BREAKFAST%%'""", (stay,))
    assert len(stay_lines) == 2


def test_the_guardrail_leaves_bills_that_are_not_the_stays(conn, make):
    """Scancare bills itself; a visit from before the stay (an old debt, a monthly bill) keeps its bill; a patient not in a
    bed is billed as asked."""
    from src.fin.db import tx
    from src.services.stay_visit import onto_stay
    p, stay, stray, bed, meal = _in_bed_with_a_stray_visit(conn, make)
    old = make.visit(p, kind="outpatient", status="discharged")
    conn.cursor().execute("UPDATE royan_encounters SET created_at = now() - interval '30 days' WHERE id = %s", (old,))
    walk_in = make.patient()
    with tx() as c:
        assert onto_stay(c, stray, p) == stay and onto_stay(c, None, p) == stay
        assert onto_stay(c, stay, p) is None and onto_stay(c, old, p) is None and onto_stay(c, None, walk_in) is None
    cashier = make.user(("cashier",))
    line = [{"description": "Ultrasound", "category": "imaging", "quantity": 1, "unit_price": 1000, "source": "counter_service", "source_id": f"u{uid()}"}]
    scan = [c for c in bh._companies.codes() if c != bh._companies.main_code()]
    if scan:
        out = bh.create_coverage_bill(stray, p, line, cashier, entity=scan[0])
        assert "put_on_stay" not in out and out["bill"]["encounter_id"] == stray


def test_a_stay_bill_left_apart_is_counted_at_discharge_and_listed_for_the_cashier(conn, make):
    """A bill from before the guardrail, paid in part, cannot move: it is owed at discharge, on Awaiting payment, on the
    Billing page's list of stays billed in pieces and in the books' close checklist."""
    from src.fin.db import tx
    from src.fin import controls
    from src.services.stay_visit import owed_elsewhere, split_stays
    from src.routers.billing_stay_charges import list_split_stays, stay_others
    cashier = make.user(("cashier",))
    p = make.patient()
    stray = make.visit(p, kind="outpatient", status="consulting")
    part = bh.create_coverage_bill(stray, p, [{"description": "DINNER", "category": "misc", "quantity": 1, "unit_price": 9000,
                                               "source": "counter_service", "source_id": f"d{uid()}"}], cashier)["bill"]
    bh.record_payment(part["id"], bh.PaymentCreate(amount=4000, payment_method="cash"), cashier)     # made before the bed, so it stayed apart
    stay = make.visit(p, kind="inpatient", status="admitted")
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    bed = q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                      VALUES (%s, '1', 'occupied', %s, %s, now()) RETURNING id""", (w, stay, p))["id"]
    conn.cursor().execute("UPDATE royan_encounters SET bed_id = %s WHERE id = %s", (bed, stay))
    with tx() as c:
        assert [(o["bill_number"], o["owed"]) for o in owed_elsewhere(c, stay)] == [(part["bill_number"], 5000)]
        mine = [r for r in split_stays(c) if r["stay_id"] == stay]
    assert mine and mine[0]["owed"] == 5000 and not mine[0]["can_move"]
    assert stay_others(stay, cashier)["owed"] == 5000
    assert stay in [r["stay_id"] for r in list_split_stays(cashier)["stays"]]
    with tx() as c:
        from src.fin import company_access
        main = q1(c, "SELECT id FROM fin_legal_entities WHERE code = %s", (company_access.main_books(),))
        if main:
            ok, msg, details = controls._ward_stays(c, main["id"], dt.date.today())
            assert not ok and part["bill_number"] in str(details)

    bh.discharge_owing(stay, bh.VoidRequest(reason="Family to pay tomorrow"), make.user(("admin",)))
    assert float(q1(conn, "SELECT discharge_owing_amount FROM royan_encounters WHERE id = %s", (stay,))["discharge_owing_amount"]) >= 5000
    waiting = [v for v in SB.awaiting_payment() if v["encounter_id"] == stay]
    assert waiting and part["bill_number"] in [b["bill_number"] for b in waiting[0]["bills"]]


def test_after_discharge_owing_the_stay_bill_lists_the_other_bills_and_brings_them_onto_one_bill(conn, make):
    """The case at the hospital: the meals were on a visit opened before the stay, and the patient was discharged owing
    before anyone merged them. The stay bill lists them; one press makes one bill for the whole stay."""
    from src.routers.billing_stay_charges import gather_stay
    cashier = make.user(("cashier",))
    p = make.patient()
    meals_visit = make.visit(p, kind="outpatient", status="consulting")          # opened first
    stay = make.visit(p, kind="outpatient", status="lab_ordered")                # the lab-only visit the patient was admitted on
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
    # those were made before the guardrail (stay_visit.onto_stay): here, before the patient is in the bed
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    bed = q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                      VALUES (%s, '1', 'occupied', %s, %s, now()) RETURNING id""", (w, stay, p))["id"]
    conn.cursor().execute("UPDATE royan_encounters SET bed_id = %s WHERE id = %s", (bed, stay))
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


def test_tests_paid_at_opd_before_admission_print_apart_and_show_paid_on_the_bill(conn, make):
    """The hospital's case: blood and PCV paid as an outpatient (₦193,000), then the patient was admitted on that visit. The
    stay invoice counted them again in the lab charges. Now they print apart and the bill panel marks them paid at OPD."""
    from src.routers.billing_documents import get_bill_invoice
    cashier = make.user(("cashier",))
    p = make.patient()
    visit = make.visit(p, kind="outpatient", status="lab_ordered")
    opd = bh.create_coverage_bill(visit, p, [{"description": "BLOOD (PINT)", "category": "lab", "quantity": 2, "unit_price": 95000, "source": "counter_service", "source_id": f"b{uid()}"},
                                             {"description": "PCV", "category": "lab", "quantity": 1, "unit_price": 3000, "source": "counter_service", "source_id": f"c{uid()}"}], cashier)["bill"]
    bh.record_payment(opd["id"], bh.PaymentCreate(amount=193000, payment_method="cash"), cashier)
    conn.cursor().execute("UPDATE royan_payments SET received_at = now() - interval '2 hours' WHERE billing_id = %s", (opd["id"],))
    conn.cursor().execute("UPDATE royan_billing SET billed_at = now() - interval '3 hours' WHERE id = %s", (opd["id"],))
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    bed = q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                      VALUES (%s, '1', 'occupied', %s, %s, now() - interval '1 hour') RETURNING id""", (w, visit, p))["id"]
    conn.cursor().execute("UPDATE royan_encounters SET bed_id = %s WHERE id = %s", (bed, visit))
    stay_bill = bh.create_coverage_bill(visit, p, [{"description": "Ward bed 1", "category": "ward", "quantity": 1, "unit_price": 35000, "source": "room_nights", "source_id": f"{visit}:{bed}:{int(dt.datetime.now().timestamp()) - 3600}"},
                                                   {"description": "FBC", "category": "lab", "quantity": 1, "unit_price": 5000, "source": "counter_service", "source_id": f"f{uid()}"}], cashier)["bill"]

    inv = get_bill_invoice(stay_bill["id"], False, True, cashier)
    assert [i["description"] for i in inv["items"] if i["category"] == "lab"] == ["FBC"]              # lab charges: ₦5,000, not ₦198,000
    assert float(inv["bill"]["total_amount"]) == 40000 + inv["not_billed"]                            # the nursing so far is not billed yet
    assert inv["before_admission"]["bills"] == [opd["bill_number"]] and inv["before_admission"]["paid"] == 193000
    assert float(inv["bill"]["outstanding"]) == 40000 + inv["not_billed"]                                               # the balance is the same as before

    lines = bh.get_bill(stay_bill["id"], cashier)["bill"]["stay_lines"]
    assert sorted((l["description"], l["paid_before_admission"]) for l in lines) == [("BLOOD (PINT)", True), ("PCV", True)]
