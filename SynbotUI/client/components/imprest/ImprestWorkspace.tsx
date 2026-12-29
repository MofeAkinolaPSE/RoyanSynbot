import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Banknote, CheckCircle2, FileSpreadsheet, HelpCircle, Loader2, Printer, Receipt, RotateCcw, Search, Upload, Wallet, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Mrn } from "@/components/shared/Mrn";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { books, downloadCsv, fmtDate, naira, today } from "@/lib/books-api";
import { cn } from "@/lib/utils";

/** The imprest: the hospital's petty-cash float (client, 29 Dec 2026). The admin officer enters each small cash spend
 *  as it happens and it posts at once in Roy Books; when the float runs low the spends are retired, the MD approves and
 *  the float is topped up. The same page sits in My Workspace and in Roy Books. */

const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const KEY = ["imprest"];
const thisMonth = () => today().slice(0, 7);

export function ImprestWorkspace() {
  const { data: s, isLoading } = useQuery({ queryKey: KEY, queryFn: () => books.get<any>("/imprest") });
  const [howOpen, setHowOpen] = useState(false);
  const [tab, setTab] = useState("book");
  useEffect(() => {
    if (s?.set_up && s?.rights?.view && !localStorage.getItem("roy-imprest-explained")) setHowOpen(true);
  }, [s?.set_up, s?.rights?.view]);
  useEffect(() => { if (s && !s.set_up && s.rights?.setup) setTab("setup"); }, [s?.set_up]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading) return <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading the imprest…</div>;
  if (!s) return null;
  if (!s.enabled) return <Notice title="The imprest is switched off">An admin switches it on in Settings › Finance › "Run the imprest (petty-cash float) in Roy".</Notice>;
  if (!s.set_up && !s.rights?.setup) return <Notice title="The imprest is not set up yet">Finance sets it up first (Roy Books › Imprest › Setup): the petty-cash account, the float, who keeps it and who approves.</Notice>;
  if (s.set_up && !s.rights?.view) return <Notice title="No access to the imprest">It is open to the people Finance named as its custodian and approver, and to finance, admin and management.</Notice>;
  const r = s.rights ?? {};
  return (
    <div className="space-y-4" data-tour-id="imprest">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {s.set_up ? <>Kept by <b>{(s.imprest.custodian_names ?? []).join(", ") || "nobody yet"}</b> · approved by <b>{(s.imprest.approver_names ?? []).join(", ") || "management"}</b> · cash in <b>{s.imprest.account?.gl_code} {s.imprest.account?.name}</b></> : "Set up the imprest below."}
        </p>
        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setHowOpen(true)}><HelpCircle className="h-3.5 w-3.5" /> How the imprest works</Button>
      </div>
      {s.set_up && <Summary s={s} onRetire={() => setTab("retire")} />}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          {s.set_up && <TabsTrigger value="book">Cash book</TabsTrigger>}
          {s.set_up && <TabsTrigger value="retire">Retire and top up{s.waiting_retirement ? " (1 waiting)" : ""}</TabsTrigger>}
          {s.set_up && <TabsTrigger value="chart">Monthly chart</TabsTrigger>}
          {s.set_up && <TabsTrigger value="refunds">Patient refunds</TabsTrigger>}
          {s.set_up && <TabsTrigger value="history">History (old sheets)</TabsTrigger>}
          {r.setup && <TabsTrigger value="setup">Setup</TabsTrigger>}
        </TabsList>
        {s.set_up && <TabsContent value="book" className="space-y-4"><SpendForm s={s} /><MonthBook month={thisMonth()} s={s} compact /></TabsContent>}
        {s.set_up && <TabsContent value="retire"><Retirements s={s} /></TabsContent>}
        {s.set_up && <TabsContent value="chart"><MonthlyChart s={s} /></TabsContent>}
        {s.set_up && <TabsContent value="refunds"><Refunds s={s} /></TabsContent>}
        {s.set_up && <TabsContent value="history"><History /></TabsContent>}
        {r.setup && <TabsContent value="setup"><Setup s={s} /></TabsContent>}
      </Tabs>
      <HowItWorks open={howOpen} onClose={() => { localStorage.setItem("roy-imprest-explained", "1"); setHowOpen(false); }} />
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardContent className="space-y-1 py-6"><p className="font-semibold">{title}</p><p className="text-sm text-muted-foreground">{children}</p></CardContent></Card>;
}

function HowItWorks({ open, onClose }: { open: boolean; onClose: () => void }) {
  const steps = [
    ["1. Spend", "The custodian (the admin officer) pays a small thing in cash, then enters it here: what it was for, the type (Telephone, Transport, Fuel…) and the amount. It posts at once in Roy Books: the type's expense account goes up and petty cash comes down. A ₦500 recharge card is in Telephone Expense the moment it is saved."],
    ["2. Retire", "When the cash runs low (Roy warns you), press Retire: every spend since the last top-up is added up on one retirement sheet, with a summary by type, and sent to the MD."],
    ["3. Approve and top up", "The MD checks the sheet and approves. The float is topped up from the account chosen, back to its full amount (₦200,000), and the books record the transfer. Sent back, the spends wait for the custodian to correct them."],
  ];
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>How the imprest works</DialogTitle>
          <DialogDescription>A fixed float of cash for small expenses, paid out of cash instead of the bank, and topped up when it runs low.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          {steps.map(([t, b]) => <div key={t} className="rounded-md border p-3"><p className="text-sm font-semibold">{t}</p><p className="text-sm text-muted-foreground">{b}</p></div>)}
          <p className="text-xs text-muted-foreground">A patient refund paid from the imprest is paid on the Patient refunds tab, so the patient's bill comes down too. A wrong spend is voided with a reason, and the books reverse it. Finance follows every entry in Roy Books › Banking and the ledger.</p>
        </div>
        <div className="flex justify-end"><Button onClick={onClose}>Got it</Button></div>
      </DialogContent>
    </Dialog>
  );
}

