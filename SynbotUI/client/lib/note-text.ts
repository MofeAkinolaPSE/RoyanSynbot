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

export type NotePrintFilter = { kind?: "doctor" | "nursing"; encounter?: number | string; note?: number | string };

/** Open the printable notes for a patient (all, one kind, one visit, or one note) in a new tab. */
export function printNotes(mrn: string, f: NotePrintFilter = {}) {
  const p = new URLSearchParams({ notes: "1" });
  if (f.kind) p.set("kind", f.kind);
  if (f.encounter != null) p.set("encounter", String(f.encounter));
  if (f.note != null) p.set("note", String(f.note));
  window.open(`#/hospital/patients/${encodeURIComponent(mrn)}/record-print?${p.toString()}`, "_blank");
}
