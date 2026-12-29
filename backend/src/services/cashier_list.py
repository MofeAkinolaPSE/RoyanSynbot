"""The cashier's lists (client, 17 Dec 2026): find any patient's bill, and see at a glance what each bill is for, whether it
is paid, whether the patient has been given what is on it, and whether an HMO patient has signed the claims form.
The hospital's Billing & Cashier and Scancare's use the same lists, each for its own company's bills.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import q, q1
from src.services.stage_billing import NO_STOCK
from src.services.monthly_billing import ON_TAB, members
from src.services.vaccines import NOT_BILLED

# where a patient was seen, as the cashier filters it
CLINICS = {
    "specialist": "(e.clinic_specialty IS NOT NULL OR e.visit_purpose IN ('specialist', 'antenatal', 'immunisation'))",
    "immunisation": "e.visit_purpose = 'immunisation'",
    "antenatal": "(e.visit_purpose = 'antenatal' OR e.clinic_specialty = 'Antenatal')",
    "lab_pharmacy": "e.visit_purpose IN ('lab', 'pharmacy', 'investigation', 'scan')",
    "urology": "left(lower(e.clinic_specialty), 6) = 'urolog'",     # the Urology department's own cashier (22 Dec 2026)
}


def clinic_sql(clinic: Optional[str], bills: bool = False) -> Optional[str]:
    """The filter for a clinic. Urology's is every urology visit (urology.visit_sql), not the clinic alone, and in the
    bills list every urology bill (b.entity) as well (29 Dec 2026)."""
    if clinic == "urology":
        from src.services.urology import _main, _uro, visit_sql
        own = f" OR b.entity = '{_uro()}'" if bills and _uro() != _main() else ""
        return f"({visit_sql('e')}{own})"
    return CLINICS.get(clinic or "")


def patient_words(term: str, params: Dict[str, Any], alias: str = "p") -> str:
    """Every word typed must be in the patient's name, hospital number, card number or phone."""
    parts = []
    for n, w in enumerate((term or "").split()):
        params[f"w{n}"], params[f"t{n}"] = f"%{w}%", f"%{w.replace(' ', '')}%"
        parts.append(f"""(concat_ws(' ', {alias}.first_name, {alias}.middle_name, {alias}.last_name) ILIKE %(w{n})s OR {alias}.mrn ILIKE %(w{n})s
                          OR replace(COALESCE({alias}.card_number, ''), ' ', '') ILIKE %(t{n})s OR replace(COALESCE({alias}.phone, ''), ' ', '') ILIKE %(t{n})s)""")
    # a card number typed with a space in it ("G 1537/22") is one number, not two words
    params["whole"] = f"%{(term or '').replace(' ', '')}%"
    return f"(({' AND '.join(parts) or 'TRUE'}) OR replace(COALESCE({alias}.card_number, ''), ' ', '') ILIKE %(whole)s)"


# An HMO (or staff scheme) pays all of it: nothing for the cashier to take. It waits for the patient's signature on the claims
# form, then for the HMO officer (client, 17 Dec 2026), so it is neither "to collect" nor counted as pending.
HMO_ONLY = """(COALESCE(b.hmo_covered, 0) > 0.009 AND b.status <> 'disputed' AND b.patient_balance IS NOT NULL
    AND b.patient_balance - COALESCE((SELECT SUM(hp.amount) FROM royan_payments hp WHERE hp.billing_id = b.id AND COALESCE(hp.status, 'posted') <> 'void'), 0) <= 0.009)"""


