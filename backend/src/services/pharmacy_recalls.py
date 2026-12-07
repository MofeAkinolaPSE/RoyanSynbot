"""Pharmacy recalls: a batch called back from the patients who received it, invoice by invoice.

Modelled on ACE's recalls, for a hospital. The recalled item is a pharmacy batch (royan_inventory_batches); the
"customers" are patients and the "invoices" are:
  BILL  a hospital bill (royan_billing, RHB-/SCB-): the drug's bill line, credited through the bill's adjustment trail
        (royan_bill_adjustments, posted to Roy Books as BILL_ADJUSTMENT) - the recall shows on that bill;
  HOPE  a Hope pharmacy sale (fin_hope_charges, SB-...): Hope's records can't be changed, so a return there is
        recorded as a refund or credit for Finance to settle;
  NONE  a dispensing no invoice was found for.

A recall can be opened from a batch, or from an invoice's drug line (search the invoice, pick the drug, recall its
batch). Opening freezes the batch (status RECALLED: it can no longer be dispensed) and traces every dispensing of it
to its patient and invoice. Lines can then be added by hand, edited or taken off; returns credit the invoice and put
the stock back into the frozen batch; stock goes back to the supplier; the recall is closed, or voided (which
releases the batch) when nothing has been credited or returned yet.
"""
from __future__ import annotations

import datetime as dt
import logging
from decimal import Decimal
from typing import Any, Dict, Iterable, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

SOURCES = ("MANUFACTURER", "NAFDAC", "SUPPLIER", "INTERNAL", "PATIENT_COMPLAINT")
SEVERITIES = ("CLASS_I", "CLASS_II", "CLASS_III")
CONTACT = ("TO_CONTACT", "CONTACTED", "RETURNED", "UNREACHABLE", "NOT_NEEDED")
MAX_LINES = 3000

_PNAME = "trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,''))"
_DRUG = "trim(coalesce(f.generic_name, f.brand_name, '') || coalesce(' ' || nullif(f.strength,''), ''))"


class RecallError(ValueError):
    status = 422


class NotFound(RecallError):
    status = 404


class Conflict(RecallError):
    status = 409


def _f(v: Any) -> Optional[float]:
    return None if v is None else round(float(v), 2)


def _day(v: Any) -> Optional[dt.date]:
    if not v:
        return None
    return dt.date.fromisoformat(v[:10]) if isinstance(v, str) else v


def _money(v: Any) -> Decimal:
    return Decimal(str(v or 0)).quantize(Decimal("0.01"))


# ---------------------------------------------------------------------------
# Finding what to recall
# ---------------------------------------------------------------------------

# Hope never recorded which delivery a dispensing came from: its dispensings carry the product's batch CODE (e.g. M01),
# reused on every delivery of that drug. Each Hope delivery is its own batch row (M01-35336, external_id po_item:<line>,
# received on the GRN date), so a delivery's dispensings are taken to be those of its code from its arrival until the
# next delivery of the same code. Go-live dispensings name their batch exactly (batch_id).

def _scope(conn, batch: Dict[str, Any]) -> Dict[str, Any]:
    """The Hope code, GRN and default trace window for a batch."""
    code, grn, h = batch["batch_number"], None, None
    ext = batch.get("external_id") or ""
    if ext.startswith("po_item:"):
        h = q1(conn, """SELECT batch_number, grn_number, supplier_name, supplier_id::text AS supplier_id FROM fin_hist_purchase_lines
                        WHERE source = 'HOPE' AND source_line_id = %s""", (ext[8:],))
        if h:
            code, grn = h["batch_number"] or code, h["grn_number"]
    since = batch.get("received_at")
    nxt = q1(conn, """SELECT min(received_at) AS d FROM royan_inventory_batches
                      WHERE formulary_id = %s AND id <> %s AND received_at > %s
                        AND (lower(batch_number) = lower(%s) OR lower(batch_number) LIKE lower(%s) || '-%%')""",
             (batch["formulary_id"], batch["id"], since, code, code)) if since else None
    return {"code": code, "grn": grn, "since": since, "until": (nxt or {}).get("d"),
            "supplier": (h or {}).get("supplier_name") or batch.get("supplier"), "supplier_id": (h or {}).get("supplier_id")}


