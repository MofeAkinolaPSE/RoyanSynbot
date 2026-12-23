"""Clinical Follow-up — domain logic (Phase 2 MVP + readiness core).

Episodes, investigations and the all-required-results-ready rule. Patients and encounters are read from the
canonical RoyanHealth tables through a thin adapter (never duplicated). Every write is scoped to the caller's
organisation/facility and audited. The readiness evaluator is the backend's job alone: an episode becomes
ready_for_review only when every ACTIVE REQUIRED investigation is finalised/authenticated — a single pending or
preliminary test keeps it waiting. Amending a finalised result re-opens the episode for review.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from src.fin.db import q, q1, tx
from src.services.clinical_access import audit

logger = logging.getLogger(__name__)

# Investigation lifecycle. is_final only in 'finalised'.
INV_STATUSES = {"ordered", "received", "processing", "preliminary", "finalised",
                "cancelled", "rejected", "recollection_required"}
# Statuses the readiness evaluator may move between. Explicit human actions (contact, close, cancel) own the rest.
_RECOMPUTE_STATES = {"draft", "waiting_for_results", "ready_for_review"}


# ─── Patient adapter (read canonical data, never duplicate it) ───────────────
def search_patients(conn, text: str, limit: int = 20) -> List[Dict[str, Any]]:
    # The hospital-wide ranked search (exact MRN / phone / full name first), so a common name can't push the right
    # patient past the limit (6 Dec 2026).
    from src.routers.patient_registration import _search_patients_by_term
    return [{"patient_id": r["id"], "mrn": r["mrn"],
             "name": " ".join(f"{r.get('first_name') or ''} {r.get('last_name') or ''}".split()),
             "date_of_birth": r.get("date_of_birth"), "gender": r.get("gender"), "phone": r.get("phone"),
             "hmo_provider": r.get("hmo_provider")}
            for r in _search_patients_by_term(text or "", limit)]


def _patient(conn, patient_id: int) -> Dict[str, Any]:
    p = q1(conn, """SELECT id AS patient_id, mrn, trim(concat_ws(' ', first_name, last_name)) AS name,
                           date_of_birth, gender, phone, hmo_provider
                    FROM royan_patients WHERE id = %s""", (patient_id,))
    if not p:
        raise HTTPException(status_code=404, detail="Patient not found")
    return p


def patient_summary(conn, ctx: Dict[str, Any], patient_id: int) -> Dict[str, Any]:
    """Everything the workspace needs about one patient: who they are, their recent visits (read-only from the
    canonical record), their follow-up episodes and their stents in this tenant."""
    org, fac = ctx["organisation_id"], ctx["facility_id"]
    patient = _patient(conn, patient_id)
    encounters = q(conn, """SELECT id AS encounter_id, encounter_type, department, chief_complaint, status, created_at
                            FROM royan_encounters WHERE patient_id = %s ORDER BY created_at DESC LIMIT 10""", (patient_id,))
    episodes = q(conn, """SELECT id AS episode_id, title, status, priority, ready_at, created_at
                          FROM clinical_followup_episodes
                          WHERE patient_id = %s AND organisation_id = %s AND facility_id = %s
                          ORDER BY created_at DESC""", (patient_id, org, fac))
    stents = q(conn, """SELECT id AS stent_id, side, stent_type, size_fr, inserted_at, planned_removal_at, status
                        FROM clinical_stents
                        WHERE patient_id = %s AND organisation_id = %s AND facility_id = %s
                        ORDER BY (status='in_situ') DESC, planned_removal_at NULLS LAST""", (patient_id, org, fac))
    return {"patient": patient, "encounters": encounters, "episodes": episodes, "stents": stents}


# ─── Episodes ───────────────────────────────────────────────────────────────
def create_episode(conn, ctx: Dict[str, Any], data: Dict[str, Any]) -> Dict[str, Any]:
    org, fac, actor = ctx["organisation_id"], ctx["facility_id"], ctx["user_id"]
    _patient(conn, int(data["patient_id"]))  # validate existence
    row = q1(conn, """INSERT INTO clinical_followup_episodes
                (organisation_id, facility_id, patient_id, encounter_id, title, status, owner_user_id, owner_team,
                 priority, created_by)
                VALUES (%s,%s,%s,%s,%s,'draft',%s::uuid,%s,%s,%s::uuid) RETURNING id""",
             (org, fac, int(data["patient_id"]), data.get("encounter_id"), data.get("title"),
              data.get("owner_user_id") or actor, data.get("owner_team"),
              data.get("priority") or "routine", actor))
    audit(conn, actor_user_id=actor, action="episode.create", entity_type="episode", entity_id=row["id"],
          organisation_id=org, facility_id=fac, change={"patient_id": data.get("patient_id"), "title": data.get("title")})
    return get_episode(conn, ctx, row["id"])


def _scoped_episode(conn, ctx, episode_id: int) -> Dict[str, Any]:
    e = q1(conn, """SELECT * FROM clinical_followup_episodes
                    WHERE id = %s AND organisation_id = %s AND facility_id = %s""",
           (episode_id, ctx["organisation_id"], ctx["facility_id"]))
    if not e:
        raise HTTPException(status_code=404, detail="Episode not found")
    return e


def get_episode(conn, ctx: Dict[str, Any], episode_id: int) -> Dict[str, Any]:
    e = _scoped_episode(conn, ctx, episode_id)
    patient = _patient(conn, e["patient_id"])
    invs = q(conn, """SELECT ei.id AS link_id, ei.required_for_readiness, ei.membership_status, ei.reason,
                             i.id AS investigation_id, i.type, i.test_name, i.test_code, i.accession_no,
                             i.status, i.priority, i.ordered_at, i.finalised_at,
                             i.expected_by, i.done_outside, i.source_table, i.source_id,
                             (i.status NOT IN ('finalised', 'cancelled')
                              AND COALESCE(i.expected_by, (i.ordered_at AT TIME ZONE 'Africa/Lagos')::date + 14) < current_date) AS overdue,
                             r.status AS result_status, r.is_final, r.result_summary, r.result_payload, r.verified_at
                      FROM clinical_episode_investigations ei
                      JOIN clinical_investigations i ON i.id = ei.investigation_id
                      LEFT JOIN clinical_investigation_results r ON r.investigation_id = i.id
                      WHERE ei.episode_id = %s ORDER BY ei.id""", (episode_id,))
    readiness = _readiness(invs)
    contacts = q(conn, """SELECT id, method, outcome, notes, next_action_at, attempted_by::text AS attempted_by, attempted_at
                          FROM clinical_contact_attempts WHERE episode_id=%s ORDER BY attempted_at DESC""", (episode_id,))
    reviews = q(conn, """SELECT id, outcome, notes, reviewed_by::text AS reviewed_by, reviewed_at
                         FROM clinical_doctor_reviews WHERE episode_id=%s ORDER BY reviewed_at DESC""", (episode_id,))
    overrides = q(conn, """SELECT id, reason, outstanding_snapshot, authorised_by::text AS authorised_by, created_at
                           FROM clinical_contact_overrides WHERE episode_id=%s ORDER BY created_at DESC""", (episode_id,))
    return {"episode": e, "patient": patient, "investigations": invs, "readiness": readiness,
            "contacts": contacts, "reviews": reviews, "overrides": overrides}


_QUEUE_STATUS = {
    "waiting": ["waiting_for_results"], "ready": ["ready_for_review"],
    "awaiting_contact": ["awaiting_contact"], "contacted": ["contacted"],
    "open": ["draft", "waiting_for_results", "ready_for_review", "awaiting_contact", "contacted"],
    "completed": ["completed"], "cancelled": ["cancelled"],
    "unreached": ["awaiting_contact", "contacted"],
}
# The last call did not reach the patient (no answer, wrong number): still outstanding, on its own list
_LAST_CALL = """(SELECT a.outcome FROM clinical_contact_attempts a WHERE a.episode_id = e.id
                   ORDER BY a.attempted_at DESC NULLS LAST, a.id DESC LIMIT 1)"""
_UNREACHED = f"{_LAST_CALL} IN ('no_answer', 'wrong_number')"


def list_episodes(conn, ctx: Dict[str, Any], *, queue: str = "open", text: str = "",
                  limit: int = 50, offset: int = 0) -> Dict[str, Any]:
    org, fac = ctx["organisation_id"], ctx["facility_id"]
    statuses = _QUEUE_STATUS.get("open" if queue == "unassigned" else queue, _QUEUE_STATUS["open"])
    params: list = [org, fac, statuses]
    where = "e.organisation_id=%s AND e.facility_id=%s AND e.status = ANY(%s)"
    if queue == "unassigned":
        where += " AND e.owner_user_id IS NULL AND e.owner_team IS NULL"
    if queue == "unreached":
        where += f" AND {_UNREACHED}"
    if text.strip():
        where += " AND (p.mrn ILIKE %s OR concat_ws(' ', p.first_name, p.last_name) ILIKE %s)"
        params += [f"%{text.strip()}%", f"%{text.strip()}%"]
    total = q1(conn, f"""SELECT count(*) AS n FROM clinical_followup_episodes e
                         JOIN royan_patients p ON p.id = e.patient_id WHERE {where}""", tuple(params))["n"]
    rows = q(conn, f"""SELECT e.id AS episode_id, e.title, e.status, e.priority, e.ready_at, e.created_at,
                              p.id AS patient_id, p.mrn, trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name,
                              (SELECT count(*) FROM clinical_episode_investigations ei
                               WHERE ei.episode_id=e.id AND ei.membership_status='active' AND ei.required_for_readiness) AS required_total,
                              (SELECT count(*) FROM clinical_episode_investigations ei
                               JOIN clinical_investigations i ON i.id=ei.investigation_id
                               WHERE ei.episode_id=e.id AND ei.membership_status='active' AND ei.required_for_readiness
                                     AND i.status='finalised') AS required_final,
                              (SELECT count(*) FROM clinical_episode_investigations ei
                               JOIN clinical_investigations i ON i.id=ei.investigation_id
                               WHERE ei.episode_id=e.id AND ei.membership_status='active' AND i.status NOT IN ('finalised', 'cancelled')
                                     AND COALESCE(i.expected_by, (i.ordered_at AT TIME ZONE 'Africa/Lagos')::date + 14) < current_date) AS overdue,
                              {_LAST_CALL} AS last_call
                       FROM clinical_followup_episodes e JOIN royan_patients p ON p.id = e.patient_id
                       WHERE {where} ORDER BY e.priority DESC, e.created_at DESC LIMIT %s OFFSET %s""",
             tuple(params + [limit, offset]))
    return {"episodes": rows, "total": total, "queue": queue, "limit": limit, "offset": offset}


def queue_counts(conn, ctx: Dict[str, Any]) -> Dict[str, int]:
    org, fac = ctx["organisation_id"], ctx["facility_id"]
    r = q1(conn, """SELECT
            count(*) FILTER (WHERE status='waiting_for_results') AS waiting,
            count(*) FILTER (WHERE status='ready_for_review')    AS ready,
            count(*) FILTER (WHERE status='awaiting_contact')    AS awaiting_contact,
            count(*) FILTER (WHERE status='contacted')           AS contacted,
            count(*) FILTER (WHERE status NOT IN ('completed','cancelled') AND owner_user_id IS NULL AND owner_team IS NULL) AS unassigned,
            count(*) FILTER (WHERE status NOT IN ('completed','cancelled')) AS open_total,
            count(*) FILTER (WHERE status IN ('awaiting_contact','contacted') AND {_UNREACHED}) AS unreached
        FROM clinical_followup_episodes e WHERE organisation_id=%s AND facility_id=%s""".replace("{_UNREACHED}", _UNREACHED), (org, fac))
    return {k: int(v or 0) for k, v in (r or {}).items()}


# ─── Investigations ─────────────────────────────────────────────────────────
ROYAN_SOURCES = ("royan_lab_orders", "royan_radiology_orders")


def _insert_investigation(conn, ctx: Dict[str, Any], e: Dict[str, Any], data: Dict[str, Any]) -> Optional[int]:
    """One investigation on the episode. A test ordered at Royan (source_table/source_id) completes by itself when
    Royan's result is ready; one done elsewhere (done_outside) waits for its result to be entered by hand. Each has
    the date its result is expected by, so a late one is flagged (UroFollow minutes, 22 Dec 2026). The same Royan
    order twice on one episode is skipped (None)."""
    org, fac, actor = ctx["organisation_id"], ctx["facility_id"], ctx["user_id"]
    itype = (data.get("type") or "").lower()
    if itype not in ("laboratory", "radiology"):
        raise HTTPException(status_code=422, detail="type must be 'laboratory' or 'radiology'")
    if not (data.get("test_name") or "").strip():
        raise HTTPException(status_code=422, detail="test_name is required")
    src, src_id = data.get("source_table"), data.get("source_id")
    if src and src not in ROYAN_SOURCES:
        raise HTTPException(status_code=422, detail="Unknown source of the test")
    if src and src_id and q1(conn, """SELECT 1 AS x FROM clinical_episode_investigations ei
                                     JOIN clinical_investigations i ON i.id = ei.investigation_id
                                     WHERE ei.episode_id = %s AND i.source_table = %s AND i.source_id = %s""", (e["id"], src, src_id)):
        return None
    inv = q1(conn, """INSERT INTO clinical_investigations
                (organisation_id, facility_id, patient_id, encounter_id, type, test_code, test_name,
                 accession_no, priority, status, ordered_by, source_table, source_id, expected_by, done_outside)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,'ordered',%s::uuid,%s,%s,%s,%s) RETURNING id""",
             (org, fac, e["patient_id"], e.get("encounter_id"), itype, data.get("test_code"),
              data["test_name"].strip(), data.get("accession_no"), data.get("priority") or "routine",
              actor, src, src_id, data.get("expected_by"), bool(data.get("done_outside")) and not src))
    q1(conn, """INSERT INTO clinical_episode_investigations
                (episode_id, investigation_id, required_for_readiness, added_by)
                VALUES (%s,%s,%s,%s::uuid) RETURNING id""",
       (e["id"], inv["id"], bool(data.get("required_for_readiness", True)), actor))
    audit(conn, actor_user_id=actor, action="investigation.add", entity_type="investigation", entity_id=inv["id"],
          organisation_id=org, facility_id=fac, change={"episode_id": e["id"], "test": data.get("test_name"),
                                                        "from": src or ("outside" if data.get("done_outside") else None)})
    return inv["id"]


def add_investigation(conn, ctx: Dict[str, Any], episode_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    e = _scoped_episode(conn, ctx, episode_id)
    _insert_investigation(conn, ctx, e, data)
    recompute_readiness(conn, ctx, episode_id)
    return get_episode(conn, ctx, episode_id)


def add_investigations(conn, ctx: Dict[str, Any], episode_id: int, items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Several tests and scans at once (the minutes: search, pick several, add)."""
    e = _scoped_episode(conn, ctx, episode_id)
    added = sum(1 for d in items if _insert_investigation(conn, ctx, e, d))
    recompute_readiness(conn, ctx, episode_id)
    return {**get_episode(conn, ctx, episode_id), "added": added}


