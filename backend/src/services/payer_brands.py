"""Brands by payer (pharmacy meeting, Dec 2026).

The doctor prescribes the drug; the pharmacy gives the product (brand) the patient's payer gets. The pharmacist keeps,
on each product, who it is for (royan_drug_formulary.sold_to): everyone, private patients only, or HMO patients only;
and a product may be kept for named HMOs (royan_drug_hmo_brands) - then only those HMOs' patients get it. A product
with no rule is for everyone. Products that stand in for each other share a generic_group (migration 313).

    payer_of(encounter_id, patient_id)   -> {"kind": "private"|"hmo"|"staff", "hmo_id", "hmo_name"}
    check(formulary_id, payer)           -> {"ok": bool, "why": str}
    alternatives(formulary_id, payer)    -> the group's products, with price, stock and whether this payer gets each
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from src.fin.db import q, q1, tx

SOLD_TO_LABEL = {"all": "everyone", "private": "private patients only", "hmo": "HMO patients only"}


def payer_of(encounter_id: Any = None, patient_id: Any = None) -> Dict[str, Any]:
    with tx() as conn:
        enc = q1(conn, "SELECT patient_id, payer_type FROM royan_encounters WHERE id=%s", (encounter_id,)) if encounter_id else None
        pid = patient_id or (enc or {}).get("patient_id")
        kind = ((enc or {}).get("payer_type") or "").lower()
        ins = q1(conn, """SELECT i.hmo_id, h.name FROM royan_patient_insurance i LEFT JOIN royan_hmos h ON h.id = i.hmo_id
                          WHERE i.patient_id=%s AND i.status='active' ORDER BY i.is_primary DESC, i.id LIMIT 1""",
                 (pid,)) if pid else None
    if kind not in ("hmo", "staff", "private", "self", "cash"):
        kind = "hmo" if ins else "private"
    if kind in ("self", "cash"):
        kind = "private"
    return {"kind": kind, "hmo_id": (ins or {}).get("hmo_id") if kind == "hmo" else None,
            "hmo_name": (ins or {}).get("name") if kind == "hmo" else None}


def _rule(conn, formulary_id: Any) -> Dict[str, Any]:
    f = q1(conn, "SELECT id, sold_to, generic_group FROM royan_drug_formulary WHERE id=%s", (formulary_id,)) or {}
    hmos = q(conn, """SELECT b.hmo_id, h.name FROM royan_drug_hmo_brands b LEFT JOIN royan_hmos h ON h.id=b.hmo_id
                      WHERE b.formulary_id=%s ORDER BY h.name""", (formulary_id,))
    return {"sold_to": f.get("sold_to") or "all", "generic_group": f.get("generic_group"), "hmos": hmos}


def _judge(rule: Dict[str, Any], payer: Dict[str, Any]) -> Dict[str, Any]:
    kind = payer.get("kind") or "private"
    sold_to = rule.get("sold_to") or "all"
    hmos = rule.get("hmos") or []
    if kind == "staff":
        return {"ok": True, "why": ""}
    if kind == "private":
        if sold_to == "hmo" or hmos:     # kept for HMO patients, or for named HMOs
            return {"ok": False, "why": "This product is kept for HMO patients - give the private brand."}
        return {"ok": True, "why": ""}
    # HMO patient
    if sold_to == "private":
        return {"ok": False, "why": "This product is for private patients only - give the HMO brand."}
    if hmos and not any(str(h["hmo_id"]) == str(payer.get("hmo_id")) for h in hmos):
        names = ", ".join(h.get("name") or str(h["hmo_id"]) for h in hmos)
        return {"ok": False, "why": f"This product is kept for {names} - not {payer.get('hmo_name') or 'this HMO'}."}
    return {"ok": True, "why": ""}


def check(formulary_id: Any, payer: Dict[str, Any]) -> Dict[str, Any]:
    if not formulary_id:
        return {"ok": True, "why": ""}
    with tx() as conn:
        return _judge(_rule(conn, formulary_id), payer)


def alternatives(formulary_id: Any, payer: Dict[str, Any], limit: int = 20) -> List[Dict[str, Any]]:
    """The products that stand in for this one (same generic group), each with its price, stock and whether this
    patient's payer gets it - the pharmacist picks from these."""
    if not formulary_id:
        return []
    with tx() as conn:
        g = q1(conn, "SELECT generic_group FROM royan_drug_formulary WHERE id=%s", (formulary_id,))
        if not g or not g.get("generic_group"):
            return []
        rows = q(conn, """
            SELECT f.id, COALESCE(f.generic_name, f.brand_name) AS name, f.unit, f.sold_to,
                   (SELECT COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) FROM royan_pharmacy_item_rates r
                     WHERE r.formulary_id=f.id AND r.is_active ORDER BY r.created_at DESC LIMIT 1) AS price,
                   (SELECT COALESCE(SUM(b.quantity_on_hand),0) FROM royan_inventory_batches b WHERE b.formulary_id=f.id
                       AND b.quantity_on_hand > 0 AND COALESCE(b.status,'AVAILABLE')='AVAILABLE'
                       AND (b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE)) AS on_hand
              FROM royan_drug_formulary f
             WHERE f.is_active AND f.generic_group = %s
             ORDER BY (f.id = %s) DESC, lower(COALESCE(f.generic_name, f.brand_name)) LIMIT %s""",
                 (g["generic_group"], formulary_id, limit))
        out = []
        for r in rows:
            j = _judge(_rule(conn, r["id"]), payer)
            out.append({"id": r["id"], "name": r["name"], "unit": r.get("unit"), "sold_to": r.get("sold_to"),
                        "price": float(r["price"]) if r.get("price") is not None else None,
                        "on_hand": float(r.get("on_hand") or 0), "current": int(r["id"]) == int(formulary_id),
                        "payer_ok": j["ok"], "why": j["why"]})
    return out


