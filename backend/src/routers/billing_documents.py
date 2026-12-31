"""The bill's printed documents: the invoice (the hospital's form, and the full breakdown), and the HMO claims form.

Moved unchanged out of billing_hospital.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; billing_hospital re-exports everything here, so imports from it keep working."""
from __future__ import annotations

import datetime as dt
from fastapi import Depends, HTTPException, Query
from typing import Optional

from src.constants import TABLE_BILLING, TABLE_BILL_ITEMS, TABLE_ENCOUNTERS, TABLE_PATIENTS, TABLE_PAYMENTS
from src.db import db
from src.middleware import verify_jwt
from src.services import companies as _companies
from src.services.amount_in_words import naira_in_words

from src.routers.billing_hospital import _bill_with_amounts, _encounter_admitted, _get_bill, _num, _quotes_for_bill, logger, router  # noqa: F401


SIGNATORY_KEYS = {"signatory_bill_manager": "Bill Manager", "signatory_med_supdt": "Med. Supdt.",
                  "signatory_authorised": "Authorised Signatory"}


def _people(ids: list) -> dict:
    """Staff credentials (name, designation, staff number) for user ids / emails / staff ids, for printed documents.
    Until signatures are on file, the person's name and role stand in for them."""
    ids = [str(i) for i in ids if i and str(i) not in ("system", "None")]
    if not ids:
        return {}
    from src.fin.db import q as _q, tx as _tx
    out: dict = {}
    with _tx() as conn:
        users = {str(r["id"]): r for r in _q(conn, """SELECT id, email, roles FROM royan_users
                                                     WHERE id::text = ANY(%s) OR email = ANY(%s)""", (ids, ids))}
        staff = _q(conn, """SELECT id, user_id, email, full_name, designation, role, staff_number,
                                   show_name_on_documents FROM royan_staff
                            WHERE id::text = ANY(%s) OR user_id::text = ANY(%s) OR (email IS NOT NULL AND email = ANY(%s))""",
                   (ids, ids, ids + [u["email"] for u in users.values() if u.get("email")]))
    for i in ids:
        u = users.get(i) or next((x for x in users.values() if x.get("email") == i), None)
        # their own record: by staff id or login first, by email only when no record carries the login, so that two people
        # on one email never print with each other's signature (client, 17 Dec 2026)
        st = next((x for x in staff if str(x["id"]) == i or str(x.get("user_id") or "") == (str(u["id"]) if u else i)), None) \
            or next((x for x in staff if u and not x.get("user_id") and x.get("email") and x["email"] == u.get("email")), None)
        if not st and not u:
            out[i] = {"name": i, "title": None, "staff_number": None}
            continue
        role = ((u or {}).get("roles") or [None])[0] if u else None
        out[i] = {"name": (st or {}).get("full_name") or (u or {}).get("email") or i,
                  "title": (st or {}).get("designation") or (st or {}).get("role") or (role or "").replace("_", " ").title() or None,
                  "staff_number": (st or {}).get("staff_number"),
                  # the person's choice (My signature): signature and role always print, the name only if they want
                  "show_name": (st or {}).get("show_name_on_documents") is not False,
                  "staff_id": str(st["id"]) if st else None}
    try:
        from src.services.signatures import signatures_for
        sigs = signatures_for(p.get("staff_id") for p in out.values())
    except Exception:
        sigs = {}
    for p in out.values():
        p["signature"] = sigs.get(p.pop("staff_id", None) or "")
    return out


def _patient_receipt_signature(p: dict):
    """The patient's signature on a receipt, inline (an <img> cannot send the token the image route needs)."""
    if not p.get("patient_signature_url"):
        return None
    try:
        from src.signatures import signature_data_url
        return signature_data_url(p["patient_signature_url"])
    except Exception:
        return None


