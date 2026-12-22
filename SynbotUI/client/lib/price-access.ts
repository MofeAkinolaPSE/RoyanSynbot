/**
 * Who may change prices (client, 22 Dec 2026), the same rules as backend/src/services/grants.py, for User Access to
 * show and switch. Two switches on every person:
 *   all prices  an admin has it unless switched off ("no_prices"); anybody else only when given it ("prices")
 *   own list    a department's own prices (lab tests, Scancare scans, drugs, vaccines, store stock, HMO tariffs), on for
 *               those roles unless switched off ("no_own_prices")
 */
const OWN_LISTS: [string[], string][] = [
  [["lab", "lab_senior"], "laboratory test prices"],
  [["radiology", "ops"], "Scancare's scan prices"],
  [["pharmacist"], "drug selling prices"],
  [["nurse", "ops", "store", "stores", "pharmacist", "pharmacy"], "vaccine prices"],
  [["pharmacist", "pharmacy", "lab", "lab_tech", "laboratory", "nurse", "doctor", "ops", "store", "stores"], "department stock prices"],
  [["hmo"], "HMO tariffs"],
];

export function ownPriceLists(roles: string[]): string[] {
  return OWN_LISTS.filter(([keep]) => roles.some((r) => keep.includes(r))).map(([, label]) => label);
}

export function canChangeAllPrices(roles: string[], grants: string[]): boolean {
  return roles.includes("admin") ? !grants.includes("no_prices") : grants.includes("prices");
}

export function canChangeOwnPrices(roles: string[], grants: string[]): boolean {
  return ownPriceLists(roles).length > 0 && !grants.includes("no_own_prices");
}

/** The grants after a switch: all prices on or off, or the department's own list on or off. */
export function switchPrices(roles: string[], grants: string[], which: "all" | "own", on: boolean): string[] {
  const keep = (drop: string[]) => grants.filter((g) => !drop.includes(g));
  if (which === "own") return on ? keep(["no_own_prices"]) : [...keep(["no_own_prices"]), "no_own_prices"];
  if (roles.includes("admin")) return on ? keep(["no_prices", "prices"]) : [...keep(["no_prices", "prices"]), "no_prices"];
  return on ? [...keep(["prices", "no_prices"]), "prices"] : keep(["prices", "no_prices"]);
}

/** One word for the users list. */
export function pricesWord(roles: string[], grants: string[]): "All prices" | "Own list" | "No" {
  return canChangeAllPrices(roles, grants) ? "All prices" : canChangeOwnPrices(roles, grants) ? "Own list" : "No";
}
