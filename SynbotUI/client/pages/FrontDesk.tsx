import { CareSettingWarning } from "@/components/nursing/NotAdmitted";
import { SendToClinicDialog } from "@/components/opd/SendToClinicDialog";
import { CompanyTag, brand } from "@/lib/identity";
import { CardNumberPrompt, Mrn } from "@/components/shared/Mrn";
import { lineAmount, NoRegistrationTick, registrationLine, TakeOffRegistration } from "@/components/frontdesk/RegistrationFee";
import { CardRenewalPrompt } from "@/components/shared/PatientCard";
import { HmoCover } from "@/components/hmo/HmoCover";
import { MonthlyStrip, MonthlyTag } from "@/components/billing/MonthlyBilling";
import { ChangePayerDialog } from "@/components/shared/ChangePayer";
import { VisitPayerSwitch } from "@/components/shared/VisitPayer";
import { Segmented } from "@/components/shared/Segmented";
import { useState, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Loader2, Search, UserCheck, Ticket, Users, Clock, Activity, RefreshCw, ChevronRight, ConciergeBell, Stethoscope, UserPlus, MessageSquareWarning } from "lucide-react";
import { SearchSelect } from "@/components/shared/SearchSelect";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useNavigate, useLocation } from "react-router-dom";
import { EarlierVisitChoice } from "@/components/frontdesk/EarlierVisit";
import { ResultsReturns } from "@/components/frontdesk/ResultsReturns";
import { ResultsWaitingQueue } from "@/components/frontdesk/ResultsWaitingQueue";
import { CONSULTING_ROOMS } from "@/components/frontdesk/ConsultingRoomBoard";
import { DoctorPicker, RoomBoard, useDoctorsToday } from "@/components/frontdesk/DoctorsToday";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { PharmacyApprovalsCard } from "@/components/frontdesk/PharmacyApprovalsCard";
import { LogComplaintDialog } from "@/pages/QADashboard";
import { OwedBanner } from "@/components/billing/OwedBanner";
import { ServiceWalkIn } from "@/components/billing/ServiceWalkIn";
import { BookedToday } from "@/components/appointments/BookedToday";
import { EmergencyButton } from "@/components/shared/EmergencyButton";

const DEPARTMENTS = [
  "OPD", "A&E", "Maternity", "Surgery", "Inpatient Ward",
  "Laboratory & Diagnostics", "Pharmacy", "Billing & Finance", "Administration",
];

const ENCOUNTER_TYPES = [
  { value: "outpatient",  label: "Walk-In / Outpatient" },
  { value: "emergency",   label: "Emergency" },
  { value: "inpatient",   label: "Inpatient Admission" },
  { value: "maternity",   label: "Maternity" },
  { value: "surgical",    label: "Surgical" },
];

type ExtraKind = "visiting_consultant" | "outside_procedure";

const PRIORITIES = [
  { value: "normal",    label: "Normal", color: "text-green-700 dark:text-green-400" },
  { value: "urgent",    label: "Urgent", color: "text-yellow-700 dark:text-yellow-400" },
  { value: "emergency", label: "Emergency", color: "text-red-700 dark:text-red-400" },
];

