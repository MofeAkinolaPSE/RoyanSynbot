"""HMO month-end claims (client meeting, 22 Dec 2026).

"At the end of the month they submit to an HMO: we have seen 200 of your patients, these are the patients, these are
their bills" - put together by Roy instead of by hand at the HMO desk.

What is in a month: every bill raised in Roy that an HMO pays something of (not void, waived or written off), on a visit
attended that month (Lagos time; a bill without a visit goes by the day it was raised). Which HMO: the one the bill was
raised against, else the visit's payer, else the patient's active cover. Each company sends its own: Royan, Scancare,
Urology.

Mark as sent records a claim for each bill not claimed yet (royan_insurance_claims, status submitted), so Billing >
HMO Claims > Claims sent carries on from there (approved, paid, rejected). Take back removes the claims sent from here
for a month while the HMO has not answered them (still submitted): nothing is in the books until a claim is paid.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional

from src.fin.db import q, q1

ENTITIES = ("ROYAN", "SCANCARE", "UROLOGY")
COMPANY = {"ROYAN": "Royan Hospital", "SCANCARE": "Scancare", "UROLOGY": "Urology"}
TAG = "Month-end claim "          # + YYYY-MM at the start of the claim's notes: how Take back knows what was sent here
_AT = "COALESCE(e.created_at, b.billed_at)"

_BASE = f"""
    SELECT b.id, b.bill_number, b.patient_id, b.encounter_id, {_AT} AS at,
           COALESCE(b.hmo_covered, 0)::float AS hmo_share,
           GREATEST(COALESCE(b.subtotal, 0) - COALESCE(b.discount, 0) - COALESCE(b.hmo_covered, 0), 0)::float AS patient_share,
           COALESCE(b.hmo_id, CASE WHEN e.payer_type IN ('hmo', 'staff') THEN e.payer_hmo_id END, pi.hmo_id) AS hmo_id,
           e.claim_signed_at, COALESCE(pi.membership_id, e.membership_id) AS card,
           c.id AS claim_id, c.status AS claim_status, c.claim_amount::float AS sent_amount,
           c.approved_amount::float AS approved_amount
    FROM royan_billing b
    LEFT JOIN royan_encounters e ON e.id = b.encounter_id
    LEFT JOIN LATERAL (SELECT i.hmo_id, i.membership_id FROM royan_patient_insurance i
                       WHERE i.patient_id = b.patient_id AND i.status = 'active'
                       ORDER BY i.is_primary DESC, i.id LIMIT 1) pi ON true
    LEFT JOIN LATERAL (SELECT x.id, x.status, x.claim_amount, x.approved_amount FROM royan_insurance_claims x
                       WHERE x.billing_id = b.id AND x.status <> 'rejected' ORDER BY x.id DESC LIMIT 1) c ON true
    WHERE COALESCE(b.entity, 'ROYAN') = %(entity)s AND COALESCE(b.hmo_covered, 0) > 0 AND b.external_source IS NULL
      AND COALESCE(b.status, '') NOT IN ('void', 'cancelled', 'waived', 'written_off') AND b.voided_at IS NULL
      AND {_AT} >= (%(d1)s::date)::timestamp AT TIME ZONE 'Africa/Lagos'
      AND {_AT} < (%(d2)s::date)::timestamp AT TIME ZONE 'Africa/Lagos'"""


def month_range(month: str) -> tuple:
    try:
        y, m = (int(x) for x in (month or "").split("-"))
        start = dt.date(y, m, 1)
    except Exception:
        raise ValueError("Choose a month (YYYY-MM)")
    return start, dt.date(y + (m == 12), m % 12 + 1, 1)


def _entity(entity: Optional[str]) -> str:
    e = (entity or "ROYAN").upper()
    if e not in ENTITIES:
        raise ValueError("Unknown company")
    return e


def _months_back(start: dt.date, n: int) -> dt.date:
    y, m = start.year, start.month - n
    while m < 1:
        y, m = y - 1, m + 12
    return dt.date(y, m, 1)


def summary(conn, month: str, entity: str = "ROYAN") -> Dict[str, Any]:
    """Each HMO's month: patients, visits, what it owes, how much is signed for and how much is sent; and what is
    still not sent from the six months before."""
    d1, d2 = month_range(month)
    entity = _entity(entity)
    rows = q(conn, f"""WITH m AS ({_BASE})
        SELECT GROUPING(m.hmo_id) AS total, m.hmo_id, max(h.name) AS hmo_name,
               count(DISTINCT m.patient_id) AS patients, count(DISTINCT COALESCE(m.encounter_id, -m.id)) AS visits,
               count(*) AS bills, round(sum(m.hmo_share)::numeric, 2)::float AS hmo_share,
               count(DISTINCT COALESCE(m.encounter_id, -m.id)) FILTER (WHERE m.claim_signed_at IS NULL) AS unsigned,
               count(*) FILTER (WHERE m.claim_id IS NOT NULL) AS sent_bills,
               round(COALESCE(sum(m.sent_amount), 0)::numeric, 2)::float AS sent_amount,
               round(COALESCE(sum(m.hmo_share) FILTER (WHERE m.claim_id IS NULL), 0)::numeric, 2)::float AS to_send,
               round(COALESCE(sum(COALESCE(m.approved_amount, m.sent_amount)) FILTER (WHERE m.claim_status = 'paid'), 0)::numeric, 2)::float AS paid
        FROM m LEFT JOIN royan_hmos h ON h.id = m.hmo_id
        GROUP BY GROUPING SETS ((m.hmo_id), ())
        ORDER BY GROUPING(m.hmo_id), sum(m.hmo_share) DESC""", {"entity": entity, "d1": d1, "d2": d2})
    totals = next((r for r in rows if r["total"]), None) or {
        "patients": 0, "visits": 0, "bills": 0, "hmo_share": 0.0, "unsigned": 0, "sent_bills": 0, "sent_amount": 0.0,
        "to_send": 0.0, "paid": 0.0}
    hmos = [r for r in rows if not r["total"]]
    for r in [totals, *hmos]:
        r.pop("total", None)
        r["hmo_share"] = r.get("hmo_share") or 0.0
    totals.pop("hmo_id", None)
    totals.pop("hmo_name", None)
    for r in hmos:
        r["hmo_id"] = r["hmo_id"] or 0
        r["hmo_name"] = r["hmo_name"] or "HMO not recorded"
    earlier = q(conn, f"""WITH m AS ({_BASE})
        SELECT COALESCE(m.hmo_id, 0) AS hmo_id, COALESCE(max(h.name), 'HMO not recorded') AS hmo_name,
               to_char(m.at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM') AS month,
               count(DISTINCT COALESCE(m.encounter_id, -m.id)) AS visits, round(sum(m.hmo_share)::numeric, 2)::float AS amount
        FROM m LEFT JOIN royan_hmos h ON h.id = m.hmo_id WHERE m.claim_id IS NULL
        GROUP BY 1, 3 ORDER BY 3, 2""", {"entity": entity, "d1": _months_back(d1, 6), "d2": d1})
    return {"month": month, "entity": entity, "company": COMPANY[entity], "hmos": hmos, "totals": totals, "earlier": earlier}


def _rows(conn, d1: dt.date, d2: dt.date, entity: str, hmo_id: Optional[int]) -> List[Dict[str, Any]]:
    return q(conn, f"""WITH m AS ({_BASE}) SELECT * FROM m WHERE m.hmo_id IS NOT DISTINCT FROM %(hmo)s::bigint
                       ORDER BY m.at, m.id""", {"entity": entity, "d1": d1, "d2": d2, "hmo": hmo_id or None})


def _diagnoses(conn, encounter_ids: List[int]) -> Dict[int, str]:
    """Each visit's diagnoses as one line, ICD-10 code after the name."""
    from src.routers.billing_hospital import visit_diagnoses
    found: Dict[int, List[Dict[str, Any]]] = {}
    for d in q(conn, """SELECT encounter_id, icd_code, description FROM royan_clinical_diagnoses
                        WHERE encounter_id = ANY(%s) ORDER BY diagnosed_at""", (encounter_ids,)) if encounter_ids else []:
        found.setdefault(d["encounter_id"], []).append(d)
    out: Dict[int, str] = {}
    for enc in encounter_ids:
        ds = found.get(enc)
        if ds is None:
            try:
                ds = visit_diagnoses(conn, enc)
            except Exception:
                ds = []
        said: List[str] = []
        for d in ds:
            name, code = (d.get("description") or "").strip(), (d.get("icd_code") or "").strip()
            text = f"{name} ({code})" if name and code and code.lower() != name.lower() else (name or code)
            if text and text not in said:
                said.append(text)
        out[enc] = "; ".join(said)
    return out


def lines(conn, month: str, entity: str, hmo_id: int) -> Dict[str, Any]:
    """The month's schedule for one HMO: a line for each visit, with the patient, card number, diagnosis, services,
    bills, authorisation codes and what the HMO owes, and whether it is signed for and sent."""
    d1, d2 = month_range(month)
    entity = _entity(entity)
    rows = _rows(conn, d1, d2, entity, hmo_id)
    hmo = q1(conn, "SELECT id, name FROM royan_hmos WHERE id = %s", (hmo_id,)) if hmo_id else None
    if hmo_id and not hmo:
        raise LookupError("No such HMO")
    visits: Dict[int, Dict[str, Any]] = {}
    for r in rows:
        k = r["encounter_id"] or -r["id"]
        v = visits.get(k)
        if v is None:
            v = visits[k] = {"encounter_id": r["encounter_id"], "patient_id": r["patient_id"], "at": r["at"], "card": r["card"],
                             "signed": bool(r["claim_signed_at"]), "bills": [], "bill_ids": [], "hmo_share": 0.0,
                             "patient_share": 0.0, "sent": 0, "sent_amount": 0.0, "sent_share": 0.0, "statuses": []}
        v["bills"].append(r["bill_number"])
        v["bill_ids"].append(r["id"])
        v["hmo_share"] += r["hmo_share"]
        v["patient_share"] += r["patient_share"]
        if r["claim_id"]:
            v["sent"] += 1
            v["sent_amount"] += r["sent_amount"] or 0
            v["sent_share"] += r["hmo_share"]
            if r["claim_status"] not in v["statuses"]:
                v["statuses"].append(r["claim_status"])
    bill_ids = [i for v in visits.values() for i in v["bill_ids"]]
    patients = {p["id"]: p for p in q(conn, """SELECT id, mrn, trim(concat_ws(' ', first_name, middle_name, last_name)) AS name
                                               FROM royan_patients WHERE id = ANY(%s)""",
                                      (list({v["patient_id"] for v in visits.values()}),))} if visits else {}
    services: Dict[int, List[str]] = {}
    codes: Dict[int, List[str]] = {}
    for it in q(conn, """SELECT billing_id, description, quantity, hmo_approval_code FROM royan_bill_items
                         WHERE billing_id = ANY(%s) AND COALESCE(hmo_decision, '') <> 'not_covered' ORDER BY id""",
                (bill_ids,)) if bill_ids else []:
        qty = float(it["quantity"] or 1)
        name = (it["description"] or "").strip()
        if name:
            services.setdefault(it["billing_id"], []).append(f"{name} x{qty:g}" if qty != 1 else name)
        code = (it["hmo_approval_code"] or "").strip()
        if code and code not in codes.setdefault(it["billing_id"], []):
            codes[it["billing_id"]].append(code)
    diag = _diagnoses(conn, [v["encounter_id"] for v in visits.values() if v["encounter_id"]])
    out = []
    for n, v in enumerate(sorted(visits.values(), key=lambda x: (x["at"], x["bill_ids"][0])), start=1):
        p = patients.get(v["patient_id"], {})
        auth = list(dict.fromkeys(c for b in v["bill_ids"] for c in codes.get(b, [])))
        state = "sent" if v["sent"] == len(v["bill_ids"]) else "partly" if v["sent"] else "to_send"
        out.append({
            "n": n, "encounter_id": v["encounter_id"], "at": v["at"].isoformat() if v["at"] else None,
            "patient_id": v["patient_id"], "patient_name": p.get("name") or "", "mrn": p.get("mrn"), "card": v["card"],
            "diagnosis": diag.get(v["encounter_id"], "") if v["encounter_id"] else "",
            "services": [s for b in v["bill_ids"] for s in services.get(b, [])],
            "bills": ", ".join(v["bills"]), "bill_ids": v["bill_ids"], "auth_codes": ", ".join(auth),
            "hmo_share": round(v["hmo_share"], 2), "patient_share": round(v["patient_share"], 2), "signed": v["signed"],
            "state": state, "claim_status": v["statuses"][0] if len(v["statuses"]) == 1 else ("mixed" if v["statuses"] else None),
            "changed": abs(v["sent_amount"] - v["sent_share"]) > 0.5,   # the bill changed after it was sent
        })
    totals = {"patients": len({l["patient_id"] for l in out}), "visits": len(out), "hmo_share": round(sum(l["hmo_share"] for l in out), 2),
              "to_send": round(sum(l["hmo_share"] for l in out if l["state"] != "sent"), 2),
              "unsigned": sum(1 for l in out if not l["signed"]),
              "sent": sum(1 for l in out if l["state"] == "sent")}
    return {"month": month, "entity": entity, "company": COMPANY[entity],
            "hmo": {"id": hmo_id or 0, "name": (hmo or {}).get("name") or "HMO not recorded"}, "lines": out, "totals": totals}


def send(conn, month: str, entity: str, hmo_id: int, include_unsigned: bool = False, note: Optional[str] = None) -> Dict[str, Any]:
    """Mark the month as sent to the HMO: a claim (submitted) for each bill not claimed yet - only the visits the
    patient signed for, unless include_unsigned."""
    d1, d2 = month_range(month)
    entity = _entity(entity)
    if not hmo_id:
        raise ValueError("These bills do not say which HMO they are for: put the HMO on the patient's cover first")
    hmo = q1(conn, "SELECT id, name FROM royan_hmos WHERE id = %s", (hmo_id,))
    if not hmo:
        raise LookupError("No such HMO")
    rows = [r for r in _rows(conn, d1, d2, entity, hmo_id) if not r["claim_id"]]
    ids = [r["id"] for r in rows if include_unsigned or r["claim_signed_at"]]
    left = sum(1 for r in rows if not (include_unsigned or r["claim_signed_at"]))
    if not ids:
        return {"sent": 0, "amount": 0.0, "unsigned_left": left, "claim_ids": []}
    q(conn, "SELECT id FROM royan_billing WHERE id = ANY(%s) ORDER BY id FOR UPDATE", (ids,))
    label = d1.strftime("%B %Y")
    notes = f"{TAG}{month} ({label})" + (f" - {note.strip()}" if note and note.strip() else "")
    done = q(conn, """INSERT INTO royan_insurance_claims (billing_id, patient_id, hmo_provider, hmo_id, hmo_provider_id, claim_amount,
                                                         status, notes)
                      SELECT b.id, b.patient_id, %(name)s, %(hmo)s::text, %(hmo)s, b.hmo_covered, 'submitted', %(notes)s
                      FROM royan_billing b
                      WHERE b.id = ANY(%(ids)s) AND b.hmo_covered > 0
                        AND NOT EXISTS (SELECT 1 FROM royan_insurance_claims c WHERE c.billing_id = b.id AND c.status <> 'rejected')
                      RETURNING id, claim_amount::float AS amount""",
             {"name": hmo["name"], "hmo": hmo_id, "notes": notes, "ids": ids})
    return {"sent": len(done), "amount": round(sum(d["amount"] for d in done), 2), "unsigned_left": left,
            "claim_ids": [d["id"] for d in done]}


def take_back(conn, month: str, entity: str, hmo_id: int) -> Dict[str, Any]:
    """Undo Mark as sent for the month: the claims sent from here that the HMO has not answered yet go; any it has
    answered (approved, paid...) stay."""
    month_range(month)
    entity = _entity(entity)
    args = {"entity": entity, "hmo": hmo_id, "tag": f"{TAG}{month}%"}
    done = q(conn, """DELETE FROM royan_insurance_claims c USING royan_billing b
                      WHERE b.id = c.billing_id AND COALESCE(b.entity, 'ROYAN') = %(entity)s AND c.hmo_provider_id = %(hmo)s
                        AND c.status = 'submitted' AND c.notes LIKE %(tag)s
                      RETURNING c.id, c.billing_id, c.claim_amount::float AS amount""", args)
    kept = q1(conn, """SELECT count(*) AS n FROM royan_insurance_claims c JOIN royan_billing b ON b.id = c.billing_id
                       WHERE COALESCE(b.entity, 'ROYAN') = %(entity)s AND c.hmo_provider_id = %(hmo)s
                         AND c.status NOT IN ('submitted', 'rejected') AND c.notes LIKE %(tag)s""", args)
    return {"taken_back": len(done), "amount": round(sum(d["amount"] for d in done), 2), "kept": int((kept or {}).get("n") or 0),
            "bill_ids": [d["billing_id"] for d in done]}
