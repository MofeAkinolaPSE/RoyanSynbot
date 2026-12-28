"""Coverage calculation service for RoyanHealth HMO billing.

The service is deliberately rule-driven. Patient HMO data can arrive from
Synbot registration or the read-only Hope overlay, while coverage rules remain
owned by Synbot.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from src.constants import (
    TABLE_COVERAGE_RULES,
    TABLE_ENCOUNTERS,
    TABLE_HMO_PLANS,
    TABLE_HMOS,
    TABLE_PATIENT_INSURANCE,
    TABLE_PATIENTS,
    TABLE_SERVICE_CATALOG,
    TABLE_PAYER_SERVICE_PRICES,
)
from src.db import db

logger = logging.getLogger("coverage")


def _rows(result: Any) -> list[dict[str, Any]]:
    return list(getattr(result, "data", None) or [])


def _first(result: Any) -> dict[str, Any] | None:
    rows = _rows(result)
    return rows[0] if rows else None


def _num(value: Any, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _service_lookup(*, service_id: int | None = None, service_code: str | None = None) -> dict[str, Any] | None:
    query = db.table(TABLE_SERVICE_CATALOG).select("*").eq("is_active", True).limit(1)
    if service_id is not None:
        query = query.eq("id", service_id)
    elif service_code:
        query = query.eq("service_code", service_code.strip())
    else:
        return None
    return _first(query.execute())


def _hmo_by_name(name: str | None) -> dict[str, Any] | None:
    if not name:
        return None
    return _first(
        db.table(TABLE_HMOS)
        .select("*")
        .ilike("name", name.strip())
        .eq("is_active", True)
        .limit(1)
        .execute()
    )


def _plan_by_id(plan_id: int | None) -> dict[str, Any] | None:
    if plan_id is None:
        return None
    return _first(db.table(TABLE_HMO_PLANS).select("*").eq("id", plan_id).limit(1).execute())


# price lists kept in Hope as if they were insurers; with monthly billing the patient pays too, at the end of the month
SELF_PAY = "(payer_type = 'PRIVATE' OR name ILIKE '%%MONTHLY BILLING PATIENT')"


def is_self_pay_payer(hmo_id: Any) -> bool:
    """Hope kept two price lists as if they were insurers: Private, and SCANCARE RADIOLOGY AND LAB (Scancare clients
    paying at the till). Finance classes them PRIVATE: the patient pays, nobody is claimed from."""
    from src.fin.db import q1, tx
    if not hmo_id:
        return False
    with tx() as conn:
        return bool(q1(conn, f"SELECT 1 AS x FROM fin_hope_payers WHERE hmo_id = %s AND {SELF_PAY}", (hmo_id,)))


def get_active_patient_insurance(patient_id: int) -> dict[str, Any] | None:
    """Return the primary active patient policy, falling back to legacy patient HMO fields."""
    policy = _first(
        db.table(TABLE_PATIENT_INSURANCE)
        .select("*")
        .eq("patient_id", patient_id)
        .eq("is_primary", True)
        .eq("status", "active")
        .limit(1)
        .execute()
    )
    if policy and is_self_pay_payer(policy.get("hmo_id")):
        return None
    if policy:
        hmo = _first(db.table(TABLE_HMOS).select("*").eq("id", policy.get("hmo_id")).limit(1).execute())
        plan = _plan_by_id(policy.get("plan_id"))
        return {
            **policy,
            "hmo_name": (hmo or {}).get("name"),
            "plan_name": (plan or {}).get("name"),
            "legacy_only": False,
        }

    patient = _first(db.table(TABLE_PATIENTS).select("*").eq("id", patient_id).limit(1).execute())
    if not patient or not patient.get("hmo_provider"):
        return None
    hmo = _hmo_by_name(patient.get("hmo_provider"))
    if not hmo and _first(db.table(TABLE_HMOS).select("id").ilike("name", patient["hmo_provider"].strip()).eq("is_active", False).limit(1).execute()):
        return None          # an HMO that is switched off pays for nobody (client, 18 Dec 2026)
    return {
        "patient_id": patient_id,
        "hmo_id": (hmo or {}).get("id"),
        "plan_id": None,
        "membership_id": patient.get("hmo_id"),
        "status": "active",
        "hmo_name": patient.get("hmo_provider"),
        "plan_name": None,
        "legacy_only": True,
    }


def staff_schemes() -> list[dict[str, Any]]:
    """The staff schemes (RHS): payers finance classes as STAFF - ROYAN STAFF first, then PLACEWARE / SCANCARE STAFF."""
    from src.fin.db import q, tx
    with tx() as conn:
        return q(conn, """SELECT h.id, h.name FROM fin_hope_payers f JOIN royan_hmos h ON h.id = f.hmo_id
                          WHERE f.payer_type = 'STAFF' ORDER BY (h.name ILIKE 'ROYAN%%') DESC, h.name""")


def scancare_price_list() -> dict[str, Any] | None:
    """Scancare's own price list for clients who pay at its till: the payer Hope called SCANCARE RADIOLOGY AND LAB,
    which finance classes as PRIVATE (money in hand, never claimed)."""
    from src.fin.db import q1, tx
    with tx() as conn:
        return q1(conn, """SELECT h.id, h.name FROM fin_hope_payers f JOIN royan_hmos h ON h.id = f.hmo_id
                           WHERE f.payer_type = 'PRIVATE' AND h.name ILIKE 'SCANCARE%%' ORDER BY h.id LIMIT 1""")


def counter_insurance(patient_id: int, payer_type: str, scheme_id: int | None, membership_id: str | None) -> dict[str, Any] | None:
    """The payer picked at the counter for one sale, as the coverage engine reads it. Self-pay -> None."""
    if payer_type not in ("hmo", "staff"):
        return None
    policy = get_active_patient_insurance(patient_id) or {}
    scheme_id = scheme_id or policy.get("hmo_id")
    hmo = _first(db.table(TABLE_HMOS).select("id,name").eq("id", scheme_id).limit(1).execute()) if scheme_id else None
    if not hmo:
        return None
    own = policy if str(policy.get("hmo_id")) == str(hmo["id"]) else {}
    return {"patient_id": patient_id, "hmo_id": int(hmo["id"]), "hmo_name": hmo["name"], "plan_id": own.get("plan_id"),
            "plan_name": own.get("plan_name"), "membership_id": (membership_id or "").strip() or own.get("membership_id"),
            "status": "active", "legacy_only": False, **({"payer_kind": "staff"} if payer_type == "staff" else {})}


def catalogue_prices(hmo_id: int | None, *, labs: list[int] | None = None, scans: list[int] | None = None) -> dict[str, dict[int, float]]:
    """This payer's own prices for lab tests and scans ({"lab": {catalogue id: price}, "scan": {...}}); anything not
    in its list is simply absent (the list price applies). No ids given -> its whole list."""
    from src.fin.db import q, tx
    if not hmo_id:
        return {"lab": {}, "scan": {}}
    with tx() as conn:
        rows = q(conn, """SELECT lab_catalog_id, radiology_catalog_id, price FROM royan_payer_service_prices
                          WHERE hmo_id = %s AND price > 0 AND ((lab_catalog_id IS NOT NULL AND (%s::bigint[] IS NULL OR lab_catalog_id = ANY(%s::bigint[])))
                             OR (radiology_catalog_id IS NOT NULL AND (%s::bigint[] IS NULL OR radiology_catalog_id = ANY(%s::bigint[]))))""",
                 (hmo_id, labs, labs, scans, scans))
    return {"lab": {int(r["lab_catalog_id"]): float(r["price"]) for r in rows if r["lab_catalog_id"]},
            "scan": {int(r["radiology_catalog_id"]): float(r["price"]) for r in rows if r["radiology_catalog_id"]}}


def at_payer_prices(conn, hmo_id: Any, items: list[dict]) -> list[dict]:
    """Put this payer's agreed price on each bill line (client, 17 Dec 2026). Hope charged HMOs, staff schemes and
    companies their own price; lines reached the bill at our list price. Scans are Scancare's and keep its list.
      - an order or a desk service takes the agreed price;
      - a price somebody typed stays as typed: only a typed line still at our list price is changed;
      - a drug takes the payer's price for that product;
      - whoever pays, an HMO's patient is charged the HMO's price (client, 17 Dec 2026): a line the patient pays for
        themselves, or the HMO does not cover, takes it too. Only what the HMO has no price for stays at our list price;
      - who pays stays as it was decided: this sets the price only, and marks what the payer's terms do not cover."""
    from src.fin.db import q
    if not hmo_id or not items:
        return items
    squash = lambda v: "".join(str(v or "").upper().split())
    rows = q(conn, """SELECT 'service' AS kind, s.id, s.name, s.category, s.base_price, p.price, p.covered
                        FROM royan_payer_service_prices p JOIN royan_service_catalog s ON s.id = p.service_id WHERE p.hmo_id = %s
                      UNION ALL
                      SELECT 'lab', c.id, c.name, 'lab', c.base_price, p.price, p.covered
                        FROM royan_payer_service_prices p JOIN royan_lab_catalog c ON c.id = p.lab_catalog_id AND c.is_active
                       WHERE p.hmo_id = %s""", (int(hmo_id), int(hmo_id)))
    drugs = _drug_lines(conn, int(hmo_id), items)
    by_id = {(r["kind"], int(r["id"])): r for r in rows}
    by_name: dict[tuple, dict] = {}
    for r in rows:
        by_name.setdefault((r["kind"], squash(r["name"])), r)
    for i in items:
        if i.get("category") == "imaging" or i.get("source") == "front_desk_extra":
            continue
        settled = bool(i.get("patient_pays") or i.get("not_covered") or i.get("hmo_review") or i.get("hmo_decision"))     # who pays is already said
        if (i.get("source"), str(i.get("source_id") or "").split(":")[0]) in drugs:
            d = drugs[(i["source"], str(i["source_id"]).split(":")[0])]
            if not d["covered"] and not settled:
                i["not_covered"] = True
            if float(d["price"] or 0) > 0:
                i["list_price"], i["unit_price"] = float(i.get("unit_price") or 0), float(d["price"])
                if "priced" in i:
                    i["priced"] = True
            continue
        lab = i.get("category") == "lab"
        t = by_id.get(("lab", int(i["lab_catalog_id"]))) if i.get("lab_catalog_id") else \
            by_id.get(("service", int(i["service_id"]))) if i.get("service_id") else \
            by_name.get(("lab" if lab else "service", squash(i.get("tariff_name") or i.get("description"))))
        if not t:
            continue
        listed = float(i.get("unit_price") or 0)
        typed = i.get("source") in (None, "", "manual", "inpatient_line")
        if typed and round(listed, 2) != round(float(t["base_price"] or 0), 2):
            continue
        if not t["covered"] and not settled:
            i["not_covered"] = True
        if float(t["price"] or 0) <= 0:
            continue
        i["list_price"], i["unit_price"] = listed, float(t["price"])
        if "priced" in i:
            i["priced"] = True
    return items


