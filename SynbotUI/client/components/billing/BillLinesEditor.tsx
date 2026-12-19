/**
 * The bill's lines on the Detail tab. On an unpaid bill the cashier can take lines off, change quantities and put
 * the visit's other orders back on (e.g. the patient can only pay for 2 of the 4 tests); the total follows.
 * Saving voids the old bill and raises the corrected one (POST /bills/{id}/revise), so the books stay right.
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Minus, Pencil, Plus, ReceiptText, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionLabel } from "@/components/shared/panel-shared";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { naira } from "@/components/billing/billing-shared";

interface Props {
  billId: string;
  items: any[];
  editable: boolean;
  onRevised: (newBillId: string) => void;
  startNow?: boolean;                // Edit bill was pressed at the top of the panel
  onStarted?: () => void;
  onAddOther?: () => void;           // something that was never ordered: from the price list
}

const lineTotal = (q: number, p: number) => Math.round(q * p * 100) / 100;

export function BillLinesEditor({ billId, items, editable, onRevised, startNow, onStarted, onAddOther }: Props) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [added, setAdded] = useState<any[]>([]);

  const start = () => {
    setQty(Object.fromEntries(items.map(it => [String(it.id), Number(it.quantity) || 1])));
    setAdded([]);
    setEditing(true);
  };

  useEffect(() => { if (startNow && editable && items.length) { start(); onStarted?.(); } }, [startNow, editable, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: addable } = useQuery({
    queryKey: ["bill-addable", billId],
    queryFn: () => api.hospital.billing.billAddable(billId),
    enabled: editing,
  });
  const canAdd = useMemo(
    () => (addable?.items ?? []).filter((a: any) => !added.some(x => x.source === a.source && String(x.source_id) === String(a.source_id))),
    [addable, added],
  );

  const newTotal = useMemo(() => {
    const kept = items.reduce((s, it) => s + lineTotal(qty[String(it.id)] ?? 0, Number(it.unit_price) || 0), 0);
    return kept + added.reduce((s, a) => s + lineTotal(Number(a.quantity) || 1, Number(a.unit_price) || 0), 0);
  }, [items, qty, added]);

  const save = useMutation({
    mutationFn: () => api.hospital.billing.reviseBill(billId, {
      keep: Object.fromEntries(Object.entries(qty).filter(([, q]) => q > 0)),
      add: added.map(({ priced, matched, ...a }) => a),
      reason: "lines changed at the cashier",
    }),
    onSuccess: (res: any) => {
      toast({ title: `Bill updated: ${res.bill?.bill_number ?? ""}`, description: `New total ${naira(res.bill?.subtotal ?? res.bill?.total_amount)}. The old bill was voided.` });
      setEditing(false);
      if (res.bill?.id) onRevised(String(res.bill.id));
    },
    onError: (e: any) => toast({ title: "Could not change the bill", description: e?.message, variant: "destructive" }),
  });

  if (!items.length && !editable) return null;
  const split = items.some((it) => Number(it.covered_amount) > 0 || it.hmo_decision);      // who pays is said line by line

  return (
    <section>
      <div className="flex items-center justify-between">
        <SectionLabel icon={<ReceiptText className="h-3.5 w-3.5" />} label="Line items" />
        {editable && !editing && (
          <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={start}>
            <Pencil className="h-3 w-3" /> Edit lines
          </Button>
        )}
      </div>

      {!editing ? (
        // larger and coloured so the cashier reads it at a glance (walkthrough, 9 Dec 2026)
        <div className="overflow-hidden rounded-md border-2 border-primary/25">
          <div className="flex justify-between bg-primary/10 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-primary">
            <span>{items.length} item{items.length === 1 ? "" : "s"}</span><span>Amount</span>
          </div>
          <ol className="divide-y text-sm">
            {items.map((it: any, i: number) => (
              <li key={it.id} className={cn("flex justify-between gap-2 px-3 py-2", Number(it.unit_price) <= 0 && "bg-amber-500/10")}>
                <span>
                  <span className="mr-1.5 text-muted-foreground">{i + 1}.</span>
                  <span className="font-medium">{it.description}</span> × {Number(it.quantity)}
                  {Number(it.unit_price) > 0 && <span className="text-xs text-muted-foreground"> @ {naira(it.unit_price)}</span>}
                  {split && <span className={cn("block text-xs", Number(it.patient_amount) > 0 ? "font-medium text-sky-800 dark:text-sky-300" : "text-emerald-700 dark:text-emerald-300")}>
                    {Number(it.patient_amount) <= 0 ? "HMO covers it" : Number(it.covered_amount) > 0 ? `HMO ${naira(it.covered_amount)}, patient ${naira(it.patient_amount)}` : "Patient pays"}</span>}
                </span>
                <span className={cn("shrink-0 font-semibold", Number(it.unit_price) <= 0 && "text-amber-700 dark:text-amber-400")}
                      title={Number(it.unit_price) <= 0 ? "No price on this line: Edit lines and Save to take today's price from the price list" : undefined}>
                  {Number(it.unit_price) > 0 ? naira(lineTotal(Number(it.quantity), Number(it.unit_price))) : "no price"}
                </span>
              </li>
            ))}
          </ol>
          <div className="flex justify-between border-t-2 border-primary/25 bg-primary/5 px-3 py-2 text-sm font-bold">
            <span>Total</span>
            <span>{naira(items.reduce((s: number, it: any) => s + lineTotal(Number(it.quantity) || 0, Number(it.unit_price) || 0), 0))}</span>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((it: any) => {
            const q = qty[String(it.id)] ?? 0;
            const off = q <= 0;
            return (
              <div key={it.id} className={cn("flex items-center gap-2 rounded border px-2 py-1 text-xs", off && "opacity-50 line-through")}>
                <span className="flex-1">{it.description}{Number(it.unit_price) > 0 ? ` @ ${naira(it.unit_price)}` : it.source === "prescription" ? " (priced from pharmacy on save)" : ""}</span>
                {!off && (
                  <>
                    <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setQty(s => ({ ...s, [it.id]: Math.max(1, q - 1) }))}><Minus className="h-3 w-3" /></Button>
                    <Input className="h-6 w-14 text-center text-xs" inputMode="decimal" value={q}
                      onChange={e => setQty(s => ({ ...s, [it.id]: Math.max(0, Number(e.target.value) || 0) }))} />
                    <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setQty(s => ({ ...s, [it.id]: q + 1 }))}><Plus className="h-3 w-3" /></Button>
                  </>
                )}
                <span className="w-20 text-right">{naira(lineTotal(q, Number(it.unit_price) || 0))}</span>
                <Button size="icon" variant="ghost" className="h-6 w-6" title={off ? "Put back" : "Take off the bill"}
                  onClick={() => setQty(s => ({ ...s, [it.id]: off ? Number(it.quantity) || 1 : 0 }))}>
                  {off ? <Undo2 className="h-3 w-3" /> : <Trash2 className="h-3 w-3 text-red-600" />}
                </Button>
              </div>
            );
          })}
          {added.map((a, i) => (
            <div key={`a${i}`} className="flex items-center gap-2 rounded border border-dashed px-2 py-1 text-xs">
              <span className="flex-1">{a.description} × {a.quantity} <span className="text-green-600">(added)</span></span>
              <span className="w-20 text-right">{naira(lineTotal(Number(a.quantity) || 1, Number(a.unit_price) || 0))}</span>
              <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setAdded(xs => xs.filter((_, j) => j !== i))}>
                <Trash2 className="h-3 w-3 text-red-600" />
              </Button>
            </div>
          ))}
          {canAdd.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Not billed yet on this visit</p>
              {canAdd.map((a: any) => (
                <button key={`${a.source}-${a.source_id}`} type="button"
                  className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-muted"
                  onClick={() => setAdded(xs => [...xs, a])}>
                  <span><Plus className="mr-1 inline h-3 w-3" />{a.description} × {Number(a.quantity)}</span>
                  <span>{Number(a.unit_price) > 0 ? naira(lineTotal(Number(a.quantity) || 1, Number(a.unit_price))) : "no price"}</span>
                </button>
              ))}
            </div>
          )}
          {onAddOther && (
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => { setEditing(false); onAddOther(); }} title="Changes not saved here are left as they were">
              <Plus className="h-3 w-3" /> Something else from the price list
            </Button>
          )}
          <div className="flex items-center justify-between border-t pt-2 text-sm font-semibold">
            <span>New total</span><span>{naira(newTotal)}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Saving replaces this bill with a corrected one (new bill number). Lines taken off stay "not billed" and can be paid for later.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="flex-1" onClick={() => setEditing(false)} disabled={save.isPending}>Cancel</Button>
            <Button size="sm" className="flex-1 gap-1" disabled={save.isPending || (!Object.values(qty).some(q => q > 0) && !added.length)}
              onClick={() => save.mutate()}>
              {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save bill
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
