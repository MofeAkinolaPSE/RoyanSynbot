"""Send results to the patient by email (item 4.3, meeting recording 156).

"When the results are ready, just forward to email, and it should be easy for them, because if it's not
 straightforward they won't do it."

One click from the report: the report goes as a PDF on the Royan (lab) or Scancare (scan) letterhead to the email on the
patient's record. If there is none, the sender types it and it is saved to the record for next time. Only results the
lab or radiologist has verified can be sent. Every send is recorded (royan_result_emails), so the screen shows when
and to whom it already went.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services import companies

logger = logging.getLogger(__name__)
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")


class ResultEmailError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _report(kind: str, order_ids: List[int], show_names: bool = False) -> Dict[str, Any]:
    from src.services import result_reports as rr
    try:
        if kind == "lab":
            return rr.lab_report(order_ids, show_names)
        if kind == "scan":
            if len(order_ids) != 1:
                raise ResultEmailError(422, "Send one scan at a time")
            return rr.scan_report(order_ids[0])
    except LookupError as exc:
        raise ResultEmailError(404, str(exc))
    except ValueError as exc:
        raise ResultEmailError(422, str(exc))
    raise ResultEmailError(422, "kind must be lab or scan")


def _patient_of(conn, kind: str, order_ids: List[int]) -> Dict[str, Any]:
    table = "royan_lab_orders" if kind == "lab" else "royan_radiology_orders"
    r = q1(conn, f"""SELECT p.id, p.first_name, p.middle_name, p.last_name, p.mrn, NULLIF(trim(p.email), '') AS email
                     FROM {table} o JOIN royan_patients p ON p.id = o.patient_id WHERE o.id = ANY(%s) LIMIT 1""", (order_ids,))
    if not r:
        raise ResultEmailError(404, "Order not found")
    return r


def status(kind: str, order_ids: List[int]) -> Dict[str, Any]:
    """The patient's email on file and the earlier sends of these results: what the send box shows."""
    with tx() as conn:
        p = _patient_of(conn, kind, order_ids)
        sent = q(conn, """SELECT to_email, status, error, sent_by_name, sent_at FROM royan_result_emails
                          WHERE kind = %s AND order_ids && %s::bigint[] ORDER BY sent_at DESC LIMIT 10""", (kind, order_ids))
    return {"patient_email": p["email"], "patient_name": " ".join(x for x in (p["first_name"], p["middle_name"], p["last_name"]) if x),
            "sent": sent}


def send(kind: str, order_ids: List[int], to_email: Optional[str], save_email: bool, note: Optional[str],
         user: Dict[str, Any], company: Optional[str] = None, show_names: bool = False) -> Dict[str, Any]:
    order_ids = sorted({int(i) for i in order_ids or []})
    if not order_ids:
        raise ResultEmailError(422, "No result chosen")
    report = _report(kind, order_ids, show_names)
    if company in {c["code"] for c in companies.letterheads()}:
        report["company"] = company
    if kind == "lab":
        tests = [t for s in report["sections"] for t in s["tests"]]
        if not all(t["resulted"] for t in tests):
            raise ResultEmailError(409, "Some of these tests have no result yet")
        if not all(t["verified"] for t in tests):
            raise ResultEmailError(409, "Verify the result before sending it to the patient")
        names = ", ".join(t["test_name"].title() for t in tests)
    else:
        if not report.get("complete"):
            raise ResultEmailError(409, "The scan has not been reported yet")
        if not report.get("verified"):
            raise ResultEmailError(409, "The radiologist must verify the report before it is sent to the patient")
        names = (report.get("test_name") or "scan").title()

    sender_id = str(user.get("sub") or "")
    with tx() as conn:
        p = _patient_of(conn, kind, order_ids)
        to = (to_email or "").strip() or p["email"]
        if not to:
            raise ResultEmailError(422, "This patient has no email on file - type it in")
        if not _EMAIL.match(to):
            raise ResultEmailError(422, f"'{to}' is not an email address")
        sender_name = (q1(conn, "SELECT full_name FROM royan_staff WHERE user_id::text = %s LIMIT 1", (sender_id,)) or {}).get("full_name") \
            or user.get("email") or companies.main()["name"]
        if save_email and to.lower() != (p["email"] or "").lower():
            ex(conn, "UPDATE royan_patients SET email = %s, updated_at = now() WHERE id = %s", (to, p["id"]))

    from src.services.result_pdf import render
    # Lab: one report per test, each its own PDF in the same email (walkthrough, 9 Dec 2026)
    if kind == "lab" and len(order_ids) > 1:
        parts = []
        for oid in order_ids:
            one = _report(kind, [oid], show_names)
            if company in {c["code"] for c in companies.letterheads()}:
                one["company"] = company
            tname = next((t["test_name"] for s in one["sections"] for t in s["tests"]), f"test-{oid}")
            parts.append((tname, render(one)))
    else:
        parts = None
        pdf = render(report)
    from src.services.result_pdf import brand_of
    head = brand_of(report.get("company"))
    brand = head["name"]
    first = (p["first_name"] or "").strip().title() or "there"
    phone = head["contacts"].split(" · ")[0]
    subject = f"Your results from {brand} - {names}"[:150]
    body = (f"Dear {first},\n\n"
            f"Please find attached your {names} results from {brand}"
            + (f" (patient ID {p['mrn']})" if p["mrn"] else "") + ".\n\n"
            + (f"{note.strip()}\n\n" if note and note.strip() else "")
            + "Please discuss the results with your doctor, who will explain what they mean for you. "
              f"If anything is unclear, call us on {phone}.\n\n"
              f"Kind regards,\n{brand}\n\n"
              "This email contains private medical information meant only for the person named above. "
              "If it reached you by mistake, please delete it and let us know.")
    filename = f"{companies.letterhead(report.get('company'))['short_name']}-results-{(p['mrn'] or p['id'])}-{dt.date.today():%Y%m%d}.pdf".replace("/", "-")
    if parts:
        import re as _re
        attachments = [(f"{filename[:-4]}-{_re.sub(r'[^A-Za-z0-9]+', '-', n).strip('-')[:40]}.pdf", b, "application/pdf") for n, b in parts]
        filename = f"{len(parts)} reports"
    else:
        attachments = [(filename, pdf, "application/pdf")]

    error = None
    try:
        from src.services import messaging
        messaging.send_email(to, subject, body, attachments=attachments)
        state = "sent"
    except ValueError:
        raise ResultEmailError(503, "Email is not set up on this server yet (item 4.5): nothing was sent")
    except Exception as exc:
        logger.error("Result email to %s failed: %s", to, exc)
        state, error = "failed", str(exc)[:300]

    with tx() as conn:
        ex(conn, """INSERT INTO royan_result_emails (kind, order_ids, patient_id, to_email, note, status, error, sent_by, sent_by_name)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
           (kind, order_ids, p["id"], to, (note or "").strip() or None, state, error,
            sender_id if len(sender_id) == 36 else None, sender_name))
        try:
            ex(conn, """INSERT INTO royan_notification_logs (channel, recipient, message, status, provider_message_id, patient_id,
                                                             sent_by, campaign_name, error, sent_at)
                        VALUES ('email', %s, %s, %s, '', %s, %s, 'results_email', %s, now())""",
               (to, subject, state, p["id"], sender_id or None, error))
        except Exception as exc:
            logger.warning("results email log failed: %s", exc)
    if state == "failed":
        raise ResultEmailError(502, f"The email could not be sent: {error}")
    return {"ok": True, "to": to, "subject": subject, "filename": filename, "bytes": sum(len(a[1]) for a in attachments)}
