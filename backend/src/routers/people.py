"""Names to pick instead of type (client, 17 Dec 2026): wherever a form asks which doctor or nurse, it offers the
hospital's own staff, the person signed in first, then the names typed there before (a visiting doctor, a nurse who has
no login yet). A name that is not on the list can still be typed."""
from __future__ import annotations

from typing import Any, Dict, List

from fastapi import APIRouter, Depends, Query

from src.fin.db import q, tx
from src.middleware import verify_jwt

router = APIRouter(prefix="/clinical/people", tags=["People"])

_ROLES = {"nurse": ["nurse", "midwife", "nursing"], "doctor": ["doctor", "physician", "consultant"], "radiologist": ["radiology", "radiologist"], "any": []}
_TYPED = {
    "nurse": """SELECT collected_by AS n, dispensed_at AS at FROM royan_dispensing WHERE collected_by IS NOT NULL AND external_source IS NULL
                UNION ALL SELECT collected_by, issued_at FROM royan_requisitions WHERE collected_by IS NOT NULL
                UNION ALL SELECT witness_name, created_at FROM royan_consent_records WHERE witness_name IS NOT NULL""",
    "doctor": "SELECT paper_prescriber AS n, prescribed_at AS at FROM royan_prescriptions WHERE paper_prescriber IS NOT NULL",
}


@router.get("")
def people(kind: str = Query("any", pattern="^(nurse|doctor|radiologist|any)$"), user=Depends(verify_jwt)) -> Dict[str, Any]:
    roles = _ROLES[kind]
    with tx() as conn:
        rows = q(conn, """SELECT s.id::text AS staff_id, trim(s.full_name) AS name, s.designation, s.specialty, s.role, s.user_id::text = %(me)s AS me
                          FROM royan_staff s LEFT JOIN royan_users u ON u.id = s.user_id
                          WHERE s.is_active AND trim(coalesce(s.full_name, '')) <> ''
                            AND (%(any)s OR lower(s.role) = ANY(%(r)s) OR EXISTS (SELECT 1 FROM unnest(u.roles) x WHERE lower(x::text) = ANY(%(r)s))
                                 OR (%(doctor)s AND s.listed_as_doctor))
                          ORDER BY 2""", {"me": str(user.get("sub") or ""), "any": not roles, "r": roles, "doctor": kind == "doctor"})
        typed: List[Dict[str, Any]] = []
        if kind in ("nurse", "doctor"):
            typed = q(conn, f"SELECT trim(n) AS name, max(at) AS at FROM ({_TYPED[kind]}) t WHERE length(trim(n)) BETWEEN 3 AND 80 GROUP BY 1 ORDER BY 2 DESC NULLS LAST LIMIT 40")
    known = {r["name"].lower() for r in rows}
    out, seen = [], set()
    for r in sorted(rows, key=lambda r: (not r["me"], r["name"].lower())):
        if r["name"].lower() in seen:
            continue
        seen.add(r["name"].lower())
        out.append({"name": r["name"], "detail": r["specialty"] or r["designation"] or r["role"], "staff_id": r["staff_id"], "me": bool(r["me"])})
    out += [{"name": t["name"], "detail": "typed before", "staff_id": None, "me": False} for t in typed
            if t["name"].lower() not in known and t["name"].lower().removeprefix("dr ").removeprefix("dr. ").strip() not in known]
    return {"people": out}
