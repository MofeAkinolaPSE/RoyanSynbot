/**
 * Cashier end of day (tracker 6.4, recording 157). A cashier sees what they received today split cash / POS / transfer,
 * counts the drawer and slips against it, and submits the count. Accounts sees every cashier's day for the same date,
 * the hospital's split for reporting, and reviews or queries each count. Opened from Hospital Billing (?tab=day).
 */
import { useIdentity, CompanyTag } from "@/lib/identity";
import { Mrn } from "@/components/shared/Mrn";
import { PaymentMethodFix } from "@/components/billing/PaymentMethodFix";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, ChevronLeft, ChevronRight, CreditCard, FileCheck, Landmark, Printer, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Dict = Record<string, any>;
const METHODS = [
  { key: "cash", label: "Cash", icon: Banknote },
  { key: "pos", label: "POS", icon: CreditCard },
  { key: "transfer", label: "Transfer", icon: Landmark },
  { key: "cheque", label: "Cheque", icon: FileCheck },
  { key: "other", label: "Other", icon: Wallet },
] as const;
const ACCOUNTS = ["admin", "finance", "management", "ops", "auditor"];
const REVIEWERS = ["admin", "finance"];
const N = (v: any) => Number(v ?? 0);
const money = (v: any) => `₦${N(v).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lagosToday = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const time = (v: any) => (v ? new Date(v).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "");

const STATUS: Dict = {
  SUBMITTED: { label: "Counted, waiting for accounts", cls: "border-blue-300 text-blue-700 dark:text-blue-300" },
  QUERIED: { label: "Queried by accounts", cls: "border-amber-300 text-amber-700 dark:text-amber-300" },
  REVIEWED: { label: "Reviewed by accounts", cls: "border-green-300 text-green-700 dark:text-green-300" },
};

function CloseBadge({ close }: { close?: Dict | null }) {
  if (!close) return <Badge variant="outline" className="text-muted-foreground">Not counted</Badge>;
  const s = STATUS[close.status] ?? { label: close.status, cls: "" };
  return <Badge variant="outline" className={s.cls}>{s.label}</Badge>;
}

function Variance({ v }: { v: any }) {
  const n = N(v);
  if (Math.abs(n) < 0.005) return <span className="text-green-700 dark:text-green-300">Balanced</span>;
  return <span className="text-red-700 dark:text-red-300">{money(Math.abs(n))} {n < 0 ? "short" : "over"}</span>;
}

/** The lines under the split that are not money in hand, so the cashier's book reconciles line by line. */
function NotInHand({ d }: { d: Dict }) {
  const parts = [
    N(d.from_card) > 0 && `${money(d.from_card)} paid from patient cards (counted the day the card was loaded)`,
    N(d.hmo) > 0 && `${money(d.hmo)} settled by HMO`,
    N(d.waiver) > 0 && `${money(d.waiver)} waived`,
    N(d.refunds) > 0 && `${money(d.refunds)} refunded to patients (taken off the cash)`,
    N(d.voided?.count) > 0 && `${d.voided.count} voided receipt${d.voided.count === 1 ? "" : "s"} (${money(d.voided.amount)}), not counted`,
  ].filter(Boolean) as string[];
  if (!parts.length) return null;
  return <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{parts.map((p) => <li key={p}>{p}</li>)}</ul>;
}

function EntitySplit({ byEntity }: { byEntity: Dict }) {
  const { company } = useIdentity();
  const ents = Object.keys(byEntity ?? {});
  if (ents.length < 2) return null;
  return (
    <div className={`grid gap-2 text-xs ${ents.length > 2 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
      {ents.map((e) => (
        <div key={e} className="rounded-md border px-3 py-2">
          <p className="font-medium">{company(e).name}</p>
          <p className="text-muted-foreground">{METHODS.filter((m) => N(byEntity[e][m.key]) > 0).map((m) => `${m.label} ${money(byEntity[e][m.key])}`).join(" · ") || "Nothing"}</p>
        </div>
      ))}
    </div>
  );
}

