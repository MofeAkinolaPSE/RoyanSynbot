"""Inventory accounting: every stock movement has a cost and, where it
changes what the business owns or spends, a journal (meeting 2: "everything
that goes in or out has to reflect on the account").

Valuation: FIFO by cost layer, with batch-specific consumption when a batch
is named - drugs are batch tracked, so the layer consumed is the batch
actually dispensed (and a recall can name every patient who received it).

Products are the pharmacy formulary (sku = royan_drug_formulary.code).
Movements that start in Roy Books (supplier deliveries, adjustments, counts,
returns) are mirrored into the pharmacy's live batches (royan_inventory_batches)
so Pharmacy > Inventory stays in step. Dispensing is NOT mirrored: the
pharmacy already moved that stock, and the books follow it (one-way rule).
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin import audit, posting, rules
from src.fin.db import ZERO, ex, money, q, q1, qty
from src.fin.errors import FinError, invalid, not_found
from src.fin.numbering import next_number

INBOUND = {"OPENING_BALANCE", "PURCHASE", "RETURN_IN", "LOAN_RETURN", "TRANSFER_IN"}
OUTBOUND = {"SALE", "RETURN_OUT", "DAMAGE", "EXPIRY", "LOAN_OUT", "TRANSFER_OUT", "RECALL"}
# ADJUSTMENT / STOCK_COUNT / BATCH_REPLACEMENT may go either way.

# Movements that originate in pharmacy operations (already reflected in the live batches)
# or that only establish the books' own opening position are never mirrored back.
_NO_MIRROR_SOURCES = {"DISPENSING", "STOCK_CONSUMPTION", "MIGRATION", "PHARMACY_OPENING"}
_NO_MIRROR_TYPES = {"OPENING_BALANCE", "BATCH_REPLACEMENT", "TRANSFER_IN", "TRANSFER_OUT"}


# ---------------------------------------------------------------------------
# Batches & balances
# ---------------------------------------------------------------------------

def ensure_batch(conn, entity_id: str, sku: str, batch_number: Optional[str], *,
                 expiry_date: Optional[dt.date] = None, manufacture_date: Optional[dt.date] = None,
                 supplier_id: Optional[str] = None) -> Optional[str]:
    if not batch_number:
        return None
    # the same batch typed in other letters ("tt12" for TT12) is the same batch, as the pharmacy matches it
    b = q1(conn, """SELECT id, expiry_date FROM fin_batches WHERE legal_entity_id=%s AND sku=%s AND lower(batch_number)=lower(%s)
                    ORDER BY (batch_number = %s) DESC, id LIMIT 1""", (entity_id, sku, batch_number.strip(), batch_number.strip()))
    if b:
        # the date printed on what has just come in is the batch's expiry now (pharmacy, 23 Dec 2026: a delivery's new
        # expiry was kept back by the old one), as the pharmacy's own receiving does
        if expiry_date and str(b["expiry_date"] or "")[:10] != str(expiry_date)[:10]:
            ex(conn, "UPDATE fin_batches SET expiry_date=%s WHERE id=%s", (expiry_date, b["id"]))
            ex(conn, "UPDATE royan_inventory_batches SET expiry_date=%s, updated_at=now() WHERE id=(SELECT ops_batch_id FROM fin_batches WHERE id=%s)",
               (expiry_date, b["id"]))
            ex(conn, "UPDATE royan_department_stock SET expiry_date=%s, updated_at=now() WHERE fin_batch_id=%s", (expiry_date, b["id"]))
        return str(b["id"])
    b = q1(conn, """INSERT INTO fin_batches (legal_entity_id, sku, batch_number, expiry_date, manufacture_date, supplier_id)
                    VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
           (entity_id, sku, batch_number.strip(), expiry_date, manufacture_date, supplier_id))
    return str(b["id"])


# Only stock that is in date is shown as stock, in every store and on every finance page (client, 18 Dec 2026). A batch
# past its expiry date stays as history; what it cost stays in the ledger until finance writes it off.
# For a query whose cost layers are called l:
EXPIRED_LAYER = "EXISTS (SELECT 1 FROM fin_batches xb WHERE xb.id = l.batch_id AND xb.expiry_date < current_date)"
LIVE_LAYER = f"NOT {EXPIRED_LAYER}"


def on_hand(conn, entity_id: str, sku: str, batch_id: Optional[str] = None, live: bool = False) -> Dict[str, Decimal]:
    params: List[Any] = [entity_id, sku]
    bf = f" AND {LIVE_LAYER}" if live else ""
    if batch_id:
        bf += " AND batch_id=%s"
        params.append(batch_id)
    r = q1(conn, f"""SELECT COALESCE(SUM(qty_remaining),0) q, COALESCE(SUM(qty_remaining*unit_cost),0) v
                     FROM fin_cost_layers l WHERE legal_entity_id=%s AND sku=%s {bf}""", params)
    return {"quantity": qty(r["q"]), "value": money(r["v"])}


def last_unit_cost(conn, entity_id: str, sku: str) -> Decimal:
    r = q1(conn, """SELECT unit_cost FROM fin_cost_layers WHERE legal_entity_id=%s AND sku=%s
                    ORDER BY layer_date DESC, inventory_txn_id DESC LIMIT 1""", (entity_id, sku))
    return Decimal(str(r["unit_cost"])) if r else Decimal("0")


# ---------------------------------------------------------------------------
# Movements
# ---------------------------------------------------------------------------

