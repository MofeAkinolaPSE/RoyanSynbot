import { Mrn } from "@/components/shared/Mrn";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useEffect, useState } from "react";
import { PatientImages } from "@/components/radiology/PatientImages";
import { handlePayFirst } from "@/lib/pay-first";
import { useAuth } from "@/components/AuthProvider";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RichTextEditor, RichText, plainPreview } from "@/components/shared/RichTextEditor";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  User, ScanLine, FileText, CalendarClock, Play, ShieldCheck, PenLine,
  History, ExternalLink, Loader2, CheckCircle2, Image as ImageIcon, Download,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { RemoveFromRecordButton } from "@/components/patient/RemoveFromRecord";
import { useToast } from "@/hooks/use-toast";
import { SectionLabel, PANEL_WIDTH } from "@/components/shared/panel-shared";
import { cn } from "@/lib/utils";
import {
  StageBadge, scanStage, UrgencyBadge, ModalityBadge, WorkflowProgress, DetailRow, elapsed,
} from "@/components/radiology/radiology-shared";

interface RadiologyWorkspacePanelProps {
  order: {
    id: string | number;
    patient_id?: string | number;
    patient_mrn?: string;
    patient_name?: string;
    patient_gender?: string;
    patient_dob?: string;
    modality?: string;
    body_part?: string;
    clinical_indication?: string;
    urgency?: string;
    status?: string;
    ordered_at?: string;
  };
  onClose: () => void;
  initialTab?: string;
  /** "edit": open straight into writing / editing the report (the worklist's Write report / Edit report buttons) */
  initialMode?: "view" | "edit";
  /** Every study booked on this patient's visit (the worklist shows them as one row); the panel switches between them. */
  visitOrders?: Array<{ id: string | number; test_name?: string; modality?: string; status?: string; verified_at?: string | null }>;
  onSwitchOrder?: (id: string | number, tab?: string) => void;
}

// The report is written in three boxes in the order it prints (walkthrough, 10 Dec 2026): indication & technique,
// findings, impression. It is still stored as one report text (head, then "FINDINGS:" and the findings) plus the
// impression, so every screen and printout that reads the report keeps working. `findings` is the old separate
// "structured findings" field, kept only for reports that already have it.
const emptyReportForm = { head: "", body: "", impression: "", findings: "", radiologist_id: "" };

