#!/usr/bin/env python3
"""Apply SQL migration files in `backend/migrations` in filename order.

This script records applied migrations in a `schema_migrations` table and
executes each SQL file as a single script against Postgres. It avoids naive
semicolon splitting so functions and dollar-quoted blocks remain intact.

Usage:
  Set environment variable `DATABASE_URL` (Postgres DSN), then run:
    python apply_migrations.py

If `DATABASE_URL` is not set, the script will try sensible defaults.
"""
from __future__ import annotations
import os
import sys
import pathlib
import re
import datetime
from urllib.parse import urlsplit, urlunsplit
import psycopg2


def get_database_url() -> str:
    # Prefer individual POSTGRES_* vars — always correct for Docker networking
    # where the DB is a named service, not localhost.
    host = os.getenv("POSTGRES_HOST") or os.getenv("DB_HOST")
    if host:
        user = os.getenv("POSTGRES_USER", "postgres")
        password = os.getenv("POSTGRES_PASSWORD", "postgres")
        db = os.getenv("POSTGRES_DB", "postgres")
        port = os.getenv("POSTGRES_PORT", "5432")
        return f"postgresql://{user}:{password}@{host}:{port}/{db}"
    # Fall back to explicit URL if the individual vars are absent
    return os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL") or "postgresql://postgres:postgres@localhost:5432/postgres"


def redact_dsn(dsn: str) -> str:
    parts = urlsplit(dsn)
    if not parts.netloc:
        return dsn
    netloc = parts.netloc
    if "@" not in netloc:
        return dsn
    userinfo, host = netloc.rsplit("@", 1)
    username = userinfo.split(":", 1)[0]
    redacted_userinfo = f"{username}:***" if username else "***"
    return urlunsplit((parts.scheme, f"{redacted_userinfo}@{host}", parts.path, parts.query, parts.fragment))


def print_server_fingerprint(conn):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                current_database(),
                current_user,
                coalesce(inet_server_addr()::text, 'local_socket') as server_addr,
                inet_server_port(),
                version()
            """
        )
        database_name, db_user, server_addr, server_port, version = cur.fetchone()
    print(
        "Connected to "
        f"db={database_name} user={db_user} host={server_addr} port={server_port} "
        f"version={version}"
    )


def validate_pgvector_preflight(conn, migration_files: list[pathlib.Path]):
    if not any(path.name == "000_full_schema_with_rls.sql" for path in migration_files):
        return

    with conn.cursor() as cur:
        cur.execute("SELECT EXISTS(SELECT 1 FROM pg_available_extensions WHERE name = 'vector')")
        vector_available = bool(cur.fetchone()[0])
        cur.execute("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'vector')")
        vector_installed = bool(cur.fetchone()[0])

    if not vector_available:
        raise RuntimeError(
            "pgvector extension is not available on the active database server. "
            "This usually means your app is connected to a different Postgres instance than the pgvector-enabled one. "
            "Repoint DATABASE_URL to the pgvector-enabled server before running migrations."
        )

    if not vector_installed:
        with conn.cursor() as cur:
            cur.execute("CREATE EXTENSION IF NOT EXISTS vector")
        conn.commit()
        print("Enabled extension: vector")


def initialized_by_postgres_entrypoint(conn) -> bool:
    """True when the schema exists but this runner has never tracked it.

    deploy/docker-compose.yml mounts backend/migrations at /docker-entrypoint-initdb.d, so on a brand-new
    volume Postgres itself runs every migration at first boot, without recording any of them. Re-running
    them all here would replay old migrations over the finished schema, and the ones that are not
    idempotent (168, 198, ...) crash the backend. Every restore path keeps schema_migrations, so a
    database with tables but no tracking table can only have come from that first boot.
    """
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.schema_migrations') IS NULL")
        tracking_missing = cur.fetchone()[0]
        cur.execute(
            "SELECT EXISTS (SELECT 1 FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_type = 'BASE TABLE')"
        )
        has_tables = cur.fetchone()[0]
    return tracking_missing and has_tables


def ensure_migrations_table(conn):
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                id SERIAL PRIMARY KEY,
                filename TEXT NOT NULL UNIQUE,
                applied_at TIMESTAMP WITH TIME ZONE NOT NULL
            )
            """
        )
    conn.commit()


def already_applied(conn, filename: str) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM schema_migrations WHERE filename = %s LIMIT 1", (filename,))
        return cur.fetchone() is not None


def record_applied(conn, filename: str):
    with conn.cursor() as cur:
        cur.execute("INSERT INTO schema_migrations (filename, applied_at) VALUES (%s, %s)", (filename, datetime.datetime.utcnow()))
    conn.commit()


# A new enum value cannot be used in the transaction that adds it ("unsafe use of new value"),
# so top-level ALTER TYPE ... ADD VALUE statements are committed on their own first.
_ADD_ENUM_VALUE = re.compile(r"^ALTER\s+TYPE\s+\S+\s+ADD\s+VALUE\b[^;]*;", re.IGNORECASE | re.MULTILINE)


def apply_sql_file(conn, path: pathlib.Path):
    print(f"Applying {path.name}...")
    sql = path.read_text(encoding="utf-8")
    with conn.cursor() as cur:
        try:
            for stmt in _ADD_ENUM_VALUE.findall(sql):
                cur.execute(stmt)
                conn.commit()
            sql = _ADD_ENUM_VALUE.sub("", sql)
            cur.execute(sql)
            conn.commit()
        except Exception as e:
            conn.rollback()
            print(f"Error executing {path.name}: {e}")
            raise


# A restore leaves access rights behind (pg_restore --no-acl), and the migration that gives them was recorded as applied:
# after the go-live restore of 16 Dec 2026 nobody could save a clinical follow-up. Safe to run again: it only gives rights.
EVERY_START = {"263_clinical_app_regrant.sql"}


def main():
    db_url = get_database_url()
    print(f"Using DATABASE_URL={redact_dsn(db_url)}")
    migrations_dir = pathlib.Path(__file__).resolve().parents[1] / "migrations"
    files = sorted(migrations_dir.glob("*.sql"))
    if not files:
        print("No migration files found.")
        return

    try:
        conn = psycopg2.connect(db_url)
    except Exception as e:
        print(f"Failed to connect to Postgres: {e}")
        sys.exit(1)

    try:
        print_server_fingerprint(conn)
        validate_pgvector_preflight(conn, files)
        baseline = initialized_by_postgres_entrypoint(conn)
        ensure_migrations_table(conn)
        if baseline:
            print(
                "Schema was built by Postgres's first-boot init scripts; recording all "
                f"{len(files)} migrations as applied without re-running them."
            )
            for f in files:
                record_applied(conn, f.name)
            return
        for f in files:
            name = f.name
            if already_applied(conn, name):
                if name in EVERY_START:
                    apply_sql_file(conn, f)
                    print(f"Applied again, as at every start: {name}")
                    continue
                print(f"Skipping already-applied: {name}")
                continue
            apply_sql_file(conn, f)
            record_applied(conn, name)
            print(f"Applied: {name}")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
