/**
 * What the printed record is made of (client, 31 Dec 2026: the admission print "is not showing the patient's vital
 * signs... it should show on it", and the page should read as a structured clinical document, not a run of text).
 */

/** A piece of a note's text: a line, a "Label: value" line, or a table pasted from a results screen. */
export type NoteBlock =
  | { kind: "line"; text: string }
  | { kind: "field"; label: string; text: string }
  | { kind: "table"; head: string[] | null; rows: string[][] };

const LABEL = /^([A-Z][A-Za-z0-9 /&()'.,-]{1,48}?):\s*(.*)$/;

/**
 * A results table copied from a screen pastes as tab-separated lines; on paper the tabs collapse and the columns run
 * together ("White blood cells (WBC) 21.8 x10^9/L 4.0 - 10.0"). Two or more tabbed lines in a row print as a table.
 * "Review of systems: Test<TAB>Result..." - the label typed before the paste - stays a label above the table.
 */
export function noteBlocks(text: string): NoteBlock[] {
  const out: NoteBlock[] = [];
  const lines = text.split("\n");
  let run: string[][] = [];
  const flush = () => {
    if (run.length >= 2) {
      const first = run[0];
      const isHead = first.every((c) => !/\d/.test(c)) && run.slice(1).some((r) => r.some((c) => /\d/.test(c)));
      const width = Math.max(...run.map((r) => r.length));
      const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
      out.push({ kind: "table", head: isHead ? pad(first) : null, rows: (isHead ? run.slice(1) : run).map(pad) });
    } else if (run.length === 1) {
      out.push(lineBlock(run[0].join("  ")));
    }
    run = [];
  };
  for (const raw of lines) {
    if (raw.includes("\t")) {
      let line = raw;
      const m = run.length === 0 ? line.match(LABEL) : null;
      if (m && !m[1].includes("\t") && m[2].includes("\t")) {
        out.push({ kind: "field", label: m[1], text: "" });
        line = m[2];
      }
      const cells = line.split("\t").map((c) => c.trim());
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.length) run.push(cells);
      continue;
    }
    flush();
    if (raw.trim()) out.push(lineBlock(raw.trim()));
    else if (out.length && out[out.length - 1].kind !== "line") out.push({ kind: "line", text: "" });
  }
  flush();
  // A label with nothing after it that is not followed by its table is just a line.
  return out.filter((b, i) => !(b.kind === "line" && !b.text && (i === 0 || i === out.length - 1)));
}

function lineBlock(line: string): NoteBlock {
  const m = line.match(LABEL);
  return m && m[2] ? { kind: "field", label: m[1], text: m[2] } : { kind: "line", text: line };
}

/** The vital signs the print shows, in the order nurses read them. */
export const VITAL_COLUMNS: { key: string; label: string; unit: string; get: (v: any) => string }[] = [
  { key: "temperature", label: "Temp", unit: "°C", get: (v) => num(v.temperature) },
  { key: "pulse", label: "Pulse", unit: "/min", get: (v) => num(v.pulse) },
  { key: "respiratory_rate", label: "Resp. rate", unit: "/min", get: (v) => num(v.respiratory_rate) },
  { key: "bp", label: "BP", unit: "mmHg", get: (v) => (v.bp_systolic != null || v.bp_diastolic != null ? `${num(v.bp_systolic) || "–"}/${num(v.bp_diastolic) || "–"}` : "") },
  { key: "spo2", label: "SpO₂", unit: "%", get: (v) => num(v.spo2) },
  { key: "weight", label: "Weight", unit: "kg", get: (v) => num(v.weight) },
  { key: "height", label: "Height", unit: "cm", get: (v) => num(v.height) },
  { key: "bmi", label: "BMI", unit: "", get: (v) => num(v.bmi) },
  { key: "pain_score", label: "Pain", unit: "/10", get: (v) => num(v.pain_score) },
  { key: "gcs", label: "GCS", unit: "/15", get: (v) => num(v.gcs) },
  { key: "blood_glucose", label: "Glucose", unit: "mmol/L", get: (v) => num(v.blood_glucose) },
];

/** The local calendar day of a time, "2026-12-28". */
export const dayKey = (v: unknown) => new Date(String(v)).toLocaleDateString("en-CA");

/** "37.50" -> "37.5"; nothing -> "". */
export function num(v: unknown): string {
  if (v == null || v === "") return "";
  const n = Number(v);
  return isNaN(n) ? String(v) : String(Math.round(n * 100) / 100);
}

/** Only the columns something was recorded in, so a triage set of four readings is not a row of empty boxes. */
export function vitalColumns(rows: any[]) {
  return VITAL_COLUMNS.filter((c) => rows.some((r) => c.get(r) !== ""));
}

/**
 * The readings that go with a printed visit. One note printed alone (the admission note) takes the readings taken up
 * to the note - the ones the doctor saw - or, when none came before it, the visit's first; other prints take the
 * visit's readings, a stay's only those in the stay. Oldest first, as a chart reads.
 */
export function vitalsFor(all: any[], opts: { noteAt?: string | null; from?: string | null; to?: string | null; max?: number }): { rows: any[]; more: number } {
  const t = (v: unknown) => new Date(String(v)).getTime();
  let rows = [...all].sort((a, b) => t(a.recorded_at) - t(b.recorded_at));
  if (opts.from) rows = rows.filter((r) => dayKey(r.recorded_at) >= dayKey(opts.from));
  if (opts.to) rows = rows.filter((r) => dayKey(r.recorded_at) <= dayKey(opts.to));
  if (opts.noteAt) {
    const until = t(opts.noteAt) + 30 * 60_000;
    const before = rows.filter((r) => t(r.recorded_at) <= until);
    rows = before.length ? before : rows.slice(0, 1);
  }
  const max = opts.max ?? Infinity;
  const more = Math.max(0, rows.length - max);
  return { rows: more ? rows.slice(-max) : rows, more };
}
