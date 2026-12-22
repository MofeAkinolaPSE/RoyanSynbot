"""Taking an entry off a patient's record (walkthrough, 9 Dec 2026): admin and management, and the laboratory for a
lab test: a wrong one or one ordered twice (client, 19 Dec 2026). A verified result is taken off by the Senior Lab Attendant.

  POST /clinical/records/remove           {kind, id, reason}  archive the entry and everything under it, then delete it
  GET  /clinical/records/charge?order_id=&kind=  the bill a lab test or a scan is on, and whether it can come off
  GET  /clinical/records/removed?patient_id=                   what was removed from a patient's record
  POST /clinical/records/removed/{id}/restore                  put it back, exactly as it was

A real patient was used for training and filler lab tests, notes and scans landed on their record. Removing one
takes it out of every list, the patient's history and the reports, so the true record is clean. Nothing is lost:
the rows are kept whole in royan_removed_records with who removed them and why, and an audit event is written.
A dispensed prescription cannot be removed (stock has moved): return the drug first.

A lab test leaves finance with it: an unpaid charge comes off its bill (the bill is raised again without it, or voided
when it was the only line), so Roy Books reverses it. Once money was received, or the claim went to the HMO, the test stays
until the cashier has voided the receipt; admin and management may remove it and leave the bill as it is. A scan is the same
(Scancare's Patients referred, client, 21 Dec 2026), by admin and management. For a note or a prescription the bill is not touched.
"""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.db import audit_event
from src.middleware import require_role

router = APIRouter(prefix="/clinical/records", tags=["Clinical records - removing test entries"])
ROLES = ("admin", "management")
LAB_SENIORS = (*ROLES, "lab_senior")
LAB_REMOVERS = (*LAB_SENIORS, "lab", "nurse")     # nurses: a test ordered wrongly on the ward (client, 22 Dec 2026)
VERIFIED = "This test has a verified result, which the doctor may have read. The Senior Lab Attendant or an admin removes it. A wrong value is corrected with Amend Result."

# kind -> (table, label sql, [(child table, fk column, [(grandchild table, fk column)])]); parents first, children after
KINDS: Dict[str, Dict[str, Any]] = {
    "lab": {"table": "royan_lab_orders", "label": "test_name",
            "children": [("royan_lab_specimens", "lab_order_id", []),
                         ("royan_lab_results", "lab_order_id", [("royan_lab_critical_alerts", "lab_result_id")]),
                         ("royan_lab_critical_alerts", "lab_order_id", [])]},
    "scan": {"table": "royan_radiology_orders", "label": "coalesce(test_name, modality || ' ' || coalesce(body_part, ''))",
             "children": [("royan_radiology_results", "order_id", [])]},
    "note": {"table": "royan_encounter_notes", "label": "coalesce(note_title, note_type, 'note')",
             "children": [("royan_encounter_note_addenda", "note_id", [])]},
    "prescription": {"table": "royan_prescriptions", "label": "drug_name",
                     "children": [("royan_mar_entries", "prescription_id", [])]},
}


class RemoveBody(BaseModel):
    kind: str = Field(..., pattern="^(lab|scan|note|prescription)$")
    id: int
    reason: str = Field(..., min_length=5, max_length=500)
    keep_charge: bool = False           # admin and management: leave a settled bill as it is


ORDER_SOURCE = {"lab": "lab_order", "scan": "radiology_order"}
THING = {"lab": "test", "scan": "scan"}


def order_charge(conn, kind: str, order_id: int) -> Dict[str, Any]:
    """The live bill a lab test or a scan is on. state: none | open (it can come off) | settled (money received, waived or claimed)."""
    from src.fin.db import q1
    r = q1(conn, """
        SELECT i.id AS item_id, i.billing_id AS bill_id, b.bill_number, b.status, i.quantity * i.unit_price AS amount,
               (SELECT COUNT(*) FROM royan_bill_items x WHERE x.billing_id = b.id AND x.id <> i.id) AS other_lines,
               EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = b.id AND COALESCE(p.status, 'posted') <> 'void') AS paid,
               EXISTS (SELECT 1 FROM royan_insurance_claims c WHERE c.billing_id = b.id AND COALESCE(c.status, '') NOT IN ('rejected', 'draft')) AS claimed
        FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
        WHERE i.source = %s AND i.source_id = %s AND b.status <> 'void' ORDER BY i.id DESC LIMIT 1""", (ORDER_SOURCE[kind], str(order_id)))
    if not r:
        return {"state": "none"}
    why = ("claimed" if r["claimed"] else "paid" if r["paid"] or r["status"] in ("paid", "partial") else
           r["status"] if r["status"] not in ("pending", "disputed") else None)
    return {"state": "settled" if why else "open", "why": why, "bill_id": r["bill_id"], "item_id": r["item_id"],
            "bill_number": r["bill_number"], "amount": float(r["amount"] or 0), "other_lines": int(r["other_lines"])}


