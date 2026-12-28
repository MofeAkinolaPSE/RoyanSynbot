"""Cashier end of day (tracker 6.4, recording 157): what each cashier received on a day, split cash / POS / transfer,
so they can cross-check it against their book and the drawer, and accounts can see the same split for reporting.

What counts as money a cashier took in on a day (Lagos date):
  - payments on bills (royan_payments, not voided), by method: cash, POS (pos and card), transfer, other;
  - money loaded onto a patient's card (deposits; fin_customer_receipts source WALLET_TOPUP), by method.
Shown but not money in hand: bills paid from the patient's card (the deposit was counted the day it was loaded),
HMO and waiver settlements. Refunds the cashier gave are taken off the cash expected (the bill refund records no
method; refunds are paid from the till). Voided receipts are listed, not counted.

The cashier then submits a count (royan_cashier_day_closes); the expected figures are frozen at that moment and the
difference is kept. Accounts reviews the count, or queries it back to the cashier.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services import companies as _companies


def _main() -> str:
    return _companies.main()["code"]

log = logging.getLogger(__name__)

LAGOS = "Africa/Lagos"
MONEY = ("cash", "pos", "transfer", "cheque", "other")
GROUP = {"cash": "cash", "pos": "pos", "card": "pos", "transfer": "transfer", "cheque": "cheque", "other": "other",
         "wallet": "from_card", "hmo": "hmo", "waiver": "waiver"}
# Who reviews the counts and is told when one is submitted.
REVIEWERS = ["finance", "admin"]


class DayError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def today() -> dt.date:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=1))).date()   # Lagos has no daylight saving


def _d(v: Any) -> Decimal:
    return Decimal(str(v or 0)).quantize(Decimal("0.01"))


def _zero() -> Dict[str, Decimal]:
    return {k: Decimal("0") for k in MONEY}


def _names(conn, ids: List[str]) -> Dict[str, str]:
    ids = [i for i in {str(x) for x in ids if x}]
    if not ids:
        return {}
    rows = q(conn, """SELECT u.id::text AS id, COALESCE(NULLIF(s.full_name, ''), u.email) AS name
                      FROM royan_users u LEFT JOIN LATERAL (
                          SELECT full_name FROM royan_staff s WHERE s.user_id::text = u.id::text LIMIT 1) s ON TRUE
                      WHERE u.id::text = ANY(%s)""", (ids,))
    out = {r["id"]: r["name"] for r in rows}
    for i in ids:   # Hope's cashiers before go-live are Hope user numbers
        out.setdefault(i, f"Hope cashier {i}" if i.isdigit() else i)
    return out


def _payments(conn, day: dt.date, cashier: Optional[str]) -> List[Dict[str, Any]]:
    return q(conn, f"""SELECT p.id, p.received_by AS cashier, p.received_at, p.amount, p.payment_method AS method, p.reference,
                              p.receipt_number, COALESCE(p.status, 'posted') AS status, p.void_reason, p.external_source,
                              p.billing_id, b.bill_number, COALESCE(b.entity, royan_main_company()) AS entity,
                              pt.first_name || ' ' || pt.last_name AS patient, pt.mrn
                       FROM royan_payments p
                       LEFT JOIN royan_billing b ON b.id = p.billing_id
                       LEFT JOIN royan_patients pt ON pt.id = p.patient_id
                       WHERE (p.received_at AT TIME ZONE '{LAGOS}')::date = %s
                         AND (%s::text IS NULL OR p.received_by = %s) AND p.amount <= 50000000
                       ORDER BY p.received_at""", (day, cashier, cashier))


def _topups(conn, day: dt.date, cashier: Optional[str]) -> List[Dict[str, Any]]:
    return q(conn, """SELECT r.id::text AS id, r.created_by AS cashier, r.created_at AS received_at, r.amount, lower(r.method) AS method,
                             r.reference, r.receipt_number, r.status, c.name AS patient, c.patient_id
                      FROM fin_customer_receipts r LEFT JOIN fin_customers c ON c.id = r.customer_id
                      WHERE r.source_type = 'WALLET_TOPUP' AND r.receipt_date = %s
                        AND (%s::text IS NULL OR r.created_by = %s)
                      ORDER BY r.created_at""", (day, cashier, cashier))


def _refunds(conn, day: dt.date, cashier: Optional[str]) -> List[Dict[str, Any]]:
    return q(conn, f"""SELECT a.id, a.adjusted_by AS cashier, a.adjusted_at, a.amount, a.reason, b.bill_number,
                              COALESCE(b.entity, royan_main_company()) AS entity, pt.first_name || ' ' || pt.last_name AS patient
                       FROM royan_bill_adjustments a
                       LEFT JOIN royan_billing b ON b.id = a.billing_id
                       LEFT JOIN royan_patients pt ON pt.id = a.patient_id
                       WHERE a.adjustment_type = 'refund' AND (a.adjusted_at AT TIME ZONE '{LAGOS}')::date = %s
                         AND NOT EXISTS (SELECT 1 FROM royan_bill_adjustments r WHERE r.reverses_id = a.id)
                         AND (%s::text IS NULL OR a.adjusted_by = %s)
                       ORDER BY a.adjusted_at""", (day, cashier, cashier))


def _blank(cashier: str) -> Dict[str, Any]:
    return {"cashier": cashier, "bills": _zero(), "deposits": _zero(), "by_entity": {c: _zero() for c in _companies.codes()},
            "from_card": Decimal("0"), "hmo": Decimal("0"), "waiver": Decimal("0"), "refunds": Decimal("0"),
            "voided": {"count": 0, "amount": Decimal("0")}, "receipts": 0, "first_at": None, "last_at": None, "entries": []}


def _build(conn, day: dt.date, cashier: Optional[str], entries: bool) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}

    def at(c: Optional[str]) -> Dict[str, Any]:
        c = str(c or "unknown")
        if c not in out:
            out[c] = _blank(c)
        return out[c]

    def seen(s: Dict[str, Any], when: Any):
        if when is not None:
            s["first_at"] = when if s["first_at"] is None or when < s["first_at"] else s["first_at"]
            s["last_at"] = when if s["last_at"] is None or when > s["last_at"] else s["last_at"]

    for p in _payments(conn, day, cashier):
        s, amt, grp = at(p["cashier"]), _d(p["amount"]), GROUP.get(p["method"], "other")
        void = p["status"] == "void"
        if void:
            s["voided"]["count"] += 1
            s["voided"]["amount"] += amt
        elif grp in MONEY:
            s["bills"][grp] += amt
            s["by_entity"].setdefault(p["entity"], _zero())[grp] += amt
            s["receipts"] += 1
        else:
            s[grp] += amt
        seen(s, p["received_at"])
        if entries:
            s["entries"].append({"kind": "payment", "id": p["id"], "at": p["received_at"], "amount": amt, "method": p["method"],
                                 "group": grp, "void": void, "void_reason": p["void_reason"], "reference": p["reference"],
                                 "number": p["receipt_number"] or (f"Hope {p['id']}" if p["external_source"] else f"PAY-{p['id']}"),
                                 "bill_id": p["billing_id"], "bill_number": p["bill_number"], "entity": p["entity"],
                                 "patient": p["patient"], "mrn": p["mrn"]})
    for r in _topups(conn, day, cashier):
        s, amt, grp = at(r["cashier"]), _d(r["amount"]), GROUP.get(r["method"], "other")
        grp = grp if grp in MONEY else "other"
        void = (r["status"] or "").upper() == "VOID"
        if void:
            s["voided"]["count"] += 1
            s["voided"]["amount"] += amt
        else:
            s["deposits"][grp] += amt
            s["by_entity"][_main()][grp] += amt     # the patient card is the main company's
            s["receipts"] += 1
        seen(s, r["received_at"])
        if entries:
            s["entries"].append({"kind": "deposit", "id": r["id"], "at": r["received_at"], "amount": amt, "method": r["method"],
                                 "group": grp, "void": void, "reference": r["reference"], "number": r["receipt_number"],
                                 "entity": _companies.main_code(), "patient": r["patient"], "patient_id": r["patient_id"]})
    for a in _refunds(conn, day, cashier):
        s, amt = at(a["cashier"]), _d(a["amount"])
        s["refunds"] += amt
        seen(s, a["adjusted_at"])
        if entries:
            s["entries"].append({"kind": "refund", "id": a["id"], "at": a["adjusted_at"], "amount": amt, "method": "cash",
                                 "group": "cash", "void": False, "reference": a["reason"], "number": f"Refund {a['id']}",
                                 "bill_number": a["bill_number"], "entity": a["entity"], "patient": a["patient"]})
    return out


def _expected(s: Dict[str, Any]) -> Dict[str, Decimal]:
    """What should be in hand per method: bills plus card loads, less refunds out of the cash."""
    e = {k: s["bills"][k] + s["deposits"][k] for k in MONEY}
    e["cash"] -= s["refunds"]
    return e


def _shape(s: Dict[str, Any], names: Dict[str, str], close: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    exp = _expected(s)
    s = dict(s)
    s["name"] = names.get(s["cashier"], s["cashier"])
    s["expected"] = exp
    s["taken"] = {k: s["bills"][k] + s["deposits"][k] for k in MONEY}
    s["expected_total"] = sum(exp.values(), Decimal("0"))
    s["by_entity"] = {k: v for k, v in s["by_entity"].items() if any(v.values())}
    s["entries"] = sorted(s["entries"], key=lambda x: x["at"] or dt.datetime.min.replace(tzinfo=dt.timezone.utc))
    s["close"] = close
    if close:
        frozen = {k: _d((close["expected"] or {}).get(k)) for k in MONEY}
        s["changed_since_close"] = any(frozen[k] != exp[k] for k in MONEY)
    return s


def _closes(conn, day: dt.date, cashier: Optional[str]) -> Dict[str, Dict[str, Any]]:
    rows = q(conn, """SELECT * FROM royan_cashier_day_closes WHERE day = %s AND (%s::text IS NULL OR cashier = %s)""",
             (day, cashier, cashier))
    return {r["cashier"]: r for r in rows}


def my_day(cashier: str, day: Optional[dt.date] = None) -> Dict[str, Any]:
    day = day or today()
    with tx() as conn:
        built = _build(conn, day, cashier, entries=True)
        s = built.get(str(cashier)) or _blank(str(cashier))
        closes = _closes(conn, day, cashier)
        names = _names(conn, [cashier] + [c.get("reviewed_by") for c in closes.values()])
        close = closes.get(str(cashier))
        if close:
            close = dict(close, reviewed_by_name=names.get(close.get("reviewed_by") or ""))
        return {"day": day, "is_today": day == today(), **_shape(s, names, close)}


def all_cashiers(day: Optional[dt.date] = None) -> Dict[str, Any]:
    """Accounts' view of a day: every cashier's split, their count if submitted, and the hospital's total."""
    day = day or today()
    with tx() as conn:
        built = _build(conn, day, None, entries=False)
        closes = _closes(conn, day, None)
        for c in closes:
            built.setdefault(c, _blank(c))
        names = _names(conn, list(built) + [c.get("reviewed_by") for c in closes.values()])
        rows = []
        for c, s in built.items():
            close = closes.get(c)
            if close:
                close = dict(close, reviewed_by_name=names.get(close.get("reviewed_by") or ""))
            rows.append(_shape(s, names, close))
    rows.sort(key=lambda r: (-r["expected_total"], r["name"]))
    totals = {"bills": _zero(), "deposits": _zero(), "taken": _zero(), "expected": _zero(), "by_entity": {},
              "from_card": Decimal("0"), "hmo": Decimal("0"), "waiver": Decimal("0"), "refunds": Decimal("0"),
              "receipts": 0, "voided": 0}
    for r in rows:
        for k in MONEY:
            for part in ("bills", "deposits", "taken", "expected"):
                totals[part][k] += r[part][k]
        for ent, v in r["by_entity"].items():
            t = totals["by_entity"].setdefault(ent, _zero())
            for k in MONEY:
                t[k] += v[k]
        for k in ("from_card", "hmo", "waiver", "refunds"):
            totals[k] += r[k]
        totals["receipts"] += r["receipts"]
        totals["voided"] += r["voided"]["count"]
    counts = [r["close"] for r in rows if r["close"]]
    return {"day": day, "is_today": day == today(), "cashiers": rows, "totals": totals,
            "closed": len(counts), "open": sum(1 for r in rows if not r["close"] and r["receipts"]),
            "variance": sum((_d(c["variance"]) for c in counts), Decimal("0"))}


