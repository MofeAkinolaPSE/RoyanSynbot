/** Days as yyyy-mm-dd in the hospital's own time. (toISOString gives the UTC day: in Lagos, yesterday until 1 am.) */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function plusDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + n);
  return isoDay(d);
}

/** "Mon 14 Dec" */
export function dayLabel(day: string): string {
  const d = new Date(`${day}T00:00:00`);
  const w = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()];
  const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  return `${w} ${d.getDate()} ${m}`;
}