def set_investigation_status(conn, ctx, investigation_id: int, status: str) -> None:
    """Non-final lifecycle moves (received/processing/cancelled/rejected/recollection_required)."""
    status = (status or "").lower()
    if status not in INV_STATUSES:
        raise HTTPException(status_code=422, detail=f"Unknown status '{status}'")
    if status == "finalised":
        raise HTTPException(status_code=422, detail="Use the result-entry endpoint to finalise a result")
    inv = _scoped_investigation(conn, ctx, investigation_id)
    q1(conn, "UPDATE clinical_investigations SET status=%s, updated_at=now(), version=version+1 WHERE id=%s RETURNING id",
       (status, investigation_id))
    audit(conn, actor_user_id=ctx["user_id"], action="investigation.status", entity_type="investigation",
          entity_id=investigation_id, organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"],
          change={"from": inv["status"], "to": status})
    _recompute_episodes_for_investigation(conn, ctx, investigation_id)


def _scoped_investigation(conn, ctx, investigation_id: int) -> Dict[str, Any]:
    i = q1(conn, """SELECT * FROM clinical_investigations
                    WHERE id=%s AND organisation_id=%s AND facility_id=%s""",
           (investigation_id, ctx["organisation_id"], ctx["facility_id"]))
    if not i:
        raise HTTPException(status_code=404, detail="Investigation not found")
    return i


