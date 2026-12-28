"""Pharmacy Inventory Service — batch/lot stock, risk tiers, demand velocity.

Domain logic for the Pharmacy Inventory workspace: FEFO batch deduction,
demand-velocity computation from real prescribing history, risk-tier
classification (CRITICAL/WARNING/MONITOR/ADEQUATE), and workspace KPI
aggregation. Split out of pharmacy_dispensing.py because Inventory is now
its own workspace, not a Dispensing tab.

Risk-tier math is deliberately rule-based (coverage days vs. lead time +
safety buffer), matching this codebase's existing heuristic-agent style
rather than introducing an ML dependency.
"""
from __future__ import annotations

import datetime as _dt

import datetime as dt
import logging
from decimal import Decimal
from typing import Any, Dict, List, Optional

import psycopg2.extras

from src.db import db
from src.cache import ttl_cache, invalidate_cache_tags
from src.constants import (
    TABLE_DRUG_FORMULARY, TABLE_INVENTORY_BATCHES, TABLE_DISPENSING,
    TABLE_PRESCRIPTIONS, TABLE_REPLENISHMENT_REQUESTS,
    PHARMACY_DEFAULT_LEAD_TIME_DAYS, PHARMACY_DEFAULT_SAFETY_STOCK_DAYS,
    PHARMACY_REVIEW_CYCLE_DAYS, PHARMACY_DEMAND_WINDOW_DAYS, PHARMACY_EXPIRING_SOON_DAYS,
)

_CACHE_TAGS = ("pharmacy", "inventory")

logger = logging.getLogger(__name__)

_TIER_ORDER = {"CRITICAL": 0, "WARNING": 1, "MONITOR": 2, "ADEQUATE": 3}


# ─────────────────────────────────────────────────────────────────────────────
# Query helpers
# ─────────────────────────────────────────────────────────────────────────────

def _q(sql: str, params: tuple = ()) -> List[Dict[str, Any]]:
    conn = db.pool.getconn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()] if cur.description is not None else []
        conn.commit()
        return rows
    except Exception:
        # A failed query aborts the connection's transaction — roll back so
        # the pooled connection isn't handed back to another caller broken.
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        db.pool.putconn(conn)


def _q1(sql: str, params: tuple = ()) -> Optional[Dict[str, Any]]:
    rows = _q(sql, params)
    return rows[0] if rows else None


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


# ─────────────────────────────────────────────────────────────────────────────
# Catalog
# ─────────────────────────────────────────────────────────────────────────────

def resolve_formulary_id(drug_name: Optional[str], formulary_id: Optional[int] = None) -> Optional[int]:
    if formulary_id:
        return formulary_id
    if not drug_name or not drug_name.strip():
        return None
    row = _q1(
        f"""SELECT id FROM public.{TABLE_DRUG_FORMULARY}
            WHERE lower(generic_name) = lower(%s) OR lower(brand_name) = lower(%s) OR lower(code) = lower(%s)
            LIMIT 1""",
        (drug_name.strip(), drug_name.strip(), drug_name.strip()),
    )
    return row["id"] if row else None


def _generate_drug_code(generic_name: str) -> str:
    """royan_drug_formulary.code is NOT NULL — synthesize a readable code
    from the drug name when the caller doesn't supply one, rather than
    forcing every ad hoc "add drug" call to invent a product code."""
    base = "".join(ch for ch in generic_name.upper() if ch.isalnum())[:12] or "DRUG"
    candidate = base
    suffix = 1
    while _q1(f"SELECT id FROM public.{TABLE_DRUG_FORMULARY} WHERE code = %s", (candidate,)):
        suffix += 1
        candidate = f"{base}{suffix}"
    return candidate


_FORM_WORDS = r"\b(TABLETS?|TABS?|CAPSULES?|CAPS?|CAPLETS?)\b"


def _drug_key(text: str) -> str:
    import re
    return re.sub(r"[^A-Z0-9.]", "", re.sub(_FORM_WORDS, "", (text or "").upper()))


def similar_drugs(generic_name: str, strength: Optional[str] = None, limit: int = 3) -> List[Dict[str, Any]]:
    """Drugs already on the list that look like the one being added (pharmacy, 24 Dec 2026: "Glimepiride 2mg" typed in
    Add Drug made a second drug beside GLIMEPIRIDE 2MG TAB, so the new batch and its expiry went to the copy and the
    one on sale kept its old date). Spacing, case, TAB/CAP and a small slip in spelling are ignored; a different
    strength is a different drug."""
    import difflib
    import re
    want = _drug_key(f"{generic_name} {strength or ''}")
    if len(want) < 4:
        return []
    nums = lambda s: re.findall(r"\d+(?:\.\d+)?", s)
    rows = _q(f"""SELECT f.id, f.generic_name, f.strength, f.is_active,
                           (SELECT COALESCE(SUM(b.quantity_on_hand), 0) FROM public.{TABLE_INVENTORY_BATCHES} b WHERE b.formulary_id = f.id) AS on_hand
                      FROM public.{TABLE_DRUG_FORMULARY} f""")
    found = []
    for r in rows:
        have = _drug_key(f"{r['generic_name']} {r.get('strength') or ''}")
        if not have:
            continue
        a, b = nums(want), nums(have)
        if a and b and a != b:
            continue
        ratio = 1.0 if have == want else difflib.SequenceMatcher(None, want, have).ratio()
        if ratio >= 0.86 or (not a and b and have.startswith(want)):
            found.append((ratio, r))
    found.sort(key=lambda x: (-x[0], not x[1]["is_active"]))
    return [r for _, r in found[:limit]]


DRUG_FORMS = ("tablet", "capsule", "syrup", "injection", "cream", "ointment", "drops", "inhaler", "patch", "suppository", "other")
_FORM_WORDS = {   # what pharmacists type -> the form the list keeps (client, 28 Dec 2026: free text failed the check, 500)
    "tab": "tablet", "tabs": "tablet", "tablets": "tablet", "caplet": "tablet", "caplets": "tablet", "cap": "capsule", "caps": "capsule",
    "capsules": "capsule", "susp": "syrup", "suspension": "syrup", "solution": "syrup", "elixir": "syrup", "linctus": "syrup", "mixture": "syrup",
    "oral solution": "syrup", "syrups": "syrup", "inj": "injection", "injections": "injection", "infusion": "injection", "vial": "injection",
    "ampoule": "injection", "amp": "injection", "iv": "injection", "im": "injection", "gel": "cream", "lotion": "cream", "creams": "cream",
    "oint": "ointment", "eye drops": "drops", "ear drops": "drops", "nasal drops": "drops", "drop": "drops", "inhalers": "inhaler",
    "puffer": "inhaler", "nebule": "inhaler", "patches": "patch", "pessary": "suppository", "supp": "suppository", "suppositories": "suppository",
}


