import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BookOpen, Loader2, ReceiptText, Wallet, ScanLine, Users, Timer, AlertTriangle } from "lucide-react";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { MODALITY_COLORS } from "@/components/radiology/radiology-shared";
import { brand } from "@/lib/identity";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10); };
const todayIso = () => new Date().toISOString().slice(0, 10);

function Kpi({ label, value, sub, icon, tone, onClick }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon: React.ReactNode; tone?: string; onClick?: () => void }) {
  const card = (
    <Card className={cn("h-full", onClick && "transition-colors hover:border-primary/40 hover:bg-muted/30")}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className={cn("text-2xl font-bold", tone)}>{value}</p>
            {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
          </div>
          <span className="text-muted-foreground">{icon}</span>
        </div>
      </CardContent>
    </Card>
  );
  return onClick
    ? <button type="button" onClick={onClick} className="text-left w-full" title={`Open — ${label}`}>{card}</button>
    : card;
}

/** Scancare's own dashboard: its studies, queue and turnaround, and its money (billed, collected, owed, books). */
export function ScancareDashboard() {
  const navigate = useNavigate();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIso());
  const [history, setHistory] = useState(false);
  const { data: d, isLoading } = useQuery({
    queryKey: ["scancare-overview", from, to, history],
    queryFn: () => api.hospital.radiology.scancareOverview({ date_from: from, date_to: to, include_history: history }),
    refetchInterval: 60_000,
  });
  if (isLoading || !d) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  const w = d.work ?? {}, qu = d.queue ?? {}, m = d.money ?? {};
  const maxMod = Math.max(1, ...(d.modalities ?? []).map((r: any) => Number(r.studies)));
  const payerTotal = (d.payers ?? []).reduce((n: number, p: any) => n + Number(p.revenue ?? 0), 0);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div><p className="text-xs text-muted-foreground">From</p><Input type="date" className="h-8 w-40" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><p className="text-xs text-muted-foreground">To</p><Input type="date" className="h-8 w-40" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <label className="flex items-center gap-1.5 pb-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} /> Include Hope history (study counts, to Jan 2026)
        </label>
        <div className="ml-auto flex gap-2">
          {/* Scancare's own Billing & cashier is a tab on this page — no separate button that jumps to the hospital's. */}
          {d.books && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => navigate("/finance/books?company=SCN")}><BookOpen className="h-3.5 w-3.5" /> {brand("Scancare Books")}</Button>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Studies" value={Number(w.studies ?? 0).toLocaleString()} icon={<ScanLine className="h-4 w-4" />}
          sub={`${Number(w.walk_ins ?? 0).toLocaleString()} walk-in · ${Number(w.referrals ?? 0).toLocaleString()} referred by ${brand("Royan")}${Number(w.lab_tests ?? 0) ? ` · plus ${Number(w.lab_tests).toLocaleString()} lab test${Number(w.lab_tests) === 1 ? "" : "s"} (${naira(w.lab_billed)})` : ""}`} />
        <Kpi label="Waiting / in progress now" value={`${qu.waiting ?? 0} / ${qu.in_progress ?? 0}`} icon={<Users className="h-4 w-4" />}
          sub={`${qu.stat_open ?? 0} STAT open · ${qu.over_24h ?? 0} waiting over 24h`} tone={(qu.over_24h ?? 0) > 0 ? "text-amber-600" : undefined} />
        <Kpi label="Average report time" value={w.avg_tat != null ? `${Math.round(Number(w.avg_tat))} min` : "—"} icon={<Timer className="h-4 w-4" />}
          sub={`${Number(w.reported ?? 0).toLocaleString()} reported · ${w.cancelled ?? 0} cancelled`} />
        <Kpi label="Not billed (last 30 days)" value={(d.unbilled ?? []).length} icon={<AlertTriangle className="h-4 w-4" />}
          sub={brand("studies with no Scancare bill")} tone={(d.unbilled ?? []).length ? "text-red-600" : undefined} />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Billed" value={naira(m.billed)} icon={<ReceiptText className="h-4 w-4" />} sub={`${m.bills ?? 0} bills · HMO ${naira(m.hmo)}`}
          onClick={d.books ? () => navigate("/finance/books/sales?company=SCN") : undefined} />
        <Kpi label="Collected" value={naira(m.collected)} icon={<Wallet className="h-4 w-4" />} sub="cash, card and transfer received" tone="text-green-700 dark:text-green-400"
          onClick={d.books ? () => navigate("/finance/books/banking?company=SCN") : undefined} />
        <Kpi label="Outstanding (all dates)" value={naira(m.outstanding)} icon={<Wallet className="h-4 w-4" />}
          sub={`${m.outstanding_bills ?? 0} bills awaiting payment`} tone={Number(m.outstanding) > 0 ? "text-red-600" : undefined}
          onClick={d.books ? () => navigate("/finance/books/sales?company=SCN") : undefined} />
        {d.books && <Kpi label={brand("In Scancare's books")} value={d.books?.live ? naira(d.books.revenue) : "not set up"} icon={<BookOpen className="h-4 w-4" />}
          sub={d.books?.live ? `revenue · expenses ${naira(d.books.expenses)}` : "Setup › Companies"}
          onClick={d.books ? () => navigate("/finance/books?company=SCN") : undefined} />}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Studies by modality</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {(d.modalities ?? []).length === 0 && <p className="text-xs text-muted-foreground">No studies in this period.</p>}
            {(d.modalities ?? []).map((r: any) => (
              <div key={r.modality} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <Badge variant="outline" className={cn("text-xs uppercase", MODALITY_COLORS[r.modality] ?? "")}>{r.modality}</Badge>
                  <span className="font-semibold">{Number(r.studies).toLocaleString()}{r.avg_tat != null ? ` · ${Math.round(Number(r.avg_tat))} min` : ""}</span>
                </div>
                <div className="h-1.5 rounded bg-muted"><div className="h-1.5 rounded bg-primary" style={{ width: `${(Number(r.studies) / maxMod) * 100}%` }} /></div>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Who pays</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {(d.payers ?? []).length === 0 && <p className="text-xs text-muted-foreground">{brand("No Scancare bills in this period.")}</p>}
            {(d.payers ?? []).map((p: any) => (
              <div key={p.payer} className="flex items-center justify-between text-sm">
                <span className="capitalize">{p.payer === "hmo" ? "HMO" : p.payer}</span>
                <span className="font-semibold">{naira(p.revenue)} <span className="text-xs font-normal text-muted-foreground">
                  {payerTotal ? `${Math.round((Number(p.revenue) / payerTotal) * 100)}%` : ""} · {p.bills} bills</span></span>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Top tests by revenue</CardTitle></CardHeader>
          <CardContent className="space-y-1.5">
            {(d.top_studies ?? []).length === 0 && <p className="text-xs text-muted-foreground">{brand("No Scancare bills in this period.")}</p>}
            {(d.top_studies ?? []).map((t: any) => (
              <div key={t.description} className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate">{t.description}</span>
                <span className="shrink-0 font-semibold">{naira(t.revenue)} <span className="font-normal text-muted-foreground">× {t.studies}</span></span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** Studies done or booked without a Scancare bill: walk-in clients and referrals the doctor has not sent to the cashier. */
export function ScancareToBill({ term = "" }: { term?: string }) {
  const [naming, setNaming] = useState<any | null>(null);        // ordered as just "X-RAY": say which one
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({ queryKey: ["scancare-overview", "unbilled"], queryFn: () => api.hospital.radiology.scancareOverview() });
  const bill = useMutation({
    mutationFn: (p: { id: number; catalog_id?: number; price?: number }) => api.hospital.radiology.billStudy(p.id, { catalog_id: p.catalog_id, price: p.price }),
    onSuccess: (r: any) => {
      setNaming(null);
      toast({ title: brand(`Scancare bill ${r?.bill?.bill_number ?? ""} raised`), description: `${naira(r?.bill?.patient_balance)} to pay at the cashier` });
      void qc.invalidateQueries({ queryKey: ["scancare-overview"] });
      void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
      if (r?.bill?.id) window.open(`#/hospital/billing/${r.bill.id}/invoice`, "_blank");
    },
    onError: (e: any) => toast({ title: "Could not bill the study", description: e.message, variant: "destructive" }),
  });
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const rows: any[] = (data?.unbilled ?? []).filter((o: any) => words.every((w) => `${o.patient_name} ${o.mrn} ${o.test_name}`.toLowerCase().includes(w)));
  return (
    <Card>
      <CardContent className="p-0">
        {naming && <NameStudy order={naming} busy={bill.isPending} onClose={() => setNaming(null)} onBill={(catalog_id, price) => bill.mutate({ id: naming.id, catalog_id, price })} />}
        {isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Came in</TableHead><TableHead>Client</TableHead><TableHead>Study</TableHead><TableHead>Source</TableHead><TableHead>Status</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 && <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">{words.length ? `No study waiting for “${term}”.` : brand("Every study in the last 30 days is on a Scancare bill.")}</TableCell></TableRow>}
              {rows.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="whitespace-nowrap text-xs">{o.ordered_at ? new Date(o.ordered_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : `#${o.id}`}</TableCell>
                  <TableCell className="text-sm">{o.patient_name ?? `ID ${o.patient_id}`}<span className="block font-mono text-xs text-muted-foreground"><Mrn v={o.mrn} /></span></TableCell>
                  <TableCell className="text-sm">{o.test_name ?? o.modality ?? "—"}{!Number(o.price) && <div className="text-xs text-amber-700 dark:text-amber-300">The order does not say which one</div>}</TableCell>
                  <TableCell className="text-xs">{o.encounter_id ? brand("Referred by Royan") : "Walk-in"}</TableCell>
                  <TableCell className="text-xs capitalize">{String(o.status ?? "").replace(/_/g, " ")}</TableCell>
                  <TableCell>
                    <Button size="sm" className="h-7 gap-1 text-xs" disabled={bill.isPending} onClick={() => (Number(o.price) ? bill.mutate({ id: o.id }) : setNaming(o))}>
                      <ReceiptText className="h-3 w-3" /> {Number(o.price) ? "Bill study" : "Choose and bill"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** An order that only says "X-RAY": the cashier picks the study that was done, so it is priced and named on the bill. */
function NameStudy({ order, busy, onClose, onBill }: { order: any; busy: boolean; onClose: () => void; onBill: (catalogId: number, price?: number) => void }) {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<any | null>(null);
  const [price, setPrice] = useState("");
  const { data, isLoading } = useQuery({ queryKey: ["scancare-price-page"], queryFn: () => api.hospital.radiology.scancarePricePage(), staleTime: 60_000 });
  const tidy = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const kind = tidy(order.modality || order.test_name);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const scans: any[] = (data?.rows ?? []).filter((r: any) => r.kind === "scan" && words.every((w) => r.name.toLowerCase().includes(w)));
  const same = scans.filter((r) => kind && (tidy(r.grp) === kind || tidy(r.name).includes(kind)));
  const rows = words.length || !same.length ? scans : same;
  const listed = (r: any) => Number(r.price || r.list_price || 0);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle className="text-base">Which study was it?</DialogTitle>
          <DialogDescription>{order.patient_name}: the order only says “{order.test_name ?? order.modality}”. The study you choose is named and priced on the bill.</DialogDescription></DialogHeader>
        <Input autoFocus placeholder="Search, e.g. chest, lumbar, knee" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-64 overflow-y-auto rounded-md border">
          {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin" /></div> : rows.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No study matches.</p>
            : rows.slice(0, 80).map((r) => (
              <button key={r.id} type="button" onClick={() => { setPick(r); setPrice(listed(r) ? String(listed(r)) : ""); }}
                className={cn("flex w-full justify-between gap-3 border-b px-3 py-2 text-left text-sm last:border-0 hover:bg-muted", pick?.id === r.id && "bg-primary/10 font-semibold")}>
                <span>{r.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{listed(r) ? naira(listed(r)) : "no price"}</span></button>))}
        </div>
        <DialogFooter className="items-center gap-2">
          {pick && <label className="mr-auto flex items-center gap-2 text-sm">Price ₦<Input type="number" min={1} className="h-9 w-32" value={price} onChange={(e) => setPrice(e.target.value)} /></label>}
          <Button disabled={!pick || !(Number(price) > 0) || busy} onClick={() => onBill(pick.id, Number(price) !== listed(pick) ? Number(price) : undefined)}>
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Bill it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
