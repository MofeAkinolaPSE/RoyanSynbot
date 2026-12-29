"""'Prompt doctor' (item 4.2): the front desk or a nurse tells a doctor that a patient needs them.

The reason is one of: the patient is waiting, there is an urgent result, the patient needs attention, or something else
(with a note). The prompt goes to the doctor in the app (a pop-up on any page, and their inbox) when they have a login,
and by SMS and/or email to the phone and email on their staff record. SMS and email go through the hospital's Termii
and SMTP settings (item 4.5); until those are set the message is logged instead of sent, and the sender is told so.

The doctor answers from the pop-up (coming now / in 10 minutes / seen / can't come) and the answer goes back to the
sender at once. The same doctor cannot be prompted about the same patient again within 3 minutes.
"""
from __future__ import annotations
from src.constants import client_name

import json
import logging
import re
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.realtime import realtime_hub

logger = logging.getLogger(__name__)

REASONS = {
    "waiting": "Patient waiting for you",
    "urgent_result": "Urgent result to review",
    "attention": "Patient needs attention",
    "other": "Please see this patient",
}
RESPONSES = {
    "coming": "Coming now",
    "ten_minutes": "Coming in 10 minutes",
    "seen": "Seen / dealt with",
    "cannot": "Can't come - ask another doctor",
}
REPEAT_MINUTES = 3
_UUID = re.compile(r"^[0-9a-fA-F-]{36}$")


class PromptError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _push(users: List[str], payload: Dict[str, Any]) -> None:
    try:
        realtime_hub.publish("workspace_updates", {**payload, "users": users})
    except Exception as exc:
        logger.warning("doctor prompt push failed: %s", exc)


