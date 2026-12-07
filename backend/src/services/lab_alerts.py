"""Critical lab results reach the doctor and the nurse at once (item 4.1, meeting recording 156).

"Let's say they did PCV now... 15%, and that's an emergency... there should be a way that they can alert even the doctor
 or the nurse... a red button... when they enter the results."
"Sometimes if we send a patient on the ward... they might not even remember to call the doctor."

A result is critical when the scientist presses the red button, or when a line is beyond the critical limits on
Laboratory > Reference ranges. A critical result raises an alert: it goes to the inbox of the doctor who ordered the test
(or the doctor who saw the patient), and of the nurses caring for the patient if they are on a ward. It pops up on their
screen, whatever page they are on, until each of them acknowledges it. The lab sees who has and has not seen it.

Every other result sends the ordering doctor a plain "result is back" note.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Dict, Iterable, List, Optional

from src.fin.db import ex, q, q1, tx
from src.services.realtime import realtime_hub

logger = logging.getLogger(__name__)

# Hope's names for the same investigation -> the name used on Reference ranges.
_ALIASES = {
    "pcv": {"pcv", "hctpcv", "pcvhct", "hct", "haematocrit", "hematocrit", "packedcellvolume"},
    "haemoglobin": {"haemoglobin", "hemoglobin", "hb", "hbhaemoglobin", "haemoglobinhb", "hbheamoglobin", "hbhemoglobin"},
    "potassium": {"potassium", "k", "serumpotassium", "potassiumk"},
    "sodium": {"sodium", "na", "serumsodium", "sodiumna"},
    "glucose": {"glucose", "fbs", "rbs", "fastingbloodsugar", "randombloodsugar", "bloodglucose", "fastingbloodglucose",
                "randombloodglucose", "glucosefasting", "glucoserandom", "fastingglucose", "randomglucose", "bloodsugar"},
    "platelets": {"platelets", "platelet", "plateletcount", "plt", "plateletsplt"},
    "whitebloodcells": {"whitebloodcells", "wbc", "wbccount", "totalwbc", "whitebloodcellcount", "totalwhitebloodcount",
                        "totalwhitecellcount", "whitecellcount"},
}


def _key(name: Any) -> str:
    k = re.sub(r"[^a-z0-9]", "", str(name or "").lower())
    for canon, names in _ALIASES.items():
        if k in names:
            return canon
    return k


def _unit(u: Any) -> str:
    return re.sub(r"[^a-z0-9%]", "", str(u or "").lower().replace("µ", "u"))


def _num(v: Any) -> Optional[float]:
    m = re.match(r"^\s*[<>]?\s*(-?\d+(?:\.\d+)?)", str(v if v is not None else ""))
    return float(m.group(1)) if m else None


def _range_high(rng: Any) -> Optional[float]:
    m = re.match(r"^\s*([\d.]+)\s*[-–]\s*([\d.]+)", str(rng or ""))
    return float(m.group(2)) if m else None


def _fmt(n: float) -> str:
    return f"{n:g}"


def critical_lines(conn, test_name: Optional[str], analytes: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The lines of a result beyond their critical limits: [{name, value, unit, limit, text}].

    A limit with no unit applies to the line whatever its unit (Hope's units are unreliable). A limit with a unit applies
    to a line in that unit, or to a line with no unit whose own normal range sits on that scale (glucose in mmol/L has a
    normal range topping out near 6, in mg/dL near 110)."""
    limits = q(conn, """SELECT test_name, COALESCE(unit, '') AS unit, critical_low, critical_high
                        FROM royan_lab_reference_ranges
                        WHERE active AND (critical_low IS NOT NULL OR critical_high IS NOT NULL)""")
    by_key: Dict[str, List[Dict[str, Any]]] = {}
    for lim in limits:
        by_key.setdefault(_key(lim["test_name"]), []).append(lim)
    out: List[Dict[str, Any]] = []
    analytes = list(analytes)
    for a in analytes:
        name = a.get("name") or test_name
        value = _num(a.get("observed_value", a.get("value")))
        if value is None:
            continue
        cands = by_key.get(_key(name)) or (by_key.get(_key(test_name)) if len(analytes) == 1 else None) or []
        line_unit = _unit(a.get("unit"))
        high = _range_high(a.get("reference_range"))
        for lim in cands:
            lo = float(lim["critical_low"]) if lim["critical_low"] is not None else None
            hi = float(lim["critical_high"]) if lim["critical_high"] is not None else None
            lim_unit = _unit(lim["unit"])
            if lim_unit:
                if line_unit and line_unit != lim_unit:
                    continue
                if not line_unit and high is not None and not ((lo or 0) < high < (hi if hi is not None else float("inf"))):
                    continue
            unit_txt = f" {a.get('unit') or lim['unit']}".rstrip()
            if lo is not None and value < lo:
                out.append({"name": name, "value": value, "unit": a.get("unit"), "limit": f"below {_fmt(lo)}",
                            "text": f"{name} {_fmt(value)}{unit_txt} (critical below {_fmt(lo)})"})
                break
            if hi is not None and value > hi:
                out.append({"name": name, "value": value, "unit": a.get("unit"), "limit": f"above {_fmt(hi)}",
                            "text": f"{name} {_fmt(value)}{unit_txt} (critical above {_fmt(hi)})"})
                break
    return out


