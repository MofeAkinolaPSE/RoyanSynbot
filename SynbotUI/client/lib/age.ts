/**
 * A patient's age and sex in a few letters, for queues: "34 y · F", "8 mo · M", "12 d · F" (lab, 22 Dec 2026: age and
 * gender on the Order Queue). Babies in months or days, because the lab's normal ranges change with them.
 */
export function ageText(dob?: string | null, now: Date = new Date()): string {
  if (!dob) return "";
  const d = new Date(String(dob).slice(0, 10) + "T00:00:00");
  if (isNaN(d.getTime()) || d > now) return "";
  let months = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth();
  if (now.getDate() < d.getDate()) months -= 1;
  if (months >= 24) return `${Math.floor(months / 12)} y`;
  if (months >= 1) return `${months} mo`;
  return `${Math.floor((now.getTime() - d.getTime()) / 86_400_000)} d`;
}

export function sexLetter(gender?: string | null): string {
  const g = String(gender ?? "").trim().toLowerCase();
  return g.startsWith("f") ? "F" : g.startsWith("m") ? "M" : "";
}

export function ageSex(dob?: string | null, gender?: string | null, now?: Date): string {
  return [ageText(dob, now), sexLetter(gender)].filter(Boolean).join(" · ");
}
