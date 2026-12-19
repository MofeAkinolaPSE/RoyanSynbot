"""Vaccines: each dose given is tied to the price-list item it is, the bill line that pays for it and the stock it came from
(client, 17 Dec 2026).

A dose is paid for before it is given (private outpatients) or billed as it is given (HMO, staff, admitted). Whatever way
the vaccine reached a bill - picked at the front desk, added at the cashier, raised by the nurse - one line pays for one
dose, so nothing is charged twice and nothing given is left off. A dose with no visit opens one, so the cashier always sees
it. Payments made in Hope shortly before count too. Missing stock never stops a dose: the use is written down and the
department is asked how many it has.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Dict, List, Optional

from src.fin.db import ex, q, q1, tx

log = logging.getLogger(__name__)

STORE = "IMMUNISATION"
PAID_AHEAD_DAYS = 30      # a vaccine paid for this long before it is given is still this dose's
HOPE_DAYS = 14            # ... and this long when the payment is in Hope
_TIGHT = "regexp_replace(upper(trim({})), '[[:space:]]+', ' ', 'g')"


def due_for(conn, patient_id: int, dob: Any = None) -> List[Dict[str, Any]]:
    """What this child is to be given now, by the schedule (client, 17 Dec 2026): every vaccine due on the same day as the
    first one not given yet, with its price. A child with no record here is taken by age: the doses of their last due day."""
    from src.routers.mch_obgyn import _as_date, _compute_immunisation_status
    born = _as_date(dob or (q1(conn, "SELECT date_of_birth FROM royan_patients WHERE id = %s", (patient_id,)) or {}).get("date_of_birth"))
    if not born or (dt.date.today() - born).days > 16 * 365:        # the schedule is a child's
        return []
    given = q(conn, "SELECT vaccine_name, dose_number, date_given::text AS date_given FROM royan_immunisation WHERE patient_id = %s ORDER BY date_given DESC, id DESC", (patient_id,))
    rows, summary = _compute_immunisation_status(born, given, q(conn, "SELECT * FROM royan_vaccine_schedule ORDER BY age_days"))
    left = [r for r in rows if not r["administered"] and r.get("due_date")]
    past = [r["due_date"] for r in left if r["status"] == "overdue"]
    soon = [r["due_date"] for r in left if r["status"] != "overdue" and dt.date.fromisoformat(r["due_date"]) <= dt.date.today() + dt.timedelta(days=14)]
    day = (min(past) if summary["has_any_record"] else max(past)) if past else min(soon) if soon else None
    if not summary["has_any_record"]:          # taken by age; on the day itself, or a few days early, it is that day's and not the visit before
        near = [r["due_date"] for r in left if dt.date.fromisoformat(r["due_date"]) <= dt.date.today() + dt.timedelta(days=3)]
        day = max(near) if near else day
    if not day:
        return []
    out = []
    for r in (x for x in left if x["due_date"] == day):
        s = service_for(conn, r["vaccine_name"]) or {}
        out.append({"vaccine_name": r["vaccine_name"], "due_date": day, "overdue": r["status"] == "overdue", "service_id": s.get("id"),
                    "name": s.get("name") or r["vaccine_name"], "price": float(s.get("base_price") or 0)})
    for one, names in sets_for(conn, [r["vaccine_name"] for r in out], (dt.date.today() - born).days):
        mine = [r for r in out if r["vaccine_name"] in names]
        at = out.index(mine[0])
        out = [r for r in out if r not in mine]
        out.insert(at, {**mine[0], "vaccine_name": ", ".join(names), "service_id": one["id"], "name": one["name"],
                        "price": float(one["base_price"]), "overdue": any(r["overdue"] for r in mine)})
    return out


def sets_for(conn, names: List[str], age_days: Optional[int]) -> List[tuple]:
    """The sets these vaccines are charged as when given together (BCG-HBV-OPV for a newborn...): [(price-list item, its
    vaccines)]. A set counts only when every vaccine in it is there; the rest keep their own price."""
    if age_days is None:
        return []
    left, out = list(names), []
    for r in q(conn, """SELECT s.id, s.service_code, s.name, s.base_price, s.category, v.covers FROM royan_vaccine_sets v
                         JOIN royan_service_catalog s ON s.id = v.service_id AND COALESCE(s.is_active, true) AND s.base_price > 0
                         WHERE v.is_active AND %s BETWEEN v.from_days AND v.to_days ORDER BY cardinality(v.covers) DESC, v.id""", (age_days,)):
        mine = [next((n for n in left if n.strip().lower() == c.lower()), None) for c in r["covers"]]
        if all(mine):
            out.append((r, mine))
            for n in mine:
                left.remove(n)
    return out


def _age(conn, patient_id: int) -> Optional[int]:
    return (q1(conn, "SELECT current_date - date_of_birth::date AS d FROM royan_patients WHERE id = %s", (patient_id,)) or {}).get("d")


def due_items(conn, encounter: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The vaccines due for this child as bill lines, leaving out any already paid for, on a bill, or without a price."""
    enc, pid, today, out = encounter["id"], encounter["patient_id"], dt.date.today(), []
    taken: Dict[int, int] = {}
    hope: set = set()
    if enc and q1(conn, "SELECT 1 AS x FROM royan_bill_items WHERE source = 'vaccine_due' AND source_id LIKE %s LIMIT 1", (f"{enc}:%",)):
        return []
    for n, d in enumerate(due_for(conn, pid)):
        s = service(conn, d["service_id"])
        if not s or not float(s["base_price"] or 0):
            continue
        line = line_for(conn, pid, s["id"], today, enc, taken)
        if line:
            taken[line["id"]] = taken.get(line["id"], 0) + 1
            continue
        paid = hope_payment(conn, pid, s["name"], today, hope)
        if paid:
            hope.add(paid["id"])
            continue
        out.append({"service_id": s["id"], "service_code": s["service_code"], "description": _label(s, d), "category": "immunisation", "quantity": 1,
                    "unit_price": float(s["base_price"]), "source": "vaccine_due", "source_id": f"{enc}:{s['id']}:{dt.datetime.now().timestamp():.3f}:{n}"})
    return out