def drug_terms(conn, hmo_id: Any, formulary_id: Any) -> dict[str, Any]:
    """What this HMO (or staff scheme) pays for one drug: {listed, covered, price}. `has_list` says the payer has a drug
    list at all; only then does a drug missing from it mean anything."""
    from src.fin.db import q1
    if not hmo_id:
        return {"listed": False, "covered": True, "price": None, "has_list": False}
    row = q1(conn, "SELECT price, covered FROM royan_payer_service_prices WHERE hmo_id = %s AND formulary_id = %s", (hmo_id, formulary_id)) if formulary_id else None
    many = q1(conn, "SELECT COUNT(*) AS n FROM royan_payer_service_prices WHERE hmo_id = %s AND formulary_id IS NOT NULL", (hmo_id,))
    return {"listed": bool(row), "covered": bool(row["covered"]) if row else True,
            "price": float(row["price"]) if row and row["price"] else None, "has_list": int(many["n"]) >= 20}


def _drug_lines(conn, hmo_id: int, items: list[dict]) -> dict[tuple, dict]:
    """The payer's terms for each drug line, found through the prescription, the ward issue or the requisition it charges."""
    from src.fin.db import q
    ids = {s: [int(x) for x in {str(i.get("source_id") or "").split(":")[0] for i in items if i.get("source") == s} if x.isdigit()]
           for s in ("prescription", "rx_issue", "requisition_line")}
    if not any(ids.values()):
        return {}
    rows = q(conn, """SELECT x.source, x.id, x.formulary_id, x.drug_name, p.price, p.covered FROM (
                          SELECT 'prescription' AS source, id, formulary_id, drug_name FROM royan_prescriptions WHERE id = ANY(%s)
                          UNION ALL SELECT 'rx_issue', d.id, COALESCE(d.formulary_id, r.formulary_id), d.drug_name FROM royan_dispensing d
                                      LEFT JOIN royan_prescriptions r ON r.id = d.prescription_id WHERE d.id = ANY(%s)
                          UNION ALL SELECT 'requisition_line', id, formulary_id, item_name FROM royan_requisition_lines WHERE id = ANY(%s)) x
                        LEFT JOIN royan_payer_service_prices p ON p.hmo_id = %s AND p.formulary_id = x.formulary_id""",
             (ids["prescription"], ids["rx_issue"], ids["requisition_line"], hmo_id))
    from src.services import pharmacy_inventory_service as inv
    out = {}
    for r in rows:
        if r["price"] is None and not r["formulary_id"] and r["drug_name"]:      # typed by name: the same match the pharmacy uses
            t = drug_terms(conn, hmo_id, inv.resolve_formulary_id(r["drug_name"], None))
            r["price"], r["covered"] = t["price"], t["covered"] if t["listed"] else None
        if r["price"] is not None or r["covered"] is not None:
            out[(r["source"], str(r["id"]))] = {"price": r["price"], "covered": r["covered"] is not False}
    return out