def enter_result(conn, ctx, investigation_id: int, data: Dict[str, Any], *, finalise: bool) -> None:
    """Enter or amend a result. finalise=True authenticates it (the only state that counts for readiness).
    Amending an already-final result appends a new version and re-opens any episode that had gone ready."""
    import json
    inv = _scoped_investigation(conn, ctx, investigation_id)
    org, fac, actor = ctx["organisation_id"], ctx["facility_id"], ctx["user_id"]
    existing = q1(conn, "SELECT is_final FROM clinical_investigation_results WHERE investigation_id=%s", (investigation_id,))
    was_final = bool(existing and existing.get("is_final"))
    status = "finalised" if finalise else "preliminary"
    payload = json.dumps(data.get("result_payload")) if data.get("result_payload") is not None else None
    res = q1(conn, """INSERT INTO clinical_investigation_results
                (investigation_id, organisation_id, facility_id, status, is_final, result_summary, result_payload,
                 interpretation, entered_by, entered_at, verified_by, verified_at, current_version)
                VALUES (%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s::uuid, now(), %s, %s, 1)
                ON CONFLICT (investigation_id) DO UPDATE SET
                    status=EXCLUDED.status, is_final=EXCLUDED.is_final, result_summary=EXCLUDED.result_summary,
                    result_payload=EXCLUDED.result_payload, interpretation=EXCLUDED.interpretation,
                    verified_by=EXCLUDED.verified_by, verified_at=EXCLUDED.verified_at,
                    current_version=clinical_investigation_results.current_version + 1, updated_at=now()
                RETURNING id, current_version""",
             (investigation_id, org, fac, status, finalise, data.get("result_summary"), payload,
              data.get("interpretation"), actor,
              actor if finalise else None, dt.datetime.now(dt.timezone.utc) if finalise else None))
    q1(conn, """INSERT INTO clinical_result_versions (result_id, version, status, result_summary, result_payload,
                 interpretation, authored_by, amend_reason)
                VALUES (%s,%s,%s,%s,%s::jsonb,%s,%s::uuid,%s) RETURNING id""",
       (res["id"], res["current_version"], status, data.get("result_summary"), payload,
        data.get("interpretation"), actor, data.get("amend_reason")))
    q1(conn, "UPDATE clinical_investigations SET status=%s, finalised_at=%s, updated_at=now(), version=version+1 WHERE id=%s RETURNING id",
       (status, dt.datetime.now(dt.timezone.utc) if finalise else None, investigation_id))
    audit(conn, actor_user_id=actor, action="result.finalise" if finalise else "result.enter",
          entity_type="investigation", entity_id=investigation_id, organisation_id=org, facility_id=fac,
          change={"status": status, "amended": was_final and finalise, "from": data.get("from")})
    _recompute_episodes_for_investigation(conn, ctx, investigation_id, amended=was_final and finalise)


