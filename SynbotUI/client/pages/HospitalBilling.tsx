import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/BackButton";
import { UnpostedBanner } from "@/components/books/UnpostedBanner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  DollarSign, RefreshCw, Loader2, ReceiptText, Building, AlertCircle,
  User, FilePlus2, AlertTriangle,
} from "lucide-react";
import { OpenStays } from "@/components/billing/OpenStays";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { BooksShell } from "@/components/books/BooksShell";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { GenerateBillPanel } from "@/components/billing/GenerateBillPanel";
import { BillBadge, ClaimBadge, naira, fmtDate, BILL_STATUSES, CLAIM_STATUSES, OPEN_BILL_STATUSES } from "@/components/billing/billing-shared";
import { DoneTodayCard, doneToday, type DoneRow } from "@/components/shared/DoneTodayCard";
import { PatientBillingHistory } from "@/components/billing/PatientBillingHistory";
import { WardRatesCard } from "@/components/billing/WardRatesCard";
import { RoomRatesCard } from "@/components/billing/RoomRatesCard";
import { DiscountApprovalsCard } from "@/components/billing/DiscountApprovalsCard";
import { CashierDayPanel } from "@/components/billing/CashierDayPanel";
import { OwedBanner } from "@/components/billing/OwedBanner";
import { ServiceWalkIn } from "@/components/billing/ServiceWalkIn";
import { FlaskConical } from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────
interface Bill {
  id: number;
  patient_id?: number;
  patient_name?: string;
  patient_mrn?: string;
  encounter_id?: number;
  bill_number?: string;
  subtotal?: number;
  discount?: number;
  hmo_covered?: number;
  patient_balance?: number;
  status?: string;
  billed_at?: string;
}

interface HmoClaim {
  id: number;
  bill_id?: number;
  billing_id?: number;
  hmo_provider?: string;
  insurer_name?: string;
  claim_amount?: number;
  status?: string;
  submitted_at?: string;
  approved_amount?: number;
  notes?: string;
}

