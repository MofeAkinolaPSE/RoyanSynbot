"""Bulk SMS / email to patients (item 4.5, client 5 Dec).

"They want it easy ... not type numbers or search for the clients. How many numbers do we have? Select all, type the
 message, add a campaign name" - and "make sure they don't overload the system".

  audience(...)   the patients a campaign can reach on a channel, filtered (search, gender, age, last visit, HMO),
                  with a count of everyone matching, so "select all" means all of them, not one page.
  create(...)     writes the campaign and its recipient list in one statement (a family sharing a phone is messaged
                  once; opted-out numbers and inactive patients are left out), then the worker sends it.
  tick()          the worker (leader only, every few seconds): one small batch from the oldest running campaign per
                  channel, never more than the hourly SMS / daily email ceiling. A big campaign simply takes longer.

Ceilings (deploy/.env, optional): BULK_SMS_BATCH (30), BULK_SMS_PER_HOUR (3000), BULK_EMAIL_BATCH (10),
BULK_EMAIL_PER_DAY (400 - a free Gmail account allows about 500 a day, and result emails need room too).
Messages can carry {first_name}, {name} and {mrn}.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

logger = logging.getLogger(__name__)
EMAIL_SQL = r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$"
LAST_VISIT = {"30": "30 days", "90": "90 days", "180": "180 days", "365": "365 days"}
# The provider refusing the account, not the number: pause the campaign and keep everyone waiting, don't fail them all.
# An account problem stops a campaign; the plain-words versions ("activated the sender ID", "credit") count too.
ACCOUNT_PROBLEM = re.compile(r"SENDER_ID|sender id|insufficient|balance|credit|api[_ ]?key|unauthori[sz]ed|authentication|username and password|daily user sending limit|quota", re.I)


class CampaignError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _int_env(name: str, default: int) -> int:
    try:
        return max(1, int(os.getenv(name, "") or default))
    except ValueError:
        return default


def limits() -> Dict[str, int]:
    return {"sms_batch": _int_env("BULK_SMS_BATCH", 30), "sms_per_hour": _int_env("BULK_SMS_PER_HOUR", 3000),
            "email_batch": _int_env("BULK_EMAIL_BATCH", 10), "email_per_day": _int_env("BULK_EMAIL_PER_DAY", 400)}


# ── Who can be reached ────────────────────────────────────────────────────────

CHANNELS = ("sms", "email", "auto")
_SMS_REACH = ("(p.phone_intl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM royan_message_optouts o "
              "WHERE o.channel = 'sms' AND o.recipient = p.phone_intl))")
_EMAIL_REACH = ("(btrim(p.email) ~ %s AND NOT EXISTS (SELECT 1 FROM royan_message_optouts o "
                "WHERE o.channel = 'email' AND o.recipient = lower(btrim(p.email))))")


def _reach(channel: str, args: List[Any]) -> str:
    """Who can be reached on `channel`:
      sms / email      - has that contact and hasn't opted out of it
      auto             - SMS or email (user, 6 Dec: one message per patient, by whatever contact the record has)
      email_fallback   - the email half of an "auto" campaign: email, and NOT reachable by SMS (so nobody gets both)"""
    if channel == "sms":
        return _SMS_REACH
    if channel == "email":
        args.append(EMAIL_SQL)
        return _EMAIL_REACH
    if channel == "auto":
        args.append(EMAIL_SQL)
        return f"({_SMS_REACH} OR {_EMAIL_REACH})"
    if channel == "email_fallback":
        args.append(EMAIL_SQL)
        return f"({_EMAIL_REACH} AND NOT {_SMS_REACH})"
    raise CampaignError(422, "Channel is SMS, email, or SMS-or-email")


def _contact(channel: str) -> str:
    return {"sms": "p.phone_intl", "email": "lower(btrim(p.email))", "email_fallback": "lower(btrim(p.email))",
            "auto": f"(CASE WHEN {_SMS_REACH} THEN p.phone_intl ELSE lower(btrim(p.email)) END)"}[channel]


def _where(channel: str, f: Dict[str, Any], args: List[Any], with_picks: bool = True) -> str:
    """WHERE for patients reachable on `channel` matching the filter `f`. Uses the alias p (royan_patients) and lv
    (last visit)."""
    w = ["coalesce(p.is_active, true)", _reach(channel, args)]
    s = (f.get("q") or "").strip()
    if s:
        w.append("(p.first_name ILIKE %s OR p.last_name ILIKE %s OR p.mrn ILIKE %s OR p.phone ILIKE %s OR p.email ILIKE %s "
                 "OR (p.first_name || ' ' || p.last_name) ILIKE %s)")
        args += [f"%{s}%"] * 6
    g = (f.get("gender") or "").lower()
    if g in ("male", "female"):
        w.append("lower(p.gender) LIKE %s")
        args.append(g[0] + "%")
    for key, op in (("age_min", ">="), ("age_max", "<=")):
        if f.get(key) not in (None, ""):
            w.append(f"date_part('year', age(p.date_of_birth)) {op} %s")
            args.append(int(f[key]))
    lv = str(f.get("last_visit") or "")
    if lv in LAST_VISIT:
        w.append(f"lv.at >= now() - interval '{LAST_VISIT[lv]}'")
    elif lv == "over365":
        w.append("lv.at < now() - interval '365 days'")
    elif lv == "never":
        w.append("lv.at IS NULL")
    hmo = (f.get("hmo") or "").strip()
    if hmo == "__self__":
        w.append("coalesce(btrim(p.hmo_provider), '') = ''")
    elif hmo == "__any__":
        w.append("coalesce(btrim(p.hmo_provider), '') <> ''")
    elif hmo:
        w.append("p.hmo_provider = %s")
        args.append(hmo)
    if with_picks:
        picked = [int(x) for x in f.get("patient_ids") or []]
        if f.get("mode") == "picked":
            w.append("p.id = ANY(%s)")
            args.append(picked or [0])
        excluded = [int(x) for x in f.get("exclude_ids") or []]
        if excluded:
            w.append("NOT (p.id = ANY(%s))")
            args.append(excluded)
    return " AND ".join(w)


_FROM = """FROM royan_patients p
           LEFT JOIN LATERAL (SELECT max(e.created_at) AS at FROM royan_encounters e WHERE e.patient_id = p.id) lv ON true"""


def _from(f: Dict[str, Any]) -> str:
    """The last-visit join costs a lookup per patient: only when the filter needs it."""
    return _FROM if str(f.get("last_visit") or "") else "FROM royan_patients p"


def audience(channel: str, f: Dict[str, Any], page: int = 1, size: int = 50) -> Dict[str, Any]:
    if channel not in CHANNELS:
        raise CampaignError(422, "Channel is SMS, email, or SMS-or-email")
    size = max(10, min(int(size or 50), 200))
    page = max(1, int(page or 1))
    args: List[Any] = []
    where = _where(channel, {**f, "mode": "all", "exclude_ids": []}, args, with_picks=True)
    contact = _contact(channel)
    shown = {"sms": "p.phone", "email": "p.email", "auto": f"(CASE WHEN {_SMS_REACH} THEN p.phone ELSE p.email END)"}[channel]
    by = "" if channel != "auto" else f", (CASE WHEN {_SMS_REACH} THEN 'sms' ELSE 'email' END) AS via"
    with tx() as conn:
        counts = q1(conn, f"SELECT count(*) AS n, count(DISTINCT {contact}) AS unique_contacts {_from(f)} WHERE {where}", args)
        rows = q(conn, f"""SELECT x.*, (SELECT max(e.created_at) FROM royan_encounters e WHERE e.patient_id = x.id) AS last_visit
                           FROM (SELECT p.id, p.mrn, p.first_name, p.last_name, p.gender, p.hmo_provider,
                                        date_part('year', age(p.date_of_birth))::int AS age, {shown} AS contact{by}
                                 {_from(f)} WHERE {where}
                                 ORDER BY p.id DESC LIMIT %s OFFSET %s) x
                           ORDER BY x.id DESC""", args + [size, (page - 1) * size])
        base_args: List[Any] = []
        reachable = q1(conn, f"SELECT count(*) AS n FROM royan_patients p WHERE {_where(channel, {}, base_args, with_picks=False)}", base_args)
        hmos = q(conn, """SELECT hmo_provider AS name, count(*) AS n FROM royan_patients
                          WHERE coalesce(btrim(hmo_provider), '') <> '' GROUP BY 1 ORDER BY 2 DESC LIMIT 60""")
    return {"channel": channel, "matching": counts["n"], "unique_contacts": counts["unique_contacts"],
            "reachable": reachable["n"], "page": page, "size": size, "rows": rows, "hmos": hmos, "reach": reach_counts(f)}


def reach_counts(f: Dict[str, Any]) -> Dict[str, int]:
    """For the three channel cards: how many patients matching the current filters each channel reaches, so the cards
    move with the filters (user, 6 Dec: "when I change self-pay, the numbers don't change")."""
    out: Dict[str, int] = {}
    with tx() as conn:
        for ch in CHANNELS:
            args: List[Any] = []
            where = _where(ch, {**f, "mode": "all", "exclude_ids": []}, args)
            out[ch] = q1(conn, f"SELECT count(*) AS n {_from(f)} WHERE {where}", args)["n"]
    return out


# ── Messages ──────────────────────────────────────────────────────────────────

def render(text: str, first_name: Optional[str], full_name: Optional[str], mrn: Optional[str]) -> str:
    first = (first_name or "").strip().title() or "there"
    vals = {"first_name": first, "name": (full_name or "").strip().title() or first, "mrn": mrn or ""}
    return re.sub(r"\{(first_name|name|mrn)\}", lambda m: vals[m.group(1)], text or "")


def _check(channel: str, name: str, message: str, subject: Optional[str]) -> None:
    from src.services import messaging
    if channel not in ("sms", "email"):
        raise CampaignError(422, "Channel is SMS or email")
    if not (name or "").strip():
        raise CampaignError(422, "Give the campaign a name")
    if not (message or "").strip():
        raise CampaignError(422, "Type the message")
    if channel == "sms" and len(message) > 918:
        raise CampaignError(422, "An SMS can be at most 6 parts (918 characters)")
    if channel == "email" and not (subject or "").strip():
        raise CampaignError(422, "An email needs a subject")
    if channel == "sms" and not messaging.sms_configured():
        raise CampaignError(503, "SMS is not set up on this server (TERMII_API_KEY)")
    if channel == "email" and not messaging.email_configured():
        raise CampaignError(503, "Email is not set up on this server (EMAIL_FROM / EMAIL_PASS)")


def _sample_link() -> str:
    """A link as long as the real ones, so the SMS part count is right (Google relay links are about 140 characters)."""
    from src.services.feedback import link_base, link_for
    return link_for(link_base() or "https://script.google.com/macros/s/" + "X" * 72 + "/exec", "1234567.1.20830.XXXXXXXXXXXXXXXXXXXXXX")


def _parts(channel: str) -> List[tuple]:
    """The campaigns a send becomes: (stored channel, who). "auto" = SMS to everyone with a mobile, email to the rest."""
    return [("sms", "sms"), ("email", "email_fallback")] if channel == "auto" else [(channel, channel)]


def _count(where_kind: str, f: Dict[str, Any]) -> int:
    args: List[Any] = []
    where = _where(where_kind, f, args)
    with tx() as conn:
        return q1(conn, f"SELECT count(DISTINCT {_contact(where_kind)}) AS n {_from(f)} WHERE {where}", args)["n"]


def _eta(channel: str, n: int, lim: Dict[str, int]) -> str:
    if channel == "email":
        days = n / lim["email_per_day"]
        return "under an hour" if n <= 60 else (f"about {days:.1f} days" if days > 1 else "today")
    hours = n / lim["sms_per_hour"] if lim["sms_per_hour"] else 0
    return "a few minutes" if hours < 0.1 else (f"about {hours:.1f} hours" if hours < 48 else f"about {hours / 24:.1f} days")


def preview(channel: str, f: Dict[str, Any], message: str) -> Dict[str, Any]:
    from src.services.messaging import sms_pages
    if channel not in CHANNELS:
        raise CampaignError(422, "Channel is SMS, email, or SMS-or-email")
    lim = limits()
    by = {stored: _count(kind, f) for stored, kind in _parts(channel)}
    n_sms, n_email = by.get("sms", 0), by.get("email", 0)
    pages = sms_pages(render(message, "Oluwaseun", "Oluwaseun Adebayo", "RH26-12345").replace("{link}", _sample_link())) if "sms" in by else None
    hours = {ch: n / max(1, lim["sms_per_hour"] if ch == "sms" else lim["email_per_day"] / 24) for ch, n in by.items()}
    slowest = max(hours, key=hours.get)        # both halves send side by side; the slower one sets the time
    return {"recipients": n_sms + n_email, "by_channel": by, "sms_pages": pages,
            "total_pages": pages * n_sms if pages and n_sms else None, "eta": _eta(slowest, by[slowest], lim), "limits": lim}


def create(channel: str, name: str, message: str, subject: Optional[str], f: Dict[str, Any], user: Dict[str, Any],
           feedback_form_id: Optional[int] = None, origin: Optional[str] = None) -> Dict[str, Any]:
    """Start a campaign. channel "auto" starts two linked campaigns - "<name> (SMS)" and "<name> (email)" - so each
    patient gets ONE message, by SMS when the record has a mobile and by email otherwise."""
    if channel not in CHANNELS:
        raise CampaignError(422, "Channel is SMS, email, or SMS-or-email")
    f = dict(f)
    if feedback_form_id:                       # a feedback form campaign: {link} is each person's own form link
        from src.services.feedback import link_base
        base = link_base(origin)
        if not base:
            raise CampaignError(503, "Feedback links are switched off until IT sets the feedback-only address (FEEDBACK_PUBLIC_URL)")
        with tx() as conn:
            if not q1(conn, "SELECT 1 AS x FROM royan_feedback_forms WHERE id = %s AND active", (feedback_form_id,)):
                raise CampaignError(404, "Feedback form not found or switched off")
        f["link_base"] = base
    parts = [(stored, kind, _count(kind, f)) for stored, kind in _parts(channel)]
    parts = [p for p in parts if p[2]] if channel == "auto" else parts
    if not parts:
        raise CampaignError(422, "Nobody matches - no patient there has a mobile number or a valid email")
    for stored, _, _ in parts:                 # check everything before starting anything
        if channel == "auto" and stored == "email" and not (subject or "").strip():
            raise CampaignError(422, "Add an email subject - some of these patients have no mobile and will get it by email")
        _check(stored, name, message, subject)
    made = []
    for stored, kind, _ in parts:
        label = name.strip() if channel != "auto" else f"{name.strip()[:110]} ({'SMS' if stored == 'sms' else 'email'})"
        made.append(_create_one(stored, kind, label, message, subject, f, user, feedback_form_id))
    out = dict(made[0])
    out["total"] = sum(c["total"] for c in made)
    out["campaigns"] = made
    return out


def _create_one(channel: str, kind: str, name: str, message: str, subject: Optional[str], f: Dict[str, Any],
                user: Dict[str, Any], feedback_form_id: Optional[int]) -> Dict[str, Any]:
    from src.services.messaging import sms_pages
    from src.services.feedback import link_for
    uid = str(user.get("sub") or "")
    if feedback_form_id and "{link}" not in message:
        message = message.rstrip() + (" {link}" if channel == "sms" else "\n\n{link}")
    pages_text = message.replace("{link}", link_for(f.get("link_base") or "", "1234567.1.20830.XXXXXXXXXXXXXXXXXXXXXX")) if feedback_form_id else message
    contact = _contact(kind)
    args: List[Any] = []
    where = _where(kind, f, args)
    with tx() as conn:
        who = q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text = %s LIMIT 1", (uid,)) or {}
        c = q1(conn, """INSERT INTO royan_message_campaigns (name, channel, subject, message, audience, sms_pages, created_by, created_by_name,
                                                             feedback_form_id)
                        VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s) RETURNING id""",
               (name[:120], channel, (subject or "").strip() or None if channel == "email" else None, message.strip(),
                __import__("json").dumps(f), sms_pages(pages_text) if channel == "sms" else None, uid or None,
                who.get("full_name") or user.get("email"), feedback_form_id))
        cid = c["id"]
        ex(conn, f"""INSERT INTO royan_campaign_recipients (campaign_id, patient_id, recipient, first_name, full_name, mrn)
                     SELECT DISTINCT ON ({contact}) %s, p.id, {contact}, p.first_name,
                            concat_ws(' ', p.first_name, p.last_name), p.mrn
                     {_FROM} WHERE {where}
                     ORDER BY {contact}, lv.at DESC NULLS LAST, p.id DESC
                     ON CONFLICT DO NOTHING""", [cid] + args)
        total = q1(conn, "SELECT count(*) AS n FROM royan_campaign_recipients WHERE campaign_id = %s", (cid,))["n"]
        if not total:
            ex(conn, "DELETE FROM royan_message_campaigns WHERE id = %s", (cid,))
            raise CampaignError(422, "Nobody matches - no patient there has a " + ("mobile number" if channel == "sms" else "valid email"))
        ex(conn, "UPDATE royan_message_campaigns SET total = %s WHERE id = %s", (total, cid))
    return get(cid)


def send_test(channel: str, to: str, message: str, subject: Optional[str]) -> Dict[str, Any]:
    """One message to the sender's own phone / email, with sample names filled in, before the real thing."""
    from src.routers.notifications import _dispatch, _log_message
    if not (to or "").strip():
        raise CampaignError(422, "Type the phone number or email to send the test to")
    if channel == "auto":                      # SMS-or-email: test the way that address would get it
        channel = "email" if "@" in to else "sms"
    _check(channel, "test", message, subject if channel == "email" else None)
    text = render(message, "Oluwaseun", "Oluwaseun Adebayo", "RH26-12345")
    r = _dispatch(channel, to.strip(), text, ("[TEST] " + (subject or "")).strip())
    _log_message(channel, to.strip(), text, r["status"], r.get("provider_message_id", ""), campaign_name="campaign_test",
                 error=r.get("error"))
    if r["status"] != "sent":
        raise CampaignError(502, r.get("error") or "The test could not be sent")
    return {"ok": True, "to": to.strip(), "text": text}


