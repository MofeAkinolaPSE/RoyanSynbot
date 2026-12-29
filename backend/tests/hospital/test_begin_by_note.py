"""The urology list (client, 29 Dec 2026): a patient the doctor wrote a note on stayed red ("Ready for doctor") because
nobody pressed Begin. The doctor's note now begins the visit; a nurse's does not."""
import src.db
from src.fin.db import q1
from src.services import visit_doctor


def _visit(conn, **kw):
    pat = q1(conn, "SELECT id FROM royan_patients ORDER BY id LIMIT 1")
    return q1(conn, """INSERT INTO royan_encounters (patient_id, status, clinic_specialty, encounter_type, payer_type, queue_number, bed_id)
                       VALUES (%s, %s, 'Urology', 'outpatient', 'hmo', 'OPD-T97', %s) RETURNING id""",
              (pat["id"], kw.get("status", "nurse_assessment"), kw.get("bed")))["id"]


def _doctor(conn):
    return q1(conn, """SELECT s.id::text AS sid, s.user_id::text AS uid FROM royan_staff s
                       WHERE s.role = 'doctor' AND s.user_id IS NOT NULL AND COALESCE(s.is_active, true) LIMIT 1""")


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