# ─── Readiness evaluator (the core rule) ────────────────────────────────────
def _readiness(invs: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Derive readiness from an episode's investigation rows (for display and decisions)."""
    required = [i for i in invs if i.get("required_for_readiness") and i.get("membership_status") == "active"]
    final = [i for i in required if i.get("status") == "finalised"]
    outstanding = [{"investigation_id": i["investigation_id"], "test_name": i["test_name"], "status": i["status"]}
                   for i in required if i.get("status") != "finalised"]
    return {"required_total": len(required), "required_final": len(final),
            "all_required_final": len(required) > 0 and len(final) == len(required),
            "outstanding": outstanding}


def _recompute_episodes_for_investigation(conn, ctx, investigation_id: int, *, amended: bool = False) -> None:
    for link in q(conn, "SELECT episode_id FROM clinical_episode_investigations WHERE investigation_id=%s", (investigation_id,)):
        recompute_readiness(conn, ctx, link["episode_id"], amended=amended)


def recompute_readiness(conn, ctx, episode_id: int, *, amended: bool = False) -> Dict[str, Any]:
    """Transactional readiness recompute. Moves an episode between draft / waiting_for_results / ready_for_review
    only — human-owned states (awaiting_contact, contacted, completed, cancelled) are never auto-changed. When the
    last required result is finalised, the episode goes ready_for_review and one idempotent notification is raised
    for its owner. An amendment that un-finalises the required set re-opens review."""
    e = q1(conn, "SELECT * FROM clinical_followup_episodes WHERE id=%s", (episode_id,))
    if not e or e["status"] not in _RECOMPUTE_STATES:
        return {"changed": False}
    invs = q(conn, """SELECT ei.required_for_readiness, ei.membership_status,
                             i.id AS investigation_id, i.test_name, i.status
                      FROM clinical_episode_investigations ei
                      JOIN clinical_investigations i ON i.id=ei.investigation_id
                      WHERE ei.episode_id=%s""", (episode_id,))
    r = _readiness(invs)
    new_status = e["status"]
    if r["required_total"] == 0:
        new_status = "draft"
    elif r["all_required_final"]:
        new_status = "ready_for_review"
    else:
        new_status = "waiting_for_results"

    if new_status == e["status"]:
        return {"changed": False, "status": new_status, "readiness": r}

    ready_at = None
    if new_status == "ready_for_review":
        ready_at = dt.datetime.now(dt.timezone.utc)
        q1(conn, "UPDATE clinical_followup_episodes SET status=%s, ready_at=%s, updated_at=now(), version=version+1 WHERE id=%s RETURNING id",
           (new_status, ready_at, episode_id))
        _notify(conn, e, event="all_results_ready", title="All required results are final",
                body="Every required investigation is finalised — ready for review and patient contact.",
                dedupe=str(int(ready_at.timestamp())))
    else:
        q1(conn, "UPDATE clinical_followup_episodes SET status=%s, ready_at=NULL, updated_at=now(), version=version+1 WHERE id=%s RETURNING id",
           (new_status, episode_id))
        if amended and e["status"] == "ready_for_review":
            _notify(conn, e, event="review_required", title="A finalised result was amended",
                    body="A result changed after the episode was ready — please review.",
                    dedupe=f"amend:{dt.datetime.now(dt.timezone.utc).timestamp()}")
    audit(conn, actor_user_id=ctx["user_id"], action="episode.readiness", entity_type="episode", entity_id=episode_id,
          organisation_id=e["organisation_id"], facility_id=e["facility_id"],
          change={"from": e["status"], "to": new_status, "required": r["required_total"], "final": r["required_final"]})
    return {"changed": True, "status": new_status, "readiness": r}


def _notify(conn, episode: Dict[str, Any], *, event: str, title: str, body: str, dedupe: str) -> None:
    recipient = episode.get("owner_user_id") or episode.get("created_by")
    if not recipient:
        return
    # Idempotent: the unique (recipient, event, entity, entity_id, dedupe_key) stops duplicate alerts on retry.
    q1(conn, """INSERT INTO clinical_notifications
                (organisation_id, facility_id, recipient_user_id, event_type, entity_type, entity_id, title, body, dedupe_key)
                VALUES (%s,%s,%s::uuid,%s,'episode',%s,%s,%s,%s)
                ON CONFLICT (recipient_user_id, event_type, entity_type, entity_id, dedupe_key) DO NOTHING
                RETURNING id""",
       (episode["organisation_id"], episode["facility_id"], recipient, event, episode["id"], title, body, dedupe))


def list_notifications(conn, ctx: Dict[str, Any], *, unread_only: bool = False, limit: int = 50) -> List[Dict[str, Any]]:
    where = "recipient_user_id = %s::uuid AND organisation_id = %s"
    params: list = [ctx["user_id"], ctx["organisation_id"]]
    if unread_only:
        where += " AND acknowledged_at IS NULL"
    return q(conn, f"""SELECT id, event_type, entity_type, entity_id, title, body, delivery_status,
                              acknowledged_at, created_at
                       FROM clinical_notifications WHERE {where}
                       ORDER BY created_at DESC LIMIT %s""", tuple(params + [limit]))


def acknowledge_notification(conn, ctx: Dict[str, Any], notification_id: int) -> None:
    q1(conn, """UPDATE clinical_notifications SET acknowledged_at = now(), delivery_status='acknowledged'
                WHERE id = %s AND recipient_user_id = %s::uuid RETURNING id""",
       (notification_id, ctx["user_id"]))


# ─── Financial sub-ledger (the module's own books, entity 'CLF') ─────────────
def _clf(ctx: Dict[str, Any]) -> str:
    clf = ctx.get("clf_entity_id")
    if not clf:
        raise HTTPException(status_code=409, detail="Clinical Follow-up books are not set up yet (ask finance to set up the module's company).")
    return clf


def record_charge(conn, ctx: Dict[str, Any], episode_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """Raise a service charge against an episode, in the module's OWN books (CLF) — never Royan's or Scancare's."""
    e = _scoped_episode(conn, ctx, episode_id)
    org, fac, actor = ctx["organisation_id"], ctx["facility_id"], ctx["user_id"]
    qty = float(data.get("quantity") or 1)
    unit = float(data.get("unit_amount") if data.get("unit_amount") is not None else data.get("amount") or 0)
    amount = round(qty * unit, 2) if data.get("amount") is None else round(float(data["amount"]), 2)
    if not (data.get("description") or "").strip():
        raise HTTPException(status_code=422, detail="description is required")
    row = q1(conn, """INSERT INTO clinical_service_charges
                (organisation_id, facility_id, legal_entity_id, patient_id, episode_id, investigation_id,
                 service_code, description, quantity, unit_amount, amount, status, charged_by)
                VALUES (%s,%s,%s::uuid,%s,%s,%s,%s,%s,%s,%s,%s,'billed',%s::uuid) RETURNING id""",
             (org, fac, _clf(ctx), e["patient_id"], episode_id, data.get("investigation_id"),
              data.get("service_code"), data["description"].strip(), qty, unit, amount, actor))
    audit(conn, actor_user_id=actor, action="charge.create", entity_type="episode", entity_id=episode_id,
          organisation_id=org, facility_id=fac, change={"charge_id": row["id"], "amount": amount, "entity": "CLF"})
    return {"id": row["id"], "amount": amount, "status": "billed"}


def list_charges(conn, ctx: Dict[str, Any], *, episode_id: Optional[int] = None, status: str = "",
                 limit: int = 100, offset: int = 0) -> Dict[str, Any]:
    where = "organisation_id=%s AND facility_id=%s"
    params: list = [ctx["organisation_id"], ctx["facility_id"]]
    if episode_id:
        where += " AND episode_id=%s"; params.append(episode_id)
    if status.strip():
        where += " AND status=%s"; params.append(status.strip())
    rows = q(conn, f"""SELECT c.id, c.description, c.service_code, c.quantity, c.unit_amount, c.amount, c.amount_paid,
                              c.status, c.currency, c.episode_id, c.investigation_id, c.charged_at,
                              trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name, p.mrn
                       FROM clinical_service_charges c JOIN royan_patients p ON p.id=c.patient_id
                       WHERE {where} ORDER BY c.charged_at DESC LIMIT %s OFFSET %s""", tuple(params + [limit, offset]))
    return {"charges": rows}


def finance_summary(conn, ctx: Dict[str, Any]) -> Dict[str, Any]:
    """The module's own money at a glance — all in the CLF books, separate from RHL/SCN."""
    r = q1(conn, """SELECT
            COALESCE(SUM(amount) FILTER (WHERE status <> 'void'), 0)                        AS billed,
            COALESCE(SUM(amount_paid) FILTER (WHERE status <> 'void'), 0)                    AS paid,
            COALESCE(SUM(amount - amount_paid) FILTER (WHERE status IN ('billed','part_paid')), 0) AS outstanding,
            COUNT(*) FILTER (WHERE status IN ('billed','part_paid'))                         AS open_charges
        FROM clinical_service_charges WHERE organisation_id=%s AND facility_id=%s""",
             (ctx["organisation_id"], ctx["facility_id"]))
    return {"entity": "CLF", **{k: float(v or 0) if k != "open_charges" else int(v or 0) for k, v in (r or {}).items()}}


def post_charges_to_ledger(conn, ctx: Dict[str, Any]) -> Dict[str, Any]:
    """The explicit, auditable contract: post this tenant's unposted billed charges into the module's OWN books
    (the CLF entity) as proper AR sales invoices — each patient becomes a customer in the CLF subledger, so the
    charge shows on their statement and in CLF's receivables/aging, not just as a raw journal. One invoice per
    charge, idempotent (posted_invoice_id guard + per-charge source link). Runs as the normal DB role (finance),
    NOT the RLS clinical_app role; the tenant is filtered explicitly here."""
    from src.fin.context import system_context
    from src.fin import sales
    clf = ctx.get("clf_entity_id")
    if not clf:
        raise HTTPException(status_code=409, detail="Clinical Follow-up books are not set up (run Set up books first).")
    charges = q(conn, """SELECT c.id, c.patient_id, c.amount, c.description, c.episode_id
                         FROM clinical_service_charges c
                         WHERE c.organisation_id=%s AND c.facility_id=%s AND c.status IN ('billed','part_paid')
                               AND c.posted_invoice_id IS NULL AND c.amount > 0 ORDER BY c.id""",
                (ctx["organisation_id"], ctx["facility_id"]))
    sys_ctx = system_context(conn, entity_id=str(clf), actor=ctx.get("user_id") or "clinical-followup")
    posted, total = 0, 0.0
    for c in charges:
        amount = float(c["amount"])
        cust = sales.ensure_patient_customer(conn, c["patient_id"], actor=sys_ctx.actor_id)
        inv = sales.create_invoice(conn, sys_ctx, {
            "customer_id": cust, "invoice_date": dt.date.today(),
            "reference": f"CLF-CHG-{c['id']}", "notes": f"Clinical Follow-up episode {c['episode_id']}",
            "lines": [{"line_type": "SERVICE", "description": c["description"], "quantity": 1, "unit_price": amount}],
        }, source_type="MANUAL", source_id=str(c["id"]))
        posted_inv = sales.post_invoice(conn, sys_ctx, inv["id"], override_credit=True,
                                        override_reason="Clinical Follow-up service charge")
        q1(conn, "UPDATE clinical_service_charges SET posted_invoice_id=%s, posted_journal_id=%s, updated_at=now() WHERE id=%s RETURNING id",
           (inv["id"], posted_inv.get("journal_id"), c["id"]))
        audit(conn, actor_user_id=ctx.get("user_id"), action="charge.post_to_ledger", entity_type="charge", entity_id=c["id"],
              organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"],
              change={"invoice_id": str(inv["id"]), "amount": amount})
        posted += 1; total += amount
    return {"posted": posted, "total": round(total, 2), "entity": "CLF"}


def _clf_bank(conn, entity_id: str, method: str) -> str:
    """Resolve the CLF cash/bank account for a receipt by payment method (cash→main cashier, card→POS, else bank)."""
    code = {"cash": "10100", "card": "10200", "pos": "10200", "transfer": "10300", "cheque": "10300"}.get((method or "").lower(), "10100")
    row = q1(conn, """SELECT b.id FROM fin_bank_accounts b JOIN fin_accounts a ON a.id=b.gl_account_id
                      WHERE b.legal_entity_id=%s AND a.code=%s AND b.status='ACTIVE' LIMIT 1""", (entity_id, code))
    if not row:
        row = q1(conn, "SELECT id FROM fin_bank_accounts WHERE legal_entity_id=%s AND status='ACTIVE' ORDER BY id LIMIT 1", (entity_id,))
    if not row:
        raise HTTPException(status_code=409, detail="No cash/bank account is set up in the CLF books.")
    return str(row["id"])


def record_payment(conn, ctx: Dict[str, Any], data: Dict[str, Any]) -> Dict[str, Any]:
    """Record a patient payment in the module's own books (CLF): a receipt allocated, oldest first, to that patient's
    posted open charges. Keeps the clinical sub-ledger (amount_paid/status) and the CLF AR in step."""
    from src.fin.context import system_context
    from src.fin import sales
    clf = ctx.get("clf_entity_id")
    if not clf:
        raise HTTPException(status_code=409, detail="Clinical Follow-up books are not set up.")
    patient_id = int(data["patient_id"]); amount = round(float(data.get("amount") or 0), 2)
    method = (data.get("method") or "cash").lower()
    if amount <= 0:
        raise HTTPException(status_code=422, detail="Payment amount must be positive")
    open_charges = q(conn, """SELECT id, amount, amount_paid, posted_invoice_id FROM clinical_service_charges
                              WHERE organisation_id=%s AND facility_id=%s AND patient_id=%s
                                    AND status IN ('billed','part_paid') AND posted_invoice_id IS NOT NULL
                              ORDER BY charged_at, id""", (ctx["organisation_id"], ctx["facility_id"], patient_id))
    if not open_charges:
        raise HTTPException(status_code=409, detail="This patient has no posted open charges to pay. Post charges to the books first.")
    sys_ctx = system_context(conn, entity_id=str(clf), actor=ctx.get("user_id") or "clinical-followup")
    cust = sales.ensure_patient_customer(conn, patient_id, actor=sys_ctx.actor_id)
    bank = _clf_bank(conn, str(clf), method)
    # Allocate oldest-first across the patient's open invoices, and mirror onto the clinical charges.
    remaining = amount; allocations = []; charge_updates = []
    for c in open_charges:
        if remaining <= 0:
            break
        outstanding = round(float(c["amount"]) - float(c["amount_paid"]), 2)
        if outstanding <= 0:
            continue
        pay = min(remaining, outstanding)
        allocations.append({"invoice_id": str(c["posted_invoice_id"]), "amount": pay})
        charge_updates.append((c["id"], round(float(c["amount_paid"]) + pay, 2), float(c["amount"])))
        remaining = round(remaining - pay, 2)
    receipt = sales.create_receipt(conn, sys_ctx, {
        "customer_id": cust, "method": {"card": "POS"}.get(method, method).upper(), "bank_account_id": bank, "receipt_date": dt.date.today(),
        "amount": amount, "reference": data.get("reference"), "notes": "Clinical Follow-up payment",
        "allocations": allocations,
    })
    for cid, new_paid, chg_total in charge_updates:
        status = "paid" if new_paid >= chg_total - 0.005 else "part_paid"
        q1(conn, "UPDATE clinical_service_charges SET amount_paid=%s, status=%s, updated_at=now() WHERE id=%s RETURNING id",
           (new_paid, status, cid))
    audit(conn, actor_user_id=ctx.get("user_id"), action="payment.record", entity_type="charge",
          organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"],
          change={"patient_id": patient_id, "amount": amount, "receipt": receipt.get("receipt_number"), "unallocated": remaining})
    return {"receipt_number": receipt.get("receipt_number"), "amount": amount, "allocated": round(amount - remaining, 2)}


def sweep_stent_reminders() -> Dict[str, int]:
    """Run stent reminders for every active clinical facility — the daily background job's entry point. Each
    facility runs in its own tenant-scoped transaction."""
    from src.services import clinical_access as access
    with tx() as conn:
        facilities = q(conn, "SELECT organisation_id, id AS facility_id FROM clinical_facilities WHERE status='active'")
    facs, total = 0, 0
    for f in facilities:
        ctx = {"organisation_id": f["organisation_id"], "facility_id": f["facility_id"], "user_id": None}
        try:
            with access.scoped_tx(ctx) as conn:
                out = run_stent_reminders(conn, ctx)
            facs += 1; total += out.get("notifications_created", 0)
        except Exception:
            logger.exception("stent reminders failed for facility %s", f["facility_id"])
    return {"facilities": facs, "notifications_created": total}


def void_charge(conn, ctx: Dict[str, Any], charge_id: int, reason: str) -> None:
    row = q1(conn, """UPDATE clinical_service_charges SET status='void', void_reason=%s, updated_at=now(), version=version+1
                      WHERE id=%s AND organisation_id=%s AND facility_id=%s AND status<>'void' RETURNING id""",
             (reason, charge_id, ctx["organisation_id"], ctx["facility_id"]))
    if not row:
        raise HTTPException(status_code=404, detail="Charge not found")
    audit(conn, actor_user_id=ctx["user_id"], action="charge.void", entity_type="charge", entity_id=charge_id,
          organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"], change={"reason": reason})


# ─── Phase 3: episode lifecycle (review, contact, override, waive, reassign) ──
REVIEW_OUTCOMES = {"contact_patient", "no_action", "repeat_test", "refer", "close", "other"}
CONTACT_METHODS = {"phone", "sms", "whatsapp", "email", "in_person", "other"}
CONTACT_OUTCOMES = {"reached", "no_answer", "wrong_number", "callback_requested", "declined", "other"}


def _set_status(conn, episode_id: int, status: str, *, closed: bool = False) -> None:
    q1(conn, f"""UPDATE clinical_followup_episodes SET status=%s, updated_at=now(), version=version+1
                 {', closed_at=now()' if closed else ''} WHERE id=%s RETURNING id""", (status, episode_id))


def review_episode(conn, ctx: Dict[str, Any], episode_id: int, outcome: str, notes: str = "") -> Dict[str, Any]:
    """A doctor's review of a ready episode. contact_patient → awaiting_contact; close/no_action → completed; the
    rest are recorded without moving the episode."""
    e = _scoped_episode(conn, ctx, episode_id)
    outcome = (outcome or "").lower()
    if outcome not in REVIEW_OUTCOMES:
        raise HTTPException(status_code=422, detail=f"Unknown review outcome '{outcome}'")
    q1(conn, """INSERT INTO clinical_doctor_reviews (episode_id, organisation_id, facility_id, reviewed_by, outcome, notes)
                VALUES (%s,%s,%s,%s::uuid,%s,%s) RETURNING id""",
       (episode_id, ctx["organisation_id"], ctx["facility_id"], ctx["user_id"], outcome, notes or None))
    new_status = e["status"]
    if outcome == "contact_patient":
        new_status = "awaiting_contact"; _set_status(conn, episode_id, new_status)
    elif outcome in ("close", "no_action"):
        new_status = "completed"; _set_status(conn, episode_id, new_status, closed=True)
    audit(conn, actor_user_id=ctx["user_id"], action="episode.review", entity_type="episode", entity_id=episode_id,
          organisation_id=e["organisation_id"], facility_id=e["facility_id"], change={"outcome": outcome, "from": e["status"], "to": new_status})
    return get_episode(conn, ctx, episode_id)


def log_contact(conn, ctx: Dict[str, Any], episode_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """Record a contact attempt (whether or not the patient was reached). The episode moves to 'contacted' only when
    the outcome is 'reached'; every other outcome keeps it in the contact queue with the attempt on record."""
    e = _scoped_episode(conn, ctx, episode_id)
    method = (data.get("method") or "").lower(); outcome = (data.get("outcome") or "").lower()
    if method not in CONTACT_METHODS:
        raise HTTPException(status_code=422, detail="Unknown contact method")
    if outcome not in CONTACT_OUTCOMES:
        raise HTTPException(status_code=422, detail="Unknown contact outcome")
    q1(conn, """INSERT INTO clinical_contact_attempts (episode_id, organisation_id, facility_id, patient_id, method,
                 outcome, notes, next_action_at, attempted_by)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::uuid) RETURNING id""",
       (episode_id, e["organisation_id"], e["facility_id"], e["patient_id"], method, outcome,
        data.get("notes"), data.get("next_action_at"), ctx["user_id"]))
    moved = False
    if outcome == "reached" and e["status"] in ("awaiting_contact", "ready_for_review", "waiting_for_results"):
        _set_status(conn, episode_id, "contacted"); moved = True
    audit(conn, actor_user_id=ctx["user_id"], action="episode.contact", entity_type="episode", entity_id=episode_id,
          organisation_id=e["organisation_id"], facility_id=e["facility_id"], change={"method": method, "outcome": outcome, "reached": moved})
    return get_episode(conn, ctx, episode_id)


def early_contact_override(conn, ctx: Dict[str, Any], episode_id: int, reason: str) -> Dict[str, Any]:
    """Authorised exception: contact the patient before all results are final. Records the reason and a snapshot of
    the still-outstanding tests, moves the episode to awaiting_contact, and does NOT change any test's status."""
    import json
    e = _scoped_episode(conn, ctx, episode_id)
    if e["status"] not in ("waiting_for_results", "draft"):
        raise HTTPException(status_code=409, detail="Early contact only applies while the episode is still waiting for results")
    if not (reason or "").strip():
        raise HTTPException(status_code=422, detail="A reason is required for an early-contact override")
    invs = q(conn, """SELECT i.id AS investigation_id, i.test_name, i.status
                      FROM clinical_episode_investigations ei JOIN clinical_investigations i ON i.id=ei.investigation_id
                      WHERE ei.episode_id=%s AND ei.membership_status='active' AND ei.required_for_readiness
                            AND i.status<>'finalised'""", (episode_id,))
    q1(conn, """INSERT INTO clinical_contact_overrides (episode_id, organisation_id, facility_id, authorised_by, reason, outstanding_snapshot)
                VALUES (%s,%s,%s,%s::uuid,%s,%s::jsonb) RETURNING id""",
       (episode_id, e["organisation_id"], e["facility_id"], ctx["user_id"], reason.strip(), json.dumps(invs)))
    _set_status(conn, episode_id, "awaiting_contact")
    audit(conn, actor_user_id=ctx["user_id"], action="episode.early_override", entity_type="episode", entity_id=episode_id,
          organisation_id=e["organisation_id"], facility_id=e["facility_id"], change={"reason": reason, "outstanding": [i["test_name"] for i in invs]})
    return get_episode(conn, ctx, episode_id)


def complete_episode(conn, ctx: Dict[str, Any], episode_id: int, reason: str = "") -> Dict[str, Any]:
    e = _scoped_episode(conn, ctx, episode_id)
    _set_status(conn, episode_id, "completed", closed=True)
    audit(conn, actor_user_id=ctx["user_id"], action="episode.complete", entity_type="episode", entity_id=episode_id,
          organisation_id=e["organisation_id"], facility_id=e["facility_id"], change={"from": e["status"], "reason": reason})
    return get_episode(conn, ctx, episode_id)


def set_investigation_requirement(conn, ctx: Dict[str, Any], episode_id: int, investigation_id: int, *,
                                  membership_status: str, reason: str) -> Dict[str, Any]:
    """Waive or cancel a required investigation (or restore it to active). Preserves the row and its history; a
    waived/cancelled test no longer blocks readiness but stays visible with its reason."""
    membership_status = (membership_status or "").lower()
    if membership_status not in ("active", "waived", "cancelled"):
        raise HTTPException(status_code=422, detail="membership_status must be active, waived or cancelled")
    if membership_status != "active" and not (reason or "").strip():
        raise HTTPException(status_code=422, detail="A reason is required to waive or cancel an investigation")
    e = _scoped_episode(conn, ctx, episode_id)
    row = q1(conn, """UPDATE clinical_episode_investigations SET membership_status=%s, reason=%s,
                       decided_by=%s::uuid, decided_at=now()
                      WHERE episode_id=%s AND investigation_id=%s RETURNING id""",
             (membership_status, reason or None, ctx["user_id"], episode_id, investigation_id))
    if not row:
        raise HTTPException(status_code=404, detail="Investigation not on this episode")
    audit(conn, actor_user_id=ctx["user_id"], action="investigation.requirement", entity_type="investigation",
          entity_id=investigation_id, organisation_id=e["organisation_id"], facility_id=e["facility_id"],
          change={"episode_id": episode_id, "membership_status": membership_status, "reason": reason})
    recompute_readiness(conn, ctx, episode_id)
    return get_episode(conn, ctx, episode_id)


# ─── Phase 4: ureteral stent registry ────────────────────────────────────────
STENT_SIDES = {"left", "right", "bilateral"}
DUE_SOON_DAYS = 14   # reminder window (clinical sign-off pending per Think-agent #4)

_STENT_SELECT = """
    SELECT s.id AS stent_id, s.patient_id, s.side, s.stent_type, s.description, s.manufacturer, s.size_fr,
           s.length_mm, s.inserted_at, s.planned_removal_at, s.removed_at, s.status, s.responsible_team,
           s.responsible_user_id::text AS responsible_user_id, s.replaced_by_stent_id, s.notes,
           trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name, p.mrn,
           CASE WHEN s.status <> 'in_situ'                       THEN s.status
                WHEN s.planned_removal_at IS NULL                THEN 'in_situ'
                WHEN s.planned_removal_at < current_date         THEN 'overdue'
                WHEN s.planned_removal_at < current_date + %s     THEN 'due_soon'
                ELSE 'in_situ' END AS due_state
    FROM clinical_stents s JOIN royan_patients p ON p.id = s.patient_id
"""


def create_stent(conn, ctx: Dict[str, Any], data: Dict[str, Any]) -> Dict[str, Any]:
    org, fac, actor = ctx["organisation_id"], ctx["facility_id"], ctx["user_id"]
    side = (data.get("side") or "").lower()
    if side not in STENT_SIDES:
        raise HTTPException(status_code=422, detail="side must be left, right or bilateral")
    if not data.get("inserted_at"):
        raise HTTPException(status_code=422, detail="inserted_at (insertion date) is required")
    _patient(conn, int(data["patient_id"]))
    row = q1(conn, """INSERT INTO clinical_stents
                (organisation_id, facility_id, patient_id, encounter_id, side, stent_type, description, manufacturer,
                 size_fr, length_mm, inserted_by, inserted_at, planned_removal_at, responsible_user_id, responsible_team, notes)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::uuid,%s,%s,%s,%s,%s) RETURNING id""",
             (org, fac, int(data["patient_id"]), data.get("encounter_id"), side, data.get("stent_type"),
              data.get("description"), data.get("manufacturer"), data.get("size_fr"), data.get("length_mm"),
              actor, data["inserted_at"], data.get("planned_removal_at"),
              data.get("responsible_user_id"), data.get("responsible_team"), data.get("notes")))
    q1(conn, """INSERT INTO clinical_stent_events (stent_id, event_type, performed_by, detail)
                VALUES (%s,'inserted',%s::uuid,%s) RETURNING id""", (row["id"], actor, data.get("notes")))
    audit(conn, actor_user_id=actor, action="stent.insert", entity_type="stent", entity_id=row["id"],
          organisation_id=org, facility_id=fac, change={"patient_id": data.get("patient_id"), "side": side})
    return get_stent(conn, ctx, row["id"])


def list_stents(conn, ctx: Dict[str, Any], *, filter: str = "in_situ", patient_id: Optional[int] = None) -> Dict[str, Any]:
    where = "s.organisation_id=%s AND s.facility_id=%s"
    params: list = [DUE_SOON_DAYS, ctx["organisation_id"], ctx["facility_id"]]
    if patient_id:
        where += " AND s.patient_id=%s"; params.append(patient_id)
    if filter == "due_today":
        where += " AND s.status='in_situ' AND s.planned_removal_at = current_date"
    elif filter == "overdue":
        where += " AND s.status='in_situ' AND s.planned_removal_at < current_date"
    elif filter == "due_soon":
        where += " AND s.status='in_situ' AND s.planned_removal_at >= current_date AND s.planned_removal_at < current_date + %s"; params.append(DUE_SOON_DAYS)
    elif filter == "in_situ":
        where += " AND s.status='in_situ'"
    elif filter == "removed":
        where += " AND s.status IN ('removed','exchanged')"
    # 'all' → no extra filter
    rows = q(conn, f"{_STENT_SELECT} WHERE {where} ORDER BY s.planned_removal_at NULLS LAST, s.inserted_at DESC", tuple(params))
    return {"stents": rows, "filter": filter}


def stent_counts(conn, ctx: Dict[str, Any]) -> Dict[str, int]:
    r = q1(conn, """SELECT
            COUNT(*) FILTER (WHERE status='in_situ') AS in_situ,
            COUNT(*) FILTER (WHERE status='in_situ' AND planned_removal_at < current_date) AS overdue,
            COUNT(*) FILTER (WHERE status='in_situ' AND planned_removal_at >= current_date AND planned_removal_at < current_date + %s) AS due_soon
        FROM clinical_stents WHERE organisation_id=%s AND facility_id=%s""",
             (DUE_SOON_DAYS, ctx["organisation_id"], ctx["facility_id"]))
    return {k: int(v or 0) for k, v in (r or {}).items()}


def get_stent(conn, ctx: Dict[str, Any], stent_id: int) -> Dict[str, Any]:
    s = q1(conn, f"{_STENT_SELECT} WHERE s.id=%s AND s.organisation_id=%s AND s.facility_id=%s",
           (DUE_SOON_DAYS, stent_id, ctx["organisation_id"], ctx["facility_id"]))
    if not s:
        raise HTTPException(status_code=404, detail="Stent not found")
    events = q(conn, """SELECT id, event_type, performed_by::text AS performed_by, performed_at, detail
                        FROM clinical_stent_events WHERE stent_id=%s ORDER BY performed_at DESC""", (stent_id,))
    return {"stent": s, "events": events}


def update_stent(conn, ctx: Dict[str, Any], stent_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    s = q1(conn, "SELECT * FROM clinical_stents WHERE id=%s AND organisation_id=%s AND facility_id=%s",
           (stent_id, ctx["organisation_id"], ctx["facility_id"]))
    if not s:
        raise HTTPException(status_code=404, detail="Stent not found")
    fields = {k: data[k] for k in ("planned_removal_at", "responsible_user_id", "responsible_team", "notes", "stent_type", "description") if k in data}
    if fields:
        sets = ", ".join(f"{k}=%s" for k in fields)
        q1(conn, f"UPDATE clinical_stents SET {sets}, updated_at=now(), version=version+1 WHERE id=%s RETURNING id", list(fields.values()) + [stent_id])
    q1(conn, """INSERT INTO clinical_stent_events (stent_id, event_type, performed_by, detail)
                VALUES (%s,'adjusted',%s::uuid,%s) RETURNING id""", (stent_id, ctx["user_id"], data.get("detail")))
    audit(conn, actor_user_id=ctx["user_id"], action="stent.adjust", entity_type="stent", entity_id=stent_id,
          organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"], change=fields)
    return get_stent(conn, ctx, stent_id)


def remove_stent(conn, ctx: Dict[str, Any], stent_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """A stent is never marked removed without recording who confirmed it and when."""
    s = q1(conn, "SELECT * FROM clinical_stents WHERE id=%s AND organisation_id=%s AND facility_id=%s AND status='in_situ'",
           (stent_id, ctx["organisation_id"], ctx["facility_id"]))
    if not s:
        raise HTTPException(status_code=404, detail="Stent not found or not in situ")
    removed_at = data.get("removed_at")
    if not removed_at:
        raise HTTPException(status_code=422, detail="removed_at (date it was removed) is required")
    q1(conn, """UPDATE clinical_stents SET status='removed', removed_at=%s, removed_by=%s::uuid, updated_at=now(), version=version+1
                WHERE id=%s RETURNING id""", (removed_at, ctx["user_id"], stent_id))
    q1(conn, """INSERT INTO clinical_stent_events (stent_id, event_type, performed_by, detail)
                VALUES (%s,'removed',%s::uuid,%s) RETURNING id""", (stent_id, ctx["user_id"], data.get("detail")))
    audit(conn, actor_user_id=ctx["user_id"], action="stent.remove", entity_type="stent", entity_id=stent_id,
          organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"], change={"removed_at": removed_at})
    return get_stent(conn, ctx, stent_id)


def exchange_stent(conn, ctx: Dict[str, Any], stent_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    """Exchange: the old stent is kept (status 'exchanged', with its full history) and a NEW stent is created and
    linked to it — the previous record is never overwritten by the replacement."""
    old = q1(conn, "SELECT * FROM clinical_stents WHERE id=%s AND organisation_id=%s AND facility_id=%s AND status='in_situ'",
             (stent_id, ctx["organisation_id"], ctx["facility_id"]))
    if not old:
        raise HTTPException(status_code=404, detail="Stent not found or not in situ")
    new_data = {**data, "patient_id": old["patient_id"], "side": data.get("side") or old["side"],
                "encounter_id": data.get("encounter_id") or old.get("encounter_id")}
    new = create_stent(conn, ctx, new_data)
    new_id = new["stent"]["stent_id"]
    q1(conn, """UPDATE clinical_stents SET status='exchanged', removed_at=%s, removed_by=%s::uuid,
                 replaced_by_stent_id=%s, updated_at=now(), version=version+1 WHERE id=%s RETURNING id""",
       (data.get("inserted_at"), ctx["user_id"], new_id, stent_id))
    q1(conn, """INSERT INTO clinical_stent_events (stent_id, event_type, performed_by, detail)
                VALUES (%s,'exchanged',%s::uuid,%s) RETURNING id""", (stent_id, ctx["user_id"], f"Exchanged for stent #{new_id}"))
    audit(conn, actor_user_id=ctx["user_id"], action="stent.exchange", entity_type="stent", entity_id=stent_id,
          organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"], change={"new_stent_id": new_id})
    return get_stent(conn, ctx, new_id)


def get_settings(conn, ctx: Dict[str, Any]) -> Dict[str, Any]:
    """The module's per-facility settings (reminder schedule, sign-off, channels), creating a default row if none."""
    s = q1(conn, """SELECT stent_reminder_days_before, stent_overdue_daily, stent_due_soon_window,
                           reminders_approved_by::text AS reminders_approved_by, reminders_approved_at, external_channels
                    FROM clinical_module_settings WHERE organisation_id=%s AND facility_id=%s""",
           (ctx["organisation_id"], ctx["facility_id"]))
    if not s:
        q1(conn, "INSERT INTO clinical_module_settings (organisation_id, facility_id) VALUES (%s,%s) ON CONFLICT DO NOTHING RETURNING id",
           (ctx["organisation_id"], ctx["facility_id"]))
        return get_settings(conn, ctx)
    return s


def update_settings(conn, ctx: Dict[str, Any], data: Dict[str, Any]) -> Dict[str, Any]:
    get_settings(conn, ctx)  # ensure a row exists
    fields: Dict[str, Any] = {}
    if "stent_reminder_days_before" in data and data["stent_reminder_days_before"] is not None:
        fields["stent_reminder_days_before"] = sorted({int(x) for x in data["stent_reminder_days_before"] if int(x) >= 0}, reverse=True)
    if "stent_overdue_daily" in data and data["stent_overdue_daily"] is not None:
        fields["stent_overdue_daily"] = bool(data["stent_overdue_daily"])
    if "stent_due_soon_window" in data and data["stent_due_soon_window"] is not None:
        fields["stent_due_soon_window"] = max(1, int(data["stent_due_soon_window"]))
    if "external_channels" in data and data["external_channels"] is not None:
        fields["external_channels"] = [c for c in data["external_channels"] if c in ("whatsapp", "email")]
    if data.get("approve_reminders"):
        fields["reminders_approved_by"] = ctx["user_id"]; fields["reminders_approved_at"] = dt.datetime.now(dt.timezone.utc)
    if fields:
        sets = ", ".join(f"{k}=%s::uuid" if k == "reminders_approved_by" else f"{k}=%s" for k in fields)
        vals = [list(v) if isinstance(v, list) else v for v in fields.values()]
        q1(conn, f"UPDATE clinical_module_settings SET {sets}, updated_by=%s::uuid, updated_at=now() WHERE organisation_id=%s AND facility_id=%s RETURNING id",
           vals + [ctx["user_id"], ctx["organisation_id"], ctx["facility_id"]])
        audit(conn, actor_user_id=ctx["user_id"], action="settings.update", entity_type="settings",
              organisation_id=ctx["organisation_id"], facility_id=ctx["facility_id"], change=fields)
    return get_settings(conn, ctx)


def run_stent_reminders(conn, ctx: Dict[str, Any]) -> Dict[str, Any]:
    """Raise reminders for in-situ stents per the facility's configured schedule: alert at each 'days before'
    offset, then overdue (daily if configured). Idempotent via the dedupe_key + unique constraint. In-app always;
    WhatsApp too when the facility has enabled it and the patient has a phone (best-effort)."""
    settings = get_settings(conn, ctx)
    days_before = set(int(x) for x in (settings.get("stent_reminder_days_before") or [14, 7, 1]))
    overdue_daily = bool(settings.get("stent_overdue_daily", True))
    channels = set(settings.get("external_channels") or [])
    today = dt.date.today()
    rows = q(conn, """SELECT s.id, s.responsible_user_id::text AS rid, s.planned_removal_at, p.phone, p.mrn,
                             trim(concat_ws(' ', p.first_name, p.last_name)) AS name
                      FROM clinical_stents s JOIN royan_patients p ON p.id=s.patient_id
                      WHERE s.organisation_id=%s AND s.facility_id=%s AND s.status='in_situ'
                            AND s.responsible_user_id IS NOT NULL AND s.planned_removal_at IS NOT NULL""",
             (ctx["organisation_id"], ctx["facility_id"]))
    checked = made = sent = 0
    for s in rows:
        days_until = (s["planned_removal_at"] - today).days
        if days_until < 0:
            if not overdue_daily and days_until < -1:
                continue
            event, dedupe, word = "stent_overdue", (f"overdue:{today.isoformat()}" if overdue_daily else "overdue:once"), "OVERDUE"
        elif days_until == 0:
            event, dedupe, word = "stent_due_soon", "due:0", "due today"
        elif days_until in days_before:
            event, dedupe, word = "stent_due_soon", f"due:{days_until}", f"due in {days_until} day(s)"
        else:
            continue
        checked += 1
        title = f"Stent {word} — {s['name']} ({s['mrn']})"
        body = f"Planned removal {s['planned_removal_at']}."
        r = q1(conn, """INSERT INTO clinical_notifications
                    (organisation_id, facility_id, recipient_user_id, event_type, entity_type, entity_id, title, body, dedupe_key)
                    VALUES (%s,%s,%s::uuid,%s,'stent',%s,%s,%s,%s)
                    ON CONFLICT (recipient_user_id, event_type, entity_type, entity_id, dedupe_key) DO NOTHING RETURNING id""",
                 (ctx["organisation_id"], ctx["facility_id"], s["rid"], event, s["id"], title, body, dedupe))
        if not r:
            continue
        made += 1
        if "whatsapp" in channels and (s.get("phone") or "").strip():
            try:
                from src.services.messaging import send_whatsapp
                send_whatsapp(s["phone"].strip(), f"{title}. {body}")
                q1(conn, "UPDATE clinical_notifications SET delivery_status='sent', sent_at=now() WHERE id=%s RETURNING id", (r["id"],))
                sent += 1
            except Exception:
                logger.exception("stent reminder whatsapp failed for stent %s", s["id"])
    return {"checked": checked, "notifications_created": made, "external_sent": sent}


def reassign_episode(conn, ctx: Dict[str, Any], episode_id: int, *, owner_user_id: Optional[str],
                     owner_team: Optional[str], reason: str) -> Dict[str, Any]:
    """Hand an episode to another clinician or the follow-up team. The previous owner, the actor and the reason are
    kept in the audit trail (the reassignment history)."""
    e = _scoped_episode(conn, ctx, episode_id)
    q1(conn, """UPDATE clinical_followup_episodes SET owner_user_id=%s, owner_team=%s, updated_at=now(), version=version+1
                WHERE id=%s RETURNING id""",
       (owner_user_id or None, owner_team or None, episode_id))
    audit(conn, actor_user_id=ctx["user_id"], action="episode.reassign", entity_type="episode", entity_id=episode_id,
          organisation_id=e["organisation_id"], facility_id=e["facility_id"],
          change={"from_owner": str(e.get("owner_user_id")), "from_team": e.get("owner_team"),
                  "to_owner": owner_user_id, "to_team": owner_team, "reason": reason})
    return get_episode(conn, ctx, episode_id)
