"""The hospital's processes as steps (Settings › Processes, 28 Dec 2026).

A process (the outpatient visit first) is an ordered list of steps an admin can move, add, rename or remove. Some
step types change what Roy does, by where they stand:

    pay            before Consultation: the patient pays before seeing the doctor (and before a results review);
                   between Consultation and Services: the patient pays before each test, scan, drug or procedure;
                   after Services only: the patient is served first and pays once at the end.
    pharmacy_check present: a private outpatient's drugs go to the pharmacy to be checked before the cashier.

The others (vitals, results review, closing the visit, and steps the hospital adds itself) show the hospital's way of
working to staff and to the assistant; a step that must make Roy do something new is a feature the product team
builds once, switched on only where it is needed. Who pays first (every private patient, or all but HMO) stays the
pay-first setting. A process with no saved steps runs as Royan does (DEFAULTS)."""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

CATALOG: Dict[str, Dict[str, Any]] = {
    "register": {"label": "Registration", "who": "Front desk", "required": True, "repeat": False,
                 "does": "The patient is registered or found, and the visit is opened. Always the first step."},
    "vitals": {"label": "Vitals and triage", "who": "Nurse", "required": False, "repeat": False,
               "does": "The nurse takes the vital signs and decides how urgent the patient is."},
    "pay": {"label": "Payment", "who": "Cashier", "required": False, "repeat": True, "enforced": True,
            "does": "Where it stands decides when the patient pays: before Consultation, the doctor sees them once the "
                    "consultation is paid; between Consultation and Services, each test, scan or drug is paid before it is "
                    "given; after Services only, the patient pays once at the end. Emergencies, HMO and admitted patients are never held."},
    "consult": {"label": "Consultation", "who": "Doctor", "required": True, "repeat": False,
                "does": "The doctor sees the patient and orders tests, scans, drugs or a procedure."},
    "pharmacy_check": {"label": "Pharmacy check", "who": "Pharmacist", "required": False, "repeat": False, "enforced": True,
                       "does": "A private outpatient's drugs go to the pharmacy first: stock, strength, quantity and price are "
                               "checked, then the drugs go to the cashier on one bill. Must come after Consultation and before Services."},
    "services": {"label": "Services", "who": "Lab, imaging, pharmacy, theatre", "required": True, "repeat": False,
                 "does": "What the doctor ordered is done: samples, scans, drugs given, procedures."},
    "review": {"label": "Results review", "who": "Doctor", "required": False, "repeat": False,
               "does": "The patient comes back with the results; the doctor reviews them."},
    "checkout": {"label": "Visit closed", "who": "Doctor or front desk", "required": False, "repeat": False,
                 "does": "The visit is closed and the patient goes home."},
    "custom": {"label": "Custom step", "who": "", "required": False, "repeat": True,
               "does": "A step of this hospital's own. It shows staff and the assistant the way of working; Roy does not hold the patient at it."},
}

PROCESSES: Dict[str, Dict[str, str]] = {
    "outpatient_visit": {"name": "Outpatient visit", "about": "From the front desk to going home, for a patient who is not admitted."},
}


def _s(t: str, label: Optional[str] = None, who: Optional[str] = None) -> Dict[str, Any]:
    c = CATALOG[t]
    return {"id": t, "type": t, "label": label or c["label"], "who": who or c["who"], "note": ""}


# Royan Hospital's visit (finance meeting 10 Oct 2026; training 2 Dec 2026; pharmacy first 22 Dec 2026).
DEFAULTS: Dict[str, List[Dict[str, Any]]] = {
    "outpatient_visit": [
        _s("register"), _s("vitals"),
        {**_s("pay", "Pay for the consultation"), "id": "pay_consult"},
        _s("consult"), _s("pharmacy_check"),
        {**_s("pay", "Pay for tests and drugs"), "id": "pay_services"},
        _s("services"), _s("review"), _s("checkout"),
    ],
}

_TTL = 15.0
_lock = threading.Lock()
_cache: Dict[str, Any] = {"at": 0.0, "rows": None}


class WorkflowError(ValueError):
    pass


def clear_cache() -> None:
    with _lock:
        _cache.update(at=0.0, rows=None)


def _rows() -> Dict[str, List[Dict[str, Any]]]:
    with _lock:
        if _cache["rows"] is not None and time.monotonic() - _cache["at"] < _TTL:
            return _cache["rows"]
    from src.fin.db import q, tx
    try:
        with tx() as conn:
            rows = {r["key"]: r["steps"] for r in q(conn, "SELECT key, steps FROM royan_workflows")}
    except Exception:
        rows = {}
    with _lock:
        _cache.update(at=time.monotonic(), rows=rows)
    return rows