def stats(conn, entity: Optional[str] = None) -> Dict[str, Any]:
    """The figures over the cashier's lists, counted by the same rules as the lists. `hmo_to_sign` / `hmo_signed`
    (and `hmo_signed_total`, what the HMOs owe on those) are visits, not bills: one claims form covers every bill of the visit."""
    r = q1(conn, f"""
        SELECT count(*) FILTER (WHERE x.status = 'pending' AND x.collect) AS pending_count, count(*) FILTER (WHERE x.status = 'partial' AND x.collect) AS partial_count,
               count(*) FILTER (WHERE x.status = 'disputed' AND x.collect) AS disputed_count,
               COALESCE(SUM(GREATEST(x.due - x.paid, 0)) FILTER (WHERE x.collect AND x.status IN ('pending', 'partial', 'disputed')), 0) AS total_outstanding,
               count(DISTINCT x.encounter_id) FILTER (WHERE x.hmo > 0.009 AND x.claim_signed_at IS NULL AND x.hmo_verified_at IS NULL) AS hmo_to_sign,
               count(DISTINCT x.encounter_id) FILTER (WHERE x.hmo > 0.009 AND COALESCE(x.claim_signed_at, x.hmo_verified_at) IS NOT NULL) AS hmo_signed,
               COALESCE(SUM(x.hmo) FILTER (WHERE COALESCE(x.claim_signed_at, x.hmo_verified_at) IS NOT NULL), 0) AS hmo_signed_total
        FROM (SELECT b.status, b.encounter_id, COALESCE(b.hmo_covered, 0) AS hmo, e.claim_signed_at, e.hmo_verified_at,
                     COALESCE(b.patient_balance, b.subtotal - COALESCE(b.discount, 0) - COALESCE(b.hmo_covered, 0), 0) AS due,
                     COALESCE((SELECT SUM(p.amount) FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void'), 0) AS paid,
                     NOT {HMO_ONLY} AND NOT ({ON_TAB}) AS collect
              FROM royan_billing b LEFT JOIN royan_encounters e ON e.id = b.encounter_id
              WHERE b.external_source IS NULL AND b.status <> 'void' AND (%s::text IS NULL OR b.entity = %s)) x""", (entity, entity)) or {}
    out = {k: int(r.get(k) or 0) for k in ("pending_count", "partial_count", "disputed_count", "hmo_to_sign", "hmo_signed")}
    return {**out, "total_outstanding": round(float(r.get("total_outstanding") or 0), 2), "hmo_signed_total": round(float(r.get("hmo_signed_total") or 0), 2),
            "hmo_pending_count": out["hmo_to_sign"]}


def find_bills(conn, *, term: Optional[str] = None, clinic: Optional[str] = None, entity: Optional[str] = None, statuses: Optional[List[str]] = None,
               patient_id: Optional[int] = None, limit: int = 200, to_collect: bool = False, hmo: Optional[str] = None, private_only: bool = False) -> List[int]:
    """The ids of the bills that match, newest first (Roy's own bills; Hope's are history). `to_collect`: not the ones
    gathering for a monthly bill, nor those an HMO pays in full. `hmo`: bills an HMO or staff scheme pays a part of, or all:
    'to_sign' until the patient has signed the claims form, 'signed' after, 'all'. `private_only`: what patients pay."""
    params: Dict[str, Any] = {"entity": entity, "st": statuses, "pid": patient_id, "n": limit}
    where = ["b.external_source IS NULL", "(%(entity)s::text IS NULL OR b.entity = %(entity)s)", "(%(st)s::text[] IS NULL OR b.status = ANY(%(st)s))",
             "(%(pid)s::bigint IS NULL OR b.patient_id = %(pid)s)"]
    if (term or "").strip():
        params["bill"] = f"%{term.strip()}%"
        where.append(f"({patient_words(term.strip(), params)} OR b.bill_number ILIKE %(bill)s OR e.queue_number ILIKE %(bill)s)")
    if clinic in CLINICS:
        where.append(clinic_sql(clinic, bills=True))
    if to_collect and not (term or "").strip() and not patient_id:
        where += [f"NOT ({ON_TAB})", f"NOT {HMO_ONLY}"]
    elif private_only and not (term or "").strip() and not patient_id:
        where.append(f"NOT {HMO_ONLY}")
    if hmo:
        where += ["COALESCE(b.hmo_covered, 0) > 0.009", "b.status <> 'void'"]
        where += {"to_sign": ["e.claim_signed_at IS NULL", "e.hmo_verified_at IS NULL"],
                  "signed": ["(e.claim_signed_at IS NOT NULL OR e.hmo_verified_at IS NOT NULL)"]}.get(hmo, [])
    return [r["id"] for r in q(conn, f"""SELECT b.id FROM royan_billing b JOIN royan_patients p ON p.id = b.patient_id
                                         LEFT JOIN royan_encounters e ON e.id = b.encounter_id
                                         WHERE {' AND '.join(where)} ORDER BY b.billed_at DESC, b.id DESC LIMIT %(n)s""", params)]


