"""Clinical Follow-up module API (Phase 1 foundation).

Mounted under /clinical-followup. Every feature endpoint depends on
`require_clinical_access`, which enforces the per-user module grant server-side
(the admin role does NOT bypass it) and resolves the caller's organisation/
facility scope. GET /access is the one open endpoint: it never 403s, it just
tells the frontend whether to show the module.

Phase 1 ships the gate, the tenant scope and grant management. The clinical
workflow endpoints (episodes, investigations, readiness engine, stents) arrive
in Phases 2–4 on top of this foundation.
"""
import datetime as dt
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from src.fin.db import q1, tx
from src.middleware import require_role
from src.services import clinical_access as access
from src.services import clinical_followup as cf

router = APIRouter(prefix="/clinical-followup", tags=["Clinical Follow-up"])

Ctx = Depends(access.require_clinical_access)


def _sync(ctx: Dict[str, Any]) -> None:
    """Royan's results first: a test ordered at Royan completes by itself once its result is ready (22 Dec 2026).
    Never stops the page."""
    try:
        from src.services import urology
        urology.sync_results(ctx)
    except Exception:
        logging.exception("urology: syncing Royan results failed")


# ─── Access (open: tells the UI whether to show the module) ──────────────────
@router.get("/access")
def get_access(request: Request):
    return access.access_state(request)


# ─── The urology department's day (client, 22 Dec 2026) ──────────────────────
@router.get("/urology/today")
def urology_today(ctx: Dict[str, Any] = Ctx):
    """Today's urology patients in the order they came, the day's money on urology's own bills, and the follow-up
    dashboard of the minutes (stents overdue and due this week, investigations awaited and overdue, ready for the
    doctor, patients to call, unable to reach, completed this week)."""
    from src.services import store_links, urology
    _sync(ctx)
    store_links.sync_safely("UROLOGY")            # urology's services charged: their items off urology's shelf
    return urology.today(ctx)


# ─── Gated landing summary (proves server-side enforcement) ──────────────────
@router.get("/summary")
def get_summary(ctx: Dict[str, Any] = Depends(access.require_clinical_access)):
    """Role-scoped landing summary. Phase 1 returns the tenant context and zeroed
    queue counts from the real tables; the queues fill in Phases 2–4."""
    org_id, fac_id = ctx["organisation_id"], ctx["facility_id"]
    with access.scoped_tx(ctx) as conn:
        episodes = q1(conn, """SELECT
                COUNT(*) FILTER (WHERE status = 'waiting_for_results') AS waiting,
                COUNT(*) FILTER (WHERE status = 'ready_for_review')    AS ready_for_review,
                COUNT(*) FILTER (WHERE status = 'awaiting_contact')    AS awaiting_contact,
                COUNT(*) FILTER (WHERE status = 'contacted')           AS contacted,
                COUNT(*) FILTER (WHERE status NOT IN ('completed','cancelled')) AS open_total
            FROM clinical_followup_episodes WHERE organisation_id = %s AND facility_id = %s""", (org_id, fac_id))
        stents = q1(conn, """SELECT
                COUNT(*) FILTER (WHERE status = 'in_situ') AS in_situ,
                COUNT(*) FILTER (WHERE status = 'in_situ' AND planned_removal_at IS NOT NULL
                                 AND planned_removal_at <  current_date) AS overdue,
                COUNT(*) FILTER (WHERE status = 'in_situ' AND planned_removal_at IS NOT NULL
                                 AND planned_removal_at >= current_date
                                 AND planned_removal_at <  current_date + INTERVAL '14 days') AS due_soon
            FROM clinical_stents WHERE organisation_id = %s AND facility_id = %s""", (org_id, fac_id))
    return {
        "tenant": {"organisation": ctx.get("organisation_code"), "facility_id": fac_id, "timezone": ctx.get("timezone")},
        "roles": ctx["roles"],
        "episodes": episodes or {},
        "stents": stents or {},
    }


