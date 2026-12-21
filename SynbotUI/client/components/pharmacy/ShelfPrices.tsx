import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { belowCostReason } from "@/components/books/UnitCostsPanel";
import { HelpHint } from "@/components/help/HelpHint";
import { Margin } from "@/components/pharmacy/DrugPrice";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { books, naira } from "@/lib/books-api";

/** What is on the shelf now, each batch with its cost, what it sells at today and the margin on that price. */
export function ShelfPrices({ name, batches, price, canEdit }: { name: string; batches: any[]; price: number | null; canEdit: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [edit, setEdit] = useState<{ id: number; value: string } | null>(null);
  const save = useMutation({
    mutationFn: async ({ b, value }: { b: any; value: string }) => {
      const p = value.trim() === "" ? null : Number(value);
      const cost = b.is_free ? 0 : Number(b.unit_cost) || 0;
      let reason: string | undefined;
      if (p != null && cost && p < cost) {
        const why = belowCostReason(`${name}, batch ${b.batch_number}`, p, cost);
        if (!why) return null;
        reason = why;
      }
      return books.post(`/inventory/batches/${b.id}/selling-price`, { price: p, reason });
    },
    onSuccess: (r: any) => {
      if (!r) return;
      setEdit(null);
      toast({ title: r.selling_price ? `This batch sells at ${naira(r.selling_price)}` : "This batch sells at the drug's price again" });
      void qc.invalidateQueries();
    },
    onError: (e: any) => toast({ title: "Could not set the price", description: e?.message, variant: "destructive" }),
  });
  if (!batches.length) return <p className="text-xs text-muted-foreground">None on the shelf now.</p>;
  return (
    <div className="space-y-1.5" data-tour-id="drug-shelf-prices">
      <p className="text-xs text-muted-foreground">On the shelf now. A batch sells at the price above unless you give it its own.</p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-2 py-1.5">Batch</th><th className="px-2 py-1.5 text-right">Left</th><th className="px-2 py-1.5 text-right">Cost</th>
              <th className="px-2 py-1.5 text-right">Sells at</th><th className="px-2 py-1.5 text-right">Margin <HelpHint id="pharmacy-batch-margin" side="left" align="end" /></th><th className="px-2 py-1.5">Expiry</th>
              {canEdit && <th className="w-[1%]" />}
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => {
              const own = Number(b.selling_price) > 0;
              const sells = own ? Number(b.selling_price) : price;
              const cost = b.is_free ? 0 : Number(b.unit_cost) || null;
              const editing = edit?.id === b.id;
              return (
                <tr key={b.id} className="border-t">
                  <td className="px-2 py-1.5 font-mono">{b.batch_number}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{Number(b.quantity_on_hand).toLocaleString()}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{b.is_free ? "Free" : cost ? naira(cost) : "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {editing
                      ? <Input autoFocus type="number" min="0" step="0.01" aria-label={`Price of batch ${b.batch_number}`} placeholder={price != null ? String(price) : ""} className="ml-auto h-8 w-24 text-right"
                          value={edit!.value} onChange={(e) => setEdit({ id: b.id, value: e.target.value })}
                          onKeyDown={(e) => { if (e.key === "Enter") save.mutate({ b, value: edit!.value }); if (e.key === "Escape") { e.stopPropagation(); setEdit(null); } }} />
                      : <>{sells != null ? naira(sells) : "No price"}{own && <span className="block text-muted-foreground">its own price</span>}</>}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums"><Margin price={editing && Number(edit!.value) > 0 ? Number(edit!.value) : sells} cost={cost} /></td>
                  <td className="px-2 py-1.5 text-muted-foreground">{b.expiry_date ?? "—"}</td>
                  {canEdit && (
                    <td className="whitespace-nowrap px-2 py-1">
                      {editing
                        ? <span className="flex gap-1"><Button size="sm" className="h-7 px-2 text-xs" disabled={save.isPending} onClick={() => save.mutate({ b, value: edit!.value })}>{save.isPending && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}Save</Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setEdit(null)}>Cancel</Button></span>
                        : <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setEdit({ id: b.id, value: own ? String(Number(b.selling_price)) : "" })}><Pencil className="h-3 w-3" /> Own price</Button>}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Who changed the price, when, from what to what: kept for good in the audit trail. */
export function PriceHistory({ formularyId }: { formularyId: number | string }) {
  const q = useQuery({ queryKey: ["drug-price-history", String(formularyId)], queryFn: () => api.hospital.pharmacy.inventory.priceHistory(formularyId) });
  const rows: any[] = q.data?.changes ?? [];
  if (q.isError) return <p className="text-xs text-red-600">The list of price changes could not be loaded.</p>;
  if (!rows.length) return null;
  return (
    <section className="rounded-md border p-3">
      <p className="mb-1.5 text-xs font-semibold">Price changes</p>
      <ul className="max-h-56 space-y-1 overflow-y-auto text-xs">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap gap-x-2">
            <span className="text-muted-foreground">{new Date(r.at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
            <span className="tabular-nums">{r.batch ? `Batch ${r.batch}: ` : ""}{r.before ? naira(r.before) : r.batch ? "the drug's price" : "no price"} → <b>{r.after ? naira(r.after) : "the drug's price"}</b></span>
            <span>{r.by}</span>
            {r.reason && <span className="text-muted-foreground">({r.reason})</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
