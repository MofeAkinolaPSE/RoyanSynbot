"""Clinical queue and encounter workflow router."""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from src.constants import (
    ENCOUNTER_STATUS_ALLOWED,
    ENCOUNTER_STATUS_TRANSITIONS,
    ENCOUNTER_TYPES,
    HOSPITAL_DEPARTMENTS,
    TABLE_APPOINTMENTS,
    TABLE_BILLING,
    TABLE_DISPENSING,
    TABLE_ENCOUNTER_NOTES,
    TABLE_ENCOUNTERS,
    TABLE_HMOS,
    TABLE_LAB_ORDERS,
    TABLE_PATIENT_INSURANCE,
    TABLE_ADMISSION_REQUESTS,
    TABLE_INPATIENT_BILL_LINES,
    TABLE_WARDS,
    TABLE_BEDS,
    TABLE_ROOM_ASSIGNMENTS,
    TABLE_LAB_RESULTS,
    TABLE_NOTE_ADDENDA,
    TABLE_NOTE_TITLES,
    TABLE_PATIENTS,
    TABLE_PAYMENTS,
    TABLE_PRESCRIPTIONS,
    TABLE_RADIOLOGY_ORDERS,
    TABLE_STAFF,
    PRESENCE_STALE_SECONDS,
    TABLE_VITALS,
    TRIAGE_LEVELS,
)
from src.cache import invalidate_cache_tags
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt
from src.services.patient_context import invalidate_patient_context
from src.services.hospital_ops import queue_start
from src.services.realtime import realtime_hub
from src.services.signatures import attach_signatures

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/queue", tags=["Clinical Queue"])

# Department → short queue prefix mapping
_DEPT_PREFIX: dict[str, str] = {
    "OPD": "OPD",
    "A&E": "AE",
    "Maternity": "MAT",
    "Surgery": "SUR",
    "Inpatient Ward": "IPD",
    "Laboratory & Diagnostics": "LAB",
    "Pharmacy": "PHM",
    "Billing & Finance": "BIL",
    "Administration": "ADM",
    "Maintenance & Facilities": "MNT",
}


# Visits for a test only: no vitals, no doctor (see open_encounter_for_patient and POST /queue/service-visit).
SERVICE_ONLY_PURPOSES = ("lab", "scan", "investigation", "pharmacy")


class ExtraCharge(BaseModel):
    """Item 2.4: a charge the desk types in - a visiting consultant's fee, or a procedure done by an outside team."""
    kind: str = "visiting_consultant"          # visiting_consultant | outside_procedure | other
    description: str = Field(..., min_length=3, max_length=200)
    amount: float = Field(..., gt=0)


class EncounterCreate(BaseModel):
    patient_id: int | str
    encounter_type: str = "outpatient"
    department: Optional[str] = "OPD"
    chief_complaint: Optional[str] = None
    registered_by: Optional[str] = None
    # Chosen by front desk at registration. A patient WITH cover may still elect
    # to pay privately, so this is a decision, not something to re-derive from
    # the patient record on every read.
    payer_type: Optional[str] = None            # private | hmo | staff (RHS - Royan Hospital Staff)
    membership_id: Optional[str] = None
    payer_hmo_id: Optional[int] = None          # staff visits: which staff scheme (default: the patient's own, else ROYAN STAFF)
    # What the desk decided at check-in: how urgent the patient looked, and - when the patient is
    # going straight to a doctor - which doctor (royan_staff.id) and room. The doctor's dashboard
    # lists the patient from that moment.
    priority: Optional[str] = None
    doctor_id: Optional[str] = None
    consulting_room: Optional[str] = None
    # Stage billing: the front desk bills registration (new patients) and the consultation before the patient
    # sees the doctor. The specialty / first visit vs follow-up are pre-filled (front-desk-quote) and can be changed.
    consultation_specialty: Optional[str] = None
    visit_kind: Optional[str] = None            # initial | follow_up | review | other (nothing charged)
    # What the patient came for (royan_visit_purposes: consultation, specialist, antenatal, immunisation, procedure,
    # dressing, investigation) and the services picked for a service visit (vaccines, dressing, procedure).
    visit_purpose: Optional[str] = None
    service_ids: Optional[list[int]] = None
    extra_charges: Optional[list[ExtraCharge]] = None
    bill_now: bool = True
    no_registration: bool = False               # the desk ticked "Do not charge the registration fee" (21 Dec 2026)
    # "Monthly billing" or "Private" pressed at check-in (client, 17 Dec 2026): puts the patient on the running tab, or takes them off
    monthly_billing: Optional[bool] = None
    # An earlier visit is still open (client, 21 Dec 2026): ask_earlier returns it instead of opening a new one; "close" ends it first
    ask_earlier: bool = False
    earlier_visit: Optional[Literal["close"]] = None


def _find_active_encounter(patient_id: int | str) -> Optional[dict]:
    """A patient's current non-discharged, native (not Hope-imported) encounter,
    if any — the single source of truth for "is this patient already on the
    queue," shared by both the open_encounter dedup check below and the
    active-encounter lookup endpoint so the two can never drift apart."""
    existing = (
        db.table(TABLE_ENCOUNTERS)
        .select("id,queue_number,status,department,encounter_type,visit_purpose,created_at,results_plan,results_returned_at,payer_type,bed_id,arrival_priority,clinic_specialty")
        .eq("patient_id", patient_id)
        .neq("status", "discharged")
        .is_("external_source", None)
        .order("created_at", desc=True)
        .limit(5)
        .execute()
    ).data or []
    # One who went home to come back for a result is not on the queue: they can be seen for something else meanwhile.
    # Nor is one whose visit was left open on an earlier day: they came back, so it is a new visit (client, 17 Dec 2026).
    return next((e for e in existing if e.get("results_plan") != "returning" and not _left_open(e)), None)


def _left_open(e: dict) -> bool:
    """An outpatient visit from an earlier day, so not on today's queue (hospital_ops.queue_start)."""
    since = e.get("results_returned_at") or e.get("created_at")
    if e.get("bed_id") or (e.get("encounter_type") or "outpatient") in ("inpatient", "emergency") or e.get("arrival_priority") == "emergency" or not since:
        return False
    at = since if isinstance(since, datetime) else datetime.fromisoformat(str(since).replace("Z", "+00:00"))
    at = at if at.tzinfo else at.replace(tzinfo=timezone.utc)
    return at < queue_start()


def _results_visit(patient_id: int | str) -> Optional[dict]:
    """The patient's visit that is still open from before, set aside until they are back, and why it is open: the desk asks
    whether to go on with it or to close it and open a new one (client, 21 Dec 2026)."""
    from src.fin.db import q1, tx
    with tx() as conn:
        v = q1(conn, """
            SELECT e.id, e.queue_number, e.status, e.created_at, e.consulting_doctor, e.clinic_specialty, e.visit_purpose,
                   (SELECT string_agg(o.test_name, ', ' ORDER BY o.id) FROM royan_lab_orders o WHERE o.encounter_id = e.id
                     AND COALESCE(o.status, '') NOT IN ('resulted','sent_out','cancelled','rejected')) AS labs_out,
                   (SELECT string_agg(o.test_name, ', ' ORDER BY o.id) FROM royan_radiology_orders o WHERE o.encounter_id = e.id
                     AND COALESCE(o.status, '') NOT IN ('reported','completed','cancelled')) AS scans_out,
                   EXISTS (SELECT 1 FROM royan_lab_orders o WHERE o.encounter_id = e.id AND COALESCE(o.status, '') NOT IN ('cancelled','rejected'))
                     OR EXISTS (SELECT 1 FROM royan_radiology_orders o WHERE o.encounter_id = e.id AND COALESCE(o.status, '') <> 'cancelled') AS had_tests,
                   (SELECT SUM(GREATEST(b.patient_balance - COALESCE(p.paid, 0), 0)) FROM royan_billing b
                      LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments WHERE billing_id = b.id AND COALESCE(status, 'posted') <> 'void') p ON true
                     WHERE b.encounter_id = e.id AND b.status NOT IN ('void', 'waived', 'written_off')) AS owed
              FROM royan_encounters e WHERE e.patient_id = %s AND e.results_plan = 'returning' AND e.status NOT IN ('discharged', 'cancelled')
               AND e.external_source IS NULL ORDER BY e.created_at DESC LIMIT 1""", (patient_id,))
    if v:
        v["still_out"] = ", ".join(x for x in (v.pop("labs_out"), v.pop("scans_out")) if x) or None
        v["owed"] = float(v["owed"] or 0)
        v["ready"] = bool(v.pop("had_tests")) and not v["still_out"]
    return v


class TriageRequest(BaseModel):
    triage_level: Optional[str] = None
    triage_priority: Optional[str] = None
    triage_notes: Optional[str] = None
    chief_complaint: Optional[str] = None
    triage_by: Optional[str] = None

    model_config = {"extra": "ignore"}


class ConsultRequest(BaseModel):
    doctor_id: Optional[str] = None
    consulting_doctor: Optional[str] = None
    diagnosis_codes: Optional[list[str]] = None
    diagnosis_notes: Optional[str] = None


class AdvanceRequest(BaseModel):
    new_status: str
    notes: Optional[str] = None


class DischargeRequest(BaseModel):
    discharge_summary: str = Field(..., min_length=1)

    # formatted text from the summary editor (bold, lists, alignment) keeps formatting tags only (services/rich_text)
    @field_validator("discharge_summary")
    @classmethod
    def _clean_formatting(cls, v):
        from src.services.rich_text import sanitize
        return sanitize(v)


class CallPatientRequest(BaseModel):
    room: Optional[str] = None
    discharge_by: Optional[str] = None


class AssignNurseRequest(BaseModel):
    nurse_id: Optional[str] = None  # royan_staff.id; None clears the assignment


class PauseConsultationRequest(BaseModel):
    reason: Optional[str] = None


class EndConsultationRequest(BaseModel):
    force_status: Optional[str] = None  # explicit override; still validated by _assert_transition
    disposition_notes: Optional[str] = None
    # True: "see the patient again when the results are back" (the visit returns for review when the last result
    # arrives). False: "end consultation" (results arriving move the visit on to pharmacy / payment).
    review_results: bool = False
    # With review_results: "waiting" - the patient stays in the hospital and keeps their place; "returning" - they go
    # home and come back for the result another day.
    results_plan: Optional[Literal["waiting", "returning"]] = None
    # The doctor wrote on paper and has finished: the visit never moved to "with the doctor" in Roy (client, 18 Dec 2026)
    on_paper: bool = False


class EncounterNoteCreate(BaseModel):
    note_type: str = "general"  # general | assessment | plan | soap | progress | discharge | nursing | handover | referral_letter | soap_summary
    note_title_id: Optional[int] = None  # resolves note_type from royan_note_titles.category when given
    note_title: Optional[str] = None     # denormalized title text; falls back to the looked-up title
    content: Optional[str] = None        # required unless SOAP fields are given (server composes a fallback)
    subjective: Optional[str] = None
    objective: Optional[str] = None
    assessment: Optional[str] = None
    plan: Optional[str] = None
    icd10_codes: Optional[list[str]] = None
    vitals_id: Optional[int] = None
    signed_by: Optional[str] = None      # staff.id override; auto-resolved from the acting user if omitted
    sign: bool = True                    # False: saved to be finished later, not signed yet (nursing notes, client, 21 Dec 2026)

    model_config = {"extra": "ignore"}


def _get_encounter(encounter_id: int) -> dict:
    result = db.table(TABLE_ENCOUNTERS).select("*").eq("id", encounter_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")
    return result.data[0]


def _resolve_patient_id(value: int | str) -> int:
    if isinstance(value, int):
        return value
    text = str(value).strip()
    if text.isdigit():
        return int(text)
    patient = db.table(TABLE_PATIENTS).select("id").eq("mrn", text.upper()).limit(1).execute()
    if not patient.data:
        raise HTTPException(status_code=404, detail=f"Patient '{value}' not found")
    return int(patient.data[0]["id"])


def _resolve_staff_id_for_user(user: dict) -> Optional[str]:
    """Map the acting JWT subject (an auth user id) to their own royan_staff.id,
    via royan_staff.user_id — the two are different uuid spaces, `sub` is never
    itself a valid royan_staff.id, so it can't be passed through directly."""
    sub = user.get("sub")
    if not sub:
        return None
    r = db.table(TABLE_STAFF).select("id").eq("user_id", sub).limit(1).execute()
    return r.data[0]["id"] if r.data else None


def _resolve_author_name(user: dict) -> str:
    """Display name for a clinical note author.

    Prefers the clinician's royan_staff.full_name over the JWT email. A note is
    a medico-legal document that may be read years later, quite possibly by
    someone outside the organisation — "Dr. Amaka Obi" is an attribution,
    "a.obi@royanhospital.com" is a login. Falls back to email, then to the raw
    subject, so a note is never left unattributed.
    """
    sub = user.get("sub")
    if sub:
        try:
            r = db.table(TABLE_STAFF).select("full_name").eq("user_id", sub).limit(1).execute()
            name = (r.data[0].get("full_name") if r.data else None) or ""
            if name.strip():
                return name.strip()
        except Exception:
            logger.debug("Staff name lookup failed for %s", sub, exc_info=True)
    return user.get("email") or str(sub or "unknown")


def mark_mine(notes: list, user: dict) -> list:
    """Each note says whether the person reading it wrote it, and whether they can change its words: the writer, any doctor
    on any note, Hope's included, and any nurse on a nurses' note (client, 18 Dec 2026). Whoever changes it signs it; what it
    said before, and who had signed it, are kept."""
    sub, staff = user.get("sub"), _resolve_staff_id_for_user(user)
    roles = {str(r).lower() for r in user.get("roles") or []}
    for n in notes:
        n["mine"] = bool((sub and str(n.get("author_id") or "") == str(sub)) or (staff and str(n.get("signed_by") or "") == str(staff)))
        nursing = str(n.get("note_type") or "").lower().startswith(("nurs", "handover", "shift"))
        n["can_modify"] = n["mine"] or bool(roles & {"doctor", "admin"}) or (nursing and "nurse" in roles) or (not nursing and "physiotherapist" in roles)
        # A nurses' note: Save keeps it open to edit at any time; Save and sign closes it. Once signed nobody changes its
        # words, and anything more goes in an addendum under it (client, 23 Dec 2026).
        n["locked"] = bool(nursing and n.get("signed_at") and not n.get("external_source"))
        if n["locked"]:
            n["can_modify"] = False
    return notes


def with_addenda(notes: list) -> list:
    """Each note with what was added to it: a correction is never read apart from the text it corrects."""
    for n in notes:
        n.setdefault("addenda", [])
    if notes:
        try:
            rows = db.table(TABLE_NOTE_ADDENDA).select("id,note_id,content,reason,author_name,created_at,kind").in_("note_id", [n["id"] for n in notes]).order("created_at").execute().data or []
            by_note = {n["id"]: n["addenda"] for n in notes}
            for a in rows:
                by_note[a["note_id"]].append(a)
        except Exception as exc:      # an addendum-table failure must never hide the notes themselves
            logger.error("Addendum fetch failed: %s", exc)
    return notes


def _only_the_writer(note: dict, user: dict) -> None:
    n = mark_mine([note], user)[0]
    if n.get("locked"):
        raise HTTPException(status_code=403, detail="This nursing note is signed, so it cannot be changed. Press Add addendum to add to it.")
    if not n["can_modify"]:
        raise HTTPException(status_code=403, detail=f"Only a doctor or {note.get('author_name') or 'the person who wrote it'} can change the words of this note. Press Add addendum to add yours to it.")


def _assert_transition(current: str, target: str) -> None:
    if target not in ENCOUNTER_STATUS_ALLOWED:
        raise HTTPException(status_code=422, detail=f"Unknown encounter status '{target}'")
    if target not in ENCOUNTER_STATUS_TRANSITIONS.get(current, set()):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot transition from '{current}' to '{target}'. Allowed: {sorted(ENCOUNTER_STATUS_TRANSITIONS.get(current, set()))}",
        )


