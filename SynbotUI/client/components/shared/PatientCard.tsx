/**
 * The patient's card lasts three years (client, 18 Dec 2026). The front desk is told when it is out or nearly out, takes
 * the renewal fee and types the new card number, which is kept beside the old ones. Only for patients who pay for themselves.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Download, Loader2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Mrn, setCardNumber } from "@/components/shared/Mrn";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { downloadCsv, fmtDate } from "@/lib/books-api";
import { typeBorn } from "@/lib/patient-line";
import { cn } from "@/lib/utils";

export type CardState = {
  state: "ok" | "soon" | "expired" | "unknown"; given_on: string | null; year_only: boolean; expires_on: string | null;
  card_number: string | null; self_pay: boolean; fee: number | null;
};
const DESK = ["admin", "management", "ops", "receptionist", "cashier"];
const naira = (n?: number | null) => `₦${Number(n ?? 0).toLocaleString()}`;
const useCard = (mrn?: string) => useQuery<CardState>({ queryKey: ["patient-card", mrn], queryFn: () => api.hospital.patients.card(mrn!), enabled: !!mrn });
const useCanRenew = () => useAuth().roles.some((r) => DESK.includes(r));

/** "since 2022" when only the year on the card is known, else the date. */
export const cardGiven = (c: Pick<CardState, "given_on" | "year_only">) => (!c.given_on ? "not known" : c.year_only ? c.given_on.slice(0, 4) : fmtDate(c.given_on));
export const cardEnds = (c: Pick<CardState, "expires_on" | "year_only">) => (!c.expires_on ? "" : c.year_only ? `the end of ${c.expires_on.slice(0, 4)}` : fmtDate(c.expires_on));
/** dd/mm/yyyy as yyyy-mm-dd, or "" while it is not a real date. */
export function isoOf(v: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (!m) return "";
  const iso = `${m[3]}-${m[2]}-${m[1]}`, d = new Date(iso + "T00:00:00");
  return !Number.isNaN(d.getTime()) && d.getDate() === Number(m[1]) ? iso : "";
}

