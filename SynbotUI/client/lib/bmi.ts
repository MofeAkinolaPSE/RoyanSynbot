/** Body mass index from weight (kg) and height (cm), the way the nurses work it out (nurses, 23 Dec 2026).
 *  Empty when either is missing or the height is not a person's. */
export function bmiOf(weight: string | number | null | undefined, height: string | number | null | undefined): string {
  const w = Number(weight), h = Number(height) / 100;
  return w > 0 && h > 0.3 ? (w / (h * h)).toFixed(1) : "";
}