def visit_payer_id(encounter_id: Any, patient_id: Any) -> Any:
    """The HMO or staff scheme whose prices this visit is charged at; None when the patient pays privately."""
    return (insurance_for_visit(int(patient_id), int(encounter_id) if encounter_id else None) or {}).get("hmo_id") if patient_id else None


def price_payer_id(encounter_id: Any, patient_id: Any) -> Any:
    """Whose prices this patient is charged at: the visit's payer. None: our own list. An HMO member paying this visit
    themselves pays our own prices, like any private patient (client, 26 Dec 2026; from 17 Dec it was their HMO's prices),
    unless the hospital chose their HMO's prices (Settings > Hospital rules)."""
    from src.services.hospital_settings import get as setting
    payer = visit_payer_id(encounter_id, patient_id)
    if payer or not patient_id or setting("hmo_member_paying_privately") != "hmo_price":
        return payer
    own = (get_active_patient_insurance(int(patient_id)) or {}).get("hmo_id")
    return None if not own or int(own) in {int(s["id"]) for s in staff_schemes()} else own


def at_own_prices(conn, items: list[dict]) -> list[dict]:
    """Our own list price on each line (client, 26 Dec 2026): an HMO patient who now pays for the visit themselves pays what
    any private patient pays, not the price the HMO agreed. Scans keep Scancare's list; a drug takes the pharmacy's price;
    a drug issued on the ward keeps the price it went out at; a line typed by hand with no service behind it stays."""
    from src.fin.db import q
    from src.services.stage_billing import _drug_price
    if not items:
        return items
    squash = lambda v: "".join(str(v or "").upper().split())
    ids = [int(i["service_id"]) for i in items if i.get("service_id")]
    by_id = {int(r["id"]): float(r["base_price"] or 0) for r in q(conn, "SELECT id, base_price FROM royan_service_catalog WHERE id = ANY(%s)", (ids or [0],))}
    names = list({squash(i.get("tariff_name") or i.get("description")) for i in items if not i.get("service_id")})
    by_name: dict[tuple, float] = {}
    if names:
        for r in q(conn, """SELECT 'lab' AS kind, name, base_price FROM royan_lab_catalog WHERE is_active AND upper(replace(name, ' ', '')) = ANY(%s)
                            UNION ALL SELECT 'service', name, base_price FROM royan_service_catalog WHERE upper(replace(name, ' ', '')) = ANY(%s)""",
                     (names, names)):
            by_name.setdefault((r["kind"], squash(r["name"])), float(r["base_price"] or 0))
    rx_ids = [str(i.get("source_id") or "").split(":")[0] for i in items if i.get("source") == "prescription"]
    rx = {str(r["id"]): r for r in q(conn, "SELECT id, formulary_id, drug_name FROM royan_prescriptions WHERE id::text = ANY(%s)", (rx_ids or ["0"],))}
    for i in items:
        if i.get("category") == "imaging" or i.get("source") in ("front_desk_extra", "rx_issue", "requisition_line"):
            continue
        if i.get("source") == "prescription":
            r = rx.get(str(i.get("source_id") or "").split(":")[0]) or {}
            price = _drug_price(conn, r.get("formulary_id"), r.get("drug_name") or i.get("description") or "")
        elif i.get("service_id"):
            price = by_id.get(int(i["service_id"]), 0.0)
        elif i.get("source") in (None, "", "manual", "inpatient_line"):
            continue
        else:
            price = by_name.get(("lab" if i.get("category") == "lab" else "service", squash(i.get("tariff_name") or i.get("description"))), 0.0)
        if price > 0:
            i["unit_price"] = price
            if "priced" in i:
                i["priced"] = True
    return items


