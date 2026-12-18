import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { belowCostReason } from "@/components/books/UnitCostsPanel";
import { useToast } from "@/hooks/use-toast";
import { books, naira, type Dict } from "@/lib/books-api";

/** Set what a drug sells for. Below cost it asks why first; new bills charge the new price. */
export function useSetDrugPrice(formularyId: number | string, name: string, cost: number | null) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (price: number) => {
      let extra: Dict = {};
      if (cost != null && price < cost) {
        const reason = belowCostReason(name, price, cost);
        if (!reason) return null;
        extra = { allow_below_cost: true, reason };
      }
      return books.post(`/inventory/items/${formularyId}/selling-price`, { price, ...extra }) as Promise<Dict>;
    },
    onSuccess: (r: Dict | null) => {
      if (!r) return;
      toast({ title: `${name} sells at ${naira(r.selling_price)}`, description: r.before ? `Was ${naira(r.before)}. New bills charge the new price.` : "New bills charge this price." });
      void qc.invalidateQueries();
    },
    onError: (e: any) => toast({ title: "Could not set the price", description: e?.message, variant: "destructive" }),
  });
}

/** The price in use, large, with Change beside it: the first thing on a drug's panel. */
export function DrugPrice({ formularyId, name, price, cost, unit, canEdit }: {
  formularyId: number | string; name: string; price: number | null; cost: number | null; unit?: string | null; canEdit: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = useSetDrugPrice(formularyId, name, cost);
  const save = () => { if (Number(draft) > 0) set.mutate(Number(draft), { onSuccess: (r) => { if (r) setDraft(null); } }); };
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
      <div>
        <p className="text-xs text-muted-foreground">Selling price, for one{unit ? ` ${unit}` : ""}</p>
        <p className="text-lg font-semibold tabular-nums">{price != null ? naira(price) : <span className="text-red-600 dark:text-red-400">No price yet</span>}</p>
        {cost != null && cost > 0 && <p className="text-xs text-muted-foreground">Costs {naira(cost)}</p>}
      </div>
      {canEdit && (draft == null
        ? <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setDraft(price != null ? String(price) : "")}><Pencil className="h-3.5 w-3.5" /> Change price</Button>
        : <div className="flex items-center gap-2">
            <Input autoFocus type="number" min="0" step="0.01" aria-label="New selling price" className="h-9 w-32" value={draft}
              onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setDraft(null); }} />
            <Button size="sm" disabled={!(Number(draft) > 0) || set.isPending} onClick={save}>{set.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
          </div>)}
    </section>
  );
}
