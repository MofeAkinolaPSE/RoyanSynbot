"""Data checks: records that look wrong are flagged by the system and shown to the people they affect.

    kind                         detected from                                            who sees it
    DELIVERY_FUTURE_DATE         a delivery (Hope GRN or a batch received here) dated after today   pharmacy, stores, ops, finance
    EXPIRED_ON_ARRIVAL           a batch whose expiry date is before the day it was received (last year)   pharmacy, stores, ops
    INVOICE_FUTURE_DATE          a supplier invoice dated after today                     finance + the department
    INVOICE_WAITING              a supplier invoice still waiting for Finance after 7 days   finance
    STORE_RECEIPT_NO_COST        stock received into a department store with no cost (90 days)   the department, stores, finance

Admin sees every flag. A flag closes itself when the data no longer shows the problem ("cleared by data"); someone can
dismiss it with a note (it stays dismissed). Checks run at most every 10 minutes, when a page asks for flags.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import threading
import time
from typing import Any, Dict, Iterable, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

EVERY_SECONDS = 600
_last_run = 0.0
_lock = threading.Lock()

DEPT_ROLES = {"PHARMACY": ["pharmacist"], "LAB": ["lab"], "IMMUNISATION": ["nurse"], "UROLOGY": ["nurse", "doctor"],
              "WARD": ["nurse"], "THEATRE": ["nurse", "doctor"], "PHYSIOTHERAPY": ["physiotherapist"],
              "CENTRAL_STORES": ["store"]}
STOCK_ROLES = ["admin", "ops", "store", "management"]


def _roles(*groups: Iterable[str]) -> List[str]:
    out: List[str] = ["admin"]
    for g in groups:
        for r in g:
            if r not in out:
                out.append(r)
    return out


def _day(d: Any) -> str:
    return d.strftime("%d %b %Y") if d else "?"


# ---------------------------------------------------------------------------
# Checks: each returns the flags it finds as dicts (kind, ref, title, message, ...)
# ---------------------------------------------------------------------------

def _future_deliveries(conn, today: dt.date) -> List[Dict[str, Any]]:
    out = []
    for r in q(conn, """SELECT grn_number, received_date, MAX(supplier_name) AS supplier, COUNT(*) AS lines, SUM(amount) AS amount
                        FROM fin_hist_purchase_lines WHERE received_date > %s AND grn_number IS NOT NULL
                        GROUP BY grn_number, received_date""", (today,)):
        out.append({"kind": "DELIVERY_FUTURE_DATE", "ref": f"hope:{r['grn_number']}", "department": "PHARMACY",
                    "title": f"Delivery {r['grn_number']} is dated {_day(r['received_date'])}",
                    "message": (f"{r['supplier'] or 'A supplier'}'s delivery ({r['lines']} lines, ₦{float(r['amount'] or 0):,.0f}) is dated in the "
                                "future, so it is left out of recent deliveries and stock timing. Correct the date where it was entered."),
                    "roles": _roles(["pharmacist", "finance"], STOCK_ROLES),
                    "link": f"/procurement?tab=stores&open=hope:{r['grn_number']}",
                    "detail": {"date": str(r["received_date"]), "supplier": r["supplier"], "amount": float(r["amount"] or 0)}})
    for r in q(conn, """SELECT b.id, b.batch_number, b.received_at, COALESCE(f.generic_name, f.brand_name) AS drug
                        FROM royan_inventory_batches b LEFT JOIN royan_drug_formulary f ON f.id=b.formulary_id
                        WHERE b.external_source IS NULL AND b.received_at > %s""", (today,)):
        out.append({"kind": "DELIVERY_FUTURE_DATE", "ref": f"batch:{r['id']}", "department": "PHARMACY",
                    "title": f"{r['drug']} batch {r['batch_number']} is dated {_day(r['received_at'])}",
                    "message": "The batch was received with a date in the future. Correct the received date in Pharmacy › Inventory.",
                    "roles": _roles(["pharmacist", "finance"], STOCK_ROLES), "link": f"/procurement?tab=stores&open=batch:{r['id']}",
                    "detail": {"date": str(r["received_at"])}})
    return out


def _expired_on_arrival(conn, today: dt.date) -> List[Dict[str, Any]]:
    out = []
    for r in q(conn, """SELECT b.id, b.batch_number, b.received_at, b.expiry_date, b.quantity_received, b.unit_cost, b.external_source,
                               COALESCE(f.generic_name, f.brand_name) AS drug, h.grn_number, h.supplier_name
                        FROM royan_inventory_batches b
                        LEFT JOIN royan_drug_formulary f ON f.id=b.formulary_id
                        LEFT JOIN fin_hist_purchase_lines h ON b.external_id = 'po_item:' || h.source_line_id
                        WHERE b.expiry_date < b.received_at AND b.received_at > %s::date - 365""", (today,)):
        ref = f"hope:{r['grn_number']}" if r["grn_number"] else f"batch:{r['id']}"
        out.append({"kind": "EXPIRED_ON_ARRIVAL", "ref": f"batch:{r['id']}", "department": "PHARMACY",
                    "title": f"{r['drug']} expired before it arrived",
                    "message": (f"Received {_day(r['received_at'])}{' on ' + r['grn_number'] if r['grn_number'] else ''}"
                                f"{' from ' + r['supplier_name'] if r['supplier_name'] else ''}, but the expiry date is {_day(r['expiry_date'])}. "
                                f"Either the expiry was typed wrong or {float(r['quantity_received'] or 0):g} expired units were accepted. "
                                "Check the pack and correct the expiry, or return it to the supplier."),
                    "roles": _roles(["pharmacist"], STOCK_ROLES), "link": f"/procurement?tab=stores&open={ref}",
                    "detail": {"received": str(r["received_at"]), "expiry": str(r["expiry_date"]), "grn": r["grn_number"]}})
    return out


def _invoices(conn, today: dt.date) -> List[Dict[str, Any]]:
    out = []
    for r in q(conn, """SELECT id, department, supplier_name, invoice_number, invoice_date, amount, status, created_at
                        FROM royan_supplier_invoices
                        WHERE invoice_date > %s OR (status='AWAITING_FINANCE' AND created_at < now() - interval '7 days')""", (today,)):
        dept_roles = DEPT_ROLES.get(r["department"], [])
        if r["invoice_date"] and r["invoice_date"] > today:
            out.append({"kind": "INVOICE_FUTURE_DATE", "ref": f"invoice:{r['id']}", "department": r["department"],
                        "title": f"Invoice {r['invoice_number']} from {r['supplier_name']} is dated {_day(r['invoice_date'])}",
                        "message": "A supplier invoice dated in the future will fall due in the wrong period. Check the date on the paper invoice.",
                        "roles": _roles(["finance"], dept_roles), "link": "/finance/books/purchases?tab=stores",
                        "detail": {"amount": float(r["amount"] or 0)}})
        if r["status"] == "AWAITING_FINANCE" and r["created_at"] < dt.datetime.now(r["created_at"].tzinfo) - dt.timedelta(days=7):
            out.append({"kind": "INVOICE_WAITING", "ref": f"invoice:{r['id']}", "department": r["department"],
                        "title": f"Invoice {r['invoice_number']} from {r['supplier_name']} has waited over a week",
                        "message": (f"₦{float(r['amount'] or 0):,.0f} from the {r['department'].title()} store, saved {_day(r['created_at'].date())}, "
                                    "is not yet a supplier bill. Link it to a bill in Purchases & Payables › From the stores."),
                        "roles": _roles(["finance"]), "link": "/finance/books/purchases?tab=stores", "severity": "info",
                        "detail": {"amount": float(r["amount"] or 0)}})
    return out


def _store_no_cost(conn, today: dt.date) -> List[Dict[str, Any]]:
    out = []
    for r in q(conn, """SELECT m.id, m.department, m.quantity, m.created_at, d.item_name
                        FROM royan_department_stock_moves m JOIN royan_department_stock d ON d.id=m.stock_id
                        WHERE m.move_type='RECEIVE' AND COALESCE(m.unit_cost,0)=0 AND m.created_at > now() - interval '90 days'"""):
        out.append({"kind": "STORE_RECEIPT_NO_COST", "ref": f"move:{r['id']}", "department": r["department"],
                    "title": f"{r['item_name']} was received into {r['department'].title()} with no cost",
                    "message": (f"{float(r['quantity']):g} received {_day(r['created_at'].date())} has no unit cost, so the store's value and "
                                "the books are understated. Enter the cost on the supplier's invoice."),
                    "roles": _roles(DEPT_ROLES.get(r["department"], []), ["finance"], STOCK_ROLES),
                    "link": f"/procurement?tab=stores&open=move:{r['id']}", "severity": "info"})
    return out


CHECKS = (_future_deliveries, _expired_on_arrival, _invoices, _store_no_cost)


def run_checks(conn) -> Dict[str, int]:
    today = dt.date.today()
    found: List[Dict[str, Any]] = []
    for check in CHECKS:
        try:
            found.extend(check(conn, today))
        except Exception:                                   # one broken check must not hide the others
            log.exception("data check %s failed", check.__name__)
    seen = set()
    new = 0
    for f in found:
        seen.add((f["kind"], f["ref"]))
        r = q1(conn, """INSERT INTO royan_data_flags (kind, ref, title, message, severity, department, roles, link, detail)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
                        ON CONFLICT (kind, ref) DO UPDATE SET title=EXCLUDED.title, message=EXCLUDED.message, severity=EXCLUDED.severity,
                            department=EXCLUDED.department, roles=EXCLUDED.roles, link=EXCLUDED.link, detail=EXCLUDED.detail, last_seen=now(),
                            status = CASE WHEN royan_data_flags.status='RESOLVED' THEN 'OPEN' ELSE royan_data_flags.status END,
                            resolved_at = CASE WHEN royan_data_flags.status='RESOLVED' THEN NULL ELSE royan_data_flags.resolved_at END
                        RETURNING (xmax = 0) AS inserted""",
               (f["kind"], f["ref"], f["title"], f["message"], f.get("severity", "warning"), f.get("department"), f["roles"],
                f.get("link"), json.dumps(f.get("detail") or {}, default=str)))
        new += 1 if r and r["inserted"] else 0
    cleared = 0
    for x in q(conn, "SELECT id, kind, ref FROM royan_data_flags WHERE status='OPEN'"):
        if (x["kind"], x["ref"]) not in seen:
            ex(conn, """UPDATE royan_data_flags SET status='RESOLVED', resolved_at=now(), resolved_by='system',
                        note='cleared by data' WHERE id=%s""", (x["id"],))
            cleared += 1
    return {"found": len(found), "new": new, "cleared": cleared}


def ensure_fresh(force: bool = False) -> None:
    """Run the checks if they have not run in the last 10 minutes (one worker at a time)."""
    global _last_run
    if not force and time.time() - _last_run < EVERY_SECONDS:
        return
    if not _lock.acquire(blocking=False):
        return
    try:
        with tx() as conn:
            if not q1(conn, "SELECT pg_try_advisory_xact_lock(281281) AS ok")["ok"]:
                return
            run_checks(conn)
        _last_run = time.time()
    except Exception:
        log.exception("data checks failed")
    finally:
        _lock.release()


def list_flags(roles: Iterable[str], status: str = "OPEN", refs: Optional[List[str]] = None, limit: int = 200) -> Dict[str, Any]:
    ensure_fresh()
    rs = sorted({str(r).lower() for r in roles})
    is_admin = bool({"admin", "superadmin"} & set(rs))
    where, args = ["status=%s"], [status]
    if not is_admin:
        where.append("roles && %s::text[]"); args.append(rs)
    if refs:
        where.append("ref = ANY(%s)"); args.append(refs)
    with tx() as conn:
        rows = q(conn, f"""SELECT id, kind, ref, title, message, severity, department, link, detail, status, first_seen, last_seen,
                                  resolved_at, resolved_by, note
                           FROM royan_data_flags WHERE {' AND '.join(where)}
                           ORDER BY (severity='critical') DESC, (severity='warning') DESC, first_seen DESC LIMIT %s""", (*args, limit))
    return {"flags": rows, "count": len(rows)}


def dismiss(flag_id: int, user: Dict[str, Any], note: str) -> Dict[str, Any]:
    if not (note or "").strip():
        raise ValueError("Say why this is not a problem")
    who = user.get("name") or user.get("email") or user.get("sub")
    with tx() as conn:
        r = q1(conn, """UPDATE royan_data_flags SET status='DISMISSED', resolved_at=now(), resolved_by=%s, note=%s
                        WHERE id=%s AND status='OPEN' RETURNING id""", (who, note.strip(), flag_id))
    if not r:
        raise LookupError("That flag is not open")
    return {"ok": True}
