import { hmoLabel } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFind } from "@/components/shared/FindBox";
import { DoneTodayCard, doneByVisit, type DoneRow } from "@/components/shared/DoneTodayCard";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Pill, RefreshCw, Loader2, ClipboardList, CheckCircle2, Undo2, Boxes, FilePlus2, ShoppingBag,
} from "lucide-react";
import { PaperClinicPatients } from "@/components/pharmacy/PaperClinicPatients";
import { ServiceWalkIn } from "@/components/billing/ServiceWalkIn";
import { PaperPrescriptionDialog } from "@/components/pharmacy/PaperPrescriptionDialog";
import { RequisitionsQueue } from "@/components/pharmacy/Requisitions";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { AlertBanner } from "@/components/AlertBanner";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { DepartmentHistory } from "@/components/shared/DepartmentHistory";
import { PharmacyWorkspacePanel } from "@/components/pharmacy/PharmacyWorkspacePanel";
import { drugsInWords } from "@/components/pharmacy/VisitDrugs";
import { groupDrugs } from "@/lib/group-drugs";
import { StatusBadge, elapsed } from "@/components/pharmacy/pharmacy-shared";

interface Prescription {
  id: string;
  patient_id?: string;
  patient_name?: string;
  patient_mrn?: string;
  drug_name?: string;
  dose?: string;
  dosage?: string;
  frequency?: string;
  status?: string;
  prescribed_at?: string;
}