_SETTLED = {"paid": "Money was received on bill {b}. The cashier voids the receipt first, then the {t} can be removed.",
            "claimed": "Bill {b} was already claimed from the HMO. Finance withdraws the claim first, then the {t} can be removed."}


def _kept_for_senior(conn, order_id: int, user: Dict[str, Any]) -> bool:
    """A verified result is part of the patient's record: the rest of the laboratory cannot take it off."""
    from src.fin.db import q1
    return not (set(user.get("roles") or []) & set(LAB_SENIORS)) and bool(
        q1(conn, "SELECT 1 AS x FROM royan_lab_results WHERE lab_order_id = %s AND verified_at IS NOT NULL LIMIT 1", (order_id,)))


STARTED = "The laboratory has started this test (a result is in). The laboratory or an admin removes it."


def _started_for_nurse(conn, order_id: int, user: Dict[str, Any]) -> bool:
    """A nurse takes off a test ordered wrongly, before the laboratory has put a result on it."""
    from src.fin.db import q1
    return not (set(user.get("roles") or []) & {*LAB_SENIORS, "lab"}) and bool(
        q1(conn, "SELECT 1 AS x FROM royan_lab_results WHERE lab_order_id = %s LIMIT 1", (order_id,)))


def removal_message(charge: Dict[str, Any], kind: str = "lab") -> str:
    return _SETTLED.get(charge.get("why") or "", "Bill {b} is settled. Finance changes the bill first, then the {t} can be removed."
                        ).format(b=charge.get("bill_number"), t=THING[kind])


def _take_off_bill(charge: Dict[str, Any], label: str, user: Dict[str, Any], kind: str = "lab") -> None:
    """The bill without this line: raised again with the others, or voided when it was the only one. The books follow."""
    from src.fin.db import q, tx
    from src.routers.billing_hospital import BillReviseRequest, VoidRequest, revise_bill, void_bill
    why = f"{'Lab test' if kind == 'lab' else 'Scan'} removed: {label}"[:200]
    with tx() as conn:
        keep = {int(r["id"]): float(r["quantity"] or 1) for r in q(conn, "SELECT id, quantity FROM royan_bill_items WHERE billing_id = %s AND id <> %s",
                                                                   (charge["bill_id"], charge["item_id"]))}
    if keep:
        revise_bill(int(charge["bill_id"]), BillReviseRequest(keep=keep, reason=why), user)
    else:
        void_bill(int(charge["bill_id"]), VoidRequest(reason=why), user)


@router.get("/charge")
def removal_charge(order_id: int, kind: str = Query("lab", pattern="^(lab|scan)$"), user=Depends(require_role(*LAB_REMOVERS))):
    from src.fin.db import tx
    with tx() as conn:
        if kind == "lab" and _kept_for_senior(conn, order_id, user):
            return {"state": "verified", "message": VERIFIED}
        if kind == "lab" and _started_for_nurse(conn, order_id, user):
            return {"state": "verified", "message": STARTED}
        c = order_charge(conn, kind, order_id)
    return {**c, "message": removal_message(c, kind) if c["state"] == "settled" else None}


def _cols(conn, table: str) -> set:
    from src.fin.db import q
    return {r["c"] for r in q(conn, "SELECT column_name AS c FROM information_schema.columns WHERE table_name = %s", (table,))}


def _rows(conn, table: str, col: str, ids: List[Any]) -> List[Dict[str, Any]]:
    from src.fin.db import q
    if not ids or col not in _cols(conn, table):
        return []
    return [r["j"] for r in q(conn, f"SELECT to_jsonb(t) AS j FROM {table} t WHERE {col} = ANY(%s)", (ids,))]


