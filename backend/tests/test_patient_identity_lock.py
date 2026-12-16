"""First name, last name, gender and date of birth lock once filled in; only an administrator changes them (16 Dec 2026)."""
import datetime as dt

from src.routers.patient_registration import identity_changes

PATIENT = {"first_name": "Ada", "last_name": "Obi", "gender": "female", "date_of_birth": "1990-05-01"}


def test_sending_the_same_details_back_changes_nothing():
    assert identity_changes(PATIENT, {**PATIENT, "gender": "Female", "date_of_birth": dt.date(1990, 5, 1), "phone": "0803"}) == {}


def test_a_real_change_is_reported_with_the_old_and_new_value():
    assert identity_changes(PATIENT, {"last_name": "Eze"}) == {"last_name": ("Obi", "Eze")}
    assert identity_changes(PATIENT, {"date_of_birth": dt.date(1991, 5, 1)}) == {"date_of_birth": ("1990-05-01", "1991-05-01")}


def test_a_blank_or_unknown_value_can_be_filled_in_by_anyone():
    out = identity_changes({**PATIENT, "gender": None, "last_name": "Unknown"}, {"gender": "female", "last_name": "Obi"})
    assert {k: old for k, (old, _) in out.items()} == {"gender": None, "last_name": None}
