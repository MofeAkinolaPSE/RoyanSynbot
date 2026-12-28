"""
Patient Registration Router — RoyanHealth / Royan Hospital
==============================================================
Endpoints:
  POST /patients/register          – Register a new patient (generates MRN)
  GET  /patients/{mrn}             – Fetch patient by MRN
  GET  /patients/search            – Search by name, phone, HMO ID
  PATCH /patients/{mrn}            – Update patient demographics
"""
from __future__ import annotations

import logging
import re
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from src.cache import invalidate_cache_tags
from src.db import db, audit_event
from src.middleware import verify_jwt, require_role
from src.constants import (
    TABLE_BILLING,
    TABLE_ENCOUNTERS,
    TABLE_LAB_ORDERS,
    TABLE_HMOS,
    TABLE_PATIENT_INSURANCE,
    TABLE_PATIENTS,
    TABLE_PRESCRIPTIONS,
)
from src.services.coverage import get_active_patient_insurance
from src.services import companies as _companies

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/patients", tags=["Patients"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PatientCreate(BaseModel):
    first_name: str = Field(..., min_length=1, max_length=100)
    middle_name: Optional[str] = Field(None, max_length=100)
    last_name: str = Field(..., min_length=1, max_length=100)
    date_of_birth: Optional[str] = None          # ISO date string: YYYY-MM-DD
    gender: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    next_of_kin_name: Optional[str] = None
    next_of_kin_phone: Optional[str] = None
    blood_group: Optional[str] = None
    blood_type: Optional[str] = None
    genotype: Optional[str] = None
    allergies: Optional[list[str]] = None
    hmo_provider: Optional[str] = None
    hmo_id: Optional[str] = None
    card_number: Optional[str] = Field(None, max_length=120)   # on the paper folder; not the MRN (client, 17 Dec 2026)
    # Who pays (registration, Dec 2026): private | hmo | staff (RHS, Royan Hospital Staff scheme). Defaults from
    # hmo_provider when omitted (legacy callers). With hmo/staff, payer_scheme_id is the HMO or staff scheme
    # (royan_hmos) and hmo_id the membership / staff number: a policy is opened so the front desk bills it.
    patient_type: Optional[str] = None
    payer_scheme_id: Optional[int] = None
    # Pays privately, once a month: everything goes on a running tab (services/monthly_billing)
    monthly_billing: bool = False
    # Where the patient was registered: ROYAN (hospital), SCANCARE (its own walk-in registration) or UROLOGY (the
    # urology desk: the urology tag, 22 Dec 2026). One shared record and MRN either way.
    registered_entity: Optional[str] = Field(None, pattern="^[A-Z][A-Z0-9_]{1,19}$")      # a company code (Settings › Hospital identity)
    external_source: Optional[str] = None
    external_id: Optional[str] = None

    model_config = {"extra": "ignore"}

    @field_validator("gender")
    @classmethod
    def _valid_gender(cls, v):
        allowed = {"male", "female", "other", "prefer_not_to_say"}
        if v and v not in allowed:
            raise ValueError(f"gender must be one of {allowed}")
        return v

    @field_validator("patient_type")
    @classmethod
    def _valid_patient_type(cls, v):
        allowed = {"cash", "private", "hmo", "staff"}
        if v and v not in allowed:
            raise ValueError(f"patient_type must be one of {allowed}")
        return v

    @field_validator("blood_group")
    @classmethod
    def _valid_blood_group(cls, v):
        allowed = {"A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-", "unknown"}
        if v and v not in allowed:
            raise ValueError(f"blood_group must be one of {allowed}")
        return v


# Who the patient is. A wrong edit here puts one person's record under another's name, so once on file it is changed only
# by the people who deal with patients (client, 17 Dec 2026: Scancare, nurses, the front desk and doctors, not only an
# administrator), and every change is kept with the old value. A blank one can be filled in by anyone who can edit the patient.
IDENTITY_EDITORS = {"admin", "management", "ops", "receptionist", "nurse", "doctor", "radiology", "lab", "hmo", "cashier"}
IDENTITY_FIELDS = {"first_name": "first name", "last_name": "last name", "gender": "gender", "date_of_birth": "date of birth"}


