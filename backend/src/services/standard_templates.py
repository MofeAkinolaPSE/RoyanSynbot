"""Scancare's standard reports as templates (11 Dec 2026).

Hope's template library is small (95 phrase templates, mostly ultrasound), but Scancare has written ~44,000 reports
across 171 studies (CT brain alone 1,476). For every study with past reports this keeps one template in
royan_report_templates: Scancare's best report of that study - a complete, structured report of a NORMAL study,
the same choice the report form's prefill makes (services/radiology_prefill) - with every measurement, date and
personal detail blanked to ___ and the indication left for this patient. Named "<STUDY> - standard report", typed
from the study name, so the template picker finds "CT SCAN BRAIN" or "xray chest" straight away.

Built once per server, the first time the template list is opened (source_file 'standard:<study>'), so the hospital
server fills itself without a manual step; rebuild() refreshes them.
"""
from __future__ import annotations

import html
import logging
from typing import Any, Dict, List

from src.fin.db import ex, q, q1, tx
from src.services.radiology_prefill import blank_measurements, with_indication
from src.services.rich_text import to_plain

log = logging.getLogger(__name__)
_done = False

_MODALITY = [(r"\bCT\b", "ct"), (r"MAMMO", "mammography"), (r"E\.?C\.?G", "ecg"), (r"X-?\s?RAY|SKELETAL SURVEY", "xray"),
             (r"ULTRASOUND|\bUSS\b|DOPPLER|ECHO|ABDOMINOPELVIC|SONO", "ultrasound"), (r"\bMRI\b", "mri"),
             (r"BARIUM|GASTROGRAPHIN|HYSTEROSALPING|\bHSG\b|UROGRAPHY|\bIVU\b|CYSTOURETHRO|FISTULOGRAM|SIALOGRAM|CHOLANGIOGRAM|FLUORO",
              "fluoroscopy")]


def _modality(test: str) -> str:
    import re
    t = (test or "").upper()
    return next((mod for pat, mod in _MODALITY if re.search(pat, t)), "other")


def _best_reports(conn) -> List[Dict[str, Any]]:
    """Per study, the report the prefill would pick: complete and structured, of a normal study, newest first."""
    return q(conn, r"""
        SELECT DISTINCT ON (upper(trim(test_name))) upper(trim(test_name)) AS study, report, impression
          FROM royan_radiology_orders
         WHERE COALESCE(report, '') <> '' AND length(report) >= 80 AND COALESCE(test_name, '') <> ''
           AND test_name !~* 'soft copy|\(CD\)|film'
         ORDER BY upper(trim(test_name)),
                  (length(report) >= 300 AND report ~* 'FINDINGS') DESC,
                  (left(trim(COALESCE(NULLIF(trim(impression), ''),
                        substring(report from '(?:IMPRESSION|CONCLUSION|OPINION)S?\s*:?\s*(.*)$'), '')), 60)
                     ~* '^\W*(\d\W*)?(essentially\s+|grossly\s+|sonographically\s+)?(normal|unremarkable|no\s+(significant\s+)?(abnormality|abnormalities)|live,?\s+(singleton|twin))'
                   AND COALESCE(NULLIF(trim(impression), ''),
                        substring(report from '(?:IMPRESSION|CONCLUSION|OPINION)S?\s*:?\s*(.*)$'), '') !~* 'abnormal(?!it)') DESC,
                  (external_source IS NULL) DESC, COALESCE(reported_at, ordered_at) DESC NULLS LAST""")


def _text(r: Dict[str, Any]) -> str:
    body = with_indication(blank_measurements(to_plain(r["report"]).replace("\r\n", "\n").strip()), None)
    imp = blank_measurements(to_plain(r["impression"]).replace("\r\n", "\n").strip())
    if imp and imp.lower() not in body.lower():
        body = f"{body}\n\nIMPRESSION:\n{imp}"
    return body


def rebuild() -> int:
    with tx() as conn:
        rows = _best_reports(conn)
        ex(conn, "DELETE FROM royan_report_templates WHERE source_file LIKE 'standard:%%'")
        for r in rows:
            ex(conn, """INSERT INTO royan_report_templates (modality, body_part, variant_name, template_text, source_file, is_active)
                        VALUES (%s, NULL, %s, %s, %s, true)""",
               (_modality(r["study"]), f"{r['study']} - standard report"[:200], _text(r), f"standard:{r['study']}"[:250]))
    log.info("Scancare standard report templates built: %d studies", len(rows))
    return len(rows)


def ensure() -> None:
    """Build them once, if this server has none yet."""
    global _done
    if _done:
        return
    with tx() as conn:
        have = q1(conn, "SELECT 1 AS x FROM royan_report_templates WHERE source_file LIKE 'standard:%%' LIMIT 1")
    if not have:
        rebuild()
    _done = True
