import { EditVitals, VitalsCorrected } from "@/components/nursing/EditVitals";
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useRef, useState } from "react";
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
import { Separator } from "@/components/ui/separator";
import {
  BedDouble, User, UserPlus, ExternalLink, Loader2, Wrench, ShieldCheck,
  CheckCircle2, Scissors, FlaskConical, ScanLine, Play, FileText, Plus, LogOut, Receipt,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { StayBillsElsewhere } from "@/components/billing/SplitStays";
import { Fold } from "@/components/shared/Fold";
import { NoteLine, notePreview } from "@/components/soap/NoteLine";
import { VitalsTrend } from "@/components/wards/VitalsTrend";
import { isNursingNote } from "@/lib/note-text";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { BedBadge, DetailRow, SectionLabel } from "@/components/wards/wards-shared";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { AddAnother, OrderLines, sendEach } from "@/components/shared/OrderLines";
import { MODALITY_HINTS } from "@/components/opd/OpdEncounterPanel";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { NursingWorkspacePanel } from "@/components/nursing/NursingWorkspacePanel";
import { TheatreWorkspacePanel } from "@/components/theatre/TheatreWorkspacePanel";
import { HeartPulse, NotebookPen, Activity } from "lucide-react";
import { cn } from "@/lib/utils";
import { MoveBedDialog } from "@/components/wards/MoveBedDialog";
import { Addenda, NoteActions } from "@/components/soap/NoteActions";
import { StayPrompts, StayServiceButtons } from "@/components/wards/StayServices";
import { InpatientCharges } from "@/components/wards/InpatientCharges";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { Pill, Stethoscope, BellRing, Printer } from "lucide-react";
import { PromptDoctorDialog } from "@/components/opd/PromptDoctorDialog";
import { DischargeSummaryEditor, summaryUnfinished } from "@/components/opd/DischargeSummaryEditor";
import { StayActivity } from "@/components/wards/StayActivity";
import { DrugChart } from "@/components/wards/DrugChart";
import { RunningDrugs } from "@/components/wards/RunningDrugs";
import { DischargeSteps, DischargeWarning } from "@/components/wards/DischargeSteps";
import { RequisitionDialog } from "@/components/pharmacy/RequisitionDialog";
import { cleanNoteText, printNotes } from "@/lib/note-text";
import { RemoveVisitButton } from "@/components/patient/RemoveFromRecord";

interface BedWorkspacePanelProps {
  bed: {
    id: string | number;
    ward_id: string | number;
    ward_name?: string;
    bed_number?: string;
    bed_type?: string;
    status?: string;
    current_patient_id?: string | number;
    /** Occupant's active encounter — nursing notes are written against one. */
    current_encounter_id?: number | null;
    patient_name?: string;
    patient_mrn?: string;
    admitted_at?: string;
    /** Carried over from Hope at go-live: when they really came in (admitted_at is when they were confirmed here). */
    hope_admitted_at?: string | null;
    notes?: string;
  } & Record<string, any>;
  onClose: () => void;
  /** Which page opens first: the bed and patient, or everything done on the stay. */
  initialPage?: "bed" | "drugs" | "activity";
  /** Who opened it: their actions are listed first. */
  role?: "doctor" | "nurse";
  /** Open the doctor's panel on this tab straight away (the ward round note from a doctor's list). */
  initialDoctorTab?: string;
}

function ageFromDob(dob?: string): string {
  if (!dob) return "—";
  const age = Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(age) ? "—" : `${age}y`;
}

/**
 * royan_beds records admitted_at and no duration, so length of stay is derived.
 * A current occupant is measured to now, which is the number a ward round
 * actually asks for.
 */
function bedLengthOfStay(admitted?: string | null): string | undefined {
  if (!admitted) return undefined;
  const start = new Date(admitted).getTime();
  if (!Number.isFinite(start)) return undefined;
  const ms = Date.now() - start;
  if (ms < 0) return undefined;
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  if (days === 0) return `${hours} hour${hours === 1 ? "" : "s"}`;
  return `${days} day${days === 1 ? "" : "s"}${hours ? `, ${hours}h` : ""}`;
}

export function BedWorkspacePanel({ bed: initialBed, onClose, initialPage = "bed", role, initialDoctorTab }: BedWorkspacePanelProps) {
  const [page, setPage] = useState<"bed" | "drugs" | "activity">(initialPage);
  // Who is looking decides the buttons (urology head, 22 Dec 2026: a doctor sees the doctor's buttons, not the nurse's).
  // A doctor alone gets the doctor's view wherever the panel is opened; a nurse keeps the nurse's; anyone else sees both.
  const { roles } = useAuth();
  const has = (r: string) => (roles ?? []).some((x) => String(x).toLowerCase() === r);
  const viewer: "doctor" | "nurse" | "both" = has("admin") || (has("doctor") && has("nurse")) ? "both"
    : has("doctor") ? "doctor" : has("nurse") ? "nurse" : "both";
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();

  // Which nursing tab to open for the bed's occupant, if any.
  const [nursingTab, setNursingTab] = useState<string | null>(null);
  // Surgery: the theatre case to open in its workspace, and the inline "book a case" form.
  const [surgeryCase, setSurgeryCase] = useState<any | null>(null);
  const [schedulingSurgery, setSchedulingSurgery] = useState(false);
  const [surgeryProcedure, setSurgeryProcedure] = useState("");
  const [surgeryServiceId, setSurgeryServiceId] = useState<number | undefined>();   // the priced procedure, so it reaches the bill
  const [surgeryUrgency, setSurgeryUrgency] = useState("elective");
  const [patientQuery, setPatientQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const [selectedPatient, setSelectedPatient] = useState<any | null>(null);
  const [selectedEncounterId, setSelectedEncounterId] = useState("none");
  const [admitNotes, setAdmitNotes] = useState("");

  const wardId = String(initialBed.ward_id);
  const bedId = String(initialBed.id);

  const { data: bedsData, isLoading } = useQuery({
    queryKey: ["beds", wardId],
    queryFn: () => api.hospital.wards.beds(wardId),
    refetchInterval: 15_000,
  });
  const beds: any[] = bedsData?.beds ?? [];
  const b: typeof initialBed = beds.find((x: any) => String(x.id) === bedId) ?? initialBed;

  function handleQueryChange(val: string) {
    setPatientQuery(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedQuery(val), 400);
  }

  const { data: searchData, isFetching: searching } = useQuery({
    queryKey: ["bed-panel-patient-search", debouncedQuery],
    queryFn: () => api.hospital.patients.search(debouncedQuery),
    enabled: !selectedPatient && debouncedQuery.length >= 2,
  });
  const searchResults: any[] = Array.isArray(searchData) ? searchData : (searchData?.patients ?? []);

  const { data: encountersData } = useQuery({
    queryKey: ["bed-panel-encounters", selectedPatient?.id],
    queryFn: () => api.hospital.queue.list({ patient_id: Number(selectedPatient.id), active_only: true }),
    enabled: !!selectedPatient,
  });
  const activeEncounters: any[] = encountersData?.encounters ?? [];

  useEffect(() => {
    if (activeEncounters.length === 1) {
      setSelectedEncounterId(String(activeEncounters[0].id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEncounters.length]);

  // Live monitoring: the occupant's latest vitals, refreshed while the panel is open.
  const { data: profileData } = useQuery({
    queryKey: ["bed-panel-profile", initialBed.patient_mrn],
    queryFn: () => api.hospital.patients.profile(initialBed.patient_mrn!),
    enabled: !!initialBed.patient_mrn && !!initialBed.current_patient_id,
    refetchInterval: 30_000,
  });
  const allVitals: any[] = profileData?.vitals ?? [];
  const latestVitals: any = allVitals[0];

  // The occupant's theatre cases — the Surgery shortcut opens the most recent, or books one.
  const { data: theatreData } = useQuery({
    queryKey: ["bed-panel-theatre", b.current_patient_id],
    queryFn: () => api.hospital.theatre.listCases({ patient_id: Number(b.current_patient_id) }),
    enabled: !!b.current_patient_id,
  });
  // a cancelled case is not one to open
  const theatreCases: any[] = (theatreData?.cases ?? []).filter((c: any) => c.status !== "cancelled");

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["beds"] });
    void qc.invalidateQueries({ queryKey: ["wards"] });
  };

  // Open (or reuse) an inpatient encounter for the occupant — this is what unblocks vitals / notes / orders / surgery,
  // which are all written against an encounter. An admitted patient usually has none until this is called.
  const startEncounterMut = useMutation({
    mutationFn: () => api.hospital.wards.ensureEncounter(wardId, bedId),
    onSuccess: (res: any) => {
      toast({ title: res?.reused ? "Encounter opened" : "Inpatient encounter started" });
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Could not start an encounter", description: e.message, variant: "destructive" }),
  });

  // An admitted patient IS in an encounter — so rather than make the ward round click a
  // separate "start encounter", open one automatically the moment the panel sees an
  // occupied bed without one. Idempotent on the backend (reuses any open encounter), and
  // guarded so it fires once per panel and only when the ward/bed ids are real integers.
  const autoEnsuredRef = useRef(false);
  useEffect(() => {
    if (
      !autoEnsuredRef.current &&
      b.current_patient_id &&
      !b.current_encounter_id &&
      /^\d+$/.test(wardId) &&
      /^\d+$/.test(bedId) &&
      !startEncounterMut.isPending
    ) {
      autoEnsuredRef.current = true;
      startEncounterMut.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.current_patient_id, b.current_encounter_id, wardId, bedId]);

  // The ward round's brief: the occupant's most recent notes, read against the open encounter.
  const { data: notesData } = useQuery({
    queryKey: ["bed-panel-notes", b.current_encounter_id],
    queryFn: () => api.hospital.queue.listNotes(String(b.current_encounter_id)),
    enabled: !!b.current_encounter_id,
    refetchInterval: 30_000,
  });
  // The list comes oldest first: newest on top, the doctors' and the nurses' kept apart.
  const rawNotes: any = notesData?.notes ?? notesData;
  const stayNotes: any[] = Array.isArray(rawNotes) ? [...rawNotes].reverse() : [];
  const doctorNotes = stayNotes.filter((n) => !isNursingNote(n));
  const nursingNotes = stayNotes.filter(isNursingNote);
  const noteGist = (n: any) => `${n.author_name ? `${n.author_name}, ` : ""}${n.created_at ? new Date(n.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}: ${cleanNoteText(notePreview(n)).split("\n")[0]}`;
  // This stay's vitals, newest first: the trend a ward round reads, not just the last set.
  const stayVitalsAll: any[] = allVitals.filter((v: any) => !b.current_encounter_id || !v.encounter_id
    || String(v.encounter_id) === String(b.current_encounter_id));
  const stayVitals: any[] = stayVitalsAll.slice(0, 6);
  const vitalsGist = (v: any) => [
    v.bp_systolic && v.bp_diastolic && `BP ${v.bp_systolic}/${v.bp_diastolic}`, v.temperature && `T ${v.temperature}°C`, v.pulse && `P ${v.pulse}`,
    v.spo2 && `SpO₂ ${v.spo2}%`, v.recorded_at && new Date(v.recorded_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
  ].filter(Boolean).join(" · ");
  // Whatever a sub-panel saved shows here (and on Activity) as soon as it closes.
  const refreshStay = () => {
    void qc.invalidateQueries({ queryKey: ["stay-activity"] });
    void qc.invalidateQueries({ queryKey: ["bed-panel-notes"] });
    void qc.invalidateQueries({ queryKey: ["bed-panel-profile"] });
    void qc.invalidateQueries({ queryKey: ["encounter-charges"] });
    void qc.invalidateQueries({ queryKey: ["stay-services"] });
    void qc.invalidateQueries({ queryKey: ["stay-drugs"] });
  };

  // Quick orders from the bedside — a lab test or a scan on the occupant's encounter.
  const [orderKind, setOrderKind] = useState<"lab" | "rad" | null>(null);
  // The doctor's side of the stay (ward-round notes, new prescriptions): the same doctor's panel as the OPD and IPD queues.
  const [doctorTab, setDoctorTab] = useState<string | null>(initialDoctorTab ?? null);
  const [promptOpen, setPromptOpen] = useState(false);   // item 4.2
  const [askPharmacy, setAskPharmacy] = useState(false);
  const [orderName, setOrderName] = useState("");
  const [orderUrgency, setOrderUrgency] = useState("routine");
  const [orderList, setOrderList] = useState<string[]>([]);
  const resetOrder = () => { setOrderKind(null); setOrderList([]); setOrderName(""); setOrderUrgency("routine"); };

  const placeOrderMut = useMutation({
    mutationFn: () => {
      const eid = Number(b.current_encounter_id);
      const pid = Number(b.current_patient_id);
      const last = orderName.trim();
      return sendEach(last ? [...orderList, last] : orderList, (name) => orderKind === "lab"
        ? api.hospital.lab.placeOrder({ patient_id: pid, encounter_id: eid, test_name: name, urgency: orderUrgency })
        : api.hospital.radiology.createOrder({ patient_id: pid, encounter_id: eid, test_name: name, urgency: orderUrgency,
            modality: MODALITY_HINTS.find(([, re]) => re.test(name.toUpperCase()))?.[0] ?? "other" }));
    },
    onSuccess: (r) => {
      const what = orderKind === "lab" ? "lab test" : "scan";
      if (r.sent.length) toast({ title: `${r.sent.length} ${what}${r.sent.length === 1 ? "" : "s"} ordered` });
      if (r.failed.length) {
        setOrderList(r.failed); setOrderName("");
        toast({ title: `${r.failed.length} not sent, still on the list`, description: Array.from(new Set(r.reasons)).join("; "), variant: "destructive" });
      } else resetOrder();
      refreshStay();
    },
  });

  const scheduleSurgeryMut = useMutation({
    mutationFn: () => api.hospital.theatre.scheduleCase({
      // the bed as it is now: the visit may have been opened after this panel was
      encounter_id: Number(b.current_encounter_id),
      patient_id: Number(b.current_patient_id),
      procedure_name: surgeryProcedure.trim(),
      service_id: surgeryServiceId,
      urgency: surgeryUrgency,
    }),
    onSuccess: (res: any) => {
      toast({ title: "Surgery booked", description: "Theatre can see it, and it is on the patient's running bill." });
      setSchedulingSurgery(false);
      setSurgeryProcedure("");
      setSurgeryServiceId(undefined);
      setSurgeryUrgency("elective");
      void qc.invalidateQueries({ queryKey: ["bed-panel-theatre"] });
      void qc.invalidateQueries({ queryKey: ["theatre-cases"] });
      refreshStay();
      // Open the new case straight away on its pre-op checklist, the next thing to do.
      if (res?.case) setSurgeryCase({ ...res.case, openOn: "preop" });
    },
    onError: (e: any) => toast({ title: "Could not book surgery", description: e.message, variant: "destructive" }),
  });

  const admitMut = useMutation({
    mutationFn: () => api.hospital.wards.admitBed(wardId, bedId, {
      patient_id: Number(selectedPatient.id),
      encounter_id: selectedEncounterId !== "none" ? Number(selectedEncounterId) : undefined,
      notes: admitNotes || undefined,
    }),
    onSuccess: () => {
      toast({ title: "Patient admitted to bed" });
      setSelectedPatient(null);
      setPatientQuery("");
      setDebouncedQuery("");
      setSelectedEncounterId("none");
      setAdmitNotes("");
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Admission failed", description: e.message, variant: "destructive" }),
  });

  // Discharge = end of stay: it closes the encounter AND frees the bed in one action.
  const [showDischarge, setShowDischarge] = useState(false);
  const [dischargeSummary, setDischargeSummary] = useState("");
  const freeMut = useMutation({
    mutationFn: () => api.hospital.wards.freeBed(wardId, bedId,
      dischargeSummary.trim() ? { discharge_summary: dischargeSummary.trim() } : undefined),
    onSuccess: (res: any) => {
      toast({ title: "Patient discharged", description: res?.owed > 0 ? `Bed freed. ₦${Number(res.owed).toLocaleString("en-NG", { minimumFractionDigits: 2 })} is still owed: the patient stays on Awaiting payment until they pay at the cashier.` : "Encounter closed and bed freed." });
      void qc.invalidateQueries({ queryKey: ["wards-awaiting-payment"] });
      setShowDischarge(false);
      setDischargeSummary("");
      invalidateAll();
      onClose();
    },
    onError: (e: any) => {
      // the stay is billed at this point even when the discharge waits for the payment
      void qc.invalidateQueries({ queryKey: ["encounter-charges"] });
      toast({ title: "Not discharged yet", description: e.message, variant: "destructive" });
    },
  });

  const statusMut = useMutation({
    mutationFn: (status: string) => api.hospital.wards.updateBedStatus(wardId, bedId, { status }),
    onSuccess: (_res, status) => { toast({ title: `Bed marked ${status}` }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const status = b.status ?? "available";
  const stayLength = bedLengthOfStay(b.hope_admitted_at ?? b.admitted_at);
  const canFree            = status === "occupied";
  const canMarkReserved    = status === "available";
  const canMarkMaintenance = status === "available" || status === "reserved";
  const canMarkAvailable   = status === "reserved" || status === "maintenance";

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.default, "overflow-y-auto p-0 flex flex-col")} side="right">
        <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
              <BedDouble className="h-5 w-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2">
                <SheetTitle className="text-lg leading-tight">Bed {b.bed_number ?? bedId}</SheetTitle>
                <ShowMeHow guide="panel:bed" className="h-7 gap-1 px-2 text-xs text-primary" />
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <span className="text-xs text-muted-foreground">{b.ward_name ?? initialBed.ward_name ?? `Ward ${wardId}`}</span>
                <Badge variant="outline" className="text-xs capitalize">{b.bed_type ?? "standard"}</Badge>
                <BedBadge status={status} />
              </div>
            </div>
          </div>
          {b.current_patient_id && b.current_encounter_id && (
            <div className="mt-3 grid grid-cols-3 gap-1 rounded-md bg-muted p-1" role="tablist">
              {([["bed", viewer === "doctor" ? "Patient" : "Bed & patient", BedDouble], ["drugs", "Drug chart", Pill], ["activity", "Activity", Activity]] as const).map(([k, label, Icon]) => (
                <button key={k} type="button" role="tab" aria-selected={page === k} onClick={() => setPage(k)}
                  className={cn("flex items-center justify-center gap-1.5 rounded px-2 py-2 text-sm font-semibold transition-colors",
                    page === k ? "bg-primary text-primary-foreground shadow" : "text-foreground/80 hover:bg-card hover:text-foreground")}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>
          )}
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {page === "drugs" && b.current_encounter_id ? (
            <DrugChart encounterId={b.current_encounter_id} />
          ) : page === "activity" && b.current_encounter_id ? (
            <StayActivity encounterId={b.current_encounter_id} patientMrn={b.patient_mrn} />
          ) : isLoading && !bedsData ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              {/* Billing prompts are for the nurses and the desk, not the doctor's ward round. */}
              {b.current_encounter_id && viewer !== "doctor" && <StayPrompts encounterId={b.current_encounter_id} />}
              {!b.current_patient_id && (
              <section>
                <SectionLabel icon={<BedDouble className="h-3.5 w-3.5" />} label="Bed Detail" />
                <DetailRow label="Type"      value={b.bed_type} />
                <DetailRow label="Status"    value={status} />
                <DetailRow label="Admitted"  value={b.admitted_at ? new Date(b.hope_admitted_at ?? b.admitted_at).toLocaleString() : undefined} />
                <DetailRow label="Notes"     value={b.notes} />
              </section>
              )}
              {b.current_patient_id && (
                <>
                  {/* Who, where and how long, in two lines (urology head, 22 Dec 2026: "trim it... present the information better") */}
                  <div className="rounded-lg border bg-card px-3 py-2.5" data-tour-id="bed-patient">
                    <p className="text-base font-semibold leading-tight">{b.patient_name ?? "—"}</p>
                    <p className="text-xs text-foreground/80">
                      {b.patient_mrn && <Mrn v={b.patient_mrn} />}
                      {`${b.patient_mrn ? " · " : ""}${b.ward_name ?? initialBed.ward_name ?? "Ward"} · bed ${b.bed_number ?? bedId}`}
                      {stayLength ? ` · ${stayLength} on the ward` : ""}
                      {b.admitted_at ? ` · admitted ${new Date(b.hope_admitted_at ?? b.admitted_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}
                    </p>
                  </div>
                    {!b.current_encounter_id && (
                      <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5">
                        {startEncounterMut.isError ? (
                          <>
                            <p className="text-xs text-amber-700 dark:text-amber-400">
                              Couldn't open this inpatient's encounter automatically. Try again to record vitals, notes and orders.
                            </p>
                            <Button size="sm" className="mt-2 gap-1.5" disabled={startEncounterMut.isPending}
                              onClick={() => startEncounterMut.mutate()}>
                              {startEncounterMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                              Retry
                            </Button>
                          </>
                        ) : (
                          <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Opening the inpatient encounter…
                          </p>
                        )}
                      </div>
                    )}
                    {/* The doctor's and the nurse's actions, each in its own row; whoever
                        opened the panel sees theirs first. */}
                    {(() => {
                      const off = !b.current_encounter_id;
                      const doctorRow = (
                        <div key="doctor" className="rounded-md border border-blue-500/30 bg-blue-500/5 p-2">
                          <p className="mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-400">
                            <Stethoscope className="h-3 w-3" /> Doctor
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            <Button size="sm" className="h-8 gap-1.5 bg-blue-600 text-white hover:bg-blue-700" disabled={off} onClick={() => setDoctorTab("notes")}>
                              <Stethoscope className="h-3.5 w-3.5" /> Ward round note
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => setDoctorTab("prescribe")}>
                              <Pill className="h-3.5 w-3.5" /> Prescribe
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => { setOrderKind("lab"); setOrderName(""); }}>
                              <FlaskConical className="h-3.5 w-3.5" /> Order lab
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => { setOrderKind("rad"); setOrderName(""); }}>
                              <ScanLine className="h-3.5 w-3.5" /> Order scan
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => setDoctorTab("results")}>
                              <FlaskConical className="h-3.5 w-3.5" /> Results
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => setSchedulingSurgery((v) => !v)}>
                              <Scissors className="h-3.5 w-3.5" /> Surgery
                              {theatreCases.length > 0 && <Badge variant="secondary" className="ml-0.5 h-4 px-1 text-xs">{theatreCases.length}</Badge>}
                            </Button>
                            <StayServiceButtons encounterId={b.current_encounter_id} kinds={["specialist"]} />
                          </div>
                        </div>
                      );
                      const nurseRow = (
                        <div key="nurse" className="rounded-md border border-rose-500/30 bg-rose-500/5 p-2">
                          <p className="mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-400">
                            <HeartPulse className="h-3 w-3" /> Nurse
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            <Button size="sm" className="h-8 gap-1.5 bg-teal-600 text-white hover:bg-teal-700" disabled={off} onClick={() => setNursingTab("vitals")}>
                              <Activity className="h-3.5 w-3.5" /> Record vitals
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => setNursingTab("notes")}>
                              <NotebookPen className="h-3.5 w-3.5" /> Nursing note
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={off} onClick={() => setNursingTab("detail")}>
                              <HeartPulse className="h-3.5 w-3.5" /> Nursing record
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5 border-amber-400 text-amber-700" disabled={off} onClick={() => setPromptOpen(true)}>
                              <BellRing className="h-3.5 w-3.5" /> Prompt doctor
                            </Button>
                            <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setAskPharmacy(true)}>
                              <Pill className="h-3.5 w-3.5" /> Ask the pharmacy
                            </Button>
                            {/* A nurse sees no doctor's row, so the specialist's visit (a line on the bill) is here for them. */}
                            <StayServiceButtons encounterId={b.current_encounter_id} kinds={viewer === "nurse" ? ["oxygen", "specialist", "meals", "service"] : ["oxygen", "meals", "service"]} />
                          </div>
                        </div>
                      );
                      return (
                        <div className="space-y-2">
                          {/* Doctors see the doctor's buttons only, nurses the nurse's only; an admin or someone who is both sees both. */}
                          {viewer === "doctor" ? doctorRow : viewer === "nurse" ? nurseRow : role === "nurse" ? [nurseRow, doctorRow] : [doctorRow, nurseRow]}
                        </div>
                      );
                    })()}
                    {orderKind && b.current_encounter_id && (
                      <div className="mt-3 space-y-2 rounded-md border p-3">
                        <p className="text-xs font-medium">{orderKind === "lab" ? "Order lab tests" : "Order scans"}</p>
                        <CatalogCombobox
                          value={orderName}
                          onChange={setOrderName}
                          queryKey={orderKind === "lab" ? "bed-lab-catalog" : "bed-rad-catalog"}
                          fetcher={(query) => orderKind === "lab" ? api.hospital.lab.searchCatalog(query) : api.hospital.clinical.searchRadiologyCatalog(query)}
                          mapResults={(d) => {
                            const rows = d?.tests ?? d?.results ?? d?.catalog ?? d?.studies ?? (Array.isArray(d) ? d : []);
                            return rows.map((t: any) => ({ id: t.id ?? t.name, label: t.name ?? t.test_name ?? t.label ?? String(t), sublabel: t.category ?? t.modality }));
                          }}
                          placeholder={orderKind === "lab" ? "Search tests…" : "Search studies…"}
                        />
                        <Select value={orderUrgency} onValueChange={setOrderUrgency}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {["routine", "urgent", "stat"].map((u) => (
                              <SelectItem key={u} value={u} className="capitalize">{u}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <AddAnother label={orderKind === "lab" ? "Add another test" : "Add another scan"} disabled={!orderName.trim() || placeOrderMut.isPending}
                          onClick={() => { setOrderList((l) => [...l, orderName.trim()]); setOrderName(""); }} />
                        <OrderLines title={orderKind === "lab" ? "Tests to order" : "Scans to order"} lines={orderList} onRemove={(i) => setOrderList((l) => l.filter((_, x) => x !== i))} />
                        <div className="flex gap-2">
                          <Button size="sm" className="gap-1.5" disabled={!(orderName.trim() || orderList.length) || placeOrderMut.isPending} onClick={() => placeOrderMut.mutate()}>
                            {placeOrderMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                            {orderList.length + (orderName.trim() ? 1 : 0) > 1 ? `Place ${orderList.length + (orderName.trim() ? 1 : 0)} orders` : "Place order"}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={resetOrder}>Cancel</Button>
                        </div>
                      </div>
                    )}
                    {schedulingSurgery && b.current_encounter_id && (
                      <div className="mt-3 space-y-2 rounded-md border p-3">
                        {theatreCases.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-xs font-medium">Booked already</p>
                            {theatreCases.slice(0, 5).map((c: any) => (
                              <button key={c.id} type="button" onClick={() => { setSchedulingSurgery(false); setSurgeryCase(c); }}
                                className="flex w-full items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-left text-sm hover:bg-muted">
                                <span className="min-w-0 truncate font-medium">{c.procedure_name}</span>
                                <span className="shrink-0 text-xs capitalize text-muted-foreground">{String(c.status ?? "").replace(/_/g, " ")} · Open</span>
                              </button>
                            ))}
                          </div>
                        )}
                        <p className="text-xs font-medium">Book {theatreCases.length ? "another" : "a"} surgery for this patient</p>
                        {/* The hospital's own procedures, with their prices; a name not on the list can still be typed. */}
                        <CatalogCombobox
                          value={surgeryProcedure}
                          onChange={(v) => { setSurgeryProcedure(v); setSurgeryServiceId(undefined); }}
                          onSelect={(o) => setSurgeryServiceId(o.raw?.service_id ?? undefined)}
                          queryKey="bed-surgery-catalog"
                          fetcher={(query) => api.hospital.clinical.searchSurgeryCatalog(query)}
                          mapResults={(d) => (d?.procedures ?? []).map((p: any) => ({
                            id: `${p.service_id ? "s" : "n"}${p.id}`, label: p.name, raw: p,
                            sublabel: p.surgeon_fee ? `₦${Number(p.surgeon_fee).toLocaleString()}` : "no price yet",
                          }))}
                          placeholder="Search surgeries, e.g. appendicectomy…"
                        />
                        <Select value={surgeryUrgency} onValueChange={setSurgeryUrgency}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {["elective", "urgent", "emergency"].map((u) => (
                              <SelectItem key={u} value={u} className="capitalize">{u}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <div className="flex gap-2">
                          <Button size="sm" className="gap-1.5"
                            disabled={!surgeryProcedure.trim() || scheduleSurgeryMut.isPending}
                            onClick={() => scheduleSurgeryMut.mutate()}>
                            {scheduleSurgeryMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scissors className="h-3.5 w-3.5" />}
                            Book &amp; open
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setSchedulingSurgery(false)}>Cancel</Button>
                        </div>
                      </div>
                    )}

                  {/* The stay in named folders: each one line when shut, everything when open (urology head, 22 Dec 2026) */}
                  <Fold title="Vitals" icon={<HeartPulse className="h-4 w-4 text-teal-700" />} open tone="teal" data-tour-id="bed-vitals"
                    gist={latestVitals ? vitalsGist(latestVitals) : "none yet"}>
                    <VitalsTrend vitals={stayVitalsAll} />
                    {latestVitals ? (
                        <>
                        <div className="flex flex-wrap items-center justify-end gap-2"><VitalsCorrected v={latestVitals} /><EditVitals vitals={latestVitals} label="Edit the last vitals" /></div>
                        {stayVitalsAll.length >= 2 ? (
                          /* The charts already carry the latest BP, temperature, pulse and SpO2. */
                          <p className="text-sm text-muted-foreground">
                            Last taken {latestVitals.recorded_at ? new Date(latestVitals.recorded_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}
                            {latestVitals.respiratory_rate ? ` · RR ${latestVitals.respiratory_rate}` : ""}
                            {latestVitals.weight ? ` · Weight ${latestVitals.weight} kg` : ""}
                          </p>
                        ) : (
                        <div className="grid grid-cols-3 gap-1.5 text-sm">
                          <VitalCell label="BP" value={latestVitals.bp_systolic && latestVitals.bp_diastolic ? `${latestVitals.bp_systolic}/${latestVitals.bp_diastolic}` : "—"} />
                          <VitalCell label="Temp" value={latestVitals.temperature ? `${latestVitals.temperature}°C` : "—"} />
                          <VitalCell label="Pulse" value={latestVitals.pulse ? `${latestVitals.pulse}` : "—"} />
                          <VitalCell label="SpO₂" value={latestVitals.spo2 ? `${latestVitals.spo2}%` : "—"} />
                          <VitalCell label="RR" value={latestVitals.respiratory_rate ?? "—"} />
                          <VitalCell label="Weight" value={latestVitals.weight ? `${latestVitals.weight}kg` : "—"} />
                        </div>
                        )}
                        {stayVitals.length > 1 && (
                          <details className="group">
                          <summary className="cursor-pointer text-sm font-medium text-primary hover:underline">Show the last {stayVitals.length} readings</summary>
                          <div className="mt-2 overflow-x-auto rounded-md border">
                            <table className="w-full text-xs tabular-nums">
                              <thead className="bg-muted/40 text-xs uppercase text-muted-foreground">
                                <tr>{["When", "BP", "T °C", "Pulse", "RR", "SpO₂", ""].map((h) => <th key={h} className="px-2 py-1 text-left font-medium">{h}</th>)}</tr>
                              </thead>
                              <tbody>
                                {stayVitals.map((v: any, i: number) => (
                                  <tr key={v.id ?? i} className="border-t">
                                    <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">
                                      {v.recorded_at ? new Date(v.recorded_at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}
                                    </td>
                                    <td className="px-2 py-1">{v.bp_systolic && v.bp_diastolic ? `${v.bp_systolic}/${v.bp_diastolic}` : "—"}</td>
                                    <td className="px-2 py-1">{v.temperature ?? "—"}</td>
                                    <td className="px-2 py-1">{v.pulse ?? "—"}</td>
                                    <td className="px-2 py-1">{v.respiratory_rate ?? "—"}</td>
                                    <td className="px-2 py-1">{v.spo2 ? `${v.spo2}%` : "—"}</td>
                                    <td className="px-2 py-1 text-right"><EditVitals vitals={v} /></td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          </details>
                        )}
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">No vitals recorded yet.</p>
                      )}
                  </Fold>
                  {b.current_encounter_id && (
                    <Fold title="Doctors' notes" icon={<Stethoscope className="h-4 w-4 text-blue-700" />} count={doctorNotes.length} open={viewer !== "nurse"} tone="blue"
                      data-tour-id="bed-doctor-notes" gist={doctorNotes[0] ? noteGist(doctorNotes[0]) : "none yet on this stay"}>
                      {viewer !== "nurse" && (
                        <Button size="sm" className="h-8 gap-1.5 bg-blue-600 text-white hover:bg-blue-700" onClick={() => setDoctorTab("notes")}>
                          <NotebookPen className="h-3.5 w-3.5" /> Write today's ward round note
                        </Button>
                      )}
                      {doctorNotes.length ? doctorNotes.map((n: any) => <NoteLine key={n.id} note={n} encounterId={b.current_encounter_id!} onChanged={refreshStay} />)
                        : <p className="text-xs text-muted-foreground">No doctor's note on this stay yet.</p>}
                    </Fold>
                  )}
                  {b.current_encounter_id && (
                    <Fold title="Nursing notes" icon={<NotebookPen className="h-4 w-4 text-rose-600" />} count={nursingNotes.length} open={viewer === "nurse"} tone="rose"
                      data-tour-id="bed-nursing-notes" gist={nursingNotes[0] ? noteGist(nursingNotes[0]) : "none yet on this stay"}>
                      {nursingNotes.length ? nursingNotes.map((n: any) => <NoteLine key={n.id} note={n} encounterId={b.current_encounter_id!} onChanged={refreshStay} readOnly={viewer === "doctor"} />)
                        : <p className="text-xs text-muted-foreground">No nursing note on this stay yet.</p>}
                    </Fold>
                  )}
                  {b.current_encounter_id && (
                    <Fold title="Drugs" icon={<Pill className="h-4 w-4 text-violet-700" />} open={viewer !== "doctor"} data-tour-id="bed-drugs">
                      <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setPage("drugs")}>
                        <Pill className="h-3.5 w-3.5" /> Drug administration record
                      </Button>
                      {b.current_encounter_id && <RunningDrugs encounterId={b.current_encounter_id} patient={b.patient_name ?? undefined} />}
                    </Fold>
                  )}
                    <RequisitionDialog open={askPharmacy} onClose={() => { setAskPharmacy(false); refreshStay(); }} wardName={b.ward_name ?? initialBed.ward_name}
                      patient={b.current_patient_id ? { id: b.current_patient_id, name: b.patient_name ?? undefined } : null} />
                  {b.current_encounter_id && viewer !== "doctor" && (
                    <Fold title="Running bill" icon={<Receipt className="h-4 w-4 text-amber-700" />} data-tour-id="bed-bill">
                      <StayBillsElsewhere encounterId={b.current_encounter_id} canMove={["admin", "finance", "management", "cashier"].some(has)} />
                      <InpatientCharges encounterId={b.current_encounter_id} />
                    </Fold>
                  )}
                  {b.current_encounter_id && (
                    <Fold title="Discharge" icon={<LogOut className="h-4 w-4" />} data-tour-id="bed-discharge" gist="what has to happen before the patient goes home">
                      <p className="text-xs text-foreground/80">Discharge patient, at the bottom of this panel, ends the stay once these are done.</p>
                      <DischargeSteps encounterId={b.current_encounter_id} patient={b.patient_name ?? undefined} />
                    </Fold>
                  )}
                  {viewer !== "doctor" && (
                    <Fold title="Bed" icon={<BedDouble className="h-4 w-4" />} gist={`${b.bed_type ?? "standard"} · ${status}`}>
                      <DetailRow label="Type"      value={b.bed_type} />
                      <DetailRow label="Status"    value={status} />
                      <DetailRow label="Admitted"  value={b.admitted_at ? new Date(b.hope_admitted_at ?? b.admitted_at).toLocaleString() : undefined} />
                      <DetailRow label="Notes"     value={b.notes} />
                    </Fold>
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
                    <Button variant="link" size="sm" className="h-6 gap-1 px-0 text-xs" disabled={!b.current_encounter_id} onClick={() => setPage("activity")}>
                      <Activity className="h-3 w-3" /> Everything done on this stay
                    </Button>
                    {b.patient_mrn && b.current_encounter_id && (
                      <Button variant="link" size="sm" className="h-6 gap-1 px-0 text-xs" data-tour-id="bed-print-admission"
                        onClick={() => printNotes(b.patient_mrn!, { admission: { encounter: b.current_encounter_id!, at: b.hope_admitted_at ?? b.admitted_at } })}>
                        <Printer className="h-3 w-3" /> Print admission note
                      </Button>
                    )}
                    {b.patient_mrn && b.current_encounter_id && (
                      <Button variant="link" size="sm" className="h-6 gap-1 px-0 text-xs" onClick={() => printNotes(b.patient_mrn!, { encounter: b.current_encounter_id! })}>
                        <Printer className="h-3 w-3" /> Print this stay's notes
                      </Button>
                    )}
                    <Button variant="link" size="sm" className="h-6 gap-1 px-0 text-xs" disabled={!b.patient_mrn}
                      onClick={() => { if (b.patient_mrn) { navigate(`/hospital/patients/${b.patient_mrn}`); onClose(); } }}>
                      <ExternalLink className="h-3 w-3" /> Full record
                    </Button>
                  </div>
                </>
              )}

              {status === "available" && viewer !== "doctor" && (
                <>
                  <Separator />
                  <section className="space-y-2">
                    <SectionLabel icon={<UserPlus className="h-3.5 w-3.5" />} label="Admit Patient" />
                    {!selectedPatient ? (
                      <>
                        <Input placeholder="Search patient by name, phone, or HMO ID…" value={patientQuery}
                          onChange={e => handleQueryChange(e.target.value)} />
                        {searching && <p className="text-xs text-muted-foreground">Searching…</p>}
                        {searchResults.length > 0 && (
                          <div className="space-y-1.5 max-h-56 overflow-y-auto">
                            {searchResults.map((p: any) => (
                              <button key={p.id}
                                className="w-full text-left rounded-md border px-3 py-2 text-xs hover:bg-muted/40 transition-colors"
                                onClick={() => { setSelectedPatient(p); setSelectedEncounterId("none"); }}>
                                <p className="font-medium text-sm">{p.first_name} {p.last_name}</p>
                                <p className="text-muted-foreground">
                                  MRN: <Mrn v={p.mrn} /> · {ageFromDob(p.date_of_birth)} · {p.gender ?? "—"} · {p.phone ?? "—"}
                                </p>
                              </button>
                            ))}
                          </div>
                        )}
                        {debouncedQuery.length >= 2 && !searching && searchResults.length === 0 && (
                          <p className="text-xs text-muted-foreground">No patients found.</p>
                        )}
                      </>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2 flex items-center justify-between">
                          <div>
                            <p className="text-sm font-medium">{selectedPatient.first_name} {selectedPatient.last_name}</p>
                            <p className="text-xs text-muted-foreground font-mono"><Mrn v={selectedPatient.mrn} /></p>
                          </div>
                          <Button variant="ghost" size="sm" onClick={() => { setSelectedPatient(null); setSelectedEncounterId("none"); }}>Change</Button>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Active Encounter (optional)</Label>
                          <Select value={selectedEncounterId} onValueChange={setSelectedEncounterId}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">None</SelectItem>
                              {activeEncounters.map((enc: any) => (
                                <SelectItem key={enc.id} value={String(enc.id)}>
                                  {enc.queue_number ?? `Encounter #${enc.id}`} — {enc.department ?? "—"} ({enc.status?.replace(/_/g, " ")})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Notes</Label>
                          <Textarea rows={2} placeholder="Admission notes (optional)" value={admitNotes}
                            onChange={e => setAdmitNotes(e.target.value)} />
                        </div>
                        <Button size="sm" className="w-full gap-1.5" disabled={admitMut.isPending} onClick={() => admitMut.mutate()}>
                          {admitMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                          Confirm Admission
                        </Button>
                      </div>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </div>

        {/* Discharge: the end-of-stay action. Closes the encounter and frees the bed
            together, with an optional discharge summary saved on the encounter. */}
        {canFree && showDischarge && (
          <div className="px-5 py-3 border-t shrink-0 space-y-2 max-h-[55vh] overflow-y-auto">
            {b.current_encounter_id && <DischargeWarning encounterId={b.current_encounter_id} />}
            <DischargeSummaryEditor encounterId={b.current_encounter_id} value={dischargeSummary} onChange={setDischargeSummary}
              required={false} rows={8} label="Discharge summary (written from the stay)" />
            <div className="flex gap-2">
              <Button size="sm" className="gap-1.5 bg-red-600 hover:bg-red-700 text-white"
                disabled={freeMut.isPending || summaryUnfinished(dischargeSummary)} onClick={() => freeMut.mutate()}>
                {freeMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
                Confirm discharge &amp; free bed
              </Button>
              <Button size="sm" variant="ghost" disabled={freeMut.isPending}
                onClick={() => { setShowDischarge(false); setDischargeSummary(""); }}>Cancel</Button>
            </div>
          </div>
        )}

        <Separator className="shrink-0" />
        <div className="px-5 py-3 flex flex-wrap gap-2 shrink-0">
          {canFree && !showDischarge && (
            <Button size="sm" variant="outline" className="gap-1.5 text-red-500 border-red-500/30 hover:bg-red-500/10"
              disabled={freeMut.isPending}
              onClick={() => setShowDischarge(true)}>
              <LogOut className="h-3.5 w-3.5" /> Discharge patient
            </Button>
          )}
          {canFree && b.current_encounter_id && !showDischarge && viewer !== "doctor" && (
            <MoveBedDialog wardId={wardId} bedId={bedId} label={`${b.patient_name ?? "The patient"} · bed ${b.bed_number ?? bedId}`}
              onMoved={() => { invalidateAll(); onClose(); }} />
          )}
          {canMarkReserved && viewer !== "doctor" && (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={statusMut.isPending}
              onClick={() => statusMut.mutate("reserved")}>
              <ShieldCheck className="h-3.5 w-3.5" /> Mark Reserved
            </Button>
          )}
          {canMarkMaintenance && viewer !== "doctor" && (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={statusMut.isPending}
              onClick={() => statusMut.mutate("maintenance")}>
              <Wrench className="h-3.5 w-3.5" /> Mark Maintenance
            </Button>
          )}
          {b.current_encounter_id && viewer !== "doctor" && (
            <RemoveVisitButton encounterId={b.current_encounter_id} label={`${b.patient_name ?? "This patient"} · bed ${b.bed_number ?? bedId}`}
              className="ml-auto h-8 gap-1 border-red-300 px-2 text-xs text-red-700 hover:bg-red-50"
              onRemoved={() => { invalidateAll(); onClose(); }} />
          )}
          {canMarkAvailable && viewer !== "doctor" && (
            <Button size="sm" variant="outline" className="gap-1.5 text-green-500 border-green-500/30 hover:bg-green-500/10" disabled={statusMut.isPending}
              onClick={() => statusMut.mutate("available")}>
              <CheckCircle2 className="h-3.5 w-3.5" /> Mark Available
            </Button>
          )}
        </div>
      </SheetContent>

      {/* The occupant's nursing record. Rendered as a sibling rather than
          nested inside this Sheet's content, so there is one Sheet on screen at
          a time and only one focus trap. Closing it returns here. */}
      {nursingTab && b.current_patient_id && b.current_encounter_id && (
        <NursingWorkspacePanel
          encounter={{
            id: b.current_encounter_id,
            patient_id: Number(b.current_patient_id),
            patient_mrn: b.patient_mrn,
            patient_name: b.patient_name,
            department: b.ward_name,
            encounter_type: "inpatient",
            created_at: b.admitted_at,
          }}
          initialTab={nursingTab}
          onClose={() => { setNursingTab(null); refreshStay(); }}
        />
      )}

      <PromptDoctorDialog open={promptOpen} onOpenChange={setPromptOpen}
        enc={b.current_encounter_id ? { id: b.current_encounter_id, patient_name: b.patient_name } : null} />
      {doctorTab && b.current_encounter_id && b.patient_mrn && (
        <OpdEncounterPanel
          encounter={{ id: b.current_encounter_id, mrn: b.patient_mrn, patient_id: b.current_patient_id ?? undefined,
                       patient_name: b.patient_name ?? undefined, status: "consulting", encounter_type: "inpatient" }}
          initialTab={doctorTab}
          onClose={() => { setDoctorTab(null); refreshStay(); }}
        />
      )}

      {/* Surgery workspace for the occupant — rendered as a sibling Sheet, same
          pattern as the nursing panel above. */}
      {surgeryCase && (
        <TheatreWorkspacePanel
          initialTab={surgeryCase.openOn}
          case={{
            ...surgeryCase,
            patient_id: surgeryCase.patient_id ?? Number(b.current_patient_id),
            patient_name: surgeryCase.patient_name ?? b.patient_name,
            patient_mrn: surgeryCase.patient_mrn ?? b.patient_mrn,
          }}
          onClose={() => {
            setSurgeryCase(null);
            refreshStay();
            void qc.invalidateQueries({ queryKey: ["bed-panel-theatre"] });
          }}
        />
      )}
    </Sheet>
  );
}

function VitalCell({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-md border border-border/60 px-2 py-1">
      <p className="text-xs uppercase text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  );
}
