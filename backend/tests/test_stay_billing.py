"""Billing a ward stay: the nights a bed is charged for and the days of nursing (services/stay_billing)."""
import datetime as dt

from src.services.stay_billing import LAGOS, night_starts, nights_between, nursing_days


def at(day, hour, minute=0):
    return dt.datetime(2026, 12, day, hour, minute, tzinfo=LAGOS)


def test_first_night_counts_at_once_then_one_at_every_noon():
    assert [nights_between(at(15, 20), e) for e in (at(15, 20), at(16, 11, 59), at(16, 12), at(17, 11), at(17, 12))] == [1, 1, 2, 2, 3]


def test_noon_of_the_day_they_came_in_adds_nothing():
    assert [nights_between(at(15, 9), e) for e in (at(15, 11), at(15, 13), at(16, 9), at(16, 12))] == [1, 1, 1, 2]


def test_no_night_before_the_bed_starts_charging():
    # moved after tonight was billed at the old bed: the new bed starts at the next noon
    assert nights_between(night_starts(at(15, 20), 1), at(16, 10)) == 0
    assert nights_between(night_starts(at(15, 20), 1), at(16, 12)) == 1


def test_a_move_neither_loses_nor_doubles_a_night():
    start = at(15, 20)
    for now in (at(16, 10), at(16, 15), at(17, 11), at(18, 23)):
        nights = nights_between(start, now)
        assert nights == (nights - 1) + nights_between(night_starts(start, nights - 1), now)
        assert nights_between(night_starts(start, nights), now) == 0        # tonight is on a bill already


def test_nursing_counts_the_day_they_came_in_and_every_midnight():
    assert [nursing_days(at(15, 20), e) for e in (at(15, 21), at(15, 23, 59), at(16, 0), at(16, 23), at(17, 0))] == [1, 1, 2, 2, 3]