def drug_form(value: Any) -> Optional[str]:
    """The form as the drug list keeps it: one of DRUG_FORMS. What is typed is matched leniently; anything else is 'other'."""
    v = " ".join(str(value or "").strip().lower().replace(".", " ").split())
    if not v:
        return None
    if v in DRUG_FORMS:
        return v
    if v in _FORM_WORDS:
        return _FORM_WORDS[v]
    for word in v.split():
        hit = word if word in DRUG_FORMS else _FORM_WORDS.get(word)
        if hit:
            return hit
    return "other"


def upsert_formulary_drug(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Create a formulary row, or return the existing one if a matching code
    or generic_name is already catalogued (add-drug is idempotent)."""
    code = (payload.get("code") or "").strip() or None
    generic_name = (payload.get("generic_name") or "").strip() or None
    if "form" in payload:
        payload = {**payload, "form": drug_form(payload.get("form"))}

    existing = None
    if code:
        resp = db.table(TABLE_DRUG_FORMULARY).select("*").ilike("code", code).limit(1).execute()
        existing = resp.data[0] if resp.data else None
    if not existing and generic_name:
        resp = db.table(TABLE_DRUG_FORMULARY).select("*").ilike("generic_name", generic_name).limit(1).execute()
        existing = resp.data[0] if resp.data else None
    if existing:
        return {**existing, "_existing": True}

    data = {k: v for k, v in payload.items() if v is not None and v != ""}
    if not data.get("code"):
        data["code"] = _generate_drug_code(generic_name or "DRUG")
    result = db.table(TABLE_DRUG_FORMULARY).insert(data).execute()
    invalidate_cache_tags(*_CACHE_TAGS)
    return result.data[0] if result.data else data


# ─────────────────────────────────────────────────────────────────────────────
# Batches (FEFO)
# ─────────────────────────────────────────────────────────────────────────────

def list_consumables() -> Dict[str, Any]:
    """Every consumable the pharmacy keeps, whether or not any is on the shelf (the stock cards only show what is in
    stock, so gloves that had run out could not be found at all), with its batches. Removed items come last, marked."""
    rows = _q(f"""
        SELECT f.id, f.code, f.generic_name AS name, f.brand_name, f.strength, f.unit, f.is_active, f.charge_to_patient, f.reorder_level,
               COALESCE(s.on_hand, 0) AS on_hand, COALESCE(s.expired, 0) AS expired, s.nearest_expiry, COALESCE(s.value, 0) AS value,
               COALESCE(s.batches, '[]'::json) AS batches, c.unit_cost AS cost, r.price,
               (SELECT MAX(d.dispensed_at) FROM public.{TABLE_DISPENSING} d WHERE d.formulary_id = f.id) AS last_given
          FROM public.{TABLE_DRUG_FORMULARY} f
          LEFT JOIN LATERAL (
               SELECT SUM(b.quantity_on_hand) FILTER (WHERE b.ok) AS on_hand, SUM(b.quantity_on_hand) FILTER (WHERE b.gone) AS expired,
                      MIN(b.expiry_date) FILTER (WHERE b.ok) AS nearest_expiry, SUM(b.quantity_on_hand * COALESCE(b.unit_cost, 0)) AS value,
                      json_agg(json_build_object('id', b.id, 'batch_number', b.batch_number, 'quantity', b.quantity_on_hand, 'unit_cost', b.unit_cost,
                                                 'expiry_date', b.expiry_date, 'expired', b.gone) ORDER BY b.ok DESC, b.received_at DESC NULLS LAST) AS batches
                 FROM (SELECT x.*, (x.expiry_date < CURRENT_DATE) IS TRUE AS gone,
                              COALESCE(x.status, 'AVAILABLE') = 'AVAILABLE' AND (x.expiry_date IS NULL OR x.expiry_date >= CURRENT_DATE) AS ok
                         FROM public.{TABLE_INVENTORY_BATCHES} x WHERE x.formulary_id = f.id AND x.quantity_on_hand > 0) b) s ON true
          LEFT JOIN LATERAL (SELECT unit_cost FROM public.{TABLE_INVENTORY_BATCHES} x WHERE x.formulary_id = f.id AND x.unit_cost > 0
                             ORDER BY x.received_at DESC NULLS LAST, x.id DESC LIMIT 1) c ON true
          LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(mrp, 0), NULLIF(sale_price, 0)) AS price FROM royan_pharmacy_item_rates
                             WHERE formulary_id = f.id AND is_active ORDER BY created_at DESC, id DESC LIMIT 1) r ON true
         WHERE f.category = 'consumable'
         ORDER BY f.is_active DESC, lower(f.generic_name)""")
    live = [r for r in rows if r["is_active"]]
    return {"items": rows, "count": len(live), "in_stock": sum(1 for r in live if float(r["on_hand"]) > 0),
            "out_of_stock": sum(1 for r in live if float(r["on_hand"]) <= 0), "value": round(sum(float(r["value"]) for r in live), 2)}


def list_live_batches(formulary_id: int) -> List[Dict[str, Any]]:
    """Batches that can actually be dispensed today.

    FEFO order: earliest-expiring first (NULL expiry sorts last), then
    earliest-received for ties.

    Expired batches are excluded, not merely sorted last. "Live" has to mean
    dispensable or the word is misleading: an expired batch must never appear
    in a picker where a pharmacist could hand it to a patient. They remain in
    the table for reference and are reachable through list_expired_batches.
    Batches under a recall (status RECALLED or QUARANTINED) are frozen the same way.
    """
    return _q(
        f"""SELECT * FROM public.{TABLE_INVENTORY_BATCHES}
            WHERE formulary_id = %s
              AND quantity_on_hand > 0
              AND COALESCE(status, 'AVAILABLE') = 'AVAILABLE'  -- a recalled or quarantined batch is frozen
              AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
            ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC""",
        (formulary_id,),
    )


def list_all_batches(formulary_id: int) -> List[Dict[str, Any]]:
    return _q(
        f"""SELECT * FROM public.{TABLE_INVENTORY_BATCHES}
            WHERE formulary_id = %s
            ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC""",
        (formulary_id,),
    )


def upsert_batch(
    formulary_id: int,
    batch_number: str,
    quantity_received: float,
    unit_cost: Optional[float] = None,
    supplier: Optional[str] = None,
    location: Optional[str] = None,
    expiry_date: Optional[str] = None,
    manufacture_date: Optional[str] = None,
    notes: Optional[str] = None,
    created_by: Optional[str] = None,
    is_free: bool = False,
) -> Dict[str, Any]:
    """Receive stock. Re-receiving the same batch number tops up the
    existing row (real pharmacy practice) instead of creating a duplicate.

    Pharmacy meeting (Dec 2026): "let me just have the same batch, even if the price varies a little". A top-up at a
    different unit cost leaves the batch at the weighted average of the two (what is on the shelf is then valued as
    Roy Books values it: the old units at the old cost plus the new at the new). Free stock (is_free: no supplier
    invoice, nil cost) is kept apart from paid stock of the same number, as "<number> FREE", so it alone can be
    archived later."""
    if is_free:
        unit_cost = 0
        paid = (db.table(TABLE_INVENTORY_BATCHES).select("id,is_free")
                .eq("formulary_id", formulary_id).ilike("batch_number", batch_number).limit(1).execute()).data
        if paid and not paid[0].get("is_free"):
            batch_number = f"{batch_number} FREE"
    existing_resp = (
        db.table(TABLE_INVENTORY_BATCHES).select("*")
        .eq("formulary_id", formulary_id).ilike("batch_number", batch_number).limit(1).execute()
    )
    if existing_resp.data and bool(existing_resp.data[0].get("is_free")) != bool(is_free):
        raise ValueError(f"Batch {batch_number} is {'free' if existing_resp.data[0].get('is_free') else 'paid-for'} stock: "
                         f"receive {'paid' if is_free is False else 'free'} stock under its own batch number")
    if existing_resp.data:
        row = existing_resp.data[0]
        updates: Dict[str, Any] = {
            "quantity_on_hand": float(row.get("quantity_on_hand") or 0) + float(quantity_received),
            "quantity_received": float(row.get("quantity_received") or 0) + float(quantity_received),
            "updated_at": _now_iso(),
        }
        if unit_cost is not None:
            old_q, old_c = float(row.get("quantity_on_hand") or 0), float(row.get("unit_cost") or 0)
            new_q = float(quantity_received)
            if old_q > 0 and old_c > 0 and float(unit_cost) > 0 and abs(old_c - float(unit_cost)) > 1e-9:
                updates["unit_cost"] = round((old_q * old_c + new_q * float(unit_cost)) / (old_q + new_q), 4)
            else:
                updates["unit_cost"] = unit_cost
        if supplier:
            updates["supplier"] = supplier
        if location:
            updates["location"] = location
        if expiry_date:
            updates["expiry_date"] = expiry_date
        if manufacture_date:
            updates["manufacture_date"] = manufacture_date
        if notes:
            updates["notes"] = notes
        db.table(TABLE_INVENTORY_BATCHES).update(updates).eq("id", row["id"]).execute()
        invalidate_cache_tags(*_CACHE_TAGS)
        _close_stock_order(formulary_id, quantity_received, batch_number)
        return {**row, **updates}

    data = {
        "formulary_id": formulary_id,
        "batch_number": batch_number,
        "quantity_on_hand": quantity_received,
        "quantity_received": quantity_received,
        "unit_cost": unit_cost or 0,
        "supplier": supplier,
        "location": location,
        "expiry_date": expiry_date,
        "manufacture_date": manufacture_date,
        "notes": notes,
        "created_by": created_by,
        "is_free": bool(is_free),
    }
    result = db.table(TABLE_INVENTORY_BATCHES).insert(data).execute()
    invalidate_cache_tags(*_CACHE_TAGS)
    _close_stock_order(formulary_id, quantity_received, batch_number)
    return result.data[0] if result.data else data


def _close_stock_order(formulary_id: int, quantity: float, batch_number: str) -> None:
    """Stock arrived on the shelf: its open stock order is received (services/stock_orders.receive_for)."""
    try:
        from src.fin.db import tx
        from src.services.stock_orders import receive_for
        with tx() as conn:
            receive_for(conn, formulary_id, float(quantity or 0), "pharmacy_receipt", batch_number)
    except Exception as exc:
        logger.warning("stock order not closed for formulary %s after receipt: %s", formulary_id, exc)


def adjust_batch(batch_id: int, adjustment: float, reason: str = "manual_adjustment") -> Dict[str, Any]:
    batch = _q1(f"SELECT * FROM public.{TABLE_INVENTORY_BATCHES} WHERE id = %s", (batch_id,))
    if not batch:
        raise ValueError(f"Batch {batch_id} not found")
    current = float(batch.get("quantity_on_hand") or 0)
    new_qty = max(0.0, current + adjustment)
    db.table(TABLE_INVENTORY_BATCHES).update({"quantity_on_hand": new_qty, "updated_at": _now_iso()}).eq("id", batch_id).execute()
    invalidate_cache_tags(*_CACHE_TAGS)
    return {"batch_id": batch_id, "batch_number": batch.get("batch_number"), "previous_qty": current, "new_qty": new_qty, "reason": reason}


def in_stock_ids(formulary_ids: List[int]) -> set:
    """Which of these drugs have any on the shelf that is in date."""
    return {r["formulary_id"] for r in _q(
        f"""SELECT DISTINCT formulary_id FROM public.{TABLE_INVENTORY_BATCHES} WHERE formulary_id = ANY(%s) AND quantity_on_hand > 0
              AND COALESCE(status, 'AVAILABLE') = 'AVAILABLE' AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)""",
        (list(formulary_ids) or [0],))}


def not_offered(drug_name: Optional[str], formulary_id: Optional[int] = None) -> Optional[str]:
    """Only what we have is offered (client, 26 Dec 2026: a syrup out of stock for months was prescribed and paid for). Why this
    drug or consumable cannot be prescribed now, or None. A name that is not on our list at all is not ours to refuse."""
    fid = resolve_formulary_id(drug_name, formulary_id)
    if not fid or fid in in_stock_ids([int(fid)]):
        return None
    return (f"{drug_name or 'This item'} is out of stock in the pharmacy, so it cannot be prescribed or paid for here. "
            "Choose one in stock, or ask the pharmacy when it will be back.")


def stock_problem(formulary_id: int, quantity: float, name: str = "This drug", batch_id: Optional[int] = None) -> Optional[str]:
    """Why this much of a drug cannot be given out: only what is on the shelf and in date is sold or used (client, 18 Dec
    2026). None when there is enough. The way out is always to put the stock record right, so it says so."""
    live = list_live_batches(formulary_id)
    if batch_id:
        live = [b for b in live if str(b["id"]) == str(batch_id)]
        if not live:
            return f"That batch of {name} is finished, expired or on hold. Choose another batch."
    have = sum(float(b.get("quantity_on_hand") or 0) for b in live)
    if have + 0.0005 >= float(quantity or 0):
        return None
    if have <= 0:
        return (f"{name} is not in stock: there is none on the shelf that is in date. If you have it, receive it in Inventory "
                "or correct its count and expiry date there, then try again.")
    return (f"Only {have:g} of {name} {'in this batch' if batch_id else 'in stock and in date'}. Give {have:g}, or correct the count in Inventory first.")


def apply_fefo_deduction(formulary_id: int, quantity: float, batch_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Best-effort FEFO deduction — never blocks the clinical dispense action
    on inventory bookkeeping. Deducts what's recorded as available and stops
    (mirrors the old flat model's floor-at-zero: this table is a tracking
    aid, not a hard gate on dispensing a prescribed drug). Returns the
    batches actually touched; caller can compare the sum of quantity_taken
    against the requested quantity to detect a shortfall."""
    if batch_id:
        one = _q1(f"SELECT * FROM public.{TABLE_INVENTORY_BATCHES} WHERE id = %s AND formulary_id = %s AND COALESCE(status, 'AVAILABLE') = 'AVAILABLE'", (batch_id, formulary_id))
        batches = [one] if one else []
    else:
        batches = list_live_batches(formulary_id)

    remaining = quantity
    taken: List[Dict[str, Any]] = []
    for b in batches:
        if remaining <= 0:
            break
        on_hand = float(b.get("quantity_on_hand") or 0)
        if on_hand <= 0:
            continue
        take = min(remaining, on_hand)
        db.table(TABLE_INVENTORY_BATCHES).update(
            {"quantity_on_hand": on_hand - take, "updated_at": _now_iso()}
        ).eq("id", b["id"]).execute()
        taken.append({
            "batch_id": b["id"], "batch_number": b.get("batch_number"),
            "expiry_date": b.get("expiry_date"), "quantity_taken": take,
        })
        remaining -= take
    if taken:
        invalidate_cache_tags(*_CACHE_TAGS)
    return taken


