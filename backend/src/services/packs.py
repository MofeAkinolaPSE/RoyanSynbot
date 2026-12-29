"""Data packs (29 Dec 2026): reference lists that ship with the app, installed per client from Settings > Data packs.

A pack is a folder under src/packs/<key>/ with a pack.json (key, name, about, version, lists) and one JSON file per
list (an array of rows). Only the lists named in LISTS can be filled, and only their columns: a pack never carries
prices, patients or anything of one hospital's own.

Installing adds the rows a hospital does not have and updates by each row's code; it never deletes. royan_pack_rows
keeps a fingerprint of what the pack last wrote, so a later version updates a row only where the hospital has not
changed it since (and a row that was there before the pack is left as the hospital has it). The same run can be
checked first (dry run) to see what it would do.

Consultants make a pack from a database that has the lists (scripts/packs.py export), so the client's dump carries them.
"""
from __future__ import annotations

import hashlib
import json
import re
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional

PACKS_DIR = Path(__file__).resolve().parents[1] / "packs"

# list name -> (table, key columns, columns a pack may fill, jsonb columns)
LISTS: Dict[str, Dict[str, Any]] = {
    "lab_tests": {"label": "Lab tests", "table": "royan_lab_catalog", "key": ("code",),
                  "cols": ("code", "loinc_code", "name", "abbreviation", "category", "specimen_type", "unit", "reference_range",
                           "turnaround_hours", "requires_fasting", "is_active")},
    "lab_templates": {"label": "Lab result templates", "table": "royan_lab_test_templates", "key": ("test_name", "version"),
                      "cols": ("test_name", "version", "analytes", "is_active"), "json": ("analytes",)},
    "icd10": {"label": "ICD-10 codes", "table": "royan_icd10_codes", "key": ("code",), "cols": ("code", "description", "category")},
    "diagnoses": {"label": "Diagnosis list", "table": "royan_diagnosis_catalog", "key": ("icd_code",),
                  "cols": ("icd_code", "description", "category", "subcategory", "is_clinical_default", "is_active")},
    "drugs": {"label": "Drug formulary", "table": "royan_drug_formulary", "key": ("code",),
              "cols": ("code", "generic_name", "brand_name", "drug_class", "form", "strength", "unit", "route", "requires_prescription",
                       "is_controlled", "storage_condition", "category", "is_active")},
    "hmos": {"label": "HMOs", "table": "royan_hmos", "key": ("name",), "cols": ("name", "code", "contact_phone", "contact_email", "is_active", "notes")},
    "vaccine_schedule": {"label": "Vaccine schedule", "table": "royan_vaccine_schedule", "key": ("vaccine_name", "age_days"),
                         "cols": ("age_milestone", "age_days", "vaccine_name", "dose_number", "notes")},
    "emergency_types": {"label": "Emergency types", "table": "royan_emergency_types", "key": ("code",),
                        "cols": ("code", "label", "sort", "active", "suggest"), "json": ("suggest",)},
    "qa_checklists": {"label": "Quality checklists", "table": "royan_qa_checklists", "key": ("code",),
                      "cols": ("code", "name", "area_type", "description", "items", "active"), "json": ("items",)},
    "qa_audits": {"label": "Audit templates", "table": "royan_qa_audit_templates", "key": ("code",),
                  "cols": ("code", "name", "audit_type", "description", "criteria", "active"), "json": ("criteria",)},
    "training_topics": {"label": "Training topics", "table": "royan_qa_training_topics", "key": ("name",),
                        "cols": ("name", "category", "renew_months", "required_for", "description", "active")},
}
_KEY = re.compile(r"^[a-z0-9][a-z0-9-]{1,60}$")


class PackError(ValueError):
    pass


def _norm(v: Any) -> Any:
    if isinstance(v, Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, (list, tuple)):
        return [_norm(x) for x in v]
    if isinstance(v, dict):
        return {str(k): _norm(x) for k, x in v.items()}
    return v


def _hash(row: Dict[str, Any], cols) -> str:
    return hashlib.sha1(json.dumps({c: _norm(row.get(c)) for c in cols}, sort_keys=True, default=str).encode()).hexdigest()


def _row_key(row: Dict[str, Any], key) -> str:
    return json.dumps([_norm(row.get(k)) for k in key], default=str)


# ── The packs that ship with this version ──

def _read(folder: Path) -> Dict[str, Any]:
    meta = json.loads((folder / "pack.json").read_text(encoding="utf-8"))
    key = str(meta.get("key") or "")
    if not _KEY.match(key) or key != folder.name:
        raise PackError(f"Pack folder {folder.name}: its key must match the folder name")
    lists = meta.get("lists") or {}
    for name, file in lists.items():
        if name not in LISTS:
            raise PackError(f"Pack {key}: {name} is not a list a pack can fill")
        if "/" in file or "\\" in file or not file.endswith(".json"):
            raise PackError(f"Pack {key}: {file} must be a .json file in the pack's folder")
    return {"key": key, "name": str(meta.get("name") or key), "about": str(meta.get("about") or ""),
            "version": str(meta.get("version") or ""), "lists": dict(lists), "folder": folder}


