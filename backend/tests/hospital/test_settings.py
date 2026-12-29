"""Settings > Hospital rules: each rule works both ways, and a server that never opens Settings runs as Royan does."""
import datetime as dt

import pytest
from fastapi import HTTPException

from src.fin.db import q1
from src.routers import hospital_settings as router
from src.routers.queue_clinical import mark_mine
from src.services import hospital_settings as hs
from src.services.coverage import price_payer_id
from src.services.stay_billing import LAGOS, night_starts, nights_between

from .conftest import uid


@pytest.fixture(autouse=True)
def fresh(conn):
    hs.clear_cache()
    yield
    hs.clear_cache()          # the test's choices are rolled back; nothing cached may outlive them


def _choose(conn, key, value):
    hs.set_value(conn, key, value)


def test_with_nothing_chosen_every_rule_is_royans(conn):
    conn.cursor().execute("DELETE FROM royan_billing_settings WHERE key = ANY(%s)", (list(hs.SETTINGS),))
    assert {s["key"]: s["value"] for s in hs.listing()["settings"]} == {k: v["default"] for k, v in hs.SETTINGS.items()}
    assert hs.get("hmo_member_paying_privately") == "own_list"
    assert hs.get("signed_nursing_note") == "editable" and hs.get("bed_night_rule") == "noon"


def test_only_a_listed_choice_is_saved(conn, make):
    admin = make.user(("admin",))
    with pytest.raises(HTTPException) as e:
        router.save_setting("bed_night_rule", router.SettingValue(value="hourly"), admin)
    assert e.value.status_code == 422
    with pytest.raises(HTTPException):
        router.save_setting("no_such_rule", router.SettingValue(value="x"), admin)
    out = router.save_setting("bed_night_rule", router.SettingValue(value="every_24h"), admin)["settings"]
    rule = next(s for s in out if s["key"] == "bed_night_rule")
    assert rule["value"] == "every_24h" and rule["changed"]


def test_a_signed_nurses_note_locked_or_still_editable(conn, make):
    nurse = make.user(("nurse",))
    note = lambda: {"author_id": nurse["sub"], "note_type": "nursing", "signed_at": "2026-12-28T10:00:00Z", "external_source": None}
    n = mark_mine([note()], nurse)[0]
    assert not n["locked"] and n["can_modify"]                       # still editable, Royan's choice from 28 Dec
    _choose(conn, "signed_nursing_note", "locked")
    n = mark_mine([note()], nurse)[0]
    assert n["locked"] and not n["can_modify"]


def test_bed_nights_at_noon_or_every_24_hours(conn):
    came = dt.datetime(2026, 12, 20, 20, 0, tzinfo=LAGOS)            # 8 pm
    next_day = dt.datetime(2026, 12, 21, 13, 0, tzinfo=LAGOS)        # 1 pm the day after: 17 hours
    assert nights_between(came, next_day) == 2                       # the first night, and another at 12 noon
    assert night_starts(came, 1) == dt.datetime(2026, 12, 21, 12, 0, tzinfo=LAGOS)
    _choose(conn, "bed_night_rule", "every_24h")
    assert nights_between(came, next_day) == 1                       # not yet 24 hours
    assert nights_between(came, came + dt.timedelta(hours=24, minutes=1)) == 2
    assert night_starts(came, 1) == came + dt.timedelta(days=1)


def test_an_hmo_member_paying_privately_at_our_prices_or_their_hmos(conn, make):
    hmo = q1(conn, "INSERT INTO royan_hmos (name, code) VALUES (%s, %s) RETURNING id", ("Test HMO " + uid(), "H" + uid()))["id"]
    p = make.patient()
    q1(conn, """INSERT INTO royan_patient_insurance (patient_id, hmo_id, membership_id, is_primary, status)
                VALUES (%s, %s, %s, TRUE, 'active') RETURNING id""", (p, hmo, "M" + uid()))
    v = q1(conn, """INSERT INTO royan_encounters (patient_id, encounter_type, status, payer_type)
                    VALUES (%s, 'outpatient', 'consulting', 'private') RETURNING id""", (p,))["id"]
    assert price_payer_id(v, p) is None                              # our own list, like any private patient
    _choose(conn, "hmo_member_paying_privately", "hmo_price")
    assert int(price_payer_id(v, p)) == int(hmo)


def test_the_list_stays_tidy():
    """Every setting in a fixed category, two-way rules as a switch, labels not repeated, defaults among the choices."""
    names = {c["name"] for c in hs.CATEGORIES}
    labels = [s["label"] for s in hs.SETTINGS.values()]
    assert len(labels) == len(set(labels))
    for key, s in hs.SETTINGS.items():
        values = [c for c, _ in s["choices"]]
        assert s["group"] in names, f"{key}: put it in one of the CATEGORIES"
        assert s["default"] in values and s["help"].strip()
        if len(values) == 2:
            assert s.get("on") in values, f"{key}: a two-way rule is a switch; say which choice is on"
