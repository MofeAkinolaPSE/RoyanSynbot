/**
 * How a drug is dosed, read from what it is: tablets are counted, a syrup is taken in mL from one bottle, an injection
 * goes out in vials, a cream is one tube (client, 14 Dec 2026: "a bottle is one - not 2 bottles, 10 of them").
 *
 * The product list is not enough on its own: 286 products are just a "Pack" and every one is marked "oral", injections
 * included, so the name is read too. Nothing here is a clinical recommendation - it offers the usual amounts for the
 * form and works out how many to send; the prescriber changes any of it.
 */
import { computeDispenseQuantity, dosesPerDay, durationToDays, strengthFromName } from "./clinical-options";

export type DoseKind = "count" | "liquid" | "drops" | "injection" | "bag" | "skin" | "puff" | "other";

export interface DoseGuide {
  kind: DoseKind;
  /** What the pharmacy hands over: a tablet, a bottle, a vial... */
  unit: string;
  route: string;
  /** Filled in when the drug is picked; empty when the amount is the prescriber's to say (mL, drops). */
  dosage: string;
  /** One-tap amounts. */
  doses: string[];
  /** "Tablets per dose" - only for what is counted out. */
  perDoseLabel: string | null;
}

const PLURAL: Record<string, string> = {
  tablet: "Tablets", capsule: "Capsules", suppository: "Suppositories", sachet: "Sachets", vial: "Vials", ampoule: "Ampoules", bag: "Bags",
};
const COUNTED = new Set(Object.keys(PLURAL));
export const isCounted = (unit?: string) => COUNTED.has((unit ?? "").toLowerCase().trim());

