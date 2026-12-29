"""The imprest: the hospital's petty-cash float (client, 29 Dec 2026).

The admin officer keeps a fixed float (₦200,000 at Royan) and pays small things out of it in cash. Before Roy it was a
monthly Excel sheet (IMPREST RETIREMENT CHART): each spend on a line, the balance running down, and when it neared
zero the spends were added up ("retired") and the float was topped back up, on the MD's approval.

  spend       entered as it happens, with its type (Telephone, Transport...). It posts at once in Roy Books: a spend
              voucher, the type's expense account up and the petty-cash account down. Voided with a reason, it reverses.
  refund      a patient refund paid from the imprest cash goes through Refunds (the cashier started it there), so the
              patient's bill and credit come down too; the books take it out of the petty-cash account.
  retirement  the spends since the last top-up, added up and sent to the approvers (the MD). Approved, the float is
              topped up from the account chosen (a transfer voucher) to its full amount. Rejected, the spends wait again.
  opening     the cash in the box on the first day run in Roy, posted from an account or, when the opening balances
              already hold it, recorded only.
  history     the old monthly sheets, imported to view and report on; never posted.

Who: custodians (chosen people) enter spends and retire; approvers (chosen people, the MD) approve; finance, admin and
management set it up and follow it; auditors read. The hospital setting `imprest` turns it on or off.
"""
from __future__ import annotations

import datetime as dt
import io
import re
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from src.fin.db import ZERO, ex, money, q, q1

SETUP_ROLES = {"admin", "finance", "management"}
VIEW_ROLES = SETUP_ROLES | {"auditor"}

# The drop-down Royan starts with, from nine years of its sheets: each with the accounts to post to (the first one the
# chart has) and words that suggest it. Finance changes names, accounts and words in Setup.
DEFAULT_TYPES: List[Tuple[str, List[str], List[str]]] = [
    ("Telephone (recharge card)", ["6500", "62300"], ["recharge", "airtime", "call card", "mtn", "glo", "airtel", "9mobile", "data"]),
    ("Transport", ["6900", "62700"], ["transport", "bill distribution", "dispatch", "carriage", "bolt", "uber", "okada", "keke", "logistics"]),
    ("Fuel", ["5900", "6250", "61100"], ["fuel", "petrol", "pms"]),
    ("Diesel and generator", ["6250", "7050", "61100"], ["diesel", "generator", "gen "]),
    ("Ambulance and vehicles", ["6425", "5900"], ["ambulance", "vulcaniz", "car wash", "vehicle", "tyre", "mechanic", "panel beater"]),
    ("Electricals", ["6350", "61300"], ["electrical", "bulb", "socket", "cable", "inverter", "a/c", "capacitor", "battery", "fan "]),
    ("Repairs and building works", ["6350", "61300"], ["plumb", "carpent", "brick", "roof", "paint", "repair", "welder", "mason", "padlock", "bolt", "nut", "floor", "door", "hinge", "tiles"]),
    ("Equipment repairs", ["61400", "6350"], ["ram ", "adaptor", "printer", "computer", "laptop", "machine repair", "servic", "phototherapy", "phototerapy"]),
    ("Outside lab tests", ["6400", "50200"], ["psa", "testo", "hba1c", "culture", "crp", "inr", "clotting", "h-pylori", "h. pylori", "tsh", "qbhcg",
                                              "stone", "vdrl", "hiv", "rh antibody", "urine m", "blood culture", "test", "kit", "cartridge", "catridge",
                                              "glucose", "magnesium", "phosph", "indirect", "coomb", "edta", "gene xpert", "genexpert", "thyroid", "t3", "t4", "tft",
                                              "estradiol", "estridiol", "cea", "pathology", "quanteferon", "quantiferon", "ca-125", "ca 125",
                                              "ca 19", "afp", "d-dimer", "cardiac", "gonorrh", "pcr", "dna", "prolactin", "albumin", "creatinine",
                                              "iron stud", "cd4", "bnp", "hormone", "fsh", "progesterone", "vitamin d", "electrophoresis"]),
    ("Histology", ["6410", "6400"], ["histology", "histo"]),
    ("Outside scans", ["6375", "6400"], ["mri", "ct scan", "x-ray", "xray", "ultrasound", "scan", "echo", "ecg", "mammogra"]),
    ("Blood for patients", ["6400", "6650"], ["blood", "pint", "ffp", "plasma", "platelet", "lood"]),
    ("Oxygen", ["6650", "6550"], ["oxygen"]),
    ("Drugs", ["5000", "50000"], ["drug", "injection", "vaccine", "tablet", "surfactant", "syrup "]),
    ("Hospital consumables", ["6550", "50100"], ["cup", "sanitiz", "nylon", "glove", "sharp box", "syringe", "cotton", "gauze", "de ionized",
                                                  "deionized", "methylated", "bottle", "plaster", "catheter", "stocking", "label", "sticker", "bag"]),
    ("Cleaning and toiletries", ["62000", "6550"], ["t/ paper", "t/paper", "tissue", "toilet", "insecticide", "detergent", "jik", "soap", "air fresh",
                                                     "bleach", "broom", "mop", "dettol", "izal", "refuse", "hypo"]),
    ("Water", ["61200"], ["water"]),
    ("Electricity bills", ["6100", "61100"], ["ikedc", "phcn", "nepa", "electricity", "prepaid meter", "light bill"]),
    ("Catering and food", ["6800", "62100"], ["cater", "cateing", "catreing", "vatering", "food", "rice", "cooking gas", "gas", "baby food", "sweets", "tea", "sugar", "bread"]),
    ("Staff welfare and entertainment", ["6275", "6050"], ["entertainment", "welfare", "gift", "party", "souvenir", "allowance"]),
    ("Consultant and doctors' fees", ["6950", "60200"], ["consultant", "consultanat", "locum", "procedure", "doctor", "physio"]),
    ("Internet and TV", ["6325", "62300"], ["internet", "dstv", "gotv", "wifi", "startimes"]),
    ("Printing and stationery", ["6450", "62800"], ["stationer", "print", "photocop", "exercise book", "brown paper", "pen", "file", "envelope", "a4"]),
    ("Security", ["7025"], ["security", "guard", "vigilante"]),
    ("Levies and government charges", ["6300", "62900"], ["levy", "lassaa", "council", "permit", "tax"]),
    ("Patient refund", ["6575"], ["refund"]),
    ("Other expenses", ["69000", "6475"], []),
]


