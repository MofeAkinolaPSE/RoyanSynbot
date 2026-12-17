import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Loader2, PackageCheck, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { RequisitionDialog } from "@/components/pharmacy/RequisitionDialog";

const when = (v?: string) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const qty = (v: any) => Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 3 });
const STATUS: Record<string, { label: string; cls: string }> = {
  requested: { label: "Waiting", cls: "bg-amber-100 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" },
  part_issued: { label: "Part ready", cls: "bg-sky-100 text-sky-900 dark:bg-sky-950/40 dark:text-sky-200" },
  issued: { label: "Ready / collected", cls: "bg-green-100 text-green-900 dark:bg-green-950/40 dark:text-green-200" },
  cancelled: { label: "Declined", cls: "bg-muted text-muted-foreground" },
};
const urgencyBadge = (u: string) => (u === "routine" ? null
  : <Badge variant="destructive" className="h-5 px-1.5 text-[10px] uppercase">{u === "stat" ? "Now" : "Urgent"}</Badge>);

/** The nurse's side: what they asked the pharmacy for and whether it is ready (pharmacy meeting, Dec 2026). */
export function MyRequisitionsCard() {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ["requisitions", "mine"], queryFn: () => api.hospital.pharmacy.requisitions.list("all", true),
                              refetchInterval: 60_000 });
  const rows: any[] = (data?.requisitions ?? []).slice(0, 8);
  return (
    <Card>
      <RequisitionDialog open={open} onClose={() => setOpen(false)} />
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="flex items-center gap-2 text-sm"><ClipboardList className="h-4 w-4" /> Requisitions to the pharmacy</CardTitle>
        <Button size="sm" className="h-8 gap-1.5" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> Ask the pharmacy</Button>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing asked yet. Ward consumables and drugs are requested here, not on paper.</p>
        ) : (
          <ul className="divide-y text-sm">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-1.5">
                <div className="min-w-0">
                  <p className="truncate">{r.summary}</p>
                  <p className="text-xs text-muted-foreground">#{r.id} · {when(r.requested_at)}{r.collected_by ? ` · collected by ${r.collected_by}` : ""}
                    {r.cancelled_reason ? ` · ${r.cancelled_reason}` : ""}</p>
                </div>
                <span className={cn("shrink-0 rounded px-2 py-0.5 text-xs font-medium", STATUS[r.status]?.cls)}>{STATUS[r.status]?.label ?? r.status}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** The pharmacy's side: requisitions waiting, issued line by line with who collected them. */
export function RequisitionsQueue() {
  const [view, setView] = useState<"open" | "all">("open");
  const { data, isLoading } = useQuery({ queryKey: ["requisitions", view], queryFn: () => api.hospital.pharmacy.requisitions.list(view),
                                         refetchInterval: 30_000 });
  const rows: any[] = data?.requisitions ?? [];
  const [openId, setOpenId] = useState<number | null>(null);
  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-center gap-2">
        {(["open", "all"] as const).map((v) => (
          <Button key={v} size="sm" variant={view === v ? "default" : "outline"} className="h-8" onClick={() => setView(v)}>
            {v === "open" ? "Waiting" : "All"}
          </Button>
        ))}
        <p className="text-xs text-muted-foreground">Consumables the wards and theatre asked for. A drug asked for a patient is under Prescriptions, not here.</p>
      </div>
      {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        : rows.length === 0 ? <p className="text-sm text-muted-foreground">No requisitions {view === "open" ? "waiting" : "yet"}.</p>
        : rows.map((r) => (
          <Card key={r.id}>
            <CardContent className="p-3">
              <button type="button" className="flex w-full items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium">#{r.id} · {r.ward_name || r.department} {urgencyBadge(r.urgency)}</p>
                  <p className="truncate text-xs text-muted-foreground">{r.summary}</p>
                  <p className="text-xs text-muted-foreground">Asked by <b className="text-foreground">{r.requested_by_name}</b> · {when(r.requested_at)}{r.patients ? ` · for ${r.patients}` : ""}
                    {Number(r.charged_lines) > 0 ? ` · ${r.charged_lines} for a patient (billed)` : ""}</p>
                </div>
                <span className={cn("shrink-0 rounded px-2 py-0.5 text-xs font-medium", STATUS[r.status]?.cls)}>{STATUS[r.status]?.label ?? r.status}</span>
              </button>
              {openId === r.id && <IssuePanel id={r.id} onDone={() => setOpenId(null)} />}
            </CardContent>
          </Card>
        ))}
    </div>
  );
}