# ─────────────────────────────────────────────────────────────────────────────
# Demand velocity + risk tiers
# ─────────────────────────────────────────────────────────────────────────────

def _demand_counts_by_name(window_days: int = PHARMACY_DEMAND_WINDOW_DAYS) -> Dict[str, tuple]:
    """One aggregate query covering every drug at once, keyed by
    lower(drug_name) -> (current_window_cnt, prior_window_cnt).

    Replaces calling compute_demand_velocity() per drug -- that was 2
    unindexed OR-chain queries against royan_prescriptions PER CARD, so the
    uncached 536-drug catalog (workspace summary, or any filtered card
    query, which must scan the full set to filter correctly -- see
    list_drug_cards) cost ~1,072 sequential-scan round trips, measured at
    ~18s. Real prescribing activity is currently near-zero (see docstring
    below), so nearly all of that cost was wasted work recomputing
    "no_recent_demand" over and over.
    """
    rows = _q(f"""
        SELECT lower(drug_name) AS name,
               COUNT(*) FILTER (WHERE prescribed_at >= now() - (%s || ' days')::interval) AS current_cnt,
               COUNT(*) FILTER (
                   WHERE prescribed_at >= now() - (%s || ' days')::interval
                     AND prescribed_at <  now() - (%s || ' days')::interval
               ) AS prior_cnt
        FROM public.{TABLE_PRESCRIPTIONS}
        WHERE external_source IS NULL
        GROUP BY lower(drug_name)
    """, (window_days, window_days * 2, window_days))
    return {r["name"]: (int(r["current_cnt"] or 0), int(r["prior_cnt"] or 0)) for r in rows}