def _doctor(conn, staff_id: Optional[str], user_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """The doctor's staff record and login, by staff id or by login id."""
    if staff_id and _UUID.match(str(staff_id)):
        where, arg = "s.id = %s::uuid", staff_id
    elif user_id and _UUID.match(str(user_id)):
        where, arg = "s.user_id = %s::uuid OR (s.id IS NULL AND u.id = %s::uuid)", user_id
    else:
        return None
    sql = f"""SELECT s.id::text AS staff_id, u.id::text AS user_id,
                     COALESCE(NULLIF(s.full_name, ''), u.email) AS name, CASE WHEN s.metadata->'personal'->>'sms_prompts' = 'false' THEN NULL ELSE NULLIF(trim(s.phone), '') END AS phone,
                     COALESCE(NULLIF(s.email, ''), u.email) AS email, COALESCE(u.is_active, false) AS has_login
              FROM royan_staff s FULL JOIN royan_users u ON u.id = s.user_id
              WHERE {where} LIMIT 1"""
    d = q1(conn, sql, (arg, arg) if "OR" in where else (arg,))
    if d and d.get("email") and d["email"].endswith("@placeholder.local"):
        d["email"] = None
    if d and not d["has_login"]:
        d["user_id"] = None
    return d


def _where(conn, enc: Dict[str, Any]) -> str:
    bed = q1(conn, """SELECT concat_ws(' · ', w.name, r.name, 'bed ' || b.bed_number) AS at FROM royan_beds b
                      LEFT JOIN royan_wards w ON w.id = b.ward_id LEFT JOIN royan_rooms r ON r.id = b.room_id
                      WHERE b.current_encounter_id = %s LIMIT 1""", (enc["id"],))
    if bed and bed.get("at"):
        return bed["at"]
    return " · ".join(x for x in (enc.get("department"), enc.get("consulting_room"),
                                  f"ticket {enc['queue_number']}" if enc.get("queue_number") else None) if x)


def contact_options(staff_id: Optional[str], user_id: Optional[str] = None) -> Dict[str, Any]:
    """What a prompt to this doctor can use: app (has a login), sms (phone on file), email (email on file)."""
    with tx() as conn:
        d = _doctor(conn, staff_id, user_id)
    if not d:
        return {"found": False}
    return {"found": True, "name": d["name"], "app": bool(d["user_id"]), "sms": bool(d["phone"]), "email": bool(d["email"]),
            "phone": d["phone"], "email_address": d["email"]}


def send_prompt(encounter_id: int, sender: Dict[str, Any], reason: str, message: Optional[str], channels: List[str],
                doctor_staff_id: Optional[str] = None, doctor_user_id: Optional[str] = None) -> Dict[str, Any]:
    if reason not in REASONS:
        raise PromptError(422, f"reason must be one of {', '.join(REASONS)}")
    if reason == "other" and not (message or "").strip():
        raise PromptError(422, "Say what the doctor is needed for")
    channels = [c for c in dict.fromkeys(channels or ["app"]) if c in ("app", "sms", "email")] or ["app"]
    sender_id = str(sender.get("sub") or "")

    with tx() as conn:
        enc = q1(conn, """SELECT e.id, e.patient_id, e.status, e.department, e.consulting_room, e.queue_number,
                                 e.doctor_id::text AS doctor_id, concat_ws(' ', p.first_name, p.last_name) AS patient_name, p.mrn
                          FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id WHERE e.id = %s""", (encounter_id,))
        if not enc:
            raise PromptError(404, "Visit not found")
        if enc["status"] in ("discharged", "cancelled", "completed"):
            raise PromptError(409, "This visit is closed")
        d = _doctor(conn, doctor_staff_id or (None if doctor_user_id else enc["doctor_id"]), doctor_user_id)
        if not d:
            raise PromptError(422, "Choose the doctor to prompt - no doctor is assigned to this patient yet")
        reach = {"app": bool(d["user_id"]), "sms": bool(d["phone"]), "email": bool(d["email"])}
        if not any(reach[c] for c in channels):
            missing = {"app": "no login", "sms": "no phone on file", "email": "no email on file"}
            raise PromptError(422, f"{d['name']} cannot be reached that way ({', '.join(missing[c] for c in channels)}). "
                                   + ("Try " + " or ".join({"app": "the app", "sms": "SMS", "email": "email"}[c] for c, ok in reach.items() if ok) + "."
                                      if any(reach.values()) else "Add their phone number on their staff record."))
        recent = q1(conn, """SELECT EXTRACT(EPOCH FROM now() - sent_at)::int / 60 AS mins FROM royan_doctor_prompts
                             WHERE encounter_id = %s AND (doctor_staff_id::text = %s OR doctor_user_id::text = %s)
                               AND sent_at > now() - make_interval(mins => %s) AND response IS NULL
                             ORDER BY sent_at DESC LIMIT 1""",
                    (encounter_id, d["staff_id"] or "", d["user_id"] or "", REPEAT_MINUTES))
        if recent:
            raise PromptError(429, f"{d['name']} was prompted about this patient {recent['mins'] or 'less than 1'} min ago "
                                   f"and has not answered yet. Wait a few minutes, or prompt another doctor.")
        sender_name = (q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text = %s LIMIT 1", (sender_id,)) or {}).get("full_name") \
            or sender.get("email") or "A colleague"
        where = _where(conn, enc)
        patient = (enc["patient_name"] or "").strip() or f"Patient {enc['patient_id']}"
        label = REASONS[reason]
        note = (message or "").strip()[:300]
        row = q1(conn, """INSERT INTO royan_doctor_prompts (encounter_id, patient_id, doctor_staff_id, doctor_user_id, reason, message,
                                                           channels, sent_by, sent_by_name)
                          VALUES (%s, %s, %s::uuid, %s::uuid, %s, %s, %s, %s, %s) RETURNING id""",
                 (encounter_id, enc["patient_id"], d["staff_id"], d["user_id"], reason, note or None, channels,
                  sender_id if _UUID.match(sender_id) else None, sender_name))
        pid = row["id"]

        delivery: Dict[str, Any] = {}
        if "app" in channels:
            if d["user_id"]:
                from src.services.staff_workspace import notify
                notify(conn, [d["user_id"]], "doctor_prompt", "action", f"{label}: {patient}",
                       " · ".join(x for x in (where, enc["mrn"], note, f"from {sender_name}") if x),
                       link_type="doctor_prompt", link_id=str(pid), actor=sender_id if _UUID.match(sender_id) else None)
                delivery["app"] = {"status": "sent"}
            else:
                delivery["app"] = {"status": "skipped", "why": "no login"}

    # SMS / email outside the transaction: a slow provider must not hold the row lock
    text = f"{client_name()}: {label} - {patient}" + (f" ({enc['mrn']})" if enc["mrn"] else "") \
        + (f", {where}" if where else "") + (f". {note}" if note else "") + f". From {sender_name}."
    if "sms" in channels:
        delivery["sms"] = _send("sms", d["phone"], text[:300], None, enc["patient_id"], sender_id)
    if "email" in channels:
        delivery["email"] = _send("email", d["email"], text, f"{label}: {patient}", enc["patient_id"], sender_id)
    with tx() as conn:
        ex(conn, "UPDATE royan_doctor_prompts SET delivery = %s::jsonb WHERE id = %s", (json.dumps(delivery), pid))
    if d["user_id"] and "app" in channels:
        _push([d["user_id"]], {"event": "doctor_prompt", "prompt_id": pid, "encounter_id": encounter_id})
    return {"ok": True, "prompt_id": pid, "doctor": d["name"], "delivery": delivery}


def _send(channel: str, to: Optional[str], text: str, subject: Optional[str], patient_id: Any, sender_id: str) -> Dict[str, Any]:
    if not to:
        return {"status": "skipped", "why": "no phone on file" if channel == "sms" else "no email on file"}
    from src.routers.notifications import _dispatch, _log_message
    res = _dispatch(channel, to, text, subject)
    try:
        _log_message(channel, to, text, res.get("status", "failed"), res.get("provider_message_id", ""),
                     actor_id=sender_id or None, campaign_name="doctor_prompt", error=res.get("error"))
    except Exception as exc:
        logger.warning("doctor prompt log failed: %s", exc)
    out = {"status": res.get("status", "failed"), "to": to}
    if res.get("stub"):
        out = {"status": "not_set_up", "to": to, "why": "SMS / email is not set up yet (item 4.5)"}
    elif res.get("error"):
        out["why"] = res["error"][:200]
    return out


_PROMPT_SQL = """
    SELECT d.id, d.encounter_id, d.patient_id, d.reason, d.message, d.channels, d.delivery, d.sent_by::text AS sent_by,
           d.sent_by_name, d.sent_at, d.response, d.responded_at, d.doctor_user_id::text AS doctor_user_id,
           COALESCE(s.full_name, u.email) AS doctor_name,
           concat_ws(' ', p.first_name, p.last_name) AS patient_name, p.mrn AS patient_mrn,
           e.department, e.consulting_room, e.queue_number, e.status AS encounter_status,
           (SELECT concat_ws(' · ', w.name, r.name, 'bed ' || b.bed_number) FROM royan_beds b
              LEFT JOIN royan_wards w ON w.id = b.ward_id LEFT JOIN royan_rooms r ON r.id = b.room_id
             WHERE b.current_encounter_id = d.encounter_id LIMIT 1) AS ward,
           EXTRACT(EPOCH FROM now() - d.sent_at)::int / 60 AS minutes_ago
    FROM royan_doctor_prompts d JOIN royan_patients p ON p.id = d.patient_id JOIN royan_encounters e ON e.id = d.encounter_id
    LEFT JOIN royan_staff s ON s.id = d.doctor_staff_id LEFT JOIN royan_users u ON u.id = d.doctor_user_id
"""


def _label(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    for r in rows:
        r["reason_label"] = REASONS.get(r["reason"], r["reason"])
        r["response_label"] = RESPONSES.get(r["response"]) if r.get("response") else None
    return rows


def my_open_prompts(user_id: str) -> List[Dict[str, Any]]:
    """Prompts to me today that I have not answered, on visits still open: the doctor's pop-up."""
    with tx() as conn:
        return _label(q(conn, _PROMPT_SQL + """ WHERE d.doctor_user_id = %s::uuid AND d.response IS NULL
                                                  AND d.sent_at > now() - interval '12 hours'
                                                  AND e.status NOT IN ('discharged', 'cancelled', 'completed')
                                                ORDER BY d.sent_at""", (user_id,)))


def encounter_prompts(encounter_id: int) -> List[Dict[str, Any]]:
    with tx() as conn:
        return _label(q(conn, _PROMPT_SQL + " WHERE d.encounter_id = %s ORDER BY d.sent_at DESC LIMIT 20", (encounter_id,)))


def respond(prompt_id: int, user_id: str, response: str) -> Dict[str, Any]:
    """The doctor's answer. It goes back to whoever sent the prompt (inbox + live toast)."""
    if response not in RESPONSES:
        raise PromptError(422, f"response must be one of {', '.join(RESPONSES)}")
    with tx() as conn:
        p = q1(conn, _PROMPT_SQL + " WHERE d.id = %s", (prompt_id,))
        if not p:
            raise PromptError(404, "Prompt not found")
        if p["doctor_user_id"] != user_id:
            raise PromptError(403, "This prompt was sent to another doctor")
        if p["response"]:
            return {"ok": True, "already": True, "response": p["response"]}
        ex(conn, "UPDATE royan_doctor_prompts SET response = %s, responded_at = now() WHERE id = %s", (response, prompt_id))
        ex(conn, """UPDATE staff_notifications SET read_at = now() WHERE user_id = %s::uuid AND link_type = 'doctor_prompt'
                    AND link_id = %s AND read_at IS NULL""", (user_id, str(prompt_id)))
        patient = (p["patient_name"] or "").strip()
        if p["sent_by"]:
            from src.services.staff_workspace import notify
            notify(conn, [p["sent_by"]], "doctor_prompt_reply", "action" if response == "cannot" else "info",
                   f"{p['doctor_name']}: {RESPONSES[response]}", f"{patient} · {p['reason_label'] if 'reason_label' in p else REASONS[p['reason']]}",
                   link_type="doctor_prompt", link_id=str(prompt_id), actor=user_id)
    if p["sent_by"]:
        _push([p["sent_by"]], {"event": "doctor_prompt_reply", "prompt_id": prompt_id, "doctor": p["doctor_name"],
                               "patient": patient, "response": response, "response_label": RESPONSES[response]})
    return {"ok": True, "response": response}
