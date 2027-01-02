"""Who pays for a patient's visit and where the patient is, the same on every queue (client, 18 Dec 2026).

The payer chosen at the front desk is on the visit. The lab and Scancare read an old text column on the patient instead,
empty for nearly everyone, so their HMO patients showed as Private. Every queue now asks here.

Each row with patient_id and (when there is one) encounter_id gets:
  payer_type        private | hmo | staff: what the front desk chose; when nobody chose, the policy on the record
  payer_name        the HMO or staff scheme (payer_company: a company or family account, not an HMO)
  pays_privately    an HMO patient who chose to pay for this visit: the HMO's name still shows
  monthly_billing   on a running tab
  membership_id     the HMO or staff number
  care, place       opd | ipd, and the ward and bed (or A&E)
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List

logger = logging.getLogger(__name__)


def attach(rows: List[Dict[str, Any]], patient_key: str = "patient_id", encounter_key: str = "encounter_id") -> None:
    if not rows:
        return
    try:
        from src.fin.db import tx
        with tx() as conn:
            _attach(conn, rows, patient_key, encounter_key)
    except Exception as exc:        # a queue is never lost for want of its payer
        logger.warning("payer lookup failed: %s", exc)


def _attach(conn, rows: List[Dict[str, Any]], patient_key: str, encounter_key: str) -> None:
    from src.fin.db import q
    from src.services.monthly_billing import members
    visits = list({int(r[encounter_key]) for r in rows if r.get(encounter_key)})
    people = list({int(r[patient_key]) for r in rows if r.get(patient_key)})
    by_visit = {v["id"]: v for v in q(conn, """
        SELECT e.id, e.payer_type, e.membership_id, e.encounter_type, e.bed_id, e.department, s.name AS scheme, w.name AS ward, b.bed_number
          FROM royan_encounters e LEFT JOIN royan_hmos s ON s.id = e.payer_hmo_id
          LEFT JOIN royan_beds b ON b.id = e.bed_id LEFT JOIN royan_wards w ON w.id = b.ward_id
         WHERE e.id = ANY(%s)""", (visits,))} if visits else {}
    policy = {p["patient_id"]: p for p in q(conn, """
        SELECT DISTINCT ON (p.id) p.id AS patient_id, COALESCE(h.name, NULLIF(trim(p.hmo_provider), '')) AS name,
               COALESCE(i.membership_id, p.hmo_id::text) AS membership_id, COALESCE(f.payer_type, 'HMO') AS kind,
               (f.payer_type = 'PRIVATE' OR COALESCE(h.name, p.hmo_provider, '') ILIKE '%%MONTHLY BILLING PATIENT') AS self_pay
          FROM royan_patients p
          LEFT JOIN royan_patient_insurance i ON i.patient_id = p.id AND i.status = 'active'
          LEFT JOIN royan_hmos h ON h.id = i.hmo_id LEFT JOIN fin_hope_payers f ON f.hmo_id = h.id
         WHERE p.id = ANY(%s) ORDER BY p.id, i.is_primary DESC NULLS LAST, i.id""", (people,))} if people else {}
    tab = members(conn, people) if people else set()
    for r in rows:
        v, p = by_visit.get(r.get(encounter_key)) or {}, policy.get(r.get(patient_key)) or {}
        insured = bool(p.get("name")) and not p.get("self_pay")
        staff = p.get("kind") == "STAFF"
        payer = v.get("payer_type") or (("staff" if staff else "hmo") if insured else "private")
        name = p.get("name") if insured else None
        if payer == "staff":
            name = v.get("scheme") or (name if staff else None)
        elif payer == "hmo" and staff:
            name = None
        r["payer_type"], r["payer_name"] = payer, name
        r["payer_company"] = bool(name) and p.get("kind") in ("CORPORATE", "INTERNAL")
        r["pays_privately"] = payer == "private" and bool(name) and not staff
        r["monthly_billing"] = payer == "private" and r.get(patient_key) in tab
        r["membership_id"] = (v.get("membership_id") or (p.get("membership_id") if insured else None)) if payer != "private" else None
        r["care"] = "ipd" if v.get("bed_id") or v.get("encounter_type") in ("inpatient", "emergency") else "opd"   # care_setting.WARD_KINDS
        r["place"] = (f"{v['ward']}, bed {v['bed_number']}" if v.get("ward") else "A&E" if v.get("department") == "A&E" else None) if r["care"] == "ipd" else None
