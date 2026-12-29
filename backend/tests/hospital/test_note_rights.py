"""Who may change a note (client, 18 and 23 Dec 2026), as every notes list shows it: the writer, any doctor, any nurse on a
nurses' note. A signed nurses' note is still editable by default (28 Dec); where the hospital locks it, it is locked for
everyone (add an addendum instead)."""
from src.routers.queue_clinical import mark_mine
from src.services import hospital_settings as hs


def _note(author, note_type="nursing", signed=False, hope=False):
    return {"author_id": author["sub"], "note_type": note_type, "signed_at": "2026-12-28T10:00:00Z" if signed else None,
            "external_source": "hope" if hope else None}


def test_the_nurse_who_wrote_an_unsigned_note_can_edit_and_sign_it(conn, make):
    nurse = make.user(("nurse",))
    n = mark_mine([_note(nurse)], nurse)[0]
    assert n["mine"] and n["can_modify"] and not n["locked"]


def test_another_nurse_can_edit_a_nurses_note_but_not_a_doctors(conn, make):
    writer, other, doctor = make.user(("nurse",)), make.user(("nurse",)), make.user(("doctor",))
    assert mark_mine([_note(writer)], other)[0]["can_modify"]
    n = mark_mine([_note(doctor, note_type="soap")], other)[0]
    assert not n["mine"] and not n["can_modify"]


def test_a_signed_nurses_note_is_locked_even_for_its_writer(conn, make):
    hs.set_value(conn, "signed_nursing_note", "locked")
    nurse, doctor = make.user(("nurse",)), make.user(("doctor",))
    n = mark_mine([_note(nurse, signed=True)], nurse)[0]
    assert n["mine"] and n["locked"] and not n["can_modify"]
    assert not mark_mine([_note(nurse, signed=True)], doctor)[0]["can_modify"]
    assert mark_mine([_note(nurse, signed=True, hope=True)], doctor)[0]["can_modify"]   # Hope kept no signatures


def test_a_doctor_can_modify_any_doctors_note(conn, make):
    a, b = make.user(("doctor",)), make.user(("doctor",))
    assert mark_mine([_note(a, note_type="soap", signed=True)], b)[0]["can_modify"]