function Summary({ s, onRetire }: { s: any; onRetire: () => void }) {
  const fl = Number(s.imprest.float_amount || 0), bal = Number(s.balance || 0);
  const pct = fl > 0 ? Math.max(0, Math.min(100, (bal / fl) * 100)) : 0;
  const diff = s.books_balance != null ? Number(s.books_balance) - bal : 0;
  return (
    <div className="space-y-3">
      {s.low && !s.waiting_retirement && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          <p className="flex-1"><b>The imprest is low: {naira(bal)} left.</b> Retire the spends so the MD approves the top-up.</p>
          {s.rights.spend && <Button size="sm" onClick={onRetire}>Retire now</Button>}
        </div>
      )}
      {s.waiting_retirement && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/40 bg-primary/5 px-4 py-2.5 text-sm">
          <Receipt className="h-4 w-4 shrink-0 text-primary" />
          <p className="flex-1">Retirement <b>{s.waiting_retirement.number}</b> ({naira(s.waiting_retirement.total)}) is waiting for approval.</p>
          <Button size="sm" variant="outline" onClick={onRetire}>{s.rights.approve ? "Review and approve" : "Open it"}</Button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Cash in the imprest" value={naira(bal)} sub={`of ${naira(fl)} float`}>
          <div className="mt-2 h-1.5 rounded-full bg-muted"><div className={cn("h-1.5 rounded-full", s.low ? "bg-amber-500" : "bg-primary")} style={{ width: `${pct}%` }} /></div>
        </Stat>
        <Stat label="Spent since the last top-up" value={naira(s.spent_since_topup)} sub={`${s.entries_since_topup} spend${s.entries_since_topup === 1 ? "" : "s"}`} />
        <Stat label="Next top-up" value={naira(s.next_topup)} sub={s.imprest.topup_from?.name ? `from ${s.imprest.topup_from.name}` : "account chosen at approval"} />
        <Stat label="Petty cash in the books" value={s.books_balance != null ? naira(s.books_balance) : "-"}
              sub={Math.abs(diff) > 0.009 ? `${naira(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than the cash book (older entries in the account)` : "agrees with the cash book"} warn={Math.abs(diff) > 0.009} />
      </div>
    </div>
  );
}