def service_for(conn, vaccine_name: str) -> Optional[Dict[str, Any]]:
    """The price-list item a vaccine is: the one the team linked, else the item of the same name."""
    name = (vaccine_name or "").strip()
    cols = "s.id, s.service_code, s.name, s.base_price, s.category"
    return q1(conn, f"""SELECT {cols} FROM royan_vaccine_service_map m JOIN royan_service_catalog s ON s.id = m.service_id
                        WHERE lower(m.vaccine_name) = lower(%s)""", (name,)) or \
        q1(conn, f"""SELECT {cols} FROM royan_service_catalog s WHERE s.category = 'immunisation' AND COALESCE(s.is_active, true)
                       AND {_TIGHT.format('s.name')} = ANY(%s) ORDER BY (s.base_price > 0) DESC, s.id LIMIT 1""",
           ([" ".join(x.upper().split()) for x in (name, name + " vaccine")],))


def service(conn, service_id: Any) -> Optional[Dict[str, Any]]:
    return q1(conn, "SELECT id, service_code, name, base_price, category FROM royan_service_catalog WHERE id = %s", (service_id,)) if service_id else None


_LINE = """SELECT i.id, i.billing_id, i.encounter_id, i.quantity, i.payer_type, b.bill_number, b.status, b.released_at, b.billed_at,
                  b.patient_balance - COALESCE((SELECT SUM(p.amount) FROM royan_payments p WHERE p.billing_id = b.id
                                                AND COALESCE(p.status, 'posted') <> 'void'), 0) AS owed,
                  -- a set pays for one dose of each of its vaccines
                  i.quantity * COALESCE((SELECT cardinality(v.covers) FROM royan_vaccine_sets v WHERE v.service_id = i.service_id), 1)
                      - (SELECT COUNT(*) FROM royan_immunisation d WHERE d.bill_item_id = i.id OR (i.source = 'immunisation' AND i.source_id = d.id::text)) AS free
           FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
           WHERE b.status <> 'void'"""


