"""A hospital's clinic templates (Specialist Clinics > Clinic templates, 28 Dec 2026).

A clinic template is what a specialist clinic's note asks: sections of fields (text, paragraphs, numbers with a unit and
a normal range, yes/no, one or several of a list, dates, a 0-10 scale, right/left/both), the usual tests and scans, the
common diagnoses with their ICD-10 codes and the usual follow-up. A hospital adds one from Roy's library
(services/clinic_library.py), copies one it has, or starts blank, and changes anything; a template from the library can
go back to the library's version. Notes already written keep what they recorded."""
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional

from src.services import clinic_library as lib

MAX_FIELDS = 150
_COLS = "id::text AS id, specialty, template_name, about, fields, default_order_sets, diagnoses, follow_up_weeks, source, active, created_at, updated_at"


class TemplateError(ValueError):
    pass


def _txt(v: Any, n: int) -> str:
    return " ".join(str(v or "").split())[:n]


def _num(v: Any) -> Optional[float]:
    if v in (None, ""):
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        raise TemplateError(f"Not a number: {v}.")


def clean_fields(raw: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw, list):
        raise TemplateError("The fields must be a list.")
    if len(raw) > MAX_FIELDS:
        raise TemplateError(f"A template has up to {MAX_FIELDS} fields.")
    out, seen = [], set()
    for f in raw:
        f = f if isinstance(f, dict) else {}
        kind = lib._ALIAS.get(str(f.get("type") or "text"), str(f.get("type") or "text"))
        if kind not in lib.TYPES:
            raise TemplateError(f"Unknown kind of field: {kind}.")
        label = _txt(f.get("label"), 80)
        if not label:
            raise TemplateError("Every field needs a name.")
        key = lib.slug(str(f.get("key") or "")) if f.get("key") else ("sec_" if kind == "section" else "") + lib.slug(label)
        base, n = key, 2
        while key in seen:
            key, n = f"{base}_{n}", n + 1
        seen.add(key)
        c: Dict[str, Any] = {"key": key, "label": label, "type": kind}
        if kind in ("choice", "multi"):
            opts = list(dict.fromkeys(_txt(o, 60) for o in (f.get("options") or []) if _txt(o, 60)))[:40]
            if not opts:
                raise TemplateError(f"{label}: add the choices.")
            c["options"] = opts
        if kind == "number":
            if _txt(f.get("unit"), 20):
                c["unit"] = _txt(f.get("unit"), 20)
            lo, hi = _num(f.get("normal_low")), _num(f.get("normal_high"))
            if lo is not None and hi is not None and lo > hi:
                raise TemplateError(f"{label}: the normal range's low is above its high.")
            if lo is not None:
                c["normal_low"] = lo
            if hi is not None:
                c["normal_high"] = hi
        if kind != "section" and f.get("required"):
            c["required"] = True
        if _txt(f.get("help"), 200):
            c["help"] = _txt(f.get("help"), 200)
        out.append(c)
    if not any(f["type"] != "section" for f in out):
        raise TemplateError("A template needs at least one field to fill in.")
    return out


def clean(body: Dict[str, Any], partial: bool = False) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    if not partial or "template_name" in body:
        name = _txt(body.get("template_name"), 80)
        if len(name) < 3:
            raise TemplateError("A template needs a name of at least 3 letters.")
        out["template_name"] = name
    if not partial or "specialty" in body:
        spec = lib.slug(str(body.get("specialty") or out.get("template_name") or ""))[:40]
        if not re.fullmatch(r"[a-z0-9_]{1,40}", spec):
            raise TemplateError("The clinic needs a short code.")
        out["specialty"] = spec
    if not partial or "about" in body:
        out["about"] = _txt(body.get("about"), 300)
    if not partial or "fields" in body:
        out["fields"] = clean_fields(body.get("fields") or [])
    if not partial or "default_order_sets" in body:
        out["default_order_sets"] = list(dict.fromkeys(_txt(o, 80) for o in (body.get("default_order_sets") or []) if _txt(o, 80)))[:40]
    if not partial or "diagnoses" in body:
        dx, seen = [], set()
        for d in (body.get("diagnoses") or [])[:60]:
            d = d if isinstance(d, dict) else {}
            code, label = _txt(d.get("code"), 10).upper(), _txt(d.get("label"), 100)
            if label and (code, label) not in seen:
                seen.add((code, label))
                dx.append({"code": code, "label": label})
        out["diagnoses"] = dx
    if not partial or "follow_up_weeks" in body:
        w = body.get("follow_up_weeks")
        w = None if w in (None, "") else int(_num(w) or 0)
        if w is not None and not 0 <= w <= 104:
            raise TemplateError("The follow-up is 0 to 104 weeks.")
        out["follow_up_weeks"] = w
    return out