def where_seen(row: Dict[str, Any]) -> Optional[str]:
    if row.get("clinic_specialty"):
        return f"{row['clinic_specialty']} clinic"
    return {"immunisation": "Immunisation", "antenatal": "Antenatal clinic", "specialist": "Specialist clinic", "procedure": "Procedure",
            "lab": "Lab only", "scan": "Scan only", "investigation": "Tests only", "pharmacy": "Medicines only"}.get(row.get("visit_purpose") or "")


def _states(conn, items: List[Dict[str, Any]]) -> Dict[Tuple[str, str], str]:
    """Where each order on a bill stands: 'given' (done, received), 'part', or 'waiting'."""
    ids: Dict[str, List[str]] = {}
    for i in items:
        if i["source"] and i["source_id"]:
            ids.setdefault(i["source"], []).append(str(i["source_id"]).split(":")[0])
    out: Dict[Tuple[str, str], str] = {}
    for source, table, case in (
        ("lab_order", "royan_lab_orders", "CASE status WHEN 'resulted' THEN 'given' WHEN 'ordered' THEN 'waiting' ELSE 'part' END"),
        ("radiology_order", "royan_radiology_orders", "CASE WHEN status IN ('reported', 'completed', 'verified') THEN 'given' WHEN status IN ('ordered', 'scheduled') THEN 'waiting' ELSE 'part' END"),
        ("prescription", "royan_prescriptions", "CASE status WHEN 'dispensed' THEN 'given' WHEN 'partially_dispensed' THEN 'part' ELSE 'waiting' END"),
        ("theatre_case", "royan_theatre_cases", "CASE WHEN status = 'completed' THEN 'given' ELSE 'waiting' END"),
        ("inpatient_line", "royan_inpatient_bill_lines", "CASE WHEN done_at IS NOT NULL OR service_id IS NULL THEN 'given' ELSE 'waiting' END"),
    ):
        if ids.get(source):
            for r in q(conn, f"SELECT id::text AS id, {case} AS state FROM {table} WHERE id::text = ANY(%s)", (ids[source],)):
                out[(source, r["id"])] = r["state"]
    return out


def _pays_privately(conn, rows: List[Dict[str, Any]], encounter_key: str = "encounter_id") -> None:
    """An HMO patient paying this visit themselves (client, 26 Dec 2026): `pays_privately` and the HMO on file (`hmo_on_file`)
    on each row, so the cashier sees it."""
    from src.services.who_pays import _attach
    probe = [{"patient_id": r.get("patient_id"), "encounter_id": r.get(encounter_key)} for r in rows]
    try:
        _attach(conn, probe, "patient_id", "encounter_id")
    except Exception as exc:
        log.warning("who pays not read for the cashier: %s", exc)
        return
    for r, w in zip(rows, probe):
        r["pays_privately"] = bool(w.get("pays_privately"))
        r["hmo_on_file"] = w.get("payer_name") if w.get("pays_privately") else None


