"""Clinical Follow-up — access entitlement and tenant scope.

The module is gated by an explicit per-user grant (clinical_module_grants), checked here on the server for
every request. The grant is deliberately NOT implied by the admin role: an admin without the grant is denied
exactly like anyone else. Granting/revoking is an admin action, but holding the admin role is not itself access.

Tenant scope (organisation + facility) is resolved from the user's clinical membership, defaulting to the launch
tenant (Royan Hospital) for v1. Every data query in the module must filter by the returned scope so one
company/facility's follow-up records can never be read or mixed with another's.
"""
from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, Request

from src.fin.db import q, q1, tx
from src.middleware import verify_jwt

MODULE_KEY = "clinical_followup_access"
DEFAULT_ORG_CODE = "RHL"


# ─── Row-Level Security tenant binding ──────────────────────────────────────
CLINICAL_ROLE = "clinical_app"


def set_tenant(conn, organisation_id, facility_id) -> None:
    """Switch this transaction to the non-superuser clinical role (so RLS is enforced) and bind it to the caller's
    tenant. The clinical_* policies read app.current_org/app.current_facility; unset, they see no rows
    (fail-closed). SET LOCAL reverts automatically at the end of the transaction."""
    with conn.cursor() as cur:
        cur.execute(f"SET LOCAL ROLE {CLINICAL_ROLE}")
        cur.execute("SELECT set_config('app.current_org', %s, true), set_config('app.current_facility', %s, true)",
                    (str(organisation_id), str(facility_id)))


@contextmanager
def scoped_tx(ctx: Dict[str, Any]):
    """A transaction already bound to the caller's tenant and the RLS-enforced role — every clinical_* read/write
    inside is restricted to the caller's organisation/facility at the database level."""
    with tx() as conn:
        set_tenant(conn, ctx["organisation_id"], ctx["facility_id"])
        yield conn


# ─── Entitlement ────────────────────────────────────────────────────────────
def is_granted(conn, user_id: str) -> bool:
    """True when the user holds an active (not revoked) grant for the module."""
    if not user_id:
        return False
    row = q1(conn, """SELECT 1 FROM clinical_module_grants
                      WHERE user_id = %s::uuid AND module_key = %s AND revoked_at IS NULL
                      LIMIT 1""", (user_id, MODULE_KEY))
    return bool(row)


def _default_scope(conn) -> Dict[str, Any]:
    """The launch tenant — Royan Hospital's main facility — used when a user has no explicit membership yet."""
    row = q1(conn, """SELECT o.id AS organisation_id, o.code AS organisation_code, o.legal_name AS organisation_name,
                             f.id AS facility_id, f.code AS facility_code, f.name AS facility_name, f.timezone
                      FROM clinical_organisations o
                      JOIN clinical_facilities f ON f.organisation_id = o.id
                      WHERE o.code = %s ORDER BY f.id LIMIT 1""", (DEFAULT_ORG_CODE,))
    return row or {}


def resolve_scope(conn, user_id: str) -> Dict[str, Any]:
    """The organisation/facility this user acts in. Their default membership, else the launch tenant."""
    row = q1(conn, """SELECT o.id AS organisation_id, o.code AS organisation_code, o.legal_name AS organisation_name,
                             f.id AS facility_id, f.code AS facility_code, f.name AS facility_name, f.timezone
                      FROM clinical_user_memberships m
                      JOIN clinical_organisations o ON o.id = m.organisation_id
                      LEFT JOIN clinical_facilities f ON f.id = m.facility_id
                      WHERE m.user_id = %s::uuid AND m.status = 'active'
                      ORDER BY m.is_default DESC, m.id LIMIT 1""", (user_id,))
    if row and row.get("facility_id"):
        return row
    return _default_scope(conn)


def access_state(request: Request) -> Dict[str, Any]:
    """For GET /access — never 403s. Tells the frontend whether to show the module and in which tenant."""
    payload = verify_jwt(request)
    user_id = payload.get("sub")
    with tx() as conn:
        granted = is_granted(conn, user_id)
        scope = resolve_scope(conn, user_id) if granted else {}
    return {"granted": granted, "organisation": scope.get("organisation_name"),
            "organisation_code": scope.get("organisation_code"), "facility": scope.get("facility_name")}


