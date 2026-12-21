"""Clinic notes from Hope that the import left out (management, 21 Dec 2026).

Hope numbers its clinic notes and its ward notes apart, both from 1. Kept here under the same number, the ward notes took
the place of the first clinic notes (Oct 2016 to Mar 2017). What a doctor added to a note after signing it was never
carried, nor were the complaint and the review of systems written on the note. The files hold those, one record a line:

    note    a clinic note that is not here
    add     what a doctor added to a signed note
    extra   the complaint and the review of systems of a note that is here

They are patient data: handed over by themselves, never kept with the code.

    docker compose exec -T backend python scripts/load_hope_notes.py < hope_notes_missing.jsonl.gz            counts, saves nothing
    docker compose exec -T backend python scripts/load_hope_notes.py --save < hope_notes_missing.jsonl.gz

Nothing written here is replaced, and a second run adds nothing: a note, an addition or a complaint already there is left.
"""
import gzip
import json
import os
import sys

import psycopg2
from psycopg2.extras import execute_values

SAVE = "--save" in sys.argv[1:]
BATCH = 5000
FIELDS = (("Subjective", "s"), ("Objective", "o"), ("Assessment", "a"), ("Plan", "p"))
NO_DATE = "(Hope kept no date for this note. The date shown is that of the note written before it.)"
# a clinic note is found by its own number, or by "note:<number>" where a ward note has it
THE_NOTE = """n.external_source = 'hope' AND ((n.external_id = {id} AND n.note_type <> 'progress') OR n.external_id = 'note:' || {id})"""

rows = {"note": [], "add": [], "extra": []}
for line in gzip.GzipFile(fileobj=sys.stdin.buffer):
    r = json.loads(line)
    rows[r["t"]].append(r)
if not any(rows.values()):
    sys.exit("Nothing in the file.")

conn = psycopg2.connect(os.environ["DATABASE_URL"])
cur = conn.cursor()
cur.execute("SET jit = off")


def keep():
    conn.commit() if SAVE else None


def quiet():
    """The complaint put back on an old note is not a change to it today: its 'last changed' stays."""
    cur.execute("SAVEPOINT s")
    try:
        cur.execute("SET LOCAL session_replication_role = replica")
    except psycopg2.Error:
        cur.execute("ROLLBACK TO SAVEPOINT s")


def subjective(r):
    return "\n".join(x for x in (f"Chief complaint: {r['cc']}" if r.get("cc") else None, r.get("s"),
                                 f"Review of systems: {r['ros']}" if r.get("ros") else None) if x) or None