# ---------------------------------------------------------------------------
# Who, and which imprest
# ---------------------------------------------------------------------------

def enabled() -> bool:
    from src.services import hospital_settings
    return hospital_settings.get("imprest") == "on"


def _roles(user: Dict[str, Any]) -> set:
    return {str(r).lower() for r in (user.get("roles") or [])}


def current(conn) -> Optional[Dict[str, Any]]:
    return q1(conn, "SELECT * FROM fin_imprests WHERE status = 'ACTIVE' ORDER BY created_at LIMIT 1")


def rights(imp: Optional[Dict[str, Any]], user: Dict[str, Any]) -> Dict[str, bool]:
    uid, roles = str(user.get("sub") or ""), _roles(user)
    custodian = bool(imp) and uid in (imp.get("custodians") or [])
    approver = bool(imp) and uid in (imp.get("approvers") or [])
    no_approvers = bool(imp) and not (imp.get("approvers") or [])
    return {
        "view": custodian or approver or bool(roles & VIEW_ROLES),
        "spend": bool(imp) and (custodian or "admin" in roles),
        "approve": approver or (no_approvers and bool(roles & {"admin", "management"})),
        "setup": bool(roles & SETUP_ROLES),
        "custodian": custodian,
        "approver": approver,
    }


def _need(ok: bool, what: str) -> None:
    if not ok:
        raise HTTPException(status_code=403, detail=what)


def _name(user: Dict[str, Any]) -> str:
    return str(user.get("name") or user.get("email") or user.get("sub") or "staff")


def _staff_names(conn, ids: List[str]) -> Dict[str, str]:
    ids = [i for i in ids if i and re.fullmatch(r"[0-9a-fA-F-]{36}", i)]
    if not ids:
        return {}
    rows = q(conn, """SELECT u.id::text AS id, COALESCE(NULLIF(TRIM(s.full_name), ''), u.email) AS name
                      FROM royan_users u LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.id::text = ANY(%s)""", (ids,))
    return {r["id"]: r["name"] for r in rows}


def _tell(conn, user_ids: List[str], title: str, body: str, actor: Any, level: str = "action") -> None:
    """A notice never undoes the work it reports: it runs in a savepoint, so a failed one is only rolled back alone
    (a swallowed error would otherwise leave the whole transaction aborted, and the save lost without a word)."""
    from src.services.staff_workspace import notify
    actor = str(actor) if actor and re.fullmatch(r"[0-9a-fA-F-]{36}", str(actor)) else None
    with conn.cursor() as cur:
        cur.execute("SAVEPOINT imprest_tell")
    try:
        notify(conn, user_ids, "imprest", level, title, body, link_type="url", link_id="/imprest", actor=actor)
        with conn.cursor() as cur:
            cur.execute("RELEASE SAVEPOINT imprest_tell")
    except Exception:
        with conn.cursor() as cur:
            cur.execute("ROLLBACK TO SAVEPOINT imprest_tell")


def _ctx(conn, imp: Dict[str, Any], user: Dict[str, Any]):
    from src.fin.context import system_context
    return system_context(conn, str(imp["legal_entity_id"]), actor=_name(user))


def _books(fn):
    """A Roy Books error (a closed period, a missing account) comes back as a plain message."""
    from src.fin.errors import FinError
    try:
        return fn()
    except FinError as e:
        raise HTTPException(status_code=409, detail=f"Roy Books did not post it: {e.message}")


# ---------------------------------------------------------------------------
# Balance and state
# ---------------------------------------------------------------------------

def balance(conn, imp: Dict[str, Any], upto: Optional[dt.date] = None) -> Decimal:
    r = q1(conn, """SELECT COALESCE(SUM(CASE WHEN kind IN ('opening', 'topup') THEN amount ELSE -amount END), 0) AS b
                    FROM fin_imprest_entries WHERE imprest_id = %s AND status = 'posted' AND (%s::date IS NULL OR entry_date <= %s)""",
           (imp["id"], upto, upto))
    return money(r["b"])


def _unretired(conn, imp: Dict[str, Any]) -> List[Dict[str, Any]]:
    return q(conn, """SELECT * FROM fin_imprest_entries WHERE imprest_id = %s AND status = 'posted' AND kind IN ('spend', 'refund')
                      AND retirement_id IS NULL ORDER BY entry_date, created_at""", (imp["id"],))


def state(conn, user: Dict[str, Any]) -> Dict[str, Any]:
    imp = current(conn)
    r = rights(imp, user)
    out: Dict[str, Any] = {"enabled": enabled(), "set_up": bool(imp), "rights": r}
    if not imp or not r["view"]:
        return out
    from src.fin.ledger import account_balance
    bank = q1(conn, """SELECT b.id, b.name, b.gl_account_id, a.code AS gl_code, a.name AS gl_name FROM fin_bank_accounts b
                       JOIN fin_accounts a ON a.id = b.gl_account_id WHERE b.id = %s""", (imp["bank_account_id"],))
    src = q1(conn, "SELECT id, name FROM fin_bank_accounts WHERE id = %s", (imp["topup_from_id"],)) if imp.get("topup_from_id") else None
    bal = balance(conn, imp)
    open_rows = _unretired(conn, imp)
    names = _staff_names(conn, list(imp.get("custodians") or []) + list(imp.get("approvers") or []))
    waiting = q1(conn, "SELECT id, number, total, submitted_at FROM fin_imprest_retirements WHERE imprest_id = %s AND status = 'submitted' ORDER BY submitted_at LIMIT 1",
                 (imp["id"],))
    out.update({
        "imprest": {**imp, "custodian_names": [names.get(i, i) for i in imp.get("custodians") or []],
                    "approver_names": [names.get(i, i) for i in imp.get("approvers") or []],
                    "account": bank, "topup_from": src},
        "balance": bal,
        "books_balance": account_balance(conn, str(imp["legal_entity_id"]), str(bank["gl_account_id"]), dt.date.today()) if bank else None,
        "spent_since_topup": money(sum((money(x["amount"]) for x in open_rows), ZERO)),
        "entries_since_topup": len(open_rows),
        "low": bal <= money(imp["warn_below"]),
        "next_topup": max(money(imp["float_amount"]) - bal, ZERO),
        "waiting_retirement": waiting,
        "types": types(conn, imp),
        # where a top-up can come from: for the custodian and the approver, who may have no other access to the books
        "banks": q(conn, """SELECT b.id, b.name, b.kind, a.code AS gl_code FROM fin_bank_accounts b JOIN fin_accounts a ON a.id = b.gl_account_id
                            WHERE b.legal_entity_id = %s AND b.id <> %s AND COALESCE(b.status, 'ACTIVE') = 'ACTIVE'
                            ORDER BY CASE b.kind WHEN 'BANK' THEN 0 WHEN 'CASH' THEN 1 ELSE 2 END, a.code""",
                   (imp["legal_entity_id"], imp["bank_account_id"])),
    })
    return out