interface UnbilledEncounter {
  id: number;
  patient_id?: number;
  patient_name?: string;
  patient_mrn?: string;
  queue_number?: string;
  department?: string;
  chief_complaint?: string;
  created_at?: string;
  status?: string;
  /** orders (drugs, tests, scans, procedures) not on a bill yet */
  unbilled_orders?: number;
  /** what the patient came for: lab / scan / investigation = a test only (no vitals, no doctor) */
  visit_purpose?: string | null;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function HospitalBilling({ inBooks = false }: { inBooks?: boolean } = {}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const patientIdFilter = Number(searchParams.get("patient_id") ?? 0) || undefined;

  // Identity comes from the patient record, not from the first bill. A patient
  // with no bills yet still has a name, and a cashier reading
  // "Patient ID 94398" cannot confirm they have the right person.
  const { data: patientData } = useQuery({
    queryKey: ["billing-patient", patientIdFilter],
    queryFn: () => api.hospital.patients.getById(patientIdFilter!),
    enabled: !!patientIdFilter,
  });
  const billingPatient = patientData?.patient;
  const qc = useQueryClient();
  const { toast } = useToast();

  // Honour ?tab= so a link can open straight on a patient's account (the HMO desk's "Open full account" lands here,
  // not on the Bills worklist) or their claims.
  const initialTab = ["bills", "claims", "history", "unbilled", "day"].includes(searchParams.get("tab") ?? "") ? searchParams.get("tab")! : "bills";
  const [tab, setTab] = useState(initialTab);
  // Walkthrough (8 Dec 2026): the cashier works the bills still to collect; a paid bill moves to "Paid today" below.
  const [billFilter, setBillFilter]     = useState("open");
  // Royan and Scancare are separate companies: the hospital's bills by default, Scancare's on request
  const [company, setCompany]           = useState("ROYAN");
  // HMO patients' bills apart from private ones (the HMO desk opens this page on ?payer=hmo)
  const [payer, setPayer]               = useState<string>(() => (["hmo", "private"].includes(searchParams.get("payer") ?? "") ? searchParams.get("payer")! : "all"));
  // Inpatient vs outpatient billing queues, so the cashier can work one at a time
  const [care, setCare]                 = useState<string>(() => (["ipd", "opd"].includes(searchParams.get("care") ?? "") ? searchParams.get("care")! : "all"));
  const [claimFilter, setClaimFilter]   = useState("all");
  const [panelBill, setPanelBill]       = useState<Bill | null>(null);
  const [panelReceive, setPanelReceive] = useState(false);
  const [panelTab, setPanelTab]         = useState<string | undefined>(undefined);
  const [generateEncounter, setGenerateEncounter] = useState<UnbilledEncounter | null>(null);
  // Lab / scan only (11 Dec 2026): true for a new walk-in, or the patient already on a lab-only visit
  const [serviceWalkIn, setServiceWalkIn] = useState<boolean | any>(false);

  // Queries
  const { data: billsData, isLoading: billsLoading, refetch: refetchBills, isFetching: billingFetching } = useQuery({
    queryKey: ["hospital-bills", billFilter, patientIdFilter, company, payer, care],
    queryFn: () => api.hospital.billing.listBills({
      ...(company !== "ALL" && { entity: company }),
      ...(payer !== "all" && { payer }),
      ...(care !== "all" && { care }),
      ...(billFilter !== "all" && { status: billFilter }),
      ...(billFilter === "open" && { limit: 500 }),
      ...(patientIdFilter && { patient_id: patientIdFilter }),
    }),
    refetchInterval: 60_000,
  });
  const allBills: Bill[] = Array.isArray(billsData?.bills) ? billsData.bills : Array.isArray(billsData) ? billsData : [];
  const bills: Bill[] = billFilter === "open" ? allBills.filter((b) => (OPEN_BILL_STATUSES as readonly string[]).includes(String(b.status))) : allBills;
  const { data: paidData } = useQuery({
    queryKey: ["hospital-bills", "paid-today", company],
    queryFn: () => api.hospital.billing.listBills({ ...(company !== "ALL" && { entity: company }), status: "paid" }),
    refetchInterval: 60_000,
    enabled: !patientIdFilter,
  });
  const paidToday: DoneRow[] = (Array.isArray(paidData?.bills) ? paidData.bills : [])
    .filter((b: any) => doneToday(b.paid_at ?? b.updated_at))
    .map((b: any) => ({ id: b.id, patient: b.patient_name ?? "—", mrn: b.patient_mrn, what: `${b.bill_number} · ${naira(b.total_amount ?? b.subtotal)}`, at: b.paid_at ?? b.updated_at }));

  const { data: claimsData, isLoading: claimsLoading, refetch: refetchClaims } = useQuery({
    queryKey: ["hospital-hmo-claims", claimFilter],
    queryFn: () => api.hospital.billing.listClaims(claimFilter !== "all" ? { status: claimFilter } : undefined),
    enabled: tab === "claims",
    refetchInterval: 120_000,
  });
  const claims: HmoClaim[] = Array.isArray(claimsData?.claims) ? claimsData.claims : Array.isArray(claimsData) ? claimsData : [];

  // Deliberately NOT tab-gated — the previous KPI bug (hmoPending reading 0
  // off the Bills tab) came from exactly this kind of gating. The tab
  // trigger's badge count must stay accurate regardless of active tab.
  const { data: unbilledData, refetch: refetchUnbilled } = useQuery({
    queryKey: ["hospital-unbilled-encounters"],
    queryFn: () => api.hospital.billing.listUnbilledEncounters(),
    refetchInterval: 30_000,
  });
  const unbilled: UnbilledEncounter[] = Array.isArray(unbilledData?.encounters) ? unbilledData.encounters : [];
  // Came only for a test and nothing chosen yet (registered at the front desk as lab / scan only)
  const { data: staysData } = useQuery({ queryKey: ["open-stays"], queryFn: () => api.hospital.billing.openStays(), refetchInterval: 60_000 });
  const stayCount: number = (staysData?.stays ?? []).filter((s: any) => s.items > 0).length;
  const isServiceOnly = (e: UnbilledEncounter) => ["lab", "scan", "investigation", "pharmacy"].includes(e.visit_purpose ?? "");
  const waitingTests = unbilled.filter((e) => isServiceOnly(e) && !e.unbilled_orders);
  const chooseTests = (e: UnbilledEncounter) =>
    setServiceWalkIn({ id: e.patient_id, patient_name: e.patient_name, patient_mrn: e.patient_mrn });
  // Bill a visit's waiting orders with their prices and links (the same as the doctor's send-to-cashier).
  const billOrdersMut = useMutation({
    mutationFn: (encounterId: number) => api.hospital.billing.sendToCashier(encounterId),
    onSuccess: (r: any) => {
      const bills: any[] = r?.bills ?? [];
      toast({ title: bills.length ? `Billed: ${bills.map((b: any) => b?.bill_number).filter(Boolean).join(", ")}` : "Nothing left to bill",
        description: r?.unpriced?.length ? `No price on file for ${r.unpriced.join(", ")}: set it on the bill.` : undefined });
      void refetchUnbilled();
      void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
    },
    onError: (e: any) => toast({ title: "Could not bill the orders", description: e?.message, variant: "destructive" }),
  });

  // KPIs — sourced from /billing_hospital/stats, not client-side aggregation
  // over a possibly filter/tab-scoped worklist (the exact bug this replaces).
  const { data: statsData } = useQuery({
    queryKey: ["hospital-billing-stats", company],
    queryFn: () => api.hospital.billing.getStats(company !== "ALL" ? { entity: company } : undefined),
    refetchInterval: 60_000,
  });
  const stats = statsData ?? {};

  const body = (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      {/* Safety net: anything that never reached the books, surfaced where the cashier works. */}
      <UnpostedBanner />

      {patientIdFilter && <OwedBanner patientId={patientIdFilter} label="This patient owes"
        onOpenBill={(id) => { const b = allBills.find((x: any) => Number(x.id) === Number(id)); if (b) { setPanelReceive(true); setPanelTab(undefined); setPanelBill(b); } }} />}
      {/* Patient filter banner */}
      {patientIdFilter && (
        <div className="flex items-center gap-3 rounded-lg border border-blue-500/20 bg-blue-500/5 px-4 py-2.5">
          <User className="h-4 w-4 text-blue-400 shrink-0" />
          <span className="text-sm text-blue-700 dark:text-blue-300 flex-1">
            {(() => {
              const name = billingPatient?.full_name ?? bills[0]?.patient_name;
              const mrn  = billingPatient?.mrn ?? bills[0]?.patient_mrn;
              if (billsLoading && !name) return "Loading patient billing…";
              if (!name) {
                return (
                  <>Showing bills for Patient ID <span className="font-mono font-semibold">{patientIdFilter}</span></>
                );
              }
              return (
                <>
                  Showing bills for <span className="font-semibold">{name}</span>
                  {mrn && <span className="ml-1.5 font-mono opacity-80">({mrn})</span>}
                  {billingPatient?.patient_type && (
                    <span className="ml-1.5 capitalize opacity-80">· {billingPatient.patient_type}</span>
                  )}
                  {bills.length === 0 && !billsLoading && (
                    <span className="ml-1.5 opacity-80">— no bills on file yet</span>
                  )}
                </>
              );
            })()}
          </span>
          <BackButton fallback="/hospital/billing" className="h-7 text-xs text-muted-foreground hover:text-foreground">All Bills</BackButton>
        </div>
      )}

      {/* Header — hidden inside the Books shell, which supplies its own title bar */}
      {!inBooks && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">
                {patientIdFilter ? "Patient Billing" : "Hospital Billing"}
              </h1>
              <ShowMeHow only={["cashier-payment"]} />
            </div>
            <p className="text-sm text-muted-foreground">
              {patientIdFilter ? "Bills, payments and claims for this patient" : "Bills, payments, and HMO claims management"}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => { void refetchBills(); void refetchClaims(); void refetchUnbilled(); }} disabled={billingFetching} className="gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", billingFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      )}