def describe(conn, bills: List[Dict[str, Any]]) -> None:
    """Add to each bill: `services` (what is on it and where each stands), `given` {done, of}, `seen_at` (the clinic) and
    `claim_form` ('signed' | 'not_signed', HMO and staff bills only)."""
    ids = [b["id"] for b in bills if b.get("id")]
    if not ids:
        return
    items = q(conn, """SELECT i.id, i.billing_id, i.description, i.category, i.quantity, i.source, i.source_id, i.payer_type, i.hmo_decision, i.patient_amount,
                              (SELECT COUNT(*) FROM royan_immunisation d WHERE d.bill_item_id = i.id) AS doses
                       FROM royan_bill_items i WHERE i.billing_id = ANY(%s) ORDER BY i.id""", (ids,))
    states = _states(conn, items)
    by_bill: Dict[int, List[Dict[str, Any]]] = {}
    for i in items:
        if i["category"] == "immunisation":
            state = "given" if i["source"] == "immunisation" or i["doses"] >= float(i["quantity"]) else "waiting"
        elif i["source"] in ("rx_issue", "requisition_line"):
            state = "given"
        else:      # a fee (registration, consultation, the bed) is not something to hand over
            state = states.get((i["source"], str(i["source_id"]).split(":")[0])) if i["source"] else None
        by_bill.setdefault(i["billing_id"], []).append({"name": i["description"], "state": state, "payer": i["payer_type"], "amount": float(i["patient_amount"] or 0)})
    visits = {r["id"]: r for r in q(conn, """SELECT id, clinic_specialty, visit_purpose, queue_number, claim_signed_at, pay_after_care_at FROM royan_encounters WHERE id = ANY(%s)""",
                                    (list({b["encounter_id"] for b in bills if b.get("encounter_id")}) or [-1],))}
    monthly = members(conn, list({b["patient_id"] for b in bills if b.get("patient_id")}))
    for b in bills:
        # 'tab': gathering for the month's bill; 'bill': the month's bill itself
        b["monthly"] = "bill" if b.get("monthly_bill_at") else "tab" if b.get("patient_id") in monthly else None
        mine = by_bill.get(b["id"], [])
        counted = [x for x in mine if x["state"]]
        b["services"] = mine
        b["given"] = {"done": sum(1 for x in counted if x["state"] == "given"), "of": len(counted)} if counted else None
        v = visits.get(b.get("encounter_id")) or {}
        b["seen_at"], b["queue_number"] = where_seen(v), v.get("queue_number")
        b["pay_after_care"] = bool(v.get("pay_after_care_at"))
        claimed = float(b.get("hmo_covered") or 0) > 0 or any(x["payer"] in ("hmo", "staff") for x in mine)
        b["claim_form"] = None if not claimed or not v else "signed" if v.get("claim_signed_at") else "not_signed"
    _pays_privately(conn, bills)


log = logging.getLogger(__name__)
_ON_BILL = "EXISTS (SELECT 1 FROM royan_bill_items bi WHERE bi.source = '{}' AND bi.source_id = x.id::text)"


# the names of what visit `c` has that is on no bill yet
ORDERS_NOT_BILLED = f"""
            SELECT x.drug_name AS name FROM royan_prescriptions x WHERE x.encounter_id = c.id AND x.external_source IS NULL
                AND coalesce(x.status, '') NOT IN ('cancelled', 'returned') AND NOT {_ON_BILL.format('prescription')} AND NOT {NO_STOCK}
            UNION ALL SELECT x.test_name FROM royan_lab_orders x WHERE x.encounter_id = c.id AND x.external_source IS NULL
                AND coalesce(x.status, '') NOT IN ('cancelled', 'rejected') AND NOT {_ON_BILL.format('lab_order')}
            UNION ALL SELECT x.test_name FROM royan_radiology_orders x WHERE x.encounter_id = c.id AND x.external_source IS NULL
                AND coalesce(x.status, '') <> 'cancelled' AND NOT {_ON_BILL.format('radiology_order')}
            UNION ALL SELECT x.procedure_name FROM royan_theatre_cases x WHERE x.encounter_id = c.id
                AND coalesce(x.status, '') <> 'cancelled' AND NOT {_ON_BILL.format('theatre_case')}
                AND NOT EXISTS (SELECT 1 FROM royan_bill_items bi WHERE bi.source = 'front_desk_service' AND bi.source_id = c.id || ':' || x.service_id)
            UNION ALL SELECT x.description FROM royan_inpatient_bill_lines x WHERE x.encounter_id = c.id AND x.quantity > 0
                AND NOT {_ON_BILL.format('inpatient_line')}
            UNION ALL SELECT d.vaccine_name FROM royan_immunisation d WHERE d.encounter_id = c.id AND NOT d.no_charge AND {NOT_BILLED}
"""