def mine(conn, user: Dict[str, Any]) -> Dict[str, Any]:
    """Is this person the imprest's custodian or approver? For their menu and their My Workspace page, whatever their role."""
    imp = current(conn) if enabled() else None
    r = rights(imp, user)
    if not imp or not (r["custodian"] or r["approver"]):
        return {"show": False}
    bal = balance(conn, imp)
    waiting = q1(conn, "SELECT number, total FROM fin_imprest_retirements WHERE imprest_id = %s AND status = 'submitted' ORDER BY submitted_at LIMIT 1",
                 (imp["id"],))
    return {"show": True, "custodian": r["custodian"], "approver": r["approver"], "name": imp["name"], "balance": bal,
            "float": money(imp["float_amount"]), "low": bal <= money(imp["warn_below"]), "waiting_retirement": waiting}


# ---------------------------------------------------------------------------
# Setup
# ---------------------------------------------------------------------------

def options(conn, entity_code: Optional[str] = None) -> Dict[str, Any]:
    from src.fin import company_access
    ent = q1(conn, "SELECT id, code, name FROM fin_legal_entities WHERE code = %s", (entity_code or company_access.main_books(),))
    if not ent:
        raise HTTPException(status_code=404, detail="Those books are not set up")
    banks = q(conn, """SELECT b.id, b.name, b.kind, a.code AS gl_code FROM fin_bank_accounts b JOIN fin_accounts a ON a.id = b.gl_account_id
                       WHERE b.legal_entity_id = %s AND COALESCE(b.status, 'ACTIVE') = 'ACTIVE'
                       ORDER BY CASE b.kind WHEN 'PETTY_CASH' THEN 0 WHEN 'CASH' THEN 1 ELSE 2 END, a.code""", (ent["id"],))
    expenses = q(conn, """SELECT id, code, name FROM fin_accounts WHERE legal_entity_id = %s AND account_type = 'EXPENSE' AND is_postable
                          AND COALESCE(status, 'ACTIVE') = 'ACTIVE' ORDER BY code""", (ent["id"],))
    # everyone who can sign in to Roy (User Access), so finance picks the custodian and the approver by name
    staff = q(conn, """SELECT DISTINCT ON (u.id) u.id::text AS id, COALESCE(NULLIF(TRIM(s.full_name), ''), u.email) AS name, u.roles,
                              COALESCE(NULLIF(TRIM(COALESCE(s.designation, '')), ''), NULLIF(TRIM(COALESCE(s.role, '')), '')) AS job, NULLIF(TRIM(COALESCE(s.department, '')), '') AS department
                       FROM royan_users u LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.is_active ORDER BY u.id LIMIT 3000""")
    staff.sort(key=lambda r: str(r["name"] or "").lower())
    return {"entity": ent, "bank_accounts": banks, "expense_accounts": expenses, "staff": staff}


def _account_for(conn, entity_id: str, codes: List[str]) -> Optional[str]:
    for c in codes:
        r = q1(conn, "SELECT id FROM fin_accounts WHERE legal_entity_id = %s AND code = %s AND is_postable", (entity_id, c))
        if r:
            return str(r["id"])
    return None


