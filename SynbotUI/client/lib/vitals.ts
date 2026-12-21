/** The vitals of a patient in words: one list for every place that shows them, and the line that goes into a note. */
export type Vitals = Record<string, any>;

export function vitalsParts(v?: Vitals | null): { label: string; value: string }[] {
  if (!v) return [];
  const has = (x: any) => x != null && x !== "" && Number(x) !== 0;
  return [
    has(v.bp_systolic) && has(v.bp_diastolic) && { label: "BP", value: `${v.bp_systolic}/${v.bp_diastolic}` },
    has(v.temperature) && { label: "Temp", value: `${Number(v.temperature)}°C` },
    has(v.pulse) && { label: "Pulse", value: `${v.pulse}` },
    has(v.respiratory_rate) && { label: "RR", value: `${v.respiratory_rate}` },
    has(v.spo2) && { label: "SpO₂", value: `${v.spo2}%` },
    has(v.weight) && { label: "Weight", value: `${Number(v.weight)} kg` },
    has(v.height) && { label: "Height", value: `${Number(v.height)} cm` },
    has(v.blood_glucose) && { label: "Glucose", value: `${Number(v.blood_glucose)}` },
    v.pain_score != null && v.pain_score !== "" && { label: "Pain", value: `${v.pain_score}/10` },
  ].filter(Boolean) as { label: string; value: string }[];
}

export const vitalsAt = (v?: Vitals | null): Date | null => (v?.recorded_at || v?.created_at ? new Date(v.recorded_at ?? v.created_at) : null);

/** Taken on another day: said plainly, so last month's blood pressure is never read as today's. */
export const vitalsAreOld = (v?: Vitals | null, now = new Date()) => { const d = vitalsAt(v); return !!d && d.toDateString() !== now.toDateString(); };

export function vitalsWhen(v?: Vitals | null): string {
  const d = vitalsAt(v);
  if (!d) return "";
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return vitalsAreOld(v) ? `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${time}` : `today, ${time}`;
}

export const vitalsText = (v?: Vitals | null): string => {
  const p = vitalsParts(v);
  return p.length ? `Vitals (${vitalsWhen(v)}): ${p.map((x) => `${x.label} ${x.value}`).join(", ")}` : "";
};
