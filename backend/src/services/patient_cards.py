"""The patient's card lasts three years (client, 18 Dec 2026): the front desk then takes a renewal fee and gives a new card
number, kept beside the old ones. Only patients who pay for themselves: Hope never charged an HMO's patient for a card.
When each card was given is worked out in the view v_patient_card (migration 356)."""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from src.fin.db import ex, q, q1, tx

SERVICE = "CARD-RENEWAL"
TODAY = "(now() AT TIME ZONE 'Africa/Lagos')::date"
_STATE = f"CASE WHEN v.expires_on < {TODAY} THEN 'expired' WHEN v.expires_on <= {TODAY} + %(warn)s THEN 'soon' ELSE 'ok' END"


def _warn(conn) -> int:
    r = q1(conn, "SELECT value FROM royan_billing_settings WHERE key = 'card_warn_days'")
    return int(r["value"]) if r and str(r["value"]).isdigit() else 60


def _fee(conn) -> Optional[Dict[str, Any]]:
    return q1(conn, "SELECT id, service_code, name, base_price FROM royan_service_catalog WHERE service_code = %s AND is_active", (SERVICE,))


def status(conn, mrn: str) -> Dict[str, Any]:
    p = q1(conn, "SELECT id, card_number FROM royan_patients WHERE mrn = %s", (mrn,))
    if not p:
        raise HTTPException(status_code=404, detail="Patient not found")
    v = q1(conn, f"SELECT v.given_on, v.year_only, v.expires_on, {_STATE} AS state FROM v_patient_card v WHERE v.patient_id = %(id)s",
           {"id": p["id"], "warn": _warn(conn)}) or {"given_on": None, "year_only": False, "expires_on": None, "state": "unknown"}
    insured = q1(conn, "SELECT 1 AS x FROM royan_patient_insurance WHERE patient_id = %s AND status = 'active' LIMIT 1", (p["id"],))
    fee = _fee(conn)
    return {**v, "card_number": p["card_number"], "self_pay": not insured, "fee": float(fee["base_price"]) if fee else None}


def add_number(existing: Optional[str], new: str) -> str:
    """The new number after the old ones, once."""
    flat = lambda s: re.sub(r"\s+", "", s.upper())
    if not existing:
        return new
    if flat(new) in [flat(x) for x in re.split(r"[,;]", existing)] or re.search(rf"(?<!\w){re.escape(new)}(?!\w)", existing):
        return existing
    return f"{existing}, {new}"