def setup(conn, body: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    """Create the imprest, or change it. Creating it adds the spend types and, when given, the cash in the box on day one."""
    _need(rights(current(conn), user)["setup"], "Finance, admin or management sets up the imprest")
    imp = current(conn)
    bank = q1(conn, "SELECT id, legal_entity_id, kind FROM fin_bank_accounts WHERE id = %s", (body.get("bank_account_id") or (imp or {}).get("bank_account_id"),))
    if not bank:
        raise HTTPException(status_code=422, detail="Choose the petty-cash account the imprest cash sits in")
    fl = money(body.get("float_amount") if body.get("float_amount") is not None else (imp or {}).get("float_amount") or 200000)
    warn = money(body.get("warn_below") if body.get("warn_below") is not None else (imp or {}).get("warn_below") or 20000)
    if fl <= 0 or warn < 0 or warn >= fl:
        raise HTTPException(status_code=422, detail="The float must be above zero, and the warning level below the float")
    limit = body.get("spend_limit")
    limit = money(limit) if limit not in (None, "", 0, "0") else None
    custodians = [str(x) for x in body.get("custodians", (imp or {}).get("custodians") or [])]
    approvers = [str(x) for x in body.get("approvers", (imp or {}).get("approvers") or [])]
    if not custodians:
        raise HTTPException(status_code=422, detail="Choose who keeps the imprest (the custodian)")
    topup = body.get("topup_from_id") or (imp or {}).get("topup_from_id")
    if topup and str(topup) == str(bank["id"]):
        raise HTTPException(status_code=422, detail="The top-up comes from another account, not the petty-cash account itself")
    start = body.get("start_date") or (imp or {}).get("start_date") or dt.date.today()
    if isinstance(start, str):
        start = dt.date.fromisoformat(start[:10])
    if imp:
        if str(bank["id"]) != str(imp["bank_account_id"]) and q1(conn, "SELECT 1 AS x FROM fin_imprest_entries WHERE imprest_id = %s LIMIT 1", (imp["id"],)):
            raise HTTPException(status_code=409, detail="The petty-cash account cannot change once money has moved through it")
        ex(conn, """UPDATE fin_imprests SET name = %s, bank_account_id = %s, topup_from_id = %s, float_amount = %s, warn_below = %s,
                           spend_limit = %s, custodians = %s, approvers = %s, start_date = %s, updated_at = now() WHERE id = %s""",
           (body.get("name") or imp["name"], bank["id"], topup, fl, warn, limit, custodians, approvers, start, imp["id"]))
        _tell_named(conn, imp, custodians, approvers, user)
        return {"ok": True, "id": str(imp["id"]), "created": False}
    imp = q1(conn, """INSERT INTO fin_imprests (legal_entity_id, name, bank_account_id, topup_from_id, float_amount, warn_below, spend_limit,
                                                custodians, approvers, start_date, created_by)
                      VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
             (bank["legal_entity_id"], body.get("name") or "Hospital imprest", bank["id"], topup, fl, warn, limit, custodians, approvers,
              start, _name(user)))
    for i, (name, codes, words) in enumerate(DEFAULT_TYPES):
        ex(conn, """INSERT INTO fin_imprest_types (imprest_id, name, account_id, keywords, is_refund, sort)
                    VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
           (imp["id"], name, _account_for(conn, str(imp["legal_entity_id"]), codes), words, name == "Patient refund", (i + 1) * 10))
    opening = money(body.get("opening_amount") or 0)
    if opening > 0:
        _opening(conn, imp, opening, start, body.get("opening_from_id"), user)
    _tell_named(conn, None, custodians, approvers, user)
    return {"ok": True, "id": str(imp["id"]), "created": True}


def _tell_named(conn, before: Optional[Dict[str, Any]], custodians: List[str], approvers: List[str], user: Dict[str, Any]) -> None:
    """Tell the people just named what they now do. The imprest is in their menu and on their My Workspace page from now."""
    had_c, had_a = set((before or {}).get("custodians") or []), set((before or {}).get("approvers") or [])
    new_c = [i for i in custodians if i not in had_c]
    new_a = [i for i in approvers if i not in had_a]
    if new_c:
        _tell(conn, new_c, "You keep the hospital imprest (petty cash)",
              "Finance named you its custodian. Open My Workspace > Imprest: enter each cash spend as it happens, with its type; "
              "when the cash runs low, press Retire so the approver can top it up.", user.get("sub"))
    if new_a:
        _tell(conn, new_a, "You approve the imprest top-ups",
              "Finance named you the imprest's approver. When the custodian retires the spends, Roy tells you: open My Workspace > Imprest, "
              "check the sheet, choose where the money comes from and approve, or send it back with a note.", user.get("sub"))


def _opening(conn, imp: Dict[str, Any], amount: Decimal, on: dt.date, from_id: Optional[str], user: Dict[str, Any]) -> None:
    """The cash in the box on the first day. From an account: posted as a transfer. Else the opening balances hold it."""
    from src.fin import banking
    voucher = None
    if from_id:
        v = _books(lambda: banking.create_voucher(conn, _ctx(conn, imp, user), {
            "kind": "TRANSFER", "bank_account_id": from_id, "to_bank_account_id": str(imp["bank_account_id"]), "amount": amount,
            "voucher_date": on, "description": "Imprest: cash in the box on the first day", "reference": "Imprest opening"}))
        voucher = v["id"]
    ex(conn, """INSERT INTO fin_imprest_entries (imprest_id, entry_date, kind, description, amount, voucher_id, created_by, created_by_name)
                VALUES (%s, %s, 'opening', %s, %s, %s, %s, %s)""",
       (imp["id"], on, "Opening cash" + ("" if from_id else " (already in the opening balances)"), amount, voucher,
        str(user.get("sub") or ""), _name(user)))


def add_opening(conn, body: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["setup"], "Finance, admin or management records the opening cash")
    if q1(conn, "SELECT 1 AS x FROM fin_imprest_entries WHERE imprest_id = %s AND kind = 'opening' AND status = 'posted'", (imp["id"],)):
        raise HTTPException(status_code=409, detail="The opening cash is already recorded")
    amount = money(body.get("amount") or 0)
    if amount <= 0:
        raise HTTPException(status_code=422, detail="Give the cash in the box on the first day")
    on = body.get("on") or imp["start_date"]
    _opening(conn, imp, amount, on if isinstance(on, dt.date) else dt.date.fromisoformat(str(on)[:10]), body.get("from_id"), user)
    return {"ok": True}


def _imp(conn) -> Dict[str, Any]:
    imp = current(conn)
    if not imp:
        raise HTTPException(status_code=404, detail="The imprest is not set up yet: Finance sets it up first")
    return imp


def types(conn, imp: Dict[str, Any]) -> List[Dict[str, Any]]:
    return q(conn, """SELECT t.*, a.code AS account_code, a.name AS account_name FROM fin_imprest_types t
                      LEFT JOIN fin_accounts a ON a.id = t.account_id WHERE t.imprest_id = %s ORDER BY t.is_active DESC, t.sort, t.name""", (imp["id"],))


def save_type(conn, body: Dict[str, Any], user: Dict[str, Any], type_id: Optional[str] = None) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["setup"], "Finance, admin or management changes the spend types")
    name = (body.get("name") or "").strip()
    words = [w.strip().lower() for w in (body.get("keywords") or []) if str(w).strip()]
    acct = body.get("account_id")
    if acct and not q1(conn, "SELECT 1 AS x FROM fin_accounts WHERE id = %s AND legal_entity_id = %s AND is_postable", (acct, imp["legal_entity_id"])):
        raise HTTPException(status_code=422, detail="Choose an expense account of these books")
    if type_id:
        ex(conn, """UPDATE fin_imprest_types SET name = COALESCE(NULLIF(%s, ''), name), account_id = COALESCE(%s, account_id),
                           keywords = %s, is_active = COALESCE(%s, is_active) WHERE id = %s AND imprest_id = %s""",
           (name, acct, words, body.get("is_active"), type_id, imp["id"]))
        return {"ok": True, "id": type_id}
    if len(name) < 2 or not acct:
        raise HTTPException(status_code=422, detail="Give the type a name and the expense account it posts to")
    r = q1(conn, """INSERT INTO fin_imprest_types (imprest_id, name, account_id, keywords, sort) VALUES (%s, %s, %s, %s, 500)
                    ON CONFLICT (imprest_id, name) DO NOTHING RETURNING id""", (imp["id"], name, acct, words))
    if not r:
        raise HTTPException(status_code=409, detail="There is a type with that name already")
    return {"ok": True, "id": str(r["id"])}