function IssuePanel({ id, onDone }: { id: number; onDone: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: req, isLoading } = useQuery({ queryKey: ["requisition", id], queryFn: () => api.hospital.pharmacy.requisitions.get(id) });
  const [give, setGive] = useState<Record<number, string>>({});
  const [typed, setCollector] = useState<string | null>(null);
  const collector = typed ?? req?.requested_by_name ?? "";   // the one who asked usually collects; another name can be typed
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["requisitions"] }); void qc.invalidateQueries({ queryKey: ["requisition", id] }); };
  const issue = useMutation({
    mutationFn: () => api.hospital.pharmacy.requisitions.issue(id, {
      collected_by: collector.trim(),
      lines: (req?.lines ?? []).map((l: any) => ({ line_id: l.id, quantity: Number(give[l.id] ?? (Number(l.quantity) - Number(l.qty_issued))) || 0 })),
    }),
    onSuccess: () => { toast({ title: "Issued", description: "The ward is told it is ready." }); refresh(); onDone(); },
    onError: (e: any) => toast({ title: "Could not issue it", description: e?.message, variant: "destructive" }),
  });
  const cancel = useMutation({
    mutationFn: (reason: string) => api.hospital.pharmacy.requisitions.cancel(id, reason),
    onSuccess: () => { toast({ title: "Declined - the ward is told" }); refresh(); onDone(); },
    onError: (e: any) => toast({ title: "Could not decline it", description: e?.message, variant: "destructive" }),
  });
  if (isLoading || !req) return <Loader2 className="mt-2 h-4 w-4 animate-spin text-muted-foreground" />;
  const openReq = ["requested", "part_issued"].includes(req.status);
  return (
    <div className="mt-3 space-y-2 border-t pt-3">
      {req.notes && <p className="text-xs text-muted-foreground">Note: {req.notes}</p>}
      <ul className="divide-y rounded-md border text-sm">
        {req.lines.map((l: any) => {
          const left = Number(l.quantity) - Number(l.qty_issued);
          return (
            <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{l.item_name}</p>
                <p className="text-xs text-muted-foreground">
                  Asked {qty(l.quantity)} {l.unit ?? ""}{Number(l.qty_issued) > 0 ? ` · given ${qty(l.qty_issued)}` : ""}
                  {l.formulary_id ? ` · ${qty(l.on_hand)} on the shelf` : ""}
                  {l.charge_patient ? ` · for ${l.patient_name ?? "a patient"} (billed)` : " · unit's own use (at cost)"}
                </p>
              </div>
              {openReq && left > 0 && (
                <Input className="h-8 w-24" type="number" min="0" max={left} value={give[l.id] ?? String(left)}
                  onChange={(e) => setGive((g) => ({ ...g, [l.id]: e.target.value }))} />
              )}
            </li>
          );
        })}
      </ul>
      {openReq ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1"><Label className="text-xs">Collected by</Label>
            <StaffNameInput kind="nurse" className="w-60" value={collector} onChange={setCollector} /></div>
          <Button size="sm" className="gap-1.5" disabled={collector.trim().length < 2 || issue.isPending} onClick={() => issue.mutate()}>
            {issue.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackageCheck className="h-3.5 w-3.5" />} Issue
          </Button>
          {req.status === "requested" && (
            <Button size="sm" variant="ghost" className="text-red-600" disabled={cancel.isPending} onClick={() => {
              const why = window.prompt("Why can it not be given? (the ward sees this)");
              if (why && why.trim().length >= 3) cancel.mutate(why.trim());
            }}>Decline</Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{req.status === "cancelled" ? `Declined: ${req.cancelled_reason ?? ""}`
          : `Issued by ${req.issued_by ?? ""} ${when(req.issued_at)}, collected by ${req.collected_by ?? ""}`}</p>
      )}
    </div>
  );
}