# ---------------------------------------------------------------------------
# Who hears about a result
# ---------------------------------------------------------------------------

_UUID = re.compile(r"^[0-9a-fA-F-]{36}$")


def _users_of_staff(conn, staff_ids: List[Any]) -> List[str]:
    ids = [str(s) for s in staff_ids if s and _UUID.match(str(s))]
    if not ids:
        return []
    return [r["u"] for r in q(conn, """SELECT s.user_id::text AS u FROM royan_staff s JOIN royan_users u ON u.id = s.user_id
                                      WHERE s.id = ANY(%s::uuid[]) AND u.is_active""", (ids,))]


def _active_users(conn, ids: List[str]) -> List[str]:
    ids = [i for i in ids if i and _UUID.match(str(i))]
    if not ids:
        return []
    return [r["u"] for r in q(conn, "SELECT id::text AS u FROM royan_users WHERE id = ANY(%s::uuid[]) AND is_active", (ids,))]


def _role_users(conn, roles: List[str], on_duty_only: bool) -> List[str]:
    """Active logins with one of these roles (on the login or the HR record); with on_duty_only, only those clocked in."""
    like = [f"%{r}%" for r in roles]
    rows = q(conn, f"""SELECT DISTINCT u.id::text AS u FROM royan_users u
                       LEFT JOIN royan_staff s ON s.user_id = u.id AND s.quarantined_at IS NULL
                       WHERE u.is_active AND (u.roles && %s::text[] OR lower(COALESCE(s.role, '')) LIKE ANY(%s))
                       {"AND EXISTS (SELECT 1 FROM staff_time_sessions t WHERE t.user_id = u.id AND t.ended_at IS NULL)" if on_duty_only else ""}""",
             (roles, like))
    return [r["u"] for r in rows]


def recipients(conn, order: Dict[str, Any]) -> Dict[str, Any]:
    """{doctors, nurses, ward} for a result: the ordering doctor (else the doctor who saw the patient, else the doctors
    on duty, else every doctor) and, for a patient on a ward, the assigned nurse and the nurses on duty (else every nurse)."""
    enc = q1(conn, """SELECT e.id, e.doctor_id::text AS doctor_id, e.assigned_nurse_id::text AS nurse_id
                      FROM royan_encounters e WHERE e.id = %s""", (order.get("encounter_id"),)) or {}
    doctors: List[str] = []
    ob = str(order.get("ordered_by") or "")
    if _UUID.match(ob):
        doctors += _active_users(conn, [ob])
    doctors += _users_of_staff(conn, [order.get("ordered_by_id"), enc.get("doctor_id")])
    if not doctors:
        doctors = _role_users(conn, ["doctor"], on_duty_only=True) or _role_users(conn, ["doctor"], on_duty_only=False)

    bed = q1(conn, """SELECT w.name AS ward, r.name AS room, b.bed_number FROM royan_beds b
                      LEFT JOIN royan_wards w ON w.id = b.ward_id LEFT JOIN royan_rooms r ON r.id = b.room_id
                      WHERE b.current_encounter_id = %s LIMIT 1""", (order.get("encounter_id"),)) if order.get("encounter_id") else None
    nurses: List[str] = _users_of_staff(conn, [enc.get("nurse_id")])
    if bed:
        nurses += _role_users(conn, ["nurse", "matron"], on_duty_only=True) or _role_users(conn, ["nurse", "matron"], on_duty_only=False)
    ward = None
    if bed:
        ward = " · ".join(str(x) for x in (bed.get("ward"), bed.get("room"), f"bed {bed['bed_number']}" if bed.get("bed_number") else None) if x)
    doctors = list(dict.fromkeys(doctors))
    nurses = [n for n in dict.fromkeys(nurses) if n not in doctors]
    return {"doctors": doctors, "nurses": nurses, "ward": ward}


