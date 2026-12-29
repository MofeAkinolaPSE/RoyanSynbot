"""A new client's database (29 Dec 2026): the blank start, and the first-login setup checklist.

make_blank() runs once, from scripts/new_client_db.py, on a new server's database straight after the migrations.
It takes out what the migrations bring in that is Royan's own (its other companies and their stores, its rooms and
beds, Hope's lists, its prices, the Scancare rebate) and names the main company after the new client. It refuses a
database that holds patients, encounters, bills or journals, so it can never touch a hospital that is running.

The checklist lives under the key client_setup in royan_billing_settings. Royan's database never had that key,
so Royan never sees the checklist.
"""
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional

KEY = "client_setup"

# (key, title, what to do, where)
STEPS = (
    ("identity", "Hospital identity", "The name, logo, address and phone numbers every paper prints; the assistant's name and the colour; any other companies.", "/settings#hospital-identity"),
    ("modules", "Modules", "Switch off the pages this hospital does not use, and rename any to the hospital's own words.", "/settings#modules"),
    ("rules", "Hospital rules", "Pay first or pay after, how long a patient card lasts, when an idle screen signs out.", "/settings#hospital-rules"),
    ("packs", "Data packs", "Install the reference lists the hospital needs: diagnoses, lab tests, checklists and more.", "/settings#data-packs"),
    ("workflows", "Workflows", "Check the outpatient visit, admission, discharge and walk-in steps match how the hospital works.", "/workflow"),
    ("wards", "Wards and beds", "Add the hospital's wards, rooms and beds.", "/hospital/wards"),
    ("prices", "Prices", "The prices of consultations, tests, procedures and medicines (usually loaded with the client's data).", "/admin/fee-schedule"),
    ("clinics", "Clinic templates", "Add the specialist clinics this hospital runs, from the library or its own design.", "/hospital/specialist"),
    ("books", "Roy Books", "The chart of accounts, the bank accounts and the first financial year.", "/finance/books/setup"),
    ("staff", "Staff accounts", "Invite the staff and give each the right role.", "/admin/users"),
    ("backups", "Backups", "Check the nightly backup runs and where its second copy goes.", "/settings#backups"),
)
STEP_KEYS = tuple(s[0] for s in STEPS)

# Tables whose rows mean a hospital is running on this database.
_IN_USE = (("royan_patients", "patients"), ("royan_encounters", "encounters"), ("royan_billing", "bills"), ("fin_journals", "journals"))


class SetupError(ValueError):
    pass


def _read(conn) -> Optional[Dict[str, Any]]:
    from src.fin.db import q1
    row = q1(conn, "SELECT value FROM royan_billing_settings WHERE key = %s", (KEY,))
    if not row:
        return None
    try:
        data = json.loads(row["value"] or "{}")
    except ValueError:
        data = {}
    return data if isinstance(data, dict) else {}


def _write(conn, data: Dict[str, Any]) -> None:
    from src.fin.db import ex
    ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES (%s, %s)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (KEY, json.dumps(data)))


def in_use(conn) -> List[str]:
    """What this database already holds that a blank start would be wrong for (empty on a new server)."""
    from src.fin.db import q1
    found = []
    for table, word in _IN_USE:
        n = q1(conn, f"SELECT count(*) AS n FROM {table}")["n"]
        if n:
            found.append(f"{n} {word}")
    return found


def _prefix(short: str) -> str:
    letters = re.sub(r"[^A-Z]", "", short.upper())
    return (letters[:2] or "HO").ljust(2, "X")


