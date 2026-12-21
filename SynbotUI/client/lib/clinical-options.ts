export const FREQUENCY_OPTIONS = [
  { value: "once daily", label: "Once daily" },
  { value: "at night", label: "At night (nocte)" },
  { value: "in the morning", label: "In the morning" },
  { value: "twice daily", label: "Twice daily" },
  { value: "morning and night", label: "Morning and night" },
  { value: "three times daily", label: "Three times daily" },
  { value: "four times daily", label: "Four times daily" },
  { value: "every 8 hours", label: "Every 8 hours" },
  { value: "every 6 hours", label: "Every 6 hours" },
  { value: "every 12 hours", label: "Every 12 hours" },
  { value: "every 4 hours", label: "Every 4 hours" },
  { value: "every other day", label: "Every other day" },
  { value: "once weekly", label: "Once a week" },
  { value: "as needed", label: "As needed (PRN)" },
  { value: "stat", label: "Stat (immediately)" },
];

export const ROUTE_OPTIONS = [
  { value: "oral", label: "Oral" },
  { value: "iv", label: "IV" },
  { value: "im", label: "IM" },
  { value: "sc", label: "SC" },
  { value: "topical", label: "Topical" },
  { value: "inhaled", label: "Inhaled" },
  { value: "rectal", label: "Rectal" },
  { value: "sublingual", label: "Sublingual" },
];

/**
 * Duration, unit and dose form were free text in all three prescribing UIs
 * while drug name and frequency were pickers — an inconsistency that produced
 * "5/7", "5 days", "five days" and "5d" for the same instruction.
 *
 * A course can be any length ("6 days", client 21 Dec 2026): the number is typed, its unit picked, and every
 * screen writes it the same way (components/shared/DurationInput.tsx).
 */
export const DURATION_UNITS = [
  { value: "day", label: "days" },
  { value: "week", label: "weeks" },
  { value: "month", label: "months" },
  { value: "ongoing", label: "Ongoing / repeat" },
  { value: "single dose", label: "Single dose" },
];
/** "6 days" -> { n: "6", unit: "day" }; "ongoing" and "single dose" have no number. */
export function splitDuration(v?: string): { n: string; unit: string } {
  const d = (v ?? "").toLowerCase().trim();
  if (d === "ongoing" || d === "single dose") return { n: "", unit: d };
  const m = d.match(/^(\d*)\s*(day|week|month)?/);
  return { n: m?.[1] ?? "", unit: m?.[2] ?? "day" };
}
export const joinDuration = (n: string, unit: string) =>
  unit === "ongoing" || unit === "single dose" ? unit : Number(n) > 0 ? `${Number(n)} ${unit}${Number(n) === 1 ? "" : "s"}` : "";

/** Dispensing units. Mirrors royan_drug_formulary.unit. */
export const UNIT_OPTIONS = [
  { value: "tablet", label: "Tablet(s)" },
  { value: "capsule", label: "Capsule(s)" },
  { value: "ml", label: "mL" },
  { value: "bottle", label: "Bottle(s)" },
  { value: "vial", label: "Vial(s)" },
  { value: "ampoule", label: "Ampoule(s)" },
  { value: "sachet", label: "Sachet(s)" },
  { value: "tube", label: "Tube(s)" },
  { value: "suppository", label: "Suppository(ies)" },
  { value: "bag", label: "Bag(s)" },
  { value: "inhaler", label: "Inhaler(s)" },
  { value: "unit", label: "Unit(s)" },
  { value: "drop", label: "Drop(s)" },
  { value: "puff", label: "Puff(s)" },
];

/** Matches the `form` CHECK constraint on royan_drug_formulary (migration 130). */
export const DOSE_FORM_OPTIONS = [
  { value: "tablet", label: "Tablet" },
  { value: "capsule", label: "Capsule" },
  { value: "syrup", label: "Syrup" },
  { value: "injection", label: "Injection" },
  { value: "cream", label: "Cream" },
  { value: "ointment", label: "Ointment" },
  { value: "drops", label: "Drops" },
  { value: "inhaler", label: "Inhaler" },
  { value: "patch", label: "Patch" },
  { value: "suppository", label: "Suppository" },
  { value: "other", label: "Other" },
];

/**
 * Doses per day implied by a frequency, or null when it can't be known (PRN).
 * Drives the automatic quantity ("it should automatically calculate" — MD).
 */