def _patient(conn, patient_id: Any) -> Dict[str, Any]:
    p = q1(conn, "SELECT mrn, concat_ws(' ', first_name, last_name) AS name FROM royan_patients WHERE id = %s", (patient_id,)) or {}
    return {"name": (p.get("name") or "").strip() or f"Patient {patient_id}", "mrn": p.get("mrn")}


def _notify(conn, users: Iterable[str], kind: str, level: str, title: str, body: Optional[str], order_id: Any, actor: Optional[str]) -> None:
    from src.services.staff_workspace import notify
    notify(conn, users, kind, level, title, body, link_type="lab_order", link_id=str(order_id),
           actor=actor if actor and _UUID.match(str(actor)) else None)


def _push(users: List[str], payload: Dict[str, Any]) -> None:
    try:
        realtime_hub.publish("workspace_updates", {**payload, "users": users})
    except Exception as exc:  # a push failure never fails the result
        logger.warning("lab alert push failed: %s", exc)


# ---------------------------------------------------------------------------
# Raising alerts
# ---------------------------------------------------------------------------

def raise_critical(order: Dict[str, Any], result_id: Optional[int], lines: List[Dict[str, Any]], pressed: bool,
                   actor: Optional[str]) -> Dict[str, Any]:
    """Raise a critical alert for a result. Re-saving a result that already has an unacknowledged alert does not raise a
    second one: the open alert stands (its lines are updated)."""
    summary = "; ".join(l["text"] for l in lines) or "Marked critical by the lab"
    with tx() as conn:
        who = recipients(conn, order)
        users = [u for u in who["doctors"] + who["nurses"] if u != str(actor or "")]  # not the scientist who raised it
        pt = _patient(conn, order.get("patient_id"))
        open_ = q1(conn, """SELECT id FROM royan_lab_critical_alerts
                            WHERE lab_order_id = %s AND jsonb_array_length(acks) < cardinality(recipients) ORDER BY id DESC LIMIT 1""", (order["id"],))
        if open_:
            ex(conn, "UPDATE royan_lab_critical_alerts SET summary = %s, result_id = %s WHERE id = %s", (summary, result_id, open_["id"]))
            return {"alert_id": open_["id"], "recipients": users, "repeat": True}
        alert = q1(conn, """INSERT INTO royan_lab_critical_alerts
                              (lab_order_id, result_id, patient_id, encounter_id, test_name, summary, source, recipients, raised_by)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s::uuid[], %s) RETURNING id""",
                    (order["id"], result_id, order["patient_id"], order.get("encounter_id"), order.get("test_name"), summary,
                     "lab" if pressed else "limits", users, actor))
        where = f" · {who['ward']}" if who["ward"] else ""
        _notify(conn, users, "lab_critical", "critical",
                f"CRITICAL result: {order.get('test_name')} - {pt['name']}{where}",
                f"{summary}. {pt['mrn'] or ''}".strip(), order["id"], actor)
    _push(users, {"event": "lab_critical", "alert_id": alert["id"], "order_id": order["id"], "encounter_id": order.get("encounter_id")})
    logger.warning("CRITICAL lab alert %s for order %s sent to %d staff", alert["id"], order["id"], len(users))
    return {"alert_id": alert["id"], "recipients": users, "repeat": False}


def result_back(order: Dict[str, Any], abnormal: bool, actor: Optional[str]) -> None:
    """The plain 'result is back' note to the ordering doctor for a result that is not critical."""
    try:
        with tx() as conn:
            who = recipients(conn, order)
            users = who["doctors"]
            pt = _patient(conn, order.get("patient_id"))
            _notify(conn, users, "lab_result", "info",
                    f"Result back: {order.get('test_name')} - {pt['name']}" + (" (out of range)" if abnormal else ""),
                    pt["mrn"], order["id"], actor)
        _push(users, {"event": "lab_result", "order_id": order["id"]})
    except Exception as exc:
        logger.warning("result-back note failed for order %s: %s", order.get("id"), exc)


# ---------------------------------------------------------------------------
# Reading and acknowledging
# ---------------------------------------------------------------------------