@router.post("/remove")
def remove_record(body: RemoveBody, user=Depends(require_role(*LAB_REMOVERS))):
    from src.fin.db import ex, q1, tx
    boss = bool(set(user.get("roles") or []) & set(ROLES))
    if not boss and (body.kind != "lab" or body.keep_charge):
        raise HTTPException(status_code=403, detail="The laboratory or a nurse removes lab tests; admin or management removes this")
    k = KINDS[body.kind]
    table = k["table"]
    who = user.get("name") or user.get("email") or user.get("sub")
    charge: Dict[str, Any] = {"state": "none"}
    if body.kind in ORDER_SOURCE:
        with tx() as conn:
            order = q1(conn, f"SELECT test_name, rebate_payment_id FROM {table} WHERE id = %s", (body.id,))
            if not order:
                raise HTTPException(status_code=404, detail=f"That {THING[body.kind]} is not on the record (already removed?)")
            if body.kind == "lab" and _kept_for_senior(conn, body.id, user):
                raise HTTPException(status_code=403, detail=VERIFIED)
            if body.kind == "lab" and _started_for_nurse(conn, body.id, user):
                raise HTTPException(status_code=403, detail=STARTED)
            if order["rebate_payment_id"]:
                raise HTTPException(status_code=409, detail=f"The referring doctor was already paid their rebate on this {THING[body.kind]}, so it stays on the record.")
            charge = order_charge(conn, body.kind, body.id)
        if charge["state"] == "settled" and not body.keep_charge:
            raise HTTPException(status_code=409, detail=removal_message(charge, body.kind))
        if charge["state"] == "open":
            _take_off_bill(charge, order["test_name"] or f"order {body.id}", user, body.kind)
    with tx() as conn:
        row = q1(conn, f"SELECT to_jsonb(t) AS j, {k['label']} AS label FROM {table} t WHERE id = %s FOR UPDATE", (body.id,))
        if not row:
            raise HTTPException(status_code=404, detail="That entry is not on the record (already removed?)")
        rec = row["j"]
        if body.kind == "prescription":
            if q1(conn, "SELECT 1 FROM royan_dispensing WHERE prescription_id = %s LIMIT 1", (body.id,)) or \
               q1(conn, "SELECT 1 FROM royan_medication_admin WHERE prescription_id = %s LIMIT 1", (body.id,)):
                raise HTTPException(status_code=409, detail="This prescription was dispensed or given: return the drug first, then remove it")
        children: Dict[str, List[Dict[str, Any]]] = {}
        for ctable, fk, grand in k["children"]:
            got = _rows(conn, ctable, fk, [body.id])
            children.setdefault(ctable, []).extend(got)
            for gtable, gfk in grand:
                children.setdefault(gtable, []).extend(_rows(conn, gtable, gfk, [c["id"] for c in got]))
        # de-duplicate (a critical alert can point at both the order and the result)
        for t, rows in children.items():
            seen, uniq = set(), []
            for r in rows:
                if r.get("id") not in seen:
                    seen.add(r.get("id")); uniq.append(r)
            children[t] = uniq
        snap = {"table": table, "row": rec, "children": children}
        saved = q1(conn, """INSERT INTO royan_removed_records (kind, record_id, patient_id, encounter_id, label, snapshot, reason, removed_by)
                            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s) RETURNING id""",
                   (body.kind, body.id, rec.get("patient_id"), rec.get("encounter_id"), row["label"],
                    json.dumps(snap, default=str), body.reason.strip(), who))
        # children first (some keys do not cascade), deepest first
        for ctable, fk, grand in reversed(k["children"]):
            for gtable, gfk in grand:
                ids = [c["id"] for c in children.get(ctable, [])]
                if ids and gfk in _cols(conn, gtable):
                    ex(conn, f"DELETE FROM {gtable} WHERE {gfk} = ANY(%s)", (ids,))
            if fk in _cols(conn, ctable):
                ex(conn, f"DELETE FROM {ctable} WHERE {fk} = %s", (body.id,))
        if body.kind in ("lab", "scan"):
            ex(conn, "DELETE FROM royan_result_reviews WHERE kind = %s AND order_id = %s", (body.kind, body.id))
        ex(conn, f"DELETE FROM {table} WHERE id = %s", (body.id,))
    try:
        from src.cache import invalidate_cache_tags
        invalidate_cache_tags("hospital", "lab", "queue", "billing", "executive")
    except Exception:
        pass
    audit_event("record_entry_removed", {"charge": charge,"kind": body.kind, "id": body.id, "label": row["label"], "reason": body.reason,
                                         "patient_id": rec.get("patient_id"), "archive_id": saved["id"]},
                actor_id=user.get("sub"), subject_type=table, subject_id=str(body.id))
    return {"ok": True, "archive_id": saved["id"], "label": row["label"],
            "off_bill": charge["bill_number"] if charge["state"] == "open" else None}


