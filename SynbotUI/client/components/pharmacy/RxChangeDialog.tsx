import { NotInStock } from "@/components/pharmacy/NotInStock";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

const FIELDS: { key: string; label: string }[] = [
  { key: "drug_name", label: "Drug" }, { key: "dosage", label: "Dose" }, { key: "frequency", label: "Frequency" },
  { key: "duration", label: "Duration" }, { key: "route", label: "Route" }, { key: "quantity", label: "Quantity" },
  { key: "unit", label: "Unit" }, { key: "special_instructions", label: "Instructions" },
];

const ROUTES: [string, string][] = [["oral", "By mouth"], ["iv", "IV"], ["im", "IM"], ["sc", "SC"], ["topical", "On the skin"], ["inhaled", "Inhaled"],
  ["sublingual", "Under the tongue"], ["rectal", "Rectal"], ["other", "Other"]];

/** "PARACETAMOL 500MG x 20 tablet · 1 tab · tds · 5 days": an order, one line. */
export function orderLine(o: Record<string, any> | null | undefined): string {
  if (!o) return "";
  return [o.drug_name, o.quantity != null ? `× ${Number(o.quantity)} ${o.unit ?? ""}`.trim() : null, o.dosage, o.frequency, o.duration, o.route]
    .filter((x) => x != null && String(x).trim() !== "").join(" · ");
}

/** What changed between two snapshots, as "Quantity 10 → 20". */
export function changedFields(before: Record<string, any> | null | undefined, after: Record<string, any> | null | undefined): string[] {
  if (!before || !after) return [];
  return FIELDS.filter((f) => String(before[f.key] ?? "") !== String(after[f.key] ?? ""))
    .map((f) => `${f.label}: ${before[f.key] ?? "—"} → ${after[f.key] ?? "—"}`);
}

/**
 * The pharmacist changes what is given before dispensing (pharmacy meeting, Dec 2026): another product or strength
 * (the doctor wrote one the pharmacy does not stock, or the generic is given as a brand), the quantity, the dose.
 * The doctor's order is kept and shown; the bill follows (an unpaid bill is revised, a paid one gets the difference).
 */