def _mirror_ops(conn, ctx, sku: str, quantity: Decimal, txn_type: str, reference: str, source_type: str,
               batch_id: Optional[str] = None, unit_cost: Optional[Decimal] = None) -> None:
    """Keep the pharmacy's live batch quantities in step with a Roy Books movement."""
    if source_type in _NO_MIRROR_SOURCES or txn_type in _NO_MIRROR_TYPES:
        return
    try:
        with conn.cursor() as cur:
            cur.execute("SAVEPOINT ops_mirror")
        p = q1(conn, "SELECT formulary_id FROM fin_products WHERE legal_entity_id=%s AND sku=%s", (ctx.entity_id, sku))
        if not p or not p["formulary_id"]:
            return _release(conn)
        b = q1(conn, "SELECT id, batch_number, expiry_date, ops_batch_id FROM fin_batches WHERE id=%s", (batch_id,)) if batch_id else None
        ops = None
        if b and b["ops_batch_id"]:
            ops = q1(conn, "SELECT id, quantity_on_hand FROM royan_inventory_batches WHERE id=%s", (b["ops_batch_id"],))
            if ops and b["expiry_date"] and quantity > 0:   # a delivery with a new date: the pharmacy's batch shows it too
                ex(conn, "UPDATE royan_inventory_batches SET expiry_date=%s WHERE id=%s", (b["expiry_date"], ops["id"]))
        if not ops and b:
            ops = q1(conn, """SELECT id, quantity_on_hand FROM royan_inventory_batches WHERE formulary_id=%s
                              AND lower(batch_number)=lower(%s)""", (p["formulary_id"], b["batch_number"]))
            if ops and b["expiry_date"] and quantity > 0:
                ex(conn, "UPDATE royan_inventory_batches SET expiry_date=%s WHERE id=%s", (b["expiry_date"], ops["id"]))
        if not ops and not b and quantity < 0:
            # No batch named: take from the batch in date that expires first, as the pharmacy would.
            ops = q1(conn, """SELECT id, quantity_on_hand FROM royan_inventory_batches WHERE formulary_id=%s
                              AND quantity_on_hand > 0
                              ORDER BY (expiry_date < current_date) IS TRUE, expiry_date NULLS LAST, id LIMIT 1""", (p["formulary_id"],))
        if ops:
            ex(conn, """UPDATE royan_inventory_batches SET quantity_on_hand = GREATEST(quantity_on_hand + %s, 0),
                        quantity_received = quantity_received + GREATEST(%s, 0), updated_at = now() WHERE id=%s""",
               (quantity, quantity, ops["id"]))
            ops_id = ops["id"]
        elif quantity > 0:
            row = q1(conn, """INSERT INTO royan_inventory_batches (formulary_id, batch_number, quantity_on_hand, quantity_received,
                              unit_cost, received_at, expiry_date, notes, created_by)
                              VALUES (%s,%s,%s,%s,%s,CURRENT_DATE,%s,%s,%s) RETURNING id""",
                     (p["formulary_id"], (b["batch_number"] if b else f"ROY-{reference}")[:60], quantity, quantity,
                      unit_cost or 0, b["expiry_date"] if b else None, f"Received through Roy Books ({reference})",
                      ctx.actor_id))
            ops_id = row["id"]
        else:
            return _release(conn)
        if b and not b["ops_batch_id"]:
            ex(conn, "UPDATE fin_batches SET ops_batch_id=%s WHERE id=%s", (ops_id, b["id"]))
        if txn_type == "PURCHASE" and quantity > 0:
            # the delivery closes the drug's open stock order - nobody marks it received by hand
            from src.services.stock_orders import receive_for
            receive_for(conn, p["formulary_id"], float(quantity), "roy_books_delivery", reference)
        _release(conn)
    except Exception:
        # The pharmacy's live view is kept in step on a best-effort basis; it never blocks posting.
        with conn.cursor() as cur:
            cur.execute("ROLLBACK TO SAVEPOINT ops_mirror")


def _release(conn) -> None:
    with conn.cursor() as cur:
        cur.execute("RELEASE SAVEPOINT ops_mirror")