# ── Campaign state ────────────────────────────────────────────────────────────

_COLS = """id, name, channel, subject, message, status, total, sent, failed, skipped, sms_pages, created_by_name, feedback_form_id,
           created_at, started_at, finished_at, last_error, audience"""


def list_campaigns(limit: int = 50) -> List[Dict[str, Any]]:
    with tx() as conn:
        return q(conn, f"SELECT {_COLS} FROM royan_message_campaigns ORDER BY id DESC LIMIT %s", (limit,))


def get(cid: int) -> Dict[str, Any]:
    with tx() as conn:
        c = q1(conn, f"SELECT {_COLS} FROM royan_message_campaigns WHERE id = %s", (cid,))
        if not c:
            raise CampaignError(404, "Campaign not found")
        c["failures"] = q(conn, """SELECT recipient, full_name, mrn, error, sent_at FROM royan_campaign_recipients
                                   WHERE campaign_id = %s AND status = 'failed' ORDER BY id DESC LIMIT 20""", (cid,))
        c["pending"] = q1(conn, "SELECT count(*) AS n FROM royan_campaign_recipients WHERE campaign_id = %s AND status = 'pending'", (cid,))["n"]
    return c


def set_status(cid: int, action: str) -> Dict[str, Any]:
    moves = {"pause": ({"queued", "sending"}, "paused"), "resume": ({"paused"}, "queued"), "cancel": ({"queued", "sending", "paused"}, "cancelled")}
    if action not in moves:
        raise CampaignError(422, "pause, resume or cancel")
    allowed, to = moves[action]
    with tx() as conn:
        c = q1(conn, "SELECT status FROM royan_message_campaigns WHERE id = %s FOR UPDATE", (cid,))
        if not c:
            raise CampaignError(404, "Campaign not found")
        if c["status"] not in allowed:
            raise CampaignError(409, f"A {c['status']} campaign cannot be {action}d")
        ex(conn, "UPDATE royan_message_campaigns SET status = %s, finished_at = CASE WHEN %s = 'cancelled' THEN now() END WHERE id = %s",
           (to, to, cid))
        if to == "cancelled":
            ex(conn, """UPDATE royan_campaign_recipients SET status = 'skipped', error = 'campaign cancelled'
                        WHERE campaign_id = %s AND status = 'pending'""", (cid,))
            _recount(conn, cid)
    return get(cid)