export function RxChangeDialog({ rx, open, onOpenChange, onDone, partlyGiven, givenQty = 0, bill, currentPrice, initialDrug, usualReason = "", canTakeBack, issueId }: {
  rx: Record<string, any>; open: boolean; onOpenChange: (o: boolean) => void; onDone: (res?: any) => void; partlyGiven: boolean;
  /** How much the patient already has: above zero, this corrects something given (stock comes back, a reason is kept). */
  givenQty?: number;
  /** The drug's line on the bill (prescription_changes.bill_state): paid or not, for how much. */
  bill?: { bill_number?: string; amount?: number; paid?: boolean } | null;
  /** What one costs now (as billed, else the price list). */
  currentPrice?: number;
  /** Open with this product already picked (the "Give this instead" on the brands box). */
  initialDrug?: any | null;
  /** Filled in as the reason, to leave or type over (a doctor correcting their own order). */
  usualReason?: string;
  /** The pharmacist may say it should not have been given at all. */
  canTakeBack?: boolean;
  /** One issue of a ward drug (rx then carries that issue's drug and quantity). */
  issueId?: number;
}) {
  const [told, setTold] = useState(false);
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [drug, setDrug] = useState<any | null>(null);
  const [f, setF] = useState({ dosage: "", frequency: "", duration: "", route: "", quantity: "", unit: "", special_instructions: "", reason: "" });
  const [busy, setBusy] = useState(false);
  const [restock, setRestock] = useState(true);
  const [all, setAll] = useState(false);        // all of it comes back, nothing in its place

  useEffect(() => {
    if (!open) return;
    setQ(""); setDrug(initialDrug ?? null); setTold(false); setRestock(true); setAll(false);
    setF({
      dosage: rx.dosage ?? "", frequency: rx.frequency ?? "", duration: rx.duration ?? "", route: rx.route ?? "",
      quantity: rx.quantity != null ? String(Number(rx.quantity)) : "", unit: rx.unit ?? "",
      special_instructions: rx.special_instructions ?? "", reason: usualReason,
    });
  }, [open, rx.id, initialDrug?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const search = useQuery({
    queryKey: ["rx-change-drugs", q],
    queryFn: () => api.hospital.billing.counterDrugs(q.trim(), true, rx.encounter_id),
    enabled: open && q.trim().length >= 2,
    staleTime: 30_000,
  });
  const drugs: any[] = search.data?.drugs ?? [];

  const save = async () => {
    if (f.reason.trim().length < 3) { toast({ title: "Say why it is changed", description: "It is kept with the doctor's order.", variant: "destructive" }); return; }
    const body: Record<string, any> = { reason: f.reason.trim() };
    if (all || issueId) {
      if (!all && !(Number(f.quantity) > 0)) { toast({ title: "Enter a quantity above zero", description: "If none should have been given, tick that instead.", variant: "destructive" }); return; }
      setBusy(true);
      try {
        const res = issueId
          ? await api.hospital.pharmacy.changeIssue(issueId, { ...body, restock, quantity: all ? 0 : Number(f.quantity), formulary_id: all ? undefined : drug?.id })
          : await api.hospital.pharmacy.modifyRx(rx.id, { ...body, restock, take_back: true });
        toast({ title: all ? "Taken back" : "Corrected", description: [res?.bill_note, res?.still_ordered && `${res.still_ordered} is still the doctor's order. A doctor or nurse stops it if it is not needed.`].filter(Boolean).join(" ") });
        onOpenChange(false);
        onDone(res);
      } catch (e: any) {
        toast({ title: "Could not change it", description: e?.message, variant: "destructive" });
      } finally { setBusy(false); }
      return;
    }
    if (drug) { body.formulary_id = drug.id; }
    for (const k of ["dosage", "frequency", "duration", "route", "unit", "special_instructions"] as const) {
      if ((f[k] ?? "") !== (rx[k] ?? "")) body[k] = f[k];
    }
    if (f.quantity && Number(f.quantity) !== Number(rx.quantity)) {
      if (!(Number(f.quantity) > 0)) { toast({ title: "Enter a quantity above zero", variant: "destructive" }); return; }
      body.quantity = Number(f.quantity);
    }
    if (Object.keys(body).length === 1) { toast({ title: "Nothing changed", description: "Pick another drug or change a field." }); return; }
    if (more > 0 && !told) { toast({ title: "Tell the patient first", description: "Tick the box once the patient knows they pay the difference.", variant: "destructive" }); return; }
    if (comesBack) body.restock = restock;
    setBusy(true);
    try {
      const res = await api.hospital.pharmacy.modifyRx(rx.id, body);
      toast({ title: "Changed - the doctor's order is kept", description: res?.bill_note });
      onOpenChange(false);
      onDone(res);
    } catch (e: any) {
      toast({ title: "Could not change it", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  // what the drug line comes to after the change, against what was billed / paid
  const unit = drug ? (drug.price != null ? Number(drug.price) : null) : (currentPrice ?? null);
  const qty = Number(f.quantity || rx.quantity || 0);
  const newTotal = unit != null && qty > 0 ? Math.round(unit * qty * 100) / 100 : null;
  const more = bill?.paid && newTotal != null && bill.amount != null ? Math.max(0, newTotal - bill.amount) : 0;
  const less = bill?.paid && newTotal != null && bill.amount != null ? Math.max(0, bill.amount - newTotal) : 0;

  const given = rx.status === "dispensed" || givenQty > 0;
  // something the patient holds comes back: another drug is given instead, or less of the same one
  const comesBack = given && (all || !!drug || (qty > 0 && qty < givenQty));

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>{given ? "Change what was given" : "Change what is given"}</DialogTitle></DialogHeader>
        <p className="rounded-md bg-muted px-3 py-2 text-sm">
          <span className="text-muted-foreground">{rx.original_order ? "Doctor wrote: " : "Prescribed: "}</span>
          <span className="font-medium">{orderLine(rx.original_order ?? rx)}</span>
        </p>

        {canTakeBack && given && (
          <label className="flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm">
            <input type="checkbox" className="mt-1" checked={all} onChange={(e) => setAll(e.target.checked)} />
            <span><span className="font-medium">It should not have been given at all</span>
              <span className="block text-xs text-muted-foreground">All of it comes back and the charge goes. Nothing is given in its place.</span></span>
          </label>
        )}
        {!all && <div className="space-y-1">
          <Label className="text-xs">{given ? "The right drug or strength" : "Give another drug or strength"} {partlyGiven && <span className="text-amber-600">(not possible: some has been given already)</span>}</Label>
          {drug ? (
            <div className="flex items-center justify-between rounded-md border-2 border-primary/40 px-3 py-2 text-sm">
              <span><span className="font-medium">{drug.name}</span>
                <span className="text-muted-foreground"> · {drug.price != null ? `${naira(drug.price)} each` : "no price"} · {Number(drug.on_hand ?? 0).toLocaleString()} in stock</span></span>
              <Button size="sm" variant="ghost" className="h-7" onClick={() => setDrug(null)}>Keep {rx.drug_name ? "the same drug" : "it"}</Button>
            </div>
          ) : (
            <>
              <Input placeholder={`Same drug (${rx.drug_name ?? ""}) - or type to find another`} value={q} disabled={partlyGiven}
                     onChange={(e) => setQ(e.target.value)} />
              {q.trim().length >= 2 && (
                <div className="max-h-48 overflow-y-auto rounded-md border">
                  {search.isLoading && <p className="p-2 text-xs text-muted-foreground">Searching…</p>}
                  {!search.isLoading && drugs.length === 0 && <p className="p-2 text-xs text-muted-foreground">No drug in stock matches.</p>}
                  {drugs.map((d) => (
                    <button key={d.id} type="button" onClick={() => { setDrug(d); setF((s) => ({ ...s, unit: d.unit ? String(d.unit).toLowerCase() : s.unit })); }}
                            className="flex w-full items-center justify-between gap-2 border-b px-3 py-1.5 text-left text-sm last:border-0 hover:bg-muted/60">
                      <span className="min-w-0 truncate">{d.name}{d.unit ? <span className="text-muted-foreground"> · per {String(d.unit).toLowerCase()}</span> : null}{d.payer_ok === false && <span className="ml-1 text-xs text-red-600" title={d.payer_why}>· not for this patient</span>}</span>
                      <span className="shrink-0 text-xs">
                        <span className="font-medium">{d.price != null ? naira(d.price) : "no price"}</span>
                        <span className={cn("ml-2", Number(d.on_hand) > 0 ? "text-emerald-700" : "text-red-600")}>
                          {Number(d.on_hand) > 0 ? `${Number(d.on_hand).toLocaleString()} in stock` : "out of stock"}
                        </span>
                      </span>
                    </button>
                  ))}
                  <NotInStock data={search.data} />
                </div>
              )}
            </>
          )}
        </div>}

        {!all && <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label className="text-xs">{given ? "Quantity the patient keeps" : "Quantity to give"}</Label><Input type="number" min="0" value={f.quantity} onChange={set("quantity")} /></div>
          <div className="space-y-1"><Label className="text-xs">Unit</Label><Input value={f.unit} onChange={set("unit")} placeholder="tablet, bottle, vial…" /></div>
          {!issueId && <>
          <div className="space-y-1"><Label className="text-xs">Dose</Label><Input value={f.dosage} onChange={set("dosage")} /></div>
          <div className="space-y-1"><Label className="text-xs">Frequency</Label><Input value={f.frequency} onChange={set("frequency")} /></div>
          <div className="space-y-1"><Label className="text-xs">Duration</Label><Input value={f.duration} onChange={set("duration")} /></div>
          <div className="space-y-1"><Label className="text-xs" htmlFor="rx-route">How it is given</Label>
            <select id="rx-route" className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={f.route} onChange={set("route")}>
              {!ROUTES.some(([v]) => v === f.route) && <option value={f.route}>{f.route || "Not said"}</option>}
              {ROUTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></div>
          <div className="col-span-2 space-y-1"><Label className="text-xs">Instructions</Label><Input value={f.special_instructions} onChange={set("special_instructions")} /></div>
          </>}
        </div>}
        <div className="space-y-1">
          <Label className="text-xs">Why it is changed <span className="text-red-600">*</span></Label>
          <Textarea rows={2} value={f.reason} onChange={set("reason")}
                    placeholder="e.g. 500mg not in stock, 1g given; quantity was for 3 days, course is 5 days; brand on the HMO list" />
        </div>
        {comesBack && (
          <label className="flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm">
            <input type="checkbox" className="mt-1" checked={restock} onChange={(e) => setRestock(e.target.checked)} />
            <span><span className="font-medium">Put back on the shelf: {all || drug ? `${givenQty} ${rx.drug_name ?? ""}` : `${givenQty - qty} ${rx.unit ?? ""} ${rx.drug_name ?? ""}`}</span>
              <span className="block text-xs text-muted-foreground">Untick if it was opened, used or cannot be given to someone else: it then stays out of the stock.</span></span>
          </label>
        )}
        {/* Paid already? Changing the price now sends the patient back to the cashier: say so before saving (client, 11 Dec 2026) */}
        {all && bill?.paid && <p className="rounded-md border border-sky-300 bg-sky-50 p-2 text-sm dark:bg-sky-950/30">{naira(Number(bill.amount ?? 0))} was paid (bill {bill.bill_number}). The cashier is told, and refunds it or keeps it as credit.</p>}
        {!issueId && !all && newTotal != null && (
          <div className={cn("rounded-md border p-2 text-sm",
            more > 0 ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30" : less > 0 ? "border-sky-300 bg-sky-50 dark:bg-sky-950/30" : "bg-muted/40")}>
            <p>
              {bill?.amount != null ? <>Billed now: <span className="font-medium">{naira(bill.amount)}</span>{bill.bill_number ? ` (bill ${bill.bill_number}${bill.paid ? ", PAID" : ", not paid yet"})` : ""} · </> : "Not billed yet · "}
              After the change: <span className="font-medium">{naira(newTotal)}</span>
            </p>
            {more > 0 && (
              <>
                <p className="mt-1 font-medium text-amber-800 dark:text-amber-300">
                  The patient has already paid. This change costs {naira(more)} more: they must go back to the cashier and pay it before the drug is handed over.
                </p>
                <p className="text-xs text-amber-800/80 dark:text-amber-300/80">If there is a choice that keeps the price (another brand or pack size at the same price), prefer it.</p>
                <label className="mt-1 flex items-center gap-2 text-xs font-medium">
                  <input type="checkbox" checked={told} onChange={(e) => setTold(e.target.checked)} /> The patient knows and agrees to pay {naira(more)} more
                </label>
              </>
            )}
            {less > 0 && <p className="mt-1 text-sky-800 dark:text-sky-300">{naira(less)} less than paid: the cashier refunds it or keeps it as credit.</p>}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{given ? "What was given first, who changed it, when and why are all kept. " : ""}The doctor's order is kept on the prescription. The bill follows: an unpaid bill is revised; if it is paid, the difference is billed or refunded.</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy} onClick={() => void save()}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{all ? "Take it all back" : "Save the change"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