function ageFromDob(dob?: string): string {
  if (!dob) return "—";
  const d = new Date(dob);
  const age = Math.floor((Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(age) ? "—" : `${age}y`;
}

export default function FrontDesk() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [searchQuery, setSearchQuery]       = useState("");
  const [debouncedQ, setDebouncedQ]         = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  // 8.1: most complaints are made at the desk - logged here, they reach quality assurance at once
  const [complaintOpen, setComplaintOpen] = useState(false);
  const [showForm, setShowForm]             = useState(false);
  const [issuedTicket, setIssuedTicket]     = useState<{ queue_number?: string; encounter: any; bill?: any } | null>(null);
  // Stage billing: the front desk bills registration (new patients) + the consultation before the doctor.
  const [specialty, setSpecialty]           = useState("auto");
  const [visitKind, setVisitKind]           = useState("auto");
  // What the patient came for (items 2.2 / 2.3): decides the bill - consultation, specialist clinic, antenatal,
  // immunization (per vaccine), procedure, dressing, lab / scan only - and, for a service visit, what was picked.
  const [purposeCode, setPurposeCode]       = useState("consultation");
  // A procedure visit: what the patient came for, from the short list finance keeps (circumcision, wound dressing).
  const [deskServiceIds, setDeskServiceIds] = useState<number[]>([]);
  // Item 2.4: visiting consultants and outside procedures, typed in with their fee.
  const [extras, setExtras]                 = useState<{ kind: ExtraKind; description: string; amount: string }[]>([]);
  const validExtras = extras.filter((x) => x.description.trim().length >= 3 && Number(x.amount) > 0);
  const extrasTotal = validExtras.reduce((s, x) => s + Number(x.amount), 0);
  const [priority, setPriority]             = useState("normal");
  // Payer chosen at registration. Asked for twice: "they need to be able to
  // select whether the patient is private or HMO". Defaulted from the policy on
  // file rather than making the clerk remember, but always overridable — a
  // patient with cover can still elect to pay privately.
  // private | HMO | RHS (Royan Hospital Staff - a staff scheme, claimed, never paid at the till; training 2 Dec 2026)
  const [payerType, setPayerType]           = useState<"private" | "hmo" | "staff">("private");
  const [onTab, setOnTab]                   = useState(false);      // private, billed once a month
  const [staffSchemeId, setStaffSchemeId]   = useState<string>("");
  const [membershipId, setMembershipId]     = useState("");
  // Where the patient is going: the doctor (royan_staff.id) and room, chosen from doctors on seat today.
  const [doctorId, setDoctorId]             = useState("");
  const [room, setRoom]                     = useState("");
  const doctorsQ = useDoctorsToday();
  const approvalsQ = useQuery({
    queryKey: ["pharmacy-pending-approvals"],
    queryFn: () => api.hospital.pharmacy.pendingApprovals(),
    refetchInterval: 30_000,
  });
  const approvalsWaiting: number = approvalsQ.data?.prescriptions?.length ?? 0;
  const [form, setForm] = useState({
    department: "OPD",
    encounter_type: "outpatient",
    chief_complaint: "",
  });

  // Live queue KPIs + department breakdown (single call to hospital-status)
  const { data: statusData, refetch: refetchKpi } = useQuery({
    queryKey: ["fd-hospital-status"],
    queryFn: () => api.dashboard.hospitalStatus(),
    refetchInterval: 30_000,
  });
  const kpis = statusData?.kpis ?? statusData ?? {};
  const deptQueue: any[] = Array.isArray(statusData?.queue_by_department)
    ? statusData.queue_by_department
    : [];

  // Patient search
  const { data: searchData, isFetching: searching } = useQuery({
    queryKey: ["fd-patient-search", debouncedQ],
    queryFn: () => api.hospital.patients.search(debouncedQ),
    enabled: debouncedQ.length >= 2,
  });
  const patients: any[] = Array.isArray(searchData) ? searchData : (searchData?.patients ?? []);

  const handleSearchChange = (val: string) => {
    setSearchQuery(val);
    setSelectedPatient(null);
    setShowForm(false);
    setIssuedTicket(null);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedQ(val), 400);
  };

  const handleSelectPatient = (p: any) => {
    setSelectedPatient(p);
    setShowForm(true);
    setIssuedTicket(null);
  };

  // Pre-fill patient when navigated from the Patient Registry side panel
  useEffect(() => {
    const pre = (location.state as any)?.prefillPatient;
    if (pre?.id) {
      handleSelectPatient(pre);
      // Clear router state so a back-navigation doesn't re-trigger
      window.history.replaceState({}, "");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Proactive lock — checked as soon as a patient is selected, so front-desk
  // staff see the "already on the queue" state before filling out the rest
  // of the form, not just after clicking submit.
  const { data: activeEncCheck } = useQuery({
    queryKey: ["fd-active-encounter-check", selectedPatient?.id],
    queryFn: () => api.hospital.queue.getActiveEncounter(selectedPatient!.id),
    enabled: !!selectedPatient?.id && showForm,
  });
  const activeEncounter = activeEncCheck?.active_encounter;
  const resultsVisit = activeEncCheck?.results_visit;
  // still open from before: the desk says whether to go on with it or to close it (client, 21 Dec 2026)
  const [closeEarlier, setCloseEarlier] = useState<number | null>(null);
  const mustChoose = !!resultsVisit && !activeEncounter && closeEarlier !== resultsVisit.id;

  // Insurance on file. royan_patient_insurance was empty until the Phase D load
  // and now covers 18,124 patients, so this is the first time the desk can see
  // a membership number without phoning anyone.
  const { data: insuranceData } = useQuery({
    queryKey: ["fd-patient-insurance", selectedPatient?.id],
    queryFn: () => api.hospital.coverage.listPatientInsurance(selectedPatient!.id),
    enabled: !!selectedPatient?.id,
  });
  const policies: any[] = insuranceData?.policies ?? [];
  const primaryPolicy =
    policies.find((x: any) => x.is_primary && x.status === "active") ??
    policies.find((x: any) => x.status === "active") ??
    null;

  const [payerOpen, setPayerOpen] = useState(false);
  const monthly = !!selectedPatient?.monthly_billing;
  const thisOnTab = payerType === "private" && onTab;
  const [sending, setSending] = useState(false);    // on to another clinic in the same visit
  const [adding, setAdding] = useState(false);      // one more test or service on the visit they are on
  const schemesQ = useQuery({ queryKey: ["staff-schemes"], queryFn: () => api.hospital.queue.staffSchemes(), staleTime: 600_000 });
  const staffSchemes = schemesQ.data?.schemes ?? [];
  const policyIsStaffScheme = !!primaryPolicy && staffSchemes.some((s) => String(s.id) === String(primaryPolicy.hmo_id));

  // Default the payer to what the record says, once, when the policy arrives: a staff-scheme member is RHS.
  useEffect(() => {
    if (!selectedPatient) return;
    setOnTab(monthly);
    if (monthly) {
      setPayerType("private");
      setMembershipId("");
    } else if (primaryPolicy && policyIsStaffScheme) {
      setPayerType("staff");
      setStaffSchemeId(String(primaryPolicy.hmo_id));
      setMembershipId(primaryPolicy.membership_id ?? "");
    } else if (primaryPolicy) {
      setPayerType("hmo");
      setMembershipId(primaryPolicy.membership_id ?? "");
    } else {
      setPayerType("private");
      setMembershipId("");
    }
  }, [primaryPolicy?.id, selectedPatient?.id, policyIsStaffScheme, monthly]);

  const tariffsQ = useQuery({ queryKey: ["consultation-tariffs"], queryFn: () => api.hospital.billing.consultationTariffs(), staleTime: 300_000 });
  const purposesQ = useQuery({ queryKey: ["visit-purposes"], queryFn: () => api.hospital.billing.visitPurposes(), staleTime: 600_000 });
  const purposes = purposesQ.data?.purposes ?? [];
  const purpose = purposes.find((p) => p.code === purposeCode);
  const missingChoice = (purpose?.needs_specialty && specialty === "auto") ? "Choose the specialist clinic"
    : (purpose?.desk_service_ids?.length && deskServiceIds.length === 0) ? (purposeCode === "dressing" ? "Choose the dressing" : "Choose the procedure")
    : null;
  const choosePurpose = (code: string, kind = "auto") => {
    setPurposeCode(code);
    setVisitKind(kind);
    setDeskServiceIds([]);
    const p = purposes.find((x) => x.code === code);
    // The visit type sets the department and the likely care setting; both can still be changed (walkthrough, 8 Dec 2026).
    const setting = code === "antenatal" ? "maternity" : code === "procedure" ? "surgical" : "outpatient";
    setForm((f) => ({ ...f, ...(p?.default_department ? { department: p.default_department } : {}),
                      encounter_type: f.encounter_type === "emergency" || f.encounter_type === "inpatient" ? f.encounter_type : setting }));
  };
  const quoteQ = useQuery({
    queryKey: ["fd-consult-quote", selectedPatient?.id, form.department, doctorId, specialty, visitKind, purposeCode, deskServiceIds.join(","), payerType, staffSchemeId],
    queryFn: () => api.hospital.billing.consultationQuote({
      patient_id: selectedPatient!.id, department: form.department, doctor_id: doctorId || undefined,
      specialty: specialty === "auto" ? undefined : specialty, kind: visitKind === "auto" ? undefined : visitKind,
      purpose: purposeCode,
      service_ids: deskServiceIds.length ? deskServiceIds.join(",") : undefined,
      payer_type: payerType, payer_hmo_id: payerType === "staff" ? staffSchemeId || staffSchemes[0]?.id || undefined : undefined,
    }),
    enabled: !!selectedPatient?.id && showForm,
  });
  const quote = quoteQ.data;
  // The registration fee can be left off (front desk, 21 Dec 2026)
  const regFee = Number((quote?.lines ?? []).find((l: any) => l.source === "registration")?.amount ?? 0);
  const [noReg, setNoReg] = useState(false);
  useEffect(() => { setNoReg(false); }, [selectedPatient?.id, showForm]);
  const leftOff = noReg ? regFee : 0;

  const openEncounterMut = useMutation({
    mutationFn: () =>
      api.hospital.queue.open({
        patient_id: selectedPatient?.id,
        department: form.department,
        encounter_type: form.encounter_type,
        chief_complaint: form.chief_complaint || undefined,
        payer_type: payerType,
        monthly_billing: payerType === "private" ? onTab : undefined,
        membership_id: payerType !== "private" ? (membershipId.trim() || undefined) : undefined,
        payer_hmo_id: payerType === "staff" && (staffSchemeId || staffSchemes[0]?.id) ? Number(staffSchemeId || staffSchemes[0]?.id) : undefined,
        priority,
        ask_earlier: true,
        earlier_visit: resultsVisit && closeEarlier === resultsVisit.id ? "close" : undefined,
        doctor_id: doctorId || undefined,
        consulting_room: room || undefined,
        consultation_specialty: specialty === "auto" ? undefined : specialty,
        visit_kind: visitKind === "auto" ? undefined : visitKind,
        visit_purpose: purposeCode,
        no_registration: leftOff > 0 || undefined,
        service_ids: deskServiceIds.length ? deskServiceIds : undefined,
        extra_charges: validExtras.length ? validExtras.map((x) => ({ kind: x.kind, description: x.description.trim(), amount: Number(x.amount) })) : undefined,
      }),
    onSuccess: (data) => {
      if (data?.earlier_visit) {      // opened on another computer meanwhile: the question shows above
        void qc.invalidateQueries({ queryKey: ["fd-active-encounter-check"] });
        toast({ title: "An earlier visit is still open", description: "Continue it, or close it and start a new visit." });
        return;
      }
      const enc = data?.encounter ?? data;
      setCloseEarlier(null);
      void qc.invalidateQueries({ queryKey: ["results-returns"] });
      setShowForm(false);
      void qc.invalidateQueries({ queryKey: ["fd-kpis"] });
      void qc.invalidateQueries({ queryKey: ["fd-dept-queue"] });
      if (data?.already_active && data?.bill?.bill) {
        toast({ title: `Added to their visit ${enc?.queue_number ?? ""}`.trim(), description: `Bill ${data.bill.bill.bill_number} is with the cashier. No new ticket is needed.` });
        void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
        return;
      }
      if (data?.already_active) {
        toast({
          title: "Patient already on the queue",
          description: `${enc?.queue_number ?? "Their encounter"} is still active (${String(enc?.status ?? "").replace(/_/g, " ")}) — no new ticket was issued.`,
          variant: "destructive",
        });
        return;
      }
      setIssuedTicket({ queue_number: enc?.queue_number, encounter: enc, bill: data?.bill });
      if (payerType === "private" && onTab !== monthly) {
        setSelectedPatient({ ...selectedPatient, monthly_billing: onTab });
        void qc.invalidateQueries({ queryKey: ["monthly-accounts"] });
      }
      void qc.invalidateQueries({ queryKey: ["doctors-today"] });
      toast({ title: "Encounter registered", description: `Ticket ${enc?.queue_number ?? enc?.id} issued` });
    },
    onError: (e: any) =>
      toast({ title: "Registration failed", description: e.message, variant: "destructive" }),
  });

  const resetAll = () => {
    setSearchQuery("");
    setDebouncedQ("");
    setSelectedPatient(null);
    setShowForm(false);
    setIssuedTicket(null);
    setForm({ department: "OPD", encounter_type: "outpatient", chief_complaint: "" });
    setPriority("normal");
    setDoctorId("");
    setRoom("");
    setSpecialty("auto");
    setVisitKind("auto");
    setPurposeCode("consultation");
    setExtras([]);
  };

  return (
    <motion.div className="flex flex-col gap-6" {...motionTransitions.fadeInUp}>
      {adding && selectedPatient && <ServiceWalkIn open initialClient={selectedPatient} onClose={() => setAdding(false)} />}
      {payerOpen && selectedPatient && <ChangePayerDialog mrn={selectedPatient.mrn} name={`${selectedPatient.first_name ?? ""} ${selectedPatient.last_name ?? ""}`.trim()}
        current={monthly ? "Monthly billing" : primaryPolicy?.hmo_name} start={monthly || primaryPolicy ? "hmo" : "monthly"}
        onClose={(_ok, r) => { setPayerOpen(false); if (r) { setSelectedPatient({ ...selectedPatient, monthly_billing: !!r.monthly_billing, hmo_provider: null });
          setPayerType(r.payer === "Private" || r.monthly_billing ? "private" : "hmo"); } }} />}
      <PageHeader icon={ConciergeBell} title="Front Desk"
        subtitle="Find the patient, check them in to the right doctor and room, and answer pharmacy's approval requests"
        actions={<>
          <EmergencyButton />
          <ShowMeHow only={["find-register-patient"]} />
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate("/hospital/patients", { state: { fromFrontDesk: true } })}><UserPlus className="h-3.5 w-3.5" />New patient</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate("/hospital/display")}><Activity className="h-3.5 w-3.5" />Display board</Button>
          <Button variant="outline" size="sm" className="gap-1.5" data-tour-id="frontdesk-complaint" onClick={() => setComplaintOpen(true)}><MessageSquareWarning className="h-3.5 w-3.5" />Log a complaint</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => { void refetchKpi(); void doctorsQ.refetch(); void approvalsQ.refetch(); }}><RefreshCw className="h-3.5 w-3.5" />Refresh</Button>
        </>} />
      <LogComplaintDialog open={complaintOpen} onClose={() => setComplaintOpen(false)} />

      <KpiStrip items={[
        { label: "Waiting now", value: kpis.patients_waiting ?? "—", icon: Users, sub: "before the doctor (same count as Queue & Flow)",
          onClick: () => navigate("/hospital/queue?status=waiting") },
        { label: "With a doctor", value: kpis.active_consultations ?? "—", icon: Activity, sub: "in consultation now",
          onClick: () => navigate("/hospital/queue?status=consulting") },
        { label: "Average wait to triage", value: kpis.avg_wait_minutes ? `${kpis.avg_wait_minutes} min` : "none yet", icon: Clock,
          tone: (kpis.avg_wait_minutes ?? 0) > 60 ? "danger" : (kpis.avg_wait_minutes ?? 0) > 30 ? "warning" : "default", sub: "today" },
        { label: "Doctors on seat", value: doctorsQ.data?.on_seat ?? 0, icon: Stethoscope,
          tone: approvalsWaiting ? "warning" : "default",
          sub: `${approvalsWaiting} pharmacy approval${approvalsWaiting === 1 ? "" : "s"} waiting` },
      ]} />

      <div className="grid gap-6 lg:grid-cols-5">
        {/* ─── LEFT PANEL: Search + Registration ─────────────────────────── */}
        <div className="min-w-0 space-y-4 lg:col-span-3">

          {/* Search bar */}
          <Card>
            <CardContent className="pt-5">
              <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Search Patient
              </Label>
              <div className="relative mt-2">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  data-tour-id="frontdesk-search"
                  className="pl-9"
                  placeholder="Name, MRN, or phone…"
                  value={searchQuery}
                  onChange={e => handleSearchChange(e.target.value)}
                  autoFocus
                />
                {searching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />}
              </div>

              {/* Search results */}
              {debouncedQ.length >= 2 && (
                <div className="mt-3 space-y-2 max-h-72 overflow-y-auto pr-1">
                  {patients.length === 0 && !searching && (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No patients found.{" "}
                      <button className="text-primary underline" onClick={() => navigate("/hospital/patients", { state: { fromFrontDesk: true } })}>
                        Register new patient →
                      </button>
                    </p>
                  )}
                  {patients.map((p: any) => (
                    <button
                      key={p.id}
                      className={cn(
                        "w-full text-left rounded-lg border px-4 py-3 transition-colors hover:bg-muted/40",
                        selectedPatient?.id === p.id ? "border-primary bg-primary/5" : "border-border"
                      )}
                      onClick={() => handleSelectPatient(p)}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="font-medium text-sm">{p.first_name} {p.middle_name} {p.last_name}</p>
                          <p className="text-xs text-muted-foreground">
                            MRN: <Mrn v={p.mrn} /> · {ageFromDob(p.date_of_birth)} · {p.gender ?? "—"} · {p.phone ?? "—"}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {p.monthly_billing && <MonthlyTag />}
                          {p.hmo_provider && (
                            <Badge variant="outline" className="text-xs">{p.hmo_provider}</Badge>
                          )}
                          <ChevronRight className="h-4 w-4 text-muted-foreground" />
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Selected patient + encounter form */}
          {selectedPatient && showForm && (
            <Card className="border-primary/30">
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <UserCheck className="h-4 w-4 text-primary" />
                      {selectedPatient.first_name} {selectedPatient.middle_name} {selectedPatient.last_name}
                    </CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      MRN: <Mrn v={selectedPatient.mrn} /> · {ageFromDob(selectedPatient.date_of_birth)} · {selectedPatient.gender ?? "—"}
                    </p>
                    <CardNumberPrompt patient={selectedPatient} className="mt-2" />
                    <CardRenewalPrompt mrn={selectedPatient.mrn} name={`${selectedPatient.first_name} ${selectedPatient.last_name}`} privately={payerType === "private"} className="mt-2" />
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      {monthly && <MonthlyTag />}
                      <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setPayerOpen(true)}>{monthly ? "Change who pays" : "Change who pays, or put on monthly billing"}</button>
                    </div>
                    {!primaryPolicy && policies.some((x: any) => x.paused_with_hmo) && (
                      <p className="mt-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs">
                        Was on {policies.find((x: any) => x.paused_with_hmo).hmo_name}, which is no longer in use here. Ask who pays now.
                      </p>
                    )}
                    {(primaryPolicy || selectedPatient.hmo_provider) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="text-xs">
                          {primaryPolicy?.hmo_name ?? selectedPatient.hmo_provider}
                        </Badge>
                        {primaryPolicy?.membership_id && (
                          <span className="font-mono text-xs text-muted-foreground">
                            {primaryPolicy.membership_id}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-1">
                    <EmergencyButton patient={selectedPatient} />
                    <Button variant="ghost" size="sm" onClick={() => { setSelectedPatient(null); setShowForm(false); }}>
                      Change
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* part payment: what is still owed from earlier visits, shown when the patient comes back */}
                {monthly ? <MonthlyStrip patientId={selectedPatient.id} /> : <OwedBanner patientId={selectedPatient?.id} label="Balance owed from earlier visits - collect at the cashier" />}
                {resultsVisit && !activeEncounter && <EarlierVisitChoice visit={resultsVisit} closing={!mustChoose} busy={openEncounterMut.isPending}
                  onNew={() => setCloseEarlier(resultsVisit.id)} onContinued={() => { setSelectedPatient(null); setShowForm(false); }} />}
                {activeEncounter && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                    <span className="min-w-0 basis-full">This patient is already on a visit: <strong>{activeEncounter.queue_number ?? `#${activeEncounter.id}`}</strong>{" "}
                      ({String(activeEncounter.status).replace(/_/g, " ")}). Another test or service goes on the same visit, paid by the patient or by the HMO.
                      {["hmo", "staff"].includes(activeEncounter.payer_type) && " If the HMO does not cover it or the patient would rather pay, do not register them again: press Pay privately for this visit."}</span>
                    <Button size="sm" onClick={() => setAdding(true)}>Add a test or service</Button>
                    <Button size="sm" variant="outline" className="bg-card" onClick={() => setSending(true)}>Send to another clinic</Button>
                    {/* the HMO does not cover it, or the patient would rather pay: switch this visit, never register again (client, 22 Dec 2026) */}
                    <VisitPayerSwitch encounterId={activeEncounter.id} payerType={activeEncounter.payer_type ?? (primaryPolicy ? "hmo" : "private")} hasHmo={!!primaryPolicy}
                      className="h-9 text-sm" onDone={() => void qc.invalidateQueries({ queryKey: ["fd-active-encounter-check"] })} />
                  </div>
                )}
                {sending && activeEncounter && <SendToClinicDialog visit={{ ...activeEncounter, patient_name: selectedPatient?.full_name ?? ([selectedPatient?.first_name, selectedPatient?.last_name].filter(Boolean).join(" ") || null) }}
                  onClose={() => setSending(false)} onSent={() => { setSelectedPatient(null); setShowForm(false); }} />}
                {/* What the patient came for - decides the bill (items 2.2 / 2.3). */}
                <div className="space-y-1.5">
                  <Label data-tour-id="frontdesk-visit-type">Visit type</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {/* Antenatal is two visits with two prices, so it is two choices (client, 19 Dec 2026) */}
                    {purposes.flatMap((p) => p.code === "antenatal"
                      ? [{ ...p, key: "anc1", kind: "initial", label: `${p.label}: first visit` }, { ...p, key: "anc2", kind: "follow_up", label: `${p.label}: follow-up` }]
                      : [{ ...p, key: p.code, kind: "auto" }]).map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        title={p.description ?? undefined}
                        onClick={() => choosePurpose(p.code, p.kind)}
                        className={cn(
                          "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                          purposeCode === p.code && (p.code !== "antenatal" || visitKind === p.kind)
                            ? "border-primary bg-primary text-primary-foreground shadow-sm"
                            : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10",
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  {purpose?.description && <p className="text-xs text-muted-foreground">{purpose.description}</p>}
                  {!!purpose?.desk_service_ids?.length && (
                    <div className="space-y-1 rounded-md border border-dashed p-2">
                      <p className="text-xs font-medium">{purposeCode === "dressing" ? "Which dressing?" : "Which procedure?"}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {(purpose.services ?? []).map((s) => {
                          const on = deskServiceIds.includes(Number(s.id));
                          return (
                            <button key={s.id} type="button"
                              onClick={() => setDeskServiceIds((ids) => on ? ids.filter((x) => x !== Number(s.id)) : [...ids, Number(s.id)])}
                              className={cn("rounded-md border px-2.5 py-1 text-xs transition-colors",
                                on ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
                              {s.name} · {Number(s.base_price) ? `₦${Number(s.base_price).toLocaleString()}` : "no price"}
                            </button>
                          );
                        })}
                      </div>
                      {deskServiceIds.length === 0 && <p className="text-xs text-amber-700">Pick what the patient came for.</p>}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <Label>Department</Label>
                    <Select value={form.department} onValueChange={v => setForm(f => ({ ...f, department: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {DEPARTMENTS.map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>Care setting</Label>
                    <Select value={form.encounter_type} onValueChange={v => setForm(f => ({ ...f, encounter_type: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {ENCOUNTER_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <CareSettingWarning value={form.encounter_type} />
                  </div>
                </div>

                {/* Payer — private or HMO, decided here so the queue row, the
                    bill and the coverage check all agree from the start. */}
                <div className="space-y-1.5">
                  <Label>Payer</Label>
                  <div className="flex flex-wrap gap-2">
                    {(["private", "monthly", "hmo", "staff"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        aria-pressed={(thisOnTab ? "monthly" : payerType) === t}
                        onClick={() => { setPayerType(t === "monthly" ? "private" : t); setOnTab(t === "monthly"); }}
                        title={t === "monthly" ? "Nothing is paid today: the visit goes on a running tab, billed once at the end of the month" : t === "staff" ? brand("Royan, Placeware or Scancare staff - billed to the staff scheme, not paid at the till") : undefined}
                        className={cn(
                          "flex-1 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                          (thisOnTab ? "monthly" : payerType) === t
                            ? "border-primary bg-primary text-primary-foreground shadow-sm"
                            : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10",
                        )}
                      >
                        {t === "monthly" ? "Monthly billing" : t === "hmo" ? "HMO / Insurance" : t === "staff" ? "Company staff (RHS)" : "Private"}
                      </button>
                    ))}
                  </div>

                  {thisOnTab && !monthly && (
                    <p className="text-xs text-muted-foreground">Nothing is paid today. Registering this visit puts the patient on monthly billing: every visit goes on their tab, and the cashier makes one bill at the end of the month.</p>
                  )}
                  {payerType === "private" && !onTab && monthly && (
                    <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Registering this visit as Private takes the patient off monthly billing. What is on their tab goes to the cashier to collect.</p>
                  )}

                  {payerType === "staff" && (
                    <div className="mt-2 space-y-1.5 rounded-md border bg-muted/30 p-2.5">
                      <Label className="text-xs">Which staff?</Label>
                      <Segmented label="Which staff" value={staffSchemeId || String(staffSchemes[0]?.id ?? "")} onChange={setStaffSchemeId}
                        options={staffSchemes.map((s) => ({ value: String(s.id), label: s.name.charAt(0) + s.name.slice(1).toLowerCase() }))} />
                      <Label className="text-xs">Staff / membership number (optional)</Label>
                      <Input
                        value={membershipId}
                        onChange={(e) => setMembershipId(e.target.value)}
                        placeholder="e.g. staff number"
                        className="h-8 font-mono text-xs"
                      />
                      <p className="text-xs text-muted-foreground">
                        {policyIsStaffScheme
                          ? "This patient is on a staff scheme - filled from their record."
                          : "Billed at the staff scheme's prices and claimed against the scheme - nothing is paid at the till."}
                      </p>
                    </div>
                  )}

                  {payerType === "hmo" && (
                    <div className="mt-2 space-y-1.5 rounded-md border bg-muted/30 p-2.5">
                      {primaryPolicy ? (
                        <>
                          <div className="flex items-center gap-2">
                            <Badge variant="outline" className="text-xs">
                              {primaryPolicy.hmo_name ?? "HMO"}
                            </Badge>
                            <Button type="button" size="sm" variant="outline" className="ml-auto h-7 text-xs" onClick={() => setPayerOpen(true)}>Change HMO</Button>
                            {primaryPolicy.plan_name && (
                              <span className="text-xs text-muted-foreground">{primaryPolicy.plan_name}</span>
                            )}
                          </div>
                          <Label className="text-xs">Membership number</Label>
                          <Input
                            value={membershipId}
                            onChange={(e) => setMembershipId(e.target.value)}
                            className="h-8 font-mono text-xs"
                          />
                          <p className="text-xs text-muted-foreground">
                            Filled from the patient record. Correct it here if the card differs.
                          </p>
                          <HmoCover patientId={selectedPatient!.id} className="bg-background" />
                        </>
                      ) : (
                        <>
                          <Label className="text-xs">Membership number</Label>
                          <Input
                            value={membershipId}
                            onChange={(e) => setMembershipId(e.target.value)}
                            placeholder="Enter from the patient's card"
                            className="h-8 font-mono text-xs"
                          />
                          <p className="text-xs text-amber-600 dark:text-amber-500">
                            No HMO on file for this patient. Choose it so the visit is billed at that HMO's prices.
                          </p>
                          <Button type="button" size="sm" className="h-8 text-xs" onClick={() => setPayerOpen(true)}>Choose the HMO</Button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label>Doctor <span className="font-normal text-muted-foreground">(optional - their consulting room today comes with them)</span></Label>
                  <div data-tour-id="frontdesk-doctor">
                    <DoctorPicker value={doctorId} onChange={(d) => { setDoctorId(d?.id ?? ""); setRoom(d?.room ?? ""); }} />
                  </div>
                  {doctorId && (
                    <div className="flex items-center gap-2">
                      <Label className="shrink-0 text-xs">Consulting room</Label>
                      <Select value={room || "none"} onValueChange={(v) => setRoom(v === "none" ? "" : v)}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">No room yet</SelectItem>
                          {Array.from(new Set([...(room ? [room] : []), ...CONSULTING_ROOMS])).map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <Label>Priority</Label>
                  <div className="flex gap-2">
                    {PRIORITIES.map(p => (
                      <button
                        key={p.value}
                        onClick={() => setPriority(p.value)}
                        className={cn(
                          "flex-1 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                          priority === p.value
                            ? "border-primary bg-primary/10 " + p.color
                            : "border-border text-muted-foreground hover:bg-muted/40"
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* What the patient pays before seeing the doctor (pre-filled; the specialty / visit type can be changed). */}
                <div className="space-y-2 rounded-md border bg-muted/30 p-3">
                  {(purpose?.charge_consultation ?? true) && <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Consultation</Label>
                      <SearchSelect label="Consultation" className="h-8 text-xs" value={specialty} searchPlaceholder="Search, e.g. physician, circumcision"
                        onChange={(v) => {      // a procedure or dressing found here: the visit becomes that kind, with it picked
                          const m = /^do:([^:]+):(\d+)$/.exec(v);
                          if (!m) return setSpecialty(v);
                          choosePurpose(m[1]);
                          setDeskServiceIds([Number(m[2])]);
                        }}
                        options={[
                          { value: "auto", label: `From the doctor / clinic${quote?.consultation?.specialty ? ` (${quote.consultation.specialty})` : ""}` },
                          ...(tariffsQ.data?.tariffs ?? []).filter((t: any) => t.is_active !== false).map((t: any) => ({
                            value: t.specialty, label: t.specialty, also: `${t.initial_name ?? ""} ${t.follow_up_name ?? ""}`,
                            note: Number(t.initial_price) ? `₦${Number(t.initial_price).toLocaleString()}` : "no price yet",
                          })),
                          ...purposes.filter((p) => p.desk_service_ids?.length).flatMap((p) => (p.services ?? []).map((s) => ({
                            value: `do:${p.code}:${s.id}`, label: s.name, also: p.label, note: Number(s.base_price) ? `₦${Number(s.base_price).toLocaleString()}` : "no price yet",
                          }))),
                        ]} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Visit</Label>
                      <Select value={visitKind} onValueChange={setVisitKind}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="auto">Automatic{quote?.consultation?.kind ? ` (${String(quote.consultation.kind).replace(/_/g, " ")})` : ""}</SelectItem>
                          <SelectItem value="initial">First visit</SelectItem>
                          <SelectItem value="follow_up">Follow-up</SelectItem>
                          <SelectItem value="review">Review</SelectItem>
                          <SelectItem value="other">Other visit (no charge)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>}
                  {purpose?.needs_specialty && specialty === "auto" && (
                    <p className="text-xs text-amber-600">Choose the specialist clinic above - its own fee applies.</p>
                  )}
                  {/* The vaccines due come chosen; the desk changes them when the child came for another (client, 19 Dec 2026) */}
                  {purposeCode === "immunisation" && quote && (() => {
                    const all: any[] = purpose?.services ?? [];
                    const ids: number[] = deskServiceIds.length ? deskServiceIds
                      : Array.from(new Set((quote.lines ?? []).filter((l: any) => l.source === "vaccine_due" && l.service_id).map((l: any) => Number(l.service_id))));
                    return (
                      <div className="space-y-1.5">
                        <Label className="text-xs">Vaccines today</Label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ids.map((id) => (
                            <span key={id} className="inline-flex items-center gap-1 rounded-md border bg-card px-2 py-1 text-xs font-medium">
                              {all.find((s) => Number(s.id) === id)?.name ?? "Vaccine"}
                              {ids.length > 1 && <button type="button" aria-label="Take this vaccine off" className="px-0.5 text-muted-foreground hover:text-destructive" onClick={() => setDeskServiceIds(ids.filter((x) => x !== id))}>✕</button>}
                            </span>
                          ))}
                          <SearchSelect label="Add a vaccine" className="h-8 w-56 text-xs" value="" searchPlaceholder="Search, e.g. rotavirus, flu"
                            onChange={(v) => v && setDeskServiceIds([...ids.filter((x) => x !== Number(v)), Number(v)])}
                            options={[{ value: "", label: "Add a vaccine" }, ...all.filter((s) => !ids.includes(Number(s.id))).map((s) => ({ value: String(s.id), label: s.name, note: Number(s.base_price) ? `₦${Number(s.base_price).toLocaleString()}` : "no price yet" }))]} />
                          {deskServiceIds.length > 0 && <Button type="button" size="sm" variant="link" className="h-7 px-1 text-xs" onClick={() => setDeskServiceIds([])}>Back to what is due</Button>}
                        </div>
                      </div>
                    );
                  })()}
                  {quoteQ.isLoading ? <p className="text-xs text-muted-foreground">Working out the fee…</p> : quote && (
                    <div className="space-y-0.5 text-xs">
                      {(quote.lines ?? []).map((l: any, i: number) => (
                        <div key={i} className={cn("flex justify-between", noReg && l.source === "registration" && "text-muted-foreground line-through")}>
                          <span>{l.description}{l.source === "registration" ? " (new patient)" : ""}<CompanyTag code={l.entity}>{(n) => ` · ${n} bill`}</CompanyTag>{l.not_covered ? " · not covered, the patient pays" : ""}</span>
                          <span>₦{Number(l.amount).toLocaleString()}</span>
                        </div>
                      ))}
                      {extras.filter((x) => x.description.trim() && Number(x.amount) > 0).map((x, i) => (
                        <div key={`x${i}`} className="flex justify-between">
                          <span>{x.kind === "visiting_consultant" ? "Visiting consultant" : "Outside procedure"}: {x.description}</span>
                          <span>₦{Number(x.amount).toLocaleString()}</span>
                        </div>
                      ))}
                      {(quote.lines ?? []).length === 0 && extrasTotal === 0 && (
                        <p className="text-muted-foreground">
                          {purposeCode === "lab" ? "Nothing to pay at the desk - the lab adds the tests and the patient pays for those."
                            : purposeCode === "scan" ? brand("Nothing to pay at the desk - ScanCare adds the scans and bills them.")
                            : purposeCode === "immunisation" ? "No vaccine is due by the schedule. The patient tells the cashier which vaccine they came for and pays there."
                            : "Nothing to pay at the desk yet."}
                        </p>
                      )}
                      <div className="flex justify-between border-t pt-1 text-sm font-semibold"><span>{payerType !== "private" ? "Bill for this visit" : onTab ? "Goes on the monthly bill" : "To pay at the cashier"}</span><span>₦{(Number(quote.total ?? 0) - leftOff + extrasTotal).toLocaleString()}</span></div>
                      {regFee > 0 && <NoRegistrationTick amount={regFee} checked={noReg} onChange={setNoReg} />}
                      {payerType === "hmo" && <p className="text-muted-foreground">HMO patient: the bill goes to the HMO for what the plan covers.</p>}
                      {payerType === "staff" && <p className="text-muted-foreground">RHS (staff): the bill goes to the staff scheme at its own prices.</p>}
                      {purposeCode === "immunisation" && (quote.lines ?? []).some((l: any) => l.source === "vaccine_due") && <p className="text-muted-foreground">These are the vaccines due now. {payerType === "private" && !onTab ? "The patient pays at the cashier, then goes to the nurse." : "The patient goes straight to the nurse."} If they came for another vaccine, they tell the cashier, who changes the bill.</p>}
                      {quote.consultation?.doctor_fee && <p className="text-muted-foreground">The doctor's own consultation fee.</p>}
                    </div>
                  )}

                  {/* Item 2.4: a visiting consultant's fee or a procedure by an outside team, typed in with its price. */}
                  <div className="space-y-1.5 border-t pt-2">
                    {extras.map((x, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <select className="h-8 rounded-md border bg-background px-1.5 text-xs" value={x.kind}
                          onChange={(e) => setExtras((xs) => xs.map((y, j) => (j === i ? { ...y, kind: e.target.value as ExtraKind } : y)))}>
                          <option value="visiting_consultant">Visiting consultant</option>
                          <option value="outside_procedure">Outside procedure</option>
                        </select>
                        <Input className="h-8 flex-1 text-xs" placeholder={x.kind === "visiting_consultant" ? "Consultant's name and specialty" : "Procedure and who does it"}
                          value={x.description} onChange={(e) => setExtras((xs) => xs.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))} />
                        <Input className="h-8 w-28 text-xs" type="number" min={0} placeholder="₦ fee"
                          value={x.amount} onChange={(e) => setExtras((xs) => xs.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
                        <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove charge"
                          onClick={() => setExtras((xs) => xs.filter((_, j) => j !== i))}>✕</Button>
                      </div>
                    ))}
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs"
                      onClick={() => setExtras((xs) => [...xs, { kind: "visiting_consultant", description: "", amount: "" }])}>
                      + Visiting consultant or outside procedure
                    </Button>
                    {extras.length > 0 && payerType !== "private" && (
                      <p className="text-xs text-amber-600">Typed-in charges for HMO / RHS patients go on the claim - the HMO desk confirms they are covered.</p>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <Label>Chief Complaint</Label>
                  <Textarea
                    rows={2}
                    placeholder="Brief description of patient's main complaint…"
                    value={form.chief_complaint}
                    onChange={e => setForm(f => ({ ...f, chief_complaint: e.target.value }))}
                  />
                </div>

                <Button
                  data-tour-id="frontdesk-register"
                  className="w-full"
                  disabled={openEncounterMut.isPending || !!activeEncounter || mustChoose || !!missingChoice}
                  title={missingChoice ?? undefined}
                  onClick={() => openEncounterMut.mutate()}
                >
                  {openEncounterMut.isPending
                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Registering…</>
                    : activeEncounter ? "Already on the queue" : mustChoose ? "Choose above: continue the earlier visit, or start a new one" : "Register Encounter & Issue Ticket"
                  }
                </Button>
              </CardContent>
            </Card>
          )}

          {/* Ticket issued confirmation */}
          {issuedTicket && (
            <Card className="border-green-500/30 bg-green-500/5">
              <CardContent className="pt-6 text-center space-y-3">
                <div className="flex items-center justify-center gap-2 text-green-700 dark:text-green-400">
                  <Ticket className="h-5 w-5" />
                  <span className="text-sm font-medium">Ticket Issued</span>
                </div>
                <div className="text-5xl font-bold font-mono tracking-widest text-green-700 dark:text-green-400">
                  {issuedTicket.queue_number ?? String(issuedTicket.encounter?.id ?? "—")}
                </div>
                <p className="text-sm text-muted-foreground">
                  {selectedPatient?.first_name} {selectedPatient?.middle_name} {selectedPatient?.last_name} · {issuedTicket.encounter?.department}{issuedTicket.encounter?.consulting_doctor ? ` · ${issuedTicket.encounter.consulting_doctor}` : ""}{issuedTicket.encounter?.consulting_room ? ` · ${issuedTicket.encounter.consulting_room}` : ""}
                </p>
                {issuedTicket.bill?.bill && (
                  <div className="rounded-md border bg-background px-3 py-2 text-left text-sm">
                    <p className="font-medium">Bill {issuedTicket.bill.bill.bill_number} · ₦{Number(issuedTicket.bill.bill.patient_balance ?? 0).toLocaleString()} {thisOnTab ? "on the monthly tab" : "to pay"}</p>
                    <p className="text-xs text-muted-foreground">{thisOnTab ? "Monthly billing: nothing to pay today. The patient goes straight in." : issuedTicket.encounter?.encounter_type === "emergency" ? "Emergency: the doctor sees the patient first. Pay when they can." : "Send the patient to the cashier before the doctor."}</p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs"
                        onClick={() => window.open(`#/hospital/billing/${issuedTicket.bill.bill.id}/invoice`, "_blank")}>Print invoice</Button>
                      <VisitPayerSwitch encounterId={issuedTicket.encounter?.id} payerType={issuedTicket.encounter?.payer_type} hasHmo={!!primaryPolicy}
                        onDone={(r) => setIssuedTicket((t) => t && ({ ...t, encounter: { ...t.encounter, payer_type: r.payer },
                          bill: r.bills.find((b) => b.old_id === t.bill?.bill?.id)?.bill ? { ...t.bill, bill: r.bills.find((b) => b.old_id === t.bill?.bill?.id)!.bill } : t.bill }))} />
                      {registrationLine(issuedTicket.bill.items) && (
                        <TakeOffRegistration billId={issuedTicket.bill.bill.id} amount={lineAmount(registrationLine(issuedTicket.bill.items))}
                          onDone={(nb) => setIssuedTicket((t) => t && ({ ...t, bill: nb ? { ...t.bill, bill: nb, items: (t.bill.items ?? []).filter((i: any) => i.source !== "registration") } : { ...t.bill, bill: null, error: "Registration fee taken off: nothing to pay." } }))} />
                      )}
                    </div>
                  </div>
                )}
                {(issuedTicket.bill?.also ?? []).map((b: any) => b?.bill && (
                  <div key={b.bill.id} className="rounded-md border bg-background px-3 py-2 text-left text-sm">
                    <p className="font-medium">Bill {b.bill.bill_number} · ₦{Number(b.bill.patient_balance ?? 0).toLocaleString()} to pay</p>
                    <Button size="sm" variant="ghost" className="mt-1 h-7 px-2 text-xs"
                      onClick={() => window.open(`#/hospital/billing/${b.bill.id}/invoice`, "_blank")}>Print invoice</Button>
                  </div>
                ))}
                {issuedTicket.bill?.error && <p className="text-xs text-amber-600">{issuedTicket.bill.error}</p>}
                {issuedTicket.encounter?.encounter_type === "inpatient" && (
                  <p className="rounded-md border border-teal-500/40 bg-teal-500/10 p-2 text-xs text-teal-800 dark:text-teal-300">
                    Sent to the IPD queue, waiting for a bed. The nurses pick the bed (nurse dashboard or the IPD queue); the patient does not go to the OPD queue.
                  </p>
                )}
                <div className="flex gap-2 pt-2">
                  <Button variant="outline" className="flex-1" onClick={resetAll}>
                    Register Another
                  </Button>
                  <Button variant="outline" className="flex-1" onClick={() => navigate(issuedTicket.encounter?.encounter_type === "inpatient" ? "/hospital/queue?kind=ipd" : "/hospital/queue")}>
                    View Queue
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        {/* ─── RIGHT PANEL: Live Queue Status ─────────────────────────────── */}
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <div data-tour-id="frontdesk-approvals"><PharmacyApprovalsCard /></div>
          <BookedToday />
          {/* Department breakdown */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Queue by Department</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {deptQueue.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">No active patients</p>
              ) : deptQueue.slice(0, 8).map((d: any) => (
                <div key={d.department} className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground truncate max-w-[150px]">{d.department}</span>
                  <div className="flex gap-3 text-xs">
                    <span className="text-yellow-700 dark:text-yellow-400">{d.waiting} waiting</span>
                    <span className="text-blue-700 dark:text-blue-400">{d.consulting} consulting</span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <div data-tour-id="frontdesk-rooms"><RoomBoard /></div>

        </div>
      </div>

      {/* Patients waiting only on a result — kept out of the main queue so it
          reflects genuinely-new arrivals. Full width: front desk reads this as
          a worklist, not a sidebar statistic. */}
      <ResultsReturns />
      <ResultsWaitingQueue onOpenPatient={(enc) => enc.mrn && navigate(`/hospital/patients/${enc.mrn}`)} />
    </motion.div>
  );
}
