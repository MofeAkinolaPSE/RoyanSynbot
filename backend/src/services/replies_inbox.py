"""Replies inbox (client, 5 Dec): "Nobody wants to go to the email to pick their feedback - they want to view everything
on the platform."

Every email the app sends replies to the hospital mailbox (EMAIL_FROM). The server reads that mailbox over IMAP every
couple of minutes with the same app password, keeps each new email here (royan_inbox_messages), matched to the patient by
their email, and staff read and answer them in Digital Engagement > Replies. The answer goes out from the same mailbox,
threaded to the patient's email, and is kept here too, so the whole conversation is on the platform.

Also handled on the way in:
  - bounces ("address not found") are filed as such, with the address that failed, so the patient's email can be fixed;
  - a reply whose subject is "unsubscribe" (the List-Unsubscribe link on campaign emails) puts the address on the
    opt-out list;
  - automatic mail (no-reply senders, Google account notices) is archived, not shown as new.
The mailbox is read only: nothing is deleted or marked read in Gmail.

Settings: IMAP_HOST (default imap.gmail.com for Gmail, else SMTP_HOST with smtp. -> imap.), IMAP_PORT (993),
INBOX_POLL_SECONDS (120). First run: the last 14 days are brought in.
"""
from __future__ import annotations
from src.constants import client_name

import datetime as dt
import email
import html as _html
import imaplib
import logging
import re
from email.header import decode_header, make_header
from email.utils import parseaddr, parsedate_to_datetime
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

logger = logging.getLogger(__name__)
MAILBOX = "INBOX"
AUTOMATED = re.compile(r"no-?reply|donotreply|do-not-reply|notifications?@|googlecommunityteam|accounts\.google|mailer@", re.I)
BOUNCE_FROM = re.compile(r"mailer-daemon|postmaster", re.I)
QUOTE_START = re.compile(r"^(On .{5,200}wrote:|-----\s*Original Message\s*-----|From: .+|Sent from my \w+.*|________________+)\s*$", re.I)


class InboxError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _cfg() -> Optional[Dict[str, Any]]:
    from src.services import messaging
    user, pw = messaging._smtp_cfg()
    if not (user and pw):
        return None
    smtp = messaging._env("SMTP_HOST", "smtp.gmail.com")
    host = messaging._env("IMAP_HOST") or ("imap.gmail.com" if "gmail" in smtp else smtp.replace("smtp.", "imap.", 1))
    return {"host": host, "port": int(messaging._env("IMAP_PORT", "993") or 993), "user": messaging._env("SMTP_USER") or user,
            "password": pw, "address": user.lower()}


def _dec(v: Optional[str]) -> str:
    if not v:
        return ""
    try:
        return str(make_header(decode_header(v)))
    except Exception:
        return v


def _text(msg: email.message.Message) -> tuple:
    """(plain text body, attachment count)."""
    plain, html_part, attachments = None, None, 0
    for part in msg.walk() if msg.is_multipart() else [msg]:
        if part.is_multipart():
            continue
        disp = (part.get("Content-Disposition") or "").lower()
        ctype = part.get_content_type()
        if "attachment" in disp or (part.get_filename() and ctype not in ("text/plain", "text/html")):
            attachments += 1
            continue
        try:
            payload = part.get_payload(decode=True) or b""
            txt = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
        except Exception:
            continue
        if ctype == "text/plain" and plain is None:
            plain = txt
        elif ctype == "text/html" and html_part is None:
            html_part = txt
    if plain is None and html_part:
        t = re.sub(r"(?is)<(script|style).*?</\1>", "", html_part)
        t = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", t)
        plain = _html.unescape(re.sub(r"<[^>]+>", "", t))
    return (plain or "").replace("\r\n", "\n"), attachments


def strip_quoted(body: str) -> str:
    """The patient's own words: cut the quoted earlier email ("On ... wrote:", "> ..." lines) off the bottom."""
    out: List[str] = []
    for line in body.split("\n"):
        if QUOTE_START.match(line.strip()):
            break
        out.append(line)
    while out and (not out[-1].strip() or out[-1].lstrip().startswith(">")):
        out.pop()
    text = "\n".join(out).strip()
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text or body.strip()


