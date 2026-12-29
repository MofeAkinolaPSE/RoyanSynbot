import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@/components/ui/tabs";
import { CheckCircle2, XCircle, Clock, Loader2, RefreshCcw, Bug, Download, ShieldCheck, Eye, AlertTriangle, RotateCcw, Ban } from "lucide-react";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { api, type ReliabilityCheck } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

type Decision = "approved" | "rejected" | "implemented" | "deferred";

function confidenceBadgeClass(score: number) {
  if (score >= 0.8) return "text-red-700 bg-red-50 border-red-300";
  if (score >= 0.6) return "text-amber-700 bg-amber-50 border-amber-300";
  return "text-slate-600 bg-slate-50 border-slate-300";
}

// ── Proposals tab ───────────────────────────────────────────────────────────
function ProposalsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reviewing, setReviewing] = useState<any | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const { data, refetch, isFetching } = useQuery({
    queryKey: ["capability-proposals"],
    queryFn: () => api.capability.proposals(100),
    refetchInterval: 60_000,
  });
  const proposals: any[] = data?.proposals ?? [];

  const closeDialog = () => {
    setReviewing(null);
    setDecision(null);
    setNotes("");
  };

  async function submitDecision() {
    if (!reviewing || !decision) return;
    setSaving(true);
    try {
      await api.capability.updateProposalStatus(reviewing.id, { status: decision, notes: notes || undefined });
      toast({ title: `Proposal ${decision}`, description: reviewing.capability_name });
      closeDialog();
      void refetch();
      void qc.invalidateQueries({ queryKey: ["capability-signals"] });
    } catch (e: any) {
      toast({ title: "Failed", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          Capability Proposals
          <span className="ml-auto text-xs text-muted-foreground font-normal">{proposals.length} active</span>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCcw className={cn("h-3 w-3", isFetching && "animate-spin")} /> Refresh
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {["Capability", "Problem", "Findings fixed", "Confidence", "Status", "Detected", "Actions"].map((h) => (
                  <TableHead key={h} className="text-xs">{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {proposals.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground text-sm">No active proposals: every one whose findings were all fixed has been closed</TableCell></TableRow>
              ) : proposals.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="text-sm font-medium max-w-[220px] truncate" title={p.capability_name}>{p.capability_name}</TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[320px] truncate" title={p.problem}>{p.problem}</TableCell>
                  <TableCell><ProgressCell v={p.verification} /></TableCell>
                  <TableCell>
                    <Badge variant="outline" className={cn("text-xs", confidenceBadgeClass(p.confidence_score ?? 0))}>
                      {Math.round((p.confidence_score ?? 0) * 100)}%
                    </Badge>
                  </TableCell>
                  <TableCell><Badge variant="outline" className="text-xs capitalize">{p.status}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">{new Date(p.created_at).toLocaleString()}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" onClick={() => { setReviewing(p); setDecision("approved"); }}>
                        <CheckCircle2 className="h-3 w-3" /> Approve
                      </Button>
                      <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1 text-destructive" onClick={() => { setReviewing(p); setDecision("rejected"); }}>
                        <XCircle className="h-3 w-3" /> Reject
                      </Button>
                      <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" onClick={() => { setReviewing(p); setDecision("deferred"); }}>
                        <Clock className="h-3 w-3" /> Defer
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>

      <Dialog open={!!reviewing} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="capitalize">{decision} — {reviewing?.capability_name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">Problem</p>
              <p>{reviewing?.problem}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">Opportunity</p>
              <p>{reviewing?.opportunity}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">Estimated impact</p>
              <p>{reviewing?.estimated_impact}</p>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Notes (optional)</label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Review notes…" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={closeDialog}>Cancel</Button>
            <Button onClick={submitDecision} disabled={saving} variant={decision === "rejected" ? "destructive" : "default"}>
              {saving ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ── Finding states, as the console's own check leaves them (29 Dec 2026) ───────────────────────────────────
const STATE: Record<string, { label: string; cls: string; Icon: any }> = {
  open: { label: "Not fixed", cls: "text-red-700 bg-red-50 border-red-300", Icon: AlertTriangle },
  watching: { label: "Fix in, watching", cls: "text-amber-700 bg-amber-50 border-amber-300", Icon: Eye },
  fixed: { label: "Fixed", cls: "text-emerald-700 bg-emerald-50 border-emerald-300", Icon: ShieldCheck },
  dismissed: { label: "Dismissed", cls: "text-slate-600 bg-slate-50 border-slate-300", Icon: Ban },
};

function StateBadge({ status }: { status?: string }) {
  const st = STATE[status ?? "open"] ?? STATE.open;
  return (
    <Badge variant="outline" className={cn("text-xs gap-1 whitespace-nowrap", st.cls)}>
      <st.Icon className="h-3 w-3" /> {st.label}
    </Badge>
  );
}

function ProgressCell({ v }: { v?: { total: number; fixed: number; watching: number; open: number; dismissed: number } }) {
  if (!v || !v.total) return <span className="text-xs text-muted-foreground">-</span>;
  const done = v.fixed + v.dismissed;
  return (
    <div className="min-w-[120px] space-y-1" title={`${v.fixed} fixed, ${v.watching} watching, ${v.open} not fixed, ${v.dismissed} dismissed`}>
      <div className="text-xs font-medium">{done} of {v.total}</div>
      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden flex">
        <div className="h-full bg-emerald-500" style={{ width: `${(done / v.total) * 100}%` }} />
        <div className="h-full bg-amber-400" style={{ width: `${(v.watching / v.total) * 100}%` }} />
      </div>
    </div>
  );
}

type SignalView = "active" | "fixed" | "dismissed";

// ── Findings tab: what is not fixed yet, and what the console has cleared ─────────────────────────────────
function SignalsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [view, setView] = useState<SignalView>("active");
  const [busy, setBusy] = useState<string | null>(null);
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["capability-signals", view],
    queryFn: () => api.capability.signals(500, view),
    refetchInterval: 60_000,
  });
  const signals: any[] = data?.signals ?? [];

  async function setStatus(s: any, status: "fixed" | "dismissed" | "open") {
    setBusy(s.id);
    try {
      await api.capability.updateSignalStatus(s.id, { status });
      toast({ title: status === "open" ? "Reopened" : status === "fixed" ? "Marked fixed" : "Dismissed", description: s.description?.slice(0, 120) });
      void qc.invalidateQueries({ queryKey: ["capability-signals"] });
      void qc.invalidateQueries({ queryKey: ["capability-proposals"] });
    } catch (e: any) {
      toast({ title: "Not changed", description: e.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  const views: { key: SignalView; label: string }[] = [
    { key: "active", label: "Not fixed yet" },
    { key: "fixed", label: "Fixed" },
    { key: "dismissed", label: "Dismissed" },
  ];

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2 flex-wrap">
          Findings
          <div className="flex items-center gap-1 ml-2">
            {views.map((v) => (
              <Button key={v.key} size="sm" variant={view === v.key ? "default" : "outline"} className="h-7 px-2 text-xs"
                onClick={() => setView(v.key)}>{v.label}</Button>
            ))}
          </div>
          <span className="ml-auto text-xs text-muted-foreground font-normal">{signals.length} shown</span>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCcw className={cn("h-3 w-3", isFetching && "animate-spin")} /> Refresh
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {["State", "Finding and the console's check", "Type", "Seen", "Last seen", ""].map((h) => (
                  <TableHead key={h} className="text-xs">{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {signals.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground text-sm">
                  {view === "active" ? "Nothing open: every finding has been checked and cleared" : "None"}
                </TableCell></TableRow>
              ) : signals.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="align-top">
                    <StateBadge status={s.status} />
                    {s.reopened_count > 0 && <div className="text-xs text-red-600 mt-1">came back {s.reopened_count}x</div>}
                  </TableCell>
                  <TableCell className="max-w-[520px] align-top">
                    <div className="text-xs font-medium truncate" title={s.description}>{s.description}</div>
                    {s.verdict && <div className="text-xs text-muted-foreground mt-0.5">{s.verdict}</div>}
                    {s.route && <div className="text-xs text-muted-foreground mt-0.5 font-mono">{s.route}</div>}
                  </TableCell>
                  <TableCell className="align-top">
                    <Badge variant="outline" className="text-xs">{s.signal_type}</Badge>
                    <div className="text-xs text-muted-foreground mt-1">{s.component || "-"}</div>
                  </TableCell>
                  <TableCell className="text-sm font-medium align-top">{s.frequency}x</TableCell>
                  <TableCell className="text-xs text-muted-foreground align-top whitespace-nowrap">{new Date(s.last_seen_at).toLocaleString()}</TableCell>
                  <TableCell className="align-top">
                    <div className="flex items-center gap-1 justify-end">
                      {view === "active" ? (
                        <>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" disabled={busy === s.id}
                            title="You know it is fixed: it comes back here if it happens again" onClick={() => setStatus(s, "fixed")}>
                            <CheckCircle2 className="h-3 w-3" /> Fixed
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" disabled={busy === s.id}
                            title="Needs no fix (for example a feature this hospital does not use)" onClick={() => setStatus(s, "dismissed")}>
                            <Ban className="h-3 w-3" /> Dismiss
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" disabled={busy === s.id} onClick={() => setStatus(s, "open")}>
                          <RotateCcw className="h-3 w-3" /> Reopen
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Report: everything on this page in full, as one text file to hand to engineering (28 Dec 2026) ─────
async function downloadReport() {
  const [p, s] = await Promise.all([api.capability.proposals(200), api.capability.signals(500, "active")]);
  const proposals: any[] = p?.proposals ?? [];
  const signals: any[] = s?.signals ?? [];
  const when = (v?: string) => (v ? new Date(v).toLocaleString("en-GB") : "-");
  const lines: string[] = [
    `RELIABILITY REPORT - ${window.location.host} - ${new Date().toLocaleString("en-GB")}`,
    `${proposals.length} open proposals, ${signals.length} findings not fixed yet (fixed and dismissed ones are left out)`,
    "",
    "=== PROPOSALS ===",
  ];
  proposals.forEach((x, i) => {
    lines.push("", `--- ${i + 1}. ${x.title ?? x.capability ?? x.name ?? "Proposal"} [${x.status}] confidence ${Math.round(Number(x.confidence_score ?? x.confidence ?? 0) * 100)}% detected ${when(x.created_at)}`,
      JSON.stringify(x, null, 2));
  });
  lines.push("", "=== FINDINGS NOT FIXED YET (newest first) ===");
  signals.forEach((x, i) => {
    lines.push("", `--- ${i + 1}. ${STATE[x.status ?? "open"]?.label ?? x.status} | ${x.signal_type} | ${x.component ?? "-"} | seen ${x.frequency}x | first ${when(x.first_seen_at ?? x.created_at)} | last ${when(x.last_seen_at)}`,
      `Description: ${x.description ?? ""}`);
    if (x.verdict) lines.push(`Console's check: ${x.verdict}`);
    if (x.route) lines.push(`Request: ${x.route}`);
    const ex = x.metadata?.raw_excerpt;
    if (ex) lines.push("Error lines:", String(ex));
    const rest = { ...(x.metadata ?? {}) }; delete rest.raw_excerpt;
    if (Object.keys(rest).length) lines.push(`Details: ${JSON.stringify(rest)}`);
  });
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `reliability-report-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function AdminReliability() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [discovering, setDiscovering] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [checking, setChecking] = useState(false);
  const { data: lastData } = useQuery({
    queryKey: ["capability-signals", "active"],
    queryFn: () => api.capability.signals(500, "active"),
    refetchInterval: 60_000,
  });
  const last: ReliabilityCheck | null | undefined = lastData?.last_check;

  async function checkNow() {
    setChecking(true);
    try {
      const r = await api.capability.verify();
      toast({
        title: "Findings checked again",
        description: `${r.fixed} fixed, ${r.watching} watching, ${r.open} not fixed` + (r.proposals_closed ? `; ${r.proposals_closed} proposal(s) closed` : ""),
      });
      void qc.invalidateQueries({ queryKey: ["capability-proposals"] });
      void qc.invalidateQueries({ queryKey: ["capability-signals"] });
    } catch (e: any) {
      toast({ title: "Check failed", description: e.message, variant: "destructive" });
    } finally {
      setChecking(false);
    }
  }

  async function runDiscovery() {
    setDiscovering(true);
    try {
      const result = await api.capability.discover();
      toast({ title: "Discovery cycle complete", description: `${result.proposals_created} new proposal(s) created` });
      void qc.invalidateQueries({ queryKey: ["capability-proposals"] });
      void qc.invalidateQueries({ queryKey: ["capability-signals"] });
    } catch (e: any) {
      toast({ title: "Failed", description: e.message, variant: "destructive" });
    } finally {
      setDiscovering(false);
    }
  }

  return (
    <motion.div className="p-6 space-y-6" {...motionTransitions.fadeInUp}>
      <div className="flex items-center gap-2">
        <Bug className="h-5 w-5 text-blue-500" />
        <h1 className="text-lg font-semibold">Reliability Console</h1>
        <span className="ml-4 text-xs text-muted-foreground">
          Log-watcher, digital twin, and maintenance findings for engineering review — not shown to hospital staff.
        </span>
        <Button size="sm" variant="outline" className="ml-auto gap-1" disabled={downloading} data-tour-id="reliability-download"
          title="Every proposal and signal in full, with the error lines, as a text file to send to engineering"
          onClick={() => { setDownloading(true); downloadReport().catch((e: any) => toast({ title: "Report not made", description: e?.message, variant: "destructive" })).finally(() => setDownloading(false)); }}>
          {downloading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
          Download report
        </Button>
        <Button size="sm" variant="outline" onClick={checkNow} disabled={checking} className="gap-1" data-tour-id="reliability-check"
          title="Check every open finding again now, the way it was found (the console also does this every 30 minutes and after each update)">
          {checking ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
          Check fixes now
        </Button>
        <Button size="sm" onClick={runDiscovery} disabled={discovering} className="gap-1">
          {discovering ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
          Run Discovery Now
        </Button>
      </div>
      <p className="text-xs text-muted-foreground -mt-3">
        {last
          ? <>Last checked {new Date(last.checked_at).toLocaleString()} ({last.by}): {last.fixed} fixed, {last.watching} watching, {last.open} not fixed
              {last.proposals_closed ? `, ${last.proposals_closed} proposal(s) closed` : ""}. </>
          : <>Not checked yet. </>}
        A finding is fixed when the request it came from has worked again 3 times, a check run again now passes, or it stays quiet
        long enough for how often it used to happen. It comes back here if it happens again.
      </p>
      <Tabs defaultValue="proposals">
        <TabsList>
          <TabsTrigger value="proposals">Proposals</TabsTrigger>
          <TabsTrigger value="signals">Findings</TabsTrigger>
        </TabsList>
        <TabsContent value="proposals" className="mt-4">
          <ProposalsTab />
        </TabsContent>
        <TabsContent value="signals" className="mt-4">
          <SignalsTab />
        </TabsContent>
      </Tabs>
    </motion.div>
  );
}
