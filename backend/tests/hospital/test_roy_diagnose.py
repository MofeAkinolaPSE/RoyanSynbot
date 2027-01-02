"""Roy reads the named patient before answering "shows admitted but is not" (client, 2 Jan 2027). It told a pharmacist
to discharge a stay that never existed; the fix was Make outpatient."""
from src.fin.db import q1
from src.services import roy_diagnose as RD

from .conftest import uid

NURU = ("{name} is showing admitted on the pharmacy side but she was not admitted and she is not on the ward. "
        "Kindly help fix it")


def _named(conn, make):
    p = make.patient()
    letters = lambda: "".join(chr(97 + ord(c) % 26) for c in uid()[:8])     # a name is letters only
    first, last = "omo" + letters(), "eku" + letters()
    q1(conn, "UPDATE royan_patients SET first_name = %s, middle_name = 'Victoria', last_name = %s WHERE id = %s RETURNING id",
       (first.upper(), last.upper(), p))
    return p, f"{first.upper()} VICTORIA {last.upper()}"


def test_an_outpatient_marked_inpatient_is_told_to_make_outpatient_not_to_discharge(conn, make):
    p, name = _named(conn, make)
    make.visit(p, kind="inpatient", status="pharmacy_dispensing")
    out = RD.patient_status(NURU.format(name=name), {"pharmacist"})
    assert "LIVE PATIENT STATUS" in out and name in out.upper()
    assert "NO BED AND NO ADMISSION REQUEST" in out and "**Make outpatient**" in out
    assert "Nothing needs discharging" in out


def test_a_patient_in_a_bed_is_admitted_and_found_by_hospital_number(conn, make):
    p, _ = _named(conn, make)
    stay = make.visit(p, kind="inpatient", status="admitted")
    w = q1(conn, "INSERT INTO royan_wards (name, ward_type, daily_rate) VALUES (%s, 'general', 0) RETURNING id", ("Ward " + uid(),))["id"]
    q1(conn, """INSERT INTO royan_beds (ward_id, bed_number, status, current_encounter_id, current_patient_id, admitted_at)
                VALUES (%s, '7', 'occupied', %s, %s, now()) RETURNING id""", (w, stay, p))
    mrn = q1(conn, "SELECT mrn FROM royan_patients WHERE id = %s", (p,))["mrn"]
    if RD._MRN.fullmatch(mrn):
        out = RD.patient_status(f"why is {mrn.lower()} showing admitted?", {"nurse"})
    else:
        out = RD.patient_status(NURU.format(name=q1(conn, "SELECT concat_ws(' ', first_name, last_name) AS n FROM royan_patients WHERE id = %s", (p,))["n"]), {"nurse"})
    assert "ADMITTED: in" in out and "bed 7" in out and "Discharge patient" in out


def test_no_patient_named_or_not_staff_reads_nothing(conn, make):
    p, name = _named(conn, make)
    make.visit(p, kind="inpatient")
    assert RD.patient_status("why does the pharmacy show admitted for some patients?", {"pharmacist"}) == ""
    assert RD.patient_status(NURU.format(name=name), {"customer"}) == ""