def _signatories(bill: dict, payments: list, people: dict) -> dict:
    """Who signs Royan's invoice: the Bill Manager (set in billing settings, else whoever raised the bill), the
    Cashier (who took the latest payment), the Med. Supdt. and the Authorised Signatory (set in billing settings)."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        cfg = {r["key"]: r["value"] for r in _q(conn, "SELECT key, value FROM royan_billing_settings WHERE key = ANY(%s)",
                                               (list(SIGNATORY_KEYS),))}
    def named(key):
        v = (cfg.get(key) or "").strip()
        if not v:
            return None
        name, _, title = v.partition(",")
        return {"name": name.strip(), "title": title.strip() or SIGNATORY_KEYS[key], "staff_number": None}
    live = [p for p in payments if (p.get("status") or "posted") != "void"]
    cashier = people.get(str(live[-1].get("received_by") or "")) if live else None
    billing = named("signatory_bill_manager") or people.get(str(bill.get("billed_by") or ""))
    # Until the Medical Superintendent and the authorised signatory are named in billing settings, whoever handled
    # the billing signs for them (decided Oct 2026).
    return {"bill_manager": billing, "cashier": cashier,
            "med_supdt": named("signatory_med_supdt") or billing,
            "authorised": named("signatory_authorised") or billing}


# where each kind of bill line came from: its table, when it was used, and (drugs) how it is taken and its unit
_LINE_FROM = {
    "lab_order": "SELECT id, ordered_at AS at FROM royan_lab_orders WHERE id = ANY(%s)",
    "radiology_order": "SELECT id, ordered_at AS at FROM royan_radiology_orders WHERE id = ANY(%s)",
    "inpatient_line": "SELECT id, charged_at AS at FROM royan_inpatient_bill_lines WHERE id = ANY(%s)",
    "prescription": "SELECT id, COALESCE(dispensed_at, prescribed_at) AS at, unit, dosage, frequency FROM royan_prescriptions WHERE id = ANY(%s)",
    "rx_issue": """SELECT d.id, d.dispensed_at AS at, COALESCE(d.unit, p.unit) AS unit, p.dosage, p.frequency
                   FROM royan_dispensing d LEFT JOIN royan_prescriptions p ON p.id = d.prescription_id WHERE d.id = ANY(%s)""",
}


def _explain_lines(items: list[dict]) -> list[dict]:
    """Each line of the invoice with when it was used and, for a drug, its unit and how it is taken: the patient checks
    what they are charged for (client, 17 Dec 2026)."""
    from src.fin.db import q as _q, tx as _tx
    from src.services.stay_services import heading
    keys: dict[str, list[int]] = {}
    for i in items:
        if i.get("source") in _LINE_FROM and str(i.get("source_id") or "").isdigit():
            keys.setdefault(i["source"], []).append(int(i["source_id"]))
    found: dict[tuple, dict] = {}
    if keys:
        with _tx() as conn:
            for source, ids in keys.items():
                found.update({(source, str(r["id"])): r for r in _q(conn, _LINE_FROM[source], (ids,))})
    out, nights_before = [], {}
    lagos = dt.timezone(dt.timedelta(hours=1))
    for i in items:
        r = found.get((i.get("source"), str(i.get("source_id")))) or {}
        # A room's nights print as the dates they cover, "Ground Floor (04/12/2026-06/12/2026)" (client's invoice, 24 Dec 2026)
        room_key = str(i.get("source_id") or "").split(":")
        if i.get("source") == "room_nights" and len(room_key) > 2 and room_key[2].isdigit() and ":void" not in str(i.get("source_id")):
            key, n = ":".join(room_key[:3]), int(round(_num(i.get("quantity"))))
            first = dt.datetime.fromtimestamp(int(room_key[2]), lagos).date() + dt.timedelta(days=nights_before.get(key, 0))
            nights_before[key] = nights_before.get(key, 0) + n
            i = {**i, "room_key": key, "night_from": first.isoformat(), "night_to": (first + dt.timedelta(days=max(n, 1) - 1)).isoformat()}
        at, room = r.get("at") or i.get("created_at"), str(i.get("source_id") or "").split(":")
        if i.get("source") == "room_nights" and len(room) > 2 and room[2].isdigit():
            at = dt.datetime.fromtimestamp(int(room[2]), dt.timezone.utc)      # the night they came into the bed
        how = [x for x in (r.get("dosage"), r.get("frequency")) if x and str(x).strip().lower() not in ("as directed", "-", "n/a")]
        own = heading(i)         # nursing, meals and oxygen stand under their own headings
        out.append({**i, "heading": own[1] if own else None, "used_at": at.isoformat() if hasattr(at, "isoformat") else at, "unit": r.get("unit"), "how": ", ".join(dict.fromkeys(how)) or None})
    return out


_BILL_SUMS = (("consultation_fee", "consultation", None), ("ward_charges", "ward", None), ("lab_charges", "lab", None), ("pharmacy_charges", "pharmacy", None),
              ("procedure_charges", "procedure", None), ("miscellaneous", "misc", "Hospital Services"))


def _lines_from_sums(bill: dict) -> list[dict]:
    """A bill of the old system has no items, only a sum for each kind of charge: those are its lines on the invoice."""
    return [{"description": heading or f"{category.capitalize()} charges", "heading": heading, "category": category, "quantity": 1, "unit_price": _num(bill.get(column)),
             "gross_amount": _num(bill.get(column)), "covered_amount": 0.0, "patient_amount": _num(bill.get(column)), "used_at": bill.get("billed_at")}
            for column, category, heading in _BILL_SUMS if _num(bill.get(column)) > 0]


def _returns_on_invoice(bill_ids: list[int]) -> list[dict]:
    """Drugs brought back to the pharmacy that came off these bills (client's invoice, 24 Dec 2026: "Pharmacy Return Charges").
    Only what the bill was reduced by: a drug returned after its bill was paid keeps its amount and is refunded at the cashier."""
    from src.fin.db import q as _q, tx as _tx
    with _tx() as conn:
        rows = _q(conn, """SELECT d.drug_name, SUM(r.quantity_returned) AS quantity, MAX(i.unit_price) AS unit_price, max(r.processed_at) AS at
                           FROM royan_sales_returns r JOIN royan_dispensing d ON d.id = r.dispensing_id
                           JOIN royan_bill_items i ON i.source = 'prescription' AND i.source_id = d.prescription_id::text
                           WHERE i.billing_id = ANY(%s) AND i.description NOT LIKE '%%returned)'
                           GROUP BY d.prescription_id, d.drug_name ORDER BY 4""", (bill_ids,))
    return [{"description": r["drug_name"], "quantity": float(r["quantity"]), "unit_price": float(r["unit_price"] or 0),
             "amount": round(float(r["quantity"]) * float(r["unit_price"] or 0), 2), "at": r["at"].isoformat() if r["at"] else None} for r in rows]


def _card_on_invoice(bill: dict, payments: list[dict]) -> Optional[dict]:
    """The patient's card beside the bill (client, 19 Dec 2026): what is on it now and what these bills took from it.
    None when there is nothing to say, or the bill is Scancare's (the card is for the hospital)."""
    from src.services import companies
    if not companies.has(bill.get("entity"), "patient_card") or not bill.get("patient_id"):
        return None
    from src.fin import wallet as _wallet
    from src.fin.context import resolve_entity as _resolve_entity
    from src.fin.db import tx as _tx
    try:
        with _tx() as conn:
            now = float(_wallet.balance(conn, _resolve_entity(conn, None), bill["patient_id"]))
    except Exception as exc:
        logger.warning("Card balance not read for the invoice: %s", exc)
        return None
    used = round(sum(_num(p.get("amount")) for p in payments if p.get("payment_method") == "wallet" and (p.get("status") or "posted") != "void"), 2)
    return {"before": round(now + used, 2), "used": used, "now": round(now, 2)} if now > 0 or used > 0 else None


@router.get("/bills/{bill_id}/invoice")
def get_bill_invoice(bill_id: int, visit: bool = Query(False, description="every bill of the visit on one invoice"),
                     so_far: bool = Query(True, description="a stay: with what was used since the last bill. A receipt is for what was billed"),
                     user=Depends(verify_jwt)):
    """Single-call aggregate powering the printable invoice view — everything
    the print layout needs in one request rather than the frontend stitching
    together bill + patient + encounter + payments itself."""
    bill = _bill_with_amounts(_get_bill(bill_id))
    ids, each = [bill_id], [bill]

    patient = db.table(TABLE_PATIENTS).select("*").eq("id", bill.get("patient_id")).limit(1).execute()
    patient_row = patient.data[0] if patient.data else {}

    encounter_row: dict = {}
    before: list[dict] = []
    admitted = False
    open_items: list[dict] = []
    if bill.get("encounter_id"):
        encounter = db.table(TABLE_ENCOUNTERS).select("*").eq("id", bill["encounter_id"]).limit(1).execute()
        if encounter.data:
            encounter_row = encounter.data[0]
            admitted = _encounter_admitted(encounter_row)
    # A stay prints whole: every bill of this company on it, not only the one that was opened (client, 17 Dec 2026). So does
    # an outpatient visit when its one invoice is asked for (client, 18 Dec 2026).
    # A month's bill is an invoice by itself: it holds several visits.
    if (admitted or (visit and not bill.get("monthly_bill_at"))) and bill.get("encounter_id") and bill.get("status") != "void":
        all_of = [_bill_with_amounts(b) for b in db.table(TABLE_BILLING).select("*").eq("encounter_id", bill["encounter_id"])
                  .eq("entity", bill.get("entity") or _companies.main_code()).order("id").execute().data or [] if b.get("status") != "void"]
        if admitted and _companies.get(bill.get("entity"))["is_main"]:
            # and what was billed during the stay on another visit of the patient's or on none, paid or not: one invoice
            # for the stay, with every payment on it, so the balance is the stay's (client, 31 Dec 2026)
            try:
                from src.fin.db import tx as _tx
                from src.services.stay_visit import bills_of_stay
                with _tx() as conn:
                    extra = [int(b["id"]) for b in bills_of_stay(conn, int(bill["encounter_id"]))]
                if extra:
                    all_of += [_bill_with_amounts(b) for b in db.table(TABLE_BILLING).select("*").in_("id", extra).order("id").execute().data or []]
            except Exception as exc:
                logger.warning("Other bills of the stay of bill %s not read for the invoice: %s", bill_id, exc)
            # what was paid at OPD before the admission prints apart, not in the stay's charges (client, 31 Dec 2026: the
            # labs paid as an outpatient were counted again in the stay's lab charges)
            try:
                from src.fin.db import tx as _tx
                from src.services.stay_visit import paid_before_admission
                with _tx() as conn:
                    gone = paid_before_admission(conn, int(bill["encounter_id"]), [int(b["id"]) for b in all_of])
                if gone and any(int(b["id"]) not in gone for b in all_of):
                    before = [b for b in all_of if int(b["id"]) in gone]
                    all_of = [b for b in all_of if int(b["id"]) not in gone]
            except Exception as exc:
                logger.warning("Bills paid before the admission of bill %s not read: %s", bill_id, exc)
        if len(all_of) > 1 or (all_of and all_of[0]["id"] != bill["id"]):
            base = next((b for b in all_of if b["id"] == bill["id"]), all_of[0])
            ids, each = [b["id"] for b in all_of], all_of
            bill = {**base, "bill_number": ", ".join(b["bill_number"] for b in all_of),
                    **{k: round(sum(_num(b.get(k)) for b in all_of), 2)
                       for k in ("total_amount", "discount", "hmo_covered", "patient_balance", "patient_due", "amount_paid", "outstanding")}}
        if admitted and so_far and not encounter_row.get("external_source"):      # a stay of the old system is closed: its bill is as it was
            # What the stay has used since is on the same invoice, under the same headings and in the one total (client, 19 Dec
            # 2026: two totals, and the balance left the bed and the nursing out). It is billed when the money is taken.
            from src.services import stay_billing
            since = stay_billing.open_items(int(bill["encounter_id"]), bill.get("entity") or _companies.main_code())
            quotes = _quotes_for_bill(int(bill["encounter_id"]), int(bill["patient_id"]), since) if since else []
            open_items = [{**i, **{k: quote[k] for k in ("gross_amount", "covered_amount", "patient_amount")}} for i, quote in zip(since, quotes)]
            gross, covered, own = (round(sum(_num(i[k]) for i in open_items), 2) for k in ("gross_amount", "covered_amount", "patient_amount"))
            bill = {**bill, "total_amount": round(_num(bill.get("total_amount")) + gross, 2), "hmo_covered": round(_num(bill.get("hmo_covered")) + covered, 2),
                    **{k: round(_num(bill.get(k)) + own, 2) for k in ("patient_balance", "patient_due", "outstanding")}}
    items = db.table(TABLE_BILL_ITEMS).select("*").in_("billing_id", ids).order("id").execute()
    payments = db.table(TABLE_PAYMENTS).select("*").in_("billing_id", ids).order("received_at").execute()

    people = _people([bill.get("billed_by")] + [p.get("received_by") for p in (payments.data or [])])
    itemised = {i["billing_id"] for i in items.data or []}
    plain = [line for b in each if b["id"] not in itemised for line in _lines_from_sums(b)]
    card, stay_paid = _card_on_invoice(bill, payments.data or []), None
    if admitted and so_far and not encounter_row.get("external_source") and bill.get("status") != "void" and _companies.get(bill.get("entity"))["is_main"]:   # the ward is the main company's
        from src.services import stay_billing
        stay_paid = stay_billing.paid_on_stay(int(bill["encounter_id"]), payments.data or [], (card or {}).get("now") or 0.0, _num(bill.get("outstanding")))
    stay = None
    if admitted and bill.get("encounter_id"):
        from src.fin.db import tx as _tx
        from src.services import stay_billing
        with _tx() as conn:
            came = stay_billing.came_in(conn, int(bill["encounter_id"]))
        stay = {"from": came.isoformat() if came else None, "to": str(encounter_row.get("discharge_at") or "") or None}
    try:
        returns = _returns_on_invoice(ids)
    except Exception as exc:
        logger.warning("Returns not read for the invoice: %s", exc)
        returns = []
    before_admission = None
    if before:
        lines = db.table(TABLE_BILL_ITEMS).select("*").in_("billing_id", [b["id"] for b in before]).order("id").execute().data or []
        before_admission = {"bills": [b["bill_number"] for b in before], "items": _explain_lines(lines),
                            "total": round(sum(_num(b.get("patient_balance")) for b in before), 2),
                            "hmo_covered": round(sum(_num(b.get("hmo_covered")) for b in before), 2),
                            "paid": round(sum(_num(b.get("amount_paid")) for b in before), 2)}
    return {
        "stay": stay,
        "before_admission": before_admission,
        "returns": returns,
        "bill": bill,
        "stay_paid": stay_paid,
        "items": [*_explain_lines([*(items.data or []), *open_items]), *plain],
        "payments": payments.data or [],
        "card": card,
        "patient": patient_row,
        "encounter": {**encounter_row, "admitted": admitted} if encounter_row else None,
        "not_billed": round(sum(_num(i["gross_amount"]) for i in open_items), 2),      # of the total, what is on no bill yet
        "amount_in_words": naira_in_words(bill.get("patient_due") or 0.0),
        # Royan's printed invoice / receipt: who the patient saw, which company the bill belongs to (Royan or
        # Scancare), and each receipt's amount in words ("Received with thanks from ... the sum of ...").
        "company": bill.get("entity") or _companies.main_code(),
        "doctor": (encounter_row or {}).get("consulting_doctor"),
        # paid in more than one way: the one receipt says the whole sum in words
        "receipts": [{**p, "amount_in_words": naira_in_words(sum(_num(x.get("amount")) for x in _paid_with(p, payments.data or []))),
                      "received_by_person": people.get(str(p.get("received_by") or "")),
                      "patient_signature": _patient_receipt_signature(p)} for p in (payments.data or [])],
        "signatories": _signatories(bill, payments.data or [], people),
    }


def _paid_with(p: dict, payments: list) -> list:
    """The payments that print on one receipt with this one (part cash, part POS); itself when it stands alone."""
    if not p.get("paid_with") or (p.get("status") or "posted") == "void":
        return [p]
    return [x for x in payments if x.get("paid_with") == p["paid_with"] and (x.get("status") or "posted") != "void"]


def visit_diagnoses(conn, encounter_id: int) -> list[dict]:
    """The visit's diagnoses: the coded diagnosis list, else the ICD-10 codes on the doctor's notes (the SOAP note
    keeps them there), described from the ICD-10 book - primary first."""
    from src.fin.db import q as _q
    rows = _q(conn, """SELECT icd_code, description, diagnosis_type FROM royan_clinical_diagnoses
                       WHERE encounter_id=%s ORDER BY diagnosed_at""", (encounter_id,))
    if rows:
        return rows
    codes: list[str] = []
    for n in _q(conn, """SELECT icd10_codes FROM royan_encounter_notes WHERE encounter_id=%s AND icd10_codes IS NOT NULL
                         ORDER BY created_at""", (encounter_id,)):
        for c in n["icd10_codes"] or []:
            if c and c not in codes:
                codes.append(c)
    if not codes:      # no code chosen: what the doctor wrote as the diagnosis (client, 17 Dec 2026)
        said = _written_diagnosis(conn, encounter_id)
        return [{"icd_code": "", "description": said, "diagnosis_type": "primary"}] if said else []
    named = {r["code"]: r["description"] for r in _q(conn, """
        SELECT DISTINCT ON (code) code, description FROM (
            SELECT icd_code AS code, description, 0 AS pref FROM royan_diagnosis_catalog WHERE icd_code = ANY(%s)
            UNION ALL SELECT code, description, 1 FROM royan_icd10_codes WHERE code = ANY(%s)) x
        ORDER BY code, pref""", (codes, codes))}
    return [{"icd_code": c, "description": named.get(c) or c, "diagnosis_type": "primary" if i == 0 else "secondary"}
            for i, c in enumerate(codes)]


def _written_diagnosis(conn, encounter_id: int) -> str:
    """The diagnosis as the doctor typed it: the visit's diagnosis box, else the assessment of the latest note."""
    import re as _re
    from src.fin.db import q1 as _q1
    row = _q1(conn, """SELECT COALESCE(NULLIF(trim(e.diagnosis_notes), ''), n.assessment) AS said FROM royan_encounters e
                        LEFT JOIN LATERAL (SELECT assessment FROM royan_encounter_notes WHERE encounter_id = e.id
                                           AND length(trim(COALESCE(assessment, ''))) > 2 ORDER BY created_at DESC LIMIT 1) n ON true
                        WHERE e.id = %s""", (encounter_id,)) or {}
    text = _re.sub(r"\b(Primary|Assessment|Diagnosis)\s*:\s*", "", _clean_text(row.get("said")), flags=_re.I).strip(" ,;")
    if text.lower() in ("same", "nil", "none", "no", "n/a"):
        return ""
    return text if len(text) <= 240 else text[:240].rsplit(" ", 1)[0] + "…"


def _clean_text(s) -> str:
    """Flatten the stored line-break escapes Hope left in free text ("\\r\\n", real CR/LF) to commas so a
    complaint or note reads on one line on the printed form instead of showing raw \\r\\n."""
    import re as _re
    s = _re.sub(r"<\s*/?\s*[a-zA-Z][^<>]{0,80}>", "\n", str(s or "")).replace("&nbsp;", " ").replace("&amp;", "&")      # notes typed in an editor
    for sep in ("\\r\\n", "\\n", "\\r", "\r\n", "\n", "\r"):
        s = s.replace(sep, ", ")
    while ", ," in s:
        s = s.replace(", ,", ",")
    s = " ".join(s.split())
    return _re.sub(r"(\s*,)+", ",", s).replace(".,", ".").strip(" ,")


def _clinical_summary(enc: dict, note: dict) -> Optional[str]:
    """Complaint, then the doctor's assessment and plan, from the visit's latest note."""
    def text(v):
        if isinstance(v, dict):
            v = "; ".join(str(x) for x in v.values() if x)
        return _clean_text(v) if v else ""
    parts = [enc.get("chief_complaint"), text(note.get("subjective")), text(note.get("assessment")), text(note.get("plan"))]
    out = " | ".join(p for p in (text(x) for x in parts) if p)
    return out[:800] or _clean_text(enc.get("notes")) or None


def _clinical_summary_parts(enc: dict, note: dict) -> list[dict]:
    """The claims form's clinical summary as short labelled lines (walkthrough, 8 Dec 2026: it printed as one mashed
    run of text): Complaint, History, Assessment, Plan - each trimmed, the SOAP labels and repeats taken out."""
    import re as _re

    def flat(v) -> str:
        if isinstance(v, dict):
            v = "; ".join(str(x) for x in v.values() if x)
        return _clean_text(v) if v else ""

    def strip_labels(t: str) -> str:
        # composeNotePayload writes "Chief complaint: ...", "Primary: ... [CODE]", "Orders: ..." - keep the content
        t = _re.sub(r"\b(Chief complaint|History of presenting complaint|HPC|Review of systems|General examination|"
                    r"Primary|Secondary|Assessment|Plan)\s*:\s*", "", t, flags=_re.I)
        t = _re.sub(r"\s*\[[A-Z0-9.]{3,8}\]", "", t)          # ICD codes are on the diagnosis line already
        return t.strip(" ,;")

    def short(t: str, n: int = 220) -> str:
        return t if len(t) <= n else t[:n].rsplit(" ", 1)[0] + "…"

    complaint = flat(enc.get("chief_complaint"))
    history = strip_labels(flat(note.get("subjective")))
    if complaint and history.lower().startswith(complaint.lower()):
        history = history[len(complaint):].strip(" ,;")
    assessment = strip_labels(flat(note.get("assessment")))
    plan = flat(note.get("plan"))
    plan = strip_labels(_re.split(r"\bOrders\s*:", plan, flags=_re.I)[0]) or strip_labels(plan)
    out = [{"label": k, "text": short(v)} for k, v in (("Complaint", complaint), ("History", history),
                                                        ("Assessment", assessment), ("Plan", plan)) if v]
    if not out and enc.get("notes"):
        out = [{"label": "Notes", "text": short(_clean_text(enc.get("notes")), 400)}]
    return out


# Hope's generic import placeholders — when a record carries one of these, the real name lives elsewhere
# (the dispensing row for a drug, the result parameters for a lab order) and we substitute it.
_GENERIC_RX = {"imported prescription", "imported medication", "prescription", "medication", "drug"}
_GENERIC_LAB = {"imported lab order", "lab order", "lab test", "laboratory", "investigation"}
_GENERIC_RADIOLOGY = {"imported radiology order", "imported scan", "radiology order", "imaging", "scan"}


def visit_encounters(conn, enc: dict) -> list[dict]:
    """Every record of the visit this encounter belongs to, the consultation first. Hope's import made a separate record
    for the OPD, billing, pharmacy and lab of one visit: all of the patient's imported records of that day are one visit
    (as in GET /clinical/patients/{id}/visits). An encounter opened in Synbot is a whole visit by itself."""
    from src.fin.db import q as _q
    if not enc.get("external_source"):
        return [enc]
    return _q(conn, """SELECT * FROM royan_encounters
                       WHERE patient_id = %s AND external_source IS NOT NULL AND COALESCE(status, '') <> 'removed'
                         AND (created_at AT TIME ZONE 'UTC')::date = (%s::timestamptz AT TIME ZONE 'UTC')::date
                       ORDER BY (department IN ('Billing & Finance', 'Pharmacy', 'Laboratory & Diagnostics')), created_at, id""",
              (enc["patient_id"], enc["created_at"])) or [enc]


_HOPE_GROUP = {"CONSULTATION": "consultation", "LABORATORY": "investigations", "RADIOLOGY": "investigations", "ROOMTARIFF": "admission",
               "SURGERY": "procedures", "OPERATION THEATER CHARGE": "procedures", "ANAESTHESIA": "procedures"}


def hope_charges(conn, enc: dict) -> dict:
    """What Hope billed on the day of an imported visit, as claims-form lines at the prices charged: who paid
    (payer, payer_type), the lines by section, and the pharmacy total. Charges the patient paid for privately on a day the
    HMO was also billed are left off the claim. Empty when Hope billed nothing that day."""
    from src.fin.db import q as _q
    rows = _q(conn, """SELECT c.source, c.service, c.category, c.quantity, c.gross - c.discount AS amount, y.name AS payer, y.payer_type, y.hmo_id
                       FROM fin_hope_charges c LEFT JOIN fin_hope_payers y ON y.tariff_id = c.payer_tariff_id
                       WHERE c.patient_id = %s AND c.charge_date = (%s::timestamptz AT TIME ZONE 'UTC')::date ORDER BY c.source, c.id""",
              (enc["patient_id"], enc["created_at"]))
    claimed = [r for r in rows if r["payer_type"] not in (None, "PRIVATE", "INTERNAL")]
    private = [r for r in rows if r not in claimed] if claimed else []
    use = claimed or rows
    out: dict = {"payer": claimed[0]["payer"] if claimed else None, "payer_type": claimed[0]["payer_type"] if claimed else ("PRIVATE" if rows else None),
                 "hmo_id": claimed[0]["hmo_id"] if claimed else None, "pharmacy": 0.0, "lines": {},
                 "total": round(sum(float(r["amount"] or 0) for r in use), 2),
                 "private": [{"description": r["service"], "cost": float(r["amount"] or 0)} for r in private]}
    for r in use:
        if r["source"] == "PHARMACY":
            out["pharmacy"] = round(out["pharmacy"] + float(r["amount"] or 0), 2)
            continue
        name = (r["service"] or "Service").strip()
        group = "admission" if r["source"] == "WARD" or "admission" in name.lower() else _HOPE_GROUP.get((r["category"] or "").strip().upper(), "other")
        n = float(r["quantity"] or 1)
        out["lines"].setdefault(group, []).append({"description": f"{name} x {n:g}" if n != 1 else name, "cost": float(r["amount"] or 0)})
    return out


def _claims_form_core(conn, *, patient_id, enc, company, bill_ids, bill_number, hmo_id, ids=None, charges=None):
    """Build the HMO claims-form payload for a visit. Keyed on whatever bills belong to the encounter
    (bill_ids may be empty for a pre-go-live visit with no itemised bill): the header, diagnoses, meds and
    signature still render, the service lines are simply empty.

    ids: every record of the visit (visit_encounters), so consultation, tests, drugs and the rest are on one form.
    charges: what Hope billed that day (hope_charges), for an imported visit, which has no itemised bill."""
    ids = ids or ([enc["id"]] if enc else [-1])
    from src.fin.db import q as _q, q1 as _q1
    patient = _q1(conn, "SELECT * FROM royan_patients WHERE id=%s", (patient_id,)) or {}
    ins = _q1(conn, """SELECT i.membership_id, h.name FROM royan_patient_insurance i LEFT JOIN royan_hmos h ON h.id=i.hmo_id
                       WHERE i.patient_id=%s AND i.status='active' ORDER BY i.is_primary DESC, i.id LIMIT 1""",
              (patient_id,)) or {}
    hmo = None
    if hmo_id:
        hmo = _q1(conn, "SELECT name FROM royan_hmos WHERE id::text=%s::text", (hmo_id,))
    if True:
        all_items = _q(conn, """SELECT description, category, quantity, unit_price, gross_amount, covered_amount, patient_amount,
                                       source, source_id, hmo_decision, hmo_approval_code
                                FROM royan_bill_items WHERE billing_id = ANY(%s) ORDER BY id""", (bill_ids or [-1],))
        # services the HMO team marked not covered are the patient's, not the HMO's: they stay off the claim
        items = [i for i in all_items if i.get("hmo_decision") != "not_covered"]
        not_covered = [i for i in all_items if i.get("hmo_decision") == "not_covered"]
        diagnoses, seen = [], set()
        for d in (d for i in ids for d in visit_diagnoses(conn, i)) if enc else ():
            k = (d.get("icd_code") or d.get("description") or "").lower()
            if k not in seen:
                seen.add(k)
                diagnoses.append(d)
        note = _q1(conn, """SELECT subjective, assessment, plan FROM royan_encounter_notes WHERE encounter_id = ANY(%s)
                            ORDER BY (COALESCE(subjective, assessment, plan) IS NULL), (signed_at IS NULL), created_at DESC LIMIT 1""", (ids,)) if enc else None
        # An imported prescription holds every drug of that pharmacy bill as its own dispensing row: all are listed
        # (only the last one used to be). In Synbot each drug is its own prescription and the latest issue is the one shown.
        meds = _q(conn, """SELECT p.id, p.external_source, p.drug_name, p.dosage, p.frequency, p.duration, p.quantity,
                                  d.drug_name AS dispensed_name, d.quantity_dispensed, d.total_cost, CASE WHEN COALESCE(trim(d.collected_by), '') = '' THEN d.signature_url END AS signature_url, d.dispensed_at,
                                  d.dispensed_by, p.status
                           FROM royan_prescriptions p LEFT JOIN LATERAL (
                               SELECT * FROM royan_dispensing x WHERE x.prescription_id=p.id AND x.quantity_dispensed > 0 ORDER BY x.dispensed_at DESC, x.id
                               LIMIT CASE WHEN p.external_source IS NULL THEN 1 END) d ON true
                           WHERE p.encounter_id = ANY(%s) ORDER BY p.prescribed_at, d.id""", (ids,)) if enc else []
        claim = _q1(conn, """SELECT * FROM royan_insurance_claims WHERE billing_id = ANY(%s) ORDER BY id DESC LIMIT 1""", (bill_ids,))
    priced = {str(i["source_id"]): float(i["gross_amount"] or 0) for i in items if i.get("source") == "prescription"}
    excluded_rx = {str(i["source_id"]) for i in not_covered if i.get("source") == "prescription"}
    # Hope imported the prescription as the placeholder "Imported prescription" but the pharmacy recorded the real
    # drug when it dispensed it — use that so the claim reads CALAMINE LOTION, PARACETAMOL 500MG TAB, not a placeholder.
    def _drug_name(m):
        n = (m.get("drug_name") or "").strip()
        return m.get("dispensed_name") if (not n or n.lower() in _GENERIC_RX or m.get("external_source")) and m.get("dispensed_name") else (n or "Medication")
    def _dosage(m):
        parts = [x for x in (m.get("dosage"), m.get("frequency")) if x and str(x).strip()]
        return " ".join(dict.fromkeys(str(p).strip() for p in parts))  # "as directed" + "as directed" -> "as directed"
    medications = [{"name": _drug_name(m), "dosage": _dosage(m),
                    "duration": m.get("duration"), "quantity": m.get("quantity_dispensed") or m.get("quantity"),
                    "cost": priced.get(str(m["id"]), float(m.get("total_cost") or 0)), "dispensed": bool(m.get("dispensed_at"))}
                   for m in meds if str(m["id"]) not in excluded_rx
                   # a drug the pharmacy did not give (out of stock...) is not claimed (pharmacy meeting, Dec 2026)
                   and not (m.get("status") == "cancelled" and not m.get("dispensed_at"))]
    # who gave the drugs: the pharmacist's name prints on the form beside the patient's signature
    dispensers: list = []
    try:
        from src.services.clinical_shared import attach_staff_names
        given = [m for m in meds if m.get("dispensed_by") and m.get("dispensed_at")]
        attach_staff_names(given, {"dispensed_by": "dispensed_by_name"})
        dispensers = list(dict.fromkeys(m.get("dispensed_by_name") for m in given if m.get("dispensed_by_name")))
    except Exception:
        dispensers = []
    # the patient signs once for the visit (HMO desk or pharmacy pad); an older visit falls back to the drug-collection
    # signature, when the patient collected them (a nurse collecting for the ward signs for the drugs only). Embedded inline: the image route needs a token an <img> tag cannot send.
    from src.signatures import signature_data_url
    raw_signature = (enc or {}).get("claim_signature_url") or next((m["signature_url"] for m in meds if m.get("signature_url")), None)
    try:
        signature = signature_data_url(raw_signature)
    except OSError:
        signature = None

    def lines(*cats):
        return [{"description": i["description"], "cost": float(i["gross_amount"] or 0)} for i in items if (i.get("category") or "") in cats]

    # A migrated visit has no bill_items, but its lab and imaging orders live in the clinical tables. Pull the
    # investigations straight from there so a past HMO claim still lists what was actually done, priced from the
    # lab catalog where it can be matched (radiology lists by name). Only used when bill_items have none.
    clinical_invest: list[dict] = []
    if enc:
        for lo in _q(conn, """SELECT o.id, o.test_name, lc.base_price
                              FROM royan_lab_orders o LEFT JOIN royan_lab_catalog lc ON lc.id=o.catalog_id
                              WHERE o.encounter_id = ANY(%s) ORDER BY o.id""", (ids,)):
            name = (lo.get("test_name") or "").strip()
            # Hope imported the order as "Imported lab order" but the result rows name each parameter measured
            # (Wbc, Neutrophils, …) — list those so the claim shows what was actually tested.
            if not name or name.lower() in _GENERIC_LAB:
                params = _q(conn, """SELECT DISTINCT (result_data::jsonb)->>'parameter' AS p FROM royan_lab_results
                                     WHERE lab_order_id=%s AND (result_data::jsonb)->>'parameter' IS NOT NULL""", (lo["id"],))
                pnames = [p["p"] for p in params if p.get("p")]
                name = (", ".join(pnames[:8]) + ("…" if len(pnames) > 8 else "")) if pnames else "Laboratory investigation"
            clinical_invest.append({"description": name, "cost": float(lo.get("base_price") or 0)})
        for ro in _q(conn, """SELECT test_name, modality FROM royan_radiology_orders WHERE encounter_id = ANY(%s) ORDER BY id""", (ids,)):
            rname = (ro.get("test_name") or "").strip()
            if not rname or rname.lower() in _GENERIC_RADIOLOGY:
                rname = ro.get("modality") or "Imaging study"
            clinical_invest.append({"description": rname, "cost": 0.0})

    primary = [d for d in diagnoses if (d.get("diagnosis_type") or "").lower() in ("primary", "principal", "final", "")]
    others = [d for d in diagnoses if d not in primary[:1]]
    # No coded diagnosis on a migrated visit, but the doctor did record why the patient came. Show the presenting
    # complaint on the diagnosis line (clearly labelled, not passed off as a coded diagnosis) so the form is not blank.
    complaint = _clean_text((enc or {}).get("chief_complaint"))
    primary_dx = ", ".join(d["description"] or d["icd_code"] or "" for d in primary[:1])
    if not primary_dx and complaint:
        primary_dx = f"Presenting complaint: {complaint}"
    total = round(sum(float(i["gross_amount"] or 0) for i in items), 2)
    if not items:
        # Migrated visit: total what the claim actually lists (investigations + the drugs dispensed).
        total = round(sum(l["cost"] for l in clinical_invest) + sum(float(m.get("cost") or 0) for m in medications), 2)
    hope: dict = {}
    if not items and charges and charges["total"]:
        # What Hope charged that day, at the prices it charged: the claim for this visit.
        hope, total = charges["lines"], charges["total"]
        short_by = round(charges["pharmacy"] - sum(float(m.get("cost") or 0) for m in medications), 2)
        if short_by >= 1:   # billed by the pharmacy, but the drug itself is not on the imported record
            medications.append({"name": "Pharmacy, as billed" if medications else "Drugs, as billed by the pharmacy", "dosage": "", "duration": None,
                                "quantity": None, "cost": short_by, "dispensed": True})
        elif short_by <= -1:
            total = round(total - short_by, 2)
    born = patient.get("date_of_birth")
    age = None
    if born:
        today = dt.date.today()
        age = today.year - born.year - ((today.month, today.day) < (born.month, born.day))
    return {
        "company": company,
        "bill_number": bill_number,
        "hmo_name": (hmo or {}).get("name") or (charges or {}).get("payer") or (claim or {}).get("hmo_provider") or ins.get("name") or patient.get("hmo_provider"),
        "patient_name": " ".join(x for x in (patient.get("first_name"), patient.get("middle_name"), patient.get("last_name")) if x),
        "health_card_no": ins.get("membership_id") or (enc or {}).get("membership_id") or patient.get("hmo_id"),
        "mrn": patient.get("mrn"),
        "age": age,
        "sex": patient.get("gender"),
        "date_of_attendance": (enc or {}).get("created_at"),
        "primary_diagnosis": primary_dx,
        "differential_diagnosis": ", ".join(d["description"] or d["icd_code"] or "" for d in others),
        "consultation": lines("consultation", "registration") or hope.get("consultation", []),
        "investigations": lines("lab", "radiology", "imaging") or (hope.get("investigations", []) if hope else clinical_invest),
        "procedures": lines("procedure", "surgery", "theatre") or hope.get("procedures", []),
        "admission": lines("ward", "admission", "nursing") or hope.get("admission", []),
        "other": hope.get("other") or [l for l in lines(*{(i.get("category") or "") for i in items} - {
            "consultation", "registration", "lab", "radiology", "imaging", "procedure", "surgery", "theatre", "ward",
            "admission", "nursing", "pharmacy", "drug"})],
        "medications": medications,
        "dispensed_by": ", ".join(dispensers) or None,
        "total": total,
        "not_covered": [{"description": i["description"], "cost": float(i["gross_amount"] or 0)} for i in not_covered] or ((charges or {}).get("private") or [] if hope else []),
        "private_visit": bool(charges and not items and charges["payer_type"] == "PRIVATE"),
        "approval_codes": sorted({i["hmo_approval_code"] for i in items if i.get("hmo_approval_code")}),
        "authorisation_code": (claim or {}).get("authorisation_code"),
        "clinical_summary": _clinical_summary(enc or {}, note or {}),
        "clinical_summary_parts": _clinical_summary_parts(enc or {}, note or {}),
        "patient_signature_url": signature,
        "signed_at": (enc or {}).get("claim_signed_at"),
        "verified_at": (enc or {}).get("hmo_verified_at"),
        "verified_by": (enc or {}).get("hmo_verified_by"),
        **_hmo_officer((enc or {}).get("hmo_verified_by")),
        **_pharmacist_signature(enc or {}),
        "encounter_id": (enc or {}).get("id"),
    }


def _pharmacist_signature(enc: dict) -> dict:
    """The pharmacist who confirmed the claim, for the record: only the patient signs the form (client, 17 Dec 2026)."""
    p = _hmo_officer(enc.get("claim_pharmacist_signed_by"))
    title = p.get("officer_title")
    return {"pharmacist_signed_at": enc.get("claim_pharmacist_signed_at"), "pharmacist_name": p.get("officer_name"),
            "pharmacist_title": "Pharmacist" if title == "HMO Officer" else title}


_SERVICE_GROUPS = ("procedures", "investigations", "admission", "consultation", "other")


def _claimed_lines(f: dict) -> list:
    """What a claims form claims, to tell whether it changed: each drug (name, quantity, cost), each service, the total."""
    n = lambda v: round(float(v or 0), 2)   # noqa: E731
    return sorted([["drug", m.get("name") or "", n(m.get("quantity")) if str(m.get("quantity") or 0).replace(".", "", 1).isdigit() else 0,
                    n(m.get("cost"))] for m in f.get("medications") or []]
                  + [[g, i.get("description") or "", 1, n(i.get("cost"))] for g in _SERVICE_GROUPS for i in f.get(g) or []]) + [n(f.get("total"))]


def _with_signed_copy(conn, form: dict, as_signed: bool) -> dict:
    """Add what the patient signed: when, for how much, and whether the form changed since. as_signed returns that copy
    itself (with the pharmacist's and HMO officer's confirmations, which come after the patient's signature)."""
    from src.fin.db import q1 as _q1
    c = _q1(conn, "SELECT form, total, signed_at, signed_via FROM royan_claim_form_copies WHERE encounter_id=%s ORDER BY id DESC LIMIT 1",
            (form.get("encounter_id"),)) if form.get("encounter_id") else None
    if not c:
        if as_signed:
            raise HTTPException(status_code=404, detail="No signed copy is kept for this visit")
        return form
    info = {"signed_at": c["signed_at"], "total": float(c["total"] or 0), "via": c["signed_via"],
            "changed": _claimed_lines(c["form"]) != _claimed_lines(form), "shown": as_signed}
    if as_signed:
        later = {k: v for k, v in form.items() if k.startswith(("pharmacist_", "officer_", "verified_"))}
        form = {**{k: v for k, v in c["form"].items() if k not in ("officer_signature_url", "pharmacist_signature_url")}, **later}
    return {**form, "signed_copy": info}


def _hmo_officer(who: Optional[str]) -> dict:
    """Who confirmed the claim (HMO officer or pharmacist): their name and title, for the record. Nothing of theirs prints
    on the claims form (client, 17 Dec 2026)."""
    if not who:
        return {}
    if "@" not in str(who) and str(who).count("-") != 4:   # words ("Signed by the patient"), not a person's id
        return {"officer_name": who}
    try:
        col = "email" if "@" in str(who) else "user_id"
        st = (db.table("royan_staff").select("id,full_name,designation,role").eq(col, who).limit(1).execute().data or [None])[0]
        if not st:
            return {"officer_name": who}
        return {"officer_name": st.get("full_name") or who, "officer_title": st.get("designation") or "HMO Officer"}
    except Exception as exc:
        logger.warning("claim confirmer lookup failed: %s", exc)
        return {"officer_name": who}


@router.get("/bills/{bill_id}/claims-form")
def get_claims_form(bill_id: int, user=Depends(verify_jwt)):
    """Royan's HMO claims form for the visit on this bill: HMO, card number, diagnoses, investigations, consultation,
    admission, and the drugs dispensed with dosage, duration and cost - with the patient's signature taken at the
    pharmacy tablet. Everything billed for the visit (same company) is gathered, not only this bill."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    bill = _get_bill(bill_id)
    company = bill.get("entity") or _companies.main_code()
    with _tx() as conn:
        enc = _q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (bill["encounter_id"],)) if bill.get("encounter_id") else None
        bill_ids = [bill_id]
        if enc:
            bill_ids = [r["id"] for r in _q(conn, """SELECT id FROM royan_billing WHERE encounter_id=%s AND status <> 'void'
                                                      AND COALESCE(entity, royan_main_company())=%s""", (enc["id"], company))] or [bill_id]
        form = _claims_form_core(conn, patient_id=bill["patient_id"], enc=enc, company=company,
                                 bill_ids=bill_ids, bill_number=bill.get("bill_number"), hmo_id=bill.get("hmo_id"))
        return _with_signed_copy(conn, form, False)


@router.get("/encounters/{encounter_id}/claims-form")
def get_claims_form_for_encounter(encounter_id: int, as_signed: bool = False, user=Depends(verify_jwt)):
    """The same HMO claims form, reached from a visit (the HMO desk opens it by clicking a visit in the patient's
    side panel). Gathers every non-void bill on the encounter; a pre-go-live visit with no itemised bill still
    renders the header, diagnoses and any dispensed drugs so the desk can see what the visit was."""
    from src.fin.db import q as _q, q1 as _q1, tx as _tx
    with _tx() as conn:
        enc = _q1(conn, "SELECT * FROM royan_encounters WHERE id=%s", (encounter_id,))
        if not enc:
            raise HTTPException(status_code=404, detail=f"Encounter {encounter_id} not found")
        parts = visit_encounters(conn, enc)
        ids = [p["id"] for p in parts]
        charges = hope_charges(conn, enc) if enc.get("external_source") else None
        if encounter_id != ids[0]:   # opened from the visit's pharmacy or lab record: the form is the visit's
            signed = enc if enc.get("claim_signature_url") else {}
            enc = {**parts[0], **{k: v for k, v in signed.items() if k.startswith(("claim_", "hmo_verif"))}}
        bills = _q(conn, """SELECT id, bill_number, hmo_id, COALESCE(entity, royan_main_company()) AS entity FROM royan_billing
                            WHERE encounter_id = ANY(%s) AND status <> 'void' ORDER BY id""", (ids,))
        if bills:
            company = bills[0]["entity"]
            bill_ids = [b["id"] for b in bills]
            bill_number = bills[0].get("bill_number")
            hmo_id = bills[0].get("hmo_id")
        else:
            company, bill_ids, bill_number, hmo_id = _companies.main_code(), [], None, None
        if charges and charges["payer"]:
            hmo_id = None   # imported: the payer Hope billed, not whatever the summary bill carried
        form = _claims_form_core(conn, patient_id=enc["patient_id"], enc=enc, company=company,
                                 bill_ids=bill_ids, bill_number=bill_number, hmo_id=hmo_id, ids=ids, charges=charges)
        return _with_signed_copy(conn, form, as_signed)