const FINDINGS_HEAD = /(^|\n)[ \t]*FINDINGS?[ \t]*(?::[ \t]*|(?=\n))/i;
const HEAD_LABEL = /^\s*((CLINICAL\s+)?INDICATIONS?|CLINICAL\s+(HISTORY|DETAILS?|INFORMATION)|HISTORY|COMPARISON(\s+IMAGES?)?|TECHNIQUES?|PROCEDURE)\s*:/i;
const ANY_LABEL = /^\s*[A-Z][A-Z0-9 \/&()'.-]{1,48}:/;

/** Split a report into what comes before the findings (title, indication, comparison, technique) and the findings. */
export function splitReport(text: string): { head: string; body: string } {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const m = FINDINGS_HEAD.exec(t);
  if (m) return { head: t.slice(0, m.index).trim(), body: t.slice(m.index + m[0].length).trim() };
  // No FINDINGS heading: the indication / technique blocks at the top are the head, the rest is the findings.
  const lines = t.split("\n");
  let end = -1;
  for (let i = 0; i < lines.length; i++) {
    if (HEAD_LABEL.test(lines[i])) {
      end = i;
      while (end + 1 < lines.length && lines[end + 1].trim() && !ANY_LABEL.test(lines[end + 1]) && !/^\s*findings?\b/i.test(lines[end + 1])) end++;
    }
  }
  if (end < 0) return { head: "", body: t.trim() };
  return { head: lines.slice(0, end + 1).join("\n").trim(), body: lines.slice(end + 1).join("\n").trim() };
}

export function joinReport(head: string, body: string): string {
  return [head.trim(), body.trim() ? `FINDINGS:\n${body.trim()}` : ""].filter(Boolean).join("\n\n");
}

// A radiology template is written as one block; split its IMPRESSION/CONCLUSION tail into the
// Impression box and the rest into the Findings/report box, so each flows to the right field (like the SOAP note).
function splitRadTemplate(text: string): { body: string; impression: string } {
  const m = text.match(/\n\s*(IMPRESSION|CONCLUSION|OPINION|COMMENT)S?\s*:?\s*/i);
  if (m && m.index != null) {
    return { body: text.slice(0, m.index).trim(), impression: text.slice(m.index + m[0].length).trim() };
  }
  return { body: text.trim(), impression: "" };
}

export function RadiologyWorkspacePanel({ order: initialOrder, onClose, initialTab, initialMode, visitOrders, onSwitchOrder }: RadiologyWorkspacePanelProps) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState(initialTab ?? "detail");

  const [scheduledAt, setScheduledAt] = useState("");
  const [reportForm, setReportForm] = useState({ ...emptyReportForm });
  const [reportMode, setReportMode] = useState<"view" | "edit" | "amend">(initialMode ?? "view");
  const [amendReason, setAmendReason] = useState("");

  const orderId = String(initialOrder.id);
  const { roles: payFirstRoles } = useAuth();

  // The signed-in person is the reporting radiologist by default (their name auto-fills below).
  const { data: meData } = useQuery({ queryKey: ["staff-me"], queryFn: () => api.staff.getMe(), staleTime: 600_000 });
  const myName: string = meData?.data?.name ?? meData?.data?.full_name ?? "";
  const isAdmin = payFirstRoles.some((r) => r === "admin" || r === "management");

  const { data, isLoading } = useQuery({
    queryKey: ["radiology-panel-order", orderId],
    queryFn: () => api.hospital.radiology.getOrder(orderId),
    refetchInterval: 15_000,
  });
  const order: typeof initialOrder & Record<string, any> = { ...initialOrder, ...(data?.order ?? {}) };
  const reportHistory: any[] = order.report_history ?? [];

  const { data: historyData } = useQuery({
    queryKey: ["radiology-panel-patient-history", order.patient_id],
    queryFn: () => api.hospital.radiology.patientHistory(order.patient_id!),
    enabled: tab === "history" && !!order.patient_id,
  });
  const patientHistory: any[] = (historyData?.history ?? []).filter((h: any) => String(h.id) !== orderId);

  // Report templates (canned findings). Default to this study's modality; an "all studies" toggle + a search box
  // let the attendant browse every template when their modality has none yet (e.g. CT), like the SOAP note picker.
  const [tplSearch, setTplSearch] = useState("");
  const [tplAll, setTplAll] = useState(false);
  const { data: templatesData } = useQuery({
    queryKey: ["radiology-panel-templates", order.modality, tplAll, tplSearch],
    queryFn: () => api.hospital.radiology.listTemplates({
      modality: tplAll ? undefined : order.modality,
      search: tplSearch.trim() || undefined,
      test_name: order.test_name ?? undefined,
    }),
    enabled: tab === "report" && reportMode !== "view",
    staleTime: 60_000,
  });
  const templates: any[] = templatesData?.templates ?? [];
  const loadTemplate = (t: any) => {
    const p = splitRadTemplate(t?.template_text ?? "");
    // Indication / technique to the first box, the findings to Findings, the IMPRESSION/CONCLUSION tail to Impression.
    // A template with no indication of its own keeps the one already written.
    const parts = splitReport(p.body);
    setReportForm((f) => ({ ...f, head: parts.head || f.head, body: parts.body, impression: p.impression || f.impression }));
  };

  // A new report starts from Scancare's standard wording for this study (its latest normal report of the same type,
  // measurements blanked to ___, this order's indication) - the radiologist fills the blanks and changes what differs.
  const writingNew = tab === "report" && !order.report && reportMode !== "amend";
  const { data: prefill } = useQuery({
    queryKey: ["radiology-report-template", orderId],
    queryFn: () => api.hospital.radiology.reportTemplate(orderId),
    enabled: writingNew || reportMode !== "view",
    staleTime: 300_000,
  });
  const applyPrefill = () => {
    if (!prefill) return;
    const parts = splitReport(prefill.report ?? "");
    setReportForm((f) => ({ ...f, head: parts.head, body: parts.body, impression: prefill.impression ?? "" }));
  };
  useEffect(() => {
    if (writingNew && prefill?.report && !reportForm.head.trim() && !reportForm.body.trim() && !reportForm.impression.trim()) applyPrefill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, writingNew]);
  const blanks = [reportForm.head, reportForm.body, reportForm.impression].reduce((n, t) => n + (t.match(/___/g) ?? []).length, 0);
  const phrases: { section: string; text: string }[] = prefill?.phrases ?? [];
  const confirmBlanks = () => blanks === 0 ||
    window.confirm(`${blanks} measurement blank${blanks === 1 ? "" : "s"} (___) not filled in. Save the report anyway?`);

  useEffect(() => {
    if (reportMode === "edit") {
      setReportForm({
        ...splitReport(order.report ?? ""),
        impression: order.impression ?? "",
        findings: order.findings ?? "",
        radiologist_id: order.radiologist_id ?? "",
      });
    } else if (reportMode === "amend") {
      // an amendment corrects the report: start from what was written, not an empty box
      setReportForm({ ...splitReport(order.report ?? ""), impression: order.impression ?? "", findings: order.findings ?? "",
        radiologist_id: order.radiologist_id ?? "" });
      setAmendReason("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportMode]);

  // Auto-fill the radiologist with whoever is signed in — the person writing the report. This covers a brand-new
  // report too (its form shows while reportMode is still "view"), not only edit/amend. Only fills when empty, so a
  // deliberately different name is never overwritten.
  useEffect(() => {
    const writing = reportMode === "edit" || reportMode === "amend" || (!order.report && tab === "report");
    if (writing && myName) {
      setReportForm((f) => (f.radiologist_id ? f : { ...f, radiologist_id: myName }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportMode, myName, order.report, tab]);

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["radiology-panel-order", orderId] });
    void qc.invalidateQueries({ queryKey: ["radiology-orders"] });
    void qc.invalidateQueries({ queryKey: ["radiology-stats"] });
  };

  const scheduleMut = useMutation({
    mutationFn: () => api.hospital.radiology.advanceStatus(orderId, {
      status: "scheduled",
      scheduled_at: scheduledAt || undefined,
    }),
    onSuccess: () => { toast({ title: "Exam scheduled" }); setScheduledAt(""); invalidateAll(); },
    onError: (e: any) => toast({ title: "Failed to schedule", description: e.message, variant: "destructive" }),
  });

  const startMut = useMutation({
    mutationFn: () => api.hospital.radiology.advanceStatus(orderId, { status: "in_progress" }),
    // walkthrough (8 Dec 2026): straight to the report, where the images arrive from the image server by MRN
    onSuccess: () => { toast({ title: "Scan started", description: "Waiting for the images; write the report here." }); setTab("report"); invalidateAll(); },
    onError: async (e: any) => {
      if (await handlePayFirst(e, "radiology_order", orderId, payFirstRoles, toast)) return;
      toast({ title: "Failed to start scan", description: e.message, variant: "destructive" });
    },
  });

  // Save report (11 Dec 2026): one click files the report and signs it off, so the result is ready; "Save, verify
  // later" keeps it as a draft for someone else to check first.
  const reportMut = useMutation({
    mutationFn: async (finalize: boolean) => {
      await api.hospital.radiology.submitReport(orderId, {
        report: joinReport(reportForm.head, reportForm.body),
        impression: reportForm.impression || undefined,
        findings: reportForm.findings || undefined,
        radiologist_id: reportForm.radiologist_id || undefined,
      });
      if (finalize) await api.hospital.radiology.verify(orderId, {});
      return finalize;
    },
    onSuccess: (finalize) => {
      toast({ title: finalize ? "Report saved - the result is ready" : "Report saved", description: finalize ? undefined : "Verify it to release the result." });
      setReportMode("view"); invalidateAll();
    },
    onError: async (e: any) => {
      if (await handlePayFirst(e, "radiology_order", orderId, payFirstRoles, toast, invalidateAll)) return;
      toast({ title: "Failed to save report", description: e.message, variant: "destructive" });
    },
  });

  const verifyMut = useMutation({
    mutationFn: () => api.hospital.radiology.verify(orderId, {}),
    onSuccess: () => { toast({ title: "Report verified and finalized" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Failed to verify", description: e.message, variant: "destructive" }),
  });

  const amendMut = useMutation({
    mutationFn: () => api.hospital.radiology.amendReport(orderId, {
      report: joinReport(reportForm.head, reportForm.body),
      impression: reportForm.impression || undefined,
      findings: reportForm.findings || undefined,
      radiologist_id: reportForm.radiologist_id || undefined,
      amendment_reason: amendReason,
    }),
    onSuccess: () => { toast({ title: "Report amended" }); setReportMode("view"); invalidateAll(); },
    onError: (e: any) => toast({ title: "Failed to amend report", description: e.message, variant: "destructive" }),
  });

  const status = order.status;
  const canSchedule    = status === "ordered";
  const canReport      = ["ordered", "scheduled", "in_progress"].includes(status ?? "ordered");
  const canEditReport  = status === "reported" && !order.verified_at;
  const canVerify      = status === "reported" && !order.verified_at && !!order.report;
  const canAmend       = status === "reported" && !!order.verified_at;
  const reportFormValid = !!(reportForm.body.trim() || reportForm.head.trim());

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.wide, "overflow-y-auto p-0 flex flex-col text-[15px]")} side="right">
        {isLoading && !data ? (
          <LoadingSkeleton />
        ) : (
          <>
            {/* Header */}
            <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <ScanLine className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base leading-tight">
                    {order.modality ? order.modality.toUpperCase() : "Imaging Order"}{order.body_part ? ` — ${order.body_part}` : ""}
                  </SheetTitle>
                  <ShowMeHow guide="panel:radiology" className="-ml-2 h-6 gap-1 px-2 text-xs text-primary" />
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="text-xs text-muted-foreground">{order.patient_name ?? `Patient ID ${order.patient_id}`}</span>
                    {order.patient_mrn && <Badge variant="outline" className="text-xs font-mono"><Mrn v={order.patient_mrn} /></Badge>}
                    <UrgencyBadge urgency={order.urgency} />
                    <StageBadge order={order} />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">Order #{order.id} · Ordered {elapsed(order.ordered_at)} ago</p>
                </div>
              </div>
              {(visitOrders?.length ?? 0) > 1 && (
                <div className="mt-3 rounded-md border-2 border-primary/30 text-left">
                  <p className="border-b bg-primary/10 px-3 py-2 text-sm font-semibold">
                    Studies on this visit: {visitOrders!.length}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">click a study to work on it</span>
                  </p>
                  <div className="divide-y">
                    {visitOrders!.map((o, idx) => {
                      const on = String(o.id) === orderId;
                      const st = String(o.status ?? "ordered");
                      const done = st === "reported" && !!o.verified_at;
                      const step = scanStage(o as any).label;
                      return (
                        <button key={o.id} type="button" disabled={on} onClick={() => onSwitchOrder?.(o.id, tab)}
                          className={cn("flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm",
                            on ? "bg-primary/10 font-semibold" : "hover:bg-muted/50")}>
                          <span className="flex min-w-0 items-center gap-2 truncate">
                            <span className={cn("inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                              on ? "bg-primary text-primary-foreground" : done ? "bg-green-600 text-white" : "bg-muted")}>{done ? "✓" : idx + 1}</span>
                            {o.test_name ?? `${(o.modality ?? "Study").toUpperCase()} #${o.id}`}
                          </span>
                          <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11px]",
                            done ? "border-green-500/50 text-green-700 dark:text-green-400" : "border-amber-500/50 text-amber-700 dark:text-amber-400")}>{step}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </SheetHeader>

            {/* Tabs */}
            <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col min-h-0">
              <TabsList className="mx-5 mt-3 bg-muted border border-border shrink-0 flex-wrap h-auto">
                <TabsTrigger value="detail">Detail</TabsTrigger>
                <TabsTrigger value="report">Report</TabsTrigger>
                <TabsTrigger value="history">History</TabsTrigger>
              </TabsList>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                {/* ── Detail ── */}
                <TabsContent value="detail" className="mt-0 space-y-4">
                  <section>
                    <SectionLabel icon={<User className="h-3.5 w-3.5" />} label="Patient" />
                    <DetailRow label="Name"   value={order.patient_name} />
                    <DetailRow label="MRN"    value={order.patient_mrn && <Mrn v={order.patient_mrn} />} mono />
                    <DetailRow label="Gender" value={order.patient_gender} />
                    <DetailRow label="DOB"    value={order.patient_dob} />
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<ScanLine className="h-3.5 w-3.5" />} label="Order Details" />
                    <div className="flex items-center gap-2 py-1">
                      <ModalityBadge modality={order.modality} />
                    </div>
                    <DetailRow label="Body Part"          value={order.body_part} />
                    <DetailRow label="Clinical Indication" value={order.clinical_indication} />
                    <DetailRow label="Ordered by"         value={order.ordered_by_name ?? order.ordered_by} />
                    <DetailRow label="Ordered at"         value={order.ordered_at
                      ? new Date(order.ordered_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
                      : undefined}
                    />
                    <DetailRow label="PACS Study UID"     value={order.pacs_study_uid} mono />
                  </section>
                  <Separator />
                  {/* Images: the X-ray / CT consoles send every study to the app's image server (Dec 2026); this patient's
                      studies, with the one taken for this order marked. */}
                  <section className="space-y-2">
                    <SectionLabel icon={<ImageIcon className="h-3.5 w-3.5" />} label="Images" />
                    <PatientImages orderId={order.id} />
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<ShieldCheck className="h-3.5 w-3.5" />} label="Workflow" />
                    <WorkflowProgress status={status} verified={!!order.verified_at} />
                  </section>
                  {canSchedule && (
                    <>
                      <Separator />
                      <section className="space-y-2">
                        <SectionLabel icon={<CalendarClock className="h-3.5 w-3.5" />} label="Schedule Exam" />
                        <Input type="datetime-local" value={scheduledAt}
                          onChange={e => setScheduledAt(e.target.value)} />
                        <p className="text-xs text-muted-foreground">Leave blank to schedule for now.</p>
                        <Button size="sm" variant="outline" className="w-full gap-1.5"
                          disabled={scheduleMut.isPending} onClick={() => scheduleMut.mutate()}>
                          {scheduleMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarClock className="h-3.5 w-3.5" />}
                          Schedule
                        </Button>
                      </section>
                    </>
                  )}
                  {["ordered", "scheduled"].includes(status ?? "") && (
                    <Button size="sm" variant="outline" className="w-full gap-1.5" disabled={startMut.isPending} onClick={() => startMut.mutate()}>
                      {startMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                      Start scan (optional: the order moves on by itself when the images arrive)
                    </Button>
                  )}
                </TabsContent>

                {/* ── Report ── */}
                <TabsContent value="report" className="mt-0 space-y-4">
                  {order.payment && !order.payment.ok && !order.pacs_study_uid && (
                    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
                      <p className="font-semibold">Awaiting payment - the client pays before the scan</p>
                      <p className="mt-0.5">{order.payment.reason}</p>
                    </div>
                  )}
                  <section>
                    <SectionLabel icon={<ImageIcon className="h-3.5 w-3.5" />} label="Images" />
                    <PatientImages orderId={order.id} waiting={!order.report && !order.pacs_study_uid && order.status !== "cancelled"} />
                  </section>
                  {order.report && reportMode === "view" ? (
                    <section className="space-y-3">
                      {order.verified_at ? (
                        <div className="rounded-md border border-green-500/30 bg-green-500/5 p-3 space-y-1">
                          <div className="flex items-center gap-1.5 text-green-700 dark:text-green-400 text-sm font-medium">
                            <CheckCircle2 className="h-4 w-4" /> Verified & Finalized
                          </div>
                          <p className="text-xs text-muted-foreground">
                            By {order.verified_by_name ?? order.verified_by} · {new Date(order.verified_at).toLocaleString()}
                          </p>
                        </div>
                      ) : (
                        <div className="rounded-md border border-yellow-500/30 bg-yellow-500/5 p-2 text-xs text-yellow-700 dark:text-yellow-400">
                          Awaiting verification
                        </div>
                      )}
                      {order.amendment_reason && (
                        <div className="rounded-md border border-orange-500/30 bg-orange-500/5 p-2 text-xs text-orange-500">
                          Amended: {order.amendment_reason}
                        </div>
                      )}
                      <div className="rounded-md border p-3 space-y-2 text-sm">
                        <div>
                          <p className="text-xs text-muted-foreground mb-0.5">Report</p>
                          <RichText text={order.report} />
                        </div>
                        {order.impression && (
                          <div>
                            <p className="text-xs text-muted-foreground mb-0.5">Impression</p>
                            <RichText text={order.impression} className="font-medium" />
                          </div>
                        )}
                        {order.findings && (
                          <div>
                            <p className="text-xs text-muted-foreground mb-0.5">Findings</p>
                            <RichText text={order.findings} className="text-xs" />
                          </div>
                        )}
                        <p className="text-xs text-muted-foreground">
                          Reported by {order.radiologist_name ?? order.radiologist_id} · {elapsed(order.reported_at)} ago
                          {order.tat_minutes != null && ` · TAT ${order.tat_minutes}m`}
                        </p>
                      </div>

                      <ViewReportButton kind="scan" orderIds={[order.id]} className="w-full" label="View report (print)" />
                      <RemoveFromRecordButton kind="scan" id={order.id} label={order.test_name ?? `Scan #${order.id}`} onRemoved={onClose}
                        className="h-7 w-full gap-1 text-xs text-red-600 hover:bg-red-50 hover:text-red-700" />

                      {!order.verified_at && (
                        <Button size="sm" variant="outline" className="w-full" onClick={() => setReportMode("edit")}>
                          Edit Report
                        </Button>
                      )}
                      {!!order.verified_at && (
                        <Button size="sm" variant="ghost" className="w-full text-orange-500" onClick={() => setReportMode("amend")}>
                          Amend Report…
                        </Button>
                      )}
                    </section>
                  ) : (
                    <section className="space-y-3">
                      {reportMode === "amend" && (
                        <div className="rounded-md border border-orange-500/30 bg-orange-500/5 p-2 text-xs text-orange-500">
                          Amending a verified report — the prior report stays on record and this creates a new, unverified version.
                        </div>
                      )}
                      <div className="space-y-1">
                        <Label>Radiologist</Label>
                        <StaffNameInput kind="radiologist" prefillMe value={reportForm.radiologist_id}
                          onChange={v => setReportForm(f => ({ ...f, radiologist_id: v }))} placeholder="Choose or type the radiologist" />
                      </div>
                      {/* Report templates — always available. Pick one and its findings fill the Report box and its
                          Impression/Conclusion fills the Impression box. Defaults to this study's modality; "All
                          studies" + search let the attendant find one when the modality has none yet (e.g. CT). */}
                      <div className="space-y-1.5 rounded-md border p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="flex items-center gap-1.5"><FileText className="h-3.5 w-3.5" /> Report templates</Label>
                          <label className="flex items-center gap-1 text-xs text-muted-foreground">
                            <input type="checkbox" checked={tplAll} onChange={(e) => setTplAll(e.target.checked)} /> All studies
                          </label>
                        </div>
                        <Input className="h-8 text-xs" placeholder={`Search ${tplAll ? "all" : (order.modality ?? "").toUpperCase() || "study"} templates…`}
                          value={tplSearch} onChange={(e) => setTplSearch(e.target.value)} />
                        {templates.length === 0 ? (
                          <p className="text-xs text-muted-foreground px-0.5 py-1">
                            {tplSearch ? "No templates match." :
                              `No ${(!tplAll && order.modality) ? order.modality.toUpperCase() + " " : ""}templates yet — tick "All studies" to browse everything, or type the report below.`}
                          </p>
                        ) : (
                          <div className="max-h-44 overflow-y-auto rounded border divide-y">
                            {templates.map((t: any) => (
                              <button key={t.id} type="button" onClick={() => loadTemplate(t)}
                                className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-muted">
                                <span className="min-w-0">
                                  <span className="font-medium">{t.variant_name}</span>
                                  {(t.modality || t.body_part) && <span className="ml-1.5 text-muted-foreground">{[t.modality?.toUpperCase(), t.body_part].filter(Boolean).join(" · ")}</span>}
                                </span>
                                <span className="shrink-0 text-primary">Load</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      {prefill?.based_on && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs">
                          <span>Pre-filled from {prefill.based_on}. Fill in the <b>___</b> blanks and change anything that differs for this patient.</span>
                          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={applyPrefill}>Reset to standard</Button>
                        </div>
                      )}
                      {phrases.length > 0 && (
                        <div className="space-y-1">
                          <Label>Common phrases for this study (click to add)</Label>
                          <div className="flex flex-wrap gap-1.5">
                            {phrases.slice(0, 16).map((ph, i) => (
                              <button key={i} type="button" title={ph.text}
                                className="max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs hover:bg-muted"
                                onClick={() => setReportForm((f) => /OPINION|IMPRESSION|CONCLUSION/i.test(ph.section)
                                  ? { ...f, impression: (f.impression ? f.impression.replace(/\s*$/, "\n") : "") + ph.text }
                                  : { ...f, body: (f.body ? f.body.replace(/\s*$/, "\n") : "") + ph.text })}>
                                <span className="font-semibold">{ph.section}:</span> {ph.text.length > 70 ? ph.text.slice(0, 70) + "\u2026" : ph.text}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {blanks > 0 && (
                        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                          {blanks} measurement blank{blanks === 1 ? "" : "s"} (___) still to fill in
                        </p>
                      )}
                      <div className="space-y-1">
                        <Label htmlFor="rad-head">1. Indication &amp; technique</Label>
                        <RichTextEditor id="rad-head" minRows={4} value={reportForm.head}
                          onChange={v => setReportForm(f => ({ ...f, head: v }))}
                          placeholder={"INDICATION:\n…\nTECHNIQUE: …"} className="font-mono text-base leading-relaxed" />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="rad-body">2. Findings *</Label>
                        <RichTextEditor id="rad-body" minRows={16} value={reportForm.body} data-tour-id="radiology-report-text"
                          onChange={v => setReportForm(f => ({ ...f, body: v }))}
                          placeholder="What the images show, organ by organ…" className="font-mono text-base leading-relaxed" />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="rad-imp">3. Impression / conclusion</Label>
                        <RichTextEditor id="rad-imp" minRows={4} value={reportForm.impression}
                          onChange={v => setReportForm(f => ({ ...f, impression: v }))}
                          placeholder="The conclusion, and any recommendation…" className="font-mono text-base leading-relaxed" />
                      </div>
                      {reportForm.findings && (
                        <div className="space-y-1">
                          <Label htmlFor="rad-old">Additional findings (written before the report was split into sections)</Label>
                          <Textarea id="rad-old" rows={2} value={reportForm.findings}
                            onChange={e => setReportForm(f => ({ ...f, findings: e.target.value }))} />
                        </div>
                      )}
                      {reportMode === "amend" && (
                        <div className="space-y-1">
                          <Label>Amendment Reason *</Label>
                          <Textarea rows={2} value={amendReason} onChange={e => setAmendReason(e.target.value)}
                            placeholder="Why is this report being corrected?" />
                        </div>
                      )}
                      <div className="sticky bottom-0 -mx-5 flex flex-wrap gap-2 border-t bg-background px-5 py-3">
                        <Button variant="outline" onClick={() => setReportMode("view")}>Cancel</Button>
                        {reportMode === "amend" ? (
                          <Button className="flex-1 gap-1.5" disabled={!reportFormValid || !amendReason.trim() || amendMut.isPending}
                            onClick={() => { if (confirmBlanks()) amendMut.mutate(); }}>
                            {amendMut.isPending && <Loader2 className="h-4 w-4 animate-spin" />}Save amendment
                          </Button>
                        ) : (
                          <>
                            <Button variant="outline" disabled={!reportFormValid || reportMut.isPending}
                              onClick={() => { if (confirmBlanks()) reportMut.mutate(false); }}>
                              Save, verify later
                            </Button>
                            <Button className="flex-1 gap-1.5 bg-green-600 text-base hover:bg-green-700" disabled={!reportFormValid || reportMut.isPending}
                              onClick={() => { if (confirmBlanks()) reportMut.mutate(true); }}>
                              {reportMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                              Save report - result ready
                            </Button>
                          </>
                        )}
                      </div>
                    </section>
                  )}
                </TabsContent>

                {/* ── History ── */}
                <TabsContent value="history" className="mt-0 space-y-4">
                  <section className="space-y-2">
                    <SectionLabel icon={<History className="h-3.5 w-3.5" />} label="Amendment Trail — This Order" />
                    {reportHistory.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No amendments — current report is the original.</p>
                    ) : (
                      <div className="space-y-2">
                        {reportHistory.map((v: any, i: number) => (
                          <div key={i} className="rounded-md border p-2 text-xs space-y-0.5">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{plainPreview(v.impression) || plainPreview(v.report).slice(0, 60) || "—"}</span>
                              {v.verified_at
                                ? <Badge variant="outline" className="text-xs text-green-700 dark:text-green-400 border-green-500/30">was verified</Badge>
                                : <Badge variant="outline" className="text-xs text-yellow-700 dark:text-yellow-400 border-yellow-500/30">unverified</Badge>}
                            </div>
                            <p className="text-muted-foreground">{elapsed(v.superseded_at)} ago, by {v.radiologist_id}</p>
                            {v.amendment_reason && <p className="text-orange-500">Amended: {v.amendment_reason}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                  <Separator />
                  <section className="space-y-2">
                    <SectionLabel icon={<ScanLine className="h-3.5 w-3.5" />} label="Patient's Other Imaging Studies" />
                    {patientHistory.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No other imaging studies for this patient.</p>
                    ) : (
                      <ul className="text-xs text-muted-foreground space-y-1">
                        {patientHistory.slice(0, 8).map((h: any) => (
                          <li key={h.id} className="flex justify-between">
                            <span>{h.modality?.toUpperCase()} {h.body_part ? `— ${h.body_part}` : ""}</span>
                            <span>{h.impression ? plainPreview(h.impression) : h.status}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </TabsContent>
              </div>
            </Tabs>

            {/* Footer action bar */}
            <Separator className="shrink-0" />
            <div className="px-5 py-3 flex flex-wrap gap-2 shrink-0">
              {/* one step: write the report (11 Dec 2026). Scheduling and Start scan stay on the Detail tab. */}
              {canReport && !(tab === "report") && (
                <Button className="gap-1.5" onClick={() => { setTab("report"); setReportMode("edit"); }}>
                  <PenLine className="h-4 w-4" /> Write report
                </Button>
              )}
              {canEditReport && reportMode === "view" && (
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setTab("report"); setReportMode("edit"); }}>
                  <FileText className="h-3.5 w-3.5" /> Edit Report
                </Button>
              )}
              {canVerify && (
                <Button size="sm" className="gap-1.5 bg-green-600 hover:bg-green-700" data-tour-id="radiology-verify-button"
                  disabled={verifyMut.isPending}
                  onClick={() => { if (window.confirm("Verify and finalize this report? Once verified it can only be corrected via an amendment.")) verifyMut.mutate(); }}>
                  {verifyMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Verify & Finalize
                </Button>
              )}
              {canAmend && reportMode === "view" && (
                <Button size="sm" variant="outline" className="gap-1.5 text-orange-500 border-orange-500/30"
                  onClick={() => { setTab("report"); setReportMode("amend"); }}>
                  Amend Report
                </Button>
              )}
              <Button size="sm" variant="ghost" className="gap-1.5 ml-auto"
                disabled={!order.patient_mrn}
                onClick={() => { if (order.patient_mrn) { navigate(`/hospital/patients/${order.patient_mrn}`); onClose(); } }}>
                <ExternalLink className="h-3.5 w-3.5" /> Open Patient Record
              </Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function LoadingSkeleton() {
  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-full" />
        <div className="space-y-2 flex-1"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-28" /></div>
      </div>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