class PatientUpdate(BaseModel):
    first_name: Optional[str] = Field(None, max_length=100)
    last_name: Optional[str] = Field(None, max_length=100)
    date_of_birth: Optional[date] = None
    gender: Optional[str] = None
    middle_name: Optional[str] = Field(None, max_length=100)
    phone: Optional[str] = Field(None, max_length=20)
    email: Optional[str] = Field(None, max_length=254)
    address: Optional[str] = Field(None, max_length=500)
    next_of_kin_name: Optional[str] = Field(None, max_length=200)
    next_of_kin_phone: Optional[str] = Field(None, max_length=20)
    father_name: Optional[str] = Field(None, max_length=200)
    place_of_birth: Optional[str] = Field(None, max_length=200)
    hmo_provider: Optional[str] = Field(None, max_length=200)
    hmo_id: Optional[str] = Field(None, max_length=100)
    card_number: Optional[str] = Field(None, max_length=120)
    patient_type: Optional[str] = Field(None, max_length=20)
    allergies: Optional[list[str]] = None
    blood_group: Optional[str] = Field(None, max_length=10)
    blood_type: Optional[str] = Field(None, max_length=10)
    genotype: Optional[str] = Field(None, max_length=10)
    is_active: Optional[bool] = None
    external_source: Optional[str] = Field(None, max_length=100)
    external_id: Optional[str] = Field(None, max_length=100)

    model_config = {"extra": "ignore"}

    @field_validator("gender")
    @classmethod
    def _valid_gender(cls, v):
        if v is None or v not in ("male", "female", "other", "prefer_not_to_say"):
            raise ValueError("gender must be male, female, other or prefer_not_to_say")
        return v

    @field_validator("first_name", "last_name")
    @classmethod
    def _named(cls, v):
        if not (v or "").strip():
            raise ValueError("the patient's first and last name cannot be blank")
        return " ".join(v.split())

    @field_validator("date_of_birth")
    @classmethod
    def _born(cls, v):
        if v is None or v > date.today() or v.year < 1900:
            raise ValueError("date of birth must be a real date, not in the future")
        return v


def identity_changes(patient: dict, updates: dict) -> dict:
    """The identity details in `updates` that differ from the record: {field: (from, to)}."""
    out = {}
    for f in IDENTITY_FIELDS:
        if f not in updates:
            continue
        old, new = str(patient.get(f) or "").strip(), str(updates[f] or "").strip()
        if old.lower() in ("unknown", "not recorded"):   # the import's way of saying blank
            old = ""
        if (old[:10] != new[:10]) if f == "date_of_birth" else (old.lower() != new.lower() if f == "gender" else old != new):
            out[f] = (old or None, new)
    return out


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _fetch_patient_by_mrn(mrn: str) -> dict:
    result = db.table(TABLE_PATIENTS).select("*").eq("mrn", mrn.strip().upper()).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"Patient with MRN '{mrn}' not found")
    return result.data[0]


def tidy_card(card: Optional[str]) -> Optional[str]:
    return " ".join((card or "").upper().split()) or None


def _card_also_on(card: Optional[str], patient_id) -> Optional[str]:
    """Another patient with the same card number: said, not refused (a family can share one folder)."""
    if not card:
        return None
    from src.fin.db import q1, tx
    with tx() as conn:
        r = q1(conn, "SELECT mrn, first_name, last_name FROM royan_patients WHERE lower(card_number) = lower(%s) AND id <> %s LIMIT 1", (card, patient_id or 0))
    return f"{r['first_name']} {r['last_name']} ({r['mrn']})" if r else None


def _generate_mrn() -> str:
    result = db.rpc("generate_mrn", {}).execute()
    if result.data:
        row = result.data[0]
        return row.get("generate_mrn") or row.get("mrn") or str(row)
    raise RuntimeError("MRN generation failed")


def _patient_card(patient: dict) -> dict:
    """Build a single patient card with encounter + insurance detail (2 queries).
    Use _batch_patient_cards() when building cards for a list of patients.
    """
    card = dict(patient)
    patient_id = patient.get("id")
    if patient_id is None:
        return card

    try:
        # Only a native encounter (external_source IS NULL) counts as "active" —
        # a Hope historical import or a synbot_repair ancillary bucket (see
        # repair_shared_encounter_keys.py) can sit in a non-discharged status
        # forever without the patient actually being in the building, and must
        # never be reported as their current encounter.
        active = (
            db.table(TABLE_ENCOUNTERS)
            .select("id,status,department,encounter_type,created_at,triage_level,payer_type")
            .eq("patient_id", patient_id)
            .neq("status", "discharged")
            .is_("external_source", None)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        current = (active.data or [None])[0]
        card["current_encounter"] = current
        card["current_status"] = current.get("status") if current else None
    except Exception:
        card["current_encounter"] = None
        card["current_status"] = None

    if not card.get("current_encounter"):
        # No active native encounter — surface the most recent real visit
        # instead (any status, including discharged/Hope-imported) so the
        # profile shows honest "last seen" context rather than nothing. The
        # synbot_repair ancillary bucket is excluded here too — it's a data
        # bucket for orphaned lab/pharmacy/billing links, not a real visit.
        try:
            last = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,status,department,encounter_type,created_at,discharge_at,triage_level,external_source")
                .eq("patient_id", patient_id)
                .or_("external_source.is.null,external_source.neq.synbot_repair")
                .order("created_at", desc=True)
                .limit(1)
                .execute()
            )
            card["last_encounter"] = (last.data or [None])[0]
        except Exception:
            card["last_encounter"] = None
    else:
        card["last_encounter"] = None

    try:
        insurance = get_active_patient_insurance(int(patient_id))
        if insurance:
            card["insurance"] = {
                "active": True,
                "hmo_name": insurance.get("hmo_name") or patient.get("hmo_provider"),
                "plan_name": insurance.get("plan_name"),
                "membership_id": insurance.get("membership_id") or patient.get("hmo_id"),
                "legacy_only": bool(insurance.get("legacy_only")),
            }
        else:
            card["insurance"] = {
                "active": bool(patient.get("hmo_provider") or patient.get("hmo_id")),
                "hmo_name": patient.get("hmo_provider"),
                "membership_id": patient.get("hmo_id"),
                "legacy_only": True,
            }
    except Exception:
        card["insurance"] = {
            "active": bool(patient.get("hmo_provider") or patient.get("hmo_id")),
            "hmo_name": patient.get("hmo_provider"),
            "membership_id": patient.get("hmo_id"),
            "legacy_only": True,
        }
    card["monthly_billing"] = bool(patient_id and _monthly_members([patient_id]))
    return card


