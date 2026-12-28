import { useState } from "react";
import { CompanyTag } from "@/lib/identity";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Receipt, Loader2, Pencil, Plus, X, AlertTriangle, FileText, ChevronRight, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { SectionLabel } from "@/components/shared/panel-shared";
import { NursingFeeLine, StayPrompts, StayServiceButtons } from "@/components/wards/StayServices";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { RemoveFromRecordButton } from "@/components/patient/RemoveFromRecord";
import { PRICE_LOCKED, useGrant } from "@/hooks/use-grants";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

/**
 * The running bill for an admitted patient.
 *
 * "when a patient is in admission... you can even generate the billing for the
 * patient that's in admission" and "every time you add a new consultant, a new
 * lab, a new scan, a drug, the bill must also keep track of that."
 *
 * This is what makes the inpatient panel different from the outpatient one. An
 * outpatient bill is settled once at the end of a visit; an inpatient bill grows
 * every day they stay and every time anything is added, so the number has to be
 * visible while they are still in the bed rather than assembled at discharge.
 *
 * The room charge is DERIVED from the admission date, not stored, so it cannot
 * drift from the real length of stay. It appears alongside ad-hoc charges but
 * cannot be deleted — removing it would mean claiming the patient was not in the
 * bed.
 */
const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;

const CATEGORIES = [
  "consultation", "lab", "imaging", "pharmacy",
  "procedure", "nursing", "consumable", "ambulance", "misc",
];

