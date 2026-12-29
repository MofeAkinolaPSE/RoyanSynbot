import { Mrn } from "@/components/shared/Mrn";
import { OrderTestsDialog, patientLabel } from "@/components/lab/OrderTestsDialog";
import { CareTag, PayerTag } from "@/components/shared/PayerTag";
import { DepartmentHistory, PatientDeptHistory } from "@/components/shared/DepartmentHistory";
import { FrontDeskWalkIns } from "@/components/frontdesk/FrontDeskWalkIns";
import { useEffect, useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DoneTodayCard, doneByVisit, type DoneRow } from "@/components/shared/DoneTodayCard";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  FlaskConical, AlertTriangle, Clock, CheckCircle2, RefreshCw,
  Loader2, Timer, Activity, Ruler, Plus, Trash2, Search, TestTube, ClipboardPlus, ClipboardList,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { AlertBanner } from "@/components/AlertBanner";
import { InlineWarning } from "@/components/InlineWarning";
import { LabWorkspacePanel } from "@/components/lab/LabWorkspacePanel";
import { OpenTestsDialog, type OpenStage } from "@/components/lab/OpenTestsDialog";
import { LabCatalogTab } from "@/components/lab/LabCatalogTab";
import { ResultTemplatesTab } from "@/components/lab/ResultTemplatesTab";
import { TestItemsTab } from "@/components/lab/TestItemsTab";
import { ageSex } from "@/lib/age";
import {
  StatusBadge, UrgencyBadge, elapsed, URGENCY_LEFT_BORDER,
} from "@/components/lab/lab-shared";

/** What the tests on a row cost, for pointing at them: each one's price, on its bill or from the price list. */
function testCost(group: { test_name?: string; price?: number | null; price_bill?: string | null }[]): string {
  const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  const line = (o: (typeof group)[number]) =>
    `${group.length > 1 ? `${o.test_name}: ` : ""}${o.price == null ? "no price set" : naira(o.price)}${o.price != null ? (o.price_bill ? ` (on bill ${o.price_bill})` : " (price list, not billed yet)") : ""}`;
  const priced = group.filter((o) => o.price != null);
  const total = priced.reduce((s, o) => s + Number(o.price), 0);
  return [...group.map(line), group.length > 1 && priced.length ? `Total: ${naira(total)}` : ""].filter(Boolean).join("\n");
}

// ─── Types ────────────────────────────────────────────────────────────────────
interface LabOrder {
  id: string;
  lab_order_id?: string;
  patient_id?: string | number;
  test_name?: string;
  loinc_code?: string;
  urgency?: string;
  status?: string;
  ordered_at?: string;
  sample_type?: string;
  sample_collected_at?: string;
  ordered_by?: string;
  notes?: string;
  encounter_id?: string | number;
  is_critical?: boolean;
  result_value?: string;
  result_unit?: string;
  result_summary?: string;
  reference_range?: string;
  result_data?: Record<string, any>;
  external_lab?: string;
  report_file_url?: string;
  // Enriched patient fields
  patient_name?: string;
  patient_mrn?: string;
  patient_gender?: string;
  patient_dob?: string;
  patient_blood_group?: string;
  patient_phone?: string;
  price?: number | null;        // on its bill, or the price list's
  price_bill?: string | null;
}

interface TurnaroundStat {
  test_name?: string;
  avg_minutes?: number;
  count?: number;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function Laboratory() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [tab, setTab]                   = useState("orders");
  const [stockTip, setStockTip]         = useState(() => localStorage.getItem("lab-stock-used-tip") !== "seen");
  const [urgencyFilter, setUrgencyFilter] = useState("all");
  // "active" = still to do, any day (the default, like Queue & Flow); finished ones move to "Done today"
  const [statusFilter, setStatusFilter]   = useState("active");
  const [searchTerm, setSearchTerm]       = useState("");
  const [historyOf, setHistoryOf]         = useState<any | null>(null);      // a patient found by the search: their past results

  // Workspace panel state
  const [panelOrder, setPanelOrder]           = useState<LabOrder | null>(null);
  const [panelInitialTab, setPanelInitialTab] = useState<string | undefined>(undefined);
  // the Pending / Processing card opens every test behind its number, from any day (client, 29 Dec 2026)
  const [openStage, setOpenStage] = useState<OpenStage | null>(null);

