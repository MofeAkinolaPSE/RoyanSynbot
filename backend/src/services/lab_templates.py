"""The report lines (parameters) the lab fills for a test - never an empty form (client walkthrough, 8 Dec 2026).

resolve(conn, test_name, catalog_id) tries, in order:
  1. the test's active result template (royan_lab_test_templates - set up by the lab, or built by migration 245/292)
  2. the test's own Hope history: the parameters Hope recorded on its orders (same rule as migration 245), worked out
     on the spot, so a server whose Hope results were loaded after migration 245 ran still gets full lines
  3. a standard template for the common tests (E/U/Cr, FBC, urinalysis, LFT, lipids, ...)
Each line: name, unit, reference_range, and `options` for qualitative lines (Negative / Positive ...).
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from src.fin.db import q, q1

NEG = ["Negative", "Positive"]
NEG_TRACE = ["Negative", "Trace", "+", "++", "+++"]
REACTIVE = ["Non-reactive", "Reactive"]


def _l(name: str, unit: str = "", rng: str = "", options: Optional[List[str]] = None) -> Dict[str, Any]:
    return {"name": name, "unit": unit or None, "reference_range": rng or None, **({"options": options} if options else {})}


_EUCR = [_l("Sodium", "mmol/L", "135 - 150"), _l("Potassium", "mmol/L", "3.3 - 5.5"), _l("Bicarbonate", "mmol/L", "21 - 28"),
         _l("Chloride", "mmol/L", "94 - 110"), _l("Urea", "mg/dl", "10 - 50"), _l("Creatinine", "mg/dl", "0.4 - 1.5")]
_FBC = [_l("Haemoglobin (Hb)", "g/dl", "11.5 - 16.5"), _l("PCV / Haematocrit", "%", "35 - 50"),
        _l("White blood cells (WBC)", "x10^9/L", "4.0 - 11.0"), _l("Neutrophils", "%", "40 - 75"),
        _l("Lymphocytes", "%", "20 - 45"), _l("Monocytes", "%", "2 - 10"), _l("Eosinophils", "%", "1 - 6"),
        _l("Basophils", "%", "0 - 1"), _l("Platelets", "x10^9/L", "150 - 400"), _l("Red blood cells (RBC)", "x10^12/L", "3.8 - 5.8"),
        _l("MCV", "fL", "76 - 96"), _l("MCH", "pg", "27 - 32"), _l("MCHC", "g/dl", "30 - 35")]
_MP = [_l("Malaria parasite (MP)", "", "Not seen", ["Not seen", "Seen +", "Seen ++", "Seen +++"])]
# Same lines and order as Hope's urinalysis screen (client walkthrough, 8 Dec 2026)
_DIP = ["Negative", "Trace", "+", "++", "+++", "++++"]
_URINE = [_l("Colour", "", "Yellow", ["Pale yellow", "Yellow", "Straw", "Amber", "Dark yellow", "Orange", "Red", "Brown", "Colourless"]),
          _l("Turbidity/Clarity", "", "Clear", ["Clear", "Slightly turbid", "Turbid", "Very turbid"]),
          _l("pH", "", "5.0 - 8.0", ["5.0", "5.5", "6.0", "6.5", "7.0", "7.5", "8.0", "8.5", "9.0"]),
          _l("Urobilinogen", "", "Normal", ["Normal", "+", "++", "+++"]),
          _l("Protein", "", "Negative", _DIP),
          _l("Specific gravity", "", "1.005 - 1.030", ["1.000", "1.005", "1.010", "1.015", "1.020", "1.025", "1.030"]),
          _l("Blood", "", "Negative", _DIP + ["Non-haemolysed trace", "Haemolysed trace"]),
          _l("Glucose", "", "Negative", _DIP),
          _l("Nitrites", "", "Negative", NEG),
          _l("Leukocytes", "", "Negative", _DIP),
          _l("Bilirubin", "", "Negative", _DIP),
          _l("Ascorbic acid", "", "Negative", _DIP),
          _l("Ketone", "", "Negative", _DIP)]
_LFT = [_l("Total bilirubin", "mg/dl", "0.2 - 1.2"), _l("Direct bilirubin", "mg/dl", "0.0 - 0.3"),
        _l("AST (SGOT)", "U/L", "0 - 40"), _l("ALT (SGPT)", "U/L", "0 - 41"), _l("Alkaline phosphatase (ALP)", "U/L", "40 - 129"),
        _l("Total protein", "g/dl", "6.0 - 8.3"), _l("Albumin", "g/dl", "3.5 - 5.2")]
_LIPID = [_l("Total cholesterol", "mg/dl", "0 - 200"), _l("Triglycerides", "mg/dl", "0 - 150"),
          _l("HDL cholesterol", "mg/dl", "40 - 60"), _l("LDL cholesterol", "mg/dl", "0 - 130")]

# normalised test name (letters and digits only) -> lines
STANDARD: List[Tuple[Tuple[str, ...], List[Dict[str, Any]]]] = [
    (("ELECTROLYTESUREACREATININE", "EUCR", "EUCRE", "ELECTROLYTESUREAANDCREATININE", "UECR", "EUC"), _EUCR),
    (("ELECTROLYTES", "SERUMELECTROLYTES"), _EUCR[:4]),
    (("FBCMP", "FULLBLOODCOUNTMP", "FBCANDMP"), _FBC + _MP),
    (("FBC", "FULLBLOODCOUNT", "CBC", "COMPLETEBLOODCOUNT"), _FBC),
    (("URINALYSIS", "URINEANALYSIS", "URINALYSISDIPSTICK"), _URINE),
    (("LFT", "LIVERFUNCTIONTEST", "LIVERFUNCTIONTESTS"), _LFT),
    (("LIPIDPROFILE", "LIPIDS", "FASTINGLIPIDPROFILE"), _LIPID),
    (("MP", "MALARIAPARASITE", "MALARIAPARASITES", "MALARIAPARASITEMP"), _MP),
    (("FBS", "FASTINGBLOODSUGAR", "FASTINGBLOODGLUCOSE"), [_l("Fasting blood sugar", "mg/dl", "70 - 110")]),
    (("RBS", "RANDOMBLOODSUGAR", "RANDOMBLOODGLUCOSE"), [_l("Random blood sugar", "mg/dl", "70 - 140")]),
    (("HBA1C", "GLYCOSYLATEDHAEMOGLOBINHBA1C", "GLYCOSYLATEDHAEMOGLOBIN"), [_l("HbA1c", "%", "4.0 - 6.0")]),
    (("WIDAL", "WIDALTEST"), [_l("S. typhi O", "", "< 1/80", ["1/20", "1/40", "1/80", "1/160", "1/320"]),
                              _l("S. typhi H", "", "< 1/80", ["1/20", "1/40", "1/80", "1/160", "1/320"]),
                              _l("S. paratyphi AO", "", "< 1/80", ["1/20", "1/40", "1/80", "1/160", "1/320"]),
                              _l("S. paratyphi BO", "", "< 1/80", ["1/20", "1/40", "1/80", "1/160", "1/320"])]),
    (("HBSAG", "HEPATITISBSURFACEANTIGEN"), [_l("HBsAg", "", "Non-reactive", REACTIVE)]),
    (("HCV", "HEPATITISC", "ANTIHCV"), [_l("Anti-HCV", "", "Non-reactive", REACTIVE)]),
    (("HIV", "RVS", "HIVSCREENING", "RETROVIRALSCREENING"), [_l("HIV 1 & 2", "", "Non-reactive", REACTIVE)]),
    (("VDRL", "SYPHILIS"), [_l("VDRL", "", "Non-reactive", REACTIVE)]),
    (("PREGNANCYTEST", "URINEPREGNANCYTEST", "PT", "HCG", "URINEHCG"), [_l("Pregnancy test (hCG)", "", "Negative", NEG)]),
    (("BLOODGROUP", "BLOODGROUPANDGENOTYPE", "BLOODGROUPGENOTYPE", "GENOTYPE", "HBGENOTYPE"),
     [_l("Blood group", "", "", ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]),
      _l("Genotype", "", "", ["AA", "AS", "AC", "SS", "SC"])]),
    (("ESR", "ERYTHROCYTESEDIMENTATIONRATE"), [_l("ESR", "mm/hr", "0 - 20")]),
    (("URICACID", "SERUMURICACID"), [_l("Uric acid", "mg/dl", "2.4 - 7.0")]),
    (("PCV", "PACKEDCELLVOLUME"), [_l("PCV", "%", "35 - 50")]),
    (("HB", "HBHEAMOGLOBIN", "HAEMOGLOBIN", "HEMOGLOBIN"), [_l("Haemoglobin (Hb)", "g/dl", "11.5 - 16.5")]),
]


def _norm(s: Optional[str]) -> str:
    return re.sub(r"[^A-Z0-9]", "", (s or "").upper())


def standard(test_name: str) -> Optional[List[Dict[str, Any]]]:
    n = _norm(test_name)
    for names, lines in STANDARD:
        if n in names:
            return [dict(x) for x in lines]
    return None


def _rng(a: Dict[str, Any]) -> Optional[str]:
    if a.get("reference_range"):
        return a["reference_range"]
    lo, hi = a.get("normal_low"), a.get("normal_high")
    return f"{lo:g} - {hi:g}" if isinstance(lo, (int, float)) and isinstance(hi, (int, float)) else None


def from_hope(conn, test_name: str, catalog_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """The parameters Hope recorded on this test's orders: those on at least a fifth of its orders (and at least two),
    in the order the lab entered them, with the latest unit and range - migration 245's rule, for one test."""
    code = None
    if catalog_id:
        c = q1(conn, "SELECT code, name FROM royan_lab_catalog WHERE id=%s", (catalog_id,))
        code = (c or {}).get("code")
    rows = q(conn, """
        WITH r AS (
            SELECT o.id AS oid, o.ordered_at, trim(x.result_data->>'parameter') AS p,
                   NULLIF(trim(x.result_data->>'uom'), '') AS u, NULLIF(trim(x.result_data->>'range'), '') AS rg,
                   row_number() OVER (PARTITION BY o.id ORDER BY x.id) AS pos
            FROM royan_lab_results x JOIN royan_lab_orders o ON o.id = x.lab_order_id
            WHERE x.external_source IS NOT NULL AND x.result_data ? 'parameter'
              AND (upper(o.test_name) = upper(%s) OR (%s::text IS NOT NULL AND 'HOPE' || o.test_code = %s))
        ), n AS (SELECT COUNT(DISTINCT oid) AS orders FROM r)
        SELECT p AS name, COUNT(DISTINCT oid) AS k, avg(pos) AS apos,
               (array_agg(u ORDER BY ordered_at DESC) FILTER (WHERE u IS NOT NULL))[1] AS unit,
               (array_agg(rg ORDER BY ordered_at DESC) FILTER (WHERE rg IS NOT NULL))[1] AS reference_range
        FROM r, n WHERE p IS NOT NULL AND p NOT IN ('', '.', '-')
        GROUP BY p, n.orders HAVING COUNT(DISTINCT oid) >= GREATEST(2, 0.2 * n.orders)
        ORDER BY avg(pos)""", (test_name, code, code))
    return [{"name": r["name"], "unit": r["unit"], "reference_range": r["reference_range"]} for r in rows]