def _shelf_of(conn, batch: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Hope stock: the one record per code that holds what is on the shelf (Hope's own batch id, not a delivery line)."""
    if batch.get("external_source") != "hope":
        return None
    if not (batch.get("external_id") or "").startswith("po_item:"):
        return batch
    code = _scope(conn, batch)["code"]
    return q1(conn, """SELECT * FROM royan_inventory_batches WHERE formulary_id = %s AND lower(batch_number) = lower(%s)
                       AND COALESCE(external_id, '') NOT LIKE 'po_item:%%' LIMIT 1""", (batch["formulary_id"], code))


def _delivery_for(conn, formulary_id: int, code: str, on: dt.date) -> Optional[Dict[str, Any]]:
    """The latest delivery of a Hope code that had arrived by the day it was dispensed."""
    return q1(conn, """SELECT * FROM royan_inventory_batches
                       WHERE formulary_id = %s AND received_at <= %s
                         AND (lower(batch_number) = lower(%s) OR lower(batch_number) LIKE lower(%s) || '-%%')
                       ORDER BY received_at DESC, id DESC LIMIT 1""", (formulary_id, on, code, code))


def _count_scope(conn, batch: Dict[str, Any], sc: Dict[str, Any]) -> int:
    return q1(conn, """SELECT count(*) AS n FROM royan_dispensing d
                       WHERE d.batch_id = %(bid)s
                          OR (d.batch_id IS NULL AND d.formulary_id = %(fid)s AND lower(d.batch_number) = lower(%(code)s)
                              AND d.dispensed_at >= %(since)s AND (%(until)s::date IS NULL OR d.dispensed_at < %(until)s))""",
              {"bid": batch["id"], "fid": batch["formulary_id"], "code": sc["code"],
               "since": sc["since"] or dt.date(1900, 1, 1), "until": sc["until"]})["n"]


def search_batches(term: str, limit: int = 25) -> List[Dict[str, Any]]:
    t = (term or "").strip()
    if len(t) < 2:
        return []
    with tx() as conn:
        rows = q(conn, f"""
            SELECT b.id, b.formulary_id, b.batch_number, b.received_at, b.expiry_date, b.quantity_received, b.external_id, b.external_source,
                   b.quantity_on_hand, b.unit_cost, b.supplier, COALESCE(b.status,'AVAILABLE') AS status, {_DRUG} AS drug,
                   (SELECT r.id FROM royan_recalls r WHERE (r.batch_id = b.id OR r.shelf_batch_id = b.id) AND r.status = 'OPEN' LIMIT 1) AS open_recall_id
            FROM royan_inventory_batches b JOIN royan_drug_formulary f ON f.id = b.formulary_id
            WHERE b.batch_number ILIKE %(like)s OR f.generic_name ILIKE %(like)s OR f.brand_name ILIKE %(like)s
            ORDER BY (lower(b.batch_number) = lower(%(t)s)) DESC, b.received_at DESC NULLS LAST, b.id DESC
            LIMIT %(n)s""", {"like": f"%{t}%", "t": t, "n": limit})
        for r in rows:
            shelf = _shelf_of(conn, r)
            r["shelf"] = bool(shelf and shelf["id"] == r["id"])  # Hope's record for the code: recalls its latest delivery
            sc = _scope(conn, _delivery_for(conn, r["formulary_id"], r["batch_number"], dt.date.today()) or r if r["shelf"] else r)
            r.update({"code": sc["code"], "grn": sc["grn"], "trace_from": sc["since"], "trace_to": sc["until"],
                      "dispensings": _count_scope(conn, r, sc)})
            r.pop("external_id", None); r.pop("external_source", None)
    return [{**r, "quantity_received": _f(r["quantity_received"]), "quantity_on_hand": _f(r["quantity_on_hand"]),
             "unit_cost": _f(r["unit_cost"])} for r in rows]


def search_invoices(term: str, limit: int = 25) -> List[Dict[str, Any]]:
    """Hospital bills and Hope pharmacy sales, by invoice number, MRN, patient name or phone."""
    t = (term or "").strip()
    if len(t) < 2:
        return []
    like = f"%{t}%"
    with tx() as conn:
        pts = [r["id"] for r in q(conn, f"""
            SELECT p.id FROM royan_patients p
            WHERE p.mrn ILIKE %(like)s OR {_PNAME} ILIKE %(like)s OR p.phone ILIKE %(like)s
            ORDER BY (p.mrn ILIKE %(t)s) DESC, p.id DESC LIMIT 40""", {"like": like, "t": t})]
        bills = q(conn, f"""
            SELECT 'BILL' AS kind, b.id::text AS id, b.bill_number AS number, COALESCE(b.billed_at, b.released_at)::date AS date,
                   b.patient_id, {_PNAME} AS patient, p.mrn, b.subtotal AS total, b.status, b.entity,
                   (SELECT count(*) FROM royan_bill_items i WHERE i.billing_id = b.id
                       AND (i.category ILIKE 'pharm%%' OR i.source IN ('prescription','dispensing'))) AS drug_lines
            FROM royan_billing b JOIN royan_patients p ON p.id = b.patient_id
            WHERE b.voided_at IS NULL AND COALESCE(b.external_source,'') <> 'hope'
              AND (b.bill_number ILIKE %(like)s OR b.patient_id = ANY(%(pts)s))
            ORDER BY b.id DESC LIMIT %(n)s""", {"like": like, "pts": pts, "n": limit})
        hope = q(conn, f"""
            SELECT 'HOPE' AS kind, c.id::text AS id, c.reference AS number, c.charge_date AS date, c.patient_id,
                   {_PNAME} AS patient, COALESCE(p.mrn, c.mrn) AS mrn, c.gross - c.discount AS total,
                   CASE WHEN c.outstanding > 0 THEN 'owing' ELSE 'paid' END AS status, c.payer, c.payer_type,
                   (SELECT count(*) FROM royan_dispensing d WHERE d.patient_id = c.patient_id
                       AND d.dispensed_at >= c.charge_date AND d.dispensed_at < c.charge_date + 1) AS drug_lines
            FROM fin_v_hope_charges c LEFT JOIN royan_patients p ON p.id = c.patient_id
            WHERE c.source = 'PHARMACY' AND (c.reference ILIKE %(like)s OR c.patient_id = ANY(%(pts)s))
            ORDER BY c.charge_date DESC, c.id DESC LIMIT %(n)s""", {"like": like, "pts": pts, "n": limit})
    out = bills + hope
    for r in out:
        r["total"] = _f(r["total"])
    out.sort(key=lambda r: (r["date"] or dt.date.min), reverse=True)
    return out[:limit]


def _open_recall_for(conn, batch_ids: Iterable[int]) -> Dict[int, Dict[str, Any]]:
    ids = [b for b in batch_ids if b]
    if not ids:
        return {}
    return {r["batch_id"]: r for r in q(conn, """SELECT id, recall_number, batch_id FROM royan_recalls
                                                WHERE status = 'OPEN' AND batch_id = ANY(%s)""", (ids,))}


def _batch_of(conn, formulary_id, batch_number, batch_id=None, on: Any = None) -> Optional[Dict[str, Any]]:
    """The batch a dispensing came from: its batch_id, else the delivery of its Hope code it was dispensed from."""
    if batch_id:
        return q1(conn, "SELECT * FROM royan_inventory_batches WHERE id = %s", (batch_id,))
    if formulary_id and batch_number:
        if on is not None:
            b = _delivery_for(conn, formulary_id, batch_number, on.date() if isinstance(on, dt.datetime) else on)
            if b:
                return b
        return q1(conn, """SELECT * FROM royan_inventory_batches WHERE formulary_id = %s AND lower(batch_number) = lower(%s)""",
                  (formulary_id, batch_number))
    return None


def invoice(kind: str, inv_id: str) -> Dict[str, Any]:
    """One invoice with its drug lines (each tied to its dispensing and batch) and any recalls on it."""
    kind = (kind or "").upper()
    with tx() as conn:
        if kind == "BILL":
            head = q1(conn, f"""
                SELECT b.id::text AS id, b.bill_number AS number, COALESCE(b.billed_at, b.released_at)::date AS date,
                       b.patient_id, {_PNAME} AS patient, p.mrn, p.phone, b.subtotal AS total, b.status, b.entity, b.voided_at,
                       (SELECT COALESCE(sum(amount),0) FROM royan_payments y WHERE y.billing_id = b.id AND y.voided_at IS NULL) AS paid
                FROM royan_billing b JOIN royan_patients p ON p.id = b.patient_id WHERE b.id = %s""", (int(inv_id),))
            if not head:
                raise NotFound("That bill was not found")
            lines = q(conn, """
                SELECT i.id AS bill_item_id, i.description, i.quantity AS billed_qty, i.unit_price, i.gross_amount,
                       d.id AS dispensing_id, d.drug_name, d.formulary_id, d.batch_id, d.batch_number, d.expiry_date,
                       d.quantity_dispensed AS quantity, d.dispensed_at
                FROM royan_bill_items i
                LEFT JOIN royan_dispensing d ON (i.source = 'dispensing' AND d.id::text = i.source_id)
                                             OR (i.source = 'prescription' AND d.prescription_id::text = i.source_id)
                WHERE i.billing_id = %s AND (i.category ILIKE 'pharm%%' OR i.source IN ('prescription','dispensing'))
                ORDER BY i.id, d.id""", (int(inv_id),))
            head["approximate"] = False
        elif kind == "HOPE":
            head = q1(conn, f"""
                SELECT c.id::text AS id, c.reference AS number, c.charge_date AS date, c.patient_id, {_PNAME} AS patient,
                       COALESCE(p.mrn, c.mrn) AS mrn, p.phone, c.gross - c.discount AS total, c.paid, c.outstanding,
                       c.payer, c.payer_type
                FROM fin_v_hope_charges c LEFT JOIN royan_patients p ON p.id = c.patient_id
                WHERE c.id = %s AND c.source = 'PHARMACY'""", (int(inv_id),))
            if not head:
                raise NotFound("That Hope pharmacy sale was not found")
            day = q(conn, """
                SELECT NULL::bigint AS bill_item_id, d.drug_name AS description, d.unit_cost AS unit_price, d.total_cost AS gross_amount,
                       d.id AS dispensing_id, d.drug_name, d.formulary_id, d.batch_id, d.batch_number, d.expiry_date,
                       d.quantity_dispensed AS quantity, d.dispensed_at, d.prescription_id
                FROM royan_dispensing d
                WHERE d.patient_id = %s AND d.dispensed_at >= %s AND d.dispensed_at < %s::date + 1
                ORDER BY d.prescription_id, d.id""", (head["patient_id"], head["date"], head["date"]))
            # Several sales the same day: the prescription whose dispensed total equals this sale is this sale.
            gross = _money(head["total"])
            by_rx: Dict[Any, List[Dict[str, Any]]] = {}
            for r in day:
                by_rx.setdefault(r["prescription_id"], []).append(r)
            match = [rx for rx, rs in by_rx.items() if _money(sum(_money(x["gross_amount"]) for x in rs)) == gross]
            lines = [r for r in day if r["prescription_id"] in match] if match else day
            head["approximate"] = not match and len(by_rx) > 1
        else:
            raise RecallError("Invoice kind must be BILL or HOPE")

        # Hope dispensings carry a batch code, not a batch id: resolve it to the batch it names.
        batches = {}
        for r in lines:
            b = _batch_of(conn, r["formulary_id"], r["batch_number"], r["batch_id"], r["dispensed_at"])
            r["batch_id"] = b["id"] if b else None
            if b:
                batches[b["id"]] = b
        open_by_batch = _open_recall_for(conn, batches.keys())
        recalls = _recalls_on(conn, kind, head["id"])
        on_line = {}
        for rc in recalls:
            for did in rc.get("dispensing_ids") or []:
                on_line[did] = rc
    out_lines = []
    for r in lines:
        b = batches.get(r["batch_id"])
        rc = on_line.get(r["dispensing_id"])
        orc = open_by_batch.get(r["batch_id"])
        out_lines.append({
            "bill_item_id": r["bill_item_id"], "dispensing_id": r["dispensing_id"],
            "drug": r["drug_name"] or r["description"], "formulary_id": r["formulary_id"],
            "batch_id": r["batch_id"], "batch_number": r["batch_number"], "expiry_date": r["expiry_date"],
            "quantity": _f(r["quantity"] if r["quantity"] is not None else r.get("billed_qty")),
            "unit_price": _f(r["unit_price"]), "amount": _f(r["gross_amount"]), "dispensed_at": r["dispensed_at"],
            "batch_status": (b or {}).get("status"),
            "recall": ({"id": rc["recall_id"], "number": rc["recall_number"], "status": rc["recall_status"]} if rc else
                       {"id": orc["id"], "number": orc["recall_number"], "status": "OPEN", "batch_only": True} if orc else None),
        })
    for k in ("total", "paid", "outstanding"):
        if k in head:
            head[k] = _f(head[k])
    head["kind"] = kind
    return {"invoice": head, "lines": out_lines, "recalls": _group_recalls(recalls)}


def _recalls_on(conn, kind: str, inv_id: str) -> List[Dict[str, Any]]:
    return q(conn, f"""
        SELECT l.id AS line_id, l.recall_id, r.recall_number, r.status AS recall_status, r.reason, r.severity, r.opened_at,
               r.batch_number, {_DRUG} AS drug, l.quantity_out, l.quantity_returned, l.credit_amount, l.credit_kind,
               l.contact_status, l.excluded, l.dispensing_ids, l.unit_price
        FROM royan_recall_lines l JOIN royan_recalls r ON r.id = l.recall_id
        LEFT JOIN royan_drug_formulary f ON f.id = r.formulary_id
        WHERE l.invoice_kind = %s AND l.invoice_id = %s AND r.status <> 'VOID'
        ORDER BY r.opened_at DESC, l.id""", (kind, str(inv_id)))


def _group_recalls(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{"line_id": r["line_id"], "recall_id": r["recall_id"], "recall_number": r["recall_number"],
             "status": r["recall_status"], "reason": r["reason"], "severity": r["severity"], "drug": r["drug"],
             "batch_number": r["batch_number"], "quantity_out": _f(r["quantity_out"]),
             "quantity_returned": _f(r["quantity_returned"]), "credit_amount": _f(r["credit_amount"]),
             "credit_kind": r["credit_kind"], "contact_status": r["contact_status"], "excluded": r["excluded"],
             "unit_price": _f(r["unit_price"])} for r in rows]


def recalls_for_invoice(kind: str, inv_id: str) -> List[Dict[str, Any]]:
    with tx() as conn:
        return _group_recalls(_recalls_on(conn, (kind or "").upper(), str(inv_id)))


# ---------------------------------------------------------------------------
# Opening and tracing
# ---------------------------------------------------------------------------

_TRACE = f"""
WITH d AS (
    SELECT d.id, d.patient_id, d.prescription_id, d.dispensed_at, d.quantity_dispensed AS qty,
           COALESCE(d.total_cost, d.quantity_dispensed * d.unit_cost) AS amount
    FROM royan_dispensing d
    WHERE (d.batch_id = %(bid)s
           OR (d.batch_id IS NULL AND d.formulary_id = %(fid)s AND lower(d.batch_number) = lower(%(code)s)
               AND d.dispensed_at >= %(since)s AND (%(until)s::date IS NULL OR d.dispensed_at < %(until)s)))
      AND d.quantity_dispensed > 0
      AND NOT (d.id = ANY(%(skip)s))
),
m AS (
    SELECT d.*, bi.id AS bill_item_id, bi.billing_id, bi.unit_price AS bill_price, hc.id AS hope_id
    FROM d
    LEFT JOIN LATERAL (
        SELECT i.id, i.billing_id, i.unit_price FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
        WHERE b.voided_at IS NULL
          AND ((i.source = 'dispensing' AND i.source_id = d.id::text)
               OR (i.source = 'prescription' AND i.source_id = d.prescription_id::text))
        LIMIT 1) bi ON true
    LEFT JOIN LATERAL (
        SELECT c.id FROM fin_hope_charges c
        WHERE bi.id IS NULL AND c.source = 'PHARMACY' AND c.patient_id = d.patient_id
          AND c.charge_date = d.dispensed_at::date
        ORDER BY abs(c.gross - COALESCE((SELECT sum(x.total_cost) FROM royan_dispensing x
                                          WHERE x.prescription_id = d.prescription_id
                                            AND x.dispensed_at::date = d.dispensed_at::date), 0)), c.id
        LIMIT 1) hc ON true
),
k AS (
    SELECT m.*,
           CASE WHEN m.bill_item_id IS NOT NULL THEN 'BILL' WHEN m.hope_id IS NOT NULL THEN 'HOPE' ELSE 'NONE' END AS kind,
           COALESCE(m.billing_id::text, m.hope_id::text) AS inv_id,
           COALESCE(b.bill_number, c.reference) AS inv_no,
           COALESCE(COALESCE(b.billed_at, b.released_at)::date, c.charge_date, m.dispensed_at::date) AS inv_date
    FROM m LEFT JOIN royan_billing b ON b.id = m.billing_id LEFT JOIN fin_hope_charges c ON c.id = m.hope_id
)
INSERT INTO royan_recall_lines (recall_id, patient_id, invoice_kind, invoice_id, invoice_number, invoice_date,
                                bill_item_id, dispensing_ids, quantity_out, unit_price, updated_by)
SELECT %(rid)s, k.patient_id, k.kind, k.inv_id, max(k.inv_no), min(k.inv_date), k.bill_item_id,
       array_agg(k.id ORDER BY k.id), sum(k.qty),
       COALESCE(max(k.bill_price), round(sum(k.amount) / NULLIF(sum(k.qty), 0), 2)), %(by)s
FROM k
GROUP BY k.patient_id, k.kind, k.inv_id, k.bill_item_id
"""


def _trace(conn, recall: Dict[str, Any], batch: Dict[str, Any], user: str) -> int:
    skip = [i for r in q(conn, "SELECT dispensing_ids FROM royan_recall_lines WHERE recall_id = %s", (recall["id"],))
            for i in (r["dispensing_ids"] or [])]
    return ex(conn, _TRACE, {"bid": batch["id"], "fid": batch["formulary_id"], "code": _scope(conn, batch)["code"],
                             "since": recall["trace_from"] or dt.date(1900, 1, 1), "until": recall.get("trace_to"), "skip": skip,
                             "rid": recall["id"], "by": user})


def _next_number(conn) -> str:
    ex(conn, "SELECT pg_advisory_xact_lock(282282)")
    year = dt.date.today().year
    r = q1(conn, """SELECT COALESCE(max(substring(recall_number from '\\d+$')::int), 0) + 1 AS n
                    FROM royan_recalls WHERE recall_number LIKE %s""", (f"RCL-{year}-%",))
    return f"RCL-{year}-{r['n']:04d}"


def _roles_users(conn, roles: List[str]) -> List[str]:
    return [r["id"] for r in q(conn, "SELECT id::text AS id FROM royan_users WHERE is_active AND roles && %s::text[]",
                                 (roles,))]


def _notify(conn, roles: List[str], title: str, body: str, recall_id: int, actor: Optional[str], level: str = "action"):
    ex(conn, "SAVEPOINT recall_notify")
    try:
        from src.services.staff_workspace import notify
        notify(conn, _roles_users(conn, roles), "recall", level, title, body,
               link_type="url", link_id=f"/quality-control?tab=recalls&recall={recall_id}", actor=actor)
        ex(conn, "RELEASE SAVEPOINT recall_notify")
    except Exception:  # a notification must never undo the recall
        ex(conn, "ROLLBACK TO SAVEPOINT recall_notify")
        log.exception("Recall notification failed")


def open_recall(data: Dict[str, Any], user: str) -> Dict[str, Any]:
    reason = (data.get("reason") or "").strip()
    if len(reason) < 5:
        raise RecallError("Say why the batch is being recalled")
    source = (data.get("source") or "INTERNAL").upper()
    severity = (data.get("severity") or "CLASS_II").upper()
    if source not in SOURCES:
        raise RecallError(f"Source must be one of {', '.join(SOURCES)}")
    if severity not in SEVERITIES:
        raise RecallError("Severity must be CLASS_I, CLASS_II or CLASS_III")
    with tx() as conn:
        disp = None
        if data.get("dispensing_id"):
            disp = q1(conn, "SELECT * FROM royan_dispensing WHERE id = %s", (int(data["dispensing_id"]),))
            if not disp:
                raise NotFound("That dispensing was not found")
            batch = _batch_of(conn, disp["formulary_id"], disp["batch_number"], disp["batch_id"], disp["dispensed_at"])
            if not batch:
                raise RecallError("No batch is recorded for that drug line, so there is nothing to freeze or trace. "
                                  "Open the recall from the batch instead.")
        elif data.get("batch_id"):
            batch = _batch_of(conn, None, None, int(data["batch_id"]))
            if not batch:
                raise NotFound("That batch was not found")
        else:
            raise RecallError("Pick a batch, or a drug line on an invoice")
        # A Hope shelf record (one per code, all deliveries) stands for its latest delivery; the shelf is frozen with it.
        shelf = _shelf_of(conn, batch)
        if shelf and shelf["id"] == batch["id"]:
            latest = _delivery_for(conn, batch["formulary_id"], batch["batch_number"], dt.date.today())
            if latest and latest["id"] != batch["id"]:
                batch = latest
        clash = _open_recall_for(conn, [batch["id"]]).get(batch["id"])
        if clash:
            raise Conflict(f"Batch {batch['batch_number']} is already under recall {clash['recall_number']}")

        sc = _scope(conn, batch)
        since, until = _day(data.get("trace_from")) or sc["since"], _day(data.get("trace_to")) or sc["until"]
        if disp and disp.get("dispensed_at") and disp["batch_id"] is None:  # the invoice it started from is always in the trace
            day = disp["dispensed_at"].date()
            if since and day < since:
                since = day
            if until and day >= until:
                until = day + dt.timedelta(days=1)
        started = data.get("started_from") or ("batch" if not disp else None)
        rec = q1(conn, """
            INSERT INTO royan_recalls (recall_number, formulary_id, batch_id, shelf_batch_id, batch_number, trace_from, trace_to,
                                       reason, source, severity, incident_id, started_from, notes, opened_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
                 (_next_number(conn), batch["formulary_id"], batch["id"], shelf["id"] if shelf and shelf["id"] != batch["id"] else None,
                  batch["batch_number"], since, until, reason, source,
                  severity, data.get("incident_id") or None, started, (data.get("notes") or "").strip() or None, user))
        ex(conn, "UPDATE royan_inventory_batches SET status = 'RECALLED', updated_at = now() WHERE id = ANY(%s)",
           ([i for i in (rec["batch_id"], rec["shelf_batch_id"]) if i],))
        traced = _trace(conn, rec, batch, user)
        if rec["incident_id"]:
            ex(conn, "UPDATE royan_incident_reports SET recall_id = %s WHERE id = %s", (rec["id"], rec["incident_id"]))
        drug = q1(conn, f"SELECT {_DRUG} AS drug FROM royan_drug_formulary f WHERE f.id = %s", (batch["formulary_id"],))
        roles = ["admin", "pharmacist", "management", "quality_assurance"] + (["doctor", "nurse"] if severity == "CLASS_I" else [])
        _notify(conn, roles, f"Recall {rec['recall_number']}: {drug['drug'] if drug else 'drug'} batch {batch['batch_number']}",
                f"{reason} The batch is frozen; {traced} patient invoice(s) traced.", rec["id"], user,
                "critical" if severity == "CLASS_I" else "action")
    _audit("pharmacy_recall_opened", {"recall": rec["recall_number"], "batch_id": batch["id"], "traced": traced}, user, rec["id"])
    _bust()
    return get_recall(rec["id"])


def retrace(recall_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    """Trace again, optionally over a wider window: adds dispensings not on the recall yet (never removes lines -
    take a line off instead)."""
    with tx() as conn:
        rec = _open(conn, recall_id)
        if "trace_from" in data or "trace_to" in data:
            rec = q1(conn, """UPDATE royan_recalls SET trace_from = %s, trace_to = %s WHERE id = %s RETURNING *""",
                     (_day(data.get("trace_from")) or rec["trace_from"], _day(data.get("trace_to")), recall_id))
        batch = _batch_of(conn, None, None, rec["batch_id"])
        added = _trace(conn, rec, batch, user) if batch else 0
    _bust()
    return {**get_recall(recall_id), "added": added}


# ---------------------------------------------------------------------------
# Working the lines
# ---------------------------------------------------------------------------

def _open(conn, recall_id: int) -> Dict[str, Any]:
    rec = q1(conn, "SELECT * FROM royan_recalls WHERE id = %s FOR UPDATE", (recall_id,))
    if not rec:
        raise NotFound("Recall not found")
    if rec["status"] != "OPEN":
        raise RecallError(f"Recall {rec['recall_number']} is {rec['status'].lower()}; it can no longer be changed")
    return rec


def _line(conn, line_id: int) -> Dict[str, Any]:
    line = q1(conn, "SELECT * FROM royan_recall_lines WHERE id = %s FOR UPDATE", (line_id,))
    if not line:
        raise NotFound("Recall line not found")
    return line


def add_line(recall_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    """Add an invoice by hand: a drug line picked from an invoice search, or a patient with no invoice."""
    kind = (data.get("invoice_kind") or "NONE").upper()
    if kind not in ("BILL", "HOPE", "NONE"):
        raise RecallError("Invoice kind must be BILL, HOPE or NONE")
    disp_ids = [int(x) for x in (data.get("dispensing_ids") or []) if x]
    with tx() as conn:
        rec = _open(conn, recall_id)
        inv_no = inv_date = None
        patient_id = data.get("patient_id")
        if kind == "BILL":
            b = q1(conn, "SELECT id, bill_number, patient_id, COALESCE(billed_at, released_at)::date AS d FROM royan_billing WHERE id = %s",
                   (int(data["invoice_id"]),))
            if not b:
                raise NotFound("That bill was not found")
            inv_no, inv_date, patient_id = b["bill_number"], b["d"], b["patient_id"]
        elif kind == "HOPE":
            c = q1(conn, "SELECT id, reference, patient_id, charge_date FROM fin_hope_charges WHERE id = %s AND source='PHARMACY'",
                   (int(data["invoice_id"]),))
            if not c:
                raise NotFound("That Hope pharmacy sale was not found")
            inv_no, inv_date, patient_id = c["reference"], c["charge_date"], c["patient_id"]
        if not patient_id:
            raise RecallError("Say which patient received it")
        if disp_ids:
            taken = q1(conn, """SELECT count(*) AS n FROM royan_recall_lines WHERE recall_id = %s AND NOT excluded
                                AND dispensing_ids && %s::bigint[]""", (recall_id, disp_ids))
            if taken["n"]:
                raise Conflict("That drug line is already on this recall")
            agg = q1(conn, """SELECT sum(quantity_dispensed) AS qty,
                                     round(sum(COALESCE(total_cost, quantity_dispensed*unit_cost)) / NULLIF(sum(quantity_dispensed),0), 2) AS price
                              FROM royan_dispensing WHERE id = ANY(%s) AND patient_id = %s""", (disp_ids, patient_id))
            qty_out = data.get("quantity") or agg["qty"]
            price = data.get("unit_price") or agg["price"]
        else:
            qty_out, price = data.get("quantity"), data.get("unit_price")
        if not qty_out or float(qty_out) <= 0:
            raise RecallError("Give the quantity the patient received")
        if kind != "NONE" and not disp_ids:
            dup = q1(conn, """SELECT id FROM royan_recall_lines WHERE recall_id = %s AND invoice_kind = %s AND invoice_id = %s
                              AND NOT excluded AND COALESCE(bill_item_id, 0) = COALESCE(%s::bigint, 0)""",
                      (recall_id, kind, str(data["invoice_id"]), data.get("bill_item_id")))
            if dup:
                raise Conflict("That invoice is already on this recall")
        line = q1(conn, """
            INSERT INTO royan_recall_lines (recall_id, patient_id, invoice_kind, invoice_id, invoice_number, invoice_date,
                                            bill_item_id, dispensing_ids, quantity_out, unit_price, added_by_hand, notes, updated_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, true, %s, %s) RETURNING id""",
                  (recall_id, patient_id, kind, str(data["invoice_id"]) if kind != "NONE" else None, inv_no, inv_date,
                   data.get("bill_item_id"), disp_ids, qty_out, price, (data.get("notes") or "").strip() or None, user))
    _audit("pharmacy_recall_line_added", {"recall": rec["recall_number"], "invoice": inv_no, "kind": kind}, user, recall_id)
    _bust()
    return {"id": line["id"], **get_recall(recall_id)}


def update_line(line_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    with tx() as conn:
        line = _line(conn, line_id)
        rec = _open(conn, line["recall_id"])
        sets, args = [], []
        if "contact_status" in data and data["contact_status"]:
            cs = data["contact_status"].upper()
            if cs not in CONTACT:
                raise RecallError("Unknown contact status")
            sets.append("contact_status = %s"); args.append(cs)
        if data.get("quantity_out") is not None:
            qo = float(data["quantity_out"])
            if qo <= 0 or qo < float(line["quantity_returned"]):
                raise RecallError("Quantity out can't be below what has already come back")
            sets.append("quantity_out = %s"); args.append(qo)
        if data.get("unit_price") is not None:
            if float(line["credit_amount"]) > 0:
                raise RecallError("A credit has already been given at the old price; the price can't change now")
            sets.append("unit_price = %s"); args.append(float(data["unit_price"]))
        if "excluded" in data and data["excluded"] is not None:
            if data["excluded"]:
                if float(line["credit_amount"]) > 0 or float(line["quantity_returned"]) > 0:
                    raise RecallError("Stock has already come back on this line; it can't be taken off the recall")
                why = (data.get("exclude_reason") or "").strip()
                if len(why) < 3:
                    raise RecallError("Say why this invoice is being taken off the recall")
                sets += ["excluded = true", "exclude_reason = %s"]; args.append(why)
            else:
                sets += ["excluded = false", "exclude_reason = NULL"]
        if "notes" in data:
            sets.append("notes = %s"); args.append((data.get("notes") or "").strip() or None)
        if not sets:
            raise RecallError("Nothing to change")
        ex(conn, f"UPDATE royan_recall_lines SET {', '.join(sets)}, updated_by = %s, updated_at = now() WHERE id = %s",
           (*args, user, line_id))
    _audit("pharmacy_recall_line_updated", {"recall": rec["recall_number"], "line": line_id,
                                            "changes": {k: v for k, v in data.items() if k != "notes"}}, user, rec["id"])
    _bust()
    return get_recall(rec["id"])


def _bill_headroom(conn, billing_id: int) -> Dict[str, Decimal]:
    bill = q1(conn, "SELECT subtotal, voided_at FROM royan_billing WHERE id = %s FOR UPDATE", (billing_id,))
    if not bill or bill["voided_at"]:
        raise RecallError("The bill is void; record the return without a credit")
    rows = q(conn, "SELECT id, adjustment_type, amount, reverses_id FROM royan_bill_adjustments WHERE billing_id = %s", (billing_id,))
    rev = {r["reverses_id"] for r in rows if r["reverses_id"]}
    live = [r for r in rows if r["id"] not in rev and r["adjustment_type"] != "reversal"]
    tot = lambda k: sum((_money(r["amount"]) for r in live if r["adjustment_type"] == k), Decimal("0"))
    paid = _money(q1(conn, "SELECT COALESCE(sum(amount),0) AS s FROM royan_payments WHERE billing_id = %s AND voided_at IS NULL",
                     (billing_id,))["s"])
    effective = _money(bill["subtotal"]) - tot("reduction") - tot("reallocation")
    return {"effective": effective, "owed": max(effective - paid, Decimal("0")), "refundable": paid - tot("refund")}


def record_return(line_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    """Stock came back from the patient: credit their invoice and put the units into the frozen batch."""
    credit_mode = (data.get("credit") or "AUTO").upper()
    if credit_mode not in ("AUTO", "REDUCTION", "REFUND", "NONE"):
        raise RecallError("Credit must be AUTO, REDUCTION, REFUND or NONE")
    adj_id = None
    with tx() as conn:
        line = _line(conn, line_id)
        rec = _open(conn, line["recall_id"])
        if line["excluded"]:
            raise RecallError("This invoice was taken off the recall; put it back first")
        qty_n = float(data.get("quantity") or 0)
        left = float(line["quantity_out"]) - float(line["quantity_returned"])
        if qty_n <= 0 or qty_n > left + 1e-9:
            raise RecallError(f"Up to {left:g} can still come back on this invoice")
        amount = _money(Decimal(str(qty_n)) * _money(line["unit_price"]))
        note = (data.get("note") or "").strip()
        credit_kind = "NONE"
        if credit_mode != "NONE" and amount > 0:
            if line["invoice_kind"] == "BILL":
                room = _bill_headroom(conn, int(line["invoice_id"]))
                kind = credit_mode
                if kind == "AUTO":
                    kind = "REDUCTION" if amount <= room["owed"] else "REFUND"
                if kind == "REDUCTION" and amount > room["effective"]:
                    raise RecallError(f"Only {room['effective']} of this bill is left to reduce")
                if kind == "REFUND" and amount > room["refundable"]:
                    raise RecallError(f"Only {room['refundable']} was paid on this bill and can be refunded; "
                                      "use a reduction instead")
                before = room["effective"] if kind == "REDUCTION" else room["refundable"]
                adj = q1(conn, """
                    INSERT INTO royan_bill_adjustments (billing_id, patient_id, adjustment_type, amount, amount_before, amount_after,
                                                        bill_item_id, line_label, reason, adjusted_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
                         (int(line["invoice_id"]), line["patient_id"], kind.lower(), amount, before, before - amount,
                          line["bill_item_id"], f"Recall {rec['recall_number']}",
                          f"Recall {rec['recall_number']}: {qty_n:g} returned (batch {rec['batch_number']}). {note}".strip(), user))
                adj_id = adj["id"]
                credit_kind = kind
            elif line["invoice_kind"] == "HOPE":
                c = q1(conn, "SELECT paid FROM fin_hope_charges WHERE id = %s", (int(line["invoice_id"]),))
                credit_kind = "TO_REFUND" if c and float(c["paid"] or 0) > 0 else "TO_CREDIT"
        else:
            amount = Decimal("0")
        if data.get("restock", True) and rec["batch_id"]:
            ex(conn, """UPDATE royan_inventory_batches SET quantity_on_hand = quantity_on_hand + %s, updated_at = now()
                        WHERE id = %s""", (qty_n, rec["batch_id"]))
        ex(conn, """UPDATE royan_recall_lines SET quantity_returned = quantity_returned + %s, credit_amount = credit_amount + %s,
                        credit_kind = CASE WHEN %s = 'NONE' THEN credit_kind ELSE %s END,
                        adjustment_ids = CASE WHEN %s::bigint IS NULL THEN adjustment_ids ELSE adjustment_ids || %s::bigint END,
                        contact_status = 'RETURNED',
                        notes = CASE WHEN %s = '' THEN notes ELSE concat_ws(E'\\n', notes, %s) END,
                        updated_by = %s, updated_at = now()
                    WHERE id = %s""",
           (qty_n, amount, credit_kind, credit_kind, adj_id, adj_id, note, note, user, line_id))
        if credit_kind in ("TO_REFUND", "TO_CREDIT"):
            _notify(conn, ["finance"], f"Recall {rec['recall_number']}: {'refund' if credit_kind == 'TO_REFUND' else 'credit'} due",
                    f"{line['invoice_number']}: {qty_n:g} returned, {amount} to {'refund to' if credit_kind == 'TO_REFUND' else 'credit'} "
                    "the patient (Hope invoice - settle it outside Hope).", rec["id"], user, "info")
    if adj_id:
        from src.fin.integrations import after_commit as post_to_books
        post_to_books("BILL_ADJUSTMENT", adj_id, user)
    _audit("pharmacy_recall_return", {"recall": rec["recall_number"], "line": line_id, "qty": qty_n,
                                      "credit": float(amount), "credit_kind": credit_kind}, user, rec["id"])
    _bust(billing=bool(adj_id))
    return get_recall(rec["id"])


def supplier_return(recall_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    """Send recalled stock back to the supplier: it leaves the frozen batch."""
    with tx() as conn:
        rec = _open(conn, recall_id)
        b = q1(conn, "SELECT * FROM royan_inventory_batches WHERE id = %s FOR UPDATE", (rec["batch_id"],))
        if not b:
            raise RecallError("This recall has no batch to return")
        shelf = q1(conn, "SELECT * FROM royan_inventory_batches WHERE id = %s FOR UPDATE",
                   (rec["shelf_batch_id"],)) if rec.get("shelf_batch_id") else None
        held = float(b["quantity_on_hand"] or 0) + float((shelf or {}).get("quantity_on_hand") or 0)
        qty_n = float(data.get("quantity") or 0)
        if qty_n <= 0 or qty_n > held + 1e-9:
            raise RecallError(f"Up to {held:g} is held under this recall to send back")
        inv = q1(conn, """SELECT invoice_number, supplier_id, supplier_name, bill_id FROM royan_supplier_invoices
                          WHERE source_type = 'PHARMACY_BATCH' AND source_id = %s ORDER BY id DESC LIMIT 1""", (str(b["id"]),))
        sc = _scope(conn, b)
        inv = inv or {"invoice_number": sc["grn"], "supplier_id": sc["supplier_id"], "supplier_name": sc["supplier"], "bill_id": None}
        # Returned units held on the delivery go first, then the shelf record.
        from_batch = min(qty_n, float(b["quantity_on_hand"] or 0))
        for bid, take in ((b["id"], from_batch), ((shelf or {}).get("id"), qty_n - from_batch)):
            if bid and take > 0:
                ex(conn, "UPDATE royan_inventory_batches SET quantity_on_hand = quantity_on_hand - %s, updated_at = now() WHERE id = %s",
                   (take, bid))
        ex(conn, """INSERT INTO royan_recall_supplier_returns (recall_id, supplier_id, supplier_name, reference, bill_id,
                                                               quantity, unit_cost, note, created_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
           (recall_id, inv.get("supplier_id"), inv.get("supplier_name") or b["supplier"],
            (data.get("reference") or "").strip() or inv.get("invoice_number"), inv.get("bill_id"),
            qty_n, b["unit_cost"], (data.get("note") or "").strip() or None, user))
        value = _money(Decimal(str(qty_n)) * _money(b["unit_cost"]))
        _notify(conn, ["finance"], f"Recall {rec['recall_number']}: stock back to the supplier",
                f"{qty_n:g} units of batch {b['batch_number']} ({value} at cost) went back to "
                f"{inv.get('supplier_name') or b['supplier'] or 'the supplier'}. Raise a debit note against their invoice.",
                rec["id"], user, "info")
    _audit("pharmacy_recall_supplier_return", {"recall": rec["recall_number"], "qty": qty_n}, user, recall_id)
    _bust()
    return get_recall(recall_id)


def close_recall(recall_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    with tx() as conn:
        rec = _open(conn, recall_id)
        waiting = q1(conn, """SELECT count(*) AS n FROM royan_recall_lines WHERE recall_id = %s AND NOT excluded
                              AND contact_status = 'TO_CONTACT'""", (recall_id,))["n"]
        note = (data.get("note") or "").strip()
        if waiting and len(note) < 5:
            raise RecallError(f"{waiting} patient invoice(s) haven't been contacted yet. Contact them, or close with a note saying why.")
        ex(conn, """UPDATE royan_recalls SET status = 'CLOSED', closed_by = %s, closed_at = now(),
                        notes = CASE WHEN %s = '' THEN notes ELSE concat_ws(E'\\n', notes, 'Closed: ' || %s) END WHERE id = %s""",
           (user, note, note, recall_id))
        # The recalled delivery stays frozen for good; the code's shelf record carries other deliveries too, so it is released.
        _release(conn, rec["shelf_batch_id"])
    _audit("pharmacy_recall_closed", {"recall": rec["recall_number"], "uncontacted": waiting}, user, recall_id)
    _bust()
    return get_recall(recall_id)


def _release(conn, batch_id: Optional[int]) -> None:
    """Unfreeze a batch unless another open recall still holds it."""
    if batch_id:
        ex(conn, """UPDATE royan_inventory_batches SET status = 'AVAILABLE', updated_at = now() WHERE id = %s
                    AND NOT EXISTS (SELECT 1 FROM royan_recalls r WHERE r.status = 'OPEN'
                                    AND (r.batch_id = %s OR r.shelf_batch_id = %s))""", (batch_id, batch_id, batch_id))


def void_recall(recall_id: int, data: Dict[str, Any], user: str) -> Dict[str, Any]:
    """Call the recall back (opened in error): the batch is released. Not once stock or money has moved."""
    reason = (data.get("reason") or "").strip()
    if len(reason) < 5:
        raise RecallError("Say why the recall is being voided")
    with tx() as conn:
        rec = _open(conn, recall_id)
        moved = q1(conn, """SELECT COALESCE(sum(quantity_returned),0) AS qty, COALESCE(sum(credit_amount),0) AS credit
                            FROM royan_recall_lines WHERE recall_id = %s""", (recall_id,))
        sent = q1(conn, "SELECT count(*) AS n FROM royan_recall_supplier_returns WHERE recall_id = %s", (recall_id,))["n"]
        if float(moved["qty"]) > 0 or float(moved["credit"]) > 0 or sent:
            raise RecallError("Stock or credits have already moved on this recall; close it instead of voiding it")
        ex(conn, """UPDATE royan_recalls SET status = 'VOID', void_reason = %s, voided_by = %s, voided_at = now() WHERE id = %s""",
           (reason, user, recall_id))
        _release(conn, rec["batch_id"])
        _release(conn, rec["shelf_batch_id"])
        _notify(conn, ["admin", "pharmacist", "quality_assurance"], f"Recall {rec['recall_number']} voided",
                f"{reason} Batch {rec['batch_number']} can be dispensed again.", recall_id, user, "info")
    _audit("pharmacy_recall_voided", {"recall": rec["recall_number"], "reason": reason}, user, recall_id)
    _bust()
    return get_recall(recall_id)


# ---------------------------------------------------------------------------
# Reading
# ---------------------------------------------------------------------------

def list_recalls(status: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    with tx() as conn:
        rows = q(conn, f"""
            SELECT r.id, r.recall_number, r.status, r.severity, r.source, r.reason, r.batch_id, r.batch_number, r.opened_at,
                   r.opened_by, r.closed_at, r.incident_id, {_DRUG} AS drug,
                   count(l.id) FILTER (WHERE NOT l.excluded) AS lines,
                   count(DISTINCT l.patient_id) FILTER (WHERE NOT l.excluded) AS patients,
                   count(l.id) FILTER (WHERE NOT l.excluded AND l.contact_status = 'TO_CONTACT') AS to_contact,
                   COALESCE(sum(l.quantity_out) FILTER (WHERE NOT l.excluded), 0) AS qty_out,
                   COALESCE(sum(l.quantity_returned), 0) AS qty_returned,
                   COALESCE(sum(l.credit_amount), 0) AS credited
            FROM royan_recalls r LEFT JOIN royan_drug_formulary f ON f.id = r.formulary_id
            LEFT JOIN royan_recall_lines l ON l.recall_id = r.id
            WHERE (%(s)s::text IS NULL OR r.status = %(s)s)
            GROUP BY r.id, f.id ORDER BY (r.status = 'OPEN') DESC, r.opened_at DESC LIMIT %(n)s""",
                 {"s": (status or None) and status.upper(), "n": limit})
    for r in rows:
        for k in ("qty_out", "qty_returned", "credited"):
            r[k] = _f(r[k])
    return rows


def get_recall(recall_id: int) -> Dict[str, Any]:
    with tx() as conn:
        rec = q1(conn, f"""
            SELECT r.*, {_DRUG} AS drug, f.form, b.received_at, b.expiry_date, b.quantity_received, b.quantity_on_hand,
                   b.unit_cost, b.supplier, b.status AS batch_status, s.batch_number AS shelf_batch_number,
                   s.quantity_on_hand AS shelf_on_hand, s.status AS shelf_status
            FROM royan_recalls r LEFT JOIN royan_drug_formulary f ON f.id = r.formulary_id
            LEFT JOIN royan_inventory_batches b ON b.id = r.batch_id
            LEFT JOIN royan_inventory_batches s ON s.id = r.shelf_batch_id WHERE r.id = %s""", (recall_id,))
        if not rec:
            raise NotFound("Recall not found")
        lines = q(conn, f"""
            SELECT l.*, {_PNAME} AS patient, p.mrn, p.phone,
                   (SELECT min(d.dispensed_at) FROM royan_dispensing d WHERE d.id = ANY(l.dispensing_ids)) AS dispensed_at
            FROM royan_recall_lines l LEFT JOIN royan_patients p ON p.id = l.patient_id
            WHERE l.recall_id = %s ORDER BY l.excluded, (l.contact_status = 'TO_CONTACT') DESC, l.invoice_date DESC NULLS LAST, l.id
            LIMIT %s""", (recall_id, MAX_LINES + 1))
        returns = q(conn, "SELECT * FROM royan_recall_supplier_returns WHERE recall_id = %s ORDER BY id", (recall_id,))
        bt = q1(conn, "SELECT * FROM royan_inventory_batches WHERE id = %s", (rec["batch_id"],)) if rec["batch_id"] else None
        scope = None
        if bt:
            sc = _scope(conn, bt)
            scope = {"code": sc["code"], "grn": sc["grn"], "supplier": sc["supplier"], "exact": bt.get("external_source") != "hope"}  # go-live batches are traced exactly
        incident = q1(conn, """SELECT id::text, category, severity, status, description, incident_date, med_error_type
                               FROM royan_incident_reports WHERE id = %s OR recall_id = %s ORDER BY created_at LIMIT 1""",
                      (rec["incident_id"], recall_id))
    more = len(lines) > MAX_LINES
    lines = lines[:MAX_LINES]
    live = [l for l in lines if not l["excluded"]]
    by_status: Dict[str, int] = {}
    for l in live:
        by_status[l["contact_status"]] = by_status.get(l["contact_status"], 0) + 1
    tot = lambda key, rows=live: round(sum(float(l[key] or 0) for l in rows), 2)
    out_value = round(sum(float(l["quantity_out"] or 0) * float(l["unit_price"] or 0) for l in live), 2)
    totals = {
        "lines": len(live), "excluded": len(lines) - len(live), "patients": len({l["patient_id"] for l in live}),
        "qty_out": tot("quantity_out"), "qty_returned": tot("quantity_returned"), "value_out": out_value,
        "credited": tot("credit_amount", [l for l in live if l["credit_kind"] in ("REDUCTION", "REFUND")]),
        "to_refund": tot("credit_amount", [l for l in live if l["credit_kind"] in ("TO_REFUND", "TO_CREDIT")]),
        "by_status": by_status,
        "by_kind": {k: sum(1 for l in live if l["invoice_kind"] == k) for k in ("BILL", "HOPE", "NONE")},
        "supplier_returned": round(sum(float(r["quantity"]) for r in returns), 2),
        "on_hand": _f(float(rec["quantity_on_hand"] or 0) + float(rec["shelf_on_hand"] or 0)),
    }
    for l in lines:
        for k in ("quantity_out", "quantity_returned", "unit_price", "credit_amount"):
            l[k] = _f(l[k])
    for r in returns:
        r["quantity"], r["unit_cost"] = _f(r["quantity"]), _f(r["unit_cost"])
    for k in ("quantity_received", "quantity_on_hand", "unit_cost", "shelf_on_hand"):
        rec[k] = _f(rec[k])
    if rec.get("incident_id") is not None:
        rec["incident_id"] = str(rec["incident_id"])
    return {"recall": rec, "scope": scope, "lines": lines, "lines_more": more, "supplier_returns": returns, "totals": totals,
            "incident": incident}


# ---------------------------------------------------------------------------

def _audit(event: str, details: Dict[str, Any], user: Optional[str], recall_id: Any) -> None:
    try:
        from src.db import audit_event
        audit_event(event, details, actor_id=user, subject_type="pharmacy_recall", subject_id=str(recall_id))
    except Exception:
        log.exception("Recall audit failed")


def _bust(billing: bool = False) -> None:
    try:
        from src.cache import invalidate_cache_tags
        invalidate_cache_tags("pharmacy", "quality", *(("billing", "hospital", "executive") if billing else ()))
    except Exception:
        pass
