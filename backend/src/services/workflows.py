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
setting. A built-in workflow with no saved steps runs as Royan does (DEFAULTS).

Parts (30 Dec 2026). A workflow is made of parts, the small workflows inside it ("Arrival", "Seeing the doctor"...): a
run of steps that share a part name, or another whole workflow used as a part (a step {"type": "link", "link": key}),
whose steps are read live from it. Each step needs some things done before it and gives some to the steps after it
(CONTRACTS, plus what the hospital adds on a step: "needs"/"gives"). A workflow is refused if a step needs a thing that
only a later step gives; a thing nobody in the workflow gives comes in from before it starts. Changing a small workflow
re-checks every workflow it is a part of, and is refused if it would break one."""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from typing import Any, Dict, List, Optional, Tuple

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

# The things a step can need done before it, or give to the steps after it. A hospital can add its own on any step
# (plain words, e.g. "Consent signed").
FACTS: Dict[str, str] = {
    "registered": "Patient registered", "triaged": "Vital signs taken", "paid": "Payment made",
    "seen": "Seen by a doctor", "orders": "Tests, drugs or procedures ordered", "drugs_checked": "Drugs checked by the pharmacy",
    "services_done": "Tests and treatment done", "results": "Results released", "reviewed": "Results reviewed",
    "closed": "Visit closed", "admit_ordered": "Decision to admit", "bed": "Bed assigned", "on_ward": "Received on the ward",
    "ward_care": "Cared for on the ward", "discharge_ordered": "Decision to discharge", "summary": "Discharge summary written",
    "take_home": "Take-home drugs given", "ready": "Ready to go home", "left": "Patient has left",
}
CONTRACTS: Dict[str, Tuple[List[str], List[str]]] = {
    "register": ([], ["registered"]), "vitals": (["registered"], ["triaged"]), "pay": (["registered"], ["paid"]),
    "consult": (["registered"], ["seen", "orders"]), "pharmacy_check": (["orders"], ["drugs_checked"]),
    "services": (["orders"], ["services_done"]), "results": (["services_done"], ["results"]),
    "review": (["services_done"], ["reviewed"]), "checkout": (["registered"], ["closed"]),
    "admit_decision": (["seen"], ["admit_ordered"]), "bed": (["admit_ordered"], ["bed"]), "admitted": (["bed"], ["on_ward"]),
    "ward_care": (["on_ward"], ["ward_care"]), "discharge_decision": (["ward_care"], ["discharge_ordered"]),
    "summary": (["discharge_ordered"], ["summary"]), "take_home": (["discharge_ordered"], ["take_home"]),
    "nurse_confirm": (["discharge_ordered"], ["ready"]), "leave": (["discharge_ordered"], ["left"]),
}
MAX_FACTS = 5
MAX_DEPTH = 3

_GUIDE_PAY = "Guidance only: Roy shows where the payment is taken, but does not hold anyone for it in this workflow."

# For each built-in workflow: the steps it can have and the rules its order must keep. `enforced` are the step types
# whose position changes what Roy does; `does` overrides a step's description for this workflow.
PROCESSES: Dict[str, Dict[str, Any]] = {
    "outpatient_visit": {
        "name": "Outpatient visit", "group": "Patient visits", "keywords": "outpatient visit, opd visit, when do patients pay, pay first, patient flow",
        "about": "From the front desk to going home, for a patient who sees a doctor and is not admitted.",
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
        "name": "Walk-in lab or scan", "group": "Patient visits", "keywords": "walk-in, walk in, lab only, scan only",
        "about": "A patient who comes only for a test or a scan, without seeing a doctor here.",
        "types": ["register", "pay", "services", "results", "checkout", "custom"],
        "required": ["register", "services"], "first": "register", "last": "checkout",
        "order": [["services", "results", "The result is released after the test is done."]],
        "enforced": ["pay"], "contracts": {"services": (["registered"], ["services_done"])},
        "does": {"pay": "Before Services, the test or scan is paid before it is done; after Services, it is done first and paid "
                        "after. HMO patients are never held.",
                 "services": "The sample is taken or the scan is done."},
    },
    "admission": {
        "name": "Admission", "group": "Inpatients", "keywords": "admission, admit, admitted, deposit, bed",
        "about": "From the doctor's decision to admit to care on the ward.",
        "types": ["admit_decision", "pay", "bed", "admitted", "vitals", "ward_care", "custom"],
        "required": ["admit_decision", "ward_care"], "first": "admit_decision", "last": "ward_care",
        "order": [["bed", "admitted", "The patient is received on the ward after a bed is assigned."]],
        "enforced": [], "does": {"pay": _GUIDE_PAY},
    },
    "discharge": {
        "name": "Discharge", "group": "Inpatients", "keywords": "discharge, discharged, going home, discharge summary",
        "about": "From the doctor's decision to discharge to the patient leaving and the bed being freed.",
        "types": ["discharge_decision", "summary", "take_home", "nurse_confirm", "pay", "leave", "custom"],
        "required": ["discharge_decision", "leave"], "first": "discharge_decision", "last": "leave",
        "order": [],
        "enforced": [], "does": {"pay": _GUIDE_PAY},
    },
    "inpatient_stay": {
        "name": "Inpatient stay", "group": "Inpatients", "keywords": "inpatient stay, whole stay, admission to discharge",
        "about": "The whole stay, made of two parts: the Admission and the Discharge workflows. Change either and this one follows.",
        "types": ["custom"], "required": [], "first": None, "last": None, "order": [], "enforced": [], "does": {"pay": _GUIDE_PAY},
    },
}

# The steps every workflow can use as they are; a workflow can also use any other workflow's steps (the Workflow page
# offers them all, grouped by the workflow they come from).
SHARED = ["register", "vitals", "pay", "consult", "services", "results", "review", "checkout", "custom"]
CUSTOM_RULES: Dict[str, Any] = {"name": "", "about": "", "group": "", "keywords": "", "types": list(SHARED), "required": [], "first": None, "last": None, "order": [],
                                "enforced": [], "does": {"pay": _GUIDE_PAY}}
MAX_CUSTOM = 50


def _s(t: str, label: Optional[str] = None, who: Optional[str] = None, sid: Optional[str] = None, part: str = "") -> Dict[str, Any]:
    c = CATALOG[t]
    out = {"id": sid or t, "type": t, "label": label or c["label"], "who": who or c["who"], "note": ""}
    if part:
        out["part"] = part
    return out


def _link(key: str, sid: str) -> Dict[str, Any]:
    return {"id": sid, "type": "link", "link": key, "label": PROCESSES[key]["name"], "who": "", "note": ""}


# Royan Hospital's ways of working (finance meeting 10 Oct 2026; training 2 Dec 2026; pharmacy first 22 Dec 2026).
DEFAULTS: Dict[str, List[Dict[str, Any]]] = {
    "outpatient_visit": [
        _s("register", part="Arrival"), _s("vitals", part="Arrival"),
        _s("pay", "Pay for the consultation", sid="pay_consult", part="Seeing the doctor"), _s("consult", part="Seeing the doctor"),
        _s("pharmacy_check", part="Tests and treatment"), _s("pay", "Pay for tests and drugs", sid="pay_services", part="Tests and treatment"),
        _s("services", part="Tests and treatment"), _s("review", part="Going home"), _s("checkout", part="Going home"),
    ],
    "walk_in_test": [
        _s("register", "Registration or walk-in", part="Arrival"), _s("pay", "Pay for the test or scan", part="Arrival"),
        _s("services", "Sample taken or scan done", part="The test"), _s("results", part="The test"),
        _s("checkout", "Result collected", "Front desk", part="Going home"),
    ],
    "admission": [
        _s("admit_decision", part="Decision"), _s("bed", part="Bed and deposit"), _s("pay", "Deposit paid", sid="deposit", part="Bed and deposit"),
        _s("admitted", part="On the ward"), _s("ward_care", part="On the ward"),
    ],
    "discharge": [
        _s("discharge_decision", part="Decision and summary"), _s("summary", part="Decision and summary"),
        _s("take_home", part="Drugs and bill"), _s("pay", "Bill settled", part="Drugs and bill"),
        _s("nurse_confirm", part="Leaving"), _s("leave", part="Leaving"),
    ],
    "inpatient_stay": [_link("admission", "admission"), _link("discharge", "discharge")],
}


def _register_library() -> None:
    """The workflows Roy ships beyond the four above (workflow_library.FLOWS), with their own steps."""
    from src.services.workflow_library import FLOWS
    for key, name_, group, about, keywords, default, extra in FLOWS:
        types: List[str] = []
        steps_: List[Dict[str, Any]] = []
        for i, (local, label, who, does) in enumerate(list(default) + list(extra)):
            t = local if local in CATALOG and local in SHARED else f"{key}_{local}"
            if t not in CATALOG:
                CATALOG[t] = {"label": label, "who": who, "repeat": False, "does": does, "home": key}
            if t not in types:
                types.append(t)
            if i < len(default):
                steps_.append({"id": t, "type": t, "label": label, "who": who, "note": ""})
        first, last = steps_[0]["type"], steps_[-1]["type"]
        # a common step's description for this workflow; a payment here is guidance, never a hold
        does_over = {lt: d for lt, _l, _w, d in list(default) + list(extra) if lt in SHARED}
        if "pay" in does_over:
            does_over["pay"] = f"{does_over['pay']} {_GUIDE_PAY}"
        PROCESSES[key] = {
            "name": name_, "group": group, "about": about, "keywords": keywords, "types": types + ["custom"],
            "required": [first, last] if first != last else [first], "first": first if first not in ("pay", "custom") else None,
            "last": last if last not in ("pay", "custom") else None, "order": [], "enforced": [],
            "does": {"pay": _GUIDE_PAY, **does_over},
        }
        DEFAULTS[key] = steps_


for _t in CATALOG:
    CATALOG[_t].setdefault("home", None)
_register_library()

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


def raw_steps(key: str) -> List[Dict[str, Any]]:
    """The steps as saved: a part that is another workflow is one step {"type": "link"}."""
    saved = _row_steps(_rows().get(key))
    return [dict(s) for s in (saved or DEFAULTS.get(key) or [])]


def steps(key: str = "outpatient_visit") -> List[Dict[str, Any]]:
    """The steps as they run: each part that is another workflow replaced by that workflow's steps."""
    raw = raw_steps(key)
    try:
        return _expand(key, raw, {}, {key})
    except WorkflowError:
        return [s for s in raw if s.get("type") != "link"]