def resolve(conn, test_name: str, catalog_id: Optional[int] = None) -> Dict[str, Any]:
    tpl = q1(conn, """SELECT t.analytes, t.test_name FROM royan_lab_test_templates t
                      LEFT JOIN royan_lab_catalog c ON c.id = %s
                      WHERE t.is_active AND (upper(t.test_name) = upper(%s) OR (c.id IS NOT NULL AND
                            (t.catalog_id = c.id OR upper(t.test_name) = upper(c.name))))
                      ORDER BY (upper(t.test_name) = upper(%s)) DESC, t.version DESC LIMIT 1""",
             (catalog_id, test_name, test_name))
    std = standard(test_name) or []
    opts = {_norm(x["name"]): x.get("options") for x in std if x.get("options")}

    def lines(src):
        out = []
        for a in src:
            if not a.get("name"):
                continue
            d = {"name": a["name"], "unit": a.get("unit"), "reference_range": _rng(a)}
            o = a.get("options") or opts.get(_norm(a["name"]))
            if o:
                d["options"] = o
            out.append(d)
        return out

    if tpl and tpl["analytes"]:
        return {"source": "template", "locked": True, "template": tpl["test_name"], "parameters": lines(tpl["analytes"])}
    hope = from_hope(conn, test_name, catalog_id)
    if hope:
        return {"source": "hope_history", "locked": True, "template": test_name, "parameters": lines(hope)}
    if std:
        return {"source": "standard", "locked": True, "template": test_name, "parameters": lines(std)}
    return {"source": "none", "locked": False, "parameters": []}
