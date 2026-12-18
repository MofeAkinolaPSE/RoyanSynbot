/** What tells two patients of the same name apart in a list of matches: date of birth, then sex and phone (Scancare, 18 Dec 2026). */
export function bornOn(v?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ""));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}
export function patientLine(p: any): string {
  const born = bornOn(p?.date_of_birth), g = String(p?.gender ?? "").toLowerCase();
  return [born ? `Born ${born}` : "No date of birth", g.startsWith("f") ? "Female" : g.startsWith("m") ? "Male" : "", p?.phone].filter(Boolean).join(" · ");
}
/** A date of birth as it is typed, day first: 12051990 becomes 12/05/1990. Typed, not picked: a computer set to American dates
 *  shows the month first, and the year is many clicks away. */
export function typeBorn(v: string): string {
  const d = v.replace(/\D/g, "").slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join("/");
}
/** What is sent to the patient search: the name, and the date once it is complete. */
export function findTerm(name: string, born: string): string {
  return [name.trim().length >= 2 ? name.trim() : "", born.length === 10 ? born : ""].filter(Boolean).join(" ");
}
