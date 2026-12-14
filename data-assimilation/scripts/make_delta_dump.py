"""Make a DELTA Hope dump: only what changed since an earlier dump, in the same
mysqldump format, so the normal ETL (run_full_etl.py) runs on it unchanged and
finishes in a fraction of the time of a full 11 GB pass.

    # once per dump: its signature (one 8-byte hash per row, per table)
    python scripts/make_delta_dump.py sign  --dump /data-dump/db_drmnigeria-2026-12-11.sql.gz

    # the delta between the last loaded dump (its signature) and a new dump
    python scripts/make_delta_dump.py delta --old-sig /data-dump/signatures/db_drmnigeria-2026-12-11 \
        --new /data-dump/db_drmnigeria-2026-12-14.sql.gz \
        --out /data-dump/delta/delta_db_drmnigeria-2026-12-11_to_2026-12-14.sql.gz

`delta` also writes the new dump's signature, ready for the next delta.

What goes into the delta dump (every CREATE TABLE / DDL line is kept as is):
  * every row of a SMALL table (<= --small rows): catalogs, wards, doctors,
    tariffs ... so the loaders' lookups and joins always find them - and of
    the ALWAYS_FULL tables, which small tables are joined to;
  * in larger tables, every row that is NEW or CHANGED (its hash is not in the
    old signature - an edited row, e.g. a bill marked paid, hashes differently);
  * the PARENT rows all of those rows point at (`<x>_id` columns -> table `<x>s`),
    e.g. the pharmacy_sales_bills header of a new pharmacy_sales_bill_details
    line, the laboratory_test_orders row of a new result, the patient of a new
    visit, so loaders that join a child to its parent inside the dump still can.
Rows deleted in Hope are not propagated (counted in the report only).

The loaders upsert on (external_source, external_id), so loading a delta on top
of a database that holds the earlier dump gives the same rows as a full load
of the new dump - validated with validate_delta.ps1 (see the report it writes).
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import sys
import time
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from extractors.mysql_dump import _split_values  # noqa: E402  (same value parser as the ETL)

INSERT_HDR = re.compile(rb"^INSERT INTO `(\w+)` VALUES ")
CREATE = re.compile(rb"^CREATE TABLE `(\w+)` \(")
COL = re.compile(rb"^\s+`(\w+)` ")
# one (...) row tuple; quotes may hold anything (backslash-escaped), outside
# quotes there are no parentheses in mysqldump output. Possessive = no backtracking.
TUPLE = re.compile(rb"\((?:[^'()]++|'(?:[^'\\]++|\\.)*+')*+\)", re.S)
LEAD_INT = re.compile(rb"^\((-?\d+)[,)]")


def h8(b: bytes) -> int:
    return int.from_bytes(hashlib.blake2b(b, digest_size=8).digest(), "little")


def open_dump(p: str):
    return gzip.open(p, "rb") if p.endswith(".gz") else open(p, "rb")


def iter_dump(path: str):
    """Yield ('ddl', line) | ('create', table, cols) | ('insert', table, line, [tuples])."""
    cur, cols = None, []
    with open_dump(path) as fh:
        for line in fh:
            if cur is not None:
                m = COL.match(line)
                if m:
                    cols.append(m.group(1).decode().lower())
                if line.lstrip().startswith(b")"):
                    yield ("create", cur, cols)
                    cur = None
                yield ("ddl", line)
                continue
            m = CREATE.match(line)
            if m:
                cur, cols = m.group(1).decode().lower(), []
                yield ("ddl", line)
                continue
            m = INSERT_HDR.match(line)
            if m:
                yield ("insert", m.group(1).decode().lower(), line, TUPLE.findall(line, m.end()))
                continue
            yield ("ddl", line)


def sig_dir_for(dump: str, base: Path) -> Path:
    name = Path(dump).name
    for ext in (".sql.gz", ".sql"):
        if name.endswith(ext):
            name = name[: -len(ext)]
    return base / name


def write_sig(sig: Path, hashes: dict[str, array], meta: dict) -> None:
    sig.mkdir(parents=True, exist_ok=True)
    for old in sig.glob("*.u64"):
        old.unlink()
    for t, arr in hashes.items():
        with open(sig / f"{t}.u64", "wb") as f:
            arr.tofile(f)
    (sig / "_meta.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")


def load_sig_table(sig: Path, t: str) -> set[int]:
    p = sig / f"{t}.u64"
    if not p.exists():
        return set()
    a = array("Q")
    with open(p, "rb") as f:
        a.frombytes(f.read())
    return set(a)


def completed_line(path: str) -> str:
    """mysqldump writes '-- Dump completed on ...' last; refuse a cut-off dump."""
    with open_dump(path) as fh:
        last = b""
        for last in fh:
            pass
    return last.decode(errors="replace").strip()


# Larger, but the loaders join small tables (sent whole) to them: partial, they blank the link on every old row
# (12 Dec rehearsal: 30,837 card payments lost their patient, 323 tariffs their price).
ALWAYS_FULL = {"persons", "accounts", "tariff_amounts", "pharmacy_item_details", "pharmacy_tariff_amounts"}


def parent_table(col: str, tables: set[str]) -> str | None:
    if not col.endswith("_id") or col == "id":
        return None
    base = col[:-3]
    for cand in (base + "s", base + "es", base[:-1] + "ies" if base.endswith("y") else None, base):
        if cand and cand in tables:
            return cand
    return None


def cmd_sign(a) -> None:
    t0 = time.time()
    done = completed_line(a.dump)
    if not done.startswith("-- Dump completed"):
        sys.exit(f"{a.dump} is not a complete mysqldump (last line: {done[:80]!r})")
    hashes: dict[str, array] = {}
    for ev in iter_dump(a.dump):
        if ev[0] == "insert":
            arr = hashes.setdefault(ev[1], array("Q"))
            arr.extend(h8(t) for t in ev[3])
    sig = Path(a.sig) if a.sig else sig_dir_for(a.dump, Path(a.sig_base))
    write_sig(sig, hashes, {"dump": Path(a.dump).name, "completed": done,
                            "rows": {t: len(v) for t, v in sorted(hashes.items())}})
    print(f"signature {sig}: {len(hashes)} tables, {sum(len(v) for v in hashes.values()):,} rows "
          f"({round(time.time() - t0)}s)")


def cmd_delta(a) -> None:
    t0 = time.time()
    old_sig = Path(a.old_sig)
    old_meta = json.loads((old_sig / "_meta.json").read_text(encoding="utf-8"))
    done = completed_line(a.new)
    if not done.startswith("-- Dump completed"):
        sys.exit(f"{a.new} is not a complete mysqldump (last line: {done[:80]!r})")

    # ── pass 1: hash every row, find new/changed rows and the parents they need
    schema: dict[str, list[str]] = {}
    new_hashes: dict[str, array] = {}
    changed: dict[str, int] = {}
    needed: dict[str, set[bytes]] = {}
    by_col: dict[str, set[bytes]] = {}   # "<x>_id" column -> values seen on new/changed rows
    cur_t, cur_old, cur_fk = None, set(), []
    old_rows = old_meta.get("rows", {})
    whole = {t for t, n in old_rows.items() if n <= a.small} | ALWAYS_FULL
    for ev in iter_dump(a.new):
        if ev[0] == "create":
            schema[ev[1]] = ev[2]
        elif ev[0] == "insert":
            t, tuples = ev[1], ev[3]
            if t != cur_t:
                cur_t, cur_old = t, load_sig_table(old_sig, t)
                cur_fk = [(i, c) for i, c in enumerate(schema.get(t, [])) if c.endswith("_id")]
                cur_whole = t in whole
                if cur_whole:   # only its links to tables that are not sent whole matter for its unchanged rows
                    whole_fk = [(i, c) for i, c in cur_fk if (p := parent_table(c, set(old_rows))) and p not in whole]
            arr = new_hashes.setdefault(t, array("Q"))
            for tup in tuples:
                h = h8(tup)
                arr.append(h)
                if h not in cur_old:
                    changed[t] = changed.get(t, 0) + 1
                    if cur_fk:
                        vals = _split_values(tup[1:-1].decode("utf-8", errors="replace"))
                        for i, c in cur_fk:
                            if i < len(vals) and vals[i] not in (None, "", "0"):
                                by_col.setdefault(c, set()).add(vals[i].encode())
                elif cur_whole and whole_fk:
                    vals = _split_values(tup[1:-1].decode("utf-8", errors="replace"))
                    for i, c in whole_fk:
                        if i < len(vals) and vals[i] not in (None, "", "0"):
                            by_col.setdefault(c, set()).add(vals[i].encode())
    print(f"pass 1: {sum(len(v) for v in new_hashes.values()):,} rows, "
          f"{sum(changed.values()):,} new/changed ({round(time.time() - t0)}s)", flush=True)

    tables = set(schema)
    for c, vals in by_col.items():
        p = parent_table(c, tables)
        if p:
            needed.setdefault(p, set()).update(vals)
    del by_col

    rows = {t: len(v) for t, v in new_hashes.items()}
    small = {t for t, n in rows.items() if n <= a.small or t in ALWAYS_FULL}

    # ── pass 2: write the delta dump
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(out.suffix + ".part")
    written: dict[str, int] = {}
    parents_added: dict[str, int] = {}
    cur_t, cur_old = None, set()
    with gzip.open(tmp, "wb", compresslevel=1) as w:
        for ev in iter_dump(a.new):
            if ev[0] == "ddl":
                w.write(ev[1])
                continue
            if ev[0] != "insert":
                continue
            t, line, tuples = ev[1], ev[2], ev[3]
            if t in small:
                keep = tuples
            else:
                if t != cur_t:
                    cur_t, cur_old = t, load_sig_table(old_sig, t)
                want = needed.get(t, set())
                id_first = bool(schema.get(t)) and schema[t][0] == "id"
                keep = []
                for tup in tuples:
                    if h8(tup) not in cur_old:
                        keep.append(tup)
                    elif want:
                        m = LEAD_INT.match(tup) if id_first else None
                        if m and m.group(1) in want:
                            keep.append(tup)
                            parents_added[t] = parents_added.get(t, 0) + 1
            if keep:
                for i in range(0, len(keep), 500):
                    w.write(b"INSERT INTO `" + t.encode() + b"` VALUES " + b",".join(keep[i:i + 500]) + b";\n")
                written[t] = written.get(t, 0) + len(keep)
    tmp.replace(out)

    sig = Path(a.new_sig) if a.new_sig else sig_dir_for(a.new, old_sig.parent)
    write_sig(sig, new_hashes, {"dump": Path(a.new).name, "completed": done, "rows": rows})

    report = {
        "old_dump": old_meta.get("dump"), "old_completed": old_meta.get("completed"),
        "new_dump": Path(a.new).name, "new_completed": done, "delta_file": out.name,
        "small_table_limit": a.small, "seconds": round(time.time() - t0),
        "tables": {t: {"rows_old": old_rows.get(t, 0), "rows_new": rows[t], "new_or_changed": changed.get(t, 0),
                       "parents_added": parents_added.get(t, 0), "written": written.get(t, 0),
                       "mode": "full (small)" if t in small else "delta"}
                   for t in sorted(rows) if rows[t] or old_rows.get(t)},
    }
    report["totals"] = {k: sum(v[k] for v in report["tables"].values())
                        for k in ("rows_new", "new_or_changed", "parents_added", "written")}
    rep = out.with_name(out.name.replace(".sql.gz", "").replace(".sql", "") + "_report.json")
    rep.write_text(json.dumps(report, indent=1), encoding="utf-8")
    tt = report["totals"]
    print(f"delta {out.name}: {tt['written']:,} rows written ({tt['new_or_changed']:,} new/changed, "
          f"{tt['parents_added']:,} parent rows, rest small tables in full) of {tt['rows_new']:,}; "
          f"{done}; {round(time.time() - t0)}s\nreport {rep}\nsignature {sig}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sign")
    s.add_argument("--dump", required=True)
    s.add_argument("--sig")
    s.add_argument("--sig-base", default=str(ROOT.parent / "data-dump" / "signatures"))
    d = sub.add_parser("delta")
    d.add_argument("--old-sig", required=True)
    d.add_argument("--new", required=True)
    d.add_argument("--out", required=True)
    d.add_argument("--new-sig")
    d.add_argument("--small", type=int, default=50_000, help="tables with at most this many rows go in full")
    a = ap.parse_args()
    cmd_sign(a) if a.cmd == "sign" else cmd_delta(a)


if __name__ == "__main__":
    main()