def guess_type(type_rows: List[Dict[str, Any]], text: str) -> Optional[str]:
    """The type whose words best match a description: the longest word found wins ("ambulance diesel" is the ambulance)."""
    t = f" {(text or '').lower()} "
    best, size = None, 0
    for r in type_rows:
        if not r.get("is_active", True):
            continue
        for w in r.get("keywords") or []:
            if w and w in t and len(w) > size:
                best, size = str(r["id"]), len(w)
    if best is None:
        other = next((r for r in type_rows if r["name"] == "Other expenses"), None)
        return str(other["id"]) if other else None
    return best


# ---------------------------------------------------------------------------
# Spending
# ---------------------------------------------------------------------------

def spend(conn, body: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    if not enabled():
        raise HTTPException(status_code=409, detail="The imprest is switched off in Settings")
    imp = _imp(conn)
    _need(rights(imp, user)["spend"], "Only the imprest's custodian (or an admin) records spends")
    q1(conn, "SELECT id FROM fin_imprests WHERE id = %s FOR UPDATE", (imp["id"],))     # one spend at a time: the balance stays true
    t = q1(conn, "SELECT * FROM fin_imprest_types WHERE id = %s AND imprest_id = %s AND is_active", (body.get("type_id"), imp["id"]))
    if not t:
        raise HTTPException(status_code=422, detail="Choose what the money was spent on")
    if t["is_refund"]:
        raise HTTPException(status_code=422, detail="A patient refund is paid from the Refunds list on this page, so the patient's bill comes down too")
    if not t["account_id"]:
        raise HTTPException(status_code=422, detail=f"'{t['name']}' has no expense account yet: Finance sets it in Setup")
    desc = (body.get("description") or "").strip() or t["name"]
    amount = money(body.get("amount") or 0)
    if amount <= 0:
        raise HTTPException(status_code=422, detail="Give the amount spent")
    if imp.get("spend_limit") and amount > money(imp["spend_limit"]):
        raise HTTPException(status_code=422, detail=f"Above the imprest limit of ₦{money(imp['spend_limit']):,.2f}: pay it by bank instead")
    on = body.get("entry_date") or dt.date.today()
    on = on if isinstance(on, dt.date) else dt.date.fromisoformat(str(on)[:10])
    if on > dt.date.today():
        raise HTTPException(status_code=422, detail="A spend cannot be dated in the future")
    if on < imp["start_date"]:
        raise HTTPException(status_code=422, detail=f"The imprest runs in Roy from {imp['start_date']:%d %b %Y}: older spends stay in the history")
    bal = balance(conn, imp)
    if amount > bal:
        raise HTTPException(status_code=422, detail=f"Only ₦{bal:,.2f} is left in the imprest: retire it so it is topped up first")
    patient = body.get("patient_id")
    from src.fin import banking
    v = _books(lambda: banking.create_voucher(conn, _ctx(conn, imp, user), {
        "kind": "SPEND", "bank_account_id": str(imp["bank_account_id"]), "voucher_date": on,
        "payee": desc[:120], "description": f"Imprest: {desc}"[:200], "reference": (body.get("receipt_ref") or "Imprest")[:60],
        "lines": [{"account_id": str(t["account_id"]), "amount": amount, "description": desc[:200]}]}))
    e = q1(conn, """INSERT INTO fin_imprest_entries (imprest_id, entry_date, kind, type_id, description, amount, patient_id, receipt_ref,
                                                     voucher_id, created_by, created_by_name)
                    VALUES (%s, %s, 'spend', %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
             (imp["id"], on, t["id"], desc, amount, patient or None, (body.get("receipt_ref") or "").strip() or None, v["id"],
              str(user.get("sub") or ""), _name(user)))
    after = bal - amount
    if after <= money(imp["warn_below"]) < bal:
        _tell(conn, list(imp.get("custodians") or []), f"Imprest low: ₦{after:,.2f} left",
              "Retire the spends so the MD approves the top-up.", None, "warning")
    return {"ok": True, "entry": e, "voucher_number": v.get("voucher_number"), "balance": after, "low": after <= money(imp["warn_below"])}


def void(conn, entry_id: str, reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["spend"], "Only the imprest's custodian (or an admin) voids a spend")
    reason = (reason or "").strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="Say why it is voided")
    e = q1(conn, "SELECT * FROM fin_imprest_entries WHERE id = %s AND imprest_id = %s FOR UPDATE", (entry_id, imp["id"]))
    if not e or e["status"] != "posted":
        raise HTTPException(status_code=409, detail="Already voided, or not found")
    if e["kind"] != "spend":
        raise HTTPException(status_code=409, detail="Only a spend is voided here: a refund is reversed at Refunds, a top-up in Banking")
    if e["retirement_id"]:
        st = q1(conn, "SELECT status FROM fin_imprest_retirements WHERE id = %s", (e["retirement_id"],))["status"]
        raise HTTPException(status_code=409, detail="It is on a retirement waiting for approval: the approver rejects it first"
                            if st == "submitted" else "It was retired and topped up already: record a correction instead")
    from src.fin import banking
    if e["voucher_id"]:
        _books(lambda: banking.void_voucher(conn, _ctx(conn, imp, user), str(e["voucher_id"]), f"Imprest spend voided: {reason}"))
    ex(conn, "UPDATE fin_imprest_entries SET status = 'void', void_reason = %s, voided_by = %s, voided_at = now() WHERE id = %s",
       (reason, _name(user), entry_id))
    return {"ok": True}


def refunds_waiting(conn, user: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Patient refunds the cashier started that wait to be paid: the custodian can pay them from the imprest cash."""
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    return q(conn, """SELECT f.id, f.amount, f.reason, f.requested_at, b.bill_number, f.patient_id,
                             TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS patient_name, p.mrn
                      FROM royan_refunds f LEFT JOIN royan_billing b ON b.id = f.billing_id LEFT JOIN royan_patients p ON p.id = f.patient_id
                      WHERE f.status = 'requested' ORDER BY f.requested_at LIMIT 200""")


def pay_refund(refund_id: int, note: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    """Pay a patient refund out of the imprest: Refunds does the bill and the books (from the petty-cash account),
    and the cash book takes it out of the float."""
    from src.fin.db import tx
    from src.services import refunds
    with tx() as conn:
        if not enabled():
            raise HTTPException(status_code=409, detail="The imprest is switched off in Settings")
        imp = _imp(conn)
        _need(rights(imp, user)["spend"], "Only the imprest's custodian (or an admin) pays from the imprest")
        r = q1(conn, "SELECT * FROM royan_refunds WHERE id = %s", (refund_id,))
        if not r or r["status"] != "requested":
            raise HTTPException(status_code=409, detail="Only a refund the cashier started, not yet paid, is paid here")
        amount = money(r["amount"])
        if amount > balance(conn, imp):
            raise HTTPException(status_code=422, detail="Not enough cash in the imprest for this refund")
        t = q1(conn, "SELECT id FROM fin_imprest_types WHERE imprest_id = %s AND is_refund ORDER BY sort LIMIT 1", (imp["id"],))
    refunds.pay(refund_id, "imprest", None, note or "Paid from the imprest", user)
    with tx() as conn:
        b = q1(conn, """SELECT b.bill_number, TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS name FROM royan_billing b
                        LEFT JOIN royan_patients p ON p.id = b.patient_id WHERE b.id = %s""", (r["billing_id"],)) or {}
        e = q1(conn, """INSERT INTO fin_imprest_entries (imprest_id, entry_date, kind, type_id, description, amount, patient_id, refund_id,
                                                         created_by, created_by_name)
                        VALUES (%s, CURRENT_DATE, 'refund', %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
                 (imp["id"], t["id"] if t else None, f"Refund to {b.get('name') or 'patient'} (bill {b.get('bill_number')})"[:200],
                  amount, r["patient_id"], refund_id, str(user.get("sub") or ""), _name(user)))
    return {"ok": True, "entry": e}


def refund_account(conn, entity_id: str) -> Optional[str]:
    """For Roy Books: the petty-cash account a refund paid from the imprest comes out of."""
    r = q1(conn, "SELECT bank_account_id FROM fin_imprests WHERE legal_entity_id = %s AND status = 'ACTIVE' ORDER BY created_at LIMIT 1", (entity_id,))
    return str(r["bank_account_id"]) if r else None


# ---------------------------------------------------------------------------
# Retirement and top-up
# ---------------------------------------------------------------------------

def _by_type(conn, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    names = {str(t["id"]): t for t in q(conn, """SELECT t.id, t.name, a.code, a.name AS account FROM fin_imprest_types t
                                                 LEFT JOIN fin_accounts a ON a.id = t.account_id""")}
    out: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        t = names.get(str(r.get("type_id")), {})
        k = t.get("name") or "Not typed"
        o = out.setdefault(k, {"type": k, "account": f"{t.get('code') or ''} {t.get('account') or ''}".strip(), "count": 0, "amount": ZERO})
        o["count"] += 1
        o["amount"] += money(r.get("amount") or 0)
    return sorted(out.values(), key=lambda x: -x["amount"])


def retire(conn, body: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["spend"], "The imprest's custodian retires it")
    q1(conn, "SELECT id FROM fin_imprests WHERE id = %s FOR UPDATE", (imp["id"],))
    if q1(conn, "SELECT 1 AS x FROM fin_imprest_retirements WHERE imprest_id = %s AND status = 'submitted'", (imp["id"],)):
        raise HTTPException(status_code=409, detail="A retirement is already waiting for approval")
    rows = _unretired(conn, imp)
    if not rows:
        raise HTTPException(status_code=409, detail="Nothing has been spent since the last top-up")
    total = money(sum((money(r["amount"]) for r in rows), ZERO))
    bal = balance(conn, imp)
    topup_from = body.get("topup_from_id") or imp.get("topup_from_id")
    from src.fin.numbering import next_number
    number = next_number(conn, str(imp["legal_entity_id"]), "IMPREST_RETIREMENT")
    ret = q1(conn, """INSERT INTO fin_imprest_retirements (imprest_id, number, total, entries, first_date, last_date, balance_before,
                                                           topup_amount, topup_from_id, note, submitted_by)
                      VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
              (imp["id"], number, total, len(rows), rows[0]["entry_date"], rows[-1]["entry_date"], bal,
               max(money(imp["float_amount"]) - bal, ZERO), topup_from, (body.get("note") or "").strip() or None, str(user.get("sub") or "")))
    ex(conn, "UPDATE fin_imprest_entries SET retirement_id = %s WHERE id = ANY(%s::uuid[])", (ret["id"], [str(r["id"]) for r in rows]))
    approvers = list(imp.get("approvers") or [])
    if not approvers:
        approvers = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && ARRAY['management']::text[]")]
    _tell(conn, approvers, f"Imprest retirement {number}: ₦{total:,.2f} to approve",
          f"{len(rows)} spends by {_name(user)}. Approve it and the float is topped up by ₦{max(money(imp['float_amount']) - bal, ZERO):,.2f}.", user.get("sub"))
    return {"ok": True, "retirement": ret}


def retirements(conn, user: Dict[str, Any], limit: int = 100) -> List[Dict[str, Any]]:
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    rows = q(conn, """SELECT r.*, b.name AS topup_from_name FROM fin_imprest_retirements r LEFT JOIN fin_bank_accounts b ON b.id = r.topup_from_id
                      WHERE r.imprest_id = %s ORDER BY r.submitted_at DESC LIMIT %s""", (imp["id"], limit))
    names = _staff_names(conn, [str(r["submitted_by"] or "") for r in rows] + [str(r["decided_by"] or "") for r in rows])
    for r in rows:
        r["submitted_by_name"] = names.get(str(r["submitted_by"]), r["submitted_by"])
        r["decided_by_name"] = names.get(str(r["decided_by"]), r["decided_by"])
    return rows


def retirement(conn, ret_id: str, user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    r = q1(conn, """SELECT r.*, b.name AS topup_from_name FROM fin_imprest_retirements r LEFT JOIN fin_bank_accounts b ON b.id = r.topup_from_id
                    WHERE r.id = %s AND r.imprest_id = %s""", (ret_id, imp["id"]))
    if not r:
        raise HTTPException(status_code=404, detail="Not found")
    rows = q(conn, """SELECT e.*, t.name AS type_name FROM fin_imprest_entries e LEFT JOIN fin_imprest_types t ON t.id = e.type_id
                      WHERE e.retirement_id = %s ORDER BY e.entry_date, e.created_at""", (ret_id,))
    names = _staff_names(conn, [str(r["submitted_by"] or ""), str(r["decided_by"] or "")])
    r["submitted_by_name"] = names.get(str(r["submitted_by"]), r["submitted_by"])
    r["decided_by_name"] = names.get(str(r["decided_by"]), r["decided_by"])
    spent = [x for x in rows if x["kind"] in ("spend", "refund")]
    return {**r, "lines": spent, "topups": [x for x in rows if x["kind"] == "topup"], "by_type": _by_type(conn, [x for x in spent if x["status"] == "posted"]),
            "float_amount": imp["float_amount"]}


def decide(conn, ret_id: str, approve: bool, body: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["approve"], "Only the imprest's approver (the MD) approves a retirement")
    r = q1(conn, "SELECT * FROM fin_imprest_retirements WHERE id = %s AND imprest_id = %s FOR UPDATE", (ret_id, imp["id"]))
    if not r or r["status"] != "submitted":
        raise HTTPException(status_code=409, detail="Only a retirement waiting for approval is decided")
    if str(r["submitted_by"]) == str(user.get("sub")) and (imp.get("approvers") or []) != [str(user.get("sub"))]:
        raise HTTPException(status_code=403, detail="Someone other than the custodian who retired it approves it")
    note = (body.get("note") or "").strip() or None
    if not approve:
        if not note or len(note) < 3:
            raise HTTPException(status_code=422, detail="Say why it is sent back")
        ex(conn, "UPDATE fin_imprest_retirements SET status = 'rejected', decided_by = %s, decided_at = now(), decision_note = %s WHERE id = %s",
           (str(user.get("sub") or ""), note, ret_id))
        ex(conn, "UPDATE fin_imprest_entries SET retirement_id = NULL WHERE retirement_id = %s", (ret_id,))
        _tell(conn, list(imp.get("custodians") or []), f"Imprest retirement {r['number']} sent back", note, user.get("sub"))
        return {"ok": True, "status": "rejected"}
    source = body.get("topup_from_id") or r["topup_from_id"] or imp.get("topup_from_id")
    if not source:
        raise HTTPException(status_code=422, detail="Choose the account the top-up comes from")
    if str(source) == str(imp["bank_account_id"]):
        raise HTTPException(status_code=422, detail="The top-up comes from another account, not the petty-cash account itself")
    amount = max(money(imp["float_amount"]) - balance(conn, imp), ZERO)
    voucher = None
    if amount > 0:
        from src.fin import banking
        v = _books(lambda: banking.create_voucher(conn, _ctx(conn, imp, user), {
            "kind": "TRANSFER", "bank_account_id": str(source), "to_bank_account_id": str(imp["bank_account_id"]), "amount": amount,
            "voucher_date": dt.date.today(), "description": f"Imprest top-up, retirement {r['number']}", "reference": r["number"]}))
        voucher = v["id"]
        ex(conn, """INSERT INTO fin_imprest_entries (imprest_id, entry_date, kind, description, amount, retirement_id, voucher_id, created_by, created_by_name)
                    VALUES (%s, CURRENT_DATE, 'topup', %s, %s, %s, %s, %s, %s)""",
           (imp["id"], f"Top-up, retirement {r['number']}", amount, ret_id, voucher, str(user.get("sub") or ""), _name(user)))
    ex(conn, """UPDATE fin_imprest_retirements SET status = 'approved', decided_by = %s, decided_at = now(), decision_note = %s,
                       topup_amount = %s, topup_from_id = %s, voucher_id = %s WHERE id = %s""",
       (str(user.get("sub") or ""), note, amount, source, voucher, ret_id))
    _tell(conn, list(imp.get("custodians") or []), f"Imprest topped up: ₦{amount:,.2f}",
          f"Retirement {r['number']} approved by {_name(user)}. The float is back to ₦{money(imp['float_amount']):,.2f}.", user.get("sub"), "info")
    return {"ok": True, "status": "approved", "topup": amount}


# ---------------------------------------------------------------------------
# The cash book (the monthly chart)
# ---------------------------------------------------------------------------

def book(conn, month: str, user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    first = dt.date.fromisoformat(f"{month[:7]}-01")
    nxt = (first.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    bf = balance(conn, imp, first - dt.timedelta(days=1))
    rows = q(conn, """SELECT e.*, t.name AS type_name, r.number AS retirement_number, r.status AS retirement_status,
                             TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS patient_name, v.voucher_number
                      FROM fin_imprest_entries e LEFT JOIN fin_imprest_types t ON t.id = e.type_id
                      LEFT JOIN fin_imprest_retirements r ON r.id = e.retirement_id
                      LEFT JOIN royan_patients p ON p.id = e.patient_id
                      LEFT JOIN fin_cash_vouchers v ON v.id = e.voucher_id
                      WHERE e.imprest_id = %s AND e.entry_date >= %s AND e.entry_date < %s
                      ORDER BY e.entry_date, e.created_at""", (imp["id"], first, nxt))
    run = bf
    for r in rows:
        if r["status"] == "posted":
            run = run + money(r["amount"]) if r["kind"] in ("opening", "topup") else run - money(r["amount"])
        r["balance"] = run
    live = [r for r in rows if r["status"] == "posted"]
    spent = [r for r in live if r["kind"] in ("spend", "refund")]
    return {"month": first.isoformat()[:7], "brought_forward": bf, "rows": rows, "closing": run,
            "spent": money(sum((money(r["amount"]) for r in spent), ZERO)),
            "topped_up": money(sum((money(r["amount"]) for r in live if r["kind"] in ("opening", "topup")), ZERO)),
            "by_type": _by_type(conn, spent),
            "retirements": q(conn, """SELECT number, status, total, topup_amount, submitted_at, decided_at FROM fin_imprest_retirements
                                      WHERE imprest_id = %s AND submitted_at >= %s AND submitted_at < %s ORDER BY submitted_at""",
                             (imp["id"], first, nxt))}


# ---------------------------------------------------------------------------
# History: the old monthly sheets
# ---------------------------------------------------------------------------

MONTHS = {m: i + 1 for i, m in enumerate(["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"])}


def _sheet_month(title: str) -> Optional[dt.date]:
    m = re.search(r"(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\W*(\d{4})", title.upper())
    return dt.date(int(m.group(2)), MONTHS[m.group(1)], 1) if m else None


def _n(v: Any) -> Optional[Decimal]:
    if isinstance(v, (int, float, Decimal)) and not isinstance(v, bool):
        return money(v)
    try:
        return money(str(v).replace(",", "").strip()) if v not in (None, "") and re.fullmatch(r"-?[\d,]+(\.\d+)?", str(v).strip()) else None
    except Exception:
        return None


def parse_workbook(data: bytes) -> List[Dict[str, Any]]:
    """Every line of every monthly sheet: date (carried down), details, daily imprest, the float before it, the balance
    and a retirement total. A copy of a month ("JUL,2023 (2)") is left out when the month's own sheet is there."""
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    titles = {ws.title.strip().upper() for ws in wb.worksheets}
    out: List[Dict[str, Any]] = []
    for ws in wb.worksheets:
        title = ws.title.strip()
        base = re.sub(r"\s*\(\d+\)$", "", title).upper()
        if base != title.upper() and base in titles:
            continue
        month = _sheet_month(title)
        started, day = False, None
        for i, row in enumerate(ws.iter_rows(values_only=True), start=1):
            cells = list(row) + [None] * 6
            a, b, c, d, e, f = cells[:6]
            if not started:
                if isinstance(b, str) and "TRANSACTION" in b.upper():
                    started = True
                continue
            if isinstance(a, dt.datetime):
                day = a.date()
            elif isinstance(a, dt.date):
                day = a
            text = str(b).strip() if b not in (None, "") else ""
            amt, reim, bal, ret = _n(c), _n(d), _n(e), _n(f)
            if not text and not amt and not ret:
                continue
            if re.match(r"^(grand\s+)?total\b", text.lower()):
                continue
            if month is None and day:
                month = day.replace(day=1)
            out.append({"sheet": title, "month": month, "row_no": i, "entry_date": day, "description": text[:300] or None,
                        "amount": amt if amt and amt > 0 else None, "reimbursement": reim, "balance": bal, "retirement": ret if ret and ret > 0 else None})
    return [r for r in out if r["month"]]


def import_history(conn, data: bytes, filename: str, user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["setup"], "Finance, admin or management loads the old sheets")
    try:
        rows = parse_workbook(data)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Could not read the workbook: {exc}")
    if not rows:
        raise HTTPException(status_code=422, detail="No imprest lines were found (a sheet needs the DATE / TRANSACTION DETAILS heading)")
    trows = types(conn, imp)
    batch = f"{dt.datetime.now():%Y%m%d%H%M%S} {filename}"[:200]
    ex(conn, "DELETE FROM fin_imprest_history WHERE imprest_id = %s", (imp["id"],))     # a new upload replaces the old one
    from psycopg2.extras import execute_values
    with conn.cursor() as cur:
        execute_values(cur, """INSERT INTO fin_imprest_history (imprest_id, sheet, month, row_no, entry_date, description, amount,
                                                                 reimbursement, balance, retirement, type_id, batch) VALUES %s""",
                       [(imp["id"], r["sheet"], r["month"], r["row_no"], r["entry_date"], r["description"], r["amount"], r["reimbursement"],
                         r["balance"], r["retirement"], guess_type(trows, r["description"] or "") if r["amount"] else None, batch) for r in rows],
                       page_size=1000)
    months = sorted({r["month"] for r in rows})
    return {"ok": True, "lines": len(rows), "spends": sum(1 for r in rows if r["amount"]), "months": len(months),
            "from": months[0].isoformat()[:7], "to": months[-1].isoformat()[:7],
            "spent": money(sum((r["amount"] for r in rows if r["amount"]), ZERO))}


def history_months(conn, user: Dict[str, Any]) -> List[Dict[str, Any]]:
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    return q(conn, """SELECT to_char(month, 'YYYY-MM') AS month, MIN(sheet) AS sheet, COUNT(*) FILTER (WHERE amount > 0) AS spends,
                             COALESCE(SUM(amount), 0) AS spent, COUNT(retirement) AS retirements, COALESCE(SUM(retirement), 0) AS retired
                      FROM fin_imprest_history WHERE imprest_id = %s GROUP BY month ORDER BY month DESC""", (imp["id"],))


def history_month(conn, month: str, user: Dict[str, Any]) -> Dict[str, Any]:
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    first = dt.date.fromisoformat(f"{month[:7]}-01")
    rows = q(conn, """SELECT h.*, t.name AS type_name FROM fin_imprest_history h LEFT JOIN fin_imprest_types t ON t.id = h.type_id
                      WHERE h.imprest_id = %s AND h.month = %s ORDER BY h.sheet, h.row_no""", (imp["id"], first))
    return {"month": month[:7], "rows": rows, "by_type": _by_type(conn, [r for r in rows if r["amount"]])}


def report(conn, year: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """Spend by type for each month of a year: the old sheets and what was run in Roy, side by side in one table."""
    imp = _imp(conn)
    _need(rights(imp, user)["view"], "No access to the imprest")
    rows = q(conn, """SELECT to_char(month, 'YYYY-MM') AS month, COALESCE(t.name, 'Not typed') AS type, SUM(h.amount) AS amount, 'history' AS source
                      FROM fin_imprest_history h LEFT JOIN fin_imprest_types t ON t.id = h.type_id
                      WHERE h.imprest_id = %s AND h.amount > 0 AND EXTRACT(YEAR FROM h.month) = %s GROUP BY 1, 2
                      UNION ALL
                      SELECT to_char(date_trunc('month', e.entry_date), 'YYYY-MM'), COALESCE(t.name, 'Not typed'), SUM(e.amount), 'roy'
                      FROM fin_imprest_entries e LEFT JOIN fin_imprest_types t ON t.id = e.type_id
                      WHERE e.imprest_id = %s AND e.status = 'posted' AND e.kind IN ('spend', 'refund') AND EXTRACT(YEAR FROM e.entry_date) = %s
                      GROUP BY 1, 2""", (imp["id"], year, imp["id"], year))
    return {"year": year, "rows": rows}
