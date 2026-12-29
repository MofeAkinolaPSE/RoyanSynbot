"""Patient feedback forms (item 8.8, brought forward 5 Dec with the replies inbox).

QA sends a short link by SMS or email - to one patient, or to many as a bulk campaign. The patient taps it, answers a
few questions (stars, a choice, yes/no, a comment) and the answers land in the platform: Digital Engagement >
Feedback, for Quality & Safety. No email to check, no sign-in for the patient.

Protecting the system from the public (client: "continuous clicking must not overload our system"):
  - each link is a random one-time token; only its SHA-256 hash is stored, so a database leak gives no working links;
  - the form page is the static app shell plus ONE small indexed lookup to load and ONE insert to submit - nothing
    else in the system is reachable from it, and it returns no patient data beyond the first name;
  - a link answers once and expires after 30 days; reloading it costs a single lookup;
  - the public endpoints are rate-limited per IP, per link, and overall (services/feedback.py:limit_public).

Google relay (user, 6 Dec: "the only thing we're really exposing is Google"), used when FEEDBACK_RELAY_SECRET is set:
  - FEEDBACK_PUBLIC_URL is a Google Apps Script web app (deploy/feedback-relay). Patients open the form there; the
    hospital system's address is never in their message and the system takes no patient traffic at all.
  - A link is `<request id>.<form id>.<expiry day>.<HMAC>` signed with the shared secret, so Google checks it without
    calling us, and it carries no name, phone or MRN. One-time use and expiry are enforced on both sides.
  - Every FEEDBACK_SYNC_SECONDS the app (outbound) sends the current forms, collects new answers and "link opened"
    events, and acknowledges them so the script deletes them from the Sheet: answers stay at Google only minutes.
"""
from __future__ import annotations
from src.constants import client_name

import base64
import datetime as dt
import hashlib
import hmac
import logging
import json
import os
import re
import secrets
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

TYPES = {"stars", "choice", "yesno", "text"}


class FeedbackError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def link_base(origin: Optional[str] = None) -> Optional[str]:
    """Where patients open the form: FEEDBACK_PUBLIC_URL only.

    Never the app's own address (user, 6 Dec): the app holds the whole hospital record, so a link sent to thousands of
    patients must not advertise where it lives. FEEDBACK_PUBLIC_URL is a separate, feedback-only address. `origin` is
    accepted for old callers and deliberately ignored."""
    base = (os.getenv("FEEDBACK_PUBLIC_URL") or "").strip()
    return base.rstrip("/") or None


def _relay_secret() -> str:
    return (os.getenv("FEEDBACK_RELAY_SECRET") or "").strip()


def relay_mode() -> bool:
    """Feedback runs through the Google Apps Script relay (deploy/feedback-relay)."""
    return len(_relay_secret()) >= 32 and bool(link_base())


def short_base() -> Optional[str]:
    """FEEDBACK_SHORT_URL: the short-link redirect (deploy/feedback-relay/short-link-worker.js). An SMS cannot hide a
    link behind words, so with this set the SMS shows a short address instead of the long Google one (user, 6 Dec)."""
    return (os.getenv("FEEDBACK_SHORT_URL") or "").strip().rstrip("/") or None


def link_for(base: str, token: str) -> str:
    if relay_mode():
        short = short_base()
        return f"{short}/{token}" if short else f"{base}?t={token}"
    return f"{base}/f/{token}"


def _sign(payload: str) -> str:
    mac = hmac.new(_relay_secret().encode(), payload.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).decode().rstrip("=")[:22]


LINK_DAYS = 30
FEEDBACK_LINK_LABEL = "Click here to share your feedback"   # the email button; the address itself is never shown


# ── Forms ─────────────────────────────────────────────────────────────────────

