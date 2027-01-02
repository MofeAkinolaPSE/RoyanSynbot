import { CareSettingWarning } from "@/components/nursing/NotAdmitted";
import { PayAfterCareTag } from "@/components/billing/PayAfterCare";
import { PayerTag } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { useState, useEffect } from "react";
import { useFind } from "@/components/shared/FindBox";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Activity, Users, Clock, AlertTriangle, RefreshCw, Loader2,
  ClipboardCheck, CheckCircle2, Stethoscope, Plus, LayoutGrid, List,
  Syringe, PhoneCall, HeartPulse, BellRing, UserCog, FlaskConical, ScanLine, FileCheck2,
  ReceiptText, Pill, BedDouble
} from "lucide-react";
import { ResultsReturns } from "@/components/frontdesk/ResultsReturns";
import { vitalsParts, vitalsWhen, type Vitals } from "@/lib/vitals";
import { RegistrationFee } from "@/components/frontdesk/RegistrationFee";
import { PromptDoctorDialog } from "@/components/opd/PromptDoctorDialog";
import { PatientCprsPanel } from "@/components/PatientCprsPanel";
import { SendToClinicDialog } from "@/components/opd/SendToClinicDialog";
import { EarlierVisitDialog, type EarlierVisit } from "@/components/frontdesk/EarlierVisit";
import { ScannedNoteDialog } from "@/components/patient/ScannedNotes";
import { Share2, Upload } from "lucide-react";
import { NotesToFinish } from "@/components/soap/NotesToFinish";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { GenerateBillPanel } from "@/components/billing/GenerateBillPanel";
import { api } from "@/lib/api-client";
import { showVisitHold } from "@/lib/pay-first";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { bmiOf } from "@/lib/bmi";
import { AlertBanner } from "@/components/AlertBanner";
import { ENCOUNTER_STATUS_COLORS, encounterStatusLabel, seenTint } from "@/lib/encounter-status";
import { Segmented } from "@/components/shared/Segmented";
import { doneToday } from "@/components/shared/DoneTodayCard";
import { InpatientQueue } from "@/components/opd/InpatientQueue";
import { BedWorkspacePanel } from "@/components/wards/BedWorkspacePanel";
import { NoteEntryButtons } from "@/components/shared/NoteEntryButtons";
import { NursingWorkspacePanel } from "@/components/nursing/NursingWorkspacePanel";
import { DischargeSummaryEditor, summaryUnfinished } from "@/components/opd/DischargeSummaryEditor";
import { RemoveVisitButton } from "@/components/patient/RemoveFromRecord";
import { brand } from "@/lib/identity";

// ─── Types ────────────────────────────────────────────────────────────────────
const NO_VITALS = { bp_systolic: "", bp_diastolic: "", temperature: "", pulse: "", spo2: "", respiratory_rate: "", weight: "", height: "" };
const TAKEN_BY_KEY = "roy-vitals-taken-by";

interface Encounter {
  id: string;
  clinic_specialty?: string | null;   // item 3.4: the specialist clinic chosen at the desk
  visit_purpose?: string | null;      // items 2.2 / 2.3: what the patient came for
  visit_services?: number[] | null;   // the items picked at the desk (procedure visits)
  patient_id?: string | number;
  results_plan?: "waiting" | "returning" | null;   // waiting for a result: stays here, or comes back for it
  results_called_at?: string | null;               // the doctor has read it and called them in
  results_returned_at?: string | null;             // back on another day
  vitals_recheck?: { due: boolean; last?: Vitals | null } | null;   // open since an earlier day, or back for a result
  status: string;
  department?: string;
  encounter_type?: string;
  triage_level?: string;
  triage_priority?: string;
  patient_name?: string;
  mrn?: string;
  created_at?: string;
  triage_at?: string;
  consultation_at?: string;
  chief_complaint?: string;
  diagnosis?: string | null;
  queue_number?: string;
  consulting_room?: string;
  called_at?: string;
  nurse_done_at?: string;
  paused_at?: string;
  hmo_provider?: string;
  patient_type?: string;
  doctor_id?: string;
  consulting_doctor?: string;
  discharge_at?: string;
  /** What the patient still owes on this visit (bills less receipts; the HMO's share excluded). */
  amount_owed?: number;
  /** "hmo" when a live policy exists, else "private". Derived server-side. */
  payer_type?: "hmo" | "private" | "staff";
  monthly_billing?: boolean;
  /** Set when a private outpatient must pay at the cashier before the next service. */
  pay_first?: { owed: number; bills: string[] } | null;
  /** the cashier agreed this patient pays for everything after all the care is given */
  pay_after_care_at?: string | null;
  insurance?: { membership_id?: string; plan_name?: string; hmo_name?: string } | null;
  /** Hours for a newborn, days, then months, then years — see format_patient_age. */
  age_display?: string;
  gender?: string;
  assigned_nurse_id?: string;
  assigned_nurse_name?: string;
  lab_order_count?: number;
  lab_resulted_count?: number;
  radiology_order_count?: number;
  radiology_resulted_count?: number;
  prescription_count?: number;
  prescription_dispensed_count?: number;
  has_assessment_note?: boolean;
}

const STATUS_COLORS = ENCOUNTER_STATUS_COLORS;

const TRIAGE_COLORS: Record<string, string> = {
  immediate: "bg-red-500/20 text-red-700 dark:text-red-400 border-red-500/30",
  urgent:    "bg-orange-500/20 text-orange-700 dark:text-orange-400 border-orange-500/30",
  non_urgent:  "bg-green-500/20 text-green-700 dark:text-green-400 border-green-500/30",
};

// A lab / scan-only visit never waits for vitals or a doctor: its own words for where it is (11 Dec 2026)
const SERVICE_ONLY_LABELS: Record<string, string> = {
  patient_registered: "Tests at cashier", triaged: "Tests at cashier", nurse_assessment: "Tests at cashier", called: "Tests at cashier",
  consulting: "At the lab", lab_ordered: "At the lab", awaiting_results: "Results out", billing_pending: "Done: at the cashier",
  pharmacy_dispensing: "At the pharmacy",
};

/** Short words on the queue's pills; the line under the pill says the rest (client, 22 Dec 2026). */
const QUEUE_LABELS: Record<string, string> = { awaiting_results: "Results ready", billing_pending: "Pay & discharge" };

function StatusBadge({ status, purpose }: { status: string; purpose?: string | null }) {
  const serviceOnly = ["lab", "scan", "investigation", "pharmacy"].includes(purpose ?? "");
  const cls = STATUS_COLORS[status] ?? "bg-slate-500/20 text-slate-700 dark:text-slate-300 border-slate-500/30";
  return (
    <Badge variant="outline" className={cn("text-xs font-semibold whitespace-nowrap", cls)} title={encounterStatusLabel(status)}>
      {(serviceOnly && SERVICE_ONLY_LABELS[status]) || QUEUE_LABELS[status] || encounterStatusLabel(status)}
    </Badge>
  );
}