def line_for(conn, patient_id: int, service_id: Any, on: dt.date, encounter_id: Any = None, taken: Optional[Dict[int, int]] = None,
             vaccine_name: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """A live bill line for this vaccine that no dose has used yet, its own or that of a set it is in (`vaccine_name`).
    `taken`: lines already promised in this same save."""
    if not service_id:
        return None
    rows = q(conn, _LINE + """ AND i.patient_id = %s
                               AND (i.service_id = %s OR i.service_id IN (SELECT v.service_id FROM royan_vaccine_sets v WHERE lower(%s) = ANY(SELECT lower(c) FROM unnest(v.covers) c)))
                               AND (COALESCE(i.source, '') <> 'immunisation' OR i.service_id IN (SELECT v.service_id FROM royan_vaccine_sets v))
                               AND b.billed_at::date BETWEEN %s AND %s
                               ORDER BY (b.encounter_id = %s) DESC NULLS LAST, (i.service_id = %s) DESC, (b.status = 'paid') DESC, b.id""",
             (patient_id, service_id, (vaccine_name or "").strip(), on - dt.timedelta(days=PAID_AHEAD_DAYS), on + dt.timedelta(days=PAID_AHEAD_DAYS), encounter_id, service_id))
    return next((r for r in rows if float(r["free"]) - (taken or {}).get(r["id"], 0) >= 1), None)


def hope_payment(conn, patient_id: int, service_name: Optional[str], on: dt.date, taken: Optional[set] = None) -> Optional[Dict[str, Any]]:
    """This vaccine, paid for in Hope around that day and not used by a dose already on record."""
    if not service_name:
        return None
    rows = q(conn, f"""SELECT c.id, c.charge_date, c.service, c.gross, c.paid, c.outstanding FROM fin_hope_charges c
                       WHERE c.patient_id = %s AND c.category = 'IMMUNIZATION' AND c.charge_date BETWEEN %s AND %s
                         AND {_TIGHT.format('c.service')} = {_TIGHT.format('%s')} AND c.outstanding = 0 AND c.paid > 0
                         AND NOT EXISTS (SELECT 1 FROM royan_immunisation d WHERE d.hope_charge_id = c.id)
                         AND NOT EXISTS (SELECT 1 FROM royan_immunisation d WHERE d.patient_id = c.patient_id AND d.external_source = 'hope'
                                          AND d.date_given BETWEEN c.charge_date - 1 AND c.charge_date + 7)
                       ORDER BY c.charge_date DESC""",
             (patient_id, on - dt.timedelta(days=HOPE_DAYS), on + dt.timedelta(days=7), service_name))
    return next((r for r in rows if r["id"] not in (taken or set())), None)


def is_settled(line: Dict[str, Any]) -> bool:
    """May the dose be given on this line: paid, released by the cashier, or somebody else's to pay."""
    return line["status"] in ("paid", "waived") or bool(line["released_at"]) or (line["payer_type"] or "private") != "private" \
        or float(line["owed"] or 0) <= 0.009


def pay_first(patient_id: int, encounter_id: int, doses: List[Dict[str, Any]], user: Dict[str, Any]) -> None:
    """Private outpatients pay before the vaccine is given. Doses nobody has billed go on a bill now; what is still owed is
    said (402) and the same click gives the dose once the cashier has taken the money."""
    from fastapi import HTTPException
    from src.routers.billing_hospital import create_coverage_bill
    from src.services.stage_billing import pays_before_service
    if not doses or not pays_before_service(encounter_id):
        return
    today, items, owed, wait = dt.date.today(), [], {}, []
    with tx() as conn:
        taken: Dict[int, int] = {}
        hope: set = set()
        for d in doses:
            s = d["service"]
            if not float(s["base_price"] or 0):
                continue                      # no price yet: given, and the cashier is asked for the price
            line = line_for(conn, patient_id, s["id"], today, encounter_id, taken, d.get("vaccine_name"))
            if line:
                taken[line["id"]] = taken.get(line["id"], 0) + 1
                if not is_settled(line):
                    owed[line["bill_number"]] = float(line["owed"])
                continue
            paid = hope_payment(conn, patient_id, s["name"], today, hope)
            if paid:
                hope.add(paid["id"])
                continue
            wait.append(d)
        for one, names in sets_for(conn, [d["vaccine_name"] for d in wait if d.get("usual")], _age(conn, patient_id)):   # given together, charged as one
            wait = [d for d in wait if not (d.get("usual") and d["vaccine_name"] in names)] + [{"vaccine_name": ", ".join(n.strip() for n in names), "service": one}]
        for d in wait:
            s = d["service"]
            stamp = f"{dt.datetime.now().timestamp():.3f}:{len(items)}"
            items.append({"service_id": s["id"], "service_code": s["service_code"], "description": _label(s, d), "category": "immunisation",
                          "quantity": 1, "unit_price": float(s["base_price"]), "source": "vaccine_due", "source_id": f"{encounter_id}:{s['id']}:{stamp}"})
    if items:
        out = create_coverage_bill(encounter_id, patient_id, items, user, stage="services", notes="Vaccines - paid before they are given")
        if float(out["bill"].get("patient_balance") or 0) > 0.009 and (out["items"][0]["payer_type"] or "private") == "private":
            owed[out["bill"]["bill_number"]] = float(out["bill"]["patient_balance"])
    if owed:
        raise HTTPException(status_code=402, detail=f"₦{sum(owed.values()):,.2f} to pay first ({', '.join(owed)}) - the patient pays at the cashier, "
                            "then record the dose here.")


def _label(s: Dict[str, Any], d: Dict[str, Any]) -> str:
    name, n = (d.get("vaccine_name") or "").strip(), d.get("dose_number")
    extra = " ".join(x for x in (name if " ".join(name.upper().split()) != " ".join(s["name"].upper().split()) else "", f"dose {n}" if n else "") if x)
    return " ".join(s["name"].split()) + (f" ({extra})" if extra else "")


def link_doses(conn, patient_id: int, dose_ids: Optional[List[int]] = None) -> int:
    """Tie doses with no bill line to the line (or the Hope payment) that pays for them. Run after a dose is saved and after
    a vaccine is billed some other way, so the two always meet."""
    n, taken = 0, {}
    for d in q(conn, f"""SELECT d.* FROM royan_immunisation d WHERE d.patient_id = %s AND NOT d.no_charge AND d.service_id IS NOT NULL
                           AND d.encounter_id IS NOT NULL AND {NOT_BILLED}{' AND d.id = ANY(%s)' if dose_ids else ''} ORDER BY d.id""",
               (patient_id, dose_ids) if dose_ids else (patient_id,)):
        line = line_for(conn, patient_id, d["service_id"], d["date_given"], d["encounter_id"], taken, d["vaccine_name"])
        if line:
            ex(conn, "UPDATE royan_immunisation SET bill_item_id = %s WHERE id = %s", (line["id"], d["id"]))
            n += 1
            continue
        paid = hope_payment(conn, patient_id, (service(conn, d["service_id"]) or {}).get("name"), d["date_given"])
        if paid:
            ex(conn, "UPDATE royan_immunisation SET hope_charge_id = %s WHERE id = %s", (paid["id"], d["id"]))
            n += 1
    return n


# a dose on no live bill (a voided bill frees it)
NOT_BILLED = """d.hope_charge_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                    WHERE b.status <> 'void' AND (i.id = d.bill_item_id OR (i.source = 'immunisation' AND i.source_id = d.id::text)))"""


def unbilled(conn, encounter_id: int) -> List[Dict[str, Any]]:
    """Doses given on this visit that no bill charges yet, as bill lines (a vaccine with no price shows as one to price)."""
    out = []
    doses = q(conn, f"SELECT d.* FROM royan_immunisation d WHERE d.encounter_id = %s AND NOT d.no_charge AND {NOT_BILLED} ORDER BY d.id", (encounter_id,))
    usual = [d for d in doses if d["service_id"] in (None, (service_for(conn, d["vaccine_name"]) or {}).get("id"))]
    for one, names in sets_for(conn, [d["vaccine_name"] for d in usual], _age(conn, doses[0]["patient_id"])) if len(usual) > 1 else []:
        mine = [next(d for d in usual if d["vaccine_name"] == n) for n in names]      # one line, on the first dose; link_doses ties the rest
        doses = [d for d in doses if d not in mine]
        out.append({"service_id": one["id"], "service_code": one["service_code"], "description": _label(one, {"vaccine_name": ", ".join(n.strip() for n in names)}),
                    "category": "immunisation", "quantity": 1, "unit_price": float(one["base_price"]), "source": "immunisation",
                    "source_id": str(mine[0]["id"]), "priced": True})
    for d in doses:
        s = service(conn, d["service_id"]) or service_for(conn, d["vaccine_name"])
        price = float((s or {}).get("base_price") or 0)
        out.append({"service_id": (s or {}).get("id"), "service_code": (s or {}).get("service_code"),
                    "description": _label(s, d) if s else f"{d['vaccine_name']} (vaccine)", "category": "immunisation", "quantity": 1,
                    "unit_price": price, "source": "immunisation", "source_id": str(d["id"]), "priced": price > 0})
    return out


# ── The vaccine store ─────────────────────────────────────────────────────────────────────────────────────────────────
def take_stock(patient_id: int, vaccine_name: str, service_name: Optional[str]) -> Optional[Dict[str, Any]]:
    """Take the dose off the vaccine store. A vaccine the store does not hold is written down all the same, and comes back
    as {item_name, used} so the nurse can be asked how many there are. Never stops the dose."""
    item = " ".join((service_name or vaccine_name or "").split())
    if not item:
        return None
    try:
        from src.fin import dept_stock
        from src.fin.context import system_context
        from src.services.store_use import log_use, missing_stock
        with tx() as conn:
            ctx = system_context(conn, actor="immunisation")
            m = None
            for name in dict.fromkeys((item, vaccine_name)):
                m = dept_stock.consume(conn, ctx, STORE, name, qty=1, reason=f"Vaccine given (patient {patient_id})")
                if m:
                    item = name
                    break
            log_use(conn, move_id=m["id"] if m else None, department=STORE, item_name=item, patient_id=patient_id, quantity=1,
                    service=f"{vaccine_name} given", automatic=True, status="taken" if m else "none_left", actor="immunisation")
            return None if m else missing_stock(conn, STORE, item)
    except Exception as exc:
        log.warning("Vaccine store not updated for %r: %s", vaccine_name, exc)
        return None


# ── What happened to each dose's money ────────────────────────────────────────────────────────────────────────────────
def payment_states(conn, doses: List[Dict[str, Any]]) -> None:
    """Add `payment` to each dose: {state: paid | to_pay | covered | not_billed | no_charge | unknown, text, bill_id}."""
    if not doses:
        return
    pid = doses[0]["patient_id"]
    ids = [d["id"] for d in doses]
    lines = {r["dose_id"]: r for r in q(conn, """
        SELECT DISTINCT ON (d.id) d.id AS dose_id, b.id AS bill_id, b.bill_number, b.status, b.paid_at, i.payer_type, i.patient_amount, i.gross_amount
        FROM royan_immunisation d JOIN royan_bill_items i ON i.id = d.bill_item_id OR (i.source = 'immunisation' AND i.source_id = d.id::text)
        JOIN royan_billing b ON b.id = i.billing_id AND b.status <> 'void' WHERE d.id = ANY(%s) ORDER BY d.id, b.id DESC""", (ids,))}
    hope = q(conn, """SELECT id, charge_date, service, gross, paid, outstanding FROM fin_hope_charges
                      WHERE patient_id = %s AND category = 'IMMUNIZATION' ORDER BY charge_date""", (pid,))
    for d in doses:
        line, on = lines.get(d["id"]), d["date_given"]
        on = on if isinstance(on, dt.date) else dt.date.fromisoformat(str(on)[:10])
        near = [h for h in hope if (h["id"] == d.get("hope_charge_id")) or (d.get("external_source") and abs((h["charge_date"] - on).days) <= 7)]
        if d.get("no_charge"):
            p = {"state": "no_charge", "text": "No charge"}
        elif line and line["status"] in ("paid", "waived"):
            p = {"state": "paid", "text": f"Paid · {line['bill_number']}"}
        elif line and (line["payer_type"] or "private") != "private":
            p = {"state": "covered", "text": f"On the {'RHS' if line['payer_type'] == 'staff' else 'HMO'} bill · {line['bill_number']}"}
        elif line:
            p = {"state": "to_pay", "text": f"To pay · {line['bill_number']}"}
        elif near:
            owing = sum(float(h["outstanding"] or 0) for h in near)
            total = sum(float(h["gross"] or 0) for h in near)
            p = {"state": "to_pay" if owing else "paid", "text": f"{'Owing in Hope' if owing else 'Paid in Hope'} · ₦{owing or total:,.0f} · {near[-1]['charge_date']:%d %b %Y}"}
        elif d.get("external_source") or not d.get("encounter_id"):
            p = {"state": "unknown", "text": "No payment found"}
        else:
            p = {"state": "not_billed", "text": "Not billed yet: the cashier has it"}
        d["payment"] = {**p, "bill_id": (line or {}).get("bill_id")}