def renew(mrn: str, number: Optional[str], collect: bool, given_on: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    """collect = bill the fee now; otherwise only the date (and number) of a card already given and paid for is kept."""
    who = str(user.get("sub") or "")
    with tx() as conn:
        p = q1(conn, "SELECT id, card_number FROM royan_patients WHERE mrn = %s FOR UPDATE", (mrn,))
        if not p:
            raise HTTPException(status_code=404, detail="Patient not found")
        fee = _fee(conn)
        day = q1(conn, f"SELECT {TODAY} AS d")["d"]
        if collect:
            if not number:
                raise HTTPException(status_code=422, detail="Type the new card number")
            if not fee or float(fee["base_price"] or 0) <= 0:
                raise HTTPException(status_code=422, detail="Patient Card Renewal has no price on the Fee Schedule")
            last = q1(conn, """SELECT b.bill_number FROM royan_patient_cards c JOIN royan_bill_items i ON i.source = 'card_renewal' AND i.source_id = c.id::text
                               JOIN royan_billing b ON b.id = i.billing_id WHERE c.patient_id = %s AND b.status <> 'void'
                                AND c.given_on > %s - 60 LIMIT 1""", (p["id"], day))
            if last:
                raise HTTPException(status_code=409, detail=f"The card was already renewed, on bill {last['bill_number']}")
        else:
            if not given_on:
                raise HTTPException(status_code=422, detail="Say when the card was given")
            if str(given_on) > str(day):
                raise HTTPException(status_code=422, detail="The card cannot be given on a day to come")
            day = given_on
        row = q1(conn, "INSERT INTO royan_patient_cards (patient_id, card_number, given_on, how, created_by) VALUES (%s,%s,%s,%s,%s) RETURNING id",
                 (p["id"], number, day, "renewed" if collect else "recorded", who))
        visit = q1(conn, f"""SELECT id FROM royan_encounters WHERE patient_id = %s AND external_source IS NULL AND status NOT IN ('discharged', 'closed')
                              AND (created_at AT TIME ZONE 'Africa/Lagos')::date = {TODAY} ORDER BY id DESC LIMIT 1""", (p["id"],)) if collect else None
    bill = None
    if collect:
        from src.routers.billing_hospital import create_coverage_bill
        try:
            bill = create_coverage_bill(visit["id"] if visit else None, int(p["id"]), [
                {"service_id": fee["id"], "service_code": fee["service_code"], "description": fee["name"], "category": "misc", "quantity": 1,
                 "unit_price": float(fee["base_price"]), "source": "card_renewal", "source_id": str(row["id"])}],
                user, stage="registration", notes="Card renewal", payer={"insurance": None})["bill"]      # always the patient's own to pay
        except Exception:
            with tx() as conn:
                ex(conn, "DELETE FROM royan_patient_cards WHERE id = %s", (row["id"],))
            raise
    with tx() as conn:
        if number:
            p = q1(conn, "SELECT id, card_number FROM royan_patients WHERE id = %s FOR UPDATE", (p["id"],))
            ex(conn, "UPDATE royan_patients SET card_number = %s, updated_at = now() WHERE id = %s", (add_number(p["card_number"], number), p["id"]))
        also = [r for r in q(conn, "SELECT mrn, first_name, last_name, card_number FROM royan_patients WHERE card_number ILIKE %s AND id <> %s LIMIT 20",
                             (f"%{number}%", p["id"]))
                if re.search(rf"(?<!\w){re.escape(number)}(?!\w)", r["card_number"])] if number else []
        out = status(conn, mrn)
    return {**out, "ok": True, "bill_number": (bill or {}).get("bill_number"),
            "card_also_on": f"{also[0]['first_name']} {also[0]['last_name']} ({also[0]['mrn']})" if also else None}


def join_visit(conn, patient_id: int, encounter_id: int) -> None:
    """A card renewed just before check-in goes with the visit, so the cashier takes one payment."""
    ids = [r["id"] for r in q(conn, f"""SELECT b.id FROM royan_billing b WHERE b.patient_id = %s AND b.encounter_id IS NULL AND b.status = 'pending'
                                         AND (b.billed_at AT TIME ZONE 'Africa/Lagos')::date = {TODAY}
                                         AND EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.billing_id = b.id AND i.source = 'card_renewal')""", (patient_id,))]
    if ids:
        ex(conn, "UPDATE royan_billing SET encounter_id = %s WHERE id = ANY(%s)", (encounter_id, ids))
        ex(conn, "UPDATE royan_bill_items SET encounter_id = %s WHERE billing_id = ANY(%s)", (encounter_id, ids))


_SEEN = "(SELECT max(e.created_at) FROM royan_encounters e WHERE e.patient_id = v.patient_id)"


def due(conn, when: str, limit: int = 2000) -> Dict[str, Any]:
    """Self-paying patients whose card is out or nearly out: here today, running out soon, or out and seen this past year."""
    here = f"""SELECT patient_id FROM royan_encounters WHERE external_source IS NULL AND created_at >= {TODAY}::timestamp AT TIME ZONE 'Africa/Lagos'
               UNION SELECT a.patient_id FROM royan_appointments a JOIN royan_appointment_slots s ON s.id = a.slot_id
                WHERE a.status NOT IN ('cancelled', 'no_show') AND s.slot_date = {TODAY}"""
    where = {"today": f"v.patient_id IN ({here}) AND v.expires_on <= {TODAY} + %(warn)s",
             "soon": f"v.expires_on BETWEEN {TODAY} AND {TODAY} + %(warn)s",
             "expired": f"""v.expires_on < {TODAY} AND v.patient_id IN (SELECT patient_id FROM royan_encounters WHERE created_at > now() - interval '1 year')"""}[when]
    args = {"warn": _warn(conn), "limit": limit}
    rows: List[Dict[str, Any]] = q(conn, f"""
        SELECT p.id, p.mrn, p.card_number, trim(concat_ws(' ', p.first_name, p.middle_name, p.last_name)) AS name, p.phone, v.given_on, v.year_only,
               v.expires_on, {_STATE} AS state, {_SEEN} AS last_seen, count(*) OVER () AS total
          FROM v_patient_card v JOIN royan_patients p ON p.id = v.patient_id
         WHERE v.self_pay AND COALESCE(p.is_active, true) AND {where}
         ORDER BY v.expires_on {'DESC' if when == 'expired' else ''}, p.first_name LIMIT %(limit)s""", args)
    return {"total": int(rows[0]["total"]) if rows else 0, "warn_days": args["warn"], "rows": [{k: x for k, x in r.items() if k != "total"} for r in rows]}