def require_clinical_access(request: Request) -> Dict[str, Any]:
    """FastAPI dependency for every module endpoint. Enforces the grant server-side (admin NOT exempt) and
    returns the actor + resolved tenant scope. 403 when the user has no active grant."""
    payload = verify_jwt(request)
    user_id = payload.get("sub")
    with tx() as conn:
        if not is_granted(conn, user_id):
            raise HTTPException(status_code=403, detail="The Urology department is not open to your account. An admin gives it on User Access.")
        scope = resolve_scope(conn, user_id)
        # The module's own books (resolved here as the normal role; the clinical_app role never reads finance tables).
        clf = q1(conn, "SELECT id FROM fin_legal_entities WHERE code='CLF' LIMIT 1")
    if not scope.get("organisation_id"):
        raise HTTPException(status_code=403, detail="No clinical organisation is configured for your account")
    return {
        "user_id": user_id,
        "roles": [str(r).lower() for r in (payload.get("roles") or [])],
        "email": payload.get("email"),
        "organisation_id": scope["organisation_id"],
        "facility_id": scope["facility_id"],
        "organisation_code": scope.get("organisation_code"),
        "timezone": scope.get("timezone"),
        "clf_entity_id": str(clf["id"]) if clf else None,
    }


# ─── Audit (domain-local, append-only) ──────────────────────────────────────
def audit(conn, *, actor_user_id: Optional[str], action: str, entity_type: Optional[str] = None,
          entity_id: Optional[int] = None, organisation_id: Optional[int] = None,
          facility_id: Optional[int] = None, change: Optional[dict] = None,
          correlation_id: Optional[str] = None, source_client: Optional[str] = None) -> None:
    import json
    q1(conn, """INSERT INTO clinical_audit_events
                (organisation_id, facility_id, actor_user_id, action, entity_type, entity_id,
                 correlation_id, source_client, change_payload)
                VALUES (%s,%s,%s::uuid,%s,%s,%s,%s,%s,%s::jsonb) RETURNING id""",
       (organisation_id, facility_id, actor_user_id, action, entity_type, entity_id,
        correlation_id, source_client, json.dumps(change, default=str) if change is not None else None))


# ─── Grant management (admin) ───────────────────────────────────────────────
def list_grants(conn) -> List[Dict[str, Any]]:
    """Every user with the module grant on record (active and revoked), newest first, with their email."""
    return q(conn, """SELECT g.user_id::text AS user_id, u.email, g.module_key,
                             g.granted_at, g.granted_by::text AS granted_by,
                             g.revoked_at, g.revoked_by::text AS revoked_by, g.reason,
                             (g.revoked_at IS NULL) AS active
                      FROM clinical_module_grants g
                      LEFT JOIN royan_users u ON u.id = g.user_id
                      WHERE g.module_key = %s
                      ORDER BY (g.revoked_at IS NULL) DESC, g.granted_at DESC""", (MODULE_KEY,))


def grant(conn, *, admin_user_id: str, target_user_id: str, reason: str) -> Dict[str, Any]:
    """Grant (or re-activate) the module for a user, and ensure they have a default membership in the launch
    tenant so their actions have a scope. Idempotent on (user_id, module_key)."""
    u = q1(conn, "SELECT id::text AS id, email FROM royan_users WHERE id = %s::uuid", (target_user_id,))
    if not u:
        raise LookupError("User not found")
    q1(conn, """INSERT INTO clinical_module_grants (user_id, module_key, granted_by, reason)
                VALUES (%s::uuid, %s, %s::uuid, %s)
                ON CONFLICT (user_id, module_key) DO UPDATE
                   SET revoked_at = NULL, revoked_by = NULL, granted_by = EXCLUDED.granted_by,
                       granted_at = now(), reason = EXCLUDED.reason
                RETURNING id""", (target_user_id, MODULE_KEY, admin_user_id, reason))
    scope = _default_scope(conn)
    if scope.get("organisation_id"):
        q1(conn, """INSERT INTO clinical_user_memberships (user_id, organisation_id, facility_id, is_default)
                    VALUES (%s::uuid, %s, %s, true)
                    ON CONFLICT (user_id, organisation_id, facility_id) DO NOTHING RETURNING id""",
           (target_user_id, scope["organisation_id"], scope["facility_id"]))
    audit(conn, actor_user_id=admin_user_id, action="grant.create", entity_type="user_grant",
          organisation_id=scope.get("organisation_id"), change={"target": target_user_id, "reason": reason})
    return {"user_id": u["id"], "email": u["email"], "active": True}


def revoke(conn, *, admin_user_id: str, target_user_id: str, reason: str) -> Dict[str, Any]:
    """Revoke the module for a user. Keeps the row (audit trail); access is denied immediately on next request."""
    row = q1(conn, """UPDATE clinical_module_grants
                      SET revoked_at = now(), revoked_by = %s::uuid, reason = %s
                      WHERE user_id = %s::uuid AND module_key = %s AND revoked_at IS NULL
                      RETURNING id""", (admin_user_id, reason, target_user_id, MODULE_KEY))
    audit(conn, actor_user_id=admin_user_id, action="grant.revoke", entity_type="user_grant",
          change={"target": target_user_id, "reason": reason})
    return {"user_id": target_user_id, "active": False, "changed": bool(row)}