def _recount(conn, cid: int) -> None:
    ex(conn, """UPDATE royan_message_campaigns c SET
                  sent = s.sent, failed = s.failed, skipped = s.skipped
                FROM (SELECT count(*) FILTER (WHERE status = 'sent') AS sent, count(*) FILTER (WHERE status = 'failed') AS failed,
                             count(*) FILTER (WHERE status = 'skipped') AS skipped
                      FROM royan_campaign_recipients WHERE campaign_id = %s) s
                WHERE c.id = %s""", (cid, cid))


def add_optout(channel: str, recipient: str, reason: Optional[str], user: Dict[str, Any]) -> Dict[str, Any]:
    from src.services.messaging import to_international
    key = to_international(recipient) if channel == "sms" else (recipient or "").strip().lower()
    if not key:
        raise CampaignError(422, "Not a phone number" if channel == "sms" else "Not an email address")
    with tx() as conn:
        pid = q1(conn, ("SELECT id FROM royan_patients WHERE phone_intl = %s LIMIT 1" if channel == "sms"
                        else "SELECT id FROM royan_patients WHERE lower(btrim(email)) = %s LIMIT 1"), (key,))
        ex(conn, """INSERT INTO royan_message_optouts (channel, recipient, patient_id, reason, created_by) VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (channel, recipient) DO UPDATE SET reason = EXCLUDED.reason""",
           (channel, key, (pid or {}).get("id"), (reason or "").strip() or None, str(user.get("sub") or "") or None))
    return {"ok": True, "channel": channel, "recipient": key}