export function dosesPerDay(frequency?: string): number | null {
  switch ((frequency ?? "").toLowerCase().trim()) {
    case "once daily": case "at night": case "in the morning": return 1;
    case "every other day": return 1 / 2;
    case "once weekly": return 1 / 7;
    case "every 4 hours": return 6;
    case "twice daily": case "morning and night": return 2;
    case "three times daily": return 3;
    case "four times daily": return 4;
    case "every 12 hours": return 2;
    case "every 8 hours": return 3;
    case "every 6 hours": return 4;
    case "stat": return 1;
    case "single dose": return 1;
    case "as needed": return null; // PRN — how many is clinical judgement, not arithmetic
    default: return null;
  }
}

/** Number of days a duration covers, or null for open-ended / single-dose. */
export function durationToDays(duration?: string): number | null {
  const d = (duration ?? "").toLowerCase().trim();
  if (!d || d === "ongoing" || d === "single dose" || d === "stat") return null;
  const m = d.match(/(\d+(?:\.\d+)?)\s*(days?|weeks?|months?|d|w|m)?/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!isFinite(n) || n <= 0) return null;
  const u = m[2] ?? "day";
  if (u.startsWith("w")) return n * 7;
  if (u.startsWith("month") || u === "m") return n * 30;
  return n;
}

// Units that are dispensed one-per-dose, so quantity = doses/day × days.
// mL / bottle / tube / drop / puff depend on a per-dose volume we don't capture,
// so they are deliberately left for the prescriber to enter.
const COUNTABLE_UNITS = new Set(["tablet", "capsule", "suppository", "sachet", "ampoule", "vial"]);

/**
 * Auto quantity for a prescription: doses/day × days, for countable units.
 * Returns null when it can't be computed (PRN, open-ended, or a volume unit),
 * in which case the prescriber keeps whatever quantity is there.
 */
export function computeDispenseQuantity(frequency?: string, duration?: string, unit?: string, perDose?: string | number): number | null {
  if (!COUNTABLE_UNITS.has((unit ?? "").toLowerCase().trim())) return null;
  const perDay = dosesPerDay(frequency);
  const days = durationToDays(duration);
  if (!perDay || !days) return null;
  // tablets per dose x doses a day x days, e.g. 2 x 3 x 5 = 30
  const each = Number(perDose) > 0 ? Number(perDose) : 1;
  return Math.max(1, Math.ceil(each * perDay * days - 1e-9));
}

/** How many tablets / capsules make one dose. */
export const PER_DOSE_OPTIONS = [
  { value: "0.5", label: "½" }, { value: "1", label: "1" }, { value: "1.5", label: "1½" },
  { value: "2", label: "2" }, { value: "3", label: "3" }, { value: "4", label: "4" },
];

/**
 * Pull a strength out of a drug name, e.g. "AMLODIPINE 5MG" -> "5mg",
 * "AMOXICILLIN 125MG /5ML SYRUP" -> "125mg/5ml". Used to prefill Dosage when a
 * drug is picked: every row in royan_drug_formulary has a NULL `strength`
 * column but ~2/3 carry the strength in the name, so parsing the name is the
 * only way the "dosage fills itself" ask actually fires. Returns undefined when
 * no strength token is present (the prescriber then types it).
 */
export function strengthFromName(name?: string | null): string | undefined {
  if (!name) return undefined;
  const m = name.match(
    /(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|%)\s*(?:\/\s*(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|%)?)?/i,
  );
  if (!m) return undefined;
  let out = `${m[1]}${m[2].toLowerCase()}`;
  if (m[3]) out += `/${m[3]}${(m[4] ?? "").toLowerCase()}`;
  return out;
}

/**
 * Sensible dispensing unit for a drug's dose form, used to prefill Unit when a
 * drug is picked. The formulary carries its own `unit`, which wins; this is the
 * fallback for rows where it is blank.
 */
export function unitForDoseForm(form?: string | null): string | undefined {
  switch ((form ?? "").toLowerCase()) {
    case "tablet": return "tablet";
    case "capsule": return "capsule";
    case "syrup": return "ml";
    case "injection": return "vial";
    case "drops": return "drop";
    case "inhaler": return "puff";
    case "suppository": return "suppository";
    case "cream":
    case "ointment": return "tube";
    default: return undefined;
  }
}
