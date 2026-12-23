import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const METHODS: [string, string][] = [["cash", "Cash"], ["transfer", "Transfer"], ["pos", "POS"], ["cheque", "Cheque"]];
const same = (a?: string) => ({ card: "pos" } as Record<string, string>)[String(a ?? "").toLowerCase()] ?? String(a ?? "").toLowerCase();
export const methodName = (m?: string) => METHODS.find(([v]) => v === same(m))?.[1] ?? (m ? `${m[0].toUpperCase()}${m.slice(1).toLowerCase()}` : "");

/** How a payment was really made (client, 18 Dec 2026: a transfer showed as cash). One press puts it right on the receipt,
 *  in the day's cash / POS / transfer split and in the books; the amount and the receipt number stay. */
export function PaymentMethodFix({ kind, id, method }: { kind: "payment" | "deposit"; id: string | number; method?: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const save = useMutation({
    mutationFn: (to: string) => api.cashierDay.correctMethod({ kind, id: String(id), method: to }),
    onSuccess: (r: any) => {
      toast({ title: `${r.receipt}: now ${methodName(r.to)}, not ${methodName(r.from)}`, description: r.recount ? "This day was already counted: check the count and submit it again." : "The end of day and the books follow." });
      setOpen(false);
      for (const k of ["cashier-day", "patient-wallet", "hospital-bills", "billing-panel-detail"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => toast({ title: "Not changed", description: e?.message, variant: "destructive" }),
  });
  return (
    <span className="inline-flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
      {!open ? (
        <button type="button" className="whitespace-nowrap font-medium text-primary underline underline-offset-2" title="It was paid another way" onClick={() => setOpen(true)}>Change</button>
      ) : save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <>
        <span className="text-muted-foreground">It was</span>
        {METHODS.filter(([v]) => v !== same(method)).map(([v, l]) => <Button key={v} size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => save.mutate(v)}>{l}</Button>)}
        <button type="button" className="text-muted-foreground underline" onClick={() => setOpen(false)}>Cancel</button>
      </>}
    </span>
  );
}
