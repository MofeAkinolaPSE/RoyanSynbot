"""Stage billing: the patient pays before each service (Royan finance meeting, 10 Oct 2026).

    1. Front desk opens the encounter      -> bill: registration (new patients) + consultation fee
    2. Doctor finishes / sends to cashier  -> bill: everything ordered and not yet billed (lab, drugs, procedures);
                                              scans on a separate Scancare bill (Scancare keeps its own books)
    3. Cashier records payment (full or part) and the departments serve the patient.
    Admitted patients keep their running bill; HMO patients are billed the same way and claimed.

Pay first (royan_billing_settings.pay_first = 'private_outpatient'): every lab step (specimen, send-out, result), scans
and their reports, dispensing, theatre and vaccines check `clearance()` for a private outpatient - the order must be on a
bill that is paid, or part-paid and released by the cashier, or released by a supervisor with a reason. HMO, staff-scheme,
admitted and emergency patients are not held.

Every bill is created through billing_hospital.create_coverage_bill, so HMO cover, the Roy Books invoice and the
patient's own ledger follow automatically.
"""
from __future__ import annotations

import datetime as dt
import logging
from decimal import Decimal
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger("stage_billing")

ORDER_SOURCES = ("lab_order", "radiology_order", "prescription")
SCANCARE_SOURCES = ("radiology_order",)


def main_company() -> str:
    """The company a line belongs to when nothing says otherwise (Settings › Hospital identity; Royan here)."""
    from src.services import companies
    return companies.main()["code"]


def imaging_company() -> str:
    """The company whose bill carries the scans the doctor orders (Scancare here); the main company when none runs imaging."""
    from src.services import companies
    return companies.running("imaging")


def company_services(conn) -> Dict[int, str]:
    """The services another company bills on its own bill (royan_service_catalog.company, migration 367): urology's
    consultations and procedures here, at the prices on the list (client, 22 Dec 2026). Service id -> company code."""
    from src.services import companies
    known, main = set(companies.codes()), main_company()
    return {int(r["id"]): r["company"] for r in q(conn, "SELECT id, company FROM royan_service_catalog WHERE company IS NOT NULL")
            if r["company"] in known and r["company"] != main}


def company_clinic_of_doctor(conn, doctor_id: Any) -> Optional[str]:
    """The clinic of a doctor whose consultations another company bills: a urologist's is Urology (client, 29 Dec 2026).
    A patient registered to the urologist with the clinic left on "auto" was billed by urology but not put in the Urology
    clinic, so the Urology cashier and dashboard never showed them. None for every other doctor (the desk decides)."""
    if not doctor_id:
        return None
    main = main_company()
    doc = q1(conn, "SELECT specialty FROM royan_staff WHERE id::text = %s", (str(doctor_id),))
    fee = q1(conn, "SELECT tariff_id FROM royan_doctor_consultation_fees WHERE doctor_id::text = %s", (str(doctor_id),))
    for t in q(conn, """SELECT t.id, t.specialty FROM royan_consultation_tariffs t JOIN royan_service_catalog c ON c.id = t.initial_service_id
                        WHERE t.is_active AND c.company IS NOT NULL AND c.company <> %s""", (main,)):
        if fee and fee.get("tariff_id") and str(fee["tariff_id"]) == str(t["id"]):
            return t["specialty"]
        stem = (t["specialty"] or "").lower()[:6]
        if stem and stem in ((doc or {}).get("specialty") or "").lower():
            return t["specialty"]
    return None


def clinic_company(conn, clinic: Optional[str]) -> Optional[str]:
    """The company that runs a clinic (its consultation is on that company's price list): Urology for the Urology
    clinic. None for the hospital's own clinics."""
    if not clinic:
        return None
    t = q1(conn, "SELECT initial_service_id FROM royan_consultation_tariffs WHERE is_active AND lower(specialty) = lower(%s)", (clinic,))
    return company_services(conn).get(int(t["initial_service_id"])) if t and t.get("initial_service_id") else None


def registration_company(conn, clinic: Optional[str]) -> Optional[str]:
    """The company whose bill carries a new patient's registration fee at this clinic, when it is not the hospital's."""
    from src.services.hospital_settings import get as setting
    co = clinic_company(conn, clinic)
    if not co or co == main_company() or setting("clinic_company_registration") != "clinic_company":
        return None
    return co


def registration_with_clinic(conn, encounter: Dict[str, Any], groups: Dict[str, List[Dict[str, Any]]]) -> Dict[str, List[Dict[str, Any]]]:
    """A new patient registered for a clinic another company runs pays the registration fee on that company's bill, with
    the consultation (client, 29 Dec 2026: new urology patients' registration was on the hospital's bill, so the Urology
    cashier never saw it and added it by hand). Settings > Hospital rules can keep it on the hospital's bill."""
    co = registration_company(conn, encounter.get("clinic_specialty"))
    main = main_company()
    if not co:
        return groups
    reg = [i for i in groups.get(main, []) if i.get("source") == "registration"]
    if reg:
        groups[main] = [i for i in groups[main] if i.get("source") != "registration"]
        groups[co] = reg + groups.get(co, [])
    return groups


def company_of(owners: Dict[int, str], item: Dict[str, Any]) -> str:
    sid = str(item.get("service_id") or "")
    return owners.get(int(sid), main_company()) if sid.isdigit() else main_company()


def split_companies(conn, items: List[Dict[str, Any]]) -> Dict[str, List[Dict[str, Any]]]:
    """The lines on each company's bill: a line for a service another company bills (urology here, URB-) goes on that
    company's own bill; the rest (registration, lab tests, drugs, the ward) stays on the main company's. The main company
    comes first, then every company that bills services of its own (each one there, even with nothing on it)."""
    owners = company_services(conn)
    out: Dict[str, List[Dict[str, Any]]] = {main_company(): []}
    for c in sorted(set(owners.values())):
        out.setdefault(c, [])
    for i in items:
        out[company_of(owners, i)].append(i)
    return out


def _wf(gate: str, process: str = "outpatient_visit") -> bool:
    """A step of the hospital's workflow (the Workflow page): where payment is taken, the pharmacy check."""
    from src.services import workflows
    return workflows.gate(gate, process)


_ORDER_TABLES = {"lab_order": "royan_lab_orders", "radiology_order": "royan_radiology_orders", "prescription": "royan_prescriptions"}


def _order_process(conn, source: str, source_id: Any) -> str:
    """Which workflow an order belongs to: a lab or scan visit with no doctor follows the walk-in workflow."""
    table = _ORDER_TABLES.get(source)
    if not table:
        return "outpatient_visit"
    r = q1(conn, f"""SELECT e.visit_purpose FROM {table} o JOIN royan_encounters e ON e.id = o.encounter_id
                     WHERE o.id = %s""", (source_id,))
    return "walk_in_test" if r and r.get("visit_purpose") in ("lab", "scan") else "outpatient_visit"


def _on_ward(encounter_type: Any, bed_id: Any = None) -> bool:
    """In a bed, or opened as Inpatient or Emergency: on the running bill. An antenatal (Maternity) or Surgical visit with no
    bed pays or is claimed as an outpatient's (client, 2 Jan 2027)."""
    from src.services.care_setting import on_ward
    return on_ward(encounter_type, bed_id)


def _setting(conn, key: str) -> Optional[str]:
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key=%s", (key,))
    return r["value"] if r else None