def _clean_questions(qs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not qs:
        raise FeedbackError(422, "Add at least one question")
    if len(qs) > 15:
        raise FeedbackError(422, "Keep it to 15 questions or fewer - long forms do not get answered")
    out, seen = [], set()
    for i, qn in enumerate(qs):
        t = (qn.get("type") or "").lower()
        label = (qn.get("label") or "").strip()
        if t not in TYPES:
            raise FeedbackError(422, f"Question {i + 1}: type must be stars, choice, yes/no or text")
        if not label:
            raise FeedbackError(422, f"Question {i + 1} has no wording")
        qid = re.sub(r"[^a-z0-9_]", "", (qn.get("id") or "").lower()) or f"q{i + 1}"
        while qid in seen:
            qid += "x"
        seen.add(qid)
        item = {"id": qid, "type": t, "label": label[:200], "required": bool(qn.get("required"))}
        if t == "choice":
            opts = [str(o).strip()[:80] for o in (qn.get("options") or []) if str(o).strip()]
            if len(opts) < 2:
                raise FeedbackError(422, f"Question {i + 1}: give at least two choices")
            item["options"] = opts[:8]
        out.append(item)
    return out


def list_forms() -> List[Dict[str, Any]]:
    with tx() as conn:
        return q(conn, """SELECT f.id, f.title, f.intro, f.questions, f.active, f.created_at, f.updated_at,
                                 (SELECT count(*) FROM royan_feedback_requests r WHERE r.form_id = f.id) AS sent,
                                 (SELECT count(*) FROM royan_feedback_requests r WHERE r.form_id = f.id AND r.opened_at IS NOT NULL) AS opened,
                                 (SELECT count(*) FROM royan_feedback_responses x WHERE x.form_id = f.id) AS responses,
                                 (SELECT round(avg(rating), 1) FROM royan_feedback_responses x WHERE x.form_id = f.id) AS avg_rating
                          FROM royan_feedback_forms f ORDER BY f.active DESC, f.id""")


def save_form(form_id: Optional[int], data: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    title = (data.get("title") or "").strip()
    if not title:
        raise FeedbackError(422, "Give the form a title")
    qs = _clean_questions(data.get("questions") or [])
    intro = (data.get("intro") or "").strip()[:500] or None
    with tx() as conn:
        if form_id:
            answered = q1(conn, "SELECT count(*) AS n FROM royan_feedback_responses WHERE form_id = %s", (form_id,))["n"]
            old = q1(conn, "SELECT questions FROM royan_feedback_forms WHERE id = %s", (form_id,))
            if not old:
                raise FeedbackError(404, "Form not found")
            if answered and [x["id"] for x in old["questions"]] != [x["id"] for x in qs]:
                raise FeedbackError(409, "This form already has answers - adding or removing questions would mix them up. Make a copy instead.")
            r = q1(conn, """UPDATE royan_feedback_forms SET title = %s, intro = %s, questions = %s::jsonb, active = %s, updated_at = now()
                            WHERE id = %s RETURNING id""", (title, intro, json.dumps(qs), bool(data.get("active", True)), form_id))
        else:
            r = q1(conn, """INSERT INTO royan_feedback_forms (title, intro, questions, created_by) VALUES (%s, %s, %s::jsonb, %s) RETURNING id""",
                   (title, intro, json.dumps(qs), str(user.get("sub") or "") or None))
    return next(f for f in list_forms() if f["id"] == r["id"])


def new_request(conn, form_id: int, patient_id: Optional[int], channel: Optional[str], recipient: Optional[str],
                campaign_id: Optional[int] = None) -> str:
    """A one-time link token for one patient. The token itself is returned once and never stored."""
    if relay_mode():
        # Signed, so the Google relay can check it on its own: <request>.<form>.<expiry day>.<signature>
        rid = q1(conn, """INSERT INTO royan_feedback_requests (form_id, token_hash, patient_id, campaign_id, channel, recipient, expires_at)
                          VALUES (%s, %s, %s, %s, %s, %s, now() + make_interval(days => %s)) RETURNING id""",
                 (form_id, "pending-" + secrets.token_hex(16), patient_id, campaign_id, channel, recipient, LINK_DAYS))["id"]
        exp_day = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=LINK_DAYS)).timestamp() // 86400
        payload = f"{rid}.{form_id}.{int(exp_day)}"
        token = f"{payload}.{_sign(payload)}"
        ex(conn, "UPDATE royan_feedback_requests SET token_hash = %s WHERE id = %s", (_hash(token), rid))
        return token
    token = secrets.token_urlsafe(12)                       # 16 characters: short enough for an SMS
    ex(conn, """INSERT INTO royan_feedback_requests (form_id, token_hash, patient_id, campaign_id, channel, recipient)
                VALUES (%s, %s, %s, %s, %s, %s)""", (form_id, _hash(token), patient_id, campaign_id, channel, recipient))
    return token


