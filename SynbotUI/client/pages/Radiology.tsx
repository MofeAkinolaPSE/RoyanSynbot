import { CareTag, PayerTag } from "@/components/shared/PayerTag";
import { isMarketingOnly } from "@/lib/nav-access";
import { Mrn } from "@/components/shared/Mrn";
import { DepartmentHistory } from "@/components/shared/DepartmentHistory";
import { FrontDeskWalkIns } from "@/components/frontdesk/FrontDeskWalkIns";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { handlePayFirst } from "@/lib/pay-first";
import { RecentStudies, useRecentStudies, receivedAt } from "@/components/radiology/RecentStudies";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DoneTodayCard, doneByVisit, type DoneRow } from "@/components/shared/DoneTodayCard";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  ScanLine, RefreshCw, Loader2, Clock, CheckCircle2, AlertTriangle,
  Timer, BarChart3, Plus, MoreHorizontal, PenLine, Play, ShieldCheck, FileText, UserRound, History, Images,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { AlertBanner } from "@/components/AlertBanner";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { RadiologyWorkspacePanel } from "@/components/radiology/RadiologyWorkspacePanel";
import { ImageServerCard } from "@/components/radiology/ImageServerCard";
import { openImages } from "@/components/radiology/PatientImages";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { Banknote, ImageIcon, Trash2, UserPlus } from "lucide-react";
import { RemoveFromRecordDialog, useCanRemoveRecords } from "@/components/patient/RemoveFromRecord";
import { useAuth } from "@/components/AuthProvider";
import { HelpHint } from "@/components/help/HelpHint";
import { WalkInBill, ScancareRegisterDialog } from "@/components/radiology/ScancareBilling";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { ScancareDashboard, ScancareToBill } from "@/components/radiology/ScancareDashboard";
import { ScancarePrices } from "@/components/radiology/ScancarePrices";
import {
  StageBadge, UrgencyBadge, ModalityBadge, elapsed, MODALITY_COLORS, URGENCY_LEFT_BORDER,
} from "@/components/radiology/radiology-shared";
import { brand } from "@/lib/identity";

const MODALITIES = ["xray", "ultrasound", "ct", "mri", "ecg", "echo", "fluoroscopy", "mammography", "endoscopy", "other"];

interface RadiologyOrder {
  id: string;
  encounter_id?: string | number | null;
  test_name?: string;
  verified_at?: string | null;
  report?: string | null;
  patient_id?: string | number;
  patient_name?: string;
  patient_mrn?: string;
  modality?: string;
  body_part?: string;
  clinical_indication?: string;
  urgency?: string;
  status?: string;
  ordered_at?: string;
}