def _notify(conn, title: str, body: str, day: dt.date, cashier: str, level: str):
    ex(conn, "SAVEPOINT dayclose_notify")
    try:
        from src.services.staff_workspace import notify
        users = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]",
                                     (REVIEWERS,))]
        notify(conn, users, "system", level, title, body, link_type="url",
               link_id=f"/hospital/billing?tab=day&day={day}&cashier={cashier}", actor=cashier)
        ex(conn, "RELEASE SAVEPOINT dayclose_notify")
    except Exception:  # never lose a count over a notification
        ex(conn, "ROLLBACK TO SAVEPOINT dayclose_notify")
        log.exception("Day-close notification failed")


def close_day(cashier: str, day: dt.date, counted: Dict[str, Any], note: Optional[str]) -> Dict[str, Any]:
    if day > today():
        raise DayError("That day has not happened yet")
    cnt = {k: _d(counted.get(k)) for k in MONEY}
    if any(v < 0 for v in cnt.values()):
        raise DayError("A count cannot be negative")
    with tx() as conn:
        prior = q1(conn, "SELECT * FROM royan_cashier_day_closes WHERE cashier = %s AND day = %s FOR UPDATE", (cashier, day))
        if prior and prior["status"] == "REVIEWED":
            raise DayError("Accounts has already reviewed this day's count. Ask them to reopen it.", 409)
        s = _build(conn, day, cashier, entries=False).get(str(cashier)) or _blank(str(cashier))
        exp = _expected(s)
        variance = sum(cnt.values(), Decimal("0")) - sum(exp.values(), Decimal("0"))
        if variance != 0 and not (note or "").strip():
            raise DayError("The count does not match what was received. Say what happened in the note.")
        row = q1(conn, """INSERT INTO royan_cashier_day_closes (cashier, day, expected, counted, variance, note)
                          VALUES (%s, %s, %s::jsonb, %s::jsonb, %s, %s)
                          ON CONFLICT (cashier, day) DO UPDATE SET expected = EXCLUDED.expected, counted = EXCLUDED.counted,
                              variance = EXCLUDED.variance, note = EXCLUDED.note, status = 'SUBMITTED', closed_at = now(),
                              reviewed_by = NULL, reviewed_at = NULL, review_note = NULL
                          RETURNING *""",
                 (cashier, day, json.dumps({k: str(v) for k, v in exp.items()}),
                  json.dumps({k: str(v) for k, v in cnt.items()}), variance, (note or "").strip() or None))
        name = _names(conn, [cashier]).get(str(cashier), "A cashier")
        short = f"₦{abs(variance):,.2f} {'short' if variance < 0 else 'over'}" if variance else "balanced"
        _notify(conn, f"{name} closed {day:%d %b}: {short}",
                f"Expected ₦{sum(exp.values(), Decimal('0')):,.2f} (cash ₦{exp['cash']:,.2f}, POS ₦{exp['pos']:,.2f}, "
                f"transfer ₦{exp['transfer']:,.2f}, cheque ₦{exp['cheque']:,.2f}).", day, cashier, "action" if variance else "info")
        return row