def _expand(key: str, raw: List[Dict[str, Any]], over: Dict[str, List[Dict[str, Any]]], seen: set, depth: int = 0) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for s in raw:
        if s.get("type") != "link":
            out.append({**s, "src": key})
            continue
        t = str(s.get("link") or "")
        if not exists(t):
            raise WorkflowError(f"The part {s.get('label') or t} is a workflow that no longer exists: remove it.")
        if t in seen:
            raise WorkflowError(f"{name(t)} would end up inside itself: a workflow cannot be a part of itself.")
        if depth >= MAX_DEPTH:
            raise WorkflowError(f"Parts can sit inside each other {MAX_DEPTH} deep at most.")
        for x in _expand(t, over[t] if t in over else raw_steps(t), over, seen | {t}, depth + 1):
            out.append({**x, "id": f"{s['id']}.{x['id']}", "part": name(t), "within": x.get("part") or "", "from": t, "link_id": s["id"]})
    return out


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


def _fact(v: Any) -> str:
    t = _clean_text(v, 40)
    low = t.lower()
    return next((k for k, lab in FACTS.items() if low in (k, lab.lower())), t)


def _fk(f: str) -> str:
    return f if f in FACTS else f.lower()


def fact_label(f: str) -> str:
    return FACTS.get(f, f)


