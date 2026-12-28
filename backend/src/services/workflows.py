"""The hospital's workflows as steps (the Workflow page; Settings › Processes before, 28 Dec 2026).

A workflow is an ordered list of steps an admin can move, add, rename or remove. The product ships some (PROCESSES);
a hospital adds its own (kind 'custom'). Some steps of the built-in ones change what Roy does, by where they stand:

  Outpatient visit
    pay            before Consultation: the patient pays before seeing the doctor (and before a results review);
                   between Consultation and Services: the patient pays before each test, scan, drug or procedure;
                   after Services only: the patient is served first and pays once at the end.
    pharmacy_check present: a private outpatient's drugs go to the pharmacy to be checked before the cashier.
  Walk-in test (a lab or scan visit with no doctor, royan_encounters.visit_purpose 'lab' / 'scan')
    pay            before Services: the test or scan is paid before it is done; after: done first, paid after.

Admission, discharge and the hospital's own workflows show the way of working to staff and to the assistant; Roy does
not hold anyone at their steps. A step that must make Roy do something new is a feature the product team builds once,
switched on only where it is needed. Who pays first (every private patient, or all but HMO) stays the pay-first
setting. A built-in workflow with no saved steps runs as Royan does (DEFAULTS)."""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

CATALOG: Dict[str, Dict[str, Any]] = {
    "register": {"label": "Registration", "who": "Front desk", "repeat": False,
                 "does": "The patient is registered or found, and the visit is opened."},
    "vitals": {"label": "Vitals and triage", "who": "Nurse", "repeat": False,
               "does": "The nurse takes the vital signs and decides how urgent the patient is."},
    "pay": {"label": "Payment", "who": "Cashier", "repeat": True,
            "does": "The patient pays at the cashier."},
    "consult": {"label": "Consultation", "who": "Doctor", "repeat": False,
                "does": "The doctor sees the patient and orders tests, scans, drugs or a procedure."},
    "pharmacy_check": {"label": "Pharmacy check", "who": "Pharmacist", "repeat": False,
                       "does": "A private outpatient's drugs go to the pharmacy first: stock, strength, quantity and price are "
                               "checked, then the drugs go to the cashier on one bill. Must come after Consultation and before Services."},
    "services": {"label": "Services", "who": "Lab, imaging, pharmacy, theatre", "repeat": False,
                 "does": "What was ordered is done: samples, scans, drugs given, procedures."},
    "results": {"label": "Results released", "who": "Lab or imaging", "repeat": False,
                "does": "The result is checked and released to the patient, or to the doctor who sent them."},
    "review": {"label": "Results review", "who": "Doctor", "repeat": False,
               "does": "The patient comes back with the results; the doctor reviews them."},
    "checkout": {"label": "Visit closed", "who": "Doctor or front desk", "repeat": False,
                 "does": "The visit is closed and the patient goes home."},
    "admit_decision": {"label": "Decision to admit", "who": "Doctor", "repeat": False,
                       "does": "The doctor decides the patient is to be admitted, and to which ward."},
    "bed": {"label": "Bed assigned", "who": "Ward or front desk", "repeat": False,
            "does": "A bed is chosen on the ward; the patient's running bill starts."},
    "admitted": {"label": "Received on the ward", "who": "Nurse", "repeat": False,
                 "does": "The ward nurse receives the patient, takes vital signs and starts the nursing notes."},
    "ward_care": {"label": "Care on the ward", "who": "Nurses and doctors", "repeat": False,
                  "does": "Ward rounds, drugs on the chart, tests and procedures, all on the running bill."},
    "discharge_decision": {"label": "Decision to discharge", "who": "Doctor", "repeat": False,
                           "does": "The doctor decides the patient can go home."},
    "summary": {"label": "Discharge summary", "who": "Doctor", "repeat": False,
                "does": "The doctor writes the discharge summary: diagnosis, treatment, follow-up."},
    "take_home": {"label": "Take-home drugs", "who": "Pharmacy", "repeat": False,
                  "does": "The drugs to take home are prescribed and given."},
    "nurse_confirm": {"label": "Nurse confirms", "who": "Nurse", "repeat": False,
                      "does": "The nurse checks the patient is ready to go: drugs, instructions, belongings."},
    "leave": {"label": "Patient leaves", "who": "Ward", "repeat": False,
              "does": "The patient leaves and the bed is freed for the next patient."},
    "custom": {"label": "Custom step", "who": "", "repeat": True,
               "does": "A step of this hospital's own. It shows staff and the assistant the way of working; Roy does not hold anyone at it."},
}