def format_patient_age(dob: Optional[str]) -> Optional[str]:
    """Age in the units a clinician actually uses at that age.

    Asked for explicitly: "for the age, we need to start from hours. If the baby
    is 24 hours old, it needs to write 24 hours... if it's one month old, it
    needs to write one month... After that, we just start counting years."

    A neonate's age in years is 0, which tells a paediatrician nothing. Hours
    matter in the first day, days in the first month, months in the first year.
    """
    if not dob:
        return None
    try:
        born = datetime.fromisoformat(str(dob).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None
    if born.tzinfo is not None:
        born = born.replace(tzinfo=None)

    delta = datetime.now() - born
    if delta.total_seconds() < 0:
        return None

    hours = int(delta.total_seconds() // 3600)
    if hours < 24:
        return "%d hour%s" % (hours, "" if hours == 1 else "s")

    days = delta.days
    if days < 31:
        return "%d day%s" % (days, "" if days == 1 else "s")

    months = days // 30
    if months < 12:
        return "%d month%s" % (months, "" if months == 1 else "s")

    return "%dy" % (days // 365)


def _enrich_encounters(rows: list[dict]) -> list[dict]:
    patient_ids = list({row.get("patient_id") for row in rows if row.get("patient_id") is not None})
    encounter_ids = list({row.get("id") for row in rows if row.get("id") is not None})
    nurse_ids = list({row.get("assigned_nurse_id") for row in rows if row.get("assigned_nurse_id")})

    patient_map: dict = {}
    if patient_ids:
        try:
            patients = (
                db.table(TABLE_PATIENTS)
                .select("id,mrn,first_name,middle_name,last_name,phone,hmo_provider,hmo_id,patient_type,date_of_birth,gender")
                .in_("id", patient_ids)
                .execute()
            )
            patient_map = {row["id"]: row for row in patients.data or []}
        except Exception:
            patient_map = {}

    # Primary insurance, one query for the whole queue. Asked for in both
    # meetings: "if the patient is HMO, that insurance ID number should always
    # appear on the list". royan_patient_insurance was empty until the Phase D
    # load; it now covers 18,124 patients.
    insurance_map: dict = {}
    if patient_ids:
        try:
            pol = (
                db.table(TABLE_PATIENT_INSURANCE)
                .select("patient_id,hmo_id,plan_id,membership_id,status,is_primary")
                .in_("patient_id", patient_ids)
                .eq("is_primary", True)
                .eq("status", "active")
                .execute()
            )
            hmo_ids = list({r["hmo_id"] for r in pol.data or [] if r.get("hmo_id")})
            hmo_names: dict = {}
            if hmo_ids:
                hm = db.table(TABLE_HMOS).select("id,name").in_("id", hmo_ids).execute()
                hmo_names = {r["id"]: r.get("name") for r in hm.data or []}
            # the plan's name lives on the plan (royan_hmo_plans), not the policy row - selecting a
            # plan_name column that does not exist made this whole lookup fail on every queue load
            plan_ids = list({r["plan_id"] for r in pol.data or [] if r.get("plan_id")})
            plan_names: dict = {}
            if plan_ids:
                pl = db.table("royan_hmo_plans").select("id,name").in_("id", plan_ids).execute()
                plan_names = {r["id"]: r.get("name") for r in pl.data or []}
            for r in pol.data or []:
                insurance_map[r["patient_id"]] = {
                    "membership_id": r.get("membership_id"),
                    "plan_name": plan_names.get(r.get("plan_id")),
                    "hmo_name": hmo_names.get(r.get("hmo_id")),
                }
        except Exception as exc:
            logger.warning("queue insurance lookup failed: %s", exc)
            insurance_map = {}

    nurse_map: dict = {}
    if nurse_ids:
        try:
            nurses = db.table(TABLE_STAFF).select("id,full_name").in_("id", nurse_ids).execute()
            nurse_map = {row["id"]: row.get("full_name") for row in nurses.data or []}
        except Exception:
            nurse_map = {}

    # Lab/Radiology order counts + a "has assessment note" flag per encounter —
    # matches Hope's "LAB 0/0, RAD 0/0" + Initial Assmt/SOAP indicators on the
    # Outpatient Dashboard row. Batched (one query per domain, not per row).
    lab_counts: dict = {}
    rad_counts: dict = {}
    rx_counts: dict = {}
    note_flags: dict = {}
    if encounter_ids:
        try:
            lab_rows = db.table(TABLE_LAB_ORDERS).select("encounter_id,status").in_("encounter_id", encounter_ids).execute().data or []
            for r in lab_rows:
                eid = r.get("encounter_id")
                bucket = lab_counts.setdefault(eid, {"total": 0, "done": 0})
                bucket["total"] += 1
                if r.get("status") in ("resulted", "sent_out"):
                    bucket["done"] += 1
        except Exception:
            pass
        try:
            rad_rows = db.table(TABLE_RADIOLOGY_ORDERS).select("encounter_id,status").in_("encounter_id", encounter_ids).execute().data or []
            for r in rad_rows:
                eid = r.get("encounter_id")
                bucket = rad_counts.setdefault(eid, {"total": 0, "done": 0})
                bucket["total"] += 1
                if r.get("status") == "reported":
                    bucket["done"] += 1
        except Exception:
            pass
        try:
            rx_rows = db.table(TABLE_PRESCRIPTIONS).select("encounter_id,status").in_("encounter_id", encounter_ids).execute().data or []
            for r in rx_rows:
                eid = r.get("encounter_id")
                bucket = rx_counts.setdefault(eid, {"total": 0, "done": 0})
                bucket["total"] += 1
                if r.get("status") in ("dispensed", "partially_dispensed"):
                    bucket["done"] += 1
        except Exception:
            pass
        try:
            note_rows = (
                db.table(TABLE_ENCOUNTER_NOTES).select("encounter_id,note_type")
                .in_("encounter_id", encounter_ids)
                .in_("note_type", ["assessment", "soap", "soap_summary", "progress"])
                .execute().data or []
            )
            for r in note_rows:
                note_flags[r.get("encounter_id")] = True
        except Exception:
            pass

    on_tab: set = set()
    if patient_ids:
        try:
            from src.fin.db import tx
            from src.services.monthly_billing import members
            with tx() as conn:
                on_tab = members(conn, patient_ids)
        except Exception as exc:
            logger.warning("queue monthly billing lookup failed: %s", exc)

    diagnosis: dict = {}
    if encounter_ids:
        try:
            from src.fin.db import tx
            from src.services.diagnosis import on_visits
            with tx() as conn:
                diagnosis = on_visits(conn, encounter_ids)
        except Exception as exc:
            logger.warning("queue diagnosis lookup failed: %s", exc)

    enriched: list[dict] = []
    for row in rows:
        patient = patient_map.get(row.get("patient_id")) or {}
        name = " ".join(x for x in (patient.get("first_name"), patient.get("middle_name"), patient.get("last_name")) if x)
        eid = row.get("id")
        lab = lab_counts.get(eid, {"total": 0, "done": 0})
        rad = rad_counts.get(eid, {"total": 0, "done": 0})
        rx = rx_counts.get(eid, {"total": 0, "done": 0})
        enriched.append({
            **row,
            "patient": patient or None,
            "patient_name": name or None,
            "diagnosis": (diagnosis.get(eid) or {}).get("text"),
            "mrn": patient.get("mrn"),
            "hmo_provider": patient.get("hmo_provider"),
            "hmo_id": patient.get("hmo_id"),
            "patient_type": patient.get("patient_type"),
            "gender": patient.get("gender"),
            "age_display": format_patient_age(patient.get("date_of_birth")),
            # "private" vs "hmo" decided by whether a policy actually exists,
            # not by a flag someone remembered to set.
            # The choice made at registration wins. Only fall back to "does this
            # patient hold a policy" for historical rows, where nobody was asked.
            "payer_type": row.get("payer_type") or ("hmo" if insurance_map.get(row.get("patient_id")) else "private"),
            "monthly_billing": row.get("patient_id") in on_tab and row.get("payer_type") not in ("hmo", "staff"),
            "insurance": (
                {**(insurance_map.get(row.get("patient_id")) or {}), "membership_id": row["membership_id"]}
                if row.get("membership_id")
                else insurance_map.get(row.get("patient_id"))
            ),
            "assigned_nurse_name": nurse_map.get(row.get("assigned_nurse_id")),
            "lab_order_count": lab["total"],
            "lab_resulted_count": lab["done"],
            "radiology_order_count": rad["total"],
            "radiology_resulted_count": rad["done"],
            "prescription_count": rx["total"],
            "prescription_dispensed_count": rx["done"],
            "has_assessment_note": bool(note_flags.get(eid)),
        })
    from src.services.who_pays import attach as _who_pays
    _who_pays(enriched, encounter_key="id")
    return enriched


def _outstanding_by_encounter(encounter_ids: list) -> dict:
    """What the patient still owes on each visit: bills (not void) less receipts (not void). The HMO's share is not
    the patient's to pay at the till."""
    if not encounter_ids:
        return {}
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """SELECT b.encounter_id, SUM(GREATEST(b.patient_balance - COALESCE(p.paid, 0), 0)) AS owed
                           FROM royan_billing b
                           LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                                              WHERE billing_id=b.id AND COALESCE(status,'posted') <> 'void') p ON true
                           WHERE b.encounter_id = ANY(%s) AND b.status NOT IN ('void','waived','written_off')
                             AND b.released_at IS NULL
                             -- monthly billing: paid at the end of the month, so nothing waits for it
                             AND NOT EXISTS (SELECT 1 FROM royan_monthly_accounts m WHERE m.patient_id = b.patient_id AND m.active)
                           GROUP BY 1""", (list(encounter_ids),))
    return {int(r["encounter_id"]): float(r["owed"] or 0) for r in rows}


def open_encounter_for_patient(
    patient_id: int,
    *,
    encounter_type: str = "outpatient",
    department: Optional[str] = None,
    chief_complaint: Optional[str] = None,
    registered_by: Optional[str] = None,
    payer_type: Optional[str] = None,
    membership_id: Optional[str] = None,
    actor_sub: Optional[str] = None,
    payer_hmo_id: Optional[int] = None,
    priority: Optional[str] = None,
    doctor_id: Optional[str] = None,
    consulting_room: Optional[str] = None,
    visit_purpose: Optional[str] = None,
    visit_services: Optional[list[int]] = None,
    clinic_specialty: Optional[str] = None,
) -> tuple[dict, bool]:
    """Core "open an encounter" logic, shared by POST /encounters and any other
    flow that should land a patient on the live clinical queue (e.g. marking an
    appointment as arrived). Returns (encounter, already_active) — already_active
    is True when the patient already had a non-discharged encounter and this
    call reused it instead of creating a duplicate."""
    patient = db.table(TABLE_PATIENTS).select("id,mrn,first_name,last_name").eq("id", patient_id).limit(1).execute()
    if not patient.data:
        raise HTTPException(status_code=404, detail=f"Patient {patient_id} not found")

    # Don't silently create a second open encounter for a patient who already has one —
    # this is what produced duplicate queue numbers when the CPRS page suggested
    # "New Encounter" for a patient whose Front-Desk encounter just hadn't refreshed yet.
    existing = _find_active_encounter(patient_id)
    if existing:
        return existing, True

    dept = department or "OPD"
    data = {
        "patient_id": patient_id,
        "encounter_type": encounter_type,
        "department": dept,
        "chief_complaint": chief_complaint,
        "status": "patient_registered",
        "registered_by": registered_by or actor_sub or "system",
    }
    if visit_purpose:
        data["visit_purpose"] = visit_purpose
    if visit_services:
        data["visit_services"] = [int(x) for x in visit_services]
    if clinic_specialty:
        data["clinic_specialty"] = clinic_specialty
    # Only written when front desk actually chose. Omitted rather than defaulted
    # to "private", so a NULL keeps meaning "nobody said" and the queue can fall
    # back to the policy on file.
    if payer_type in ("private", "hmo", "staff"):
        data["payer_type"] = payer_type
        if payer_type in ("hmo", "staff") and membership_id:
            data["membership_id"] = membership_id.strip()
        if payer_type == "staff":
            # RHS (training, 2 Dec 2026): billed to a staff scheme, never held at the till
            from src.services.coverage import staff_schemes
            schemes = {int(s["id"]) for s in staff_schemes()}
            if payer_hmo_id and int(payer_hmo_id) not in schemes:
                raise HTTPException(status_code=422, detail="Choose a staff scheme from the list")
            if payer_hmo_id:
                data["payer_hmo_id"] = int(payer_hmo_id)
    elif payer_type:
        raise HTTPException(status_code=422, detail="payer_type must be private, hmo or staff")
    if priority:
        if priority not in ("normal", "urgent", "emergency"):
            raise HTTPException(status_code=422, detail="priority must be normal, urgent or emergency")
        data["arrival_priority"] = priority
        # The front desk has already sorted the patient (priority, doctor, room): that is the triage, so the patient
        # arrives on the queue ready for vitals and nobody is asked to triage them again.
        data["status"] = "triaged"
        data["triage_level"] = {"emergency": "immediate", "urgent": "urgent"}.get(priority, "non_urgent")
        data["triage_at"] = datetime.now(timezone.utc).isoformat()
        data["triage_by"] = actor_sub or registered_by or "front desk"
    if doctor_id:
        doc = db.table(TABLE_STAFF).select("id,full_name,role").eq("id", doctor_id).limit(1).execute().data
        if not doc or doc[0].get("role") != "doctor":
            raise HTTPException(status_code=422, detail="Choose a doctor from the list")
        data["doctor_id"] = doctor_id
        data["consulting_doctor"] = doc[0].get("full_name")
        if not consulting_room:
            # the doctor's consulting room for today (front desk: Consulting rooms today) goes with the patient
            try:
                ra = (db.table(TABLE_ROOM_ASSIGNMENTS).select("room").eq("doctor_id", doctor_id)
                      .eq("assigned_on", datetime.now().date().isoformat()).limit(1).execute().data)
                consulting_room = ra[0]["room"] if ra else None
            except Exception:
                consulting_room = None
    if consulting_room:
        data["consulting_room"] = consulting_room.strip()
    if visit_purpose in SERVICE_ONLY_PURPOSES:
        # Lab / scan only (11 Dec 2026): no vitals and no doctor - the patient goes straight to the lab / scan queue
        # and stays there; when the results are back the visit is done (pay / discharge), not "doctor review".
        # Medicines only: straight to the pharmacy, and once dispensed on to pay / discharge.
        data["status"] = "pharmacy_dispensing" if visit_purpose == "pharmacy" else "lab_ordered"
        data["review_after_results"] = False
        if not department:
            data["department"] = dept = "Pharmacy" if visit_purpose == "pharmacy" else "Laboratory & Diagnostics"
    try:
        result = db.table(TABLE_ENCOUNTERS).insert(data).execute()
    except Exception as exc:
        logger.error("Encounter creation failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to open encounter")

    encounter = (result.data or [data])[0]

    # Generate queue number (e.g. OPD-001) and write back to DB
    queue_number: Optional[str] = None
    enc_id = encounter.get("id")
    if enc_id is not None:
        try:
            prefix = _DEPT_PREFIX.get(dept, dept[:3].upper().replace("/", "").replace(" ", ""))
            today = datetime.now(timezone(timedelta(hours=1))).date().isoformat()      # the hospital's day, so numbering restarts at midnight
            conn = db.pool.getconn()
            try:
                cur = conn.cursor()
                # Serialize the count-then-write below across concurrent requests for the
                # same department+day so two near-simultaneous encounters can never be
                # handed the same queue number. Postgres releases this lock automatically
                # at the end of the transaction (conn.commit() below).
                cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"queue:{dept}:{today}",))
                cur.execute(
                    "SELECT COUNT(*) FROM public.royan_encounters WHERE department = %s AND (created_at AT TIME ZONE 'Africa/Lagos')::date = %s AND external_source IS NULL",
                    (dept, today),
                )
                seq = int(cur.fetchone()[0] or 0)
                queue_number = f"{prefix}-{seq:03d}"
                cur.execute("UPDATE public.royan_encounters SET queue_number = %s WHERE id = %s", (queue_number, enc_id))
                conn.commit()
                encounter["queue_number"] = queue_number
            finally:
                db.pool.putconn(conn)
        except Exception as exc:
            logger.warning("Queue number generation failed: %s", exc)

    audit_event(
        "encounter_opened",
        {"patient_id": patient_id, "queue_number": queue_number},
        actor_id=actor_sub,
        subject_type="encounter",
        subject_id=str(enc_id or ""),
    )
    invalidate_cache_tags("hospital", "patient_flow", "queue", "encounters", "executive")

    pt = patient.data[0]
    realtime_hub.publish("encounter_updates", {
        "event": "encounter_opened",
        "encounter_id": enc_id,
        "queue_number": queue_number,
        "department": dept,
        "patient_name": f"{pt.get('first_name', '')} {pt.get('last_name', '')}".strip(),
    })

    return encounter, False


def _arrive_todays_appointment(patient_id: int, encounter: dict, actor: Optional[str]) -> None:
    """A patient with a booking today is checked in like anyone else: their appointment is marked arrived and tied to the
    visit, so it does not stay open on the diary as a no-show. With two bookings, the one with the doctor they went to."""
    try:
        from src.fin.db import q1, tx
        with tx() as conn:
            a = q1(conn, """UPDATE royan_appointments SET status = 'arrived', encounter_id = %s WHERE id = (
                              SELECT a.id FROM royan_appointments a JOIN royan_appointment_slots s ON s.id = a.slot_id
                              WHERE a.patient_id = %s AND a.status IN ('booked', 'confirmed') AND a.external_source IS NULL
                                AND s.slot_date = (now() AT TIME ZONE 'Africa/Lagos')::date
                              ORDER BY (s.doctor_id::text = %s) DESC NULLS LAST, s.slot_time LIMIT 1) RETURNING id""",
                   (encounter["id"], patient_id, str(encounter.get("doctor_id") or "")))
        if a:
            audit_event("appointment_arrived", {"encounter_id": encounter["id"], "at": "front desk"}, actor_id=actor,
                        subject_type="appointment", subject_id=str(a["id"]))
            realtime_hub.publish("appointment_updates", {"event": "appointment_arrived", "appointment_id": a["id"], "encounter_id": encounter["id"]})
    except Exception as exc:
        logger.warning("Could not tie today's appointment to encounter %s: %s", encounter.get("id"), exc)


@router.post("/encounters", status_code=201)
def open_encounter(payload: EncounterCreate, user=Depends(verify_jwt)):
    if payload.encounter_type not in ENCOUNTER_TYPES:
        raise HTTPException(status_code=422, detail=f"encounter_type must be one of {sorted(ENCOUNTER_TYPES)}")
    if payload.department and payload.department not in HOSPITAL_DEPARTMENTS:
        raise HTTPException(status_code=422, detail=f"Unknown department '{payload.department}'")

    # The visit type and the services picked for it are checked before the patient is put on the queue, so a
    # wrong pick is a message at the desk, not a visit with no bill.
    for x in payload.extra_charges or []:
        if x.kind not in ("visiting_consultant", "outside_procedure", "other"):
            raise HTTPException(status_code=422, detail="An extra charge is a visiting consultant, an outside procedure or other")
    if payload.visit_purpose or payload.service_ids:
        from src.fin.db import tx as _tx
        from src.services import stage_billing as _sb
        with _tx() as conn:
            p = _sb.purpose(conn, payload.visit_purpose)
            offered = set(_sb.offered_services(conn, p, payload.consultation_specialty))
        if p["needs_specialty"] and not payload.consultation_specialty:
            raise HTTPException(status_code=422, detail="Choose the specialist clinic for this visit")
        if p.get("desk_service_ids") and not payload.service_ids:
            raise HTTPException(status_code=422, detail=f"Choose what the patient came for (the {p['label'].lower()})")
        wrong = [s for s in (payload.service_ids or []) if int(s) not in offered]
        if wrong:
            raise HTTPException(status_code=422, detail=f"Not offered for a {p['label'].lower()} visit: service {wrong[0]}")

    patient_id = _resolve_patient_id(payload.patient_id)
    if payload.ask_earlier or payload.earlier_visit:
        before = None if _find_active_encounter(patient_id) else _results_visit(patient_id)
        if before and not payload.earlier_visit:
            return {"ok": False, "encounter": None, "earlier_visit": before}
        if before:
            from src.services.visit_close import close_for_new
            close_for_new(int(before["id"]), user.get("sub") or "staff")
    encounter, already_active = open_encounter_for_patient(
        patient_id,
        encounter_type=payload.encounter_type,
        department=payload.department,
        chief_complaint=payload.chief_complaint,
        registered_by=payload.registered_by,
        payer_type=payload.payer_type,
        membership_id=payload.membership_id,
        actor_sub=user.get("sub"),
        payer_hmo_id=payload.payer_hmo_id,
        priority=payload.priority,
        doctor_id=payload.doctor_id,
        consulting_room=payload.consulting_room,
        visit_purpose=payload.visit_purpose,
        visit_services=payload.service_ids,
        # Item 3.4: the specialist clinic chosen at the desk (General Practice is the ordinary OPD queue)
        clinic_specialty=(payload.consultation_specialty
                          if payload.consultation_specialty and payload.consultation_specialty != "General Practice" else None),
    )
    if not already_active and encounter.get("id"):
        _arrive_todays_appointment(patient_id, encounter, user.get("sub"))
    if payload.monthly_billing is not None and payload.payer_type == "private" and not already_active and encounter.get("id"):
        from src.fin.db import tx
        from src.services.monthly_billing import on_account, switch
        pid = int(encounter["patient_id"])
        with tx() as conn:
            changed = on_account(conn, pid) != payload.monthly_billing
            if changed:
                switch(conn, pid, payload.monthly_billing, user.get("sub"))
        if changed:
            audit_event("patient_payer_changed", {"from": "private" if payload.monthly_billing else "monthly billing", "to": "monthly billing" if payload.monthly_billing else "private",
                                                  "visits": [encounter["id"]]}, actor_id=user.get("sub"), subject_type="patient", subject_id=str(pid))
    bill = None
    if payload.bill_now and not already_active and encounter.get("id"):
        try:
            from src.services import stage_billing
            bill = stage_billing.bill_front_desk(int(encounter["id"]), user, specialty=payload.consultation_specialty,
                                                 kind=payload.visit_kind, service_ids=payload.service_ids,
                                                 include_registration=False if payload.no_registration else None,
                                                 extras=[x.model_dump() for x in payload.extra_charges or []])
        except Exception as exc:   # the patient is still on the queue; the cashier can bill from the encounter
            logger.exception("Front-desk bill failed for encounter %s: %s", encounter.get("id"), exc)
            bill = {"error": "The bill could not be created - the cashier can raise it from the encounter."}
        if payload.no_registration:
            audit_event("registration_not_charged", {"patient_id": encounter.get("patient_id"), "queue_number": encounter.get("queue_number")},
                        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter["id"]))
    if payload.bill_now and already_active and encounter.get("id") and (payload.visit_purpose == "immunisation" or payload.service_ids):
        # already here for something else: the vaccines (or the service picked) go on that visit, billed now. It used to say
        # "already on the queue" and bill nothing, so the cashier had nothing to take (client, 19 Dec 2026).
        try:
            from src.services import stage_billing
            bill = stage_billing.bill_front_desk(int(encounter["id"]), user, kind="other", include_registration=False,
                                                 service_ids=payload.service_ids, as_purpose=payload.visit_purpose)
        except Exception as exc:
            logger.exception("Adding to the visit failed for encounter %s: %s", encounter.get("id"), exc)
            bill = {"error": "The bill could not be created - the cashier can add it to the visit."}
    # Front desk admission (5 Dec, user): a patient registered as Inpatient goes to the IPD side, not the OPD queue.
    # IPD is "in a bed", so until a nurse picks one the patient waits on "patients waiting admission" (nurse
    # dashboard and the top of the IPD queue). Raised here so the desk does not have to do anything else.
    if not already_active and encounter.get("id") and (payload.encounter_type or "") == "inpatient":
        try:
            pending = (db.table(TABLE_ADMISSION_REQUESTS).select("id").eq("encounter_id", encounter["id"])
                       .eq("status", "pending").limit(1).execute().data)
            if not pending:
                db.table(TABLE_ADMISSION_REQUESTS).insert({
                    "encounter_id": encounter["id"], "patient_id": patient_id, "requested_by": user.get("sub"),
                    "urgency": {"emergency": "immediate", "urgent": "urgent"}.get(str(payload.priority or "").lower(), "routine"),
                    "reason": "Admitted at the front desk" + (f": {payload.chief_complaint}" if payload.chief_complaint else ""),
                    "ward_preference": payload.department if payload.department not in (None, "", "OPD", "Inpatient Ward") else None,
                }).execute()
                realtime_hub.publish("encounter_updates", {"event": "admission_requested", "encounter_id": encounter["id"]})
        except Exception as exc:
            logger.exception("Front-desk admission request failed for encounter %s: %s", encounter.get("id"), exc)
    # Item 3.3: a procedure picked at the desk (circumcision...) is booked into theatre for today, so the patient is on
    # the theatre queue. Dressings and other non-theatre items stay with the nurses.
    if not already_active and encounter.get("id") and payload.service_ids:
        try:
            from src.fin.db import q1 as _q1, tx as _tx
            with _tx() as conn:
                for sid in dict.fromkeys(int(x) for x in payload.service_ids):
                    _q1(conn, """INSERT INTO royan_theatre_cases (encounter_id, patient_id, procedure_name, service_id, case_type,
                                     urgency, scheduled_date, status, booked_by, notes)
                                 SELECT %s, %s, s.name, s.id, 'local', 'elective', CURRENT_DATE, 'scheduled', %s, 'Booked at the front desk'
                                 FROM royan_service_catalog s WHERE s.id=%s AND s.category='procedure'
                                   AND NOT EXISTS (SELECT 1 FROM royan_theatre_cases t WHERE t.encounter_id=%s AND t.service_id=s.id)
                                 RETURNING id""",
                        (encounter["id"], patient_id, user.get("sub") or "front desk", sid, encounter["id"]))
        except Exception as exc:
            logger.exception("Theatre booking from the desk failed for encounter %s: %s", encounter.get("id"), exc)
    return {"ok": True, "encounter": encounter, **({"already_active": True} if already_active else {}),
            **({"bill": bill} if bill else {})}


class CounterDrug(BaseModel):
    formulary_id: int
    quantity: float = Field(1, gt=0, le=10000)
    # a paper prescription entered at the pharmacy carries the doctor's directions
    dosage: Optional[str] = Field(None, max_length=120)
    frequency: Optional[str] = Field(None, max_length=120)
    duration: Optional[str] = Field(None, max_length=120)
    patient_pays: bool = False      # an HMO patient pays for this one themselves


class CounterService(BaseModel):
    service_id: int
    quantity: float = Field(1, gt=0, le=1000)
    patient_pays: bool = False


class ServiceVisitCreate(BaseModel):
    """The cashier books a visit for a service only: lab tests and / or medicines over the counter (11 Dec 2026)."""
    patient_id: int
    lab_tests: list[int] = Field(default_factory=list)     # royan_lab_catalog ids
    scans: list[int] = Field(default_factory=list)         # royan_radiology_catalog ids (Scancare books its own walk-ins)
    drugs: list[CounterDrug] = Field(default_factory=list) # over the counter: royan_drug_formulary ids + quantity
    # the HMO covers the visit, but the patient pays for these (client, 17 Dec 2026): ids out of the lists above
    services: list[CounterService] = Field(default_factory=list)      # anything else on the price list, for a patient already on a visit
    patient_pays_labs: list[int] = Field(default_factory=list)
    patient_pays_scans: list[int] = Field(default_factory=list)
    clinical_indication: Optional[str] = None
    payer_type: Optional[str] = None
    membership_id: Optional[str] = None
    payer_hmo_id: Optional[int] = None
    # Pharmacy meeting (Dec 2026): a physician clinic (a visiting specialist) writes on paper; the pharmacy enters it
    # here so the stock, the bill and the HMO claim follow. Who wrote it, e.g. "Dr Ade, endocrinology clinic".
    paper_prescriber: Optional[str] = Field(None, max_length=160)