def insurance_for_visit(patient_id: int, encounter_id: int | None) -> dict[str, Any] | None:
    """Who pays for this visit, as the front desk decided it (5 Dec 2026). Before this, the patient's active policy
    was used whatever the desk chose, so an HMO member registered as private was still billed to the HMO.

      private -> nobody (the patient pays the list price)
      staff   -> the visit's staff scheme (RHS), at that scheme's prices; else the patient's own staff scheme;
                 else ROYAN STAFF
      hmo / not recorded (every visit before 5 Dec, Hope history) -> the patient's active policy, as before
    """
    enc = None
    if encounter_id:
        enc = _first(db.table(TABLE_ENCOUNTERS).select("payer_type,payer_hmo_id,membership_id")
                     .eq("id", encounter_id).limit(1).execute())
    payer = (enc or {}).get("payer_type")
    if payer == "private":
        return None
    policy = get_active_patient_insurance(patient_id)
    if payer != "staff":
        return policy
    schemes = {int(s["id"]): s["name"] for s in staff_schemes()}
    scheme_id = (enc or {}).get("payer_hmo_id")
    if not scheme_id and policy and policy.get("hmo_id") and int(policy["hmo_id"]) in schemes:
        scheme_id = policy["hmo_id"]
    if not scheme_id and schemes:
        scheme_id = next(iter(schemes))
    if not scheme_id:
        return None
    own = policy if policy and str(policy.get("hmo_id")) == str(scheme_id) else {}
    return {"patient_id": patient_id, "hmo_id": int(scheme_id), "hmo_name": schemes.get(int(scheme_id)),
            "plan_id": own.get("plan_id"), "plan_name": own.get("plan_name"),
            "membership_id": (enc or {}).get("membership_id") or own.get("membership_id"),
            "status": "active", "legacy_only": False, "payer_kind": "staff"}


