"""A note added later to an earlier visit (client, 2 Jan 2027): the patient was seen, the note was not written that day.
It goes on that visit, says it is a late entry, and does not put the old visit back on a queue."""
import pytest
from fastapi import HTTPException

from src.fin.db import ex, q1
from src.routers.queue_clinical import EncounterNoteCreate      # first, as the app loads it: it brings queue_notes in
from src.routers import queue_notes


@pytest.fixture(autouse=True)
def _quiet(monkeypatch):
    monkeypatch.setattr(queue_notes, "audit_event", lambda *a, **k: None)


def _old_visit(conn, make, days=3):
    enc = make.visit(make.patient(), status="nurse_assessment")
    ex(conn, "UPDATE royan_encounters SET created_at = now() - make_interval(days => %s) WHERE id = %s", (days, enc))
    return enc


def _late_lines(conn, note_id):
    return q1(conn, "SELECT count(*) AS n, max(content) AS content FROM royan_encounter_note_addenda WHERE note_id = %s AND reason = 'Late entry'",
              (note_id,))


def test_a_note_on_an_earlier_visit_says_it_was_written_later_and_leaves_the_visit_as_it_was(conn, make):
    doctor = make.user(("doctor",), name="Dr Late")
    enc = _old_visit(conn, make)
    res = queue_notes.add_encounter_note(enc, EncounterNoteCreate(note_type="soap", subjective="Headache 3 days", plan="Paracetamol"), doctor)
    note = res["note"]
    assert note["encounter_id"] == enc and note["signed_at"]
    late = _late_lines(conn, note["id"])
    assert late["n"] == 1 and late["content"].startswith("Late entry: written on ") and "for the visit of" in late["content"]
    assert q1(conn, "SELECT status FROM royan_encounters WHERE id = %s", (enc,))["status"] == "nurse_assessment"


def test_a_note_on_todays_visit_is_not_a_late_entry(conn, make):
    doctor = make.user(("doctor",))
    enc = make.visit(make.patient(), status="consulting")
    note = queue_notes.add_encounter_note(enc, EncounterNoteCreate(content="Seen today"), doctor)["note"]
    assert _late_lines(conn, note["id"])["n"] == 0


def test_only_a_clinician_adds_a_note_to_an_earlier_visit(conn, make):
    enc = _old_visit(conn, make)
    with pytest.raises(HTTPException) as e:
        queue_notes.add_encounter_note(enc, EncounterNoteCreate(content="Late"), make.user(("cashier",)))
    assert e.value.status_code == 403


def test_a_ward_stays_daily_note_is_not_a_late_entry(conn, make):
    doctor = make.user(("doctor",))
    enc = make.visit(make.patient(), kind="inpatient", status="admitted")
    ex(conn, "UPDATE royan_encounters SET created_at = now() - interval '4 days' WHERE id = %s", (enc,))
    note = queue_notes.add_encounter_note(enc, EncounterNoteCreate(content="Ward round: improving"), doctor)["note"]
    assert _late_lines(conn, note["id"])["n"] == 0


def test_a_visit_waiting_for_its_results_goes_on_and_is_not_a_late_entry(conn, make):
    from src.routers.queue_clinical import get_encounter
    doctor = make.user(("doctor",))
    enc = _old_visit(conn, make, days=1)
    assert get_encounter(enc, doctor)["late_note_for"]                 # the note writer is told: a late entry, no orders
    ex(conn, "UPDATE royan_encounters SET status = 'awaiting_results', results_plan = 'returning' WHERE id = %s", (enc,))
    assert get_encounter(enc, doctor)["late_note_for"] is None
    note = queue_notes.add_encounter_note(enc, EncounterNoteCreate(content="Results reviewed"), doctor)["note"]
    assert _late_lines(conn, note["id"])["n"] == 0