def waiting(conn, *, term: Optional[str] = None, clinic: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    """Outpatient visits with something to bill: drugs, tests, scans, procedures, clinic services and vaccines on no bill
    yet, a visit sent to billing with none, or one that came for a test, medicine or vaccine nobody has chosen yet."""
    params: Dict[str, Any] = {"n": limit}
    extra = ""
    if (term or "").strip():
        params["bill"] = f"%{term.strip()}%"
        extra += f" AND ({patient_words(term.strip(), params)} OR e.queue_number ILIKE %(bill)s)"
    if clinic in CLINICS:
        extra += f" AND {clinic_sql(clinic)}"
    rows = q(conn, f"""
        WITH cand AS (
            SELECT e.id, e.patient_id, e.queue_number, e.department, e.chief_complaint, e.status, e.created_at, e.visit_purpose, e.clinic_specialty,
                   e.payer_type, e.pay_after_care_at IS NOT NULL AS pay_after_care, p.mrn AS patient_mrn, trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name
              FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
             WHERE e.external_source IS NULL AND e.charges_voided_at IS NULL AND e.created_at > now() - interval '30 days'
               AND coalesce(e.encounter_type, 'outpatient') = 'outpatient' AND e.bed_id IS NULL
               AND coalesce(e.status, '') NOT IN ('cancelled', 'removed') {extra}
               -- a patient on monthly billing is on that list, with the whole month
               AND (COALESCE(e.payer_type, '') IN ('hmo', 'staff') OR NOT EXISTS (SELECT 1 FROM royan_monthly_accounts m WHERE m.patient_id = e.patient_id AND m.active))
        )
        SELECT c.*, o.n AS unbilled_orders, o.names AS waiting_for FROM cand c
        CROSS JOIN LATERAL (SELECT count(*) AS n, array_agg(w.name) AS names FROM ({ORDERS_NOT_BILLED}) w) o
         WHERE o.n > 0
            OR (c.status = 'billing_pending' AND NOT EXISTS (SELECT 1 FROM royan_billing b WHERE b.encounter_id = c.id))
            -- a lab / scan-only visit with nothing chosen yet: the cashier picks the tests (11 Dec 2026)
            OR (c.visit_purpose IN ('lab', 'scan', 'investigation', 'pharmacy') AND c.status <> 'discharged'
                AND NOT EXISTS (SELECT 1 FROM royan_billing b WHERE b.encounter_id = c.id))
            -- an immunisation visit with no vaccine chosen: the patient pays for the vaccine, then is given it (17 Dec 2026)
            OR (c.visit_purpose = 'immunisation' AND c.status <> 'discharged'
                AND NOT EXISTS (SELECT 1 FROM royan_immunisation d WHERE d.encounter_id = c.id)
                AND NOT EXISTS (SELECT 1 FROM royan_bill_items bi JOIN royan_billing b ON b.id = bi.billing_id
                                WHERE b.encounter_id = c.id AND b.status <> 'void' AND bi.category IN ('immunisation', 'pharmacy')))
         ORDER BY c.created_at DESC LIMIT %(n)s""", params)
    for r in rows:
        r["seen_at"] = where_seen(r)
        if r["visit_purpose"] == "immunisation" and not r["unbilled_orders"]:       # what the baby is due, for the cashier to start from
            from src.services.vaccines import due_for
            r["vaccines_due"] = due_for(conn, r["patient_id"])
        r["waiting_for"] = [x for x in (r["waiting_for"] or []) if x]
    _pays_privately(conn, rows, "id")
    return rows


# ── What a clinic did for the patient ─────────────────────────────────────────────────────────────────────────────────
def visit_services(conn, encounter_id: int) -> List[Dict[str, Any]]:
    """The services put on this visit from the price list, and where each stands: not billed, to pay, paid or on the HMO bill."""
    rows = q(conn, """
        SELECT l.id, l.service_id, l.description, l.category, l.quantity, l.unit_price, l.patient_pays, l.done_at, l.done_by, l.charged_at,
               b.id AS bill_id, b.bill_number, b.status AS bill_status, b.released_at, i.payer_type
        FROM royan_inpatient_bill_lines l
        LEFT JOIN royan_bill_items i ON i.source = 'inpatient_line' AND i.source_id = l.id::text
        LEFT JOIN royan_billing b ON b.id = i.billing_id AND b.status <> 'void'
        WHERE l.encounter_id = %s ORDER BY l.charged_at, l.id""", (encounter_id,))
    for r in rows:
        r["state"] = "not_billed" if not r["bill_id"] else "paid" if r["bill_status"] in ("paid", "waived") else \
            "covered" if (r["payer_type"] or "private") != "private" else "released" if r["released_at"] else "to_pay"
    return rows


def add_services(conn, encounter_id: int, services: List[Dict[str, Any]], actor: str) -> List[int]:
    """Put price-list services on the visit, at the list price (the payer's price is applied when they are billed) or at the
    price typed for this patient (client, 21 Dec 2026), which stays as typed and is said on the line."""
    enc = q1(conn, "SELECT id, patient_id FROM royan_encounters WHERE id = %s", (encounter_id,))
    if not enc:
        raise LookupError("Visit not found")
    found = {r["id"]: r for r in q(conn, """SELECT id, name, category, base_price FROM royan_service_catalog
                                            WHERE id = ANY(%s) AND COALESCE(is_active, true)""", ([s["service_id"] for s in services],))}
    missing = [s["service_id"] for s in services if s["service_id"] not in found]
    if missing:
        raise LookupError("That service is not on the price list")
    out = []
    for s in services:
        f, n = found[s["service_id"]], float(s.get("quantity") or 1)
        listed = float(f["base_price"] or 0)
        price = listed if s.get("unit_price") is None else float(s["unit_price"])
        changed = f"List price ₦{listed:,.0f}" if listed and round(price, 2) != round(listed, 2) else None
        # "OXYGEN CONSUMPTION (PER DAY) - 6 hours", "UROLOGIST CONSULTATION FIRST VISIT - Dr Example": the invoice says it
        name = " - ".join(x for x in (" ".join(f["name"].split()), " ".join((s.get("detail") or "").split())) if x)
        notes = ". ".join(x for x in (s.get("asked_by") and f"Asked by {' '.join(s['asked_by'].split())}", changed, s.get("notes")) if x) or None
        out.append(q1(conn, """INSERT INTO royan_inpatient_bill_lines (encounter_id, patient_id, description, category, quantity, unit_price, total,
                                                                       service_id, patient_pays, added_by, notes, charged_at)
                               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                                       CASE WHEN %s::date IS NULL OR %s::date >= (now() AT TIME ZONE 'Africa/Lagos')::date THEN now()
                                            ELSE (%s::date + time '12:00') AT TIME ZONE 'Africa/Lagos' END) RETURNING id""",
                      (encounter_id, enc["patient_id"], name, f["category"] or "misc", n, price, round(n * price, 2),
                       f["id"], bool(s.get("patient_pays")), actor, notes, s.get("used_on"), s.get("used_on"), s.get("used_on")))["id"])
    return out
