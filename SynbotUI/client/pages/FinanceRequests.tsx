/**
 * Requests to finance (8.7, rec 152): "a page where I can request and get finance ... to make requests for equipment,
 * so that finance can see it", instead of handing the quotation over on paper. Anyone raises a request for their
 * department with the items, the reason and the quotation(s); finance (and management, admin) approve - choosing a
 * quotation - ask a question, or decline with a reason, then record the order and the delivery. Both sides write on the
 * request's thread. ?request=<id> opens one; ?new=1&source_type&source_id starts one from a repair, CAPA, finding or audit.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2, CircleHelp, Clock, FileText, HandCoins, Loader2, Paperclip, Plus, Search, Send, Trash2, Truck, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const dtm = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const naira = (v: any) => (v == null || v === "" ? "-" : `₦${Number(v).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`);
const errText = (e: any) => e?.message || "Something went wrong";
const kb = (n?: number | null) => (n ? (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`) : "");
const ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,image/jpeg,image/png,image/webp";

const STATUS_TONE: Record<string, string> = {
  submitted: "border-amber-500/50 text-amber-700 dark:text-amber-300",
  info_requested: "border-sky-500/50 text-sky-700 dark:text-sky-300",
  approved: "border-emerald-500/50 text-emerald-700 dark:text-emerald-300",
  ordered: "border-indigo-500/50 text-indigo-700 dark:text-indigo-300",
  delivered: "border-emerald-600/50 text-emerald-800 dark:text-emerald-200",
  rejected: "border-red-500/50 text-red-700 dark:text-red-300",
  cancelled: "text-muted-foreground",
};
function StatusBadge({ r }: { r: any }) {
  return <Badge variant="outline" className={cn("whitespace-nowrap", STATUS_TONE[r.status])}>{r.status_label}</Badge>;
}
function UrgencyBadge({ u, label }: { u: string; label?: string }) {
  if (u === "routine") return <span className="text-xs text-muted-foreground">Routine</span>;
  return <Badge variant="outline" className={u === "emergency" ? "border-red-500/60 text-red-700 dark:text-red-300" : "border-amber-500/60 text-amber-700 dark:text-amber-300"}>{label ?? u}</Badge>;
}

async function openFile(rid: number, fid: number) {
  try {
    const b = await api.financeRequests.file(rid, fid);
    const url = URL.createObjectURL(b);
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast.error(errText(e)); }
}

/** "Request to finance" from the record that needs the purchase (a repair job, corrective action, finding, audit). */
export function RequestToFinanceButton({ sourceType, sourceId, label = "Request to finance", className }: {
  sourceType: string; sourceId: string | number; label?: string; className?: string;
}) {
  const nav = useNavigate();
  return (
    <Button size="sm" variant="outline" className={className}
            onClick={(e) => { e.stopPropagation(); nav(`/requests?new=1&source_type=${sourceType}&source_id=${encodeURIComponent(String(sourceId))}`); }}>
      <HandCoins className="mr-1 h-4 w-4" />{label}
    </Button>
  );
}