function Stat({ label, value, sub, warn, children }: { label: string; value: string; sub?: string; warn?: boolean; children?: React.ReactNode }) {
  return (
    <Card><CardContent className="pb-3 pt-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-bold">{value}</p>
      {sub && <p className={cn("text-xs", warn ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{sub}</p>}
      {children}
    </CardContent></Card>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  return () => ["imprest", "imprest-book", "imprest-retirements", "imprest-refunds", "imprest-history"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
}

function PatientPick({ value, onChange }: { value: any; onChange: (p: any) => void }) {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  const { data, isFetching } = useQuery({ queryKey: ["imprest-patient", term], queryFn: () => api.hospital.patients.search(term), enabled: term.length >= 2 && !value });
  const people: any[] = (Array.isArray(data) ? data : data?.patients ?? []).slice(0, 6);
  if (value) return (
    <div className="flex h-9 items-center justify-between rounded-md border px-2 text-sm">
      <span className="truncate">{value.name} <span className="text-xs text-muted-foreground"><Mrn v={value.mrn} /></span></span>
      <Button size="icon" variant="ghost" className="h-6 w-6" aria-label="No patient" onClick={() => onChange(null)}><X className="h-3.5 w-3.5" /></Button>
    </div>
  );
  return (
    <div className="relative">
      <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Optional: the patient it was for" className="h-9 pl-8" />
      {term.length >= 2 && (
        <div className="absolute z-20 mt-1 w-full rounded-md border bg-popover text-sm shadow">
          {isFetching && <p className="px-3 py-2 text-muted-foreground">Looking…</p>}
          {!isFetching && !people.length && <p className="px-3 py-2 text-muted-foreground">Nobody found.</p>}
          {people.map((p) => {
            const name = [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(" ") || p.patient_name || p.name;
            return <button key={p.id} type="button" className="block w-full px-3 py-1.5 text-left hover:bg-muted" onClick={() => { onChange({ id: p.id, name, mrn: p.mrn }); setText(""); }}>{name} <span className="text-xs text-muted-foreground"><Mrn v={p.mrn} /></span></button>;
          })}
        </div>
      )}
    </div>
  );
}

function SpendForm({ s }: { s: any }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const types: any[] = (s.types ?? []).filter((t: any) => t.is_active && !t.is_refund);
  const blank = { entry_date: today(), description: "", type_id: "", amount: "", receipt_ref: "" };
  const [f, setF] = useState<any>(blank);
  const [patient, setPatient] = useState<any>(null);
  const [picked, setPicked] = useState(false);          // the type was chosen by hand: no more guessing
  const [text, setText] = useState("");
  useEffect(() => { const t = setTimeout(() => setText(f.description.trim()), 350); return () => clearTimeout(t); }, [f.description]);
  const { data: guess } = useQuery({ queryKey: ["imprest-guess", text], queryFn: () => books.get<any>("/imprest/guess", { text }), enabled: text.length >= 3 && !picked });
  useEffect(() => { if (guess?.type_id && !picked) setF((x: any) => ({ ...x, type_id: guess.type_id })); }, [guess?.type_id, picked]);
  const type = types.find((t) => t.id === f.type_id);
  const m = useMutation({
    mutationFn: () => books.post<any>("/imprest/spend", { ...f, amount: Number(f.amount), patient_id: patient?.id ?? null }),
    onSuccess: (r) => {
      toast({ title: `Saved: ${naira(f.amount)} ${type?.name ?? ""}`, description: `Posted in Roy Books as ${r.voucher_number}. ${naira(r.balance)} left.${r.low ? " The imprest is low: retire it." : ""}` });
      setF({ ...blank, entry_date: f.entry_date }); setPatient(null); setPicked(false); refresh();
    },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  if (!s.rights.spend) return <p className="rounded-md border px-4 py-3 text-sm text-muted-foreground">The custodian enters the spends. You can follow them below, in the monthly chart and in Roy Books.</p>;
  return (
    <Card data-tour-id="imprest-spend">
      <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><Banknote className="h-4 w-4" /> Record a spend</CardTitle></CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-6">
        <div className="space-y-1 md:col-span-2"><Label>What was it for?</Label>
          <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Recharge card, Transport (Banks), Fuel" /></div>
        <div className="space-y-1 md:col-span-2"><Label>Type</Label>
          <select className={sel} value={f.type_id} onChange={(e) => { setPicked(true); setF({ ...f, type_id: e.target.value }); }}>
            <option value="">Choose…</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {type && <p className="text-xs text-muted-foreground">Posts to {type.account_code} {type.account_name}{!picked && guess?.type_id === type.id ? " (suggested from the words)" : ""}</p>}</div>
        <div className="space-y-1"><Label>Amount (₦)</Label><Input type="number" min="0" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
        <div className="space-y-1"><Label>Date</Label><Input type="date" value={f.entry_date} min={String(s.imprest.start_date).slice(0, 10)} max={today()} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></div>
        <div className="space-y-1 md:col-span-2"><Label>Receipt number (optional)</Label><Input value={f.receipt_ref} onChange={(e) => setF({ ...f, receipt_ref: e.target.value })} /></div>
        <div className="space-y-1 md:col-span-3"><Label>Patient (optional)</Label><PatientPick value={patient} onChange={setPatient} /></div>
        <div className="flex items-end md:col-span-1">
          <Button className="w-full" disabled={!f.type_id || !(Number(f.amount) > 0) || m.isPending} onClick={() => m.mutate()}>
            {m.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save spend
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function MonthBook({ month, s, compact }: { month: string; s: any; compact?: boolean }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const { data, isLoading } = useQuery({ queryKey: ["imprest-book", month], queryFn: () => books.get<any>("/imprest/book", { month }) });
  const [voiding, setVoiding] = useState<any>(null);
  const [reason, setReason] = useState("");
  const v = useMutation({
    mutationFn: () => books.post<any>(`/imprest/entries/${voiding.id}/void`, { reason }),
    onSuccess: () => { toast({ title: "Spend voided", description: "Roy Books reversed it." }); setVoiding(null); setReason(""); refresh(); },
    onError: (e: any) => toast({ title: "Not voided", description: e.message, variant: "destructive" }),
  });
  const rows: any[] = data?.rows ?? [];
  const shown = compact ? [...rows].reverse().slice(0, 40) : rows;
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-base">{compact ? "This month" : `Cash book ${month}`}</CardTitle>
        {data && <p className="text-xs text-muted-foreground">Brought forward {naira(data.brought_forward)} · spent {naira(data.spent)} · topped up {naira(data.topped_up)} · balance {naira(data.closing)}</p>}
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : !rows.length ? <p className="py-4 text-sm text-muted-foreground">Nothing entered this month yet.</p> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">
              <th className="py-1.5 pr-2">Date</th><th className="pr-2">Transaction details</th><th className="pr-2">Type</th>
              <th className="pr-2 text-right">Daily imprest</th><th className="pr-2 text-right">Top-up</th><th className="pr-2 text-right">Net balance</th><th className="pr-2">Retirement</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => {
                const out = r.kind === "spend" || r.kind === "refund";
                return (
                  <tr key={r.id} className={cn("border-b last:border-0", r.status === "void" && "text-muted-foreground line-through")}>
                    <td className="whitespace-nowrap py-1.5 pr-2">{fmtDate(r.entry_date)}</td>
                    <td className="pr-2">{r.description}{r.patient_name && <span className="text-xs text-muted-foreground"> · {r.patient_name}</span>}
                      {r.voucher_number && <span className="text-xs text-muted-foreground"> · {r.voucher_number}</span>}
                      {r.status === "void" && <span className="text-xs no-underline"> · void: {r.void_reason}</span>}</td>
                    <td className="pr-2 text-xs">{r.kind === "topup" ? "Top-up" : r.kind === "opening" ? "Opening cash" : r.type_name}</td>
                    <td className="pr-2 text-right">{out ? naira(r.amount) : ""}</td>
                    <td className="pr-2 text-right">{out ? "" : naira(r.amount)}</td>
                    <td className="pr-2 text-right font-medium">{naira(r.balance)}</td>
                    <td className="pr-2 text-xs">{r.retirement_number ? `${r.retirement_number}${r.retirement_status === "submitted" ? " (waiting)" : ""}` : ""}</td>
                    <td className="text-right">{s.rights.spend && r.kind === "spend" && r.status === "posted" && !r.retirement_id && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-red-600" onClick={() => setVoiding(r)}>Void</Button>)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </CardContent>
      <Dialog open={!!voiding} onOpenChange={(o) => { if (!o) setVoiding(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Void this spend</DialogTitle><DialogDescription>{voiding?.description} · {naira(voiding?.amount)}. Roy Books reverses it and the cash comes back to the imprest.</DialogDescription></DialogHeader>
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why (e.g. entered twice)" />
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setVoiding(null)}>Back</Button>
            <Button variant="destructive" disabled={reason.trim().length < 5 || v.isPending} onClick={() => v.mutate()}>Void it</Button></div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Retirements({ s }: { s: any }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const { data } = useQuery({ queryKey: ["imprest-retirements"], queryFn: () => books.get<any>("/imprest/retirements") });
  const banks: any[] = s.banks ?? [];
  const [note, setNote] = useState("");
  const [from, setFrom] = useState<string>(s.imprest.topup_from_id ?? "");
  const [open, setOpen] = useState<string | null>(null);
  const retire = useMutation({
    mutationFn: () => books.post<any>("/imprest/retire", { note, topup_from_id: from || null }),
    onSuccess: (r) => { toast({ title: `Retirement ${r.retirement.number} sent for approval`, description: `${naira(r.retirement.total)} over ${r.retirement.entries} spends.` }); setNote(""); refresh(); },
    onError: (e: any) => toast({ title: "Not retired", description: e.message, variant: "destructive" }),
  });
  const rows: any[] = data?.retirements ?? [];
  return (
    <div className="space-y-4">
      {s.rights.spend && !s.waiting_retirement && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Retire the imprest</CardTitle></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-4">
            <p className="text-sm md:col-span-4">{s.entries_since_topup} spend{s.entries_since_topup === 1 ? "" : "s"} since the last top-up, {naira(s.spent_since_topup)}. Approved, the float is topped up by {naira(s.next_topup)} to {naira(s.imprest.float_amount)}.</p>
            <div className="space-y-1 md:col-span-2"><Label>Top up from</Label>
              <select className={sel} value={from} onChange={(e) => setFrom(e.target.value)}>
                <option value="">The approver chooses</option>
                {banks.map((b) => <option key={b.id} value={b.id}>{b.gl_code} {b.name}</option>)}
              </select></div>
            <div className="space-y-1 md:col-span-2"><Label>Note to the approver (optional)</Label><Input value={note} onChange={(e) => setNote(e.target.value)} /></div>
            <div className="md:col-span-4"><Button disabled={!s.entries_since_topup || retire.isPending} onClick={() => retire.mutate()}>{retire.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Retire and send for approval</Button></div>
          </CardContent></Card>
      )}
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Retirements</CardTitle></CardHeader>
        <CardContent>
          {!rows.length ? <p className="text-sm text-muted-foreground">None yet.</p> : (
            <ul className="divide-y">{rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span><b>{r.number}</b> · {naira(r.total)} · {r.entries} spends · {fmtDate(r.first_date)} to {fmtDate(r.last_date)} · by {r.submitted_by_name}
                  {r.decided_at && <span className="text-muted-foreground"> · {r.status === "approved" ? "approved" : "sent back"} by {r.decided_by_name} {fmtDate(r.decided_at)}{r.status === "approved" ? `, topped up ${naira(r.topup_amount)}` : ""}</span>}</span>
                <span className="flex items-center gap-2">
                  <Badge variant="outline" className={cn(r.status === "approved" && "border-green-500/50 text-green-700", r.status === "submitted" && "border-amber-500/50 text-amber-700", r.status === "rejected" && "border-red-500/50 text-red-700")}>
                    {r.status === "submitted" ? "waiting" : r.status === "rejected" ? "sent back" : "approved"}</Badge>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpen(r.id)}>{r.status === "submitted" && s.rights.approve ? "Review" : "Open"}</Button>
                </span>
              </li>))}</ul>
          )}
        </CardContent></Card>
      {open && <RetirementDialog id={open} s={s} banks={banks} onClose={() => setOpen(null)} />}
    </div>
  );
}

function printRetirement(d: any, s: any) {
  const w = window.open("", "_blank");
  if (!w) return;
  const esc = (v: any) => String(v ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string));
  const rows = (d.lines ?? []).filter((l: any) => l.status === "posted").map((l: any) => `<tr><td>${fmtDate(l.entry_date)}</td><td>${esc(l.description)}</td><td>${esc(l.type_name)}</td><td class="r">${naira(l.amount)}</td></tr>`).join("");
  const sum = (d.by_type ?? []).map((t: any) => `<tr><td>${esc(t.type)}</td><td>${esc(t.account)}</td><td class="r">${t.count}</td><td class="r">${naira(t.amount)}</td></tr>`).join("");
  w.document.write(`<html><head><title>${esc(d.number)}</title><style>body{font-family:Arial;font-size:12px;margin:24px}table{border-collapse:collapse;width:100%;margin:8px 0}td,th{border:1px solid #999;padding:4px}th{background:#eee;text-align:left}.r{text-align:right}</style></head><body>
    <h2>${esc(s.imprest.name)}: imprest retirement ${esc(d.number)}</h2>
    <p>${fmtDate(d.first_date)} to ${fmtDate(d.last_date)} · ${d.entries} spends · total ${naira(d.total)} · float ${naira(d.float_amount)} · top-up ${naira(d.topup_amount)}${d.topup_from_name ? ` from ${esc(d.topup_from_name)}` : ""}</p>
    <table><tr><th>Date</th><th>Transaction details</th><th>Type</th><th class="r">Amount</th></tr>${rows}<tr><th colspan="3">Total retired</th><th class="r">${naira(d.total)}</th></tr></table>
    <h3>By type</h3><table><tr><th>Type</th><th>Account</th><th class="r">Spends</th><th class="r">Amount</th></tr>${sum}</table>
    <p>Retired by: ${esc(d.submitted_by_name)} ______________ &nbsp;&nbsp; ${d.status === "approved" ? `Approved by: ${esc(d.decided_by_name)} on ${fmtDate(d.decided_at)}` : "Approved by (MD): ______________"}</p>
    <script>window.print()</script></body></html>`);
  w.document.close();
}

function RetirementDialog({ id, s, banks, onClose }: { id: string; s: any; banks: any[]; onClose: () => void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const { data: d } = useQuery({ queryKey: ["imprest-retirements", id], queryFn: () => books.get<any>(`/imprest/retirements/${id}`) });
  const [note, setNote] = useState("");
  const [from, setFrom] = useState<string>("");
  useEffect(() => { if (d) setFrom(d.topup_from_id ?? s.imprest.topup_from_id ?? ""); }, [d?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const decide = useMutation({
    mutationFn: (ok: boolean) => books.post<any>(`/imprest/retirements/${id}/${ok ? "approve" : "reject"}`, { note, topup_from_id: from || null }),
    onSuccess: (r) => { toast({ title: r.status === "approved" ? `Approved: the imprest is topped up by ${naira(r.topup)}` : "Sent back to the custodian" }); refresh(); onClose(); },
    onError: (e: any) => toast({ title: "Not done", description: e.message, variant: "destructive" }),
  });
  const waiting = d?.status === "submitted";
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>Retirement {d?.number}</DialogTitle>
          <DialogDescription>{d ? `${fmtDate(d.first_date)} to ${fmtDate(d.last_date)} · ${d.entries} spends · ${naira(d.total)} · by ${d.submitted_by_name}${d.note ? ` · "${d.note}"` : ""}` : "Loading…"}</DialogDescription></DialogHeader>
        {d && (<>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-md border"><p className="border-b bg-muted/50 px-3 py-1.5 text-xs font-semibold">By type</p>
              <table className="w-full text-sm"><tbody>{(d.by_type ?? []).map((t: any) => <tr key={t.type} className="border-b last:border-0"><td className="px-3 py-1">{t.type}<span className="block text-xs text-muted-foreground">{t.account}</span></td><td className="px-3 text-right">{t.count}</td><td className="px-3 text-right">{naira(t.amount)}</td></tr>)}</tbody></table></div>
            <div className="space-y-1 rounded-md border p-3 text-sm">
              <p>Float: <b>{naira(d.float_amount)}</b></p><p>Cash left when retired: <b>{naira(d.balance_before)}</b></p>
              <p>Top-up {d.status === "approved" ? "made" : "to make"}: <b>{naira(d.topup_amount)}</b>{d.topup_from_name ? ` from ${d.topup_from_name}` : ""}</p>
              {d.decision_note && <p className="text-muted-foreground">Note: {d.decision_note}</p>}
            </div>
          </div>
          <div className="max-h-64 overflow-y-auto rounded-md border">
            <table className="w-full text-sm"><tbody>{(d.lines ?? []).map((l: any) => (
              <tr key={l.id} className={cn("border-b last:border-0", l.status === "void" && "text-muted-foreground line-through")}><td className="whitespace-nowrap px-3 py-1">{fmtDate(l.entry_date)}</td><td className="px-3">{l.description}</td><td className="px-3 text-xs">{l.type_name}</td><td className="px-3 text-right">{naira(l.amount)}</td></tr>))}</tbody></table>
          </div>
          {waiting && s.rights.approve && (
            <div className="grid gap-2 rounded-md border-2 border-primary/30 p-3 md:grid-cols-2">
              <div className="space-y-1"><Label>Top up from</Label>
                <select className={sel} value={from} onChange={(e) => setFrom(e.target.value)}><option value="">Choose the account…</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
              <div className="space-y-1"><Label>Note (needed to send it back)</Label><Input value={note} onChange={(e) => setNote(e.target.value)} /></div>
              <div className="flex gap-2 md:col-span-2">
                <Button className="gap-1.5" disabled={!from || decide.isPending} onClick={() => decide.mutate(true)}><CheckCircle2 className="h-4 w-4" /> Approve and top up {naira(d.topup_amount)}</Button>
                <Button variant="outline" disabled={note.trim().length < 3 || decide.isPending} onClick={() => decide.mutate(false)}><RotateCcw className="mr-1.5 h-4 w-4" /> Send back</Button>
              </div>
            </div>
          )}
          <div className="flex justify-end"><Button variant="outline" className="gap-1.5" onClick={() => printRetirement(d, s)}><Printer className="h-4 w-4" /> Print the retirement sheet</Button></div>
        </>)}
      </DialogContent>
    </Dialog>
  );
}

function MonthlyChart({ s }: { s: any }) {
  const [month, setMonth] = useState(thisMonth());
  const { data } = useQuery({ queryKey: ["imprest-book", month], queryFn: () => books.get<any>("/imprest/book", { month }) });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1"><Label>Month</Label><Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-9 w-44" /></div>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!data?.rows?.length} onClick={() => downloadCsv(`imprest-${month}.csv`, (data?.rows ?? []).map((r: any) => ({
          date: r.entry_date, details: r.description, type: r.type_name ?? r.kind, daily_imprest: ["spend", "refund"].includes(r.kind) ? r.amount : "",
          top_up: ["topup", "opening"].includes(r.kind) ? r.amount : "", net_balance: r.balance, retirement: r.retirement_number ?? "", status: r.status })))}>
          <FileSpreadsheet className="h-4 w-4" /> Export to Excel (CSV)</Button>
      </div>
      <MonthBook month={month} s={s} />
      {!!data?.by_type?.length && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Spent by type, {month}</CardTitle></CardHeader>
          <CardContent><table className="w-full text-sm"><tbody>{data.by_type.map((t: any) => <tr key={t.type} className="border-b last:border-0"><td className="py-1">{t.type}</td><td className="text-xs text-muted-foreground">{t.account}</td><td className="text-right">{t.count}</td><td className="text-right font-medium">{naira(t.amount)}</td></tr>)}</tbody></table></CardContent></Card>
      )}
    </div>
  );
}

function Refunds({ s }: { s: any }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const { data, isLoading } = useQuery({ queryKey: ["imprest-refunds"], queryFn: () => books.get<any>("/imprest/refunds") });
  const pay = useMutation({
    mutationFn: (id: number) => books.post<any>(`/imprest/refunds/${id}/pay`, {}),
    onSuccess: () => { toast({ title: "Refund paid from the imprest", description: "The patient's bill and the books are updated." }); refresh(); },
    onError: (e: any) => toast({ title: "Not paid", description: e.message, variant: "destructive" }),
  });
  const rows: any[] = data?.refunds ?? [];
  return (
    <Card><CardHeader className="pb-2"><CardTitle className="text-base">Patient refunds waiting to be paid</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">The cashier starts a refund on the patient's bill (Billing › Refunds). When it is paid in cash from the imprest, pay it here: the bill and the patient's credit come down, the books take it out of petty cash, and the cash book shows it.</p>
        {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : !rows.length ? <p className="text-sm text-muted-foreground">No refund is waiting.</p> : (
          <ul className="divide-y">{rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span><b>{r.patient_name}</b> <span className="text-xs text-muted-foreground"><Mrn v={r.mrn} /></span> · bill {r.bill_number} · {r.reason}</span>
              <span className="flex items-center gap-2"><b>{naira(r.amount)}</b>
                {s.rights.spend && <Button size="sm" className="h-7 text-xs" disabled={pay.isPending || Number(r.amount) > Number(s.balance)} onClick={() => { if (window.confirm(`Pay ${naira(r.amount)} to ${r.patient_name} in cash from the imprest?`)) pay.mutate(r.id); }}>Pay from the imprest</Button>}</span>
            </li>))}</ul>
        )}
      </CardContent></Card>
  );
}

function History() {
  const { data } = useQuery({ queryKey: ["imprest-history", "months"], queryFn: () => books.get<any>("/imprest/history/months") });
  const months: any[] = data?.months ?? [];
  const [month, setMonth] = useState<string>("");
  const [year, setYear] = useState<number>(new Date().getFullYear() - 1);
  useEffect(() => { if (!month && months.length) setMonth(months[0].month); }, [months.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: m } = useQuery({ queryKey: ["imprest-history", month], queryFn: () => books.get<any>("/imprest/history", { month }), enabled: !!month });
  const { data: rep } = useQuery({ queryKey: ["imprest-history", "report", year], queryFn: () => books.get<any>("/imprest/report", { year }) });
  const table = useMemo(() => {
    const rows: any[] = rep?.rows ?? [];
    const types = [...new Set(rows.map((r) => r.type))];
    const ms = [...new Set(rows.map((r) => r.month))].sort();
    const cell = (t: string, mo: string) => rows.filter((r) => r.type === t && r.month === mo).reduce((a, r) => a + Number(r.amount || 0), 0);
    const tot = (t: string) => ms.reduce((a, mo) => a + cell(t, mo), 0);
    return { types: types.sort((a, b) => tot(b) - tot(a)), ms, cell, tot };
  }, [rep]);
  if (!months.length) return <Notice title="No old sheets loaded">Finance loads the old IMPREST RETIREMENT CHART workbook in Setup › Old sheets. They are kept to view and report on, not posted.</Notice>;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1"><CardHeader className="pb-2"><CardTitle className="text-base">Months ({months.length})</CardTitle></CardHeader>
          <CardContent className="max-h-[28rem] overflow-y-auto p-0">
            {months.map((x) => (
              <button key={x.month} type="button" onClick={() => setMonth(x.month)} className={cn("flex w-full items-center justify-between border-b px-4 py-1.5 text-left text-sm hover:bg-muted/50", month === x.month && "bg-primary/10 font-semibold")}>
                <span>{x.sheet}</span><span className="text-xs">{naira(x.spent)} · {x.retirements} retired</span>
              </button>))}
          </CardContent></Card>
        <Card className="lg:col-span-2"><CardHeader className="pb-2"><CardTitle className="text-base">{m?.rows?.[0]?.sheet ?? month}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {!!m?.by_type?.length && <div className="flex flex-wrap gap-1.5">{m.by_type.slice(0, 10).map((t: any) => <Badge key={t.type} variant="outline">{t.type}: {naira(t.amount)}</Badge>)}</div>}
            <div className="max-h-[24rem] overflow-y-auto">
              <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1">Date</th><th>Details</th><th>Type</th><th className="text-right">Daily imprest</th><th className="text-right">Net balance</th><th className="text-right">Retirement</th></tr></thead>
                <tbody>{(m?.rows ?? []).map((r: any) => (
                  <tr key={r.id} className={cn("border-b last:border-0", r.retirement && "bg-green-500/5 font-medium")}><td className="whitespace-nowrap py-1 pr-2">{r.entry_date ? fmtDate(r.entry_date) : ""}</td><td className="pr-2">{r.description}</td><td className="pr-2 text-xs text-muted-foreground">{r.type_name}</td>
                    <td className="text-right">{r.amount ? naira(r.amount) : ""}</td><td className="text-right">{r.balance != null ? naira(r.balance) : ""}</td><td className="text-right">{r.retirement ? naira(r.retirement) : ""}</td></tr>))}</tbody></table>
            </div>
          </CardContent></Card>
      </div>
      <Card><CardHeader className="flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-base">Spent by type, month by month</CardTitle>
          <Input type="number" className="h-8 w-24" value={year} onChange={(e) => setYear(Number(e.target.value) || year)} /></CardHeader>
        <CardContent className="overflow-x-auto">
          {!table.ms.length ? <p className="text-sm text-muted-foreground">Nothing for {year}.</p> : (
            <table className="w-full text-xs"><thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-2">Type</th>{table.ms.map((mo) => <th key={mo} className="pr-2 text-right">{mo.slice(5)}</th>)}<th className="text-right">Year</th></tr></thead>
              <tbody>{table.types.map((t) => <tr key={t} className="border-b last:border-0"><td className="py-1 pr-2">{t}</td>{table.ms.map((mo) => <td key={mo} className="pr-2 text-right">{table.cell(t, mo) ? Math.round(table.cell(t, mo)).toLocaleString() : ""}</td>)}<td className="text-right font-semibold">{Math.round(table.tot(t)).toLocaleString()}</td></tr>)}</tbody></table>
          )}
        </CardContent></Card>
    </div>
  );
}

function StaffPick({ label, staff, value, onChange }: { label: string; staff: any[]; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState("");
  const found = text.trim().length >= 2 ? staff.filter((p) => String(p.name ?? "").toLowerCase().includes(text.trim().toLowerCase()) && !value.includes(p.id)).slice(0, 8) : [];
  return (
    <div className="space-y-1"><Label>{label}</Label>
      <div className="flex flex-wrap gap-1.5">{value.map((id) => <Badge key={id} variant="secondary" className="gap-1">{staff.find((p) => p.id === id)?.name ?? id}
        <button type="button" aria-label="Remove" onClick={() => onChange(value.filter((x) => x !== id))}><X className="h-3 w-3" /></button></Badge>)}</div>
      <div className="relative"><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a name to add" className="h-9" />
        {!!found.length && <div className="absolute z-20 mt-1 w-full rounded-md border bg-popover text-sm shadow">{found.map((p) => (
          <button key={p.id} type="button" className="block w-full px-3 py-1.5 text-left hover:bg-muted" onClick={() => { onChange([...value, p.id]); setText(""); }}>{p.name} <span className="text-xs text-muted-foreground">{(p.roles ?? []).join(", ")}</span></button>))}</div>}
      </div>
    </div>
  );
}

function Setup({ s }: { s: any }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const { data: o } = useQuery({ queryKey: ["imprest-options"], queryFn: () => books.get<any>("/imprest/options") });
  const imp = s.imprest;
  const [f, setF] = useState<any>(null);
  useEffect(() => {
    if (!o || f) return;
    const petty = o.bank_accounts.find((b: any) => b.kind === "PETTY_CASH");
    setF(imp ? { name: imp.name, bank_account_id: imp.bank_account_id, topup_from_id: imp.topup_from_id ?? "", float_amount: imp.float_amount, warn_below: imp.warn_below,
                 spend_limit: imp.spend_limit ?? "", custodians: imp.custodians ?? [], approvers: imp.approvers ?? [], start_date: String(imp.start_date).slice(0, 10) }
             : { name: "Hospital imprest", bank_account_id: petty?.id ?? "", topup_from_id: "", float_amount: 200000, warn_below: 20000, spend_limit: "",
                 custodians: [], approvers: [], start_date: today(), opening_amount: "", opening_from_id: "" });
  }, [o]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => books.post<any>("/imprest/setup", { ...f, float_amount: Number(f.float_amount), warn_below: Number(f.warn_below), spend_limit: f.spend_limit ? Number(f.spend_limit) : null,
      topup_from_id: f.topup_from_id || null, opening_amount: f.opening_amount ? Number(f.opening_amount) : null, opening_from_id: f.opening_from_id || null }),
    onSuccess: (r) => { toast({ title: r.created ? "The imprest is set up" : "Saved" }); refresh(); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  if (!o || !f) return <Loader2 className="h-4 w-4 animate-spin" />;
  const banks: any[] = o.bank_accounts;
  return (
    <div className="space-y-4">
      <Card className="border-primary/30 bg-primary/5"><CardContent className="space-y-1 py-4 text-sm">
        <p className="font-semibold">Setting up the imprest: what to do</p>
        <ol className="list-decimal space-y-0.5 pl-5">
          <li>Choose the <b>petty-cash account</b> the cash sits in (Royan: 1001 Petty cash) and the <b>float</b> (₦200,000). Raise the float here later if it is not enough.</li>
          <li>Name the <b>custodian</b> (the admin officer who keeps the cash and enters spends) and the <b>approver</b> (the MD). They see the imprest in My Workspace › Imprest, and Roy tells them when it needs them.</li>
          <li>Choose where top-ups <b>usually come from</b> (a bank, or the main cash). The approver can change it on each top-up.</li>
          <li>Pick the <b>first day</b> run in Roy and the <b>cash in the box</b> that day. If the opening balances already hold it, leave "from" empty: it is recorded, not posted again.</li>
          <li>Check the <b>spend types</b> below: each posts to its expense account. Add words so Roy suggests the type as the custodian types.</li>
          <li>Load the <b>old sheets</b> (the IMPREST RETIREMENT CHART workbook) to keep them as history. They are not posted.</li>
        </ol>
      </CardContent></Card>
      <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><Wallet className="h-4 w-4" /> The imprest</CardTitle></CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1"><Label>Name</Label><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="space-y-1"><Label>Petty-cash account (where the cash sits)</Label>
            <select className={sel} value={f.bank_account_id} onChange={(e) => setF({ ...f, bank_account_id: e.target.value })}>
              <option value="">Choose…</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.gl_code} {b.name} ({b.kind.toLowerCase().replace("_", " ")})</option>)}</select></div>
          <div className="space-y-1"><Label>Top-ups usually come from</Label>
            <select className={sel} value={f.topup_from_id} onChange={(e) => setF({ ...f, topup_from_id: e.target.value })}>
              <option value="">The approver chooses each time</option>{banks.filter((b) => b.id !== f.bank_account_id).map((b) => <option key={b.id} value={b.id}>{b.gl_code} {b.name}</option>)}</select></div>
          <div className="space-y-1"><Label>Float (₦)</Label><Input type="number" value={f.float_amount} onChange={(e) => setF({ ...f, float_amount: e.target.value })} /></div>
          <div className="space-y-1"><Label>Warn when the cash is below (₦)</Label><Input type="number" value={f.warn_below} onChange={(e) => setF({ ...f, warn_below: e.target.value })} /></div>
          <div className="space-y-1"><Label>Largest single spend (₦, optional)</Label><Input type="number" value={f.spend_limit} onChange={(e) => setF({ ...f, spend_limit: e.target.value })} placeholder="No limit" /></div>
          <StaffPick label="Custodian (keeps the cash, enters spends)" staff={o.staff} value={f.custodians} onChange={(v) => setF({ ...f, custodians: v })} />
          <StaffPick label="Approver (the MD)" staff={o.staff} value={f.approvers} onChange={(v) => setF({ ...f, approvers: v })} />
          <div className="space-y-1"><Label>First day run in Roy</Label><Input type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} />
            <p className="text-xs text-muted-foreground">Spends can be entered back to this day, so missed days can be caught up.</p></div>
          {!imp && (<>
            <div className="space-y-1"><Label>Cash in the box that day (₦)</Label><Input type="number" value={f.opening_amount} onChange={(e) => setF({ ...f, opening_amount: e.target.value })} /></div>
            <div className="space-y-1 md:col-span-2"><Label>It came from</Label>
              <select className={sel} value={f.opening_from_id} onChange={(e) => setF({ ...f, opening_from_id: e.target.value })}>
                <option value="">Already in the opening balances (record it, do not post it)</option>{banks.filter((b) => b.id !== f.bank_account_id).map((b) => <option key={b.id} value={b.id}>Moved from {b.gl_code} {b.name}</option>)}</select></div>
          </>)}
          <div className="md:col-span-3"><Button disabled={save.isPending || !f.bank_account_id || !f.custodians.length} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} {imp ? "Save changes" : "Set up the imprest"}</Button></div>
        </CardContent></Card>
      {imp && <Types s={s} accounts={o.expense_accounts} />}
      {imp && <OldSheets />}
    </div>
  );
}

function Types({ s, accounts }: { s: any; accounts: any[] }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [edit, setEdit] = useState<Record<string, any>>({});
  const [add, setAdd] = useState<any>({ name: "", account_id: "", keywords: "" });
  const save = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: any }) => id ? books.patch<any>(`/imprest/types/${id}`, body) : books.post<any>("/imprest/types", body),
    onSuccess: () => { toast({ title: "Saved" }); setEdit({}); setAdd({ name: "", account_id: "", keywords: "" }); refresh(); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const words = (v: string) => v.split(",").map((w) => w.trim()).filter(Boolean);
  return (
    <Card><CardHeader className="pb-2"><CardTitle className="text-base">Spend types (the drop-down) and their accounts</CardTitle></CardHeader>
      <CardContent className="space-y-2 overflow-x-auto">
        <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1">Type</th><th>Posts to</th><th>Words that suggest it</th><th>In use</th><th /></tr></thead>
          <tbody>{(s.types ?? []).map((t: any) => {
            const e = edit[t.id];
            return (
              <tr key={t.id} className={cn("border-b align-top last:border-0", !t.is_active && "text-muted-foreground")}>
                <td className="py-1.5 pr-2">{e ? <Input className="h-8" value={e.name} onChange={(x) => setEdit({ [t.id]: { ...e, name: x.target.value } })} /> : t.name}{t.is_refund && <span className="block text-xs text-muted-foreground">paid on Patient refunds</span>}</td>
                <td className="pr-2">{e ? <select className={sel} value={e.account_id} onChange={(x) => setEdit({ [t.id]: { ...e, account_id: x.target.value } })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
                  : t.account_code ? `${t.account_code} ${t.account_name}` : <span className="text-red-600">no account</span>}</td>
                <td className="pr-2 text-xs">{e ? <Input className="h-8" value={e.keywords} onChange={(x) => setEdit({ [t.id]: { ...e, keywords: x.target.value } })} /> : (t.keywords ?? []).join(", ")}</td>
                <td className="pr-2">{t.is_active ? "yes" : "no"}</td>
                <td className="whitespace-nowrap text-right">{e
                  ? <><Button size="sm" className="h-7 text-xs" onClick={() => save.mutate({ id: t.id, body: { name: e.name, account_id: e.account_id, keywords: words(e.keywords) } })}>Save</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEdit({})}>Cancel</Button></>
                  : <><Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEdit({ [t.id]: { name: t.name, account_id: t.account_id ?? "", keywords: (t.keywords ?? []).join(", ") } })}>Change</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => save.mutate({ id: t.id, body: { is_active: !t.is_active, keywords: t.keywords ?? [] } })}>{t.is_active ? "Stop using" : "Use again"}</Button></>}</td>
              </tr>);
          })}</tbody></table>
        <div className="grid gap-2 border-t pt-3 md:grid-cols-4">
          <Input className="h-9" placeholder="New type, e.g. Generator repairs" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
          <select className={sel} value={add.account_id} onChange={(e) => setAdd({ ...add, account_id: e.target.value })}><option value="">Its expense account…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
          <Input className="h-9" placeholder="Words, comma separated" value={add.keywords} onChange={(e) => setAdd({ ...add, keywords: e.target.value })} />
          <Button disabled={add.name.trim().length < 2 || !add.account_id || save.isPending} onClick={() => save.mutate({ body: { name: add.name, account_id: add.account_id, keywords: words(add.keywords) } })}>Add type</Button>
        </div>
      </CardContent></Card>
  );
}

function OldSheets() {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [file, setFile] = useState<File | null>(null);
  const up = useMutation({
    mutationFn: () => { const fd = new FormData(); fd.append("file", file as File); return books.upload<any>("/imprest/history/upload", fd); },
    onSuccess: (r) => { toast({ title: `Loaded ${r.months} months of old sheets`, description: `${r.spends.toLocaleString()} spends, ${r.from} to ${r.to}, ${naira(r.spent)} in all.` }); setFile(null); refresh(); },
    onError: (e: any) => toast({ title: "Not loaded", description: e.message, variant: "destructive" }),
  });
  return (
    <Card><CardHeader className="pb-2"><CardTitle className="text-base">Old sheets (history)</CardTitle></CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <p className="w-full text-xs text-muted-foreground">The IMPREST RETIREMENT CHART workbook, one sheet a month. Each spend gets its type from its words, for the reports. Loading it again replaces what was loaded before. Nothing is posted in the books.</p>
        <Input type="file" accept=".xlsx,.xlsm" className="h-9 max-w-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <Button className="gap-1.5" disabled={!file || up.isPending} onClick={() => up.mutate()}>{up.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Load the old sheets</Button>
      </CardContent></Card>
  );
}
