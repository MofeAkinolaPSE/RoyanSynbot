"""Money on the patient's card shows on the cashier's list of bills, private or HMO (cashier, 30 Dec 2026), and only on
the bills of a company that takes the card."""
from src.fin import wallet
from src.routers import billing_hospital as bh


def _list(patient, user):
    return bh.list_bills(patient_id=patient, encounter_id=None, status=None, entity=None, payer=None, care=None, q=None,
                         clinic=None, private_only=False, limit=50, user=user)["bills"]


def test_the_card_balance_is_on_the_bills_the_card_can_pay(conn, make, monkeypatch):
    cashier = make.user(("cashier",))
    p = make.patient(); v = make.visit(p)
    hospital = make.bill(p, v, [("Consultation", 1, 5000)])
    scan = make.bill(p, v, [("X-ray", 1, 8000)])
    conn.cursor().execute("UPDATE royan_billing SET entity = 'SCANCARE' WHERE id = %s", (scan["id"],))
    monkeypatch.setattr(wallet, "balances", lambda c, ids: {p: 12000.0} if p in ids else {})
    by_id = {b["id"]: b for b in _list(p, cashier)}
    assert by_id[hospital["id"]]["on_card"] == 12000
    assert "on_card" not in by_id[scan["id"]]                              # Scancare takes no card

    monkeypatch.setattr(wallet, "balances", lambda c, ids: {})
    assert all("on_card" not in b for b in _list(p, cashier))              # nothing on the card: no mark