@router.get("/removed")
def list_removed(patient_id: Optional[int] = Query(None), user=Depends(require_role(*ROLES))):
    from src.fin.db import q, tx
    with tx() as conn:
        rows = q(conn, """SELECT id, kind, record_id, patient_id, encounter_id, label, reason, removed_by, removed_at,
                                 restored_by, restored_at
                          FROM royan_removed_records WHERE (%s::bigint IS NULL OR patient_id = %s)
                          ORDER BY removed_at DESC LIMIT 200""", (patient_id, patient_id))
    return {"removed": rows}


def _insert(conn, table: str, row: Dict[str, Any]) -> None:
    from src.fin.db import ex, q
    # the row's own columns, not generated ones; ids kept as they were (identity columns too)
    real = {r["c"] for r in q(conn, """SELECT column_name AS c FROM information_schema.columns
                                       WHERE table_name = %s AND is_generated = 'NEVER'""", (table,))}
    cols = [c for c in row.keys() if c in real]
    names = ", ".join(f'"{c}"' for c in cols)
    ex(conn, f"""INSERT INTO {table} ({names}) OVERRIDING SYSTEM VALUE
                 SELECT {names} FROM jsonb_populate_record(NULL::{table}, %s::jsonb) ON CONFLICT DO NOTHING""",
       (json.dumps({c: row[c] for c in cols}, default=str),))


@router.post("/removed/{archive_id}/restore")
def restore_record(archive_id: int, user=Depends(require_role(*ROLES))):
    from src.fin.db import ex, q1, tx
    with tx() as conn:
        a = q1(conn, "SELECT * FROM royan_removed_records WHERE id = %s FOR UPDATE", (archive_id,))
        if not a:
            raise HTTPException(status_code=404, detail="Not found")
        if a["restored_at"]:
            raise HTTPException(status_code=409, detail="Already put back")
        snap = a["snapshot"] if isinstance(a["snapshot"], dict) else json.loads(a["snapshot"])
        if a["kind"] == "visit":
            _restore_visit(conn, snap)
            ex(conn, "UPDATE royan_removed_records SET restored_by = %s, restored_at = now() WHERE id = %s",
               (user.get("name") or user.get("sub"), archive_id))
            audit_event("visit_restored", {"encounter_id": a["record_id"], "archive_id": archive_id}, actor_id=user.get("sub"),
                        subject_type="royan_encounters", subject_id=str(a["record_id"]))
            return {"ok": True, "note": "The visit is back. Its bills stay void - raise them again from the visit if needed."}
        _insert(conn, snap["table"], snap["row"])
        order = [t for t, _, _ in KINDS[a["kind"]]["children"]]
        for gt in [g for _, _, gs in KINDS[a["kind"]]["children"] for g, _ in gs]:
            if gt not in order:
                order.append(gt)
        # parents before the rows that point at them: results before critical alerts
        order.sort(key=lambda t: t == "royan_lab_critical_alerts")
        for t in order:
            for r in (snap.get("children") or {}).get(t, []):
                _insert(conn, t, r)
        ex(conn, "UPDATE royan_removed_records SET restored_by = %s, restored_at = now() WHERE id = %s",
           (user.get("name") or user.get("sub"), archive_id))
    audit_event("record_entry_restored", {"kind": a["kind"], "id": a["record_id"], "archive_id": archive_id},
                actor_id=user.get("sub"), subject_type=snap["table"], subject_id=str(a["record_id"]))
    return {"ok": True}


# ── A whole visit (walkthrough, 10 Dec 2026) ─────────────────────────────────────────────────────────────────────────
# "Admin needs to be able to remove somebody from the queue - it was a mistake or testing - and that clears the
# information about that encounter, so test data never ends up in a real patient's record." Everything the visit
# holds goes: orders and their results, notes, vitals, triage, diagnoses, prescriptions, prompts, admission requests,
# the visit's analytics rows, and its bills (voided first, so the books reverse them). It is all kept whole in
# royan_removed_records and can be put back. Refused when money was taken (void the receipt first) or a drug left the
# pharmacy (return it first) - those are real stock and cash movements, not just records.