def available() -> List[Dict[str, Any]]:
    if not PACKS_DIR.is_dir():
        return []
    return [_read(d) for d in sorted(PACKS_DIR.iterdir()) if (d / "pack.json").is_file()]


def get(key: str) -> Dict[str, Any]:
    p = next((p for p in available() if p["key"] == key), None)
    if not p:
        raise PackError(f"There is no pack {key}.")
    return p


def rows_of(pack: Dict[str, Any], name: str) -> List[Dict[str, Any]]:
    spec = LISTS[name]
    data = json.loads((pack["folder"] / pack["lists"][name]).read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise PackError(f"Pack {pack['key']}: {name} must be a list of rows")
    out = []
    for i, r in enumerate(data, 1):
        if not isinstance(r, dict) or any(r.get(k) in (None, "") for k in spec["key"]):
            raise PackError(f"Pack {pack['key']}: row {i} of {name} has no {' / '.join(spec['key'])}")
        out.append({c: r.get(c) for c in spec["cols"] if c in r})
    return out


# ── Installing ──

def install(conn, key: str, who: str = "", dry_run: bool = False) -> Dict[str, Any]:
    """Add and update one pack's rows. dry_run: say what it would do, change nothing."""
    from src.fin.db import ex, jsonb, q, q1
    pack = get(key)
    result: Dict[str, Dict[str, int]] = {}
    for name in pack["lists"]:
        spec, counts = LISTS[name], {"added": 0, "updated": 0, "same": 0, "kept": 0}
        table, keycols = spec["table"], spec["key"]
        js = set(spec.get("json", ()))
        for row in rows_of(pack, name):
            cols = [c for c in spec["cols"] if c in row]
            rk, new_hash = _row_key(row, keycols), _hash(row, cols)
            where = " AND ".join(f"{k} IS NOT DISTINCT FROM %s" for k in keycols)
            have = q1(conn, f"SELECT {', '.join(cols)} FROM {table} WHERE {where} LIMIT 1", [row[k] for k in keycols])
            prev = q1(conn, "SELECT hash FROM royan_pack_rows WHERE pack = %s AND list = %s AND row_key = %s", (key, name, rk))
            vals = [jsonb(row[c]) if c in js else row[c] for c in cols]
            if have is None:
                kind = "added"
                if not dry_run:
                    ex(conn, f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))})", vals)
            else:
                now = _hash(dict(have), cols)
                if now == new_hash:
                    kind = "same"
                elif prev and now == prev["hash"]:          # as the pack left it: the hospital has not changed it
                    kind = "updated"
                    if not dry_run:
                        ex(conn, f"UPDATE {table} SET {', '.join(f'{c} = %s' for c in cols)} WHERE {where}",
                           vals + [row[k] for k in keycols])
                else:                                       # the hospital's own row, or changed since: kept as it is
                    kind = "kept"
            counts[kind] += 1
            if not dry_run and kind in ("added", "updated", "same"):
                ex(conn, """INSERT INTO royan_pack_rows (pack, list, row_key, hash) VALUES (%s, %s, %s, %s)
                            ON CONFLICT (pack, list, row_key) DO UPDATE SET hash = EXCLUDED.hash, updated_at = now()""",
                   (key, name, rk, new_hash))
        result[name] = counts
    if not dry_run:
        ex(conn, """INSERT INTO royan_packs (key, name, version, installed_by, result) VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, version = EXCLUDED.version, installed_at = now(),
                        installed_by = EXCLUDED.installed_by, result = EXCLUDED.result""",
           (key, pack["name"], pack["version"], who or None, jsonb(result)))
    return {"key": key, "version": pack["version"], "dry_run": dry_run, "lists": result}


def listing(conn) -> Dict[str, Any]:
    from src.fin.db import q
    done = {r["key"]: r for r in q(conn, "SELECT key, version, installed_at, installed_by, result FROM royan_packs")}
    out = []
    for p in available():
        d = done.get(p["key"])
        out.append({"key": p["key"], "name": p["name"], "about": p["about"], "version": p["version"],
                    "lists": [{"name": n, "label": LISTS[n]["label"], "rows": len(rows_of(p, n))} for n in p["lists"]],
                    "installed": {"version": d["version"], "at": d["installed_at"].isoformat(), "by": d["installed_by"],
                                  "result": d["result"]} if d else None})
    return {"packs": out}


# ── Making a pack from a database that has the lists (consultants, in development) ──

def export(conn, name: str, where: Optional[str] = None) -> List[Dict[str, Any]]:
    """The rows of one list as a pack carries them. where: an optional SQL filter written by the consultant."""
    from src.fin.db import q
    if name not in LISTS:
        raise PackError(f"{name} is not a list a pack can fill: one of {', '.join(LISTS)}")
    spec = LISTS[name]
    sql = f"SELECT {', '.join(spec['cols'])} FROM {spec['table']}" + (f" WHERE {where}" if where else "") \
        + f" ORDER BY {', '.join(spec['key'])}"
    return [{c: _norm(v) for c, v in dict(r).items()} for r in q(conn, sql)]
