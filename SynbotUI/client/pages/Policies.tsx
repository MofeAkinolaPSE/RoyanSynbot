/**
 * Policies and SOPs library (8.5) - "access hospital policies and standard operating procedures" (q&S requirement.txt
 * s2, s4). Every member of staff reads the published documents here and confirms reading those that ask for it.
 * Quality assurance adds them, uploads new versions, publishes, marks reviews and retires them. ?policy=<id> opens one.
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CheckCircle2, Download, FileText, Loader2, Plus, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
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
const errText = (e: any) => e?.message || "Something went wrong";
const kb = (n?: number | null) => (n ? (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`) : "");
const ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,image/jpeg,image/png";

async function openFile(id: number, versionId?: number, name?: string, download = false) {
  try {
    const b = await api.qaPolicies.file(id, versionId);
    const url = URL.createObjectURL(b);
    if (download) {
      const a = document.createElement("a");
      a.href = url; a.download = name || "document"; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } else window.open(url, "_blank", "noopener");
  } catch (e) { toast.error(errText(e)); }
}

function NewDocDialog({ open, onOpenChange, kinds, categories, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; kinds: Record<string, string>; categories: Record<string, string>; onCreated: (id: number) => void;
}) {
  const blank = { title: "", kind: "policy", category: "", department: "", owner_name: "", version: "1.0", review_months: "24", summary: "", body: "", ack_required: false, publish: false };
  const [f, setF] = useState<any>(blank);
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => { if (open) { setF(blank); setFile(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaPolicies.create({ ...f, review_months: Number(f.review_months) || 24 }, file),
    onSuccess: (r: any) => { toast.success(`${r.ref} ${r.status === "active" ? "published" : "saved as a draft"}`); qc.invalidateQueries({ queryKey: ["policies"] }); onOpenChange(false); onCreated(r.id); },
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add a policy or SOP</DialogTitle>
          <DialogDescription>Upload the approved document (PDF is best for reading on any device), or paste its text.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2"><Label>Title</Label><Input value={f.title} onChange={(e) => set("title", e.target.value)} /></div>
          <div className="space-y-1"><Label>Type</Label>
            <Select value={f.kind} onValueChange={(v) => set("kind", v)}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(kinds).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1"><Label>Category</Label>
            <Select value={f.category || undefined} onValueChange={(v) => set("category", v)}><SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{Object.entries(categories).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1"><Label>Department <span className="text-muted-foreground">(empty: hospital-wide)</span></Label><Input value={f.department} onChange={(e) => set("department", e.target.value)} /></div>
          <div className="space-y-1"><Label>Owner</Label><Input value={f.owner_name} onChange={(e) => set("owner_name", e.target.value)} placeholder="Who keeps it up to date" /></div>
          <div className="space-y-1"><Label>Version</Label><Input value={f.version} onChange={(e) => set("version", e.target.value)} /></div>
          <div className="space-y-1"><Label>Review every (months)</Label><Input type="number" min="1" max="120" value={f.review_months} onChange={(e) => set("review_months", e.target.value)} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>Summary</Label><Input value={f.summary} onChange={(e) => set("summary", e.target.value)} placeholder="One line: what it covers" /></div>
          <div className="space-y-1 sm:col-span-2"><Label>Document</Label><Input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>Or the text <span className="text-muted-foreground">(also searchable)</span></Label>
            <Textarea rows={5} value={f.body} onChange={(e) => set("body", e.target.value)} /></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><Switch checked={f.ack_required} onCheckedChange={(v) => set("ack_required", v)} />
            Staff must confirm they have read it (each new version)</label>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><Switch checked={f.publish} onCheckedChange={(v) => set("publish", v)} />
            Publish now (otherwise saved as a draft only QA can see)</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || f.title.trim().length < 3 || (f.publish && !file && !f.body.trim())}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{f.publish ? "Publish" : "Save draft"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["policies", "one", id], queryFn: () => api.qaPolicies.get(id!), enabled: !!id });
  const p = q.data;
  const after = (r: any) => { qc.setQueryData(["policies", "one", id], r); qc.invalidateQueries({ queryKey: ["policies", "list"] }); };
  const act = useMutation({ mutationFn: (fn: () => Promise<any>) => fn(), onSuccess: after, onError: (e) => toast.error(errText(e)) });
  const [mode, setMode] = useState<"" | "version" | "retire" | "edit">("");
  const [ver, setVer] = useState({ version: "", change_note: "", body: "" });
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [edit, setEdit] = useState<any>({});
  useEffect(() => { setMode(""); setFile(null); setNote(""); }, [id]);
  const current = p?.versions?.[0];
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} icon={BookOpen}
                 title={p ? p.title : "Document"} description={p ? [p.ref, p.kind_label, p.category_label, p.department || "Hospital-wide", `version ${p.version}`].filter(Boolean).join(" · ") : undefined}>
      {q.isLoading || !p ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline" className="capitalize">{p.status === "active" ? "Published" : p.status}</Badge>
            {p.review_overdue && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300">Review overdue</Badge>}
            {p.review_soon && <Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-300">Review due soon</Badge>}
            {p.effective_from && <span className="text-muted-foreground">Effective {d(p.effective_from)}</span>}
            {p.review_due && <span className="text-muted-foreground">· review by {d(p.review_due)}</span>}
            {p.owner_name && <span className="text-muted-foreground">· owner {p.owner_name}</span>}
          </div>
          {p.summary && <p className="text-sm">{p.summary}</p>}
          {current?.filename && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border p-3">
              <FileText className="h-5 w-5 text-muted-foreground" />
              <div className="mr-auto text-sm"><div className="font-medium">{current.filename}</div><div className="text-xs text-muted-foreground">Version {current.version} · {kb(current.size_bytes)}</div></div>
              <Button size="sm" onClick={() => openFile(p.id)}>Open</Button>
              <Button size="sm" variant="outline" onClick={() => openFile(p.id, undefined, current.filename, true)}><Download className="mr-1 h-4 w-4" />Download</Button>
            </div>
          )}
          {p.body && <div className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-3 text-sm">{p.body}</div>}

          {p.status === "active" && p.ack_required && (
            p.read_at ? <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4" />You confirmed reading version {p.version} on {d(p.read_at)}.</p>
              : <Button onClick={() => act.mutate(() => api.qaPolicies.read(p.id))} disabled={act.isPending}><CheckCircle2 className="mr-1 h-4 w-4" />I have read and understood this</Button>
          )}

          {p.can_manage && (
            <>
              <div className="flex flex-wrap gap-2 border-t pt-3">
                {p.status !== "active" && <Button size="sm" onClick={() => act.mutate(() => api.qaPolicies.publish(p.id))} disabled={act.isPending}>{p.status === "retired" ? "Restore" : "Publish"}</Button>}
                {p.status !== "retired" && <Button size="sm" variant="outline" onClick={() => { setMode("version"); setVer({ version: "", change_note: "", body: "" }); setFile(null); }}>New version</Button>}
                {p.status === "active" && <Button size="sm" variant="outline" onClick={() => act.mutate(() => api.qaPolicies.reviewed(p.id))} disabled={act.isPending}>Reviewed - no change</Button>}
                <Button size="sm" variant="outline" onClick={() => { setMode("edit"); setEdit({ title: p.title, summary: p.summary ?? "", owner_name: p.owner_name ?? "", department: p.department ?? "", review_months: p.review_months, ack_required: p.ack_required }); }}>Edit details</Button>
                {p.status !== "retired" && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => { setMode("retire"); setNote(""); }}>Retire</Button>}
              </div>
              {mode === "version" && (
                <Card className="border-primary/40"><CardContent className="space-y-2 pt-4">
                  <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
                    <div className="space-y-1"><Label>Version</Label><Input value={ver.version} onChange={(e) => setVer({ ...ver, version: e.target.value })} placeholder="e.g. 1.1" /></div>
                    <div className="space-y-1"><Label>What changed</Label><Input value={ver.change_note} onChange={(e) => setVer({ ...ver, change_note: e.target.value })} /></div>
                  </div>
                  <div className="space-y-1"><Label>Revised document</Label><Input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
                  {!file && <div className="space-y-1"><Label>Or the revised text</Label><Textarea rows={4} value={ver.body} onChange={(e) => setVer({ ...ver, body: e.target.value })} /></div>}
                  <p className="text-xs text-muted-foreground">{p.status === "active" ? "Published at once." + (p.ack_required ? " Staff are asked to confirm reading it again." : "") : "Stays a draft until published."}</p>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={act.isPending || !ver.version.trim() || ver.change_note.trim().length < 3 || (!file && !ver.body.trim())}
                            onClick={() => act.mutate(async () => { const r = await api.qaPolicies.newVersion(p.id, ver, file); setMode(""); return r; })}>Save version</Button>
                    <Button size="sm" variant="ghost" onClick={() => setMode("")}>Back</Button>
                  </div>
                </CardContent></Card>
              )}
              {mode === "edit" && (
                <Card className="border-primary/40"><CardContent className="grid gap-2 pt-4 sm:grid-cols-2">
                  <div className="space-y-1 sm:col-span-2"><Label>Title</Label><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></div>
                  <div className="space-y-1 sm:col-span-2"><Label>Summary</Label><Input value={edit.summary} onChange={(e) => setEdit({ ...edit, summary: e.target.value })} /></div>
                  <div className="space-y-1"><Label>Owner</Label><Input value={edit.owner_name} onChange={(e) => setEdit({ ...edit, owner_name: e.target.value })} /></div>
                  <div className="space-y-1"><Label>Department</Label><Input value={edit.department} onChange={(e) => setEdit({ ...edit, department: e.target.value })} /></div>
                  <div className="space-y-1"><Label>Review every (months)</Label><Input type="number" value={edit.review_months} onChange={(e) => setEdit({ ...edit, review_months: Number(e.target.value) })} /></div>
                  <label className="flex items-center gap-2 self-end pb-2 text-sm"><Switch checked={edit.ack_required} onCheckedChange={(v) => setEdit({ ...edit, ack_required: v })} />Staff confirm reading</label>
                  <div className="flex gap-2 sm:col-span-2">
                    <Button size="sm" disabled={act.isPending} onClick={() => act.mutate(async () => { const r = await api.qaPolicies.update(p.id, edit); setMode(""); return r; })}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => setMode("")}>Back</Button>
                  </div>
                </CardContent></Card>
              )}
              {mode === "retire" && (
                <div className="flex gap-2">
                  <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why (for example, replaced by POL-012)" />
                  <Button size="sm" disabled={act.isPending || note.trim().length < 3} onClick={() => act.mutate(async () => { const r = await api.qaPolicies.retire(p.id, note); setMode(""); return r; })}>Retire</Button>
                  <Button size="sm" variant="ghost" onClick={() => setMode("")}>Back</Button>
                </div>
              )}

              {p.ack_required && p.status === "active" && (
                <div>
                  <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Read version {p.version} ({(p.reads ?? []).length})</div>
                  {(p.reads ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Nobody yet.</p> : (
                    <p className="text-sm">{p.reads.map((r: any) => `${r.name} (${d(r.read_at)})`).join(", ")}</p>
                  )}
                </div>
              )}
              <div>
                <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Versions</div>
                <Table>
                  <TableHeader><TableRow><TableHead>Version</TableHead><TableHead>What changed</TableHead><TableHead>By</TableHead><TableHead>Date</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>
                    {(p.versions ?? []).map((v: any) => (
                      <TableRow key={v.id}>
                        <TableCell>{v.version}</TableCell><TableCell>{v.change_note || "-"}</TableCell><TableCell>{v.uploaded_by_name}</TableCell><TableCell>{d(v.uploaded_at)}</TableCell>
                        <TableCell>{v.filename && <Button size="sm" variant="ghost" className="h-7" onClick={() => openFile(p.id, v.id)}>Open</Button>}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {(p.events ?? []).length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Trail</div>
                  <ol className="space-y-1 border-l pl-4 text-sm">
                    {p.events.map((e: any, i: number) => <li key={i}><span className="font-medium capitalize">{e.action}</span> <span className="text-muted-foreground">· {e.by_name} · {d(e.at)}</span>{e.note && <div className="text-muted-foreground">{e.note}</div>}</li>)}
                  </ol>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </DetailSheet>
  );
}

export default function Policies() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState("active");
  const [kind, setKind] = useState("");
  const [category, setCategory] = useState("");
  const [review, setReview] = useState("");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => { const t = setTimeout(() => setTerm(search), 300); return () => clearTimeout(t); }, [search]);
  const openId = params.get("policy") ? Number(params.get("policy")) : null;
  const setOpen = (v: number | null) => { const p = new URLSearchParams(params); if (v) p.set("policy", String(v)); else p.delete("policy"); setParams(p, { replace: true }); };
  const q = useQuery({ queryKey: ["policies", "list", status, kind, category, review, term], queryFn: () => api.qaPolicies.list({ status, kind, category, review, search: term }) });
  const data = q.data;
  const rows: any[] = data?.rows ?? [];
  const s = data?.summary;
  const manage = !!data?.can_manage;
  return (
    <div className="space-y-4">
      <PageHeader icon={BookOpen} title="Policies & SOPs"
                  subtitle="The hospital's approved policies, standard operating procedures, guidelines and forms - always the current version"
                  actions={manage ? <Button data-tour-id="policies-add" onClick={() => setAdding(true)}><Plus className="mr-1 h-4 w-4" />Add a document</Button> : undefined} />
      {s && (
        <KpiStrip tourId="policies-kpis" items={[
          { label: "Published", value: s.active, icon: BookOpen, sub: manage ? `${s.drafts} draft(s)` : "Current documents", onClick: () => { setStatus("active"); setReview(""); } },
          { label: "For you to read", value: s.unread_by_me, icon: CheckCircle2, tone: s.unread_by_me ? "warning" : "success", sub: "Asked to confirm reading", onClick: () => { setStatus("active"); setReview("unread"); } },
          ...(manage ? [{ label: "Review due", value: Number(s.review_overdue) + Number(s.review_soon), icon: TriangleAlert, tone: (s.review_overdue ? "danger" : s.review_soon ? "warning" : "success") as any,
            sub: `${s.review_overdue} overdue, ${s.review_soon} within 30 days`, onClick: () => { setStatus("active"); setReview("due"); } }] : []),
        ]} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 w-72 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search titles and text" /></div>
        <Select value={kind || "all"} onValueChange={(v) => setKind(v === "all" ? "" : v)}>
          <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every type</SelectItem>{Object.entries(data?.kinds ?? {}).map(([k, v]) => <SelectItem key={k} value={k}>{v as string}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={category || "all"} onValueChange={(v) => setCategory(v === "all" ? "" : v)}>
          <SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every category</SelectItem>{Object.entries(data?.categories ?? {}).map(([k, v]) => <SelectItem key={k} value={k}>{v as string}</SelectItem>)}</SelectContent>
        </Select>
        {manage && (
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>{[["active", "Published"], ["draft", "Drafts"], ["retired", "Retired"], ["all", "All"]].map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {review && <Button size="sm" variant="ghost" onClick={() => setReview("")}>{review === "due" ? "Review due" : "To read"} ✕</Button>}
      </div>
      <Card><CardContent className="p-0">
        {q.isLoading ? <div className="p-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : rows.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">{term || kind || category || review ? "Nothing matches." : manage ? "No documents yet. Add the hospital's approved policies and SOPs here so every member of staff can find the current version." : "No documents have been published yet."}</p>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Document</TableHead><TableHead>Type</TableHead><TableHead>Category</TableHead><TableHead>Version</TableHead>
              <TableHead>Effective</TableHead>{manage && <TableHead>Review by</TableHead>}<TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}>
                  <TableCell><div className="font-medium">{r.title}</div><div className="text-xs text-muted-foreground">{[r.ref, r.department || "Hospital-wide", r.summary].filter(Boolean).join(" · ")}</div></TableCell>
                  <TableCell>{r.kind_label}</TableCell>
                  <TableCell>{r.category_label || "-"}</TableCell>
                  <TableCell>{r.version}{r.status !== "active" && <Badge variant="outline" className="ml-1 capitalize">{r.status}</Badge>}</TableCell>
                  <TableCell className="whitespace-nowrap">{d(r.effective_from)}</TableCell>
                  {manage && <TableCell className={cn("whitespace-nowrap", r.review_overdue && "font-medium text-red-700 dark:text-red-300", r.review_soon && "text-amber-700 dark:text-amber-300")}>{d(r.review_due)}</TableCell>}
                  <TableCell>{r.ack_required && r.status === "active" && !r.read_by_me && <Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-300">To read</Badge>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
      {manage && <NewDocDialog open={adding} onOpenChange={setAdding} kinds={data?.kinds ?? {}} categories={data?.categories ?? {}} onCreated={(id) => setOpen(id)} />}
      <DocSheet id={openId} onClose={() => setOpen(null)} />
    </div>
  );
}
