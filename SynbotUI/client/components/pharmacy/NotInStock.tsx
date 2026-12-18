/** The medicines that match the search but cannot be given out: none on the shelf that is in date (client, 18 Dec 2026). */
export function NotInStock({ data }: { data?: any }) {
  const names: string[] = data?.not_in_stock ?? [];
  if (!names.length) return null;
  return <p className="border-t px-3 py-1.5 text-xs text-muted-foreground"><span className="font-medium">Not in stock:</span> {names.join(", ")}</p>;
}
