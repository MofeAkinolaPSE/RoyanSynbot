"""What an HMO visit needs, and when it is finished (client, 18 Dec 2026).

The department that gives a service checks the cover: Roy knows most of it from the HMO's price list, and says so when a
service is not on it, so they ring the HMO desk. Giving the service settles it. When the patient signs the claims form the
claim is complete and goes to the records: the HMO desk does not confirm it again.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

SIGNED = "Signed by the patient"
LIST_SIZE = 20          # an HMO with fewer agreed prices than this has no list to be missing from


def settle(encounter_id: int, conn=None) -> None:
    """The patient signed: the claim is confirmed, and every service still on the HMO stands as covered."""
    if conn is None:
        with tx() as c:
            return settle(encounter_id, c)
    ex(conn, """UPDATE royan_encounters SET hmo_verified_at = now(), hmo_verified_by = COALESCE(hmo_verified_by, %s)
                WHERE id = %s""", (SIGNED, encounter_id))
    ex(conn, """UPDATE royan_bill_items i SET hmo_decision = 'covered', hmo_decided_by = %s, hmo_decided_at = now()
                FROM royan_billing b WHERE b.id = i.billing_id AND b.encounter_id = %s AND b.status <> 'void'
                  AND i.hmo_decision IS NULL AND i.covered_amount > 0""", (SIGNED, encounter_id))


def earlier_unsigned(encounter_id: int) -> List[Dict[str, Any]]:
    """The same patient's other HMO visits whose claims form was never signed, to sign together with this one."""
    with tx() as conn:
        rows = q(conn, """
            SELECT e.id AS encounter_id, e.created_at AS at, SUM(b.hmo_covered) AS hmo_share,
                   (SELECT array_agg(i.description ORDER BY i.id) FROM royan_bill_items i JOIN royan_billing x ON x.id = i.billing_id
                     WHERE x.encounter_id = e.id AND x.status <> 'void' AND i.covered_amount > 0) AS services
            FROM royan_encounters e JOIN royan_encounters me ON me.id = %s AND me.patient_id = e.patient_id AND me.id <> e.id
            JOIN royan_billing b ON b.encounter_id = e.id AND b.status <> 'void'
            WHERE e.external_source IS NULL AND e.claim_signed_at IS NULL AND e.claim_signature_url IS NULL AND e.hmo_verified_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM royan_prescriptions r WHERE r.encounter_id = e.id AND r.external_source IS NULL
                                AND r.status IN ('pending', 'partially_dispensed'))
            GROUP BY e.id, e.created_at HAVING SUM(b.hmo_covered) > 0.009 ORDER BY e.created_at DESC LIMIT 10""", (encounter_id,))
    return [{**r, "hmo_share": float(r["hmo_share"] or 0), "services": r["services"] or []} for r in rows]


def add_cover(conn, encounter_id: int, patient_id: Any, items: List[Dict[str, Any]]) -> None:
    """`cover` on each line the HMO pays and nobody has decided: 'given' (the department gave it), 'list' (the HMO's price
    list has it, or the HMO keeps no list) or 'ask' (not on the list: ring the HMO desk before giving it)."""
    open_ = [i for i in items if not i.get("hmo_decision") and not i.get("hmo_approval_status") and float(i.get("covered_amount") or 0) > 0]
    if not open_:
        return
    from src.services.cashier_list import _states
    from src.services.coverage import _drug_lines, insurance_for_visit
    hmo_id = (insurance_for_visit(int(patient_id), encounter_id) or {}).get("hmo_id") if patient_id else None
    given = _states(conn, [i for i in open_ if i.get("source")])
    n = q1(conn, """SELECT count(service_id) AS services, count(formulary_id) AS drugs FROM royan_payer_service_prices
                    WHERE hmo_id = %s""", (hmo_id,)) if hmo_id else {"services": 0, "drugs": 0}
    ids = [i["service_id"] for i in open_ if i.get("service_id")]
    listed = {r["service_id"] for r in q(conn, "SELECT service_id FROM royan_payer_service_prices WHERE hmo_id = %s AND covered AND service_id = ANY(%s)",
                                         (hmo_id, ids))} if hmo_id and ids else set()
    drugs = _drug_lines(conn, hmo_id, open_) if hmo_id else {}
    for i in open_:
        key = (i.get("source"), str(i.get("source_id") or "").split(":")[0])
        if given.get(key) in ("given", "part"):
            i["cover"] = "given"
        elif i.get("source") in ("prescription", "rx_issue", "requisition_line"):
            i["cover"] = "list" if n["drugs"] < LIST_SIZE or key in drugs else "ask"
        elif not i.get("service_id") or i.get("category") in ("consultation", "registration", "ward"):
            i["cover"] = "list"
        else:
            i["cover"] = "list" if n["services"] < LIST_SIZE or i["service_id"] in listed else "ask"


def signed_visits_of(encounter_id: int, also: Optional[List[int]]) -> List[int]:
    """Of the visits ticked to be signed together, those that really are this patient's and still unsigned."""
    if not also:
        return []
    mine = {r["encounter_id"] for r in earlier_unsigned(encounter_id)}
    return [i for i in dict.fromkeys(int(x) for x in also) if i in mine]