def _patient(conn, address: str) -> Optional[int]:
    r = q1(conn, """SELECT id FROM royan_patients WHERE lower(btrim(email)) = %s ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1""",
           (address.lower(),))
    return r["id"] if r else None


def _store(conn, uid: int, uidvalidity: int, raw: bytes, own: str) -> Optional[str]:
    msg = email.message_from_bytes(raw)
    name, addr = parseaddr(_dec(msg.get("From")))
    addr = (addr or "").strip().lower()
    if not addr or addr == own:
        return None                                            # our own sent copies
    subject = _dec(msg.get("Subject")).strip()[:300]
    try:
        at = parsedate_to_datetime(msg.get("Date")) if msg.get("Date") else dt.datetime.now(dt.timezone.utc)
        at = at if at.tzinfo else at.replace(tzinfo=dt.timezone.utc)
    except Exception:
        at = dt.datetime.now(dt.timezone.utc)
    mid = (msg.get("Message-ID") or "").strip() or f"<imap-{uidvalidity}-{uid}@inbox>"
    body, attachments = _text(msg)
    kind, status, address = "reply", "new", addr
    if BOUNCE_FROM.search(addr) or re.search(r"delivery status notification|undeliver|returned mail|failure notice", subject, re.I):
        kind = "bounce"
        failed = msg.get("X-Failed-Recipients") or ""
        m = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", failed) or re.search(
            r"(?:wasn't delivered to|could not be delivered to|delivery to the following recipient[s]? failed[^\n]*\n\s*)\s*([\w.+-]+@[\w-]+\.[\w.-]+)", body, re.I)
        if m:
            address = (m.group(1) if m.lastindex else m.group(0)).lower()
        body = body.strip()[:1500]
    elif AUTOMATED.search(addr):
        kind, status = "other", "archived"
        body = body.strip()[:1500]
    else:
        body = strip_quoted(body)[:8000]
    pid = _patient(conn, address)
    if kind == "reply" and re.fullmatch(r"\s*(re:\s*)?unsubscribe\s*", subject or "", re.I):
        ex(conn, """INSERT INTO royan_message_optouts (channel, recipient, patient_id, reason) VALUES ('email', %s, %s, 'unsubscribe link')
                    ON CONFLICT (channel, recipient) DO NOTHING""", (address, pid))
        status = "done"
    if kind == "bounce" and address != addr:
        # A dead address: keep it off campaigns (and so off the sender's reputation) until the record is corrected.
        ex(conn, """INSERT INTO royan_message_optouts (channel, recipient, patient_id, reason) VALUES ('email', %s, %s, 'email bounced')
                    ON CONFLICT (channel, recipient) DO NOTHING""", (address, pid))
    r = q1(conn, """INSERT INTO royan_inbox_messages (direction, channel, address, name, subject, body, patient_id, message_id, in_reply_to,
                                                      imap_uid, kind, status, attachments, at)
                    VALUES ('in', 'email', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (message_id) WHERE message_id IS NOT NULL DO NOTHING RETURNING id""",
           (address, _dec(name)[:200] or None, subject or None, body, pid, mid[:500], (msg.get("In-Reply-To") or "").strip()[:500] or None,
            uid, kind, status, attachments, at))
    return kind if r else None


