"""Carrying over the ward from Hope: reading its notes (services/hope_inpatients)."""
import datetime as dt

from src.routers.wards import INPATIENT_DEPARTMENT
from src.services.hope_inpatients import _admission_note, _short, _text, _when


def test_hope_note_text_is_plain():
    assert _text("Fever<br />\r\nNo cough &amp; BP &lt; 90") == "Fever\n\nNo cough & BP < 90"
    assert _text(r"one\r\ntwo") == "one\ntwo"
    assert _text("temp <38 and >36") == "temp <38 and >36"      # not a tag
    assert _text(None) == ""


def test_admission_note_is_the_one_that_admits_not_a_later_review():
    review = {"plan": "continue", "content": "was admitted yesterday, currently on admission"}
    admit = {"plan": "- ADMIT<br />- IV fluids", "content": ""}
    clinic = {"plan": "refer", "content": "seen in clinic"}
    assert _admission_note([review, admit, clinic]) is admit    # newest first
    assert _admission_note([clinic]) is clinic
    assert _admission_note([]) is None


def test_hope_times_go_out_as_hope_showed_them():
    assert _when(dt.datetime(2026, 12, 11, 7, 55, 55, tzinfo=dt.timezone.utc)) == "2026-12-11T07:55:55"
    assert _when(None) is None


def test_short_cuts_at_a_word():
    assert _short("a  bc\ndef", 20) == "a bc def"
    assert _short("alpha beta gamma", 12) == "alpha beta…"


def test_ward_visits_use_a_department_the_database_accepts():
    # the ward's own name ("First Floor") breaks royan_encounters_department_check and nobody could be admitted
    assert INPATIENT_DEPARTMENT == "Inpatient Ward"