def list_optouts() -> List[Dict[str, Any]]:
    with tx() as conn:
        return q(conn, """SELECT o.id, o.channel, o.recipient, o.reason, o.created_at, concat_ws(' ', p.first_name, p.last_name) AS patient
                          FROM royan_message_optouts o LEFT JOIN royan_patients p ON p.id = o.patient_id ORDER BY o.id DESC LIMIT 200""")


def remove_optout(oid: int) -> None:
    with tx() as conn:
        ex(conn, "DELETE FROM royan_message_optouts WHERE id = %s", (oid,))


# ── The worker ────────────────────────────────────────────────────────────────

def _budget(conn, channel: str) -> int:
    lim = limits()
    if channel == "sms":
        used = q1(conn, """SELECT count(*) AS n FROM royan_campaign_recipients r JOIN royan_message_campaigns c ON c.id = r.campaign_id
                           WHERE c.channel = 'sms' AND r.sent_at > now() - interval '1 hour' AND r.status IN ('sent', 'failed')""")["n"]
        return min(lim["sms_batch"], lim["sms_per_hour"] - used)
    used = q1(conn, """SELECT count(*) AS n FROM royan_campaign_recipients r JOIN royan_message_campaigns c ON c.id = r.campaign_id
                       WHERE c.channel = 'email' AND r.sent_at > now() - interval '24 hours' AND r.status IN ('sent', 'failed')""")["n"]
    return min(lim["email_batch"], lim["email_per_day"] - used)


