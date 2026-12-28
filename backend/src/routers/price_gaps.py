"""Prices still to set, in one place (client, 17 Dec 2026).

    GET  /coverage/prices/missing          every service, vaccine and test without a price, the ones people are asking for first
    GET  /coverage/prices/find?q=          any service or test by name, with its price
    PUT  /coverage/prices/{kind}/{id}      set it. Who bills or works with the HMOs may price what has none; changing a price that is
                                  already set is finance's and management's
    POST /coverage/prices                  a service that is not on the list at all (e.g. a dental consultation)
"""
from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.db import audit_event
from src.fin.db import ex, plain, q, q1, tx
from src.middleware import require_role, verify_jwt

router = APIRouter(prefix="/coverage/prices", tags=["Prices"])
SET = ("admin", "finance", "management", "cashier", "hmo")
CHANGE = {"admin", "finance", "management"}
CATEGORIES = ("consultation", "immunisation", "procedure", "ward", "imaging", "misc")
_LIST = """
    SELECT * FROM (
      SELECT 'service' AS kind, s.id, s.name, s.category, s.base_price AS price,
             (SELECT count(*) FROM royan_bill_items i WHERE i.service_id = s.id AND i.unit_price = 0 AND i.created_at > now() - interval '30 days') AS asked
        FROM royan_service_catalog s
       WHERE COALESCE(s.is_active, true) AND s.service_code NOT IN ('WARD-DAY', 'PHARM-GENERIC')
         -- every service on the list shows (22 Dec 2026): those filed as lab or pharmacy were hidden, yet "Add a service" found
         -- them ("HISTOLOGY is already on the price list") and nobody could see or price them. A test the laboratory's own list
         -- has by the same name shows once, from that list.
         AND NOT (s.category = 'lab' AND EXISTS (SELECT 1 FROM royan_lab_catalog c WHERE c.is_active AND upper(trim(c.name)) = upper(trim(s.name))))
      UNION ALL
      SELECT 'lab', c.id, c.name, 'lab', c.base_price,
             (SELECT count(*) FROM royan_lab_orders o WHERE o.test_name = c.name AND o.external_source IS NULL AND o.ordered_at > now() - interval '30 days')
        FROM royan_lab_catalog c WHERE c.is_active) x"""


def _may_change(user: dict) -> bool:
    return bool({str(r).lower() for r in user.get("roles") or []} & CHANGE)


@router.get("/missing")
def missing(user=Depends(require_role(*SET, "auditor"))):
    with tx() as conn:
        rows = q(conn, _LIST + """ WHERE COALESCE(price, 0) = 0
                 ORDER BY asked DESC, array_position(ARRAY['consultation','immunisation','lab','imaging','procedure','ward']::text[], category::text) NULLS LAST, upper(name)""")
    return plain({"rows": rows, "count": len(rows), "can_change": _may_change(user)})


@router.get("/find")
def find(q_: str = Query(..., alias="q", min_length=2, max_length=80), user=Depends(require_role(*SET, "auditor"))):
    words = q_.split()[:6]
    with tx() as conn:
        rows = q(conn, _LIST + " WHERE " + " AND ".join(["name ILIKE %s"] * len(words)) + " ORDER BY upper(name) LIMIT 40", tuple(f"%{w}%" for w in words))
    return plain({"rows": rows, "can_change": _may_change(user)})


class Price(BaseModel):
    price: float = Field(..., gt=0, le=100_000_000)


@router.put("/{kind}/{item_id}")
def set_price(kind: Literal["service", "lab"], item_id: int, payload: Price, user=Depends(verify_jwt)):
    from src.services.grants import require_prices, urology_prices
    uro = False      # urology's own services: whoever has the Urology department (22 Dec 2026)
    if kind == "service":
        with tx() as conn:
            from src.services import companies
            uro = bool(q1(conn, "SELECT 1 AS x FROM royan_service_catalog WHERE id = %s AND company = %s", (item_id, companies.running("urology"))))
        uro = uro and urology_prices(user)
    if not uro:
        require_prices(user, ("lab", "lab_senior") if kind == "lab" else ())      # 22 Dec 2026: no longer every cashier
    table = "royan_service_catalog" if kind == "service" else "royan_lab_catalog"
    who = user.get("email") or user.get("sub") or "staff"
    with tx() as conn:
        row = q1(conn, f"SELECT id, name, base_price FROM {table} WHERE id = %s FOR UPDATE", (item_id,))
        if not row:
            raise HTTPException(status_code=404, detail="That item is not on the price list")
        old = float(row["base_price"] or 0)
        if old > 0 and not uro and not _may_change(user):
            raise HTTPException(status_code=403, detail=f"{row['name']} already has a price (₦{old:,.0f}). Finance or management changes it.")
        ex(conn, f"UPDATE {table} SET base_price = %s, updated_at = now() WHERE id = %s", (payload.price, item_id))
        if kind == "service":
            ex(conn, "INSERT INTO royan_service_price_changes (service_id, old_price, new_price, reason, changed_by) VALUES (%s, %s, %s, 'Prices to set', %s)",
               (item_id, old, payload.price, who))
    _done("price_set", {"kind": kind, "name": row["name"], "from": old, "to": payload.price}, user, item_id)
    return {"ok": True, "name": row["name"], "price": payload.price}


class NewService(BaseModel):
    name: str = Field(..., min_length=3, max_length=160)
    category: Literal["consultation", "immunisation", "procedure", "ward", "imaging", "misc"] = "misc"
    price: float = Field(..., gt=0, le=100_000_000)


@router.post("", status_code=201)
def add_service(payload: NewService, user=Depends(verify_jwt)):
    from src.services.grants import require_prices
    require_prices(user)
    name = " ".join(payload.name.split())
    with tx() as conn:
        same = q1(conn, "SELECT id, name, base_price FROM royan_service_catalog WHERE upper(regexp_replace(trim(name), '\\s+', ' ', 'g')) = upper(%s) AND COALESCE(is_active, true)", (name,))
        if same:
            raise HTTPException(status_code=409, detail=f"{same['name']} is already on the price list" + (f" at ₦{float(same['base_price']):,.0f}" if float(same["base_price"] or 0) else ", with no price yet")
                                + ". It is shown below: change its price there.")
        row = q1(conn, """INSERT INTO royan_service_catalog (service_code, name, category, base_price)
                          VALUES ('SVC-' || to_char(clock_timestamp(), 'YYMMDDHH24MISSMS'), %s, %s, %s) RETURNING id, name""", (name, payload.category, payload.price))
        ex(conn, "INSERT INTO royan_service_price_changes (service_id, old_price, new_price, reason, changed_by) VALUES (%s, NULL, %s, 'New service', %s)",
           (row["id"], payload.price, user.get("email") or user.get("sub") or "staff"))
    _done("service_added", {"name": name, "category": payload.category, "price": payload.price}, user, row["id"])
    return {"ok": True, "id": row["id"], "name": name}


def _done(event: str, details: dict, user: dict, item_id) -> None:
    from src.cache import invalidate_cache_tags
    audit_event(event, details, actor_id=user.get("sub"), subject_type="price", subject_id=str(item_id))
    invalidate_cache_tags("billing", "hospital", "lab")