/** How the end-of-day count works, in the order it happens (walkthrough, 9 Dec 2026: "how do they count? is it confirmed?"). */
function HowCountingWorks({ open: start = false }: { open?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <div className="rounded-md border border-sky-500/40 bg-sky-500/5 px-3 py-2 text-sm">
      <button type="button" className="font-medium text-sky-800 underline-offset-2 hover:underline dark:text-sky-300" onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} How the end-of-day count works
      </button>
      {open && (
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
          <li><b>The cashier counts.</b> At the end of the shift the cashier opens Billing → End of day → <i>My day</i>, counts the cash in the drawer,
            adds up the POS slips and checks the transfers in the bank app, types each figure under "Cash / POS / Transfer counted" and presses
            <b> Submit my count</b>. If a figure does not match what the system expects, a note is needed to say why.</li>
          <li><b>It shows as counted.</b> The cashier's line changes from <i>Not counted</i> to <i>Counted, waiting for accounts</i>, with the
            difference (Balanced, or the amount short / over).</li>
          <li><b>Accounts confirms.</b> Finance or admin opens the cashier here, checks the count against the money handed over, and presses
            <b> Mark reviewed</b> (confirmed), or <b>Query it</b> with a note, which sends it back to the cashier to recount.</li>
          <li><b>Reviewed is final</b> for the day; accounts can <i>Reopen for a recount</i> if something turns up later.</li>
        </ol>
      )}
    </div>
  );
}

const openReceipt = (e: Dict) => {
  // the printed receipt (or the bill, for a refund); a patient-card deposit opens from the patient's card
  if (e.kind === "payment" && e.bill_id) window.open(`#/hospital/billing/${e.bill_id}/invoice?receipt=${e.id}`, "_blank");
  else if (e.kind === "deposit" && e.patient_id) window.open(`#/hospital/patient-card/${e.patient_id}/receipt/${e.id}`, "_blank");
};
const hasReceipt = (e: Dict) => (e.kind === "payment" && e.bill_id) || (e.kind === "deposit" && e.patient_id);