def _coverage_rule(hmo_id: int | None, plan_id: int | None, service_id: int | None) -> dict[str, Any] | None:
    if not hmo_id or not service_id:
        return None

    if plan_id:
        exact = _first(
            db.table(TABLE_COVERAGE_RULES)
            .select("*")
            .eq("hmo_id", hmo_id)
            .eq("plan_id", plan_id)
            .eq("service_id", service_id)
            .eq("is_active", True)
            .limit(1)
            .execute()
        )
        if exact:
            return exact

    try:
        return _first(
            db.table(TABLE_COVERAGE_RULES)
            .select("*")
            .eq("hmo_id", hmo_id)
            .is_("plan_id", "null")
            .eq("service_id", service_id)
            .eq("is_active", True)
            .limit(1)
            .execute()
        )
    except Exception:
        return _first(
            db.table(TABLE_COVERAGE_RULES)
            .select("*")
            .eq("hmo_id", hmo_id)
            .eq("service_id", service_id)
            .eq("is_active", True)
            .limit(1)
            .execute()
        )


@dataclass(frozen=True)
class CoverageInput:
    patient_id: int
    service_id: int | None = None
    service_code: str | None = None
    service_name: str | None = None
    category: str = "misc"
    quantity: float = 1.0
    unit_price: float | None = None
    amount: float | None = None
    encounter_id: int | None = None
    # who pays, decided at the counter for this sale (Scancare's walk-in): {"insurance": <policy dict, or None = the
    # client pays>}. Not given -> the visit's payer, else the patient's policy.
    payer: dict[str, Any] | None = None