  // Page-level (master-data) dialogs
  const [refRangeOpen, setRefRangeOpen] = useState(false);
  const [rrForm, setRrForm]             = useState<Record<string, any>>({ test_name: "", unit: "", normal_low: "", normal_high: "" });

  // "Order tests": null closed, {} open, {patient} open for that patient
  const [ordering, setOrdering] = useState<{ patient?: any } | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo]     = useState("");
  // choosing days looks at every order of those days, finished ones too
  const setDates = (f: string, t: string) => { setFrom(f); setTo(t); if ((f || t) && statusFilter === "active") setStatusFilter("all"); };
  const days = { date_from: from || undefined, date_to: to || undefined };

  // ── Queries ──────────────────────────────────────────────────────────────
  const { data: ordersData, isLoading: ordersLoading, refetch, isFetching } = useQuery({
    queryKey: ["lab-orders", urgencyFilter, statusFilter, from, to],
    queryFn: () => api.hospital.lab.listOrders({
      ...(urgencyFilter !== "all" && { urgency: urgencyFilter }),
      ...days, ...((from || to) && { limit: 500 }),
      ...(statusFilter === "active" ? { view: "active" as const } : statusFilter !== "all" && { status: statusFilter }),
    }),
    refetchInterval: 30_000,
  });
  const { data: doneData } = useQuery({
    queryKey: ["lab-orders", "done-today"],
    queryFn: () => api.hospital.lab.listOrders({ view: "done" }),
    refetchInterval: 30_000,
  });
  const doneRows: DoneRow[] = doneByVisit(doneData?.orders ?? [], (o) => o.test_name ?? "Lab test", (o) => o.updated_at);
  const rawOrders: LabOrder[] = Array.isArray(ordersData?.orders)
    ? ordersData.orders
    : Array.isArray(ordersData) ? ordersData : [];

  // Client-side search filter
  // the box looks through every order of every patient, whatever day or status, not only those on the screen (17 Dec 2026)
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(searchTerm.trim()), 300); return () => clearTimeout(t); }, [searchTerm]);
  const searching = term.length >= 2 && searchTerm.trim().length >= 2;
  const { data: foundData, isFetching: finding } = useQuery({
    queryKey: ["lab-orders", "search", term, from, to], queryFn: () => api.hospital.lab.listOrders({ search: term, ...days, limit: 100 }), enabled: searching, placeholderData: (p: any) => p,
  });
  const { data: foundPeople } = useQuery({
    queryKey: ["patients-search", "lab", term], queryFn: () => api.hospital.patients.search(term), enabled: searching,
  });
  const people: any[] = searching ? (foundPeople?.patients ?? []).slice(0, 5) : [];
  const orders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return rawOrders;
    if (searching && foundData?.orders) return foundData.orders as LabOrder[];
    return rawOrders.filter(o =>
      (o.patient_name ?? "").toLowerCase().includes(q) ||
      (o.patient_mrn  ?? "").toLowerCase().includes(q) ||
      (o.test_name    ?? "").toLowerCase().includes(q) ||
      String(o.id).includes(q)
    );
  }, [rawOrders, searchTerm, searching, foundData]);

  // One queue row per patient visit (walkthrough, 8 Dec 2026): a patient's 3 tests are one row, worked in one panel.
  const visitKey = (o: LabOrder) => o.encounter_id ? `e${o.encounter_id}` : `p${o.patient_id}-${String(o.ordered_at ?? "").slice(0, 10)}`;
  const visitGroups = useMemo(() => {
    const m = new Map<string, LabOrder[]>();
    for (const o of orders) {
      const k = visitKey(o);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(o);
    }
    return Array.from(m.values());
  }, [orders]);
  const [panelVisit, setPanelVisit] = useState<LabOrder[] | null>(null);

  const { data: statsData } = useQuery({
    queryKey: ["lab-stats"],
    queryFn: () => api.hospital.lab.stats(),
    refetchInterval: 30_000,
  });

  const { data: tatData } = useQuery({
    queryKey: ["lab-turnaround"],
    queryFn: () => api.hospital.lab.turnaround(),
    enabled: tab === "turnaround",
    staleTime: 120_000,
  });
  const tatStats: TurnaroundStat[] = Array.isArray(tatData?.stats)
    ? tatData.stats
    : Array.isArray(tatData?.records)
    ? tatData.records.map((r: any) => ({ test_name: r.test_name, avg_minutes: r.turnaround_minutes, count: 1 }))
    : Array.isArray(tatData) ? tatData : [];

  const { data: critData } = useQuery({
    queryKey: ["lab-critical"],
    queryFn: () => api.hospital.lab.critical(),
    refetchInterval: 30_000,
  });
  // Rows here are royan_lab_results rows (not orders) — `id` is the result id,
  // `lab_order_id` is the order to open.
  const critResults: LabOrder[] = Array.isArray(critData?.orders)
    ? critData.orders
    : Array.isArray(critData?.critical_results)
    ? critData.critical_results
    : Array.isArray(critData) ? critData : [];
  // item 4.1: who each critical alert went to and who has seen it
  const { data: alertsData } = useQuery({
    queryKey: ["lab-critical-alerts", "recent"],
    queryFn: () => api.hospital.lab.criticalAlerts({ hours: 72 }),
    refetchInterval: 30_000,
  });
  const alertByOrder: Record<string, any> = {};
  for (const a of alertsData?.alerts ?? []) if (!alertByOrder[String(a.lab_order_id)]) alertByOrder[String(a.lab_order_id)] = a;

  const { data: refRangeData, isLoading: rrLoading } = useQuery({
    queryKey: ["lab-ref-ranges"],
    queryFn: () => api.hospital.lab.listReferenceRanges(),
    enabled: tab === "references",
    staleTime: 300_000,
  });
  const refRanges: any[] = Array.isArray(refRangeData?.ranges) ? refRangeData.ranges : [];

  // KPI values
  const pending          = statsData?.pending           ?? 0;
  const sampleCollecting = statsData?.sample_collecting ?? 0;
  const processing       = statsData?.processing        ?? 0;
  const statOverdue      = statsData?.stat_overdue      ?? 0;
  const urgentOverdue    = statsData?.urgent_overdue    ?? 0;
  const criticalActive   = critResults.length;

  // ── Mutations (page-level master data only — order workflow lives in LabWorkspacePanel) ──
  const addRrMut = useMutation({
    mutationFn: () => api.hospital.lab.createReferenceRange(rrForm),
    onSuccess: () => {
      toast({ title: "Reference range added" });
      setRefRangeOpen(false);
      setRrForm({ test_name: "", unit: "", normal_low: "", normal_high: "" });
      void qc.invalidateQueries({ queryKey: ["lab-ref-ranges"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const deleteRrMut = useMutation({
    mutationFn: (id: number) => api.hospital.lab.deleteReferenceRange(id),
    onSuccess: () => {
      toast({ title: "Reference range removed" });
      void qc.invalidateQueries({ queryKey: ["lab-ref-ranges"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  function openPanel(order: LabOrder, initialTab?: string, visit?: LabOrder[]) {
    setPanelOrder(order);
    setPanelInitialTab(initialTab);
    setPanelVisit(visit ?? rawOrders.filter((o) => visitKey(o) === visitKey(order)));
  }

  function closePanel() {
    setPanelOrder(null);
    setPanelInitialTab(undefined);
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />

      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Laboratory</h1>
            <ShowMeHow only={["lab-verify"]} />
          </div>
          <p className="text-sm text-muted-foreground">Order queue, results, and turnaround analytics</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" className="gap-2" onClick={() => setOrdering({})}>
            <ClipboardPlus className="h-3.5 w-3.5" /> Order tests
          </Button>
          <Button variant="outline" size="sm" className="gap-2" data-tour-id="lab-stock-button" onClick={() => { window.location.hash = "#/hospital/stores/lab"; }}>
            <FlaskConical className="h-3.5 w-3.5" /> Lab stock
          </Button>
          <Button variant="outline" size="sm" className="gap-2" data-tour-id="lab-stock-used" title="What each test took off the lab's shelf, and for which patient"
            onClick={() => { window.location.hash = "#/hospital/stores/lab?view=uses"; }}>
            <ClipboardList className="h-3.5 w-3.5" /> Stock used for patients
          </Button>
          <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} className="gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      {stockTip && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2.5 text-sm">
          <ClipboardList className="h-4 w-4 shrink-0 text-primary" />
          <p className="min-w-0 flex-1">Items linked to a test come off the lab's stock when its result is saved. <b>Stock used for patients</b> shows every item used, how many, for which patient and test, and what is left.</p>
          <Button size="sm" onClick={() => { window.location.hash = "#/hospital/stores/lab?view=uses"; }}>See the report</Button>
          <Button size="sm" variant="ghost" onClick={() => { localStorage.setItem("lab-stock-used-tip", "seen"); setStockTip(false); }}>Got it</Button>
        </div>
      )}

      {/* Patients the front desk sent for a lab test only - the lab adds the tests (5 Dec 2026). */}
      <FrontDeskWalkIns purpose="lab" />

      {/* ── KPI Cards ── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {/* Pending */}
        <Card className="border-yellow-500/20 cursor-pointer transition-colors hover:bg-muted/40" role="button" tabIndex={0}
          data-tour-id="lab-pending-card" title="See every pending test and why it is still open"
          onClick={() => setOpenStage("pending")} onKeyDown={(e) => { if (e.key === "Enter") setOpenStage("pending"); }}>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">Pending</p>
                <p className="text-2xl font-bold">{pending}</p>
                <p className="text-xs text-muted-foreground mt-0.5">awaiting collection</p>
                {(statsData?.pending_earlier ?? 0) > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">{statsData.pending_earlier} from earlier days · see why</p>
                )}
              </div>
              <Clock className="h-4 w-4 text-yellow-400 mt-0.5" />
            </div>
          </CardContent>
        </Card>

        {/* In Collection */}
        <Card className="border-blue-500/20">
          <CardContent className="pt-4 pb-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">In Collection</p>
                <p className="text-2xl font-bold">{sampleCollecting}</p>
                <p className="text-xs text-muted-foreground mt-0.5">sample collected</p>
              </div>
              <TestTube className="h-4 w-4 text-blue-400 mt-0.5" />
            </div>
          </CardContent>
        </Card>

        {/* Processing */}
        <Card className="border-purple-500/20 cursor-pointer transition-colors hover:bg-muted/40" role="button" tabIndex={0}
          title="See every test with a sample taken and no result yet"
          onClick={() => setOpenStage("processing")} onKeyDown={(e) => { if (e.key === "Enter") setOpenStage("processing"); }}>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">Processing</p>
                <p className="text-2xl font-bold">{processing}</p>
                <p className="text-xs text-muted-foreground mt-0.5">in analyzer</p>
                {(statsData?.processing_earlier ?? 0) > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">{statsData.processing_earlier} from earlier days · see why</p>
                )}
              </div>
              <Activity className="h-4 w-4 text-purple-400 mt-0.5" />
            </div>
          </CardContent>
        </Card>

        {/* Critical Results */}
        <Card className={cn(
          "border-red-500/20 transition-colors",
          criticalActive > 0 && "border-red-500/60 bg-red-500/5",
        )}>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">Critical</p>
                <p className={cn("text-2xl font-bold", criticalActive > 0 && "text-red-700 dark:text-red-400")}>
                  {criticalActive}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">active alerts</p>
              </div>
              <AlertTriangle className={cn(
                "h-4 w-4 text-red-400 mt-0.5",
                criticalActive > 0 && "animate-pulse",
              )} />
            </div>
          </CardContent>
        </Card>

        {/* STAT Overdue */}
        <Card className={cn(
          "border-orange-500/20",
          statOverdue > 0 && "border-red-500/50 bg-red-500/5",
        )}>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">STAT Overdue</p>
                <p className={cn("text-2xl font-bold", statOverdue > 0 && "text-red-700 dark:text-red-400")}>{statOverdue}</p>
                <p className="text-xs text-muted-foreground mt-0.5">&gt;30 min pending</p>
              </div>
              <AlertTriangle className="h-4 w-4 text-orange-400 mt-0.5" />
            </div>
          </CardContent>
        </Card>

        {/* Urgent Overdue */}
        <Card className={cn(
          "border-orange-500/20",
          urgentOverdue > 0 && "border-orange-500/50 bg-orange-500/5",
        )}>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">Urgent Overdue</p>
                <p className={cn("text-2xl font-bold", urgentOverdue > 0 && "text-orange-700 dark:text-orange-400")}>{urgentOverdue}</p>
                <p className="text-xs text-muted-foreground mt-0.5">&gt;2 h pending</p>
              </div>
              <Timer className="h-4 w-4 text-orange-400 mt-0.5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ── Tabs ────────────────────────────────────────────────────────────── */}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="orders" data-tour-id="lab-worklist">Order Queue</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="turnaround" data-tour-id="lab-result-entry">Turnaround &amp; Critical</TabsTrigger>
          <TabsTrigger value="catalog">Test Catalogue</TabsTrigger>
          <TabsTrigger value="templates">Result templates</TabsTrigger>
          <TabsTrigger value="test-items">Tests and items</TabsTrigger>
          <TabsTrigger value="references">Critical limits</TabsTrigger>
        </TabsList>

        <TabsContent value="history" className="mt-4"><DepartmentHistory dept="lab" /></TabsContent>
        {historyOf && <PatientDeptHistory dept="lab" patient={historyOf} onClose={() => setHistoryOf(null)} />}

        {/* ── Order Queue tab ─────────────────────────────────────────────── */}
        <TabsContent value="orders" className="space-y-4">
          {/* Filters + Search */}
          <div className="mt-4 flex flex-wrap gap-3 items-center">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                className="pl-8 h-9 text-sm"
                data-tour-id="lab-order-status"
                placeholder="Patient, MRN, card, phone or test"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
              />
            </div>
            <Select value={urgencyFilter} onValueChange={setUrgencyFilter}>
              <SelectTrigger className="w-36 h-9">
                <SelectValue placeholder="Urgency" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Urgencies</SelectItem>
                <SelectItem value="stat">STAT</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="routine">Routine</SelectItem>
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-44 h-9">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">To do (open orders)</SelectItem>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="ordered">Ordered</SelectItem>
                <SelectItem value="sample_collected">Sample Collected</SelectItem>
                <SelectItem value="processing">Processing</SelectItem>
                <SelectItem value="resulted">Resulted</SelectItem>
                <SelectItem value="sent_out">Sent Out</SelectItem>
              </SelectContent>
            </Select>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">From
              <Input type="date" className="h-9 w-[145px] text-sm" value={from} max={to || undefined} onChange={(e) => setDates(e.target.value, to)} /></label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">To
              <Input type="date" className="h-9 w-[145px] text-sm" value={to} min={from || undefined} onChange={(e) => setDates(from, e.target.value)} /></label>
            {(searchTerm || urgencyFilter !== "all" || statusFilter !== "active" || from || to) && (
              <Button variant="ghost" size="sm" className="h-9 text-xs text-muted-foreground"
                onClick={() => { setSearchTerm(""); setUrgencyFilter("all"); setStatusFilter("active"); setFrom(""); setTo(""); }}>
                Clear filters
              </Button>
            )}
            {(searchTerm || from || to) && (
              <span className="text-xs text-muted-foreground">{finding || (isFetching && !ordersData) ? "Searching…" : `${orders.length} test${orders.length !== 1 ? "s" : ""}, ${from || to ? "in these dates" : "any day"}`}</span>
            )}
          </div>
          {people.length > 0 && (
            <ul className="divide-y rounded-md border bg-card" aria-label="Patients found">
              {people.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
                  <span className="min-w-[12rem] flex-1 text-sm font-medium">{patientLabel(p)} <span className="font-mono text-xs font-normal text-muted-foreground">{p.mrn}{p.phone ? ` · ${p.phone}` : ""}</span></span>
                  <Button size="sm" variant="outline" className="h-8" onClick={() => setHistoryOf({ patient_id: p.id, patient_name: patientLabel(p), mrn: p.mrn, card_number: p.card_number })}>Past results</Button>
                  <Button size="sm" className="h-8" onClick={() => setOrdering({ patient: p })}>Order tests</Button>
                </li>
              ))}
            </ul>
          )}

          {/* a private patient's test comes onto the list once paid (lab, 23 Dec 2026) */}
          {(ordersData?.awaiting_payment ?? []).length > 0 && (
            <details className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-tour-id="lab-awaiting-payment">
              <summary className="cursor-pointer font-medium text-amber-800 dark:text-amber-300">
                {ordersData.awaiting_payment.length} test{ordersData.awaiting_payment.length === 1 ? "" : "s"} waiting for payment at the cashier: they come onto the list once paid
              </summary>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {ordersData.awaiting_payment.map((o: any) => (
                  <li key={o.id}>{o.patient_name ?? "Patient"} ({o.patient_mrn ?? "-"}): {o.test_name}{o.bill_number ? ` · bill ${o.bill_number}` : ""}</li>
                ))}
              </ul>
            </details>
          )}
          <Card>
            <CardContent className="p-0">
              {ordersLoading ? (
                <div className="flex justify-center py-16">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Patient</TableHead>
                      <TableHead className="w-[1%] whitespace-nowrap">Visit and payer</TableHead>
                      <TableHead>Test</TableHead>
                      <TableHead className="w-[120px]">Req. By</TableHead>
                      <TableHead className="w-[130px]">Status</TableHead>
                      <TableHead className="w-[80px]">Elapsed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visitGroups.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-12 text-center text-muted-foreground">
                          <FlaskConical className="mx-auto mb-2 h-6 w-6 opacity-30" />
                          {searchTerm || from || to ? "No orders match" : "No orders in queue"}
                        </TableCell>
                      </TableRow>
                    ) : visitGroups.map(group => { const order = group.find(o => o.is_critical) ?? group.find(o => o.status === "ordered") ?? group[0]; return (
                      <TableRow
                        key={order.id}
                        onClick={() => openPanel(order, undefined, group)}
                        className={cn(
                          "cursor-pointer transition-colors border-l-2",
                          "hover:bg-muted/50",
                          URGENCY_LEFT_BORDER[order.urgency ?? "routine"],
                          order.is_critical && "bg-red-500/5 hover:bg-red-500/10",
                        )}
                      >
                        {/* Patient: name, age and sex (lab, 22 Dec 2026), number, order */}
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <span className="text-sm font-medium leading-tight">
                              {order.patient_name ?? <span className="text-muted-foreground italic text-xs">ID {order.patient_id}</span>}
                              {ageSex(order.patient_dob, order.patient_gender) && (
                                <span className="ml-1.5 whitespace-nowrap text-xs font-semibold text-foreground/80" data-tour-id="lab-age-sex">{ageSex(order.patient_dob, order.patient_gender)}</span>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {order.patient_mrn && <span className="font-mono"><Mrn v={order.patient_mrn} /> · </span>}
                              <span className="font-mono">#{group[0].id}</span>{group.length > 1 && <span className="ml-1">(+{group.length - 1})</span>}
                            </span>
                          </div>
                        </TableCell>

                        {/* OPD / IPD and who pays: what the front desk chose for the visit */}
                        <TableCell>
                          <div className="flex flex-col items-start gap-1"><CareTag row={order} /><PayerTag row={order} member /></div>
                        </TableCell>

                        {/* Test: pointing at it shows what it costs (lab, 22 Dec 2026) */}
                        <TableCell title={testCost(group)}>
                          <div className="flex flex-col gap-0.5">
                            <span className="text-sm font-medium leading-tight">
                              {group.length > 1
                                ? <>{group.length} tests: {group.map(o => o.test_name).join(", ")}</>
                                : order.test_name}
                              {order.is_critical && <InlineWarning message="Critical" severity="critical" className="ml-2" />}
                              {order.urgency === "stat" && !order.is_critical && <InlineWarning message="STAT" severity="warning" className="ml-2" />}
                            </span>
                            {(order.sample_type || order.loinc_code) && (
                              <span className="text-xs text-muted-foreground">
                                {order.sample_type && <span className="capitalize">Sample: {order.sample_type}</span>}
                                {order.sample_type && order.loinc_code && " · "}
                                {order.loinc_code && <span className="font-mono">LOINC: {order.loinc_code}</span>}
                              </span>
                            )}
                          </div>
                        </TableCell>

                        {/* Requested by */}
                        <TableCell className="text-xs text-muted-foreground truncate max-w-[120px]">
                          {(order as any).ordered_by_name ?? order.ordered_by ?? "—"}
                        </TableCell>

                        {/* Status, with how urgent */}
                        <TableCell>
                          <div className="flex flex-col items-start gap-1">
                            <UrgencyBadge urgency={order.urgency} />
                            <StatusBadge status={order.status} />
                            {group.length > 1 && (
                              <span className="text-xs text-muted-foreground">
                                {group.filter(o => ["resulted", "verified", "completed"].includes(String(o.status))).length}/{group.length} resulted
                              </span>
                            )}
                            {group.some(o => (o as any).payment?.ok === false) && (
                              <Badge variant="outline" className="w-fit whitespace-nowrap border-amber-500/50 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-400"
                                title={(group.find(o => (o as any).payment?.ok === false) as any)?.payment?.reason}>
                                Awaiting payment
                              </Badge>
                            )}
                            {order.status === "sent_out" && order.external_lab && (
                              <span className="text-xs text-cyan-700 dark:text-cyan-400">{order.external_lab}</span>
                            )}
                          </div>
                        </TableCell>


                        {/* Elapsed */}
                        <TableCell className="text-xs text-muted-foreground">
                          {elapsed(order.ordered_at)}
                        </TableCell>
                      </TableRow>
                    ); })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <DoneTodayCard title="Resulted today" whatLabel="Test" rows={doneRows}
            onOpen={(id) => { const o = (doneData?.orders ?? []).find((x: any) => x.id === id); if (o) openPanel(o); }} />
        </TabsContent>

        {/* ── Turnaround & Critical tab ───────────────────────────────────── */}
        <TabsContent value="turnaround" className="space-y-4 mt-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Timer className="h-4 w-4" /> Turnaround Times
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Test</TableHead>
                      <TableHead>Avg TAT</TableHead>
                      <TableHead>Count</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tatStats.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={3} className="py-6 text-center text-muted-foreground text-xs">No TAT data yet</TableCell>
                      </TableRow>
                    ) : tatStats.map((s, i) => (
                      <TableRow key={i}>
                        <TableCell className="text-sm">{s.test_name}</TableCell>
                        <TableCell className="text-sm">
                          {s.avg_minutes !== undefined ? (
                            s.avg_minutes < 60
                              ? `${Math.round(s.avg_minutes)}m`
                              : `${Math.floor(s.avg_minutes / 60)}h ${Math.round(s.avg_minutes % 60)}m`
                          ) : "—"}
                        </TableCell>
                        <TableCell className="text-sm">{s.count ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm text-red-700 dark:text-red-400">
                  <AlertTriangle className="h-4 w-4" /> Critical Results
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Order</TableHead>
                      <TableHead>Test</TableHead>
                      <TableHead>Result</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {critResults.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={3} className="py-6 text-center text-muted-foreground text-xs">
                          <CheckCircle2 className="mx-auto mb-1 h-4 w-4 text-green-400" />No critical results
                        </TableCell>
                      </TableRow>
                    ) : critResults.map(r => (
                      <TableRow key={r.id} className="bg-red-500/5 cursor-pointer hover:bg-red-500/10"
                        onClick={() => openPanel({
                          id: r.lab_order_id ?? r.id,
                          test_name: r.test_name,
                          patient_name: r.patient_name,
                          patient_mrn: r.patient_mrn,
                          urgency: r.urgency,
                          is_critical: true,
                        } as LabOrder, "result")}>
                        <TableCell className="font-mono text-xs">#{r.lab_order_id ?? r.id}</TableCell>
                        <TableCell className="text-sm">
                          {r.test_name ?? "—"}
                          {r.patient_mrn && <span className="block text-xs text-muted-foreground font-mono"><Mrn v={r.patient_mrn} /></span>}
                        </TableCell>
                        <TableCell className="text-sm font-semibold text-red-700 dark:text-red-400">
                          {r.result_summary ?? [r.result_data?.value, r.result_data?.unit].filter(Boolean).join(" ") ?? "Critical"}
                          {(() => {
                            const al = alertByOrder[String(r.lab_order_id ?? r.id)];
                            if (!al) return <span className="block text-xs font-normal text-muted-foreground">No alert sent</span>;
                            if (!(al.unseen ?? []).length) return <span className="block text-xs font-normal text-green-700 dark:text-green-400">Seen by {(al.acks ?? []).map((x: any) => x.name).join(", ")}</span>;
                            return <span className={cn("block text-xs", al.minutes_ago >= 15 ? "text-red-700" : "font-normal text-amber-700")}>Not seen: {al.unseen.join(", ")} ({al.minutes_ago} min)</span>;
                          })()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ── Reference Ranges tab ────────────────────────────────────────── */}
        <TabsContent value="catalog" className="space-y-4 mt-4">
          <LabCatalogTab />
        </TabsContent>

        <TabsContent value="templates" className="mt-4">
          <ResultTemplatesTab />
        </TabsContent>

        <TabsContent value="test-items" className="mt-4">
          <TestItemsTab />
        </TabsContent>

        <TabsContent value="references" className="space-y-4 mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">The limits that alert the doctor at once. The normal range printed on a report is set under Result templates.</p>
            <Button size="sm" className="gap-2" onClick={() => setRefRangeOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> Add Range
            </Button>
          </div>
          <Card>
            <CardContent className="p-0">
              {rrLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Test Name</TableHead>
                      <TableHead>LOINC</TableHead>
                      <TableHead>Gender</TableHead>
                      <TableHead>Age Range</TableHead>
                      <TableHead>Normal Range</TableHead>
                      <TableHead>Critical Range</TableHead>
                      <TableHead>Unit</TableHead>
                      <TableHead></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {refRanges.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                          <Ruler className="mx-auto mb-2 h-6 w-6 opacity-30" />No reference ranges defined
                        </TableCell>
                      </TableRow>
                    ) : refRanges.map((rr: any) => (
                      <TableRow key={rr.id}>
                        <TableCell className="text-sm font-medium">{rr.test_name}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{rr.loinc_code ?? "—"}</TableCell>
                        <TableCell className="text-xs capitalize">{rr.gender ?? "all"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {rr.age_min != null || rr.age_max != null
                            ? `${rr.age_min ?? 0}–${rr.age_max ?? "∞"} yrs`
                            : "All ages"}
                        </TableCell>
                        <TableCell className="text-xs text-green-700 dark:text-green-400">
                          {rr.normal_low != null && rr.normal_high != null
                            ? `${rr.normal_low}–${rr.normal_high}`
                            : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-red-700 dark:text-red-400">
                          {rr.critical_low != null || rr.critical_high != null
                            ? `<${rr.critical_low ?? "?"} or >${rr.critical_high ?? "?"}`
                            : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{rr.unit ?? "—"}</TableCell>
                        <TableCell>
                          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-red-400 hover:bg-red-500/10"
                            onClick={() => deleteRrMut.mutate(rr.id)} disabled={deleteRrMut.isPending}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ═══════════════════════════════════════════════════════════════════
          LAB WORKSPACE PANEL — opens inline on row click, no navigation
      ════════════════════════════════════════════════════════════════════ */}
      {panelOrder && (
        <LabWorkspacePanel
          key={panelOrder.id}
          order={panelOrder}
          initialTab={panelInitialTab}
          onClose={closePanel}
          // the visit's tests, with their current status from the live queue
          visitOrders={(panelVisit ?? [panelOrder]).map((o) => rawOrders.find((x) => x.id === o.id) ?? o)}
          onSwitchOrder={(id, tab) => {
            const o = (panelVisit ?? []).find((x) => String(x.id) === String(id));
            if (o) { setPanelOrder(rawOrders.find((x) => x.id === o.id) ?? o); setPanelInitialTab(tab); }
          }}
        />
      )}

      {openStage && (
        <OpenTestsDialog stage={openStage} onClose={() => setOpenStage(null)}
          onOpen={(o, visit) => { setOpenStage(null); openPanel(o, undefined, visit); }} />
      )}

      {/* ── Order a Test Dialog (lab-initiated, P13f) ──────────────────────── */}
      {ordering && <OrderTestsDialog patient={ordering.patient} onClose={() => setOrdering(null)} />}

      {/* ── Add Reference Range Dialog ─────────────────────────────────────── */}
      <Dialog open={refRangeOpen} onOpenChange={setRefRangeOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Add Reference Range</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3 py-2">
            <div className="col-span-2 space-y-1">
              <Label>Test Name *</Label>
              <Input value={rrForm.test_name} onChange={e => setRrForm(f => ({ ...f, test_name: e.target.value }))} placeholder="e.g. Haemoglobin" />
            </div>
            <div className="space-y-1">
              <Label>LOINC Code</Label>
              <Input value={rrForm.loinc_code ?? ""} onChange={e => setRrForm(f => ({ ...f, loinc_code: e.target.value }))} placeholder="e.g. 718-7" />
            </div>
            <div className="space-y-1">
              <Label>Unit</Label>
              <Input value={rrForm.unit} onChange={e => setRrForm(f => ({ ...f, unit: e.target.value }))} placeholder="g/dL" />
            </div>
            <div className="space-y-1">
              <Label>Normal Low</Label>
              <Input type="number" value={rrForm.normal_low} onChange={e => setRrForm(f => ({ ...f, normal_low: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Normal High</Label>
              <Input type="number" value={rrForm.normal_high} onChange={e => setRrForm(f => ({ ...f, normal_high: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Critical Low</Label>
              <Input type="number" value={rrForm.critical_low ?? ""} onChange={e => setRrForm(f => ({ ...f, critical_low: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Critical High</Label>
              <Input type="number" value={rrForm.critical_high ?? ""} onChange={e => setRrForm(f => ({ ...f, critical_high: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Gender</Label>
              <Select value={rrForm.gender ?? "all"} onValueChange={v => setRrForm(f => ({ ...f, gender: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRefRangeOpen(false)}>Cancel</Button>
            <Button disabled={!rrForm.test_name?.trim() || addRrMut.isPending} onClick={() => addRrMut.mutate()}>
              {addRrMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Add Range
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </motion.div>
  );
}