if rows["note"]:
    cur.execute("""CREATE TEMP TABLE t_note (id text, pid text, at timestamptz, by_name text, s text, o text, a text, p text, body text, kind text)""")
    vals = []
    for r in rows["note"]:
        if r.get("guess"):
            r["p"] = "\n".join(x for x in (r.get("p"), NO_DATE) if x)
        r["s"] = subjective(r)
        body = r.get("n") or "\n".join(f"{label}: {r[k]}" for label, k in FIELDS if r.get(k))
        vals.append((r["id"], r["pid"], r["at"] + "+00", r.get("by"), r.get("s"), r.get("o"), r.get("a"), r.get("p"), body,
                     "soap" if any(r.get(k) for _, k in FIELDS) else "general"))
    execute_values(cur, "INSERT INTO t_note VALUES %s", vals, page_size=1000)
    cur.execute(f"DELETE FROM t_note t USING royan_encounter_notes n WHERE {THE_NOTE.format(id='t.id')}")
    print(f"{len(vals):,} clinic notes in the file, {cur.rowcount:,} are here already")
    cur.execute("""ALTER TABLE t_note ADD patient_id bigint, ADD encounter_id bigint""")
    cur.execute("UPDATE t_note t SET patient_id = a.patient_id FROM royan_hope_patient_alias a WHERE a.hope_patient_id = t.pid")
    cur.execute("""UPDATE t_note t SET patient_id = p.id FROM royan_patients p WHERE t.patient_id IS NULL AND p.external_source = 'hope' AND p.external_id = t.pid""")
    # the visit nearest in time, as the import did it: Hope kept no link between a note and its visit
    cur.execute("""UPDATE t_note t SET encounter_id = (SELECT e.id FROM royan_encounters e WHERE e.patient_id = t.patient_id AND e.external_source = 'hope'
                    ORDER BY abs(extract(epoch FROM e.created_at - t.at)) LIMIT 1) WHERE t.patient_id IS NOT NULL""")
    cur.execute("""INSERT INTO royan_encounter_notes (encounter_id, patient_id, note_type, content, subjective, objective, assessment, plan, author_name,
                          created_at, external_source, external_id)
                   SELECT encounter_id, patient_id, kind, body, s, o, a, p, by_name, at, 'hope', 'note:' || id FROM t_note WHERE encounter_id IS NOT NULL
                   ON CONFLICT DO NOTHING RETURNING care_setting""")
    got = [r[0] for r in cur.fetchall()]
    print(f"{len(got):,} added ({got.count('inpatient'):,} inpatient)")
    cur.execute("SELECT count(*) FILTER (WHERE patient_id IS NULL), count(*) FILTER (WHERE patient_id IS NOT NULL AND encounter_id IS NULL) FROM t_note")
    print("left out: %s whose patient is not here, %s whose patient has no visit from Hope" % cur.fetchone())
    keep()

if rows["add"]:
    cur.execute("CREATE TEMP TABLE t_add (id text, at timestamptz, by_name text, body text)")
    execute_values(cur, "INSERT INTO t_add VALUES %s", [(r["id"], r["at"] + "+00", r.get("by"), r["text"]) for r in rows["add"]], page_size=1000)
    cur.execute(f"""INSERT INTO royan_encounter_note_addenda (note_id, content, author_name, created_at, kind, reason)
                    SELECT n.id, t.body, t.by_name, t.at, 'addendum', 'Added in Hope' FROM t_add t JOIN royan_encounter_notes n ON {THE_NOTE.format(id='t.id')}
                     WHERE NOT EXISTS (SELECT 1 FROM royan_encounter_note_addenda x WHERE x.note_id = n.id AND x.reason = 'Added in Hope')""")
    print(f"{len(rows['add']):,} additions in the file, {cur.rowcount:,} put on their notes")
    keep()

if rows["extra"]:
    cur.execute("CREATE TEMP TABLE t_extra (id text, cc text, ros text, n int)")
    execute_values(cur, "INSERT INTO t_extra VALUES %s", [(r["id"], r.get("cc"), r.get("ros"), i // BATCH) for i, r in enumerate(rows["extra"])], page_size=5000)
    cur.execute("CREATE INDEX ON t_extra (n)")
    cur.execute("ANALYZE t_extra")
    keep()
    done = 0
    for part in range(len(rows["extra"]) // BATCH + 1):   # a part at a time, so nobody waits for it
        quiet()
        # a note somebody has modified in Roy is left as they wrote it
        cur.execute("""UPDATE royan_encounter_notes n SET subjective = concat_ws(E'\\n', 'Chief complaint: ' || t.cc, NULLIF(n.subjective, ''), 'Review of systems: ' || t.ros)
                         FROM t_extra t WHERE t.n = %s AND n.external_source = 'hope' AND n.external_id = t.id AND n.note_type IN ('soap', 'general') AND n.corrected_at IS NULL
                          AND COALESCE(n.subjective, '') !~ '(^|\\n)(Chief complaint|Review of systems): '""", (part,))
        done += cur.rowcount
        keep()
    print(f"{len(rows['extra']):,} complaints and reviews in the file, {done:,} put back on their notes")

if SAVE:
    conn.commit()
    print("Saved.")
else:
    conn.rollback()
    print("Counted only, nothing saved. Run it again with --save to keep it.")
