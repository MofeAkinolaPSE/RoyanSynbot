import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";

/**
 * Stock (bin) card for one formulary item — every receipt (in) and dispense (out) in date order with a
 * running balance, read from the operational batches + dispensing history. Shared by the Pharmacy
 * Inventory panel and Roy Books › Stock so both read the identical movement story ("one story").
 */
export function BinCard({ formularyId }: { formularyId: number | string }) {
  const thisYear = new Date().getFullYear();
  const [from, setFrom] = useState(`${thisYear}-01-01`);
  const [to, setTo] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["inventory-bin-card", formularyId, from, to],
    queryFn: () => api.hospital.pharmacy.inventory.binCard(formularyId, { from: from || undefined, to: to || undefined }),
    enabled: formularyId != null,
    staleTime: 60_000,
  });
  const rows: any[] = data?.rows ?? [];
  const periodIn = rows.reduce((s, r) => s + (Number(r.qty_in) || 0), 0);
  const periodOut = rows.reduce((s, r) => s + (Number(r.qty_out) || 0), 0);
  const moveLabel = (m: string) => (m === "RECEIPT" ? "Received" : m === "DISPENSE" ? "Dispensed" : m);

  return (
    <div className="space-y-2">
      <section className="grid grid-cols-3 gap-2 text-sm">
        <div className="rounded-md border p-2.5">
          <p className="text-xs text-muted-foreground">On hand</p>
          <p className="font-semibold tabular-nums">{Number(data?.on_hand ?? 0).toLocaleString()}</p>
        </div>
        <div className="rounded-md border p-2.5">
          <p className="text-xs text-muted-foreground">Stock value</p>
          <p className="font-semibold tabular-nums">₦{Number(data?.value ?? 0).toLocaleString()}</p>
        </div>
        <div className="rounded-md border p-2.5">
          <p className="text-xs text-muted-foreground">Next expiry</p>
          <p className="font-semibold tabular-nums">{data?.next_expiry ?? "—"}</p>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-1.5">
        {([["This year", `${thisYear}-01-01`, ""], ["Last year", `${thisYear - 1}-01-01`, `${thisYear - 1}-12-31`], ["All", "", ""]] as const).map(
          ([lbl, f, t]) => (
            <Button key={lbl} size="sm" variant={from === f && to === t ? "default" : "outline"} className="h-7 text-xs"
              onClick={() => { setFrom(f); setTo(t); }}>{lbl}</Button>
          ))}
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-7 w-auto text-xs" />
        <span className="text-xs text-muted-foreground">to</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-7 w-auto text-xs" />
      </div>

      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-xs tabular-nums">
            <thead className="bg-muted/40">
              <tr className="text-left uppercase tracking-wide text-muted-foreground">
                <th className="px-2 py-1.5">Date</th>
                <th className="px-2 py-1.5">Movement</th>
                <th className="px-2 py-1.5">Reference</th>
                <th className="px-2 py-1.5 text-right">In</th>
                <th className="px-2 py-1.5 text-right">Out</th>
                <th className="px-2 py-1.5 text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t bg-muted/20 font-medium">
                <td className="px-2 py-1.5">{from || to ? from || "—" : "Opening"}</td>
                <td className="px-2 py-1.5 italic text-muted-foreground" colSpan={4}>Opening balance</td>
                <td className="px-2 py-1.5 text-right">{Number(data?.window_opening ?? 0).toLocaleString()}</td>
              </tr>
              {rows.map((r, i) => (
                <tr key={i} className="border-t">
                  <td className="px-2 py-1.5 whitespace-nowrap">{r.date ? new Date(r.date).toLocaleDateString() : "—"}</td>
                  <td className="px-2 py-1.5">
                    <span className={r.movement === "RECEIPT" ? "text-green-600 dark:text-green-400" : "text-foreground"}>{moveLabel(r.movement)}</span>
                  </td>
                  <td className="px-2 py-1.5 font-mono text-muted-foreground">{r.reference || "—"}</td>
                  <td className="px-2 py-1.5 text-right">{r.qty_in ? Number(r.qty_in).toLocaleString() : ""}</td>
                  <td className="px-2 py-1.5 text-right">{r.qty_out ? Number(r.qty_out).toLocaleString() : ""}</td>
                  <td className="px-2 py-1.5 text-right font-medium">{Number(r.balance).toLocaleString()}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr className="border-t"><td colSpan={6} className="px-2 py-4 text-center text-muted-foreground">No movements in this period.</td></tr>
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="border-t bg-muted/30 font-semibold">
                  <td className="px-2 py-1.5" colSpan={3}>Period total · {rows.length} movements</td>
                  <td className="px-2 py-1.5 text-right text-green-600 dark:text-green-400">{periodIn.toLocaleString()}</td>
                  <td className="px-2 py-1.5 text-right">{periodOut.toLocaleString()}</td>
                  <td className="px-2 py-1.5 text-right">{Number(data?.on_hand ?? 0).toLocaleString()}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">
        Built from received batches (in) and dispensing (out). The opening balance carries pre-migration stock
        and any stock adjustments not individually logged, so opening + movements = on hand.
      </p>
    </div>
  );
}