def tick() -> Dict[str, Any]:
    """Send one batch per channel. Called every few seconds by the leader."""
    from src.routers.notifications import _dispatch, _log_message
    from src.services.feedback import FEEDBACK_LINK_LABEL
    done: Dict[str, Any] = {}
    for channel in ("sms", "email"):
        with tx() as conn:
            c = q1(conn, """SELECT id, message, subject, name, created_by, feedback_form_id, audience->>'link_base' AS link_base
                            FROM royan_message_campaigns
                            WHERE channel = %s AND status IN ('queued', 'sending') ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED""", (channel,))
            if not c:
                continue
            n = _budget(conn, channel)
            if n <= 0:
                continue          # over the hourly / daily ceiling: wait
            batch = q(conn, """UPDATE royan_campaign_recipients SET status = 'sending'
                               WHERE id IN (SELECT id FROM royan_campaign_recipients WHERE campaign_id = %s AND status = 'pending'
                                            ORDER BY id LIMIT %s FOR UPDATE SKIP LOCKED)
                               RETURNING id, patient_id, recipient, first_name, full_name, mrn""", (c["id"], n))
            ex(conn, "UPDATE royan_message_campaigns SET status = 'sending', started_at = coalesce(started_at, now()) WHERE id = %s", (c["id"],))
        results = []
        stop_error = None
        for r in batch:
            text = render(c["message"], r["first_name"], r["full_name"], r["mrn"])
            if c["feedback_form_id"]:            # each person gets their own one-time feedback link
                from src.services.feedback import link_for, new_request
                with tx() as conn:
                    token = new_request(conn, c["feedback_form_id"], r["patient_id"], channel, r["recipient"], c["id"])
                text = text.replace("{link}", link_for(c["link_base"], token))
            res = _dispatch(channel, r["recipient"], text, c["subject"], bulk=True,
                            link_label=FEEDBACK_LINK_LABEL if c["feedback_form_id"] else None)
            if res.get("stub") or (res["status"] != "sent" and ACCOUNT_PROBLEM.search(res.get("error") or "")):
                stop_error = res.get("error") or "not set up"
                break                     # this one stays pending with the rest
            results.append((r, res, text))
        with tx() as conn:
            for r, res, text in results:
                state = "sent" if res["status"] == "sent" else "failed"
                ex(conn, "UPDATE royan_campaign_recipients SET status = %s, error = %s, sent_at = now() WHERE id = %s",
                   (state, (res.get("error") or "")[:300] or None, r["id"]))
                _log_message(channel, r["recipient"], text, res["status"], res.get("provider_message_id", ""),
                             patient_id=r["patient_id"], actor_id=c["created_by"], campaign_name=c["name"],
                             error=res.get("error"))
            handled = {r["id"] for r, _, _ in results}
            leftover = [r["id"] for r in batch if r["id"] not in handled]
            if leftover:
                ex(conn, "UPDATE royan_campaign_recipients SET status = 'pending' WHERE id = ANY(%s)", (leftover,))
            _recount(conn, c["id"])
            if stop_error:      # not set up, or the provider refused the account: pause rather than fail everyone
                ex(conn, "UPDATE royan_message_campaigns SET status = 'paused', last_error = %s WHERE id = %s",
                   (("Paused - fix this, then Resume: " + stop_error)[:300], c["id"]))
            elif not q1(conn, "SELECT 1 AS x FROM royan_campaign_recipients WHERE campaign_id = %s AND status IN ('pending', 'sending') LIMIT 1", (c["id"],)):
                ex(conn, "UPDATE royan_message_campaigns SET status = 'done', finished_at = now() WHERE id = %s AND status = 'sending'", (c["id"],))
            # five failures in a row at the start (e.g. Termii out of credit) pauses the campaign for a person to look
            fails = [res for _, res, _ in results if res["status"] != "sent"]
            if results and len(fails) == len(results) and len(results) >= 5:
                ex(conn, "UPDATE royan_message_campaigns SET status = 'paused', last_error = %s WHERE id = %s AND status = 'sending'",
                   (("Every message in the last batch failed: " + (fails[0].get("error") or ""))[:300], c["id"]))
        done[channel] = {"campaign": c["id"], "sent": sum(1 for _, res, _ in results if res["status"] == "sent"), "batch": len(results)}
    return done


def recover() -> None:
    """After a restart: messages caught mid-batch go back to the queue."""
    with tx() as conn:
        ex(conn, "UPDATE royan_campaign_recipients SET status = 'pending' WHERE status = 'sending'")
