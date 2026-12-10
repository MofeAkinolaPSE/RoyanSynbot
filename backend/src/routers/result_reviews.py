"""Results a clinician has seen: what takes a result off their "Results back" list.

Per person, not per order: the doctor who opened a result has seen it; a
colleague who ordered alongside has not.
"""
from __future__ import annotations

import json

from typing import List, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from src.fin.db import q, tx
from src.middleware import verify_jwt

router = APIRouter(prefix="/clinical/results", tags=["Result reviews"])


class SeenItem(BaseModel):
    kind: Literal["lab", "scan"]
    order_id: int


class SeenBody(BaseModel):
    items: List[SeenItem] = Field(..., min_length=1, max_length=500)
    how: Literal["opened", "marked"] = "opened"


def _who(user) -> str:
    return str((user or {}).get("sub") or (user or {}).get("email") or "")


@router.post("/seen")
def mark_seen(body: SeenBody, user=Depends(verify_jwt)):
    who = _who(user)
    if not who:
        return {"marked": 0}
    with tx() as conn:
        rows = q(conn, """
            INSERT INTO royan_result_reviews (kind, order_id, user_sub, how)
            SELECT x.kind, x.order_id, %s, %s
              FROM jsonb_to_recordset(%s::jsonb) AS x(kind text, order_id bigint)
            ON CONFLICT (kind, order_id, user_sub) DO NOTHING
            RETURNING id""", (who, body.how, json.dumps([i.model_dump() for i in body.items])))
    return {"marked": len(rows)}


@router.get("/seen")
def list_seen(ids: str = Query("", description="kind:order_id, comma-separated, e.g. lab:12,scan:4"),
              user=Depends(verify_jwt)):
    """Which of these results I have already seen: {"lab:12": "2026-12-10T…"}."""
    who = _who(user)
    pairs = []
    for tok in ids.split(","):
        k, _, i = tok.strip().partition(":")
        if k in ("lab", "scan") and i.isdigit():
            pairs.append((k, int(i)))
    if not who or not pairs:
        return {"seen": {}}
    with tx() as conn:
        rows = q(conn, """
            SELECT kind, order_id, reviewed_at FROM royan_result_reviews
             WHERE user_sub = %s AND (kind, order_id) IN (SELECT * FROM unnest(%s::text[], %s::bigint[]))""",
                 (who, [p[0] for p in pairs], [p[1] for p in pairs]))
    return {"seen": {f"{r['kind']}:{r['order_id']}": r["reviewed_at"].isoformat() for r in rows}}