class RemoveVisitBody(BaseModel):
    encounter_id: int
    reason: str = Field(..., min_length=5, max_length=500)


_SKIP = {"royan_removed_records", "royan_encounters"}


def _fk_children(conn, parent: str) -> List[tuple]:
    """(child table, child column) for every foreign key pointing at `parent`'s id."""
    from src.fin.db import q
    return [(r["t"], r["c"]) for r in q(conn, """
        SELECT con.conrelid::regclass::text AS t, a.attname AS c
        FROM pg_constraint con
        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
        JOIN pg_class k ON k.oid = con.conrelid AND NOT k.relispartition   -- a partitioned table once, not each partition
        WHERE con.contype = 'f' AND con.confrelid = %s::regclass AND array_length(con.conkey, 1) = 1""", (parent,))]


def _visit_rows(conn, encounter_id: int, keys: Dict[str, List[tuple]]) -> Dict[str, List[Dict[str, Any]]]:
    """Every row that belongs to the visit: tables with an encounter_id, then whatever hangs off those rows."""
    from src.fin.db import q
    tables = [r["t"] for r in q(conn, """SELECT c.table_name AS t FROM information_schema.columns c
                                         JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = 'public'
                                              AND t.table_type = 'BASE TABLE'
                                         JOIN pg_class k ON k.relname = c.table_name AND k.relnamespace = 'public'::regnamespace
                                              AND NOT k.relispartition
                                         WHERE c.table_schema = 'public' AND c.column_name = 'encounter_id'""")]
    rows: Dict[str, List[Dict[str, Any]]] = {}

    def add(table: str, got: List[Dict[str, Any]], col: str, vals: List[Any]) -> List[Any]:
        if got:
            keys.setdefault(table, []).append((col, vals))      # how to delete them (some tables have no id)
        have = {r.get("id") for r in rows.get(table, [])}
        new = [r for r in got if r.get("id") is None or r.get("id") not in have]
        if new:
            rows.setdefault(table, []).extend(new)
        return [r["id"] for r in new if r.get("id") is not None]

    frontier: List[tuple] = []
    for t in tables:
        if t in _SKIP:
            continue
        ids = add(t, _rows(conn, t, "encounter_id", [encounter_id]), "encounter_id", [encounter_id])
        if ids:
            frontier.append((t, ids))
    for _depth in range(4):                      # orders -> results -> alerts, bills -> items / payments ...
        nxt: List[tuple] = []
        for parent, ids in frontier:
            for child, col in _fk_children(conn, parent):
                if child in _SKIP:
                    continue
                got = add(child, _rows(conn, child, col, ids), col, ids)
                if got:
                    nxt.append((child, got))
        frontier = nxt
        if not frontier:
            break
    return rows