def correct_method(kind: str, ref: str, method: str, user: Dict[str, Any], accounts: bool) -> Dict[str, Any]:
    """A payment recorded under the wrong method (client, 18 Dec 2026: a transfer showed as cash): put it right on the receipt,
    in this day's split and in the books. The cashier corrects their own; accounts corrects anybody's."""
    from src.db import audit_event
    from src.fin import wallet
    from src.fin.context import system_context
    from src.fin.errors import FinError
    method, who = (method or "").strip().lower(), str(user.get("sub") or "")
    if method not in ("cash", "pos", "transfer", "cheque"):
        raise DayError("Choose cash, POS, transfer or cheque")
    with tx() as conn:
        if kind == "deposit":
            r = q1(conn, """SELECT id::text AS id, created_by AS cashier, receipt_date AS day, lower(method) AS method, receipt_number AS number, legal_entity_id, status
                            FROM fin_customer_receipts WHERE id::text = %s AND source_type = 'WALLET_TOPUP'""", (str(ref),))
        else:
            r = q1(conn, f"""SELECT id::text AS id, received_by AS cashier, (received_at AT TIME ZONE '{LAGOS}')::date AS day, payment_method AS method,
                                    COALESCE(receipt_number, 'PAY-' || id) AS number, external_source, COALESCE(status, 'posted') AS status
                             FROM royan_payments WHERE id::text = %s FOR UPDATE""", (str(ref),))
        if not r or r.get("external_source"):
            raise DayError("That payment was not found", 404)
        if str(r["status"]).lower() == "void":
            raise DayError("This receipt is void")
        if GROUP.get(r["method"]) not in MONEY:
            raise DayError("Only cash, POS, transfer and cheque payments can be changed here")
        if str(r["cashier"]) != who and not accounts:
            raise DayError("Only the cashier who took this payment, or accounts, can change how it was paid", 403)
        close = q1(conn, "SELECT status FROM royan_cashier_day_closes WHERE cashier = %s AND day = %s", (str(r["cashier"]), r["day"]))
        if close and close["status"] == "REVIEWED":
            raise DayError("Accounts has already reviewed this day's count. Ask them to reopen it.", 409)
        if GROUP[r["method"]] == GROUP[method]:
            raise DayError(f"This payment is already under {method}")
        try:
            if kind == "deposit":
                wallet.correct_method(conn, system_context(conn, str(r["legal_entity_id"]), who), r["id"], method)
            else:
                ex(conn, "UPDATE royan_payments SET payment_method = %s WHERE id = %s", (method, int(r["id"])))
                for b in q(conn, "SELECT id::text AS id, legal_entity_id FROM fin_customer_receipts WHERE source_type = 'PAYMENT' AND source_id = %s AND status = 'POSTED'", (r["id"],)):
                    wallet.correct_method(conn, system_context(conn, str(b["legal_entity_id"]), who), b["id"], method)
        except FinError as exc:
            raise DayError(str(exc), 409)
    audit_event("payment_method_corrected", {"receipt": r["number"], "from": r["method"], "to": method}, actor_id=who, subject_type="payment", subject_id=r["id"])
    return {"ok": True, "receipt": r["number"], "from": r["method"], "to": method, "recount": bool(close)}