def _velocity_from_window_counts(current_qty: int, prior_qty: int, window_days: int) -> Dict[str, Any]:
    if current_qty == 0 and prior_qty == 0:
        return {"avg_daily_demand": 0.0, "current_window_qty": 0, "prior_window_qty": 0,
                "direction": "stable", "confidence": "no_recent_demand"}

    avg_daily = current_qty / float(window_days)
    if prior_qty == 0:
        direction = "rising" if current_qty > 0 else "stable"
    else:
        delta = (current_qty - prior_qty) / float(prior_qty)
        direction = "rising" if delta > 0.15 else "falling" if delta < -0.15 else "stable"

    return {"avg_daily_demand": round(avg_daily, 3), "current_window_qty": current_qty,
            "prior_window_qty": prior_qty, "direction": direction, "confidence": "estimated"}


def compute_demand_velocity(
    drug_names: List[str],
    window_days: int = PHARMACY_DEMAND_WINDOW_DAYS,
    counts_by_name: Optional[Dict[str, tuple]] = None,
) -> Dict[str, Any]:
    """Demand signal from royan_prescriptions (excludes Hope-import
    placeholder rows, same convention as pharmacy_dispensing.py's own
    list_prescriptions). Real usage in this system is currently near-zero,
    so this must degrade to an explicit no-data state, never a fabricated
    number.

    Pass counts_by_name (from _demand_counts_by_name(), one query for the
    whole catalog) when computing this for many drugs in a loop -- avoids
    2 fresh queries per drug. Single-drug callers (e.g. get_drug_detail)
    can omit it and this queries directly as before.
    """
    names = [n.strip() for n in (drug_names or []) if n and n.strip()]
    if not names:
        return {"avg_daily_demand": 0.0, "current_window_qty": 0, "prior_window_qty": 0,
                "direction": "stable", "confidence": "no_recent_demand"}

    if counts_by_name is not None:
        current_qty = sum(counts_by_name.get(n.lower(), (0, 0))[0] for n in names)
        prior_qty = sum(counts_by_name.get(n.lower(), (0, 0))[1] for n in names)
        return _velocity_from_window_counts(current_qty, prior_qty, window_days)

    match_clause = " OR ".join(["lower(drug_name) = lower(%s)"] * len(names))
    name_params = tuple(names)

    current = _q1(
        f"""SELECT COUNT(*) AS cnt FROM public.{TABLE_PRESCRIPTIONS}
            WHERE external_source IS NULL AND ({match_clause})
              AND prescribed_at >= now() - (%s || ' days')::interval""",
        name_params + (window_days,),
    ) or {}
    prior = _q1(
        f"""SELECT COUNT(*) AS cnt FROM public.{TABLE_PRESCRIPTIONS}
            WHERE external_source IS NULL AND ({match_clause})
              AND prescribed_at >= now() - (%s || ' days')::interval
              AND prescribed_at <  now() - (%s || ' days')::interval""",
        name_params + (window_days * 2, window_days),
    ) or {}

    current_qty = int(current.get("cnt") or 0)
    prior_qty = int(prior.get("cnt") or 0)
    return _velocity_from_window_counts(current_qty, prior_qty, window_days)


def _expiry_tier_floor(nearest_expiry: Optional[Any]) -> Optional[str]:
    """Expired or expiring-within-window stock is a real risk even when the
    stock-coverage math looks fine -- ample quantity that expires in two
    weeks still needs attention now. Returns the tier this alone floors the
    drug at, or None if expiry isn't a concern (used as a floor, never a
    downgrade, by the caller)."""
    if not nearest_expiry:
        return None
    expiry_date = nearest_expiry if isinstance(nearest_expiry, dt.date) else dt.date.fromisoformat(str(nearest_expiry)[:10])
    days_to_expiry = (expiry_date - dt.date.today()).days
    if days_to_expiry <= PHARMACY_EXPIRING_SOON_DAYS:
        return "WARNING"
    return None