def poll(max_messages: int = 100) -> Dict[str, Any]:
    """Bring new emails from the hospital mailbox into the platform. Safe to call any time; only new UIDs are read."""
    cfg = _cfg()
    if not cfg:
        return {"skipped": "email is not set up"}
    added: Dict[str, int] = {}
    try:
        m = imaplib.IMAP4_SSL(cfg["host"], cfg["port"], timeout=30)
        m.login(cfg["user"], cfg["password"])
        typ, _ = m.select(MAILBOX, readonly=True)
        uidvalidity = int(re.search(rb"UIDVALIDITY (\d+)", m.status(MAILBOX, "(UIDVALIDITY)")[1][0]).group(1))
        with tx() as conn:
            st = q1(conn, "SELECT uidvalidity, last_uid FROM royan_inbox_state WHERE mailbox = %s", (MAILBOX,))
        if not st or st["uidvalidity"] != uidvalidity:
            since = (dt.date.today() - dt.timedelta(days=14)).strftime("%d-%b-%Y")
            typ, data = m.uid("search", None, "SINCE", since)
        else:
            typ, data = m.uid("search", None, f"UID {st['last_uid'] + 1}:*")
        uids = sorted(int(u) for u in (data[0] or b"").split())
        if st and st["uidvalidity"] == uidvalidity:
            uids = [u for u in uids if u > st["last_uid"]]       # "n:*" always returns the newest even when nothing is new
        uids = uids[:max_messages]
        last = (st or {}).get("last_uid") if st and st["uidvalidity"] == uidvalidity else 0
        for uid in uids:
            typ, d = m.uid("fetch", str(uid), "(BODY.PEEK[])")
            raw = next((x[1] for x in d if isinstance(x, tuple)), None)
            if raw:
                with tx() as conn:
                    kind = _store(conn, uid, uidvalidity, raw, cfg["address"])
                if kind:
                    added[kind] = added.get(kind, 0) + 1
            last = max(last or 0, uid)
        m.logout()
        with tx() as conn:
            ex(conn, """INSERT INTO royan_inbox_state (mailbox, uidvalidity, last_uid, checked_at, last_error) VALUES (%s, %s, %s, now(), NULL)
                        ON CONFLICT (mailbox) DO UPDATE SET uidvalidity = EXCLUDED.uidvalidity, last_uid = EXCLUDED.last_uid,
                                                            checked_at = now(), last_error = NULL""", (MAILBOX, uidvalidity, last or 0))
    except Exception as exc:
        logger.warning("inbox poll failed: %s", exc)
        with tx() as conn:
            ex(conn, """INSERT INTO royan_inbox_state (mailbox, checked_at, last_error) VALUES (%s, now(), %s)
                        ON CONFLICT (mailbox) DO UPDATE SET checked_at = now(), last_error = EXCLUDED.last_error""", (MAILBOX, str(exc)[:300]))
        return {"error": str(exc)[:300]}
    if added.get("reply"):
        _alert(added["reply"])
    return {"added": added}


def _alert(n: int) -> None:
    """Tell the people who answer patients (management / ops / Q&S) that replies came in."""
    try:
        from src.services.realtime import realtime_hub
        realtime_hub.publish("workspace_updates", {"event": "inbox_new", "count": n})
    except Exception:
        pass


# ── Staff side ────────────────────────────────────────────────────────────────

_LIST = """SELECT m.id, m.address, m.name, m.subject, left(m.body, 220) AS snippet, m.kind, m.status, m.at, m.attachments,
                  m.patient_id, p.mrn, concat_ws(' ', p.first_name, p.last_name) AS patient_name,
                  (SELECT count(*) FROM royan_inbox_messages o WHERE o.direction = 'out' AND lower(o.address) = lower(m.address)
                     AND o.at > m.at) AS answered
           FROM royan_inbox_messages m LEFT JOIN royan_patients p ON p.id = m.patient_id"""


def list_messages(view: str = "open", q_: Optional[str] = None, patient_id: Optional[int] = None, limit: int = 100) -> Dict[str, Any]:
    w, args = ["m.direction = 'in'"], []
    if view == "open":
        w.append("m.status IN ('new', 'read') AND m.kind = 'reply'")
    elif view == "done":
        w.append("m.status = 'done' AND m.kind = 'reply'")
    elif view == "bounces":
        w.append("m.kind = 'bounce'")
    elif view == "other":
        w.append("(m.kind = 'other' OR m.status = 'archived')")
    if patient_id:
        w.append("m.patient_id = %s")
        args.append(patient_id)
    if q_:
        w.append("(m.address ILIKE %s OR m.name ILIKE %s OR m.subject ILIKE %s OR m.body ILIKE %s OR p.first_name ILIKE %s OR p.last_name ILIKE %s OR p.mrn ILIKE %s)")
        args += [f"%{q_}%"] * 7
    with tx() as conn:
        rows = q(conn, f"{_LIST} WHERE {' AND '.join(w)} ORDER BY m.at DESC LIMIT %s", args + [limit])
        counts = q1(conn, """SELECT count(*) FILTER (WHERE status = 'new' AND kind = 'reply') AS new,
                                    count(*) FILTER (WHERE status IN ('new', 'read') AND kind = 'reply') AS open,
                                    count(*) FILTER (WHERE kind = 'bounce' AND status <> 'done') AS bounces
                             FROM royan_inbox_messages WHERE direction = 'in'""")
        state = q1(conn, "SELECT checked_at, last_error FROM royan_inbox_state WHERE mailbox = %s", (MAILBOX,))
    return {"messages": rows, "counts": counts, "state": state, "configured": _cfg() is not None}


