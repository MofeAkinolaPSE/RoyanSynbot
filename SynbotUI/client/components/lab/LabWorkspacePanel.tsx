import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useRef, useState } from "react";
import { handlePayFirst, payFirstPopup } from "@/lib/pay-first";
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
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  Lock, User, FlaskConical, TestTube, Droplets, SendHorizonal, ShieldCheck,
  History, Upload, Eye, ExternalLink, Loader2, XCircle, CheckCircle2, Plus, Trash2, AlertTriangle, ChevronDown, ChevronRight,
} from "lucide-react";
import { PickBox, PrintTogetherBar, ViewReportButton } from "@/components/reports/ResultReport";
import { historyDate } from "@/components/shared/DepartmentHistory";
import { EncounterStoryPanel } from "@/components/patient/EncounterStoryPanel";
import { RemoveFromRecordButton } from "@/components/patient/RemoveFromRecord";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { HelpHint } from "@/components/help/HelpHint";
import { SectionLabel, PANEL_WIDTH } from "@/components/shared/panel-shared";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TemplateEditor } from "@/components/lab/TemplateEditor";
import { HmoServicesCheck } from "@/components/hmo/HmoServicesCheck";
import {
  StatusBadge, UrgencyBadge, WorkflowProgress, DetailRow, elapsed,
  SpecimenStatusBadge, SPECIMEN_TYPES,
} from "@/components/lab/lab-shared";
import { brand } from "@/lib/identity";

interface LabWorkspacePanelProps {
  order: {
    id: string | number;
    patient_id?: string | number;
    patient_mrn?: string;
    patient_name?: string;
    patient_gender?: string;
    patient_dob?: string;
    test_name?: string;
    loinc_code?: string;
    urgency?: string;
    status?: string;
    ordered_at?: string;
    sample_type?: string;
  };
  onClose: () => void;
  initialTab?: string;
  /** Every test ordered on this patient's visit (the queue groups them in one row); the panel switches between them. */
  visitOrders?: Array<{ id: string | number; test_name?: string; status?: string }>;
  onSwitchOrder?: (id: string | number, tab: string) => void;
}

const emptyCollect = { specimen_type: "", container: "", volume: "", specimen_label: "", collected_by: "", notes: "" };
const emptySendOut = { external_lab: "", notes: "" };
const emptyResultForm = { result_value: "", result_unit: "", reference_range: "", is_critical: false, notes: "" };
type ParamRow = { name: string; value: string; unit: string; reference_range: string; options?: string[]; section?: string };
/** A dropdown answer other than the normal one ("Reactive" where "Non-reactive" is normal) - as the report flags it. */
const NORMAL_WORDS = ["negative", "non-reactive", "nonreactive", "not seen", "not detected", "nil", "absent", "normal",
  "no growth", "no afb seen", "mtb not detected", "compatible", "clear", "immune"];
function qualAbnormal(value: string, range: string) {
  const v = (value ?? "").trim().toLowerCase(), r = (range ?? "").trim().toLowerCase();
  return !!v && NORMAL_WORDS.includes(r) && v !== r && !v.startsWith(r);
}
/** Long sections (the antibiotic list) start folded until the lab needs them. */
const FOLDED_SECTIONS = ["Antibiotic sensitivity"];

const CONTAINERS = [
  "EDTA bottle (purple)", "Plain bottle (red)", "Fluoride oxalate (grey)", "Citrate bottle (blue)", "Lithium heparin (green)",
  "Universal urine container", "Stool container", "Swab tube", "Blood culture bottle", "Sterile container",
];
const VOLUMES = ["0.5 mL", "1 mL", "2 mL", "3 mL", "4 mL", "5 mL", "10 mL", "20 mL", "Random sample", "24-hour collection"];
const DEFAULT_CONTAINER: Record<string, string> = {
  blood: "EDTA bottle (purple)", serum: "Plain bottle (red)", plasma: "Lithium heparin (green)", urine: "Universal urine container",
  stool: "Stool container", swab: "Swab tube", sputum: "Sterile container", csf: "Sterile container", tissue: "Sterile container",
};
const DEFAULT_VOLUME: Record<string, string> = { blood: "3 mL", serum: "3 mL", plasma: "3 mL", urine: "Random sample", stool: "Random sample" };
const blankParam = (name = ""): ParamRow => ({ name, value: "", unit: "", reference_range: "" });

/** H / L against the line's own normal range ("30 - 44"), as on the printed report; null when either is not a number. */
const lineFlag = (value: string, range: string): "H" | "L" | null => {
  const m = /^\s*([\d.]+)\s*[-–]\s*([\d.]+)/.exec(range || "");
  const n = parseFloat((value || "").replace(/^[<>\s]+/, ""));
  if (!m || Number.isNaN(n)) return null;
  return n < Number(m[1]) ? "L" : n > Number(m[2]) ? "H" : null;
};

/** The down and up arrow keys go to the next and the previous observed value, so a result is typed without the mouse (the lab,
 *  18 Dec 2026). On a line with a list of answers they move too; Enter or Space opens the list, or type its first letter. */
function moveValue(e: React.KeyboardEvent<HTMLElement>) {
  if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.altKey || e.ctrlKey || e.metaKey) return;
  const at = (e.target as HTMLElement).closest<HTMLElement>("[data-observed]");
  if (!at) return;                       // e.g. inside an open list of answers
  const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-observed]"));
  const to = all[all.indexOf(at) + (e.key === "ArrowDown" ? 1 : -1)];
  e.preventDefault(); e.stopPropagation();
  if (!to) return;
  to.focus();
  if (to instanceof HTMLInputElement) to.select();
  to.scrollIntoView({ block: "nearest" });
}