export default function PharmacyDispensing() {
  const navigate = useNavigate();

  const [tab, setTab]                   = useState("prescriptions");
  // "active" = still to dispense, any day; dispensed ones move to "Dispensed today" (starts empty each morning)
  const [statusFilter, setStatusFilter] = useState("active");

  // Workspace panel state
  const [panelRx, setPanelRx]                 = useState<Prescription | null>(null);
  const [panelInitialTab, setPanelInitialTab] = useState<string | undefined>(undefined);

  // ── Queries ────────────────────────────────────────────────────────────────
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["pharmacy-rx", statusFilter],
    queryFn: () => api.hospital.pharmacy.listRx(statusFilter === "active" || statusFilter === "ward" ? { view: statusFilter } : statusFilter !== "all" ? { status: statusFilter } : undefined),
    refetchInterval: 60_000,
  });
  const { data: doneData } = useQuery({
    queryKey: ["pharmacy-rx", "done-today"],
    queryFn: () => api.hospital.pharmacy.listRx({ view: "done" }),
    refetchInterval: 60_000,
  });
  const doneList: any[] = doneData?.prescriptions ?? [];
  const doneRows: DoneRow[] = doneByVisit(doneList, (r) => [r.drug_name, r.quantity ? `× ${r.quantity}` : null].filter(Boolean).join(" "),
    (r) => r.dispensed_at);
  const rxList: Prescription[] = Array.isArray(data?.prescriptions) ? data.prescriptions : Array.isArray(data) ? data : [];
  // One queue row per patient visit (walkthrough, 9 Dec 2026): a patient's 2 drugs are one row with a Drugs count;
  // the panel lists them 1, 2, 3 and moves to the next after each dispense.
  const find = useFind("Find a patient or drug on this list");
  const rxVisits: Prescription[][] = (() => {
    const m = new Map<string, Prescription[]>();
    for (const r of rxList as any[]) {
      const k = r.encounter_id ? `e${r.encounter_id}` : `p${r.patient_id}-${String(r.prescribed_at ?? "").slice(0, 10)}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return Array.from(m.values());
  })();

  const { data: statsData } = useQuery({
    queryKey: ["pharmacy-stats"],
    queryFn: () => api.hospital.pharmacy.stats(),
    refetchInterval: 30_000,
  });
  const stats = statsData ?? {};


  // KPI counts — sourced from /pharmacy/stats, not client-side filters over a
  // possibly-filtered/paginated worklist. Stock-level KPIs moved to the
  // Pharmacy Inventory workspace, correctly scoped to live batches.
  const activeCount    = stats.active ?? 0;
  const pendingCount   = stats.pending ?? 0;
  const dispensedCount = stats.dispensed ?? 0;
  const returnedCount  = stats.returned ?? 0;

  const [saleOpen, setSaleOpen] = useState(false);      // anybody who comes to the pharmacy itself (client, 19 Dec 2026)
  const [paperOpen, setPaperOpen] = useState(false);
  const [paperFor, setPaperFor] = useState<any | null>(null);      // a patient of the physician's clinic
  // ward requisitions waiting (pharmacy meeting, Dec 2026)
  const { data: reqData } = useQuery({ queryKey: ["requisitions", "open"], queryFn: () => api.hospital.pharmacy.requisitions.list("open"),
                                       refetchInterval: 30_000 });
  const openReqs = (reqData?.requisitions ?? []).length;

  function openPanel(rx: Prescription, initialTab?: string) {
    setPanelRx(rx);
    setPanelInitialTab(initialTab);
  }
  function closePanel() {
    setPanelRx(null);
    setPanelInitialTab(undefined);
  }

  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />
      <PaperPrescriptionDialog open={paperOpen} initial={paperFor} onClose={() => { setPaperOpen(false); setPaperFor(null); void refetch(); }} />
      <ServiceWalkIn pharmacy open={saleOpen} onClose={() => { setSaleOpen(false); void refetch(); }} />
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Pharmacy</h1>
            <ShowMeHow only={["dispensing"]} />
          </div>
          <p className="text-sm text-muted-foreground">Prescriptions, dispensing, and returns</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="gap-2" data-tour-id="pharmacy-direct-sale" onClick={() => setSaleOpen(true)}>
            <ShoppingBag className="h-3.5 w-3.5" /> Direct sale or prescription
          </Button>
          <Button size="sm" variant="outline" className="gap-2" data-tour-id="pharmacy-paper" onClick={() => setPaperOpen(true)}>
            <FilePlus2 className="h-3.5 w-3.5" /> Paper prescription
          </Button>
          <Button variant="outline" size="sm" className="gap-2" data-tour-id="pharmacy-inventory-link" onClick={() => navigate("/hospital/pharmacy/inventory")}>
            <Boxes className="h-3.5 w-3.5" /> Inventory Workspace
          </Button>
          <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} className="gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Active Rx",         value: activeCount,    icon: <Pill className="h-4 w-4" />,         color: "text-blue-400"   },
          { label: "Pending Dispense",  value: pendingCount,   icon: <ClipboardList className="h-4 w-4" />,color: "text-yellow-400" },
          { label: "Dispensed",         value: dispensedCount, icon: <CheckCircle2 className="h-4 w-4" />, color: "text-green-400"  },
          { label: "Returned",          value: returnedCount,  icon: <Undo2 className="h-4 w-4" />,        color: "text-orange-400" },
        ].map(k => (
          <Card key={k.label}>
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
        ))}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="prescriptions" data-tour-id="pharmacy-queue">Prescriptions</TabsTrigger>
          <TabsTrigger value="requisitions" className="gap-1.5">Ward requisitions
            {openReqs > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold text-white">{openReqs}</span>}
          </TabsTrigger>
          <TabsTrigger value="returns">Returns</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="history" className="mt-4"><DepartmentHistory dept="pharmacy" /></TabsContent>
        <TabsContent value="requisitions"><RequisitionsQueue /></TabsContent>

        {/* ── Prescriptions Tab ─────────────────────────────────────────── */}
        <TabsContent value="prescriptions" className="space-y-4">
          <div className="mt-4"><PaperClinicPatients onEnter={(p) => { setPaperFor(p); setPaperOpen(true); }} /></div>
          <div>{find.box}</div>
          <div className="flex flex-wrap gap-2" data-tour-id="pharmacy-filters">
            {["active", "ward", "all", "pending", "partially_dispensed", "dispensed", "cancelled", "returned"].map(s => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs capitalize transition-colors",
                  statusFilter === s ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10",
                )}
              >{({ active: "To dispense", ward: "On the ward", all: "All", pending: "Nothing given yet", partially_dispensed: "Given in part" } as Record<string, string>)[s] ?? s}</button>
            ))}
          </div>

          <Card>
            <CardContent className="p-0">
              {isLoading ? (
                <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rx #</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead>Drugs</TableHead>
                      <TableHead>Prescribed drugs</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Prescribed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rxList.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                          <Pill className="mx-auto mb-2 h-6 w-6 opacity-30" />No prescriptions found
                        </TableCell>
                      </TableRow>
                    ) : find.only(rxVisits).map((group, i) => { const rx = group.find(r => r.status === "pending") ?? group[0]; return (
                      <TableRow key={rx.id} data-tour-id={i === 0 ? "pharmacy-row" : undefined} onClick={() => openPanel(rx)} className="cursor-pointer hover:bg-muted/50">
                        <TableCell className="font-mono text-xs text-muted-foreground">#{rx.id}</TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <span className="text-sm font-medium leading-tight">
                              {rx.patient_name ?? <span className="text-muted-foreground italic text-xs">ID {rx.patient_id}</span>}
                            </span>
                            {rx.patient_mrn && <span className="font-mono text-xs text-muted-foreground"><Mrn v={rx.patient_mrn} /></span>}
                            <PayerChip rx={rx} />
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-primary px-2 text-sm font-bold text-primary-foreground">
                            {groupDrugs(group).length}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm">
                          {groupDrugs(group).map((g, i) => { const r = g.drugs[0]; return (
                            <div key={g.key} className="leading-tight" title={[r.dosage ?? r.dose, r.frequency].filter(Boolean).join(" · ")}>
                              <span className="mr-1 text-xs font-semibold text-muted-foreground">{i + 1}.</span>
                              <span className="font-medium">{r.drug_name}</span>
                              {g.drugs.length > 1 ? <span className="ml-1 text-xs text-muted-foreground">({g.drugs.length} times, {g.given > 0 ? `given ${g.given}${g.given < g.ordered ? ` of ${g.ordered}` : ""}` : `${g.ordered} in all`})</span>
                                : r.status === "partially_dispensed" && <span className="ml-1 text-xs text-muted-foreground">(given {Number((r as any).given ?? 0)} of {Number((r as any).quantity ?? 0)})</span>}
                              {g.drugs.filter((x, k) => x.hmo_state && g.drugs.findIndex((y) => y.hmo_state === x.hmo_state) === k)
                                .map((x) => <HmoStateChip key={x.id} state={x.hmo_state} code={x.hmo_code} />)}
                            </div>
                          ); })}
                        </TableCell>
                        <TableCell>{group.length > 1 ? <span className="text-xs font-medium">{drugsInWords(group)}</span>
                          : <StatusBadge status={rx.status} given={(rx as any).given} of={(rx as any).quantity} ward={(rx as any).is_open} pay={(rx as any).pay_state} />}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{elapsed(rx.prescribed_at)}</TableCell>
                      </TableRow>
                    ); })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <DoneTodayCard title="Dispensed today" whatLabel="Drug" rows={doneRows}
            onOpen={(id) => { const r = doneList.find((x) => x.id === id); if (r) openPanel(r); }} />
        </TabsContent>

        {/* ── Returns: the register is its own page now (Pharmacy > Sales returns, 28 Dec 2026) ── */}
        <TabsContent value="returns" className="space-y-4">
          <Card className="mt-4">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
              <div>
                <div className="font-medium">Sales returns have their own page</div>
                <div className="text-muted-foreground">Every drug brought back, its value, whether it went back on the shelf and who checked it. Start a new return there too.</div>
              </div>
              <Button size="sm" onClick={() => navigate("/hospital/pharmacy/returns")}>Open Sales returns</Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ═══════════════════════════════════════════════════════════════════
          PHARMACY WORKSPACE PANEL — opens inline on row click, no navigation
      ════════════════════════════════════════════════════════════════════ */}
      {panelRx && (
        // key: switching drugs starts a clean panel (no dispense form or safety alert carried over from the last drug)
        <PharmacyWorkspacePanel key={panelRx.id} prescription={panelRx} initialTab={panelInitialTab} onClose={closePanel}
          onSwitch={(rx) => setPanelRx(rx)} />
      )}
    </motion.div>
  );
}

/** Who pays, and whether the patient is admitted (an open prescription, issued per shift and billed as issued). */
function PayerChip({ rx }: { rx: any }) {
  return (
    <span className="flex flex-wrap gap-1">
      {rx.payer === "hmo" && <span className="rounded bg-violet-100 px-1.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-900/40 dark:text-violet-200">{hmoLabel(rx)}</span>}
      {rx.pays_privately && <span className="rounded bg-violet-100 px-1.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-900/40 dark:text-violet-200">{hmoLabel(rx)}, paying privately</span>}
      {rx.payer === "staff" && <span className="rounded bg-slate-100 px-1.5 text-[10px] font-semibold text-slate-700">Staff</span>}
      {rx.inpatient && <span className="rounded bg-sky-100 px-1.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">Admitted</span>}
      {rx.care === "waiting_bed" && <span className="rounded bg-sky-50 px-1.5 text-xs font-semibold text-sky-800 dark:bg-sky-900/30 dark:text-sky-200">Waiting for a bed</span>}
      {rx.care === "emergency" && <span className="rounded bg-red-100 px-1.5 text-xs font-semibold text-red-800 dark:bg-red-900/40 dark:text-red-200">Emergency</span>}
      {(rx.care === "not_admitted" || rx.care === "waiting_bed") && rx.encounter_id && <BackToOutpatient rx={rx} />}
    </span>
  );
}

/** A visit marked Inpatient with no bed is an outpatient's (client, 2 Jan 2027): put it back, so its drugs are billed and given as usual. */
function BackToOutpatient({ rx }: { rx: any }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const go = useMutation({
    mutationFn: (reason: string) => api.hospital.queue.backToOutpatient(rx.encounter_id, reason),
    onSuccess: (r: any) => {
      toast({ title: `${rx.patient_name ?? "The patient"} is an outpatient again`, description: r?.bills?.length ? `Sent to the cashier: ${r.bills.join(", ")}.` : "Their drugs are billed and given as for any outpatient." });
      qc.invalidateQueries({ queryKey: ["pharmacy-rx"] });
      qc.invalidateQueries({ queryKey: ["pharmacy-stats"] });
    },
    onError: (e: any) => toast({ title: "Could not change the visit", description: e?.message, variant: "destructive" }),
  });
  return (
    <button type="button" data-tour-id="pharmacy-not-admitted" disabled={go.isPending}
      className="rounded border border-amber-500/60 bg-amber-50 px-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-200"
      onClick={(e) => {
        e.stopPropagation();
        const reason = window.prompt(`${rx.patient_name ?? "This patient"} is not in a bed. Put the visit back to outpatient? Their drugs then go to the cashier as for any outpatient.\n\nWhy (for the record)?`, "Not admitted: the visit was opened as inpatient by mistake");
        if (reason && reason.trim().length >= 3) go.mutate(reason.trim());
      }}>
      {rx.care === "not_admitted" ? "Marked inpatient, no bed: make outpatient" : "Not admitted? Make outpatient"}
    </button>
  );
}

/** Pharmacy meeting (Dec 2026): the HMO's answer on each drug, on the queue - no need to phone to ask. */
function HmoStateChip({ state, code }: { state: string; code?: string | null }) {
  const m: Record<string, [string, string]> = {
    covered: ["Covered", "bg-emerald-100 text-emerald-800"],
    approved: ["HMO approved", "bg-emerald-100 text-emerald-800"],
    approval_requested: ["Waiting for HMO approval", "bg-amber-100 text-amber-900"],
    not_covered: ["Not covered - patient pays", "bg-red-100 text-red-800"],
    not_billed: ["Not billed yet", "bg-slate-100 text-slate-700"],
  };
  const [label, cls] = m[state] ?? [state, "bg-slate-100 text-slate-700"];
  return <span className={`ml-1 rounded px-1.5 text-[10px] font-semibold ${cls}`}>{label}{code ? ` · ${code}` : ""}</span>;
}
