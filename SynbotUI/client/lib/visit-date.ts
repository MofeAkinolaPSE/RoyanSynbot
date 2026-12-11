/**
 * How a visit's date reads.
 *
 * Imported (Hope) visits were dated after the import from what happened on them
 * (date_source: records / matched), from Hope's visit numbering (estimated), or
 * not at all (unknown). Hope kept days, not times, so a midnight timestamp is
 * shown as a day only; an estimate carries "≈" so nobody takes it as exact.
 */
export function visitDate(v: { created_at?: string | null; started_at?: string | null; date_source?: string | null }, withTime = true): string {
  const at = v.started_at ?? v.created_at;
  if (!at || v.date_source === "unknown") return "Date unknown";
  const d = new Date(at);
  const dayOnly = !withTime || (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0);
  const s = d.toLocaleString("en-GB", dayOnly
    ? { day: "numeric", month: "short", year: "numeric" }
    : { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return v.date_source === "estimated" ? `≈ ${s}` : s;
}

export const DATE_SOURCE_HINT: Record<string, string> = {
  records: "Date taken from what was billed, prescribed or tested on this visit (imported record).",
  matched: "Date matched to the day this patient was billed, dispensed or tested (imported record).",
  estimated: "Approximate date: placed by the old system's visit numbering (imported record).",
  unknown: "The imported record carries no date.",
};