export default function Radiology() {
  const [walkInOpen, setWalkInOpen] = useState<boolean | any>(false);   // true, or a just-registered client
  const [registerOpen, setRegisterOpen] = useState(false);
  const [walkInBill, setWalkInBill] = useState<any | null>(null);
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState(searchParams.get("tab") ?? "dashboard");
  // a link to ?tab=... from inside the page switches the tab too
  const go = useNavigate();
  useEffect(() => {
    const t = searchParams.get("tab");
    // these have their own pages in the Scancare folder (client, 17 Dec 2026); older links still land on them
    const page = ({ billing: "/hospital/scancare-billing", referrals: "/hospital/scancare/referrals", doctors: "/hospital/scancare/doctors" } as Record<string, string>)[t ?? ""];
    if (page) go(page, { replace: true });
    else if (t) setTab(t);
  }, [searchParams, go]);
  // "active" = still to do, any day; reported scans move to "Reported today" (starts empty each morning)
  const [statusFilter, setStatusFilter]     = useState("active");
  const [modalityFilter, setModalityFilter] = useState("all");

  const [panelOrder, setPanelOrder]           = useState<RadiologyOrder | null>(null);
  const [panelInitialTab, setPanelInitialTab] = useState<string | undefined>(undefined);
  const [panelMode, setPanelMode]             = useState<"view" | "edit" | undefined>(undefined);
  const [panelVisit, setPanelVisit]           = useState<RadiologyOrder[] | null>(null);

  // ── Queries ──────────────────────────────────────────────────────────────
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["radiology-orders", statusFilter, modalityFilter],
    queryFn: () => api.hospital.radiology.listOrders({
      ...(statusFilter === "active" ? { view: "active" as const } : statusFilter !== "all" && { status: statusFilter }),
      ...(modalityFilter !== "all" && { modality: modalityFilter }),
    }),
    refetchInterval: 60_000,
  });
  const { data: doneData } = useQuery({
    queryKey: ["radiology-orders", "done-today"],
    queryFn: () => api.hospital.radiology.listOrders({ view: "done" }),
    refetchInterval: 60_000,
  });
  const doneRows: DoneRow[] = doneByVisit(doneData?.orders ?? [],
    (o) => [o.test_name, o.modality ? String(o.modality).toUpperCase() : null].filter(Boolean).join(" · "), (o) => o.reported_at);
  const orders: RadiologyOrder[] = Array.isArray(data?.orders) ? data.orders : [];
  // One worklist row per patient visit (walkthrough, 10 Dec 2026): two scans booked for one patient are one row, as
  // on the lab and pharmacy queues; the panel switches between them.
  const visitGroups = useMemo(() => {
    const m = new Map<string, RadiologyOrder[]>();
    for (const o of orders) {
      const k = o.encounter_id ? `e${o.encounter_id}` : `p${o.patient_id}-${String(o.ordered_at ?? "").slice(0, 10)}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(o);
    }
    return Array.from(m.values());
  }, [orders]);
  // what came in from the consoles today (the "Images received today" tile opens Recent studies)
  const recent = useRecentStudies();
  const receivedToday = useMemo(() => {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return (recent.data?.studies ?? []).filter((s) => { const d = receivedAt(s); return !!d && d >= t; });
  }, [recent.data]);

  const { data: statsData } = useQuery({
    queryKey: ["radiology-stats"],
    queryFn: () => api.hospital.radiology.stats(),
    refetchInterval: 30_000,
  });
  const stats = statsData ?? {};

  // KPI counts — sourced from the /radiology/stats aggregate, not the
  // paginated worklist, so they stay accurate past the 50-row page limit.
  const pendingCount    = stats.pending ?? 0;
  const inProgressCount = stats.in_progress ?? 0;
  const reportedCount   = stats.reported ?? 0;
  const statCount       = stats.stat_pending ?? 0;

  function openPanel(order: RadiologyOrder, initialTab?: string, mode?: "view" | "edit", visit?: RadiologyOrder[]) {
    setPanelOrder(order);
    setPanelInitialTab(initialTab);
    setPanelMode(mode);
    setPanelVisit(visit && visit.length > 1 ? visit : null);
  }

  // The image server (X-ray / CT images, Dec 2026): set up and fetch old images - admin and management.
  const { roles: myRoles } = useAuth();
  const readOnly = isMarketingOnly(myRoles);      // Scancare Marketing reads the worklist
  const canManageImages = myRoles.some((r) => r === "admin" || r === "management");

  function closePanel() {
    setPanelOrder(null);
    setPanelInitialTab(undefined);
    setPanelMode(undefined);
    setPanelVisit(null);
  }

  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">{brand("Scancare")}</h1>
            <ShowMeHow only={["scancare-report"]} />
            <Badge variant="outline" className="text-xs">Imaging · its own company and books</Badge>
            <HelpHint id="radiology-worklist-scope" />
            {/* Radiology could only ever RECEIVE work. ScanCare also takes
                clients off the street, so it needs to originate an order. */}
            {!readOnly && <>
            <Button size="sm" className="ml-2 gap-1.5" onClick={() => setWalkInOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> Walk-in registration
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setRegisterOpen(true)}>
              <UserPlus className="h-3.5 w-3.5" /> Register client
            </Button>
            </>}
          </div>
          <p className="text-sm text-muted-foreground">{brand("Scancare's studies, worklist, reporting and billing. Every scan is billed on a Scancare invoice and posts to Scancare Books.")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} className="gap-2">
          <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} /> Refresh
        </Button>
      </div>

      {/* Patients the front desk sent for a scan only - radiology adds the scans (5 Dec 2026). */}
      {!readOnly && <FrontDeskWalkIns purpose="scan" />}

      {/* KPI cards — each opens the Worklist filtered to what it counts (drill-down) */}
      <div className={cn("grid grid-cols-2 gap-3", recent.data ? "sm:grid-cols-3 lg:grid-cols-5" : "sm:grid-cols-4")}>
        {[
          { label: "Pending / Scheduled", value: pendingCount,    icon: <Clock className="h-4 w-4" />,       color: "text-yellow-400",
            onClick: () => { setTab("worklist"); setModalityFilter("all"); setStatusFilter("ordered"); } },
          { label: "In Progress",         value: inProgressCount, icon: <ScanLine className="h-4 w-4" />,    color: "text-purple-400",
            onClick: () => { setTab("worklist"); setModalityFilter("all"); setStatusFilter("in_progress"); } },
          { label: "Reported",            value: reportedCount,   icon: <CheckCircle2 className="h-4 w-4" />,color: "text-green-400",
            onClick: () => { setTab("worklist"); setModalityFilter("all"); setStatusFilter("reported"); } },
          { label: "STAT Orders",         value: statCount,       icon: <AlertTriangle className="h-4 w-4" />,color: statCount > 0 ? "text-red-400" : "text-slate-400",
            onClick: () => { setTab("worklist"); setModalityFilter("all"); setStatusFilter("active"); } },
          ...(recent.data ? [{ label: "Images received today", value: receivedToday.length, icon: <Images className="h-4 w-4" />, color: "text-sky-500",
            onClick: () => setTab("recent") }] : []),
        ].map(k => (
          <button key={k.label} type="button" onClick={k.onClick} className="text-left" title={`Open the worklist — ${k.label}`}>
            <Card className="h-full transition-colors hover:border-primary/40 hover:bg-muted/30">
              <CardContent className="pt-5">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground">{k.label}</p>
                    <p className="text-2xl font-bold">{k.value}</p>
                  </div>
                  <span className={k.color}>{k.icon}</span>
                </div>
              </CardContent>
            </Card>
          </button>
        ))}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="prices">Prices</TabsTrigger>
          <TabsTrigger value="worklist" data-tour-id="radiology-worklist-tab">Worklist</TabsTrigger>
          {recent.data && <TabsTrigger value="recent">Recent studies</TabsTrigger>}
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="tobill">Not yet billed</TabsTrigger>
          <TabsTrigger value="stats">TAT & Volume</TabsTrigger>
          {canManageImages && <TabsTrigger value="images" data-tour-id="radiology-image-server-tab">Image server</TabsTrigger>}
        </TabsList>

        {canManageImages && <TabsContent value="images" className="mt-4"><ImageServerCard /></TabsContent>}

        <TabsContent value="dashboard" className="mt-4 space-y-4">
          <ScancareDashboard />
          {recent.data && (
            <RecentStudies onOpenOrder={(o, t, m) => openPanel({ id: String(o.id), patient_name: o.patient_name, patient_mrn: o.patient_mrn }, t, m)} />
          )}
        </TabsContent>
        <TabsContent value="history" className="mt-4"><DepartmentHistory dept="radiology" /></TabsContent>
        <TabsContent value="prices" className="mt-4"><ScancarePrices /></TabsContent>
        <TabsContent value="tobill" className="mt-4"><ScancareToBill /></TabsContent>
        <TabsContent value="recent" className="mt-4">
          <RecentStudies onOpenOrder={(o, t, m) => openPanel({ id: String(o.id), patient_name: o.patient_name, patient_mrn: o.patient_mrn }, t, m)} />
        </TabsContent>

        {/* ── Worklist Tab ───────────────────────────────────────────────── */}
        <TabsContent value="worklist" className="space-y-4">
          <div className="mt-4 flex flex-wrap gap-3">
            <Select value={modalityFilter} onValueChange={setModalityFilter}>
              <SelectTrigger className="w-36"><SelectValue placeholder="Modality" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Modalities</SelectItem>
                {MODALITIES.map(m => <SelectItem key={m} value={m}>{m.toUpperCase()}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-36"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">To do (open orders)</SelectItem>
                <SelectItem value="all">All Statuses</SelectItem>
                {["ordered", "scheduled", "in_progress", "reported", "cancelled"].map(s => (
                  <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Card>
            <CardContent className="p-0">
              {isLoading ? (
                <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[84px]">Order #</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead className="w-[1%] whitespace-nowrap">OPD / IPD</TableHead>
                      <TableHead className="w-[130px]">Payer</TableHead>
                      <TableHead>Studies</TableHead>
                      <TableHead className="w-[96px]">Urgency</TableHead>
                      <TableHead className="w-[150px]">Status</TableHead>
                      <TableHead className="w-[84px]">Waiting</TableHead>
                      <TableHead className="w-[1%] whitespace-nowrap text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visitGroups.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={9} className="py-10 text-center text-muted-foreground">
                          <ScanLine className="mx-auto mb-2 h-6 w-6 opacity-30" />No radiology orders found
                        </TableCell>
                      </TableRow>
                    ) : visitGroups.map((group) => {
                      const order = nextInVisit(group);
                      const done = group.filter((o) => o.status === "reported").length;
                      return (
                      <TableRow
                        key={group[0].id}
                        onClick={() => openPanel(order, undefined, undefined, group)}
                        className={cn(
                          "cursor-pointer transition-colors border-l-2 hover:bg-muted/50",
                          URGENCY_LEFT_BORDER[order.urgency ?? "routine"],
                        )}
                      >
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          #{group[0].id}{group.length > 1 && <span className="ml-1 font-sans">(+{group.length - 1})</span>}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <span className="text-sm font-medium leading-tight">
                              {order.patient_name ?? <span className="text-muted-foreground italic text-xs">ID {order.patient_id}</span>}
                            </span>
                            {order.patient_mrn && (
                              <span className="font-mono text-xs text-muted-foreground"><Mrn v={order.patient_mrn} /></span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell><CareTag row={order} /></TableCell>
                        <TableCell><PayerTag row={order} /></TableCell>
                        <TableCell className="text-sm">
                          <div className="flex flex-col gap-1">
                            {group.map((o) => (
                              <div key={o.id} className="flex min-w-0 items-center gap-1.5">
                                <ModalityBadge modality={o.modality} />
                                <span className="truncate font-medium">{o.test_name ?? o.body_part ?? "—"}</span>
                                {group.length > 1 && o.status === "reported" && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-green-600" aria-label="reported" />}
                              </div>
                            ))}
                            {order.clinical_indication && <span className="truncate text-xs text-muted-foreground">{order.clinical_indication}</span>}
                          </div>
                        </TableCell>
                        <TableCell><UrgencyBadge urgency={order.urgency} /></TableCell>
                        <TableCell>
                          <StageBadge order={order as any} />
                          {group.length > 1 && <div className="mt-1 text-xs text-muted-foreground">{done} of {group.length} reported</div>}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{elapsed(order.ordered_at)}</TableCell>
                        {/* Actions (walkthrough, 10 Dec 2026): the next step as the main button, images beside it, the
                            rest under More - each opens exactly what it says */}
                        <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                          <WorklistActions group={group} order={order} onOpen={(o, t, m) => openPanel(o, t, m, group)} onBill={() => go("/hospital/scancare-billing")} />
                        </TableCell>
                      </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <DoneTodayCard title="Reported today" whatLabel="Study" rows={doneRows}
            actions={(r) => <ScanButtons mrn={r.mrn} reportIds={r.ids ?? [r.id]} />}
            onOpen={(id) => { const o = (doneData?.orders ?? []).find((x: any) => x.id === id); if (o) openPanel(o); }} />
        </TabsContent>

        {/* ── TAT & Volume Tab ───────────────────────────────────────────── */}
        <TabsContent value="stats" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <BarChart3 className="h-4 w-4" /> Modality Volume
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {Object.entries(stats.modality_counts ?? {}).map(([mod, count]: [string, any]) => (
                    <div key={mod} className="flex items-center justify-between">
                      <Badge variant="outline" className={cn("text-xs uppercase", MODALITY_COLORS[mod] ?? "")}>{mod}</Badge>
                      <span className="text-sm font-semibold">{count}</span>
                    </div>
                  ))}
                  {Object.keys(stats.modality_counts ?? {}).length === 0 && (
                    <p className="text-xs text-muted-foreground py-4 text-center">No data yet</p>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Timer className="h-4 w-4" /> Average TAT (minutes)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {Object.entries(stats.avg_tat_minutes ?? {}).map(([mod, tat]: [string, any]) => (
                    <div key={mod} className="flex items-center justify-between">
                      <Badge variant="outline" className={cn("text-xs uppercase", MODALITY_COLORS[mod] ?? "")}>{mod}</Badge>
                      <span className={cn("text-sm font-semibold", tat > 120 ? "text-red-700 dark:text-red-400" : tat > 60 ? "text-yellow-700 dark:text-yellow-400" : "text-green-700 dark:text-green-400")}>
                        {tat < 60 ? `${tat}m` : `${Math.floor(tat / 60)}h ${Math.round(tat % 60)}m`}
                      </span>
                    </div>
                  ))}
                  {Object.keys(stats.avg_tat_minutes ?? {}).length === 0 && (
                    <p className="text-xs text-muted-foreground py-4 text-center">No TAT data yet</p>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* ═══════════════════════════════════════════════════════════════════
          RADIOLOGY WORKSPACE PANEL — opens inline on row click, no navigation
      ════════════════════════════════════════════════════════════════════ */}
      {panelOrder && (
        <RadiologyWorkspacePanel key={panelOrder.id} order={panelOrder} initialTab={panelInitialTab} initialMode={panelMode}
          visitOrders={panelVisit ?? undefined} onClose={closePanel}
          onSwitchOrder={(id, t) => { const o = panelVisit?.find((x) => String(x.id) === String(id)); if (o) { setPanelOrder(o); setPanelInitialTab(t); setPanelMode(undefined); } }} />
      )}
      <WalkInBill open={!!walkInOpen} initialClient={walkInOpen === true ? null : walkInOpen}
        onClose={(bill) => { setWalkInOpen(false); if (bill) setWalkInBill(bill); }} />
      <ScancareRegisterDialog open={registerOpen} onClose={(p) => { setRegisterOpen(false); if (p) setWalkInOpen(p); }} />
      {walkInBill && <BillingWorkspacePanel key={walkInBill.id} bill={walkInBill} receive onClose={() => setWalkInBill(null)} />}

    </motion.div>
  );
}

/** View report (when written) and View images (the patient's studies on the image server, by MRN). */
function ScanButtons({ mrn, reportIds }: { mrn?: string; reportIds: Array<string | number> }) {
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      {reportIds.length > 0 && <ViewReportButton kind="scan" orderIds={reportIds} className="h-7 px-2 text-xs" />}
      {mrn && (
        <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={(e) => { e.stopPropagation(); void openImages(undefined, mrn); }}>
          <ImageIcon className="h-3.5 w-3.5" /> View images
        </Button>
      )}
    </div>
  );
}

/** The study on a visit to work on next: one being scanned, then one waiting to start, then one to verify. */
function nextInVisit(group: RadiologyOrder[]): RadiologyOrder {
  return group.find((o) => o.status === "in_progress")
    ?? group.find((o) => o.status === "ordered" || o.status === "scheduled")
    ?? group.find((o) => o.status === "reported" && !o.verified_at)
    ?? group[0];
}

/** The worklist's Actions cell: the next step for the visit, View images, and More. */
function WorklistActions({ group, order, onOpen, onBill }: {
  group: RadiologyOrder[]; order: RadiologyOrder;
  onOpen: (o: RadiologyOrder, tab?: string, mode?: "view" | "edit") => void;
  onBill: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { roles } = useAuth();
  const [starting, setStarting] = useState(false);
  // Admin and management take a wrong scan off the worklist from here (client, 29 Dec 2026): ordered twice, wrong
  // patient, a test entry. It goes the way Patients referred removes one: kept with who and why, its unpaid charge off the bill.
  const canRemove = useCanRemoveRecords("scan");
  const [removing, setRemoving] = useState<RadiologyOrder | null>(null);
  const st = order.status ?? "ordered";
  const reportedIds = group.filter((o) => o.status === "reported" || o.status === "completed" || o.status === "verified").map((o) => o.id);

  const start = async () => {
    setStarting(true);
    try {
      await api.hospital.radiology.advanceStatus(order.id, { status: "in_progress" });
      toast({ title: "Scan started", description: `${order.test_name ?? "Study"} - write the report when the images are in.` });
      void qc.invalidateQueries({ queryKey: ["radiology-orders"] });
      void qc.invalidateQueries({ queryKey: ["radiology-stats"] });
    } catch (e: any) {
      if (!(await handlePayFirst(e, "radiology_order", order.id, roles, toast))) {
        toast({ title: "Could not start the scan", description: e?.message, variant: "destructive" });
      }
    }
    setStarting(false);
  };

  let primary: React.ReactNode;
  // Scancare's flow (11 Dec 2026): scan, images sent, report. Writing the report is the one button; the order turns
  // "Awaiting report" by itself when its images arrive. Start scan stays under More (it records the start time and
  // checks a private patient has paid).
  const imagesIn = !!((order as any).pacs_study_uid || (order as any).images_received_at);
  // Pay before the scan: an unpaid private client shows "Take payment" (the Scancare invoice opens on Receive) or,
  // with no invoice yet, "Bill study" - the scan waits until it is paid.
  const pay = (order as any).payment as { ok: boolean; reason?: string; bill_id?: number; bill_number?: string } | undefined;
  const [payBill, setPayBill] = useState<any | null>(null);
  const readOnly = isMarketingOnly(roles);
  if (readOnly) primary = null;
  else if (pay && !pay.ok && !imagesIn) {
    primary = pay.bill_id ? (
      <Button size="sm" className="h-8 gap-1 bg-amber-600 hover:bg-amber-700" title={pay.reason}
        onClick={() => setPayBill({ id: pay.bill_id, bill_number: pay.bill_number })}>
        <Banknote className="h-3.5 w-3.5" />Take payment
      </Button>
    ) : (
      <Button size="sm" className="h-8 gap-1 bg-amber-600 hover:bg-amber-700" title={pay.reason} onClick={onBill}>
        <Banknote className="h-3.5 w-3.5" />Bill study
      </Button>
    );
  } else if (st === "ordered" || st === "scheduled" || st === "in_progress") {
    primary = (
      <Button size="sm" variant={imagesIn ? "default" : "outline"} className="h-8 gap-1" onClick={() => onOpen(order, "report", "edit")}>
        <PenLine className="h-3.5 w-3.5" />Write report
      </Button>
    );
  } else if (st === "reported" && !order.verified_at) {
    primary = <Button size="sm" className="h-8 gap-1 bg-green-600 hover:bg-green-700" onClick={() => onOpen(order, "report")}><ShieldCheck className="h-3.5 w-3.5" />Verify</Button>;
  } else if (reportedIds.length) {
    primary = <ViewReportButton kind="scan" orderIds={[order.id]} className="h-8" label="View report" />;
  }

  return (
    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
      {removing && <RemoveFromRecordDialog kind="scan" id={removing.id} label={`${removing.test_name ?? `Scan #${removing.id}`}${order.patient_name ? ` for ${order.patient_name}` : ""}`}
        onClose={() => setRemoving(null)} onRemoved={() => { void qc.invalidateQueries({ queryKey: ["radiology-orders"] }); void qc.invalidateQueries({ queryKey: ["radiology-stats"] }); }} />}
      {payBill && <BillingWorkspacePanel key={payBill.id} bill={payBill} receive
        onClose={() => { setPayBill(null); void qc.invalidateQueries({ queryKey: ["radiology-orders"] }); }} />}
      {primary}
      {order.patient_mrn && !readOnly && (
        <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => void openImages(undefined, order.patient_mrn)}>
          <ImageIcon className="h-3.5 w-3.5" />Images
        </Button>
      )}
      {!readOnly && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" className="h-8 w-8 p-0" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onClick={() => onOpen(order, "detail")}><ScanLine className="mr-2 h-4 w-4" />Open details</DropdownMenuItem>
          {(st === "ordered" || st === "scheduled") && (
            <DropdownMenuItem disabled={starting} onClick={start}>
              {starting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Play className="mr-2 h-4 w-4" />}Start scan
            </DropdownMenuItem>
          )}
          {group.filter((o) => o.status === "reported" && !o.verified_at).map((o) => (
            <DropdownMenuItem key={`e${o.id}`} onClick={() => onOpen(o, "report", "edit")}>
              <FileText className="mr-2 h-4 w-4" />Modify report{group.length > 1 ? ` - ${o.test_name ?? `#${o.id}`}` : ""}
            </DropdownMenuItem>
          ))}
          {group.filter((o) => ["ordered", "scheduled", "in_progress"].includes(o.status ?? "ordered") && o.id !== order.id).map((o) => (
            <DropdownMenuItem key={`w${o.id}`} onClick={() => onOpen(o, "report", "edit")}>
              <PenLine className="mr-2 h-4 w-4" />Write report - {o.test_name ?? `#${o.id}`}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onClick={() => onOpen(order, "history")}><History className="mr-2 h-4 w-4" />Previous studies</DropdownMenuItem>
          {order.patient_mrn && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate(`/hospital/patients/${order.patient_mrn}`)}><UserRound className="mr-2 h-4 w-4" />Patient record</DropdownMenuItem>
            </>
          )}
          {canRemove && (
            <>
              <DropdownMenuSeparator />
              {group.map((o) => (
                <DropdownMenuItem key={`r${o.id}`} className="text-red-600 focus:text-red-700" onSelect={() => setTimeout(() => setRemoving(o), 0)}>
                  <Trash2 className="mr-2 h-4 w-4" />Remove scan{group.length > 1 ? ` - ${o.test_name ?? `#${o.id}`}` : ""}
                </DropdownMenuItem>
              ))}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  );
}
