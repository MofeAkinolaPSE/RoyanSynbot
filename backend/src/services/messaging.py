"""
Messaging service: SMS through Termii, email through SMTP (item 4.5).

Settings, all in deploy/.env and read when a message is sent (a rebuild/restart picks up changes):
  TERMII_API_KEY     Termii secret key (termii.com > Settings > API token)
  TERMII_SENDER_ID   The sender ID Termii approved, e.g. "Royinfo" (what the patient sees as the sender)
  TERMII_CHANNEL     "dnd" (default: reaches numbers on Do-Not-Disturb; needs the DND route on the Termii account)
                     or "generic". When the DND route itself is refused, the message is retried once on "generic";
                     an account problem (sender ID not active, no credit, wrong key) is never retried - it fails
                     with the reason in plain words, and the reason is kept on Message Logs.
  EMAIL_FROM         The address emails come from, e.g. royanhospital.results@gmail.com
  EMAIL_PASS         For Gmail: a 16-letter App Password (not the account password)
  SMTP_HOST          smtp.gmail.com for Gmail
  SMTP_PORT          587 (STARTTLS) or 465 (SSL)
  SMTP_USER          optional: the login, when it is not the same as EMAIL_FROM
  EMAIL_FROM_NAME    optional: the name shown to the patient (default "Royan Hospital")

WhatsApp is not used (client, 5 Dec: SMS and email only); send_whatsapp stays for the old CRM screens.
"""

from __future__ import annotations
from src.constants import client_name

import logging
import os
import re
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
from typing import Any, Optional

import requests

logger = logging.getLogger(__name__)

TERMII_BASE_URL = os.getenv("TERMII_BASE_URL", "https://api.ng.termii.com/api")
_PLACEHOLDER = re.compile(r"replace|app-password|password-here|changeme|xxxx", re.I)


def _env(name: str, default: str = "") -> str:
    v = (os.getenv(name) or "").strip()
    return "" if _PLACEHOLDER.search(v) else (v or default)