def compute_risk_tier(
    qty_on_hand: float,
    avg_daily_demand: float,
    lead_time_days: Optional[int],
    safety_stock_days: Optional[int],
    reorder_level: Optional[float],
    nearest_expiry: Optional[Any] = None,
) -> Dict[str, Any]:
    lead_time = lead_time_days or PHARMACY_DEFAULT_LEAD_TIME_DAYS
    safety = safety_stock_days or PHARMACY_DEFAULT_SAFETY_STOCK_DAYS
    review = PHARMACY_REVIEW_CYCLE_DAYS
    reorder_floor = float(reorder_level or 0)

    stock_coverage_days: Optional[float] = None
    predicted_stockout_date: Optional[str] = None

    if qty_on_hand <= 0:
        tier = "CRITICAL"
    elif avg_daily_demand <= 0:
        tier = "CRITICAL" if qty_on_hand <= reorder_floor else "MONITOR"
    else:
        stock_coverage_days = qty_on_hand / avg_daily_demand
        if stock_coverage_days < lead_time:
            tier = "CRITICAL"
        elif stock_coverage_days < lead_time + safety:
            tier = "WARNING"
        elif stock_coverage_days < lead_time + safety + review:
            tier = "MONITOR"
        else:
            tier = "ADEQUATE"
        predicted_stockout_date = (dt.date.today() + dt.timedelta(days=int(stock_coverage_days))).isoformat()

    expiry_floor = _expiry_tier_floor(nearest_expiry)
    if expiry_floor and _TIER_ORDER[expiry_floor] < _TIER_ORDER[tier]:
        tier = expiry_floor

    recommended_reorder_qty: Optional[float] = None
    if tier != "ADEQUATE":
        if avg_daily_demand > 0:
            recommended_reorder_qty = max(0.0, round(avg_daily_demand * (lead_time + safety) - qty_on_hand))
        else:
            recommended_reorder_qty = max(0.0, round(reorder_floor * 2 - qty_on_hand))

    return {
        "tier": tier,
        "stock_coverage_days": round(stock_coverage_days, 1) if stock_coverage_days is not None else None,
        "recommended_reorder_qty": recommended_reorder_qty,
        "predicted_stockout_date": predicted_stockout_date,
    }


# ─────────────────────────────────────────────────────────────────────────────
# Cards / drill-down / workspace summary
# ─────────────────────────────────────────────────────────────────────────────

def _d(v: Any) -> Decimal:
    return Decimal(str(v)) if v not in (None, "") else Decimal("0")