def steps(key: str = "outpatient_visit") -> List[Dict[str, Any]]:
    saved = _rows().get(key)
    return [dict(s) for s in (saved if isinstance(saved, list) and saved else DEFAULTS[key])]


def gates(key: str = "outpatient_visit") -> Dict[str, bool]:
    """What the steps make Roy do."""
    types = [s["type"] for s in steps(key)]
    consult = types.index("consult") if "consult" in types else 0
    services = types.index("services") if "services" in types else len(types)
    return {
        "pay_before_consult": "pay" in types[:consult],
        "pay_before_services": "pay" in types[consult + 1:services],
        "pay_at_end": "pay" in types[services + 1:],
        "pharmacy_check": "pharmacy_check" in types,
    }


def gate(name: str, key: str = "outpatient_visit") -> bool:
    """One of gates(); if the steps cannot be read, as Royan runs (every gate on)."""
    try:
        return gates(key)[name]
    except Exception:
        return name != "pay_at_end"


def validate(key: str, raw: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if key not in PROCESSES:
        raise WorkflowError("There is no such process.")
    if not isinstance(raw, list) or not raw or len(raw) > 30:
        raise WorkflowError("A process has 1 to 30 steps.")
    clean, seen_ids = [], set()
    for s in raw:
        t = str((s or {}).get("type") or "")
        if t not in CATALOG:
            raise WorkflowError(f"Unknown step: {t or '(blank)'}.")
        label = " ".join(str(s.get("label") or CATALOG[t]["label"]).split())[:60]
        if not label:
            raise WorkflowError("Every step needs a name.")
        sid = re.sub(r"[^a-z0-9_]", "", str(s.get("id") or "").lower())[:40] or f"{t}_{uuid.uuid4().hex[:6]}"
        while sid in seen_ids:
            sid = f"{t}_{uuid.uuid4().hex[:6]}"
        seen_ids.add(sid)
        clean.append({"id": sid, "type": t, "label": label, "who": " ".join(str(s.get("who") or "").split())[:60],
                      "note": " ".join(str(s.get("note") or "").split())[:300]})
    types = [s["type"] for s in clean]
    for t, c in CATALOG.items():
        n = types.count(t)
        if c["required"] and n == 0:
            raise WorkflowError(f"The process needs the step {c['label']}.")
        if not c["repeat"] and n > 1:
            raise WorkflowError(f"{c['label']} can be in the process only once.")
    if types[0] != "register":
        raise WorkflowError("Registration is always the first step.")
    consult, services = types.index("consult"), types.index("services")
    if services < consult:
        raise WorkflowError("Services come after Consultation: the doctor orders them.")
    if "pharmacy_check" in types and not consult < types.index("pharmacy_check") < services:
        raise WorkflowError("The pharmacy check comes after Consultation and before Services.")
    if "review" in types and types.index("review") < services:
        raise WorkflowError("The results review comes after Services.")
    if "checkout" in types and types.index("checkout") != len(types) - 1:
        raise WorkflowError("Visit closed is always the last step.")
    for a, b in zip(types, types[1:]):
        if a == b == "pay":
            raise WorkflowError("Two payments in a row are one payment: remove one.")
    return clean


def save(conn, key: str, raw: List[Dict[str, Any]], who: str) -> List[Dict[str, Any]]:
    from src.fin.db import ex
    clean = validate(key, raw)
    ex(conn, """INSERT INTO royan_workflows (key, steps, updated_by, updated_at) VALUES (%s, %s::jsonb, %s, now())
                ON CONFLICT (key) DO UPDATE SET steps = EXCLUDED.steps, updated_by = EXCLUDED.updated_by, updated_at = now()""",
       (key, json.dumps(clean), who))
    clear_cache()
    return clean


def reset(conn, key: str) -> None:
    from src.fin.db import ex
    ex(conn, "DELETE FROM royan_workflows WHERE key = %s", (key,))
    clear_cache()


def describe(key: str = "outpatient_visit") -> str:
    """The process in words, for the assistant and the printed guide."""
    g = gates(key)
    parts = " → ".join(s["label"] + (f" ({s['who']})" if s.get("who") else "") for s in steps(key))
    pay = ("before the doctor and before each service" if g["pay_before_consult"] and g["pay_before_services"]
           else "before the doctor" if g["pay_before_consult"] else "before each service" if g["pay_before_services"]
           else "once, at the end")
    return f"{PROCESSES[key]['name']}: {parts}. Private patients pay {pay}."


def listing() -> Dict[str, Any]:
    rows = _rows()
    return {
        "catalog": [{"type": t, **c} for t, c in CATALOG.items()],
        "processes": [{"key": k, **p, "steps": steps(k), "gates": gates(k), "changed": k in rows,
                       "default": [dict(s) for s in DEFAULTS[k]], "summary": describe(k)} for k, p in PROCESSES.items()],
    }
