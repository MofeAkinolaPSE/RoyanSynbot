"""Notes not finished yet (client, 18 Dec 2026): a doctor's unsigned note is saved as it is written, on any computer, and every
one of them is listed until it is signed. With it, the visits this doctor saw that have no doctor's note at all."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

CLINICIANS = {"doctor", "nurse", "physiotherapist", "admin"}      # may add an addendum, under their own name, to any note


def save(encounter_id: int, user_id: str, name: str, draft: Dict[str, Any], missing: List[str]) -> str:
    with tx() as conn:
        if not q1(conn, "SELECT 1 FROM royan_encounters WHERE id = %s", (encounter_id,)):
            raise LookupError("Visit not found")
        return q1(conn, """INSERT INTO royan_note_drafts (encounter_id, user_id, user_name, draft, missing) VALUES (%s, %s, %s, %s, %s)
                           ON CONFLICT (encounter_id, user_id) DO UPDATE SET draft = EXCLUDED.draft, missing = EXCLUDED.missing,
                                  user_name = EXCLUDED.user_name, saved_at = now() RETURNING saved_at""",
                  (encounter_id, user_id, name, json.dumps(draft), missing))["saved_at"].isoformat()


def of_visit(encounter_id: int, user_id: str, read_others: bool = False) -> Dict[str, Any]:
    """This person's own draft on the visit, and who else has one. A doctor reads the others too (client, 24 Dec 2026: the
    doctor who reviews the results could not see the first doctor's note, not signed yet, so could not prescribe from it)."""
    with tx() as conn:
        rows = q(conn, "SELECT user_id, user_name, draft, missing, saved_at FROM royan_note_drafts WHERE encounter_id = %s ORDER BY saved_at DESC", (encounter_id,))
    mine = next((r for r in rows if r["user_id"] == user_id), None)
    return {"mine": {"draft": mine["draft"], "saved_at": mine["saved_at"]} if mine else None,
            "others": [{"user_id": r["user_id"], "name": r["user_name"], "saved_at": r["saved_at"], "missing": r["missing"],
                        **({"draft": r["draft"]} if read_others else {})} for r in rows if r["user_id"] != user_id]}


def of_patient(patient_id: int, user_id: str, encounter_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Every note of this patient not signed yet, on any visit, the reader's own included, but the one they are writing on
    this visit: Copy forward offers them (client, 24 Dec 2026: copy forward a note signed or not)."""
    with tx() as conn:
        return q(conn, """SELECT d.encounter_id, d.user_id, d.user_name, d.draft, d.saved_at, e.created_at AS visit_at, e.queue_number,
                                 d.user_id = %(u)s AS mine
                          FROM royan_note_drafts d JOIN royan_encounters e ON e.id = d.encounter_id
                          WHERE e.patient_id = %(p)s AND NOT (d.user_id = %(u)s AND d.encounter_id = %(e)s)
                          ORDER BY d.saved_at DESC LIMIT 20""", {"p": patient_id, "u": user_id, "e": encounter_id or -1})


def take_over(encounter_id: int, from_user: str, user_id: str, name: str, draft: Dict[str, Any]) -> Dict[str, Any]:
    """Another doctor carries on a colleague's note not signed yet on this visit: it becomes theirs to finish and sign (the
    colleague's copy leaves their list), and the signed note says who began it."""
    if from_user == user_id:
        raise ValueError("This note is already yours")
    with tx() as conn:
        theirs = q1(conn, "SELECT user_name, draft FROM royan_note_drafts WHERE encounter_id = %s AND user_id = %s FOR UPDATE",
                    (encounter_id, from_user))
        if not theirs:
            raise LookupError("That note has been signed or taken over already")
        begun = (theirs["draft"] or {}).get("begun_by") or theirs["user_name"]
        mine = {**draft, "begun_by": begun}
        at = q1(conn, """INSERT INTO royan_note_drafts (encounter_id, user_id, user_name, draft) VALUES (%s, %s, %s, %s)
                         ON CONFLICT (encounter_id, user_id) DO UPDATE SET draft = EXCLUDED.draft, user_name = EXCLUDED.user_name, saved_at = now()
                         RETURNING saved_at""", (encounter_id, user_id, name, json.dumps(mine)))["saved_at"]
        ex(conn, "DELETE FROM royan_note_drafts WHERE encounter_id = %s AND user_id = %s", (encounter_id, from_user))
    return {"saved_at": at.isoformat(), "begun_by": begun}


def begun_by(encounter_id: int, user_id: str) -> Optional[str]:
    """Who began the note this person is about to sign, when it was a colleague's."""
    with tx() as conn:
        r = q1(conn, "SELECT draft ->> 'begun_by' AS b FROM royan_note_drafts WHERE encounter_id = %s AND user_id = %s", (encounter_id, user_id))
    return r["b"] if r else None


def drop(encounter_id: int, user_id: str) -> None:
    with tx() as conn:
        ex(conn, "DELETE FROM royan_note_drafts WHERE encounter_id = %s AND user_id = %s", (encounter_id, user_id))


_WHO = "e.id AS encounter_id, e.patient_id, e.queue_number, e.status, e.created_at AS visit_at, e.chief_complaint, e.bed_id, p.mrn, trim(concat_ws(' ', p.first_name, p.last_name)) AS patient_name"


def to_finish(user_id: str, staff_id: Optional[str]) -> Dict[str, Any]:
    """This person's notes waiting to be signed, and their visits of the last 14 days with no doctor's note."""
    with tx() as conn:
        drafts = q(conn, f"""SELECT {_WHO}, d.saved_at, d.missing, d.draft #>> '{{subjective,chief_complaint}}' AS about
                             FROM royan_note_drafts d JOIN royan_encounters e ON e.id = d.encounter_id JOIN royan_patients p ON p.id = e.patient_id
                             WHERE d.user_id = %s ORDER BY d.saved_at DESC LIMIT 100""", (user_id,))
        none = q(conn, f"""SELECT {_WHO} FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
                           WHERE e.doctor_id::text = %s AND e.external_source IS NULL AND e.created_at > now() - interval '14 days'
                             AND (e.status IN ('lab_ordered', 'awaiting_results', 'billing_pending', 'discharged')
                                  OR (e.status IN ('consulting', 'in_consultation') AND e.created_at < now() - interval '12 hours'))
                             AND NOT EXISTS (SELECT 1 FROM royan_encounter_notes n WHERE n.encounter_id = e.id AND n.note_type NOT IN ('nursing', 'handover'))
                             AND NOT EXISTS (SELECT 1 FROM royan_note_drafts d WHERE d.encounter_id = e.id AND d.user_id = %s)
                           ORDER BY e.created_at DESC LIMIT 100""", (staff_id, user_id)) if staff_id else []
    return {"drafts": drafts, "none": none, "count": len(drafts) + len(none)}