def lists(hmo_id: Optional[Any] = None) -> Dict[str, Any]:
    """The admin view: what is kept for private patients, for HMO patients, and for each named HMO."""
    with tx() as conn:
        restricted = q(conn, """
            SELECT f.id, COALESCE(f.generic_name, f.brand_name) AS name, f.generic_group, f.sold_to,
                   COALESCE((SELECT json_agg(json_build_object('hmo_id', b.hmo_id, 'name', h.name) ORDER BY h.name)
                               FROM royan_drug_hmo_brands b LEFT JOIN royan_hmos h ON h.id=b.hmo_id
                              WHERE b.formulary_id=f.id), '[]'::json) AS hmos
              FROM royan_drug_formulary f
             WHERE f.is_active AND (f.sold_to <> 'all' OR EXISTS (SELECT 1 FROM royan_drug_hmo_brands b WHERE b.formulary_id=f.id))
               AND (%(h)s::bigint IS NULL OR EXISTS (SELECT 1 FROM royan_drug_hmo_brands b WHERE b.formulary_id=f.id AND b.hmo_id=%(h)s::bigint))
             ORDER BY f.generic_group NULLS LAST, lower(COALESCE(f.generic_name, f.brand_name))""", {"h": hmo_id})
    return {"products": restricted, "count": len(restricted)}


def set_rule(formulary_id: Any, sold_to: Optional[str], hmo_ids: Optional[List[Any]], user: Dict[str, Any]) -> Dict[str, Any]:
    from src.fin.db import ex
    with tx() as conn:
        if sold_to is not None:
            if sold_to not in SOLD_TO_LABEL:
                from fastapi import HTTPException
                raise HTTPException(status_code=422, detail="Who it is for must be all, private or hmo")
            ex(conn, "UPDATE royan_drug_formulary SET sold_to=%s WHERE id=%s", (sold_to, formulary_id))
        if hmo_ids is not None:
            ex(conn, "DELETE FROM royan_drug_hmo_brands WHERE formulary_id=%s", (formulary_id,))
            for h in dict.fromkeys(str(x) for x in hmo_ids if str(x).strip()):
                ex(conn, """INSERT INTO royan_drug_hmo_brands (formulary_id, hmo_id, created_by) VALUES (%s, %s, %s)
                            ON CONFLICT DO NOTHING""", (formulary_id, int(h), user.get("email") or user.get("sub")))
        return _rule(conn, formulary_id)