def rows(conn, active_only: bool = True, specialty: Optional[str] = None) -> List[Dict[str, Any]]:
    from src.fin.db import q
    where, args = ["TRUE"], []
    if active_only:
        where.append("active")
    if specialty:
        where.append("specialty = %s")
        args.append(specialty)
    return [dict(r) for r in q(conn, f"SELECT {_COLS} FROM royan_clinic_templates WHERE {' AND '.join(where)} ORDER BY template_name", tuple(args))]


def get(conn, tid: str) -> Dict[str, Any]:
    from src.fin.db import q1
    r = q1(conn, f"SELECT {_COLS} FROM royan_clinic_templates WHERE id::text = %s", (str(tid),))
    if not r:
        raise TemplateError("There is no such template.")
    return dict(r)


def _name_free(conn, name: str, except_id: Optional[str] = None) -> None:
    from src.fin.db import q1
    if q1(conn, "SELECT 1 AS x FROM royan_clinic_templates WHERE active AND lower(template_name) = lower(%s) AND id::text <> %s",
          (name, str(except_id or ""))):
        raise TemplateError(f"There is already a template called {name}.")


def create(conn, body: Dict[str, Any], staff_id: Optional[str], source: Optional[str] = None) -> Dict[str, Any]:
    from src.fin.db import q1
    c = clean(body)
    _name_free(conn, c["template_name"])
    r = q1(conn, """INSERT INTO royan_clinic_templates (specialty, template_name, about, fields, default_order_sets, diagnoses,
                                                        follow_up_weeks, source, active, created_by, created_at)
                    VALUES (%s, %s, %s, %s::jsonb, %s, %s::jsonb, %s, %s, TRUE, %s, now()) RETURNING id::text AS id""",
           (c["specialty"], c["template_name"], c["about"], json.dumps(c["fields"]), c["default_order_sets"],
            json.dumps(c["diagnoses"]), c["follow_up_weeks"], source, staff_id))
    return get(conn, r["id"])


def _from_lib(t: Dict[str, Any]) -> Dict[str, Any]:
    return {"template_name": t["name"], "specialty": t["specialty"], "about": t["about"], "fields": t["fields"],
            "default_order_sets": t["order_sets"], "diagnoses": t["diagnoses"], "follow_up_weeks": t["follow_up_weeks"]}


def from_library(conn, key: str, name: Optional[str], staff_id: Optional[str]) -> Dict[str, Any]:
    t = lib.get(key)
    if not t:
        raise TemplateError("There is no such template in the library.")
    return create(conn, {**_from_lib(t), **({"template_name": name} if _txt(name, 80) else {})}, staff_id, source=key)


def copy(conn, tid: str, name: str, staff_id: Optional[str]) -> Dict[str, Any]:
    t = get(conn, tid)
    return create(conn, {**t, "template_name": name}, staff_id, source=t.get("source"))


def update(conn, tid: str, body: Dict[str, Any]) -> Dict[str, Any]:
    from src.fin.db import ex
    get(conn, tid)
    c = clean(body, partial=True)
    if "template_name" in c:
        _name_free(conn, c["template_name"], tid)
    if "active" in body:
        c["active"] = bool(body["active"])
    if not c:
        raise TemplateError("Nothing to change.")
    sets, args = [], []
    for k, v in c.items():
        sets.append(f"{k} = %s" + ("::jsonb" if k in ("fields", "diagnoses") else ""))
        args.append(json.dumps(v) if k in ("fields", "diagnoses") else v)
    ex(conn, f"UPDATE royan_clinic_templates SET {', '.join(sets)}, updated_at = now() WHERE id::text = %s", (*args, str(tid)))
    return get(conn, tid)


def reset(conn, tid: str) -> Dict[str, Any]:
    """Back to the library's version (the name the hospital gave it stays)."""
    t = get(conn, tid)
    src = lib.get(t.get("source") or "")
    if not src:
        raise TemplateError("This template did not come from the library.")
    body = _from_lib(src)
    body.pop("template_name")
    return update(conn, tid, body)


def delete(conn, tid: str) -> None:
    from src.fin.db import ex
    get(conn, tid)
    ex(conn, "UPDATE royan_clinic_templates SET active = FALSE, updated_at = now() WHERE id::text = %s", (str(tid),))


def library_listing() -> List[Dict[str, Any]]:
    return lib.library()
