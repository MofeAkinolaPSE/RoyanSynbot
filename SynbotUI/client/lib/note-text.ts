/**
 * Note text as people should read it. Notes migrated from the old system carry
 * escaping debris: "<br />", literal "\r\n", and "i\\v" where the writer typed
 * "i/v" (or "n\\d" for "n/d"). Shown and printed as written, never stored back.
 */
export function cleanNoteText(s?: string | null): string {
  if (!s) return "";
  return String(s)
    .replace(/<br\s*\/?>(?:\\r\\n|\\n|\r?\n)?/gi, "\n")      // "<br />\r\n" is one line break, not two
    .replace(/\\\\+/g, "/")                  // i\\v -> i/v
    .replace(/\\r\\n|\\n|\\r/g, "\n")         // literal \r\n left by the import
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Nurses' notes vs doctors' notes: the two records of a stay, kept apart. */
export function isNursingNote(n: any): boolean {
  const t = String(n?.note_type ?? "").toLowerCase();
  return t.startsWith("nurs") || t === "handover" || t === "shift";
}

/** Written while the patient was admitted (the server decides when the note is written). */
export function isInpatientNote(n: any): boolean {
  return n?.care_setting === "inpatient";
}

const day = (v: string, year: boolean) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) });
/** "4 Nov – 7 Nov 2026", "since 18 Dec 2026" */
export function stayDates(s?: { from: string; to?: string | null } | null): string {
  if (!s) return "";
  return s.to ? `${day(s.from, new Date(s.from).getFullYear() !== new Date(s.to).getFullYear())} – ${day(s.to, true)}` : `since ${day(s.from, true)}`;
}

export type NotePrintFilter = { kind?: "doctor" | "nursing"; setting?: "inpatient" | "outpatient"; stay?: string; encounter?: number | string; note?: number | string;
  /** The admission note of a stay: the doctors' notes written around the admission, with the vital signs taken then. */
  admission?: { encounter: number | string; at?: string | null } };

/** Open the printable notes for a patient (all, one kind, one visit, or one note) in a new tab. */
export function printNotes(mrn: string, f: NotePrintFilter = {}) {
  const p = new URLSearchParams({ notes: "1" });
  if (f.kind) p.set("kind", f.kind);
  if (f.setting) p.set("setting", f.setting);
  if (f.stay) p.set("stay", f.stay);
  if (f.encounter != null) p.set("encounter", String(f.encounter));
  if (f.note != null) p.set("note", String(f.note));
  if (f.admission) { p.set("admission", String(f.admission.encounter)); if (f.admission.at) p.set("at", f.admission.at); }
  window.open(`#/hospital/patients/${encodeURIComponent(mrn)}/record-print?${p.toString()}`, "_blank");
}