export function LabWorkspacePanel({ order: initialOrder, onClose, initialTab, visitOrders, onSwitchOrder }: LabWorkspacePanelProps) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [tab, setTabNow] = useState(initialTab ?? "detail");
  const [pastVisit, setPastVisit] = useState<number | null>(null);     // an earlier visit opened from the History tab
  const [allPast, setAllPast] = useState(false);
  const [pickedPast, setPickedPast] = useState<string[]>([]);       // earlier results ticked to print as one report (30 Dec 2026)

  const [collectForm, setCollectForm] = useState({ ...emptyCollect });
  const [sendOutForm, setSendOutForm] = useState({ ...emptySendOut });
  const [resultForm, setResultForm] = useState({ ...emptyResultForm });
  const [resultMode, setResultMode] = useState<"view" | "edit" | "amend">("view");
  const [amendReason, setAmendReason] = useState("");
  const [params, setParams] = useState<ParamRow[]>([]);
  const [linesLocked, setLinesLocked] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const [linesSource, setLinesSource] = useState<string | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const orderId = String(initialOrder.id);
  const { roles: payFirstRoles } = useAuth();

  const { data, isLoading } = useQuery({
    queryKey: ["lab-panel-order", orderId],
    queryFn: () => api.hospital.lab.getOrder(orderId),
    refetchInterval: 15_000,
  });
  const order: typeof initialOrder & Record<string, any> = { ...initialOrder, ...(data?.order ?? {}) };
  const result: any = data?.result ?? null;
  const specimens: any[] = data?.specimens ?? [];

  // Nothing is done on a test that is not paid for (12 Dec 2026): opening Specimen or Result shows the payment pop-up
  // and stays where it is, whichever button or row was clicked. The server refuses the same steps.
  const payment = data?.order?.payment as { ok: boolean; reason?: string; bill_number?: string } | undefined;
  const held = !result && payment?.ok === false;
  const showHold = () => payFirstPopup(payment?.reason ?? "The patient pays at the cashier first.", "lab_order", orderId, payFirstRoles, toast, invalidateAll);
  const setTab = (t: string) => {
    if (held && (t === "result" || t === "specimen")) { void showHold(); return; }
    setTabNow(t);
  };
  useEffect(() => {
    if (held && (tab === "result" || tab === "specimen")) { setTabNow("detail"); void showHold(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, orderId]);

  const { data: versionsData } = useQuery({
    queryKey: ["lab-panel-result-versions", orderId],
    queryFn: () => api.hospital.lab.getResultVersions(orderId),
    enabled: tab === "history",
  });
  const resultVersions: any[] = versionsData?.results ?? [];

  // Item 4.1: the critical alert for this order - who it went to and who has seen it
  const { data: alertData } = useQuery({
    queryKey: ["lab-critical-alerts", "order", orderId],
    queryFn: () => api.hospital.lab.criticalAlerts({ order_id: orderId }),
    enabled: !!result?.is_critical,
    refetchInterval: 30_000,
  });
  const orderAlert: any = alertData?.alerts?.[0] ?? null;

  const { data: historyData } = useQuery({
    queryKey: ["lab-panel-patient-history", order.patient_id],
    queryFn: () => api.hospital.lab.patientHistory(order.patient_id!),
    enabled: tab === "history" && !!order.patient_id,
  });
  const patientHistory: any[] = (historyData?.history ?? []).filter((h: any) => String(h.id) !== orderId);
  useEffect(() => { setPickedPast([]); }, [order.patient_id]);
  const printablePast = patientHistory.filter((h: any) => h.has_result !== false);
  const pastDay = String(printablePast[0]?.ordered_at ?? "").slice(0, 10);
  const pastSameDay = pastDay ? printablePast.filter((h: any) => String(h.ordered_at ?? "").startsWith(pastDay)) : [];

  // Entering a result (new, edit or amend): the report lines. A new result starts from the test's template (built from
  // Hope's history - investigation, units and normal range filled in and locked) so the lab only types values; an edit
  // or amendment starts from what was entered.
  const entering = resultMode !== "view" || !result;
  // A long "Tests on this visit" list scrolls inside its own box; keep the open test in view there (client, 29 Dec 2026).
  const visitListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = visitListRef.current;
    const el = box?.querySelector<HTMLElement>("[data-open-test]");
    if (box && el) box.scrollTop = Math.max(0, el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2);
  }, [orderId, visitOrders?.length]);
  useEffect(() => {
    if (!entering) return;
    const prior: any[] = resultMode !== "view" ? (result?.result_data?.analytes ?? []) : [];
    if (prior.length) {
      setLinesLocked(false);
      setParams(prior.map((a: any) => ({ name: a.name ?? "", value: String(a.observed_value ?? ""), unit: a.unit ?? "",
        reference_range: a.reference_range ?? (a.normal_low != null && a.normal_high != null ? `${a.normal_low} - ${a.normal_high}` : ""),
        section: a.section ?? undefined })));
      // the template's dropdowns back on the lines being edited
      api.hospital.lab.parameters(order.test_name ?? "", order.id).then((d: any) => {
        const byName = new Map<string, any>((d?.parameters ?? []).map((r: any) => [String(r.name).toLowerCase(), r]));
        setParams((cur) => cur.map((c) => {
          const t = byName.get(c.name.toLowerCase());
          return t ? { ...c, options: Array.isArray(t.options) ? t.options : c.options, section: c.section ?? t.section } : c;
        }));
      }).catch(() => undefined);
    } else if (resultMode !== "view" && result?.result_data?.value != null) {
      setLinesLocked(false);
      setParams([{ name: order.test_name ?? "", value: String(result.result_data.value), unit: result.result_data.unit ?? "",
        reference_range: result.reference_range ?? "" }]);
    } else {
      // never wipe values already typed (walkthrough, 9 Dec 2026: "I clicked Record Result and lost everything")
      if (params.some((c) => c.value.trim())) return;
      setParams([blankParam(order.test_name ?? "")]);
      setLinesLocked(false);
      api.hospital.lab.parameters(order.test_name ?? "", order.id).then((d: any) => {
        const rows: any[] = d?.parameters ?? [];
        if (!rows.length) return;
        setParams((cur) => (cur.some((c) => c.value.trim()) ? cur
          : rows.map((r) => ({ name: r.name ?? "", value: "", unit: r.unit ?? "", reference_range: r.reference_range ?? "",
                               options: Array.isArray(r.options) ? r.options : undefined, section: r.section ?? undefined }))));
        setLinesLocked(!!d.locked);
        setLinesSource(d.locked ? `the ${d.template ?? "test"} template` : "the last result for this test");
      }).catch(() => undefined);
    }
    if (resultMode === "edit" && result) {
      setResultForm({ ...emptyResultForm, is_critical: !!result.is_critical, notes: result.notes ?? "" });
    } else if (resultMode === "amend") {
      setResultForm({ ...emptyResultForm });
      setAmendReason("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultMode, result?.id, order.test_name, entering]);

  // The template was changed from here: the new lines, keeping the values already typed
  const [templateOpen, setTemplateOpen] = useState(false);
  const reloadLines = () => {
    setTemplateOpen(false);
    api.hospital.lab.parameters(order.test_name ?? "", order.id).then((d: any) => {
      const rows: any[] = d?.parameters ?? [];
      if (!rows.length) return;
      setParams((cur) => {
        const typed = new Map(cur.filter((c) => c.value.trim()).map((c) => [c.name.toLowerCase(), c]));
        const next = rows.map((r) => {
          const key = String(r.name ?? "").toLowerCase();
          const was = typed.get(key);
          typed.delete(key);
          return { name: r.name ?? "", value: was?.value ?? "", unit: r.unit ?? "", reference_range: r.reference_range ?? "",
                   options: Array.isArray(r.options) ? r.options : undefined, section: r.section ?? undefined };
        });
        return [...next, ...typed.values()];
      });
      setLinesLocked(!!d.locked);
      setLinesSource(d.locked ? `the ${d.template ?? "test"} template` : "the last result for this test");
    }).catch(() => undefined);
  };

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["lab-panel-order", orderId] });
    void qc.invalidateQueries({ queryKey: ["lab-panel-result-versions", orderId] });
    void qc.invalidateQueries({ queryKey: ["lab-orders"] });
    void qc.invalidateQueries({ queryKey: ["lab-stats"] });
    void qc.invalidateQueries({ queryKey: ["lab-critical"] });
    void qc.invalidateQueries({ queryKey: ["lab-critical-alerts"] });
  };

  // The collect form starts filled (8 Dec 2026): specimen type from the order, the usual container and volume for it,
  // and the patient's name and test as the label. The lab changes only what differs.
  const defType = SPECIMEN_TYPES.includes((order.sample_type ?? "").toLowerCase()) ? (order.sample_type as string).toLowerCase() : "blood";
  const collect = {
    specimen_type: collectForm.specimen_type || defType,
    container: collectForm.container || DEFAULT_CONTAINER[collectForm.specimen_type || defType] || "",
    volume: collectForm.volume || DEFAULT_VOLUME[collectForm.specimen_type || defType] || "",
    specimen_label: collectForm.specimen_label || [order.patient_name, order.test_name].filter(Boolean).join(" - "),
  };
  // Tests on the same visit still waiting for a specimen: one Collect takes them all (walkthrough, 8 Dec 2026).
  const siblings = (visitOrders ?? []).filter((o) => String(o.id) !== orderId);
  const uncollected = siblings.filter((o) => (o.status ?? "ordered") === "ordered");
  const [collectAll, setCollectAll] = useState(true);
  const collectMut = useMutation({
    mutationFn: async () => {
      const body = {
        specimen_type: collect.specimen_type,
        container: collect.container || undefined,
        volume: collect.volume || undefined,
        specimen_label: collect.specimen_label || undefined,
        notes: collectForm.notes || undefined,
      };
      const res = await api.hospital.lab.collect(orderId, body);
      if (collectAll) {
        for (const o of uncollected) {
          try {
            await api.hospital.lab.collect(o.id, { ...body, specimen_label: [order.patient_name, o.test_name].filter(Boolean).join(" - ") });
          } catch (e: any) {
            toast({ title: `${o.test_name ?? "Test"}: specimen not collected`, description: e?.message, variant: "destructive" });
          }
        }
      }
      return res;
    },
    onSuccess: () => {
      toast({ title: collectAll && uncollected.length ? `Specimens collected for ${uncollected.length + 1} tests - enter the results` : "Specimen collected - enter the result" });
      setCollectForm({ ...emptyCollect });
      setTab("result");
      invalidateAll();
    },
    onError: async (e: any) => {
      if (await handlePayFirst(e, "lab_order", orderId, payFirstRoles, toast, invalidateAll)) return;
      toast({ title: "Failed to collect specimen", description: e.message, variant: "destructive" });
    },
  });

  const rejectMut = useMutation({
    mutationFn: (reason: string) => api.hospital.lab.reject(orderId, { rejection_reason: reason }),
    onSuccess: () => { toast({ title: "Specimen rejected — order reopened for redraw" }); setTab("specimen"); invalidateAll(); },
    onError: (e: any) => toast({ title: "Failed to reject specimen", description: e.message, variant: "destructive" }),
  });

  const sendOutMut = useMutation({
    mutationFn: () => api.hospital.lab.sendOut(orderId, sendOutForm),
    onSuccess: () => { toast({ title: "Order sent out" }); setSendOutForm({ ...emptySendOut }); invalidateAll(); },
    onError: async (e: any) => {
      if (await handlePayFirst(e, "lab_order", orderId, payFirstRoles, toast, invalidateAll)) return;
      toast({ title: "Failed to send out", description: e.message, variant: "destructive" });
    },
  });

  function buildResultPayload() {
    return {
      parameters: params.filter((p) => p.name.trim() && p.value.trim()).map((p) => ({
        name: p.name.trim(), value: p.value.trim(), unit: p.unit.trim() || undefined, reference_range: p.reference_range.trim() || undefined,
        section: p.section || undefined,
      })),
      is_critical: resultForm.is_critical,
      notes: resultForm.notes || undefined,
    };
  }

  /** After saving: a critical result says who was alerted; anything else is a plain "saved". */
  function announceResult(r: any, saved: string) {
    const used: any[] = r?.stock_used ?? [];       // what the test uses, taken off the lab store by itself
    const taken = used.filter((u) => !u.none_left).map((u) => `${Number(u.quantity)} ${u.item_name}`);
    const missing = used.filter((u) => u.none_left).map((u) => u.item_name);
    const stock = [taken.length ? `Off the lab store: ${taken.join(", ")}.` : "", missing.length ? `None left on the shelf: ${missing.join(", ")}.` : ""].filter(Boolean).join(" ");
    if (!r?.result?.is_critical) { toast({ title: saved, description: stock || undefined }); return; }
    const n = r?.alert?.recipients?.length ?? 0;
    toast({
      title: n ? `Critical result - alert sent to ${n === 1 ? "the doctor" : `${n} staff`}` : "Critical result - no doctor found to alert",
      description: [(r.critical_lines ?? []).join("; "), n ? "It stays on their screen until they acknowledge it." : "Call the doctor on duty.", stock]
        .filter(Boolean).join(" "),
      variant: "destructive",
    });
  }

  const alertNowMut = useMutation({
    mutationFn: () => api.hospital.lab.alertCriticalNow(orderId),
    onSuccess: (r: any) => { announceResult({ result: { is_critical: true }, alert: r.alert }, ""); invalidateAll(); },
    onError: (e: any) => toast({ title: "Alert not sent", description: e.message, variant: "destructive" }),
  });

  const resultMut = useMutation({
    mutationFn: () => api.hospital.lab.recordResult(orderId, buildResultPayload()),
    onSuccess: (r: any) => {
      announceResult(r, "Result saved");
      setResultMode("view");
      invalidateAll();
      const next = siblings.find((o) => ["sample_collected", "processing", "sent_out"].includes(String(o.status)));
      if (next && onSwitchOrder) onSwitchOrder(next.id, "result");
    },
    onError: async (e: any) => {
      if (await handlePayFirst(e, "lab_order", orderId, payFirstRoles, toast, invalidateAll)) return;
      toast({ title: "Failed to save result", description: e.message, variant: "destructive" });
    },
  });

  const amendMut = useMutation({
    mutationFn: () => api.hospital.lab.amendResult(orderId, { ...buildResultPayload(), amendment_reason: amendReason }),
    onSuccess: (r: any) => {
      announceResult(r, "Result amended");
      setResultMode("view");
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Failed to amend result", description: e.message, variant: "destructive" }),
  });

  const verifyMut = useMutation({
    mutationFn: () => api.hospital.lab.verify(orderId, {}),
    onSuccess: () => { toast({ title: "Result verified and authenticated" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Failed to verify", description: e.message, variant: "destructive" }),
  });

  async function handleUploadReport() {
    if (!uploadFile) return;
    setUploading(true);
    try {
      await api.hospital.lab.uploadReport(orderId, uploadFile);
      toast({ title: "Report uploaded" });
      setUploadFile(null);
      invalidateAll();
    } catch (e: any) {
      toast({ title: "Upload failed", description: e.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  }

  const status = order.status;
  const canCollect   = status === "ordered";
  // One click (8 Dec 2026): collecting the specimen also receives it, so there is no "Receive specimen" step; an order
  // collected before that change can go straight to its result (the server receives it on save).
  const canReject    = ["sample_collected", "processing"].includes(status ?? "");
  const canSendOut   = !["resulted", "sent_out", "cancelled"].includes(status ?? "") && !result;
  const canRecordResult = !result && ["sample_collected", "processing", "sent_out"].includes(status ?? "");
  const canVerify    = !!result && !result.verified_at;
  const canAmend     = !!result && !!result.verified_at;
  const resultFormValid = params.some((p) => p.name.trim() && p.value.trim());

  if (pastVisit) return <EncounterStoryPanel encounterId={pastVisit} patientName={order.patient_name} patientMrn={order.patient_mrn} onClose={() => setPastVisit(null)} />;
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.default, "overflow-y-auto p-0 flex flex-col")} side="right">
        {isLoading && !data ? (
          <LoadingSkeleton />
        ) : (
          <>
            {/* Header */}
            <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <FlaskConical className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base leading-tight">{order.test_name ?? "Lab Order"}</SheetTitle>
                  <ShowMeHow guide="panel:lab" className="-ml-2 h-6 gap-1 px-2 text-xs text-primary" />
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="text-xs text-muted-foreground">{order.patient_name ?? `Patient ID ${order.patient_id}`}</span>
                    {order.patient_mrn && <Badge variant="outline" className="text-xs font-mono"><Mrn v={order.patient_mrn} /></Badge>}
                    <UrgencyBadge urgency={order.urgency} />
                    <StatusBadge status={status} />
                    {result?.is_critical && (
                      <Badge variant="outline" className="text-xs text-red-700 dark:text-red-400 border-red-500/30 bg-red-500/10 animate-pulse">Critical</Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">Order #{order.id} · Ordered {elapsed(order.ordered_at)} ago
                    {/* the laboratory takes a wrong test, or one ordered twice, off the record and its bill (client, 19 Dec 2026) */}
                    <RemoveFromRecordButton kind="lab" id={order.id} label={order.test_name ?? `Lab order #${order.id}`} onRemoved={onClose}
                      className="ml-2 h-6 gap-1 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700" />
                  </p>
                </div>
              </div>
              {(visitOrders?.length ?? 0) > 1 && (
                <div className="mt-3 rounded-md border-2 border-primary/30">
                  <p className="border-b bg-primary/10 px-3 py-2 text-sm font-semibold">
                    Tests on this visit: {visitOrders!.length}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">click a test to collect, enter or view it</span>
                  </p>
                  {/* capped: a visit with many tests used to fill the whole panel and squeeze the result form to nothing,
                      so "Enter result" showed no input fields (client, 29 Dec 2026) */}
                  <div ref={visitListRef} className="relative max-h-48 divide-y overflow-y-auto">
                  {visitOrders!.map((o, idx) => {
                    const on = String(o.id) === orderId;
                    const st = String(o.status ?? "ordered");
                    const step = ["verified", "completed"].includes(st) ? "Verified" : st === "resulted" ? "Resulted - verify"
                      : ["collected", "received", "processing", "in_progress"].includes(st) ? "Enter result" : "Collect specimen";
                    const done = ["resulted", "verified", "completed"].includes(st);
                    return (
                      <button key={o.id} type="button" disabled={on} data-open-test={on ? "" : undefined}
                              onClick={() => onSwitchOrder?.(o.id, tab)}
                              className={cn("flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm",
                                on ? "bg-primary/10 font-semibold" : "hover:bg-muted/50")}>
                        <span className="flex min-w-0 items-center gap-2 truncate">
                          <span className={cn("inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                            on ? "bg-primary text-primary-foreground" : done ? "bg-green-600 text-white" : "bg-muted")}>{done ? "✓" : idx + 1}</span>
                          {o.test_name ?? `#${o.id}`}
                        </span>
                        <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11px]",
                          done ? "border-green-500/50 text-green-700 dark:text-green-400" : "border-amber-500/50 text-amber-700 dark:text-amber-400")}>{step}</span>
                      </button>
                    );
                  })}
                  </div>
                  {/* the visit's finished results on one A4 sheet, to save paper (client, 26 Dec 2026); untick any in the report */}
                  {(() => {
                    const ready = visitOrders!.filter((o) => ["verified", "completed"].includes(String(o.status)));
                    return ready.length > 1 ? (
                      <div className="flex items-center justify-between gap-2 border-t px-3 py-2" data-tour-id="lab-print-together">
                        <span className="text-xs text-muted-foreground">{ready.length} results ready: print them on one page</span>
                        <ViewReportButton kind="lab" orderIds={[ready[0].id]} others={ready} withOthers label={`Print ${ready.length} results together`} className="h-7 text-xs" />
                      </div>
                    ) : null;
                  })()}
                </div>
              )}
            </SheetHeader>

            {/* Tabs */}
            <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col min-h-[22rem]">
              <TabsList className="mx-5 mt-3 bg-muted border border-border shrink-0 flex-wrap h-auto">
                <TabsTrigger value="detail">Detail</TabsTrigger>
                <TabsTrigger value="specimen">Specimen</TabsTrigger>
                <TabsTrigger value="result" data-tour-id="lab-result-tab">Result</TabsTrigger>
                <TabsTrigger value="history">History</TabsTrigger>
              </TabsList>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                {/* ── Detail ── */}
                <TabsContent value="detail" className="mt-0 space-y-4">
                  {held && (
                    <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="flex-1">
                        <p className="font-semibold">Awaiting payment: no specimen and no result until it is paid</p>
                        <p className="mt-0.5">{payment?.reason}</p>
                      </div>
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void showHold()}>Options</Button>
                    </div>
                  )}
                  {/* HMO patient: what the plan covers on this visit, per item (walkthrough, 8 Dec 2026). Nothing for private. */}
                  {order.encounter_id && <HmoServicesCheck encounterId={order.encounter_id} />}
                  <section>
                    <SectionLabel icon={<User className="h-3.5 w-3.5" />} label="Patient" />
                    <DetailRow label="Name"   value={order.patient_name} />
                    <DetailRow label="MRN"    value={order.patient_mrn && <Mrn v={order.patient_mrn} />} mono />
                    <DetailRow label="Gender" value={order.patient_gender} />
                    <DetailRow label="DOB"    value={order.patient_dob} />
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="Order Details" />
                    <DetailRow label="Test"        value={order.test_name} />
                    <DetailRow label="LOINC Code"  value={order.loinc_code} mono />
                    <DetailRow label="Sample Type" value={order.sample_type} />
                    <DetailRow label="Ordered by"  value={order.ordered_by_name ?? (order.ordered_by ? "Unknown staff" : undefined)} />
                    <DetailRow label="Ordered at"  value={order.ordered_at
                      ? new Date(order.ordered_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
                      : undefined}
                    />
                    {status === "sent_out" && order.external_lab && (
                      <DetailRow label="Sent to" value={order.external_lab} accent="text-cyan-700 dark:text-cyan-400" />
                    )}
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<ShieldCheck className="h-3.5 w-3.5" />} label="Workflow" />
                    <WorkflowProgress status={status} verified={!!result?.verified_at} />
                  </section>
                  {canSendOut && (
                    <>
                      <Separator />
                      <section className="space-y-2">
                        <SectionLabel icon={<SendHorizonal className="h-3.5 w-3.5" />} label="Send to External Lab" />
                        <Input placeholder="External lab name, e.g. MLSCN Lagos" value={sendOutForm.external_lab}
                          onChange={e => setSendOutForm(f => ({ ...f, external_lab: e.target.value }))} />
                        <Input placeholder="Notes (optional)" value={sendOutForm.notes}
                          onChange={e => setSendOutForm(f => ({ ...f, notes: e.target.value }))} />
                        <Button size="sm" variant="outline" className="w-full gap-1.5 text-cyan-700 dark:text-cyan-400 border-cyan-500/30"
                          disabled={!sendOutForm.external_lab.trim() || sendOutMut.isPending}
                          onClick={() => sendOutMut.mutate()}>
                          {sendOutMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SendHorizonal className="h-3.5 w-3.5" />}
                          Send Out
                        </Button>
                      </section>
                    </>
                  )}
                </TabsContent>

                {/* ── Specimen ── */}
                <TabsContent value="specimen" className="mt-0 space-y-4">
                  <section className="space-y-2">
                    <SectionLabel icon={<TestTube className="h-3.5 w-3.5" />} label="Specimen History" />
                    {specimens.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No specimen collected yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {specimens.map((s: any) => (
                          <div key={s.id} className="rounded-md border p-2 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-medium capitalize">{s.specimen_type}{s.specimen_label ? ` · ${s.specimen_label}` : ""}</span>
                              <SpecimenStatusBadge status={s.status} />
                            </div>
                            <div className="text-muted-foreground">
                              {[s.container, s.volume].filter(Boolean).join(" · ") || "—"}
                            </div>
                            <div className="text-muted-foreground">
                              Collected by {s.collected_by_name ?? (s.collected_by ? "staff" : "—")} · {elapsed(s.collected_at)} ago
                              {s.received_at && ` · received ${elapsed(s.received_at)} ago`}
                            </div>
                            {s.rejection_reason && (
                              <p className="text-red-700 dark:text-red-400">Rejected: {s.rejection_reason}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                  {canCollect && (
                    <>
                      <Separator />
                      <section className="space-y-2">
                        <SectionLabel icon={<Droplets className="h-3.5 w-3.5" />} label="Collect Specimen" />
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <Label className="text-xs">Specimen type</Label>
                            <Select value={collect.specimen_type} onValueChange={v => setCollectForm(f => ({ ...f, specimen_type: v, container: "" }))}>
                              <SelectTrigger><SelectValue placeholder="Specimen type" /></SelectTrigger>
                              <SelectContent>
                                {SPECIMEN_TYPES.map(t => <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Container</Label>
                            <Select value={collect.container} onValueChange={v => setCollectForm(f => ({ ...f, container: v }))}>
                              <SelectTrigger><SelectValue placeholder="Container" /></SelectTrigger>
                              <SelectContent>{CONTAINERS.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Volume</Label>
                            <Select value={collect.volume} onValueChange={v => setCollectForm(f => ({ ...f, volume: v }))}>
                              <SelectTrigger><SelectValue placeholder="Volume" /></SelectTrigger>
                              <SelectContent>{VOLUMES.map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Specimen label</Label>
                            <Input value={collect.specimen_label}
                              onChange={e => setCollectForm(f => ({ ...f, specimen_label: e.target.value }))} />
                          </div>
                        </div>
                        <Textarea rows={2} placeholder="Notes (optional)" value={collectForm.notes}
                          onChange={e => setCollectForm(f => ({ ...f, notes: e.target.value }))} />
                        {uncollected.length > 0 && (
                          <label className="flex items-center gap-2 text-xs">
                            <input type="checkbox" checked={collectAll} onChange={(e) => setCollectAll(e.target.checked)} />
                            Also collect for {uncollected.map((o) => o.test_name ?? `#${o.id}`).join(", ")} (same visit)
                          </label>
                        )}
                        <Button size="sm" className="w-full gap-1.5" disabled={collectMut.isPending} onClick={() => collectMut.mutate()}>
                          {collectMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Droplets className="h-3.5 w-3.5" />}
                          {collectAll && uncollected.length ? `Collect specimens (${uncollected.length + 1} tests)` : "Collect Specimen"}
                        </Button>
                      </section>
                    </>
                  )}
                </TabsContent>

                {/* ── Result ── */}
                <TabsContent value="result" className="mt-0 space-y-4">
                  {result && resultMode === "view" ? (
                    <section className="space-y-3">
                      {result.verified_at ? (
                        <div className="rounded-md border border-green-500/30 bg-green-500/5 p-3 space-y-1">
                          <div className="flex items-center gap-1.5 text-green-700 dark:text-green-400 text-sm font-medium">
                            <CheckCircle2 className="h-4 w-4" /> Verified & Authenticated
                          </div>
                          <p className="text-xs text-muted-foreground">
                            By {result.verified_by_name ?? result.verified_by} · {new Date(result.verified_at).toLocaleString()}
                          </p>
                        </div>
                      ) : (
                        <div className="rounded-md border border-yellow-500/30 bg-yellow-500/5 p-2 text-xs text-yellow-700 dark:text-yellow-400">
                          Awaiting verification
                        </div>
                      )}
                      <div className="rounded-md border p-3 space-y-1 text-sm">
                        <p className="font-medium">{result.result_summary ?? "—"}</p>
                        {result.interpretation && (
                          <Badge variant="outline" className="text-xs capitalize">{result.interpretation}</Badge>
                        )}
                        {result.reference_range && (
                          <p className="text-xs text-muted-foreground">Reference: {result.reference_range}</p>
                        )}
                        {result.notes && <p className="text-xs text-muted-foreground">{result.notes}</p>}
                        {(result.result_data?.analytes ?? []).length > 0 && (
                          <div className="mt-2 space-y-0.5 border-t pt-2">
                            {(result.result_data.analytes as any[]).map((a: any, i: number) => {
                              const f = a.is_critical ? "CRITICAL" : lineFlag(String(a.observed_value ?? ""), a.reference_range ?? "");
                              return (
                                <div key={i} className={cn("flex justify-between gap-2 text-xs", f && "font-semibold text-red-700 dark:text-red-400")}>
                                  <span>{a.name}</span>
                                  <span>
                                    {a.observed_value}{a.unit ? ` ${a.unit}` : ""}
                                    {a.reference_range && <span className="font-normal text-muted-foreground"> ({a.reference_range})</span>}
                                    {f && ` ${f}`}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <p className="text-xs text-muted-foreground">Resulted by {result.resulted_by_name ?? result.resulted_by} · {elapsed(result.resulted_at)} ago</p>
                      </div>

                      {result.is_critical ? (
                        <div className="space-y-1 rounded-md border border-red-500/40 bg-red-500/5 p-2 text-xs">
                          <p className="flex items-center gap-1.5 font-medium text-red-700 dark:text-red-400">
                            <AlertTriangle className="h-3.5 w-3.5" />Critical alert
                          </p>
                          {!orderAlert ? <p className="text-muted-foreground">No alert on record for this result.</p> : (
                            <>
                              <p>
                                Sent {orderAlert.minutes_ago < 1 ? "just now" : `${orderAlert.minutes_ago} min ago`} to{" "}
                                {(orderAlert.sent_to ?? []).map((s: any) => s.name).join(", ") || "nobody - no doctor found"}
                              </p>
                              {(orderAlert.acks ?? []).map((a: any, i: number) => (
                                <p key={i} className="text-green-700 dark:text-green-400">
                                  Seen by {a.name}{a.at ? ` at ${new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
                                  {a.note ? ` - "${a.note}"` : ""}
                                </p>
                              ))}
                              {(orderAlert.unseen ?? []).length > 0 && (
                                <p className={cn("font-medium", orderAlert.minutes_ago >= 15 ? "text-red-700 dark:text-red-400" : "text-amber-700")}>
                                  Not seen yet: {orderAlert.unseen.join(", ")}{orderAlert.minutes_ago >= 15 ? " - call the ward / doctor" : ""}
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      ) : (
                        <Button size="sm" variant="outline" className="w-full gap-1.5 border-red-400 text-red-700 hover:bg-red-50 dark:text-red-400"
                          disabled={alertNowMut.isPending} onClick={() => alertNowMut.mutate()}>
                          {alertNowMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                          Critical - alert the doctor & nurse now
                        </Button>
                      )}

                      {!result.verified_at && (
                        <Button size="sm" variant="outline" className="w-full" onClick={() => setResultMode("edit")}>
                          Edit Result
                        </Button>
                      )}

                      {/* One report per test (walkthrough, 9 Dec 2026); "Email results" in the report window can send the
                          visit's other verified tests in the same email, each as its own report */}
                      <ViewReportButton kind="lab" orderIds={[orderId]}
                        others={(visitOrders ?? []).filter((o) => ["verified", "completed"].includes(String(o.status)))}
                        label="View report" className="w-full" />

                      {result.verified_at && (
                        <>
                          {(order.external_lab || order.sent_out_at || result.report_file_url) && (
                            <>
                              <Separator />
                              <section className="space-y-2">
                                <SectionLabel icon={<Upload className="h-3.5 w-3.5" />} label="External lab's own report" />
                                {result.report_file_url ? (
                                  <Button size="sm" variant="outline" className="w-full gap-1.5"
                                    onClick={() => window.open(api.hospital.lab.reportUrl(result.report_file_url.split("/").pop()), "_blank")}>
                                    <Eye className="h-3.5 w-3.5" /> View attached file
                                  </Button>
                                ) : (
                                  <div className="space-y-2">
                                    <p className="text-xs text-muted-foreground">Sent out to {order.external_lab ?? "an external lab"}: attach their report if they sent one.</p>
                                    <Input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp"
                                      onChange={e => setUploadFile(e.target.files?.[0] ?? null)} className="cursor-pointer text-xs" />
                                    <Button size="sm" variant="outline" className="w-full gap-1.5"
                                      disabled={!uploadFile || uploading} onClick={handleUploadReport}>
                                      {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                                      {uploading ? "Uploading…" : "Attach file"}
                                    </Button>
                                  </div>
                                )}
                              </section>
                            </>
                          )}
                          <Separator />
                          <Button size="sm" variant="ghost" className="w-full text-orange-500" onClick={() => setResultMode("amend")}>
                            Amend Result…
                          </Button>
                        </>
                      )}
                    </section>
                  ) : (
                    <section className="space-y-3">
                      {resultMode === "amend" && (
                        <div className="rounded-md border border-orange-500/30 bg-orange-500/5 p-2 text-xs text-orange-500">
                          Amending a verified result — the prior result stays on record and this creates a new, unverified version.
                        </div>
                      )}
                      {(
                        <div className="space-y-3" data-tour-id="lab-result-lines" onKeyDownCapture={moveValue}>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span>{linesLocked && linesSource
                              ? <>Lines from {linesSource} - type each observed value; this is what prints on the report. The <b>down</b> and <b>up</b> arrow keys move between the values.</>
                              : <>{brand("One line per investigation - this is what prints on the report (Scancare template).")}</>}</span>
                            <span className="flex gap-1">
                              {linesLocked && (
                                <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setLinesLocked(false)}>
                                  Edit lines
                                </Button>
                              )}
                              <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setTemplateOpen(true)}>
                                Change this test's template
                              </Button>
                            </span>
                          </div>
                          <div className="grid grid-cols-[1.4fr_1fr_0.8fr_1fr_28px] gap-1.5 text-xs font-medium text-muted-foreground">
                            <span>Investigation</span><span>Observed value</span><span>Units</span><span>Normal range</span><span />
                          </div>
                          {params.map((p, i) => {
                            // Sub-headings as on the printed report (Macroscopy, Microscopy, Culture, Sensitivity ...)
                            const head = p.section && p.section !== params[i - 1]?.section ? p.section : null;
                            const sectionCount = p.section ? params.filter(x => x.section === p.section).length : 0;
                            const sectionFilled = p.section ? params.some(x => x.section === p.section && x.value.trim()) : false;
                            const folded = !!p.section && FOLDED_SECTIONS.includes(p.section) && !openSections.has(p.section) && !sectionFilled;
                            return (
                            <div key={i} className="contents">
                            {head && (
                              <button type="button"
                                className="mt-1 flex w-full items-center gap-1 border-b pb-0.5 text-left text-[11px] font-semibold uppercase tracking-wide text-primary"
                                onClick={() => setOpenSections(s => { const n = new Set(s); if (folded) n.add(head); else n.delete(head); return n; })}>
                                {FOLDED_SECTIONS.includes(head) ? (folded ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />) : null}
                                {head}
                                {folded && <span className="font-normal normal-case text-muted-foreground"> - {sectionCount} lines, click to open</span>}
                              </button>
                            )}
                            {!folded && (
                            <div className="grid grid-cols-[1.4fr_1fr_0.8fr_1fr_28px] items-center gap-1.5">
                              <Input className={cn("h-8 text-xs", linesLocked && "border-transparent bg-muted/60 font-medium")} value={p.name}
                                readOnly={linesLocked} tabIndex={linesLocked ? -1 : 0} placeholder="Investigation"
                                onChange={e => setParams(ps => ps.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                              <div className="relative">
                                {p.options?.length ? (
                                  // Qualitative line: a dropdown, as on Hope's result screen
                                  <Select value={p.value || undefined}
                                    onValueChange={v => setParams(ps => ps.map((x, j) => j === i ? { ...x, value: v } : x))}>
                                    <SelectTrigger data-observed className={cn("h-8 text-xs", qualAbnormal(p.value, p.reference_range) && "font-semibold text-red-700 dark:text-red-400")}>
                                      <SelectValue placeholder="Select" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {Array.from(new Set([...(p.value && !p.options.includes(p.value) ? [p.value] : []), ...p.options])).map(o => (
                                        <SelectItem key={o} value={o} className="text-xs">{o}</SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                ) : (
                                <Input data-observed value={p.value} autoFocus={i === 0}
                                  inputMode={/\d/.test(p.reference_range) ? "decimal" : undefined}
                                  className={cn("h-8 text-xs", lineFlag(p.value, p.reference_range) && "border-red-500 pr-6 font-semibold text-red-700 dark:text-red-400")}
                                  placeholder={/\d/.test(p.reference_range) ? "Number" : p.unit ? "Value" : "e.g. Negative"}
                                  onChange={e => setParams(ps => ps.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
                                )}
                                {lineFlag(p.value, p.reference_range) && (
                                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs font-bold text-red-600">
                                    {lineFlag(p.value, p.reference_range)}
                                  </span>
                                )}
                              </div>
                              <Input className={cn("h-8 text-xs", linesLocked && "border-transparent bg-muted/60")} value={p.unit}
                                readOnly={linesLocked} tabIndex={linesLocked ? -1 : 0} placeholder={linesLocked ? "" : "Units"}
                                onChange={e => setParams(ps => ps.map((x, j) => j === i ? { ...x, unit: e.target.value } : x))} />
                              <Input className={cn("h-8 text-xs", linesLocked && "border-transparent bg-muted/60")} value={p.reference_range}
                                readOnly={linesLocked} tabIndex={linesLocked ? -1 : 0} placeholder={linesLocked ? "" : "Normal range"}
                                onChange={e => setParams(ps => ps.map((x, j) => j === i ? { ...x, reference_range: e.target.value } : x))} />
                              <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove line"
                                disabled={params.length === 1 || linesLocked} onClick={() => setParams(ps => ps.filter((_, j) => j !== i))}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                            )}
                            </div>
                            );
                          })}
                          <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => { setLinesLocked(false); setParams(ps => [...ps, blankParam()]); }}>
                            <Plus className="h-3.5 w-3.5" /> Add line
                          </Button>
                          <Button type="button" size="sm" variant={resultForm.is_critical ? "destructive" : "outline"}
                            className={cn("w-full gap-1.5", !resultForm.is_critical && "border-red-400 text-red-700 hover:bg-red-50 dark:text-red-400")}
                            data-tour-id="lab-critical-button" onClick={() => setResultForm(f => ({ ...f, is_critical: !f.is_critical }))}>
                            <AlertTriangle className="h-3.5 w-3.5" />
                            {resultForm.is_critical ? "Critical: the doctor and nurse are alerted when you save (click to undo)" : "Critical - alert the doctor & nurse"}
                          </Button>
                          <p className="text-xs text-muted-foreground">
                            Red = outside the normal range. A value beyond the critical limits (Reference ranges tab) alerts the doctor and nurse by itself.
                          </p>
                        </div>
                      )}
                      <div className="space-y-1">
                        <Label>Notes</Label>
                        <Textarea rows={2} value={resultForm.notes}
                          onChange={e => setResultForm(f => ({ ...f, notes: e.target.value }))} placeholder="Clinical notes..." />
                      </div>
                      {resultMode === "amend" && (
                        <div className="space-y-1">
                          <Label>Amendment Reason *</Label>
                          <Textarea rows={2} value={amendReason} onChange={e => setAmendReason(e.target.value)}
                            placeholder="Why is this result being corrected?" />
                        </div>
                      )}
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="flex-1"
                          onClick={() => setResultMode("view")}>Cancel</Button>
                        <Button size="sm" className="flex-1 gap-1.5"
                          disabled={
                            !resultFormValid ||
                            (resultMode === "amend" ? !amendReason.trim() || amendMut.isPending : resultMut.isPending)
                          }
                          onClick={() => resultMode === "amend" ? amendMut.mutate() : resultMut.mutate()}>
                          {(resultMode === "amend" ? amendMut.isPending : resultMut.isPending) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {resultMode === "amend" ? "Save Amendment" : "Save Result"}
                        </Button>
                      </div>
                    </section>
                  )}
                </TabsContent>

                {/* ── History ── */}
                <TabsContent value="history" className="mt-0 space-y-4">
                  <section className="space-y-2">
                    <SectionLabel icon={<History className="h-3.5 w-3.5" />} label="Amendment Trail — This Order" />
                    {resultVersions.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No results recorded yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {resultVersions.map((v: any) => (
                          <div key={v.id} className="rounded-md border p-2 text-xs space-y-0.5">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{v.result_summary ?? "—"}</span>
                              {v.verified_at
                                ? <Badge variant="outline" className="text-xs text-green-700 dark:text-green-400 border-green-500/30">verified</Badge>
                                : <Badge variant="outline" className="text-xs text-yellow-700 dark:text-yellow-400 border-yellow-500/30">unverified</Badge>}
                            </div>
                            <p className="text-muted-foreground">{elapsed(v.resulted_at)} ago by {v.resulted_by}</p>
                            {v.amendment_reason && <p className="text-orange-500">Amended: {v.amendment_reason}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                  <Separator />
                  <section className="space-y-2">
                    <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="Earlier lab results" />
                    {patientHistory.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No other resulted lab tests for this patient.</p>
                    ) : (
                      <>
                      {printablePast.length > 1 && (
                        <PrintTogetherBar picked={pickedPast} onClear={() => setPickedPast([])}
                          quick={pastSameDay.length > 1 ? { label: `Tick the ${pastSameDay.length} from ${historyDate(pastSameDay[0].ordered_at).split(",")[0]}`,
                            onPick: () => setPickedPast(pastSameDay.map((h: any) => String(h.id))) } : null} />
                      )}
                      <ul className="divide-y rounded-md border">
                        {(allPast ? patientHistory : patientHistory.slice(0, 12)).map((h: any) => (
                          <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                            <span className="w-28 shrink-0 font-semibold">{historyDate(h.ordered_at).split(",")[0]}</span>
                            <span className="min-w-0 flex-1">{h.test_name || "Lab test"}{h.is_critical && <Badge variant="outline" className="ml-1.5 border-red-500/40 text-xs text-red-700 dark:text-red-400">critical</Badge>}</span>
                            {h.has_result === false ? <span className="text-xs text-muted-foreground">No result was written{h.external_source ? " in Hope" : ""}</span>
                              : <ViewReportButton kind="lab" orderIds={[h.id]} className="h-7 text-xs" />}
                            {h.has_result !== false && printablePast.length > 1 && (
                              <PickBox checked={pickedPast.includes(String(h.id))} className="m-0"
                                onChange={(on) => setPickedPast((p) => (on ? [...p, String(h.id)] : p.filter((x) => x !== String(h.id))))} />
                            )}
                            {h.encounter_id && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setPastVisit(Number(h.encounter_id))}>Whole visit</Button>}
                          </li>
                        ))}
                        {patientHistory.length > 12 && <li className="px-3 py-1.5 text-center"><Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAllPast((v) => !v)}>{allPast ? "Show fewer" : `Show all ${patientHistory.length}`}</Button></li>}
                      </ul>
                      </>
                    )}
                  </section>
                </TabsContent>
              </div>
            </Tabs>

            {/* Footer action bar */}
            <Separator className="shrink-0" />
            <div className="px-5 py-3 flex flex-wrap gap-2 shrink-0">
              {canCollect && (
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setTab("specimen")}>
                  <Droplets className="h-3.5 w-3.5" /> Collect Specimen
                </Button>
              )}
              {canReject && (
                <Button size="sm" variant="outline" className="gap-1.5 text-red-500 border-red-500/30 hover:bg-red-500/10"
                  disabled={rejectMut.isPending}
                  onClick={() => { const reason = window.prompt("Rejection reason:"); if (reason && reason.trim()) rejectMut.mutate(reason.trim()); }}>
                  <XCircle className="h-3.5 w-3.5" /> Reject Specimen
                </Button>
              )}
              {canSendOut && (
                <Button size="sm" variant="outline" className="gap-1.5 text-cyan-700 dark:text-cyan-400 border-cyan-500/30" onClick={() => setTab("detail")}>
                  <SendHorizonal className="h-3.5 w-3.5" /> Send Out
                </Button>
              )}
              {canRecordResult && (
                <Button size="sm" className="gap-1.5" onClick={() => { setTab("result"); if (result && resultMode === "view") setResultMode("edit"); }}>
                  <FlaskConical className="h-3.5 w-3.5" /> Record Result
                </Button>
              )}
              {canVerify && <HelpHint id="lab-verify-gate" className="self-center" />}
              {canVerify && (
                <Button size="sm" className="gap-1.5 bg-green-600 hover:bg-green-700"
                  data-tour-id="lab-verify-button"
                  disabled={verifyMut.isPending}
                  onClick={() => { if (window.confirm("Verify and authenticate this result? Once verified it can only be corrected via an amendment.")) verifyMut.mutate(); }}>
                  {verifyMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Verify & Authenticate
                </Button>
              )}
              {canAmend && resultMode === "view" && (
                <Button size="sm" variant="outline" className="gap-1.5 text-orange-500 border-orange-500/30"
                  onClick={() => { setTab("result"); setResultMode("amend"); }}>
                  Amend Result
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
        <Dialog open={templateOpen} onOpenChange={setTemplateOpen}>
          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader><DialogTitle>{order.test_name}</DialogTitle><DialogDescription>The lines every result of this test opens with.</DialogDescription></DialogHeader>
            {templateOpen && <TemplateEditor testName={order.test_name ?? ""} onSaved={reloadLines} />}
          </DialogContent>
        </Dialog>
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
