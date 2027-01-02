// Every CSV report ends with a Total line (client, 2 Jan 2027): each column of amounts or counts is added up, so the
// sums are there without a spreadsheet. A column of numbers that are not quantities (account and phone numbers,
// codes, ids, rates, years, dates) is left blank, and a table that already ends in its own total gets no second one.

const NOT_A_QUANTITY = /(number|\bno\.?$|\bnos?\b|\bid\b|_id$|code|phone|mobile|mrn|hospital n|account|rate\b|percent|%|\byear|\bage\b|\bdates?\b|_at$|^day$|^time$|\bbvn\b|\bnin\b|\bref\b|reference|running)/i;
const AMOUNT = /^\(?-?₦?\s?-?[\d,]*\.?\d+\)?$/;

const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || !AMOUNT.test(s) || /^0\d/.test(s.replace(/[(₦\s-]/g, ""))) return null;      // 0254... is an account, not a number
  const n = Number(s.replace(/[₦,\s()]/g, ""));
  return Number.isFinite(n) ? (s.startsWith("(") ? -Math.abs(n) : n) : null;
};

/** The Total line for a table: header labels and the rows' cells, in column order. Null when nothing can be added. */
export function totalsRow(labels: string[], rows: unknown[][]): (string | number)[] | null {
  if (rows.length < 2) return null;
  const last = rows[rows.length - 1];
  if (last?.some((c) => /^\s*(grand )?totals?\b/i.test(String(c ?? "")))) return null;
  let any = false;
  const out: (string | number)[] = labels.map((label, j): string | number => {
    if (NOT_A_QUANTITY.test(String(label ?? ""))) return "";
    let sum = 0, seen = 0;
    for (const r of rows) {
      const c = r[j];
      if (c === null || c === undefined || c === "" || c === "—") continue;
      const n = num(c);
      if (n === null) return "";
      sum += n;
      seen++;
    }
    if (!seen) return "";
    any = true;
    return Math.round(sum * 100) / 100;
  });
  const blank = out.indexOf("");             // the word goes in the first column with nothing to add (the name, mostly)
  if (!any || blank < 0) return null;
  out[blank] = "Total";
  return out;
}