_GUIDE_PAY = "Guidance only: Roy shows where the payment is taken, but does not hold anyone for it in this workflow."

# For each built-in workflow: the steps it can have and the rules its order must keep. `enforced` are the step types
# whose position changes what Roy does; `does` overrides a step's description for this workflow.
PROCESSES: Dict[str, Dict[str, Any]] = {
    "outpatient_visit": {
        "name": "Outpatient visit", "about": "From the front desk to going home, for a patient who sees a doctor and is not admitted.",
        "types": ["register", "vitals", "pay", "consult", "pharmacy_check", "services", "review", "checkout", "custom"],
        "required": ["register", "consult", "services"], "first": "register", "last": "checkout",
        "order": [["consult", "services", "Services come after Consultation: the doctor orders them."],
                  ["consult", "pharmacy_check", "The pharmacy check comes after Consultation and before Services."],
                  ["pharmacy_check", "services", "The pharmacy check comes after Consultation and before Services."],
                  ["services", "review", "The results review comes after Services."]],
        "enforced": ["pay", "pharmacy_check"],
        "does": {"pay": "Where it stands decides when the patient pays: before Consultation, the doctor sees them once the "
                        "consultation is paid; between Consultation and Services, each test, scan or drug is paid before it is "
                        "given; after Services only, the patient pays once at the end. Emergencies, HMO and admitted patients are never held.",
                 "register": "The patient is registered or found, and the visit is opened. Always the first step."},
    },
    "walk_in_test": {
        "name": "Walk-in lab or scan", "about": "A patient who comes only for a test or a scan, without seeing a doctor here.",
        "types": ["register", "pay", "services", "results", "checkout", "custom"],
        "required": ["register", "services"], "first": "register", "last": "checkout",
        "order": [["services", "results", "The result is released after the test is done."]],
        "enforced": ["pay"],
        "does": {"pay": "Before Services, the test or scan is paid before it is done; after Services, it is done first and paid "
                        "after. HMO patients are never held.",
                 "services": "The sample is taken or the scan is done."},
    },
    "admission": {
        "name": "Admission", "about": "From the doctor's decision to admit to care on the ward.",
        "types": ["admit_decision", "pay", "bed", "admitted", "vitals", "ward_care", "custom"],
        "required": ["admit_decision", "ward_care"], "first": "admit_decision", "last": "ward_care",
        "order": [["bed", "admitted", "The patient is received on the ward after a bed is assigned."]],
        "enforced": [], "does": {"pay": _GUIDE_PAY},
    },
    "discharge": {
        "name": "Discharge", "about": "From the doctor's decision to discharge to the patient leaving and the bed being freed.",
        "types": ["discharge_decision", "summary", "take_home", "nurse_confirm", "pay", "leave", "custom"],
        "required": ["discharge_decision", "leave"], "first": "discharge_decision", "last": "leave",
        "order": [],
        "enforced": [], "does": {"pay": _GUIDE_PAY},
    },
}

CUSTOM_RULES: Dict[str, Any] = {"types": [t for t in CATALOG], "required": [], "first": None, "last": None, "order": [],
                                "enforced": [], "does": {"pay": _GUIDE_PAY}}
MAX_CUSTOM = 50


def _s(t: str, label: Optional[str] = None, who: Optional[str] = None, sid: Optional[str] = None) -> Dict[str, Any]:
    c = CATALOG[t]
    return {"id": sid or t, "type": t, "label": label or c["label"], "who": who or c["who"], "note": ""}


