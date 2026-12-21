/**
 * The same drug issued again and again to one patient, as one line (pharmacy, 21 Dec 2026): a ward patient had 33 lines and
 * the pharmacist added up the saline by hand. The same drug is the same product of the formulary, or the same name; a tablet
 * and an infusion of one medicine stay apart, their quantities cannot be added.
 */
const OVER = ["cancelled", "returned", "discontinued"];
export const drugIsOver = (d: any) => OVER.includes(d?.status);
/** What waits first: to give, given in part, given, then cancelled. */
export const drugRank = (d: any) => (drugIsOver(d) ? 3 : d.status === "dispensed" ? 2 : d.status === "partially_dispensed" ? 1 : 0);
const nameOf = (d: any) => String(d?.drug_name ?? "Drug").trim().replace(/\s+/g, " ").toLowerCase();

export interface DrugGroup {
  key: string; name: string; drugs: any[];
  /** Asked for and handed out, over every line that was not cancelled; what came back is taken off. */
  ordered: number; given: number;
  rank: number;
}

/** What was handed out on one line, less what came back. */
export const drugGiven = (d: any): number =>
  Array.isArray(d.issues) ? d.issues.reduce((n: number, i: any) => n + Number(i.quantity ?? 0), 0) : Number(d.given ?? 0);

export function groupDrugs(drugs: any[]): DrugGroup[] {
  const product = new Map<string, string>();      // a line typed by hand has the name but not the product
  for (const d of drugs) if (d.formulary_id && !product.has(nameOf(d))) product.set(nameOf(d), `f${d.formulary_id}`);
  const by = new Map<string, any[]>();
  for (const d of drugs) {
    const key = d.formulary_id ? `f${d.formulary_id}` : product.get(nameOf(d)) ?? nameOf(d);
    by.set(key, [...(by.get(key) ?? []), d]);
  }
  const sum = (list: any[], f: (d: any) => number) => Math.round(list.reduce((n, d) => n + f(d), 0) * 1000) / 1000;
  return Array.from(by, ([key, list]) => {
    const sorted = [...list].sort((a, b) => drugRank(a) - drugRank(b) || Number(a.id) - Number(b.id));
    const live = sorted.filter((d) => !drugIsOver(d));
    return { key, name: sorted[0].drug_name ?? "Drug", drugs: sorted, rank: drugRank(sorted[0]),
      ordered: sum(live, (d) => Number(d.quantity ?? 0)), given: sum(live, drugGiven) };
  }).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}