@router.post("/remove-visit")
def remove_visit(body: RemoveVisitBody, user=Depends(require_role("admin"))):
    """Admin only: take a mistaken or test visit off the queue and out of the patient's record, with everything in it."""
    from src.fin.db import ex, q, q1, tx
    who = user.get("name") or user.get("email") or user.get("sub")
    with tx() as conn:
        enc = q1(conn, "SELECT to_jsonb(e) AS j, e.patient_id, e.queue_number FROM royan_encounters e WHERE e.id = %s",
                 (body.encounter_id,))
        if not enc:
            raise HTTPException(status_code=404, detail="That visit is not there (already removed?)")
        if q1(conn, """SELECT 1 FROM royan_payments p JOIN royan_billing b ON b.id = p.billing_id
                       WHERE b.encounter_id = %s AND COALESCE(p.status, 'posted') <> 'void' LIMIT 1""", (body.encounter_id,)):
            raise HTTPException(status_code=409, detail="Money was received on this visit's bill: void the receipt on "
                                                        "Billing & Cashier first, then remove the visit")
        if q1(conn, """SELECT 1 FROM royan_dispensing d JOIN royan_prescriptions p ON p.id = d.prescription_id
                       WHERE p.encounter_id = %s LIMIT 1""", (body.encounter_id,)):
            raise HTTPException(status_code=409, detail="A drug was dispensed on this visit: return it to the pharmacy "
                                                        "first, so the stock is right, then remove the visit")
        open_bills = [r["id"] for r in q(conn, "SELECT id FROM royan_billing WHERE encounter_id = %s AND status <> 'void'",
                                         (body.encounter_id,))]
    # Unpaid bills are voided the normal way first, so Roy Books reverses their invoices.
    if open_bills:
        from src.routers.billing_hospital import VoidRequest, void_bill
        for bid in open_bills:
            void_bill(bid, VoidRequest(reason=f"Visit removed: {body.reason.strip()}"[:200]), user)
    with tx() as conn:
        keys: Dict[str, List[tuple]] = {}
        rows = _visit_rows(conn, body.encounter_id, keys)
        beds = q(conn, "SELECT to_jsonb(b) AS j FROM royan_beds b WHERE b.current_encounter_id = %s", (body.encounter_id,))
        # Delete in an order the foreign keys accept: keep trying the tables that still have rows until none are left.
        order: List[str] = []
        pending = [t for t in rows]
        for _round in range(len(pending) + 2):
            if not pending:
                break
            left = []
            for t in pending:
                ex(conn, "SAVEPOINT rv")
                try:
                    for col, vals in keys.get(t, []):
                        ex(conn, f"DELETE FROM {t} WHERE {col} = ANY(%s)", (vals,))
                    ex(conn, "RELEASE SAVEPOINT rv")
                    order.append(t)
                except Exception:
                    ex(conn, "ROLLBACK TO SAVEPOINT rv")
                    left.append(t)
            if len(left) == len(pending):
                raise HTTPException(status_code=409, detail=f"Could not remove the visit's {', '.join(left)} - nothing was changed")
            pending = left
        ex(conn, """UPDATE royan_beds SET status = 'available', current_patient_id = NULL, current_encounter_id = NULL,
                    admitted_at = NULL, updated_at = now() WHERE current_encounter_id = %s""", (body.encounter_id,))
        ex(conn, "DELETE FROM royan_encounters WHERE id = %s", (body.encounter_id,))
        label = f"Visit {enc['queue_number'] or ''} of {str(enc['j'].get('created_at') or '')[:10]}".replace("  ", " ")
        snap = {"table": "royan_encounters", "row": enc["j"], "order": order, "rows": rows, "beds": [b["j"] for b in beds],
                "voided_bills": open_bills}
        saved = q1(conn, """INSERT INTO royan_removed_records (kind, record_id, patient_id, encounter_id, label, snapshot, reason, removed_by)
                            VALUES ('visit', %s, %s, %s, %s, %s::jsonb, %s, %s) RETURNING id""",
                   (body.encounter_id, enc["patient_id"], body.encounter_id, label, json.dumps(snap, default=str),
                    body.reason.strip(), who))
    try:
        from src.cache import invalidate_cache_tags
        invalidate_cache_tags("hospital", "queue", "patient_flow", "encounters", "executive")
        from src.services.realtime import realtime_hub
        realtime_hub.publish("encounter_updates", {"event": "visit_removed", "encounter_id": body.encounter_id})
    except Exception:
        pass
    audit_event("visit_removed", {"encounter_id": body.encounter_id, "reason": body.reason, "archive_id": saved["id"],
                                  "tables": {t: len(r) for t, r in rows.items()}, "voided_bills": open_bills},
                actor_id=user.get("sub"), subject_type="royan_encounters", subject_id=str(body.encounter_id))
    return {"ok": True, "archive_id": saved["id"], "label": label, "removed": {t: len(r) for t, r in rows.items()},
            "voided_bills": len(open_bills)}


def _restore_visit(conn, snap: Dict[str, Any]) -> None:
    from src.fin.db import ex
    _insert(conn, "royan_encounters", snap["row"])
    for t in reversed(snap.get("order") or []):        # parents before the rows that point at them
        for r in (snap.get("rows") or {}).get(t, []):
            _insert(conn, t, r)
    for b in snap.get("beds") or []:
        ex(conn, """UPDATE royan_beds SET status = %s, current_patient_id = %s, current_encounter_id = %s, admitted_at = %s
                    WHERE id = %s AND current_patient_id IS NULL""",
           (b.get("status"), b.get("current_patient_id"), b.get("current_encounter_id"), b.get("admitted_at"), b.get("id")))