function waitMins(ts?: string): string {
  if (!ts) return "—";
  const mins = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/** When they came in, as the clock says it; the day too when it was not today. */
function cameIn(ts?: string): string {
  if (!ts) return "";
  const d = new Date(ts);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

// ─── Component ────────────────────────────────────────────────────────────────
// ─── Kanban column config ─────────────────────────────────────────────────────
const KANBAN_COLUMNS = [
  { key: "vitals", label: "Waiting for vitals", color: "border-amber-500/30 bg-amber-500/5", headerColor: "text-amber-800 dark:text-amber-400",
    statuses: ["patient_registered", "triaged"] },
  { key: "ready", label: "Ready for doctor", color: "border-sky-500/30 bg-sky-500/5", headerColor: "text-sky-800 dark:text-sky-400",
    statuses: ["nurse_assessment", "called"] },
  { key: "doctor", label: "With doctor", color: "border-blue-500/30 bg-blue-500/5", headerColor: "text-blue-800 dark:text-blue-400",
    statuses: ["consulting"] },
  { key: "results", label: "Results", color: "border-teal-500/30 bg-teal-500/5", headerColor: "text-teal-800 dark:text-teal-300",
    statuses: ["lab_ordered", "awaiting_results"] },
  { key: "done", label: "Pharmacy and cashier", color: "border-green-500/30 bg-green-500/5", headerColor: "text-green-800 dark:text-green-400",
    statuses: ["pharmacy_dispensing", "billing_pending"] },
] as const;

// Named "Consulting Room N" rather than "Room N" — asked for directly, and it
// removes a real ambiguity: ward rooms carry the same numbers (Room101, Room103)
// and appear in the same system.
const ROOMS = ["Consulting Room 1", "Consulting Room 2", "Consulting Room 3", "Consulting Room 4", "Consulting Room 5"];

/**
 * "Waiting" spans two statuses, so it cannot be expressed as a single backend
 * status filter. It is kept here rather than inlined because the same pair
 * defines the dashboards' "Patients Waiting" figure (see
 * hospital_ops.get_patient_flow_kpis) — if the two ever disagree, a tile links
 * to a list that contradicts it.
 */
export const WAITING_FILTER = "waiting";
// "Waiting" = before the doctor: the same four stages every dashboard counts as waiting (services/hospital_ops.py
// WAITING_STATUSES), so a tile saying "2 waiting" opens a list of exactly those 2 (walkthrough, 10 Dec 2026).
export const WAITING_STATUSES = ["patient_registered", "triaged", "nurse_assessment", "called"];
// After the doctor: at the lab, Scancare, pharmacy or cashier, or results back
export const SERVICE_STATUSES = ["awaiting_results", "pharmacy_dispensing", "billing_pending"];

export default function ClinicalQueue() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [viewMode, setViewMode] = useState<"table" | "board">("table");
  // Seeded from ?status= so a dashboard tile can deep-link into the exact slice
  // of the queue it was counting.
  //
  // MUST be declared before any useState whose lazy initialiser reads it.
  // useState runs that initialiser immediately, so a reference from above this
  // line throws "Cannot access 'searchParams' before initialization" and blanks
  // the whole page. tsc does not catch it: the read sits inside an arrow
  // function, so it cannot prove when the closure runs.
  const [searchParams, setSearchParams] = useSearchParams();

  // OPD (people waiting to be seen) vs IPD (people in a bed). Two genuinely
  // different worklists that staff alternate between, so a switch rather than
  // two pages -- the patient identity, the panel and the muscle memory are the
  // same either way.
  const queueKind: "opd" | "ipd" = searchParams.get("kind") === "ipd" ? "ipd" : "opd";   // the address says it, so a link works from here too
  const setQueueKind = (kind: "opd" | "ipd") => {
    const next = new URLSearchParams(searchParams);
    if (kind === "opd") next.delete("kind"); else next.set("kind", kind);
    setSearchParams(next, { replace: true });
  };
  const [ipdBed, setIpdBed] = useState<any | null>(null);
  const [filter, setFilter] = useState<string>(() => searchParams.get("status") ?? "all");
  // Item 3.4: one specialist clinic's queue (?clinic=Cardiology), opened from the Specialist Clinics page.
  const clinic = searchParams.get("clinic") || undefined;
  // Visits left open from earlier days are not on today's queue; this shows them so they can be finished or closed.
  const [earlier, setEarlier] = useState(searchParams.get("earlier") === "1");
  const clearClinic = () => { const next = new URLSearchParams(searchParams); next.delete("clinic"); setSearchParams(next, { replace: true }); };

  // Keep the URL in step, so the filtered view is shareable and survives reload.
  useEffect(() => {
    const current = searchParams.get("status") ?? "all";
    if (current === filter) return;
    const next = new URLSearchParams(searchParams);
    if (filter === "all") next.delete("status");
    else next.set("status", filter);
    setSearchParams(next, { replace: true });
  }, [filter, searchParams, setSearchParams]);

  const [triageOpen, setTriageOpen] = useState(false);
  const [consultOpen, setConsultOpen] = useState(false);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [openEncOpen, setOpenEncOpen] = useState(false);
  const [activeEnc, setActiveEnc] = useState<Encounter | null>(null);
  const [cprsMrn, setCprsMrn] = useState<string | null>(null);
  const [sendEnc, setSendEnc] = useState<Encounter | null>(null);       // to another clinic, same visit
  const [sheetEnc, setSheetEnc] = useState<Encounter | null>(null);     // the doctor wrote on paper
  const [opdPanelEnc, setOpdPanelEnc] = useState<Encounter | null>(null);
  const [opdPanelInitialTab, setOpdPanelInitialTab] = useState<string | undefined>(undefined);
  // The nursing record is a different panel from the doctor's, not a tab on it.
  const [nursePanelEnc, setNursePanelEnc] = useState<any | null>(null);
  const [promptEnc, setPromptEnc] = useState<Encounter | null>(null);   // item 4.2: prompt the doctor
  const [callRoomEnc, setCallRoomEnc] = useState<Encounter | null>(null);
  const [billEnc, setBillEnc] = useState<Encounter | null>(null);
  const [selectedRoom, setSelectedRoom] = useState("Consulting Room 1");
  const [consultForm, setConsultForm] = useState({ doctor_id: "", diagnosis_notes: "", icd10_search: "" });
  const [icd10Search, setIcd10Search] = useState("");

  const [triageForm, setTriageForm] = useState({ triage_level: "non_urgent", chief_complaint: "" });
  const [dischargeForm, setDischargeForm] = useState({ discharge_summary: "", disposition: "home" });
  const [openEncForm, setOpenEncForm] = useState({
    patient_id: "", encounter_type: "outpatient", department: "OPD",
  });
  const [vitalsOpen, setVitalsOpen] = useState(false);
  const [vitalsEnc, setVitalsEnc] = useState<Encounter | null>(null);
  const [vitalsForm, setVitalsForm] = useState({
    bp_systolic: "", bp_diastolic: "", temperature: "", pulse: "",
    spo2: "", respiratory_rate: "", weight: "", height: "",
  });
  // who is taking vitals in the vitals room: the nurse signed in, or the one chosen here, kept for this sign-in
  const [takenBy, setTakenBy] = useState<string>(() => { try { return sessionStorage.getItem(TAKEN_BY_KEY) ?? ""; } catch { return ""; } });
  const chooseTakenBy = (id: string) => { setTakenBy(id); try { sessionStorage.setItem(TAKEN_BY_KEY, id); } catch { /* private window */ } };

  // Queue data.
  //
  // "waiting" is a client-side pseudo-status covering the two statuses that
  // together mean "not yet seen". It exists so the dashboards' "Patients
  // Waiting" tile can link somewhere that shows exactly the patients it
  // counted — linking to a single status would land the reader on a list
  // shorter than the number they clicked.
  // Names of what a procedure visit came for (circumcision, wound dressing), from the visit types the desk offers.
  const { data: purposesData } = useQuery({ queryKey: ["visit-purposes"], queryFn: () => api.hospital.billing.visitPurposes(), staleTime: 600_000 });
  const serviceName: Record<number, string> = {};
  for (const p of purposesData?.purposes ?? []) for (const s of p.services ?? []) serviceName[Number(s.id)] = s.name;
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["clinical-queue", clinic ?? "", queueKind, earlier],
    // Always the whole live queue; the status chips filter it here, so every chip and card counts from the same list.
    // The OPD queue starts fresh at midnight, numbers too (client, 18 Dec 2026); within_hours 24 means "today" to the server. "earlier" shows the rest.
    queryFn: () =>
      api.hospital.queue.list({ active_only: true, exclude_inpatients: true, clinic, limit: 200,
        ...(queueKind === "ipd" ? {} : earlier ? { older_than_hours: 24 } : { within_hours: 24 }) }),
    refetchInterval: 30_000,
  });
  const { data: dischargedData } = useQuery({
    queryKey: ["clinical-queue", "discharged", clinic ?? ""],
    queryFn: () => api.hospital.queue.list({ status: "discharged", clinic }),
    refetchInterval: 60_000,
  });
  const todayIso = new Date().toISOString().slice(0, 10);
  const recentlyDischarged: Encounter[] = (dischargedData?.encounters ?? [])
    .filter((e: Encounter) => doneToday(e.discharge_at))   // discharged today; tomorrow the list starts clean
    .slice(0, 30);

  // Doctors for the Start Consultation assignment picker — sourced from
  // royan_staff (not free text) so the value written to doctor_id actually
  // matches what the Doctor Dashboard filters by.
  const { data: staffData } = useQuery({
    queryKey: ["staff-directory"],
    queryFn: () => api.staff.list(),
    staleTime: 5 * 60_000,
  });
  const doctorOptions: any[] = (Array.isArray(staffData) ? staffData : []).filter(
    (s: any) => s.role === "doctor",
  );
  // Only nurses on duty right now (signed in to Roy recently, or on the work clock) can be given a patient.
  const { data: nursesOnlineData } = useQuery({
    queryKey: ["nurses-online"],
    queryFn: () => api.hospital.queue.nursesOnline(),
    refetchInterval: 60_000,
  });
  const nurseOptions: any[] = nursesOnlineData?.nurses ?? [];
  const meNurse: { id: string; full_name: string } | null = nursesOnlineData?.me ?? null;
  const everyNurse: any[] = nursesOnlineData?.all ?? nurseOptions;
  const takerId = takenBy || meNurse?.id || "";

  // Real-time: invalidate queue instantly on any encounter event
  useRealtimeChannel("encounter_updates", () => {
    void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
  });

  const allEncounters: Encounter[] = Array.isArray(data?.encounters)
    ? data.encounters
    : Array.isArray(data)
    ? data
    : [];

  // a search looks through every stage, whichever one is chosen
  const find = useFind("Find a patient: name, MRN, card or queue number");
  const encounters: Encounter[] = find.term ? find.only(allEncounters)
    : filter === WAITING_FILTER ? allEncounters.filter((e) => WAITING_STATUSES.includes(e.status))
      // waiting for a result, a patient is not on the queue: they come back to it by themselves when it is out (client, 21 Dec 2026)
      : filter === "all" ? allEncounters.filter((e) => earlier || e.status !== "lab_ordered")
      : allEncounters.filter((e) => e.status === filter);
  // the hospital-wide counts (the same numbers the Workstation and the register show): how many were left open earlier
  const { data: pulse } = useQuery({ queryKey: ["dashboard-hospital"], queryFn: api.dashboard.hospitalStatus, refetchInterval: 30_000 });
  const leftOpen: number = Number((pulse as any)?.carried_over ?? 0);

  // Count by status off the UNFILTERED set — otherwise selecting "waiting"
  // would zero out every other chip, since those rows are filtered out of
  // `encounters`.
  const counts = allEncounters.reduce<Record<string, number>>((acc, e) => {
    acc[e.status] = (acc[e.status] ?? 0) + 1;
    return acc;
  }, {});

  const triageMut = useMutation({
    mutationFn: () => activeEnc ? api.hospital.queue.triage(activeEnc.id, triageForm) : Promise.reject(),
    onSuccess: () => { toast({ title: "Patient triaged" }); setTriageOpen(false); void qc.invalidateQueries({ queryKey: ["clinical-queue"] }); },
    onError: (e: any) => toast({ title: "Triage failed", description: e.message, variant: "destructive" }),
  });

  const consultMut = useMutation({
    mutationFn: () => activeEnc ? api.hospital.queue.consult(activeEnc.id, {
      doctor_id: consultForm.doctor_id || undefined,
      diagnosis_notes: consultForm.diagnosis_notes || undefined,
    }) : Promise.reject(),
    onSuccess: () => {
      toast({ title: "Moved to consulting" });
      setConsultOpen(false);
      const startedEnc = activeEnc;
      setConsultForm({ doctor_id: "", diagnosis_notes: "", icd10_search: "" });
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
      // "Start Consultation" opens the workspace panel inline — no navigation away.
      if (startedEnc) setOpdPanelEnc(startedEnc);
    },
    onError: async (e: any) => {
      if (await showVisitHold(e)) return;
      toast({ title: "Error", description: e.message, variant: "destructive" });
    },
  });

  // ICD-10 live search
  const { data: icd10Data } = useQuery({
    queryKey: ["icd10-queue", icd10Search],
    queryFn: () => api.hospital.clinical.searchIcd10(icd10Search),
    enabled: icd10Search.length >= 2,
    staleTime: 300_000,
  });
  const icd10Results: any[] = Array.isArray(icd10Data?.codes) ? icd10Data.codes : [];

  // Non-blocking heads-up in the discharge dialog — the discharge action
  // itself never checks billing status, this is purely informational.
  const { data: dischargeBillCheck } = useQuery({
    queryKey: ["discharge-bill-check", activeEnc?.id],
    queryFn: () => api.hospital.billing.listBills({ encounter_id: Number(activeEnc!.id) }),
    enabled: dischargeOpen && !!activeEnc,
  });
  const dischargeHasBill = (dischargeBillCheck?.bills?.length ?? 0) > 0;

  // The backend hard-blocks discharge without at least one clinical note
  // (compliance requirement) — surface that proactively instead of letting
  // staff fill out the whole dialog and hit a 422 with no idea why.
  const { data: dischargeNotesCheck } = useQuery({
    queryKey: ["discharge-notes-check", activeEnc?.id],
    queryFn: () => api.hospital.queue.listNotes(String(activeEnc!.id)),
    enabled: dischargeOpen && !!activeEnc,
  });
  const dischargeHasNote = (dischargeNotesCheck?.count ?? 0) > 0;

  const dischargeMut = useMutation({
    mutationFn: () => activeEnc ? api.hospital.queue.discharge(activeEnc.id, dischargeForm) : Promise.reject(),
    onSuccess: () => { toast({ title: "Patient discharged" }); setDischargeOpen(false); void qc.invalidateQueries({ queryKey: ["clinical-queue"] }); },
    onError: (e: any) => toast({ title: "Discharge failed", description: e.message, variant: "destructive" }),
  });

  // Debounced proactive check — locks the form when the typed patient already
  // has an active encounter, instead of only discovering that after submit.
  const [debouncedOpenEncPatientId, setDebouncedOpenEncPatientId] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedOpenEncPatientId(openEncForm.patient_id.trim()), 400);
    return () => clearTimeout(t);
  }, [openEncForm.patient_id]);
  const { data: openEncActiveCheck } = useQuery({
    queryKey: ["open-enc-active-check", debouncedOpenEncPatientId],
    queryFn: () => api.hospital.queue.getActiveEncounter(debouncedOpenEncPatientId),
    enabled: openEncOpen && debouncedOpenEncPatientId.length > 0,
  });
  const openEncActiveEncounter = openEncActiveCheck?.active_encounter;

  // Find the patient by name (or MRN/phone) rather than making staff know the
  // MRN by heart — the same search the rest of the hospital uses. Selecting a
  // result fills patient_id (the MRN the backend expects) behind the scenes.
  const [openEncQuery, setOpenEncQuery] = useState("");
  const [openEncPatient, setOpenEncPatient] = useState<any | null>(null);
  const [noReg, setNoReg] = useState(false);      // the registration fee left off
  const [debouncedOpenEncQuery, setDebouncedOpenEncQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedOpenEncQuery(openEncQuery.trim()), 350);
    return () => clearTimeout(t);
  }, [openEncQuery]);
  const { data: openEncSearch, isFetching: openEncSearching } = useQuery({
    queryKey: ["open-enc-search", debouncedOpenEncQuery],
    queryFn: () => api.hospital.patients.search(debouncedOpenEncQuery),
    enabled: openEncOpen && !openEncPatient && debouncedOpenEncQuery.length >= 2,
  });
  const openEncResults: any[] = Array.isArray(openEncSearch) ? openEncSearch : (openEncSearch?.patients ?? []);
  const selectOpenEncPatient = (p: any) => {
    setNoReg(false);
    setOpenEncPatient(p);
    setOpenEncForm(f => ({ ...f, patient_id: p.mrn }));
    setOpenEncQuery("");
  };

  const [earlierVisit, setEarlierVisit] = useState<EarlierVisit | null>(null);
  const openEncMut = useMutation({
    mutationFn: (earlier: "close" | void) => api.hospital.queue.open({ ...openEncForm, no_registration: noReg || undefined, ask_earlier: true, earlier_visit: earlier || undefined }),
    onSuccess: (res: any) => {
      if (res?.earlier_visit) { setOpenEncOpen(false); setEarlierVisit(res.earlier_visit); return; }
      setEarlierVisit(null);
      if (res?.already_active) {
        toast({
          title: "Patient already on the queue",
          description: `${res.encounter?.queue_number ?? "Their encounter"} is still active (${res.encounter?.status?.replace(/_/g, " ") ?? "in progress"}). To see another doctor, press Send to clinic on their row.`,
          variant: "destructive",
        });
      } else {
        toast({ title: "Encounter opened" });
      }
      setOpenEncOpen(false);
      setOpenEncForm({ patient_id: "", encounter_type: "outpatient", department: "OPD" });
      setOpenEncPatient(null);
      setOpenEncQuery("");
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const openVitals = (enc: Encounter) => {
    setVitalsForm(NO_VITALS); setVitalsEnc(enc); setVitalsOpen(true);      // never the last patient's figures
    // the nurse taking vitals is named as the patient's nurse by herself, when nobody is (client, 22 Dec 2026)
    if (!enc.assigned_nurse_id) {
      // another nurse chosen in the vitals room: she is named, not the one signed in (nurses, 23 Dec 2026)
      const named = takenBy && meNurse && takenBy !== meNurse.id
        ? api.hospital.queue.assignNurse(enc.id, takenBy).then(() => ({ assigned: true }))
        : api.hospital.queue.takePatient(enc.id);
      void named.then((r: any) => { if (r?.assigned) void qc.invalidateQueries({ queryKey: ["clinical-queue"] }); }).catch(() => undefined);
    }
  };
  const vitalsMut = useMutation({
    mutationFn: async () => {
      if (!vitalsEnc) throw new Error("No encounter selected");
      await api.hospital.nursing.recordVitals({
        patient_id: Number(vitalsEnc.patient_id),
        encounter_id: Number(vitalsEnc.id),
        bp_systolic:      vitalsForm.bp_systolic      ? Number(vitalsForm.bp_systolic)      : undefined,
        bp_diastolic:     vitalsForm.bp_diastolic     ? Number(vitalsForm.bp_diastolic)     : undefined,
        temperature:      vitalsForm.temperature      ? Number(vitalsForm.temperature)      : undefined,
        pulse:            vitalsForm.pulse            ? Number(vitalsForm.pulse)            : undefined,
        spo2:             vitalsForm.spo2             ? Number(vitalsForm.spo2)             : undefined,
        respiratory_rate: vitalsForm.respiratory_rate ? Number(vitalsForm.respiratory_rate) : undefined,
        weight:           vitalsForm.weight           ? Number(vitalsForm.weight)           : undefined,
        height:           vitalsForm.height           ? Number(vitalsForm.height)           : undefined,
        bmi:              bmiOf(vitalsForm.weight, vitalsForm.height) ? Number(bmiOf(vitalsForm.weight, vitalsForm.height)) : undefined,
        taken_by:         takerId && takerId !== meNurse?.id ? takerId : undefined,
      });
      // taken again: the visit stays at the step it is on (nurses, 21 Dec 2026)
      return vitalsEnc.vitals_recheck ? null : api.hospital.queue.nursingDone(vitalsEnc.id);
    },
    onSuccess: () => {
      toast(vitalsEnc?.vitals_recheck ? { title: "Vitals rechecked", description: "The doctor sees them now. The patient keeps their place." } : { title: "Vitals confirmed — patient ready for doctor" });
      setVitalsOpen(false);
      setVitalsEnc(null);
      setVitalsForm(NO_VITALS);
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
    },
    onError: (e: any) => toast({ title: "Error recording vitals", description: e.message, variant: "destructive" }),
  });

  const callPatientMut = useMutation({
    mutationFn: ({ enc, room }: { enc: Encounter; room: string }) =>
      api.hospital.queue.callPatient(enc.id, room),
    onSuccess: () => {
      toast({ title: `Patient called into ${selectedRoom}` });
      setCallRoomEnc(null);
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
    },
    onError: async (e: any) => {
      if (await showVisitHold(e)) return;
      toast({ title: "Error", description: e.message, variant: "destructive" });
    },
  });

  const assignNurseMut = useMutation({
    mutationFn: ({ encId, nurseId }: { encId: string; nurseId: string | null }) =>
      api.hospital.queue.assignNurse(encId, nurseId),
    onSuccess: () => {
      toast({ title: "Nurse assigned" });
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const statuses = ["all", "triaged", "nurse_assessment", "consulting", "lab_ordered", "awaiting_results", "pharmacy_dispensing", "billing_pending"];

  // ── One clear next step per patient (finance-meeting workflow) ──────────────────────────────────────────────
  // Before vitals: Vitals. After vitals: Doctor (the doctor and room the front desk chose; opens the doctor's notes).
  // Results back for review: Review. Consultation over: Discharge once every bill is paid (otherwise what is owed).
  // The Nurse note button is there throughout; the old Triage / Call / Consult / Workspace / Generate Bill buttons
  // are gone - the front desk already triaged, the doctor is known, and bills are raised automatically.
  const startDoctor = async (enc: Encounter, tab = "notes") => {
    const needsStart = ["patient_registered", "triaged", "nurse_assessment", "called", "awaiting_results"].includes(enc.status);      // an ended visit opens as it is
    if (needsStart) {
      try {
        await api.hospital.queue.consult(enc.id, { doctor_id: enc.doctor_id || undefined });
        void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
      } catch (e: any) {
        if (await showVisitHold(e)) return;
        toast({ title: "Could not start the consultation", description: e.message, variant: "destructive" });
        return;
      }
    }
    setOpdPanelInitialTab(tab);
    setOpdPanelEnc(enc);
  };
  const owed = (enc: Encounter) => Number(enc.amount_owed ?? 0);
  // Services still to be collected on this visit — Discharge waits for these, not just for payment.
  const pendingServices = (enc: Encounter) =>
    Math.max(0, (enc.lab_order_count ?? 0) - (enc.lab_resulted_count ?? 0)) +
    Math.max(0, (enc.radiology_order_count ?? 0) - (enc.radiology_resulted_count ?? 0)) +
    Math.max(0, (enc.prescription_count ?? 0) - (enc.prescription_dispensed_count ?? 0));
  const isServiceOnly = (enc: Encounter) => ["lab", "scan", "investigation", "pharmacy"].includes(enc.visit_purpose ?? "");
  const renderActions = (enc: Encounter, compact = false) => {
    const h = compact ? "h-6" : "h-8";
    const btn = cn(compact ? h : "h-7", "gap-1 px-2 text-xs font-semibold", !compact && "w-full justify-start");
    // two side by side; one under another when the queue has to wrap (global.css .queue-actions, 22 Dec 2026)
    const rowOf = compact ? "flex flex-wrap items-center gap-1" : "queue-actions grid w-max max-w-full grid-cols-2 items-center gap-1";
    // Nothing left to do or to pay: the visit closes by itself within a minute or two; nobody has to press (client, 19 Dec 2026)
    const Leaving = ({ enc }: { enc: Encounter }) => (
      <Button size="sm" variant="ghost" className={cn(btn, "text-green-800 dark:text-green-300")} title="Everything is done and paid. The visit leaves the queue by itself. Press only to close it now"
        onClick={() => { setActiveEnc(enc); setDischargeForm({ discharge_summary: "", disposition: "home" }); setDischargeOpen(true); }}>
        <CheckCircle2 className="h-3.5 w-3.5" /> Finished, leaving the queue
      </Button>
    );
    // vitals -> doctor -> cashier -> services: the server no longer holds vitals or the doctor for payment (14 Oct 2026); kept for a visit it flags
    const held = !!enc.pay_first && ["patient_registered", "triaged", "nurse_assessment", "called", "awaiting_results"].includes(enc.status);
    // Client walkthrough (8 Dec 2026): a new patient shows only Vitals; once vitals are saved the patient pays at the
    // cashier; after payment the Nurse and Doctor buttons appear. Vitals are taken once.
    // Lab / scan only (11 Dec 2026): no vitals, no doctor. The tests are picked and paid at the cashier, the patient
    // waits on the lab / scan queue, and once the results are out the visit is done (pay / discharge).
    if (isServiceOnly(enc)) {
      const scanOnly = enc.visit_purpose === "scan";
      const tests = (enc.lab_order_count ?? 0) + (enc.radiology_order_count ?? 0) + (enc.prescription_count ?? 0);
      // still at the lab / scan first; the pharmacy once only medicines are left
      const labLeft = Math.max(0, (enc.lab_order_count ?? 0) - (enc.lab_resulted_count ?? 0))
        + Math.max(0, (enc.radiology_order_count ?? 0) - (enc.radiology_resulted_count ?? 0));
      const where = labLeft > 0 ? (scanOnly ? { to: "/hospital/radiology", label: brand("At Scancare") } : { to: "/hospital/lab", label: "At the lab" })
                                : { to: "/hospital/pharmacy", label: "At the pharmacy" };
      return (
        <div className={rowOf} onClick={(e) => e.stopPropagation()}>
          {tests === 0 && !["billing_pending", "discharged"].includes(enc.status) ? (
            <Button size="sm" variant="outline" className={cn(btn, "border-amber-500/60 text-amber-800 dark:text-amber-300")}
                    onClick={() => navigate(`/hospital/billing`)} title="The cashier picks the tests / medicines and takes the payment">
              <ReceiptText className="h-3.5 w-3.5" /> Tests at cashier
            </Button>
          ) : pendingServices(enc) > 0 ? (
            <Button size="sm" className={cn(btn, "bg-indigo-600 text-white hover:bg-indigo-700")}
                    onClick={() => navigate(where.to)} title="Waiting on the lab / pharmacy queue">
              <FlaskConical className="h-3.5 w-3.5" /> {where.label}
            </Button>
          ) : owed(enc) > 0.009 ? (
            <Button size="sm" variant="outline" className={cn(btn, "border-amber-500/60 text-amber-800 dark:text-amber-300")}
                    onClick={() => navigate(`/hospital/billing?patient_id=${enc.patient_id}`)} title="Still to pay at the cashier">
              <ReceiptText className="h-3.5 w-3.5" /> At cashier
            </Button>
          ) : (
            <Leaving enc={enc} />
          )}
          <RemoveVisitButton encounterId={enc.id} label={`${enc.patient_name} · ${enc.queue_number ?? enc.id}`} compact />
        </div>
      );
    }
    const needsVitals = ["patient_registered", "triaged"].includes(enc.status);
    const showCare = !needsVitals && !held;
    return (
      <div className={rowOf} onClick={(e) => e.stopPropagation()}>
        {held && !needsVitals && (
          <Button size="sm" variant="outline" className={cn(btn, "border-amber-500/60 text-amber-800 dark:text-amber-300")}
                  onClick={() => navigate(`/hospital/billing?patient_id=${enc.patient_id}`)} title={`Pay first at the cashier: ${enc.pay_first!.bills.join(", ")}`}>
            <ReceiptText className="h-3.5 w-3.5" /> Pay first at cashier
          </Button>
        )}
        {needsVitals && (
          <Button size="sm" className={cn(btn, "bg-teal-600 text-white hover:bg-teal-700")} data-tour-id="queue-vitals" onClick={() => openVitals(enc)}>
            <Syringe className="h-3.5 w-3.5" /> Vitals
          </Button>
        )}
        {enc.vitals_recheck && !needsVitals && (
          <Button size="sm" variant={enc.vitals_recheck.due ? "default" : "outline"} className={cn(btn, enc.vitals_recheck.due && "bg-teal-600 text-white hover:bg-teal-700")}
                  data-tour-id="queue-recheck-vitals" onClick={() => openVitals(enc)}
                  title={enc.vitals_recheck.due ? "Not taken since the patient came back. The visit stays where it is" : `Taken ${vitalsWhen(enc.vitals_recheck.last)}. Press to take them again`}>
            <Syringe className="h-3.5 w-3.5" /> Recheck vitals
          </Button>
        )}
        {(["consulting", "lab_ordered"].includes(enc.status) || (!held && ["nurse_assessment", "called"].includes(enc.status))) && (
          <Button size="sm" className={cn(btn, "bg-blue-600 text-white hover:bg-blue-700")} onClick={() => void startDoctor(enc)}>
            <Stethoscope className="h-3.5 w-3.5" /> Doctor
          </Button>
        )}
        {!held && enc.status === "awaiting_results" && (
          <Button size="sm" className={cn(btn, "bg-teal-700 text-white hover:bg-teal-800")} onClick={() => { setOpdPanelInitialTab("results"); setOpdPanelEnc(enc); }}
                  title="Read the results, then call the patient in from the same panel. The patient keeps their place until then.">
            <FlaskConical className="h-3.5 w-3.5" /> Review results
          </Button>
        )}
        {enc.status === "billing_pending" && (owed(enc) > 0.009 ? (
          <Button size="sm" variant="outline" className={cn(btn, "border-amber-500/60 text-amber-800 dark:text-amber-300")}
                  onClick={() => navigate(`/hospital/billing?patient_id=${enc.patient_id}`)} title="The patient pays at the cashier before discharge (the amount is shown on the cashier's page)">
            <ReceiptText className="h-3.5 w-3.5" /> At cashier
          </Button>
        ) : pendingServices(enc) > 0 ? (
          // Paid, but results / medication are still being collected — keep the clinical actions; Discharge
          // only appears once every service is done (the smart queue updates the status as results come in).
          <Button size="sm" className={cn(btn, "bg-blue-600 text-white hover:bg-blue-700")} onClick={() => void startDoctor(enc)}
                  title="Paid — still collecting results / medication. Discharge becomes available once all services are done.">
            <Stethoscope className="h-3.5 w-3.5" /> Doctor
          </Button>
        ) : (
          <Leaving enc={enc} />
        ))}
        {enc.status === "pharmacy_dispensing" && (
          <Button size="sm" variant="outline" className={cn(btn, "border-green-600/50 text-green-800 dark:text-green-300")} onClick={() => void startDoctor(enc)}
                  title="The consultation is ended. The visit closes by itself once the drugs are given and paid. Press to read or add to the notes">
            <CheckCircle2 className="h-3.5 w-3.5" /> Doctor done
          </Button>
        )}
        {/* every patient on the queue, before vitals and while waiting to pay too: OPD nurses write their notes here
            (client, 29 Dec 2026: it showed only after vitals, so nurses said OPD had no nurses' notes) */}
        {enc.status !== "discharged" && (
          <Button size="sm" variant="outline" className={cn(btn, "border-rose-500/40 text-rose-700 hover:bg-rose-500/10 dark:text-rose-400")}
                  data-tour-id="queue-nurse-note" title="Write or read the nurses' notes for this visit"
                  onClick={() => setNursePanelEnc({ ...enc, patient_mrn: enc.mrn })}>
            <HeartPulse className="h-3.5 w-3.5" /> Nurse's note
          </Button>
        )}
        {showCare && (
          <>
            <Button size="sm" variant="outline" className={cn(btn, "border-amber-500/50 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400")}
                    title="Prompt the doctor: patient waiting, urgent result, needs attention" data-tour-id="queue-prompt" onClick={() => setPromptEnc(enc)}>
              <BellRing className="h-3.5 w-3.5" /> Prompt
            </Button>
          </>
        )}
        {enc.status !== "discharged" && (
          <Button size="sm" variant="outline" className={btn} data-tour-id="queue-send-clinic" title="Refer to another clinic today: same visit, same number" onClick={() => setSendEnc(enc)}>
            <Share2 className="h-3.5 w-3.5" /> Send to clinic
          </Button>
        )}
        {enc.status !== "discharged" && (
          <Button size="sm" variant="outline" className={btn} title="Upload what the doctor wrote on paper, from this computer, to this visit" onClick={() => setSheetEnc(enc)}>
            <Upload className="h-3.5 w-3.5" /> Upload note
          </Button>
        )}
        <RemoveVisitButton encounterId={enc.id} label={`${enc.patient_name} · ${enc.queue_number ?? enc.id}`} compact />
      </div>
    );
  };

  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />
      {sendEnc && <SendToClinicDialog visit={sendEnc} onClose={() => setSendEnc(null)} />}
      {sheetEnc && <ScannedNoteDialog open onOpenChange={(o) => { if (!o) setSheetEnc(null); }} patientId={Number(sheetEnc.patient_id)} patientName={sheetEnc.patient_name ?? undefined}
        encounterId={Number(sheetEnc.id)} visitLabel={[sheetEnc.clinic_specialty, sheetEnc.queue_number].filter(Boolean).join(", ")} writtenBy={sheetEnc.consulting_doctor}
        offerFinish={[...WAITING_STATUSES, "consulting"].includes(sheetEnc.status as any)} />}
      {/* Header */}
      {/* Outpatients or inpatients: the first thing on the page, large, both sides plainly buttons (urology head, 22 Dec 2026) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented size="lg" label="Outpatients or inpatients" value={queueKind} onChange={setQueueKind}
          options={[{ value: "opd", label: "OPD · Outpatients", icon: Users }, { value: "ipd", label: "IPD · Inpatients", icon: BedDouble }]} />
        <div className="flex flex-wrap gap-2">
          {queueKind !== "ipd" && (
            <Segmented label="List or Board" value={viewMode} onChange={setViewMode}
              options={[{ value: "table", label: "List", icon: List }, { value: "board", label: "Board", icon: LayoutGrid }]} />
          )}
          <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} className="h-9 gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} /> Refresh
          </Button>
          <Button size="sm" onClick={() => setOpenEncOpen(true)} className="h-9 gap-2">
            <Plus className="h-3.5 w-3.5" /> Open Encounter
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-3xl font-bold tracking-tight">{queueKind === "ipd" ? "Inpatient dashboard" : "Outpatient dashboard"}{clinic && queueKind !== "ipd" ? ` · ${clinic} clinic` : ""}</h1>
            <ShowMeHow only={["journey-nurse", "journey-doctor", "journey-hospital"]} />
          </div>
          <p className="text-sm text-foreground/80">{queueKind === "ipd"
            ? "Patients on the wards: their beds, doctor's rounds and nursing care"
            : "Today's outpatients in order: vitals → doctor → cashier → services → discharge"}</p>
          {clinic && queueKind !== "ipd" && (
            <p className="mt-1 flex items-center gap-2 text-sm">
              <Badge variant="outline" className="border-violet-400 text-violet-800 dark:text-violet-300">Only the {clinic} clinic</Badge>
              <button type="button" className="text-xs text-primary underline" onClick={clearClinic}>Show everyone</button>
            </p>
          )}
        </div>
      </div>

      <NotesToFinish />

      {queueKind === "opd" && (earlier || leftOpen > 0) && (
        <div className={cn("flex flex-wrap items-center gap-3 rounded-lg border px-4 py-2.5 text-sm",
          earlier ? "border-primary/40 bg-primary/5" : "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200")}>
          <Clock className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {earlier
              ? "Visits from earlier days. Roy closes the finished ones by itself, and sets aside those waiting for a result under Coming back for results."
              : `${leftOpen} visit${leftOpen === 1 ? " was" : "s were"} left open from earlier days, not on today's queue. Roy closes or sets aside ${leftOpen === 1 ? "it" : "them"} by itself.`}
          </span>
          <Button size="sm" variant={earlier ? "default" : "outline"} onClick={() => { setEarlier((v) => !v); setFilter("all"); }}>
            {earlier ? "Back to today's queue" : `Show ${leftOpen === 1 ? "it" : "them"}`}
          </Button>
        </div>
      )}

      {/* KPI cards — OPD only. The IPD view carries its own summary badges,
          because "awaiting triage" means nothing for someone already in a bed. */}
      {queueKind === "opd" && (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: earlier ? "Open from earlier days" : "On the queue", value: allEncounters.length - (earlier ? 0 : counts.lab_ordered ?? 0), icon: <Users className="h-4 w-4" />, color: "text-blue-400" },
          { label: "Waiting (before the doctor)", value: WAITING_STATUSES.reduce((n, st) => n + (counts[st] ?? 0), 0), icon: <Clock className="h-4 w-4" />, color: "text-amber-600" },
          { label: "With doctor", value: counts.consulting ?? 0, icon: <Stethoscope className="h-4 w-4" />, color: "text-blue-600" },
          { label: `Results back, pharmacy or cashier${counts.awaiting_results ? ` · ${counts.awaiting_results} results back` : ""}`,
            value: SERVICE_STATUSES.reduce((n, st) => n + (counts[st] ?? 0), 0), icon: <FlaskConical className="h-4 w-4" />, color: "text-teal-600" },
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
      )}

      {/* IPD: everyone currently in a bed. */}
      {queueKind === "ipd" && (
        <InpatientQueue
          onOpen={(row) => setIpdBed(row)}
          // An inpatient has one workspace: the bed panel (bed & patient, and everything
          // done on the stay). Doctor and Nurse both open it, with their actions first.
          onDoctorNote={(row) => setIpdBed({ ...row, _role: "doctor" })}
          onNurseNote={(row) => setIpdBed({ ...row, _role: "nurse" })}
        />
      )}

      {queueKind === "opd" && !earlier && <ResultsReturns />}

      {/* Filter tabs */}
      {queueKind === "opd" && <div data-tour-id="queue-search">{find.box}</div>}
      {queueKind === "opd" && (
      <div className="flex flex-wrap gap-2" data-tour-id="queue-stages">
        {statuses.map(s => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
              filter === s
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border hover:bg-muted",
            )}
          >
            {s === "all" ? "All" : s === WAITING_FILTER ? "Waiting" : encounterStatusLabel(s)}{" "}
            {s === WAITING_FILTER ? (
              <span className="ml-1 rounded-full bg-muted-foreground/20 px-1.5 py-0.5">
                {WAITING_STATUSES.reduce((n, st) => n + (counts[st] ?? 0), 0)}
              </span>
            ) : s !== "all" && counts[s] !== undefined ? (
              <span className="ml-1 rounded-full bg-muted-foreground/20 px-1.5 py-0.5">{counts[s]}</span>
            ) : null}
          </button>
        ))}
      </div>

      )}

      {queueKind === "opd" && !earlier && filter === "all" && !find.term && (counts.lab_ordered ?? 0) > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground" data-tour-id="queue-waiting-results">
          <FlaskConical className="h-4 w-4 shrink-0 text-teal-600" />
          {counts.lab_ordered} patient{counts.lab_ordered === 1 ? " is" : "s are"} waiting for test results and not on this list. They come back to it by themselves when the results are out.
          <button type="button" className="font-medium text-primary underline underline-offset-2" onClick={() => setFilter("lab_ordered")}>Show {counts.lab_ordered === 1 ? "them" : "all"}</button>
        </p>
      )}

      {/* ── Kanban Board View ─────────────────────────────────────────────── */}
      {queueKind === "opd" && viewMode === "board" && (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
          {KANBAN_COLUMNS.map(col => {
            const colEncounters = encounters.filter(e => (col.statuses as readonly string[]).includes(e.status as string));
            return (
              <div key={col.key} className={cn("rounded-xl border p-3", col.color)}>
                {/* Column header */}
                <div className={cn("mb-3 flex items-center justify-between text-xs font-semibold uppercase tracking-wide", col.headerColor)}>
                  <span>{col.label}</span>
                  <span className="rounded-full bg-current/10 px-2 py-0.5 text-current">{colEncounters.length}</span>
                </div>
                {/* Cards */}
                <div className="space-y-2">
                  {colEncounters.length === 0 ? (
                    <div className="py-8 text-center text-xs text-muted-foreground opacity-50">Empty</div>
                  ) : colEncounters.map(enc => (
                    <div
                      key={enc.id}
                      className="rounded-lg border border-border/60 bg-card p-3 shadow-sm hover:shadow-md transition-shadow cursor-pointer"
                      onClick={() => enc.mrn && setCprsMrn(enc.mrn)}
                    >
                      <div className="mb-1 flex items-start justify-between gap-1">
                        {enc.queue_number ? (
                          <span className="font-mono text-sm font-bold text-primary">{enc.queue_number}</span>
                        ) : (
                          <span className="font-mono text-xs text-muted-foreground">{String(enc.id).slice(0, 8)}</span>
                        )}
                        {(enc.triage_level || enc.triage_priority) && (
                          <Badge variant="outline" className={cn("shrink-0 text-xs capitalize", TRIAGE_COLORS[enc.triage_level || enc.triage_priority || ""] ?? "")}>
                            {(enc.triage_level || enc.triage_priority || "").replace(/_/g, " ")}
                          </Badge>
                        )}
                      </div>
                      <p className="text-sm font-medium leading-tight truncate mb-1">
                        {enc.patient_name || enc.mrn || `…${String(enc.patient_id ?? "").slice(-6)}`}
                      </p>
                      {enc.diagnosis && <p className="mb-1 line-clamp-1 text-xs font-medium text-sky-800 dark:text-sky-300">Dx: {enc.diagnosis}</p>}
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />{cameIn(enc.results_returned_at ?? enc.created_at)} · {waitMins(enc.results_returned_at ?? enc.created_at)}
                        </span>
                        {enc.department && <span>· {enc.department}</span>}
                        {enc.consulting_room && <span>· {enc.consulting_room}</span>}
                      </div>
                      {/* Next step */}
                      <div className="mt-2">{renderActions(enc, true)}</div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Encounters table ─────────────────────────────────────────────── */}
      {queueKind === "opd" && viewMode === "table" && <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : encounters.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">
              <Activity className="mx-auto mb-3 h-8 w-8 opacity-30" />
              No active encounters{filter !== "all" ? ` with status "${filter.replace(/_/g, " ")}"` : ""}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">Queue #</TableHead>
                  <TableHead className="min-w-[9rem] whitespace-nowrap">Patient</TableHead>
                  <TableHead className="min-w-[10rem] whitespace-nowrap">Visit and status</TableHead>
                  <TableHead className="whitespace-nowrap">Nurse</TableHead>
                  <TableHead className="whitespace-nowrap">Labs / Rad / Rx</TableHead>
                  {/* Solid (it covers the row as the table scrolls) but tinted like the rest of the heading. */}
                  <TableHead className="sticky right-0 bg-card shadow-[inset_0_0_0_100vmax_hsl(var(--muted)/0.5)] whitespace-nowrap">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {encounters.map(enc => (
                  <TableRow
                    key={enc.id}
                    className={cn("cursor-pointer hover:bg-muted/30", seenTint(enc.status, enc.visit_purpose))}
                    onClick={() => enc.mrn && setCprsMrn(enc.mrn)}
                  >
                    <TableCell className="font-mono text-xs font-bold text-primary">
                      {enc.queue_number ?? String(enc.id).slice(0, 8)}
                      <div className="whitespace-nowrap font-sans font-normal text-muted-foreground" title="Came in, and how long ago"><span className="font-medium text-foreground">{cameIn(enc.results_returned_at ?? enc.created_at)}</span><span className="block">{waitMins(enc.results_returned_at ?? enc.created_at)} ago</span></div>
                    </TableCell>
                    {/* wider, and a long clinic name wraps inside the cell instead of running into the status column
                        (urology head, 23 Dec 2026: "Specialist: Physician (Internal Medicine)" sat on top of Non Urgent) */}
                    <TableCell className="min-w-[13rem] max-w-[20rem]">
                      <div className="text-sm font-medium leading-tight">
                        {enc.patient_name || enc.mrn || (enc.patient_id ? String(enc.patient_id).slice(0, 8) : "—")}
                      </div>
                      {(enc.age_display || enc.gender) && (
                        <div className="text-xs text-muted-foreground">
                          {[enc.age_display, enc.gender].filter(Boolean).join(" · ")}
                        </div>
                      )}
                      {enc.diagnosis && <div className="max-w-[190px] truncate text-xs font-medium text-sky-800 dark:text-sky-300" title={`Diagnosis: ${enc.diagnosis}`}>Dx: {enc.diagnosis}</div>}
                      <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      {enc.pay_after_care_at && <PayAfterCareTag />}
                      {/* what the patient came for, when it is not a doctor's consultation (items 2.2 / 2.3) */}
                      {((enc.visit_purpose && enc.visit_purpose !== "consultation") || enc.clinic_specialty) && (
                        <Badge variant="outline" className="mr-1 max-w-full whitespace-normal break-words text-left text-xs leading-snug border-violet-400 text-violet-800 dark:text-violet-300">
                          {({ specialist: "Specialist", antenatal: "ANC", immunisation: "Immunization", procedure: "Procedure",
                             dressing: "Dressing", investigation: "Lab / scan only", lab: "Lab only", scan: "Scan only", pharmacy: "Medicines only", consultation: "Clinic" } as Record<string, string>)[enc.visit_purpose ?? "consultation"] ?? enc.visit_purpose}
                          {enc.clinic_specialty ? `: ${enc.clinic_specialty}` : ""}
                          {["procedure", "dressing"].includes(enc.visit_purpose ?? "") && (enc.visit_services ?? []).length > 0 &&
                            `: ${(enc.visit_services as number[]).map((id) => serviceName[Number(id)] ?? "").filter(Boolean).join(", ").toLowerCase()}`}
                        </Badge>
                      )}
                      {(enc as any).clinic_sent_from && <div className="max-w-[220px] truncate text-xs text-muted-foreground" title={(enc as any).clinic_sent_reason ?? undefined}>Sent by {(enc as any).clinic_sent_from}{(enc as any).clinic_sent_reason ? `: ${(enc as any).clinic_sent_reason}` : ""}</div>}
                      {/* the payer chosen at the front desk wins (the backend falls back to the policy for old visits) */}
                      <PayerTag row={enc} member />
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="mb-0.5 text-xs text-muted-foreground"><span className="capitalize">{enc.encounter_type ?? "—"}</span>{enc.department ? ` · ${enc.department}` : ""}</div>
                      <div className="flex items-center gap-1">
                        <StatusBadge status={enc.status} purpose={enc.visit_purpose} />
                        {enc.paused_at && <Badge variant="outline" className="text-xs bg-amber-500/10 text-amber-500 border-amber-500/30">Paused</Badge>}
                      </div>
                      {(enc.triage_level || enc.triage_priority) && (
                        <Badge variant="outline" title="Triage" className={cn("mt-1 text-xs capitalize whitespace-nowrap", TRIAGE_COLORS[enc.triage_level || enc.triage_priority || ""] ?? "")}>
                          {(enc.triage_level || enc.triage_priority || "").replace(/_/g, " ")}
                        </Badge>
                      )}
                      {enc.status === "awaiting_results" && (
                        <div className="mt-1 text-xs">{enc.results_called_at
                          ? <span className="font-semibold text-teal-700 dark:text-teal-300">Called in: the doctor will see them now{enc.consulting_room ? ` · ${enc.consulting_room}` : ""}</span>
                          : <span className="text-muted-foreground">the doctor reads them, then calls the patient</span>}</div>
                      )}
                      {/* Waiting for results: say what is still out (walkthrough, 10 Dec 2026: "labs are back but it still
                          says waiting for results" - the visit waits for every lab AND scan before Results ready) */}
                      {enc.status === "lab_ordered" && (() => {
                        const labsOut = Math.max(0, (enc.lab_order_count ?? 0) - (enc.lab_resulted_count ?? 0));
                        const scansOut = Math.max(0, (enc.radiology_order_count ?? 0) - (enc.radiology_resulted_count ?? 0));
                        const out = [labsOut && `${labsOut} lab test${labsOut === 1 ? "" : "s"}`, scansOut && `${scansOut} scan${scansOut === 1 ? "" : "s"}`].filter(Boolean);
                        const back = (enc.lab_resulted_count ?? 0) + (enc.radiology_resulted_count ?? 0);
                        return out.length ? (
                          <div className="mt-1 text-xs text-muted-foreground">
                            still out: <b className="text-foreground">{out.join(" + ")}</b>{back ? ` · ${back} back to view` : ""}
                          </div>
                        ) : null;
                      })()}
                    </TableCell>
                    <TableCell onClick={e => e.stopPropagation()}>
                      <Select
                        value={enc.assigned_nurse_id ?? "__none"}
                        onValueChange={v => assignNurseMut.mutate({ encId: enc.id, nurseId: v === "__none" ? null : v })}
                      >
                        <SelectTrigger className="h-7 w-[140px] text-xs gap-1" data-tour-id="queue-nurse">
                          <UserCog className="h-3 w-3 shrink-0 text-muted-foreground" />
                          <SelectValue placeholder="Assign nurse">
                            {enc.assigned_nurse_name ?? "Unassigned"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none">Unassigned</SelectItem>
                          {enc.assigned_nurse_id && !nurseOptions.some((n: any) => String(n.id) === String(enc.assigned_nurse_id)) && (
                            <SelectItem value={enc.assigned_nurse_id}>{enc.assigned_nurse_name ?? "Assigned nurse"} (offline)</SelectItem>
                          )}
                          {nurseOptions.map((n: any) => (
                            <SelectItem key={n.id} value={n.id}>{n.full_name ?? n.email}</SelectItem>
                          ))}
                          {nurseOptions.length === 0 && (
                            <div className="px-2 py-1.5 text-xs text-muted-foreground">No nurse is online right now</div>
                          )}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap" onClick={e => e.stopPropagation()}>
                      {(() => {
                        const labReady = (enc.lab_order_count ?? 0) > 0 && (enc.lab_resulted_count ?? 0) > 0;
                        const radReady = (enc.radiology_order_count ?? 0) > 0 && (enc.radiology_resulted_count ?? 0) > 0;
                        const rxReady = (enc.prescription_count ?? 0) > 0 && (enc.prescription_dispensed_count ?? 0) > 0;
                        const openTab = (tab: string) => { setOpdPanelInitialTab(tab); setOpdPanelEnc(enc); };
                        return (
                          <div className="space-y-0.5">
                            <button
                              className={cn(
                                "flex items-center gap-1 whitespace-nowrap rounded px-1 -mx-1",
                                labReady ? "text-green-700 dark:text-green-400 font-medium hover:bg-green-500/10 cursor-pointer" : "text-muted-foreground",
                              )}
                              disabled={!(enc.lab_order_count ?? 0)}
                              onClick={() => openTab("orders")}
                            >
                              <FlaskConical className="h-3 w-3" />{enc.lab_resulted_count ?? 0}/{enc.lab_order_count ?? 0}
                              {labReady && <span className="text-xs uppercase tracking-wide">· Ready</span>}
                            </button>
                            <button
                              className={cn(
                                "flex items-center gap-1 whitespace-nowrap rounded px-1 -mx-1",
                                radReady ? "text-green-700 dark:text-green-400 font-medium hover:bg-green-500/10 cursor-pointer" : "text-muted-foreground",
                              )}
                              disabled={!(enc.radiology_order_count ?? 0)}
                              onClick={() => openTab("orders")}
                            >
                              <ScanLine className="h-3 w-3" />{enc.radiology_resulted_count ?? 0}/{enc.radiology_order_count ?? 0}
                              {radReady && <span className="text-xs uppercase tracking-wide">· Ready</span>}
                            </button>
                            <button
                              className={cn(
                                "flex items-center gap-1 whitespace-nowrap rounded px-1 -mx-1",
                                rxReady ? "text-green-700 dark:text-green-400 font-medium hover:bg-green-500/10 cursor-pointer" : "text-muted-foreground",
                              )}
                              disabled={!(enc.prescription_count ?? 0)}
                              onClick={() => openTab("prescribe")}
                            >
                              <Pill className="h-3 w-3" />{enc.prescription_dispensed_count ?? 0}/{enc.prescription_count ?? 0}
                              {rxReady && <span className="text-xs uppercase tracking-wide">· Dispensed</span>}
                            </button>
                            {enc.has_assessment_note && <div className="flex items-center gap-1 text-green-700 dark:text-green-400"><FileCheck2 className="h-3 w-3" />Note</div>}
                          </div>
                        );
                      })()}
                    </TableCell>
                    <TableCell className="sticky right-0 bg-card" onClick={e => e.stopPropagation()}>{renderActions(enc)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>}

      {queueKind === "opd" && recentlyDischarged.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Discharged today ({recentlyDischarged.length})</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Queue #</TableHead><TableHead>Patient</TableHead><TableHead>Doctor</TableHead><TableHead>Discharged</TableHead>
              </TableRow></TableHeader>
              <TableBody>{recentlyDischarged.map((enc) => (
                <TableRow key={enc.id} className="cursor-pointer hover:bg-muted/30" onClick={() => enc.mrn && setCprsMrn(enc.mrn)}>
                  <TableCell className="font-mono text-sm font-bold">{enc.queue_number ?? "—"}</TableCell>
                  <TableCell className="text-sm font-medium">{enc.patient_name ?? enc.mrn}</TableCell>
                  <TableCell className="text-sm">{enc.consulting_doctor ?? "—"}</TableCell>
                  <TableCell className="text-sm">{enc.discharge_at ? new Date(enc.discharge_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—"}</TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ── Open Encounter Dialog ──────────────────────────────────────── */}
      <EarlierVisitDialog visit={earlierVisit} busy={openEncMut.isPending} onNew={() => openEncMut.mutate("close")} onClose={() => setEarlierVisit(null)} />
      <Dialog open={openEncOpen} onOpenChange={setOpenEncOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Open New Encounter</DialogTitle>
            <DialogDescription>Register a patient into the clinical queue</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Patient *</Label>
              {openEncPatient ? (
                <div className="flex items-center justify-between rounded-md border border-primary/40 bg-primary/5 px-3 py-2">
                  <div>
                    <p className="text-sm font-medium">{openEncPatient.first_name} {openEncPatient.middle_name} {openEncPatient.last_name}</p>
                    <p className="font-mono text-xs text-muted-foreground"><Mrn v={openEncPatient.mrn} /></p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => { setOpenEncPatient(null); setOpenEncForm(f => ({ ...f, patient_id: "" })); }}>Change</Button>
                </div>
              ) : (
                <>
                  <Input value={openEncQuery} onChange={e => setOpenEncQuery(e.target.value)} placeholder="Search by name, MRN or phone…" autoFocus />
                  {openEncSearching && <p className="text-xs text-muted-foreground">Searching…</p>}
                  {openEncResults.length > 0 && (
                    <div className="max-h-56 space-y-1.5 overflow-y-auto pt-1">
                      {openEncResults.map((p: any) => (
                        <button key={p.id}
                          className="w-full rounded-md border px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
                          onClick={() => selectOpenEncPatient(p)}>
                          <p className="text-sm font-medium">{p.first_name} {p.middle_name} {p.last_name}</p>
                          <p className="text-muted-foreground">MRN: <Mrn v={p.mrn} /> · {p.gender ?? "—"} · {p.phone ?? "—"}</p>
                        </button>
                      ))}
                    </div>
                  )}
                  {debouncedOpenEncQuery.length >= 2 && !openEncSearching && openEncResults.length === 0 && (
                    <p className="text-xs text-muted-foreground">No patients found.</p>
                  )}
                </>
              )}
            </div>
            {openEncActiveEncounter && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-600">
                This patient already has an active encounter — <strong>{openEncActiveEncounter.queue_number ?? `#${openEncActiveEncounter.id}`}</strong>{" "}
                ({String(openEncActiveEncounter.status).replace(/_/g, " ")}). A new encounter can't be opened until they're discharged.
              </div>
            )}
            <div className="space-y-1">
              <Label>Encounter Type</Label>
              <Select value={openEncForm.encounter_type} onValueChange={v => setOpenEncForm(f => ({ ...f, encounter_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="outpatient">Outpatient</SelectItem>
                  <SelectItem value="inpatient">Inpatient</SelectItem>
                  <SelectItem value="emergency">Emergency</SelectItem>
                </SelectContent>
              </Select>
              <CareSettingWarning value={openEncForm.encounter_type} />
            </div>
            <div className="space-y-1">
              <Label>Department</Label>
              <Input value={openEncForm.department} onChange={e => setOpenEncForm(f => ({ ...f, department: e.target.value }))} placeholder="e.g. Cardiology" />
            </div>
            {!openEncActiveEncounter && <RegistrationFee patientId={openEncPatient?.id} checked={noReg} onChange={setNoReg} />}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setOpenEncOpen(false); setOpenEncPatient(null); setOpenEncQuery(""); }}>Cancel</Button>
            <Button disabled={!openEncForm.patient_id.trim() || openEncMut.isPending || !!openEncActiveEncounter} onClick={() => openEncMut.mutate()}>
              {openEncMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Open Encounter
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Consult Dialog (ICD-10 + Notes) ───────────────────────────── */}
      <Dialog open={consultOpen} onOpenChange={setConsultOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Start Consultation</DialogTitle>
            <DialogDescription>Enc #{activeEnc?.id?.toString().slice(0, 8)} — {activeEnc?.patient_name ?? "Patient"}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Doctor</Label>
              <Select
                value={consultForm.doctor_id}
                onValueChange={v => setConsultForm(f => ({ ...f, doctor_id: v }))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select consulting doctor..." />
                </SelectTrigger>
                <SelectContent>
                  {doctorOptions.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-muted-foreground">No doctors found in staff directory</div>
                  ) : (
                    doctorOptions.map((doc: any) => (
                      <SelectItem key={doc.id} value={doc.id}>
                        {doc.full_name ?? doc.email}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>ICD-10 Diagnosis (optional)</Label>
              <Input
                value={icd10Search}
                onChange={e => setIcd10Search(e.target.value)}
                placeholder="Search code or keyword..."
              />
              {icd10Results.length > 0 && (
                <div className="rounded-md border max-h-32 overflow-y-auto mt-1">
                  {icd10Results.map((code: any) => (
                    <button
                      key={code.code}
                      className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted transition-colors"
                      onClick={() => {
                        setConsultForm(f => ({ ...f, diagnosis_notes: (f.diagnosis_notes ? f.diagnosis_notes + "\n" : "") + code.code + " — " + code.description }));
                        setIcd10Search("");
                      }}
                    >
                      <span className="font-mono text-muted-foreground mr-2">{code.code}</span>
                      {code.description}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-1">
              <Label>Diagnosis Notes</Label>
              <Textarea
                value={consultForm.diagnosis_notes}
                onChange={e => setConsultForm(f => ({ ...f, diagnosis_notes: e.target.value }))}
                placeholder="Clinical findings, differential, ICD codes selected above..."
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConsultOpen(false)}>Cancel</Button>
            <Button disabled={consultMut.isPending || !consultForm.doctor_id} onClick={() => consultMut.mutate()}>
              {consultMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Start Consultation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Triage Dialog ──────────────────────────────────────────────── */}
      <Dialog open={triageOpen} onOpenChange={setTriageOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Triage Patient</DialogTitle>
            <DialogDescription>Encounter {String(activeEnc?.id ?? "").slice(0, 8)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Triage Priority</Label>
              <Select value={triageForm.triage_level} onValueChange={v => setTriageForm(f => ({ ...f, triage_level: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="immediate">Immediate (Red)</SelectItem>
                  <SelectItem value="urgent">Urgent (Orange)</SelectItem>
                  <SelectItem value="less_urgent">Less Urgent</SelectItem>
                  <SelectItem value="non_urgent">Non Urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Chief Complaint</Label>
              <Textarea value={triageForm.chief_complaint} onChange={e => setTriageForm(f => ({ ...f, chief_complaint: e.target.value }))} placeholder="Brief presenting complaint..." rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTriageOpen(false)}>Cancel</Button>
            <Button disabled={triageMut.isPending} onClick={() => triageMut.mutate()}>
              {triageMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Confirm Triage
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PromptDoctorDialog enc={promptEnc} open={!!promptEnc} onOpenChange={(o) => { if (!o) setPromptEnc(null); }} />

      {/* ── Discharge Dialog ───────────────────────────────────────────── */}
      <Dialog open={dischargeOpen} onOpenChange={setDischargeOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Discharge Patient</DialogTitle>
            <DialogDescription>Encounter {String(activeEnc?.id ?? "").slice(0, 8)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Disposition</Label>
              <Select value={dischargeForm.disposition} onValueChange={v => setDischargeForm(f => ({ ...f, disposition: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="home">Home</SelectItem>
                  <SelectItem value="admit">Admit to Ward</SelectItem>
                  <SelectItem value="refer">Referred</SelectItem>
                  <SelectItem value="deceased">Deceased</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DischargeSummaryEditor encounterId={activeEnc?.id} disposition={dischargeForm.disposition} value={dischargeForm.discharge_summary}
              onChange={(t) => setDischargeForm(f => ({ ...f, discharge_summary: t }))} />
            {dischargeNotesCheck && !dischargeHasNote && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm flex items-center justify-between gap-2">
                <span className="text-amber-600">No clinical note on file yet — required before discharge.</span>
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1 shrink-0"
                  onClick={() => { if (activeEnc) { setOpdPanelInitialTab("notes"); setOpdPanelEnc(activeEnc); } }}>
                  <ClipboardCheck className="h-3 w-3" /> Add Note
                </Button>
              </div>
            )}
            {dischargeBillCheck && !dischargeHasBill && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm flex items-center justify-between gap-2">
                <span className="text-amber-600">No bill generated yet for this encounter.</span>
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1 shrink-0"
                  onClick={() => { if (activeEnc) setBillEnc(activeEnc); }}>
                  <ReceiptText className="h-3 w-3" /> Generate Bill
                </Button>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDischargeOpen(false)}>Cancel</Button>
            <Button className="bg-green-600 hover:bg-green-700"
              disabled={dischargeMut.isPending || !dischargeForm.discharge_summary.trim() || summaryUnfinished(dischargeForm.discharge_summary)}
              onClick={() => dischargeMut.mutate()}>
              {dischargeMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Confirm Discharge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Call Patient Dialog ────────────────────────────────────────── */}
      <Dialog open={!!callRoomEnc} onOpenChange={open => { if (!open) setCallRoomEnc(null); }}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle>Call Patient into Room</DialogTitle>
            <DialogDescription>
              {callRoomEnc?.queue_number ?? String(callRoomEnc?.id ?? "").slice(0, 8)} — {callRoomEnc?.patient_name ?? "Patient"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <Label>Select Room</Label>
            <Select value={selectedRoom} onValueChange={setSelectedRoom}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ROOMS.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCallRoomEnc(null)}>Cancel</Button>
            <Button
              disabled={callPatientMut.isPending}
              onClick={() => callRoomEnc && callPatientMut.mutate({ enc: callRoomEnc, room: selectedRoom })}
            >
              {callPatientMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Call into {selectedRoom}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Vitals Dialog ──────────────────────────────────────────────── */}
      <Dialog open={vitalsOpen} onOpenChange={o => { if (!o) { setVitalsOpen(false); setVitalsEnc(null); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <HeartPulse className="h-4 w-4 text-teal-400" /> {vitalsEnc?.vitals_recheck ? "Recheck vitals" : "Record Vitals"}
            </DialogTitle>
            <DialogDescription>
              {vitalsEnc?.queue_number ?? String(vitalsEnc?.id ?? "").slice(0, 8)} — {vitalsEnc?.patient_name ?? "Patient"}
            </DialogDescription>
          </DialogHeader>
          {everyNurse.length > 0 && (
            <div className={cn("flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm", !takenBy && "border-teal-500/50 bg-teal-500/5")} data-tour-id="vitals-taken-by">
              <span className="font-medium">Taken by</span>
              <Select value={takerId || "__none"} onValueChange={(v) => chooseTakenBy(v === "__none" ? "" : v)}>
                <SelectTrigger className="h-8 w-56"><SelectValue placeholder="Choose your name" /></SelectTrigger>
                <SelectContent>
                  {!takerId && <SelectItem value="__none">Choose your name</SelectItem>}
                  {meNurse && !everyNurse.some((n: any) => n.id === meNurse.id) && <SelectItem value={meNurse.id}>{meNurse.full_name} (signed in)</SelectItem>}
                  {everyNurse.map((n: any) => <SelectItem key={n.id} value={n.id}>{n.full_name}{n.id === meNurse?.id ? " (signed in)" : ""}</SelectItem>)}
                </SelectContent>
              </Select>
              <span className="text-xs text-muted-foreground">Stays for this sign-in. Change it when another nurse takes over.</span>
            </div>
          )}
          {vitalsEnc?.vitals_recheck?.last && (
            <p className="rounded-md border px-3 py-2 text-xs"><span className="font-medium">Last taken {vitalsWhen(vitalsEnc.vitals_recheck.last)}:</span> {vitalsParts(vitalsEnc.vitals_recheck.last).map((v) => `${v.label} ${v.value}`).join(", ")}</p>
          )}
          <div className="grid grid-cols-2 gap-3 py-2">
            <div className="space-y-1">
              <Label>BP Systolic (mmHg)</Label>
              <Input type="number" placeholder="e.g. 120" value={vitalsForm.bp_systolic}
                onChange={e => setVitalsForm(f => ({ ...f, bp_systolic: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>BP Diastolic (mmHg)</Label>
              <Input type="number" placeholder="e.g. 80" value={vitalsForm.bp_diastolic}
                onChange={e => setVitalsForm(f => ({ ...f, bp_diastolic: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Temperature (°C)</Label>
              <Input type="number" step="0.1" placeholder="e.g. 36.6" value={vitalsForm.temperature}
                onChange={e => setVitalsForm(f => ({ ...f, temperature: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Pulse (bpm)</Label>
              <Input type="number" placeholder="e.g. 72" value={vitalsForm.pulse}
                onChange={e => setVitalsForm(f => ({ ...f, pulse: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>SpO₂ (%)</Label>
              <Input type="number" placeholder="e.g. 98" value={vitalsForm.spo2}
                onChange={e => setVitalsForm(f => ({ ...f, spo2: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Respiratory Rate</Label>
              <Input type="number" placeholder="e.g. 18" value={vitalsForm.respiratory_rate}
                onChange={e => setVitalsForm(f => ({ ...f, respiratory_rate: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Weight (kg)</Label>
              <Input type="number" step="0.1" placeholder="e.g. 70.5" value={vitalsForm.weight}
                onChange={e => setVitalsForm(f => ({ ...f, weight: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>Height (cm)</Label>
              <Input type="number" step="0.5" placeholder="e.g. 170" value={vitalsForm.height}
                onChange={e => setVitalsForm(f => ({ ...f, height: e.target.value }))} />
            </div>
            <div className="col-span-2 rounded-md bg-muted/50 px-3 py-2 text-sm" data-tour-id="vitals-bmi">
              BMI: <span className="font-semibold tabular-nums">{bmiOf(vitalsForm.weight, vitalsForm.height) || "-"}</span>
              <span className="ml-1 text-xs text-muted-foreground">worked out from the weight and height</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setVitalsOpen(false); setVitalsEnc(null); }}>Cancel</Button>
            <Button
              className="bg-teal-600 hover:bg-teal-700"
              disabled={vitalsMut.isPending || (!!vitalsEnc?.vitals_recheck && !Object.values(vitalsForm).some(Boolean))}
              onClick={() => vitalsMut.mutate()}
            >
              {vitalsMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save & Confirm Vitals
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Patient CPRS slide panel (read-only quick peek) ─────────────── */}
      {/* IPD row opens the bed panel — the same one the wards page uses, so an
          inpatient has one workspace regardless of which screen you came from.
          It carries the running bill, nursing record, vitals and notes. */}
      {ipdBed && (
        <BedWorkspacePanel
          bed={{
            id: ipdBed.bed_id,
            ward_id: ipdBed.ward_id,
            ward_name: ipdBed.ward_name,
            room_name: ipdBed.room_name,
            bed_number: ipdBed.bed_number,
            status: "occupied",
            current_patient_id: ipdBed.patient_id,
            current_encounter_id: ipdBed.encounter_id,
            patient_name: ipdBed.patient_name,
            patient_mrn: ipdBed.mrn,
            admitted_at: ipdBed.admitted_at,
            hope_admitted_at: ipdBed.hope_admitted_at,
          }}
          role={ipdBed._role}
          onClose={() => setIpdBed(null)}
        />
      )}

      {/* Nursing record — visually and structurally distinct from the doctor's
          consultation panel, so it is obvious which record is being written. */}
      {nursePanelEnc && (
        <NursingWorkspacePanel
          encounter={nursePanelEnc}
          initialTab="notes"
          onClose={() => setNursePanelEnc(null)}
        />
      )}

      {cprsMrn && (
        <PatientCprsPanel patientMrn={cprsMrn} onClose={() => setCprsMrn(null)} />
      )}

      {/* ── OPD Encounter Workspace panel (inline consultation) ──────────── */}
      {opdPanelEnc && opdPanelEnc.mrn && (
        <OpdEncounterPanel
          encounter={{
            id: opdPanelEnc.id,
            mrn: opdPanelEnc.mrn,
            patient_id: opdPanelEnc.patient_id,
            patient_name: opdPanelEnc.patient_name,
            queue_number: opdPanelEnc.queue_number,
            status: opdPanelEnc.status,
          }}
          initialTab={opdPanelInitialTab}
          onClose={() => { setOpdPanelEnc(null); setOpdPanelInitialTab(undefined); void qc.invalidateQueries({ queryKey: ["discharge-notes-check"] }); }}
        />
      )}

      {/* ── Generate Bill panel (quick action from billing_pending rows) ── */}
      {billEnc && (
        <GenerateBillPanel
          encounter={{
            id: billEnc.id,
            patient_id: billEnc.patient_id ?? "",
            patient_name: billEnc.patient_name,
            patient_mrn: billEnc.mrn,
            queue_number: billEnc.queue_number,
            chief_complaint: billEnc.chief_complaint,
          }}
          onClose={() => setBillEnc(null)}
        />
      )}
    </motion.div>
  );
}