export function InpatientCharges({
  encounterId, onOpenBill,
}: {
  encounterId: number | string;
  /** At the cashier: open a bill to take the payment. The ward sees the bills and can print them. */
  onOpenBill?: (bill: any, receive: boolean) => void;
}) {
  const qc = useQueryClient();
  const canPrice = useGrant("prices");
  const { toast } = useToast();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ description: "", category: "misc", quantity: "1", unit_price: "" });

  const { data, isLoading } = useQuery({
    queryKey: ["encounter-charges", encounterId],
    queryFn: () => api.hospital.billing.encounterCharges(encounterId),
    refetchInterval: 60_000,
  });

  const b = data?.bill;
  const groups: any[] = b?.groups ?? [];
  const asked: any[] = b?.asked ?? [];
  const unbilled: any[] = data?.unbilled ?? [];
  const bills: any[] = b?.bills ?? [];
  const toPay = Number(b?.not_billed ?? 0) + bills.reduce((n, x) => n + Number(x.outstanding), 0);
  const several = bills.filter((x) => ["pending", "disputed"].includes(x.status)).length > 1;
  const printBill = (id: number) => window.open(`#/hospital/billing/${id}/invoice`, "_blank");

  const reset = () => setForm({ description: "", category: "misc", quantity: "1", unit_price: "" });

  const add = useMutation({
    mutationFn: () =>
      api.hospital.billing.addEncounterCharge(encounterId, {
        description: form.description.trim(),
        category: form.category,
        quantity: Number(form.quantity) || 1,
        unit_price: Number(form.unit_price) || 0,
      }),
    onSuccess: () => {
      reset();
      setAdding(false);
      void qc.invalidateQueries({ queryKey: ["encounter-charges", encounterId] });
      toast({ title: "Charge added to the running bill" });
    },
    onError: (e: any) =>
      toast({ title: "Could not add", description: e?.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: (chargeId: number) =>
      api.hospital.billing.removeEncounterCharge(encounterId, chargeId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["encounter-charges", encounterId] });
      toast({ title: "Charge removed" });
    },
    onError: (e: any) => toast({ title: "Could not remove", description: e?.message, variant: "destructive" }),
  });

  // how many and the price of a line that is on no bill yet (the admin manager, 21 Dec 2026)
  const [edit, setEdit] = useState<{ id: number; quantity: string; unit_price: string } | null>(null);
  const change = useMutation({
    mutationFn: () => api.hospital.billing.changeEncounterCharge(encounterId, edit!.id, { quantity: Number(edit!.quantity), unit_price: Number(edit!.unit_price) }),
    onSuccess: () => {
      setEdit(null);
      for (const k of ["encounter-charges", "open-stays", "stay-services"]) void qc.invalidateQueries({ queryKey: [k] });
      toast({ title: "Changed on the bill of this stay" });
    },
    onError: (e: any) => toast({ title: "Not changed", description: e?.message, variant: "destructive" }),
  });

  const bill = useMutation({
    mutationFn: () => api.hospital.billing.billStay(encounterId),
    onSuccess: (r: any) => {
      void qc.invalidateQueries({ queryKey: ["encounter-charges", encounterId] });
      for (const k of ["open-stays", "hospital-bills", "hospital-billing-stats"]) void qc.invalidateQueries({ queryKey: [k] });
      const standing: any[] = r?.stay_bills ?? [];
      const due = standing.reduce((n: number, b: any) => n + Number(b.outstanding ?? 0), 0);
      const first = standing.find((x) => x.outstanding > 0);
      if (onOpenBill && first) onOpenBill(first, true);
      toast({
        title: `The stay is on ${standing.length === 1 ? "bill" : "bills"} ${standing.map((b: any) => b.bill_number).join(", ")}`,
        description: [
          due > 0 ? `${naira(due)} for the patient to pay at the cashier.` : "Nothing for the patient to pay.",
          r?.unpriced?.length ? `No price yet: ${r.unpriced.join(", ")}.` : "",
        ].filter(Boolean).join(" "),
      });
    },
    onError: (e: any) => toast({ title: "Could not bill the stay", description: e?.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <SectionLabel icon={<Receipt className="h-4 w-4" />} label="Bill for this stay so far" />
        <span className="ml-auto text-lg font-bold tabular-nums">{naira(b?.total)}</span>
      </div>
      <p className="-mt-1 text-xs text-muted-foreground">
        Everything this patient has used since admission: the bed, nursing, drugs, tests, scans and procedures. It adds up by itself and goes on one bill.
      </p>
      {onOpenBill && <StayPrompts encounterId={encounterId} />}
      <div className="space-y-2 rounded-md border bg-card px-3 py-2">
        <NursingFeeLine encounterId={encounterId} />
        <div className="flex flex-wrap items-center gap-1.5" data-tour-id="stay-services"><span className="text-xs font-semibold">Add to the bill:</span><StayServiceButtons encounterId={encounterId} /></div>
      </div>

      {b?.no_room_rate && (
        <p className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          This ward has no nightly rate set, so the bed is charging nothing. Set it on the billing page before this patient is discharged.
        </p>
      )}

      {isLoading ? (
        <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
      ) : groups.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">Nothing charged yet.</p>
      ) : (
        <div className="divide-y overflow-hidden rounded-md border bg-card">
          {groups.map((g) => (
            <details key={g.kind} open={groups.length <= 3} className="group">
              <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-muted/60">
                <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{g.label} <span className="font-normal text-muted-foreground">({g.lines.length})</span></span>
                  <span className="block text-xs text-muted-foreground">{g.about}</span>
                </span>
                <span className="text-sm font-semibold tabular-nums">{naira(g.total)}</span>
              </summary>
              <ul className="border-t bg-muted/20">
                {g.lines.map((l: any, i: number) => (
                  <li key={i} className="flex flex-wrap items-start justify-between gap-2 border-b border-border/50 py-1.5 pl-9 pr-3 last:border-0">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">{l.description}</p>
                      {l.notes && <p className="text-xs text-muted-foreground">{l.notes}</p>}
                      <p className="text-xs text-muted-foreground">
                        {l.priced ? `${l.quantity} × ${naira(l.unit_price)}` : "No price set yet"}
                        {l.state === "open" ? " · not on a bill yet" : ` · on bill ${l.bill_number}${l.state === "paid" ? ", paid" : ""}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="text-sm tabular-nums">{naira(l.total)}</span>
                      {/* A night in the bed has no delete: the patient was in it. Change the stay or the rate instead. */}
                      {l.removable_id && (
                        <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Change ${l.description}`} title="Change the quantity or the price" data-tour-id="stay-change-price"
                          onClick={() => setEdit(edit?.id === l.removable_id ? null : { id: l.removable_id, quantity: String(l.quantity), unit_price: String(l.unit_price) })}><Pencil className="h-3 w-3" /></Button>
                      )}
                      {/* a test ordered wrongly: the nurse takes it off, and its charge with it (client, 22 Dec 2026) */}
                      {l.lab_order_id && (
                        <RemoveFromRecordButton kind="lab" id={l.lab_order_id} label={l.description} short className="h-6 px-1.5 text-xs"
                          onRemoved={() => { for (const k of ["encounter-charges", "open-stays", "hospital-bills"]) void qc.invalidateQueries({ queryKey: [k] }); }} />
                      )}
                      {l.removable_id && g.kind !== "room" && (
                        <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Remove ${l.description}`} disabled={remove.isPending}
                          onClick={() => remove.mutate(l.removable_id)}><X className="h-3 w-3" /></Button>
                      )}
                    </div>
                    {edit && edit.id === l.removable_id && (
                      <form className="flex w-full flex-wrap items-end gap-2 rounded-md border bg-card px-2 py-2" onSubmit={(e) => { e.preventDefault(); change.mutate(); }}>
                        <label className="text-xs">How many<Input type="number" min={0} step="any" className="h-8 w-20" value={edit.quantity} onChange={(e) => setEdit({ ...edit, quantity: e.target.value })} /></label>
                        <label className="text-xs" title={canPrice ? undefined : PRICE_LOCKED}>Price each (₦)<Input autoFocus={canPrice} disabled={!canPrice} type="number" min={0} step="any" className="h-8 w-32" value={edit.unit_price} onChange={(e) => setEdit({ ...edit, unit_price: e.target.value })} /></label>
                        <span className="pb-1.5 text-sm font-semibold tabular-nums">{naira((Number(edit.quantity) || 0) * (Number(edit.unit_price) || 0))}</span>
                        <span className="ml-auto flex gap-1.5">
                          <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setEdit(null)}>Cancel</Button>
                          <Button type="submit" size="sm" className="h-8" disabled={change.isPending || !(Number(edit.quantity) > 0) || edit.unit_price.trim() === ""}>{change.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
                        </span>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}

      {asked.length > 0 && (
        <div className="rounded-md border border-violet-500/40 bg-violet-500/5 p-3">
          <p className="flex justify-between text-sm font-semibold"><span>Asked from the pharmacy, not given yet</span><span className="tabular-nums">{naira(b.asked_total)}</span></p>
          <p className="text-xs text-muted-foreground">Joins the bill above when the pharmacy gives it.</p>
          <ul className="mt-1.5 space-y-1">
            {asked.map((x, i) => (
              <li key={i} className="flex justify-between gap-2 text-sm">
                <span className="min-w-0">{x.description} × {x.quantity} {x.unit ?? ""}{x.by && <span className="text-xs text-muted-foreground"> · {x.by}</span>}</span>
                <span className="shrink-0 tabular-nums">{Number(x.unit_price) > 0 ? naira(x.total) : "no price"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {b && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border bg-card px-3 py-2 text-sm">
          {([["On a bill already", b.on_bills], ["Not billed yet", b.not_billed], b.hmo_covered > 0 && ["HMO covers", b.hmo_covered],
             b.discount > 0 && ["Discount", b.discount], ["Paid so far", b.paid], b.deposit > 0 && ["Deposit on the patient card", b.deposit]] as ([string, number] | false)[]).filter((x): x is [string, number] => !!x).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2"><dt className="text-muted-foreground">{k}</dt><dd className="font-semibold tabular-nums">{naira(v)}</dd></div>
          ))}
        </dl>
      )}

      {bills.length > 0 && (
        <ul className="divide-y rounded-md border bg-card text-sm" data-tour-id="stay-bills">
          {bills.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-mono text-xs">{x.bill_number}</span><CompanyTag code={x.entity}>{(n) => <span className="text-xs text-muted-foreground"> · {n}</span>}</CompanyTag>
                <span className={x.outstanding > 0 ? "block font-semibold" : "block text-muted-foreground"}>
                  {x.outstanding > 0 ? `${naira(x.outstanding)} to pay${x.amount_paid > 0 ? ` (${naira(x.amount_paid)} paid)` : ""}` : "Nothing left to pay"}
                </span>
              </span>
              <Button size="sm" variant="outline" className="h-8 gap-1 text-xs" onClick={() => printBill(x.id)}><Printer className="h-3.5 w-3.5" /> Print</Button>
              <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => window.open(`#/hospital/billing/${x.id}/invoice?breakdown=1`, "_blank")}>Breakdown</Button>
              {onOpenBill && <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => onOpenBill(x, false)}>Open</Button>}
            </li>
          ))}
        </ul>
      )}

      {!adding ? (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="flex-1 gap-1.5" onClick={() => setAdding(true)}>
            <Plus className="h-3.5 w-3.5" /> Something not on the price list
          </Button>
          <Button size="sm" className="flex-1 gap-1.5" data-tour-id="stay-generate-bill" disabled={bill.isPending || (onOpenBill ? !(unbilled.length || toPay > 0) : !(unbilled.length || several))} onClick={() => bill.mutate()}>
            {bill.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
            {onOpenBill && toPay > 0 ? `Take payment for the stay: ${naira(toPay)}` : several && !unbilled.length ? "Put it all on one bill" : "Generate bill"}
          </Button>
        </div>
      ) : (
        <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
          <div className="space-y-1">
            <Label className="text-xs">Service</Label>
            {/* Catalogue-backed, so the price comes from the priced catalogue
                rather than being typed from memory. Free text still allowed —
                not everything chargeable is in the catalogue. */}
            <CatalogCombobox
              value={form.description}
              onChange={(v) => setForm((f) => ({ ...f, description: v }))}
              onSelect={(o) => {
                // Selecting from the catalogue fills the price and category too,
                // so the common case is one action rather than three fields
                // typed from memory. 1,119 of 1,221 services are priced.
                setForm((f) => ({
                  ...f,
                  description: o.label,
                  unit_price: o.raw?.base_price != null ? String(o.raw.base_price) : f.unit_price,
                  category: o.raw?.category ?? f.category,
                }));
              }}
              queryKey="inpatient-service-catalog"
              fetcher={(q) => api.hospital.coverage.services({ q, limit: 20 })}
              mapResults={(d) =>
                (d?.services ?? []).map((x: any) => ({
                  id: x.id,
                  label: x.name,
                  sublabel: x.base_price ? `₦${Number(x.base_price).toLocaleString()}` : "not priced",
                  raw: { base_price: x.base_price, category: x.category },
                }))
              }
              placeholder="Search services, or type your own…"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Qty</Label>
              <Input
                type="number" min="1" step="1" className="h-8 text-xs"
                value={form.quantity}
                onChange={(e) => setForm((f) => ({ ...f, quantity: e.target.value }))}
              />
            </div>
            <div className="col-span-2 space-y-1">
              <Label className="text-xs">Unit price</Label>
              <Input
                type="number" min="0" step="100" className="h-8 text-xs"
                value={form.unit_price}
                onChange={(e) => setForm((f) => ({ ...f, unit_price: e.target.value }))}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Category</Label>
            <Select value={form.category} onValueChange={(v) => setForm((f) => ({ ...f, category: v }))}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c} className="capitalize">{c}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex gap-2">
            <Button
              size="sm" className="flex-1"
              disabled={add.isPending || !form.description.trim() || !(Number(form.unit_price) >= 0)}
              onClick={() => add.mutate()}
            >
              {add.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Add
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setAdding(false); reset(); }}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
