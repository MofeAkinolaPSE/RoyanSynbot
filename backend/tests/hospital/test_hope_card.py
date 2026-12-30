"""Money left on a Hope card counts only when staff confirm it (client, 30 Dec 2026): shown "to check", brought onto the
Roy card against opening balance equity (no money received today), or marked as already used; undone by finance."""
import pytest

from src.fin import wallet
from src.fin.context import resolve_entity
from src.fin.db import ex, q1
from src.services import hope_card as hc

from .conftest import uid


def _hope(conn, p, kind, amount, mode="Cash"):
    ex(conn, """INSERT INTO royan_patient_card_transactions (patient_id, instrument_type, mode_type, amount, transacted_at, external_source, external_id)
                VALUES (%s, %s, %s, %s, now() - interval '30 days', 'test', %s)""", (p, kind, mode, amount, "t" + uid()))


def _fails(fn, status):
    with pytest.raises(hc.HopeCardError) as e:
        fn()
    assert e.value.status == status, e.value.detail
    return e.value.detail


def test_a_hope_balance_is_checked_before_it_is_on_the_card(conn, make):
    cashier, finance = make.user(("cashier",)), make.user(("finance",))
    p = make.patient()
    _hope(conn, p, "deposit", 10000); _hope(conn, p, "Payment", 3000, "Patient Card")
    s = hc.summary(p, cashier)
    assert s["balance"] == 7000 and s["state"] == "to_check" and s["can_decide"] and not s["can_undo"]
    assert float(wallet.balance(conn, resolve_entity(conn, None), p)) == 0          # nothing in the books yet
    assert p in {x["patient_id"] for x in hc.to_check(1000)["patients"]}

    _fails(lambda: hc.bring_onto_card(p, 7500, "patient showed the Hope receipt", cashier), 422)   # more than Hope shows
    _fails(lambda: hc.bring_onto_card(p, 5000, "", cashier), 422)                                 # how it was checked
    out = hc.bring_onto_card(p, 5000, "patient showed the Hope receipt", cashier)
    assert float(out["balance"]) == 5000
    rec = q1(conn, "SELECT * FROM fin_customer_receipts WHERE id::text = %s", (out["check"]["receipt_id"],))
    assert rec["source_type"] == "HOPE_CARD" and rec["method"] == "OTHER"
    debit = q1(conn, """SELECT a.code FROM fin_journal_lines l JOIN fin_accounts a ON a.id = l.account_id
                        WHERE l.journal_id = %s AND l.debit > 0""", (rec["journal_id"],))
    obe = q1(conn, """SELECT a.code FROM fin_account_mappings m JOIN fin_accounts a ON a.id = m.account_id
                      WHERE m.legal_entity_id = %s AND m.mapping_key = 'OPENING_BALANCE_EQUITY'""", (resolve_entity(conn, None),))
    assert debit["code"] == obe["code"]                                            # not cash: opening balance equity
    assert p not in {x["patient_id"] for x in hc.to_check(1000)["patients"]}
    _fails(lambda: hc.already_used(p, "used", cashier), 409)                        # decided once

    _fails(lambda: hc.undo(p, "wrong patient", cashier), 403)                       # admin or finance only
    assert hc.summary(p, finance)["can_undo"]
    hc.undo(p, "wrong patient", finance)
    assert float(wallet.balance(conn, resolve_entity(conn, None), p)) == 0
    assert q1(conn, "SELECT status FROM fin_customer_receipts WHERE id = %s", (rec["id"],))["status"] == "VOID"
    s = hc.summary(p, cashier)
    assert s["state"] == "to_check" and s["history"][0]["undo_reason"] == "wrong patient"

    hc.already_used(p, "patient says it was used for the delivery in 2025", cashier)
    s = hc.summary(p, cashier)
    assert s["state"] == "decided" and s["check"]["decision"] == "cleared"
    assert float(wallet.balance(conn, resolve_entity(conn, None), p)) == 0


def test_a_card_number_typed_as_money_is_flagged_and_not_brought_over(conn, make):
    cashier = make.user(("cashier",))
    p = make.patient()
    _hope(conn, p, "deposit", 231412001833, "Debit Card"); _hope(conn, p, "deposit", 4000)
    s = hc.summary(p, cashier)
    assert s["looks_wrong"] and any(e["odd"] for e in s["entries"])
    _fails(lambda: hc.bring_onto_card(p, 231412005833, "as Hope shows", cashier), 422)
    assert float(hc.bring_onto_card(p, 4000, "patient showed the receipt for 4,000", cashier)["balance"]) == 4000


def test_nothing_to_check_when_the_hope_card_is_empty(conn, make):
    p = make.patient()
    _hope(conn, p, "deposit", 2000); _hope(conn, p, "refund", 2000)
    assert hc.summary(p, make.user(("cashier",)))["state"] == "nothing"
