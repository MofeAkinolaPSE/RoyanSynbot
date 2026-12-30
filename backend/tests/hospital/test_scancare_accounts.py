"""Scancare Accounts (client, 30 Dec 2026): "Scancare Books should also be under Scancare... he doesn't need to have access
to Royan data, just Scancare." An account that is only Scancare's opens Scancare's books and Scancare's bills, nothing else."""
import pytest
from fastapi import HTTPException

from src.fin import company_access as ca
from src.routers import billing_hospital as bh
from src.services import companies as co


@pytest.fixture(autouse=True)
def fresh(conn):
    co.clear_cache()
    yield
    co.clear_cache()


def test_a_scancare_only_account_opens_scancares_books_only(conn, make):
    scn = ca.scancare_books()
    if not scn:
        pytest.skip("no separate scan company with books of its own")
    acc = make.user(("scancare_accounts",))
    assert ca.scancare_only(acc["roles"]) and not ca.scancare_only(["scancare_accounts", "finance"])
    assert ca.allowed(conn, acc["sub"], acc["roles"]) == [scn]
    # even when Royan's books were ticked for the person on User Access
    conn.cursor().execute("UPDATE royan_users SET books_companies = %s WHERE id::text = %s", ([ca.main_books(), scn], acc["sub"]))
    assert ca.allowed(conn, acc["sub"], acc["roles"]) == [scn]
    # a hospital accountant keeps the hospital's books as before
    fin = make.user(("finance",))
    assert ca.allowed(conn, fin["sub"], fin["roles"]) == [ca.main_books()]


def test_a_scancare_only_account_sees_scancares_bills_only(conn, make):
    if not ca.scancare_books():
        pytest.skip("no separate scan company with books of its own")
    acc = make.user(("scancare_accounts",))
    p = make.patient(); v = make.visit(p)
    royan = make.bill(p, v, [("Consultation", 1, 5000)])
    scan = make.bill(p, v, [("Ultrasound", 1, 15000)])
    conn.cursor().execute("UPDATE royan_billing SET entity = %s WHERE id = %s", (co.running("imaging"), scan["id"]))
    assert bh._entity_for(acc, co.main()["code"]) == co.running("imaging")      # asking for the hospital's gets Scancare's
    assert bh._entity_for({"roles": ["finance"]}, "ROYAN") == "ROYAN"
    assert bh.get_bill(scan["id"], acc)
    with pytest.raises(HTTPException) as e:
        bh.get_bill(royan["id"], acc)
    assert e.value.status_code == 403


def test_a_scancare_only_account_writes_only_in_the_books():
    from starlette.requests import Request
    from src.middleware import _assert_not_read_only

    def req(path, method="POST"):
        return Request({"type": "http", "method": method, "path": path, "headers": [], "query_string": b""})

    who = {"roles": ["scancare_accounts"]}
    _assert_not_read_only(req("/fin/journals"), who)                 # Roy Books: kept to Scancare's company by fin.context
    _assert_not_read_only(req("/billing_hospital/bills", "GET"), who)
    with pytest.raises(HTTPException) as e:
        _assert_not_read_only(req("/billing_hospital/bills/1/payments"), who)
    assert e.value.status_code == 403
    _assert_not_read_only(req("/billing_hospital/bills/1/payments"), {"roles": ["scancare_accounts", "finance"]})