def _monthly_members(patient_ids: list) -> set:
    from src.fin.db import tx as _tx
    from src.services.monthly_billing import members
    with _tx() as conn:
        return members(conn, patient_ids)


def _batch_patient_cards(patients: list[dict]) -> list[dict]:
    """Build patient cards for a list of patients using 1 batched encounter query
    instead of N individual queries. Insurance uses legacy hmo_provider/hmo_id
    fields already present on the patient row — no extra queries needed.
    """
    if not patients:
        return []

    patient_ids = [p["id"] for p in patients if p.get("id") is not None]
    enc_map: dict = {}

    if patient_ids:
        try:
            # Native encounters only — see _patient_card()'s docstring note on
            # why Hope/synbot_repair rows must never count as "active".
            enc_result = (
                db.table(TABLE_ENCOUNTERS)
                .select("id,patient_id,status,department,encounter_type,created_at,triage_level")
                .in_("patient_id", patient_ids)
                .neq("status", "discharged")
                .is_("external_source", None)
                .order("created_at", desc=True)
                .execute()
            )
            for enc in (enc_result.data or []):
                pid = enc.get("patient_id")
                if pid is not None and pid not in enc_map:
                    enc_map[pid] = enc
        except Exception:
            pass

    monthly = _monthly_members(patient_ids)
    cards = []
    for patient in patients:
        card = dict(patient)
        card["monthly_billing"] = patient.get("id") in monthly
        patient_id = patient.get("id")
        current = enc_map.get(patient_id)
        card["current_encounter"] = current
        card["current_status"] = current.get("status") if current else None
        card["insurance"] = {
            "active": bool(patient.get("hmo_provider") or patient.get("hmo_id")),
            "hmo_name": patient.get("hmo_provider"),
            "membership_id": patient.get("hmo_id"),
            "legacy_only": True,
        }
        cards.append(card)

    return cards


_DATE_RE = re.compile(r"(?<![\d/.-])(?:(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})|(\d{4})-(\d{1,2})-(\d{1,2}))(?![\d/.-])")


def _born_in(text: str) -> tuple[Optional[date], str]:
    """The date of birth typed in a search (day first), and the text without it."""
    m = _DATE_RE.search(text)
    if not m:
        return None, text
    d, mo, y = (m[1], m[2], m[3]) if m[3] else (m[6], m[5], m[4])
    try:
        born = date(int(y), int(mo), int(d))
    except ValueError:
        return None, text
    return born, " ".join((text[:m.start()] + " " + text[m.end():]).split())