def send_one(form_id: int, patient_id: int, channel: str, message: Optional[str], origin: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    """Send the form to one patient now, by SMS or email, using the contact on their record."""
    from src.routers.notifications import _dispatch, _log_message
    from src.services.campaigns import render
    base = link_base(origin)
    if not base:
        raise FeedbackError(503, "Feedback links are switched off until IT sets the feedback-only address (FEEDBACK_PUBLIC_URL)")
    with tx() as conn:
        f = q1(conn, "SELECT id, title, active FROM royan_feedback_forms WHERE id = %s", (form_id,))
        if not f or not f["active"]:
            raise FeedbackError(404, "Form not found or switched off")
        p = q1(conn, "SELECT id, mrn, first_name, last_name, phone, phone_intl, email FROM royan_patients WHERE id = %s", (patient_id,))
        if not p:
            raise FeedbackError(404, "Patient not found")
        if channel == "auto":                  # whatever the record has: SMS first, else email
            channel = "sms" if p["phone_intl"] else "email"
        to = p["phone_intl"] if channel == "sms" else (p["email"] or "").strip().lower()
        if not to:
            raise FeedbackError(422, "This patient has no " + ("mobile number" if channel == "sms" else "email") + " on file")
        token = new_request(conn, form_id, p["id"], channel, to)
    text = message or default_message(channel)
    if "{link}" not in text:
        text = text.rstrip() + " {link}"
    text = render(text, p["first_name"], f"{p['first_name'] or ''} {p['last_name'] or ''}", p["mrn"]).replace("{link}", link_for(base, token))
    r = _dispatch(channel, to, text, f["title"] + " - " + client_name(), link_label=FEEDBACK_LINK_LABEL)
    _log_message(channel, to, text, r["status"], r.get("provider_message_id", ""), patient_id=p["id"],
                 actor_id=str(user.get("sub") or "") or None, campaign_name="feedback_form",
                 error=r.get("error"))
    if r["status"] != "sent":
        raise FeedbackError(502, r.get("error") or "Not sent")
    return {"ok": True, "to": to, "channel": channel}


# ── After-discharge queue (user, 6 Dec) ───────────────────────────────────────
# Once a visit is discharged (Front Desk / the clinician closes the encounter), the patient shows here for QA to send
# the feedback form - one at a time, or "send to everyone not yet sent" as one SMS-or-email campaign.

PERIODS = {"today": (0, 1), "yesterday": (1, 0), "7d": (6, 1)}   # (days back for the start, days ahead for the end)


def discharge_queue(period: str = "today") -> Dict[str, Any]:
    back, ahead = PERIODS.get(period, PERIODS["today"])
    from src.services.campaigns import EMAIL_SQL
    with tx() as conn:
        rows = q(conn, """
            WITH win AS (SELECT (date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') - make_interval(days => %s)) AT TIME ZONE 'Africa/Lagos' AS a,
                                (date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') + make_interval(days => %s)) AT TIME ZONE 'Africa/Lagos' AS b),
            last AS (
                SELECT DISTINCT ON (e.patient_id) e.id AS encounter_id, e.patient_id, e.department, e.encounter_type, e.discharge_at
                FROM royan_encounters e, win
                WHERE e.status = 'discharged' AND e.discharge_at >= win.a AND e.discharge_at < win.b AND e.patient_id IS NOT NULL
                ORDER BY e.patient_id, e.discharge_at DESC)
            SELECT l.*, p.mrn, trim(concat_ws(' ', p.first_name, p.last_name)) AS name, p.phone, p.email,
                   p.phone_intl IS NOT NULL AS has_sms, coalesce(btrim(p.email) ~ %s, false) AS has_email,
                   fr.sent_at, fr.channel AS sent_by, fr.opened_at, fr.submitted_at,
                   EXISTS (SELECT 1 FROM royan_campaign_recipients cr JOIN royan_message_campaigns c ON c.id = cr.campaign_id
                           WHERE cr.patient_id = l.patient_id AND c.feedback_form_id IS NOT NULL
                             AND cr.status IN ('pending', 'sending') AND c.status IN ('queued', 'sending', 'paused')) AS queued
            FROM last l JOIN royan_patients p ON p.id = l.patient_id
            LEFT JOIN LATERAL (SELECT r.sent_at, r.channel, r.opened_at, r.submitted_at FROM royan_feedback_requests r
                               WHERE r.patient_id = l.patient_id
                                 AND r.sent_at >= date_trunc('day', l.discharge_at AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos'
                               ORDER BY r.sent_at DESC LIMIT 1) fr ON true
            ORDER BY l.discharge_at DESC""", (back, ahead, EMAIL_SQL))
    waiting = [r for r in rows if not r["sent_at"] and not r["queued"] and (r["has_sms"] or r["has_email"])]
    return {"period": period, "rows": rows, "total": len(rows), "waiting": len(waiting),
            "no_contact": sum(1 for r in rows if not r["has_sms"] and not r["has_email"]),
            "sent": sum(1 for r in rows if r["sent_at"]), "answered": sum(1 for r in rows if r["submitted_at"])}


def send_queue(form_id: int, period: str, user: Dict[str, Any], origin: Optional[str] = None) -> Dict[str, Any]:
    """Everyone in the queue not sent yet gets the form once - SMS if they have a mobile, else email - through the
    campaign sender (batched, opt-outs respected)."""
    from src.services.campaigns import create, CampaignError
    ids = [r["patient_id"] for r in discharge_queue(period)["rows"]
           if not r["sent_at"] and not r["queued"] and (r["has_sms"] or r["has_email"])]
    if not ids:
        raise FeedbackError(422, "Everyone here has been sent the form already, or has no phone or email on file")
    with tx() as conn:
        f = q1(conn, "SELECT title FROM royan_feedback_forms WHERE id = %s AND active", (form_id,))
    if not f:
        raise FeedbackError(404, "Form not found or switched off")
    label = {"today": "today", "yesterday": "yesterday", "7d": "last 7 days"}.get(period, period)
    try:
        c = create("auto", f"Feedback - discharged {label} ({dt.datetime.now(dt.timezone(dt.timedelta(hours=1))):%d %b %H:%M})",
                   queue_message(), f["title"] + " - " + client_name(), {"mode": "picked", "patient_ids": ids}, user,
                   feedback_form_id=form_id, origin=origin)
    except CampaignError as exc:
        raise FeedbackError(exc.status, exc.detail)
    return {"ok": True, "queued": c["total"], "campaigns": [x["id"] for x in c.get("campaigns", [c])]}


# The link sits on its own line: an email shows it as a "Click here to share your feedback" button.
def queue_message() -> str:
    return "Dear {first_name}, thanks for visiting " + client_name() + ". How did we do? (1 min)\n\n{link}"


def default_message(channel: str) -> str:
    if channel == "sms":   # short, so with a short link it stays one SMS unit
        return "Dear {first_name}, thanks for visiting " + client_name() + ". How did we do? (1 min) {link}"
    return ("Dear {first_name},\n\nThank you for choosing " + client_name() + ". We would be grateful if you could tell us how your visit went - "
            "it takes about a minute and goes straight to our Quality team:\n\n{link}\n\nKind regards,\n" + client_name())


# ── The public form ───────────────────────────────────────────────────────────

def public_get(token: str) -> Dict[str, Any]:
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", token or ""):
        raise FeedbackError(404, "This link is not valid")
    with tx() as conn:
        r = q1(conn, """SELECT r.id, r.submitted_at, r.expires_at < now() AS expired, r.opened_at, f.title, f.intro, f.questions, f.active,
                               p.first_name
                        FROM royan_feedback_requests r JOIN royan_feedback_forms f ON f.id = r.form_id
                        LEFT JOIN royan_patients p ON p.id = r.patient_id WHERE r.token_hash = %s""", (_hash(token),))
        if not r:
            raise FeedbackError(404, "This link is not valid")
        if r["submitted_at"]:
            raise FeedbackError(410, "Thank you - we already have your answers.")
        if r["expired"] or not r["active"]:
            raise FeedbackError(410, "This link has expired.")
        if not r["opened_at"]:
            ex(conn, "UPDATE royan_feedback_requests SET opened_at = now() WHERE id = %s", (r["id"],))
    return {"title": r["title"], "intro": r["intro"], "questions": r["questions"],
            "first_name": (r["first_name"] or "").strip().title() or None, "hospital": client_name()}


_REQ_SQL = """SELECT r.id, r.form_id, r.patient_id, r.submitted_at, r.expires_at < now() AS expired, f.questions, f.active, f.title
              FROM royan_feedback_requests r JOIN royan_feedback_forms f ON f.id = r.form_id
              WHERE r.token_hash = %s FOR UPDATE OF r"""


def _store(conn, r: Dict[str, Any], answers: Dict[str, Any], submitted_at: Optional[str] = None) -> Optional[int]:
    """Check the answers against the form and save them. Returns the star rating used for averages (or None)."""
    if not isinstance(answers, dict) or len(json.dumps(answers)) > 20000:
        raise FeedbackError(422, "Answers are not valid")
    clean: Dict[str, Any] = {}
    rating, texts = None, []
    for qn in r["questions"]:
        v = answers.get(qn["id"])
        if v in (None, "", []):
            if qn.get("required"):
                raise FeedbackError(422, f"Please answer: {qn['label']}")
            continue
        if qn["type"] == "stars":
            try:
                v = int(v)
            except (TypeError, ValueError):
                raise FeedbackError(422, f"{qn['label']}: choose 1 to 5 stars")
            if not 1 <= v <= 5:
                raise FeedbackError(422, f"{qn['label']}: choose 1 to 5 stars")
            rating = rating if rating is not None else v
        elif qn["type"] == "choice":
            if v not in qn.get("options", []):
                raise FeedbackError(422, f"{qn['label']}: choose one of the options")
        elif qn["type"] == "yesno":
            if not isinstance(v, bool):
                v = str(v).lower() in ("yes", "true", "1")
        else:
            v = str(v).strip()[:2000]
            texts.append(v)
        clean[qn["id"]] = v
    ex(conn, """INSERT INTO royan_feedback_responses (request_id, form_id, patient_id, answers, rating, comment, submitted_at)
                VALUES (%s, %s, %s, %s::jsonb, %s, %s, coalesce(%s::timestamptz, now()))""",
       (r["id"], r["form_id"], r["patient_id"], json.dumps(clean), rating, "\n".join(texts)[:4000] or None, submitted_at))
    ex(conn, "UPDATE royan_feedback_requests SET submitted_at = coalesce(%s::timestamptz, now()), opened_at = coalesce(opened_at, %s::timestamptz, now()) WHERE id = %s",
       (submitted_at, submitted_at, r["id"]))
    return rating


def public_submit(token: str, answers: Dict[str, Any]) -> Dict[str, Any]:
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", token or ""):
        raise FeedbackError(404, "This link is not valid")
    with tx() as conn:
        r = q1(conn, _REQ_SQL, (_hash(token),))
        if not r:
            raise FeedbackError(404, "This link is not valid")
        if r["submitted_at"]:
            raise FeedbackError(410, "Thank you - we already have your answers.")
        if r["expired"] or not r["active"]:
            raise FeedbackError(410, "This link has expired.")
        rating = _store(conn, r, answers)
    if rating is not None and rating <= 2:
        _alert_low(r["title"], rating, r["patient_id"])
    return {"ok": True}


# ── Google relay: collect answers (outbound only) ─────────────────────────────

def relay_state() -> Dict[str, Any]:
    with tx() as conn:
        st = q1(conn, "SELECT last_seq, last_open_seq, synced_at, last_error, collected FROM royan_feedback_relay_state WHERE id = 1") or {}
    return {"configured": relay_mode(), **st}


def relay_sync() -> Dict[str, Any]:
    """Send the forms to the Google relay, collect new answers and "opened" events, and acknowledge what was
    collected last time so Google deletes it. Safe to run at any time; each answer is saved once."""
    import requests
    if not relay_mode():
        return {"skipped": "the Google relay is not set up (FEEDBACK_PUBLIC_URL + FEEDBACK_RELAY_SECRET)"}
    with tx() as conn:
        st = q1(conn, "SELECT last_seq, last_open_seq FROM royan_feedback_relay_state WHERE id = 1") or {"last_seq": 0, "last_open_seq": 0}
        forms = q(conn, "SELECT id, title, intro, questions, active FROM royan_feedback_forms ORDER BY id")
    body = {"action": "sync", "secret": _relay_secret(), "forms": forms,
            "ack": int(st["last_seq"]), "ack_opens": int(st["last_open_seq"])}
    try:
        resp = requests.post(link_base(), data=json.dumps(body, default=str), timeout=90,
                             headers={"Content-Type": "text/plain;charset=utf-8"})   # Apps Script answers via a redirect
        out = resp.json()
        if not out.get("ok"):
            raise RuntimeError(f"relay refused: {out.get('code') or resp.status_code}")
    except Exception as exc:
        msg = str(exc)[:300].replace(_relay_secret(), "***")
        with tx() as conn:
            ex(conn, "UPDATE royan_feedback_relay_state SET last_error = %s, synced_at = now() WHERE id = 1", (msg,))
        logging.warning("feedback relay sync failed: %s", msg)
        return {"error": msg}

    saved, skipped, low = 0, 0, []
    last_seq, last_open = int(st["last_seq"]), int(st["last_open_seq"])
    for a in out.get("responses") or []:
        seq = int(a.get("seq") or 0)
        try:
            answers = a.get("answers")
            answers = json.loads(answers) if isinstance(answers, str) else answers
            with tx() as conn:
                r = q1(conn, _REQ_SQL, (_hash(str(a.get("token") or "")),))
                if not r or r["submitted_at"]:
                    skipped += 1                         # unknown link, or already collected
                else:
                    rating = _store(conn, r, answers or {}, a.get("received_at"))
                    saved += 1
                    if rating is not None and rating <= 2:
                        low.append((r["title"], rating, r["patient_id"]))
        except FeedbackError as exc:
            skipped += 1
            logging.warning("feedback relay: answer %s refused: %s", seq, exc.detail)
        last_seq = max(last_seq, seq)
    opened = 0
    with tx() as conn:
        for o in out.get("opens") or []:
            try:
                rid = int(o.get("request_id"))
            except (TypeError, ValueError):
                continue
            ex(conn, "UPDATE royan_feedback_requests SET opened_at = coalesce(opened_at, %s::timestamptz, now()) WHERE id = %s",
               (o.get("at"), rid))
            opened += 1
            last_open = max(last_open, int(o.get("seq") or 0))
        ex(conn, """UPDATE royan_feedback_relay_state SET last_seq = %s, last_open_seq = %s, synced_at = now(), last_error = NULL,
                           collected = collected + %s WHERE id = 1""", (last_seq, last_open, saved))
    for t, rating, pid in low:
        _alert_low(t, rating, pid)
    return {"collected": saved, "skipped": skipped, "opened": opened}




def _alert_low(title: str, rating: int, patient_id: Optional[int]) -> None:
    """A 1- or 2-star answer reaches Quality & Safety straight away."""
    try:
        from src.services.staff_workspace import notify
        with tx() as conn:
            users = [r["id"] for r in q(conn, """SELECT id::text AS id FROM royan_users
                                                 WHERE 'quality_assurance' = ANY(roles) AND coalesce(is_active, true)""")]
            p = q1(conn, "SELECT concat_ws(' ', first_name, last_name) AS n, mrn FROM royan_patients WHERE id = %s", (patient_id,)) if patient_id else None
            if users:
                notify(conn, users, "feedback_low", "action", f"{rating}-star feedback: {title}",
                       f"{(p or {}).get('n') or 'A patient'} {('(' + p['mrn'] + ')') if p and p.get('mrn') else ''} rated their visit {rating} of 5. "
                       "Open Digital Engagement > Feedback.", "feedback", None, None)
    except Exception:
        pass


# ── Results for QA ────────────────────────────────────────────────────────────

def responses(form_id: Optional[int] = None, status: Optional[str] = None, max_rating: Optional[int] = None,
              limit: int = 200) -> Dict[str, Any]:
    w, args = ["true"], []
    if form_id:
        w.append("x.form_id = %s")
        args.append(form_id)
    if status in ("new", "reviewed", "actioned"):
        w.append("x.status = %s")
        args.append(status)
    if max_rating:
        w.append("x.rating <= %s")
        args.append(max_rating)
    where = " AND ".join(w)
    with tx() as conn:
        rows = q(conn, f"""SELECT x.id, x.form_id, f.title AS form, x.answers, x.rating, x.comment, x.status, x.staff_note, x.submitted_at,
                                  x.reviewed_at, x.patient_id, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name, f.questions
                           FROM royan_feedback_responses x JOIN royan_feedback_forms f ON f.id = x.form_id
                           LEFT JOIN royan_patients p ON p.id = x.patient_id WHERE {where}
                           ORDER BY x.submitted_at DESC LIMIT %s""", args + [limit])
        fw = "WHERE r.form_id = %s" if form_id else ""
        fa = [form_id] if form_id else []
        summary = q1(conn, f"""SELECT count(*) AS sent, count(r.opened_at) AS opened, count(r.submitted_at) AS answered,
                                      (SELECT round(avg(rating), 2) FROM royan_feedback_responses x {('WHERE x.form_id = %s' if form_id else '')}) AS avg_rating,
                                      (SELECT count(*) FROM royan_feedback_responses x WHERE x.status = 'new' {('AND x.form_id = %s' if form_id else '')}) AS unreviewed
                               FROM royan_feedback_requests r {fw}""", fa + fa + fa)
        dist = q(conn, f"""SELECT rating::int AS stars, count(*) AS n FROM royan_feedback_responses x
                           WHERE rating IS NOT NULL {('AND x.form_id = %s' if form_id else '')} GROUP BY 1 ORDER BY 1""", fa)
    return {"responses": rows, "summary": summary, "distribution": dist}


def review(response_id: int, status: str, note: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    if status not in ("new", "reviewed", "actioned"):
        raise FeedbackError(422, "new, reviewed or actioned")
    with tx() as conn:
        r = q1(conn, """UPDATE royan_feedback_responses SET status = %s, staff_note = coalesce(%s, staff_note),
                               reviewed_by = %s, reviewed_at = now() WHERE id = %s RETURNING id""",
               (status, (note or "").strip() or None, str(user.get("sub") or "") or None, response_id))
    if not r:
        raise FeedbackError(404, "Response not found")
    return {"ok": True}


# ── Public rate limits ────────────────────────────────────────────────────────

def limit_public(request, token: str) -> None:
    """Per IP (30 a minute), per link (10 a minute) and for all feedback traffic together (600 a minute)."""
    from src.middleware import rate_limit
    ip = (request.headers.get("x-real-ip") or (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
          or (request.client.host if request.client else "unknown"))
    rate_limit(request, key=f"fb-all", limit=600)
    rate_limit(request, key=f"fb-ip:{ip}", limit=30)
    rate_limit(request, key=f"fb-tok:{_hash(token)[:16]}", limit=10)