      {/* Discounts a cashier applied, waiting for finance / an admin (the workspace links here) */}
      {!patientIdFilter && <DiscountApprovalsCard />}

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "Total Outstanding", value: naira(stats.total_outstanding), icon: <DollarSign className="h-4 w-4" />,   color: "text-red-400"    },
          { label: "Pending Bills",     value: stats.pending_count ?? 0,       icon: <ReceiptText className="h-4 w-4" />,  color: "text-yellow-400" },
          { label: "Partial Bills",     value: stats.partial_count ?? 0,       icon: <AlertCircle className="h-4 w-4" />,  color: "text-blue-400"   },
          { label: "Disputed Bills",    value: stats.disputed_count ?? 0,      icon: <AlertTriangle className="h-4 w-4" />, color: "text-orange-400" },
          { label: "HMO Pending Claims", value: stats.hmo_pending_count ?? 0,  icon: <Building className="h-4 w-4" />,     color: "text-purple-400" },
        ].map(k => (
          <Card key={k.label} className="shadow-sm">
            <CardContent className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-muted-foreground">{k.label}</p>
                  <p className={cn("mt-1 font-bold tabular-nums leading-tight", typeof k.value === "string" ? "text-lg" : "text-2xl")}>{k.value}</p>
                </div>
                <span className={cn("rounded-md bg-muted p-1.5", k.color)}>{k.icon}</span>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Lab / scan only: the patient comes to the cashier, the tests are picked and paid, the patient goes to the lab */}
      {!patientIdFilter && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-teal-500/30 bg-teal-500/5 px-3 py-2.5">
          <FlaskConical className="h-4 w-4 text-teal-600" />
          <span className="text-sm font-medium">Only a lab test or medicines?</span>
          {waitingTests.length > 0 ? (
            <>
              <span className="text-xs text-muted-foreground">Waiting for their tests to be chosen:</span>
              {waitingTests.slice(0, 6).map((e) => (
                <Button key={e.id} size="sm" variant="outline" className="h-7 gap-1 border-teal-500/50 px-2 text-xs" onClick={() => chooseTests(e)}>
                  {e.patient_name ?? "Patient"}{e.queue_number && <span className="font-mono text-muted-foreground">{e.queue_number}</span>}
                </Button>
              ))}
            </>
          ) : (
            <span className="text-xs text-muted-foreground">Pick the tests or over-the-counter medicines, take the payment, and the patient goes straight to the lab or the pharmacy (no vitals, no doctor).</span>
          )}
          <Button size="sm" className="ml-auto h-8 gap-1.5 bg-teal-600 text-white hover:bg-teal-700" onClick={() => setServiceWalkIn(true)}>
            <FlaskConical className="h-3.5 w-3.5" /> Lab / medicines walk-in
          </Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="bills" data-tour-id="billing-bills-tab">Bills</TabsTrigger>
          <TabsTrigger value="claims">HMO Claims</TabsTrigger>
          <TabsTrigger value="history" className="gap-1.5">
            Patient Account
          </TabsTrigger>
          <TabsTrigger value="unbilled" className="gap-1.5">
            Awaiting Generation
            {unbilled.length + stayCount > 0 && (
              <span className="rounded-full bg-red-500/20 text-red-700 dark:text-red-400 text-xs font-semibold px-1.5 py-0.5">{unbilled.length + stayCount}</span>
            )}
          </TabsTrigger>
          {!patientIdFilter && <TabsTrigger value="day" data-tour-id="billing-day-tab">End of day</TabsTrigger>}
        </TabsList>

        {/* Bills tab */}
        <TabsContent value="bills" className="space-y-4">
          {/* One toolbar: queue (inpatient / outpatient), status, payer and company, evenly spaced. */}
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-muted-foreground">Queue</span>
              <div className="inline-flex rounded-md border bg-background p-0.5">
                {[["all", "All"], ["opd", "Outpatient"], ["ipd", "Inpatient"]].map(([v, l]) => (
                  <button key={v} onClick={() => setCare(v)}
                    className={cn("h-7 rounded px-3 text-xs font-medium transition-colors",
                      care === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="h-6 w-px bg-border max-sm:hidden" />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-xs font-semibold text-muted-foreground">Status</span>
              {["open", "all", ...BILL_STATUSES].map(s => (
                <button key={s} onClick={() => setBillFilter(s)}
                  className={cn("h-7 rounded-full border px-3 text-xs capitalize transition-colors",
                    billFilter === s ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
                  {s === "all" ? "All" : s === "open" ? "To collect" : s.replace(/_/g, " ")}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <select className="h-8 rounded-md border bg-background px-2 text-xs" value={payer} onChange={(e) => setPayer(e.target.value)}>
                <option value="all">All patients</option><option value="hmo">HMO patients</option><option value="private">Private patients</option>
              </select>
              <select className="h-8 rounded-md border bg-background px-2 text-xs" value={company} onChange={(e) => setCompany(e.target.value)}>
                <option value="ROYAN">Royan Hospital bills</option><option value="SCANCARE">Scancare bills</option><option value="ALL">Both companies</option>
              </select>
            </div>
          </div>
          <Card>
            <CardContent className="p-0">
              {billsLoading ? (
                <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table className="[&_td]:px-1.5 [&_td]:py-2.5 [&_th]:px-1.5 sm:[&_td]:px-3 sm:[&_th]:px-3">
                  <TableHeader>
                    <TableRow>
                      {/* on a phone: patient (with bill number, date, status) and amount only; the rest is under them */}
                      <TableHead className="max-sm:hidden">Bill #</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead className="text-right max-sm:hidden">Total</TableHead>
                      <TableHead className="text-right max-sm:hidden">HMO</TableHead>
                      <TableHead className="text-right max-sm:hidden">Discount</TableHead>
                      <TableHead className="text-right">Patient Due</TableHead>
                      <TableHead className="max-sm:hidden">Status</TableHead>
                      <TableHead className="max-sm:hidden">Date</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bills.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={9} className="py-8 text-center text-muted-foreground">
                          <ReceiptText className="mx-auto mb-2 h-6 w-6 opacity-30" />No bills found
                        </TableCell>
                      </TableRow>
                    ) : bills.map(b => (
                      <TableRow key={b.id} className="cursor-pointer hover:bg-muted" onClick={() => { setPanelReceive(false); setPanelTab(undefined); setPanelBill(b); }}>
                        <TableCell className="font-mono text-xs max-sm:hidden">{b.bill_number ?? String(b.id).slice(0, 8)}</TableCell>
                        <TableCell className="text-xs">
                          {b.patient_name ? (
                            <div className="flex flex-col">
                              <span className="font-medium">{b.patient_name}</span>
                              {b.patient_mrn && <span className="font-mono text-xs text-muted-foreground"><Mrn v={b.patient_mrn} /></span>}
                              {(b as any).payer_type === "hmo" ? (
                                <span className="mt-0.5 inline-flex w-fit items-center rounded border border-violet-400 bg-violet-50 px-1.5 py-0.5 text-xs font-semibold text-violet-800 dark:bg-violet-500/15 dark:text-violet-300">
                                  HMO · {(b as any).hmo_name ?? "insured"}{(b as any).membership_id ? ` · ${(b as any).membership_id}` : ""}
                                </span>
                              ) : (b as any).payer_type === "staff" ? (
                                <span className="mt-0.5 inline-flex w-fit items-center rounded border border-sky-400 bg-sky-50 px-1.5 py-0.5 text-xs font-semibold text-sky-800 dark:bg-sky-500/15 dark:text-sky-300">
                                  RHS · {(b as any).hmo_name ?? "Staff scheme"}
                                </span>
                              ) : (b as any).payer_type === "private" ? (
                                <span className="mt-0.5 w-fit text-xs font-medium text-foreground/70">Private</span>
                              ) : null}
                              {(b as any).care_type && (
                                <span className={cn("mt-0.5 w-fit rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                                  (b as any).care_type === "ipd"
                                    ? "border-teal-400 bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300"
                                    : "border-border bg-muted/40 text-muted-foreground")}>
                                  {(b as any).care_type === "ipd" ? "Inpatient" : "Outpatient"}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="font-mono">{b.patient_id != null ? String(b.patient_id) : "—"}</span>
                          )}
                          <div className="mt-1 space-y-1 sm:hidden">
                            <p className="text-xs text-muted-foreground">{b.bill_number ?? String(b.id).slice(0, 8)}{b.billed_at ? ` · ${new Date(b.billed_at).toLocaleDateString()}` : ""}</p>
                            <BillBadge status={b.status} />
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right text-sm tabular-nums max-sm:hidden">{naira(b.subtotal)}</TableCell>
                        <TableCell className="whitespace-nowrap text-right text-xs tabular-nums max-sm:hidden">
                          {(b.hmo_covered ?? 0) > 0 ? (
                            <span className="text-green-700 dark:text-green-400 font-medium">{naira(b.hmo_covered)}</span>
                          ) : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground max-sm:hidden">
                          {b.discount != null && b.discount > 0 ? naira(b.discount) : "—"}
                        </TableCell>
                        <TableCell className={cn("whitespace-nowrap text-right text-sm font-semibold tabular-nums", ((b as any).outstanding ?? b.patient_balance ?? 0) > 0 ? "text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400")}>
                          {naira(b.patient_balance)}
                          {(b as any).amount_paid > 0 && ((b as any).outstanding ?? 0) > 0 && (
                            <span className="block text-xs font-normal text-muted-foreground">{naira((b as any).outstanding)} owing</span>
                          )}
                          <span className="block text-xs font-normal text-muted-foreground sm:hidden">
                            <span className="block">Total {naira(b.subtotal)}</span>
                            {(b.hmo_covered ?? 0) > 0 && <span className="block">HMO {naira(b.hmo_covered)}</span>}
                            {(b.discount ?? 0) > 0 && <span className="block">Discount {naira(b.discount)}</span>}
                          </span>
                        </TableCell>
                        <TableCell className="max-sm:hidden"><BillBadge status={b.status} /></TableCell>
                        <TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground max-sm:hidden">
                          {b.billed_at ? new Date(b.billed_at).toLocaleDateString() : "—"}
                        </TableCell>
                        <TableCell className="w-[1%] text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="flex flex-wrap items-center justify-end gap-1">
                          {["pending", "partial"].includes(String(b.status)) && ((b as any).outstanding ?? 0) > 0 && (
                            <Button size="sm" className="h-7 px-2 text-xs" onClick={() => { setPanelTab(undefined); setPanelReceive(true); setPanelBill(b); }}>
                              Receive
                            </Button>
                          )}
                          {(b as any).payer_type === "hmo" && (
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice?claims=1`, "_blank")}>
                              Claims form
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice`, "_blank")}>
                            Invoice
                          </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          {!patientIdFilter && (
            <DoneTodayCard title="Paid today" whatLabel="Bill" rows={paidToday}
              onOpen={(id) => { const b = (paidData?.bills ?? []).find((x: any) => x.id === id); if (b) { setPanelReceive(false); setPanelTab(undefined); setPanelBill(b); } }} />
          )}
        </TabsContent>

        {/* HMO Claims tab */}
        <TabsContent value="claims" className="space-y-4">
          <div className="mt-4 flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/30 px-3 py-2.5">
            <span className="mr-0.5 text-xs font-semibold text-muted-foreground">Status</span>
            {["all", ...CLAIM_STATUSES].map(s => (
              <button key={s} onClick={() => setClaimFilter(s)}
                className={cn("h-7 rounded-full border px-3 text-xs capitalize transition-colors",
                  claimFilter === s ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
                {s === "all" ? "All" : s.replace(/_/g, " ")}
              </button>
            ))}
          </div>
          <Card>
            <CardContent className="p-0">
              {claimsLoading ? (
                <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Claim #</TableHead>
                      <TableHead>Insurer</TableHead>
                      <TableHead className="text-right">Claim Amt</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Submitted</TableHead>
                      <TableHead className="text-right">Approved</TableHead>
                      <TableHead>Notes</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {claims.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                          <Building className="mx-auto mb-2 h-6 w-6 opacity-30" />No HMO claims found
                        </TableCell>
                      </TableRow>
                    ) : claims.map(c => (
                      <TableRow key={c.id} className={c.billing_id ? "cursor-pointer hover:bg-muted" : ""}
                        onClick={() => { if (c.billing_id) { setPanelReceive(false); setPanelTab("claims"); setPanelBill({ id: c.billing_id } as any); } }}>
                        <TableCell className="font-mono text-xs">{String(c.id).slice(0, 8)}</TableCell>
                        <TableCell className="text-sm">{c.insurer_name ?? c.hmo_provider ?? "—"}</TableCell>
                        <TableCell className="text-right text-sm">{naira(c.claim_amount)}</TableCell>
                        <TableCell><ClaimBadge status={c.status} /></TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {c.submitted_at ? new Date(c.submitted_at).toLocaleDateString() : "—"}
                        </TableCell>
                        <TableCell className="text-right text-sm text-green-700 dark:text-green-400">{naira(c.approved_amount)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-[120px] truncate">
                          {c.notes ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Awaiting Generation tab */}
        <TabsContent value="unbilled" className="space-y-4">
          <OpenStays />
          <h3 className="pt-2 text-sm font-semibold">Outpatients</h3>
          <p className="text-xs text-muted-foreground">
            Visits with something not billed yet: drugs, tests, scans or procedures ordered but not on a bill, or a visit routed to billing with no bill.
            <b> Bill the orders</b> puts them on a bill with their prices; or click the row to write the bill by hand.
          </p>
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Queue #</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Department</TableHead>
                    <TableHead>Chief Complaint</TableHead>
                    <TableHead>Not billed</TableHead>
                    <TableHead>Since</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {unbilled.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                        <FilePlus2 className="mx-auto mb-2 h-6 w-6 opacity-30" />Nothing awaiting a bill
                      </TableCell>
                    </TableRow>
                  ) : unbilled.map(e => (
                    <TableRow key={e.id} className="cursor-pointer hover:bg-muted" onClick={() => setGenerateEncounter(e)}>
                      <TableCell className="font-mono text-xs text-primary font-semibold">{e.queue_number ?? String(e.id).slice(0, 6)}</TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">{e.patient_name ?? "Unknown"}</div>
                        {e.patient_mrn && <div className="text-xs font-mono text-muted-foreground"><Mrn v={e.patient_mrn} /></div>}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{e.department ?? "—"}</TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-[180px] truncate">{e.chief_complaint ?? "—"}</TableCell>
                      <TableCell className="text-xs">{e.unbilled_orders ? `${e.unbilled_orders} order${e.unbilled_orders === 1 ? "" : "s"}`
                        : isServiceOnly(e) ? <span className="text-teal-700 dark:text-teal-400">came for a test / medicines - choose them</span>
                        : <span className="text-muted-foreground">no bill</span>}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{fmtDate(e.created_at)}</TableCell>
                      <TableCell className="w-[1%] text-right" onClick={(ev) => ev.stopPropagation()}>
                        {!!e.unbilled_orders && (
                          <Button size="sm" className="h-7 gap-1 px-2 text-xs" disabled={billOrdersMut.isPending}
                            onClick={() => billOrdersMut.mutate(e.id)}>
                            <FilePlus2 className="h-3.5 w-3.5" /> Bill the orders
                          </Button>
                        )}
                        {!e.unbilled_orders && isServiceOnly(e) && (
                          <Button size="sm" className="h-7 gap-1 bg-teal-600 px-2 text-xs text-white hover:bg-teal-700" onClick={() => chooseTests(e)}>
                            <FlaskConical className="h-3.5 w-3.5" /> Choose tests / medicines
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
        {/* Search any patient and read their whole account, including bills
            from before go-live. The Bills worklist deliberately hides those. */}
        <TabsContent value="history" className="space-y-4">
          <PatientBillingHistory initialPatientId={patientIdFilter} />
        </TabsContent>

        {/* Cashier end of day: cash / POS / transfer taken, counted against the drawer (6.4) */}
        <TabsContent value="day" className="space-y-4">
          <CashierDayPanel />
        </TabsContent>
      </Tabs>

      <ServiceWalkIn open={!!serviceWalkIn} initialClient={serviceWalkIn === true ? null : serviceWalkIn}
        onClose={(bills) => {
          setServiceWalkIn(false);
          // straight to taking the payment (the lab bill first; a Scancare bill stays on the Bills list)
          if (bills?.length) { setPanelTab(undefined); setPanelReceive(true); setPanelBill(bills[0]); }
        }} />

      {panelBill && (
        <BillingWorkspacePanel key={`${panelBill.id}:${panelReceive}:${panelTab}`} bill={panelBill} receive={panelReceive} initialTab={panelTab}
          onClose={() => setPanelBill(null)} />
      )}
      {generateEncounter && (
        <GenerateBillPanel encounter={{ ...generateEncounter, patient_id: generateEncounter.patient_id ?? "" }} onClose={() => setGenerateEncounter(null)} />
      )}

      {/* Rate configuration, at the bottom and folded away.
          These are two long lists of rooms and wards that get set once and
          rarely revisited, and sitting above the bills they pushed the actual
          billing work off the screen. Rooms first: the charge resolves
          bed -> room -> ward, so the room rate is what almost every bed bills
          at, and the ward card sets the fallback for rooms with none. */}
      <div className="space-y-3 pt-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Rate configuration
        </p>
        <RoomRatesCard />
        <WardRatesCard />
      </div>

    </motion.div>
  );
  // Inside Finance, render within the Roy Books shell so switching Control Tower ↔ Billing & Cashier stays in the
  // same frame (it used to jump out to a standalone page). Cashiers still open /hospital/billing on its own.
  return inBooks ? <BooksShell title="Billing & Cashier">{body}</BooksShell> : body;
}