# Kept for code that reads these names; the senders below read the environment each time.
TERMII_API_KEY = _env("TERMII_API_KEY")
TERMII_SENDER = _env("TERMII_SENDER_ID", "RoyanHosp")
SMTP_HOST = _env("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(_env("SMTP_PORT", "587") or 587)


def _smtp_cfg() -> tuple[str, str]:
    return _env("EMAIL_FROM"), _env("EMAIL_PASS")


def sms_configured() -> bool:
    return bool(_env("TERMII_API_KEY"))


def email_configured() -> bool:
    f, p = _smtp_cfg()
    return bool(f and p)


# Termii refusals that are about the account, not the route or the number: retrying on another route cannot help.
ACCOUNT_PROBLEM = re.compile(r"SENDER_ID|sender id|insufficient|balance|api[_ ]?key|unauthori[sz]ed|authentication|"
                             r"username and password|daily user sending limit|quota", re.I)

_SENDER_CACHE: dict[str, Any] = {}
_SENDER_TTL = 600


def sender_status(force: bool = False) -> Optional[dict[str, Any]]:
    """The configured sender ID as Termii's account sees it: {"sender_id", "status": active|pending|...|not_found,
    "ok", "problem"?}. None when SMS is not set up; {"status": None} when Termii cannot be reached. Cached 10 minutes.

    Termii sends nothing from a sender ID that is not "active" on the account the API key belongs to (Dec 2026: Royinfo
    was approved on paper but still "pending" on the key's workspace, so every SMS failed while the screen said working)."""
    import time
    key, sender = _env("TERMII_API_KEY"), _env("TERMII_SENDER_ID", "RoyanHosp")
    if not key:
        return None
    hit = _SENDER_CACHE.get(sender)
    if hit and not force and time.time() - hit[0] < _SENDER_TTL:
        return hit[1]
    try:
        r = requests.get(f"{TERMII_BASE_URL}/sender-id", params={"api_key": key, "size": 100}, timeout=10)
        body = r.json() if r.ok else {}
        rows = (body.get("content") or body.get("data") or []) if isinstance(body, dict) else (body or [])
        rows = [x for x in rows if isinstance(x, dict)]
    except Exception as exc:  # noqa: BLE001 - shown as "could not check", never breaks a page
        logger.warning("Termii sender-id check failed: %s", exc)
        return {"sender_id": sender, "status": None, "ok": None}
    exact = [x for x in rows if x.get("sender_id") == sender]
    other_case = [x for x in rows if (x.get("sender_id") or "").lower() == sender.lower() and x not in exact]
    if exact:
        st = str(exact[0].get("status") or "").lower() or None
        out = {"sender_id": sender, "status": st, "ok": st == "active"}
        if st != "active":
            out["problem"] = (f"Termii has not activated the sender ID '{sender}' on this account yet (status: {st}). "
                              "No SMS can be sent until Termii marks it active.")
    elif other_case:
        out = {"sender_id": sender, "status": "not_found", "ok": False,
               "problem": f"The sender ID is spelt '{other_case[0].get('sender_id')}' on Termii but '{sender}' in the settings "
                          "(TERMII_SENDER_ID). It must match exactly, including capital letters."}
    else:
        out = {"sender_id": sender, "status": "not_found", "ok": False,
               "problem": f"The sender ID '{sender}' is not registered on the Termii account this API key belongs to."}
    _SENDER_CACHE[sender] = (time.time(), out)
    return out


def _plain_termii_error(text: str) -> str:
    """Termii's refusal in words staff can act on."""
    m = re.search(r"SENDER_ID_NOT_APPROVED: sender ID '([^']+)' is (\w+)", text or "")
    if m:
        return (f"Termii has not activated the sender ID '{m.group(1)}' on this account yet (status: {m.group(2).lower()}). "
                "No SMS can be sent until Termii marks it active - ask IT.")
    if re.search(r"insufficient|balance", text or "", re.I):
        return "The SMS account has run out of credit - ask IT to top up Termii."
    if re.search(r"api[_ ]?key|unauthori[sz]ed|authentication", text or "", re.I):
        return "Termii did not accept the API key - ask IT to check TERMII_API_KEY."
    return text


def status() -> dict[str, Any]:
    """What the screens show about the set-up (never the secrets)."""
    f, _ = _smtp_cfg()
    return {"sms": {"configured": sms_configured(), "sender_id": _env("TERMII_SENDER_ID") or None,
                    "channel": _env("TERMII_CHANNEL", "dnd")},
            "email": {"configured": email_configured(), "from": f or None, "host": _env("SMTP_HOST", "smtp.gmail.com"),
                      "from_name": _env("EMAIL_FROM_NAME", "") or client_name()}}


# ── Phone numbers ─────────────────────────────────────────────────────────────

def to_international(raw: Optional[str]) -> Optional[str]:
    """A patient's phone as Termii wants it: 234XXXXXXXXXX. Hope keeps numbers as "(080) 312-34567"; the front desk
    types 0803..., +234..., or 234.... None when it is not a usable mobile number."""
    d = re.sub(r"\D", "", raw or "")
    if not d:
        return None
    if d.startswith("2340") and len(d) == 14:        # +234 (0)803...
        d = "234" + d[4:]
    if len(d) == 11 and d.startswith("0"):
        d = "234" + d[1:]
    elif len(d) == 10 and d[0] in "789":
        d = "234" + d
    if d.startswith("234"):
        return d if len(d) == 13 and d[3] in "789" else None
    return d if 10 <= len(d) <= 15 and (raw or "").strip().startswith("+") else None


def sms_pages(text: str) -> int:
    """SMS parts a message costs: 160 characters in one, 153 per part when longer (GSM); 70/67 with emoji etc."""
    n = len(text or "")
    gsm = all(ord(c) < 128 for c in text or "")
    one, part = (160, 153) if gsm else (70, 67)
    return 1 if n <= one else -(-n // part)


# ── SMS (Termii) ──────────────────────────────────────────────────────────────

class SendError(Exception):
    """The provider refused the message; the text says why (shown to staff)."""


def _termii_post(payload: dict[str, Any]) -> dict[str, Any]:
    resp = requests.post(f"{TERMII_BASE_URL}/sms/send", json=payload, timeout=20)
    try:
        body = resp.json()
    except ValueError:
        body = {"message": resp.text[:200]}
    if resp.status_code >= 400 or (isinstance(body, dict) and str(body.get("code", "ok")).lower() not in ("ok", "")):
        raise SendError(_plain_termii_error(str((body or {}).get("message") or f"Termii returned {resp.status_code}")))
    return body if isinstance(body, dict) else {"raw": body}


def send_sms(to_phone: str, message: str) -> dict[str, Any]:
    """Send one SMS. Raises ValueError when Termii is not set up or the number is unusable, SendError when refused."""
    key = _env("TERMII_API_KEY")
    if not key:
        raise ValueError("TERMII_API_KEY is not set. Add it to deploy/.env to enable SMS.")
    phone = to_international(to_phone)
    if not phone:
        raise ValueError(f"Not a mobile number: {to_phone!r}")
    channel = _env("TERMII_CHANNEL", "dnd")
    payload = {"api_key": key, "to": phone, "from": _env("TERMII_SENDER_ID", "RoyanHosp"), "sms": message,
               "type": "plain", "channel": channel}
    try:
        return _termii_post(payload)
    except SendError as exc:
        # Only a refusal of the DND route itself is worth one try on "generic"; an account problem fails on every route,
        # and retrying used to replace the real reason with the generic route's.
        if channel != "dnd" or ACCOUNT_PROBLEM.search(str(exc)) or "activated the sender ID" in str(exc) or "credit" in str(exc):
            raise
        logger.warning("Termii refused the DND route (%s); retrying on generic", exc)
        return {**_termii_post({**payload, "channel": "generic"}), "route": "generic"}


def termii_balance() -> Optional[dict[str, Any]]:
    """The Termii account's credit, for the bulk screen. None when not set up or not reachable."""
    key = _env("TERMII_API_KEY")
    if not key:
        return None
    try:
        r = requests.get(f"{TERMII_BASE_URL}/get-balance", params={"api_key": key}, timeout=10)
        if r.status_code >= 400:
            return {"error": (r.json() or {}).get("message", f"HTTP {r.status_code}")}
        b = r.json()
        return {"balance": b.get("balance"), "currency": b.get("currency")}
    except Exception as exc:
        return {"error": str(exc)[:120]}


def send_whatsapp(to_phone: str, message: str) -> dict[str, Any]:
    """Old CRM screens only. Not offered to patients."""
    key = _env("TERMII_API_KEY")
    if not key:
        raise ValueError("TERMII_API_KEY is not set.")
    phone = to_international(to_phone) or (to_phone or "").strip().lstrip("+")
    return _termii_post({"api_key": key, "to": phone, "from": _env("TERMII_SENDER_ID", "RoyanHosp"), "sms": message,
                         "type": "plain", "channel": "whatsapp"})


# ── Email (SMTP) ──────────────────────────────────────────────────────────────

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")
LAGOS = __import__("datetime").timezone(__import__("datetime").timedelta(hours=1))


def _sent_line() -> str:
    import datetime as _dt
    now = _dt.datetime.now(LAGOS)
    return f"Sent {now.day} {now:%B %Y} at {now:%I:%M %p}".replace(" 0", " ").replace("AM", "am").replace("PM", "pm") + " (Lagos time)"


_URL_RE = re.compile(r"https?://[^\s<>\"]+[^\s<>\".,;:!?)\]]")


def _html(body: str, brand: str, link_label: str | None = None) -> str:
    """The plain text as a simple, clean HTML email: a real text+HTML message looks less like spam than bare text.

    Web addresses are never shown in full (user, 6 Dec): a link on a line of its own becomes a button (`link_label`,
    default "Click here"), and one inside a sentence becomes the words "click here". The plain-text part keeps the
    full address for mail apps that cannot show HTML."""
    import html as _h

    def _button(url: str) -> str:
        return (f'<p style="margin:6px 0 18px"><a href="{_h.escape(url, quote=True)}" target="_blank" rel="noopener" '
                f'style="display:inline-block;background:#1957A3;color:#ffffff;text-decoration:none;font-weight:bold;'
                f'padding:12px 22px;border-radius:6px">{_h.escape(link_label or "Click here")}</a></p>')

    def _inline(text: str) -> str:
        out, last = [], 0
        for m in _URL_RE.finditer(text):
            out.append(_h.escape(text[last:m.start()]))
            out.append(f'<a href="{_h.escape(m.group(0), quote=True)}" target="_blank" rel="noopener" style="color:#1957A3;font-weight:bold">click here</a>')
            last = m.end()
        out.append(_h.escape(text[last:]))
        return "".join(out).replace(chr(10), "<br>")

    paras = "".join(_button(p.strip()) if _URL_RE.fullmatch(p.strip()) else f'<p style="margin:0 0 12px">{_inline(p)}</p>'
                    for p in body.split("\n\n") if p.strip())
    return (f'<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f4f6f9">'
            f'<div style="max-width:600px;margin:0 auto;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">'
            f'<div style="border-bottom:3px solid #0A1F45;padding-bottom:10px;margin-bottom:18px;font-size:18px;font-weight:bold;color:#0A1F45">{_h.escape(brand)}</div>'
            f'{paras}'
            f'<p style="margin:24px 0 0;font-size:12px;color:#6b7280">{_h.escape(_sent_line())}</p>'
            f'</div></body></html>')


def send_email(to_email: str, subject: str, body: str, attachments: list[tuple[str, bytes, str]] | None = None,
               html_body: str | None = None, headers: dict[str, str] | None = None, bulk: bool = False,
               link_label: str | None = None) -> str:
    """Send one email; returns its Message-ID (kept so a patient's reply can be threaded to it).

    Every email goes as text + HTML with Date and Message-ID headers and the date and time it was sent at the end -
    a well-formed message is less likely to land in spam. Campaign emails (bulk=True) also carry List-Unsubscribe:
    a patient who uses it is put on the opt-out list by the replies inbox.
    Raises ValueError when email is not set up, smtplib errors when the server refuses."""
    from email.utils import formatdate, make_msgid
    email_from, email_pass = _smtp_cfg()
    if not email_from or not email_pass:
        raise ValueError("EMAIL_FROM and EMAIL_PASS must be set in deploy/.env to enable email.")
    host = _env("SMTP_HOST", "smtp.gmail.com")
    port = int(_env("SMTP_PORT", "587") or 587)
    login = _env("SMTP_USER") or email_from
    brand = _env("EMAIL_FROM_NAME", "") or client_name()

    plain = (body or "").rstrip() + "\n\n" + _sent_line()
    text = MIMEMultipart("alternative")
    text.attach(MIMEText(plain, "plain", "utf-8"))
    text.attach(MIMEText(html_body or _html(body or "", brand, link_label), "html", "utf-8"))
    if attachments:
        from email.mime.application import MIMEApplication
        msg = MIMEMultipart("mixed")
        msg.attach(text)
        for filename, data, mime in attachments:
            part = MIMEApplication(data, _subtype=(mime or "application/octet-stream").split("/")[-1])
            part.add_header("Content-Disposition", "attachment", filename=filename)
            msg.attach(part)
    else:
        msg = text
    domain = email_from.split("@")[-1]
    mid = make_msgid(domain=domain)
    msg["Subject"] = subject or "(no subject)"
    msg["From"] = formataddr((brand, email_from))
    msg["To"] = to_email
    msg["Date"] = formatdate(localtime=False, usegmt=True)
    msg["Message-ID"] = mid
    msg["Reply-To"] = _env("EMAIL_REPLY_TO") or email_from
    if bulk:
        msg["List-Unsubscribe"] = f"<mailto:{email_from}?subject=unsubscribe>"
    for k, v in (headers or {}).items():
        if v:
            msg[k] = v

    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=30) as server:
            server.login(login, email_pass)
            server.sendmail(email_from, [to_email], msg.as_string())
    else:
        with smtplib.SMTP(host, port, timeout=30) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(login, email_pass)
            server.sendmail(email_from, [to_email], msg.as_string())
    return mid


# ── Bulk job dispatcher ───────────────────────────────────────────────────────

def dispatch_job(job: dict[str, Any]) -> dict[str, Any]:
    """
    Process a single crm_bulk_message_jobs row.
    Resolves recipients from the recipient_filter (or broadcasts to all active customers).
    Returns a summary dict: {status, total, sent, failed, errors}.
    """
    from src.db import db  # lazy import to avoid circular dependency

    channel      = (job.get("channel") or "").lower()
    message_text = job.get("message_text") or ""
    subject      = job.get("subject") or "Message from Placeware"
    rec_filter   = job.get("recipient_filter") or {}

    if channel not in {"whatsapp", "email"}:
        raise ValueError(f"Unsupported channel: {channel!r}")
    if not message_text:
        raise ValueError("message_text is empty")

    # Resolve recipient list from customers table
    # Supports filter keys: stage (for leads), last_ordered_days, facility_type
    try:
        q = db.table("customers").select("id,name,phone,email")
        if rec_filter.get("facility_type"):
            q = q.eq("facility_type", rec_filter["facility_type"])
        resp = q.limit(500).execute()
        recipients: list[dict] = resp.data or []
    except Exception as exc:
        logger.error("dispatch_job: failed to resolve recipients: %s", exc)
        # Graceful: try minimal columns
        try:
            resp = db.table("customers").select("id,name,phone,email").limit(500).execute()
            recipients = resp.data or []
        except Exception:
            recipients = []

    total  = len(recipients)
    sent   = 0
    failed = 0
    errors: list[str] = []

    for customer in recipients:
        try:
            if channel == "whatsapp":
                phone = (customer.get("phone") or "").strip()
                if not phone:
                    failed += 1
                    errors.append(f"customer {customer.get('id')}: no phone number")
                    continue
                send_whatsapp(phone, message_text)
                sent += 1

            elif channel == "email":
                email = (customer.get("email") or "").strip()
                if not email or "@" not in email:
                    failed += 1
                    errors.append(f"customer {customer.get('id')}: invalid email")
                    continue
                send_email(email, subject, message_text)
                sent += 1

        except Exception as exc:
            failed += 1
            errors.append(f"customer {customer.get('id')}: {exc}")
            logger.warning("dispatch_job: send failed for customer %s: %s", customer.get("id"), exc)

    status = "sent" if failed == 0 else ("partial" if sent > 0 else "failed")
    logger.info(
        "dispatch_job complete: channel=%s total=%d sent=%d failed=%d",
        channel, total, sent, failed,
    )
    return {
        "status":  status,
        "total":   total,
        "sent":    sent,
        "failed":  failed,
        "errors":  errors[:20],  # cap to avoid huge response
    }