def _search_patients_by_term(term: str, limit: int) -> list[dict]:
    """Search patients by name, MRN, phone, HMO ID or date of birth, best match first.

    A date in the text (12/05/1990, 12-5-1990 or 1990-05-12) is the date of birth: alone it lists everybody born that day;
    with a name only those of that name born that day, as many patients share a name (Scancare, 18 Dec 2026).

    Ranking happens in the database BEFORE the limit (fixed 6 Dec 2026). The old version fetched the first 40 matches in
    surname order and only then ranked them, so with a common word ("test patient" matches hundreds of records) an exact
    match whose surname sorted late was cut off and never shown. Order now:
      0 exact MRN / phone / HMO ID
      1 exact full name (either order, spacing and case ignored)
      2 every word starts a word in the name ("ade bol" -> "ADEKUNLE BOLA")
      3 the name starts with what was typed
      4 every word appears somewhere in the name
      5 MRN / phone / HMO ID contains it
    ties: A-Z by first name, then surname, then id (stable, so paging never drops a row).
    """
    import re
    from src.fin.db import q as _q, tx as _tx

    safe = " ".join(term.split())[:100]
    born, safe = _born_in(safe)
    if not safe:
        if not born:
            return []
        with _tx() as conn:
            return _q(conn, "SELECT * FROM royan_patients WHERE date_of_birth = %s ORDER BY upper(first_name), upper(last_name), id LIMIT %s", (born, limit))
    def _like(s: str) -> str:
        return "%" + s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    words = safe.lower().split()[:6]
    digits = "" if any(ch.isalpha() for ch in safe) else "".join(ch for ch in safe if ch.isdigit())

    name = "lower(regexp_replace(trim(concat_ws(' ', first_name, middle_name, last_name)), '\\s+', ' ', 'g'))"
    short = "lower(regexp_replace(trim(concat_ws(' ', first_name, last_name)), '\\s+', ' ', 'g'))"   # without the middle name
    rname = "lower(regexp_replace(trim(coalesce(last_name, '') || ' ' || coalesce(first_name, '')), '\\s+', ' ', 'g'))"
    word_conds = " AND ".join(["(first_name ILIKE %s OR last_name ILIKE %s OR middle_name ILIKE %s)"] * len(words))
    word_args: list = []
    for w in words:
        word_args += [_like(w)] * 3
    id_conds = "mrn ILIKE %s OR phone ILIKE %s OR hmo_id ILIKE %s OR card_number ILIKE %s"
    id_args = [_like(safe)] * 4
    tight = safe.replace(" ", "")
    if any(ch.isdigit() for ch in tight):        # a card number is found with or without its spaces: "G 1537/22", "G1537/22"
        id_conds += " OR replace(card_number, ' ', '') ILIKE %s"
        id_args += [_like(tight)]
    intl = ""
    if len(digits) >= 6:            # 0708..., +234 708..., (070) 8... all find the same phone
        local = digits[3:] if digits.startswith("234") else digits.lstrip("0")
        intl = "234" + local
        id_conds += " OR phone_intl LIKE %s"      # phone_intl is the digits-only 234... form, filled for every phone
        id_args += [_like(local)]
    prefix_re = "".join(f"(?=.*\\m{re.escape(w)})" for w in words)   # each word starts a word in the name
    sql = f"""
        SELECT id, mrn, first_name, middle_name, last_name, date_of_birth, gender, phone, email, address, next_of_kin_name,
               next_of_kin_phone, father_name, place_of_birth, hmo_provider, hmo_id, card_number, is_active, blood_group, genotype,
               allergies, registered_at, registered_entity, patient_type, staff_scheme_id
        FROM (
            SELECT c.*,
                   CASE WHEN lower(mrn) = %s OR lower(coalesce(hmo_id, '')) = %s OR lower(coalesce(card_number, '')) = %s
                             OR (%s <> '' AND phone_intl = %s) THEN 0
                        WHEN _name = %s OR _short = %s OR _rname = %s THEN 1
                        WHEN _name ~ %s THEN 2
                        WHEN _name LIKE %s THEN 3
                        WHEN {word_conds} THEN 4
                        ELSE 5 END AS _rank
            FROM (SELECT *, {name} AS _name, {short} AS _short, {rname} AS _rname   -- tidied once per patient, not once per comparison
                  FROM royan_patients WHERE (({word_conds}) OR {id_conds}){" AND date_of_birth = %s" if born else ""} OFFSET 0) c
        ) m
        ORDER BY _rank, upper(first_name), upper(last_name), id
        LIMIT %s"""
    low = safe.lower()
    args = [low, low, low, intl, intl, low, low, low, prefix_re, _like(low)[1:]] + word_args + word_args + id_args + ([born] if born else []) + [limit]
    with _tx() as conn:
        return _q(conn, sql, args)


# Per-patient aggregation now lives in services/patient_context.py (the SDIL
# Patient Context Engine) — see GET /{mrn}/profile below.


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

def _check_duplicates(first_name: str, last_name: str, dob: Optional[str], phone: Optional[str]) -> list[dict]:
    """Return existing patients that match by name+DOB or phone."""
    matches: list[dict] = []
    cols = "id,mrn,first_name,last_name,date_of_birth,phone"
    try:
        if dob:
            r = (
                db.table(TABLE_PATIENTS)
                .select(cols)
                .ilike("first_name", first_name.strip())
                .ilike("last_name", last_name.strip())
                .eq("date_of_birth", dob)
                .execute()
            )
            matches.extend(r.data or [])
        if phone:
            r2 = db.table(TABLE_PATIENTS).select(cols).eq("phone", phone.strip()).execute()
            seen_ids = {m["id"] for m in matches}
            for row in r2.data or []:
                if row["id"] not in seen_ids:
                    matches.append(row)
    except Exception:
        pass
    return matches


@router.post("/register", status_code=201)
def register_patient(
    payload: PatientCreate,
    force: bool = Query(False, description="Skip duplicate check and register anyway"),
    user=Depends(verify_jwt),
):
    """Register a new patient and return the generated MRN."""
    return register(payload, force, user)