/** Requests already raised from a record, for its own page. */
export function LinkedRequests({ sourceType, sourceId }: { sourceType: string; sourceId: string | number }) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["finance-requests-for", sourceType, String(sourceId)], queryFn: () => api.financeRequests.forSource(sourceType, String(sourceId)) });
  const rows: any[] = q.data ?? [];
  if (!rows.length) return null;
  return (
    <div className="space-y-1 text-sm">
      <div className="text-muted-foreground">Requests to finance</div>
      {rows.map((r) => (
        <button key={r.id} type="button" className="flex w-full items-center justify-between gap-2 rounded border px-2 py-1 text-left hover:bg-muted/50"
                onClick={() => nav(`/requests?request=${r.id}`)}>
          <span><span className="font-mono text-xs">{r.ref}</span> {r.title}</span>
          <span className="text-xs text-muted-foreground">{r.status_label} · {naira(r.approved_amount ?? r.estimated_total)}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// New request / edit
// ---------------------------------------------------------------------------

type Line = { description: string; quantity: string; unit: string; unit_cost: string };
type Up = { file: File; kind: string; supplier: string; amount: string };
const blankLine = (): Line => ({ description: "", quantity: "1", unit: "", unit_cost: "" });

function ItemsEditor({ lines, setLines }: { lines: Line[]; setLines: (l: Line[]) => void }) {
  const set = (i: number, k: keyof Line, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const total = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(String(l.unit_cost).replace(/,/g, "")) || 0), 0);
  return (
    <div className="space-y-2">
      <div className="hidden grid-cols-[1fr_70px_80px_120px_110px_28px] gap-2 text-xs text-muted-foreground sm:grid">
        <span>Item</span><span>Qty</span><span>Unit</span><span>Unit cost (₦)</span><span className="text-right">Line total</span><span />
      </div>
      {lines.map((l, i) => (
        <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_70px_80px_120px_110px_28px]">
          <Input className="col-span-2 sm:col-span-1" placeholder="e.g. Folding wheelchair" value={l.description} onChange={(e) => set(i, "description", e.target.value)} />
          <Input inputMode="decimal" value={l.quantity} onChange={(e) => set(i, "quantity", e.target.value)} />
          <Input placeholder="each" value={l.unit} onChange={(e) => set(i, "unit", e.target.value)} />
          <Input inputMode="decimal" placeholder="0" value={l.unit_cost} onChange={(e) => set(i, "unit_cost", e.target.value)} />
          <div className="self-center text-right text-sm tabular-nums">{naira((Number(l.quantity) || 0) * (Number(String(l.unit_cost).replace(/,/g, "")) || 0))}</div>
          <Button type="button" size="icon" variant="ghost" className="h-8 w-7" disabled={lines.length === 1}
                  onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line"><X className="h-4 w-4" /></Button>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <Button type="button" size="sm" variant="ghost" onClick={() => setLines([...lines, blankLine()])}><Plus className="mr-1 h-4 w-4" />Add a line</Button>
        <div className="text-sm">Estimated total <span className="font-semibold tabular-nums">{naira(total)}</span></div>
      </div>
    </div>
  );
}

function FilePicker({ ups, setUps, kinds }: { ups: Up[]; setUps: (u: Up[]) => void; kinds: Record<string, string> }) {
  const set = (i: number, k: keyof Up, v: string) => setUps(ups.map((u, j) => (j === i ? { ...u, [k]: v } : u)));
  return (
    <div className="space-y-2">
      {ups.map((u, i) => (
        <div key={i} className="grid grid-cols-2 items-center gap-2 rounded-md border p-2 sm:grid-cols-[1fr_130px_1fr_120px_28px]">
          <div className="col-span-2 truncate text-sm sm:col-span-1"><Paperclip className="mr-1 inline h-3.5 w-3.5" />{u.file.name} <span className="text-xs text-muted-foreground">{kb(u.file.size)}</span></div>
          <Select value={u.kind} onValueChange={(v) => set(i, "kind", v)}>
            <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(kinds).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
          </Select>
          <Input className="h-8" placeholder="Supplier" value={u.supplier} onChange={(e) => set(i, "supplier", e.target.value)} />
          <Input className="h-8" inputMode="decimal" placeholder="Amount ₦" value={u.amount} onChange={(e) => set(i, "amount", e.target.value)} />
          <Button type="button" size="icon" variant="ghost" className="h-8 w-7" onClick={() => setUps(ups.filter((_, j) => j !== i))} aria-label="Remove file"><X className="h-4 w-4" /></Button>
        </div>
      ))}
      <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-dashed px-3 py-2 text-sm hover:bg-muted/50">
        <Paperclip className="h-4 w-4" />Attach quotation(s) or a photo
        <input type="file" multiple accept={ACCEPT} className="hidden"
               onChange={(e) => {
                 const fs = Array.from(e.target.files ?? []);
                 setUps([...ups, ...fs.map((f) => ({ file: f, kind: f.type.startsWith("image/") ? "photo" : "quotation", supplier: "", amount: "" }))]);
                 e.target.value = "";
               }} />
      </label>
      <p className="text-xs text-muted-foreground">PDF, Word, Excel or a photo of the quotation, up to 10 MB each. You can add more later.</p>
    </div>
  );
}

function RequestDialog({ open, onOpenChange, meta, initial, editId, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; meta: any; initial?: any; editId?: number; onSaved: (r: any) => void;
}) {
  const depts = useQuery({ queryKey: ["qa-departments"], queryFn: () => api.qa.departments(), staleTime: 600_000 });
  const [f, setF] = useState<any>({});
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [ups, setUps] = useState<Up[]>([]);
  useEffect(() => {
    if (!open) return;
    const i = initial ?? {};
    setF({ title: i.title ?? "", category: i.category ?? "equipment", department: i.department ?? "", urgency: i.urgency ?? "routine",
           needed_by: i.needed_by ?? "", justification: i.justification ?? "", source_type: i.source_type, source_id: i.source_id, source_label: i.source_label });
    const its = (i.items ?? []).map((x: any) => ({ description: x.description ?? "", quantity: String(x.quantity ?? 1), unit: x.unit ?? "", unit_cost: x.unit_cost ? String(x.unit_cost) : "" }));
    setLines(its.length ? its : [blankLine()]);
    setUps([]);
  }, [open, initial]);
  const save = useMutation({
    mutationFn: () => {
      const items = lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, unit_cost: l.unit_cost.replace(/,/g, "") }));
      const body = { ...f, needed_by: f.needed_by || null, items };
      return editId ? api.financeRequests.update(editId, body) : api.financeRequests.create(body, ups);
    },
    onSuccess: (r) => { toast.success(editId ? "Request updated" : `${r.ref} sent to finance`); onSaved(r); onOpenChange(false); },
    onError: (e) => toast.error(errText(e)),
  });
  const deptList: string[] = useMemo(() => {
    const l: string[] = Array.isArray(depts.data) ? depts.data : [];
    return f.department && !l.includes(f.department) ? [f.department, ...l] : l;
  }, [depts.data, f.department]);
  const s = (k: string) => (v: any) => setF((p: any) => ({ ...p, [k]: v }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editId ? "Change the request" : "New request to finance"}</DialogTitle>
          <DialogDescription>Say what is needed and why, and attach the quotation. Finance sees it straight away and replies here.</DialogDescription>
        </DialogHeader>
        {f.source_label && (
          <div className="rounded-md border bg-muted/40 p-2 text-sm">Raised from {meta?.sources?.[f.source_type] ?? f.source_type}: <b>{f.source_label}</b>
            {initial?.repeat_repairs >= 2 && <span className="text-amber-700 dark:text-amber-300"> · repaired {initial.repeat_repairs} times in 12 months</span>}
            {(initial?.existing ?? []).length > 0 && <div className="mt-1 text-xs text-muted-foreground">Already requested: {initial.existing.map((e: any) => `${e.ref} (${e.status_label})`).join(", ")}</div>}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Label>What is it for</Label>
            <Input value={f.title ?? ""} placeholder="e.g. Two wheelchairs for Ward 1" onChange={(e) => s("title")(e.target.value)} /></div>
          <div><Label>Type</Label>
            <Select value={f.category} onValueChange={s("category")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(meta?.categories ?? {}).map(([k, l]) => <SelectItem key={k} value={k}>{l as string}</SelectItem>)}</SelectContent>
            </Select></div>
          <div><Label>Department</Label>
            <Select value={f.department || undefined} onValueChange={s("department")}>
              <SelectTrigger><SelectValue placeholder="Choose the department" /></SelectTrigger>
              <SelectContent>{deptList.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
            </Select></div>
          <div><Label>How urgent</Label>
            <Select value={f.urgency} onValueChange={s("urgency")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(meta?.urgency ?? {}).map(([k, l]) => <SelectItem key={k} value={k}>{l as string}</SelectItem>)}</SelectContent>
            </Select></div>
          <div><Label>Needed by (optional)</Label><Input type="date" value={f.needed_by ?? ""} onChange={(e) => s("needed_by")(e.target.value)} /></div>
        </div>
        <div><Label>Items</Label><ItemsEditor lines={lines} setLines={setLines} /></div>
        <div><Label>Why it is needed</Label>
          <Textarea rows={3} value={f.justification ?? ""} placeholder="What happens without it, what it replaces, who uses it" onChange={(e) => s("justification")(e.target.value)} /></div>
        {!editId && <div><Label>Quotation and photos</Label><FilePicker ups={ups} setUps={setUps} kinds={meta?.file_kinds ?? { quotation: "Quotation" }} /></div>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={save.isPending || !f.department} onClick={() => save.mutate()}>
            {save.isPending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Send className="mr-1 h-4 w-4" />}{editId ? "Save" : "Send to finance"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// One request
// ---------------------------------------------------------------------------

const EVENT_LABEL: Record<string, string> = {
  submitted: "Sent to finance", message: "", info_requested: "Asked a question", replied: "Answered", approved: "Approved",
  rejected: "Declined", ordered: "Ordered / paid", delivered: "Delivered", cancelled: "Withdrawn", file: "", edited: "Changed the request",
};

function RequestSheet({ id, meta, onClose, onEdit }: { id: number | null; meta: any; onClose: () => void; onEdit: (r: any) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["finance-request", id], queryFn: () => api.financeRequests.get(id!), enabled: !!id });
  const r = q.data;
  const [step, setStep] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [chosen, setChosen] = useState<string>("");
  const [supplier, setSupplier] = useState("");
  const [orderRef, setOrderRef] = useState("");
  const [msg, setMsg] = useState("");
  const [add, setAdd] = useState<Up | null>(null);
  useEffect(() => { setStep(null); setNote(""); setMsg(""); setAdd(null); }, [id]);
  const done = (x: any) => { qc.setQueryData(["finance-request", id], x); qc.invalidateQueries({ queryKey: ["finance-requests"] }); };
  const act = useMutation({
    mutationFn: (p: Record<string, any>) => api.financeRequests.act(id!, p),
    onSuccess: (x, p) => { done(x); setStep(null); setNote(""); if (p.action === "message") setMsg(""); else toast.success(x.status_label); },
    onError: (e) => toast.error(errText(e)),
  });
  const upload = useMutation({
    mutationFn: () => api.financeRequests.addFile(id!, { kind: add!.kind, supplier: add!.supplier, amount: add!.amount }, add!.file),
    onSuccess: (x) => { done(x); setAdd(null); toast.success("Attached"); },
    onError: (e) => toast.error(errText(e)),
  });
  const del = useMutation({ mutationFn: (fid: number) => api.financeRequests.deleteFile(id!, fid), onSuccess: done, onError: (e) => toast.error(errText(e)) });
  const quotes: any[] = (r?.files ?? []).filter((f: any) => f.kind === "quotation");
  const begin = (s: string) => {
    setStep(s); setNote("");
    if (s === "approve") {
      const best = quotes.filter((x) => x.amount != null).sort((a, b) => a.amount - b.amount)[0];
      setChosen(best ? String(best.id) : ""); setAmount(String(best?.amount ?? r.estimated_total ?? "")); setSupplier(best?.supplier ?? r.supplier ?? "");
    }
    if (s === "order") { setSupplier(r.supplier ?? ""); setOrderRef(""); }
  };
  const STEP: Record<string, { label: string; need: boolean; hint: string }> = {
    approve: { label: "Approve", need: false, hint: "Note for the department (optional)" },
    ask: { label: "Ask the requester", need: true, hint: "What do you need to know?" },
    reject: { label: "Decline", need: true, hint: "Why - so the department knows what to do next" },
    order: { label: "Record the order / payment", need: false, hint: "Note (optional)" },
    deliver: { label: "Mark delivered", need: false, hint: "Anything to note on what arrived (optional)" },
    reply: { label: "Answer finance", need: true, hint: "Your answer" },
    cancel: { label: "Withdraw the request", need: false, hint: "Why (optional)" },
  };
  const can = r?.can ?? {};
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} icon={HandCoins}
                 title={r ? `${r.ref}: ${r.title}` : "Request to finance"}
                 description={r ? `${r.category_label} · ${r.department} · raised ${d(r.created_at)} by ${r.requester_name}` : undefined}>
      {q.isLoading || !r ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge r={r} /><UrgencyBadge u={r.urgency} label={r.urgency_label} />
            {r.waiting_too_long && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300"><Clock className="mr-1 h-3 w-3" />Waiting too long</Badge>}
            {quotes.length === 0 && !["rejected", "cancelled", "delivered"].includes(r.status) && <Badge variant="outline" className="text-muted-foreground">No quotation yet</Badge>}
            <div className="ml-auto flex flex-wrap gap-2">
              {can.edit && <Button size="sm" variant="outline" onClick={() => onEdit(r)}>Change</Button>}
              {can.reply && <Button size="sm" onClick={() => begin("reply")}><CircleHelp className="mr-1 h-4 w-4" />Answer finance</Button>}
              {can.decide && <>
                <Button size="sm" onClick={() => begin("approve")}><CheckCircle2 className="mr-1 h-4 w-4" />Approve</Button>
                {r.status === "submitted" && <Button size="sm" variant="outline" onClick={() => begin("ask")}>Ask a question</Button>}
                <Button size="sm" variant="outline" className="text-red-700 dark:text-red-300" onClick={() => begin("reject")}>Decline</Button>
              </>}
              {can.order && <Button size="sm" onClick={() => begin("order")}><HandCoins className="mr-1 h-4 w-4" />Ordered / paid</Button>}
              {can.deliver && <Button size="sm" variant={r.status === "ordered" ? "default" : "outline"} onClick={() => begin("deliver")}><Truck className="mr-1 h-4 w-4" />Delivered</Button>}
              {can.cancel && <Button size="sm" variant="ghost" onClick={() => begin("cancel")}>Withdraw</Button>}
            </div>
          </div>

          {step && (
            <Card className="border-primary/40"><CardContent className="space-y-3 p-4">
              <div className="font-medium">{STEP[step].label}</div>
              {step === "approve" && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div><Label>Quotation chosen</Label>
                    <Select value={chosen || "none"} onValueChange={(v) => {
                      const x = quotes.find((qq) => String(qq.id) === v);
                      setChosen(v === "none" ? "" : v); if (x?.amount != null) setAmount(String(x.amount)); if (x?.supplier) setSupplier(x.supplier);
                    }}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None / not listed</SelectItem>
                        {quotes.map((x) => <SelectItem key={x.id} value={String(x.id)}>{x.supplier || x.filename}{x.amount != null ? ` · ${naira(x.amount)}` : ""}</SelectItem>)}
                      </SelectContent>
                    </Select></div>
                  <div><Label>Amount approved (₦)</Label><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
                  <div><Label>Supplier</Label><Input value={supplier} onChange={(e) => setSupplier(e.target.value)} /></div>
                </div>
              )}
              {step === "order" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><Label>Supplier</Label><Input value={supplier} onChange={(e) => setSupplier(e.target.value)} /></div>
                  <div><Label>Order / payment reference</Label><Input value={orderRef} placeholder="PO, voucher or transfer ref" onChange={(e) => setOrderRef(e.target.value)} /></div>
                </div>
              )}
              <Textarea rows={2} value={note} placeholder={STEP[step].hint} onChange={(e) => setNote(e.target.value)} />
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setStep(null)}>Cancel</Button>
                <Button size="sm" disabled={act.isPending || (STEP[step].need && note.trim().length < 2)}
                        onClick={() => act.mutate({ action: step, note, approved_amount: step === "approve" ? amount.replace(/,/g, "") : undefined,
                                                    chosen_file_id: step === "approve" && chosen ? Number(chosen) : undefined,
                                                    supplier: ["approve", "order"].includes(step) ? supplier : undefined,
                                                    order_ref: step === "order" ? orderRef : undefined })}>
                  {act.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{STEP[step].label}
                </Button>
              </div>
            </CardContent></Card>
          )}

          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <div><dt className="text-muted-foreground">Estimated</dt><dd className="font-medium">{naira(r.estimated_total)}</dd></div>
            <div><dt className="text-muted-foreground">Approved</dt><dd className="font-medium">{r.approved_amount != null ? naira(r.approved_amount) : "-"}{r.decided_by_name && <span className="font-normal text-muted-foreground"> · {r.decided_by_name}</span>}</dd></div>
            <div><dt className="text-muted-foreground">Needed by</dt><dd>{d(r.needed_by)}</dd></div>
            {r.supplier && <div><dt className="text-muted-foreground">Supplier</dt><dd>{r.supplier}</dd></div>}
            {r.order_ref && <div><dt className="text-muted-foreground">Order / payment ref</dt><dd>{r.order_ref} · {d(r.ordered_at)}</dd></div>}
            {r.delivered_at && <div><dt className="text-muted-foreground">Delivered</dt><dd>{d(r.delivered_at)}</dd></div>}
            {r.source_label && (
              <div className="sm:col-span-3"><dt className="text-muted-foreground">Raised from</dt>
                <dd>{meta?.sources?.[r.source_type] ?? r.source_type}: {r.source_link ? <Link className="underline underline-offset-2" to={r.source_link}>{r.source_label}</Link> : r.source_label}</dd></div>
            )}
          </dl>
          {r.decision_note && r.status === "rejected" && (
            <div className="rounded-md border border-red-500/40 bg-red-500/5 p-3 text-sm"><div className="font-medium">Declined by {r.decided_by_name}</div>{r.decision_note}</div>
          )}
          <div><div className="mb-1 text-sm text-muted-foreground">Why it is needed</div><p className="whitespace-pre-wrap text-sm">{r.justification}</p></div>

          <div>
            <div className="mb-1 text-sm font-medium">Items</div>
            <Table>
              <TableHeader><TableRow><TableHead>Item</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
              <TableBody>
                {(r.items ?? []).map((x: any, i: number) => (
                  <TableRow key={i}><TableCell>{x.description}</TableCell><TableCell className="text-right">{x.quantity} {x.unit}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(x.unit_cost)}</TableCell><TableCell className="text-right tabular-nums">{naira(x.quantity * x.unit_cost)}</TableCell></TableRow>
                ))}
                <TableRow><TableCell colSpan={3} className="text-right font-medium">Estimated total</TableCell><TableCell className="text-right font-semibold tabular-nums">{naira(r.estimated_total)}</TableCell></TableRow>
              </TableBody>
            </Table>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-sm font-medium">Quotations and documents</span>
              {can.attach && !add && (
                <label className="inline-flex cursor-pointer items-center gap-1 text-sm text-primary hover:underline">
                  <Paperclip className="h-4 w-4" />Attach
                  <input type="file" accept={ACCEPT} className="hidden" onChange={(e) => {
                    const f0 = e.target.files?.[0]; e.target.value = "";
                    if (f0) setAdd({ file: f0, kind: f0.type.startsWith("image/") ? "photo" : (["approved", "ordered"].includes(r.status) && !r.mine ? "invoice" : "quotation"), supplier: "", amount: "" });
                  }} />
                </label>
              )}
            </div>
            {add && (
              <div className="mb-2 space-y-2 rounded-md border p-2">
                <FilePicker ups={[add]} setUps={(u) => setAdd(u[0] ?? null)} kinds={meta?.file_kinds ?? {}} />
                <div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={() => setAdd(null)}>Cancel</Button>
                  <Button size="sm" disabled={upload.isPending} onClick={() => upload.mutate()}>{upload.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Upload</Button></div>
              </div>
            )}
            {(r.files ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Nothing attached.</p> : (
              <div className="divide-y rounded-md border">
                {r.files.map((f: any) => (
                  <div key={f.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <FileText className="h-4 w-4 text-muted-foreground" />
                    <button type="button" className="font-medium underline-offset-2 hover:underline" onClick={() => openFile(r.id, f.id)}>{f.filename}</button>
                    <Badge variant="secondary" className="text-xs">{f.kind_label}</Badge>
                    {r.chosen_file_id === f.id && <Badge variant="outline" className="border-emerald-500/50 text-xs text-emerald-700 dark:text-emerald-300">Chosen</Badge>}
                    <span className="text-muted-foreground">{[f.supplier, f.amount != null ? naira(f.amount) : null].filter(Boolean).join(" · ")}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{f.uploaded_by_name} · {d(f.uploaded_at)} · {kb(f.size_bytes)}</span>
                    {f.can_delete && <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => del.mutate(f.id)} aria-label="Remove"><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-2 text-sm font-medium">Thread</div>
            <div className="space-y-2">
              {(r.events ?? []).map((e: any) => (
                <div key={e.id} className={cn("max-w-[85%] rounded-lg border px-3 py-2 text-sm", e.by_finance ? "ml-auto bg-primary/5" : "bg-muted/40")}>
                  <div className="text-xs text-muted-foreground">{e.by_name}{e.by_finance ? " (finance)" : ""} · {dtm(e.at)}{EVENT_LABEL[e.action] ? ` · ${EVENT_LABEL[e.action]}` : ""}</div>
                  {e.note && <div className="whitespace-pre-wrap">{e.note}</div>}
                </div>
              ))}
            </div>
            {can.message && (
              <div className="mt-3 flex gap-2">
                <Textarea rows={2} value={msg} placeholder={r.mine ? "Write to finance" : "Write to the requester"} onChange={(e) => setMsg(e.target.value)} />
                <Button className="self-end" disabled={act.isPending || msg.trim().length < 2} onClick={() => act.mutate({ action: "message", note: msg })}><Send className="h-4 w-4" /></Button>
              </div>
            )}
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// The register
// ---------------------------------------------------------------------------

export default function FinanceRequests() {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const [scope, setScope] = useState("");
  const [status, setStatus] = useState("open");
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [dlg, setDlg] = useState<{ initial?: any; editId?: number } | null>(null);
  const meta = useQuery({ queryKey: ["finance-requests-meta"], queryFn: () => api.financeRequests.meta(), staleTime: 3600_000 });
  const list = useQuery({ queryKey: ["finance-requests", scope, status, dept, search], queryFn: () => api.financeRequests.list({ scope, status, department: dept, search }) });
  const data = list.data;
  const s = data?.summary ?? {};
  const openId = params.get("request") ? Number(params.get("request")) : null;
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  // ?new=1 (optionally from a record): open the form, prefilled
  useEffect(() => {
    if (params.get("new") !== "1") return;
    const st = params.get("source_type"), sid = params.get("source_id");
    const p = new URLSearchParams(params); ["new", "source_type", "source_id"].forEach((k) => p.delete(k)); setParams(p, { replace: true });
    if (st && sid) api.financeRequests.source(st, sid).then((x) => setDlg({ initial: x })).catch((e) => { toast.error(errText(e)); setDlg({}); });
    else setDlg({});
  }, [params, setParams]);

  const fin = !!data?.can_decide;
  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader icon={HandCoins} title="Requests to finance"
                  subtitle={fin ? "Equipment and items departments have asked for, with their quotations: approve, ask, or decline, then record the order and delivery"
                    : "Ask finance for equipment or items, with the quotation attached, and follow the answer here"}
                  actions={<Button data-tour-id="requests-new" onClick={() => setDlg({})}><Plus className="mr-1 h-4 w-4" />New request</Button>} />

      <KpiStrip tourId="requests-kpis" items={[
        { label: "Waiting for finance", value: s.waiting ?? 0, icon: Clock, tone: s.waiting ? "warning" : "success", sub: s.waiting ? naira(s.waiting_value) : "Nothing waiting", onClick: () => setStatus("submitted") },
        { label: "Questions asked", value: s.questions ?? 0, icon: CircleHelp, tone: s.questions ? "warning" : "default", sub: "Waiting on the department", onClick: () => setStatus("info_requested") },
        { label: "Approved, to order", value: s.to_order ?? 0, icon: CheckCircle2, tone: s.to_order ? "warning" : "default", sub: "Not yet ordered or paid", onClick: () => setStatus("approved") },
        { label: "On order", value: s.on_order ?? 0, icon: Truck, tone: "default", sub: "Waiting for delivery", onClick: () => setStatus("ordered") },
        { label: "Approved this month", value: naira(s.approved_month ?? 0), icon: HandCoins, tone: "success", sub: `${s.delivered_month ?? 0} delivered this month`, onClick: () => setStatus("all") },
      ]} />

      <div className="flex flex-wrap items-center gap-2">
        {data?.can_view_all && (
          <Select value={data.scope} onValueChange={setScope}>
            <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All requests</SelectItem><SelectItem value="mine">My requests</SelectItem></SelectContent>
          </Select>
        )}
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Not finished</SelectItem>
            <SelectItem value="decide">Waiting for a decision</SelectItem>
            {Object.entries(meta.data?.statuses ?? {}).map(([k, l]) => <SelectItem key={k} value={k}>{l as string}</SelectItem>)}
            <SelectItem value="all">Everything</SelectItem>
          </SelectContent>
        </Select>
        {(data?.departments ?? []).length > 1 && (
          <Select value={dept || "all"} onValueChange={(v) => setDept(v === "all" ? "" : v)}>
            <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All departments</SelectItem>{data.departments.map((x: string) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <div className="relative"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 w-60 pl-8" placeholder="Ref, item, supplier, person" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      </div>

      <Card><CardContent className="p-0">
        {list.isLoading ? <div className="p-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : (data?.rows ?? []).length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              {status === "open" ? (fin ? "No requests waiting. Departments' requests appear here as soon as they are sent." : "You have no requests in progress.") : "No requests match."}
              <div className="mt-3"><Button size="sm" variant="outline" onClick={() => setDlg({})}><Plus className="mr-1 h-4 w-4" />New request</Button></div>
            </div>
          ) : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Ref</TableHead><TableHead>Request</TableHead><TableHead>Department</TableHead><TableHead>Urgency</TableHead>
                <TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Raised</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.rows.map((r: any) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => setParam("request", String(r.id))}>
                    <TableCell className="font-mono text-xs">{r.ref}</TableCell>
                    <TableCell><div className="font-medium">{r.title}</div>
                      <div className="text-xs text-muted-foreground">{r.category_label}{r.quotations ? ` · ${r.quotations} quotation(s)` : " · no quotation"}{r.supplier ? ` · ${r.supplier}` : ""}</div></TableCell>
                    <TableCell>{r.department}</TableCell>
                    <TableCell><UrgencyBadge u={r.urgency} label={r.urgency_label} /></TableCell>
                    <TableCell className="text-right tabular-nums">{r.approved_amount != null ? <span title="Approved">{naira(r.approved_amount)}</span> : naira(r.estimated_total)}</TableCell>
                    <TableCell><div className="flex flex-wrap items-center gap-1"><StatusBadge r={r} />
                      {r.waiting_too_long && <Badge variant="outline" className="border-red-500/50 text-xs text-red-700 dark:text-red-300">late</Badge>}</div></TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{d(r.created_at)}<div>{r.requester_name}</div></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </CardContent></Card>

      <RequestDialog open={!!dlg} onOpenChange={(o) => !o && setDlg(null)} meta={meta.data} initial={dlg?.initial} editId={dlg?.editId}
                     onSaved={(r) => { qc.invalidateQueries({ queryKey: ["finance-requests"] }); qc.setQueryData(["finance-request", r.id], r); setParam("request", String(r.id)); }} />
      <RequestSheet id={openId} meta={meta.data} onClose={() => setParam("request", null)} onEdit={(r) => setDlg({ initial: r, editId: r.id })} />
    </div>
  );
}
