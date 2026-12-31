import { RefundsPanel } from "@/components/billing/Refunds";
import { PaysPrivatelyTag } from "@/components/shared/PayerTag";
import { PayAfterCareTag } from "@/components/billing/PayAfterCare";
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useState } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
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
import { MonthlyBilling, useMonthlyAccounts } from "@/components/billing/MonthlyBilling";
import { Segmented } from "@/components/shared/Segmented";
import { OpenStays } from "@/components/billing/OpenStays";
import { ScancareDayReport } from "@/components/billing/ScancareDayReport";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { BooksShell } from "@/components/books/BooksShell";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { GenerateBillPanel } from "@/components/billing/GenerateBillPanel";
import { BillsTable } from "@/components/billing/BillsTable";
import { HopeCardsToCheck } from "@/components/billing/HopeCardCheck";
import { SplitStays } from "@/components/billing/SplitStays";
import { WalkInBill, ScancareRegisterDialog } from "@/components/radiology/ScancareBilling";
import { ScancareToBill } from "@/components/radiology/ScancareDashboard";
import { Input } from "@/components/ui/input";
import { ClaimBadge, naira, fmtDate, BILL_STATUSES, CLAIM_STATUSES, OPEN_BILL_STATUSES } from "@/components/billing/billing-shared";
import { DoneTodayCard, doneToday, type DoneRow } from "@/components/shared/DoneTodayCard";
import { PatientBillingHistory } from "@/components/billing/PatientBillingHistory";
import { PricesToSet, useCanSetPrices, useMissingPrices } from "@/components/billing/PricesToSet";
import { WardRatesCard } from "@/components/billing/WardRatesCard";
import { RoomRatesCard } from "@/components/billing/RoomRatesCard";
import { DiscountApprovalsCard } from "@/components/billing/DiscountApprovalsCard";
import { CashierDayPanel } from "@/components/billing/CashierDayPanel";
import { OwedBanner } from "@/components/billing/OwedBanner";
import { ServiceWalkIn } from "@/components/billing/ServiceWalkIn";
import { FlaskConical, Lock, Search, UserPlus, X } from "lucide-react";
import { useIdentity, brand } from "@/lib/identity";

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
  pays_privately?: boolean;
  hmo_on_file?: string | null;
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
  /** the clinic, and the names of what is waiting for a bill */
  seen_at?: string | null;
  waiting_for?: string[];
  /** the cashier agreed this patient pays for everything after all the care is given */
  pay_after_care?: boolean;
}

const CLINICS = [["", "Every clinic"], ["specialist", "Specialist clinics (all)"], ["immunisation", "Immunization"], ["antenatal", "Antenatal"], ["lab_pharmacy", "Lab or medicines only"]];

// ─── Component ────────────────────────────────────────────────────────────────
/** The hospital's Billing & Cashier; with `scancare`, the same page for Scancare's own bills (client, 17 Dec 2026); with
 *  `urology`, the same page for the Urology department's own bills (URB-, client, 22 Dec 2026). */