def _payer_price(hmo_id: Any, service_id: Any) -> float | None:
    """This payer's negotiated price for this service, if one exists.

    Hope priced per payer; migration 188 flattened that to one charge, so every
    HMO quoted identically. Migration 198 rebuilt the grid from
    pharmacy_tariff_amounts — 28,750 overrides across 109 payers.

    A missing row is normal and means "no negotiated rate, use the list price":
    the grid covers pharmacy only, because Hope's general tariff_amounts table
    was never staged. Returning None lets the caller fall back rather than
    quoting zero.
    """
    if not hmo_id or not service_id:
        return None
    try:
        row = _first(
            db.table(TABLE_PAYER_SERVICE_PRICES)
            .select("price")
            .eq("hmo_id", hmo_id)
            .eq("service_id", service_id)
            .limit(1)
            .execute()
        )
        return _num(row.get("price"), None) if row else None
    except Exception as exc:  # pragma: no cover - degrade to list price
        logger.warning("payer price lookup failed (hmo=%s service=%s): %s", hmo_id, service_id, exc)
        return None


def calculate_coverage(payload: CoverageInput) -> dict[str, Any]:
    service = _service_lookup(service_id=payload.service_id, service_code=payload.service_code)
    # Insurance is resolved BEFORE the price, because which payer this is
    # determines what the service costs. The visit's payer (private / HMO / staff) decides, not just the policy.
    insurance = payload.payer["insurance"] if payload.payer is not None else insurance_for_visit(payload.patient_id, payload.encounter_id)

    negotiated = _payer_price((insurance or {}).get("hmo_id"), (service or {}).get("id"))
    price_basis = "explicit" if payload.unit_price is not None else (
        "payer_rate" if negotiated is not None else "list_price"
    )
    unit_price = (
        _num(payload.unit_price, None) if payload.unit_price is not None
        else negotiated if negotiated is not None
        else _num((service or {}).get("base_price"), 0.0)
    )
    quantity = max(_num(payload.quantity, 1.0), 0.0001)
    gross_amount = _num(payload.amount, quantity * _num(unit_price, 0.0))

    service_snapshot = {
        "id": (service or {}).get("id") or payload.service_id,
        "service_code": (service or {}).get("service_code") or payload.service_code,
        "name": (service or {}).get("name") or payload.service_name or payload.service_code or "Uncatalogued service",
        "category": (service or {}).get("category") or payload.category or "misc",
        "base_price": _num((service or {}).get("base_price"), 0.0),
        # Which price this quote used, so the UI can show whether a negotiated
        # rate applied or the list price was assumed.
        "price_basis": price_basis,
        "unit_price": _num(unit_price, 0.0),
    }

    warnings: list[str] = []
    if not insurance:
        return {
            "patient_id": payload.patient_id,
            "encounter_id": payload.encounter_id,
            "service": service_snapshot,
            "insurance": {"active": False},
            "gross_amount": round(gross_amount, 2),
            "covered_amount": 0.0,
            "patient_amount": round(gross_amount, 2),
            "coverage_type": "none",
            "coverage_value": 0.0,
            "requires_approval": False,
            "approval_required_reason": None,
            "limit_type": "none",
            "limit_value": None,
            "limit_exceeded": False,
            "coverage_rule_id": None,
            "warnings": ["no_active_insurance"],
        }

    rule = _coverage_rule(insurance.get("hmo_id"), insurance.get("plan_id"), service_snapshot.get("id"))
    if not rule:
        # No rule for this HMO / service: the HMO pays in full (Royan's practice, confirmed by the user Oct 2026;
        # Hope since 2024: HMO patients paid 0.0% of ₦345m HMO charges at the till). The HMO team confirms the
        # patient's eligibility and package on the HMO's own platform. A rule (co-pay, percentage, excluded service)
        # overrides this.
        warnings.append("no_matching_coverage_rule")
        warnings.append("hmo_default_full_cover")
        return {
            "patient_id": payload.patient_id,
            "encounter_id": payload.encounter_id,
            "service": service_snapshot,
            "insurance": {
                "active": True,
                "hmo_id": insurance.get("hmo_id"),
                "hmo_name": insurance.get("hmo_name"),
                "plan_id": insurance.get("plan_id"),
                "plan_name": insurance.get("plan_name"),
                "membership_id": insurance.get("membership_id"),
                "legacy_only": bool(insurance.get("legacy_only")),
                "payer_kind": insurance.get("payer_kind") or "hmo",
            },
            "gross_amount": round(gross_amount, 2),
            "covered_amount": round(gross_amount, 2),
            "patient_amount": 0.0,
            "coverage_type": "default_full",
            "coverage_value": 100.0,
            "requires_approval": False,
            "approval_required_reason": None,
            "limit_type": "none",
            "limit_value": None,
            "limit_exceeded": False,
            "coverage_rule_id": None,
            "warnings": warnings,
        }

    coverage_type = str(rule.get("coverage_type") or "none")
    coverage_value = _num(rule.get("coverage_value"), 0.0)
    if coverage_type == "percent":
        covered = gross_amount * min(max(coverage_value, 0.0), 100.0) / 100.0
    elif coverage_type == "fixed":
        covered = min(coverage_value, gross_amount)
    elif coverage_type == "capitation":
        covered = gross_amount
    else:
        covered = 0.0

    limit_type = str(rule.get("limit_type") or "none")
    limit_value = rule.get("limit_value")
    limit_exceeded = False
    if limit_type != "none" and limit_value is not None and covered > _num(limit_value):
        covered = _num(limit_value)
        limit_exceeded = True
        warnings.append("coverage_limit_applied")

    covered = round(max(0.0, min(covered, gross_amount)), 2)
    patient_amount = round(max(gross_amount - covered, 0.0), 2)
    requires_approval = bool(rule.get("requires_approval"))

    return {
        "patient_id": payload.patient_id,
        "encounter_id": payload.encounter_id,
        "service": service_snapshot,
        "insurance": {
            "active": True,
            "hmo_id": insurance.get("hmo_id"),
            "hmo_name": insurance.get("hmo_name"),
            "plan_id": insurance.get("plan_id"),
            "plan_name": insurance.get("plan_name"),
            "membership_id": insurance.get("membership_id"),
            "legacy_only": bool(insurance.get("legacy_only")),
            "payer_kind": insurance.get("payer_kind") or "hmo",
        },
        "gross_amount": round(gross_amount, 2),
        "covered_amount": covered,
        "patient_amount": patient_amount,
        "coverage_type": coverage_type,
        "coverage_value": coverage_value,
        "requires_approval": requires_approval,
        "approval_required_reason": "pre_authorization_required" if requires_approval else None,
        "limit_type": limit_type,
        "limit_value": _num(limit_value) if limit_value is not None else None,
        "limit_exceeded": limit_exceeded,
        "coverage_rule_id": rule.get("id"),
        "warnings": warnings,
    }


