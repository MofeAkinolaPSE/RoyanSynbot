/**
 * The bill's lines on the Detail tab. Edit bill lets the cashier change the bill as needed (client, 19 Dec 2026): the
 * name, quantity and price of any line, take lines off, add any service from the price list or one typed, and put back
 * what the visit used. Saving voids the old bill and raises the corrected one (POST /bills/{id}/revise), so the books
 * stay right. What is taken off is either never charged, or left to bill later.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Pencil, Plus, ReceiptText, Search, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionLabel } from "@/components/shared/panel-shared";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { naira } from "@/components/billing/billing-shared";
import { PRICE_LOCKED, useGrant } from "@/hooks/use-grants";

interface Props {
  billId: string;
  items: any[];
  editable: boolean;
  onRevised: (newBillId: string) => void;
  startNow?: boolean;                // Edit bill was pressed at the top of the panel
  onStarted?: () => void;
  onAddOther?: () => void;           // a test, scan or drug to order as well as charge
  /** An admitted patient: what is taken off is not charged, unless said otherwise. */
  stay?: boolean;
}

type Line = { name: string; qty: string; price: string };
type Added = Line & { own?: boolean; raw: Record<string, any> };
const num = (v: any) => Number(v) || 0;
const lineTotal = (q: number, p: number) => Math.round(q * p * 100) / 100;

