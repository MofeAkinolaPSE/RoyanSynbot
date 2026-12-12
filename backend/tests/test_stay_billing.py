"""Billing a ward stay: how many nights a bed is charged for (services/stay_billing)."""
import datetime as dt

from src.services.stay_billing import nights_between

T = dt.datetime(2026, 12, 15, 20, 0, tzinfo=dt.timezone.utc)


def nights(hours):
    return nights_between(T, T + dt.timedelta(hours=hours))


def test_first_night_counts_at_once_then_one_every_24_hours():
    assert [nights(h) for h in (0, 1, 24, 25, 48, 50)] == [1, 1, 1, 2, 2, 3]


def test_no_night_before_the_bed_starts_charging():
    # moved after tonight was billed at the old bed: the new bed starts tomorrow
    assert nights(-3) == 0


def test_a_move_neither_loses_nor_doubles_a_night():
    # 50 hours = 3 nights: 2 full days at the old bed, the running day at the new one
    assert nights(50) == 2 + nights_between(T + dt.timedelta(days=2), T + dt.timedelta(hours=50))
