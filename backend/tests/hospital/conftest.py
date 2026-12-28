"""Hospital tests: the real routers and services, against the real schema (all migrations), inside ONE transaction that
is rolled back at the end of each test, so nothing is ever kept (Dec 2026).

Every piece of code that asks the pool for a connection gets the same one, and its commit() does nothing, so a service
that opens several transactions still sees its own work, and the test sees everything it did.

CI runs them on an empty database built from the migrations. Each test makes its own staff, patient, visit and bill
with the helpers below, so they never depend on a hospital's data. Never point them at a live database.
"""
import uuid

import pytest

from src.db import db
from src.fin.db import q1, ex


class _Held:
    """The one connection, with commit/close made harmless; rollback happens once, at the end of the test."""

    def __init__(self, c):
        object.__setattr__(self, "c", c)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def __getattr__(self, n):
        return getattr(self.c, n)

    def __setattr__(self, n, v):
        pass


@pytest.fixture
def conn(monkeypatch):
    real = db.pool.getconn()
    real.autocommit = False
    held = _Held(real)
    monkeypatch.setattr(db.pool, "getconn", lambda *a, **k: held)
    monkeypatch.setattr(db.pool, "putconn", lambda *a, **k: None)
    try:
        yield held
    finally:
        real.rollback()
        monkeypatch.undo()
        db.pool.putconn(real)


def uid():
    return uuid.uuid4().hex[:8]


@pytest.fixture
def make(conn):
    """Small factories for the rows a hospital test needs."""

    class Make:
        def user(self, roles=("cashier",), name=None):
            u = q1(conn, """INSERT INTO royan_users (email, hashed_password, roles, is_active) VALUES (%s, 'x', %s, TRUE)
                            RETURNING id::text AS id""", (f"t{uid()}@test.local", list(roles)))
            ex(conn, """INSERT INTO royan_staff (staff_number, full_name, department, designation, user_id)
                        VALUES (%s, %s, 'Test', 'Tester', %s::uuid)""", ("S" + uid(), name or "Test Staff", u["id"]))
            return {"sub": u["id"], "roles": list(roles), "email": "t@test.local"}

        def patient(self):
            return q1(conn, "INSERT INTO royan_patients (mrn, first_name, last_name) VALUES (%s, 'Test', 'Patient') RETURNING id",
                      ("T-" + uid(),))["id"]

        def visit(self, patient, kind="outpatient", status="consulting"):
            return q1(conn, "INSERT INTO royan_encounters (patient_id, encounter_type, status) VALUES (%s, %s, %s) RETURNING id",
                      (patient, kind, status))["id"]

        def bill(self, patient, visit, items, paid=0, status=None):
            """items: [(description, quantity, unit_price)]; paid: money taken against it."""
            total = sum(n * p for _, n, p in items)
            b = q1(conn, """INSERT INTO royan_billing (encounter_id, patient_id, bill_number, miscellaneous, status)
                            VALUES (%s, %s, %s, %s, %s) RETURNING id""",
                   (visit, patient, "TB-" + uid(), total, status or ("paid" if paid >= total else "pending")))["id"]
            lines = []
            for desc, n, p in items:
                lines.append(q1(conn, """INSERT INTO royan_bill_items (billing_id, encounter_id, patient_id, description, category, quantity,
                                         unit_price, covered_amount, patient_amount)
                                         VALUES (%s, %s, %s, %s, 'miscellaneous', %s, %s, 0, %s) RETURNING id""",
                                (b, visit, patient, desc, n, p, n * p))["id"])
            if paid:
                ex(conn, """INSERT INTO royan_payments (billing_id, patient_id, amount, payment_method, received_by)
                            VALUES (%s, %s, %s, 'cash', 'test')""", (b, patient, paid))
            return {"id": b, "lines": lines}

    return Make()