@router.get("/counter-drugs")
def counter_drugs(q: str = Query("", max_length=80), limit: int = Query(30, ge=1, le=100), include_controlled: bool = False,
                 encounter_id: Optional[int] = None, in_stock: bool = True, user=Depends(verify_jwt)):
    """Medicines the cashier can sell over the counter, with the price the bill will charge (the pharmacy's rate).
    Only what is on the shelf and in date (client, 18 Dec 2026); `not_in_stock` names the matches left out, so nobody
    thinks the drug is missing from the list. in_stock=false: every drug (the brand lists)."""
    from src.fin.db import q as _q, tx as _tx
    term = f"%{q.strip()}%"
    with _tx() as conn:
        rows = _q(conn, """
            SELECT f.id, f.generic_name, f.brand_name, f.strength, f.form, f.unit, f.requires_prescription, f.is_controlled,
                   f.charge_to_patient, f.category,
                   r.p AS price,         -- the selling price only, never the cost
                   (SELECT COALESCE(SUM(b.quantity_on_hand), 0) FROM royan_inventory_batches b WHERE b.formulary_id = f.id
                       AND b.quantity_on_hand > 0 AND COALESCE(b.status, 'AVAILABLE') = 'AVAILABLE'
                       AND (b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE)) AS on_hand
              FROM royan_drug_formulary f
              LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(mrp,0), NULLIF(sale_price,0)) p FROM royan_pharmacy_item_rates
                                  WHERE formulary_id = f.id AND is_active AND COALESCE(NULLIF(mrp,0), NULLIF(sale_price,0)) IS NOT NULL
                                  ORDER BY created_at DESC LIMIT 1) r ON TRUE
             WHERE f.is_active AND (%(ctl)s OR NOT COALESCE(f.is_controlled, false))
               AND (NOT %(live)s OR EXISTS (SELECT 1 FROM royan_inventory_batches b WHERE b.formulary_id = f.id AND b.quantity_on_hand > 0
                        AND COALESCE(b.status, 'AVAILABLE') = 'AVAILABLE' AND (b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE)))
               AND (%(t)s = '%%' OR f.generic_name ILIKE %(t)s OR f.brand_name ILIKE %(t)s OR f.code ILIKE %(t)s)
             ORDER BY (r.p IS NULL), f.generic_name
             LIMIT %(n)s""", {"t": term, "n": limit, "ctl": include_controlled, "live": in_stock})
        out = _q(conn, """
            SELECT DISTINCT concat_ws(' ', COALESCE(f.generic_name, f.brand_name), f.strength) AS name FROM royan_drug_formulary f
             WHERE f.is_active AND (f.generic_name ILIKE %(t)s OR f.brand_name ILIKE %(t)s OR f.code ILIKE %(t)s)
               AND NOT EXISTS (SELECT 1 FROM royan_inventory_batches b WHERE b.formulary_id = f.id AND b.quantity_on_hand > 0
                        AND COALESCE(b.status, 'AVAILABLE') = 'AVAILABLE' AND (b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE))
             ORDER BY 1 LIMIT 8""", {"t": term}) if in_stock and len(q.strip()) >= 2 else []
    for r in rows:
        r["name"] = " ".join(x for x in (r.get("generic_name") or r.get("brand_name"), r.get("strength")) if x)
        r["price"] = float(r["price"]) if r.get("price") is not None else None
        r["on_hand"] = float(r.get("on_hand") or 0)
    if encounter_id and rows:
        # the pharmacy changing a prescription: mark the products this patient's payer gets (brands by payer)
        from src.services import payer_brands
        payer = payer_brands.payer_of(encounter_id)
        for r in rows:
            v = payer_brands.check(r["id"], payer)
            r["payer_ok"], r["payer_why"] = v["ok"], v["why"]
    return {"drugs": rows, "not_in_stock": [o["name"] for o in out]}


def _bill_without_visit(payload: "ServiceVisitCreate", services: dict, user: dict) -> dict:
    """Services only, for a patient on no visit: a bill and nothing else. Nobody is put on a queue."""
    from src.fin.db import tx as _tx
    from src.routers.billing_hospital import create_coverage_bill
    from src.services import stage_billing
    from src.services.coverage import insurance_for_visit
    if any(not s.patient_pays for s in payload.services) and (insurance_for_visit(payload.patient_id, None) or {}).get("hmo_id"):
        raise HTTPException(status_code=422, detail="An HMO is billed for a visit, and this patient is on none now. Choose Patient pays, or check them in at the front desk first.")
    stamp = f"{datetime.now(timezone.utc).timestamp():.0f}"
    lines = [{"service_id": s.service_id, "service_code": services[s.service_id]["service_code"], "description": services[s.service_id]["name"],
              "category": services[s.service_id]["category"] or "misc", "quantity": s.quantity, "unit_price": float(services[s.service_id]["base_price"] or 0),
              "patient_pays": s.patient_pays, "source": "counter_service", "source_id": f"p{payload.patient_id}:{s.service_id}:{stamp}"} for s in payload.services]
    with _tx() as conn:
        lines = stage_billing._at_visit_prices(conn, {"id": None, "patient_id": payload.patient_id}, lines)
    bill = create_coverage_bill(None, payload.patient_id, lines, user, stage="services", notes="Made at the cashier, no visit")
    audit_event("cashier_bill", {"services": [l["description"] for l in lines]}, actor_id=user.get("sub"), subject_type="patient", subject_id=str(payload.patient_id))
    invalidate_cache_tags("billing", "hospital")
    return {"ok": True, "encounter": None, "already_active": False, "bills": [bill], "unpriced": [l["description"] for l in lines if not l["unit_price"]]}


@router.post("/service-visit", status_code=201)
def open_service_visit(payload: ServiceVisitCreate, user=Depends(verify_jwt)):
    """A patient comes only for a test: the cashier picks the tests, the visit opens on the lab / scan queue (no vitals,
    no doctor), the tests are ordered and billed at once - a Royan bill for the lab, a Scancare bill for scans - and
    the bills come back to take payment. A patient already on the queue gets the tests on that visit."""
    if not payload.lab_tests and not payload.scans and not payload.drugs and not payload.services:
        raise HTTPException(status_code=422, detail="Choose at least one test, medicine or service")
    from src.fin.db import q as _q, tx as _tx
    from src.services import stage_billing
    with _tx() as conn:
        labs = {r["id"]: r for r in _q(conn, """SELECT id, code, name, specimen_type, base_price FROM royan_lab_catalog
                                               WHERE id = ANY(%s) AND is_active""", (payload.lab_tests or [0],))}
        scans = {r["id"]: r for r in _q(conn, "SELECT id, name, modality, base_price FROM royan_radiology_catalog WHERE id = ANY(%s)",
                                        (payload.scans or [0],))}
        drugs = {r["id"]: r for r in _q(conn, """SELECT id, generic_name, brand_name, strength, form, unit, route
                                                FROM royan_drug_formulary WHERE id = ANY(%s) AND is_active""",
                                        ([d.formulary_id for d in payload.drugs] or [0],))}
        others = {r["id"]: r for r in _q(conn, """SELECT id, service_code, name, category, base_price FROM royan_service_catalog
                                                 WHERE id = ANY(%s) AND COALESCE(is_active, true)
                                                   AND COALESCE(category, '') NOT IN ('lab', 'pharmacy', 'imaging')""",
                                         ([s.service_id for s in payload.services] or [0],))}
    missing = [s.service_id for s in payload.services if s.service_id not in others] + [i for i in payload.lab_tests if i not in labs] + [i for i in payload.scans if i not in scans] \
        + [d.formulary_id for d in payload.drugs if d.formulary_id not in drugs]
    if missing:
        raise HTTPException(status_code=404, detail=f"Not in the test / medicine list: {missing}")
    from src.services import pharmacy_inventory_service as inv
    short = [p for p in (inv.stock_problem(d.formulary_id, d.quantity, drugs[d.formulary_id]["generic_name"]) for d in payload.drugs) if p]
    if short:                    # before any money is taken for it
        raise HTTPException(status_code=409, detail=" ".join(short))
    # A vaccine needs no visit first: it is paid for here, then the immunisation clinic gives it (client, 17 Dec 2026).
    if any((s["category"] or "") != "immunisation" for s in others.values()) and not _find_active_encounter(payload.patient_id):
        # the cashier puts a mix-up right: a charge that was missed, for a patient who is on no visit now (client, 19 Dec 2026)
        if not set(user.get("roles") or []) & {"cashier", "finance", "management", "admin"}:
            raise HTTPException(status_code=422, detail="This patient has no open visit. Register them at the front desk first, then add the service.")
        if not (payload.lab_tests or payload.scans or payload.drugs) and all((s["category"] or "") != "immunisation" for s in others.values()):
            return _bill_without_visit(payload, others, user)
    if (payload.paper_prescriber or "").strip() and not (_find_active_encounter(payload.patient_id) or {}).get("clinic_specialty"):
        # a patient on admission, or one of today's physician and specialist patients; nobody else, to avoid a mix-up (client, 18 Dec 2026)
        with _tx() as conn:
            if not _q(conn, "SELECT 1 FROM royan_beds WHERE current_patient_id = %s LIMIT 1", (payload.patient_id,)):
                raise HTTPException(status_code=422, detail="A paper prescription is for a patient on admission, or for a patient of the physician or another specialist clinic today.")
    # The medicines as prescriptions for the pharmacy to dispense - made ready before the visit opens, so a bad row
    # is a message here and not a visit left with nothing on it.
    rx_rows = []
    paper = (payload.paper_prescriber or "").strip() or None
    for d in payload.drugs:
        f = drugs[d.formulary_id]
        route = f.get("route")
        route = (route[0] if isinstance(route, list) and route else route or "oral").strip().lower()
        route = {"intravenous": "iv", "intramuscular": "im", "inhalation": "inhaled", "po": "oral"}.get(route, route)
        rx_rows.append({
            "patient_id": payload.patient_id,
            "drug_name": " ".join(x for x in (f.get("generic_name") or f.get("brand_name"), f.get("strength")) if x) or "Medicine",
            "formulary_id": d.formulary_id, "dosage": d.dosage or f.get("strength") or "as directed",
            "frequency": d.frequency or "as directed", "duration": d.duration,
            "route": route if route in ("oral", "iv", "im", "sc", "topical", "inhaled", "sublingual", "rectal") else "other",
            "quantity": d.quantity, "unit": f.get("unit") or f.get("form") or "unit", "status": "pending",
            "notes": (f"Paper prescription from {paper}, entered at the pharmacy" if paper else "Direct sale at the pharmacy" if "pharmacist" in (user.get("roles") or []) else "Over the counter, sold at the cashier"),
            "patient_pays": d.patient_pays,
            **({"paper_prescriber": paper} if paper else {}),
        })
    tests = bool(payload.lab_tests or payload.scans)
    purpose = ("immunisation" if others and not tests and not rx_rows else "pharmacy" if not tests else "lab" if not payload.scans else "scan" if not payload.lab_tests else "investigation")
    encounter, already_active = open_encounter_for_patient(
        payload.patient_id, department={"pharmacy": "Pharmacy", "immunisation": "OPD"}.get(purpose, "Laboratory & Diagnostics"),
        chief_complaint=payload.clinical_indication or ("Immunisation" if purpose == "immunisation" else None),
        payer_type=payload.payer_type, membership_id=payload.membership_id, payer_hmo_id=payload.payer_hmo_id,
        actor_sub=user.get("sub"), visit_purpose=purpose)
    eid = encounter.get("id")
    if not eid:
        raise HTTPException(status_code=500, detail="Could not open the visit")
    if already_active and (tests or rx_rows) and encounter.get("visit_purpose") in SERVICE_ONLY_PURPOSES:
        # more on a service-only visit: waiting on the lab again (tests), else on the pharmacy (medicines only)
        want = "lab_ordered" if tests else "pharmacy_dispensing"
        if encounter.get("status") != want and not (want == "pharmacy_dispensing" and encounter.get("status") == "lab_ordered"):
            db.table(TABLE_ENCOUNTERS).update({"status": want, "updated_at": datetime.now(timezone.utc).isoformat()}).eq("id", eid).execute()
    if paper and already_active and not encounter.get("bed_id") and encounter.get("status") in (*PRE_DOCTOR_STATUSES, "consulting"):
        # the doctor wrote on paper, so the consultation is over: the patient is now at the pharmacy
        db.table(TABLE_ENCOUNTERS).update({"status": "pharmacy_dispensing", "updated_at": datetime.now(timezone.utc).isoformat()}).eq("id", eid).execute()
    by = user.get("sub") or "cashier"
    for rx in rx_rows:
        db.table(TABLE_PRESCRIPTIONS).insert({**rx, "encounter_id": eid, "prescribed_by": by}).execute()
    for tid in dict.fromkeys(payload.lab_tests):
        t = labs[tid]
        db.table(TABLE_LAB_ORDERS).insert({
            "encounter_id": eid, "patient_id": payload.patient_id, "test_name": t["name"], "test_code": t.get("code"),
            "catalog_id": tid, "sample_type": t.get("specimen_type"), "urgency": "routine", "status": "ordered",
            "ordered_by": by, "notes": "Lab-only visit, booked at the cashier", "patient_pays": tid in payload.patient_pays_labs,
        }).execute()
    if payload.scans:
        from src.routers.radiology import RadiologyOrderCreate, create_order
        for sid in dict.fromkeys(payload.scans):
            c = scans[sid]
            create_order(RadiologyOrderCreate(patient_id=payload.patient_id, encounter_id=eid, modality=(c["modality"] or "other").lower(),
                                              radiology_catalog_id=sid, test_name=c["name"],
                                              clinical_indication=payload.clinical_indication, ordered_by=by), user)
        if payload.patient_pays_scans:
            from src.fin.db import ex as _ex
            with _tx() as conn:
                _ex(conn, """UPDATE royan_radiology_orders SET patient_pays = true WHERE encounter_id = %s AND radiology_catalog_id::text = ANY(%s)
                              AND NOT EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.source = 'radiology_order' AND i.source_id = royan_radiology_orders.id::text)""",
                    (eid, [str(i) for i in payload.patient_pays_scans]))
    billed = stage_billing.bill_orders(int(eid), user) if tests or rx_rows else {"bills": [], "unpriced": []}
    if payload.services:
        from src.routers.billing_hospital import create_coverage_bill
        stamp = f"{datetime.now(timezone.utc).timestamp():.0f}"
        lines = [{"service_id": s.service_id, "service_code": others[s.service_id]["service_code"], "description": others[s.service_id]["name"],
                  "category": others[s.service_id]["category"] or "misc", "quantity": s.quantity,
                  "unit_price": float(others[s.service_id]["base_price"] or 0), "patient_pays": s.patient_pays,
                  "source": "counter_service", "source_id": f"{eid}:{s.service_id}:{stamp}"} for s in payload.services]
        with _tx() as conn:
            lines = stage_billing._at_visit_prices(conn, {"id": eid, "patient_id": payload.patient_id}, lines)
        billed["bills"] = [*billed["bills"], create_coverage_bill(int(eid), payload.patient_id, lines, user, stage="services", notes="Added at the cashier")]
        billed["unpriced"] = [*(billed.get("unpriced") or []), *(l["description"] for l in lines if not l["unit_price"])]
        from src.services.vaccines import link_doses
        with _tx() as conn:          # a vaccine already given is paid for by this line
            link_doses(conn, payload.patient_id)
    invalidate_cache_tags("hospital", "queue", "encounters", "patient_flow")
    realtime_hub.publish("encounter_updates", {"event": "service_visit", "encounter_id": eid})
    audit_event("service_visit_booked", {"lab_tests": payload.lab_tests, "scans": payload.scans,
                                         "drugs": [d.model_dump() for d in payload.drugs], "services": [s.model_dump() for s in payload.services],
                                         "patient_pays_labs": payload.patient_pays_labs},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(eid))
    return {"ok": True, "encounter": encounter, "already_active": already_active, **billed}


class SendToClinic(BaseModel):
    specialty: str = Field(min_length=2, max_length=80)
    doctor_id: Optional[str] = None
    reason: Optional[str] = Field(None, max_length=500)
    charge: bool = True          # false: no new consultation fee for this one


@router.get("/encounters/{encounter_id}/send-to-clinic")
def send_to_clinic_quote(encounter_id: int, specialty: str, doctor_id: Optional[str] = None, user=Depends(verify_jwt)):
    """What the other clinic's consultation adds to the bill, before the patient is sent."""
    from src.services import clinic_move
    return clinic_move.preview(encounter_id, specialty, doctor_id)


@router.post("/encounters/{encounter_id}/send-to-clinic")
def send_to_clinic(encounter_id: int, payload: SendToClinic, user=Depends(verify_jwt)):
    """The GP sends the patient to the physician: same visit, same number, now on that clinic's queue (services/clinic_move)."""
    from src.services import clinic_move
    out = clinic_move.send(encounter_id, payload.specialty, user, _resolve_author_name(user), doctor_id=payload.doctor_id,
                           reason=payload.reason, charge=payload.charge)
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters", "billing")
    audit_event("sent_to_clinic", {"from": out["from"], "to": out["to"], "doctor": out["doctor"], "reason": payload.reason, "charged": payload.charge},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {"event": "sent_to_clinic", "encounter_id": encounter_id, "queue_number": out["queue_number"]})
    return out


@router.get("/paper-clinic")
def paper_clinic(user=Depends(verify_jwt)):
    """Today's specialist clinic patients, whose doctors write on paper: what the pharmacy still has to enter."""
    from src.services import clinic_move
    return {"patients": clinic_move.paper_clinic()}


@router.get("/specialist-clinics")
def specialist_clinics_today(user=Depends(verify_jwt)):
    """Item 3.4: every specialist clinic (the consultation tariffs, General Practice aside) with today's queue:
    waiting to be seen, with the doctor, after the doctor (results, pharmacy, cashier), seen and gone home today,
    and the longest wait of anyone not yet seen. Busy clinics first; quiet ones follow so a clinic can be opened
    even before its first patient arrives."""
    from src.fin.db import q as _q, tx as _tx
    from src.services.hospital_ops import LIVE_QUEUE_SQL
    pre = list(PRE_DOCTOR_STATUSES)
    with _tx() as conn:
        rows = _q(conn, """
            WITH own AS (
                SELECT COALESCE(e.clinic_specialty, 'Antenatal') AS specialty, e.status, e.created_at
                FROM royan_encounters e
                WHERE e.external_source IS NULL AND (e.clinic_specialty IS NOT NULL OR e.visit_purpose = 'antenatal')
                  -- the same live queue as everywhere else (services/hospital_ops.py LIVE_QUEUE_SQL), plus today's
                  -- discharges for "seen and gone home today"
                  AND (({live})
                       OR (e.status = 'discharged' AND (e.discharge_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date))),
            -- the antenatal patients are on the Gynaecology queue too
            today AS (SELECT * FROM own UNION ALL SELECT 'Gynaecology', status, created_at FROM own WHERE specialty = 'Antenatal')
            SELECT t.specialty,
                   count(d.*) FILTER (WHERE d.status = ANY(%(pre)s)) AS waiting,
                   count(d.*) FILTER (WHERE d.status = 'consulting') AS with_doctor,
                   count(d.*) FILTER (WHERE d.status NOT IN ('discharged', 'consulting') AND NOT d.status = ANY(%(pre)s)) AS after_doctor,
                   count(d.*) FILTER (WHERE d.status = 'discharged') AS done_today,
                   max(EXTRACT(EPOCH FROM now() - d.created_at) / 60) FILTER (WHERE d.status = ANY(%(pre)s)) AS longest_wait_mins
            FROM (SELECT specialty FROM royan_consultation_tariffs WHERE is_active AND specialty <> 'General Practice'
                  UNION SELECT specialty FROM today) t
            LEFT JOIN today d ON d.specialty = t.specialty
            GROUP BY t.specialty""".replace("{live}", LIVE_QUEUE_SQL), {"pre": pre})
    for r in rows:
        for k in ("waiting", "with_doctor", "after_doctor", "done_today"):
            r[k] = int(r[k] or 0)
        r["active"] = r["waiting"] + r["with_doctor"] + r["after_doctor"]
        r["longest_wait_mins"] = int(r["longest_wait_mins"]) if r.get("longest_wait_mins") is not None else None
    rows.sort(key=lambda r: (-r["active"], -r["done_today"], r["specialty"]))
    return {"clinics": rows, "active": sum(r["active"] for r in rows if r["specialty"] != "Antenatal")}     # counted once, under Gynaecology


@router.get("/walk-ins")
def front_desk_walk_ins(purpose: str = Query(..., pattern="^(lab|scan)$"), user=Depends(verify_jwt)):
    """Patients the front desk sent to the lab ("Lab test only") or to ScanCare ("Scan only") who are still in the
    building. The desk does not pick the tests: the attendant adds them here, then sends the patient to the cashier.
    Each row carries what has been ordered so far and whether it is on a bill yet."""
    from src.fin.db import q as _q, tx as _tx
    orders_sql = ("""SELECT o.id, o.test_name, o.status, EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.source='lab_order'
                            AND i.source_id=o.id::text) AS billed
                     FROM royan_lab_orders o WHERE o.encounter_id=%s AND COALESCE(o.status,'') <> 'cancelled' ORDER BY o.id"""
                  if purpose == "lab" else
                  """SELECT o.id, o.test_name, o.status, EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.source='radiology_order'
                            AND i.source_id=o.id::text) AS billed
                     FROM royan_radiology_orders o WHERE o.encounter_id=%s AND COALESCE(o.status,'') <> 'cancelled' ORDER BY o.id""")
    with _tx() as conn:
        rows = _q(conn, """
            SELECT e.id AS encounter_id, e.queue_number, e.status, e.payer_type, e.created_at, e.chief_complaint,
                   p.id AS patient_id, p.mrn, p.first_name, p.last_name, p.gender, p.date_of_birth
            FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
            WHERE e.external_source IS NULL AND e.visit_purpose = %s AND e.status NOT IN ('discharged', 'cancelled')
              AND e.created_at > now() - interval '2 days'
            ORDER BY e.created_at""", (purpose,))
        for r in rows:
            r["patient_name"] = f"{r.pop('first_name') or ''} {r.pop('last_name') or ''}".strip()
            r["orders"] = _q(conn, orders_sql, (r["encounter_id"],))
            r["unbilled"] = sum(1 for o in r["orders"] if not o["billed"])
    # once a test is added it is billed and waits in the order queue; the patient leaves this card (client, 17 Dec 2026)
    rows = [r for r in rows if not r["orders"]]
    from src.services.who_pays import attach as _who_pays
    _who_pays(rows)
    return {"walk_ins": rows, "count": len(rows)}


