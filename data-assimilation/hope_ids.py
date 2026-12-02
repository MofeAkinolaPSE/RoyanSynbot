"""Hope patient id -> canonical Hope id (royan_patients.external_id), from the DB.

Hope keeps one `patients` row per registration (379,428 rows for 67,338
people). Loaders used to rebuild this map by transforming every staged
patient row in memory; in the 2.6 GB ETL container that is OOM-killed
(2026-12-02, load_hmo exit -9). build_patient_alias.py already wrote the
mapping to royan_hope_patient_alias, so read it from there instead.
"""
from __future__ import annotations

import os


def canonical_pid_map() -> dict[str, str]:
    import psycopg2

    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        from config import DATABASE_URL as dsn  # noqa: N811
    conn = psycopg2.connect(dsn)
    try:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT a.hope_patient_id, p.external_id
                   FROM royan_hope_patient_alias a
                   JOIN royan_patients p ON p.id = a.patient_id
                   WHERE p.external_id IS NOT NULL"""
            )
            return {str(h): str(e) for h, e in cur}
    finally:
        conn.close()