# ─── Patient adapter ─────────────────────────────────────────────────────────
@router.get("/patients/search")
def patients_search(q: str = Query("", min_length=0), limit: int = Query(20, ge=1, le=50), ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return {"patients": cf.search_patients(conn, q, limit)}


@router.get("/patients/{patient_id}/summary")
def patient_summary(patient_id: int, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.patient_summary(conn, ctx, patient_id)


# ─── Episodes ────────────────────────────────────────────────────────────────
class EpisodeCreate(BaseModel):
    patient_id: int
    encounter_id: Optional[int] = None
    title: Optional[str] = None
    priority: Optional[str] = Field(default="routine")
    owner_user_id: Optional[str] = None
    owner_team: Optional[str] = None


@router.post("/episodes", status_code=201)
def create_episode(payload: EpisodeCreate, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.create_episode(conn, ctx, payload.model_dump())


@router.get("/episodes")
def list_episodes(queue: str = Query("open"), q: str = Query(""), limit: int = Query(50, ge=1, le=200),
                  offset: int = Query(0, ge=0), ctx: Dict[str, Any] = Ctx):
    _sync(ctx)
    with access.scoped_tx(ctx) as conn:
        return cf.list_episodes(conn, ctx, queue=queue, text=q, limit=limit, offset=offset)


@router.get("/dashboard")
def dashboard(ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        counts = cf.queue_counts(conn, ctx)
        stents = q1(conn, """SELECT
                COUNT(*) FILTER (WHERE status='in_situ') AS in_situ,
                COUNT(*) FILTER (WHERE status='in_situ' AND planned_removal_at < current_date) AS overdue,
                COUNT(*) FILTER (WHERE status='in_situ' AND planned_removal_at = current_date) AS due_today,
                COUNT(*) FILTER (WHERE status='in_situ' AND planned_removal_at >= current_date
                                 AND planned_removal_at < current_date + INTERVAL '14 days') AS due_soon
            FROM clinical_stents WHERE organisation_id=%s AND facility_id=%s""", (ctx["organisation_id"], ctx["facility_id"]))
    return {"tenant": {"organisation": ctx.get("organisation_code"), "timezone": ctx.get("timezone")},
            "roles": ctx["roles"], "episodes": counts, "stents": {k: int(v or 0) for k, v in (stents or {}).items()}}


@router.get("/episodes/{episode_id}")
def get_episode(episode_id: int, ctx: Dict[str, Any] = Ctx):
    _sync(ctx)
    with access.scoped_tx(ctx) as conn:
        return cf.get_episode(conn, ctx, episode_id)


class InvestigationCreate(BaseModel):
    type: str                                   # 'laboratory' | 'radiology'
    test_name: str = Field(..., min_length=1)
    test_code: Optional[str] = None
    accession_no: Optional[str] = None
    priority: Optional[str] = "routine"
    required_for_readiness: bool = True
    source_table: Optional[str] = Field(None, pattern="^(royan_lab_orders|royan_radiology_orders)$")
    source_id: Optional[int] = None
    expected_by: Optional[dt.date] = None       # when the result should be back; late ones are flagged
    done_outside: bool = False                  # done elsewhere: waits for the result to be entered by hand


class InvestigationBatch(BaseModel):
    items: List[InvestigationCreate] = Field(..., min_length=1, max_length=30)


@router.post("/episodes/{episode_id}/investigations", status_code=201)
def add_investigation(episode_id: int, payload: InvestigationCreate, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.add_investigation(conn, ctx, episode_id, payload.model_dump())


@router.post("/episodes/{episode_id}/investigations/batch", status_code=201)
def add_investigations(episode_id: int, payload: InvestigationBatch, ctx: Dict[str, Any] = Ctx):
    """Several tests and scans at once: Royan's own orders (they complete by themselves when resulted) or tests done
    elsewhere (entered by hand when the patient brings the result)."""
    with access.scoped_tx(ctx) as conn:
        out = cf.add_investigations(conn, ctx, episode_id, [i.model_dump() for i in payload.items])
    if any(i.source_table for i in payload.items):
        _sync(ctx)
        with access.scoped_tx(ctx) as conn:
            out = {**cf.get_episode(conn, ctx, episode_id), "added": out.get("added")}
    return out


@router.get("/patients/{patient_id}/royan-orders")
def royan_orders(patient_id: int, ctx: Dict[str, Any] = Ctx):
    """The patient's lab tests and scans ordered at Royan in the last four months, for adding to a follow-up."""
    from src.services import urology
    return urology.patient_orders(ctx, patient_id)


# ─── Investigation status & results ──────────────────────────────────────────
class StatusUpdate(BaseModel):
    status: str


@router.patch("/investigations/{investigation_id}/status")
def set_investigation_status(investigation_id: int, payload: StatusUpdate, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        cf.set_investigation_status(conn, ctx, investigation_id, payload.status)
    return {"ok": True}


class ResultEntry(BaseModel):
    result_summary: Optional[str] = None
    result_payload: Optional[dict] = None
    interpretation: Optional[str] = None
    finalise: bool = False
    amend_reason: Optional[str] = None


@router.post("/investigations/{investigation_id}/result")
def enter_result(investigation_id: int, payload: ResultEntry, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        cf.enter_result(conn, ctx, investigation_id, payload.model_dump(), finalise=payload.finalise)
    return {"ok": True}


# ─── Notifications (in-app, v1) ──────────────────────────────────────────────
@router.get("/notifications")
def notifications(unread_only: bool = Query(False), ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return {"notifications": cf.list_notifications(conn, ctx, unread_only=unread_only)}


@router.post("/notifications/{notification_id}/ack")
def ack_notification(notification_id: int, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        cf.acknowledge_notification(conn, ctx, notification_id)
    return {"ok": True}


# Clinical staff for the owner picker / owner display. Read as the normal role (not tenant-sensitive), gated by
# module access. Labelled by email; names live in HR and are not needed for a picker.
CLINICAL_STAFF_ROLES = ["doctor", "nurse", "lab", "radiology", "ops", "admin", "management", "physiotherapist"]


@router.get("/staff")
def staff(ctx: Dict[str, Any] = Ctx):
    from src.fin.db import q as _q
    with tx() as conn:
        people = _q(conn, """SELECT id::text AS id, email, roles FROM royan_users
                             WHERE is_active AND roles && %s::text[] ORDER BY email""", (CLINICAL_STAFF_ROLES,))
    return {"staff": people}


# ─── Phase 3: episode lifecycle ───────────────────────────────────────────────
class ReviewBody(BaseModel):
    outcome: str
    notes: Optional[str] = None


@router.post("/episodes/{episode_id}/review")
def review_episode(episode_id: int, payload: ReviewBody, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.review_episode(conn, ctx, episode_id, payload.outcome, payload.notes or "")


class ContactBody(BaseModel):
    method: str
    outcome: str
    notes: Optional[str] = None
    next_action_at: Optional[str] = None


@router.post("/episodes/{episode_id}/contact")
def log_contact(episode_id: int, payload: ContactBody, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.log_contact(conn, ctx, episode_id, payload.model_dump())


class ReasonBody(BaseModel):
    reason: str = Field(..., min_length=3)


@router.post("/episodes/{episode_id}/early-contact")
def early_contact(episode_id: int, payload: ReasonBody, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.early_contact_override(conn, ctx, episode_id, payload.reason)


@router.post("/episodes/{episode_id}/complete")
def complete_episode(episode_id: int, payload: Optional[ReasonBody] = None, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.complete_episode(conn, ctx, episode_id, (payload.reason if payload else ""))


class RequirementBody(BaseModel):
    investigation_id: int
    membership_status: str          # active | waived | cancelled
    reason: Optional[str] = None


@router.post("/episodes/{episode_id}/requirement")
def set_requirement(episode_id: int, payload: RequirementBody, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.set_investigation_requirement(conn, ctx, episode_id, payload.investigation_id,
                                                membership_status=payload.membership_status, reason=payload.reason or "")


class ReassignBody(BaseModel):
    owner_user_id: Optional[str] = None
    owner_team: Optional[str] = None
    reason: str = Field(..., min_length=3)


@router.post("/episodes/{episode_id}/reassign")
def reassign_episode(episode_id: int, payload: ReassignBody, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.reassign_episode(conn, ctx, episode_id, owner_user_id=payload.owner_user_id,
                                   owner_team=payload.owner_team, reason=payload.reason)


# ─── Phase 4: ureteral stent registry ─────────────────────────────────────────
class StentCreate(BaseModel):
    patient_id: int
    side: str                                   # left | right | bilateral
    inserted_at: str                            # ISO date
    planned_removal_at: Optional[str] = None
    stent_type: Optional[str] = None
    description: Optional[str] = None
    manufacturer: Optional[str] = None
    size_fr: Optional[float] = None
    length_mm: Optional[int] = None
    responsible_user_id: Optional[str] = None
    responsible_team: Optional[str] = None
    encounter_id: Optional[int] = None
    notes: Optional[str] = None


@router.post("/stents", status_code=201)
def create_stent(payload: StentCreate, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.create_stent(conn, ctx, payload.model_dump())


@router.get("/stents")
def list_stents(filter: str = Query("in_situ"), patient_id: Optional[int] = Query(None), ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.list_stents(conn, ctx, filter=filter, patient_id=patient_id)


@router.get("/stents/{stent_id}")
def get_stent(stent_id: int, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.get_stent(conn, ctx, stent_id)


class StentUpdate(BaseModel):
    planned_removal_at: Optional[str] = None
    responsible_user_id: Optional[str] = None
    responsible_team: Optional[str] = None
    stent_type: Optional[str] = None
    description: Optional[str] = None
    notes: Optional[str] = None
    detail: Optional[str] = None


@router.patch("/stents/{stent_id}")
def update_stent(stent_id: int, payload: StentUpdate, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.update_stent(conn, ctx, stent_id, {k: v for k, v in payload.model_dump().items() if v is not None})


class StentRemove(BaseModel):
    removed_at: str
    detail: Optional[str] = None


@router.post("/stents/{stent_id}/remove")
def remove_stent(stent_id: int, payload: StentRemove, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.remove_stent(conn, ctx, stent_id, payload.model_dump())


class StentExchange(BaseModel):
    inserted_at: str
    planned_removal_at: Optional[str] = None
    side: Optional[str] = None
    stent_type: Optional[str] = None
    description: Optional[str] = None
    manufacturer: Optional[str] = None
    size_fr: Optional[float] = None
    length_mm: Optional[int] = None
    responsible_user_id: Optional[str] = None
    responsible_team: Optional[str] = None
    notes: Optional[str] = None


@router.post("/stents/{stent_id}/exchange")
def exchange_stent(stent_id: int, payload: StentExchange, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.exchange_stent(conn, ctx, stent_id, payload.model_dump())


@router.post("/stents/run-reminders")
def run_stent_reminders(ctx: Dict[str, Any] = Ctx):
    """Generate in-app reminders for stents due soon / overdue (idempotent). A scheduler calls this; it is also
    safe to run on demand."""
    with access.scoped_tx(ctx) as conn:
        return cf.run_stent_reminders(conn, ctx)


# ─── Financial sub-ledger (the module's own books — entity CLF) ───────────────
class ChargeCreate(BaseModel):
    description: str = Field(..., min_length=1)
    amount: Optional[float] = None
    unit_amount: Optional[float] = None
    quantity: Optional[float] = 1
    service_code: Optional[str] = None
    investigation_id: Optional[int] = None


@router.post("/episodes/{episode_id}/charges", status_code=201)
def add_charge(episode_id: int, payload: ChargeCreate, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.record_charge(conn, ctx, episode_id, payload.model_dump())


@router.get("/episodes/{episode_id}/charges")
def episode_charges(episode_id: int, ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.list_charges(conn, ctx, episode_id=episode_id)


@router.get("/charges")
def charges(status: str = Query(""), limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0), ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.list_charges(conn, ctx, status=status, limit=limit, offset=offset)


@router.get("/finance/summary")
def finance_summary(ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.finance_summary(conn, ctx)


@router.post("/charges/{charge_id}/void")
def void_charge(charge_id: int, reason: str = Query(..., min_length=3), ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        cf.void_charge(conn, ctx, charge_id, reason)
    return {"ok": True}


@router.post("/finance/post")
def post_to_ledger(ctx: Dict[str, Any] = Ctx):
    """Post this tenant's unposted billed charges into the Clinical Follow-up (CLF) books as AR sales invoices.
    Finance action; runs as the normal DB role so it can reach the finance tables, tenant filtered explicitly."""
    if not ({"finance", "admin", "management"} & set(ctx.get("roles") or [])):
        raise HTTPException(status_code=403, detail="A finance, admin or management role is needed to post to the ledger")
    with tx() as conn:
        return cf.post_charges_to_ledger(conn, ctx)


class PaymentBody(BaseModel):
    patient_id: int
    amount: float
    method: Optional[str] = "cash"
    reference: Optional[str] = None


@router.post("/finance/receipts")
def record_payment(payload: PaymentBody, ctx: Dict[str, Any] = Ctx):
    """Record a patient payment into the CLF books (receipt allocated to their posted charges)."""
    if not ({"finance", "admin", "management", "cashier"} & set(ctx.get("roles") or [])):
        raise HTTPException(status_code=403, detail="A finance or cashier role is needed to record a payment")
    with tx() as conn:
        return cf.record_payment(conn, ctx, payload.model_dump())


# ─── Module settings (reminder schedule, sign-off, channels) ──────────────────
class SettingsBody(BaseModel):
    stent_reminder_days_before: Optional[list] = None
    stent_overdue_daily: Optional[bool] = None
    stent_due_soon_window: Optional[int] = None
    external_channels: Optional[list] = None
    approve_reminders: Optional[bool] = None


@router.get("/settings")
def get_settings(ctx: Dict[str, Any] = Ctx):
    with access.scoped_tx(ctx) as conn:
        return cf.get_settings(conn, ctx)


@router.patch("/settings")
def update_settings(payload: SettingsBody, ctx: Dict[str, Any] = Ctx):
    if not ({"admin", "management"} & set(ctx.get("roles") or [])):
        raise HTTPException(status_code=403, detail="Only an admin or management can change module settings")
    with access.scoped_tx(ctx) as conn:
        return cf.update_settings(conn, ctx, payload.model_dump())


@router.post("/admin/setup-books")
def setup_books(admin: dict = Depends(require_role("admin"))):
    """Set up the module's own legal entity (CLF) in Roy Books — its chart, fiscal years and settings — so its
    charges post into a separate company that is never mixed with Royan (RHL) or Scancare (SCN). Idempotent."""
    from src.fin.context import system_context
    from src.fin import hospital
    with tx() as conn:
        ctx = system_context(conn, actor=admin.get("sub") or "admin")
        out = hospital.ensure_clinical_entity(conn, ctx)
    return {"ok": True, **out}


# ─── Admin: module grant management (who can open the module) ─────────────────
class GrantRequest(BaseModel):
    user_id: str = Field(..., min_length=1)
    reason: str = Field(..., min_length=3)


@router.get("/admin/grants")
def list_grants(admin: dict = Depends(require_role("admin"))):
    with tx() as conn:
        return {"grants": access.list_grants(conn)}


@router.post("/admin/grants")
def create_grant(payload: GrantRequest, admin: dict = Depends(require_role("admin"))):
    with tx() as conn:
        try:
            out = access.grant(conn, admin_user_id=admin.get("sub"), target_user_id=payload.user_id,
                               reason=payload.reason)
        except LookupError as e:
            raise HTTPException(status_code=404, detail=str(e))
    return {"ok": True, **out}


@router.delete("/admin/grants/{user_id}")
def delete_grant(user_id: str, reason: str = Query(..., min_length=3), admin: dict = Depends(require_role("admin"))):
    with tx() as conn:
        out = access.revoke(conn, admin_user_id=admin.get("sub"), target_user_id=user_id, reason=reason)
    return {"ok": True, **out}