def _service(conn, service_id: Any) -> Optional[Dict[str, Any]]:
    if not service_id:
        return None
    return q1(conn, "SELECT id, name, base_price, category, service_code FROM royan_service_catalog WHERE id=%s", (service_id,))


def is_new_patient(conn, patient_id: int, encounter_id: int) -> bool:
    """New = never registered before: no earlier encounter (Hope's or ours) and no registration already billed.
    Buying medicines at the pharmacy does not make anybody a registered patient."""
    if q1(conn, "SELECT 1 FROM royan_bill_items WHERE source='registration' AND source_id=%s", (str(patient_id),)):
        return False
    if q1(conn, "SELECT 1 FROM royan_patient_cards WHERE patient_id=%s LIMIT 1", (patient_id,)):      # registered before, or the card renewed
        return False
    return not q1(conn, "SELECT 1 FROM royan_encounters WHERE patient_id=%s AND id<>%s AND COALESCE(visit_purpose,'')<>'pharmacy' LIMIT 1", (patient_id, encounter_id))


def consultation_quote(conn, encounter: Dict[str, Any], specialty: Optional[str] = None, kind: Optional[str] = None) -> Dict[str, Any]:
    """Which consultation item and fee applies: the doctor's own fee if set, else the specialty's tariff (from the
    doctor, the chosen specialty, or the clinic / department). First visit unless the patient saw the same specialty
    within its follow-up window."""
    doc_fee = q1(conn, "SELECT * FROM royan_doctor_consultation_fees WHERE doctor_id=%s",
                 (str(encounter["doctor_id"]),)) if encounter.get("doctor_id") else None
    if kind == "other":
        return {"tariff_id": None, "specialty": specialty, "kind": "other", "service_id": None, "service_code": None,
                "description": "Other visit (no charge)", "unit_price": 0.0, "doctor_fee": False}
    tariff = None
    if specialty:
        tariff = q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE is_active AND (specialty=%s OR id::text=%s)", (specialty, specialty))
    if not tariff and doc_fee and doc_fee.get("tariff_id"):
        tariff = q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE id=%s", (doc_fee["tariff_id"],))
    if not tariff and encounter.get("doctor_id"):
        tariff = q1(conn, """SELECT t.* FROM royan_staff s JOIN royan_consultation_tariffs t ON t.is_active
                             AND lower(t.specialty)=lower(s.specialty) WHERE s.id=%s""", (str(encounter["doctor_id"]),))
    if not tariff:
        dept = q1(conn, "SELECT code FROM royan_departments WHERE upper(name)=upper(%s) OR upper(code)=upper(%s)",
                  (encounter.get("department") or "", encounter.get("department") or ""))
        tariff = q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE is_active AND department_code=%s",
                    ((dept or {}).get("code") or "OPD",))
    if not tariff:
        tariff = q1(conn, "SELECT * FROM royan_consultation_tariffs WHERE specialty='General Practice'")
    if not kind:
        recent = q1(conn, """SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                             WHERE i.patient_id=%s AND i.source='consultation' AND i.service_id = ANY(%s)
                               AND b.status <> 'void' AND i.source_id NOT LIKE '%%:void:%%'
                               AND b.billed_at > now() - (%s || ' days')::interval AND i.source_id <> %s LIMIT 1""",
                    (encounter["patient_id"], [x for x in (tariff.get("initial_service_id"), tariff.get("follow_up_service_id")) if x],
                     str(tariff.get("follow_up_days") or 30), str(encounter["id"])))
        kind = "follow_up" if recent else "initial"
    if kind == "review":
        doc_fee = None                                  # the doctor's own fee is for a consultation, not for reading a result
        if not tariff.get("review_service_id"):         # no price of its own: the general result review
            general = q1(conn, "SELECT review_service_id FROM royan_consultation_tariffs WHERE specialty='General Practice'")
            tariff = {**tariff, "review_service_id": (general or {}).get("review_service_id")}
    svc = _service(conn, tariff.get({"initial": "initial_service_id", "follow_up": "follow_up_service_id",
                                     "review": "review_service_id"}.get(kind, "initial_service_id"))) or _service(conn, tariff.get("initial_service_id"))
    price = Decimal(str((svc or {}).get("base_price") or 0))
    if doc_fee:
        own = doc_fee.get("follow_up_fee") if kind == "follow_up" else doc_fee.get("initial_fee")
        if own is not None:
            price = Decimal(str(own))
    label = {"initial": "consultation", "follow_up": "follow-up consultation", "review": "result review"}.get(kind, "consultation")
    return {"tariff_id": tariff.get("id"), "specialty": tariff.get("specialty"), "kind": kind,
            "service_id": (svc or {}).get("id"), "service_code": (svc or {}).get("service_code"),
            "description": (svc or {}).get("name") or f"{tariff.get('specialty')} {label}", "unit_price": float(price),
            "doctor_fee": doc_fee is not None}


# ── What the patient came for (items 2.2 / 2.3) ──────────────────────────────────────────────────────────────────
# royan_visit_purposes holds the fee rule for each kind of visit. Every encounter has one (default: consultation).

def visit_purposes(conn) -> List[Dict[str, Any]]:
    """The visit types the front desk offers, each with its fee rule and the catalogue services it can pick from."""
    return visit_purpose_rows(conn, active_only=True)


def visit_purpose_rows(conn, active_only: bool = True) -> List[Dict[str, Any]]:
    rows = q(conn, f"SELECT * FROM royan_visit_purposes {'WHERE is_active' if active_only else ''} ORDER BY sort, label")
    for p in rows:
        p["services"] = purpose_services(conn, p)
        for k in ("initial_service_id", "follow_up_service_id"):
            p[k.replace("_id", "")] = _service(conn, p.get(k))
    return rows


def purpose(conn, code: Optional[str]) -> Dict[str, Any]:
    row = q1(conn, "SELECT * FROM royan_visit_purposes WHERE code=%s AND is_active", (code or "consultation",))
    if not row:
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail=f"Unknown visit type '{code}'")
    return row


def offered_services(conn, p, specialty=None):
    """What the desk may put on a visit of this kind, by id. A specialist clinic with its own price list
    (urology, 23 Dec 2026) also offers its own services."""
    allowed = {int(s["id"]): s for s in purpose_services(conn, p)}
    if specialty:
        allowed.update({int(s["id"]): s for s in q(conn, """SELECT id, service_code, name, base_price, category
            FROM royan_service_catalog WHERE COALESCE(is_active, true) AND company = upper(%s)""", (specialty,))})
    return allowed