def make_blank(conn, name: str, short: str, assistant: Optional[str] = None, check: bool = True) -> Dict[str, Any]:
    """Turn a freshly migrated database into a blank one for a new client. One transaction: the caller commits."""
    from src.fin.db import ex, q, q1
    name, short = " ".join((name or "").split()), " ".join((short or "").split())
    if not name or not short:
        raise SetupError("Give the client's full name and a short name, e.g. --name \"Grace Specialist Hospital\" --short Grace.")
    if len(name) > 160 or len(short) > 40:
        raise SetupError("The name can be up to 160 letters and the short name up to 40.")
    if check:
        found = in_use(conn)
        if found:
            raise SetupError("This database is in use (" + ", ".join(found) + "). A blank start is only for a new server's empty database.")
    main = q1(conn, "SELECT code FROM royan_companies WHERE is_main ORDER BY sort_order LIMIT 1")
    if not main:
        raise SetupError("The migrations have not run: there is no main company yet.")
    code = main["code"]
    removed: Dict[str, int] = {}

    def gone(label: str, sql: str, args: tuple = ()) -> None:
        removed[label] = len(q(conn, sql + " RETURNING 1", args))

    # Royan's other companies, and the stores that were theirs.
    ex(conn, "UPDATE royan_companies SET letterhead_of = NULL WHERE code <> %s", (code,))
    ex(conn, "UPDATE royan_service_catalog SET company = NULL WHERE company IS DISTINCT FROM %s", (code,))
    others = [r["code"] for r in q(conn, "SELECT code FROM royan_companies WHERE code <> %s", (code,))]
    gone("stores of the other companies", "DELETE FROM royan_stores WHERE code = ANY(%s)", (others,))
    gone("other companies", "DELETE FROM royan_companies WHERE code <> %s", (code,))
    # Royan's building, and the lists brought over from Hope.
    gone("beds", "DELETE FROM royan_beds")
    gone("rooms", "DELETE FROM royan_rooms")
    gone("wards", "DELETE FROM royan_wards")
    gone("Hope lab tests", "DELETE FROM royan_hope_lab_tests")
    gone("Hope store items", "DELETE FROM royan_hope_store_items")
    gone("Hope antenatal import", "DELETE FROM royan_anc_import")
    gone("Scancare rebate", "DELETE FROM royan_billing_settings WHERE key = 'scancare_rebate_percent'")
    gone("Royan's sign-in photo", "DELETE FROM royan_billing_settings WHERE key = 'brand_login_photo'")
    # Royan's prices: the items stay, the client's prices come with its data.
    removed["prices set to 0"] = len(q(conn, "UPDATE royan_service_catalog SET base_price = 0 WHERE base_price <> 0 RETURNING 1")) \
        + len(q(conn, "UPDATE royan_lab_catalog SET base_price = 0 WHERE base_price <> 0 RETURNING 1"))
    ex(conn, """UPDATE royan_visit_purposes SET label = 'Scan only', description = 'Goes to radiology - radiology adds the scans and the patient pays for those only'
                WHERE code = 'scan' AND label ILIKE '%%scancare%%'""")
    # The client's own name, wherever Royan's was.
    p = _prefix(short)
    ex(conn, """UPDATE royan_companies SET name = %s, letterhead_name = %s, short_name = %s, address = '', contacts = '{}', logo = NULL,
                       colour = NULL, runs = '{}', bill_prefix = %s, receipt_prefix = %s, updated_by = 'new client setup', updated_at = now()
                WHERE code = %s""", (name, name.upper(), short, p + "B", p + "R", code))
    ex(conn, "UPDATE fin_organizations SET name = %s", (name + " Group",))
    ex(conn, "UPDATE fin_legal_entities SET name = %s", (name,))
    ex(conn, "UPDATE clinical_organisations SET legal_name = %s", (name,))
    ex(conn, "UPDATE clinical_facilities SET name = %s", (name + " — Main",))
    if assistant and assistant.strip():
        ex(conn, """INSERT INTO royan_billing_settings (key, value) VALUES ('brand_assistant_name', %s)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (" ".join(assistant.split())[:24],))
    _write(conn, {"pending": True, "name": name, "done": []})
    from src.services import companies
    companies.clear_cache()
    return {"company": code, "name": name, "short": short, "removed": removed}


def status(conn) -> Dict[str, Any]:
    """The setup checklist; pending is False where there is none (Royan) or once an admin has finished it."""
    data = _read(conn)
    if data is None:
        return {"pending": False, "steps": []}
    done = set(data.get("done") or [])
    return {"pending": bool(data.get("pending")), "name": data.get("name") or "",
            "steps": [{"key": k, "title": t, "about": a, "href": h, "done": k in done} for k, t, a, h in STEPS]}


def mark(conn, step: str, done: bool) -> Dict[str, Any]:
    data = _read(conn)
    if data is None:
        raise SetupError("This database has no setup checklist.")
    if step not in STEP_KEYS:
        raise SetupError(f"There is no setup step {step}.")
    marked = [k for k in STEP_KEYS if (k == step and done) or (k != step and k in (data.get("done") or []))]
    _write(conn, dict(data, done=marked))
    return status(conn)


def finish(conn, pending: bool = False) -> Dict[str, Any]:
    """Finish the setup (the checklist leaves the screen), or bring it back with pending=True."""
    data = _read(conn)
    if data is None:
        raise SetupError("This database has no setup checklist.")
    _write(conn, dict(data, pending=pending))
    return status(conn)
