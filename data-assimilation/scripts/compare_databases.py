"""Do two Synbot databases hold the same data? Used to prove that a delta load (run_delta.ps1) gives what a full load
gives. For every table: the number of rows and, per column, how many are filled and a sum of hashes of the values, which
does not depend on row order. Columns that differ by nature are left out: our own ids (handed out in load order), the
columns that point at them, and the time a row was written.

    python compare_databases.py postgresql://.../royan_clean postgresql://.../royan_val
"""
import sys

import psycopg2

# written by the load itself, not data
SKIP_TABLES = {"hope_sync_runs", "ingest_dlq", "ingest_watermarks", "schema_migrations", "royan_audit_log", "audit_log"}
SKIP_COLS = {"id", "updated_at", "imported_at", "external_updated_at", "search_vector", "loaded_at", "synced_at"}


def columns(conn):
    with conn.cursor() as c:
        c.execute("""SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c
                     JOIN information_schema.tables t USING (table_schema, table_name)
                     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' ORDER BY 1, c.ordinal_position""")
        out = {}
        for t, col, typ in c.fetchall():
            out.setdefault(t, {})[col] = typ
        return out


def main():
    a, b = (psycopg2.connect(u) for u in sys.argv[1:3])
    for c in (a, b):
        c.set_session(readonly=True, autocommit=True)
    ca, cb = columns(a), columns(b)
    for t in sorted(set(ca) ^ set(cb)):
        print(f"TABLE ONLY IN {'first' if t in ca else 'second'}: {t}")
    same = rows_total = 0
    for t in sorted(set(ca) & set(cb)):
        if t in SKIP_TABLES:
            continue
        ours = {col for col, typ in ca[t].items() if col.endswith("_id") and typ in ("bigint", "integer") and not col.startswith("external")}
        cols = [c for c in ca[t] if c in cb[t] and c not in SKIP_COLS]
        sel = ["count(*)"]
        for col in cols:
            sel.append(f'count("{col}")')
            if col in ours or ca[t][col] == "uuid":
                sel.append("0")          # how many are filled must match, the values need not
            else:
                sel.append(f'coalesce(sum(hashtext("{col}"::text)::numeric), 0)')
        res = []
        for c in (a, b):
            with c.cursor() as cur:
                cur.execute(f'SELECT {", ".join(sel)} FROM "{t}"')
                res.append(cur.fetchone())
        ra, rb = res
        rows_total += ra[0]
        diff = [f"{cols[i]} (filled {ra[1 + 2 * i]:,} / {rb[1 + 2 * i]:,}{'' if ra[2 + 2 * i] == rb[2 + 2 * i] else ', values differ'})"
                for i in range(len(cols)) if ra[1 + 2 * i] != rb[1 + 2 * i] or ra[2 + 2 * i] != rb[2 + 2 * i]]
        if ra[0] != rb[0] or diff:
            print(f"DIFF {t}: rows {ra[0]:,} / {rb[0]:,}" + ("".join("\n     " + d for d in diff[:12])) + (f"\n     and {len(diff) - 12} more columns" if len(diff) > 12 else ""))
        else:
            same += 1
    print(f"{same} tables identical; {rows_total:,} rows in the first database")


if __name__ == "__main__":
    main()
