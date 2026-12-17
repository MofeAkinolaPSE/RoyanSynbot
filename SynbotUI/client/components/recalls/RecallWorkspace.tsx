/**
 * Pharmacy recalls, one workspace used by Pharmacy Quality Control, Roy Books › Stock and the bill views
 * (services/pharmacy_recalls.py). Modelled on ACE's invoice-linked recalls:
 *  - open a recall from a batch, or search an invoice (hospital bill or Hope pharmacy sale), see its drug lines and
 *    recall the batch of the line in question;
 *  - the batch is frozen and every patient invoice that took it out is traced;
 *  - work the lines: contact status, add an invoice by hand, take one off, change quantity or price;
 *  - record a return: the patient's invoice is credited (bill reduction or refund, posted to the books; Hope invoices
 *    are listed for Finance) and the stock goes back into the frozen batch;
 *  - send stock back to the supplier, close the recall, or void it (releases the batch) if nothing has moved yet.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Ban, CheckCircle2, FileText, PackageX, Plus, Receipt, RotateCcw, Search, ShieldAlert, Truck, Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Dict = Record<string, any>;

export const RECALL_WORK_ROLES = ["admin", "ops", "pharmacist", "management", "quality_assurance", "finance"];

const N = (v: any) => Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
const M = (v: any) => `₦${Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const D = (v: any) => (v ? new Date(String(v).length <= 10 ? `${v}T00:00:00` : v).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const SEVERITY: Dict = { CLASS_I: "Class I · serious harm possible", CLASS_II: "Class II · temporary or reversible harm", CLASS_III: "Class III · unlikely to cause harm" };
const SOURCE: Dict = { MANUFACTURER: "Manufacturer", NAFDAC: "NAFDAC", SUPPLIER: "Supplier", INTERNAL: "Found here", PATIENT_COMPLAINT: "Patient complaint" };
const CONTACT: Dict = { TO_CONTACT: "To contact", CONTACTED: "Contacted", RETURNED: "Returned", UNREACHABLE: "Unreachable", NOT_NEEDED: "Not needed" };
const KIND: Dict = { BILL: "Hospital bill", HOPE: "Hope sale", NONE: "No invoice" };
const CREDIT: Dict = { REDUCTION: "Bill reduced", REFUND: "Refunded", TO_REFUND: "To refund (Finance)", TO_CREDIT: "To credit (Finance)", NONE: "No credit" };
const errMsg = (e: any) => e?.message || e?.detail || "Something went wrong";

const selectCls = "h-9 rounded-md border bg-background px-2 text-sm";

function useCanWork() {
  const { roles } = useAuth();
  return roles.some((r) => RECALL_WORK_ROLES.includes(r));
}

function Stat({ label, value, sub, tone, onClick }: { label: string; value: string; sub?: string; tone?: "danger" | "good" | "warn"; onClick?: () => void }) {
  return (
    <div onClick={onClick} className={cn("rounded-md border bg-background px-3 py-2", onClick && "cursor-pointer hover:bg-muted/50")}>
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={cn("text-sm font-semibold tabular-nums", tone === "danger" && "text-red-600", tone === "good" && "text-emerald-600", tone === "warn" && "text-amber-600")}>{value}</p>
      {sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const cls = status === "OPEN" ? "border-amber-400 text-amber-700 dark:text-amber-300" : status === "CLOSED" ? "border-emerald-400 text-emerald-700 dark:text-emerald-300" : "text-muted-foreground line-through";
  return <Badge variant="outline" className={cls}>{status === "OPEN" ? "Open" : status === "CLOSED" ? "Closed" : "Void"}</Badge>;
}

function useDebounced(v: string, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

// ─────────────────────────────────────────────────────────────────────────────
// The list
// ─────────────────────────────────────────────────────────────────────────────

/** Recalls list with the new-recall and recall panels; ?recall=<id> opens one, ?new=recall starts one. */
export function RecallsPanel() {
  const [params, setParams] = useSearchParams();
  const canWork = useCanWork();
  const [status, setStatus] = useState<string>("");
  const q = useQuery({ queryKey: ["recalls", status], queryFn: () => api.recalls.list(status || undefined) });
  const rows: Dict[] = q.data?.recalls ?? [];
  const recallId = params.get("recall");
  const isNew = params.get("new") === "recall";
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {[["", "All"], ["OPEN", "Open"], ["CLOSED", "Closed"], ["VOID", "Void"]].map(([v, l]) => (
          <Button key={v} size="sm" variant={status === v ? "default" : "outline"} onClick={() => setStatus(v)}>{l}</Button>
        ))}
        <div className="flex-1" />
        {canWork && <Button size="sm" data-tour-id="recall-open" onClick={() => setParam("new", "recall")}><Plus className="mr-1 h-4 w-4" />Open a recall</Button>}
      </div>
      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Recall</TableHead><TableHead>Drug · batch</TableHead><TableHead>Why</TableHead>
            <TableHead className="text-right">Patients</TableHead><TableHead className="text-right">To contact</TableHead>
            <TableHead className="text-right">Back / out</TableHead><TableHead className="text-right">Credited</TableHead><TableHead>Opened</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {q.isLoading && <TableRow><TableCell colSpan={8} className="py-6 text-center text-sm text-muted-foreground">Loading…</TableCell></TableRow>}
            {!q.isLoading && rows.length === 0 && (
              <TableRow><TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                No recalls{status ? ` ${status.toLowerCase()}` : ""}. Open one from a batch, or from the invoice a problem was reported on.
              </TableCell></TableRow>
            )}
            {rows.map((r) => (
              <TableRow key={r.id} className="cursor-pointer" onClick={() => setParam("recall", String(r.id))}>
                <TableCell><div className="font-mono text-xs">{r.recall_number}</div><div className="mt-0.5 flex gap-1"><StatusBadge status={r.status} />{r.severity === "CLASS_I" && <Badge variant="destructive">Class I</Badge>}</div></TableCell>
                <TableCell><div className="font-medium">{r.drug}</div><div className="font-mono text-xs text-muted-foreground">{r.batch_number}</div></TableCell>
                <TableCell className="max-w-xs truncate text-sm" title={r.reason}>{r.reason}</TableCell>
                <TableCell className="text-right tabular-nums">{N(r.patients)}</TableCell>
                <TableCell className={cn("text-right tabular-nums", r.status === "OPEN" && r.to_contact > 0 && "text-amber-600")}>{N(r.to_contact)}</TableCell>
                <TableCell className="text-right tabular-nums">{N(r.qty_returned)} / {N(r.qty_out)}</TableCell>
                <TableCell className="text-right tabular-nums">{M(r.credited)}</TableCell>
                <TableCell className="text-xs">{D(r.opened_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <NewRecallSheet open={isNew} onOpenChange={(o) => !o && setParam("new", null)}
        onOpened={(id) => { const p = new URLSearchParams(params); p.delete("new"); p.set("recall", String(id)); setParams(p, { replace: true }); }} />
      <RecallSheet id={recallId ? Number(recallId) : null} onClose={() => setParam("recall", null)} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Pickers: invoices and batches
// ─────────────────────────────────────────────────────────────────────────────

/** Search a hospital bill or Hope pharmacy sale, open it, and pick one of its drug lines. */
export function InvoicePicker({ onPick, pickLabel = "Recall this", hint }: { onPick: (invoice: Dict, line: Dict) => void; pickLabel?: string; hint?: string }) {
  const [term, setTerm] = useState("");
  const dq = useDebounced(term.trim());
  const [picked, setPicked] = useState<Dict | null>(null);
  const s = useQuery({ queryKey: ["recalls", "inv-search", dq], queryFn: () => api.recalls.searchInvoices(dq), enabled: dq.length >= 2 });
  if (picked) return <InvoiceView kind={picked.kind} id={picked.id} onBack={() => setPicked(null)} onPick={onPick} pickLabel={pickLabel} />;
  const rows: Dict[] = s.data?.invoices ?? [];
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input autoFocus className="pl-8" placeholder="Invoice number (RHB-…, SB-…), patient name, MRN or phone" value={term} onChange={(e) => setTerm(e.target.value)} />
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {dq.length >= 2 && (
        <div className="rounded-md border">
          <Table>
            <TableHeader><TableRow><TableHead>Invoice</TableHead><TableHead>Patient</TableHead><TableHead>Date</TableHead><TableHead className="text-right">Total</TableHead><TableHead className="text-right">Drug lines</TableHead></TableRow></TableHeader>
            <TableBody>
              {s.isFetching && rows.length === 0 && <TableRow><TableCell colSpan={5} className="py-4 text-center text-sm text-muted-foreground">Searching…</TableCell></TableRow>}
              {!s.isFetching && rows.length === 0 && <TableRow><TableCell colSpan={5} className="py-4 text-center text-sm text-muted-foreground">No bill or pharmacy sale matches “{dq}”.</TableCell></TableRow>}
              {rows.map((r) => (
                <TableRow key={`${r.kind}${r.id}`} className="cursor-pointer" onClick={() => setPicked(r)}>
                  <TableCell><div className="font-mono text-xs">{r.number || "—"}</div><div className="text-[11px] text-muted-foreground">{KIND[r.kind]}{r.payer ? ` · ${r.payer}` : ""}</div></TableCell>
                  <TableCell><div className="text-sm">{r.patient}</div><div className="font-mono text-[11px] text-muted-foreground"><Mrn v={r.mrn} /></div></TableCell>
                  <TableCell className="text-xs">{D(r.date)}</TableCell>
                  <TableCell className="text-right tabular-nums">{M(r.total)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.drug_lines}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

/** One invoice: who, when, what was paid, its drug lines (with batch) and any recalls on it. */
export function InvoiceView({ kind, id, onBack, onPick, pickLabel }: { kind: string; id: string; onBack?: () => void; onPick?: (invoice: Dict, line: Dict) => void; pickLabel?: string }) {
  const q = useQuery({ queryKey: ["recalls", "invoice", kind, id], queryFn: () => api.recalls.invoice(kind, id) });
  const inv: Dict = q.data?.invoice ?? {};
  const lines: Dict[] = q.data?.lines ?? [];
  const recalls: Dict[] = q.data?.recalls ?? [];
  return (
    <div className="space-y-3">
      {onBack && <Button size="sm" variant="ghost" className="-ml-2" onClick={onBack}><ArrowLeft className="mr-1 h-4 w-4" />Back to the search</Button>}
      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading the invoice…</p> : q.isError ? <p className="text-sm text-red-600">{errMsg(q.error)}</p> : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label={KIND[kind]} value={inv.number || "—"} sub={D(inv.date)} />
            <Stat label="Patient" value={inv.patient || "—"} sub={[inv.mrn, inv.phone].filter(Boolean).join(" · ")} />
            <Stat label="Total" value={M(inv.total)} sub={inv.payer ? `${inv.payer}` : inv.entity ?? undefined} />
            <Stat label={kind === "HOPE" ? "Paid / owing" : "Paid"} value={M(inv.paid)} sub={kind === "HOPE" ? `${M(inv.outstanding)} owing` : inv.status} />
          </div>
          {inv.approximate && <p className="text-xs text-amber-700 dark:text-amber-300">The patient had several pharmacy sales that day and none matched this total exactly, so every drug they received that day is listed.</p>}
          <div className="rounded-md border">
            <Table>
              <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Price</TableHead><TableHead>Recall</TableHead>{onPick && <TableHead />}</TableRow></TableHeader>
              <TableBody>
                {lines.length === 0 && <TableRow><TableCell colSpan={6} className="py-4 text-center text-sm text-muted-foreground">No drug lines on this invoice.</TableCell></TableRow>}
                {lines.map((l, i) => (
                  <TableRow key={`${l.dispensing_id ?? "x"}-${i}`}>
                    <TableCell className="font-medium">{l.drug}</TableCell>
                    <TableCell className="font-mono text-xs">{l.batch_number || "—"}{l.batch_status && l.batch_status !== "AVAILABLE" && <Badge variant="outline" className="ml-1 border-red-300 text-[10px] text-red-600">frozen</Badge>}</TableCell>
                    <TableCell className="text-right tabular-nums">{N(l.quantity)}</TableCell>
                    <TableCell className="text-right tabular-nums">{M(l.unit_price)}</TableCell>
                    <TableCell className="text-xs">{l.recall ? <Link className="text-primary hover:underline" to={`/quality-control?tab=recalls&recall=${l.recall.id}`}>{l.recall.number}{l.recall.batch_only ? " (batch)" : ""}</Link> : "—"}</TableCell>
                    {onPick && <TableCell className="text-right"><Button size="sm" variant="outline" disabled={!l.dispensing_id} onClick={() => onPick(inv, l)}>{pickLabel}</Button></TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {recalls.length > 0 && <InvoiceRecallList recalls={recalls} />}
        </>
      )}
    </div>
  );
}

function InvoiceRecallList({ recalls }: { recalls: Dict[] }) {
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50/60 p-3 text-sm dark:bg-amber-950/30">
      <p className="mb-1 flex items-center gap-1 font-medium"><ShieldAlert className="h-4 w-4 text-amber-600" />Recalls on this invoice</p>
      {recalls.map((r) => (
        <div key={r.line_id} className="flex flex-wrap items-center gap-2 py-0.5 text-xs">
          <Link className="font-mono text-primary hover:underline" to={`/quality-control?tab=recalls&recall=${r.recall_id}`}>{r.recall_number}</Link>
          <StatusBadge status={r.status} />
          <span>{r.drug} · {r.batch_number}</span>
          <span className="text-muted-foreground">{N(r.quantity_returned)} of {N(r.quantity_out)} back{r.credit_amount ? ` · ${M(r.credit_amount)} ${CREDIT[r.credit_kind] ?? ""}` : ""}{r.excluded ? " · taken off the recall" : ` · ${CONTACT[r.contact_status]}`}</span>
        </div>
      ))}
    </div>
  );
}

/** "Recalls on this invoice" for a bill view; renders nothing when there are none. */
export function InvoiceRecalls({ kind, id }: { kind: "BILL" | "HOPE"; id: string | number | null | undefined }) {
  const q = useQuery({ queryKey: ["recalls", "for-invoice", kind, String(id)], queryFn: () => api.recalls.forInvoice(kind, String(id)), enabled: !!id });
  const recalls: Dict[] = q.data?.recalls ?? [];
  if (!recalls.length) return null;
  return <InvoiceRecallList recalls={recalls} />;
}

function BatchPicker({ onPick }: { onPick: (b: Dict) => void }) {
  const [term, setTerm] = useState("");
  const dq = useDebounced(term.trim());
  const s = useQuery({ queryKey: ["recalls", "batch-search", dq], queryFn: () => api.recalls.searchBatches(dq), enabled: dq.length >= 2 });
  const rows: Dict[] = s.data?.batches ?? [];
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input autoFocus className="pl-8" placeholder="Batch number or drug name" value={term} onChange={(e) => setTerm(e.target.value)} />
      </div>
      {dq.length >= 2 && (
        <div className="rounded-md border">
          <Table>
            <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead>Delivered</TableHead><TableHead>Expires</TableHead><TableHead className="text-right">On hand</TableHead><TableHead className="text-right">Dispensings</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {s.isFetching && rows.length === 0 && <TableRow><TableCell colSpan={7} className="py-4 text-center text-sm text-muted-foreground">Searching…</TableCell></TableRow>}
              {!s.isFetching && rows.length === 0 && <TableRow><TableCell colSpan={7} className="py-4 text-center text-sm text-muted-foreground">No batch matches “{dq}”.</TableCell></TableRow>}
              {rows.map((b) => (
                <TableRow key={b.id}>
                  <TableCell className="font-medium">{b.drug}</TableCell>
                  <TableCell>
                    <div className="font-mono text-xs">{b.batch_number}</div>
                    <div className="text-[11px] text-muted-foreground">{b.shelf ? `Shelf record for code ${b.code}` : b.grn ? `${b.grn}` : b.supplier ?? ""}</div>
                  </TableCell>
                  <TableCell className="text-xs">{D(b.received_at)}</TableCell>
                  <TableCell className="text-xs">{D(b.expiry_date)}</TableCell>
                  <TableCell className="text-right tabular-nums">{N(b.quantity_on_hand)}</TableCell>
                  <TableCell className="text-right tabular-nums" title={`From ${D(b.trace_from)} to ${b.trace_to ? D(b.trace_to) : "today"}`}>{N(b.dispensings)}</TableCell>
                  <TableCell className="text-right">
                    {b.open_recall_id ? <Link className="text-xs text-primary hover:underline" to={`/quality-control?tab=recalls&recall=${b.open_recall_id}`}>Under recall</Link>
                      : <Button size="sm" variant="outline" onClick={() => onPick(b)}>Recall this</Button>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Hope recorded one batch code per drug (e.g. M01) and reused it on every delivery. Each delivery is listed with its GRN; the shelf record holds the stock of all of them. Recalling the shelf record recalls its latest delivery.</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Opening a recall
// ─────────────────────────────────────────────────────────────────────────────

export function NewRecallSheet({ open, onOpenChange, onOpened, prefill }: {
  open: boolean; onOpenChange: (o: boolean) => void; onOpened: (id: number) => void;
  prefill?: { batch_id?: number; dispensing_id?: number; incident_id?: string; reason?: string; label?: string };
}) {
  const qc = useQueryClient();
  const [from, setFrom] = useState<"invoice" | "batch">("invoice");
  const [target, setTarget] = useState<Dict | null>(null);
  const [reason, setReason] = useState("");
  const [source, setSource] = useState("INTERNAL");
  const [severity, setSeverity] = useState("CLASS_II");
  const [notes, setNotes] = useState("");
  useEffect(() => {
    if (!open) return;
    setTarget(prefill && (prefill.batch_id || prefill.dispensing_id) ? { kind: "prefill", label: prefill.label ?? "The batch from the incident", ...prefill } : null);
    setReason(prefill?.reason ?? ""); setNotes(""); setSource(prefill?.incident_id ? "INTERNAL" : "INTERNAL"); setSeverity("CLASS_II");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- reset when the sheet opens, not on every new prefill object
  const m = useMutation({
    mutationFn: () => api.recalls.open({
      reason, source, severity, notes,
      batch_id: target?.batch_id, dispensing_id: target?.dispensing_id, incident_id: prefill?.incident_id,
      started_from: target?.started_from,
    }),
    onSuccess: (r: Dict) => {
      toast.success(`${r.recall.recall_number} opened: batch frozen, ${r.totals.lines} patient invoice(s) traced`);
      qc.invalidateQueries({ queryKey: ["recalls"] }); qc.invalidateQueries({ queryKey: ["quality"] });
      onOpened(r.recall.id);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <DetailSheet open={open} onOpenChange={onOpenChange} size="wide" icon={ShieldAlert} title="Open a recall"
      description="Find the invoice the problem was reported on, or the batch itself. The batch is frozen at once so it can't be dispensed, and every patient who received it is traced to their invoice.">
      {!target ? (
        <Tabs value={from} onValueChange={(v) => setFrom(v as any)}>
          <TabsList><TabsTrigger value="invoice"><Receipt className="mr-1 h-4 w-4" />From an invoice</TabsTrigger><TabsTrigger value="batch"><PackageX className="mr-1 h-4 w-4" />From a batch</TabsTrigger></TabsList>
          <TabsContent value="invoice" className="mt-3">
            <InvoicePicker hint="Open the bill or pharmacy sale, then pick the drug line that is being recalled."
              onPick={(inv, l) => setTarget({ kind: "line", dispensing_id: l.dispensing_id, started_from: `${inv.kind.toLowerCase()}:${inv.number}`,
                label: `${l.drug} · batch ${l.batch_number ?? "—"}`, sub: `From ${inv.number} (${inv.patient}, ${D(inv.date)})` })} />
          </TabsContent>
          <TabsContent value="batch" className="mt-3">
            <BatchPicker onPick={(b) => setTarget({ kind: "batch", batch_id: b.id, started_from: "batch", label: `${b.drug} · batch ${b.batch_number}`,
              sub: `${b.grn ? b.grn + " · " : ""}delivered ${D(b.received_at)} · ${N(b.dispensings)} dispensings to trace` })} />
          </TabsContent>
        </Tabs>
      ) : (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-2 rounded-md border bg-muted/30 p-3">
            <div><p className="font-medium">{target.label}</p>{target.sub && <p className="text-xs text-muted-foreground">{target.sub}</p>}</div>
            {target.kind !== "prefill" && <Button size="sm" variant="ghost" onClick={() => setTarget(null)}>Change</Button>}
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium">Why is it being recalled?</label>
            <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. NAFDAC alert: tablets discoloured, lot withdrawn by the manufacturer" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-sm font-medium">Who raised it</label>
              <select className={cn(selectCls, "w-full")} value={source} onChange={(e) => setSource(e.target.value)}>
                {Object.entries(SOURCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium">Severity</label>
              <select className={cn(selectCls, "w-full")} value={severity} onChange={(e) => setSeverity(e.target.value)}>
                {Object.entries(SEVERITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          </div>
          {severity === "CLASS_I" && <p className="text-xs text-red-600">Class I alerts doctors and nurses as well as pharmacy, quality and admin.</p>}
          <div className="space-y-1">
            <label className="text-sm font-medium">Notes <span className="font-normal text-muted-foreground">(optional)</span></label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Reference of the alert, who told us, what has been done on the shelf" />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={reason.trim().length < 5 || m.isPending} onClick={() => m.mutate()}><ShieldAlert className="mr-1 h-4 w-4" />{m.isPending ? "Opening…" : "Freeze the batch and trace"}</Button>
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// One recall
// ─────────────────────────────────────────────────────────────────────────────

type Mode = null | "add" | "supplier" | "close" | "void" | "window";

export function RecallSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canWork = useCanWork();
  const q = useQuery({ queryKey: ["recalls", "one", id], queryFn: () => api.recalls.get(id!), enabled: !!id });
  const d: Dict = q.data ?? {};
  const r: Dict = d.recall ?? {};
  const t: Dict = d.totals ?? {};
  const sc: Dict = d.scope ?? {};
  const open = r.status === "OPEN";
  const [mode, setMode] = useState<Mode>(null);
  const [filter, setFilter] = useState<string>("ALL");
  const [term, setTerm] = useState("");
  const [shown, setShown] = useState(100);
  const [invoice, setInvoice] = useState<Dict | null>(null);
  useEffect(() => { setMode(null); setFilter("ALL"); setTerm(""); setShown(100); }, [id]);
  const refresh = (res?: Dict) => {
    if (res?.recall) qc.setQueryData(["recalls", "one", id], res);
    qc.invalidateQueries({ queryKey: ["recalls"] }); qc.invalidateQueries({ queryKey: ["quality"] });
  };

  const lines: Dict[] = d.lines ?? [];
  const filtered = useMemo(() => {
    const s = term.trim().toLowerCase();
    return lines.filter((l) => (filter === "ALL" ? !l.excluded : filter === "OFF" ? l.excluded : !l.excluded && l.contact_status === filter)
      && (!s || [l.patient, l.mrn, l.invoice_number, l.phone].some((v) => String(v ?? "").toLowerCase().includes(s))));
  }, [lines, filter, term]);

  return (
    <DetailSheet open={!!id} onOpenChange={(o) => !o && onClose()} size="wide" icon={ShieldAlert}
      title={r.recall_number ? `${r.recall_number} · ${r.drug ?? ""}` : "Recall"}
      description={r.recall_number ? `Batch ${r.batch_number}${sc.grn ? ` · ${sc.grn}` : ""}${sc.supplier ? ` · ${sc.supplier}` : ""} · ${SOURCE[r.source] ?? r.source} · ${SEVERITY[r.severity] ?? r.severity}` : undefined}>
      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : q.isError ? <p className="text-sm text-red-600">{errMsg(q.error)}</p> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={r.status} />
            {r.batch_status === "RECALLED" && <Badge variant="outline" className="border-red-300 text-red-600">Batch frozen</Badge>}
            <span className="text-sm">{r.reason}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            <Stat label="Patients" value={N(t.patients)} sub={`${N(t.lines)} invoices`} />
            <Stat label="To contact" value={N(t.by_status?.TO_CONTACT ?? 0)} tone={open && t.by_status?.TO_CONTACT ? "warn" : undefined} sub={`${N(t.by_status?.CONTACTED ?? 0)} contacted`} onClick={() => setFilter("TO_CONTACT")} />
            <Stat label="Units out" value={N(t.qty_out)} sub={`${M(t.value_out)} as sold`} />
            <Stat label="Units back" value={N(t.qty_returned)} tone={t.qty_returned ? "good" : undefined} sub={`${N(t.by_status?.RETURNED ?? 0)} patients`} onClick={() => setFilter("RETURNED")} />
            <Stat label="Credited on bills" value={M(t.credited)} sub="reduced or refunded" />
            <Stat label="For Finance to refund" value={M(t.to_refund)} tone={t.to_refund ? "warn" : undefined} sub="Hope invoices" />
            <Stat label="Held under recall" value={N(t.on_hand)} sub={`${N(t.supplier_returned)} back to supplier`} />
          </div>

          {sc && sc.exact === false && (
            <div className="rounded-md border border-amber-300 bg-amber-50/60 p-3 text-xs dark:bg-amber-950/30">
              <p className="flex items-center gap-1 font-medium"><AlertTriangle className="h-3.5 w-3.5 text-amber-600" />Traced from Hope's records: an estimate</p>
              <p className="mt-1">Hope recorded the drug's batch code ({sc.code}), not which delivery each dispensing came from. This recall covers dispensings of code {sc.code} from {D(r.trace_from)} (this delivery arrived) to {r.trace_to ? D(r.trace_to) : "today"}{r.trace_to ? " (the next delivery)" : ""}.
                {Number(t.qty_out) > Number(r.quantity_received || 0) && ` ${N(t.qty_out)} units went out against ${N(r.quantity_received)} delivered, so some came from earlier deliveries of the same code.`} Take off any invoice you can rule out, or widen the dates.</p>
              {r.shelf_batch_number && <p className="mt-1">The shelf record for code {sc.code} ({N(r.shelf_on_hand)} units) is frozen {open ? "until this recall closes" : r.shelf_status === "AVAILABLE" ? "no longer (released when the recall closed)" : ""}: check the lot printed on the packs before anything is dispensed.</p>}
            </div>
          )}

          {(d.incident || r.incident_id) ? (
            <p className="text-xs">Medication incident: <Link className="text-primary hover:underline" to={`/hospital/quality?incident=${d.incident?.id ?? r.incident_id}`}>{d.incident?.description?.slice(0, 90) ?? "open the incident"}</Link>{d.incident && <span className="text-muted-foreground"> · {d.incident.severity} · {String(d.incident.status).replace(/_/g, " ")}</span>}</p>
          ) : null}

          {open && canWork && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={mode === "add" ? "default" : "outline"} onClick={() => setMode(mode === "add" ? null : "add")}><Plus className="mr-1 h-4 w-4" />Add an invoice</Button>
              <Button size="sm" variant={mode === "supplier" ? "default" : "outline"} onClick={() => setMode(mode === "supplier" ? null : "supplier")}><Truck className="mr-1 h-4 w-4" />Return to supplier</Button>
              {sc.exact === false && <Button size="sm" variant={mode === "window" ? "default" : "outline"} onClick={() => setMode(mode === "window" ? null : "window")}><RotateCcw className="mr-1 h-4 w-4" />Widen the dates</Button>}
              <div className="flex-1" />
              <Button size="sm" variant={mode === "close" ? "default" : "outline"} onClick={() => setMode(mode === "close" ? null : "close")}><CheckCircle2 className="mr-1 h-4 w-4" />Close</Button>
              <Button size="sm" variant={mode === "void" ? "destructive" : "outline"} onClick={() => setMode(mode === "void" ? null : "void")}><Ban className="mr-1 h-4 w-4" />Void</Button>
            </div>
          )}
          {mode === "add" && <AddInvoice recallId={r.id} onDone={(res) => { refresh(res); setMode(null); }} />}
          {mode === "supplier" && <SupplierReturn recall={r} held={t.on_hand} onDone={(res) => { refresh(res); setMode(null); }} />}
          {mode === "window" && <WindowForm recall={r} onDone={(res) => { refresh(res); setMode(null); }} />}
          {mode === "close" && <CloseForm recall={r} waiting={t.by_status?.TO_CONTACT ?? 0} onDone={(res) => { refresh(res); setMode(null); }} />}
          {mode === "void" && <VoidForm recall={r} onDone={(res) => { refresh(res); setMode(null); }} />}

          <div className="flex flex-wrap items-center gap-2">
            {[["ALL", "All", t.lines], ["TO_CONTACT", "To contact", t.by_status?.TO_CONTACT], ["CONTACTED", "Contacted", t.by_status?.CONTACTED],
              ["RETURNED", "Returned", t.by_status?.RETURNED], ["UNREACHABLE", "Unreachable", t.by_status?.UNREACHABLE], ["OFF", "Taken off", t.excluded]].map(([k, l, n]) => (
              <Button key={k as string} size="sm" variant={filter === k ? "default" : "outline"} onClick={() => { setFilter(k as string); setShown(100); }}>{l as string} <span className="ml-1 tabular-nums opacity-70">{N(n ?? 0)}</span></Button>
            ))}
            <div className="relative ml-auto">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="h-9 w-64 pl-8" placeholder="Patient, MRN, invoice, phone" value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
          </div>
          <div className="rounded-md border">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Patient</TableHead><TableHead>Invoice</TableHead><TableHead className="text-right">Out</TableHead><TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Back</TableHead><TableHead className="text-right">Credit</TableHead><TableHead>Contact</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {filtered.length === 0 && <TableRow><TableCell colSpan={8} className="py-6 text-center text-sm text-muted-foreground">No invoices here.</TableCell></TableRow>}
                {filtered.slice(0, shown).map((l) => (
                  <LineRow key={l.id} line={l} editable={open && canWork} onChanged={refresh}
                    onPatient={() => l.mrn && navigate(`/hospital/patients/${encodeURIComponent(l.mrn)}`)}
                    onInvoice={() => l.invoice_kind !== "NONE" && setInvoice({ kind: l.invoice_kind, id: l.invoice_id })} />
                ))}
              </TableBody>
            </Table>
          </div>
          {filtered.length > shown && <Button size="sm" variant="ghost" onClick={() => setShown(shown + 200)}>Show more ({N(filtered.length - shown)} left)</Button>}
          {d.lines_more && <p className="text-xs text-muted-foreground">Showing the first 3,000 invoices.</p>}

          {(d.supplier_returns ?? []).length > 0 && (
            <div>
              <p className="mb-1 text-sm font-medium">Back to the supplier</p>
              <div className="rounded-md border">
                <Table>
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Supplier</TableHead><TableHead>Against</TableHead><TableHead className="text-right">Units</TableHead><TableHead className="text-right">At cost</TableHead><TableHead>Note</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {d.supplier_returns.map((s: Dict) => (
                      <TableRow key={s.id}><TableCell className="text-xs">{D(s.created_at)}</TableCell><TableCell>{s.supplier_name ?? "—"}</TableCell><TableCell className="font-mono text-xs">{s.reference ?? "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{N(s.quantity)}</TableCell><TableCell className="text-right tabular-nums">{M(Number(s.quantity) * Number(s.unit_cost ?? 0))}</TableCell><TableCell className="text-xs">{s.note ?? ""}</TableCell></TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Finance is told to raise a debit note against the supplier's invoice.</p>
            </div>
          )}

          <div className="space-y-0.5 border-t pt-3 text-xs text-muted-foreground">
            <p>Opened {D(r.opened_at)}{r.started_from && r.started_from !== "batch" ? ` from ${r.started_from.replace(/^\w+:/, "")}` : " from the batch"}.</p>
            {r.closed_at && <p>Closed {D(r.closed_at)}.</p>}
            {r.voided_at && <p>Voided {D(r.voided_at)}: {r.void_reason}</p>}
            {r.notes && <p className="whitespace-pre-line">{r.notes}</p>}
          </div>
        </>
      )}
      <DetailSheet open={!!invoice} onOpenChange={(o) => !o && setInvoice(null)} size="wide" icon={FileText} title="Invoice">
        {invoice && <InvoiceView kind={invoice.kind} id={invoice.id} />}
      </DetailSheet>
    </DetailSheet>
  );
}

function LineRow({ line: l, editable, onChanged, onPatient, onInvoice }: { line: Dict; editable: boolean; onChanged: (r: Dict) => void; onPatient: () => void; onInvoice: () => void }) {
  const [open, setOpen] = useState<null | "return" | "off" | "edit">(null);
  const upd = useMutation({ mutationFn: (p: Dict) => api.recalls.updateLine(l.id, p), onSuccess: (r) => { onChanged(r); setOpen(null); }, onError: (e) => toast.error(errMsg(e)) });
  const left = Number(l.quantity_out) - Number(l.quantity_returned);
  return (
    <>
      <TableRow className={cn(l.excluded && "opacity-60")}>
        <TableCell>
          <button className="text-left text-sm font-medium hover:underline" onClick={onPatient}>{l.patient || "—"}</button>
          <div className="text-[11px] text-muted-foreground">{[l.mrn, l.phone].filter(Boolean).join(" · ")}{l.added_by_hand && " · added by hand"}</div>
        </TableCell>
        <TableCell>
          {l.invoice_kind === "NONE" ? <span className="text-xs text-muted-foreground">No invoice found</span>
            : <button className="font-mono text-xs text-primary hover:underline" onClick={onInvoice}>{l.invoice_number || "—"}</button>}
          <div className="text-[11px] text-muted-foreground">{KIND[l.invoice_kind]} · {D(l.invoice_date || l.dispensed_at)}</div>
        </TableCell>
        <TableCell className="text-right tabular-nums">{N(l.quantity_out)}</TableCell>
        <TableCell className="text-right tabular-nums">{M(l.unit_price)}</TableCell>
        <TableCell className="text-right tabular-nums">{N(l.quantity_returned)}</TableCell>
        <TableCell className="text-right"><div className="tabular-nums">{l.credit_amount ? M(l.credit_amount) : "—"}</div>{l.credit_kind && l.credit_amount > 0 && <div className="text-[10px] text-muted-foreground">{CREDIT[l.credit_kind]}</div>}</TableCell>
        <TableCell>
          {l.excluded ? <span className="text-xs text-muted-foreground" title={l.exclude_reason}>Taken off: {l.exclude_reason}</span>
            : editable ? (
              <select className={cn(selectCls, "h-8 text-xs")} value={l.contact_status} disabled={upd.isPending} onChange={(e) => upd.mutate({ contact_status: e.target.value })}>
                {Object.entries(CONTACT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            ) : <span className="text-xs">{CONTACT[l.contact_status]}</span>}
        </TableCell>
        <TableCell className="whitespace-nowrap text-right">
          {editable && !l.excluded && left > 0 && <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setOpen(open === "return" ? null : "return")}><Undo2 className="mr-1 h-3 w-3" />Return</Button>}
          {editable && !l.excluded && Number(l.quantity_returned) === 0 && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(open === "edit" ? null : "edit")}>Edit</Button>}
          {editable && !l.excluded && Number(l.quantity_returned) === 0 && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(open === "off" ? null : "off")}>Take off</Button>}
          {editable && l.excluded && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={upd.isPending} onClick={() => upd.mutate({ excluded: false })}>Put back</Button>}
        </TableCell>
      </TableRow>
      {open && (
        <TableRow className="bg-muted/30 hover:bg-muted/30">
          <TableCell colSpan={8}>
            {open === "return" && <ReturnForm line={l} left={left} onDone={(r) => { onChanged(r); setOpen(null); }} />}
            {open === "off" && <OffForm pending={upd.isPending} onSave={(why) => upd.mutate({ excluded: true, exclude_reason: why })} />}
            {open === "edit" && <EditForm line={l} pending={upd.isPending} onSave={(p) => upd.mutate(p)} />}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

function ReturnForm({ line: l, left, onDone }: { line: Dict; left: number; onDone: (r: Dict) => void }) {
  const [qty, setQty] = useState(String(left));
  const [credit, setCredit] = useState("AUTO");
  const [note, setNote] = useState("");
  const amount = Number(qty || 0) * Number(l.unit_price || 0);
  const m = useMutation({ mutationFn: () => api.recalls.recordReturn(l.id, { quantity: Number(qty), credit, note }),
    onSuccess: (r) => { toast.success(`Return recorded${credit !== "NONE" && amount ? `: ${M(amount)} credited` : ""}`); onDone(r); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1"><label className="text-xs font-medium">Units back</label><Input className="h-8 w-24" type="number" min={0} max={left} value={qty} onChange={(e) => setQty(e.target.value)} /></div>
      <div className="space-y-1">
        <label className="text-xs font-medium">Credit the patient</label>
        <select className={cn(selectCls, "h-8 text-xs")} value={credit} onChange={(e) => setCredit(e.target.value)}>
          {l.invoice_kind === "BILL" ? (<>
            <option value="AUTO">Reduce what they owe, refund the rest</option><option value="REDUCTION">Reduce the bill</option><option value="REFUND">Refund what they paid</option><option value="NONE">No credit</option>
          </>) : l.invoice_kind === "HOPE" ? (<>
            <option value="AUTO">List for Finance to refund</option><option value="NONE">No credit</option>
          </>) : <option value="NONE">No invoice to credit</option>}
        </select>
      </div>
      <div className="min-w-[200px] flex-1 space-y-1"><label className="text-xs font-medium">Note</label><Input className="h-8" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Condition of the packs, who brought them" /></div>
      <div className="text-xs text-muted-foreground">{credit !== "NONE" && l.invoice_kind !== "NONE" ? `${M(amount)} at ${M(l.unit_price)} each` : "Stock only"}<br />Units go back into the frozen batch.</div>
      <Button size="sm" disabled={!(Number(qty) > 0 && Number(qty) <= left) || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Record the return"}</Button>
    </div>
  );
}

function OffForm({ pending, onSave }: { pending: boolean; onSave: (why: string) => void }) {
  const [why, setWhy] = useState("");
  return (
    <div className="flex items-end gap-2">
      <div className="flex-1 space-y-1"><label className="text-xs font-medium">Why is this invoice not part of the recall?</label><Input className="h-8" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Pack lot checked: different lot number" /></div>
      <Button size="sm" variant="outline" disabled={why.trim().length < 3 || pending} onClick={() => onSave(why)}>Take it off</Button>
    </div>
  );
}

function EditForm({ line: l, pending, onSave }: { line: Dict; pending: boolean; onSave: (p: Dict) => void }) {
  const [qty, setQty] = useState(String(l.quantity_out ?? ""));
  const [price, setPrice] = useState(String(l.unit_price ?? ""));
  const [notes, setNotes] = useState(l.notes ?? "");
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1"><label className="text-xs font-medium">Units out</label><Input className="h-8 w-24" type="number" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
      <div className="space-y-1"><label className="text-xs font-medium">Price each</label><Input className="h-8 w-28" type="number" value={price} onChange={(e) => setPrice(e.target.value)} /></div>
      <div className="min-w-[200px] flex-1 space-y-1"><label className="text-xs font-medium">Notes</label><Input className="h-8" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <Button size="sm" disabled={pending} onClick={() => onSave({ quantity_out: Number(qty), unit_price: Number(price), notes })}>Save</Button>
    </div>
  );
}

function AddInvoice({ recallId, onDone }: { recallId: number; onDone: (r: Dict) => void }) {
  const m = useMutation({
    mutationFn: ({ inv, l }: { inv: Dict; l: Dict }) => api.recalls.addLine(recallId, { invoice_kind: inv.kind, invoice_id: inv.id, dispensing_ids: [l.dispensing_id], bill_item_id: l.bill_item_id }),
    onSuccess: (r) => { toast.success("Invoice added to the recall"); onDone(r); }, onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <div className="rounded-md border p-3">
      <p className="mb-2 text-sm font-medium">Add an invoice the trace missed</p>
      <InvoicePicker pickLabel="Add to recall" onPick={(inv, l) => m.mutate({ inv, l })} hint="Search the patient's bill or pharmacy sale and pick the drug line." />
    </div>
  );
}

function SupplierReturn({ recall, held, onDone }: { recall: Dict; held: number; onDone: (r: Dict) => void }) {
  const [qty, setQty] = useState(String(held ?? 0));
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");
  const m = useMutation({ mutationFn: () => api.recalls.supplierReturn(recall.id, { quantity: Number(qty), reference: ref, note }),
    onSuccess: (r) => { toast.success("Stock sent back to the supplier; Finance has been told"); onDone(r); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-md border p-3">
      <div className="space-y-1"><label className="text-xs font-medium">Units (of {N(held)} held)</label><Input className="h-8 w-24" type="number" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
      <div className="space-y-1"><label className="text-xs font-medium">Against</label><Input className="h-8 w-44" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Supplier invoice / GRN" /></div>
      <div className="min-w-[200px] flex-1 space-y-1"><label className="text-xs font-medium">Note</label><Input className="h-8" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Waybill, who collected it" /></div>
      <Button size="sm" disabled={!(Number(qty) > 0 && Number(qty) <= Number(held)) || m.isPending} onClick={() => m.mutate()}><Truck className="mr-1 h-4 w-4" />Send back</Button>
    </div>
  );
}

function WindowForm({ recall, onDone }: { recall: Dict; onDone: (r: Dict) => void }) {
  const [from, setFrom] = useState(String(recall.trace_from ?? "").slice(0, 10));
  const [to, setTo] = useState(String(recall.trace_to ?? "").slice(0, 10));
  const m = useMutation({ mutationFn: () => api.recalls.retrace(recall.id, { trace_from: from || null, trace_to: to || null }),
    onSuccess: (r: Dict) => { toast.success(r.added ? `${r.added} more invoice(s) traced` : "Nothing new to trace"); onDone(r); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-md border p-3">
      <div className="space-y-1"><label className="text-xs font-medium">Dispensed from</label><Input className="h-8" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
      <div className="space-y-1"><label className="text-xs font-medium">Up to (blank = today)</label><Input className="h-8" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      <p className="flex-1 text-xs text-muted-foreground">Adds invoices not on the recall yet. Narrowing the dates removes nothing: take off the ones you rule out.</p>
      <Button size="sm" disabled={m.isPending} onClick={() => m.mutate()}><RotateCcw className="mr-1 h-4 w-4" />Trace again</Button>
    </div>
  );
}

function CloseForm({ recall, waiting, onDone }: { recall: Dict; waiting: number; onDone: (r: Dict) => void }) {
  const [note, setNote] = useState("");
  const m = useMutation({ mutationFn: () => api.recalls.close(recall.id, { note }), onSuccess: (r) => { toast.success("Recall closed"); onDone(r); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="space-y-2 rounded-md border p-3">
      <p className="text-sm">{waiting ? `${N(waiting)} patient invoice(s) haven't been contacted. Say why the recall can close anyway.` : "Every patient has been dealt with."} The recalled delivery stays frozen{recall.shelf_batch_id ? "; the code's shelf record is released" : ""}.</p>
      <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Remaining patients unreachable after three calls; NAFDAC informed" />
      <div className="flex justify-end"><Button size="sm" disabled={(waiting > 0 && note.trim().length < 5) || m.isPending} onClick={() => m.mutate()}>Close the recall</Button></div>
    </div>
  );
}

function VoidForm({ recall, onDone }: { recall: Dict; onDone: (r: Dict) => void }) {
  const [reason, setReason] = useState("");
  const m = useMutation({ mutationFn: () => api.recalls.void(recall.id, { reason }), onSuccess: (r) => { toast.success("Recall voided; the batch can be dispensed again"); onDone(r); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="space-y-2 rounded-md border border-red-200 p-3">
      <p className="text-sm">Voiding calls the recall back as if it was never opened: the batch is released for dispensing. It is only possible before any stock or credit has moved.</p>
      <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why, e.g. opened on the wrong batch" />
      <div className="flex justify-end"><Button size="sm" variant="destructive" disabled={reason.trim().length < 5 || m.isPending} onClick={() => m.mutate()}>Void the recall</Button></div>
    </div>
  );
}