def unread() -> int:
    with tx() as conn:
        return q1(conn, "SELECT count(*) AS n FROM royan_inbox_messages WHERE direction = 'in' AND kind = 'reply' AND status = 'new'")["n"]


def thread(message_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    with tx() as conn:
        m = q1(conn, "SELECT * FROM royan_inbox_messages WHERE id = %s", (message_id,))
        if not m:
            raise InboxError(404, "Message not found")
        if m["status"] == "new":
            ex(conn, "UPDATE royan_inbox_messages SET status = 'read' WHERE id = %s", (message_id,))
            m["status"] = "read"
        msgs = q(conn, """SELECT id, direction, address, name, subject, body, kind, status, at, staff_name, attachments
                          FROM royan_inbox_messages WHERE lower(address) = lower(%s) ORDER BY at, id""", (m["address"],))
        patient = q1(conn, """SELECT id, mrn, first_name, last_name, phone, email FROM royan_patients WHERE id = %s""",
                     (m["patient_id"],)) if m["patient_id"] else None
        sent = q(conn, """SELECT channel, message, status, campaign_name, sent_at FROM royan_notification_logs
                          WHERE lower(recipient) = lower(%s) ORDER BY sent_at DESC LIMIT 10""", (m["address"],))
    return {"message": m, "thread": msgs, "patient": patient, "sent_before": sent}


def reply(message_id: int, text: str, user: Dict[str, Any]) -> Dict[str, Any]:
    text = (text or "").strip()
    if not text:
        raise InboxError(422, "Type the answer")
    uid = str(user.get("sub") or "")
    with tx() as conn:
        m = q1(conn, "SELECT * FROM royan_inbox_messages WHERE id = %s", (message_id,))
        if not m or m["direction"] != "in":
            raise InboxError(404, "Message not found")
        if m["kind"] == "bounce":
            raise InboxError(409, "This is a bounce - the address does not exist. Fix the patient's email instead.")
        who = (q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text = %s LIMIT 1", (uid,)) or {}).get("full_name") or user.get("email")
    subj = m["subject"] or f"Your message to {client_name()}"
    subj = subj if re.match(r"(?i)re:", subj) else f"Re: {subj}"
    from src.services import messaging
    hdrs = {"In-Reply-To": m["message_id"], "References": m["message_id"]} if m["message_id"] and not m["message_id"].startswith("<imap-") else {}
    try:
        mid = messaging.send_email(m["address"], subj, text, headers=hdrs)
    except ValueError:
        raise InboxError(503, "Email is not set up on this server")
    except Exception as exc:
        raise InboxError(502, f"The answer could not be sent: {exc}")
    with tx() as conn:
        ex(conn, """INSERT INTO royan_inbox_messages (direction, channel, address, name, subject, body, patient_id, message_id, in_reply_to,
                                                      kind, status, staff_id, staff_name)
                    VALUES ('out', 'email', %s, %s, %s, %s, %s, %s, %s, 'reply', 'done', %s, %s)""",
           (m["address"], m["name"], subj, text, m["patient_id"], mid, m["message_id"], uid or None, who))
        ex(conn, """UPDATE royan_inbox_messages SET status = 'done', handled_at = now(), staff_id = %s, staff_name = %s
                    WHERE direction = 'in' AND lower(address) = lower(%s) AND status IN ('new', 'read')""", (uid or None, who, m["address"]))
    return thread(message_id, user)


def set_status(message_id: int, status: str, user: Dict[str, Any]) -> Dict[str, Any]:
    if status not in ("new", "read", "done", "archived"):
        raise InboxError(422, "new, read, done or archived")
    with tx() as conn:
        r = q1(conn, """UPDATE royan_inbox_messages SET status = %s, handled_at = CASE WHEN %s IN ('done', 'archived') THEN now() END,
                               staff_id = %s WHERE id = %s RETURNING id""", (status, status, str(user.get("sub") or "") or None, message_id))
    if not r:
        raise InboxError(404, "Message not found")
    return {"ok": True, "status": status}