def _facts(v: Any) -> List[str]:
    out: List[str] = []
    for x in (v if isinstance(v, list) else [])[:MAX_FACTS]:
        f = _fact(x)
        if f and _fk(f) not in {_fk(y) for y in out}:
            out.append(f)
    return out


def contract(s: Dict[str, Any]) -> Tuple[List[str], List[str]]:
    """What a step needs and gives: its kind's, in the workflow it comes from, and what the hospital added on it."""
    base = ((PROCESSES.get(s.get("src") or "") or {}).get("contracts") or {}).get(s["type"]) or CONTRACTS.get(s["type"]) or ([], [])
    needs = list(base[0]) + [f for f in s.get("needs") or [] if _fk(f) not in {_fk(x) for x in base[0]}]
    gives = list(base[1]) + [f for f in s.get("gives") or [] if _fk(f) not in {_fk(x) for x in base[1]}]
    return needs, gives


def _clean(key: str, raw: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not isinstance(raw, list) or not raw or len(raw) > 30:
        raise WorkflowError("A workflow has 1 to 30 steps.")
    clean, seen_ids = [], set()
    for s in raw:
        s = s if isinstance(s, dict) else {}
        t = str(s.get("type") or "")
        if t != "link" and t not in CATALOG:
            raise WorkflowError(f"Unknown step: {t or '(blank)'}.")
        sid = re.sub(r"[^a-z0-9_]", "", str(s.get("id") or "").lower())[:40] or f"{t}_{uuid.uuid4().hex[:6]}"
        while sid in seen_ids:
            sid = f"{t}_{uuid.uuid4().hex[:6]}"
        seen_ids.add(sid)
        if t == "link":
            target = str(s.get("link") or "")
            if not exists(target):
                raise WorkflowError("A part is a workflow that does not exist.")
            if target == key:
                raise WorkflowError("A workflow cannot be a part of itself.")
            clean.append({"id": sid, "type": "link", "link": target, "label": name(target), "who": "", "note": ""})
            continue
        label = _clean_text(s.get("label") or CATALOG[t]["label"], 60)
        if not label:
            raise WorkflowError("Every step needs a name.")
        item = {"id": sid, "type": t, "label": label, "who": _clean_text(s.get("who"), 60), "note": _clean_text(s.get("note"), 300)}
        part = _clean_text(s.get("part"), 40)
        if part:
            item["part"] = part
        for k in ("needs", "gives"):
            if _facts(s.get(k)):
                item[k] = _facts(s.get(k))
        clean.append(item)
    return clean


def _rule_problem(types: List[str], r: Dict[str, Any]) -> str:
    for t in dict.fromkeys(list(r["required"]) + types):
        n = types.count(t)
        if t in r["required"] and n == 0:
            return f"The workflow needs the step {CATALOG[t]['label']}."
        if not CATALOG[t]["repeat"] and n > 1:
            return f"{CATALOG[t]['label']} can be in the workflow only once."
    if r["first"] and types[0] != r["first"]:
        return f"{CATALOG[r['first']]['label']} is always the first step."
    if r["last"] and r["last"] in types and types.index(r["last"]) != len(types) - 1:
        return f"{CATALOG[r['last']]['label']} is always the last step."
    for a, b, why in r["order"]:
        if a in types and b in types and types.index(b) < types.index(a):
            return why
    for a, b in zip(types, types[1:]):
        if a == b == "pay":
            return "Two payments in a row are one payment: remove one."
    return ""


def _fact_out(f: str, **k: Any) -> Dict[str, Any]:
    return {"fact": f, "label": fact_label(f), **k}


def analyse(key: str, clean: List[Dict[str, Any]], over: Optional[Dict[str, List[Dict[str, Any]]]] = None) -> Dict[str, Any]:
    """The workflow as it would run: its parts, what each needs and gives, and the problems in the order (first first)."""
    flat = _expand(key, clean, over or {}, {key})
    if not flat:
        raise WorkflowError("A workflow needs at least one step.")
    if len(flat) > 80:
        raise WorkflowError("With its parts, a workflow has 80 steps at most.")
    # the parts: runs of steps of one part name, or one workflow used as a part
    runs: List[Dict[str, Any]] = []
    for i, s in enumerate(flat):
        rk = f"@{s['link_id']}" if s.get("link_id") else f"#{s.get('part') or ''}"
        if not runs or runs[-1]["rk"] != rk:
            runs.append({"rk": rk, "name": s.get("part") or "", "link": s.get("from") if s.get("link_id") else None,
                         "link_id": s.get("link_id"), "start": i, "steps": []})
        runs[-1]["steps"].append(s)
    part_of = [ri for ri, r in enumerate(runs) for _ in r["steps"]]
    problems: List[str] = []
    seen_named: Dict[str, int] = {}
    for r in runs:
        if r["rk"].startswith("#") and r["name"]:
            if r["name"].lower() in seen_named:
                problems.append(f"The part {r['name']} is in two places: keep its steps together.")
            seen_named[r["name"].lower()] = 1
    cons = [contract(s) for s in flat]
    givers: Dict[str, List[int]] = {}
    for i, (_n, g) in enumerate(cons):
        for f in g:
            givers.setdefault(_fk(f), []).append(i)
    parts_out, starts, starts_seen = [], [], set()
    for ri, r in enumerate(runs):
        needs, gives, nseen, gseen = [], [], set(), set()
        for j, s in enumerate(r["steps"]):
            i = r["start"] + j
            for f in cons[i][0]:
                fk = _fk(f)
                before = [g for g in givers.get(fk, []) if g < i]
                later = [g for g in givers.get(fk, []) if g > i]
                if before and before[-1] >= r["start"]:
                    continue                                  # given inside this part
                if fk in nseen:
                    continue
                nseen.add(fk)
                if before:
                    needs.append(_fact_out(f, state="earlier", by=runs[part_of[before[-1]]]["name"] or flat[before[-1]]["label"]))
                elif later:
                    g = flat[later[0]]
                    where = f" (in the part {runs[part_of[later[0]]]['name']})" if part_of[later[0]] != ri and runs[part_of[later[0]]]["name"] else ""
                    problems.append(f'{s["label"]} needs "{fact_label(f)}", which {g["label"]}{where} gives, but {g["label"]} comes after it.')
                    needs.append(_fact_out(f, state="later", by=runs[part_of[later[0]]]["name"] or g["label"]))
                else:
                    needs.append(_fact_out(f, state="before", by=""))
                    if fk not in starts_seen:
                        starts_seen.add(fk)
                        starts.append(_fact_out(f))
            for f in cons[i][1]:
                if _fk(f) not in gseen:
                    gseen.add(_fk(f))
                    gives.append(_fact_out(f))
        parts_out.append({"name": r["name"], "link": r["link"], "link_id": r["link_id"], "needs": needs, "gives": gives,
                          "steps": [{k: v for k, v in s.items() if k != "src"} for s in r["steps"]]})
    all_gives = list({_fk(f): _fact_out(f) for _n, g in cons for f in g}.values())
    return {"flat": flat, "parts": parts_out, "starts_with": starts, "gives": all_gives, "problems": problems}


def validate(key: str, raw: List[Dict[str, Any]], r: Optional[Dict[str, Any]] = None,
             over: Optional[Dict[str, List[Dict[str, Any]]]] = None) -> List[Dict[str, Any]]:
    """The steps cleaned, or WorkflowError with the first thing that does not make sense, in plain words."""
    r = r or rules(key)
    clean = _clean(key, raw)
    a = analyse(key, clean, over)
    problem = _rule_problem([s["type"] for s in a["flat"]], r) or (a["problems"][0] if a["problems"] else "")
    if problem:
        raise WorkflowError(problem)
    return clean


def used_in(key: str) -> List[str]:
    """The workflows that have this one as a part, directly or inside another part."""
    links = {k: {s.get("link") for s in raw_steps(k) if s.get("type") == "link"} for k in all_keys()}
    out: List[str] = []
    todo = [key]
    while todo:
        t = todo.pop()
        for k, ls in links.items():
            if t in ls and k != key and k not in out:
                out.append(k)
                todo.append(k)
    return out


def _keeps_users(key: str, new: List[Dict[str, Any]]) -> None:
    for u in used_in(key):
        try:
            validate(u, raw_steps(u), over={key: new})
        except WorkflowError as e:
            raise WorkflowError(f"This change would break {name(u)}, which has {name(key)} as a part: {e}")


def check(key: str, raw: List[Dict[str, Any]]) -> Dict[str, Any]:
    """What the Workflow page shows as the steps are moved, before anything is saved: the parts, what each needs and
    gives, and whether the workflow (and every workflow it is a part of) still makes sense."""
    problem = ""
    try:
        clean = validate(key, raw)
        _keeps_users(key, clean)
    except WorkflowError as e:
        problem = str(e)
    try:
        a = analyse(key, _clean(key, raw))
    except WorkflowError as e:
        return {"ok": False, "problem": problem or str(e), "parts": [], "starts_with": [], "gives": [], "gates": {}}
    return {"ok": not problem, "problem": problem, "parts": a["parts"], "starts_with": a["starts_with"], "gives": a["gives"],
            "gates": _gates_of(key, [s["type"] for s in a["flat"]])}


def save(conn, key: str, raw: List[Dict[str, Any]], who: str, new_name: Optional[str] = None,
         about: Optional[str] = None) -> List[Dict[str, Any]]:
    from src.fin.db import ex
    clean = validate(key, raw)
    _keeps_users(key, clean)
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


def create(conn, new_name: str, about: str, copy_from: Optional[str], who: str,
           steps_: Optional[List[Dict[str, Any]]] = None) -> str:
    """A workflow of the hospital's own: blank (a first and a last step to rename), a copy of another one, or the
    steps given (a part of another workflow made a workflow of its own, to use in others)."""
    from src.fin.db import ex, q1
    nm = _clean_text(new_name, 60)
    if not nm:
        raise WorkflowError("A workflow needs a name.")
    clear_cache()
    if _name_taken(nm):
        raise WorkflowError(f"There is already a workflow called {nm}.")
    if sum(1 for r in _rows().values() if isinstance(r, dict) and r.get("kind") == "custom") >= MAX_CUSTOM:
        raise WorkflowError(f"A hospital can have up to {MAX_CUSTOM} workflows of its own.")
    if steps_:
        start = [{k: v for k, v in s.items() if k != "part"} for s in steps_ if isinstance(s, dict)]
    elif copy_from:
        if not exists(copy_from):
            raise WorkflowError("There is no such workflow to copy.")
        start = raw_steps(copy_from)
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
    users = used_in(key)
    if users:
        raise WorkflowError(f"{name(key)} is a part of {', '.join(name(u) for u in users)}: take it out there first.")
    ex(conn, "DELETE FROM royan_workflows WHERE key = %s AND kind = 'custom'", (key,))
    clear_cache()


def reset(conn, key: str) -> None:
    from src.fin.db import ex
    if key not in PROCESSES:
        raise WorkflowError("Only a built-in workflow has a default to go back to.")
    _keeps_users(key, DEFAULTS[key])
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


def _rules_for(r: Dict[str, Any]) -> Dict[str, Any]:
    return {k: r[k] for k in ("required", "first", "last", "order")}


def _home_name(t: str) -> str:
    home = CATALOG[t].get("home")
    if home in PROCESSES:
        return PROCESSES[home]["name"]
    for k, p in PROCESSES.items():
        if t in p["types"] and t not in SHARED:
            return p["name"]
    return "Common steps"


def catalog() -> List[Dict[str, Any]]:
    """Every step any workflow can use: the common ones, then each workflow's own, named by the workflow they come from."""
    return [{"type": t, "label": c["label"], "who": c["who"], "repeat": c["repeat"], "does": c["does"],
             "needs": [fact_label(f) for f in CONTRACTS.get(t, ([], []))[0]], "gives": [fact_label(f) for f in CONTRACTS.get(t, ([], []))[1]],
             "source": "Common steps" if t in SHARED else _home_name(t),
             "group": "" if t in SHARED else next((p.get("group", "") for k, p in PROCESSES.items() if t in p["types"]), "")}
            for t, c in CATALOG.items()]


def _entry(k: str, p: Dict[str, Any], kind: str, rows: Dict[str, Any], row: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    custom = kind == "custom"
    return {"key": k, "kind": kind, "name": (row or {}).get("name") or p.get("name") or k, "about": (row or {}).get("about") or p.get("about") or "",
            "group": "" if custom else p.get("group", ""), "keywords": p.get("keywords", ""),
            "steps": raw_steps(k), "gates": gates(k), "changed": custom or _row_steps(rows.get(k)) is not None,
            "default": [] if custom else [dict(s) for s in DEFAULTS[k]], "enforced": bool(p["enforced"]),
            "summary": describe(k), "home": [t for t in p["types"]], "does": dict(p["does"]),
            "enforced_types": list(p["enforced"]), "rules": _rules_for(p), "check": check(k, raw_steps(k)),
            "used_in": [{"key": u, "name": name(u)} for u in used_in(k)],
            "contracts": {t: [[fact_label(f) for f in c[0]], [fact_label(f) for f in c[1]]] for t, c in (p.get("contracts") or {}).items()}}


def listing() -> Dict[str, Any]:
    from src.services.workflow_library import GROUPS
    rows = _rows()
    out = [_entry(k, p, "built_in", rows) for k, p in PROCESSES.items() if k in DEFAULTS]
    out += [_entry(k, CUSTOM_RULES, "custom", rows, r) for k, r in rows.items() if isinstance(r, dict) and r.get("kind") == "custom"]
    order = {g: i for i, g in enumerate(GROUPS)}
    out.sort(key=lambda e: (e["kind"] == "custom", order.get(e["group"], 99)))
    own = {f for p in out for s in p["steps"] for k in ("needs", "gives") for f in s.get(k) or [] if f not in FACTS}
    return {"processes": out, "catalog": catalog(), "groups": GROUPS, "facts": list(FACTS.values()) + sorted(own, key=str.lower)}


def mentioned(question: str) -> List[str]:
    """The workflows a question names, by name or keyword phrase, best match first."""
    q = " " + " ".join(re.sub(r"[^a-z0-9 ]+", " ", (question or "").lower()).split()) + " "
    scored = []
    for k in all_keys():
        p = PROCESSES.get(k) or {}
        has = lambda ph: f" {' '.join(re.sub(r'[^a-z0-9 ]+', ' ', ph.lower()).split())} " in q
        # a longer phrase says more, and the workflow's own name counts double: "day surgery" is the hospital's Day surgery before the theatre's Surgery
        hits = 2 * len(name(k).split()) * has(name(k)) + sum(len(x.split()) for x in (p.get("keywords") or "").split(",") if x.strip() and has(x))
        if hits:
            scored.append((-hits, k))
    return [k for _, k in sorted(scored)]


def all_keys() -> List[str]:
    return [k for k in PROCESSES if k in DEFAULTS] + [k for k, r in _rows().items() if isinstance(r, dict) and r.get("kind") == "custom"]