_ALERT_SQL = """
    SELECT a.id, a.lab_order_id, a.result_id, a.patient_id, a.encounter_id, a.test_name, a.summary, a.source,
           a.recipients::text[] AS recipients, a.acks, a.raised_by, a.raised_at,
           concat_ws(' ', p.first_name, p.last_name) AS patient_name, p.mrn AS patient_mrn,
           (SELECT concat_ws(' · ', w.name, r.name, 'bed ' || b.bed_number) FROM royan_beds b
              LEFT JOIN royan_wards w ON w.id = b.ward_id LEFT JOIN royan_rooms r ON r.id = b.room_id
             WHERE b.current_encounter_id = a.encounter_id LIMIT 1) AS ward,
           EXTRACT(EPOCH FROM now() - a.raised_at)::int / 60 AS minutes_ago
    FROM royan_lab_critical_alerts a JOIN royan_patients p ON p.id = a.patient_id
"""


def _decorate(conn, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    from src.services.staff_workspace import _names
    for r in rows:
        r["acks"] = r["acks"] if isinstance(r["acks"], list) else json.loads(r["acks"] or "[]")
    ids = {u for r in rows for u in (r["recipients"] or [])} | {a["user_id"] for r in rows for a in r["acks"]}
    ids |= {str(r["raised_by"]) for r in rows if r.get("raised_by") and _UUID.match(str(r["raised_by"]))}
    names = _names(conn, ids)
    for r in rows:
        acks = r["acks"]
        for a in acks:
            a["name"] = names.get(a["user_id"]) or a.get("name")
        seen = {a["user_id"] for a in acks}
        r["acks"] = acks
        r["sent_to"] = [{"user_id": u, "name": names.get(u, "Someone"), "seen": u in seen} for u in (r["recipients"] or [])]
        r["unseen"] = [s["name"] for s in r["sent_to"] if not s["seen"]]
        r["raised_by_name"] = names.get(str(r["raised_by"])) if r.get("raised_by") and _UUID.match(str(r["raised_by"])) else r.get("raised_by")
    return rows


def my_open_alerts(user_id: str) -> List[Dict[str, Any]]:
    """Critical alerts sent to me in the last 3 days that I have not acknowledged: the pop-up."""
    with tx() as conn:
        rows = q(conn, _ALERT_SQL + """ WHERE %s::uuid = ANY(a.recipients) AND a.raised_at > now() - interval '3 days'
                                         AND NOT a.acks @> jsonb_build_array(jsonb_build_object('user_id', %s::text))
                                       ORDER BY a.raised_at""", (user_id, user_id))
        return _decorate(conn, rows)


def recent_alerts(hours: int = 48, order_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Alerts raised in the last `hours` (or for one order), with who has and has not seen them: the lab's view."""
    with tx() as conn:
        if order_id:
            rows = q(conn, _ALERT_SQL + " WHERE a.lab_order_id = %s ORDER BY a.raised_at DESC", (order_id,))
        else:
            rows = q(conn, _ALERT_SQL + " WHERE a.raised_at > now() - make_interval(hours => %s) ORDER BY a.raised_at DESC",
                     (hours,))
        return _decorate(conn, rows)


def acknowledge(alert_id: int, user_id: str, name: Optional[str], note: Optional[str]) -> Dict[str, Any]:
    """I have seen this critical result. Clears my pop-up and my inbox item for it; the others it went to still see theirs."""
    import datetime as dt
    with tx() as conn:
        a = q1(conn, "SELECT id, lab_order_id, recipients::text[] AS recipients, acks FROM royan_lab_critical_alerts WHERE id = %s FOR UPDATE",
               (alert_id,))
        if not a:
            raise LookupError("Alert not found")
        acks = a["acks"] if isinstance(a["acks"], list) else json.loads(a["acks"] or "[]")
        if not any(x.get("user_id") == user_id for x in acks):
            acks.append({"user_id": user_id, "name": name, "at": dt.datetime.now(dt.timezone.utc).isoformat(),
                         "note": (note or "").strip()[:300] or None,
                         "recipient": user_id in (a["recipients"] or [])})
            ex(conn, "UPDATE royan_lab_critical_alerts SET acks = %s::jsonb WHERE id = %s", (json.dumps(acks), alert_id))
        ex(conn, """UPDATE staff_notifications SET read_at = now()
                    WHERE user_id = %s AND kind = 'lab_critical' AND link_type = 'lab_order' AND link_id = %s AND read_at IS NULL""",
           (user_id, str(a["lab_order_id"])))
    _push([user_id], {"event": "lab_critical_ack", "alert_id": alert_id})
    return {"ok": True, "alert_id": alert_id, "acks": acks}