_CATEGORY_BILL_FIELDS: dict[str, list[str]] = {
    "consultation_fee": ["consultation"],
    "lab_charges": ["lab"],
    "pharmacy_charges": ["pharmacy"],
    "ward_charges": ["ward"],
    "procedure_charges": ["procedure", "imaging"],
    "miscellaneous": ["misc"],
}


def _rule_for_category(hmo_id: int | None, plan_id: int | None, categories: list[str]) -> dict[str, Any] | None:
    """Best coverage rule matching ANY active service in the given category
    bucket — a category-level approximation of _coverage_rule (which needs a
    specific service_id), used when a bill is entered as flat category
    totals rather than individual service line items."""
    if not hmo_id:
        return None
    services = _rows(
        db.table(TABLE_SERVICE_CATALOG).select("id").eq("is_active", True).in_("category", categories).execute()
    )
    service_ids = [s["id"] for s in services]
    if not service_ids:
        return None

    if plan_id:
        exact = _first(
            db.table(TABLE_COVERAGE_RULES).select("*")
            .eq("hmo_id", hmo_id).eq("plan_id", plan_id)
            .in_("service_id", service_ids).eq("is_active", True).limit(1).execute()
        )
        if exact:
            return exact

    try:
        return _first(
            db.table(TABLE_COVERAGE_RULES).select("*")
            .eq("hmo_id", hmo_id).is_("plan_id", "null")
            .in_("service_id", service_ids).eq("is_active", True).limit(1).execute()
        )
    except Exception:
        return _first(
            db.table(TABLE_COVERAGE_RULES).select("*")
            .eq("hmo_id", hmo_id)
            .in_("service_id", service_ids).eq("is_active", True).limit(1).execute()
        )