export function RenewCardDialog({ mrn, name, onClose }: { mrn: string; name?: string; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: c } = useCard(mrn);
  const [collect, setCollect] = useState(true);
  const [number, setNumber] = useState("");
  const [on, setOn] = useState("");
  const save = useMutation({
    mutationFn: () => api.hospital.patients.renewCard(mrn, { card_number: number.trim() || null, collect, given_on: collect ? null : isoOf(on) }),
    onSuccess: (r) => {
      setCardNumber(mrn, r.card_number);
      toast({ title: collect ? "Card renewed" : "Card date saved",
              description: [r.bill_number ? `${naira(c?.fee)} is on bill ${r.bill_number} for the cashier.` : "", `Good until ${cardEnds(r)}.`,
                            r.card_also_on ? `The same number is also on ${r.card_also_on}. Check the folder.` : ""].filter(Boolean).join(" ") });
      for (const k of [["patient-card", mrn], ["card-renewals"], ["patient-profile", mrn]]) void qc.invalidateQueries({ queryKey: k });
      onClose();
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const ready = collect ? !!number.trim() && !!c?.fee : !!isoOf(on);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Renew card{name ? `: ${name}` : ""}</DialogTitle>
          <DialogDescription>
            {c?.card_number ? `Card ${c.card_number}. ` : ""}{c?.given_on ? `Given ${cardGiven(c)}, good until ${cardEnds(c)}.` : "Roy has no date for this patient's card."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate(); }}>
          <div className="grid gap-2 sm:grid-cols-2">
            {([[true, `Renew now, ${naira(c?.fee)}`], [false, "Already paid, set the date"]] as const).map(([v, label]) => (
              <button key={label} type="button" aria-pressed={collect === v} onClick={() => setCollect(v)}
                      className={cn("rounded-md border px-3 py-2 text-left text-sm font-medium", collect === v ? "border-primary bg-primary/10" : "hover:border-primary")}>{label}</button>
            ))}
          </div>
          <div className="space-y-1">
            <Label htmlFor="new-card">New card number{collect ? "" : " (if it changed)"}</Label>
            <Input id="new-card" autoFocus maxLength={40} placeholder={`e.g. G504/${String(new Date().getFullYear()).slice(2)}`} value={number} onChange={(e) => setNumber(e.target.value)} />
            {c?.card_number && <p className="text-xs text-muted-foreground">The old number stays on the record, and both can be searched.</p>}
          </div>
          {!collect && (
            <div className="space-y-1">
              <Label htmlFor="card-on">The day the card was given</Label>
              <Input id="card-on" inputMode="numeric" placeholder="dd/mm/yyyy" className="w-36" value={on} onChange={(e) => setOn(typeBorn(e.target.value))} />
              <p className="text-xs text-muted-foreground">As written on the folder or the receipt. Nothing is charged.</p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || save.isPending}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{collect ? `Renew and bill ${naira(c?.fee)}` : "Save the date"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The line at the front desk and on the chart, only when the card is out or nearly out. `privately` = who pays this visit. */
export function CardRenewalPrompt({ mrn, name, privately, className }: { mrn: string; name?: string; privately?: boolean; className?: string }) {
  const { data: c } = useCard(mrn);
  const can = useCanRenew();
  const [open, setOpen] = useState(false);
  if (!c || !can || !(privately ?? c.self_pay) || (c.state !== "soon" && c.state !== "expired")) return null;
  const out = c.state === "expired";
  return (
    <div className={cn("flex flex-wrap items-center gap-2 rounded-md border px-3 py-2", out ? "border-red-500/40 bg-red-500/10" : "border-amber-500/40 bg-amber-500/10", className)}>
      <CreditCard className={cn("h-4 w-4 shrink-0", out ? "text-red-700 dark:text-red-300" : "text-amber-700 dark:text-amber-300")} />
      <span className="text-sm"><b>{out ? "Card expired" : "Card due for renewal"}</b>: given {cardGiven(c)}, {out ? "ran out" : "good until"} {cardEnds(c)}.</span>
      <Button type="button" size="sm" className="h-8" onClick={() => setOpen(true)}>Renew card, {naira(c.fee)}</Button>
      {open && <RenewCardDialog mrn={mrn} name={name} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Under the card number on the chart: when it was given, when it runs out, and Renew. */
export function CardDates({ mrn, name }: { mrn: string; name?: string }) {
  const { data: c } = useCard(mrn);
  const can = useCanRenew();
  const [open, setOpen] = useState(false);
  if (!c || !c.self_pay) return null;
  return (
    <p className="-mt-2 pl-6 text-xs text-muted-foreground">
      {c.given_on ? `Given ${cardGiven(c)}, ${c.state === "expired" ? "ran out" : "good until"} ${cardEnds(c)}` : "Card date not known"}
      {can && <button type="button" className="ml-2 font-medium text-primary hover:underline" onClick={() => setOpen(true)}>Renew card</button>}
      {open && <RenewCardDialog mrn={mrn} name={name} onClose={() => setOpen(false)} />}
    </p>
  );
}

const VIEWS = [["today", "Here or booked today"], ["soon", "Running out soon"], ["expired", "Expired, seen this past year"]] as const;

/** Patient Registry, Card renewals: who to ask, and a file for calling them. */
export function CardRenewals({ onOpen }: { onOpen: (mrn: string) => void }) {
  const [when, setWhen] = useState<(typeof VIEWS)[number][0]>("today");
  const [renewing, setRenewing] = useState<{ mrn: string; name: string } | null>(null);
  const can = useCanRenew();
  const { data, isLoading, error } = useQuery({ queryKey: ["card-renewals", when], queryFn: () => api.hospital.patients.cardRenewals(when) });
  const rows = data?.rows ?? [];
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        {VIEWS.map(([k, label]) => (
          <Button key={k} size="sm" variant={when === k ? "default" : "outline"} aria-pressed={when === k} onClick={() => setWhen(k)}>{label}</Button>
        ))}
        <span className="text-sm text-muted-foreground">{data ? `${data.total.toLocaleString()} patient${data.total === 1 ? "" : "s"}${data.total > rows.length ? `, the first ${rows.length.toLocaleString()} shown` : ""}` : ""}</span>
        <Button size="sm" variant="outline" className="ml-auto" disabled={!rows.length} onClick={() => downloadCsv(`card-renewals-${when}.csv`, rows, [
          { key: "name", label: "Patient" }, { key: "mrn", label: "MRN" }, { key: "card_number", label: "Card number" }, { key: "phone", label: "Phone" },
          { key: "given_on", label: "Card given" }, { key: "expires_on", label: "Good until" }])}><Download className="mr-1 h-4 w-4" />Download</Button>
      </div>
      <p className="text-xs text-muted-foreground">A card lasts 3 years. Only patients who pay for themselves are listed, and only those whose card date is known.</p>
      {isLoading ? <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        : error ? <p className="py-6 text-center text-sm text-red-700">{(error as any)?.message ?? "Could not load the list."}</p>
        : !rows.length ? <p className="py-6 text-center text-sm text-muted-foreground">{when === "today" ? "Nobody here or booked today needs a new card." : "Nobody."}</p> : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>Patient</TableHead><TableHead>Phone</TableHead><TableHead>Card given</TableHead><TableHead>Good until</TableHead><TableHead>Last visit</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.mrn}>
                  <TableCell><button type="button" className="text-left font-medium hover:underline" onClick={() => onOpen(r.mrn)}>{r.name}</button>
                    <div className="text-xs text-muted-foreground"><Mrn v={r.mrn} /></div></TableCell>
                  <TableCell className="whitespace-nowrap">{r.phone || "None"}</TableCell>
                  <TableCell className="whitespace-nowrap">{cardGiven(r)}</TableCell>
                  <TableCell className={cn("whitespace-nowrap", r.state === "expired" && "font-medium text-red-700 dark:text-red-400")}>{cardEnds(r)}</TableCell>
                  <TableCell className="whitespace-nowrap">{fmtDate(r.last_seen)}</TableCell>
                  <TableCell className="text-right">{can && <Button size="sm" variant="outline" onClick={() => setRenewing({ mrn: r.mrn, name: r.name })}>Renew card</Button>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {renewing && <RenewCardDialog {...renewing} onClose={() => setRenewing(null)} />}
    </div>
  );
}