# Royan Hospital's ways of working (finance meeting 10 Oct 2026; training 2 Dec 2026; pharmacy first 22 Dec 2026).
DEFAULTS: Dict[str, List[Dict[str, Any]]] = {
    "outpatient_visit": [
        _s("register"), _s("vitals"), _s("pay", "Pay for the consultation", sid="pay_consult"),
        _s("consult"), _s("pharmacy_check"), _s("pay", "Pay for tests and drugs", sid="pay_services"),
        _s("services"), _s("review"), _s("checkout"),
    ],
    "walk_in_test": [
        _s("register", "Registration or walk-in"), _s("pay", "Pay for the test or scan"),
        _s("services", "Sample taken or scan done"), _s("results"), _s("checkout", "Result collected", "Front desk"),
    ],
    "admission": [
        _s("admit_decision"), _s("bed"), _s("pay", "Deposit paid", sid="deposit"), _s("admitted"), _s("ward_care"),
    ],
    "discharge": [
        _s("discharge_decision"), _s("summary"), _s("take_home"), _s("pay", "Bill settled"), _s("nurse_confirm"), _s("leave"),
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


def _rows() -> Dict[str, Any]:
    with _lock:
        if _cache["rows"] is not None and time.monotonic() - _cache["at"] < _TTL:
            return _cache["rows"]
    from src.fin.db import q, tx
    try:
        with tx() as conn:
            rows = {r["key"]: dict(r) for r in q(conn, "SELECT key, steps, kind, name, about FROM royan_workflows ORDER BY created_at, key")}
    except Exception:
        rows = {}
    with _lock:
        _cache.update(at=time.monotonic(), rows=rows)
    return rows


def _row_steps(row: Any) -> Optional[List[Dict[str, Any]]]:
    s = row.get("steps") if isinstance(row, dict) else row
    return s if isinstance(s, list) and s else None


def _custom(key: str) -> Optional[Dict[str, Any]]:
    row = _rows().get(key)
    return row if isinstance(row, dict) and row.get("kind") == "custom" else None


def exists(key: str) -> bool:
    return key in PROCESSES or _custom(key) is not None


def rules(key: str) -> Dict[str, Any]:
    if key in PROCESSES:
        return PROCESSES[key]
    if _custom(key):
        return CUSTOM_RULES
    raise WorkflowError("There is no such workflow.")


def name(key: str) -> str:
    if key in PROCESSES:
        return PROCESSES[key]["name"]
    return (_custom(key) or {}).get("name") or key


def steps(key: str = "outpatient_visit") -> List[Dict[str, Any]]:
    saved = _row_steps(_rows().get(key))
    return [dict(s) for s in (saved or DEFAULTS.get(key) or [])]


def _gates_of(key: str, types: List[str]) -> Dict[str, bool]:
    if key == "outpatient_visit":
        consult = types.index("consult") if "consult" in types else 0
        services = types.index("services") if "services" in types else len(types)
        return {
            "pay_before_consult": "pay" in types[:consult],
            "pay_before_services": "pay" in types[consult + 1:services],
            "pay_at_end": "pay" in types[services + 1:],
            "pharmacy_check": "pharmacy_check" in types,
        }
    if key == "walk_in_test":
        services = types.index("services") if "services" in types else len(types)
        return {"pay_before_services": "pay" in types[:services], "pay_at_end": "pay" in types[services + 1:]}
    return {}


def gates(key: str = "outpatient_visit") -> Dict[str, bool]:
    """What the steps make Roy do (built-in workflows with enforced steps; empty for the others)."""
    return _gates_of(key, [s["type"] for s in steps(key)])


def gate(name_: str, key: str = "outpatient_visit") -> bool:
    """One of gates(); if the steps cannot be read, as Royan runs."""
    try:
        return gates(key)[name_]
    except Exception:
        try:
            return _gates_of(key, [s["type"] for s in DEFAULTS[key]])[name_]
        except Exception:
            return name_ != "pay_at_end"


def _clean_text(v: Any, n: int) -> str:
    return " ".join(str(v or "").split())[:n]


def validate(key: str, raw: List[Dict[str, Any]], r: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    r = r or rules(key)
    if not isinstance(raw, list) or not raw or len(raw) > 30:
        raise WorkflowError("A workflow has 1 to 30 steps.")
    clean, seen_ids = [], set()
    for s in raw:
        t = str((s or {}).get("type") or "")
        if t not in CATALOG or t not in r["types"]:
            raise WorkflowError(f"Unknown step: {t or '(blank)'}.")
        label = _clean_text(s.get("label") or CATALOG[t]["label"], 60)
        if not label:
            raise WorkflowError("Every step needs a name.")
        sid = re.sub(r"[^a-z0-9_]", "", str(s.get("id") or "").lower())[:40] or f"{t}_{uuid.uuid4().hex[:6]}"
        while sid in seen_ids:
            sid = f"{t}_{uuid.uuid4().hex[:6]}"
        seen_ids.add(sid)
        clean.append({"id": sid, "type": t, "label": label, "who": _clean_text(s.get("who"), 60),
                      "note": _clean_text(s.get("note"), 300)})
    types = [s["type"] for s in clean]
    for t in r["types"]:
        n = types.count(t)
        if t in r["required"] and n == 0:
            raise WorkflowError(f"The workflow needs the step {CATALOG[t]['label']}.")
        if not CATALOG[t]["repeat"] and n > 1:
            raise WorkflowError(f"{CATALOG[t]['label']} can be in the workflow only once.")
    if r["first"] and types[0] != r["first"]:
        raise WorkflowError(f"{CATALOG[r['first']]['label']} is always the first step.")
    if r["last"] and r["last"] in types and types.index(r["last"]) != len(types) - 1:
        raise WorkflowError(f"{CATALOG[r['last']]['label']} is always the last step.")
    for a, b, why in r["order"]:
        if a in types and b in types and types.index(b) < types.index(a):
            raise WorkflowError(why)
    for a, b in zip(types, types[1:]):
        if a == b == "pay":
            raise WorkflowError("Two payments in a row are one payment: remove one.")
    return clean


def save(conn, key: str, raw: List[Dict[str, Any]], who: str, new_name: Optional[str] = None,
         about: Optional[str] = None) -> List[Dict[str, Any]]:
    from src.fin.db import ex
    clean = validate(key, raw)
    if key in PROCESSES:
        ex(conn, """INSERT INTO royan_workflows (key, steps, updated_by, updated_at) VALUES (%s, %s::jsonb, %s, now())
                    ON CONFLICT (key) DO UPDATE SET steps = EXCLUDED.steps, updated_by = EXCLUDED.updated_by, updated_at = now()""",
           (key, json.dumps(clean), who))
    else:
        nm = _clean_text(new_name, 60) if new_name is not None else None
        if new_name is not None and not nm:
            raise WorkflowError("A workflow needs a name.")
        if nm and _name_taken(nm, key):
            raise WorkflowError(f"There is already a workflow called {nm}.")
        ex(conn, """UPDATE royan_workflows SET steps = %s::jsonb, updated_by = %s, updated_at = now(),
                           name = COALESCE(%s, name), about = COALESCE(%s, about) WHERE key = %s AND kind = 'custom'""",
           (json.dumps(clean), who, nm, _clean_text(about, 300) if about is not None else None, key))
    clear_cache()
    return clean


def _name_taken(nm: str, except_key: Optional[str] = None) -> bool:
    low = nm.lower()
    if any(p["name"].lower() == low for p in PROCESSES.values()):
        return True
    return any(k != except_key and r.get("kind") == "custom" and (r.get("name") or "").lower() == low
               for k, r in _rows().items() if isinstance(r, dict))


def create(conn, new_name: str, about: str, copy_from: Optional[str], who: str) -> str:
    """A workflow of the hospital's own: blank (a first and a last step to rename), or a copy of another one."""
    from src.fin.db import ex, q1
    nm = _clean_text(new_name, 60)
    if not nm:
        raise WorkflowError("A workflow needs a name.")
    clear_cache()
    if _name_taken(nm):
        raise WorkflowError(f"There is already a workflow called {nm}.")
    if sum(1 for r in _rows().values() if isinstance(r, dict) and r.get("kind") == "custom") >= MAX_CUSTOM:
        raise WorkflowError(f"A hospital can have up to {MAX_CUSTOM} workflows of its own.")
    if copy_from:
        if not exists(copy_from):
            raise WorkflowError("There is no such workflow to copy.")
        start = steps(copy_from)
    else:
        start = [_s("custom", "First step", "", "first"), _s("custom", "Last step", "", "last")]
    clean = validate("", start, CUSTOM_RULES)
    base = "c_" + (re.sub(r"[^a-z0-9]+", "_", nm.lower()).strip("_")[:30] or "workflow")
    key, n = base, 2
    while key in PROCESSES or q1(conn, "SELECT 1 AS x FROM royan_workflows WHERE key = %s", (key,)):
        key, n = f"{base}_{n}", n + 1
    ex(conn, """INSERT INTO royan_workflows (key, steps, kind, name, about, updated_by, updated_at)
                VALUES (%s, %s::jsonb, 'custom', %s, %s, %s, now())""",
       (key, json.dumps(clean), nm, _clean_text(about, 300), who))
    clear_cache()
    return key


def delete(conn, key: str) -> None:
    from src.fin.db import ex
    if key in PROCESSES:
        raise WorkflowError("A built-in workflow cannot be deleted; put it back to the default instead.")
    if not _custom(key):
        raise WorkflowError("There is no such workflow.")
    ex(conn, "DELETE FROM royan_workflows WHERE key = %s AND kind = 'custom'", (key,))
    clear_cache()


def reset(conn, key: str) -> None:
    from src.fin.db import ex
    if key not in PROCESSES:
        raise WorkflowError("Only a built-in workflow has a default to go back to.")
    ex(conn, "DELETE FROM royan_workflows WHERE key = %s", (key,))
    clear_cache()


def describe(key: str = "outpatient_visit") -> str:
    """The workflow in words, for the assistant and the printed guide."""
    parts = " → ".join(s["label"] + (f" ({s['who']})" if s.get("who") else "") for s in steps(key))
    g = gates(key)
    if key == "outpatient_visit":
        pay = ("before the doctor and before each service" if g["pay_before_consult"] and g["pay_before_services"]
               else "before the doctor" if g["pay_before_consult"] else "before each service" if g["pay_before_services"]
               else "once, at the end")
        return f"{name(key)}: {parts}. Private patients pay {pay}."
    if key == "walk_in_test":
        pay = "before the test or scan is done" if g["pay_before_services"] else "after the test or scan is done"
        return f"{name(key)}: {parts}. Private patients pay {pay}."
    return f"{name(key)}: {parts}."


def _catalog_for(r: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [{"type": t, **CATALOG[t], "does": r["does"].get(t, CATALOG[t]["does"]),
             "required": t in r["required"], "enforced": t in r["enforced"]} for t in r["types"]]


def _rules_for(r: Dict[str, Any]) -> Dict[str, Any]:
    return {k: r[k] for k in ("required", "first", "last", "order")}


def listing() -> Dict[str, Any]:
    rows = _rows()
    out = [{"key": k, "kind": "built_in", "name": p["name"], "about": p["about"], "steps": steps(k), "gates": gates(k),
            "changed": _row_steps(rows.get(k)) is not None, "default": [dict(s) for s in DEFAULTS[k]],
            "enforced": bool(p["enforced"]), "summary": describe(k), "catalog": _catalog_for(p), "rules": _rules_for(p)}
           for k, p in PROCESSES.items() if k in DEFAULTS]
    out += [{"key": k, "kind": "custom", "name": r.get("name") or k, "about": r.get("about") or "", "steps": steps(k),
             "gates": {}, "changed": True, "default": [], "enforced": False, "summary": describe(k),
             "catalog": _catalog_for(CUSTOM_RULES), "rules": _rules_for(CUSTOM_RULES)}
            for k, r in rows.items() if isinstance(r, dict) and r.get("kind") == "custom"]
    return {"processes": out}


def all_keys() -> List[str]:
    return [k for k in PROCESSES if k in DEFAULTS] + [k for k, r in _rows().items() if isinstance(r, dict) and r.get("kind") == "custom"]