def review(close_id: int, status: str, note: Optional[str], reviewer: str) -> Dict[str, Any]:
    status = (status or "").upper()
    if status not in ("REVIEWED", "QUERIED", "SUBMITTED"):
        raise DayError("Status must be REVIEWED, QUERIED or SUBMITTED (reopen)")
    if status == "QUERIED" and not (note or "").strip():
        raise DayError("Say what the cashier needs to explain or recount")
    with tx() as conn:
        row = q1(conn, """UPDATE royan_cashier_day_closes SET status = %s, review_note = %s,
                              reviewed_by = CASE WHEN %s = 'SUBMITTED' THEN NULL ELSE %s END,
                              reviewed_at = CASE WHEN %s = 'SUBMITTED' THEN NULL ELSE now() END
                          WHERE id = %s RETURNING *""", (status, (note or "").strip() or None, status, reviewer, status, close_id))
        if not row:
            raise DayError("That count was not found", 404)
        if status == "QUERIED":
            ex(conn, "SAVEPOINT dayclose_query")
            try:
                from src.services.staff_workspace import notify
                notify(conn, [row["cashier"]], "system", "action", f"Accounts queried your count for {row['day']:%d %b}",
                       row["review_note"], link_type="url", link_id=f"/hospital/billing?tab=day&day={row['day']}", actor=reviewer)
                ex(conn, "RELEASE SAVEPOINT dayclose_query")
            except Exception:
                ex(conn, "ROLLBACK TO SAVEPOINT dayclose_query")
                log.exception("Query notification failed")
        return row


def history(day_from: dt.date, day_to: dt.date, cashier: Optional[str]) -> List[Dict[str, Any]]:
    with tx() as conn:
        rows = q(conn, """SELECT * FROM royan_cashier_day_closes WHERE day BETWEEN %s AND %s
                            AND (%s::text IS NULL OR cashier = %s) ORDER BY day DESC, closed_at DESC""",
                 (day_from, day_to, cashier, cashier))
        names = _names(conn, [r["cashier"] for r in rows] + [r["reviewed_by"] for r in rows])
    for r in rows:
        r["name"] = names.get(r["cashier"], r["cashier"])
        r["reviewed_by_name"] = names.get(r["reviewed_by"] or "")
    return rows