export function BillLinesEditor({ billId, items, editable, onRevised, startNow, onStarted, onAddOther, stay }: Props) {
  const { toast } = useToast();
  const canPrice = useGrant("prices");      // a price is changed by an admin or Can change prices (22 Dec 2026)
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState<Record<string, Line>>({});
  const [added, setAdded] = useState<Added[]>([]);
  const [never, setNever] = useState(true);       // what is taken off is not charged at all
  const [reason, setReason] = useState("");
  const [find, setFind] = useState("");

  const start = () => {
    setLines(Object.fromEntries(items.map((it) => [String(it.id), { name: it.description, qty: String(Number(it.quantity) || 1), price: String(Number(it.unit_price) || 0) }])));
    setAdded([]); setReason(""); setFind(""); setNever(!!stay);
    setEditing(true);
  };
  useEffect(() => { if (startNow && editable && items.length) { start(); onStarted?.(); } }, [startNow, editable, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: addable } = useQuery({
    queryKey: ["bill-addable", billId],
    queryFn: () => api.hospital.billing.billAddable(billId),
    enabled: editing,
  });
  const term = find.trim();
  const { data: found, isFetching } = useQuery({
    queryKey: ["bill-price-list", term],
    queryFn: () => api.hospital.coverage.services({ q: term, limit: 12 }),
    enabled: editing && term.length >= 2,
    staleTime: 300_000,
  });
  const canAdd = useMemo(
    () => (addable?.items ?? []).filter((a: any) => !added.some((x) => x.raw.source === a.source && String(x.raw.source_id) === String(a.source_id) && !!x.raw.left_off === !!a.left_off)),
    [addable, added],
  );
  const addLine = (raw: Record<string, any>) => {
    setAdded((xs) => [...xs, { name: raw.description, qty: String(Number(raw.quantity) || 1), price: String(Number(raw.unit_price) || 0), raw }]);
    setFind("");
  };

  const line = (it: any): Line => lines[String(it.id)] ?? { name: it.description, qty: "0", price: "0" };
  const set = (id: any, p: Partial<Line>) => setLines((s) => ({ ...s, [String(id)]: { ...s[String(id)], ...p } }));
  const setNew = (i: number, p: Partial<Added>) => setAdded((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const newTotal = items.reduce((s, it) => s + lineTotal(num(line(it).qty), num(line(it).price)), 0) + added.reduce((s, a) => s + lineTotal(num(a.qty), num(a.price)), 0);
  const oldTotal = items.reduce((s, it) => s + lineTotal(num(it.quantity), num(it.unit_price)), 0);
  // an order taken off, or nights and nursing days made fewer: it is either not charged, or billed later
  const takenOff = items.some((it) => it.source && (num(line(it).qty) <= 0 || (["room_nights", "nursing_days"].includes(it.source) && num(line(it).qty) < num(it.quantity))));
  const cheaper = items.some((it) => num(line(it).qty) > 0 && num(line(it).price) < num(it.unit_price));
  const needsReason = cheaper || (takenOff && never);

  const save = useMutation({
    mutationFn: () => {
      const on = items.filter((it) => num(line(it).qty) > 0);
      return api.hospital.billing.reviseBill(billId, {
        keep: Object.fromEntries(on.map((it) => [it.id, num(line(it).qty)])),
        prices: Object.fromEntries(on.filter((it) => num(line(it).price) !== num(it.unit_price)).map((it) => [it.id, num(line(it).price)])),
        names: Object.fromEntries(on.filter((it) => line(it).name.trim() && line(it).name.trim() !== it.description).map((it) => [it.id, line(it).name.trim()])),
        add: added.filter((a) => num(a.qty) > 0).map((a) => {
          const { priced, matched, ...raw } = a.raw;
          return { ...raw, description: a.name.trim() || raw.description, quantity: num(a.qty), unit_price: num(a.price), own_price: !!a.own };
        }),
        leave_off: takenOff && never,
        reason: reason.trim() || "lines changed at the cashier",
      });
    },
    onSuccess: (res: any) => {
      toast({ title: `Bill updated: ${res.bill?.bill_number ?? ""}`, description: `New total ${naira(res.bill?.subtotal ?? res.bill?.total_amount)}. The old bill was voided.` });
      setEditing(false);
      if (res.bill?.id) onRevised(String(res.bill.id));
    },
    onError: (e: any) => toast({ title: "Could not change the bill", description: e?.message, variant: "destructive" }),
  });
  const trySave = () => {
    if (added.some((a) => num(a.qty) > 0 && !a.name.trim())) return toast({ title: "Name the service you added" });
    if (needsReason && reason.trim().length < 3) return toast({ title: "Give the reason", description: cheaper ? "A price is lower than it was." : "Something is not charged.", variant: "destructive" });
    save.mutate();
  };
  const row = (key: string, l: Line, change: (p: Partial<Line>) => void, off: boolean, trash: ReactNode, note?: ReactNode) => (
    <div key={key} className={cn("grid grid-cols-[minmax(0,1fr)_4.25rem_7rem_6.5rem_2rem] items-center gap-1.5 border-b px-2 py-1.5 last:border-0", off && "bg-muted/50 opacity-60")}>
      <div className="min-w-0">
        <Input className={cn("h-8 text-sm", off && "line-through")} aria-label="Name on the bill" disabled={off} value={l.name} title={l.name} onChange={(e) => change({ name: e.target.value })} />
        {note}
      </div>
      <Input className="h-8 px-1.5 text-center text-sm tabular-nums" aria-label={`How many: ${l.name}`} inputMode="decimal" disabled={off} value={l.qty} onChange={(e) => change({ qty: e.target.value.replace(/[^\d.]/g, "") })} />
      <Input className="h-8 px-1.5 text-right text-sm tabular-nums" aria-label={`Price of one: ${l.name}`} inputMode="decimal" disabled={off || !canPrice} title={canPrice ? undefined : PRICE_LOCKED} value={l.price} onChange={(e) => change({ price: e.target.value.replace(/[^\d.]/g, "") })} />
      <span className="text-right text-sm font-semibold tabular-nums">{naira(lineTotal(num(l.qty), num(l.price)))}</span>
      {trash}
    </div>
  );

  if (!items.length && !editable) return null;
  const split = items.some((it) => Number(it.covered_amount) > 0 || it.hmo_decision);      // who pays is said line by line

  return (
    <section>
      <div className="flex items-center justify-between">
        <SectionLabel icon={<ReceiptText className="h-3.5 w-3.5" />} label="Line items" />
        {editable && !editing && (
          <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={start}>
            <Pencil className="h-3 w-3" /> Edit bill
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
                      title={Number(it.unit_price) <= 0 ? "No price on this line: Edit bill and Save to take today's price from the price list" : undefined}>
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
        <div className="space-y-3" data-tour-id="bill-editor">
          <div className="overflow-hidden rounded-md border-2 border-primary/25">
            <div className="grid grid-cols-[minmax(0,1fr)_4.25rem_7rem_6.5rem_2rem] gap-1.5 bg-primary/10 px-2 py-1.5 text-xs font-semibold text-primary">
              <span>Service</span><span className="text-center">Qty</span><span className="text-right">Price (₦)</span><span className="text-right">Amount</span><span />
            </div>
            {items.map((it: any) => {
              const l = line(it), off = num(l.qty) <= 0 && l.qty !== "";
              return row(`i${it.id}`, l, (p) => set(it.id, p), off,
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={off ? `Put back ${it.description}` : `Take off ${it.description}`} title={off ? "Put back" : "Take off the bill"}
                  onClick={() => set(it.id, { qty: off ? String(Number(it.quantity) || 1) : "0" })}>
                  {off ? <Undo2 className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5 text-red-600" />}
                </Button>);
            })}
            {added.map((a, i) => row(`a${i}`, a, (p) => setNew(i, { ...p, ...(p.price !== undefined ? { own: true } : {}) }), false,
              <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Take off ${a.name}`} onClick={() => setAdded((xs) => xs.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5 text-red-600" /></Button>,
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Added</span>))}
          </div>

          <div className="space-y-1.5" data-tour-id="bill-add-line">
            <p className="text-sm font-semibold">Add a service</p>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="h-9 pl-8" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Type any service: dressing, physician, ambulance…" aria-label="Add a service" />
            </div>
            {term.length >= 2 && (
              <div className="max-h-56 overflow-y-auto rounded-md border">
                {isFetching && <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Looking on the price list</p>}
                {(found?.services ?? []).map((s: any) => (
                  <button key={s.id} type="button" className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted"
                    onClick={() => addLine({ service_id: s.id, description: s.name, category: s.category ?? "misc", quantity: 1, unit_price: Number(s.base_price) || 0 })}>
                    <span className="min-w-0 truncate"><Plus className="mr-1 inline h-3.5 w-3.5" />{s.name}</span>
                    <span className="shrink-0 tabular-nums">{Number(s.base_price) > 0 ? naira(s.base_price) : "no price"}</span>
                  </button>
                ))}
                {canPrice && (
                  <button type="button" className="flex w-full items-center gap-1 border-t px-3 py-2 text-left text-sm font-medium text-primary hover:bg-muted"
                    onClick={() => addLine({ description: term, category: "misc", quantity: 1, unit_price: 0 })}>
                    <Plus className="h-3.5 w-3.5" /> Add “{term}” as typed, and type its price
                  </button>
                )}
              </div>
            )}
            {onAddOther && (
              <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => { setEditing(false); onAddOther(); }}>
                A test, scan or drug to be done as well? Order it here. Save your changes first.</button>
            )}
          </div>

          {canAdd.length > 0 && (
            <div className="space-y-1">
              <p className="text-sm font-semibold">Used on this visit, not on this bill</p>
              <div className="divide-y rounded-md border">
                {canAdd.map((a: any) => (
                  <button key={`${a.source}-${a.source_id}-${a.left_off ? 1 : 0}`} type="button" className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => addLine(a)}>
                    <span className="min-w-0 truncate"><Plus className="mr-1 inline h-3.5 w-3.5" />{a.description} × {Number(a.quantity)}{a.left_off && <span className="text-xs text-amber-700 dark:text-amber-400"> · taken off before, not charged</span>}</span>
                    <span className="shrink-0 tabular-nums">{Number(a.unit_price) > 0 ? naira(lineTotal(Number(a.quantity) || 1, Number(a.unit_price))) : "no price"}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {takenOff && (
            <div className="space-y-1.5 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm" role="radiogroup" aria-label="What you took off">
              <p className="font-semibold">What you took off:</p>
              <label className="flex cursor-pointer items-start gap-2"><input type="radio" className="mt-1" checked={never} onChange={() => setNever(true)} /> <span>Do not charge it. It does not come back on a later bill.</span></label>
              <label className="flex cursor-pointer items-start gap-2"><input type="radio" className="mt-1" checked={!never} onChange={() => setNever(false)} /> <span>Bill it later. The patient has still to pay for it.</span></label>
            </div>
          )}
          {needsReason && (
            <div className="space-y-1">
              <p className="text-sm font-semibold">Reason</p>
              <Input className="h-9" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. not used, price agreed with the doctor" aria-label="Reason for the change" />
            </div>
          )}
          <div className="flex items-center justify-between border-t pt-2 text-base font-bold">
            <span>New total{newTotal !== oldTotal && <span className="text-xs font-normal text-muted-foreground"> was {naira(oldTotal)}</span>}</span><span className="tabular-nums">{naira(newTotal)}</span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="flex-1" onClick={() => setEditing(false)} disabled={save.isPending}>Cancel</Button>
            <Button size="sm" className="flex-1 gap-1" data-tour-id="bill-editor-save" disabled={save.isPending || !(items.some((it) => num(line(it).qty) > 0) || added.some((a) => num(a.qty) > 0))} onClick={trySave}>
              {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save bill
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