export function doseKind(d: { name?: string | null; generic_name?: string | null; form?: string | null; unit?: string | null }): DoseKind {
  const n = String(d.generic_name ?? d.name ?? "").toUpperCase();
  const form = String(d.form ?? "").toLowerCase();
  const unit = String(d.unit ?? "").toLowerCase();
  if (form === "suppository" || /SUPPOSIT|PESSAR|\bRECTAL\b/.test(n)) return "count";
  if (["cream", "ointment"].includes(form) || unit === "tube" || /\b(CREAM|OINT|OINTMENT|GEL|LOTION)\b/.test(n)) return "skin";
  if (form === "drops" || unit === "drop" || /\bDROPS?\b/.test(n)) return "drops";
  if (form === "inhaler" || ["inhaler", "puff"].includes(unit) || /\b(INHALER|EVOHALER|TURBUHALER)\b/.test(n)) return "puff";
  if (unit === "bag" || /\b(INFUS|INFUSION|NORMAL SALINE|DEXTROSE SALINE|RINGER'?S?|DARROWS?)\b/.test(n)) return "bag";
  if (form === "injection" || ["vial", "ampoule", "inj"].includes(unit) || /\b(INJ|INJECTION|AMP|VIAL)\b/.test(n)) return "injection";
  if (form === "syrup" || ["ml", "syrup"].includes(unit) || /\b(SYR|SYRUP|SUSP|SUSPENSION|ELIXIR|LINCTUS|MIST|MIXTURE)\b/.test(n)) return "liquid";
  if (["tablet", "capsule"].includes(form) || COUNTED.has(unit) || /\b(TABS?|TABLETS?|CAPS?|CAPSULES?|CAPLETS?)\b/.test(n)) return "count";
  // a "Pack" with a strength in its name ("AMLODIPINE 5MG") is a tablet; gloves and gauze are not
  if (unit !== "bottle" && /\d\s*(MG|MCG)\b(?!\s*\/)/.test(n)) return "count";
  return unit === "bottle" ? "liquid" : "other";
}

export function doseGuide(d: { name?: string | null; generic_name?: string | null; form?: string | null; unit?: string | null; strength?: string | null }): DoseGuide {
  const name = String(d.generic_name ?? d.name ?? "");
  const n = name.toUpperCase();
  const kind = doseKind(d);
  const strength = d.strength || strengthFromName(name) || "";
  const listed = String(d.unit ?? "").toLowerCase();
  switch (kind) {
    case "count": {
      const unit = COUNTED.has(listed) && !["vial", "ampoule", "bag"].includes(listed) ? listed
        : /SUPPOSIT|PESSAR|RECTAL/.test(n) ? "suppository" : /\b(CAPS?|CAPSULES?)\b/.test(n) || d.form === "capsule" ? "capsule" : "tablet";
      return { kind, unit, route: unit === "suppository" ? (/PESSAR|VAGIN/.test(n) ? "other" : "rectal") : "oral",
        dosage: strength, doses: [], perDoseLabel: `${PLURAL[unit]} per dose` };
    }
    case "liquid":
      return { kind, unit: "bottle", route: "oral", dosage: "", doses: ["2.5ml", "5ml", "7.5ml", "10ml", "15ml", "20ml"], perDoseLabel: null };
    case "drops":
      return { kind, unit: "bottle", route: /\b(EYE|EAR|OTO|NASAL|NOSE)/.test(n) ? "topical" : "oral", dosage: "",
        doses: ["1 drop", "2 drops", "3 drops", "0.5ml", "1ml"], perDoseLabel: null };
    case "injection": {
      const unit = listed === "ampoule" || /\bAMP(OULE)?\b/.test(n) ? "ampoule" : "vial";
      return { kind, unit, // IV or IM is the prescriber's to say: some injections must never go into a vein
        route: /INSULIN|CLEXANE|ENOXAPARIN/.test(n) ? "sc" : "",
        dosage: strength.includes("/") || strength.endsWith("%") ? "" : strength, doses: [], perDoseLabel: `${PLURAL[unit]} per dose` };
    }
    case "bag": {
      const size = /(\d+(?:\.\d+)?)\s*(ML|LITRES?|L)\b/.exec(n);
      const vol = size ? `${size[1]}${size[2].startsWith("L") ? "L" : "ml"}` : strength;
      return { kind, unit: "bag", route: "iv", dosage: vol, doses: ["100ml", "250ml", "500ml", "1L"], perDoseLabel: "Bags per dose" };
    }
    case "skin":
      return { kind, unit: "tube", route: "topical", dosage: "Apply thinly", doses: ["Apply thinly", "Apply to the affected area", "Apply to the eye"], perDoseLabel: null };
    case "puff":
      return { kind, unit: "inhaler", route: "inhaled", dosage: "", doses: ["1 puff", "2 puffs", "4 puffs"], perDoseLabel: null };
    default:
      return { kind, unit: "unit", route: "other", dosage: strength || "As directed", doses: ["As directed"], perDoseLabel: null };
  }
}

/** The size of the bottle when the name says it ("... 100ML"), not a strength per mL ("125MG/5ML"). */
export function bottleMl(name?: string | null): number | null {
  for (const m of String(name ?? "").matchAll(/(\/\s*)?(\d+(?:\.\d+)?)\s*ML\b/gi))
    if (!m[1] && Number(m[2]) >= 30) return Number(m[2]);
  return null;
}

/**
 * How many to send. Counted units: per dose x doses a day x days. A bottle, tube or inhaler is one, unless the bottle's
 * size is known and the course needs more. Null: it cannot be worked out (as needed, ongoing), so what is there stays.
 */
export function quantityToSend(f: { name?: string; unit?: string; frequency?: string; duration?: string; dosage?: string; per_dose?: string | number }): number | null {
  const unit = (f.unit ?? "").toLowerCase().trim();
  const perDay = dosesPerDay(f.frequency);
  const days = durationToDays(f.duration);
  const each = Number(f.per_dose) > 0 ? Number(f.per_dose) : 1;
  if (COUNTED.has(unit)) {
    if ((f.frequency ?? "") === "stat" || f.duration === "single dose") return Math.max(1, Math.ceil(each));
    if (unit === "bag") return perDay && days ? Math.max(1, Math.ceil(each * perDay * days)) : null;
    return computeDispenseQuantity(f.frequency, f.duration, unit, each);
  }
  const ml = /^\s*(\d+(?:\.\d+)?)\s*ml\b/i.exec(f.dosage ?? "");
  const total = ml && perDay && days ? Number(ml[1]) * perDay * days : null;
  if (unit === "ml") return total;
  if (unit === "bottle") {
    const size = bottleMl(f.name);
    return total && size ? Math.max(1, Math.ceil(total / size)) : 1;
  }
  return 1;
}

/** "2 tablets (500mg)" when more than one makes a dose; otherwise the dose as written. */
export function doseText(f: { unit?: string; dosage?: string; per_dose?: string | number }): string {
  const n = Number(f.per_dose);
  if (!isCounted(f.unit) || !(n > 0) || n === 1) return f.dosage ?? "";
  return `${f.per_dose} ${n > 1 ? PLURAL[(f.unit ?? "").toLowerCase()].toLowerCase() : f.unit} (${f.dosage})`;
}
