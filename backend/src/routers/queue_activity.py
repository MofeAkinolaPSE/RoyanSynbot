"""A visit's story: who pays for it, who attended the patient, and everything that happened on it.

Moved unchanged out of queue_clinical.py (stage 2, Dec 2026). Its routes are on the same router, so every
address is as it was; queue_clinical re-exports everything here, so imports from it keep working."""
from __future__ import annotations

from datetime import datetime
from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import Optional

from src.cache import invalidate_cache_tags
from src.constants import TABLE_ENCOUNTERS
from src.db import audit_event, db
from src.middleware import require_role, verify_jwt

from src.routers.queue_clinical import logger, router  # noqa: F401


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
    from src.services.hospital_settings import get as setting
    hmo_rule = setting("hmo_member_paying_privately")      # Settings > Hospital rules: their HMO's prices keeps the lines as they are
    again, kept = [], []
    for b in bills:
        if b["id"] in paid:
            kept.append(b["bill_number"])
            continue
        lines = db.table("royan_bill_items").select("id,quantity").eq("billing_id", b["id"]).execute().data or []
        try:
            out = revise_bill(int(b["id"]), BillReviseRequest(keep={int(i["id"]): float(i.get("quantity") or 1) for i in lines},
                                                             own_prices=payload.payer == "private" and hmo_rule != "hmo_price",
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