def receive(conn, ctx, *, sku: str, quantity: Any, unit_cost: Any, txn_type: str, txn_date: dt.date,
            batch_id: Optional[str] = None, source_type: str, source_id: Any, reference: Optional[str] = None,
            reason: Optional[str] = None, customer_id: Any = None, supplier_id: Any = None,
            mirror: bool = True, total_cost: Any = None) -> Dict[str, Any]:
    qn = qty(quantity)
    uc = Decimal(str(unit_cost or 0))
    if qn <= 0:
        raise invalid(f"Inbound quantity for {sku} must be positive")
    if uc < 0:
        raise invalid(f"Unit cost for {sku} cannot be negative")
    rules.product(conn, ctx.entity_id, sku)
    # An exact total (e.g. a supplier line or a migrated valuation) wins over qty x unit,
    # so the ledger carries the kobo the source document says.
    total = money(total_cost) if total_cost is not None else money(qn * uc)
    t = q1(conn, """
        INSERT INTO fin_inventory_transactions (legal_entity_id, txn_date, sku, batch_id, txn_type, quantity, unit_cost,
            total_cost, source_type, source_id, reference, reason, customer_id, supplier_id, created_by)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *
    """, (ctx.entity_id, txn_date, sku, batch_id, txn_type, qn, uc, total, source_type, str(source_id),
          reference, reason, customer_id, supplier_id, ctx.actor_id))
    ex(conn, """INSERT INTO fin_cost_layers (legal_entity_id, sku, batch_id, inventory_txn_id, layer_date, qty_in,
                qty_remaining, unit_cost) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
       (ctx.entity_id, sku, batch_id, t["id"], txn_date, qn, qn, uc))
    if mirror:
        _mirror_ops(conn, ctx, sku, qn, txn_type, reference or str(source_id), source_type, batch_id, uc)
    return t


def issue(conn, ctx, *, sku: str, quantity: Any, txn_type: str, txn_date: dt.date, batch_id: Optional[str] = None,
          source_type: str, source_id: Any, reference: Optional[str] = None, reason: Optional[str] = None,
          customer_id: Any = None, supplier_id: Any = None, mirror: bool = True) -> Dict[str, Any]:
    """Take stock out at FIFO cost (from the named batch if given)."""
    qn = qty(quantity)
    if qn <= 0:
        raise invalid(f"Outbound quantity for {sku} must be positive")
    rules.product(conn, ctx.entity_id, sku)
    params: List[Any] = [ctx.entity_id, sku]
    bf = ""
    # Stock that leaves to a customer (sale, loan) never comes from a lot that is recalled,
    # quarantined (awaiting / failed QC release), damaged or past its expiry date. Write-offs,
    # returns to supplier and counts may still take those lots.
    to_customer = txn_type in ("SALE", "LOAN_OUT") and source_type != "DISPENSING"
    if batch_id:
        bf = " AND batch_id=%s"
        params.append(batch_id)
    elif to_customer:
        bf = """ AND (batch_id IS NULL OR batch_id IN (SELECT id FROM fin_batches WHERE status='AVAILABLE'
                                                       AND (expiry_date IS NULL OR expiry_date >= %s)))"""
        params.append(txn_date)
    layers = q(conn, f"""SELECT id, batch_id, qty_remaining, unit_cost FROM fin_cost_layers
                         WHERE legal_entity_id=%s AND sku=%s {bf} AND qty_remaining > 0
                         ORDER BY layer_date, id FOR UPDATE""", params)
    available = sum((Decimal(str(l["qty_remaining"])) for l in layers), Decimal("0"))
    if available < qn:
        where = f" in batch {_batch_no(conn, batch_id)}" if batch_id else (" that can be sold (recalled, quarantined and expired lots excluded)"
                                                                             if to_customer else "")
        raise FinError("INSUFFICIENT_STOCK", f"Only {available:g} of {sku} on hand{where}; {qn:g} requested",
                       {"sku": sku, "available": str(available), "requested": str(qn), "batch_id": batch_id})
    need, cost, used = qn, Decimal("0"), []
    for l in layers:
        if need <= 0:
            break
        take = min(need, Decimal(str(l["qty_remaining"])))
        uc = Decimal(str(l["unit_cost"]))
        used.append((l["id"], take, uc))
        cost += take * uc
        need -= take
    total = money(cost)
    unit = (cost / qn) if qn else Decimal("0")
    t = q1(conn, """
        INSERT INTO fin_inventory_transactions (legal_entity_id, txn_date, sku, batch_id, txn_type, quantity, unit_cost,
            total_cost, source_type, source_id, reference, reason, customer_id, supplier_id, created_by)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *
    """, (ctx.entity_id, txn_date, sku, batch_id, txn_type, -qn, unit, -total, source_type, str(source_id),
          reference, reason, customer_id, supplier_id, ctx.actor_id))
    with conn.cursor() as cur:
        for layer_id, take, uc in used:
            cur.execute("UPDATE fin_cost_layers SET qty_remaining = qty_remaining - %s WHERE id=%s", (take, layer_id))
            cur.execute("INSERT INTO fin_layer_consumptions (layer_id, inventory_txn_id, quantity, unit_cost) VALUES (%s,%s,%s,%s)",
                        (layer_id, t["id"], take, uc))
    if mirror:
        _mirror_ops(conn, ctx, sku, -qn, txn_type, reference or str(source_id), source_type, batch_id)
    t["cost"] = total
    return t


def restore(conn, ctx, *, original_txn_id: str, quantity: Any, txn_type: str, txn_date: dt.date,
            batch_id: Optional[str] = None, source_type: str, source_id: Any, reference: Optional[str] = None,
            reason: Optional[str] = None, customer_id: Any = None, mirror: bool = True) -> Dict[str, Any]:
    """Bring stock back at the cost it left with (returns, loan returns)."""
    orig = q1(conn, "SELECT * FROM fin_inventory_transactions WHERE id=%s AND legal_entity_id=%s",
              (original_txn_id, ctx.entity_id))
    if not orig:
        raise not_found("Original stock movement", original_txn_id)
    unit = abs(Decimal(str(orig["total_cost"]))) / abs(Decimal(str(orig["quantity"])))
    return receive(conn, ctx, sku=orig["sku"], quantity=quantity, unit_cost=unit, txn_type=txn_type,
                   txn_date=txn_date, batch_id=batch_id or (str(orig["batch_id"]) if orig["batch_id"] else None),
                   source_type=source_type, source_id=source_id, reference=reference, reason=reason,
                   customer_id=customer_id, mirror=mirror)


def _batch_no(conn, batch_id: Optional[str]) -> str:
    if not batch_id:
        return ""
    b = q1(conn, "SELECT batch_number FROM fin_batches WHERE id=%s", (batch_id,))
    return b["batch_number"] if b else str(batch_id)


def link_journal(conn, txn_ids: List[str], journal_id: str) -> None:
    if txn_ids:
        ex(conn, "UPDATE fin_inventory_transactions SET journal_id=%s WHERE id = ANY(%s::uuid[]) AND journal_id IS NULL",
           (journal_id, txn_ids))


# ---------------------------------------------------------------------------
# Stock adjustments (damage, expiry, shortage, excess, count corrections)
# ---------------------------------------------------------------------------

def create_adjustment(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("inventory.adjustment.create")
    lines = data.get("lines") or []
    if not lines:
        raise invalid("An adjustment needs at least one line")
    reason = str(data.get("reason_code") or "").upper()
    if reason not in ("DAMAGE", "EXPIRY", "SHORTAGE", "EXCESS", "COUNT_CORRECTION", "DATA_CORRECTION", "OTHER"):
        raise invalid("Choose a reason: damage, expiry, shortage, excess, count correction, data correction or other")
    number = next_number(conn, ctx.entity_id, "INVENTORY")
    adj = q1(conn, """INSERT INTO fin_stock_adjustments (legal_entity_id, adjustment_number, adjustment_date,
                      reason_code, notes, source_type, source_id, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
             (ctx.entity_id, number, data["adjustment_date"], reason, data.get("notes"), data.get("source_type"),
              data.get("source_id"), data.get("created_by") or ctx.actor_id))
    for i, l in enumerate(lines, start=1):
        sku = str(l["sku"]).strip()
        rules.product(conn, ctx.entity_id, sku)
        qn = qty(l["quantity"])
        if qn == 0:
            raise invalid(f"Line {i}: quantity cannot be zero")
        if reason in ("DAMAGE", "EXPIRY", "SHORTAGE") and qn > 0:
            raise invalid(f"Line {i}: {reason.lower()} reduces stock - enter a negative quantity")
        batch_id = l.get("batch_id") or ensure_batch(conn, ctx.entity_id, sku, l.get("batch_number"))
        ex(conn, """INSERT INTO fin_stock_adjustment_lines (adjustment_id, line_no, sku, batch_id, quantity, unit_cost, reason)
                    VALUES (%s,%s,%s,%s,%s,%s,%s)""",
           (adj["id"], i, sku, batch_id, qn, l.get("unit_cost"), l.get("reason")))
    audit.record(conn, ctx, "STOCK_ADJUSTMENT_CREATED", "stock_adjustment", adj["id"], ref=number,
                 after={"reason": reason, "lines": len(lines)})
    return get_adjustment(conn, ctx.entity_id, adj["id"])


def expired_in_books(conn, entity_id: str, department: Optional[str] = None) -> Dict[str, Any]:
    """What expired batches still carry in the ledger. They are not shown as stock; writing them off takes them out."""
    r = q1(conn, f"""SELECT COUNT(DISTINCT l.batch_id) AS batches, COALESCE(SUM(l.qty_remaining * l.unit_cost), 0) AS value
                     FROM fin_cost_layers l JOIN fin_products p ON p.legal_entity_id=l.legal_entity_id AND p.sku=l.sku
                     WHERE l.legal_entity_id=%s AND l.qty_remaining > 0 AND {EXPIRED_LAYER}
                       AND (%s::text IS NULL OR COALESCE(p.department,'PHARMACY')=%s)""", (entity_id, department, department))
    return {"batches": int(r["batches"] or 0), "value": money(r["value"])}


def draft_expired_write_off(conn, ctx) -> Dict[str, Any]:
    """One draft adjustment taking every expired pharmacy batch out of the books (client, 18 Dec 2026). Nothing posts
    until a second person approves it; a batch already in a draft is not taken twice. A department store writes its own
    off from the store (Adjust, Expired), which moves its shelf and the books together."""
    lines = q(conn, f"""SELECT l.sku, l.batch_id, -SUM(l.qty_remaining) AS quantity FROM fin_cost_layers l
                        JOIN fin_products p ON p.legal_entity_id=l.legal_entity_id AND p.sku=l.sku
                        WHERE l.legal_entity_id=%s AND l.qty_remaining > 0 AND {EXPIRED_LAYER} AND COALESCE(p.department,'PHARMACY')='PHARMACY'
                          AND NOT EXISTS (SELECT 1 FROM fin_stock_adjustment_lines al JOIN fin_stock_adjustments a ON a.id=al.adjustment_id
                                          WHERE al.batch_id=l.batch_id AND a.legal_entity_id=l.legal_entity_id AND a.status='DRAFT')
                        GROUP BY l.sku, l.batch_id ORDER BY l.sku""", (ctx.entity_id,))
    if not lines:
        d = q1(conn, """SELECT id FROM fin_stock_adjustments WHERE legal_entity_id=%s AND reason_code='EXPIRY' AND status='DRAFT'
                        ORDER BY created_at DESC LIMIT 1""", (ctx.entity_id,))
        if d:
            return get_adjustment(conn, ctx.entity_id, d["id"])
        raise invalid("No expired pharmacy stock is left in the books")
    return create_adjustment(conn, ctx, {"adjustment_date": dt.date.today(), "reason_code": "EXPIRY",
                                         "notes": "Expired stock written off", "lines": lines})


def get_adjustment(conn, entity_id: str, adj_id: str) -> Dict[str, Any]:
    a = q1(conn, "SELECT * FROM fin_stock_adjustments WHERE id=%s AND legal_entity_id=%s", (adj_id, entity_id))
    if not a:
        raise not_found("Stock adjustment", adj_id)
    a["lines"] = q(conn, """SELECT l.*, b.batch_number, p.name AS product_name FROM fin_stock_adjustment_lines l
                            LEFT JOIN fin_batches b ON b.id=l.batch_id
                            LEFT JOIN fin_products p ON p.legal_entity_id=%s AND p.sku=l.sku
                            WHERE l.adjustment_id=%s ORDER BY l.line_no""", (entity_id, adj_id))
    return a


def post_adjustment(conn, ctx, adj_id: str, *, approved_by_count: bool = False) -> Dict[str, Any]:
    ctx.require("inventory.adjustment.approve")
    a = q1(conn, "SELECT * FROM fin_stock_adjustments WHERE id=%s AND legal_entity_id=%s FOR UPDATE",
           (adj_id, ctx.entity_id))
    if not a:
        raise not_found("Stock adjustment", adj_id)
    if a["status"] == "POSTED":
        return get_adjustment(conn, ctx.entity_id, adj_id)
    if a["status"] != "DRAFT":
        raise FinError("INVALID_STATE_TRANSITION", f"A {a['status'].lower()} adjustment cannot be posted")
    if a["created_by"] == ctx.actor_id and not approved_by_count and not _self_ok(conn, ctx):
        raise FinError("PERMISSION_DENIED", "Another person must approve a stock adjustment you raised")
    adj_acct = rules.account(conn, ctx.entity_id, "INVENTORY_ADJUSTMENT")
    txn_type = {"DAMAGE": "DAMAGE", "EXPIRY": "EXPIRY", "COUNT_CORRECTION": "STOCK_COUNT"}.get(a["reason_code"], "ADJUSTMENT")
    jl, txns, total = [], [], ZERO
    # Raised by the pharmacy, whose live stock already moved: the books follow, no mirror back.
    mirror = a.get("source_type") is None
    for l in q(conn, "SELECT * FROM fin_stock_adjustment_lines WHERE adjustment_id=%s ORDER BY line_no", (adj_id,)):
        acc = rules.product_accounts(conn, ctx.entity_id, l["sku"])
        qn = Decimal(str(l["quantity"]))
        if qn < 0:
            t = issue(conn, ctx, sku=l["sku"], quantity=-qn, txn_type=txn_type, txn_date=a["adjustment_date"],
                      batch_id=str(l["batch_id"]) if l["batch_id"] else None, source_type="STOCK_ADJUSTMENT",
                      source_id=adj_id, reference=a["adjustment_number"], reason=l["reason"] or a["reason_code"],
                      mirror=mirror)
            value = -t["cost"]
        else:
            uc = Decimal(str(l["unit_cost"])) if l["unit_cost"] is not None else last_unit_cost(conn, ctx.entity_id, l["sku"])
            t = receive(conn, ctx, sku=l["sku"], quantity=qn, unit_cost=uc, txn_type=txn_type,
                        txn_date=a["adjustment_date"], batch_id=str(l["batch_id"]) if l["batch_id"] else None,
                        source_type="STOCK_ADJUSTMENT", source_id=adj_id, reference=a["adjustment_number"],
                        reason=l["reason"] or a["reason_code"], mirror=mirror)
            value = money(t["total_cost"])
        txns.append(str(t["id"]))
        ex(conn, "UPDATE fin_stock_adjustment_lines SET value=%s, unit_cost=%s, inventory_txn_id=%s WHERE id=%s",
           (value, t["unit_cost"], t["id"], l["id"]))
        total += value
        if value < 0:
            jl += [{"account_id": adj_acct["id"], "debit": -value, "product_sku": l["sku"],
                    "description": f"{a['reason_code'].title()} {l['sku']}"},
                   {"account_id": acc["inventory_account_id"], "credit": -value, "product_sku": l["sku"]}]
        elif value > 0:
            jl += [{"account_id": acc["inventory_account_id"], "debit": value, "product_sku": l["sku"]},
                   {"account_id": adj_acct["id"], "credit": value, "product_sku": l["sku"],
                    "description": f"{a['reason_code'].title()} {l['sku']}"}]
    journal = None
    if jl:
        journal = posting.post_system(conn, ctx, event_type="INVENTORY_ADJUSTED", journal_date=a["adjustment_date"],
                                      lines=jl, description=f"Stock adjustment {a['adjustment_number']} ({a['reason_code'].lower()})",
                                      source_type="STOCK_ADJUSTMENT", source_id=adj_id, source_ref=a["adjustment_number"])
        link_journal(conn, txns, journal["id"])
    ex(conn, """UPDATE fin_stock_adjustments SET status='POSTED', total_value=%s, journal_id=%s, posted_by=%s,
                posted_at=now() WHERE id=%s""", (total, journal["id"] if journal else None, ctx.actor_id, adj_id))
    audit.record(conn, ctx, "STOCK_ADJUSTMENT_POSTED", "stock_adjustment", adj_id, ref=a["adjustment_number"],
                 metadata={"value": str(total)})
    return get_adjustment(conn, ctx.entity_id, adj_id)


def _self_ok(conn, ctx) -> bool:
    s = q1(conn, "SELECT allow_self_approval FROM fin_settings WHERE legal_entity_id=%s", (ctx.entity_id,))
    return bool(s and s["allow_self_approval"])


# ---------------------------------------------------------------------------
# Stock counts -> count-correction adjustment
# ---------------------------------------------------------------------------

def create_count(conn, ctx, count_date: dt.date, skus: Optional[List[str]] = None, notes: Optional[str] = None) -> Dict[str, Any]:
    ctx.require("inventory.count.create")
    number = next_number(conn, ctx.entity_id, "STOCK_COUNT")
    c = q1(conn, """INSERT INTO fin_stock_counts (legal_entity_id, count_number, count_date, notes, created_by)
                    VALUES (%s,%s,%s,%s,%s) RETURNING *""", (ctx.entity_id, number, count_date, notes, ctx.actor_id))
    params: List[Any] = [ctx.entity_id]
    sf = ""
    if skus:
        sf = " AND sku = ANY(%s)"
        params.append(skus)
    # expired batches are not counted: they are written off
    for r in q(conn, f"""SELECT sku, batch_id, SUM(qty_remaining) q FROM fin_cost_layers l
                         WHERE legal_entity_id=%s {sf} AND {LIVE_LAYER} GROUP BY sku, batch_id HAVING SUM(qty_remaining) <> 0""", params):
        ex(conn, "INSERT INTO fin_stock_count_lines (count_id, sku, batch_id, system_qty) VALUES (%s,%s,%s,%s)",
           (c["id"], r["sku"], r["batch_id"], r["q"]))
    audit.record(conn, ctx, "STOCK_COUNT_CREATED", "stock_count", c["id"], ref=number)
    return get_count(conn, ctx.entity_id, c["id"])


def get_count(conn, entity_id: str, count_id: str) -> Dict[str, Any]:
    c = q1(conn, "SELECT * FROM fin_stock_counts WHERE id=%s AND legal_entity_id=%s", (count_id, entity_id))
    if not c:
        raise not_found("Stock count", count_id)
    c["lines"] = q(conn, """SELECT l.*, b.batch_number, p.name AS product_name,
                                   (l.counted_qty - l.system_qty) AS variance
                            FROM fin_stock_count_lines l LEFT JOIN fin_batches b ON b.id=l.batch_id
                            LEFT JOIN fin_products p ON p.legal_entity_id=%s AND p.sku=l.sku
                            WHERE l.count_id=%s ORDER BY l.sku, b.batch_number""", (entity_id, count_id))
    return c


def record_count(conn, ctx, count_id: str, lines: List[Dict[str, Any]]) -> Dict[str, Any]:
    ctx.require("inventory.count.create")
    c = get_count(conn, ctx.entity_id, count_id)
    if c["status"] != "DRAFT":
        raise FinError("INVALID_STATE_TRANSITION", "This count is already posted")
    for l in lines:
        ex(conn, "UPDATE fin_stock_count_lines SET counted_qty=%s, reason=%s WHERE id=%s AND count_id=%s",
           (qty(l["counted_qty"]) if l.get("counted_qty") not in (None, "") else None, l.get("reason"), l["id"], count_id))
    return get_count(conn, ctx.entity_id, count_id)


def post_count(conn, ctx, count_id: str) -> Dict[str, Any]:
    ctx.require("inventory.adjustment.approve")
    c = get_count(conn, ctx.entity_id, count_id)
    if c["status"] != "DRAFT":
        raise FinError("INVALID_STATE_TRANSITION", "This count is already posted")
    # The count sheet is the document being approved: whoever raised it cannot post it.
    if c["created_by"] == ctx.actor_id and not _self_ok(conn, ctx):
        raise FinError("PERMISSION_DENIED", "Another person must approve a stock count you raised")
    uncounted = [l for l in c["lines"] if l["counted_qty"] is None]
    if uncounted:
        raise invalid(f"{len(uncounted)} line(s) have no counted quantity yet")
    diffs = [l for l in c["lines"] if Decimal(str(l["counted_qty"])) != Decimal(str(l["system_qty"]))]
    adj = None
    if diffs:
        adj = create_adjustment(conn, ctx, {
            "adjustment_date": c["count_date"], "reason_code": "COUNT_CORRECTION",
            "notes": f"From stock count {c['count_number']}",
            "lines": [{"sku": l["sku"], "batch_id": str(l["batch_id"]) if l["batch_id"] else None,
                       "quantity": Decimal(str(l["counted_qty"])) - Decimal(str(l["system_qty"])),
                       "reason": l["reason"] or "Count variance"} for l in diffs]})
        adj = post_adjustment(conn, ctx, adj["id"], approved_by_count=True)
    ex(conn, "UPDATE fin_stock_counts SET status='POSTED', adjustment_id=%s, posted_by=%s, posted_at=now() WHERE id=%s",
       (adj["id"] if adj else None, ctx.actor_id, count_id))
    audit.record(conn, ctx, "STOCK_COUNT_POSTED", "stock_count", count_id, ref=c["count_number"],
                 metadata={"variances": len(diffs)})
    return get_count(conn, ctx.entity_id, count_id)


# ---------------------------------------------------------------------------
# Stock loans (meeting 2): out on loan is NOT a sale; returns may come back
# in a different batch, which then joins that batch's stock.
# ---------------------------------------------------------------------------

def create_loan(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("inventory.loan.create")
    sku = str(data["sku"]).strip()
    qn = qty(data["quantity"])
    customer_id = int(data["customer_id"])
    if not q1(conn, "SELECT 1 FROM fin_v_customers WHERE id=%s", (customer_id,)):
        raise not_found("Customer", customer_id)
    batch_id = data.get("batch_id") or ensure_batch(conn, ctx.entity_id, sku, data.get("batch_number"))
    number = next_number(conn, ctx.entity_id, "STOCK_LOAN")
    t = issue(conn, ctx, sku=sku, quantity=qn, txn_type="LOAN_OUT", txn_date=data["loan_date"], batch_id=batch_id,
              source_type="STOCK_LOAN", source_id=number, reference=number, customer_id=customer_id,
              reason=data.get("notes"))
    acc = rules.product_accounts(conn, ctx.entity_id, sku)
    loan_acct = rules.account(conn, ctx.entity_id, "STOCK_ON_LOAN")
    unit = t["cost"] / qn
    loan = q1(conn, """INSERT INTO fin_stock_loans (legal_entity_id, loan_number, customer_id, sku, batch_id, quantity,
                       unit_cost, loan_date, expected_return_date, notes, out_txn_id, created_by)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
               (ctx.entity_id, number, customer_id, sku, batch_id, qn, unit, data["loan_date"],
                data.get("expected_return_date"), data.get("notes"), t["id"], ctx.actor_id))
    if t["cost"] > 0:
        j = posting.post_system(conn, ctx, event_type="STOCK_LOANED", journal_date=data["loan_date"], lines=[
            {"account_id": loan_acct["id"], "debit": t["cost"], "customer_id": customer_id, "product_sku": sku,
             "description": f"{sku} x{qn:g} on loan"},
            {"account_id": acc["inventory_account_id"], "credit": t["cost"], "product_sku": sku}],
            description=f"Stock loan {number}", source_type="STOCK_LOAN", source_id=loan["id"], source_ref=number)
        link_journal(conn, [str(t["id"])], j["id"])
    audit.record(conn, ctx, "STOCK_LOAN_CREATED", "stock_loan", loan["id"], ref=number,
                 after={"sku": sku, "quantity": qn, "customer_id": customer_id})
    return get_loan(conn, ctx.entity_id, loan["id"])


def get_loan(conn, entity_id: str, loan_id: str) -> Dict[str, Any]:
    l = q1(conn, """SELECT l.*, c.name AS customer_name, b.batch_number, p.name AS product_name,
                           (l.quantity - l.quantity_returned) AS outstanding
                    FROM fin_stock_loans l LEFT JOIN fin_v_customers c ON c.id=l.customer_id
                    LEFT JOIN fin_batches b ON b.id=l.batch_id
                    LEFT JOIN fin_products p ON p.legal_entity_id=l.legal_entity_id AND p.sku=l.sku
                    WHERE (l.id::text=%s OR l.loan_number=%s) AND l.legal_entity_id=%s""", (loan_id, loan_id, entity_id))
    if not l:
        raise not_found("Stock loan", loan_id)
    l["returns"] = q(conn, """SELECT r.*, b.batch_number FROM fin_stock_loan_returns r
                              LEFT JOIN fin_batches b ON b.id=r.batch_id WHERE r.loan_id=%s ORDER BY r.return_date""",
                     (l["id"],))
    return l


def return_loan(conn, ctx, loan_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("inventory.loan.create")
    loan = q1(conn, "SELECT * FROM fin_stock_loans WHERE id=%s AND legal_entity_id=%s FOR UPDATE", (loan_id, ctx.entity_id))
    if not loan:
        raise not_found("Stock loan", loan_id)
    if loan["status"] not in ("OPEN", "PARTIALLY_RETURNED"):
        raise FinError("INVALID_STATE_TRANSITION", f"Loan {loan['loan_number']} is {loan['status'].lower()}")
    qn = qty(data["quantity"])
    outstanding = Decimal(str(loan["quantity"])) - Decimal(str(loan["quantity_returned"]))
    if qn <= 0 or qn > outstanding:
        raise invalid(f"Return quantity must be between 1 and the {outstanding:g} still out")
    # The returned units may be a different batch (meeting 2: "it will join batch M").
    batch_id = data.get("batch_id") or ensure_batch(conn, ctx.entity_id, loan["sku"], data.get("batch_number"),
                                                    expiry_date=data.get("expiry_date"))
    batch_id = batch_id or (str(loan["batch_id"]) if loan["batch_id"] else None)
    unit = Decimal(str(loan["unit_cost"]))
    t = receive(conn, ctx, sku=loan["sku"], quantity=qn, unit_cost=unit, txn_type="LOAN_RETURN",
                txn_date=data["return_date"], batch_id=batch_id, source_type="STOCK_LOAN", source_id=loan["loan_number"],
                reference=loan["loan_number"], customer_id=loan["customer_id"], reason=data.get("notes"))
    value = money(t["total_cost"])
    if value > 0:
        acc = rules.product_accounts(conn, ctx.entity_id, loan["sku"])
        loan_acct = rules.account(conn, ctx.entity_id, "STOCK_ON_LOAN")
        j = posting.post_system(conn, ctx, event_type="STOCK_LOAN_RETURNED", journal_date=data["return_date"], lines=[
            {"account_id": acc["inventory_account_id"], "debit": value, "product_sku": loan["sku"]},
            {"account_id": loan_acct["id"], "credit": value, "customer_id": loan["customer_id"], "product_sku": loan["sku"],
             "description": f"Loan {loan['loan_number']} returned"}],
            description=f"Return on stock loan {loan['loan_number']}", source_type="STOCK_LOAN_RETURN",
            source_id=t["id"], source_ref=loan["loan_number"])
        link_journal(conn, [str(t["id"])], j["id"])
    ex(conn, """INSERT INTO fin_stock_loan_returns (loan_id, return_date, quantity, batch_id, txn_id, notes, created_by)
                VALUES (%s,%s,%s,%s,%s,%s,%s)""", (loan_id, data["return_date"], qn, batch_id, t["id"], data.get("notes"), ctx.actor_id))
    returned = Decimal(str(loan["quantity_returned"])) + qn
    status = "RETURNED" if returned >= Decimal(str(loan["quantity"])) else "PARTIALLY_RETURNED"
    ex(conn, "UPDATE fin_stock_loans SET quantity_returned=%s, status=%s WHERE id=%s", (returned, status, loan_id))
    audit.record(conn, ctx, "STOCK_LOAN_RETURNED", "stock_loan", loan_id, ref=loan["loan_number"],
                 metadata={"quantity": str(qn), "batch": _batch_no(conn, batch_id)})
    return get_loan(conn, ctx.entity_id, loan_id)


def write_off_loan(conn, ctx, loan_id: str, reason: str, on: dt.date) -> Dict[str, Any]:
    ctx.require("inventory.adjustment.approve")
    loan = q1(conn, "SELECT * FROM fin_stock_loans WHERE id=%s AND legal_entity_id=%s FOR UPDATE", (loan_id, ctx.entity_id))
    if not loan:
        raise not_found("Stock loan", loan_id)
    if loan["status"] not in ("OPEN", "PARTIALLY_RETURNED"):
        raise FinError("INVALID_STATE_TRANSITION", f"Loan {loan['loan_number']} is {loan['status'].lower()}")
    outstanding = Decimal(str(loan["quantity"])) - Decimal(str(loan["quantity_returned"]))
    value = money(outstanding * Decimal(str(loan["unit_cost"])))
    if value > 0:
        posting.post_system(conn, ctx, event_type="STOCK_LOAN_WRITTEN_OFF", journal_date=on, lines=[
            {"account_id": rules.account(conn, ctx.entity_id, "INVENTORY_ADJUSTMENT")["id"], "debit": value,
             "product_sku": loan["sku"], "description": f"Loan {loan['loan_number']} not returned"},
            {"account_id": rules.account(conn, ctx.entity_id, "STOCK_ON_LOAN")["id"], "credit": value,
             "customer_id": loan["customer_id"], "product_sku": loan["sku"]}],
            description=f"Write-off of stock loan {loan['loan_number']}: {reason}",
            source_type="STOCK_LOAN_WRITEOFF", source_id=loan_id, source_ref=loan["loan_number"])
    ex(conn, "UPDATE fin_stock_loans SET status='WRITTEN_OFF', notes=COALESCE(notes,'') || %s WHERE id=%s",
       (f"\nWritten off: {reason}", loan_id))
    audit.record(conn, ctx, "STOCK_LOAN_WRITTEN_OFF", "stock_loan", loan_id, ref=loan["loan_number"], reason=reason)
    return get_loan(conn, ctx.entity_id, loan_id)


# ---------------------------------------------------------------------------
# Batch traceability & recalls (meeting 2: "who bought this batch, how many")
# ---------------------------------------------------------------------------

def trace_batch(conn, entity_id: str, batch_id: str) -> Dict[str, Any]:
    b = q1(conn, """SELECT b.*, p.name AS product_name FROM fin_batches b
                    LEFT JOIN fin_products p ON p.legal_entity_id=b.legal_entity_id AND p.sku=b.sku
                    WHERE b.id=%s AND b.legal_entity_id=%s""", (batch_id, entity_id))
    if not b:
        raise not_found("Batch", batch_id)
    movements = q(conn, """SELECT t.*, c.name AS customer_name, s.name AS supplier_name
                           FROM fin_inventory_transactions t
                           LEFT JOIN fin_v_customers c ON c.id=t.customer_id
                           LEFT JOIN suppliers s ON s.id=t.supplier_id
                           WHERE t.batch_id=%s ORDER BY t.txn_date, t.created_at""", (batch_id,))
    # Also catch sales that consumed this batch's layers without naming it.
    customers = q(conn, """
        SELECT t.customer_id, c.name AS customer_name, c.contact_details,
               SUM(CASE WHEN t.txn_type='SALE' THEN lc.quantity ELSE 0 END) AS quantity_sold,
               SUM(CASE WHEN t.txn_type='LOAN_OUT' THEN lc.quantity ELSE 0 END) AS quantity_on_loan,
               array_agg(DISTINCT t.reference) AS documents
        FROM fin_cost_layers l
        JOIN fin_layer_consumptions lc ON lc.layer_id = l.id
        JOIN fin_inventory_transactions t ON t.id = lc.inventory_txn_id
        LEFT JOIN fin_v_customers c ON c.id = t.customer_id
        WHERE l.batch_id=%s AND t.customer_id IS NOT NULL AND t.txn_type IN ('SALE','LOAN_OUT')
        GROUP BY t.customer_id, c.name, c.contact_details ORDER BY quantity_sold DESC""", (batch_id,))
    bal = on_hand(conn, entity_id, b["sku"], batch_id)
    return {"batch": b, "on_hand": bal, "movements": movements, "customers": customers}


def open_recall(conn, ctx, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("inventory.recall.create")
    batch = q1(conn, "SELECT * FROM fin_batches WHERE id=%s AND legal_entity_id=%s", (data["batch_id"], ctx.entity_id))
    if not batch:
        raise not_found("Batch", data["batch_id"])
    if not (data.get("reason") or "").strip():
        raise invalid("A recall needs a reason")
    number = next_number(conn, ctx.entity_id, "RECALL")
    r = q1(conn, """INSERT INTO fin_recalls (legal_entity_id, recall_number, sku, batch_id, reason, notes, opened_by)
                    VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
           (ctx.entity_id, number, batch["sku"], batch["id"], data["reason"], data.get("notes"), ctx.actor_id))
    for c in trace_batch(conn, ctx.entity_id, str(batch["id"]))["customers"]:
        ex(conn, """INSERT INTO fin_recall_items (recall_id, customer_id, invoice_number, quantity_sold, updated_by)
                    VALUES (%s,%s,%s,%s,%s)""",
           (r["id"], c["customer_id"], ", ".join(d for d in (c["documents"] or []) if d),
            Decimal(str(c["quantity_sold"])) + Decimal(str(c["quantity_on_loan"])), ctx.actor_id))
    # Stock still on hand is frozen: it cannot be sold while recalled.
    ex(conn, "UPDATE fin_batches SET status='RECALLED' WHERE id=%s", (batch["id"],))
    audit.record(conn, ctx, "RECALL_OPENED", "recall", r["id"], ref=number, reason=data["reason"],
                 metadata={"sku": batch["sku"], "batch": batch["batch_number"]})
    return get_recall(conn, ctx.entity_id, r["id"])


def get_recall(conn, entity_id: str, recall_id: str) -> Dict[str, Any]:
    r = q1(conn, """SELECT r.*, b.batch_number, b.expiry_date, p.name AS product_name FROM fin_recalls r
                    JOIN fin_batches b ON b.id=r.batch_id
                    LEFT JOIN fin_products p ON p.legal_entity_id=r.legal_entity_id AND p.sku=r.sku
                    WHERE r.id=%s AND r.legal_entity_id=%s""", (recall_id, entity_id))
    if not r:
        raise not_found("Recall", recall_id)
    r["items"] = q(conn, """SELECT i.*, c.name AS customer_name, c.contact_details FROM fin_recall_items i
                            LEFT JOIN fin_v_customers c ON c.id=i.customer_id WHERE i.recall_id=%s
                            ORDER BY i.quantity_sold DESC""", (recall_id,))
    r["on_hand"] = on_hand(conn, entity_id, r["sku"], str(r["batch_id"]))
    return r


def update_recall_item(conn, ctx, recall_id: str, item_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    ctx.require("inventory.recall.create")
    r = get_recall(conn, ctx.entity_id, recall_id)
    if r["status"] != "OPEN":
        raise FinError("INVALID_STATE_TRANSITION", "This recall is closed")
    fields = {k: data[k] for k in ("contact_status", "quantity_returned", "notes") if k in data}
    if not fields:
        return r
    sets = ", ".join(f"{k}=%s" for k in fields)
    ex(conn, f"UPDATE fin_recall_items SET {sets}, updated_by=%s, updated_at=now() WHERE id=%s AND recall_id=%s",
       list(fields.values()) + [ctx.actor_id, item_id, recall_id])
    audit.record(conn, ctx, "RECALL_ITEM_UPDATED", "recall", recall_id, ref=r["recall_number"], after=fields)
    return get_recall(conn, ctx.entity_id, recall_id)


def close_recall(conn, ctx, recall_id: str, notes: Optional[str] = None) -> Dict[str, Any]:
    ctx.require("inventory.recall.create")
    r = get_recall(conn, ctx.entity_id, recall_id)
    if r["status"] != "OPEN":
        raise FinError("INVALID_STATE_TRANSITION", "This recall is already closed")
    ex(conn, "UPDATE fin_recalls SET status='CLOSED', closed_by=%s, closed_at=now(), notes=COALESCE(%s, notes) WHERE id=%s",
       (ctx.actor_id, notes, recall_id))
    audit.record(conn, ctx, "RECALL_CLOSED", "recall", recall_id, ref=r["recall_number"], reason=notes)
    return get_recall(conn, ctx.entity_id, recall_id)


def set_batch_status(conn, ctx, batch_id: str, status: str, reason: str) -> Dict[str, Any]:
    ctx.require("inventory.batch.edit")
    status = status.upper()
    if status not in ("AVAILABLE", "QUARANTINED", "RECALLED", "EXPIRED", "DAMAGED", "CLOSED"):
        raise invalid("Unknown batch status")
    b = q1(conn, "SELECT * FROM fin_batches WHERE id=%s AND legal_entity_id=%s", (batch_id, ctx.entity_id))
    if not b:
        raise not_found("Batch", batch_id)
    ex(conn, "UPDATE fin_batches SET status=%s WHERE id=%s", (status, batch_id))
    audit.record(conn, ctx, "BATCH_STATUS_CHANGED", "batch", batch_id, ref=f"{b['sku']} {b['batch_number']}",
                 before={"status": b["status"]}, after={"status": status}, reason=reason)
    return {**b, "status": status}


def require_sellable(conn, entity_id: str, batch_id: Optional[str]) -> None:
    if not batch_id:
        return
    b = q1(conn, "SELECT batch_number, status, expiry_date FROM fin_batches WHERE id=%s AND legal_entity_id=%s", (batch_id, entity_id))
    if not b:
        raise FinError("INVALID_BATCH", "Batch not found")
    if b["status"] != "AVAILABLE":
        raise FinError("INVALID_BATCH", f"Batch {b['batch_number']} is {b['status'].lower()} and cannot be sold",
                       {"batch": b["batch_number"], "status": b["status"]})
    if b["expiry_date"] and b["expiry_date"] < dt.date.today():
        raise FinError("INVALID_BATCH", f"Batch {b['batch_number']} expired on {b['expiry_date']:%d %b %Y} and cannot be sold",
                       {"batch": b["batch_number"], "expiry_date": str(b["expiry_date"])})
