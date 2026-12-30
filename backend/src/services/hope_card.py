"""Money left on a patient's card in Hope, checked before it counts (client, 30 Dec 2026).

Hope's card ledger (royan_patient_card_transactions: loads, payments from the card, refunds) came over with the switch.
What it leaves on a card may be history: spent or refunded in a way Hope did not record. So it is never carried over by
itself and is not in the books. The patient card shows it as "to check"; finance, billing or the cashier asks the
patient and either brings an amount onto the card (a Roy Books receipt against opening balance equity: no money is
received today) or marks it as already used. Each decision keeps who, when and why (royan_hope_card_checks, migration
397), and the audit log. An admin or finance can undo one while the money brought over is not spent.
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from src.fin.db import ex, q, q1, tx

DECIDERS = {"admin", "finance", "management", "cashier", "billing"}
UNDOERS = {"admin", "finance"}
SILLY = 50_000_000          # one Hope line above this is a card or account number typed in the amount box
KIND = {"deposit": "Loaded", "Payment": "Paid from the card", "refund": "Refunded"}


class HopeCardError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _who(user: Dict[str, Any]) -> str:
    return str(user.get("email") or user.get("sub") or "system")


def _name(conn, user: Dict[str, Any]) -> str:
    row = q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text = %s LIMIT 1", (str(user.get("sub") or ""),))
    return (row or {}).get("full_name") or _who(user)


def _roles(user: Dict[str, Any]) -> set:
    return {str(r).lower() for r in (user.get("roles") or [])}


def _live(conn, patient_id: int) -> Optional[Dict[str, Any]]:
    return q1(conn, "SELECT * FROM royan_hope_card_checks WHERE patient_id = %s AND undone_at IS NULL", (patient_id,))


def _hope(conn, patient_id: int) -> Dict[str, Any]:
    rows = q(conn, """SELECT instrument_type, mode_type, amount, transacted_at FROM royan_patient_card_transactions
                      WHERE patient_id = %s ORDER BY transacted_at DESC NULLS LAST, id DESC""", (patient_id,))
    sums = {"deposit": 0.0, "Payment": 0.0, "refund": 0.0}
    for r in rows:
        if r["instrument_type"] in sums:
            sums[r["instrument_type"]] += float(r["amount"] or 0)
    bal = round(sums["deposit"] - sums["Payment"] - sums["refund"], 2)
    odd = [float(r["amount"] or 0) for r in rows if float(r["amount"] or 0) > SILLY]
    return {
        "balance": bal, "loaded": round(sums["deposit"], 2), "paid_from_card": round(sums["Payment"], 2), "refunded": round(sums["refund"], 2),
        "lines": len(rows), "last_used": rows[0]["transacted_at"].isoformat() if rows and rows[0]["transacted_at"] else None,
        "looks_wrong": bool(odd) or bal > SILLY,
        "entries": [{"on": r["transacted_at"].date().isoformat() if r["transacted_at"] else None,
                     "kind": KIND.get(r["instrument_type"], r["instrument_type"]), "how": r["mode_type"],
                     "amount": round(float(r["amount"] or 0), 2), "odd": float(r["amount"] or 0) > SILLY} for r in rows[:20]],
    }


def summary(patient_id: int, user: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """What Hope's card ledger leaves on this patient's card, and what was decided about it."""
    with tx() as conn:
        hope = _hope(conn, patient_id)
        check = _live(conn, patient_id)
        undone = q(conn, """SELECT decision, amount, reason, decided_by_name, decided_at, undone_at, undone_by_name, undo_reason
                            FROM royan_hope_card_checks WHERE patient_id = %s AND undone_at IS NOT NULL ORDER BY undone_at DESC LIMIT 5""", (patient_id,))
        spent = 0.0
        if check and check.get("receipt_id"):
            r = q1(conn, "SELECT amount_allocated, status FROM fin_customer_receipts WHERE id::text = %s", (check["receipt_id"],))
            spent = float((r or {}).get("amount_allocated") or 0)
    roles = _roles(user or {})
    state = "decided" if check else ("to_check" if hope["balance"] > 0.5 else "nothing")
    return {**hope, "state": state, "check": _row(check, spent) if check else None, "history": [_row(u) for u in undone],
            "can_decide": bool(roles & DECIDERS), "can_undo": bool(roles & UNDOERS) and bool(check) and spent < 0.005}


def _row(r: Dict[str, Any], spent: float = 0.0) -> Dict[str, Any]:
    out = {k: (v.isoformat() if hasattr(v, "isoformat") else (float(v) if k in ("amount", "hope_balance") and v is not None else v))
           for k, v in r.items() if k not in ("decided_by",)}
    out["spent"] = round(spent, 2)
    return out


def _audit(kind: str, patient_id: int, details: Dict[str, Any], user: Dict[str, Any]) -> None:
    """After the decision is saved: the audit log keeps who did it and why."""
    from src.db import audit_event
    audit_event(kind, details, actor_id=user.get("sub"), subject_type="patient", subject_id=str(patient_id))


def _reason(reason: Optional[str]) -> str:
    r = (reason or "").strip()
    if len(r) < 3:
        raise HopeCardError(422, "Say how you checked it, e.g. the patient showed the Hope receipt, or the patient says it was used.")
    return r[:500]


def bring_onto_card(patient_id: int, amount: float, reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    """The patient still has this money: put it on the Roy card (no more than Hope shows)."""
    from src.fin import wallet
    from src.fin.context import resolve_entity, system_context
    if not (_roles(user) & DECIDERS):
        raise HopeCardError(403, "Finance, billing or the cashier confirms a Hope card balance")
    why = _reason(reason)
    amt = round(float(amount or 0), 2)
    with tx() as conn:
        ex(conn, "SELECT pg_advisory_xact_lock(hashtext('hope-card'), %s::int)", (int(patient_id) % 2_000_000_000,))
        if _live(conn, patient_id):
            raise HopeCardError(409, "This Hope card balance was already decided")
        hope = _hope(conn, patient_id)
        if amt <= 0:
            raise HopeCardError(422, "Type the amount the patient still has")
        if amt > hope["balance"] + 0.005:
            raise HopeCardError(422, f"Hope shows N{hope['balance']:,.2f} left on the card: no more than that can be brought over")
        if hope["looks_wrong"] and amt > SILLY:
            raise HopeCardError(422, "That amount is a mistake in Hope (a card number typed as money): type what the patient actually has")
        who = _name(conn, user)
        ctx = system_context(conn, resolve_entity(conn, None), _who(user))
        out = wallet.carry_over(conn, ctx, patient_id, amt,
                                f"Hope card balance brought over, checked by {who}: {why}. No money received today.")
        rec = out["receipt"]
        row = q1(conn, """INSERT INTO royan_hope_card_checks (patient_id, hope_balance, decision, amount, reason, receipt_id, receipt_number,
                                                              decided_by, decided_by_name)
                          VALUES (%s, %s, 'on_card', %s, %s, %s, %s, %s, %s) RETURNING *""",
                 (patient_id, hope["balance"], amt, why, str(rec["id"]), rec.get("receipt_number"), _who(user), who))
    _audit("hope_card_brought_over", patient_id, {"amount": amt, "hope_balance": hope["balance"], "reason": why,
                                                  "receipt": rec.get("receipt_number")}, user)
    return {"ok": True, "check": _row(row), "balance": out["balance"]}


def already_used(patient_id: int, reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    """The money on the Hope card was used or refunded already: nothing comes over."""
    if not (_roles(user) & DECIDERS):
        raise HopeCardError(403, "Finance, billing or the cashier confirms a Hope card balance")
    why = _reason(reason)
    with tx() as conn:
        ex(conn, "SELECT pg_advisory_xact_lock(hashtext('hope-card'), %s::int)", (int(patient_id) % 2_000_000_000,))
        if _live(conn, patient_id):
            raise HopeCardError(409, "This Hope card balance was already decided")
        hope = _hope(conn, patient_id)
        row = q1(conn, """INSERT INTO royan_hope_card_checks (patient_id, hope_balance, decision, amount, reason, decided_by, decided_by_name)
                          VALUES (%s, %s, 'cleared', 0, %s, %s, %s) RETURNING *""",
                 (patient_id, hope["balance"], why, _who(user), _name(conn, user)))
    _audit("hope_card_already_used", patient_id, {"hope_balance": hope["balance"], "reason": why}, user)
    return {"ok": True, "check": _row(row)}


def undo(patient_id: int, reason: str, user: Dict[str, Any]) -> Dict[str, Any]:
    """A decision made by mistake: admin or finance undoes it. Money brought over comes off the card (its receipt is
    voided), only while none of it was spent."""
    from src.fin import sales
    from src.fin.context import resolve_entity, system_context
    if not (_roles(user) & UNDOERS):
        raise HopeCardError(403, "Only an admin or finance can undo a Hope card decision")
    why = _reason(reason)
    with tx() as conn:
        check = _live(conn, patient_id)
        if not check:
            raise HopeCardError(404, "Nothing was decided about this Hope card")
        if check.get("receipt_id"):
            r = q1(conn, "SELECT amount_allocated, status FROM fin_customer_receipts WHERE id::text = %s FOR UPDATE", (check["receipt_id"],))
            if r and float(r["amount_allocated"] or 0) > 0.005:
                raise HopeCardError(409, "Some of this money was already spent from the card: it cannot be taken back here. Ask finance.")
            if r and r["status"] == "POSTED":
                ctx = system_context(conn, resolve_entity(conn, None), _who(user))
                sales.void_receipt(conn, ctx, check["receipt_id"], f"Hope card decision undone: {why}")
        ex(conn, "UPDATE royan_hope_card_checks SET undone_at = now(), undone_by_name = %s, undo_reason = %s WHERE id = %s",
           (_name(conn, user), why, check["id"]))
    _audit("hope_card_decision_undone", patient_id, {"decision": check["decision"], "amount": float(check["amount"]), "reason": why}, user)
    return {"ok": True}


def to_check(limit: int = 200, q_text: Optional[str] = None) -> Dict[str, Any]:
    """Patients whose Hope card still shows money and nobody has checked it: the list finance works through."""
    with tx() as conn:
        rows = q(conn, """WITH b AS (SELECT patient_id, SUM(CASE WHEN instrument_type = 'deposit' THEN amount
                                                              WHEN instrument_type IN ('Payment', 'refund') THEN -amount ELSE 0 END) AS bal,
                                            MAX(amount) AS biggest, MAX(transacted_at) AS last_used
                                     FROM royan_patient_card_transactions GROUP BY patient_id)
                          SELECT b.patient_id, ROUND(b.bal, 2) AS balance, b.last_used, (b.biggest > %s OR b.bal > %s) AS looks_wrong,
                                 p.first_name, p.last_name, p.mrn
                          FROM b JOIN royan_patients p ON p.id = b.patient_id
                          WHERE b.bal > 0.5 AND NOT EXISTS (SELECT 1 FROM royan_hope_card_checks c WHERE c.patient_id = b.patient_id AND c.undone_at IS NULL)
                            AND (%s::text IS NULL OR p.mrn ILIKE '%%' || %s || '%%' OR (p.first_name || ' ' || p.last_name) ILIKE '%%' || %s || '%%')
                          ORDER BY b.last_used DESC NULLS LAST LIMIT %s""",
                 (SILLY, SILLY, q_text or None, q_text or None, q_text or None, limit))
        done = q1(conn, """SELECT COUNT(*) FILTER (WHERE decision = 'on_card') AS brought, COUNT(*) FILTER (WHERE decision = 'cleared') AS used,
                                  COALESCE(SUM(amount), 0) AS amount FROM royan_hope_card_checks WHERE undone_at IS NULL""")
    return {"patients": [{**r, "balance": float(r["balance"]), "last_used": r["last_used"].isoformat() if r["last_used"] else None,
                          "name": f"{r['first_name'] or ''} {r['last_name'] or ''}".strip()} for r in rows],
            "decided": {"brought_over": int(done["brought"] or 0), "already_used": int(done["used"] or 0), "amount": float(done["amount"] or 0)}}