def register(payload: PatientCreate, force: bool, user: dict, mrn: Optional[str] = None) -> dict:
    """The registration itself. `mrn`: a hospital number the patient already has (images sent with it, see
    services/pacs_register.py, which checks it); otherwise they get the next one."""
    if not force:
        dupes = _check_duplicates(payload.first_name, payload.last_name, payload.date_of_birth, payload.phone)
        if dupes:
            return {
                "duplicate": True,
                "matches": [
                    {
                        "id": d["id"],
                        "mrn": d["mrn"],
                        "name": f"{d.get('first_name', '')} {d.get('last_name', '')}".strip(),
                        "date_of_birth": d.get("date_of_birth"),
                        "phone": d.get("phone"),
                    }
                    for d in dupes
                ],
            }
    mrn = mrn or _generate_mrn()
    # what is left blank is not known yet (the blood group usually comes after a test): it never stops a registration
    data = {k: v for k, v in payload.model_dump(exclude_none=True).items() if not (isinstance(v, str) and not v.strip())}
    for k in ("first_name", "middle_name", "last_name"):
        if k in data:
            data[k] = " ".join(data[k].split())
    data["card_number"] = tidy_card(data.get("card_number"))
    if not data.get("middle_name"):
        data.pop("middle_name", None)
    if "blood_type" in data and "blood_group" not in data:
        data["blood_group"] = data.pop("blood_type")
    data.pop("blood_type", None)
    data["mrn"] = mrn
    data["registered_by"] = user.get("sub") or user.get("email") or "system"
    if "patient_type" not in data:
        data["patient_type"] = "hmo" if (payload.hmo_provider or payload.hmo_id or payload.payer_scheme_id) else "cash"
    scheme_id = data.pop("payer_scheme_id", None)
    monthly = data.pop("monthly_billing", False) and data["patient_type"] in ("private", "cash")
    scheme = None
    if scheme_id and data["patient_type"] in ("hmo", "staff"):
        scheme = (db.table(TABLE_HMOS).select("id,name").eq("id", scheme_id).limit(1).execute().data or [None])[0]
        if not scheme:
            raise HTTPException(status_code=422, detail="That HMO / staff scheme is not on the list")
        data.setdefault("hmo_provider", scheme["name"])
        if data["patient_type"] == "staff":
            data["staff_scheme_id"] = scheme["id"]
    elif data["patient_type"] in ("private", "cash"):
        data.pop("hmo_provider", None); data.pop("hmo_id", None)

    try:
        result = db.table(TABLE_PATIENTS).insert(data).execute()
    except Exception as exc:
        logger.error("Patient registration failed: %s", exc)
        raise HTTPException(status_code=500, detail="Registration failed")

    patient = result.data[0] if result.data else {"mrn": mrn}
    if monthly and patient.get("id"):
        from src.fin.db import tx as _tx
        from src.services.monthly_billing import switch
        with _tx() as conn:
            switch(conn, int(patient["id"]), True, user.get("sub"))
    if scheme and patient.get("id"):
        # the payer chosen at registration becomes the patient's policy, which the front desk defaults the visit to
        try:
            db.table(TABLE_PATIENT_INSURANCE).insert({
                "patient_id": patient["id"], "hmo_id": scheme["id"], "status": "active", "is_primary": True,
                "membership_id": (payload.hmo_id or "").strip() or mrn, "source": "registration",
            }).execute()
        except Exception as exc:
            logger.warning("Registration policy for %s not opened: %s", mrn, exc)
    audit_event(
        "patient_registered",
        {"patient_id": patient.get("id"), "mrn": mrn, "payer": data.get("patient_type"),
         "registered_entity": data.get("registered_entity") or _companies.main_code()},
        actor_id=user.get("sub"),
        subject_type="patient",
        subject_id=str(patient.get("id") or mrn),
    )
    from src.services.event_service import emit_clinical_event
    emit_clinical_event(
        event_type="PATIENT_REGISTERED",
        patient_id=patient.get("id"),
        performed_by=user.get("sub"),
        event_data={"mrn": mrn},
    )
    logger.info("New patient registered: MRN=%s by %s", mrn, user.get("sub"))
    invalidate_cache_tags("hospital", "patient_flow", "encounters", "executive")
    return {"ok": True, "mrn": mrn, "patient": _patient_card(patient), "card_also_on": _card_also_on(data.get("card_number"), patient.get("id"))}


class CardNumbers(BaseModel):
    mrns: list[str] = Field(max_length=500)


