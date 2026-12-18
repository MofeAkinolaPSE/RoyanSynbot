"""Reading the old system's antenatal notes (invented text, no patient's)."""
from datetime import date

from src.services import antenatal_history as ah

SEEN = date(2026, 11, 3)


def test_dates_as_the_doctors_write_them():
    assert ah.read_date("- 26/7/2026") == date(2026, 7, 26)
    assert ah.read_date(": 9/OCT/2026") == date(2026, 10, 9)
    assert ah.read_date(" jan 29th 2020") == date(2020, 1, 29)
    assert ah.read_date(": 21/1//17") == date(2017, 1, 21)
    assert ah.read_date(" CURRENTLY ON") is None


def test_a_slip_in_the_due_date_gives_way_to_the_last_period():
    d = ah.read_dates("whose LMP- 22/9/26, EGA today is 6+0 weeks, EDD- 29/6/26.", SEEN)
    assert "edd" not in d and ah.due_date(d, SEEN)[0] == date(2027, 6, 29)


def test_weeks():
    for text, days in (("EGA = 35W-1D", 244), ("EGA = 36W+5D", 257), ("GA AT BOOKING: 14/52", 98), ("GA - 20+/52", 140), ("EGA of 38weeks + 6days", 272),
                       ("EGA today is 16+6 weeks", 118), ("at 34 weeks 4 days gestation", 242)):
        assert ah.read_ega(text) == days, text
    assert ah.read_ega("GCS 15/15, RBS 103") is None


def test_parity_blood_and_screening():
    assert ah.read_parity("Para:G2,P1+0") == {"gravida": 2, "para": 1}
    assert ah.read_parity("Para: 1+1") == {"gravida": 3, "para": 1}
    assert ah.read_parity("A primigravida whose") == {"gravida": 1, "para": 0}
    assert ah.read_blood("Group: O Neg \nGenotype: HB AS") == {"blood_group": "O", "rhesus": "negative", "genotype": "AS"}
    assert ah.read_screening("HIV SCREENING: ?   HBSAG ?") == {}
    assert ah.read_screening("HEPATITIS B : \tNEGATIVE\nHIV 1&2 : NEGATIVE") == {"hbsag": "negative", "hiv_status": "negative"}


def test_risks_leave_out_what_she_does_not_have_and_drips():
    assert ah.read_risks("nil hx of PIH. IVF 5D/S 1L 8HLY") == []
    assert ah.read_risks("IVF-conceived, 1 previous scar") == ["Previous caesarean", "IVF pregnancy"]


def test_clinic_visit():
    v = ah.read_visit("C/O NIL\nEGA = 33WKS\nSFH = 34CM\nLONG/CEPH\nFHR: 147bpm\nB.P: 110/70 MMHG\nPatient Weight: 82.8 kg\nSEE IN 2WKS", SEEN)
    assert (v["fundal_height_cm"], v["presentation"], v["fetal_heart_rate"], v["bp_systolic"], v["weight_kg"], v["next_visit_date"]) == (34, "cephalic", 147, 110, 82.8, date(2026, 11, 17))


def test_birth_is_read_only_when_it_happened_that_day():
    b = ah.read_delivery("moved to the labour room, she was delivered of a live female neonate at 6.46am, weight 3.2kg")
    assert (b["mode"], b["sex"], b["time"], b["weight"]) == ("svd", "female", "06:46", 3.2)
    assert ah.read_delivery("she was delivered of live female neonate via c/s 19days ago") is None


def _n(i, day, text, kind="soap"):
    return {"id": i, "encounter_id": i, "day": day, "kind": kind, "text": text}


def test_one_record_per_pregnancy():
    notes = [_n(1, date(2024, 2, 1), "Antenatal Clinic Initial Visit\nPara:G1,P0\nLMP - 1/12/2023 EDD - 7/9/2024"), _n(2, date(2024, 8, 1), "SFH 34CM FHHR"),
             _n(3, date(2024, 9, 3), "taken to theater where she was delivered of a live male baby at 2.10pm", "nursing"),
             _n(4, date(2026, 9, 1), "EGA 10WKS\nSFH 12CM FHHR")]
    bills = [{"day": date(2024, 2, 1), "service": "ANTENATAL CONSULTATION -PER PREGNANCY"}, {"day": date(2024, 9, 4), "service": "CAESERIAN SECTION (FIRST TIME)"}]
    first, second = ah.pregnancies(notes, bills, [], date(2026, 12, 18))
    assert (first["status"], first["delivery"]["mode"], first["delivery"]["day"], len(first["visits"])) == ("delivered", "cs", date(2024, 9, 3), 2)
    assert (second["status"], second["edd"], second["booked_here"]) == ("active", date(2027, 3, 30), False)


def test_born_here_without_antenatal_care_here():
    only = ah.pregnancies([], [{"day": date(2025, 5, 5), "service": "NORMAL DELIVERY"}], [], date(2026, 12, 18))
    assert len(only) == 1 and only[0]["unbooked"] and only[0]["delivery"]["mode"] == "svd"