def estimate_bill_coverage(patient_id: int, category_amounts: dict[str, float]) -> dict[str, Any]:
    """Category-level coverage estimate for the flat-total bill-generation
    form (GenerateBillPanel) — the per-service calculate_coverage() above
    needs a specific service_id, which this simpler form never collects.
    Conservative by construction: any category with no matching rule
    contributes 0 covered, never a guessed number."""
    insurance = get_active_patient_insurance(patient_id)
    if not insurance:
        return {
            "insured": False,
            "hmo_name": None,
            "hmo_covered": 0.0,
            "breakdown": {k: 0.0 for k in category_amounts},
            "warnings": ["no_active_insurance"],
        }

    breakdown: dict[str, float] = {}
    warnings: list[str] = []
    total_covered = 0.0
    for field, raw_amount in category_amounts.items():
        amount = _num(raw_amount, 0.0)
        if amount <= 0:
            breakdown[field] = 0.0
            continue
        categories = _CATEGORY_BILL_FIELDS.get(field, ["misc"])
        rule = _rule_for_category(insurance.get("hmo_id"), insurance.get("plan_id"), categories)
        if not rule:
            breakdown[field] = 0.0
            warnings.append(f"no_rule_for_{field}")
            continue

        coverage_type = str(rule.get("coverage_type") or "none")
        coverage_value = _num(rule.get("coverage_value"), 0.0)
        if coverage_type == "percent":
            covered = amount * min(max(coverage_value, 0.0), 100.0) / 100.0
        elif coverage_type == "fixed":
            covered = min(coverage_value, amount)
        elif coverage_type == "capitation":
            covered = amount
        else:
            covered = 0.0

        limit_type = str(rule.get("limit_type") or "none")
        limit_value = rule.get("limit_value")
        if limit_type != "none" and limit_value is not None and covered > _num(limit_value):
            covered = _num(limit_value)
            warnings.append(f"coverage_limit_applied_{field}")

        covered = round(max(0.0, min(covered, amount)), 2)
        breakdown[field] = covered
        total_covered += covered

    return {
        "insured": True,
        "hmo_name": insurance.get("hmo_name"),
        "hmo_covered": round(total_covered, 2),
        "breakdown": breakdown,
        "warnings": warnings,
    }


def billing_breakdown_from_quotes(quotes: list[dict[str, Any]]) -> dict[str, float]:
    totals = {
        "consultation_fee": 0.0,
        "lab_charges": 0.0,
        "pharmacy_charges": 0.0,
        "ward_charges": 0.0,
        "procedure_charges": 0.0,
        "miscellaneous": 0.0,
        "hmo_covered": 0.0,
    }
    for quote in quotes:
        gross = _num(quote.get("gross_amount"))
        category = ((quote.get("service") or {}).get("category") or "misc").lower()
        if category == "consultation":
            totals["consultation_fee"] += gross
        elif category == "lab":
            totals["lab_charges"] += gross
        elif category == "pharmacy":
            totals["pharmacy_charges"] += gross
        elif category == "ward":
            totals["ward_charges"] += gross
        elif category in {"procedure", "imaging"}:
            totals["procedure_charges"] += gross
        else:
            totals["miscellaneous"] += gross
        totals["hmo_covered"] += _num(quote.get("covered_amount"))

    return {key: round(value, 2) for key, value in totals.items()}
