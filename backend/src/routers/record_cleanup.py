"""Taking a test / filler entry off a patient's record (walkthrough, 9 Dec 2026), admin and management only.

  POST /clinical/records/remove           {kind, id, reason}  archive the entry and everything under it, then delete it
  GET  /clinical/records/removed?patient_id=                   what was removed from a patient's record
  POST /clinical/records/removed/{id}/restore                  put it back, exactly as it was

A real patient was used for training and filler lab tests, notes and scans landed on their record. Removing one
takes it out of every list, the patient's history and the reports, so the true record is clean. Nothing is lost:
the rows are kept whole in royan_removed_records with who removed them and why, and an audit event is written.
A dispensed prescription cannot be removed (stock has moved): return the drug first. Bills are not touched: revise
the bill if the entry was charged.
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


def _cols(conn, table: str) -> set:
    from src.fin.db import q
    return {r["c"] for r in q(conn, "SELECT column_name AS c FROM information_schema.columns WHERE table_name = %s", (table,))}


def _rows(conn, table: str, col: str, ids: List[Any]) -> List[Dict[str, Any]]:
    from src.fin.db import q
    if not ids or col not in _cols(conn, table):
        return []
    return [r["j"] for r in q(conn, f"SELECT to_jsonb(t) AS j FROM {table} t WHERE {col} = ANY(%s)", (ids,))]


@router.post("/remove")
def remove_record(body: RemoveBody, user=Depends(require_role(*ROLES))):
    from src.fin.db import ex, q1, tx
    k = KINDS[body.kind]
    table = k["table"]
    who = user.get("name") or user.get("sub")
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
        ex(conn, f"DELETE FROM {table} WHERE id = %s", (body.id,))
    audit_event("record_entry_removed", {"kind": body.kind, "id": body.id, "label": row["label"], "reason": body.reason,
                                         "patient_id": rec.get("patient_id"), "archive_id": saved["id"]},
                actor_id=user.get("sub"), subject_type=table, subject_id=str(body.id))
    return {"ok": True, "archive_id": saved["id"], "label": row["label"]}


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