def purpose_services(conn, p: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The services the desk can pick for this visit type (vaccines, dressings, procedures). Scans are never picked
    here: they go on Scancare's own bill when ordered."""
    if p.get("desk_service_ids"):   # a short list finance keeps (procedures: circumcision, wound dressing)
        return q(conn, """SELECT id, service_code, name, base_price, category FROM royan_service_catalog
                          WHERE COALESCE(is_active, true) AND category <> 'imaging' AND id = ANY(%s) ORDER BY name""",
                 (list(p["desk_service_ids"]),))
    if not p.get("service_category") and not p.get("service_name_like"):
        return []
    return q(conn, """SELECT id, service_code, name, base_price, category FROM royan_service_catalog
                      WHERE COALESCE(is_active, true) AND category <> 'imaging'
                        AND ((%s::text IS NOT NULL AND category = %s) OR name ILIKE ANY(COALESCE(%s::text[], '{}')))
                      ORDER BY name""", (p.get("service_category"), p.get("service_category"), p.get("service_name_like")))


def _package_item(conn, encounter: Dict[str, Any], p: Dict[str, Any], kind: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """A booking fee paid once in a window (ANC: once per pregnancy), then the follow-up item. The front desk says which it is
    (client, 19 Dec 2026); left alone, a mother who paid the booking or is on the antenatal register already is a follow-up."""
    if not p.get("initial_service_id") or kind == "other":
        return None
    booked = kind in ("follow_up", "review") if kind in ("initial", "follow_up", "review") else q1(conn, """SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                         WHERE i.patient_id=%s AND i.service_id=%s AND b.status <> 'void' AND i.source_id <> %s
                           AND b.billed_at > now() - (%s || ' days')::interval LIMIT 1""",
                (encounter["patient_id"], p["initial_service_id"], str(encounter["id"]), str(p.get("follow_up_days") or 280))) or (p["code"] == "antenatal" and q1(conn, """
                         SELECT 1 FROM royan_anc_records WHERE patient_id = %s AND status = 'active' AND ended_on IS NULL
                            AND encounter_id IS DISTINCT FROM %s AND COALESCE(booked_on, created_at::date) > current_date - %s LIMIT 1""",
                (encounter["patient_id"], encounter["id"], int(p.get("follow_up_days") or 280))))
    svc = _service(conn, p.get("follow_up_service_id") if booked else p["initial_service_id"]) or _service(conn, p["initial_service_id"])
    if not svc:
        return None
    return {"service_id": svc["id"], "service_code": svc["service_code"], "description": svc["name"],
            "category": svc.get("category") or "consultation", "quantity": 1, "unit_price": float(svc["base_price"] or 0),
            "source": "visit_package", "source_id": str(encounter["id"])}


def front_desk_items(conn, encounter: Dict[str, Any], specialty: Optional[str] = None, kind: Optional[str] = None,
                     include_registration: Optional[bool] = None, service_ids: Optional[List[int]] = None,
                     extras: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    """The front desk bill for this visit type: registration (new patients, where the visit type charges it), the
    consultation (doctor and specialist visits), the ANC booking / follow-up, and each service the desk picked."""
    p = purpose(conn, encounter.get("visit_purpose"))
    items: List[Dict[str, Any]] = []
    if include_registration is None:
        include_registration = bool(p["charge_registration"]) and is_new_patient(conn, encounter["patient_id"], encounter["id"])
    if include_registration:
        reg = _service(conn, _setting(conn, "registration_service_id"))
        if reg:
            items.append({"service_id": reg["id"], "service_code": reg["service_code"], "description": reg["name"],
                          "category": "misc", "quantity": 1, "unit_price": float(reg["base_price"]),
                          "source": "registration", "source_id": str(encounter["patient_id"])})
    # "Other visit" (client, 16 Dec 2026): nothing is charged for coming in; what the doctor orders is billed as usual.
    if p["charge_consultation"] and kind != "other" and not q1(conn, "SELECT 1 FROM royan_bill_items WHERE source='consultation' AND source_id=%s",
                                           (str(encounter["id"]),)):
        c = consultation_quote(conn, encounter, specialty, kind)
        items.append({"service_id": c["service_id"], "service_code": c["service_code"], "description": c["description"],
                      "category": "consultation", "quantity": 1, "unit_price": c["unit_price"],
                      "source": "consultation", "source_id": str(encounter["id"])})
    if not q1(conn, "SELECT 1 FROM royan_bill_items WHERE source='visit_package' AND source_id=%s", (str(encounter["id"]),)):
        pkg = _package_item(conn, encounter, p, kind)
        if pkg:
            items.append(pkg)
    if service_ids:
        allowed = offered_services(conn, p, specialty)
        for sid in dict.fromkeys(int(x) for x in service_ids):
            svc = allowed.get(sid)
            if not svc:
                from fastapi import HTTPException
                raise HTTPException(status_code=422, detail=f"Service {sid} is not offered for a {p['label'].lower()} visit")
            key = f"{encounter['id']}:{sid}"
            if q1(conn, "SELECT 1 FROM royan_bill_items WHERE source='front_desk_service' AND source_id=%s", (key,)):
                continue
            items.append({"service_id": sid, "service_code": svc["service_code"], "description": svc["name"],
                          "category": svc.get("category") or "misc", "quantity": 1, "unit_price": float(svc["base_price"] or 0),
                          "source": "front_desk_service", "source_id": key})
    if p["code"] == "immunisation" and not service_ids:
        # The vaccines due today are on the bill straight away, so the patient pays without seeing the nurse first; if they
        # came for another, they say so at the cashier, who changes the bill (client, 17 Dec 2026).
        from src.services.vaccines import due_items
        items += due_items(conn, encounter)
    # Item 2.4: a visiting consultant's fee or an outside procedure, typed in at the desk with its price.
    for n, x in enumerate(extras or [], 1):
        key = f"{encounter['id']}:x{n}"
        if q1(conn, "SELECT 1 FROM royan_bill_items WHERE source='front_desk_extra' AND source_id=%s", (key,)):
            continue
        label = {"visiting_consultant": "Visiting consultant", "outside_procedure": "Outside procedure"}.get(x.get("kind") or "", "")
        items.append({"service_id": None, "service_code": None,
                      "description": f"{label}: {x['description']}" if label else x["description"],
                      "category": "consultation" if x.get("kind") == "visiting_consultant" else "procedure", "quantity": 1,
                      "unit_price": float(x["amount"]), "source": "front_desk_extra", "source_id": key})
    return _at_visit_prices(conn, encounter, items)


DRUG_LINES = {"prescription", "rx_issue", "requisition_line"}
# A drug from our list that the pharmacy has none of (on the shelf, in date) and has not given: it is not billed, so the
# patient never pays for a drug they cannot get (client, 26 Dec 2026: Ascorex syrup, out of stock for months, was paid for).
# It reaches the bill once the pharmacy has it, or once it is given. x is the prescription.
NO_STOCK = """(x.formulary_id IS NOT NULL AND NOT COALESCE(x.is_open, FALSE)
    AND NOT EXISTS (SELECT 1 FROM royan_inventory_batches nb WHERE nb.formulary_id = x.formulary_id AND nb.quantity_on_hand > 0
                    AND COALESCE(nb.status, 'AVAILABLE') = 'AVAILABLE' AND (nb.expiry_date IS NULL OR nb.expiry_date >= CURRENT_DATE))
    AND NOT EXISTS (SELECT 1 FROM royan_dispensing nd WHERE nd.prescription_id = x.id AND nd.quantity_dispensed > 0))"""


def _at_visit_prices(conn, encounter: Dict[str, Any], items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The lines at the price agreed with whoever pays for this visit (HMO, staff scheme, company). `payer_hmo` is given
    before the visit exists (the desk's quote)."""
    from src.services.coverage import at_payer_prices, insurance_for_visit, price_payer_id
    if not items or not encounter.get("patient_id"):
        return items
    hmo_id = encounter["payer_hmo"] if "payer_hmo" in encounter else \
        (insurance_for_visit(int(encounter["patient_id"]), encounter.get("id")) or {}).get("hmo_id")
    if not hmo_id:                      # the patient pays: at their HMO's prices when they have one, or those agreed for monthly billing
        from src.services.monthly_billing import price_list
        agreed = price_list(conn, encounter["patient_id"])
        own = agreed or price_payer_id(encounter.get("id"), encounter["patient_id"])
        if own:
            # a medicine the patient pays for is at our own price, never the HMO's (a ₦2,000 syrup went at Liberty Blue's ₦500:
            # pharmacy, 18 Dec 2026); only a monthly billing account has agreed prices for medicines too
            # the physician's fee is the same for everybody who pays it themselves (client, 18 Dec 2026)
            theirs = items if agreed else [i for i in items if i.get("source") not in DRUG_LINES and i.get("category") != "pharmacy"
                                           and not str(i.get("description") or "").upper().startswith("PHYSICIAN ")]
            before = [bool(i.get("not_covered")) for i in theirs]
            at_payer_prices(conn, own, theirs)
            for i, was in zip(theirs, before):
                i["not_covered"] = was
        return items
    return at_payer_prices(conn, hmo_id, items)


def _drug_price(conn, formulary_id: Any, drug_name: str) -> float:
    r = None
    if not formulary_id and drug_name:
        # Same name match the pharmacy uses, so the bill charges the price the pharmacist sees (was N0 for
        # prescriptions typed without a formulary link: client walkthrough, 8 Dec 2026).
        try:
            from src.services import pharmacy_inventory_service as inv
            formulary_id = inv.resolve_formulary_id(drug_name, None)
        except Exception:
            formulary_id = None
    if formulary_id:
        # The batch the pharmacy will give first (FEFO, as dispensing does) may carry its own price - a promo /
        # near-expiry batch sold cheaper (pharmacy meeting, Dec 2026) - so the bill charges what is handed over.
        r = q1(conn, """SELECT selling_price p FROM royan_inventory_batches
                        WHERE formulary_id=%s AND quantity_on_hand > 0 AND COALESCE(status, 'AVAILABLE') = 'AVAILABLE'
                          AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
                        ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC LIMIT 1""", (formulary_id,))
        if not r or not r["p"]:
            r = q1(conn, """SELECT COALESCE(NULLIF(mrp,0), NULLIF(sale_price,0)) p FROM royan_pharmacy_item_rates
                            WHERE formulary_id=%s AND is_active AND COALESCE(NULLIF(mrp,0), NULLIF(sale_price,0)) IS NOT NULL
                            ORDER BY created_at DESC, id DESC LIMIT 1""", (formulary_id,))
        # No fallback to the formulary's unit_cost: that is what the drug COST, not its price (the dispense panel was
        # showing it as the price). No price -> 0, and the bill lists the drug as having no price to set.
    if (not r or not r.get("p")) and drug_name:
        r = q1(conn, """SELECT base_price p FROM royan_service_catalog WHERE category IN ('pharmacy','immunisation') AND upper(name)=upper(%s)
                        AND base_price > 0 LIMIT 1""", (drug_name,))
    return float((r or {}).get("p") or 0)


def not_charged(conn, encounter_id: Any) -> bool:
    """The stay was cancelled (billing_hospital.cancel_stay): nothing on it is ever billed again, by anybody or anything."""
    r = q1(conn, "SELECT charges_voided_at FROM royan_encounters WHERE id=%s", (encounter_id,))
    return bool(r and r["charges_voided_at"])


def unbilled_order_items(conn, encounter_id: int, every: bool = False) -> Dict[str, List[Dict[str, Any]]]:
    """Everything the doctor ordered on this encounter that is not on a bill yet, priced from the tariff -
    split by company: Royan (lab, drugs) and Scancare (scans). What the cashier left off for good is not in it (`every`:
    in it, marked `left_off`)."""
    from src.services.bill_left_off import without
    if not_charged(conn, encounter_id):
        return {k: [] for k in (main_company(), imaging_company(), *split_companies(conn, []))}
    billed = {(r["source"], r["source_id"]) for r in q(conn, """SELECT source, source_id FROM royan_bill_items
                     WHERE encounter_id=%s AND source IS NOT NULL""", (encounter_id,))}
    royan: List[Dict[str, Any]] = []
    scancare: List[Dict[str, Any]] = []
    for o in q(conn, """SELECT o.id, o.test_name, o.test_code, o.patient_pays, c.id AS catalog_id, c.base_price, c.name AS cat_name
                        FROM royan_lab_orders o
                        LEFT JOIN LATERAL (SELECT lc.id, base_price, name FROM royan_lab_catalog lc
                                           WHERE lc.is_active AND (lc.id=o.catalog_id OR lc.code=o.test_code
                                                 OR upper(lc.name)=upper(o.test_name) OR upper(lc.abbreviation)=upper(o.test_name))
                                           ORDER BY (lc.id=o.catalog_id) DESC LIMIT 1) c ON TRUE
                        WHERE o.encounter_id=%s AND o.external_source IS NULL AND COALESCE(o.status,'') NOT IN ('cancelled','rejected')""",
                     (encounter_id,)):
        if ("lab_order", str(o["id"])) in billed:
            continue
        royan.append({"description": o["test_name"] or o["cat_name"] or "Lab test", "category": "lab", "quantity": 1,
                      "unit_price": float(o["base_price"] or 0), "patient_pays": o["patient_pays"], "source": "lab_order", "source_id": str(o["id"]), "lab_catalog_id": o["catalog_id"],
                      "priced": o["base_price"] is not None})
    for o in q(conn, """SELECT o.id, o.test_name, o.modality, o.patient_pays, c.base_price
                        FROM royan_radiology_orders o
                        LEFT JOIN LATERAL (SELECT base_price FROM royan_radiology_catalog rc
                                           WHERE rc.id::text=o.radiology_catalog_id::text OR upper(rc.name)=upper(o.test_name)
                                           ORDER BY (rc.id::text=o.radiology_catalog_id::text) DESC LIMIT 1) c ON TRUE
                        WHERE o.encounter_id=%s AND o.external_source IS NULL AND COALESCE(o.status,'') NOT IN ('cancelled')""",
                     (encounter_id,)):
        if ("radiology_order", str(o["id"])) in billed:
            continue
        scancare.append({"description": o["test_name"] or o["modality"] or "Imaging", "category": "imaging", "quantity": 1,
                         "unit_price": float(o["base_price"] or 0), "patient_pays": o["patient_pays"], "source": "radiology_order", "source_id": str(o["id"]),
                         "priced": o["base_price"] is not None})
    # Procedures the doctor planned (booked as theatre cases): priced from the catalogue procedure picked, else by name.
    for o in q(conn, """SELECT t.id, t.procedure_name, s.base_price, s.id AS service_id
                        FROM royan_theatre_cases t
                        LEFT JOIN LATERAL (SELECT sc.id, sc.base_price FROM royan_service_catalog sc
                                           WHERE sc.id = t.service_id OR (t.service_id IS NULL AND sc.category = 'procedure'
                                                 AND upper(sc.name) = upper(t.procedure_name))
                                           ORDER BY (sc.id = t.service_id) DESC NULLS LAST LIMIT 1) s ON TRUE
                        WHERE t.encounter_id=%s AND COALESCE(t.status,'') NOT IN ('cancelled')""", (encounter_id,)):
        if ("theatre_case", str(o["id"])) in billed:
            continue
        if o["service_id"] and ("front_desk_service", f"{encounter_id}:{o['service_id']}") in billed:
            continue   # booked at the front desk (Procedure visit) and already on the desk bill
        royan.append({"service_id": o["service_id"], "description": o["procedure_name"] or "Procedure", "category": "procedure", "quantity": 1,
                      "unit_price": float(o["base_price"] or 0), "source": "theatre_case", "source_id": str(o["id"]),
                      "priced": o["base_price"] is not None})
    for p in q(conn, f"""SELECT id, drug_name, formulary_id, quantity, is_open, patient_pays FROM royan_prescriptions x
                         WHERE encounter_id=%s AND external_source IS NULL AND COALESCE(status,'') NOT IN ('cancelled','returned')
                           AND NOT {NO_STOCK}""",
               (encounter_id,)):
        if ("prescription", str(p["id"])) in billed:
            continue
        if p["is_open"]:
            # an open (inpatient) prescription is billed issue by issue, at the price it went out at
            # less what came back to the pharmacy (client, 17 Dec 2026)
            for d in q(conn, """SELECT id, quantity_dispensed - COALESCE((SELECT SUM(r.quantity_returned) FROM royan_sales_returns r
                                                                          WHERE r.dispensing_id = d.id), 0) AS quantity_dispensed, unit_cost, collected_by,
                                       to_char(dispensed_at AT TIME ZONE 'Africa/Lagos', 'DD Mon HH24:MI') AS at_local FROM royan_dispensing d
                                WHERE prescription_id=%s ORDER BY dispensed_at""", (p["id"],)):
                if ("rx_issue", str(d["id"])) in billed or float(d["quantity_dispensed"] or 0) <= 0:
                    continue
                price = float(d["unit_cost"] or 0) or _drug_price(conn, p["formulary_id"], p["drug_name"])
                royan.append({"description": f"{p['drug_name'] or 'Medication'} ({d['at_local']})",
                              "category": "pharmacy", "quantity": float(d["quantity_dispensed"]), "unit_price": price,
                              "patient_pays": p["patient_pays"], "source": "rx_issue", "source_id": str(d["id"]), "priced": price > 0})
            continue
        price = _drug_price(conn, p["formulary_id"], p["drug_name"])
        royan.append({"description": p["drug_name"] or "Medication", "category": "pharmacy", "quantity": float(p["quantity"] or 1),
                      "unit_price": price, "patient_pays": p["patient_pays"], "source": "prescription", "source_id": str(p["id"]), "priced": price > 0})
    # items the ward asked the pharmacy for this patient (a requisition), once issued (pharmacy meeting, Dec 2026)
    for l in q(conn, """SELECT id, item_name, qty_issued, unit_price FROM royan_requisition_lines
                        WHERE encounter_id=%s AND charge_patient AND qty_issued > 0""", (encounter_id,)):
        if ("requisition_line", str(l["id"])) in billed:
            continue
        price = float(l["unit_price"] or 0)
        royan.append({"description": f"{l['item_name']} (ward requisition)", "category": "pharmacy", "quantity": float(l["qty_issued"]),
                      "unit_price": price, "source": "requisition_line", "source_id": str(l["id"]), "priced": price > 0})
    # what the clinic or the ward did for the patient, and the vaccines given (client, 17 Dec 2026)
    from src.services import vaccines
    for l in q(conn, """SELECT id, description, category, quantity, unit_price, service_id, patient_pays FROM royan_inpatient_bill_lines
                        WHERE encounter_id=%s AND quantity > 0 ORDER BY charged_at, id""", (encounter_id,)):
        if ("inpatient_line", str(l["id"])) in billed:
            continue
        royan.append({"description": l["description"], "category": l["category"], "quantity": float(l["quantity"]), "service_id": l["service_id"],
                      "unit_price": float(l["unit_price"]), "patient_pays": l["patient_pays"], "source": "inpatient_line", "source_id": str(l["id"]),
                      "priced": l["unit_price"] > 0})
    royan += vaccines.unbilled(conn, encounter_id)
    enc = q1(conn, "SELECT id, patient_id FROM royan_encounters WHERE id=%s", (encounter_id,))
    from src.services import companies
    own = split_companies(conn, without(conn, encounter_id, royan, every))     # urology's procedures on its own bill
    main, img = main_company(), imaging_company()
    out = {main: _at_visit_prices(conn, enc or {}, own.pop(main))}
    # the scans: on the imaging company's bill, at its own prices unless it follows HMO cover (Scancare does not)
    scans = without(conn, encounter_id, scancare, every)
    if companies.has(img, "follows_hmo_cover"):
        scans = _at_visit_prices(conn, enc or {}, scans)
    out[img] = out.get(img, []) + scans
    for k, v in own.items():
        out[k] = out.get(k, []) + _at_visit_prices(conn, enc or {}, v)
    return out


def bill_front_desk(encounter_id: int, user: Dict[str, Any], *, specialty: Optional[str] = None, kind: Optional[str] = None,
                    include_registration: Optional[bool] = None, service_ids: Optional[List[int]] = None,
                    extras: Optional[List[Dict[str, Any]]] = None, as_purpose: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """The front desk bill for the visit type (see front_desk_items). Nothing to bill -> None. `as_purpose`: what a patient
    already on a visit came back to the desk for."""
    from src.routers.billing_hospital import create_coverage_bill
    with tx() as conn:
        enc = q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc or enc.get("charges_voided_at"):
            return None
        if as_purpose:
            enc = {**enc, "visit_purpose": as_purpose}
        from src.services.patient_cards import join_visit
        join_visit(conn, int(enc["patient_id"]), encounter_id)
        items = front_desk_items(conn, enc, specialty, kind, include_registration, service_ids, extras)
        label = purpose(conn, enc.get("visit_purpose"))["label"]
    if kind == "other":
        from src.db import audit_event
        audit_event("visit_not_charged", {"why": "Other visit (no charge)"}, actor_id=str(user.get("sub") or ""),
                    subject_type="encounter", subject_id=str(encounter_id))
    if not items:
        return None
    with tx() as conn:
        groups = split_companies(conn, items)       # a urology consultation is billed by urology (client, 22 Dec 2026)
        groups = registration_with_clinic(conn, enc, groups)    # and a new patient's registration with it (29 Dec 2026)
    out = None
    for entity in groups:
        if groups[entity]:
            made = create_coverage_bill(encounter_id, int(enc["patient_id"]), groups[entity], user, entity=entity,
                                        stage="registration", notes=f"Front desk: {label}")
            out = out or made
    from src.services.vaccines import link_doses
    with tx() as conn:
        link_doses(conn, int(enc["patient_id"]))
    return out


def bill_result_review(encounter_id: int, user: Dict[str, Any], on: str) -> Optional[Dict[str, Any]]:
    """A patient back on another day for a result pays the result review, once for that day; never a new consultation."""
    from src.routers.billing_hospital import create_coverage_bill
    key = f"{encounter_id}:review:{on}"
    with tx() as conn:
        enc = q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc or enc.get("charges_voided_at") or q1(conn, "SELECT 1 AS x FROM royan_bill_items WHERE source='consultation' AND source_id=%s", (key,)):
            return None
        c = consultation_quote(conn, enc, enc.get("clinic_specialty"), "review")
        items = _at_visit_prices(conn, enc, [
            {"service_id": c["service_id"], "service_code": c["service_code"], "description": c["description"], "category": "consultation",
             "quantity": 1, "unit_price": c["unit_price"], "source": "consultation", "source_id": key}])
        entity = next((k for k, v in split_companies(conn, items).items() if v), main_company())
    return create_coverage_bill(encounter_id, int(enc["patient_id"]), items, user, stage="registration", entity=entity,
        notes="Back for a result")


def bill_orders(encounter_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """The doctor sends the patient to the cashier: one bill for what Royan provides, one for Scancare's scans. A private
    patient's drugs wait for the pharmacy to check them and send them (pharmacy_checks_first)."""
    from src.routers.billing_hospital import create_coverage_bill
    with tx() as conn:
        enc = q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc:
            return {"bills": []}
        groups = unbilled_order_items(conn, encounter_id)
        main = main_company()
        groups[main], held = hold_for_pharmacy(conn, encounter_id, groups[main])
        if held and user.get("sub") != "system":
            tell_pharmacy(conn, encounter_id, held, user.get("sub"))
    from src.services import companies
    img = imaging_company()
    out = []
    for entity, items in groups.items():
        if not items:
            continue
        out.append(create_coverage_bill(encounter_id, int(enc["patient_id"]), [{k: v for k, v in i.items() if k != "priced"} for i in items],
                                        user, entity=entity, stage="services",
                                        notes=f"{companies.short(entity)} imaging ordered at consultation" if entity == img != main
                                        else "Ordered at consultation"))
    return {"bills": out, "unpriced": [i["description"] for g in groups.values() for i in g if not i["priced"]],
            "with_pharmacy": [i["description"] for i in held]}


def pharmacy_checks_first(conn, encounter_id: Any) -> bool:
    """A private outpatient's drugs go to the pharmacy before the cashier (client, 22 Dec 2026): the pharmacist checks them
    (stock, strength, quantity, price), then sends them to the cashier on one bill. An HMO or company pays at its own
    price and a ward drug is billed as it is issued, so those go as before. Setting pharmacy_checks_drugs_first=off turns it off."""
    if (_setting(conn, "pharmacy_checks_drugs_first") or "on").lower() == "off" or not _wf("pharmacy_check"):
        return False
    enc = q1(conn, "SELECT patient_id, encounter_type, bed_id FROM royan_encounters WHERE id=%s", (encounter_id,))
    if not enc or _on_ward(enc["encounter_type"], enc["bed_id"]):
        return False
    from src.services.coverage import visit_payer_id
    from src.services.monthly_billing import price_list
    if visit_payer_id(encounter_id, enc["patient_id"]) or price_list(conn, enc["patient_id"]):
        return False
    return True


def hold_for_pharmacy(conn, encounter_id: Any, items: List[Dict[str, Any]]) -> tuple:
    """(what goes on the bill now, the drugs that wait for the pharmacy to send them)."""
    ids = [int(i["source_id"]) for i in items if i.get("source") == "prescription" and str(i.get("source_id") or "").isdigit()]
    if not ids or not pharmacy_checks_first(conn, encounter_id):
        return items, []
    sent = {str(r["id"]) for r in q(conn, "SELECT id FROM royan_prescriptions WHERE id = ANY(%s) AND price_confirmed_at IS NOT NULL", (ids,))}
    held = [i for i in items if i.get("source") == "prescription" and str(i["source_id"]) not in sent]
    return [i for i in items if i not in held], held


def tell_pharmacy(conn, encounter_id: Any, held: List[Dict[str, Any]], actor: Any) -> None:
    """The pharmacists hear that a patient's drugs are waiting for them to check and send to the cashier."""
    try:
        from src.services.staff_workspace import notify
        p = q1(conn, """SELECT TRIM(CONCAT_WS(' ', pt.first_name, pt.last_name)) AS name FROM royan_encounters e
                        JOIN royan_patients pt ON pt.id = e.patient_id WHERE e.id = %s""", (encounter_id,)) or {}
        ids = [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]",
                                  (["pharmacist", "pharm_tech"],))]
        names = ", ".join(i["description"] for i in held[:6]) + (f" and {len(held) - 6} more" if len(held) > 6 else "")
        notify(conn, ids, "drugs_to_check", "action", f"Drugs to check before payment: {p.get('name') or 'a patient'}",
               f"{names}. Check them, change any that need it, then press Send to the cashier. The patient pays after.",
               link_type="prescription", link_id=str(held[0]["source_id"]), actor=actor)
    except Exception:
        log.exception("could not tell the pharmacy about drugs to check")


def bill_one(source: str, source_id: Any, user: Dict[str, Any]) -> Dict[str, Any]:
    return bill_these(source, [source_id], user)


def bill_these(source: str, source_ids: List[Any], user: Dict[str, Any]) -> Dict[str, Any]:
    """Bill these orders of one visit by themselves, together, so the patient can pay at the cashier: tests the lab raised,
    or an order the doctor did not send there. {} when already on a bill; `unpriced` names those with no price to charge."""
    from src.routers.billing_hospital import create_coverage_bill
    table = {"lab_order": "royan_lab_orders", "radiology_order": "royan_radiology_orders",
             "prescription": "royan_prescriptions", "theatre_case": "royan_theatre_cases", "inpatient_line": "royan_inpatient_bill_lines"}[source]
    with tx() as conn:
        o = q1(conn, f"SELECT encounter_id, patient_id FROM {table} WHERE id=%s", (source_ids[0],))
        if not o or not o["encounter_id"]:
            return {}
        groups = unbilled_order_items(conn, int(o["encounter_id"]))
    wanted, unpriced, out = {str(i) for i in source_ids}, [], {}
    if source == "prescription":
        with tx() as conn:
            gone = [r["drug_name"] for r in q(conn, f"SELECT drug_name FROM royan_prescriptions x WHERE x.id::text = ANY(%s) AND {NO_STOCK}",
                                               (list(wanted),))]
        if gone:
            unpriced += [f"{n} (out of stock: not billed)" for n in gone]
    for entity, items in groups.items():
        mine = [i for i in items if i["source"] == source and i["source_id"] in wanted]
        unpriced += [i["description"] for i in mine if not i.get("priced") or not float(i["unit_price"] or 0)]
        mine = [i for i in mine if i["description"] not in unpriced]
        if mine:
            out = create_coverage_bill(int(o["encounter_id"]), int(o["patient_id"]), [{k: v for k, v in i.items() if k != "priced"} for i in mine],
                                       user, entity=entity, stage="services", notes=f"{', '.join(i['description'] for i in mine)[:300]} - billed for the cashier")
    return {**out, "unpriced": ", ".join(unpriced)} if unpriced else out


def _monthly(conn, source: str, source_id: Any) -> bool:
    """Is this order for a patient on monthly billing, who pays at the end of the month?"""
    from src.services.monthly_billing import on_account
    table = {"lab_order": "royan_lab_orders", "radiology_order": "royan_radiology_orders", "prescription": "royan_prescriptions",
             "theatre_case": "royan_theatre_cases", "inpatient_line": "royan_inpatient_bill_lines"}.get(source)
    row = q1(conn, f"SELECT patient_id FROM {table} WHERE id = %s", (source_id,)) if table else \
        q1(conn, "SELECT patient_id FROM royan_bill_items WHERE source = %s AND source_id = %s LIMIT 1", (source, str(source_id)))
    return on_account(conn, (row or {}).get("patient_id"))


def clearance(source: str, source_id: Any) -> Dict[str, Any]:
    """May this order be served yet? ok=True, or ok=False with why and what is owed."""
    with tx() as conn:
        mode = _setting(conn, "pay_first") or "off"
        if mode == "off" or not _wf("pay_before_services", _order_process(conn, source, source_id)):
            # pay-first is a hospital setting, and the process map may put the payment after the services
            # (the Workflow page); a service the HMO does not cover is held either way
            nc = q1(conn, """SELECT i.billing_id, b.bill_number, b.status, b.released_at, i.hmo_decision, i.hmo_approval_status
                             FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                             WHERE i.source=%s AND i.source_id=%s AND i.hmo_decision='not_covered' AND b.status <> 'void'
                             ORDER BY i.id DESC LIMIT 1""", (source, str(source_id)))
            if nc and not q1(conn, "SELECT 1 AS x FROM royan_service_releases WHERE source=%s AND source_id=%s", (source, str(source_id))):
                from src.services.hmo_review import hold
                why = hold(nc, nc["status"] == "paid" or bool(nc["status"] == "partial" and nc["released_at"]))
                if why:
                    return {"ok": False, "bill_id": nc["billing_id"], "bill_number": nc["bill_number"], "reason": why}
            return {"ok": True, "reason": "pay first is off"}
        rel = q1(conn, "SELECT reason, released_by FROM royan_service_releases WHERE source=%s AND source_id=%s", (source, str(source_id)))
        if rel:
            return {"ok": True, "reason": f"released by {rel['released_by']}: {rel['reason']}"}
        if _monthly(conn, source, source_id):
            return {"ok": True, "reason": "monthly billing - on the month's bill"}
        item = q1(conn, """SELECT i.billing_id, b.bill_number, b.status, b.released_at, b.patient_balance, b.encounter_id, b.entity,
                                  e.payer_type, e.encounter_type, e.bed_id, e.arrival_priority, e.triage_level, i.payer_type AS line_payer,
                                  i.hmo_decision, i.hmo_approval_status, e.pay_after_care_at
                           FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                           LEFT JOIN royan_encounters e ON e.id=b.encounter_id
                           WHERE i.source=%s AND i.source_id=%s ORDER BY i.id DESC LIMIT 1""", (source, str(source_id)))
        order_enc = None
        if source == "theatre_case":
            # an emergency goes to theatre first and pays after; a procedure booked at the front desk is on the desk's bill
            case = q1(conn, "SELECT encounter_id, service_id, urgency FROM royan_theatre_cases WHERE id=%s", (source_id,))
            if case and case["urgency"] == "emergency":
                return {"ok": True, "reason": "emergency - care first, payment after"}
            if not item and case and case["service_id"]:
                item = q1(conn, """SELECT i.billing_id, b.bill_number, b.status, b.released_at, b.patient_balance, b.encounter_id, b.entity,
                                          e.payer_type, e.encounter_type, e.bed_id, e.arrival_priority, e.triage_level, i.payer_type AS line_payer,
                                          i.hmo_decision, i.hmo_approval_status, e.pay_after_care_at
                                   FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                                   LEFT JOIN royan_encounters e ON e.id=b.encounter_id
                                   WHERE i.source='front_desk_service' AND i.source_id=%s ORDER BY i.id DESC LIMIT 1""",
                          (f"{case['encounter_id']}:{case['service_id']}",))
        if not item:
            table = {"lab_order": "royan_lab_orders", "radiology_order": "royan_radiology_orders",
                     "prescription": "royan_prescriptions", "theatre_case": "royan_theatre_cases"}.get(source)
            if table:
                when = {"royan_lab_orders": "o.ordered_at", "royan_radiology_orders": "COALESCE(o.ordered_at, o.created_at)",
                        "royan_prescriptions": "o.prescribed_at", "royan_theatre_cases": "o.created_at"}[table]
                # history is an order that came over from Hope. A new order is never history, even if it was placed on one
                # of the old visits Hope left open: that is how a lab-raised test went through unpaid (12 Dec 2026).
                imported = "NULL" if source == "theatre_case" else "o.external_source"
                since = _setting(conn, "pay_first_since")
                order_enc = q1(conn, f"""SELECT e.payer_type, e.encounter_type, e.bed_id, e.arrival_priority, e.triage_level, {imported} AS external_source,
                                                e.pay_after_care_at,
                                                ({when} < %s::timestamptz) AS before_pay_first
                                         FROM {table} o LEFT JOIN royan_encounters e ON e.id=o.encounter_id WHERE o.id=%s""",
                               (since or "1900-01-01", source_id))
                # orders placed before pay-first started are not held up (the patient was already mid-visit)
                if order_enc and order_enc.get("before_pay_first"):
                    return {"ok": True, "reason": "ordered before pay-first started"}
        ctx = item or order_enc or {}
        if ctx.get("external_source"):
            return {"ok": True, "reason": "migrated history"}
        if item and item.get("hmo_decision") == "not_covered":
            # the HMO team said the plan does not cover it: the patient pays, or the HMO approves it (hmo_review)
            from src.services.hmo_review import hold
            why = hold(item, item["status"] == "paid" or bool(item["status"] == "partial" and item["released_at"]))
            if why:
                return {"ok": False, "bill_id": item["billing_id"], "bill_number": item["bill_number"], "reason": why}
            return {"ok": True, "reason": f"not covered by the HMO; bill {item['bill_number']} {item['status']}"}
        if (ctx.get("payer_type") or "") in ("hmo", "staff") or (ctx.get("line_payer") or "") in ("hmo", "staff"):
            return {"ok": True, "reason": "HMO / staff scheme - claimed, not paid at the till"}
        if ctx.get("pay_after_care_at"):
            return {"ok": True, "reason": PAY_AFTER_CARE}
        if _on_ward(ctx.get("encounter_type"), ctx.get("bed_id")):
            return {"ok": True, "reason": "admitted - on the running bill"}
        if ctx.get("arrival_priority") == "emergency" or ctx.get("triage_level") == "immediate":
            return {"ok": True, "reason": "emergency - care first, payment after"}
        if not item:
            return {"ok": False, "reason": "Not billed yet - send the patient to the cashier (the doctor's 'Send to cashier')."}
        if item["status"] in ("paid", "waived") and source == "prescription":
            # the pharmacy changed the drug after it was paid and it costs more: the difference is paid first
            # (pharmacy meeting, Dec 2026) - see services/prescription_changes
            extra = q1(conn, """SELECT b.id, b.bill_number, b.status, b.released_at, b.patient_balance
                                FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                                WHERE i.source='prescription_change' AND i.source_id LIKE %s AND b.status NOT IN ('void','paid','waived')
                                ORDER BY i.id DESC LIMIT 1""", (f"{source_id}:%",))
            if extra and not (extra["status"] == "partial" and extra["released_at"]):
                return {"ok": False, "bill_id": extra["id"], "bill_number": extra["bill_number"],
                        "reason": f"The pharmacy changed this drug after it was paid: the difference "
                                  f"(N{float(extra['patient_balance'] or 0):,.2f}, bill {extra['bill_number']}) is paid at the cashier first."}
        if item["status"] in ("paid", "waived"):
            return {"ok": True, "reason": f"bill {item['bill_number']} {item['status']}"}
        if item["status"] == "partial" and item["released_at"]:
            return {"ok": True, "reason": f"bill {item['bill_number']} part-paid, released by the cashier"}
        return {"ok": False, "bill_id": item["billing_id"], "bill_number": item["bill_number"],
                "reason": f"Bill {item['bill_number']} is {item['status']} - the patient pays at "
                          f"{_pays_at(item.get('entity'))} first."}


def _pays_at(entity: Any) -> str:
    """Where an unpaid bill is paid: at the imaging company's own counter (Scancare here), else at the cashier."""
    from src.services import companies
    return companies.short(entity) if entity and entity != main_company() and companies.runs_part(entity, "imaging") else "the cashier"


PAY_AFTER_CARE = "pays after care - the cashier agreed the patient pays for everything before leaving"


def set_pay_after_care(encounter_id: int, on: bool, reason: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    """The cashier lets a private outpatient pay for everything once all the care is given (client, 24 Dec 2026), or
    takes it back. Only the till turns it on; the bills stay open and the visit cannot close until they are paid."""
    from fastapi import HTTPException
    from src.db import audit_event
    with tx() as conn:
        e = q1(conn, """SELECT id, status, payer_type, encounter_type, bed_id, pay_after_care_at FROM royan_encounters
                         WHERE id=%s FOR UPDATE""", (encounter_id,))
        if not e:
            raise HTTPException(status_code=404, detail="That visit was not found")
        if on:
            if (e["payer_type"] or "") in ("hmo", "staff"):
                raise HTTPException(status_code=409, detail="HMO and staff visits are claimed, not paid at the till: nothing to change")
            if _on_ward(e["encounter_type"], e["bed_id"]):
                raise HTTPException(status_code=409, detail="An admitted patient already pays at the end, on the running bill")
            if (e["status"] or "") in ("discharged", "completed", "closed", "cancelled"):
                raise HTTPException(status_code=409, detail="This visit has ended")
            if not (reason or "").strip():
                raise HTTPException(status_code=422, detail="Say why the patient pays after care (e.g. agreed with the family)")
            if e["pay_after_care_at"]:
                return {"ok": True, "pay_after_care": True, "unchanged": True}
            ex(conn, """UPDATE royan_encounters SET pay_after_care_at=now(), pay_after_care_by=%s, pay_after_care_reason=%s
                         WHERE id=%s""", (user.get("sub") or "cashier", reason.strip(), encounter_id))
        else:
            if not e["pay_after_care_at"]:
                return {"ok": True, "pay_after_care": False, "unchanged": True}
            ex(conn, "UPDATE royan_encounters SET pay_after_care_at=NULL, pay_after_care_by=NULL, pay_after_care_reason=NULL WHERE id=%s",
               (encounter_id,))
    audit_event("visit_pay_after_care_on" if on else "visit_pay_after_care_off", {"encounter_id": encounter_id, "reason": (reason or "").strip() or None},
                actor_id=user.get("sub"), subject_type="encounter", subject_id=str(encounter_id))
    return {"ok": True, "pay_after_care": on}


def pays_before_service(encounter_id: Any) -> bool:
    """Is this a patient who pays at the till before being served: a private outpatient, not an emergency?"""
    with tx() as conn:
        if (_setting(conn, "pay_first") or "off") == "off" or not _wf("pay_before_services"):
            return False
        e = q1(conn, """SELECT patient_id, payer_type, encounter_type, bed_id, arrival_priority, triage_level, external_source,
                               pay_after_care_at FROM royan_encounters WHERE id=%s""", (encounter_id,))
        from src.services.monthly_billing import on_account
        if e and on_account(conn, e["patient_id"]):
            return False
    return bool(e) and not e["external_source"] and not e["pay_after_care_at"] and (e["payer_type"] or "") not in ("hmo", "staff") and not e["bed_id"] \
        and not _on_ward(e["encounter_type"]) \
        and e["arrival_priority"] != "emergency" and e["triage_level"] != "immediate"


def visit_clearance(encounter_id: Any, desk_only: bool = False) -> Dict[str, Any]:
    """May the patient go on to the next step of the visit (vitals, the doctor, the results review)? Royan's rule
    (finance meeting): after every stop the patient pays at the cashier before the next service. Private outpatients
    only; HMO / staff schemes are claimed, admitted patients run a bill, and an emergency is never held at the till.
    A part-paid bill the cashier released counts as cleared. desk_only: only what the front desk billed for the visit
    itself (registration, consultation, the ANC booking / follow-up fee), not the tests ordered during it."""
    with tx() as conn:
        mode = _setting(conn, "pay_first") or "off"
        if mode == "off":
            return {"ok": True, "reason": "pay first is off"}
        if not _wf("pay_before_consult"):
            return {"ok": True, "reason": "this hospital takes the payment later in the visit (the Workflow page)"}
        enc = q1(conn, """SELECT patient_id, payer_type, encounter_type, bed_id, arrival_priority, triage_level, external_source,
                                 pay_after_care_at FROM royan_encounters WHERE id=%s""", (encounter_id,))
        if not enc or enc.get("external_source"):
            return {"ok": True, "reason": "not a live visit"}
        if enc.get("pay_after_care_at"):
            return {"ok": True, "reason": PAY_AFTER_CARE}
        from src.services.monthly_billing import on_account
        if on_account(conn, enc["patient_id"]):
            return {"ok": True, "reason": "monthly billing - on the month's bill"}
        if (enc.get("payer_type") or "") in ("hmo", "staff"):
            # claimed, not paid at the till - unless the HMO team marked the consultation not covered
            nc = q1(conn, """SELECT b.bill_number, i.hmo_approval_status FROM royan_bill_items i JOIN royan_billing b ON b.id=i.billing_id
                             WHERE b.encounter_id=%s AND i.hmo_decision='not_covered' AND b.status IN ('pending','partial','disputed')
                               AND b.released_at IS NULL AND COALESCE(i.source,'') NOT IN ('lab_order','radiology_order','prescription')
                             LIMIT 1""", (encounter_id,))
            if nc and enc.get("arrival_priority") != "emergency" and enc.get("triage_level") != "immediate":
                from src.services.hmo_review import hold
                return {"ok": False, "bills": [nc["bill_number"]],
                        "reason": hold({"hmo_decision": "not_covered", "hmo_approval_status": nc["hmo_approval_status"]}, False)}
            return {"ok": True, "reason": "HMO / staff scheme - claimed, not paid at the till"}
        if _on_ward(enc.get("encounter_type"), enc.get("bed_id")):
            return {"ok": True, "reason": "admitted - on the running bill"}
        if enc.get("arrival_priority") == "emergency" or enc.get("triage_level") == "immediate":
            return {"ok": True, "reason": "emergency - care first, payment after"}
        unpaid = q(conn, """SELECT b.bill_number, b.patient_balance - COALESCE(p.paid, 0) AS owed
                            FROM royan_billing b
                            LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM royan_payments
                                               WHERE billing_id=b.id AND COALESCE(status,'posted') <> 'void') p ON true
                            WHERE b.encounter_id=%s AND b.status IN ('pending','partial','disputed') AND b.released_at IS NULL
                              AND b.patient_balance - COALESCE(p.paid, 0) > 0.009
                              AND (NOT %s OR EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.billing_id=b.id AND i.source IN
                                   ('registration','consultation','visit_package','front_desk_service','front_desk_extra')))
                            ORDER BY b.id""", (encounter_id, desk_only))
    if not unpaid:
        return {"ok": True, "reason": "nothing owed"}
    owed = sum(float(r["owed"]) for r in unpaid)
    bills = ", ".join(r["bill_number"] for r in unpaid)
    return {"ok": False, "owed": round(owed, 2), "bills": [r["bill_number"] for r in unpaid],
            "reason": f"₦{owed:,.2f} to pay first ({bills}) - the patient pays at the cashier before the next service."}


def require_visit_clearance(encounter_id: Any, desk_only: bool = False) -> None:
    from fastapi import HTTPException
    c = visit_clearance(encounter_id, desk_only)
    if not c["ok"]:
        raise HTTPException(status_code=402, detail=c["reason"] + " The cashier can release a part-paid bill if needed.")


def require_clearance(source: str, source_id: Any) -> None:
    """Raise 402 with a clear message when an order may not be served yet."""
    from fastapi import HTTPException
    c = clearance(source, source_id)
    if not c["ok"]:
        raise HTTPException(status_code=402, detail=c["reason"] + " A supervisor can release it if needed.")