function Receipts({ entries, canFix }: { entries: Dict[]; canFix?: boolean }) {
  if (!entries?.length) return <p className="py-6 text-center text-sm text-muted-foreground">No money received on this day.</p>;
  return (
    <Table>
      <TableHeader><TableRow>
        <TableHead>Time</TableHead><TableHead>Receipt</TableHead><TableHead>Patient</TableHead><TableHead>For</TableHead>
        <TableHead>Method</TableHead><TableHead className="text-right">Amount</TableHead>
      </TableRow></TableHeader>
      <TableBody>
        {entries.map((e) => (
          <TableRow key={`${e.kind}-${e.id}`} className={cn(e.void && "text-muted-foreground line-through", hasReceipt(e) && "cursor-pointer hover:bg-muted/50")}
                    title={hasReceipt(e) ? "Open the receipt" : undefined} onClick={() => openReceipt(e)}>
            <TableCell className="text-xs">{time(e.at)}</TableCell>
            <TableCell className="font-mono text-xs">{hasReceipt(e) ? <span className="text-primary underline underline-offset-2">{e.number}</span> : e.number}</TableCell>
            <TableCell className="text-xs">{e.patient}{e.mrn && <span className="ml-1 text-muted-foreground"><Mrn v={e.mrn} /></span>}</TableCell>
            <TableCell className="text-xs">{e.kind === "deposit" ? "Patient card deposit" : e.kind === "refund" ? `Refund on ${e.bill_number ?? "bill"}` : e.bill_number ?? "—"}
              <CompanyTag code={e.entity}>{(n) => <Badge variant="outline" className="ml-1 text-[10px]">{n}</Badge>}</CompanyTag></TableCell>
            <TableCell className="text-xs capitalize">{e.kind === "refund" ? "cash out" : e.method === "wallet" ? "patient card" : e.method}{e.void && " (voided)"}
              {canFix && !e.void && e.kind !== "refund" && ["cash", "pos", "transfer", "card", "cheque", "other"].includes(String(e.method)) && !String(e.number).startsWith("Hope") && <span className="ml-1.5 normal-case"><PaymentMethodFix kind={e.kind as any} id={e.id} method={e.method} /></span>}</TableCell>
            <TableCell className={cn("text-right text-xs tabular-nums", e.kind === "refund" && "text-red-700 dark:text-red-300")}>{e.kind === "refund" ? "−" : ""}{money(e.amount)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** One cashier's day: the split, the count form (own day only) or the review buttons (accounts), and the receipts. */
function CashierDay({ day, cashier, own, canReview }: { day: string; cashier?: string; own: boolean; canReview: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["cashier-day", "mine", day, cashier ?? "me"], queryFn: () => api.cashierDay.mine({ day, cashier }) });
  const d: Dict = q.data ?? {};
  const close: Dict | null = d.close ?? null;
  const [count, setCount] = useState<Dict>({});
  const [note, setNote] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  useEffect(() => {
    setCount(close ? Object.fromEntries(METHODS.map((m) => [m.key, String(N(close.counted?.[m.key]) || "")])) : {});
    setNote(close?.note ?? "");
    setReviewNote("");
  }, [close?.id, close?.closed_at, day]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => qc.invalidateQueries({ queryKey: ["cashier-day"] });
  const closeM = useMutation({
    mutationFn: () => api.cashierDay.close({ day, note, counted: Object.fromEntries(METHODS.map((m) => [m.key, N(count[m.key])])) }),
    onSuccess: () => { toast.success("Count submitted to accounts"); refresh(); },
    onError: (e: any) => toast.error(e?.message || "Could not submit the count"),
  });
  const reviewM = useMutation({
    mutationFn: (status: string) => api.cashierDay.review(close!.id, { status, note: reviewNote }),
    onSuccess: (_r, status) => { toast.success(status === "REVIEWED" ? "Marked reviewed" : status === "QUERIED" ? "Sent back to the cashier" : "Reopened"); refresh(); },
    onError: (e: any) => toast.error(e?.message || "Could not update the count"),
  });

  const expected: Dict = d.expected ?? {};
  const diff = (k: string) => N(count[k]) - N(expected[k]);
  const counted = METHODS.some((m) => count[m.key] !== undefined && count[m.key] !== "");
  const total = METHODS.reduce((t, m) => t + diff(m.key), 0);
  const locked = close?.status === "REVIEWED";
  const future = day > lagosToday();

  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.isError) return <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not load the day"}</p>;
  return (
    <div className="space-y-4">
      <KpiStrip items={[
        ...METHODS.filter((m) => !["other", "cheque"].includes(m.key) || N(expected[m.key]) > 0).map((m) => ({
          label: m.key === "cash" ? "Cash in the drawer" : m.key === "pos" ? "POS" : m.label, value: money(expected[m.key]), icon: m.icon,
          sub: m.key === "cash" && N(d.refunds) > 0 ? `${money(d.taken?.cash)} taken, less ${money(d.refunds)} refunded` : N(d.deposits?.[m.key]) > 0 ? `incl. ${money(d.deposits[m.key])} card deposits` : undefined,
        })),
        { label: "Total", value: money(d.expected_total), sub: `${d.receipts ?? 0} receipt${d.receipts === 1 ? "" : "s"}${d.first_at ? `, ${time(d.first_at)} to ${time(d.last_at)}` : ""}` },
      ]} />
      <NotInHand d={d} />
      <EntitySplit byEntity={d.by_entity} />
      {own && <HowCountingWorks />}

      <Card><CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">{own ? "Count what you have" : `${d.name ?? "The cashier"}'s count`}</p>
          <CloseBadge close={close} />
        </div>
        {d.changed_since_close && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">Receipts on this day changed after the count was submitted (a void or a late payment). The figures above are today's; the count was made against the earlier ones.</p>}
        {close?.status === "QUERIED" && close.review_note && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><b>Accounts:</b> {close.review_note}</p>}
        {own && !locked && !future ? (
          <>
            <div className="grid gap-3 sm:grid-cols-5">
              {METHODS.map((m) => (
                <div key={m.key} className="space-y-1">
                  <label className="text-xs text-muted-foreground">{m.label} counted</label>
                  <Input type="number" min={0} step="0.01" inputMode="decimal" value={count[m.key] ?? ""} placeholder={N(expected[m.key]).toFixed(2)}
                    onChange={(e) => setCount((c) => ({ ...c, [m.key]: e.target.value }))} />
                  {count[m.key] !== undefined && count[m.key] !== "" && <p className="text-xs"><Variance v={diff(m.key)} /></p>}
                </div>
              ))}
            </div>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for accounts (needed if the count does not match)" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">{counted ? <>Overall: <Variance v={total} /></> : <span className="text-muted-foreground">Enter what you counted for each method. Leave a method empty if you took none.</span>}</p>
              <Button disabled={!counted || closeM.isPending || (Math.abs(total) >= 0.005 && !note.trim())} onClick={() => closeM.mutate()}>
                {closeM.isPending ? "Submitting…" : close ? "Submit the recount" : "Submit my count"}</Button>
            </div>
          </>
        ) : close ? (
          <div className="space-y-2 text-sm">
            <div className="grid gap-2 sm:grid-cols-5">
              {METHODS.map((m) => (
                <div key={m.key}><p className="text-xs text-muted-foreground">{m.label}</p>
                  <p className="tabular-nums">{money(close.counted?.[m.key])} <span className="text-xs text-muted-foreground">of {money(close.expected?.[m.key])}</span></p></div>
              ))}
            </div>
            <p>Overall: <Variance v={close.variance} /> <span className="text-xs text-muted-foreground">· submitted {new Date(close.closed_at).toLocaleString()}</span></p>
            {close.note && <p className="text-muted-foreground">“{close.note}”</p>}
            {close.reviewed_by_name && <p className="text-xs text-muted-foreground">{close.status === "REVIEWED" ? "Reviewed" : "Queried"} by {close.reviewed_by_name}{close.reviewed_at ? ` on ${new Date(close.reviewed_at).toLocaleString()}` : ""}{close.status === "REVIEWED" && close.review_note ? `: ${close.review_note}` : ""}</p>}
          </div>
        ) : <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{future ? "This day has not happened yet."
                : `Not counted yet: ${d.name ?? "the cashier"} has not submitted a count for this day. The count is made from the cashier's own login (Billing → End of day → My day); once it is in, you can mark it reviewed here.`}</p>
              {!future && <HowCountingWorks open />}
            </div>}
        {canReview && close && (
          <div className="space-y-2 border-t pt-3">
            <Textarea rows={2} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder="Note to the cashier (needed to query)" />
            <div className="flex flex-wrap justify-end gap-2">
              {close.status === "REVIEWED"
                ? <Button variant="outline" size="sm" disabled={reviewM.isPending} onClick={() => reviewM.mutate("SUBMITTED")}>Reopen for a recount</Button>
                : <>
                    <Button variant="outline" size="sm" disabled={reviewM.isPending || !reviewNote.trim()} onClick={() => reviewM.mutate("QUERIED")}>Query it</Button>
                    <Button size="sm" disabled={reviewM.isPending} onClick={() => reviewM.mutate("REVIEWED")}>Mark reviewed</Button>
                  </>}
            </div>
          </div>
        )}
      </CardContent></Card>

      <div>
        <p className="mb-1 text-sm font-medium">Receipts <span className="text-xs font-normal text-muted-foreground">- click a receipt to open it</span></p>
        <Receipts entries={d.entries ?? []} canFix={!locked} />
      </div>
    </div>
  );
}

/** Accounts: every cashier's split for the day, their count, and the hospital's totals. */
function AllCashiers({ day, onOpen }: { day: string; onOpen: (cashier: string) => void }) {
  const q = useQuery({ queryKey: ["cashier-day", "all", day], queryFn: () => api.cashierDay.all(day) });
  const d: Dict = q.data ?? {};
  const rows: Dict[] = d.cashiers ?? [];
  const t: Dict = d.totals ?? {};
  const showOther = N(t.expected?.other) > 0;
  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.isError) return <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not load the day"}</p>;
  return (
    <div className="space-y-4">
      <KpiStrip items={[
        { label: "Cash", value: money(t.expected?.cash), icon: Banknote, sub: N(t.refunds) > 0 ? `after ${money(t.refunds)} refunds` : undefined },
        { label: "POS", value: money(t.expected?.pos), icon: CreditCard },
        { label: "Transfer", value: money(t.expected?.transfer), icon: Landmark },
        { label: "Counts", value: `${d.closed ?? 0} of ${rows.filter((r) => r.receipts || r.close).length}`, tone: d.open ? "warning" : "success",
          sub: N(d.variance) ? `${money(Math.abs(N(d.variance)))} ${N(d.variance) < 0 ? "short" : "over"} overall` : d.closed ? "all balanced" : "none submitted yet" },
      ]} />
      <NotInHand d={{ ...t, voided: { count: t.voided, amount: 0 } }} />
      <HowCountingWorks />
      <EntitySplit byEntity={t.by_entity} />
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No money was received on this day.</p> : (
        <Table>
          <TableHeader><TableRow>
            <TableHead>Cashier</TableHead><TableHead className="text-right">Receipts</TableHead>
            {METHODS.filter((m) => m.key !== "other" || showOther).map((m) => <TableHead key={m.key} className="text-right">{m.label}</TableHead>)}
            <TableHead className="text-right">Total</TableHead><TableHead>Count</TableHead><TableHead className="text-right">Difference</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.cashier} className="cursor-pointer hover:bg-muted/40" onClick={() => onOpen(r.cashier)}>
                <TableCell className="text-sm font-medium">{r.name}{r.first_at && <span className="block text-xs font-normal text-muted-foreground">{time(r.first_at)} to {time(r.last_at)}</span>}</TableCell>
                <TableCell className="text-right tabular-nums">{r.receipts}</TableCell>
                {METHODS.filter((m) => m.key !== "other" || showOther).map((m) => <TableCell key={m.key} className="text-right tabular-nums">{money(r.expected?.[m.key])}</TableCell>)}
                <TableCell className="text-right font-medium tabular-nums">{money(r.expected_total)}</TableCell>
                <TableCell><CloseBadge close={r.close} /></TableCell>
                <TableCell className="text-right text-sm">{r.close ? <Variance v={r.close.variance} /> : "—"}</TableCell>
              </TableRow>
            ))}
            <TableRow className="font-medium">
              <TableCell>All cashiers</TableCell><TableCell className="text-right tabular-nums">{t.receipts}</TableCell>
              {METHODS.filter((m) => m.key !== "other" || showOther).map((m) => <TableCell key={m.key} className="text-right tabular-nums">{money(t.expected?.[m.key])}</TableCell>)}
              <TableCell className="text-right tabular-nums">{money(METHODS.reduce((s, m) => s + N(t.expected?.[m.key]), 0))}</TableCell>
              <TableCell /><TableCell className="text-right text-sm">{d.closed ? <Variance v={d.variance} /> : "—"}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export function CashierDayPanel() {
  const { roles } = useAuth();
  const [params, setParams] = useSearchParams();
  const accounts = roles.some((r) => ACCOUNTS.includes(r));
  const canReview = roles.some((r) => REVIEWERS.includes(r));
  const day = params.get("day") || lagosToday();
  const [view, setView] = useState<"all" | "mine">(accounts ? "all" : "mine");
  const open = params.get("cashier");
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const title = useMemo(() => longDay(day), [day]);

  return (
    <div className="space-y-4 print:space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="h-8 w-8 print:hidden" onClick={() => set("day", shift(day, -1))} aria-label="Previous day"><ChevronLeft className="h-4 w-4" /></Button>
          <Input type="date" value={day} max={lagosToday()} onChange={(e) => set("day", e.target.value || null)} className="h-8 w-40 print:hidden" />
          <Button variant="ghost" size="icon" className="h-8 w-8 print:hidden" disabled={day >= lagosToday()} onClick={() => set("day", shift(day, 1))} aria-label="Next day"><ChevronRight className="h-4 w-4" /></Button>
          <span className="ml-2 text-sm font-medium">{title}</span>
        </div>
        <div className="flex items-center gap-2 print:hidden">
          {accounts && (
            <div className="flex rounded-md border p-0.5 text-sm">
              {(["all", "mine"] as const).map((v) => (
                <button key={v} className={cn("rounded px-3 py-1", view === v ? "bg-primary font-semibold text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")} onClick={() => setView(v)}>
                  {v === "all" ? "All cashiers" : "My day"}</button>
              ))}
            </div>
          )}
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => window.print()}><Printer className="h-3.5 w-3.5" />Print</Button>
        </div>
      </div>

      {accounts && view === "all"
        ? <AllCashiers day={day} onOpen={(c) => set("cashier", c)} />
        : <CashierDay day={day} own canReview={false} />}

      {accounts && (
        <DetailSheet open={!!open} onOpenChange={(o) => !o && set("cashier", null)} size="wide" icon={Banknote} title="Cashier's day" description={title}>
          {open && <CashierDay day={day} cashier={open} own={false} canReview={canReview} />}
        </DetailSheet>
      )}
    </div>
  );
}