@router.get("/staff-schemes")
def list_staff_schemes(user=Depends(verify_jwt)):
    """The RHS staff schemes the front desk can bill a staff visit to (ROYAN STAFF first)."""
    from src.services.coverage import staff_schemes
    return {"schemes": staff_schemes()}


# ─── Prompt doctor (item 4.2) ────────────────────────────────────────────────

class DoctorPromptCreate(BaseModel):
    reason: str = Field(..., description="waiting | urgent_result | attention | other")
    message: Optional[str] = None
    channels: list[str] = Field(default_factory=lambda: ["app", "sms"])
    doctor_staff_id: Optional[str] = None
    doctor_user_id: Optional[str] = None


class DoctorPromptReply(BaseModel):
    response: str = Field(..., description="coming | ten_minutes | seen | cannot")


def _prompt_call(fn, *args, **kwargs):
    from src.services.doctor_prompts import PromptError
    try:
        return fn(*args, **kwargs)
    except PromptError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)


@router.post("/encounters/{encounter_id}/prompt-doctor", status_code=201)
def prompt_doctor(encounter_id: int, payload: DoctorPromptCreate, user=Depends(verify_jwt)):
    """Tell a doctor this patient needs them: in the app, and by SMS and/or email. Defaults to the patient's doctor."""
    from src.services import doctor_prompts as dp
    out = _prompt_call(dp.send_prompt, encounter_id, user, payload.reason, payload.message, payload.channels,
                       payload.doctor_staff_id, payload.doctor_user_id)
    audit_event("doctor_prompted", {"prompt_id": out["prompt_id"], "reason": payload.reason, "doctor": out["doctor"]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return out


@router.get("/encounters/{encounter_id}/doctor-prompts")
def list_doctor_prompts(encounter_id: int, user=Depends(verify_jwt)):
    """Prompts sent about this visit and the doctors' answers, newest first."""
    from src.services import doctor_prompts as dp
    return {"prompts": dp.encounter_prompts(encounter_id)}


@router.get("/doctor-prompts/contact")
def doctor_prompt_contact(staff_id: Optional[str] = Query(None), user_id: Optional[str] = Query(None), user=Depends(verify_jwt)):
    """How a doctor can be reached: in the app (has a login), by SMS (phone on file), by email (email on file)."""
    from src.services import doctor_prompts as dp
    return dp.contact_options(staff_id, user_id)


@router.get("/doctor-prompts/mine")
def my_doctor_prompts(user=Depends(verify_jwt)):
    """Prompts to me that I have not answered: the doctor's pop-up."""
    from src.services import doctor_prompts as dp
    sub = str(user.get("sub") or "")
    return {"prompts": dp.my_open_prompts(sub) if len(sub) == 36 else []}


@router.post("/doctor-prompts/{prompt_id}/respond")
def respond_doctor_prompt(prompt_id: int, payload: DoctorPromptReply, user=Depends(verify_jwt)):
    from src.services import doctor_prompts as dp
    out = _prompt_call(dp.respond, prompt_id, str(user.get("sub") or ""), payload.response)
    audit_event("doctor_prompt_answered", {"prompt_id": prompt_id, "response": payload.response},
                actor_id=user.get("sub"), subject_type="doctor_prompt", subject_id=str(prompt_id))
    return out


@router.get("/doctors-today")
async def doctors_today(user=Depends(verify_jwt)):
    """Doctors on seat today for the check-in picker: in a consulting room, on the work clock, or on
    today's roster - and not on leave. Each with their room and how many patients are waiting for them."""
    from src.fin.db import q, tx
    from fastapi.concurrency import run_in_threadpool

    def build():
        with tx() as conn:
            return q(conn, """
                WITH d AS (
                  SELECT s.id::text AS id, s.full_name, s.department, s.specialty, s.user_id
                  FROM royan_staff s
                  WHERE royan_sees_patients(s.id)),   -- doctors only: managers and administrators are not offered (migration 328)
                room AS (SELECT doctor_id::text AS id, room FROM royan_room_assignments WHERE assigned_on=CURRENT_DATE),
                clock AS (SELECT DISTINCT user_id FROM staff_time_sessions WHERE ended_at IS NULL),
                -- signed in to Roy and active in the last few minutes counts as in today
                online AS (SELECT DISTINCT user_id::text AS uid FROM royan_presence_sessions
                           WHERE last_seen_at > now() - make_interval(secs => %s)),
                roster AS (SELECT DISTINCT staff_id::text AS id, MIN(start_time::text) AS starts, MAX(end_time::text) AS ends
                           FROM royan_staff_shifts WHERE shift_date=CURRENT_DATE AND COALESCE(status,'scheduled') <> 'cancelled'
                           GROUP BY 1),
                leave AS (SELECT DISTINCT staff_id::text AS id FROM royan_leave_requests
                          WHERE status='approved' AND CURRENT_DATE BETWEEN start_date AND end_date),
                load AS (SELECT doctor_id::text AS id, COUNT(*) AS waiting FROM royan_encounters
                         WHERE external_source IS NULL AND created_at::date=CURRENT_DATE
                           AND status NOT IN ('discharged','closed','consulting','in_consultation') GROUP BY 1)
,
                -- Item 2.4: the first-visit fee the desk will charge for this doctor - their own fee, else their
                -- specialty's (or the tariff finance linked them to), else General Practice. Same order as consultation_quote.
                gp AS (SELECT s.base_price FROM royan_consultation_tariffs t JOIN royan_service_catalog s ON s.id=t.initial_service_id
                       WHERE t.specialty='General Practice'),
                fee AS (SELECT d.id, f.initial_fee AS own_fee, t.specialty AS fee_specialty, t.base_price AS tariff_fee
                        FROM d LEFT JOIN royan_doctor_consultation_fees f ON f.doctor_id::text = d.id
                        LEFT JOIN LATERAL (SELECT t.specialty, s.base_price FROM royan_consultation_tariffs t
                                           LEFT JOIN royan_service_catalog s ON s.id=t.initial_service_id
                                           WHERE t.is_active AND (t.id=f.tariff_id OR lower(t.specialty)=lower(d.specialty))
                                           ORDER BY (t.id IS NOT DISTINCT FROM f.tariff_id) DESC LIMIT 1) t ON true)
                SELECT d.id, d.full_name, d.department, d.specialty, room.room, (c.user_id IS NOT NULL) AS on_clock,
                       (o.uid IS NOT NULL) AS online,
                       (r.id IS NOT NULL) AS rostered, r.starts, r.ends, (l.id IS NOT NULL) AS on_leave,
                       COALESCE(load.waiting, 0) AS waiting,
                       COALESCE(fee.own_fee, fee.tariff_fee, (SELECT base_price FROM gp)) AS consultation_fee,
                       COALESCE(fee.fee_specialty, 'General Practice') AS fee_specialty, (fee.own_fee IS NOT NULL) AS own_fee
                FROM d LEFT JOIN room ON room.id=d.id LEFT JOIN clock c ON c.user_id=d.user_id
                LEFT JOIN online o ON o.uid=d.user_id::text
                LEFT JOIN roster r ON r.id=d.id LEFT JOIN leave l ON l.id=d.id LEFT JOIN load ON load.id=d.id
                LEFT JOIN fee ON fee.id=d.id
                ORDER BY (room.room IS NULL), (c.user_id IS NULL AND o.uid IS NULL), (r.id IS NULL), d.full_name""",
                     (PRESENCE_STALE_SECONDS,))

    rows = await run_in_threadpool(build)
    for r in rows:
        r["on_seat"] = bool((r["room"] or r["on_clock"] or r["online"] or r["rostered"]) and not r["on_leave"])
    return {"doctors": rows, "on_seat": sum(1 for r in rows if r["on_seat"]), "total": len(rows)}


class DoctorListing(BaseModel):
    listed: Optional[bool] = None   # true / false: an administrator's decision; null: go by the staff record


@router.get("/doctors-listed")
def doctors_listed(user=Depends(require_role("admin", "management", "hr"))):
    """Who was taken off (or put on) the doctors' list by hand, to undo it."""
    from src.fin.db import q, tx
    with tx() as conn:
        return {"staff": q(conn, """SELECT id::text AS id, full_name, designation, department, listed_as_doctor AS listed FROM royan_staff
                                    WHERE listed_as_doctor IS NOT NULL ORDER BY full_name""")}


@router.patch("/doctors/{staff_id}/listed")
def set_doctor_listed(staff_id: str, payload: DoctorListing, user=Depends(require_role("admin", "management", "hr"))):
    """Take a person off the doctors' list (front desk, rota, booking, emergencies) who is not a doctor, or put them back."""
    from src.fin.db import q1, tx
    try:
        uuid.UUID(staff_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Staff member not found")
    with tx() as conn:
        row = q1(conn, "UPDATE royan_staff SET listed_as_doctor = %s WHERE id = %s RETURNING full_name", (payload.listed, staff_id))
    if not row:
        raise HTTPException(status_code=404, detail="Staff member not found")
    audit_event("doctor_listing_set", {"name": row["full_name"], "listed": payload.listed}, actor_id=user.get("sub"),
                subject_type="staff", subject_id=staff_id)
    return {"ok": True}


@router.get("/nurses-online")
async def nurses_online(user=Depends(verify_jwt)):
    """Nurses who can take a patient now - signed in to Roy and active in the last few minutes, or on the work
    clock - and not on leave. The OPD queue's nurse picker offers only these (client walkthrough, 8 Dec 2026)."""
    from src.fin.db import q, tx
    from fastapi.concurrency import run_in_threadpool

    def build():
        with tx() as conn:
            return q(conn, """
                SELECT s.id::text AS id, s.full_name, s.email
                FROM royan_staff s
                WHERE s.role IN ('nurse', 'nursing') AND s.quarantined_at IS NULL AND COALESCE(s.is_active, true)
                  AND (EXISTS (SELECT 1 FROM royan_presence_sessions p WHERE p.user_id::text = s.user_id::text
                               AND p.last_seen_at > now() - make_interval(secs => %s))
                       OR EXISTS (SELECT 1 FROM staff_time_sessions t WHERE t.user_id = s.user_id AND t.ended_at IS NULL))
                  AND NOT EXISTS (SELECT 1 FROM royan_leave_requests l WHERE l.staff_id::text = s.id::text
                                  AND l.status='approved' AND CURRENT_DATE BETWEEN l.start_date AND l.end_date)
                ORDER BY s.full_name""", (PRESENCE_STALE_SECONDS,))

    def mine():
        # who is signed in, and every nurse: the vitals room names whoever takes the vitals (nurses, 23 Dec 2026)
        with tx() as conn:
            me = q(conn, """SELECT id::text AS id, full_name FROM royan_staff WHERE user_id::text = %s AND quarantined_at IS NULL
                             ORDER BY (role IN ('nurse', 'nursing')) DESC LIMIT 1""", (str(user.get("sub") or ""),))
            every = q(conn, """SELECT id::text AS id, full_name FROM royan_staff WHERE role IN ('nurse', 'nursing')
                                AND quarantined_at IS NULL AND COALESCE(is_active, true) AND full_name IS NOT NULL ORDER BY full_name""")
        return (me[0] if me else None), every

    me, every = await run_in_threadpool(mine)
    return {"nurses": await run_in_threadpool(build), "me": me, "all": every}


@router.get("/patients/{patient_id}/active-encounter")
def get_active_encounter(patient_id: str, user=Depends(verify_jwt)):
    """Lets front-desk/queue UIs check *before* submitting whether a patient
    already has an active encounter, so the 'can't double-book' rule can be
    surfaced as a clear, proactive lock rather than a silent no-op discovered
    only after the fact. Accepts either a numeric patient id or an MRN, same
    as open_encounter above, since the Queue page's dialog collects a raw MRN."""
    resolved_id = _resolve_patient_id(patient_id)
    return {"active_encounter": _find_active_encounter(resolved_id), "results_visit": _results_visit(resolved_id)}


@router.get("/patients/{patient_id}/diagnosis")
def patient_diagnosis(patient_id: int, user=Depends(verify_jwt)):
    """The patient's diagnosis now (the latest visit that has one) and those before it, for the side panel."""
    from src.fin.db import tx
    from src.services.diagnosis import of_patient
    with tx() as conn:
        return {"diagnoses": of_patient(conn, patient_id)}


@router.get("/encounters")
def list_encounters(
    status: Optional[str] = Query(None),
    department: Optional[str] = Query(None),
    doctor: Optional[str] = Query(None),
    patient_id: Optional[int] = Query(None),
    clinic: Optional[str] = Query(None, description="Item 3.4: one specialist clinic's queue, e.g. Cardiology; all = every clinic"),
    active_only: bool = Query(
        False,
        description="If true and no status filter is given, return all non-discharged encounters",
    ),
    exclude_inpatients: bool = Query(
        False,
        description="If true, drop encounters whose patient currently occupies a bed — the OPD queue uses this so an "
                    "admitted patient leaves OPD and appears only on the IPD board.",
    ),
    within_hours: Optional[int] = Query(None, ge=1, le=24 * 31,
                                        description="Only visits opened in the last N hours; 24 is the OPD queue's day: since midnight"),
    older_than_hours: Optional[int] = Query(None, ge=1, le=24 * 365,
                                            description="Only visits opened MORE than N hours ago: the visits left open from earlier "
                                                        "days, which are not on today's queue (Queue & Flow's 'Open from earlier days')"),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(verify_jwt),
):
    # Live queue = native encounters only (external_source IS NULL). Any
    # imported/synthetic row — Hope historical data or a synbot_repair
    # ancillary bucket (see repair_shared_encounter_keys.py) — must never
    # count as an active queue entry. This filter has to run in SQL BEFORE
    # the limit: filtering client-side after LIMIT (the previous approach,
    # and it only excluded 'hope') let a batch of same-timestamp synthetic
    # rows silently crowd out real entries whenever they sorted first.
    query = (
        db.table(TABLE_ENCOUNTERS)
        .select("*")
        .is_("external_source", None)
        .order("created_at", desc=True)
        .limit(limit)
    )
    if status:
        if status not in ENCOUNTER_STATUS_ALLOWED:
            raise HTTPException(status_code=422, detail=f"Unknown status '{status}'")
        query = query.eq("status", status)
    elif active_only:
        # "discharged" is the only terminal status (ENCOUNTER_STATUS_ALLOWED,
        # constants.py) — every other status is a patient still under active
        # care. Computed here so every consumer (Nursing Station's worklist,
        # NurseDashboard's Active Inpatients card) shares one definition of
        # "active" instead of re-deriving it client-side.
        query = query.neq("status", "discharged")
    if department:
        query = query.eq("department", department)
    if doctor:
        # `doctor` is the assigned doctor's royan_staff.id (uuid FK) — the
        # legacy free-text `consulting_doctor` column is display-only and
        # never a reliable match target (nurses type arbitrary names into it).
        query = query.eq("doctor_id", doctor)
    if clinic and clinic.lower() == "antenatal":
        # The desk's "Antenatal" visit type is the antenatal clinic too (walkthrough, 9 Dec 2026: the clinic showed nobody)
        # (and no longer, once the patient is sent on to another clinic)
        query = query.or_("clinic_specialty.eq.Antenatal,visit_purpose.eq.antenatal").or_("clinic_specialty.eq.Antenatal,clinic_specialty.is.null")
    elif clinic and clinic.lower() == "all":
        # everybody in any specialist clinic, each visit once (an empty clinic is never "not -")
        query = query.or_("clinic_specialty.neq.-,visit_purpose.eq.antenatal")
    elif clinic and clinic.lower() == "gynaecology":
        # An antenatal patient is the gynaecologist's patient: on the Gynaecology queue as well (client, 18 Dec 2026)
        query = query.or_("clinic_specialty.eq.Gynaecology,clinic_specialty.eq.Antenatal,visit_purpose.eq.antenatal").or_(
            "clinic_specialty.eq.Gynaecology,clinic_specialty.eq.Antenatal,clinic_specialty.is.null")
    elif clinic:
        query = query.eq("clinic_specialty", clinic)
    if patient_id:
        query = query.eq("patient_id", patient_id)
    if within_hours:
        since = (queue_start() if within_hours == 24 else datetime.now(timezone.utc) - timedelta(hours=within_hours)).astimezone(timezone.utc).isoformat()
        # back today for a result from an earlier visit: on today's queue again
        query = query.or_(f"created_at.gte.{since},results_returned_at.gte.{since}")
    if older_than_hours:
        before = (queue_start() if older_than_hours == 24 else datetime.now(timezone.utc) - timedelta(hours=older_than_hours)).astimezone(timezone.utc).isoformat()
        query = query.lt("created_at", before).or_(f"results_returned_at.is.null,results_returned_at.lt.{before}")
    if (within_hours or older_than_hours) and not status:
        # gone home until the result is out: under "Coming back for results", not on the queue (30 days, then left open)
        month = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
        query = query.or_(f"results_plan.is.null,results_plan.neq.returning,created_at.lt.{month}")
    result = query.execute()
    encounters = _enrich_encounters(result.data or [])

    # An admitted patient belongs on the IPD board, not the OPD queue. Bed
    # occupancy is the fact on the ground (an inpatient is someone in a bed), so
    # the OPD view asks us to drop any encounter whose patient currently holds a
    # bed. Scoped to this flag — other consumers (a patient_id lookup, the
    # nursing worklist) still see every active encounter.
    if exclude_inpatients and encounters:
        try:
            bedded_rows = (
                db.table(TABLE_BEDS).select("current_patient_id")
                # This wrapper spells IS NOT NULL as is_(col, "not.null"); .not_.is_() fails at runtime.
                .is_("current_patient_id", "not.null").execute().data or []
            )
            bedded = {r["current_patient_id"] for r in bedded_rows if r.get("current_patient_id") is not None}
            if bedded:
                encounters = [e for e in encounters if e.get("patient_id") not in bedded]
            # A patient registered as Inpatient at the desk is on the IPD side (waiting for a bed), never on OPD.
            encounters = [e for e in encounters if (e.get("encounter_type") or "") != "inpatient"]
        except Exception as exc:
            logger.warning("exclude_inpatients filter failed: %s", exc)

    owed = _outstanding_by_encounter([e["id"] for e in encounters if e.get("id")])
    from src.services import stage_billing
    for e in encounters:
        e["amount_owed"] = round(owed.get(int(e["id"]), 0.0), 2) if e.get("id") else 0.0
        # Royan's flow (training, 2 Dec 2026): vitals -> pay the consultation -> doctor -> pay for what was ordered
        # -> services. Flag a patient who still owes before the doctor, so the queue shows "Pay first".
        e["pay_first"] = None
        back = e.get("status") == "awaiting_results" and bool(e.get("results_returned_at"))
        if e["amount_owed"] > 0 and (e.get("status") in PRE_DOCTOR_STATUSES or back):
            c = stage_billing.visit_clearance(e["id"], desk_only=back)
            if not c["ok"]:
                e["pay_first"] = {"owed": c.get("owed", e["amount_owed"]), "bills": c.get("bills", []), "reason": c["reason"]}
    try:
        from src.services import vitals_recheck
        vitals_recheck.attach(encounters)
    except Exception as exc:
        logger.warning("Vitals recheck could not be read: %s", exc)
    return {"encounters": encounters, "count": len(encounters)}


# Before the first consultation. A patient back from the lab for a results review ("awaiting_results") has already
# paid the consultation, and every ordered service has its own gate (stage_billing.require_clearance).
PRE_DOCTOR_STATUSES = {"patient_registered", "triaged", "nurse_assessment", "called"}


def _hold_until_paid(encounter: dict) -> None:
    """Royan (training, 2 Dec 2026): the consultation is paid before the patient sees the doctor. Private outpatients
    only - HMO and staff schemes are claimed, admitted patients run a bill, and an emergency is never held
    (stage_billing.visit_clearance). Raises 402 with what is owed."""
    if encounter.get("status") in PRE_DOCTOR_STATUSES:
        from src.services import stage_billing
        stage_billing.require_visit_clearance(encounter["id"])
    elif encounter.get("status") == "awaiting_results" and encounter.get("results_returned_at"):
        from src.services import stage_billing      # back on another day: the result review is paid first
        stage_billing.require_visit_clearance(encounter["id"], desk_only=True)


# ── Waiting for a result (client, 17 Dec 2026) ──────────────────────────────────────────────────────────────────────
# The patient keeps the same visit and the same number. Waiting in the hospital: they stay on the queue, the doctor reads
# the result and calls them in (the board shows it), nothing more is charged. Gone home: the visit waits under "Coming
# back for results"; when they arrive the desk presses one button and they are on the queue again. Another day, the
# result review is charged; the same day, nothing.

@router.post("/encounters/{encounter_id}/results-call")
def call_for_results(encounter_id: int, payload: CallPatientRequest, user=Depends(verify_jwt)):
    """The doctor has read the result and will see the patient now: it shows on the queue and on the waiting-room board."""
    enc = _get_encounter(encounter_id)
    if enc["status"] not in ("awaiting_results", "lab_ordered"):
        raise HTTPException(status_code=409, detail="This patient is not waiting for a result")
    if enc.get("results_plan") == "returning":
        raise HTTPException(status_code=409, detail="This patient went home and has not come back yet - the front desk marks them as back when they arrive")
    _hold_until_paid(enc)
    up = {"results_called_at": datetime.now(timezone.utc).isoformat(), "results_called_by": user.get("sub")}
    if payload.room:
        up["consulting_room"] = payload.room
    db.table(TABLE_ENCOUNTERS).update(up).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("patient_called_for_results", {"room": payload.room}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    name = _enrich_encounters([enc])[0].get("patient_name")
    realtime_hub.publish("encounter_updates", {
        "event": "results_called", "encounter_id": encounter_id, "queue_number": enc.get("queue_number"), "patient_name": name,
        "room": payload.room or enc.get("consulting_room"), "doctor": enc.get("consulting_doctor"),
    })
    return {"ok": True, "encounter_id": encounter_id, "room": payload.room or enc.get("consulting_room")}


class ReadyToReview(BaseModel):
    room: Optional[str] = None
    test: Optional[str] = Field(None, max_length=200)


@router.post("/encounters/{encounter_id}/results-ready")
def doctor_ready_for_results(encounter_id: int, payload: ReadyToReview, user=Depends(verify_jwt)):
    """The doctor has the result and wants the patient (client, 17 Dec 2026). Waiting in the hospital: called in on the
    board. Gone home, or the visit is over: the front desk rings them. The front desk is told either way."""
    from src.fin.db import q as _q, tx as _tx
    from src.routers.requisitions import _name
    from src.services.staff_workspace import notify
    enc = _get_encounter(encounter_id)
    row = _enrich_encounters([dict(enc)])[0]
    here = enc["status"] in ("awaiting_results", "lab_ordered") and enc.get("results_plan") != "returning"
    if here:
        call_for_results(encounter_id, CallPatientRequest(room=payload.room), user)
    elif enc.get("results_plan") == "returning" and enc["status"] != "discharged":
        db.table(TABLE_ENCOUNTERS).update({"results_called_at": datetime.now(timezone.utc).isoformat(), "results_called_by": user.get("sub")}).eq("id", encounter_id).execute()
        invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    doctor, patient = _name(user), row.get("patient_name") or "the patient"
    room = payload.room or enc.get("consulting_room")
    phone = (db.table(TABLE_PATIENTS).select("phone").eq("id", enc["patient_id"]).limit(1).execute().data or [{}])[0].get("phone") if enc.get("patient_id") else None
    title = f"{doctor} is ready to review {payload.test or 'the result'} with {patient}"
    body = (f"Send {patient} in{f' to {room}' if room else ''}." if here else f"Ring {patient}{f' on {phone}' if phone else ''} and ask them to come in."
            if enc["status"] in ("discharged", "awaiting_results", "lab_ordered") else f"{patient} is still on a visit today.")
    with _tx() as conn:
        desk = [str(r["id"]) for r in _q(conn, "SELECT id FROM royan_users WHERE is_active AND 'receptionist' = ANY(roles)")]
        told = notify(conn, desk, "results_ready", "action", title, body, link_type="url", link_id="/hospital/front-desk", actor=user.get("sub"))
    audit_event("doctor_ready_for_results", {"test": payload.test, "called_in": here}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("workspace_updates", {"event": "notification", "users": desk})
    realtime_hub.publish("encounter_updates", {"event": "doctor_ready", "encounter_id": encounter_id, "title": title, "body": body, "phone": phone})
    return {"ok": True, "called_in": here, "phone": phone, "told": told}


class ResultsPlan(BaseModel):
    plan: Literal["waiting", "returning"]


@router.post("/encounters/{encounter_id}/results-plan")
def set_results_plan(encounter_id: int, payload: ResultsPlan, user=Depends(verify_jwt)):
    """A patient waiting for a result decides to go home and come back for it (or to wait after all)."""
    enc = _get_encounter(encounter_id)
    if enc["status"] not in ("lab_ordered", "awaiting_results"):
        raise HTTPException(status_code=409, detail="This patient is not waiting for a result")
    if payload.plan == "waiting" and enc.get("results_plan") == "returning":
        return results_return(encounter_id, user)
    db.table(TABLE_ENCOUNTERS).update({"results_plan": payload.plan, "review_after_results": True, "results_called_at": None}).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("results_plan_set", {"plan": payload.plan}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {"event": "results_plan", "encounter_id": encounter_id, "queue_number": enc.get("queue_number")})
    return {"ok": True, "encounter_id": encounter_id, "plan": payload.plan}


@router.get("/results-returns")
def list_results_returns(user=Depends(verify_jwt)):
    """Patients who went home to come back for a result: is it out yet, and their phone number to tell them."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """
            SELECT e.id, e.queue_number, e.status, e.created_at, e.consulting_doctor, e.results_called_at, p.id AS patient_id, p.mrn, p.phone,
                   trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name,
                   (e.created_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date AS same_day,
                   (SELECT string_agg(o.test_name, ', ' ORDER BY o.id) FROM royan_lab_orders o WHERE o.encounter_id = e.id
                     AND o.status NOT IN ('resulted','sent_out','cancelled')) AS labs_out,
                   (SELECT string_agg(o.test_name, ', ' ORDER BY o.id) FROM royan_radiology_orders o WHERE o.encounter_id = e.id
                     AND o.status NOT IN ('reported','completed','cancelled')) AS scans_out
            FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
            WHERE e.results_plan = 'returning' AND e.status <> 'discharged' AND e.external_source IS NULL
            ORDER BY (e.results_called_at IS NOT NULL) DESC, (e.status = 'awaiting_results') DESC, e.created_at DESC LIMIT 200""")
    for r in rows:
        r["still_out"] = ", ".join(x for x in (r.pop("labs_out"), r.pop("scans_out")) if x) or None
        r["ready"] = not r["still_out"]
    return {"visits": rows, "count": len(rows), "ready": sum(1 for r in rows if r["ready"])}


@router.post("/encounters/{encounter_id}/results-return")
def results_return(encounter_id: int, user=Depends(verify_jwt)):
    """The patient is back for the result: the same visit goes on, on today's queue. On another day than the visit the
    result review is billed (never a new consultation); the same day nothing is charged."""
    from zoneinfo import ZoneInfo
    enc = _get_encounter(encounter_id)
    if enc.get("results_plan") != "returning" or enc["status"] == "discharged":
        raise HTTPException(status_code=409, detail="This visit is not waiting for the patient to come back")
    lagos = ZoneInfo("Africa/Lagos")
    today = datetime.now(lagos).date()
    other_day = datetime.fromisoformat(str(enc["created_at"]).replace("Z", "+00:00")).astimezone(lagos).date() != today
    number = enc.get("queue_number") or ""
    up = {"results_plan": "waiting", "review_after_results": True, "results_called_at": None, "results_returned_at": datetime.now(timezone.utc).isoformat()}
    if other_day and number and not number.endswith("R"):
        up["queue_number"] = number = f"{number}R"        # today has its own OPD-003: the returning one reads OPD-003R
    db.table(TABLE_ENCOUNTERS).update(up).eq("id", encounter_id).execute()
    bill = None
    if other_day and enc["status"] not in PRE_DOCTOR_STATUSES:       # not seen yet: the consultation they paid for is still to come
        from src.services import stage_billing
        try:
            bill = (stage_billing.bill_result_review(encounter_id, user, today.isoformat()) or {}).get("bill")
        except Exception as exc:
            logger.exception("Result review bill failed for encounter %s: %s", encounter_id, exc)
            bill = {"error": "The result review could not be billed - the cashier can raise it from the visit."}
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("patient_back_for_results", {"other_day": other_day, "bill": (bill or {}).get("bill_number")}, actor_id=user.get("sub"),
                subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {"event": "back_for_results", "encounter_id": encounter_id, "queue_number": number})
    return {"ok": True, "encounter_id": encounter_id, "queue_number": number, "other_day": other_day, "bill": bill}


@router.get("/encounters/{encounter_id}")
def get_encounter(encounter_id: int, user=Depends(verify_jwt)):
    """Full encounter detail — everything that happened during this visit, in
    one round trip, so the frontend can render it as a single chronological
    story instead of a flat status/date summary. Each clinical domain
    (labs, radiology, prescriptions, billing) is returned as orders/records
    plus their outcomes (results, dispensing, payments) so the timeline can
    show both "ordered" and "resulted" as distinct moments."""
    encounter = _get_encounter(encounter_id)

    vitals = db.table(TABLE_VITALS).select("*").eq("encounter_id", encounter_id).order("recorded_at", desc=True).execute().data or []
    notes = with_addenda(mark_mine(db.table(TABLE_ENCOUNTER_NOTES).select("*").eq("encounter_id", encounter_id).order("created_at", desc=True).execute().data or [], user))

    labs = db.table(TABLE_LAB_ORDERS).select("*").eq("encounter_id", encounter_id).order("ordered_at", desc=True).execute().data or []
    lab_order_ids = [row["id"] for row in labs if row.get("id") is not None]
    lab_results = (
        db.table(TABLE_LAB_RESULTS).select("*").in_("lab_order_id", lab_order_ids).execute().data or []
        if lab_order_ids else []
    )

    radiology_orders = db.table(TABLE_RADIOLOGY_ORDERS).select("*").eq("encounter_id", encounter_id).order("ordered_at", desc=True).execute().data or []

    prescriptions = db.table(TABLE_PRESCRIPTIONS).select("*").eq("encounter_id", encounter_id).order("prescribed_at", desc=True).execute().data or []
    rx_ids = [row["id"] for row in prescriptions if row.get("id") is not None]
    dispensing = (
        db.table(TABLE_DISPENSING).select("*").in_("prescription_id", rx_ids).gt("quantity_dispensed", 0).execute().data or []
        if rx_ids else []
    )

    bills = db.table(TABLE_BILLING).select("*").eq("encounter_id", encounter_id).order("billed_at", desc=True).execute().data or []
    bill_ids = [row["id"] for row in bills if row.get("id") is not None]
    payments = (
        db.table(TABLE_PAYMENTS).select("*").in_("billing_id", bill_ids).order("received_at", desc=True).execute().data or []
        if bill_ids else []
    )

    # what Hope's doctor ordered that day (the pharmacy's sale says only what was handed over)
    doctor_orders: list = []
    if encounter.get("external_source") == "hope" and encounter.get("patient_id") and encounter.get("created_at"):
        try:
            from src.routers.dept_history import orders_of_day
            doctor_orders = orders_of_day(encounter["patient_id"], datetime.fromisoformat(str(encounter["created_at"]).replace("Z", "+00:00")).date())
        except Exception as exc:
            logger.warning("doctor orders of visit %s: %s", encounter_id, exc)

    from src.fin.db import tx as _tx
    from src.routers.scanned_notes import for_encounter
    with _tx() as conn:
        scanned = for_encounter(conn, encounter_id)

    return {
        "doctor_orders": doctor_orders,
        "scanned_notes": scanned,
        "encounter": _enrich_encounters([encounter])[0],
        "vitals": vitals,
        "notes": notes,
        "lab_orders": labs,
        "lab_results": lab_results,
        "radiology_orders": radiology_orders,
        "prescriptions": prescriptions,
        "dispensing": dispensing,
        "bills": bills,
        "payments": payments,
    }


@router.post("/encounters/{encounter_id}/triage")
def triage_encounter(encounter_id: int, payload: TriageRequest, user=Depends(verify_jwt)):
    encounter = _get_encounter(encounter_id)
    _assert_transition(encounter["status"], "triaged")

    triage_level = payload.triage_level or payload.triage_priority
    if triage_level == "standard":
        triage_level = "non_urgent"
    if triage_level not in TRIAGE_LEVELS:
        raise HTTPException(status_code=422, detail=f"triage_level must be one of {sorted(TRIAGE_LEVELS)}")

    updates = {
        "status": "triaged",
        "triage_level": triage_level,
        "triage_notes": payload.triage_notes,
        "chief_complaint": payload.chief_complaint or encounter.get("chief_complaint"),
        "triage_by": payload.triage_by or user.get("sub"),
        "triage_at": datetime.now(timezone.utc).isoformat(),
    }
    db.table(TABLE_ENCOUNTERS).update(updates).eq("id", encounter_id).execute()
    audit_event("encounter_triaged", {"level": triage_level}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    from src.services import nurse_assign
    nurse_assign.take(encounter_id, user)          # the nurse triaging is the patient's nurse, if nobody is (22 Dec 2026)
    return {"ok": True, "encounter_id": encounter_id, "status": "triaged"}


@router.post("/encounters/{encounter_id}/nurse-done")
def nurse_assessment_done(encounter_id: int, user=Depends(verify_jwt)):
    """Nurse marks vitals recorded — patient ready for doctor."""
    encounter = _get_encounter(encounter_id)
    _assert_transition(encounter["status"], "nurse_assessment")
    # vitals are never held for payment; the hold is before the doctor (_hold_until_paid on call / consult)
    now = datetime.now(timezone.utc).isoformat()
    db.table(TABLE_ENCOUNTERS).update({"status": "nurse_assessment", "nurse_done_at": now}).eq("id", encounter_id).execute()
    from src.services import nurse_assign
    nurse_assign.take(encounter_id, user)
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("nurse_assessment_done", {}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "nurse_done",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "department": encounter.get("department"),
    })
    return {"ok": True, "encounter_id": encounter_id, "status": "nurse_assessment"}


@router.post("/encounters/{encounter_id}/take-patient")
def take_patient(encounter_id: int, user=Depends(verify_jwt)):
    """A nurse opens Vitals for a patient nobody is assigned to: she is named as the patient's nurse straight away, so she
    does not pick her own name (client, 22 Dec 2026). Anyone else, or a patient another nurse has: nothing changes."""
    from src.services import nurse_assign
    me = nurse_assign.take(encounter_id, user)
    return {"ok": True, "assigned": bool(me), "assigned_nurse_id": (me or {}).get("id"), "assigned_nurse_name": (me or {}).get("full_name")}


@router.patch("/encounters/{encounter_id}/assign-nurse")
def assign_nurse(encounter_id: int, payload: AssignNurseRequest, user=Depends(verify_jwt)):
    """Assign (or clear) the nurse responsible for this patient's care —
    Hope's Outpatient Dashboard has this as a per-row dropdown; this app had
    no such concept at all until now."""
    _get_encounter(encounter_id)
    nurse_name = None
    if payload.nurse_id:
        nurse = db.table(TABLE_STAFF).select("id,full_name").eq("id", payload.nurse_id).limit(1).execute()
        if not nurse.data:
            raise HTTPException(status_code=404, detail=f"Staff {payload.nurse_id} not found")
        nurse_name = nurse.data[0].get("full_name")

    db.table(TABLE_ENCOUNTERS).update({"assigned_nurse_id": payload.nurse_id}).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event(
        "nurse_assigned" if payload.nurse_id else "nurse_unassigned",
        {"nurse_id": payload.nurse_id},
        actor_id=user.get("sub"),
        subject_type="encounter",
        subject_id=str(encounter_id),
    )
    realtime_hub.publish("encounter_updates", {
        "event": "nurse_assigned", "encounter_id": encounter_id, "nurse_id": payload.nurse_id,
    })
    return {"ok": True, "encounter_id": encounter_id, "assigned_nurse_id": payload.nurse_id, "assigned_nurse_name": nurse_name}


@router.post("/encounters/{encounter_id}/call")
def call_patient(encounter_id: int, payload: CallPatientRequest, user=Depends(verify_jwt)):
    """Doctor calls patient into the consulting room — appears on display board."""
    encounter = _get_encounter(encounter_id)
    _assert_transition(encounter["status"], "called")
    _hold_until_paid(encounter)
    now = datetime.now(timezone.utc).isoformat()
    updates = {"status": "called", "called_at": now}
    if payload.room:
        updates["consulting_room"] = payload.room
    db.table(TABLE_ENCOUNTERS).update(updates).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("patient_called", {"room": payload.room}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "patient_called",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "department": encounter.get("department"),
        "room": payload.room,
    })
    return {"ok": True, "encounter_id": encounter_id, "status": "called", "room": payload.room}


@router.post("/encounters/{encounter_id}/consult")
def record_consultation(encounter_id: int, payload: ConsultRequest, user=Depends(verify_jwt)):
    encounter = _get_encounter(encounter_id)
    # ENCOUNTER_STATUS_TRANSITIONS allows a "consulting" self-loop specifically so
    # this can be re-called on an already-consulting encounter to (re)assign the
    # doctor without requiring a status change.
    _assert_transition(encounter["status"], "consulting")
    # Pay the consultation first (2 Dec 2026, replaces the 14 Oct "pay after the doctor" flow).
    _hold_until_paid(encounter)

    # Resolve the doctor as a stable royan_staff.id FK, not a free-text name:
    # a hand-typed name (or the submitting nurse/receptionist's own JWT sub)
    # can never match the doctor_id filter the Doctor Dashboard queries by.
    # Explicit doctor_id from the request (doctor picker) wins; otherwise, if
    # the caller is themselves a doctor self-assigning from their own
    # dashboard, fall back to their own staff record.
    doctor_id = payload.doctor_id
    # A doctor starting the consultation is its doctor (client, 23 Dec 2026): the screens send the doctor the desk
    # picked, and another doctor seeing the patient left the visit with the desk's choice. A different doctor chosen
    # on purpose (someone sending the patient to a colleague) still wins.
    from src.services.visit_doctor import caller_doctor
    me = caller_doctor(user)
    if me and (not doctor_id or str(doctor_id) == str(encounter.get("doctor_id") or "")):
        doctor_id = me["id"]
        if str(encounter.get("doctor_id") or "") not in ("", me["id"]):
            audit_event("encounter_doctor_switched", {"from_id": encounter.get("doctor_id"), "from": encounter.get("consulting_doctor"),
                                                      "to_id": me["id"], "to": me["full_name"], "why": "The doctor started the consultation"},
                        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))

    doctor_name = payload.consulting_doctor
    if doctor_id and not doctor_name:
        staff = db.table(TABLE_STAFF).select("full_name,email").eq("id", doctor_id).limit(1).execute()
        if staff.data:
            doctor_name = staff.data[0].get("full_name") or staff.data[0].get("email")
    doctor_name = doctor_name or "doctor"

    updates = {
        "status": "consulting",
        "doctor_id": doctor_id,
        "consulting_doctor": doctor_name,
        "diagnosis_codes": payload.diagnosis_codes or [],
        "diagnosis_notes": payload.diagnosis_notes,
        "consultation_at": datetime.now(timezone.utc).isoformat(),
        "results_plan": None, "results_called_at": None,
    }
    if encounter["status"] == "awaiting_results":      # the same consultation goes on: its time and the doctor's diagnosis stay
        updates.pop("consultation_at")
        for k in ("diagnosis_codes", "diagnosis_notes"):
            if not updates[k]:
                updates.pop(k)
    db.table(TABLE_ENCOUNTERS).update(updates).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("encounter_consulting", {"doctor": doctor_name, "doctor_id": doctor_id}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "consultation_started",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "department": encounter.get("department"),
        "doctor": doctor_name,
        "doctor_id": doctor_id,
    })
    return {"ok": True, "encounter_id": encounter_id, "status": "consulting", "doctor_id": doctor_id}


@router.post("/encounters/{encounter_id}/take-over")
def take_over_visit(encounter_id: int, user=Depends(verify_jwt)):
    """The doctor opening an outpatient becomes the visit's doctor (services/visit_doctor.py)."""
    from src.services.visit_doctor import take_over
    out = take_over(encounter_id, user)
    if out.get("switched"):
        realtime_hub.publish("encounter_updates", {"event": "doctor_switched", "encounter_id": encounter_id, "doctor": out["to"]})
    return out


@router.post("/encounters/{encounter_id}/pause")
def pause_consultation(encounter_id: int, payload: PauseConsultationRequest, user=Depends(verify_jwt)):
    """Mark a consultation paused without changing its queue status — a
    display/ops-awareness flag, not a workflow state (the department blueprint
    names Pause/Resume as a quick action with no backing status of its own)."""
    encounter = _get_encounter(encounter_id)
    if encounter["status"] != "consulting":
        raise HTTPException(status_code=409, detail="Can only pause an encounter that is currently consulting")
    db.table(TABLE_ENCOUNTERS).update({
        "paused_at": datetime.now(timezone.utc).isoformat(),
        "paused_reason": payload.reason,
    }).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("consultation_paused", {"reason": payload.reason}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "consultation_paused", "encounter_id": encounter_id, "queue_number": encounter.get("queue_number"),
    })
    return {"ok": True, "encounter_id": encounter_id, "paused": True}


@router.post("/encounters/{encounter_id}/resume")
def resume_consultation(encounter_id: int, user=Depends(verify_jwt)):
    encounter = _get_encounter(encounter_id)
    db.table(TABLE_ENCOUNTERS).update({"paused_at": None, "paused_reason": None}).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("consultation_resumed", {}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "consultation_resumed", "encounter_id": encounter_id, "queue_number": encounter.get("queue_number"),
    })
    return {"ok": True, "encounter_id": encounter_id, "paused": False}


@router.post("/encounters/{encounter_id}/end-consultation")
def end_consultation(encounter_id: int, payload: EndConsultationRequest, user=Depends(verify_jwt)):
    """One-click 'End Consultation': evaluates what was ordered during the
    visit and auto-routes the encounter to the correct next queue, matching
    the department standard's requirement that ending a consultation triggers
    workflow evaluation rather than requiring the clinician to pick a status."""
    encounter = _get_encounter(encounter_id)
    if encounter["status"] in ("billing_pending", "discharged"):       # ended already: pressing it again is not an error
        return {"ok": True, "encounter_id": encounter_id, "status": encounter["status"], "routed_to": encounter["status"],
                "closed": encounter["status"] == "discharged" or _close_if_done(encounter_id), "routing_reason": "already ended",
                "evidence": {}, "billing": _send_to_cashier(encounter_id, user) if encounter["status"] == "billing_pending" else None}
    if encounter["status"] in PRE_DOCTOR_STATUSES and not encounter.get("bed_id"):
        db.table(TABLE_ENCOUNTERS).update({"status": "consulting"}).eq("id", encounter_id).execute()
        encounter = {**encounter, "status": "consulting"}
    if encounter["status"] not in ("consulting", "lab_ordered", "pharmacy_dispensing", "awaiting_results"):
        raise HTTPException(status_code=409, detail=f"Cannot end consultation from status '{encounter['status']}'")

    # No note is asked for: a simple consultation may have nothing to write (client, 18 Dec 2026). The panel says so first.
    has_note = bool(db.table(TABLE_ENCOUNTER_NOTES).select("id").eq("encounter_id", encounter_id).limit(1).execute().data)

    pending_labs = (
        db.table(TABLE_LAB_ORDERS).select("id").eq("encounter_id", encounter_id)
        .not_in("status", ["resulted", "cancelled"]).execute().data or []
    )
    # Scans are investigations too: a patient sent for a CT waits for results like one sent for a lab test
    # ("lab_ordered" = investigations outstanding). Before 4 Dec 2026 scans were not counted here.
    pending_labs += (
        db.table(TABLE_RADIOLOGY_ORDERS).select("id").eq("encounter_id", encounter_id)
        .not_in("status", ["reported", "completed", "cancelled"]).execute().data or []
    )
    pending_rx = [r for r in (
        db.table(TABLE_PRESCRIPTIONS).select("id,status,is_open").eq("encounter_id", encounter_id)
        .in_("status", ["pending", "partially_dispensed"]).execute().data or []
    ) if not (r.get("is_open") and r["status"] == "partially_dispensed")]     # a ward drug already being given holds nobody

    if payload.force_status:
        target, reason = payload.force_status, "clinician override"
    elif pending_labs:
        target, reason = "lab_ordered", (f"{len(pending_labs)} lab order(s) awaiting result - "
                                         + ("the patient comes back for them another day" if payload.results_plan == "returning"
                                            else "the doctor sees the patient again when they are back" if payload.review_results or payload.results_plan
                                            else "the visit moves on when they are back"))
    elif pending_rx:
        target, reason = "pharmacy_dispensing", f"{len(pending_rx)} prescription(s) pending dispensing"
    else:
        target, reason = "billing_pending", "no pending labs or prescriptions"

    review = bool(payload.review_results or payload.results_plan)
    plan = {"review_after_results": review, "results_called_at": None,
            "results_plan": (payload.results_plan or "waiting") if review and pending_labs else None}
    if target == encounter["status"]:
        db.table(TABLE_ENCOUNTERS).update(plan).eq("id", encounter_id).execute()     # the doctor may only be changing the plan
        realtime_hub.publish("encounter_updates", {"event": "results_plan", "encounter_id": encounter_id, "queue_number": encounter.get("queue_number")})
        # Already exactly where the evidence says it should be (e.g. doctor
        # re-clicks End Consultation on an encounter still awaiting a lab
        # result) — no transition needed; most statuses have no self-loop in
        # ENCOUNTER_STATUS_TRANSITIONS so _assert_transition would otherwise
        # reject this as an illegal no-op transition.
        billing = _send_to_cashier(encounter_id, user)
        return {
            "ok": True, "encounter_id": encounter_id, "status": target, "routed_to": target, "closed": _close_if_done(encounter_id),
            "routing_reason": f"already {target.replace('_', ' ')} — {reason}",
            "evidence": {"pending_labs": len(pending_labs), "pending_prescriptions": len(pending_rx)},
            "billing": billing,      # what was ordered since is still billed
        }

    _assert_transition(encounter["status"], target)
    db.table(TABLE_ENCOUNTERS).update({
        "status": target,
        "paused_at": None,
        "paused_reason": None,
        **plan,
    }).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    invalidate_patient_context(encounter["patient_id"])
    audit_event("consultation_ended", {"routed_to": target, "reason": reason, "note_written": has_note}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "consultation_ended", "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"), "status": target,
    })
    billing = _send_to_cashier(encounter_id, user)
    return {
        "ok": True, "encounter_id": encounter_id, "status": target, "routed_to": target, "closed": _close_if_done(encounter_id),
        "routing_reason": reason,
        "evidence": {"pending_labs": len(pending_labs), "pending_prescriptions": len(pending_rx)},
        "billing": billing,
    }


def _close_if_done(encounter_id: int) -> bool:
    """Nothing left to give or to pay: the visit closes and leaves the queue at once, not at the next sweep."""
    from src.services import visit_close
    try:
        return encounter_id in visit_close.sweep(encounter_id)
    except Exception as exc:
        logger.warning("closing visit %s after the consultation failed: %s", encounter_id, exc)
        return False


def _send_to_cashier(encounter_id: int, user: dict) -> dict:
    """Bill what the doctor ordered (lab, drugs; scans on a Scancare bill) so the patient pays before the services."""
    from src.services import stage_billing
    try:
        return stage_billing.bill_orders(encounter_id, user)
    except Exception as exc:
        logger.exception("Send-to-cashier billing failed for encounter %s: %s", encounter_id, exc)
        return {"bills": [], "error": "The orders could not be billed - the cashier can bill them from the encounter."}


@router.post("/encounters/{encounter_id}/send-to-cashier")
def send_to_cashier(encounter_id: int, user=Depends(verify_jwt)):
    """Doctor (or cashier): bill everything ordered so far that is not on a bill yet.

    Also called straight after an order is placed from the doctor's side-panel tabs (Prescribe, Lab, Imaging,
    Theatre), so those orders reach Billing & Cashier at once: before, they waited for End consultation, which
    needs a clinical note, and an order placed without one was never billed. An admitted patient's orders stay
    on the running inpatient bill (settled at discharge), so nothing is billed here for them."""
    enc = _get_encounter(encounter_id)
    if (enc.get("encounter_type") or "outpatient") != "outpatient" or enc.get("bed_id"):
        return {"ok": True, "bills": [], "admitted": True}
    return {"ok": True, **(_send_to_cashier(encounter_id, user))}


@router.post("/encounters/{encounter_id}/advance")
def advance_encounter(encounter_id: int, payload: AdvanceRequest, user=Depends(verify_jwt)):
    encounter = _get_encounter(encounter_id)
    _assert_transition(encounter["status"], payload.new_status)
    if payload.new_status == "discharged":
        raise HTTPException(status_code=400, detail="Use POST /encounters/{id}/discharge to discharge a patient")
    db.table(TABLE_ENCOUNTERS).update({"status": payload.new_status}).eq("id", encounter_id).execute()
    invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters")
    audit_event("encounter_advanced", {"to": payload.new_status, "notes": payload.notes}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "encounter_advanced",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "department": encounter.get("department"),
        "status": payload.new_status,
    })
    return {"ok": True, "encounter_id": encounter_id, "status": payload.new_status}


@router.get("/encounters/{encounter_id}/discharge-summary/draft")
def discharge_summary_draft(encounter_id: int, disposition: Optional[str] = None, user=Depends(verify_jwt)):
    """Item 4.4: the discharge summary written out from the visit, for the doctor to edit (or ignore)."""
    from src.services import discharge_summary as ds
    try:
        return ds.draft(encounter_id, disposition)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/encounters/{encounter_id}/discharge-summary/pdf")
def discharge_summary_pdf(encounter_id: int, user=Depends(verify_jwt)):
    """The saved discharge summary on the letterhead, to print or hand to the patient."""
    from fastapi.responses import Response
    from src.services import discharge_summary as ds
    try:
        body, name = ds.pdf(encounter_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return Response(body, media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="{name}"'})


def assert_summary_finished(text: Optional[str]) -> None:
    """A drafted summary still carrying its [to complete] gaps is not saved: the doctor fills them in or deletes them."""
    from src.services.discharge_summary import unfinished
    if unfinished(text):
        raise HTTPException(status_code=422, detail="The discharge summary still has [to complete] gaps - fill them in (condition at discharge, follow-up) or remove them.")


@router.post("/encounters/{encounter_id}/discharge")
def discharge_encounter(encounter_id: int, payload: DischargeRequest, user=Depends(verify_jwt)):
    encounter = _get_encounter(encounter_id)
    # A patient in a bed can go home from any step: the ward moves back and forth between them all stay (client, 17 Dec 2026)
    if not encounter.get("bed_id") or encounter["status"] == "discharged":
        _assert_transition(encounter["status"], "discharged")
    assert_summary_finished(payload.discharge_summary)

    has_note = db.table(TABLE_ENCOUNTER_NOTES).select("id").eq("encounter_id", encounter_id).limit(1).execute().data
    if not has_note:             # the doctor's own sheet, scanned, is the note
        has_note = db.table("royan_patient_documents").select("id").eq("encounter_id", encounter_id).eq("kind", "physician_note").is_("removed_at", None).limit(1).execute().data
    if not has_note:
        raise HTTPException(status_code=422, detail="At least one clinical note is required before discharge.")
    from src.services.emergency import settle
    settle(encounter_id, user)
    if encounter.get("bed_id"):   # admitted: the nights and what the ward used are billed before the visit closes
        from src.services.stay_billing import bill_stay
        bill_stay(encounter_id, user)
    owed = _outstanding_by_encounter([encounter_id]).get(encounter_id, 0.0)
    if owed > 0.009:
        from src.services.stay_billing import voided_hint
        raise HTTPException(status_code=409, detail=f"₦{owed:,.2f} is still unpaid on this visit - the patient pays at the cashier before discharge.{voided_hint(encounter_id)}")

    now = datetime.now(timezone.utc).isoformat()
    updates = {
        "status": "discharged",
        "discharge_summary": payload.discharge_summary,
        "discharge_by": user.get("sub") or "system",
        "discharge_at": now,
    }
    db.table(TABLE_ENCOUNTERS).update(updates).eq("id", encounter_id).execute()
    if encounter.get("bed_id"):      # the bed goes with them, as it does when the ward discharges
        db.table("royan_beds").update({"status": "available", "current_patient_id": None, "current_encounter_id": None,
                                       "admitted_at": None}).eq("current_encounter_id", encounter_id).execute()
        try:
            from src.services.hope_inpatients import close_stay
            close_stay(encounter_id)
        except Exception as exc:
            logger.warning("Closing the Hope stay of encounter %s failed: %s", encounter_id, exc)
        invalidate_cache_tags("hospital", "wards", "queue")
    audit_event("encounter_discharged", {"summary_len": len(payload.discharge_summary)}, actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    realtime_hub.publish("encounter_updates", {
        "event": "encounter_discharged",
        "encounter_id": encounter_id,
        "queue_number": encounter.get("queue_number"),
        "department": encounter.get("department"),
    })

    # If this encounter was opened from an appointment arrival (see
    # appointments.py's mark_arrived), that appointment is still sitting in
    # "arrived" — nothing ever moved it forward, so it lingered on the
    # calendar/appointments list indefinitely even after the visit was
    # actually done. Close the loop: a completed visit completes the booking
    # that brought the patient in.
    try:
        linked = (
            db.table(TABLE_APPOINTMENTS)
            .select("id,status")
            .eq("encounter_id", encounter_id)
            .in_("status", ["arrived", "booked", "confirmed"])
            .execute()
        ).data or []
        for appt in linked:
            db.table(TABLE_APPOINTMENTS).update({"status": "completed"}).eq("id", appt["id"]).execute()
            audit_event("appointment_completed", {"reason": "encounter_discharged"}, actor_id=user.get("sub"), subject_type="appointment", subject_id=str(appt["id"]))
            realtime_hub.publish("appointment_updates", {
                "event": "appointment_completed",
                "appointment_id": appt["id"],
            })
    except Exception as exc:
        logger.warning("Auto-completing linked appointment failed for encounter %s: %s", encounter_id, exc)

    return {"ok": True, "encounter_id": encounter_id, "status": "discharged", "discharged_at": now}


# ─── Encounter Notes ──────────────────────────────────────────────────────────

@router.post("/encounters/{encounter_id}/notes", status_code=201)
def add_encounter_note(encounter_id: int, payload: EncounterNoteCreate, user=Depends(verify_jwt)):
    """Add a clinical note to an encounter, either free-text (note_type) or
    picked from the Notes Master catalog (note_title_id — resolves note_type
    from the title's category and denormalizes the title text onto the row)."""
    encounter = _get_encounter(encounter_id)

    note_type = payload.note_type
    note_title = payload.note_title
    if payload.note_title_id is not None:
        title_row = db.table(TABLE_NOTE_TITLES).select("title,category").eq("id", payload.note_title_id).execute()
        if title_row.data:
            note_type = title_row.data[0]["category"]
            note_title = note_title or title_row.data[0]["title"]

    content = payload.content
    if not content:
        content = " | ".join(filter(None, [
            f"S: {payload.subjective}" if payload.subjective else "",
            f"O: {payload.objective}" if payload.objective else "",
            f"A: {payload.assessment}" if payload.assessment else "",
            f"P: {payload.plan}" if payload.plan else "",
        ]))
    if not content:
        raise HTTPException(status_code=422, detail="Note must have content or at least one SOAP field")

    signed_by = _resolve_staff_id_for_user(user) if payload.sign else None   # whoever writes it signs it, never another name

    data = {
        "encounter_id": encounter_id,
        "patient_id": encounter["patient_id"],
        "note_type": note_type,
        "note_title_id": payload.note_title_id,
        "note_title": note_title,
        "content": content,
        "subjective": payload.subjective,
        "objective": payload.objective,
        "assessment": payload.assessment,
        "plan": payload.plan,
        "icd10_codes": payload.icd10_codes,
        "vitals_id": payload.vitals_id,
        "author_id": user.get("sub"),
        "author_name": _resolve_author_name(user),
    }
    if signed_by:
        data["signed_by"] = signed_by
        data["signed_at"] = datetime.now(timezone.utc).isoformat()
    try:
        result = db.table(TABLE_ENCOUNTER_NOTES).insert(data).execute()
    except Exception as exc:
        logger.error("Encounter note insert failed: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save encounter note")
    if note_type == "soap" and payload.subjective:      # signed: it is no longer one to finish
        try:
            from src.services import note_drafts
            begun = note_drafts.begun_by(encounter_id, str(user.get("sub")))
            if begun and payload.sign and (result.data or [{}])[0].get("id"):
                # carried on from a colleague's note not signed yet: the note says who began it
                db.table(TABLE_NOTE_ADDENDA).insert({"note_id": result.data[0]["id"], "kind": "addendum", "reason": "Note handed over",
                                                     "content": f"Begun by {begun} (not signed by them); continued and signed by {data['author_name']}.",
                                                     "author_id": user.get("sub"), "author_name": data["author_name"]}).execute()
            note_drafts.drop(encounter_id, str(user.get("sub")))
        except Exception:
            logger.warning("The draft of visit %s stayed after signing", encounter_id, exc_info=True)
    note = (result.data or [data])[0]
    invalidate_patient_context(encounter["patient_id"])
    audit_event(
        "encounter_note_added",
        {"note_type": note_type, "note_title": note_title},
        actor_id=user.get("sub"),
        subject_type="encounter",
        subject_id=str(encounter_id),
    )
    return {"ok": True, "note": note}


@router.get("/encounters/{encounter_id}/notes")
def list_encounter_notes(encounter_id: int, user=Depends(verify_jwt)):
    """List all clinical notes for an encounter, ordered chronologically.

    Each note carries its addenda inline so the reader always sees a
    correction alongside the text it corrects — never the original alone.
    """
    _get_encounter(encounter_id)
    result = (
        db.table(TABLE_ENCOUNTER_NOTES)
        .select("*")
        .eq("encounter_id", encounter_id)
        .order("created_at", desc=False)
        .execute()
    )
    notes = result.data or []

    if notes:
        try:
            addenda = (
                db.table(TABLE_NOTE_ADDENDA)
                .select("id,note_id,content,reason,author_name,created_at,kind")
                .in_("note_id", [n["id"] for n in notes])
                .order("created_at")
                .execute()
                .data
                or []
            )
            by_note: dict[int, list] = {}
            for a in addenda:
                by_note.setdefault(a["note_id"], []).append(a)
            for n in notes:
                n["addenda"] = by_note.get(n["id"], [])
        except Exception as exc:
            # An addendum-table failure must never hide the notes themselves.
            logger.error("Addendum fetch failed for encounter %s: %s", encounter_id, exc)
            for n in notes:
                n.setdefault("addenda", [])

    return {"notes": mark_mine(notes, user), "count": len(notes), "signatures": attach_signatures(notes)}


class NoteAddendumCreate(BaseModel):
    content: str = Field(..., min_length=1)
    reason: Optional[str] = None

    model_config = {"extra": "ignore"}


@router.post("/encounters/{encounter_id}/notes/{note_id}/addendum", status_code=201)
def add_note_addendum(
    encounter_id: int,
    note_id: int,
    payload: NoteAddendumCreate,
    user=Depends(verify_jwt),
):
    """Add to a clinical note without touching its words: separately dated and signed by whoever adds it, often not the
    writer. Any clinician may, on any note, Hope's and earlier visits' included (client, 18 Dec 2026); changing the words
    themselves stays with the writer (correct_note)."""
    from src.services.note_drafts import CLINICIANS
    if not {str(r).lower() for r in user.get("roles") or []} & CLINICIANS:
        raise HTTPException(status_code=403, detail="A doctor, nurse or physiotherapist adds an addendum.")
    _get_encounter(encounter_id)

    note = (
        db.table(TABLE_ENCOUNTER_NOTES)
        .select("id,encounter_id,author_id,author_name,signed_by")
        .eq("id", note_id)
        .execute()
        .data
    )
    if not note:
        raise HTTPException(status_code=404, detail=f"Note {note_id} not found")
    if note[0]["encounter_id"] != encounter_id:
        raise HTTPException(status_code=400, detail="Note does not belong to this encounter")

    row = {
        "note_id": note_id,
        "content": payload.content,
        "reason": payload.reason,
        "author_id": user.get("sub"),
        "author_name": _resolve_author_name(user),
    }
    signed_by = _resolve_staff_id_for_user(user)
    if signed_by:
        row["signed_by"] = signed_by

    try:
        created = db.table(TABLE_NOTE_ADDENDA).insert(row).execute()
    except Exception as exc:
        logger.error("Addendum insert failed for note %s: %s", note_id, exc)
        raise HTTPException(status_code=500, detail="Failed to record addendum")
    invalidate_patient_context(_get_encounter(encounter_id)["patient_id"])

    audit_event(
        "clinical_note_amended",
        {"note_id": note_id, "encounter_id": encounter_id, "reason": payload.reason},
        actor_id=user.get("sub"),
        subject_type="encounter",
        subject_id=str(encounter_id),
    )
    return {"ok": True, "addendum": (created.data or [row])[0]}


class NoteCorrection(BaseModel):
    subjective: Optional[str] = None
    objective: Optional[str] = None
    assessment: Optional[str] = None
    plan: Optional[str] = None
    content: Optional[str] = None
    reason: Optional[str] = None      # said only if the writer wants to (client, 18 Dec 2026)
    sign: bool = True                 # False keeps a note not signed yet as it is; a signed one is always signed again

    model_config = {"extra": "ignore"}


@router.post("/encounters/{encounter_id}/notes/{note_id}/correct")
def correct_note(encounter_id: int, note_id: int, payload: NoteCorrection, user=Depends(verify_jwt)):
    """Correct a note in place and mark it Corrected (client walkthrough, 8 Dec 2026: "Amend" should edit the
    original). Nothing is lost: the wording before the correction is saved first in the note's history (kind
    'original'), with the reason, the person and the time, so the record can still show what was first written."""
    import json as _json
    _get_encounter(encounter_id)
    rows = db.table(TABLE_ENCOUNTER_NOTES).select("*").eq("id", note_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail=f"Note {note_id} not found")
    note = rows[0]
    if note["encounter_id"] != encounter_id:
        raise HTTPException(status_code=400, detail="Note does not belong to this encounter")
    _only_the_writer(note, user)
    fields = ("subjective", "objective", "assessment", "plan", "content")
    changes = {k: getattr(payload, k) for k in fields if getattr(payload, k) is not None and getattr(payload, k) != note.get(k)}
    who = _resolve_author_name(user)
    now = datetime.now(timezone.utc).isoformat()
    # a note saved without a signature is completed here: saving it signs it (client, 18 Dec 2026)
    # and whoever changes a note signs it as it now reads, one from Hope too (client, 18 Dec 2026)
    unfinished = not note.get("signed_at") and not note.get("external_source")
    staff_id = None if unfinished and not payload.sign else _resolve_staff_id_for_user(user) if changes or (not note.get("signed_at") and not note.get("external_source")) else None
    sign = {"signed_by": staff_id, "signed_at": now} if staff_id else {}
    if not changes:
        if not sign:
            raise HTTPException(status_code=422, detail="Nothing was changed")
        db.table(TABLE_ENCOUNTER_NOTES).update(sign).eq("id", note_id).execute()
        invalidate_patient_context(note["patient_id"])
        audit_event("clinical_note_signed", {"note_id": note_id, "encounter_id": encounter_id}, actor_id=user.get("sub"),
                    subject_type="encounter", subject_id=str(encounter_id))
        return {"ok": True, "signed": True}
    if unfinished and note.get("mine") and not note.get("corrected_at"):   # the writer still writing it: nothing to mark as modified
        db.table(TABLE_ENCOUNTER_NOTES).update({**changes, **sign}).eq("id", note_id).execute()
        invalidate_patient_context(note["patient_id"])
        audit_event("clinical_note_signed" if sign else "clinical_note_saved", {"note_id": note_id, "encounter_id": encounter_id, "fields": sorted(changes)},
                    actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
        return {"ok": True, "signed": bool(sign)}
    reason = (payload.reason or "").strip() or ("Modified by the writer" if note.get("mine") else f"Modified by {who}")
    before = {k: note.get(k) for k in fields if note.get(k)}
    try:
        db.table(TABLE_NOTE_ADDENDA).insert({
            "note_id": note_id, "kind": "original", "reason": reason,
            "content": _json.dumps(before, ensure_ascii=False),
            "author_id": user.get("sub"), "author_name": who,
        }).execute()
    except Exception as exc:
        logger.error("Saving the original before a correction failed for note %s: %s", note_id, exc)
        raise HTTPException(status_code=500, detail="Could not keep the original wording - the note was not changed")
    db.table(TABLE_ENCOUNTER_NOTES).update({**changes, **sign, "corrected_at": now, "corrected_by": who,
                                            "correction_reason": reason}).eq("id", note_id).execute()
    invalidate_patient_context(note["patient_id"])
    audit_event("clinical_note_corrected", {"note_id": note_id, "encounter_id": encounter_id, "reason": reason,
                                            "fields": sorted(changes), "written_by": note.get("author_name"),
                                            "signed_before_by": note.get("signed_by"), "signed_before_at": str(note.get("signed_at") or "") or None},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "corrected_at": now, "corrected_by": who, "signed": bool(sign or note.get("signed_at"))}


# ── Notes not finished yet ───────────────────────────────────────────────────
class NoteDraft(BaseModel):
    draft: dict
    missing: list[str] = Field(default_factory=list, max_length=10)


@router.get("/note-drafts/mine")
def my_notes_to_finish(user=Depends(verify_jwt)):
    """My notes waiting to be signed, and my visits with no note (client, 18 Dec 2026)."""
    from src.services import note_drafts
    return note_drafts.to_finish(str(user.get("sub")), _resolve_staff_id_for_user(user))


def _reads_colleagues_notes(user: dict) -> bool:
    return bool({str(r).lower() for r in user.get("roles") or []} & {"doctor", "admin"})


@router.get("/encounters/{encounter_id}/note-draft")
def get_note_draft(encounter_id: int, user=Depends(verify_jwt)):
    from src.services import note_drafts
    return note_drafts.of_visit(encounter_id, str(user.get("sub")), _reads_colleagues_notes(user))


class NoteTakeOver(BaseModel):
    from_user_id: str
    draft: dict


@router.post("/encounters/{encounter_id}/note-draft/take-over")
def take_over_note_draft(encounter_id: int, payload: NoteTakeOver, user=Depends(require_role("doctor", "admin"))):
    """Carry on a colleague's note not signed yet on this visit (client, 24 Dec 2026): the doctor who reviews the results
    adds the plan and the prescription to it and signs it; the note says who began it."""
    import json as _json
    from src.services import note_drafts
    if len(_json.dumps(payload.draft)) > 300_000:
        raise HTTPException(status_code=413, detail="This note is too long to save")
    try:
        r = note_drafts.take_over(encounter_id, payload.from_user_id, str(user.get("sub")), _resolve_author_name(user), payload.draft)
    except LookupError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    audit_event("note_draft_taken_over", {"from_user": payload.from_user_id, "begun_by": r["begun_by"]},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, **r}


@router.get("/patients/{patient_id}/note-drafts")
def patient_note_drafts(patient_id: int, encounter_id: Optional[int] = None, user=Depends(require_role("doctor", "admin"))):
    """The patient's notes not signed yet, on any visit (not the one being written on `encounter_id`): Copy forward offers them."""
    from src.services import note_drafts
    return {"drafts": note_drafts.of_patient(patient_id, str(user.get("sub")), encounter_id)}


@router.put("/encounters/{encounter_id}/note-draft")
def save_note_draft(encounter_id: int, payload: NoteDraft, user=Depends(verify_jwt)):
    """The note as it stands, saved while it is written: it can be finished on any computer."""
    import json as _json
    from src.services import note_drafts
    if len(_json.dumps(payload.draft)) > 300_000:
        raise HTTPException(status_code=413, detail="This note is too long to save")
    try:
        return {"ok": True, "saved_at": note_drafts.save(encounter_id, str(user.get("sub")), _resolve_author_name(user), payload.draft, payload.missing)}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/encounters/{encounter_id}/note-draft")
def drop_note_draft(encounter_id: int, user=Depends(verify_jwt)):
    from src.services import note_drafts
    note_drafts.drop(encounter_id, str(user.get("sub")))
    return {"ok": True}


# ── Consulting-room assignment ───────────────────────────────────────────────
#
# "once the doctor registers and signs up, they are assigned a room by the front
# desk... the front desk wants that ability to designate what consulting rooms
# belong to a particular doctor on the ground."
#
# Per day, not per doctor: room allocation follows the shift rota, and
# yesterday's allocation should not silently apply this morning.

class RoomAssignmentCreate(BaseModel):
    doctor_id: str
    room: str = Field(..., min_length=1, max_length=100)
    assigned_on: Optional[str] = None
    notes: Optional[str] = None


@router.get("/room-assignments")
def list_room_assignments(
    assigned_on: Optional[str] = Query(None, description="ISO date; defaults to today"),
    user=Depends(verify_jwt),
):
    """Who is in which consulting room, for a given day."""
    day = assigned_on or datetime.now().date().isoformat()
    try:
        rows = (
            db.table(TABLE_ROOM_ASSIGNMENTS)
            .select("id,doctor_id,room,assigned_on,notes,created_at")
            .eq("assigned_on", day)
            .order("room")
            .execute().data or []
        )
    except Exception:
        return {"assignments": [], "count": 0, "assigned_on": day}

    doctor_ids = [r["doctor_id"] for r in rows if r.get("doctor_id")]
    names: dict = {}
    if doctor_ids:
        try:
            staff = db.table(TABLE_STAFF).select("id,full_name,department").in_("id", doctor_ids).execute()
            names = {x["id"]: x for x in staff.data or []}
        except Exception:
            names = {}
    for r in rows:
        info = names.get(r.get("doctor_id")) or {}
        r["doctor_name"] = info.get("full_name")
        r["department"] = info.get("department")
    return {"assignments": rows, "count": len(rows), "assigned_on": day}


@router.post("/room-assignments", status_code=201)
def assign_room(payload: RoomAssignmentCreate, user=Depends(verify_jwt)):
    """Assign a doctor to a consulting room for a day.

    Re-assigning the same doctor replaces their room rather than adding a
    second one, so a correction is one action instead of delete-then-create.
    A room already taken by someone else that day is rejected outright: two
    doctors in one room sends two patients to the same door.
    """
    day = payload.assigned_on or datetime.now().date().isoformat()
    room = payload.room.strip()

    try:
        clash = (
            db.table(TABLE_ROOM_ASSIGNMENTS)
            .select("id,doctor_id")
            .eq("assigned_on", day)
            .eq("room", room)
            .execute().data or []
        )
    except Exception:
        clash = []
    for c in clash:
        if str(c.get("doctor_id")) != str(payload.doctor_id):
            raise HTTPException(
                status_code=409,
                detail=f"{room} is already assigned to another doctor on {day}.",
            )

    # assigned_by references royan_staff: the assigner's staff record, or none (an admin login without one -
    # passing the login id here broke every assignment made from such an account)
    assigner = None
    try:
        me = db.table(TABLE_STAFF).select("id").eq("user_id", user.get("sub")).limit(1).execute().data
        assigner = me[0]["id"] if me else None
    except Exception:
        assigner = None
    row = {
        "doctor_id": payload.doctor_id,
        "room": room,
        "assigned_on": day,
        "notes": payload.notes or (None if assigner else f"assigned by {user.get('email') or user.get('sub')}"),
        "assigned_by": assigner,
    }
    try:
        existing = (
            db.table(TABLE_ROOM_ASSIGNMENTS)
            .select("id").eq("assigned_on", day).eq("doctor_id", payload.doctor_id)
            .limit(1).execute().data
        )
        if existing:
            db.table(TABLE_ROOM_ASSIGNMENTS).update(
                {"room": room, "notes": payload.notes, "updated_at": datetime.now(timezone.utc).isoformat()}
            ).eq("id", existing[0]["id"]).execute()
            result = {**row, "id": existing[0]["id"]}
        else:
            created = db.table(TABLE_ROOM_ASSIGNMENTS).insert(row).execute()
            result = (created.data or [row])[0]
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Room assignment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not save the room assignment")

    invalidate_cache_tags("queue", "encounters")
    return {"ok": True, "assignment": result}


@router.delete("/room-assignments/{assignment_id}")
def clear_room_assignment(assignment_id: int, user=Depends(verify_jwt)):
    """Free a room — the doctor has gone off shift or moved."""
    try:
        db.table(TABLE_ROOM_ASSIGNMENTS).delete().eq("id", assignment_id).execute()
    except Exception as exc:
        logger.error("Clearing room assignment failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not clear the assignment")
    invalidate_cache_tags("queue", "encounters")
    return {"ok": True}


# -- Admission requests -------------------------------------------------------
#
# "when a doctor requests admission for a particular patient, the nurse
# dashboard needs to have a card that pops up that says one patient waiting
# admission."
#
# Kept OFF the encounter status deliberately (see migration 206). The patient
# stays on the clinical queue while the request is open, and a decline has to
# leave them exactly where they were.

class AdmissionRequestCreate(BaseModel):
    ward_preference: Optional[str] = None
    reason: Optional[str] = None
    urgency: str = "routine"


class AdmissionDecision(BaseModel):
    accept: bool
    bed_id: Optional[int] = None
    note: Optional[str] = None


@router.post("/encounters/{encounter_id}/request-admission", status_code=201)
def request_admission(
    encounter_id: int, payload: AdmissionRequestCreate, user=Depends(verify_jwt)
):
    """Doctor asks for a bed. Raises the ticket the nursing board reads."""
    encounter = _get_encounter(encounter_id)
    if encounter["status"] == "discharged":
        raise HTTPException(status_code=409, detail="This patient has already been discharged.")
    in_bed = db.table("royan_beds").select("id,bed_number").eq("current_encounter_id", encounter_id).limit(1).execute().data
    if in_bed:
        raise HTTPException(status_code=409, detail=f"This patient is already admitted (bed {in_bed[0].get('bed_number') or in_bed[0]['id']}).")
    if payload.urgency not in ("routine", "urgent", "immediate"):
        raise HTTPException(status_code=422, detail="urgency must be routine, urgent or immediate")

    existing = (
        db.table(TABLE_ADMISSION_REQUESTS).select("id")
        .eq("encounter_id", encounter_id).eq("status", "pending").limit(1).execute().data
    )
    if existing:
        # Not an error: the doctor pressed it twice, or a colleague already
        # asked. Returning the open ticket beats a 409 nobody can act on.
        return {"ok": True, "already_requested": True, "request_id": existing[0]["id"]}

    row = {
        "encounter_id": encounter_id,
        "patient_id": encounter["patient_id"],
        "requested_by": user.get("sub"),
        "ward_preference": payload.ward_preference,
        "reason": payload.reason,
        "urgency": payload.urgency,
    }
    try:
        created = db.table(TABLE_ADMISSION_REQUESTS).insert(row).execute()
    except Exception as exc:
        logger.error("Admission request failed: %s", exc)
        raise HTTPException(status_code=500, detail="Could not raise the admission request")

    audit_event(
        "admission_requested",
        {"encounter_id": encounter_id, "urgency": payload.urgency},
        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id),
    )
    invalidate_cache_tags("queue", "encounters", "hospital")
    realtime_hub.publish("encounter_updates", {
        "event": "admission_requested",
        "encounter_id": encounter_id,
        "urgency": payload.urgency,
    })
    return {"ok": True, "request": (created.data or [row])[0]}


def _open_emergencies(encounter_ids: list) -> dict:
    """{encounter id: its emergency, while it is open}"""
    if not encounter_ids:
        return {}
    try:
        from src.fin.db import q, tx
        with tx() as conn:
            return {r["encounter_id"]: r["id"] for r in q(conn, "SELECT id, encounter_id FROM royan_emergencies WHERE closed_at IS NULL AND encounter_id = ANY(%s)", (list(encounter_ids),))}
    except Exception as exc:
        logger.warning("Open emergencies lookup failed: %s", exc)
        return {}


@router.get("/admission-requests")
def list_admission_requests(status: str = Query("pending"), user=Depends(verify_jwt)):
    """The nursing admission board."""
    if status == "pending":
        from src.services.admission_requests import settle_safely
        settle_safely()
    try:
        rows = (
            db.table(TABLE_ADMISSION_REQUESTS)
            .select("id,encounter_id,patient_id,requested_by,requested_at,ward_preference,"
                    "reason,urgency,status,decided_at,decision_note,bed_id")
            .eq("status", status)
            .order("requested_at")
            .limit(100).execute().data or []
        )
    except Exception:
        return {"requests": [], "count": 0}

    pids = list({r["patient_id"] for r in rows if r.get("patient_id")})
    pmap = {}
    if pids:
        try:
            pts = (
                db.table(TABLE_PATIENTS)
                .select("id,mrn,first_name,last_name,date_of_birth,gender")
                .in_("id", pids).execute()
            )
            pmap = {x["id"]: x for x in pts.data or []}
        except Exception:
            pmap = {}

    eids = list({r["encounter_id"] for r in rows if r.get("encounter_id")})
    emap = {}
    if eids:
        try:
            encs = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,queue_number,department,chief_complaint,status")
                .in_("id", eids).execute()
            )
            emap = {x["id"]: x for x in encs.data or []}
        except Exception:
            emap = {}

    emergencies = _open_emergencies(eids)
    for r in rows:
        pt = pmap.get(r.get("patient_id")) or {}
        enc = emap.get(r.get("encounter_id")) or {}
        r["emergency_id"] = emergencies.get(r.get("encounter_id"))
        r["patient_name"] = ("%s %s" % (pt.get("first_name", ""), pt.get("last_name", ""))).strip() or None
        r["patient_mrn"] = pt.get("mrn")
        r["age_display"] = format_patient_age(pt.get("date_of_birth"))
        r["gender"] = pt.get("gender")
        r["queue_number"] = enc.get("queue_number")
        r["department"] = enc.get("department")
        r["chief_complaint"] = enc.get("chief_complaint")
        r["encounter_status"] = enc.get("status")
    if status == "pending":      # a visit that is over is not waiting for a bed; an open emergency is at the top
        rows = [r for r in rows if r["encounter_status"] not in ("discharged", "closed", "cancelled")]
        rows.sort(key=lambda r: r["emergency_id"] is None)

    return {"requests": rows, "count": len(rows)}


@router.post("/admission-requests/{request_id}/decision")
def decide_admission_request(
    request_id: int, payload: AdmissionDecision, user=Depends(verify_jwt)
):
    """Nurse admits the patient to a bed, or declines with a reason.

    Accepting also occupies the bed in the same call, so the ward board and the
    admission board cannot disagree about where the patient is.
    """
    found = db.table(TABLE_ADMISSION_REQUESTS).select("*").eq("id", request_id).limit(1).execute().data
    if not found:
        raise HTTPException(status_code=404, detail="Admission request not found")
    req = found[0]
    if req["status"] != "pending":
        raise HTTPException(status_code=409, detail="This request was already %s." % req["status"])
    if payload.accept and not payload.bed_id:
        # Item 3.5: admitting without a bed left the patient admitted to nowhere - off the card, never on the IPD queue.
        raise HTTPException(status_code=422, detail="Choose a bed to admit the patient. The request stays open until a bed is free.")

    decision = "admitted" if payload.accept else "declined"
    now = datetime.now(timezone.utc).isoformat()
    update = {
        "status": decision,
        "decided_by": user.get("sub"),
        "decided_at": now,
        "decision_note": payload.note,
        "updated_at": now,
    }

    if payload.accept and payload.bed_id:
        bed = db.table("royan_beds").select("id,ward_id,status,current_patient_id").eq("id", payload.bed_id).limit(1).execute().data
        if not bed:
            raise HTTPException(status_code=404, detail="That bed does not exist")
        occupant = bed[0].get("current_patient_id")
        if occupant and str(occupant) != str(req["patient_id"]):
            raise HTTPException(status_code=409, detail="That bed is already occupied.")
        bed_ward_id = bed[0].get("ward_id")
        enc_id = req.get("encounter_id")
        db.table("royan_beds").update({
            "status": "occupied",
            "current_patient_id": req["patient_id"],
            # Carry the doctor's open encounter onto the bed so the IPD panel has a
            # record to write against the moment the patient lands on the ward.
            "current_encounter_id": enc_id,
            "admitted_at": now,
        }).eq("id", payload.bed_id).execute()
        # Link that encounter to the bed/ward, so the stay, the charge and the
        # queue all agree on where the patient is — and so the OPD queue, which
        # now excludes bedded patients, moves them to IPD in one step.
        if enc_id:
            try:
                db.table(TABLE_ENCOUNTERS).update(
                    {"bed_id": payload.bed_id, "ward_id": bed_ward_id, "encounter_type": "inpatient"}
                ).eq("id", enc_id).execute()
            except Exception as exc:
                logger.warning("Could not link encounter %s to bed %s: %s", enc_id, payload.bed_id, exc)
        update["bed_id"] = payload.bed_id

    if not payload.accept and req.get("encounter_id"):
        # Declined: back on the OPD queue. Left as 'inpatient' with no bed, the patient was on neither queue.
        db.table(TABLE_ENCOUNTERS).update({"encounter_type": "outpatient"}).eq("id", req["encounter_id"]).execute()

    db.table(TABLE_ADMISSION_REQUESTS).update(update).eq("id", request_id).execute()

    audit_event(
        "admission_%s" % decision,
        {"request_id": request_id, "bed_id": payload.bed_id, "note": payload.note},
        actor_id=user.get("sub"), subject_type="encounter", subject_id=str(req["encounter_id"]),
    )
    invalidate_cache_tags("queue", "encounters", "hospital", "wards")
    return {"ok": True, "status": decision}


# -- The inpatient queue ------------------------------------------------------
#
# "let's add it to the queue and flow so staff can alternate between both
# queues... OPD and IPD... and the IPD would be designed just like the OPD queue
# with all the information about the patient easily accessible through the work
# panel."
#
# AN INPATIENT IS SOMEONE IN A BED
# --------------------------------
# Not "encounter_type = inpatient". That field is set at registration and never
# corrected, so it says what someone INTENDED, not where the patient is: an
# outpatient admitted after a bad result keeps encounter_type 'outpatient', and
# an inpatient encounter that was never given a bed would appear on a ward round
# for a patient who went home. Occupancy of royan_beds is the fact on the
# ground, and it is also what drives the room charge, so the queue and the bill
# cannot disagree about who is admitted.

@router.get("/inpatients")
def list_inpatients(user=Depends(verify_jwt)):
    """Everyone currently in a bed, with where they are and what they have run up."""
    try:
        beds = (
            db.table(TABLE_BEDS)
            .select("id,ward_id,room_id,bed_number,admitted_at,current_patient_id,current_encounter_id,notes")
            # This wrapper spells IS NOT NULL as is_(col, <anything non-null>);
            # .not_.is_() is not supported and fails at runtime.
            .is_("current_patient_id", "not.null")
            .execute().data or []
        )
    except Exception as exc:
        logger.warning("Inpatient queue lookup failed: %s", exc)
        return {"inpatients": [], "count": 0}

    if not beds:
        return {"inpatients": [], "count": 0}

    ward_map, room_map, patient_map, enc_map = {}, {}, {}, {}

    ward_ids = list({b["ward_id"] for b in beds if b.get("ward_id")})
    if ward_ids:
        try:
            rows = db.table(TABLE_WARDS).select("id,name,daily_rate").in_("id", ward_ids).execute()
            ward_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    room_ids = list({b["room_id"] for b in beds if b.get("room_id")})
    if room_ids:
        try:
            rows = db.table("royan_rooms").select("id,name,daily_rate").in_("id", room_ids).execute()
            room_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    pids = list({b["current_patient_id"] for b in beds if b.get("current_patient_id")})
    if pids:
        try:
            rows = (
                db.table(TABLE_PATIENTS)
                .select("id,mrn,first_name,last_name,date_of_birth,gender,phone")
                .in_("id", pids).execute()
            )
            patient_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    eids = list({b["current_encounter_id"] for b in beds if b.get("current_encounter_id")})
    if eids:
        try:
            rows = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,status,department,chief_complaint,queue_number,created_at,"
                        "payer_type,membership_id,doctor_id,consulting_doctor")
                .in_("id", eids).execute()
            )
            enc_map = {r["id"]: r for r in rows.data or []}
        except Exception:
            pass

    # Ad-hoc charges, one query for the whole ward rather than per patient.
    charge_totals = {}
    if eids:
        try:
            rows = (
                db.table(TABLE_INPATIENT_BILL_LINES)
                .select("encounter_id,total").in_("encounter_id", eids).execute().data or []
            )
            for r in rows:
                eid = r.get("encounter_id")
                charge_totals[eid] = charge_totals.get(eid, 0.0) + float(r.get("total") or 0)
        except Exception:
            charge_totals = {}

    now = datetime.now(timezone.utc)
    emergencies = _open_emergencies(eids)
    try:      # carried over from Hope: the bed's own time is when they were confirmed here
        from src.services.hope_inpatients import first_admitted
        came_in = first_admitted([int(i) for i in eids if i])
    except Exception:
        came_in = {}
    try:      # the daily nursing fee, worked out from the nights like the room
        from src.services.stay_services import nursing_so_far
        nursing = nursing_so_far([int(i) for i in eids if i])
    except Exception as exc:
        logger.warning("Nursing fee on the inpatient list failed: %s", exc)
        nursing = {}
    out = []
    from src.services.stay_billing import nights_between
    for b in beds:
        pt = patient_map.get(b.get("current_patient_id")) or {}
        enc = enc_map.get(b.get("current_encounter_id")) or {}
        ward = ward_map.get(b.get("ward_id")) or {}
        room = room_map.get(b.get("room_id")) or {}

        nights, room_total = 0, 0.0
        rate = float(room.get("daily_rate") or ward.get("daily_rate") or 0)
        if b.get("admitted_at"):
            try:
                adm = datetime.fromisoformat(str(b["admitted_at"]).replace("Z", "+00:00"))
                if adm.tzinfo is None:
                    adm = adm.replace(tzinfo=timezone.utc)
                # night one counts at once, the next at 12 noon
                nights = nights_between(adm, now)
                room_total = round(rate * nights, 2)
            except (ValueError, TypeError):
                pass

        adhoc = round(charge_totals.get(b.get("current_encounter_id"), 0.0) + nursing.get(b.get("current_encounter_id"), 0.0), 2)

        out.append({
            "bed_id": b["id"],
            "ward_id": b.get("ward_id"),
            "encounter_id": b.get("current_encounter_id"),
            "emergency_id": emergencies.get(b.get("current_encounter_id")),
            "patient_id": b.get("current_patient_id"),
            "patient_name": ("%s %s" % (pt.get("first_name", ""), pt.get("last_name", ""))).strip() or None,
            "mrn": pt.get("mrn"),
            "age_display": format_patient_age(pt.get("date_of_birth")),
            "gender": pt.get("gender"),
            "ward_name": ward.get("name"),
            "room_name": room.get("name"),
            "bed_number": b.get("bed_number"),
            "admitted_at": b.get("admitted_at"),
            "hope_admitted_at": came_in.get(b.get("current_encounter_id")),
            "stay_nights": max(nights, (now.date() - datetime.fromisoformat(came_in[b["current_encounter_id"]]).date()).days)
                           if came_in.get(b.get("current_encounter_id")) else nights,
            "nights": nights,
            "daily_rate": rate,
            "room_charges": room_total,
            "other_charges": adhoc,
            "running_total": round(room_total + adhoc, 2),
            # Flagged rather than hidden: an unpriced ward bills nothing for the
            # bed, and the ward round is where somebody would notice.
            "needs_rate": rate <= 0,
            "status": enc.get("status"),
            "department": enc.get("department"),
            "chief_complaint": enc.get("chief_complaint"),
            "queue_number": enc.get("queue_number"),
            "payer_type": enc.get("payer_type"),
            "membership_id": enc.get("membership_id"),
            "doctor_id": enc.get("doctor_id"),
            "consulting_doctor": enc.get("consulting_doctor"),
            # A bed still held by a discharged encounter is a real problem: the
            # bed shows unavailable and the charge keeps running.
            "encounter_closed": enc.get("status") == "discharged",
        })

    from src.services.who_pays import attach as _who_pays
    _who_pays(out)
    out.sort(key=lambda r: (r.get("ward_name") or "", r.get("room_name") or "", r.get("bed_number") or ""))
    return {
        "inpatients": out,
        "count": len(out),
        "running_total": round(sum(r["running_total"] for r in out), 2),
        "unpriced": sum(1 for r in out if r["needs_rate"]),
        "stale_beds": sum(1 for r in out if r["encounter_closed"]),
    }


# ── Activity on a stay ──────────────────────────────────────────────────────
# Everything recorded on one encounter, newest first: vitals, notes, diagnoses,
# prescriptions and doses given, labs and results, scans and reports, charges,
# fluids, care plans, prompts and surgery. The IPD bed panel's Activity page
# reads it and refreshes as the ward adds to the stay.

def _fmt_vitals(v: dict) -> str:
    parts = []
    if v.get("bp_systolic") and v.get("bp_diastolic"):
        parts.append(f"BP {v['bp_systolic']}/{v['bp_diastolic']}")
    for key, label, unit in (("temperature", "T", "°C"), ("pulse", "P", ""), ("respiratory_rate", "RR", ""),
                             ("spo2", "SpO₂", "%"), ("weight", "Wt", "kg"), ("pain_score", "Pain", "/10"),
                             ("blood_glucose", "Glucose", ""), ("gcs", "GCS", "")):
        if v.get(key) not in (None, ""):
            parts.append(f"{label} {v[key]}{unit}")
    return " · ".join(parts)


def _qty(x) -> str:
    try:
        f = float(x)
        return str(int(f)) if f == int(f) else f"{f:g}"
    except (TypeError, ValueError):
        return str(x or "")


def _note_text(n: dict) -> str:
    if (n.get("content") or "").strip():
        return n["content"].strip()
    soap = [f"{k[0].upper()}: {n[k]}" for k in ("subjective", "objective", "assessment", "plan") if (n.get(k) or "").strip()]
    return "\n".join(soap)


# what each kind of nursing work is called on the patient's page
_NURSING = [
    ("royan_vitals", ("recorded_by",), "vitals"),
    ("royan_triage", ("recorded_by_id", "recorded_by"), "vitals"),
    ("royan_medication_admin", ("administered_by_id", "administered_by"), "drugs given"),
    ("royan_nursing_flowsheet", ("recorded_by",), "chart"),
    ("royan_nursing_care_plans", ("created_by",), "care plan"),
]


class VisitPayer(BaseModel):
    payer: str = Field(..., pattern="^(private|hmo)$")
    reason: Optional[str] = Field(None, max_length=300)


@router.post("/encounters/{encounter_id}/payer")
def change_visit_payer(encounter_id: int, payload: VisitPayer,
                       user=Depends(require_role("admin", "management", "ops", "receptionist", "cashier", "finance", "hmo"))):
    """An HMO patient pays for this visit themselves, or the other way round (client, 22 Dec 2026: the HMO does not cover
    it, or the patient would rather pay; they were registering the patient a second time as private). The patient and
    their HMO stay as they are on file: only this visit changes, with no new registration and no registration fee.
    Its bills not paid yet are raised again for the new payer; a bill with money on it stays as it is; what is ordered
    from now is billed to the new payer."""
    from src.fin.db import q as _q, tx as _tx
    from src.routers.billing_hospital import BillReviseRequest, revise_bill
    from src.services.coverage import get_active_patient_insurance
    enc = (db.table(TABLE_ENCOUNTERS).select("id,patient_id,status,payer_type,payer_hmo_id,membership_id,external_source,queue_number")
           .eq("id", encounter_id).limit(1).execute().data or [None])[0]
    if not enc or enc.get("external_source"):
        raise HTTPException(status_code=404, detail="Visit not found")
    if enc.get("status") in ("discharged", "cancelled"):
        raise HTTPException(status_code=409, detail="This visit is closed. Open a new one with the payer you want.")
    policy = get_active_patient_insurance(int(enc["patient_id"]))
    now = enc.get("payer_type") or ("hmo" if policy else "private")
    if now == payload.payer:
        raise HTTPException(status_code=409, detail=f"This visit is already {'paid by the patient' if now == 'private' else 'billed to the HMO'}")
    if payload.payer == "hmo" and not policy:
        raise HTTPException(status_code=422, detail="No HMO is on file for this patient. Add it with Change who pays on the patient's page.")
    member = (policy or {}).get("membership_id") if payload.payer == "hmo" else None
    db.table(TABLE_ENCOUNTERS).update({"payer_type": payload.payer, "payer_hmo_id": None, "membership_id": member}).eq("id", encounter_id).execute()
    why = (payload.reason or "").strip() or ("The patient pays for this visit" if payload.payer == "private" else "The HMO pays for this visit")
    with _tx() as conn:
        bills = _q(conn, """SELECT b.id, b.bill_number FROM royan_billing b WHERE b.encounter_id = %s AND b.status IN ('pending', 'disputed')
                            ORDER BY b.id""", (encounter_id,))
        paid = {r["billing_id"] for r in _q(conn, """SELECT DISTINCT billing_id FROM royan_payments WHERE billing_id = ANY(%s)
                                                    AND COALESCE(status, 'posted') <> 'void'""", ([b["id"] for b in bills],))} if bills else set()
    again, kept = [], []
    for b in bills:
        if b["id"] in paid:
            kept.append(b["bill_number"])
            continue
        lines = db.table("royan_bill_items").select("id,quantity").eq("billing_id", b["id"]).execute().data or []
        try:
            out = revise_bill(int(b["id"]), BillReviseRequest(keep={int(i["id"]): float(i.get("quantity") or 1) for i in lines},
                                                             own_prices=payload.payer == "private",
                                                             reason=f"Who pays changed: {why}"[:300]), user)
            again.append({"old": b["bill_number"], "old_id": b["id"], "bill": out.get("bill")})
        except HTTPException as exc:
            kept.append(b["bill_number"])
            logger.warning("visit payer: bill %s kept: %s", b["bill_number"], exc.detail)
    audit_event("visit_payer_changed", {"from": now, "to": payload.payer, "reason": why, "queue_number": enc.get("queue_number"),
                                        "bills_raised_again": [a["old"] for a in again], "bills_kept": kept},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    invalidate_cache_tags("hospital", "patient_flow", "queue", "encounters", "billing")
    return {"ok": True, "payer": payload.payer, "bills": again, "kept": kept}


@router.get("/encounters/{encounter_id}/attended-by")
def encounter_attended_by(encounter_id: int, user=Depends(verify_jwt)):
    """Who attended to the patient on this visit, filled in by itself from what they did (client, 22 Dec 2026): the front
    desk officer who checked them in, and every nurse who took vitals, gave a drug, wrote a nursing note or the chart."""
    from src.fin.db import q as _q, tx as _tx
    from src.routers.billing_hospital import _people
    done: dict = {}         # person -> {what: set, at: latest}

    def did(who, what, at):
        w = str(who or "").strip()
        if not w or w in ("system", "None", "front desk"):
            return
        if isinstance(at, str):
            try:
                at = datetime.fromisoformat(at)
            except ValueError:
                at = None
        d = done.setdefault(w, {"what": [], "at": None})
        if what not in d["what"]:
            d["what"].append(what)
        if at and (d["at"] is None or at > d["at"]):
            d["at"] = at

    E = (encounter_id,)
    with _tx() as conn:
        enc = (_q(conn, "SELECT registered_by, created_at, triage_by, triage_at, assigned_nurse_id FROM royan_encounters WHERE id = %s", E) or [None])[0]
        if not enc:
            raise HTTPException(404, "Encounter not found")
        did(enc.get("triage_by"), "vitals", enc.get("triage_at"))
        did(enc.get("assigned_nurse_id"), "assigned nurse", None)
        for table, cols, what in _NURSING:
            for r in _q(conn, f"SELECT to_jsonb(t) AS j FROM {table} t WHERE encounter_id = %s", E):
                j = r["j"]
                did(next((j.get(c) for c in cols if j.get(c)), None), what, j.get("recorded_at") or j.get("created_at"))
        for n in _q(conn, "SELECT author_id, author_name, created_at FROM royan_encounter_notes WHERE encounter_id = %s AND note_type = 'nursing'", E):
            did(n.get("author_id") or n.get("author_name"), "nursing note", n.get("created_at"))
    desk = str(enc.get("registered_by") or "")
    want = [w for w in [desk, *done] if w and w != "system"]
    try:
        names = _people(want) if want else {}
    except Exception:  # names are a nicety; the page must still load
        logger.exception("attended-by: staff names")
        names = {}

    def name(w):
        n = (names.get(w) or {}).get("name") or w
        return None if (len(n) >= 32 and "-" in n and " " not in n) else n   # an id nobody could be found for
    nurses: dict = {}
    for w, d in done.items():
        n = name(w)
        if not n:
            continue
        p = nurses.setdefault(n, {"name": n, "title": (names.get(w) or {}).get("title"), "did": [], "at": None})
        p["did"] += [x for x in d["what"] if x not in p["did"]]
        if d["at"] and (p["at"] is None or d["at"] > p["at"]):
            p["at"] = d["at"]
    out = sorted(nurses.values(), key=lambda p: str(p["at"] or ""))
    for p in out:
        p["at"] = p["at"].isoformat() if hasattr(p["at"], "isoformat") else p["at"]
    fd = name(desk) if desk and desk not in ("system", "front desk") else None
    return {"encounter_id": encounter_id,
            "front_desk": {"name": fd, "title": (names.get(desk) or {}).get("title"),
                           "at": enc["created_at"].isoformat() if enc.get("created_at") else None} if fd else None,
            "nurses": out}


@router.get("/encounters/{encounter_id}/activity")
def encounter_activity(encounter_id: int, limit: int = Query(300, ge=1, le=1000), user=Depends(verify_jwt)):
    from src.fin.db import q as _q, tx as _tx
    from src.routers.billing_hospital import _people

    items: list = []

    def add(kind, at, title, detail=None, by=None, status=None, **ref):
        if at is None:
            return
        items.append({"kind": kind, "at": at.isoformat() if hasattr(at, "isoformat") else str(at), "title": title,
                      "detail": detail or None, "by": by, "status": status, "ref": ref or None})

    E = (encounter_id,)
    with _tx() as conn:
        enc = (_q(conn, "SELECT id, patient_id, encounter_type, status, created_at, discharge_at FROM royan_encounters WHERE id = %s", E) or [None])[0]
        if not enc:
            raise HTTPException(404, "Encounter not found")
        for v in _q(conn, "SELECT * FROM royan_vitals WHERE encounter_id = %s", E):
            add("vitals", v.get("recorded_at") or v.get("created_at"), "Vitals", _fmt_vitals(v) + (f"\n{v['notes']}" if v.get("notes") else ""),
                v.get("recorded_by"), id=v["id"], values={k: v.get(k) for k in ("bp_systolic", "bp_diastolic", "temperature", "pulse",
                                                                                     "respiratory_rate", "spo2", "weight", "pain_score")})
        for t in _q(conn, "SELECT * FROM royan_triage WHERE encounter_id = %s", E):
            add("vitals", t.get("recorded_at") or t.get("created_at"), "Triage" + (f" · level {t['triage_level']}" if t.get("triage_level") else ""),
                "\n".join(x for x in (t.get("chief_complaint"), _fmt_vitals(t), t.get("triage_notes")) if x),
                t.get("recorded_by_id") or t.get("recorded_by"), id=t["id"])
        for n in _q(conn, "SELECT * FROM royan_encounter_notes WHERE encounter_id = %s", E):
            nt = (n.get("note_type") or "note").replace("_", " ")
            title = ("Nursing note" if nt == "nursing" else f"{nt.capitalize()} note") + (f" · {n['note_title']}" if n.get("note_title") else "")
            add("nursing_note" if nt == "nursing" else "note", n.get("created_at"), title, _note_text(n),
                n.get("author_name") or n.get("author_id"),
                " · ".join(x for x in (n.get("signed_at") and "signed", n.get("corrected_at") and "modified") if x) or None, id=n["id"])
        for s in _q(conn, "SELECT * FROM royan_patient_documents WHERE encounter_id = %s AND removed_at IS NULL AND file_path IS NOT NULL", E):
            add("nursing_note" if s["kind"] == "nursing_note" else "note", s["created_at"], s["description"] or "Scanned document",
                "\n".join(x for x in (s.get("written_by") and f"Written by {s['written_by']}", s.get("comment")) if x),
                s.get("uploaded_by_name"), None, id=f"doc{s['id']}", document_id=s["id"])
        for n in _q(conn, "SELECT * FROM royan_specialist_notes WHERE encounter_id = %s", E):
            add("note", n.get("noted_at"), f"{(n.get('specialty') or 'Specialist').capitalize()} note",
                "\n".join(x for x in (n.get("assessment") and f"A: {n['assessment']}", n.get("plan") and f"P: {n['plan']}") if x),
                n.get("noted_by"), id=n["id"])
        for d in _q(conn, "SELECT * FROM royan_clinical_diagnoses WHERE encounter_id = %s", E):
            add("diagnosis", d.get("diagnosed_at") or d.get("created_at"), "Diagnosis",
                " ".join(x for x in (d.get("icd_code"), d.get("description")) if x) + (f" ({d['diagnosis_type']})" if d.get("diagnosis_type") else ""),
                d.get("diagnosed_by_id") or d.get("diagnosed_by"), id=d["id"])
        rx = _q(conn, "SELECT * FROM royan_prescriptions WHERE encounter_id = %s", E)
        for p in rx:
            how = " ".join(str(x) for x in (p.get("dosage"), p.get("route"), p.get("frequency"), p.get("duration") and f"for {p['duration']}") if x)
            add("prescription", p.get("prescribed_at"), f"{'Ward asked for' if p.get('asked_by_name') else 'Prescribed'} {p.get('drug_name') or 'a drug'}",
                how + f" · {_qty(p.get('quantity') or 1)} {p.get('unit') or ''}".rstrip()
                + (f"\n{p['special_instructions']}" if p.get("special_instructions") else ""),
                p.get("asked_by_name") or p.get("prescribed_by_id") or p.get("prescribed_by"), p.get("status"), id=p["id"])
        if rx:
            for d in _q(conn, "SELECT * FROM royan_dispensing WHERE prescription_id = ANY(%s) AND quantity_dispensed > 0", ([p["id"] for p in rx],)):
                add("dispensed", d.get("dispensed_at"), f"Dispensed {d.get('drug_name') or ''}".strip(),
                    f"{_qty(d.get('quantity_dispensed'))} {d.get('unit') or ''}".strip(), d.get("dispensed_by"), id=d["id"])
        for l in _q(conn, """SELECT l.*, r.requested_at, r.requested_by_name, r.requested_by, r.issued_at, r.collected_by, r.cancelled_reason,
                                    r.status AS req_status, r.notes FROM royan_requisition_lines l
                             JOIN royan_requisitions r ON r.id = l.requisition_id WHERE l.encounter_id = %s""", E):
            what = f"{l['item_name']} × {_qty(l['quantity'])} {l.get('unit') or ''}".strip()
            st = {"requested": "waiting", "cancelled": "declined"}.get(l["req_status"], "part given" if float(l["qty_issued"] or 0) < float(l["quantity"]) else "given")
            add("requisition", l["requested_at"], f"Asked the pharmacy: {what}",
                "\n".join(x for x in (l.get("note"), l.get("notes"), l.get("cancelled_reason") and f"Declined: {l['cancelled_reason']}") if x),
                l.get("requested_by_name") or l.get("requested_by"), st, id=l["requisition_id"], result_id=f"a{l['id']}")
            if float(l["qty_issued"] or 0) > 0 and l.get("issued_at"):
                add("dispensed", l["issued_at"], f"Given by the pharmacy: {l['item_name']} × {_qty(l['qty_issued'])}",
                    f"Collected by {l['collected_by']}" if l.get("collected_by") else None, None, id=l["requisition_id"], result_id=f"g{l['id']}")
        for m in _q(conn, "SELECT * FROM royan_medication_admin WHERE encounter_id = %s", E):
            st = m.get("status") or "given"
            add("dose", m.get("admin_time") or m.get("created_at"), f"{'Dose given' if st in ('given', 'administered') else 'Dose ' + st.replace('_', ' ')}: {m.get('drug_name') or ''}",
                " ".join(str(x) for x in (m.get("dose_given"), m.get("route"), m.get("omission_reason"), m.get("notes")) if x),
                m.get("administered_by_id") or m.get("administered_by"), st, id=m["id"])
        for m in _q(conn, "SELECT * FROM royan_mar_entries WHERE encounter_id = %s AND administered_at IS NOT NULL", E):
            add("dose", m.get("administered_at"), f"Dose {(m.get('status') or 'given').replace('_', ' ')}: {m.get('drug_name') or ''}",
                " ".join(str(x) for x in (m.get("dose"), m.get("route"), m.get("notes")) if x), m.get("administered_by"), m.get("status"), id=m["id"])
        labs = _q(conn, "SELECT * FROM royan_lab_orders WHERE encounter_id = %s", E)
        for o in labs:
            add("lab", o.get("ordered_at"), f"Lab ordered: {o.get('test_name')}", o.get("urgency") if o.get("urgency") not in (None, "routine") else None,
                o.get("ordered_by_id") or o.get("ordered_by"), o.get("status"), id=o["id"])
            if o.get("sample_collected_at"):
                add("lab", o["sample_collected_at"], f"Sample taken: {o.get('test_name')}", o.get("sample_type"), None, None, id=o["id"])
        if labs:
            names = {o["id"]: o.get("test_name") for o in labs}
            for r in _q(conn, "SELECT * FROM royan_lab_results WHERE lab_order_id = ANY(%s)", (list(names),)):
                add("lab_result", r.get("resulted_at"), f"Result: {names.get(r['lab_order_id'])}",
                    r.get("result_summary") or r.get("interpretation"), r.get("resulted_by"),
                    "critical" if r.get("is_critical") else ("verified" if r.get("verified_at") else "resulted"),
                    id=r["lab_order_id"], result_id=r["id"])
        for o in _q(conn, "SELECT * FROM royan_radiology_orders WHERE encounter_id = %s", E):
            add("scan", o.get("ordered_at") or o.get("created_at"), f"Scan ordered: {o.get('test_name')}", o.get("clinical_indication"),
                o.get("ordered_by") or o.get("ordering_doctor"), o.get("status"), id=o["id"])
            if o.get("reported_at"):
                add("scan_report", o["reported_at"], f"Scan report: {o.get('test_name')}", o.get("impression") or o.get("findings"),
                    o.get("radiologist_id"), "verified" if o.get("verified_at") else "reported", id=o["id"])
        for b in _q(conn, "SELECT * FROM royan_bill_items WHERE encounter_id = %s", E):
            add("charge", b.get("created_at"), f"Charge: {b.get('description') or b.get('category') or 'item'}",
                f"{_qty(b.get('quantity') or 1)} × ₦{float(b.get('unit_price') or 0):,.2f}", None, b.get("category"), id=b["id"],
                amount=float(b.get("gross_amount") or 0))
        for b in _q(conn, "SELECT * FROM royan_inpatient_bill_lines WHERE encounter_id = %s", E):
            add("charge", b.get("charged_at") or b.get("created_at"), f"Charge: {b.get('description') or 'item'}",
                f"{_qty(b.get('quantity') or 1)} × ₦{float(b.get('unit_price') or 0):,.2f}", b.get("added_by"), b.get("category"), id=b["id"],
                amount=float(b.get("total") or 0))
        for f in _q(conn, "SELECT * FROM royan_fluid_balance WHERE encounter_id = %s", E):
            add("fluid", f.get("recorded_at") or f.get("created_at"), f"Fluid {(f.get('fluid_type') or '').lower() or 'entry'}: {f.get('volume_ml') or '?'} ml",
                " ".join(str(x) for x in (f.get("fluid_name"), f.get("route"), f.get("notes")) if x), f.get("recorded_by"), id=f["id"])
        for c in _q(conn, "SELECT * FROM royan_nursing_care_plans WHERE encounter_id = %s", E):
            add("care_plan", c.get("created_at"), f"Care plan: {c.get('problem') or ''}".strip(),
                "\n".join(x for x in (c.get("goal") and f"Goal: {c['goal']}", c.get("interventions") and f"Do: {c['interventions']}") if x),
                c.get("created_by"), c.get("status"), id=c["id"])
        for p in _q(conn, "SELECT * FROM royan_doctor_prompts WHERE encounter_id = %s", E):
            add("prompt", p.get("sent_at"), f"Doctor prompted: {(p.get('reason') or '').replace('_', ' ')}".rstrip(": "),
                "\n".join(x for x in (p.get("message"), p.get("response") and f"Reply: {p['response']}") if x),
                p.get("sent_by_name") or p.get("sent_by"), "answered" if p.get("responded_at") else None, id=p["id"])
        for t in _q(conn, "SELECT * FROM royan_theatre_cases WHERE encounter_id = %s", E):
            add("surgery", t.get("created_at"), f"Surgery booked: {t.get('procedure_name')}", t.get("urgency"), t.get("booked_by"), t.get("status"), id=t["id"])

    items.sort(key=lambda x: x["at"], reverse=True)
    items = items[:limit]
    who = {str(i["by"]) for i in items if i["by"]}
    looks_like_id = [w for w in who if len(w) >= 32 or w.isdigit() or "@" in w]
    try:
        names = _people(looks_like_id) if looks_like_id else {}
    except Exception:  # names are a nicety; the feed must still load
        logger.exception("activity: staff names")
        names = {}
    for i in items:
        if i["by"]:
            name = (names.get(str(i["by"])) or {}).get("name") or str(i["by"])
            i["by"] = None if (len(name) >= 32 and "-" in name and " " not in name) else name  # an id nobody could be found for
    counts: dict = {}
    for i in items:
        counts[i["kind"]] = counts.get(i["kind"], 0) + 1
    return {"encounter_id": encounter_id, "patient_id": enc["patient_id"], "items": items, "counts": counts,
            "admitted_at": enc["created_at"].isoformat() if enc.get("created_at") else None}
