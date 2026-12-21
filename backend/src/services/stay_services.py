"""What an admitted patient has besides drugs, tests and scans (client, 18 Dec 2026): the daily nursing fee, oxygen, meals,
the specialists who come to see them, and other services and items.

The nursing fee is worked out from the nights in the bed, like the room, so nobody has to remember it. Hope charged it to
every private, retainership and staff patient and to no HMO patient: an HMO without an agreed price for it pays it inside
the room. So it is charged unless the payer is an HMO with no price for it, and the cashier can stop or start it for a stay.

The rest is added by whoever looks after the patient. When a note says oxygen was used or names a specialist, and the bill
has nothing for it, the patient's page asks.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from src.fin.db import ex, q, q1, tx

LAGOS = ZoneInfo("Africa/Lagos")
NURSING = "nursing_days"
_FEE = r"^\s*nursing\s+(fee|care|charge)"                 # the daily fee, however a line on the bill spells it
_MEAL = r"^\s*(breakfast|lunch|dinner|supper|liquid diet)\M"
_OXYGEN_SERVICE = r"^\s*oxygen\M"
_OFTEN = r"nebuli[sz]ation|^suctioning|cpap machine|phototherapy|incubator care|one on one nursing|bed side scan|^m(aj|in)or wound dressing|^catheterisation|blood product transfusion"

# the part of the bill a ward service belongs under, for the running bill and the printed invoice
HEADINGS = (("nursing", re.compile(r"^\s*(nursing|one on one nursing|room and nursing)", re.I), "Nursing Care"),
            ("meals", re.compile(r"^\s*(breakfast|lunch|dinner|supper|liquid diet)\b", re.I), "Meals"),
            ("support", re.compile(r"^\s*(oxygen|cpap|continuous positive|photo ?therapy|incubator care|nebuli[sz]|suctioning)", re.I), "Oxygen and Equipment"))


def heading(item: Dict[str, Any]) -> Optional[tuple]:
    """('meals', 'Meals') for a ward service with a heading of its own; None: by its category, as before."""
    if item.get("source") == NURSING:
        return "nursing", "Nursing Care"
    if item.get("source") == "room_nights" or (item.get("category") or "") in ("lab", "imaging", "immunisation", "consultation"):
        return None
    return next(((k, label) for k, rx, label in HEADINGS if rx.match(str(item.get("description") or ""))), None)


# ── The daily nursing fee ─────────────────────────────────────────────────────────────────────────────────────────────
def _fee_service(conn) -> Optional[Dict[str, Any]]:
    """The price-list service the daily fee is: the one finance chose, else the one named NURSING FEE (PER DAY)."""
    r = q1(conn, """SELECT s.id, s.name, s.base_price FROM royan_billing_settings b JOIN royan_service_catalog s ON s.id::text = b.value
                    WHERE b.key = 'nursing_fee_service_id' AND COALESCE(s.is_active, true)""")
    return r or q1(conn, """SELECT id, name, base_price FROM royan_service_catalog WHERE COALESCE(is_active, true)
                            AND name ~* '^\\s*nursing fee' ORDER BY (name ~* 'day') DESC, id LIMIT 1""")


def _answer(conn, encounter_id: int, kind: str) -> Optional[Dict[str, Any]]:
    return q1(conn, "SELECT answer, at, by_name FROM royan_stay_answers WHERE encounter_id = %s AND kind = %s ORDER BY id DESC LIMIT 1", (encounter_id, kind))


def nursing(conn, encounter_id: int, room: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """The daily fee on this stay: whether it is charged and why, the price this payer agreed, and the days still to bill.
    `room` is the bed they are in (stay_billing._room); without one nothing is charged."""
    svc = _fee_service(conn)
    out = {"service_id": svc["id"] if svc else None, "name": svc["name"] if svc else None, "price": float((svc or {}).get("base_price") or 0),
           "on": False, "why": "no_price", "days": 0, "charged": 0, "due": 0, "own": 0}
    if not svc or not room:
        return out
    from src.services.coverage import insurance_for_visit
    enc = q1(conn, "SELECT patient_id, payer_type FROM royan_encounters WHERE id = %s", (encounter_id,)) or {}
    hmo_id = (insurance_for_visit(int(enc["patient_id"]), encounter_id) or {}).get("hmo_id") if enc.get("patient_id") else None
    agreed = q1(conn, "SELECT price FROM royan_payer_service_prices WHERE hmo_id = %s AND service_id = %s", (hmo_id, svc["id"])) if hmo_id else None
    if agreed and float(agreed["price"] or 0) > 0:
        out["price"] = float(agreed["price"])
    said = _answer(conn, encounter_id, "nursing_fee")
    in_room = not agreed and (bool(hmo_id) or (enc.get("payer_type") or "") == "hmo")
    out["on"], out["why"] = (said["answer"] == "on", "started" if said["answer"] == "on" else "stopped") if said else (not in_room, "hmo_room" if in_room else "daily")
    out["by"] = said["by_name"] if said else None
    # the days in this bed (one more at every midnight), and the nights already charged for beds the patient was moved from
    before = q1(conn, """SELECT (SELECT COALESCE(SUM(i.quantity), 0) FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                 WHERE b.encounter_id = %s AND b.status <> 'void' AND i.source = 'room_nights' AND i.source_id NOT LIKE %s)
                              + (SELECT COALESCE(SUM(l.quantity), 0) FROM royan_inpatient_bill_lines l
                                 WHERE l.encounter_id = %s AND l.category = 'ward' AND l.service_id IS NULL AND l.description ~ ' - [0-9]+ nights?') AS n""",
                (encounter_id, room["key"] + ":%", encounter_id))
    out["days"] = max(1, int(room["nursing_days"] + before["n"]))
    # what is on the bill or the stay for it already, also typed by hand before Roy did it
    had = q1(conn, """SELECT COALESCE(SUM(n), 0) AS n, COALESCE(SUM(n) FILTER (WHERE own), 0) AS own FROM (
                        SELECT i.quantity AS n, i.source = %s AS own FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                         WHERE COALESCE(i.encounter_id, b.encounter_id) = %s AND b.status <> 'void' AND (i.source = %s OR i.service_id = %s OR i.description ~* %s)
                        UNION ALL
                        SELECT l.quantity, false FROM royan_inpatient_bill_lines l
                         WHERE l.encounter_id = %s AND (l.service_id = %s OR l.description ~* %s)
                           AND NOT EXISTS (SELECT 1 FROM royan_bill_items i WHERE i.source = 'inpatient_line' AND i.source_id = l.id::text)) x""",
             (NURSING, encounter_id, NURSING, svc["id"], _FEE, encounter_id, svc["id"], _FEE))
    out["charged"] = float(had["n"])
    out["due"] = max(0, int(out["days"] - out["charged"])) if out["on"] and out["price"] > 0 else 0
    out["own"] = float(had["own"]) + out["due"]           # what Roy itself charges: the rest was typed and is counted there
    return out


def nursing_item(conn, encounter_id: int, room: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """The days of nursing not billed yet, as one line for the bill."""
    f = nursing(conn, encounter_id, room)
    if not f["due"]:
        return None
    return {"description": f"{' '.join(f['name'].split())} - {f['due']} day{'' if f['due'] == 1 else 's'}", "tariff_name": f["name"], "service_id": f["service_id"],
            "category": "nursing", "quantity": f["due"], "unit_price": f["price"], "source": NURSING,
            "source_id": f"{encounter_id}:{int(dt.datetime.now().timestamp() * 1000)}", "priced": True}


def nursing_so_far(encounter_ids: List[int]) -> Dict[int, float]:
    """What the daily fee comes to on each stay so far, for the list of patients in a bed."""
    from src.services.stay_billing import _room
    with tx() as conn:
        out = {}
        for i in encounter_ids:
            f = nursing(conn, i, _room(conn, i))
            out[i] = round(f["own"] * f["price"], 2)
    return out


# ── What the notes say and the bill does not ──────────────────────────────────────────────────────────────────────────
_OXYGEN = re.compile(r"\b(?:oxygen|o2|ino2|nasal (?:prongs?|cannulae?)|non[- ]?rebreath\w*|rebreather)\b(?!\s*(?:sat|level))", re.I)
_NOT_BEFORE = re.compile(r"\b(?:no|off|without|not (?:on|requiring|needing|needed)|stop(?:ped)?|wean(?:ed)? off|discontinued?)\b[^.\n]*$", re.I)
_NOT_AFTER = re.compile(r"[^.\n]{0,14}\b(?:stopped|discontinued|weaned|not (?:needed|required|given))\b", re.I)
_SPECIALISTS = [(s, re.compile(p, 0 if s == "Ear, Nose & Throat" else re.I)) for s, p in (
    ("Cardiothoracic Surgery", r"\bcardio-?thoracic"), ("Cardiology", r"\bcardiolog(?:ist|y)"), ("Ear, Nose & Throat", r"\bENT\s+(?:[Ss]urgeon|[Ss]pecialist|[Cc]onsultant|[Dd]octor|[Tt]eam|[Rr]eview|[Cc]onsult)|\b[Oo]torhino"),
    ("Endocrinology", r"\bendocrinolog(?:ist|y)"), ("Gastroenterology", r"\bgastroenterolog(?:ist|y)"), ("Haematology", r"\bha?ematologist"),
    ("Nephrology", r"\bnephrolog(?:ist|y)"), ("Neurosurgery", r"\bneuro-?surg(?:eon|ery)"), ("Neurology", r"\bneurolog(?:ist|y)\b"),
    ("Oncology", r"\boncolog(?:ist|y)"), ("Ophthalmology", r"\boph?th?almolog(?:ist|y)"), ("Orthopaedics", r"\borthopa?edic (?:surgeon|team|review)|\borthopod"),
    ("Physiotherapy", r"\bphysiotherap(?:ist|y)"), ("Plastic Surgery", r"\bplastic surgeon"), ("Psychiatry", r"\bpsychiatrist"),
    ("Rheumatology", r"\brheumatologist"), ("Urology", r"\burolog(?:ist|y)\b"), ("Paediatric Surgery", r"\bpa?ediatric surgeon"),
    ("Neonatology", r"\bneonatologist"), ("Gynaecology", r"\bgyna?ecologist"))]


def _said(conn, encounter_id: int) -> List[Dict[str, Any]]:
    """Everything written on this stay that can name oxygen or a specialist, newest first."""
    return q(conn, """
        SELECT * FROM (
          SELECT n.created_at AS at, n.author_name AS by, 'a note' AS what,
                 concat_ws('. ', n.content, n.subjective, n.objective, n.assessment, n.plan) AS text FROM royan_encounter_notes n
           WHERE n.encounter_id = %(e)s AND n.external_source IS NULL
          UNION ALL SELECT f.created_at, f.recorded_by, 'the nursing chart', f.observation_name || ': ' || f.value_text FROM royan_nursing_flowsheet f
           WHERE f.encounter_id = %(e)s AND f.external_source IS NULL
          UNION ALL SELECT p.prescribed_at, NULL, 'a prescription', p.drug_name FROM royan_prescriptions p
           WHERE p.encounter_id = %(e)s AND p.external_source IS NULL AND COALESCE(p.status, '') NOT IN ('cancelled', 'returned')
          UNION ALL SELECT v.at, v.by_name, 'the emergency call', concat_ws(' ', v.code, v.text) FROM royan_emergency_events v
           JOIN royan_emergencies g ON g.id = v.emergency_id WHERE g.encounter_id = %(e)s AND v.kind = 'ask'
          UNION ALL SELECT d.sent_at, d.sent_by_name, 'a message to the doctor', d.message FROM royan_doctor_prompts d WHERE d.encounter_id = %(e)s
        ) x WHERE at IS NOT NULL AND text <> '' ORDER BY at DESC LIMIT 200""", {"e": encounter_id})


def _find(rx: re.Pattern, text: str) -> Optional[str]:
    """The words around the first mention that is not "no oxygen" or "off oxygen"."""
    for m in rx.finditer(text):
        if _NOT_BEFORE.search(text[max(0, m.start() - 24):m.start()]) or _NOT_AFTER.match(text[m.end():]):
            continue
        a, b = max(0, m.start() - 45), min(len(text), m.end() + 45)
        bit = " ".join(text[a:b].split())
        return ("…" if a else "") + bit + ("…" if b < len(text) else "")
    return None


def _charges(conn, encounter_id: int, where: str, value: Any) -> List[Dict[str, Any]]:
    """The day and quantity of each charge of a kind on the stay, billed or not."""
    return q(conn, f"""SELECT (l.charged_at AT TIME ZONE 'Africa/Lagos')::date AS day, l.quantity AS n FROM royan_inpatient_bill_lines l
                        WHERE l.encounter_id = %s AND {where.format('l')}
                       UNION ALL SELECT (i.created_at AT TIME ZONE 'Africa/Lagos')::date, i.quantity FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                        WHERE COALESCE(i.encounter_id, b.encounter_id) = %s AND b.status <> 'void' AND i.source IS DISTINCT FROM 'inpatient_line' AND {where.format('i')}""",
             (encounter_id, value, encounter_id, value))


def prompts(conn, encounter_id: int) -> List[Dict[str, Any]]:
    """What to ask whoever opens this patient: oxygen, or a specialist, that is written down and not on the bill."""
    said, out = _said(conn, encounter_id), []
    if not said:
        return out
    day = lambda at: at.astimezone(LAGOS).date()
    answered = {r["kind"]: r["at"] for r in q(conn, "SELECT kind, max(at) AS at FROM royan_stay_answers WHERE encounter_id = %s GROUP BY 1", (encounter_id,))}
    open_for = lambda kind, at: not answered.get(kind) or at > answered[kind]

    hit = next(((s, t) for s in said if (t := _find(_OXYGEN, s["text"]))), None)
    if hit and open_for("oxygen", hit[0]["at"]):
        had = {c["day"] + dt.timedelta(days=n) for c in _charges(conn, encounter_id, "{}.description ~* %s", _OXYGEN_SERVICE) for n in range(max(1, int(-(-c["n"] // 1))))}
        if day(hit[0]["at"]) not in had:
            out.append({"kind": "oxygen", "on": str(day(hit[0]["at"])), "at": hit[0]["at"], "by": hit[0]["by"], "what": hit[0]["what"], "words": hit[1]})

    seen: Dict[str, Dict[str, Any]] = {}
    for s in said:
        for spec, rx in _SPECIALISTS:
            if spec not in seen and (words := _find(rx, s["text"])):
                seen[spec] = {"kind": f"consultation:{spec}", "specialty": spec, "on": str(day(s["at"])), "at": s["at"], "by": s["by"], "what": s["what"], "words": words}
    # a doctor of that specialty, not the patient's own doctor, wrote on the stay
    for s in q(conn, """SELECT DISTINCT ON (t.specialty) t.specialty, n.created_at AS at, st.full_name AS doctor FROM royan_encounter_notes n
                          JOIN royan_staff st ON st.id::text = n.author_id OR st.user_id::text = n.author_id
                          JOIN royan_consultation_tariffs t ON t.is_active AND lower(t.specialty) = lower(st.specialty)
                          JOIN royan_encounters e ON e.id = n.encounter_id
                         WHERE n.encounter_id = %s AND n.external_source IS NULL AND st.id IS DISTINCT FROM e.doctor_id ORDER BY t.specialty, n.created_at DESC""", (encounter_id,)):
        seen[s["specialty"]] = {"kind": f"consultation:{s['specialty']}", "specialty": s["specialty"], "on": str(day(s["at"])), "at": s["at"], "by": s["doctor"],
                                "what": "their own note", "words": None, "doctor": s["doctor"]}
    for spec, m in seen.items():
        ids = q1(conn, """SELECT array_remove(ARRAY[initial_service_id, follow_up_service_id, review_service_id], NULL) AS ids
                          FROM royan_consultation_tariffs WHERE specialty = %s AND is_active""", (spec,))
        if not ids or not ids["ids"] or not open_for(m["kind"], m["at"]):
            continue
        since = day(m["at"]) - dt.timedelta(days=1)
        if not any(c["day"] >= since for c in _charges(conn, encounter_id, "{}.service_id = ANY(%s)", ids["ids"])):
            out.append(m)
    return out[:4]


# ── The list to add from ──────────────────────────────────────────────────────────────────────────────────────────────
def menu(encounter_id: int) -> Dict[str, Any]:
    """Everything the patient's page needs to add a service to the stay, and what to ask about."""
    from src.services.stay_billing import _room
    with tx() as conn:
        enc = q1(conn, "SELECT id, bed_id, encounter_type, payer_type FROM royan_encounters WHERE id = %s", (encounter_id,))
        if not enc:
            raise LookupError("Visit not found")
        listed = q(conn, """SELECT id, name, base_price AS price FROM royan_service_catalog WHERE COALESCE(is_active, true)
                             AND (name ~* %s OR name ~* %s OR name ~* %s) ORDER BY name""", (_MEAL, _OXYGEN_SERVICE, _OFTEN))
        pick = lambda rx: [{"id": r["id"], "name": " ".join(r["name"].split()), "price": float(r["price"] or 0)} for r in listed if re.search(rx.replace(r"\M", r"\b"), r["name"], re.I)]
        order = {"breakfast": 0, "lunch": 1, "dinner": 2, "supper": 3, "liquid diet": 4}
        had = {int(r["service_id"]): float(r["n"]) for r in q(conn, """SELECT service_id, SUM(quantity) AS n FROM royan_inpatient_bill_lines
                 WHERE encounter_id = %s AND service_id IS NOT NULL AND (charged_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date GROUP BY 1""", (encounter_id,))}
        seen = {int(r["service_id"]) for r in q(conn, """SELECT service_id FROM royan_inpatient_bill_lines WHERE encounter_id = %s AND service_id IS NOT NULL
                 UNION SELECT i.service_id FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id WHERE b.encounter_id = %s AND b.status <> 'void' AND i.service_id IS NOT NULL""",
                (encounter_id, encounter_id))}
        fees = []
        for t in q(conn, """SELECT t.specialty, i.id AS i_id, i.name AS i_name, i.base_price AS i_price, f.id AS f_id, f.name AS f_name, f.base_price AS f_price
                            FROM royan_consultation_tariffs t LEFT JOIN royan_service_catalog i ON i.id = t.initial_service_id AND COALESCE(i.is_active, true)
                            LEFT JOIN royan_service_catalog f ON f.id = t.follow_up_service_id AND COALESCE(f.is_active, true)
                            WHERE t.is_active AND t.specialty NOT IN ('General Practice', 'Emergency', 'Antenatal', 'Family Planning')
                              AND (i.id IS NOT NULL OR f.id IS NOT NULL) ORDER BY t.specialty"""):
            one = lambda k: {"id": t[k + "_id"], "name": " ".join(t[k + "_name"].split()), "price": float(t[k + "_price"] or 0)} if t[k + "_id"] else None
            fees.append({"specialty": t["specialty"], "first": one("i"), "again": one("f"), "seen": bool({t["i_id"], t["f_id"]} & seen)})
        return {"admitted": bool(enc["bed_id"]) or (enc["encounter_type"] or "outpatient") != "outpatient",
                "nursing": nursing(conn, encounter_id, _room(conn, encounter_id)), "oxygen": pick(_OXYGEN_SERVICE),
                "meals": sorted(pick(_MEAL), key=lambda m: order.get(m["name"].lower(), 9)), "often": pick(_OFTEN), "consultations": fees,
                "today": had, "by_hmo": (enc["payer_type"] or "") in ("hmo", "staff"), "prompts": prompts(conn, encounter_id)}


def answer(encounter_id: int, kind: str, said: str, by: Optional[str], by_name: Optional[str]) -> None:
    """Oxygen was not used, the specialist did not come, or the nursing fee is stopped or started for this stay."""
    with tx() as conn:
        if not q1(conn, "SELECT 1 FROM royan_encounters WHERE id = %s", (encounter_id,)):
            raise LookupError("Visit not found")
        ex(conn, "INSERT INTO royan_stay_answers (encounter_id, kind, answer, by_user, by_name) VALUES (%s, %s, %s, %s, %s)", (encounter_id, kind, said, by, by_name))
