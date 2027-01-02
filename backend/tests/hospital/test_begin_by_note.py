"""The urology list (client, 29 Dec 2026): a patient the doctor wrote a note on stayed red ("Ready for doctor") because
nobody pressed Begin. The doctor's note now begins the visit; a nurse's does not."""
import src.db
from src.fin.db import q1
from src.services import visit_doctor


def _visit(conn, **kw):
    pat = {"id": q1(conn, "INSERT INTO royan_patients (mrn, first_name, last_name) VALUES ('T-BBN', 'Test', 'Patient') RETURNING id")["id"]}
    return q1(conn, """INSERT INTO royan_encounters (patient_id, status, clinic_specialty, encounter_type, payer_type, queue_number, bed_id)
                       VALUES (%s, %s, 'Urology', 'outpatient', 'hmo', 'OPD-T97', %s) RETURNING id""",
              (pat["id"], kw.get("status", "nurse_assessment"), kw.get("bed")))["id"]


def _doctor(conn):
    """A doctor of its own: CI runs on an empty database (it used to take the hospital's first doctor)."""
    u = q1(conn, "INSERT INTO royan_users (email, hashed_password, roles, is_active) VALUES ('bbn@test.local', 'x', ARRAY['doctor'], TRUE) RETURNING id::text AS id")
    s = q1(conn, """INSERT INTO royan_staff (staff_number, full_name, department, designation, user_id)
                    VALUES ('S-BBN', 'Dr Test', 'OPD', 'Doctor', %s::uuid) RETURNING id::text AS id""", (u["id"],))
    return {"sid": s["id"], "uid": u["id"]}


def test_the_doctors_note_begins_the_visit(conn, monkeypatch):
    monkeypatch.setattr(src.db, "audit_event", lambda *a, **k: None)
    d = _doctor(conn)
    enc = _visit(conn)
    assert visit_doctor.begin_by_note(enc, {"sub": d["uid"], "roles": ["doctor"]}) is True
    row = q1(conn, "SELECT status, consultation_at, doctor_id::text AS doctor_id FROM royan_encounters WHERE id = %s", (enc,))
    assert row["status"] == "consulting" and row["consultation_at"] and row["doctor_id"] == d["sid"]
    assert visit_doctor.begin_by_note(enc, {"sub": d["uid"], "roles": ["doctor"]}) is False      # begun already: nothing moves


def test_a_nurses_note_leaves_the_visit_as_it_is(conn, monkeypatch):
    monkeypatch.setattr(src.db, "audit_event", lambda *a, **k: None)
    d = _doctor(conn)
    enc = _visit(conn)
    assert visit_doctor.begin_by_note(enc, {"sub": d["uid"], "roles": ["nurse"]}) is False
    assert q1(conn, "SELECT status FROM royan_encounters WHERE id = %s", (enc,))["status"] == "nurse_assessment"