def bin_card(formulary_id: int, date_from: Optional[str] = None, date_to: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Stock (bin) card for one item: every receipt (in) and dispense (out) in date order with a running
    balance, read from the operational batches and dispensing history. Adjustments are not individually
    logged today, so any gap between (received - dispensed) and the live on-hand is returned as one
    `reconcile` figure the UI can show as a single adjustment line."""
    item_rows = _q("SELECT id, code, generic_name, brand_name, form, strength, unit, reorder_level FROM royan_drug_formulary WHERE id=%s", (formulary_id,))
    if not item_rows:
        return None
    f = item_rows[0]
    item = {"id": f["id"], "code": f.get("code"), "name": f.get("generic_name") or f.get("brand_name") or f.get("code"),
            "brand": f.get("brand_name"), "form": f.get("form"), "strength": f.get("strength"), "unit": f.get("unit"),
            "reorder_level": f.get("reorder_level")}
    oh = _q("""SELECT COALESCE(SUM(quantity_on_hand),0) AS on_hand,
                      COALESCE(SUM(quantity_on_hand*unit_cost),0) AS value,
                      COUNT(*) FILTER (WHERE quantity_on_hand>0) AS live_batches,
                      MIN(expiry_date) FILTER (WHERE quantity_on_hand>0 AND expiry_date IS NOT NULL) AS next_expiry
               FROM royan_inventory_batches WHERE formulary_id=%s""", (formulary_id,))[0]
    moves = _q("""
        WITH moves AS (
            SELECT received_at::timestamp AS moved_at, 'RECEIPT' AS movement,
                   batch_number AS reference, supplier AS party,
                   quantity_received::numeric AS qty_in, 0::numeric AS qty_out, unit_cost::numeric AS unit_cost
            FROM royan_inventory_batches
            WHERE formulary_id=%s AND received_at IS NOT NULL AND COALESCE(quantity_received,0) > 0
            UNION ALL
            SELECT dispensed_at AS moved_at, 'DISPENSE' AS movement,
                   COALESCE(NULLIF(batch_number,''), 'RX-'||COALESCE(prescription_id::text, id::text)) AS reference,
                   NULL AS party, 0::numeric AS qty_in, quantity_dispensed::numeric AS qty_out, unit_cost::numeric AS unit_cost
            FROM royan_dispensing
            WHERE formulary_id=%s AND dispensed_at IS NOT NULL AND COALESCE(quantity_dispensed,0) > 0
        )
        SELECT moved_at, movement, reference, party, qty_in, qty_out, unit_cost,
               SUM(qty_in - qty_out) OVER (ORDER BY moved_at, (movement='RECEIPT') DESC, reference
                     ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
        FROM moves
        ORDER BY moved_at, (movement='RECEIPT') DESC, reference
    """, (formulary_id, formulary_id))
    total_in = sum((_d(r["qty_in"]) for r in moves), Decimal("0"))
    total_out = sum((_d(r["qty_out"]) for r in moves), Decimal("0"))
    on_hand = _d(oh["on_hand"])
    # Anchor the card to the known current on-hand: opening = on_hand - (received - dispensed) carries
    # pre-migration stock and any un-logged adjustments, so opening + movements = closing = on_hand.
    opening_bal = on_hand - (total_in - total_out)
    for r in moves:
        r["balance"] = _d(r["balance"]) + opening_bal   # true running balance, anchored
    df = dt.date.fromisoformat(date_from) if date_from else None
    dtt = dt.date.fromisoformat(date_to) if date_to else None
    disp = [r for r in moves if (not df or r["moved_at"].date() >= df) and (not dtt or r["moved_at"].date() <= dtt)]
    # opening shown above the first row in the window (full-card opening when no date filter)
    window_opening = (disp[0]["balance"] - _d(disp[0]["qty_in"]) + _d(disp[0]["qty_out"])) if disp else on_hand
    return {
        "item": item,
        "on_hand": float(on_hand), "value": float(_d(oh["value"])), "live_batches": oh["live_batches"],
        "next_expiry": oh["next_expiry"].isoformat() if oh.get("next_expiry") else None,
        "total_in": float(total_in), "total_out": float(total_out),
        "opening_balance": float(opening_bal), "window_opening": float(window_opening), "closing": float(on_hand),
        "rows": [{
            "date": r["moved_at"].isoformat() if r["moved_at"] else None,
            "movement": r["movement"], "reference": r["reference"], "party": r["party"],
            "qty_in": float(_d(r["qty_in"])), "qty_out": float(_d(r["qty_out"])),
            "unit_cost": float(_d(r["unit_cost"])) if r["unit_cost"] is not None else None,
            "balance": float(r["balance"]) if r["balance"] is not None else None,
        } for r in disp],
    }


def _formulary_names(f: Dict[str, Any]) -> List[str]:
    return [n for n in [f.get("generic_name"), f.get("brand_name"), f.get("code")] if n]


def selling_prices(formulary_ids: List[int]) -> Dict[int, float]:
    """What each drug sells for today (one of them): the pharmacy's price in use, as the bill charges it.
    Never cached: the shared cache turns the drug ids into text, and every card then read "No price" (21 Dec 2026)."""
    rows = _q("""SELECT DISTINCT ON (formulary_id) formulary_id, COALESCE(NULLIF(mrp, 0), NULLIF(sale_price, 0)) AS price
                   FROM royan_pharmacy_item_rates WHERE formulary_id = ANY(%s) AND is_active
                    AND COALESCE(NULLIF(mrp, 0), NULLIF(sale_price, 0)) IS NOT NULL
                  ORDER BY formulary_id, created_at DESC, id DESC""", (list(formulary_ids) or [0],))
    return {r["formulary_id"]: float(r["price"]) for r in rows}


def list_drug_cards(
    category: Optional[str] = None,
    risk_tier: Optional[str] = None,
    search: Optional[str] = None,
    limit: Optional[int] = None,
    offset: int = 0,
    stock: str = "live",
) -> List[Dict[str, Any]]:
    """stock="live" (what can be sold: on the shelf and in date - pharmacist, 18 Dec 2026) or "out" (every drug with none
    of that: finished, or all it has is expired), so the two never mix.

    Grouped-by-drug, live-stock-only cards (a drug with N concurrently
    in-stock batches is one card, not N).

    Each card runs compute_demand_velocity() below, which is 2 DB round-trips
    on its own — with the catalog now at 800+ SKUs (and growing), building
    every card unconditionally made this endpoint scale linearly with catalog
    size. When `limit` is given, the cap is applied here at the SQL level,
    ordered by most-recently-dispensed first, so the expensive per-card work
    below only ever runs for the page actually being shown — not the whole
    catalog. get_workspace_summary() still calls this with no limit since its
    tier counts/total_skus need the full set.
    """
    # category/risk_tier/search are only knowable after the per-card Python
    # work below (risk_tier depends on demand velocity, computed per drug) --
    # capping at the SQL layer before that would silently drop real matches
    # that just aren't among the N most-recently-dispensed drugs. So the SQL
    # cap only applies to the true default (unfiltered) view; a filtered
    # query computes the full set and paginates in Python instead.
    filtering = bool(category or risk_tier or search)
    order_and_limit = ""
    params: tuple = ()
    if limit is not None and not filtering:
        order_and_limit = "ORDER BY last_dispensed_at DESC NULLS LAST LIMIT %s OFFSET %s"
        params = (limit, offset)

    # last_dispensed_at is pre-aggregated to one row per formulary_id before
    # joining -- joining royan_dispensing directly here would fan out the
    # batch aggregates (SUM/COUNT) across every historical dispensing row
    # for that drug, since formulary_id is a real 1:N link, not 1:1.
    live = "b.quantity_on_hand > 0 AND COALESCE(b.status, 'AVAILABLE') = 'AVAILABLE' AND (b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE)"
    agg_rows = _q(f"""
        SELECT f.id AS formulary_id, 0 AS total_qty, 0 AS batch_count, NULL::date AS nearest_expiry, NULL::date AS newest_expiry, 0 AS stock_value,
               NULL::numeric AS shelf_cost,
               COALESCE(SUM(b.quantity_on_hand) FILTER (WHERE b.expiry_date < CURRENT_DATE), 0) AS expired_qty,
               MAX(b.expiry_date) FILTER (WHERE b.quantity_on_hand > 0) AS expired_on,
               (SELECT MAX(d.dispensed_at) FROM public.{TABLE_DISPENSING} d WHERE d.formulary_id = f.id) AS last_dispensed_at
          FROM public.{TABLE_DRUG_FORMULARY} f
          LEFT JOIN public.{TABLE_INVENTORY_BATCHES} b ON b.formulary_id = f.id
         WHERE f.is_active AND NOT EXISTS (SELECT 1 FROM public.{TABLE_INVENTORY_BATCHES} b WHERE b.formulary_id = f.id AND {live})
         GROUP BY f.id
        {order_and_limit or "ORDER BY last_dispensed_at DESC NULLS LAST"}
    """, params) if stock == "out" else _q(f"""
        SELECT b.formulary_id,
               SUM(b.quantity_on_hand) AS total_qty,
               COUNT(*) AS batch_count,
               MIN(b.expiry_date) AS nearest_expiry,
               -- the latest delivery's expiry: an old batch still on the shelf keeps the nearest date (pharmacy, 23 Dec 2026)
               (array_agg(b.expiry_date ORDER BY b.received_at DESC NULLS LAST, b.id DESC))[1] AS newest_expiry,
               SUM(b.quantity_on_hand * b.unit_cost) AS stock_value,
               MAX(b.unit_cost) FILTER (WHERE b.unit_cost > 0 AND NOT COALESCE(b.is_free, false)) AS shelf_cost,
               MAX(dd.last_dispensed_at) AS last_dispensed_at
        FROM public.{TABLE_INVENTORY_BATCHES} b
        LEFT JOIN (
            SELECT formulary_id, MAX(dispensed_at) AS last_dispensed_at
            FROM public.{TABLE_DISPENSING}
            WHERE formulary_id IS NOT NULL
            GROUP BY formulary_id
        ) dd ON dd.formulary_id = b.formulary_id
        WHERE {live}
        GROUP BY b.formulary_id
        {order_and_limit}
    """, params)
    if not agg_rows:
        return []

    formulary_ids = [r["formulary_id"] for r in agg_rows]
    # how many carry the nearest date: "8 expire 31 Dec" reads as old stock, not a date that did not change (24 Dec 2026)
    nearest_qty: Dict[Any, float] = {}
    if stock != "out":
        for r in _q(f"""SELECT b.formulary_id, SUM(b.quantity_on_hand) AS q FROM public.{TABLE_INVENTORY_BATCHES} b
                        WHERE {live} AND b.formulary_id = ANY(%s) AND b.expiry_date = (SELECT MIN(x.expiry_date) FROM public.{TABLE_INVENTORY_BATCHES} x
                              WHERE x.formulary_id = b.formulary_id AND {live.replace('b.', 'x.')}) GROUP BY 1""", (formulary_ids,)):
            nearest_qty[r["formulary_id"]] = float(r["q"] or 0)
    placeholders = ",".join(["%s"] * len(formulary_ids))
    formulary_rows = _q(f"SELECT * FROM public.{TABLE_DRUG_FORMULARY} WHERE id IN ({placeholders})", tuple(formulary_ids))
    formulary_map = {f["id"]: f for f in formulary_rows}
    prices = selling_prices(formulary_ids)

    search_lower = search.strip().lower() if search else None
    # One query for every drug's demand counts instead of 2 per card -- see
    # _demand_counts_by_name's docstring for why this matters here.
    counts_by_name = _demand_counts_by_name()
    cards: List[Dict[str, Any]] = []
    for agg in agg_rows:
        f = formulary_map.get(agg["formulary_id"])
        if not f:
            continue
        if category and f.get("category") != category:
            continue
        if search_lower and search_lower not in (f.get("generic_name") or "").lower() and search_lower not in (f.get("brand_name") or "").lower():
            continue

        demand = compute_demand_velocity(_formulary_names(f), counts_by_name=counts_by_name)
        total_qty = float(agg["total_qty"] or 0)
        risk = compute_risk_tier(total_qty, demand["avg_daily_demand"], f.get("lead_time_days"), f.get("safety_stock_days"), f.get("reorder_level"), agg.get("nearest_expiry"))
        if risk_tier and risk["tier"] != risk_tier:
            continue

        cards.append({
            "formulary_id": f["id"],
            "drug_name": f.get("generic_name") or f.get("brand_name") or f.get("code"),
            "brand_name": f.get("brand_name"),
            "category": f.get("category"),
            "form": f.get("form"),
            "strength": f.get("strength"),
            "total_qty_on_hand": total_qty,
            "batch_count": int(agg["batch_count"] or 0),
            "nearest_expiry": agg["nearest_expiry"].isoformat() if agg.get("nearest_expiry") else None,
            "newest_expiry": agg["newest_expiry"].isoformat() if agg.get("newest_expiry") else None,
            "nearest_qty": nearest_qty.get(agg["formulary_id"]),
            "selling_price": prices.get(f["id"]),
            "shelf_cost": float(agg["shelf_cost"]) if agg.get("shelf_cost") else None,
            "expired_qty": float(agg.get("expired_qty") or 0),
            "expired_on": agg["expired_on"].isoformat() if agg.get("expired_on") else None,
            "stock_value": round(float(agg["stock_value"] or 0), 2),
            "risk_tier": risk["tier"],
            "stock_coverage_days": risk["stock_coverage_days"],
            "recommended_reorder_qty": risk["recommended_reorder_qty"],
            "predicted_stockout_date": risk["predicted_stockout_date"],
            "demand_confidence": demand["confidence"],
            "demand_direction": demand["direction"],
        })

    cards.sort(key=lambda c: (_TIER_ORDER.get(c["risk_tier"], 9), c["drug_name"] or ""))
    if filtering and limit is not None:
        cards = cards[offset:offset + limit]
    return cards


@ttl_cache(ttl_seconds=30, tags=_CACHE_TAGS)
def get_drug_detail(formulary_id: int) -> Optional[Dict[str, Any]]:
    formulary = _q1(f"SELECT * FROM public.{TABLE_DRUG_FORMULARY} WHERE id = %s", (formulary_id,))
    if not formulary:
        return None
    # Only what is on the shelf. This panel previously listed every batch ever
    # recorded -- 263 rows for ACT DS, all expired with nothing in them -- which
    # buried the one batch that actually holds stock.
    batches = list_live_batches(formulary_id)
    historical_batches = [
        b for b in list_all_batches(formulary_id)
        if float(b.get("quantity_on_hand") or 0) <= 0
        or (b.get("expiry_date") and str(b["expiry_date"]) < _dt.date.today().isoformat())
    ]
    # Up to a year of dispensing events so the Trend tab can chart 30d / 90d / 1yr
    # ranges; the panel buckets them (P13d). Kept to one year so a very busy drug
    # cannot return an unbounded history.
    recent_dispensing = _q(
        f"""SELECT * FROM public.{TABLE_DISPENSING} WHERE formulary_id = %s
            AND dispensed_at >= (now() - interval '366 days')
            ORDER BY dispensed_at DESC LIMIT 2000""",
        (formulary_id,),
    )
    demand = compute_demand_velocity(_formulary_names(formulary))
    total_qty = sum(float(b.get("quantity_on_hand") or 0) for b in batches)
    live_expiries = [b.get("expiry_date") for b in batches if float(b.get("quantity_on_hand") or 0) > 0 and b.get("expiry_date")]
    nearest_expiry = min(live_expiries) if live_expiries else None
    risk = compute_risk_tier(total_qty, demand["avg_daily_demand"], formulary.get("lead_time_days"), formulary.get("safety_stock_days"), formulary.get("reorder_level"), nearest_expiry)
    return {
        "formulary": formulary,
        "selling_price": selling_prices([formulary_id]).get(formulary_id),
        "batches": batches,
        # Kept out of the main list but still reachable: history, not stock.
        "historical_batches": historical_batches[:100],
        "historical_batch_count": len(historical_batches),
        "recent_dispensing": recent_dispensing,
        "demand": demand,
        "risk": risk,
        "total_qty_on_hand": total_qty,
    }


def expiring_soon() -> Dict[str, Any]:
    """The batches behind the Expiring Soon card, soonest first, and how many batches on the shelf have no expiry date
    (those can be in neither figure)."""
    today = dt.date.today()
    rows = _q(
        f"""SELECT b.id, b.formulary_id, COALESCE(f.generic_name, f.brand_name) AS drug_name, b.batch_number, b.expiry_date,
                   b.expiry_date - %s::date AS days_left, b.quantity_on_hand, b.supplier,
                   ROUND(b.quantity_on_hand * COALESCE(b.unit_cost, 0), 2) AS value_at_risk
              FROM public.{TABLE_INVENTORY_BATCHES} b LEFT JOIN public.royan_drug_formulary f ON f.id = b.formulary_id
             WHERE b.quantity_on_hand > 0 AND b.expiry_date >= %s AND b.expiry_date <= %s
             ORDER BY b.expiry_date, drug_name""",
        (today.isoformat(), today.isoformat(), (today + dt.timedelta(days=PHARMACY_EXPIRING_SOON_DAYS)).isoformat()),
    )
    undated = _q(
        f"""SELECT b.id, b.formulary_id, COALESCE(f.generic_name, f.brand_name) AS drug_name, b.batch_number, b.quantity_on_hand, b.received_at
              FROM public.{TABLE_INVENTORY_BATCHES} b LEFT JOIN public.royan_drug_formulary f ON f.id = b.formulary_id
             WHERE b.quantity_on_hand > 0 AND b.expiry_date IS NULL ORDER BY drug_name, b.id""")
    ids = {r["formulary_id"] for r in rows}
    low = [{k: c.get(k) for k in ("formulary_id", "drug_name", "total_qty_on_hand")}
           for c in list_drug_cards() if c["risk_tier"] == "WARNING" and c["formulary_id"] not in ids]
    return {"soon": rows, "low": low, "soon_days": PHARMACY_EXPIRING_SOON_DAYS, "no_date": len(undated), "undated": undated}


def edit_batch(batch_id: int, changes: Dict[str, Any]) -> Dict[str, Any]:
    """Correct what is written about a batch: its number, expiry, date made or shelf. Never its quantity or cost (Adjust and
    Unit costs do those, and the books follow them). The same batch in Roy Books is corrected with it, in one transaction."""
    from src.fin.db import ex, q1, tx
    changes = {k: v for k, v in changes.items() if k in ("batch_number", "expiry_date", "manufacture_date", "location")}
    with tx() as conn:
        was = q1(conn, f"""SELECT id, formulary_id, batch_number, expiry_date, manufacture_date, location
                             FROM {TABLE_INVENTORY_BATCHES} WHERE id=%s FOR UPDATE""", (batch_id,))
        if not was:
            raise LookupError("That batch is not on file.")
        changes = {k: v for k, v in changes.items() if v != was[k]}
        if not changes:
            return {"before": {}, "after": {}}
        now = {**was, **changes}
        if not (now["batch_number"] or "").strip():
            raise ValueError("A batch needs a number.")
        if now["expiry_date"] and now["manufacture_date"] and now["expiry_date"] <= now["manufacture_date"]:
            raise ValueError("The expiry date must be after the date it was made.")
        if "batch_number" in changes and q1(conn, f"""SELECT 1 AS x FROM {TABLE_INVENTORY_BATCHES}
                                                       WHERE formulary_id=%s AND lower(batch_number)=lower(%s) AND id<>%s""",
                                            (was["formulary_id"], changes["batch_number"], batch_id)):
            raise ValueError("This drug already has another batch with that number.")
        sets = ", ".join(f"{k}=%s" for k in changes)
        ex(conn, f"UPDATE {TABLE_INVENTORY_BATCHES} SET {sets}, updated_at=now() WHERE id=%s", (*changes.values(), batch_id))
        books = {k: v for k, v in changes.items() if k != "location"}
        if books:
            if "batch_number" in books and q1(conn, """SELECT 1 AS x FROM fin_batches o JOIN fin_batches b ON b.legal_entity_id=o.legal_entity_id
                                                        AND b.sku=o.sku AND b.id<>o.id WHERE o.ops_batch_id=%s AND b.batch_number=%s""",
                                              (batch_id, books["batch_number"])):
                raise ValueError("Roy Books already has another batch of this drug with that number.")
            if not q1(conn, "SELECT 1 AS x FROM fin_batches WHERE ops_batch_id=%s", (batch_id,)):
                # not linked yet (received before the link was kept): the books' batch of this drug with the same number
                # is this one, so link it and correct it too (24 Dec 2026: an expiry changed here stayed old in the books)
                ex(conn, """UPDATE fin_batches b SET ops_batch_id=%s FROM fin_products p
                              WHERE p.legal_entity_id=b.legal_entity_id AND p.sku=b.sku AND p.formulary_id=%s
                                AND lower(b.batch_number)=lower(%s) AND b.ops_batch_id IS NULL""",
                   (batch_id, was["formulary_id"], was["batch_number"]))
            ex(conn, f"UPDATE fin_batches SET {', '.join(f'{k}=%s' for k in books)} WHERE ops_batch_id=%s", (*books.values(), batch_id))
    invalidate_cache_tags(*_CACHE_TAGS)
    return {"before": {k: was[k] for k in changes}, "after": changes}


@ttl_cache(ttl_seconds=30, tags=_CACHE_TAGS)
def get_workspace_summary() -> Dict[str, Any]:
    cards = list_drug_cards()
    tier_counts = {t: 0 for t in ("CRITICAL", "WARNING", "MONITOR", "ADEQUATE")}
    for c in cards:
        tier_counts[c["risk_tier"]] = tier_counts.get(c["risk_tier"], 0) + 1

    today = dt.date.today()
    cutoff = (today + dt.timedelta(days=PHARMACY_EXPIRING_SOON_DAYS)).isoformat()
    expiring = _q1(
        f"""SELECT COUNT(DISTINCT formulary_id) AS cnt FROM public.{TABLE_INVENTORY_BATCHES}
            WHERE quantity_on_hand > 0 AND expiry_date IS NOT NULL
              AND expiry_date >= %s AND expiry_date <= %s""",
        (today.isoformat(), cutoff),
    ) or {}
    soon_ids = {r["formulary_id"] for r in _q(
        f"""SELECT DISTINCT formulary_id FROM public.{TABLE_INVENTORY_BATCHES}
            WHERE quantity_on_hand > 0 AND expiry_date >= %s AND expiry_date <= %s""", (today.isoformat(), cutoff))}
    expired = _q1(
        f"""SELECT COUNT(DISTINCT formulary_id) AS cnt FROM public.{TABLE_INVENTORY_BATCHES}
            WHERE quantity_on_hand > 0 AND expiry_date IS NOT NULL AND expiry_date < %s""",
        (today.isoformat(),),
    ) or {}
    pending = _q1(
        f"""SELECT COUNT(*) AS cnt FROM public.{TABLE_REPLENISHMENT_REQUESTS}
            WHERE status IN ('recommended', 'approved', 'ordered')"""
    ) or {}

    return {
        "total_skus": len(cards),
        "stock_value": round(sum(c["stock_value"] for c in cards), 2),
        "tier_counts": tier_counts,
        "expiring_soon_count": int(expiring.get("cnt") or 0),
        # one card for both: each drug once, whether it is a warning, expiring, or both (user, 14 Dec 2026)
        "warning_or_expiring_count": len({c["formulary_id"] for c in cards if c["risk_tier"] == "WARNING"} | soon_ids),
        "expired_in_stock_count": int(expired.get("cnt") or 0),
        "pending_replenishment_count": int(pending.get("cnt") or 0),
    }


# ─────────────────────────────────────────────────────────────────────────────
# Trends
# ─────────────────────────────────────────────────────────────────────────────

def most_prescribed(window_days: int = PHARMACY_DEMAND_WINDOW_DAYS, limit: int = 10) -> List[Dict[str, Any]]:
    return _q(
        f"""SELECT drug_name, COUNT(*) AS rx_count, COALESCE(SUM(quantity), 0) AS total_qty
            FROM public.{TABLE_PRESCRIPTIONS}
            WHERE external_source IS NULL AND prescribed_at >= now() - (%s || ' days')::interval
            GROUP BY drug_name
            ORDER BY rx_count DESC
            LIMIT %s""",
        (window_days, limit),
    )


def most_dispensed(window_days: int = 90, limit: int = 10) -> List[Dict[str, Any]]:
    """What the pharmacy actually moved - every dispense, migrated history included - so 'trending' reflects real
    demand rather than only the handful of prescriptions raised natively since go-live."""
    return _q(
        f"""SELECT drug_name, COUNT(*) AS rx_count, COALESCE(SUM(quantity_dispensed), 0) AS total_qty
            FROM public.{TABLE_DISPENSING}
            WHERE dispensed_at >= now() - (%s || ' days')::interval AND trim(COALESCE(drug_name,'')) <> ''
            GROUP BY drug_name
            ORDER BY total_qty DESC, rx_count DESC
            LIMIT %s""",
        (window_days, limit),
    )


def recently_dispensed(limit: int = 20) -> List[Dict[str, Any]]:
    return _q(
        f"""SELECT id, drug_name, quantity_dispensed, unit, batch_number, expiry_date,
                   dispensed_by, dispensed_at, patient_id
            FROM public.{TABLE_DISPENSING}
            ORDER BY dispensed_at DESC
            LIMIT %s""",
        (limit,),
    )