@router.post("/card-numbers")
def card_numbers(payload: CardNumbers, user=Depends(verify_jwt)):
    """The card numbers of the patients on a screen, in one call. Those without one are left out."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, "SELECT mrn, card_number FROM royan_patients WHERE mrn = ANY(%s) AND card_number IS NOT NULL", (payload.mrns,))
    return {"cards": {r["mrn"]: r["card_number"] for r in rows}}


class CardRow(BaseModel):
    mrn: str = Field(..., max_length=60)
    card_number: str = Field(..., max_length=120)


class CardImport(BaseModel):
    rows: list[CardRow] = Field(..., min_length=1, max_length=5000)


@router.post("/card-numbers/import", dependencies=[Depends(require_role("admin", "management", "receptionist", "ops"))])
def import_card_numbers(payload: CardImport, user=Depends(verify_jwt)):
    """Card numbers from a file (the old system's). Only patients without one get it: what the staff typed is never changed."""
    from src.fin.db import q as _q, tx as _tx
    cards = {r.mrn.strip(): tidy_card(r.card_number) for r in payload.rows if tidy_card(r.card_number)}
    with _tx() as conn:
        known = {r["mrn"]: r["card_number"] for r in _q(conn, "SELECT mrn, card_number FROM royan_patients WHERE mrn = ANY(%s)", (list(cards),))}
        saved = _q(conn, """UPDATE royan_patients p SET card_number = v.card FROM unnest(%s::text[], %s::text[]) AS v(mrn, card)
                           WHERE p.mrn = v.mrn AND p.card_number IS NULL RETURNING p.id""", (list(cards), list(cards.values())))
    out = {"saved": len(saved), "already": sum(1 for c in known.values() if c), "not_found": len(cards) - len(known)}
    audit_event("card_numbers_imported", out, actor_id=user.get("sub"), subject_type="patient", subject_id="import")
    invalidate_cache_tags("hospital", "patient_flow")
    return {"ok": True, **out}


CARD_DESK = ("admin", "management", "ops", "receptionist", "cashier")


@router.get("/card-renewals", dependencies=[Depends(require_role(*CARD_DESK, "finance"))])
def card_renewals(when: Literal["today", "soon", "expired"] = "today", user=Depends(verify_jwt)):
    """Self-paying patients whose three-year card is out or nearly out."""
    from src.fin.db import tx as _tx
    from src.services import patient_cards
    with _tx() as conn:
        return patient_cards.due(conn, when)


@router.get("/{mrn}/card")
def card_status(mrn: str, user=Depends(verify_jwt)):
    """When this patient's card was given, when it runs out, and the renewal fee."""
    from src.fin.db import tx as _tx
    from src.services import patient_cards
    with _tx() as conn:
        return patient_cards.status(conn, mrn)


class CardRenewal(BaseModel):
    card_number: Optional[str] = Field(None, max_length=40)
    collect: bool = True                 # False: the card was given and paid for already, only keep its date
    given_on: Optional[date] = None


@router.post("/{mrn}/card/renew", dependencies=[Depends(require_role(*CARD_DESK))])
def renew_card(mrn: str, payload: CardRenewal, user=Depends(verify_jwt)):
    """A new card number after the old ones, and its fee on a bill for the cashier."""
    from src.services import patient_cards
    out = patient_cards.renew(mrn, tidy_card(payload.card_number), payload.collect, payload.given_on.isoformat() if payload.given_on else None, user)
    audit_event("patient_card_renewed" if payload.collect else "patient_card_date_recorded",
                {"mrn": mrn, "card_number": tidy_card(payload.card_number), "given_on": str(out["given_on"]), "bill": out["bill_number"]},
                actor_id=user.get("sub"), subject_type="patient", subject_id=mrn)
    invalidate_cache_tags("hospital", "patient_flow", "billing")
    return out


@router.get("/by-id/{patient_id}")
def get_patient_by_id(patient_id: int, user=Depends(verify_jwt)):
    """Identity for a numeric patient id.

    Everything patient-facing is keyed by MRN, but billing, encounters and the
    ledger all carry the numeric id. Without this, a page holding an id could
    only show the id -- which is how patient billing came to read
    "Showing bills for Patient ID 94398" to a cashier who needs a name.

    Deliberately identity only. A fuller record has its own endpoint; this is
    for putting a name on a screen that already has the id.
    """
    try:
        rows = db.table(TABLE_PATIENTS).select(
            "id,mrn,card_number,first_name,middle_name,last_name,gender,date_of_birth,phone,patient_type"
        ).eq("id", patient_id).limit(1).execute().data
    except Exception as exc:
        logger.warning("Patient id lookup failed for %s: %s", patient_id, exc)
        rows = []
    if not rows:
        raise HTTPException(status_code=404, detail=f"Patient {patient_id} not found")

    p = rows[0]
    p["full_name"] = " ".join(
        x for x in [(p.get(k) or "").strip() for k in ("first_name", "middle_name", "last_name")] if x
    ) or None
    p["monthly_billing"] = bool(_monthly_members([p["id"]]))
    return {"patient": p}


@router.get("/search")
def search_patients(
    q: Optional[str] = Query(None, description="Name, phone, or HMO ID fragment"),
    phone: Optional[str] = Query(None),
    hmo_id: Optional[str] = Query(None),
    limit: int = Query(20, ge=1, le=200),
    offset: int = Query(0, ge=0),
    sort: str = Query("name", pattern="^(name|recent)$", description="name: A-Z as the names show; recent: newest registered first"),
    user=Depends(verify_jwt),
):
    """Search patients by MRN, name fragment, phone, or HMO ID. Lists read A-Z (first name, then surname) unless
    `sort=recent`."""
    if phone:
        result = db.table(TABLE_PATIENTS).select("*").eq("phone", phone.strip()).limit(limit).execute()
        rows = result.data or []
    elif hmo_id:
        result = db.table(TABLE_PATIENTS).select("*").eq("hmo_id", hmo_id.strip()).limit(limit).execute()
        rows = result.data or []
    elif q:
        rows = _search_patients_by_term(q, limit)
    elif sort == "recent":
        result = db.table(TABLE_PATIENTS).select("*").order("registered_at", desc=True).range(offset, offset + limit - 1).execute()
        rows = result.data or []
    else:
        from src.fin.db import q as _q, tx as _tx
        with _tx() as conn:   # A-Z by the name as shown; nameless "Unknown" records last
            rows = _q(conn, """SELECT * FROM royan_patients
                               ORDER BY (COALESCE(NULLIF(trim(first_name), ''), 'Unknown') = 'Unknown'),
                                        upper(first_name), upper(last_name), id
                               LIMIT %s OFFSET %s""", (limit, offset))
    # a name / MRN search keeps best-match order (exact match first); only the plain list reads A-Z

    patients = _batch_patient_cards(rows)
    return {"patients": patients, "count": len(patients)}


@router.get("/{mrn}/profile")
def get_patient_profile(mrn: str, user=Depends(verify_jwt)):
    patient = _fetch_patient_by_mrn(mrn)
    audit_event(
        "patient_profile_viewed",
        {"mrn": mrn},
        actor_id=user.get("sub"),
        subject_type="patient",
        subject_id=str(patient.get("id") or mrn),
    )
    # Full longitudinal record via the Patient Context Engine (SDIL) — cached
    # per patient, invalidated by invalidate_patient_context() on writes.
    from src.services.patient_context import build_patient_context
    card = _patient_card(patient)
    context = dict(build_patient_context(patient["id"]))

    # build_patient_context() returns an "insurance" SECTION — a LIST of
    # royan_patient_insurance rows. Spreading it raw used to clobber the
    # computed insurance DICT that _patient_card() derives, and because an
    # empty list is truthy in JS, `data.insurance` always won over
    # `patient.insurance` in the frontend (PatientProfile.tsx:284,
    # PatientCprsPanel.tsx:53). Net effect: HMO status rendered as permanently
    # inactive and plan_name / membership_id never appeared for ANY patient.
    # Renamed on the way out so both shapes survive under distinct keys.
    context["insurance_records"] = context.pop("insurance", [])

    return {
        "patient": card,
        "insurance": card.get("insurance"),
        "insurance_summary": card.get("insurance"),
        "active_encounter": card.get("current_encounter"),
        "last_encounter": card.get("last_encounter"),
        **context,
    }


@router.get("/{mrn}/relationship-tree")
def get_patient_relationship_tree_endpoint(mrn: str, user=Depends(verify_jwt)):
    """Counts of every FK-linked record type for one patient — powers the
    Clinical Data Explorer's graph view. Discovered from the live FK graph."""
    patient = _fetch_patient_by_mrn(mrn)
    from src.services.relationship_auditor import get_patient_relationship_tree
    tree = get_patient_relationship_tree(patient["id"])
    tree["mrn"] = mrn
    tree["patient_name"] = f"{patient.get('first_name', '')} {patient.get('last_name', '')}".strip()
    return tree


@router.get("/{mrn}")
def get_patient(mrn: str, user=Depends(verify_jwt)):
    """Fetch a patient record by MRN."""
    patient = _fetch_patient_by_mrn(mrn)
    return _patient_card(patient)


class PayerChange(BaseModel):
    patient_type: str = Field(..., pattern="^(private|hmo|staff)$")
    monthly_billing: bool = False          # private, on a running tab billed once a month
    payer_scheme_id: Optional[int] = None
    membership_id: Optional[str] = Field(None, max_length=100)


@router.put("/{mrn}/payer", dependencies=[Depends(require_role(*IDENTITY_EDITORS, "finance"))])
def change_payer(mrn: str, payload: PayerChange, user=Depends(verify_jwt)):
    """The patient moves to another HMO, to a staff scheme, or to paying privately (client, 17 Dec 2026). The old policy
    is closed, the new one opened, and the visit that is open now follows: what is billed from here uses the new payer's
    prices and cover. Bills already made keep who was to pay them."""
    from datetime import date as _date
    from src.fin.db import ex, q, q1, tx
    patient = _fetch_patient_by_mrn(mrn)
    pid, member = int(patient["id"]), (payload.membership_id or "").strip()
    with tx() as conn:
        scheme = None
        if payload.patient_type != "private":
            scheme = q1(conn, """SELECT h.id, h.name, COALESCE(f.payer_type, 'HMO') AS kind FROM royan_hmos h
                                 LEFT JOIN fin_hope_payers f ON f.hmo_id = h.id WHERE h.id = %s""", (payload.payer_scheme_id,))
            if not scheme or scheme["kind"] == "PRIVATE" or (payload.patient_type == "staff") != (scheme["kind"] == "STAFF"):
                raise HTTPException(status_code=422, detail="Choose the HMO or staff scheme from the list")
        was = q1(conn, """SELECT i.id, i.hmo_id, i.membership_id, h.name FROM royan_patient_insurance i JOIN royan_hmos h ON h.id = i.hmo_id
                          WHERE i.patient_id = %s AND i.is_primary AND i.status = 'active'""", (pid,))
        same = bool(was and scheme and was["hmo_id"] == scheme["id"])
        if same:
            ex(conn, "UPDATE royan_patient_insurance SET membership_id = %s, updated_at = now() WHERE id = %s", (member or was["membership_id"], was["id"]))
        else:
            ex(conn, """UPDATE royan_patient_insurance SET status = 'expired', is_primary = false, valid_to = %s, updated_at = now()
                        WHERE patient_id = %s AND status = 'active'""", (_date.today(), pid))
            if scheme:
                ex(conn, """INSERT INTO royan_patient_insurance (patient_id, hmo_id, membership_id, status, is_primary, source, valid_from)
                            VALUES (%s, %s, %s, 'active', true, 'changed', %s)""", (pid, scheme["id"], member or patient["mrn"], _date.today()))
        ex(conn, "UPDATE royan_patients SET patient_type = %s, hmo_provider = %s, hmo_id = %s, staff_scheme_id = %s, updated_at = now() WHERE id = %s",
           (payload.patient_type, scheme["name"] if scheme else None, member or (was["membership_id"] if same else None),
            scheme["id"] if payload.patient_type == "staff" else None, pid))
        from src.services.monthly_billing import on_account, switch
        monthly, was_monthly = payload.monthly_billing and payload.patient_type == "private", on_account(conn, pid)
        if monthly != was_monthly:
            switch(conn, pid, monthly, user.get("sub"))
        visits = [r["id"] for r in q(conn, """UPDATE royan_encounters SET payer_type = %s, payer_hmo_id = %s, membership_id = %s
                        WHERE patient_id = %s AND external_source IS NULL AND status NOT IN ('discharged', 'cancelled') RETURNING id""",
                        (payload.patient_type, scheme["id"] if payload.patient_type == "staff" else None, member or None, pid))]
        left = q(conn, "SELECT bill_number FROM royan_billing WHERE encounter_id = ANY(%s) AND status IN ('pending', 'disputed') ORDER BY id", (visits,)) if visits else []
    audit_event("patient_payer_changed", {"from": was["name"] if was else patient.get("hmo_provider") or ("monthly billing" if was_monthly else "private"), "to": scheme["name"] if scheme else "monthly billing" if monthly else "private",
                                          "membership_id": member or None, "visits": visits}, actor_id=user.get("sub"), subject_type="patient", subject_id=str(pid))
    invalidate_cache_tags("hospital", "patient_flow", "encounters", "billing")
    return {"ok": True, "payer": scheme["name"] if scheme else "Monthly billing" if monthly else "Private", "monthly_billing": monthly, "visits": len(visits), "bills_before": [b["bill_number"] for b in left]}


@router.patch("/{mrn}")
def update_patient(mrn: str, payload: PatientUpdate, user=Depends(verify_jwt)):
    """Update mutable patient demographics.

    Uses exclude_unset (not exclude_none) so a field can be explicitly
    cleared: a client that sends {"blood_group": null} gets that column set
    to NULL, while a field simply omitted from the request body is left
    untouched. blood_group/genotype both have a DB CHECK restricting them to
    a fixed enum — NULL satisfies a CHECK (Postgres treats it as "unknown",
    not a violation), but an empty string does not, so this is the only way
    to clear those two fields short of an invalid write.
    """
    patient = _fetch_patient_by_mrn(mrn)
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=400, detail="No fields to update")
    if "blood_type" in updates and "blood_group" not in updates:
        updates["blood_group"] = updates.pop("blood_type")
    updates.pop("blood_type", None)
    if "card_number" in updates:
        updates["card_number"] = tidy_card(updates["card_number"])
    changed = identity_changes(patient, updates)
    locked = [IDENTITY_FIELDS[f] for f, (old, _) in changed.items() if old]
    if locked and not IDENTITY_EDITORS & set(user.get("roles") or []):
        raise HTTPException(status_code=403, detail=f"Your account cannot change a patient's {' and '.join(locked)} once it is on file. Ask the front desk, a nurse or Scancare to correct it.")
    for f in IDENTITY_FIELDS:   # unchanged ones are not rewritten
        if f in updates and f not in changed:
            updates.pop(f)
    if "date_of_birth" in updates:
        updates["date_of_birth"] = updates["date_of_birth"].isoformat()
    if not updates:
        return {"ok": True, "mrn": mrn, "updated_fields": []}

    try:
        from datetime import datetime, timezone
        stamped = {**updates, "updated_at": datetime.now(timezone.utc).isoformat()}   # "last updated" follows edits
        db.table(TABLE_PATIENTS).update(stamped).eq("id", patient["id"]).execute()
    except Exception as exc:
        logger.error("Patient update failed for MRN=%s: %s", mrn, exc)
        raise HTTPException(status_code=500, detail="Update failed")

    audit_event(
        "patient_updated",
        {"fields": list(updates.keys()),
         **({"identity": {f: {"from": a, "to": b} for f, (a, b) in changed.items()}} if changed else {})},
        actor_id=user.get("sub"),
        subject_type="patient",
        subject_id=str(patient["id"]),
    )
    return {"ok": True, "mrn": mrn, "updated_fields": list(updates.keys()),
            **({"card_number": updates["card_number"], "card_also_on": _card_also_on(updates["card_number"], patient["id"])} if "card_number" in updates else {})}