export default function HospitalBilling({ inBooks = false, scancare = false, urology = false, embedded = false }: { inBooks?: boolean; scancare?: boolean; urology?: boolean; embedded?: boolean } = {}) {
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
  const initialTab = ["bills", "claims", "history", "unbilled", "monthly", "day", "refunds"].includes(searchParams.get("tab") ?? "") ? searchParams.get("tab")!
    : searchParams.get("status") === "hmo_to_sign" || searchParams.get("payer") === "hmo" ? "claims" : "bills";
  const [tab, setTab] = useState(initialTab);
  // patients owed money back: what Roy found and what waits for finance (client, 26 Dec 2026)
  const refundsQ = useQuery({ queryKey: ["refunds", "open"], queryFn: () => api.hospital.billing.refunds("open"), refetchInterval: 60_000, enabled: !patientIdFilter });
  const refundCount = (refundsQ.data?.counts?.suggested ?? 0) + (refundsQ.data?.counts?.requested ?? 0);
  // Walkthrough (8 Dec 2026): the cashier works the bills still to collect; a paid bill moves to "Paid today" below.
  const [billFilter, setBillFilter]     = useState(() => (searchParams.get("status") === "all" ? "all" : "open"));
  // Each company bills on its own (Settings › Hospital identity): the main company's bills by default, another's on request
  const { loaded: idLoaded, main: mainCo, running: runningCo, companies: allCos } = useIdentity();
  const [companyPick, setCompany]       = useState("");
  const company = companyPick || (idLoaded ? (scancare ? runningCo("imaging") : urology ? runningCo("urology") : mainCo.code) : "");
  // Urology's cashier is part of the Urology department: the same per-person switch as its dashboard
  const uroAccess = useQuery({ queryKey: ["cf-access"], queryFn: () => api.clinicalFollowup.access(), enabled: urology, staleTime: 60_000 });
  // Bills is what patients pay; HMO Claims is what the HMOs pay (client, 18 Dec 2026)
  const [hmoView, setHmoView]           = useState<"hmo_to_sign" | "hmo_signed" | "hmo_all" | "sent">("hmo_to_sign");
  const [hmoName, setHmoName]           = useState("");
  // Inpatient vs outpatient billing queues, so the cashier can work one at a time
  const [care, setCare]                 = useState<string>(() => (["ipd", "opd"].includes(searchParams.get("care") ?? "") ? searchParams.get("care")! : "all"));
  const [claimFilter, setClaimFilter]   = useState("all");
  const [panelBill, setPanelBill]       = useState<Bill | null>(null);
  const [panelReceive, setPanelReceive] = useState(false);
  const [panelTab, setPanelTab]         = useState<string | undefined>(undefined);
  const [generateEncounter, setGenerateEncounter] = useState<UnbilledEncounter | null>(null);
  // Lab / scan only (11 Dec 2026): true for a new walk-in, or the patient already on a lab-only visit
  const [serviceWalkIn, setServiceWalkIn] = useState<boolean | any>(false);

  // Find anybody: what is typed is looked for in every bill, paid ones too, and among the visits waiting for a bill
  const [typed, setTyped] = useState(searchParams.get("q") ?? "");
  const [term, setTerm] = useState(typed.trim());
  useEffect(() => { const t = setTimeout(() => setTerm(typed.trim().length >= 2 ? typed.trim() : ""), 300); return () => clearTimeout(t); }, [typed]);
  const [clinic, setClinic] = useState(urology ? "urology" : "");
  // Scancare's own walk-in: true, or a client just registered
  const [scancareWalkIn, setScancareWalkIn] = useState<boolean | any>(false);
  const [registering, setRegistering] = useState(false);
  const [monthlyPatient, setMonthlyPatient] = useState<number | null>(null);
  const openBill = async (b: any, receive: boolean, parts?: any[]) => {
    // a visit billed in parts: its unpaid parts become one bill first, so there is one payment, one receipt, one invoice
    // (a stay does this by itself in the panel)
    const unpaid = (parts ?? []).filter((x) => x.status === "pending" && Number(x.outstanding ?? 0) > 0 && !(Number(x.hmo_covered) > 0));
    if (receive && unpaid.length > 1 && b.encounter_id && b.care_type !== "ipd") {
      try {
        const r = await api.hospital.billing.oneBillForVisit(b.encounter_id, b.entity ?? undefined);
        if (r.joined?.length) toast({ title: `The visit is on one bill: ${r.bill.bill_number}` });
        b = { ...b, ...r.bill };
        void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
      } catch (e: any) { toast({ title: "The bills could not be joined", description: e?.message, variant: "destructive" }); }
    }
    setPanelTab(undefined); setPanelReceive(receive); setPanelBill(b);
  };
  const status = billFilter === "all" || (term && billFilter === "open") ? undefined : billFilter;

  // Queries
  const { data: billsData, isLoading: billsLoading, refetch: refetchBills, isFetching: billingFetching } = useQuery({
    queryKey: ["hospital-bills", status, patientIdFilter, company, care, term, clinic],
    queryFn: () => api.hospital.billing.listBills({
      ...(company && company !== "ALL" ? { entity: company } : {}),
      ...(!patientIdFilter && { private_only: true }),       // one patient's page shows every bill of theirs
      ...(care !== "all" && { care }),
      ...(status && { status }),
      ...(term && { q: term, limit: 100 }),
      ...(clinic && { clinic }),
      ...(status === "open" && { limit: 500 }),
      ...(patientIdFilter && { patient_id: patientIdFilter }),
    }),
    refetchInterval: 60_000,
  });
  const allBills: Bill[] = Array.isArray(billsData?.bills) ? billsData.bills : Array.isArray(billsData) ? billsData : [];
  const bills: Bill[] = status === "open" ? allBills.filter((b) => (OPEN_BILL_STATUSES as readonly string[]).includes(String(b.status))) : allBills;
  const { data: hmoData, isLoading: hmoLoading, refetch: refetchHmo } = useQuery({
    queryKey: ["hospital-bills", "hmo", hmoView, patientIdFilter, company, care, term, clinic],
    queryFn: () => api.hospital.billing.listBills({
      // a search looks through every HMO bill, signed or not
      status: term || hmoView === "sent" ? "hmo_all" : hmoView, limit: 500,
      ...(company && company !== "ALL" ? { entity: company } : {}), ...(care !== "all" && { care }), ...(term && { q: term }),
      ...(clinic && { clinic }), ...(patientIdFilter && { patient_id: patientIdFilter }),
    }),
    refetchInterval: 60_000,
    enabled: (tab === "claims" && hmoView !== "sent") || !!term,
  });
  const everyHmoBill: any[] = Array.isArray(hmoData?.bills) ? hmoData.bills : [];
  const hmoNames = Array.from(new Set(everyHmoBill.map((b) => b.hmo_name).filter(Boolean))).sort() as string[];
  const hmoBills = everyHmoBill.filter((b) => !hmoName || b.hmo_name === hmoName);
  const { data: paidData } = useQuery({
    queryKey: ["hospital-bills", "paid-today", company],
    queryFn: () => api.hospital.billing.listBills({ ...(company && company !== "ALL" ? { entity: company } : {}), status: "paid" }),
    refetchInterval: 60_000,
    enabled: !patientIdFilter,
  });
  const paidToday: DoneRow[] = (Array.isArray(paidData?.bills) ? paidData.bills : [])
    .filter((b: any) => doneToday(b.paid_at ?? b.updated_at))
    .map((b: any) => ({ id: b.id, patient: b.patient_name ?? "—", mrn: b.patient_mrn, what: `${b.bill_number} · ${naira(b.total_amount ?? b.subtotal)}`, at: b.paid_at ?? b.updated_at }));

  const { data: claimsData, isLoading: claimsLoading, refetch: refetchClaims } = useQuery({
    queryKey: ["hospital-hmo-claims", claimFilter, company],
    queryFn: () => api.hospital.billing.listClaims({ ...(claimFilter !== "all" && { status: claimFilter }), ...(company && company !== "ALL" ? { entity: company } : {}) }),
    enabled: tab === "claims" && hmoView === "sent",
    refetchInterval: 120_000,
  });
  const claims: HmoClaim[] = Array.isArray(claimsData?.claims) ? claimsData.claims : Array.isArray(claimsData) ? claimsData : [];

  // Deliberately NOT tab-gated — the previous KPI bug (hmoPending reading 0
  // off the Bills tab) came from exactly this kind of gating. The tab
  // trigger's badge count must stay accurate regardless of active tab.
  const { data: unbilledData, refetch: refetchUnbilled } = useQuery({
    queryKey: ["hospital-unbilled-encounters", term, clinic],
    queryFn: () => api.hospital.billing.listUnbilledEncounters({ q: term || undefined, clinic: clinic || undefined }),
    refetchInterval: 30_000,
    enabled: !scancare,
  });
  const unbilled: UnbilledEncounter[] = (Array.isArray(unbilledData?.encounters) ? unbilledData.encounters as UnbilledEncounter[] : [])
    .slice().sort((a, b) => String(a.patient_name ?? "").localeCompare(String(b.patient_name ?? "")));     // by name, as they are looked for
  // Came only for a test and nothing chosen yet (registered at the front desk as lab / scan only)
  const { data: staysData } = useQuery({ queryKey: ["open-stays"], queryFn: () => api.hospital.billing.openStays(), refetchInterval: 60_000, enabled: !scancare && !urology });
  const { data: scansData } = useQuery({ queryKey: ["scancare-overview", "unbilled"], queryFn: () => api.hospital.radiology.scancareOverview(), refetchInterval: 60_000, enabled: scancare });
  const stayCount: number = (staysData?.stays ?? []).filter((s: any) => s.items > 0).length;
  const { data: monthlyData } = useMonthlyAccounts(!scancare && !urology);
  const monthlyCount: number = (monthlyData?.accounts ?? []).filter((a: any) => a.items > 0).length;
  const [waitingKind, setWaitingKind] = useState<"all" | "inpatient" | "outpatient">("all");
  const shows = (k: string) => waitingKind === "all" || waitingKind === k;
  // a monthly tab is not waiting for anything until the month ends, so it is not counted in red
  const awaiting = scancare ? (scansData?.unbilled ?? []).length : unbilled.length + stayCount;
  const isServiceOnly = (e: UnbilledEncounter) => ["lab", "scan", "investigation", "pharmacy", "immunisation"].includes(e.visit_purpose ?? "");
  const waitingTests = unbilled.filter((e) => isServiceOnly(e) && !e.unbilled_orders);
  const chooseTests = (e: UnbilledEncounter) =>
    setServiceWalkIn({ vaccine: e.visit_purpose === "immunisation", id: e.patient_id, patient_name: e.patient_name, patient_mrn: e.patient_mrn });
  const canSetPrices = useCanSetPrices();
  const missing = useMissingPrices(canSetPrices && !patientIdFilter);
  // Bill a visit's waiting orders with their prices and links (the same as the doctor's send-to-cashier).
  const billOrdersMut = useMutation({
    mutationFn: (encounterId: number) => api.hospital.billing.sendToCashier(encounterId),
    onSuccess: (r: any) => {
      const bills: any[] = r?.bills ?? [];
      toast({ title: bills.length ? `Billed: ${bills.map((b: any) => b?.bill_number).filter(Boolean).join(", ")}` : "Nothing left to bill",
        description: r?.unpriced?.length ? `No price on file for ${r.unpriced.join(", ")}: set it under Prices to set.` : undefined });
      void refetchUnbilled();
      void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
    },
    onError: (e: any) => toast({ title: "Could not bill the orders", description: e?.message, variant: "destructive" }),
  });

  // KPIs — sourced from /billing_hospital/stats, not client-side aggregation
  // over a possibly filter/tab-scoped worklist (the exact bug this replaces).
  const { data: statsData } = useQuery({
    queryKey: ["hospital-billing-stats", company],
    queryFn: () => api.hospital.billing.getStats(company && company !== "ALL" ? { entity: company } : undefined),
    refetchInterval: 60_000,
  });
  const stats = statsData ?? {};

  const careChoice = (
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
  );
  const companyChoice = !scancare && !urology && <select className="h-8 rounded-md border bg-background px-2 text-xs" value={company} onChange={(e) => setCompany(e.target.value)}>
                {allCos.map((c) => <option key={c.code} value={c.code}>{c.name} bills</option>)}<option value="ALL">All companies</option>
              </select>;

  const body = (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      {/* Safety net: anything that never reached the books, surfaced where the cashier works. */}
      <UnpostedBanner />
      {!scancare && !urology && !patientIdFilter && <SplitStays onFind={(q) => { setTyped(q); setTab("bills"); }} />}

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
          <BackButton fallback={scancare ? "/hospital/scancare-billing" : urology ? "/hospital/urology-billing" : "/hospital/billing"} className="h-7 text-xs text-muted-foreground hover:text-foreground">All Bills</BackButton>
        </div>
      )}

      {/* Header — hidden inside the Books shell, which supplies its own title bar */}
      {!inBooks && !embedded && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">
                {patientIdFilter ? "Patient Billing" : scancare ? brand("Scancare Billing & Cashier") : urology ? "Urology Billing & Cashier" : "Hospital Billing"}
              </h1>
              <ShowMeHow only={["edit-a-bill", "cashier-payment"]} />
            </div>
            <p className="text-sm text-muted-foreground">
              {patientIdFilter ? "Bills, payments and claims for this patient" : scancare ? brand("Scancare's own bills, payments and claims, apart from the hospital's")
                : urology ? "Urology's own bills (URB-), payments and claims, apart from the hospital's" : "Bills, payments, and HMO claims management"}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => { void refetchBills(); void refetchClaims(); void refetchHmo(); void refetchUnbilled(); }} disabled={billingFetching} className="gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", billingFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      )}

      {/* Discounts a cashier applied, waiting for finance / an admin (the workspace links here) */}
      {!patientIdFilter && <DiscountApprovalsCard />}

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "To collect from patients", value: naira(stats.total_outstanding), icon: <DollarSign className="h-4 w-4" />,   color: "text-red-400"    },
          { label: "Bills not paid",     value: stats.pending_count ?? 0,       icon: <ReceiptText className="h-4 w-4" />,  color: "text-yellow-400" },
          { label: "Part paid",     value: stats.partial_count ?? 0,       icon: <AlertCircle className="h-4 w-4" />,  color: "text-blue-400"   },
          { label: "Disputed",    value: stats.disputed_count ?? 0,      icon: <AlertTriangle className="h-4 w-4" />, color: "text-orange-400" },
          { label: "HMO forms to sign", value: stats.hmo_to_sign ?? 0, go: () => { setTab("claims"); setHmoView("hmo_to_sign"); },   icon: <Building className="h-4 w-4" />,     color: "text-purple-400" },
        ].map((k: any) => (
          <Card key={k.label} className={cn("shadow-sm", k.go && "cursor-pointer hover:border-primary/40")} onClick={k.go} title={k.go ? "Open the HMO bills the patient has not signed for" : undefined}>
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
      {scancare ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-teal-500/30 bg-teal-500/5 px-3 py-2.5">
          <span className="text-sm font-medium">A client at the desk?</span>
          <span className="text-xs text-muted-foreground">Choose the scans or lab tests, and the payment opens by itself.</span>
          <Button size="sm" variant="outline" className="ml-auto h-8 gap-1.5" onClick={() => setRegistering(true)}><UserPlus className="h-3.5 w-3.5" /> Register client</Button>
          <Button size="sm" className="h-8 gap-1.5 bg-teal-600 text-white hover:bg-teal-700" onClick={() => setScancareWalkIn(true)}><FilePlus2 className="h-3.5 w-3.5" /> New bill for a client</Button>
        </div>
      ) : urology ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-teal-500/30 bg-teal-500/5 px-3 py-2.5">
          <span className="text-sm font-medium">A patient at the desk?</span>
          <span className="text-xs text-muted-foreground">Register or arrive them on the urology dashboard. The urology consultation, procedures and items come here on urology's own bill.</span>
          <Button size="sm" className="ml-auto h-8 gap-1.5 bg-teal-600 text-white hover:bg-teal-700" onClick={() => navigate("/urology")}>Open the urology desk</Button>
        </div>
      ) : !patientIdFilter && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-teal-500/30 bg-teal-500/5 px-3 py-2.5">
          <FlaskConical className="h-4 w-4 text-teal-600" />
          <span className="text-sm font-medium">A patient to bill?</span>
          {waitingTests.length > 0 ? (
            <>
              <span className="text-xs text-muted-foreground">Waiting to have them chosen:</span>
              {waitingTests.slice(0, 6).map((e) => (
                <Button key={e.id} size="sm" variant="outline" className="h-7 gap-1 border-teal-500/50 px-2 text-xs" onClick={() => chooseTests(e)}>
                  {e.patient_name ?? "Patient"}{e.queue_number && <span className="font-mono text-muted-foreground">{e.queue_number}</span>}
                </Button>
              ))}
            </>
          ) : (
            <span className="text-xs text-muted-foreground">Any patient, and any test, medicine, vaccine or service. To change a bill already made, open it and press Edit bill.</span>
          )}
          <Button size="sm" className="ml-auto h-8 gap-1.5 bg-teal-600 text-white hover:bg-teal-700" onClick={() => setServiceWalkIn(true)}>
            <FilePlus2 className="h-3.5 w-3.5" /> Make a bill
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2" data-tour-id="billing-search">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-10 pl-9 pr-9" aria-label="Find a patient or a bill" placeholder="Find a patient: name, hospital number, card number, phone, ticket or bill number"
            value={typed} onChange={(e) => { setTyped(e.target.value); if (!["bills", "claims", "unbilled", "monthly"].includes(tab)) setTab("bills"); }} />
          {typed && <button type="button" aria-label="Clear the search" className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" onClick={() => setTyped("")}><X className="h-4 w-4" /></button>}
        </div>
        {!scancare && !urology && (
          <select aria-label="Clinic" className="h-10 rounded-md border bg-background px-3 text-sm" value={clinic} onChange={(e) => setClinic(e.target.value)}>
            {CLINICS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}
      </div>
      {term && tab === "bills" && (
        <p className="!mt-2 text-xs text-muted-foreground">{status ? `Only bills that are ${status.replace(/_/g, " ")}.` : "Every bill the patient pays, paid ones included."}
          {hmoBills.length > 0 && <> <button type="button" className="font-semibold text-primary underline" onClick={() => setTab("claims")}>
            {hmoBills.length} HMO bill{hmoBills.length === 1 ? "" : "s"} also found</button></>}
          {unbilled.length > 0 && <> <button type="button" className="font-semibold text-primary underline" onClick={() => setTab("unbilled")}>
            {unbilled.length} visit{unbilled.length === 1 ? "" : "s"} also waiting for a bill</button></>}</p>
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
            {awaiting > 0 && (
              <span className="rounded-full bg-red-500/20 text-red-700 dark:text-red-400 text-xs font-semibold px-1.5 py-0.5">{awaiting}</span>
            )}
          </TabsTrigger>
          {!scancare && !urology && !patientIdFilter && <TabsTrigger value="monthly" className="gap-1.5" data-tour-id="billing-monthly-tab">
            Monthly billing{monthlyCount > 0 && <span className="rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-xs font-semibold text-indigo-800 dark:text-indigo-300">{monthlyCount}</span>}
          </TabsTrigger>}
          {scancare && <TabsTrigger value="report" data-tour-id="scancare-report-tab">Daily sales report</TabsTrigger>}
          {!patientIdFilter && <TabsTrigger value="day" data-tour-id="billing-day-tab">End of day</TabsTrigger>}
          {!patientIdFilter && <TabsTrigger value="refunds" className="gap-1.5" data-tour-id="billing-refunds-tab">
            Refunds{refundCount > 0 && <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300">{refundCount}</span>}
          </TabsTrigger>}
          {!patientIdFilter && !scancare && !urology && <TabsTrigger value="hope-cards" data-tour-id="billing-hope-cards-tab">Old Hope cards</TabsTrigger>}
          {!patientIdFilter && canSetPrices && <TabsTrigger value="prices" className="gap-1.5">
            Prices to set{(missing.data?.count ?? 0) > 0 && <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300">{missing.data!.count}</span>}
          </TabsTrigger>}
        </TabsList>

        <TabsContent value="refunds">
          <RefundsPanel mode="cashier" onOpenBill={(id) => void api.hospital.billing.getBill(String(id)).then((d: any) => d?.bill && openBill(d.bill, false))} />
        </TabsContent>

        {/* Bills tab */}
        <TabsContent value="bills" className="space-y-4">
          {/* One toolbar: queue (inpatient / outpatient), status, payer and company, evenly spaced. */}
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2.5">
            {careChoice}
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
              {companyChoice}
            </div>
          </div>
          {!term && !patientIdFilter && status === "open" && (
            <p className="text-xs text-muted-foreground">
              Only bills with money to take from the patient. What the HMOs pay is under{" "}
              <button type="button" className="font-semibold text-primary underline" onClick={() => setTab("claims")}>HMO Claims</button>.
            </p>
          )}
          <Card>
            <CardContent className="p-0">
              {billsLoading ? (
                <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <BillsTable bills={bills} onOpen={openBill} onMonthly={scancare || patientIdFilter ? undefined : (id) => { setMonthlyPatient(id); setTyped(""); setTab("monthly"); }}
                  empty={term ? <>No bill found for “{term}”. Try fewer letters, the hospital number, the card number or the bill number.</> : "No bills found"} />
              )}
            </CardContent>
          </Card>
          {!patientIdFilter && (
            <DoneTodayCard title="Paid today" whatLabel="Bill" rows={paidToday}
              onOpen={(id) => { const b = (paidData?.bills ?? []).find((x: any) => x.id === id); if (b) { setPanelReceive(false); setPanelTab(undefined); setPanelBill(b); } }} />
          )}
        </TabsContent>

        {/* HMO Claims tab: the bills the HMOs pay, outpatient and inpatient (client, 18 Dec 2026) */}
        <TabsContent value="claims" className="space-y-4">
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2.5" data-tour-id="billing-claims-filters">
            {careChoice}
            <div className="h-6 w-px bg-border max-sm:hidden" />
            <div className="flex flex-wrap items-center gap-1.5">
              {([["hmo_to_sign", `Not signed yet${stats.hmo_to_sign ? ` (${stats.hmo_to_sign})` : ""}`], ["hmo_signed", "Signed"], ["hmo_all", "All"], ["sent", "Claims sent"]] as const).map(([v, l]) => (
                <button key={v} onClick={() => setHmoView(v)} aria-pressed={hmoView === v}
                  className={cn("h-7 rounded-full border px-3 text-xs transition-colors",
                    hmoView === v ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{l}</button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              {hmoView !== "sent" && <select aria-label="HMO" className="h-8 max-w-[14rem] rounded-md border bg-background px-2 text-xs" value={hmoName} onChange={(e) => setHmoName(e.target.value)}>
                <option value="">Every HMO</option>{hmoNames.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>}
              {companyChoice}
            </div>
          </div>
          {hmoView !== "sent" ? (
            <Card>
              <CardContent className="p-0">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
                  <p className="text-sm">{hmoView === "hmo_to_sign" ? "The patient still has to sign for these." : hmoView === "hmo_signed" ? "Signed by the patient: the HMO can be asked to pay." : "Every bill an HMO pays, or pays a part of."}</p>
                  <p className="text-sm">HMO owes on this list <span className="ml-1 text-base font-bold tabular-nums">{naira(hmoBills.reduce((n, b: any) => n + Number(b.hmo_covered ?? 0), 0))}</span></p>
                </div>
                {hmoLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                  : <BillsTable claims bills={hmoBills} onOpen={openBill}
                      empty={term ? <>No HMO bill found for “{term}”.</> : hmoView === "hmo_to_sign" ? "Nobody left to sign." : "No HMO bills here."} />}
              </CardContent>
            </Card>
          ) : <>
          <div className="flex flex-wrap items-center gap-1.5 px-1">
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
          </>}
        </TabsContent>

        {/* Awaiting Generation tab */}
        <TabsContent value="unbilled" className="space-y-4">
          {scancare ? (
            <div className="mt-4 space-y-2">
              <p className="text-xs text-muted-foreground">{brand("Scans with no Scancare bill yet. Press")} <b>Bill study</b>, then take the payment under Bills.</p>
              <ScancareToBill term={term} />
            </div>
          ) : <>
          <Segmented className="mt-4" label="Which bills" value={waitingKind} onChange={setWaitingKind} options={[
            { value: "all", label: "All" }, { value: "inpatient", label: "Inpatients", count: stayCount },
            { value: "outpatient", label: "Outpatients", count: unbilled.length }]} />
          {shows("inpatient") && !clinic && <OpenStays term={term} />}
          {shows("outpatient") && <>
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
                    <TableHead>Seen at</TableHead>
                    <TableHead>Not billed</TableHead>
                    <TableHead>Since</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {unbilled.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        <FilePlus2 className="mx-auto mb-2 h-6 w-6 opacity-30" />{term ? `Nobody called “${term}” is waiting for a bill` : "Nothing awaiting a bill"}
                      </TableCell>
                    </TableRow>
                  ) : unbilled.map(e => (
                    <TableRow key={e.id} className="cursor-pointer hover:bg-muted" onClick={() => setGenerateEncounter(e)}>
                      <TableCell className="font-mono text-xs text-primary font-semibold">{e.queue_number ?? String(e.id).slice(0, 6)}</TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">{e.patient_name ?? "Unknown"}</div>
                        {e.patient_mrn && <div className="text-xs font-mono text-muted-foreground"><Mrn v={e.patient_mrn} /></div>}
                        {e.pay_after_care && <PayAfterCareTag className="mt-0.5" />}
                        {e.pays_privately && <PaysPrivatelyTag hmo={e.hmo_on_file} className="mt-0.5" />}
                      </TableCell>
                      <TableCell className="text-xs">{e.seen_at ?? e.department ?? "—"}{e.chief_complaint && e.chief_complaint !== e.seen_at && <span className="block max-w-[180px] truncate text-muted-foreground">{e.chief_complaint}</span>}</TableCell>
                      <TableCell className="max-w-[280px] text-xs">{e.unbilled_orders ? <>{(e.waiting_for ?? []).slice(0, 3).map((w, i) => <span key={i} className="line-clamp-1">{w}</span>)}
                          {e.unbilled_orders > 3 && <span className="text-muted-foreground">and {e.unbilled_orders - 3} more</span>}</>
                        : isServiceOnly(e) ? <span className="text-teal-700 dark:text-teal-400">{e.visit_purpose === "immunisation" ? ((e as any).vaccines_due?.length ? `due: ${(e as any).vaccines_due.map((v: any) => v.name).join(", ")}` : "came for a vaccine: choose it") : "came for a test or medicines: choose them"}</span>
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
                            <FlaskConical className="h-3.5 w-3.5" /> {e.visit_purpose === "immunisation" ? ((e as any).vaccines_due?.length ? "Bill the vaccine" : "Choose the vaccine") : "Choose them"}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          </>}
          </>}
        </TabsContent>
        {!scancare && !urology && <TabsContent value="monthly"><MonthlyBilling term={term} openPatient={monthlyPatient} /></TabsContent>}
        {/* Search any patient and read their whole account, including bills
            from before go-live. The Bills worklist deliberately hides those. */}
        <TabsContent value="history" className="space-y-4">
          <PatientBillingHistory initialPatientId={patientIdFilter} />
        </TabsContent>

        {/* Cashier end of day: cash / POS / transfer taken, counted against the drawer (6.4) */}
        {scancare && <TabsContent value="report" className="space-y-4"><ScancareDayReport /></TabsContent>}
        <TabsContent value="day" className="space-y-4">
          <CashierDayPanel />
        </TabsContent>
        {canSetPrices && <TabsContent value="prices"><PricesToSet /></TabsContent>}
        {!scancare && !urology && <TabsContent value="hope-cards">{tab === "hope-cards" && <HopeCardsToCheck onOpenPatient={(mrn) => navigate(`/hospital/patients/${mrn}`)} />}</TabsContent>}
      </Tabs>

      {scancare && <WalkInBill open={!!scancareWalkIn} initialClient={scancareWalkIn === true ? null : scancareWalkIn}
        onClose={(b) => { setScancareWalkIn(false); if (b) openBill(b, true); }} />}
      {scancare && <ScancareRegisterDialog open={registering} onClose={(p) => { setRegistering(false); if (p) setScancareWalkIn(p); }} />}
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
      {!scancare && !urology && <div className="space-y-3 pt-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Rate configuration
        </p>
        <RoomRatesCard />
        <WardRatesCard />
      </div>}

    </motion.div>
  );
  // Inside Finance, render within the Roy Books shell so switching Control Tower ↔ Billing & Cashier stays in the
  // same frame (it used to jump out to a standalone page). Cashiers still open /hospital/billing on its own.
  if (urology && uroAccess.isSuccess && !uroAccess.data?.granted) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <Card><CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted"><Lock className="h-6 w-6 text-muted-foreground" /></div>
          <p className="text-lg font-semibold">The Urology department is not open to your account</p>
          <p className="text-sm text-muted-foreground">An admin gives it to each person on User Access.</p>
        </CardContent></Card>
      </div>
    );
  }
  return inBooks ? <BooksShell title="Billing & Cashier">{body}</BooksShell> : body;
}
