import { DurationInput } from "@/components/shared/DurationInput";
import { bmiOf } from "@/lib/bmi";
import { hasUnsignedDraft } from "@/hooks/use-soap-draft";
import { Mrn } from "@/components/shared/Mrn";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { VisitServicesButton } from "@/components/clinics/VisitServices";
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
import { Hourglass,
  User, HeartPulse, FileText, FlaskConical, ScanLine, Share2, Scissors,
  PhoneCall, Pause, Play, LogOut, ExternalLink, Loader2, Copy, BedDouble, ChevronRight, Pill,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { showVisitHold } from "@/lib/pay-first";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  FREQUENCY_OPTIONS, ROUTE_OPTIONS, UNIT_OPTIONS, PER_DOSE_OPTIONS,
} from "@/lib/clinical-options";
import { encounterStatusLabel, ENCOUNTER_STATUS_COLORS } from "@/lib/encounter-status";
import { SoapNoteComposer } from "@/components/soap/SoapNoteComposer";
import { WritingFor } from "@/components/soap/CareSetting";
import { EncounterResults } from "@/components/opd/EncounterResults";
import { SendToClinicDialog } from "./SendToClinicDialog";
import { CalendarPlus, CheckCircle2, Printer, Upload as UploadIcon } from "lucide-react";
import { ScannedNoteDialog } from "@/components/patient/ScannedNotes";
import { UploadedNotes } from "@/components/patient/UploadedNotes";
import { SignatureReminder } from "@/components/staff/SignatureReminder";
import { StayPrompts } from "@/components/wards/StayServices";
import { SignedNoteList } from "@/components/soap/SignedNoteList";
import { NotesSoFar } from "@/components/soap/NotesSoFar";
import { LastNoteCard, lastNoteOf } from "@/components/soap/LastNoteCard";
import { cleanNoteText, printNotes } from "@/lib/note-text";
import { PastVisits, usePastVisits } from "@/components/opd/PastVisits";
import { visitDate } from "@/lib/visit-date";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { VisitDrugs } from "@/components/pharmacy/PrescribedDrug";
import { AddAnother, OrderLines, prescribeAsking, sendEach } from "@/components/shared/OrderLines";
import { SectionLabel, PANEL_WIDTH } from "@/components/shared/panel-shared";
import { HmoCover } from "@/components/hmo/HmoCover";
import { HmoServicesCheck } from "@/components/hmo/HmoServicesCheck";
import { DischargeSteps } from "@/components/wards/DischargeSteps";
import { VitalsStrip } from "@/components/shared/VitalsStrip";
import { vitalsText } from "@/lib/vitals";
import { StayActivity } from "@/components/wards/StayActivity";
import { DoseChips } from "@/components/pharmacy/DoseChips";
import { doseGuide, doseText, isCounted, quantityToSend } from "@/lib/dose-guide";
import { BookAppointmentDialog } from "@/components/appointments/BookAppointmentDialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DischargeSummaryEditor, summaryUnfinished } from "@/components/opd/DischargeSummaryEditor";
import { EditVitals, VitalsCorrected } from "@/components/nursing/EditVitals";

interface OpdEncounterPanelProps {
  /** Opened from Notes to finish: the unsigned note opens as it was left. */
  resumeNote?: boolean;
  encounter: {
    id: string | number;
    mrn: string;
    patient_id?: string | number;
    patient_name?: string;
    encounter_type?: string;
    queue_number?: string;
    status: string;
  };
  onClose: () => void;
  initialTab?: string;
}

const STATUS_COLORS = ENCOUNTER_STATUS_COLORS;

function ageFromDob(dob?: string): string {
  if (!dob) return "—";
  const d = new Date(dob);
  const age = Math.floor((Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(age) ? "—" : `${age}y`;
}

const FREE_TEXT_TITLE = "__free_text__";

const emptyVitals = { bp_systolic: "", bp_diastolic: "", temperature: "", pulse: "", spo2: "", respiratory_rate: "", weight: "", height: "" };
const emptyNote = { note_title_id: "", note_type: "general", content: "" };
const emptyLab = { test_name: "", urgency: "routine", specimen_type: "", notes: "" };
const emptyRad = { test_name: "", modality: "xray", body_part: "", clinical_indication: "", urgency: "routine", notes: "" };

// Maps a catalog study name onto the modality enum the worklist filters by, so
// picking "CT SCAN CHEST" sets modality=ct without the clinician restating it.
//
// ORDER IS LOAD-BEARING: the explicit modality prefixes (CT / MRI / MAMMO)
// must be tested before anything looser. An earlier version listed ultrasound
// first with a `SCAN ABDOMEN` alternative, which silently classified
// "CT SCAN ABDOMEN" as an ultrasound — a wrong modality on a real order.
// Nothing generic enough to swallow another modality's name belongs here;
// where no pattern matches, the clinician's current selection is left alone.
export const MODALITY_HINTS: [string, RegExp][] = [
  // An explicit modality token wins over everything else: "CT SCAN GUIDED
  // BIOPSY" is a CT procedure, not a pathology specimen, so these are tested
  // before the histopathology rule below.
  ["ct", /\bCT\b|CAT SCAN/],
  ["mri", /\bMRI\b|MAGNETIC RESONANCE/],
  ["mammography", /MAMMO/],
  ["ultrasound", /ULTRASOUND|\bUSS\b|DOPPLER|SONOGRA/],
  ["echo", /\bECHO\b|ECHOCARDIO/],
  ["ecg", /E\.?C\.?G\b|E\.?K\.?G\b|ELECTROCARDIO/],
  ["endoscopy", /ENDOSCOP|GASTROSCOP|COLONOSCOP/],
  // 11 of the 211 entries in Hope's RADIOLOGY catalog are actually pathology
  // (pap smear, FNA cytology, immunohistochemistry). They are not an imaging
  // modality, so they map to "other" rather than being forced into one. Placed
  // before the -GRAM/-GRAPHY rule, which would otherwise catch
  // IMMUNOHISTOCHEMISTRY.
  ["other", /HISTOPATHOLOG|CYTOLOG|PAP SMEAR|IMMUNOHISTOCHEM|\bHPV\b|BIOPSY/],
  // Contrast studies are fluoroscopic: cystourethrogram, fistulogram,
  // cholangiogram, myelogram, sialogram, sinogram, barium/gastrografin enema.
  ["fluoroscopy", /FLUORO|BARIUM|GASTROGRAFFIN|GASTROGRAPHIN|ENEMA|\bIVU\b|\bHSG\b|[A-Z]OGRAM\b|[A-Z]OGRAPHY\b/],
  ["xray", /X-?RAY|\bXR\b|\bCXR\b|RADIOGRAPH|SKELETAL SURVEY/],
];
const emptyTheatre = { procedure_name: "", service_id: undefined as number | undefined, urgency: "elective", case_type: "", theatre_name: "", scheduled_date: "", start_time: "", surgeon_id: "", notes: "" };
const emptyRx = { drug_name: "", dosage: "", frequency: "twice daily", duration: "5 days", route: "oral", quantity: "1", unit: "tablet", per_dose: "1" };

/** Work the quantity out again whenever the dose, frequency, duration or unit changes: tablets and vials are counted,
 * a bottle or a tube is one. The prescriber can still type over it afterwards. */
function withAutoQty(f: typeof emptyRx): typeof emptyRx {
  const q = quantityToSend({ ...f, name: f.drug_name });
  return q != null ? { ...f, quantity: String(q) } : f;
}
const emptyReferral = { referring_to: "", reason: "", urgency: "routine", additional_notes: "", referring_doctor: "" };

export function OpdEncounterPanel({ encounter: initialEncounter, onClose, initialTab, resumeNote }: OpdEncounterPanelProps) {
  const navigate = useNavigate();
  const [followUp, setFollowUp] = useState(false);
  const { toast } = useToast();
  const qc = useQueryClient();
  // The doctor starts on the note; summary, orders and prescribing are a click away.
  const [tab, setTab] = useState(initialTab ?? "notes");

  const [vitalsForm, setVitalsForm] = useState({ ...emptyVitals });
  const [noteForm, setNoteForm] = useState({ ...emptyNote });
  // "soap" = the gated SOAP composer; "quick" = the legacy free-text path,
  // kept for nursing/handover/referral types and as the emergency escape hatch.
  const [noteMode, setNoteMode] = useState<"soap" | "quick">("soap");
  const [labForm, setLabForm] = useState({ ...emptyLab });
  const [labSearch, setLabSearch] = useState("");
  const [radForm, setRadForm] = useState({ ...emptyRad });
  const [theatreForm, setTheatreForm] = useState({ ...emptyTheatre });
  const [labList, setLabList] = useState<(typeof emptyLab)[]>([]);
  const [radList, setRadList] = useState<(typeof emptyRad)[]>([]);
  const [rxList, setRxList] = useState<(typeof emptyRx)[]>([]);
  const [theatreList, setTheatreList] = useState<(typeof emptyTheatre)[]>([]);
  // Seed quantity from the default course (twice daily × 5 days → 10) so a
  // prescription that keeps the defaults never saves a bare "1" (P14b).
  const [rxForm, setRxForm] = useState(() => withAutoQty({ ...emptyRx }));
  const [rxDoses, setRxDoses] = useState<string[]>([]);   // the usual amounts for the drug picked, one tap each
  const [drugSearch, setDrugSearch] = useState("");
  const [sendOn, setSendOn] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [referralForm, setReferralForm] = useState({ ...emptyReferral });

  const encounterId = String(initialEncounter.id);
  // Earlier encounters (with their notes) for the Past visits tab and the Summary's last-visit line.
  const { visits: pastVisits } = usePastVisits(initialEncounter.patient_id, initialEncounter.id);
  const pastWithNotes = pastVisits.filter((v) => v.notes.length).length;
  const lastVisit = pastVisits[0];

  // Live encounter (status/orders can change from actions taken inside this panel)
  const { data: encData, isLoading: encLoading } = useQuery({
    queryKey: ["opd-panel-encounter", encounterId],
    queryFn: () => api.hospital.queue.get(encounterId),
    refetchInterval: 15_000,
  });
  const encounter = encData?.encounter ?? initialEncounter;
  // a visit of a day gone by, not a ward stay nor waiting for results: a note now is a late entry, with no orders (2 Jan 2027)
  const lateFor: string | null = encData?.late_note_for
    ? new Date(encData.late_note_for + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : null;
  const labOrders: any[] = encData?.lab_orders ?? [];
  const prescriptions: any[] = encData?.prescriptions ?? [];

  const { data: profileData, isLoading: profileLoading } = useQuery({
    queryKey: ["opd-panel-profile", initialEncounter.mrn],
    queryFn: () => api.hospital.patients.profile(initialEncounter.mrn),
    enabled: !!initialEncounter.mrn,
    refetchInterval: 30_000,   // the nurse's vitals appear without reopening the panel
  });
  const patient = profileData?.patient ?? profileData;
  const latestVitals = (profileData?.vitals ?? [])[0];

  const { data: noteTitlesData } = useQuery({
    queryKey: ["opd-panel-note-titles"],
    queryFn: () => api.hospital.clinical.listNoteTitles("OPD"),
    staleTime: 5 * 60_000,
  });
  const noteTitles: any[] = noteTitlesData?.titles ?? [];

  const { data: notesData, refetch: refetchNotes } = useQuery({
    queryKey: ["opd-panel-notes", encounterId],
    queryFn: () => api.hospital.queue.listNotes(encounterId),
  });
  const notes: any[] = notesData?.notes ?? [];
  const lastNote = lastNoteOf(notes, pastVisits.flatMap((v: any) => v.notes ?? []));

  const { data: problemsData } = useQuery({
    queryKey: ["opd-panel-problems", initialEncounter.patient_id],
    queryFn: () => api.hospital.clinical.listProblems(initialEncounter.patient_id!, "active"),
    enabled: !!initialEncounter.patient_id,
  });
  const activeProblems: any[] = problemsData?.problems ?? [];

  const { data: drugData } = useQuery({
    queryKey: ["opd-panel-drug-search", drugSearch],
    queryFn: () => api.hospital.clinical.searchDrugs(drugSearch),
    enabled: drugSearch.length >= 2,
    staleTime: 300_000,
  });
  const drugResults: any[] = drugData?.drugs ?? [];

  const { data: labCatalogData } = useQuery({
    queryKey: ["opd-panel-lab-catalog-search", labSearch],
    queryFn: () => api.hospital.lab.searchCatalog(labSearch),
    enabled: labSearch.length >= 2,
    staleTime: 300_000,
  });
  const labCatalogResults: any[] = labCatalogData?.tests ?? [];

  /**
   * An order from these tabs goes to the cashier at once. Before, orders waited for End consultation, which needs
   * a clinical note, so an order placed here without one never reached Billing & Cashier. (Admitted patients are
   * skipped by the server: their orders stay on the running bill.)
   */
  const billNow = async () => {
    try {
      const r: any = await api.hospital.billing.sendToCashier(encounterId);
      const bills: any[] = r?.bills ?? [];
      if (bills.length) {
        toast({ title: "Sent to the cashier", description: bills.map((b: any) => b?.bill_number).filter(Boolean).join(", ") || undefined });
        void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
        void qc.invalidateQueries({ queryKey: ["hospital-unbilled-encounters"] });
      }
      if (r?.unpriced?.length) toast({ title: "No price on file", description: `${r.unpriced.join(", ")}: the cashier sets the price.` });
      if (r?.with_pharmacy?.length) toast({ title: "Drugs go to the pharmacy first", description: `${r.with_pharmacy.join(", ")}: the pharmacy checks them and sends them to the cashier.` });
    } catch (e: any) {
      toast({ title: "Ordered, but not billed yet", description: `${e?.message ?? "Billing failed"}. The cashier will see it under Awaiting Generation.`, variant: "destructive" });
    }
  };

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["opd-panel-encounter", encounterId] });
    void qc.invalidateQueries({ queryKey: ["opd-panel-notes", encounterId] });
    void qc.invalidateQueries({ queryKey: ["stay-drugs"] });
    void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
    void qc.invalidateQueries({ queryKey: ["doctor-ready-queue"] });
    void qc.invalidateQueries({ queryKey: ["doctor-encounters"] });
  };

  // The doctor who opens an outpatient becomes the visit's doctor, so we know who saw them and whose note is unsigned
  // (client, 23 Dec 2026). The server decides: not for a nurse, an admitted patient, or a visit another doctor signed.
  const tookOver = useRef<string | null>(null);
  useEffect(() => {
    if (tookOver.current === encounterId) return;
    tookOver.current = encounterId;
    api.hospital.queue.takeOver(encounterId).then((r: any) => {
      if (!r?.switched) return;
      toast({ title: "This patient is now with you", description: r.from ? `Moved from ${r.from}: you saw them, so the visit is yours.` : "You saw them, so the visit is yours." });
      invalidateAll();
    }).catch(() => undefined);
  }, [encounterId]);   // eslint-disable-line react-hooks/exhaustive-deps

  const vitalsMut = useMutation({
    mutationFn: () => api.hospital.nursing.recordVitals({
      patient_id: Number(initialEncounter.patient_id),
      encounter_id: Number(encounterId),
      bp_systolic:      vitalsForm.bp_systolic      ? Number(vitalsForm.bp_systolic)      : undefined,
      bp_diastolic:     vitalsForm.bp_diastolic     ? Number(vitalsForm.bp_diastolic)     : undefined,
      temperature:      vitalsForm.temperature      ? Number(vitalsForm.temperature)      : undefined,
      pulse:            vitalsForm.pulse            ? Number(vitalsForm.pulse)            : undefined,
      spo2:             vitalsForm.spo2             ? Number(vitalsForm.spo2)             : undefined,
      respiratory_rate: vitalsForm.respiratory_rate ? Number(vitalsForm.respiratory_rate) : undefined,
      weight:           vitalsForm.weight           ? Number(vitalsForm.weight)           : undefined,
      height:           vitalsForm.height           ? Number(vitalsForm.height)           : undefined,
      bmi:              bmiOf(vitalsForm.weight, vitalsForm.height) ? Number(bmiOf(vitalsForm.weight, vitalsForm.height)) : undefined,
    }),
    onSuccess: () => {
      toast({ title: "Vitals recorded" });
      setVitalsForm({ ...emptyVitals });
      void qc.invalidateQueries({ queryKey: ["opd-panel-profile", initialEncounter.mrn] });
    },
    onError: (e: any) => toast({ title: "Failed to record vitals", description: e.message, variant: "destructive" }),
  });

  const noteMut = useMutation({
    mutationFn: () => api.hospital.queue.addNote(encounterId, {
      note_title_id: noteForm.note_title_id ? Number(noteForm.note_title_id) : undefined,
      note_type: noteForm.note_title_id ? undefined : noteForm.note_type,
      content: noteForm.content,
    }),
    onSuccess: () => {
      toast({ title: "Note signed and saved" });
      void qc.invalidateQueries({ queryKey: ["stay-activity"] });
      setNoteForm({ ...emptyNote });
      void refetchNotes();
    },
    onError: (e: any) => toast({ title: "Failed to save note", description: e.message, variant: "destructive" }),
  });

  // Several at once (client, 17 Dec 2026): what is added to a list goes together with whatever is still in the form.
  const finish = (what: string, r: { sent: any[]; failed: any[]; reasons: string[] }) => {
    if (r.sent.length) { toast({ title: `${r.sent.length} ${what}${r.sent.length === 1 ? "" : "s"} sent` }); invalidateAll(); void billNow(); }
    if (r.reasons.length) toast({ title: `${r.reasons.length} not sent, still on the list`, description: Array.from(new Set(r.reasons)).join("; "), variant: "destructive" });
  };
  const labDraft = labForm.test_name.trim() ? [...labList, labForm] : labList;
  const addLab = (f: typeof emptyLab) => {
    const name = f.test_name.trim();
    if (name) setLabList((l) => l.some((x) => x.test_name.toLowerCase() === name.toLowerCase()) ? l : [...l, { ...f, test_name: name }]);
    setLabForm({ ...emptyLab, urgency: f.urgency });
    setLabSearch("");
  };
  const labMut = useMutation({
    mutationFn: () => sendEach(labDraft, (f) => api.hospital.lab.placeOrder({
      patient_id: Number(initialEncounter.patient_id),
      encounter_id: Number(encounterId),
      test_name: f.test_name.trim(),
      urgency: labForm.urgency,
      sample_type: f.specimen_type || undefined,
      notes: f.notes || undefined,
    })),
    onSuccess: (r) => { setLabList(r.failed); setLabForm({ ...emptyLab }); setLabSearch(""); finish("lab test", r); },
  });

  const radReady = !!(radForm.test_name.trim() || radForm.body_part.trim());
  const radMut = useMutation({
    mutationFn: () => sendEach(radReady ? [...radList, radForm] : radList, (f) => api.hospital.radiology.createOrder({
      patient_id: Number(initialEncounter.patient_id),
      encounter_id: Number(encounterId),
      test_name: f.test_name || undefined,
      modality: f.modality,
      body_part: f.body_part || undefined,
      clinical_indication: f.clinical_indication || undefined,
      urgency: f.urgency,
      notes: f.notes || undefined,
    })),
    onSuccess: (r) => { setRadList(r.failed); setRadForm({ ...emptyRad }); finish("scan", r); },
  });

  const { data: theatreCasesData } = useQuery({
    queryKey: ["opd-panel-theatre-cases", initialEncounter.patient_id],
    queryFn: () => api.hospital.theatre.listCases({ patient_id: Number(initialEncounter.patient_id) }),
    enabled: tab === "orders" && !!initialEncounter.patient_id,
  });
  const theatreCases: any[] = theatreCasesData?.cases ?? [];

  const theatreMut = useMutation({
    mutationFn: () => sendEach(theatreForm.procedure_name.trim() ? [...theatreList, theatreForm] : theatreList, (f) => api.hospital.theatre.scheduleCase({
      encounter_id: Number(encounterId),
      patient_id: Number(initialEncounter.patient_id),
      procedure_name: f.procedure_name,
      service_id: f.service_id,
      urgency: f.urgency,
      case_type: f.case_type || undefined,
      theatre_name: f.theatre_name || undefined,
      scheduled_date: f.scheduled_date || undefined,
      start_time: f.start_time || undefined,
      surgeon_id: f.surgeon_id || undefined,
      notes: f.notes || undefined,
    })),
    onSuccess: (r) => {
      setTheatreList(r.failed);
      setTheatreForm({ ...emptyTheatre });
      void qc.invalidateQueries({ queryKey: ["opd-panel-theatre-cases", initialEncounter.patient_id] });
      finish("surgery booking", r);
    },
  });

  const rxReady = (f: typeof emptyRx) => !!(f.drug_name.trim() && f.dosage.trim() && f.frequency.trim() && f.route);
  const rxCount = rxList.length + (rxForm.drug_name.trim() ? 1 : 0);
  const clearRx = () => { setRxForm(withAutoQty({ ...emptyRx })); setRxDoses([]); setDrugSearch(""); };
  const rxMut = useMutation({
    mutationFn: () => sendEach(rxReady(rxForm) ? [...rxList, rxForm] : rxList, (f) => prescribeAsking((override) => api.hospital.pharmacy.createRx({
      encounter_id: Number(encounterId),
      patient_id: Number(initialEncounter.patient_id),
      drug_name: f.drug_name,
      dosage: doseText(f),   // "2 tablets (500mg)" when more than one tablet makes a dose
      frequency: f.frequency,
      duration: f.duration,
      route: f.route,
      quantity: Number(f.quantity) || 1,
      unit: f.unit,
      ...(override ? { override_duplicate: true } : {}),
    }))),
    onSuccess: (r) => { setRxList(r.failed); clearRx(); finish("prescription", r); },
  });

  const referralMut = useMutation({
    mutationFn: () => api.medicalRecords.generateReferral(encounterId, referralForm),
    onSuccess: () => {
      toast({ title: "Referral letter generated" });
      setReferralForm({ ...emptyReferral });
    },
    onError: (e: any) => toast({ title: "Failed to generate referral", description: e.message, variant: "destructive" }),
  });

  // Begin, in the panel too (client, 29 Dec 2026): a doctor who opened a patient from the urology list had no Begin, so
  // the visit stayed "Ready for doctor" (red) though the patient was seen.
  const beginMut = useMutation({
    mutationFn: () => api.hospital.queue.consult(encounterId, { doctor_id: encounter?.doctor_id || undefined }),
    onSuccess: () => { toast({ title: "Consultation started", description: "The patient is green on the lists now. End consultation when you are done." }); setTab("notes"); invalidateAll(); },
    onError: async (e: any) => { if (await showVisitHold(e)) return; toast({ title: "Could not begin", description: e.message, variant: "destructive" }); },
  });
  // writing the note begins a visit not begun yet (hooks/use-soap-draft): the panel shows it at once
  useEffect(() => {
    const on = (ev: Event) => { if (String((ev as CustomEvent).detail) === String(encounterId)) invalidateAll(); };
    window.addEventListener("roy:visit-begun", on);
    return () => window.removeEventListener("roy:visit-begun", on);
  }, [encounterId]);   // eslint-disable-line react-hooks/exhaustive-deps

  const callMut = useMutation({
    mutationFn: () => api.hospital.queue.callPatient(encounterId),
    onSuccess: () => { toast({ title: "Patient called", description: "Their number is on the waiting-room screen. Press Begin when they are with you." }); invalidateAll(); },
    onError: async (e: any) => {
      if (await showVisitHold(e)) return;
      toast({ title: "Error", description: e.message, variant: "destructive" });
    },
  });

  // The results are read: the patient's number comes up on the queue and the board; then the same consultation goes on.
  const resultsCallMut = useMutation({
    mutationFn: () => api.hospital.queue.resultsCall(encounterId),
    onSuccess: (r: any) => { toast({ title: "Patient called in", description: `Their number is on the waiting-room screen${r.room ? `: ${r.room}` : ""}.` }); invalidateAll(); },
    onError: async (e: any) => { if (await showVisitHold(e)) return; toast({ title: "Not called", description: e.message, variant: "destructive" }); },
  });
  const [endAsk, setEndAsk] = useState<"sure" | "draft" | "none" | null>(null);      // asked once before ending; says so when the note is unsigned or there is none
  const reviewMut = useMutation({
    mutationFn: () => api.hospital.queue.consult(encounterId, { doctor_id: encounter?.doctor_id || undefined }),
    onSuccess: () => { toast({ title: "Consultation resumed" }); setTab("notes"); invalidateAll(); },
    onError: async (e: any) => { if (await showVisitHold(e)) return; toast({ title: "Error", description: e.message, variant: "destructive" }); },
  });

  const pauseMut = useMutation({
    mutationFn: () => api.hospital.queue.pauseConsultation(encounterId),
    onSuccess: () => { toast({ title: "Consultation paused" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const resumeMut = useMutation({
    mutationFn: () => api.hospital.queue.resumeConsultation(encounterId),
    onSuccess: () => { toast({ title: "Consultation resumed" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const endConsultMut = useMutation({
    // plan: the patient waits here for the results, or goes home and comes back for them another day; the same visit goes
    // on either way. Without a plan the consultation is over and the visit moves on to pharmacy / payment.
    mutationFn: (plan: "waiting" | "returning" | null) => api.hospital.queue.endConsultation(encounterId, plan ? { review_results: true, results_plan: plan } : {}),
    onSuccess: (res: any, plan) => {
      // The orders are billed now (Royan lab + drugs, Scancare scans) so the patient pays at the cashier first.
      const bills: any[] = res.billing?.bills ?? [];
      const billed = bills.map((b: any) => `${b.bill?.bill_number ?? "bill"} ₦${Number(b.bill?.patient_balance ?? 0).toLocaleString()}${b.bill?.entity === "SCANCARE" ? " (Scancare)" : ""}`).join(", ");
      const unpriced: string[] = res.billing?.unpriced ?? [];
      toast({
        title: plan === "waiting" && res.routed_to === "lab_ordered" ? "Waiting for results" : plan === "returning" && res.routed_to === "lab_ordered" ? "Coming back for the results"
          : "Consultation ended",
        description: [res.closed ? "The visit is finished and the patient is off the queue."
          : plan ? res.routing_reason
          : res.routed_to === "pharmacy_dispensing" ? "You are done. The visit closes by itself when the drugs are given and paid."
          : res.routed_to === "lab_ordered" ? "You are done. The tests go on; the results come to you."
          : "You are done. The visit closes by itself when it is paid.", billed && `Sent to the cashier: ${billed}.`,
          unpriced.length ? `No price for: ${unpriced.join(", ")} - the cashier must add it.` : "",
          res.billing?.with_pharmacy?.length ? `Drugs go to the pharmacy first (${res.billing.with_pharmacy.join(", ")}): the pharmacy checks them and sends them to the cashier.` : "",
          res.billing?.error].filter(Boolean).join(" "),
      });
      invalidateAll();
      onClose();       // back to the queue, whichever way it ended. Ended is ended: the panel stayed open and looked as if it had not worked (the MD, 19 Dec 2026)
    },
    onError: (e: any) => toast({ title: "Cannot end consultation", description: e.message, variant: "destructive" }),
  });

  // Item 4.4: discharge opens the summary box (draft from the visit, or the doctor's own words).
  const [dischargeText, setDischargeText] = useState<string | null>(null);
  const dischargeMut = useMutation({
    mutationFn: (summary: string) => api.hospital.queue.discharge(encounterId, { discharge_summary: summary }),
    onSuccess: () => { toast({ title: "Patient discharged" }); setDischargeText(null); invalidateAll(); onClose(); },
    onError: (e: any) => toast({ title: "Cannot discharge", description: e.message, variant: "destructive" }),
  });

  /**
   * Raise an admission request for the nursing board.
   *
   * This used to call queue.open() with encounter_type "inpatient" and
   * department "IPD" — which was broken twice over. "IPD" is not in the
   * royan_encounters department CHECK constraint, and it never got that far
   * anyway: _find_active_encounter returns the patient's CURRENT encounter, so
   * the call was a no-op that still reported "Admission requested — inpatient
   * encounter opened". A doctor pressing it got a success toast and no
   * admission, and nurses were never told anything.
   *
   * Now it creates a real request that appears on the nursing dashboard.
   */
  const admitMut = useMutation({
    mutationFn: () => api.hospital.queue.requestAdmission(encounterId, { urgency: "routine" }),
    onSuccess: (r: any) => {
      toast({
        title: r?.already_requested
          ? "Already requested — nursing has this patient on their board"
          : "Admission requested — nursing has been notified",
      });
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const status = encounter.status;
  const isPaused = !!encounter.paused_at;
  // in a bed already: there is nothing to request
  const admitted = !!encounter.bed_id || encounter.encounter_type === "inpatient";
  const canCall = status === "nurse_assessment";
  const emergency = encounter?.arrival_priority === "emergency" || encounter?.triage_level === "immediate";
  // the doctor's turn: vitals taken or called in (an emergency does not wait for the nurse); not for a patient in a bed
  const canBegin = !admitted && (["nurse_assessment", "called"].includes(status) || (emergency && ["patient_registered", "triaged"].includes(status)));
  const canCallForResults = status === "awaiting_results" && encounter?.results_plan !== "returning";
  const canPause = status === "consulting" && !isPaused;
  const canResume = status === "consulting" && isPaused;
  const canEndConsult = ["consulting", "lab_ordered", "awaiting_results"].includes(status);
  const ended = ["pharmacy_dispensing", "billing_pending"].includes(status) && !encounter.bed_id;
  // What was ordered and is not back yet. The two result buttons show only when there is something to wait for; once one is
  // pressed the panel says so, with Resume consultation in its place (client, 18 Dec 2026).
  const scans: any[] = encData?.radiology_orders ?? [];
  const testsOn = [...labOrders.filter((o) => !["cancelled", "rejected"].includes(o.status)), ...scans.filter((o) => o.status !== "cancelled")];
  const testsOut = testsOn.filter((o) => !["resulted", "sent_out", "reported", "completed"].includes(o.status)).length;
  const plan: "waiting" | "returning" | null = ["lab_ordered", "awaiting_results"].includes(status) ? encounter.results_plan ?? null : null;
  const canReopen = ["lab_ordered", "awaiting_results", "pharmacy_dispensing", "billing_pending"].includes(status);
  const endNow = () => {
    const draft = hasUnsignedDraft(encounterId), none = notesData && notes.length === 0;
    setEndAsk(draft ? "draft" : none ? "none" : "sure");
  };
  // a patient in a bed can be discharged from any step; what they owe is still checked (client, 17 Dec 2026)
  const canDischarge = status === "billing_pending" || (!!encounter.bed_id && status !== "discharged");

  // The prescription form - shown on the Prescribe tab and as "Order Medication" on the Orders tab, so medication is
  // ordered alongside lab and radiology (Oct 2026), not only from the note's plan.
  const prescribeForm = (
    <div className="space-y-3">
      <VisitDrugs encounterId={encounterId} ward={!!encounter?.bed_id} />
      <div className="space-y-1">
        <Label>Drug Name *</Label>
        <Input value={rxForm.drug_name} onChange={e => { setRxForm(f => ({ ...f, drug_name: e.target.value })); setDrugSearch(e.target.value); }} placeholder="e.g. Amoxicillin 500mg" />
        {drugResults.length > 0 && (
          <div className="rounded-md border max-h-28 overflow-y-auto">
            {drugResults.map((d: any) => (
              <button key={d.id} className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted"
                onClick={() => {
                  // the dose, route and unit follow what the drug is (a syrup is mL from one bottle, an injection is vials)
                  const g = doseGuide(d);
                  setRxDoses(g.doses);
                  setRxForm(f => withAutoQty({
                    ...f, drug_name: `${d.generic_name}${d.strength ? " " + d.strength : ""}`,
                    dosage: g.dosage, route: g.route, unit: g.unit, per_dose: "1",
                  }));
                  setDrugSearch("");
                }}>
                {d.generic_name} {d.strength}{d.unit} {d.brand_name ? `(${d.brand_name})` : ""}{d.in_stock === false && <span className="ml-1 text-xs text-amber-700 dark:text-amber-500">not in stock</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label>Dose each time *</Label>
          <Input value={rxForm.dosage} onChange={e => setRxForm(f => withAutoQty({ ...f, dosage: e.target.value }))} placeholder={rxDoses.length ? "Pick one below or type it" : "e.g. 500mg"} />
          <DoseChips doses={rxDoses} value={rxForm.dosage} onPick={(v) => setRxForm(f => withAutoQty({ ...f, dosage: v }))} />
        </div>
        <div className="space-y-1">
          <Label>Frequency *</Label>
          <Select value={rxForm.frequency} onValueChange={v => setRxForm(f => withAutoQty({ ...f, frequency: v }))}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {FREQUENCY_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Duration</Label>
          <DurationInput value={rxForm.duration} onChange={v => setRxForm(f => withAutoQty({ ...f, duration: v }))} />
        </div>
        <div className="space-y-1">
          <Label>Route *</Label>
          <Select value={rxForm.route} onValueChange={v => setRxForm(f => ({ ...f, route: v }))}>
            <SelectTrigger className={rxForm.drug_name.trim() && !rxForm.route ? "border-amber-500 ring-1 ring-amber-500/40" : undefined}><SelectValue placeholder="Choose IV, IM or SC" /></SelectTrigger>
            <SelectContent>
              {ROUTE_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {isCounted(rxForm.unit) && <div className="space-y-1">
          <Label className="capitalize">{rxForm.unit}s per dose</Label>
          <Select value={rxForm.per_dose} onValueChange={v => setRxForm(f => withAutoQty({ ...f, per_dose: v }))}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {PER_DOSE_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>}
        <div className="space-y-1">
          <Label>Quantity to give</Label>
          <Input type="number" value={rxForm.quantity} onChange={e => setRxForm(f => ({ ...f, quantity: e.target.value }))} />
          {quantityToSend({ ...rxForm, name: rxForm.drug_name }) != null && (
            <p className="text-xs text-muted-foreground">Worked out for you - change it if needed</p>
          )}
        </div>
        <div className="space-y-1">
          <Label>Unit</Label>
          <Select value={rxForm.unit} onValueChange={v => setRxForm(f => withAutoQty({ ...f, unit: v }))}>
            <SelectTrigger><SelectValue placeholder="Select…" /></SelectTrigger>
            <SelectContent>
              {UNIT_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <AddAnother label="Add another medicine" disabled={!rxReady(rxForm) || rxMut.isPending} onClick={() => { setRxList((l) => [...l, rxForm]); clearRx(); }} />
      <OrderLines title="Medicines to prescribe" onRemove={(i) => setRxList((l) => l.filter((_, x) => x !== i))}
        onEdit={(i) => {   // back into the form; what was being typed takes its place on the list
          const f = rxList[i], now = rxForm;
          setRxList((l) => [...l.filter((_, x) => x !== i), ...(rxReady(now) ? [now] : [])]);
          setRxForm(f); setRxDoses([]); setDrugSearch("");
        }}
        lines={rxList.map((f) => [f.drug_name, doseText(f), f.frequency, f.duration, f.route, `${f.quantity} ${f.unit}`].filter(Boolean).join(" · "))} />
      <Button className="w-full" disabled={!rxCount || (!!rxForm.drug_name.trim() && !rxReady(rxForm)) || rxMut.isPending} onClick={() => rxMut.mutate()}>
        {rxMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{rxCount > 1 ? `Write ${rxCount} prescriptions` : "Write prescription"}
      </Button>
      {!!rxForm.drug_name.trim() && !rxReady(rxForm) && (
        <p className="text-center text-xs font-medium text-amber-700 dark:text-amber-400">
          Still needed: {[!rxForm.dosage.trim() && "the dose", !rxForm.frequency.trim() && "how often", !rxForm.route && "the route (IV, IM or SC for an injection)"].filter(Boolean).join(", ")}
        </p>
      )}
    </div>
  );

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.wide, "overflow-y-auto p-0 flex flex-col")} side="right">
        {profileLoading || encLoading ? (
          <LoadingSkeleton />
        ) : !patient ? (
          <div className="flex items-center justify-center h-40 text-sm text-muted-foreground">Patient not found.</div>
        ) : (
          <>
            {/* Header */}
            <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
              <div className="flex items-start gap-3">
                {/* Blue throughout, matching the "Doctor note" button. */}
                <div className="h-10 w-10 rounded-full bg-blue-500/15 flex items-center justify-center shrink-0">
                  <User className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base leading-tight">{patient.first_name} {patient.middle_name} {patient.last_name}</SheetTitle>
                  <ShowMeHow guide="panel:opd" className="-ml-2 h-6 gap-1 px-2 text-xs text-primary" />
                  {/* Named explicitly. The nursing panel says "Nursing record"
                      in teal; this says "Consultation record" in blue, so the
                      two are never mistaken for each other mid-shift. */}
                  <p className="text-xs font-medium text-blue-700 dark:text-blue-400">Consultation record</p>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <Badge variant="outline" className="text-xs font-mono"><Mrn v={patient.mrn} /></Badge>
                    <span className="text-xs text-muted-foreground">{ageFromDob(patient.date_of_birth)} · {patient.gender ?? "—"}</span>
                    {patient.blood_group && <Badge className="text-xs bg-red-100 text-red-700 hover:bg-red-100">{patient.blood_group}</Badge>}
                    <Badge className={cn("text-xs capitalize", STATUS_COLORS[status] ?? "bg-slate-100 text-slate-700")}>
                      {(status ?? "—").replace(/_/g, " ")}{isPaused ? " · paused" : ""}
                    </Badge>
                    {encounter.queue_number && <span className="text-xs font-mono text-primary">{encounter.queue_number}</span>}
                    <VisitServicesButton encounterId={encounterId} patient={patient.first_name ?? "the patient"} payerType={encounter.payer_type} className="h-6" />
                  </div>
                  {patient.allergies && patient.allergies.length > 0 && (
                    <p className="text-xs text-destructive mt-1">⚠ Allergies: {Array.isArray(patient.allergies) ? patient.allergies.join(", ") : patient.allergies}</p>
                  )}
                </div>
              </div>
              {/* The latest vitals stay in view on every tab, the notes first of all (doctors, 21 Dec 2026) */}
              <VitalsStrip className="mt-3" vitals={latestVitals} onOpen={() => setTab("vitals")} />
            </SheetHeader>

            {/* Tabs */}
            <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col min-h-0">
              <TabsList className="mx-5 mt-3 bg-muted border border-border shrink-0 flex-wrap h-auto">
                <TabsTrigger value="summary">Summary</TabsTrigger>
                <TabsTrigger value="history">Past visits{pastWithNotes > 0 ? ` (${pastWithNotes})` : ""}</TabsTrigger>
                <TabsTrigger value="vitals">Vitals</TabsTrigger>
                <TabsTrigger value="results" data-tour-id="consult-results-tab">Results</TabsTrigger>
                <TabsTrigger value="notes">Notes</TabsTrigger>
                <TabsTrigger value="orders" data-tour-id="consult-orders-tab">Orders</TabsTrigger>
                <TabsTrigger value="prescribe">Prescribe</TabsTrigger>
                <TabsTrigger value="referral">Referral</TabsTrigger>
              </TabsList>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                {/* ── Results: read first on a results review, then on to the note ── */}
                <TabsContent value="results" className="mt-0">
                  <EncounterResults encounterId={encounterId} onWriteNotes={() => setTab("notes")} />
                </TabsContent>

                {/* ── Past visits: earlier encounters with their notes, readable here and printable per visit ── */}
                <TabsContent value="history" className="mt-0">
                  <PastVisits patientId={initialEncounter.patient_id} mrn={initialEncounter.mrn} currentEncounterId={encounterId} />
                </TabsContent>

                {/* ── Summary ── */}
                <TabsContent value="summary" className="mt-0 space-y-4">
                  {lastVisit && (
                    <button type="button" onClick={() => setTab("history")}
                      className="w-full rounded-md border border-blue-500/30 bg-blue-500/5 px-3 py-2 text-left transition-colors hover:bg-blue-500/10">
                      <p className="text-xs font-semibold uppercase tracking-wide text-blue-800 dark:text-blue-300">
                        Last visit · {visitDate(lastVisit, false)}
                        {lastVisit.department ? ` · ${lastVisit.department}` : ""}
                      </p>
                      <p className="line-clamp-2 text-sm text-foreground">
                        {lastVisit.chief_complaint || (lastVisit.notes[0] ? cleanNoteText(lastVisit.notes[lastVisit.notes.length - 1].assessment || lastVisit.notes[lastVisit.notes.length - 1].content) : "No notes on that visit")}
                      </p>
                      <p className="text-xs font-medium text-primary">All {pastVisits.length} earlier visit{pastVisits.length === 1 ? "" : "s"} →</p>
                    </button>
                  )}
                  <section>
                    <SectionLabel icon={<HeartPulse className="h-3.5 w-3.5" />} label="Latest Vitals" />
                    {latestVitals && (latestVitals.recorded_at || latestVitals.created_at) && (
                      <p className="-mt-1 mb-1.5 text-xs text-muted-foreground">
                        {new Date(latestVitals.recorded_at ?? latestVitals.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                        {latestVitals.recorded_by_name ? ` · ${latestVitals.recorded_by_name}` : ""}
                      </p>
                    )}
                    {latestVitals ? (
                      <div className="grid grid-cols-3 gap-2 text-sm">
                        <VitalCell label="BP" value={latestVitals.bp_systolic && latestVitals.bp_diastolic ? `${latestVitals.bp_systolic}/${latestVitals.bp_diastolic}` : "—"} />
                        <VitalCell label="Temp" value={latestVitals.temperature ? `${latestVitals.temperature}°C` : "—"} />
                        <VitalCell label="Pulse" value={latestVitals.pulse ? `${latestVitals.pulse} bpm` : "—"} />
                        <VitalCell label="SpO₂" value={latestVitals.spo2 ? `${latestVitals.spo2}%` : "—"} />
                        <VitalCell label="RR" value={latestVitals.respiratory_rate ?? "—"} />
                        <VitalCell label="Weight" value={latestVitals.weight ? `${latestVitals.weight}kg` : "—"} />
                        {(latestVitals.bmi || bmiOf(latestVitals.weight, latestVitals.height)) && <VitalCell label="BMI" value={String(latestVitals.bmi ?? bmiOf(latestVitals.weight, latestVitals.height))} />}
                      </div>
                    ) : <p className="text-xs text-muted-foreground">No vitals recorded yet.</p>}
                    {(profileData?.vitals ?? []).length > 1 && (
                      <div className="mt-2 overflow-x-auto rounded-md border">
                        <table className="w-full text-xs tabular-nums">
                          <thead className="bg-muted/40 text-xs uppercase text-muted-foreground">
                            <tr>{["When", "BP", "T °C", "Pulse", "RR", "SpO₂", "Wt", ""].map((h) => <th key={h} className="px-2 py-1 text-left font-medium">{h}</th>)}</tr>
                          </thead>
                          <tbody>
                            {(profileData?.vitals ?? []).slice(0, 5).map((v: any, i: number) => (
                              <tr key={v.id ?? i} className="border-t">
                                <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">
                                  {(v.recorded_at ?? v.created_at) ? new Date(v.recorded_at ?? v.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}
                                </td>
                                <td className="px-2 py-1">{v.bp_systolic && v.bp_diastolic ? `${v.bp_systolic}/${v.bp_diastolic}` : "—"}</td>
                                <td className="px-2 py-1">{v.temperature ?? "—"}</td>
                                <td className="px-2 py-1">{v.pulse ?? "—"}</td>
                                <td className="px-2 py-1">{v.respiratory_rate ?? "—"}</td>
                                <td className="px-2 py-1">{v.spo2 ? `${v.spo2}%` : "—"}</td>
                                <td className="px-2 py-1">{v.weight ?? "—"}</td>
                                <td className="px-2 py-1 text-right"><EditVitals vitals={v} /></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {latestVitals && (
                      <Button variant="link" size="sm" className="h-auto p-0 mt-1 text-xs gap-1"
                        onClick={() => {
                          const summary = vitalsText(latestVitals);
                          setNoteForm(f => ({ ...f, content: (f.content ? f.content + "\n" : "") + summary }));
                          setNoteMode("quick");  // the words land in the quick note, so it is the one shown
                          setTab("notes");
                        }}>
                        <Copy className="h-3 w-3" /> Insert into note
                      </Button>
                    )}
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<FileText className="h-3.5 w-3.5" />} label="Clinical Snapshot" />
                    <div className="space-y-1 text-sm">
                      <p><span className="text-muted-foreground">Chief Complaint:</span> {encounter.chief_complaint || "—"}</p>
                      <p><span className="text-muted-foreground">Active Problems:</span> {activeProblems.length === 0 ? "None" : activeProblems.map((p: any) => p.description).join(", ")}</p>
                    </div>
                  </section>
                  <Separator />
                  {/* The latest notes written out, so the summary reads like a handover. */}
                  <section>
                    <SectionLabel icon={<FileText className="h-3.5 w-3.5" />} label="Recent notes" />
                    {notes.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No notes on this visit yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {notes.slice(0, 3).map((n: any, i: number) => {
                          const text = (n.content && String(n.content).trim()) || ["subjective", "objective", "assessment", "plan"]
                            .filter((k) => n[k]).map((k) => `${k[0].toUpperCase()}: ${n[k]}`).join("\n") || "—";
                          return (
                            <div key={n.id ?? i} className="rounded-md border bg-muted/20 px-3 py-2">
                              <p className="mb-0.5 text-xs text-muted-foreground">
                                <span className="font-medium capitalize text-foreground/80">{n.note_title || String(n.note_type ?? "note").replace(/_/g, " ")}</span>
                                {n.author_name ? ` · ${n.author_name}` : ""}
                                {n.created_at ? ` · ${new Date(n.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                                {n.signed_at ? " · signed" : ""}
                              </p>
                              <p className="line-clamp-6 whitespace-pre-wrap text-sm leading-relaxed text-foreground">{cleanNoteText(text)}</p>
                            </div>
                          );
                        })}
                        <div className="flex gap-3">
                          {notes.length > 3 && (
                            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setTab("notes")}>All {notes.length} notes →</Button>
                          )}
                          {initialEncounter.mrn && (
                            <Button variant="link" size="sm" className="h-auto gap-1 p-0 text-xs" onClick={() => printNotes(initialEncounter.mrn, { encounter: encounterId })}>
                              <Printer className="h-3 w-3" /> Print this visit's notes
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                  <Separator />
                  {/* Drugs, tests, scans, surgery, pharmacy requests and charges too: the whole visit in order. */}
                  <section>
                    <SectionLabel icon={<HeartPulse className="h-3.5 w-3.5" />} label={admitted ? "Everything on this stay" : "Everything on this visit"} />
                    <StayActivity encounterId={encounterId} patientMrn={initialEncounter.mrn} />
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="Orders on this visit" />
                    {labOrders.length === 0 && prescriptions.length === 0 ? (
                      <p className="text-xs text-muted-foreground">Nothing ordered yet.</p>
                    ) : (
                      <ul className="space-y-1 text-xs">
                        {labOrders.map((o: any) => (
                          <li key={`l${o.id}`} className="flex items-center justify-between gap-2 rounded border px-2 py-1">
                            <span className="flex items-center gap-1.5"><FlaskConical className="h-3 w-3 text-amber-600" />{o.test_name}</span>
                            <Badge variant="outline" className="h-4 px-1.5 text-xs capitalize">{String(o.status ?? "ordered").replace(/_/g, " ")}</Badge>
                          </li>
                        ))}
                      </ul>
                    )}
                    <VisitDrugs encounterId={encounterId} ward={!!encounter?.bed_id} title="Medicines" className="mt-2" />
                    <Button variant="link" size="sm" className="h-auto p-0 mt-1 text-xs" onClick={() => setTab("results")}>Results and images →</Button>
                  </section>
                </TabsContent>

                {/* ── Vitals ── */}
                <TabsContent value="vitals" className="mt-0 space-y-3">
                  {/* What the nurse saved: the doctor reads it here (walkthrough, 8 Dec 2026). */}
                  {latestVitals ? (
                    <div className="rounded-md border bg-muted/30 p-3">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <p className="mr-auto text-xs font-medium text-muted-foreground">
                          Latest vitals{latestVitals.recorded_at || latestVitals.created_at
                            ? ` · ${new Date(latestVitals.recorded_at ?? latestVitals.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                          {latestVitals.recorded_by_name ? ` · ${latestVitals.recorded_by_name}` : ""} <VitalsCorrected v={latestVitals} />
                        </p>
                        <EditVitals vitals={latestVitals} label="Edit these vitals" />
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <VitalCell label="BP" value={latestVitals.bp_systolic && latestVitals.bp_diastolic ? `${latestVitals.bp_systolic}/${latestVitals.bp_diastolic}` : "—"} />
                        <VitalCell label="Temp" value={latestVitals.temperature ? `${latestVitals.temperature}°C` : "—"} />
                        <VitalCell label="Pulse" value={latestVitals.pulse ? `${latestVitals.pulse} bpm` : "—"} />
                        <VitalCell label="SpO₂" value={latestVitals.spo2 ? `${latestVitals.spo2}%` : "—"} />
                        <VitalCell label="RR" value={latestVitals.respiratory_rate ?? "—"} />
                        <VitalCell label="Weight" value={latestVitals.weight ? `${latestVitals.weight}kg` : "—"} />
                        {(latestVitals.bmi || bmiOf(latestVitals.weight, latestVitals.height)) && <VitalCell label="BMI" value={String(latestVitals.bmi ?? bmiOf(latestVitals.weight, latestVitals.height))} />}
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">No vitals recorded yet for this patient.</p>
                  )}
                  <p className="text-xs font-medium text-muted-foreground">Record a new set (only if they need re-taking)</p>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { key: "bp_systolic", label: "BP Systolic (mmHg)" },
                      { key: "bp_diastolic", label: "BP Diastolic (mmHg)" },
                      { key: "temperature", label: "Temperature (°C)", step: "0.1" },
                      { key: "pulse", label: "Pulse (bpm)" },
                      { key: "spo2", label: "SpO₂ (%)" },
                      { key: "respiratory_rate", label: "Respiratory Rate" },
                    ].map(f => (
                      <div key={f.key} className="space-y-1">
                        <Label>{f.label}</Label>
                        <Input type="number" step={f.step} value={(vitalsForm as any)[f.key]}
                          onChange={e => setVitalsForm(v => ({ ...v, [f.key]: e.target.value }))} />
                      </div>
                    ))}
                    <div className="space-y-1">
                      <Label>Weight (kg)</Label>
                      <Input type="number" step="0.1" value={vitalsForm.weight}
                        onChange={e => setVitalsForm(v => ({ ...v, weight: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label>Height (cm)</Label>
                      <Input type="number" step="0.5" value={vitalsForm.height}
                        onChange={e => setVitalsForm(v => ({ ...v, height: e.target.value }))} />
                    </div>
                    <p className="col-span-2 text-sm">BMI: <span className="font-semibold tabular-nums">{bmiOf(vitalsForm.weight, vitalsForm.height) || "-"}</span></p>
                  </div>
                  <Button className="w-full bg-teal-600 hover:bg-teal-700" disabled={vitalsMut.isPending} onClick={() => vitalsMut.mutate()}>
                    {vitalsMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save Vitals
                  </Button>
                </TabsContent>

                {/* ── Notes ── */}
                {/* In a bed: today's ward round note is written at the top, with the notes so far under it. */}
                <TabsContent value="notes" className="mt-0 flex flex-col gap-3 data-[state=inactive]:hidden">
                  {admitted && (
                    <div>
                      <p className="text-base font-semibold">Ward round note</p>
                      <p className="text-sm text-muted-foreground">
                        {notes.length ? "Write today's note here. The last note and the notes so far are under it." : "Write today's note here. It is the first on this stay."}
                      </p>
                    </div>
                  )}
                  {admitted && !!encounter.bed_id && <StayPrompts encounterId={encounterId} />}
                  {/* An outpatient's last note stays above the new one (client, 17 Dec 2026), in one line now; on the ward the new
                      note comes first and the last one under it (urology head, 22 Dec 2026). */}
                  <div className={cn("flex flex-col gap-3", admitted && "order-last")}>
                    <UploadedNotes patientId={(encounter as any).patient_id ?? (initialEncounter as any).patient_id} encounterId={encounterId} />
                    {lastNote && <LastNoteCard key={lastNote.id} note={lastNote} thisVisit={String(lastNote.encounter_id) === String(encounterId)} encounterId={encounterId}
                      signatures={notesData?.signatures} patientMrn={initialEncounter.mrn} onChanged={() => { invalidateAll(); void qc.invalidateQueries({ queryKey: ["past-visits-notes"] }); }} />}
                  </div>
                  <div className="order-last">
                    <NotesSoFar thisVisit={notes} earlier={pastVisits.flatMap((v: any) => v.notes ?? [])} encounterId={encounterId} onChanged={invalidateAll}
                      signatures={notesData?.signatures} patientMrn={initialEncounter.mrn} skipId={lastNote?.id} stay={admitted} />
                  </div>

                  {/* Two modes against one endpoint. The free-text path below is
                      deliberately preserved: it is the only consumer of the
                      note-title catalog, the route for nursing / handover /
                      referral / discharge note types, and the sanctioned escape
                      hatch when a patient is crashing and the SOAP gate would
                      be an obstacle. */}
                  <div className="flex gap-1 rounded-md border p-1">
                    {(["soap", "quick"] as const).map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setNoteMode(m)}
                        className={`flex-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                          noteMode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        {m === "soap" ? "SOAP note" : "Quick note"}
                      </button>
                    ))}
                  </div>

                  <WritingFor inpatient={admitted} where={admitted ? encounter.bed_label ?? null : encounter.clinic_specialty ?? encounter.department ?? null} />
                  <SignatureReminder />
                  {noteMode === "soap" ? (
                    <SoapNoteComposer
                      encounterId={encounterId}
                      patientId={patient?.id}
                      patientSex={patient?.gender}
                      patientName={patient?.full_name ?? patient?.name}
                      patientMeta={[patient?.gender, patient?.mrn && `MRN ${patient.mrn}`]
                        .filter(Boolean).join(" · ")}
                      allergies={patient?.allergies}
                      bloodGroup={patient?.blood_group}
                      genotype={patient?.genotype}
                      latestVitalsId={latestVitals?.id ?? null}
                      vitalsLine={vitalsText(latestVitals)}
                      department={encounter?.department}
                      resume={resumeNote}
                      lateFor={lateFor}
                      onSigned={() => { invalidateAll(); void qc.invalidateQueries({ queryKey: ["notes-to-finish"] }); setTab("orders"); }}
                    />
                  ) : (
                  <>
                  <div className="space-y-1">
                    <Label>Note Title</Label>
                    {noteTitles.length > 0 ? (
                      <Select value={noteForm.note_title_id || FREE_TEXT_TITLE} onValueChange={v => setNoteForm(f => ({ ...f, note_title_id: v === FREE_TEXT_TITLE ? "" : v }))}>
                        <SelectTrigger><SelectValue placeholder="Select a note title…" /></SelectTrigger>
                        <SelectContent>
                          {noteTitles.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.title}</SelectItem>)}
                          <SelectItem value={FREE_TEXT_TITLE}>Other / Free text…</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <Select value={noteForm.note_type} onValueChange={v => setNoteForm(f => ({ ...f, note_type: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="soap">SOAP</SelectItem>
                          <SelectItem value="general">General</SelectItem>
                          <SelectItem value="assessment">Assessment</SelectItem>
                          <SelectItem value="plan">Plan</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                  {noteTitles.length > 0 && !noteForm.note_title_id && (
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Free-text type</Label>
                      <Select value={noteForm.note_type} onValueChange={v => setNoteForm(f => ({ ...f, note_type: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="soap">SOAP</SelectItem>
                          <SelectItem value="general">General</SelectItem>
                          <SelectItem value="assessment">Assessment</SelectItem>
                          <SelectItem value="plan">Plan</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label>Content *</Label>
                    <Textarea rows={6} value={noteForm.content} onChange={e => setNoteForm(f => ({ ...f, content: e.target.value }))}
                      placeholder="Clinical note content..." className="font-mono text-sm" />
                  </div>
                  <Button className="w-full" disabled={!noteForm.content.trim() || noteMut.isPending} onClick={() => noteMut.mutate()}>
                    {noteMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Sign and save
                  </Button>
                  </>
                  )}
                </TabsContent>

                {/* ── Orders (Lab + Radiology) ── */}
                <TabsContent value="orders" className="mt-0 space-y-5">
                  <HmoServicesCheck encounterId={encounterId} title="HMO cover for this visit" />
                  {initialEncounter.patient_id && <HmoCover patientId={initialEncounter.patient_id} encounterId={encounterId} />}
                  <section className="space-y-2">
                    <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="Order Lab Test" />
                    <Input placeholder="Test name, e.g. FBC. Choose one, then the next" value={labForm.test_name}
                      onKeyDown={e => { if (e.key === "Enter" && labForm.test_name.trim()) { e.preventDefault(); addLab(labForm); } }}
                      onChange={e => { setLabForm(f => ({ ...f, test_name: e.target.value })); setLabSearch(e.target.value); }} />
                    {labCatalogResults.length > 0 && (
                      <div className="rounded-md border max-h-28 overflow-y-auto">
                        {labCatalogResults.map((t: any) => (
                          <button key={t.id} className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted"
                            onClick={() => addLab({ ...labForm, test_name: t.name, specimen_type: labForm.specimen_type || t.specimen_type || "" })}>
                            {t.name} {t.abbreviation ? `(${t.abbreviation})` : ""} <span className="text-muted-foreground">· {t.category}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <Select value={labForm.urgency} onValueChange={v => setLabForm(f => ({ ...f, urgency: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="routine">Routine</SelectItem>
                          <SelectItem value="urgent">Urgent</SelectItem>
                          <SelectItem value="stat">STAT</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input placeholder="Specimen type (optional)" value={labForm.specimen_type} onChange={e => setLabForm(f => ({ ...f, specimen_type: e.target.value }))} />
                    </div>
                    <OrderLines title="Tests to order" lines={labList.map((f) => [f.test_name, f.specimen_type].filter(Boolean).join(" · "))}
                      onRemove={(i) => setLabList((l) => l.filter((_, x) => x !== i))} />
                    <Button size="sm" className="w-full" disabled={!labDraft.length || labMut.isPending} onClick={() => labMut.mutate()}>
                      {labMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{labDraft.length > 1 ? `Order ${labDraft.length} lab tests` : "Order lab test"}
                    </Button>
                    {labOrders.length > 0 && (
                      <ul className="text-xs text-muted-foreground space-y-0.5">
                        {labOrders.slice(0, 4).map((o: any) => <li key={o.id}>· {o.test_name} — {o.status}</li>)}
                      </ul>
                    )}
                  </section>
                  <Separator />
                  <section className="space-y-2">
                    <SectionLabel icon={<ScanLine className="h-3.5 w-3.5" />} label="Order Radiology" />
                    {/* Catalog-backed: 211 real studies migrated from Hope.
                        Until now this form had no catalog at all — a modality
                        dropdown and a free-text body part, so "CT SCAN CHEST"
                        had to be reconstructed from two fields by hand. */}
                    <CatalogCombobox
                      value={radForm.test_name ?? ""}
                      onChange={v => setRadForm(f => ({ ...f, test_name: v }))}
                      onSelect={(o) => {
                        const name: string = o.label.toUpperCase();
                        // Infer modality from the study name so the existing
                        // modality field stays populated and the worklist keeps
                        // filtering correctly.
                        const guess = MODALITY_HINTS.find(([, re]) => re.test(name));
                        setRadForm(f => ({ ...f, test_name: o.label, modality: guess ? guess[0] : f.modality }));
                      }}
                      queryKey="opd-radiology-catalog"
                      fetcher={(q) => api.hospital.clinical.searchRadiologyCatalog(q)}
                      mapResults={(d) => (d?.tests ?? []).map((t: any) => ({ id: t.id, label: t.name }))}
                      placeholder="Search radiology studies…"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Select value={radForm.modality} onValueChange={v => setRadForm(f => ({ ...f, modality: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {["xray","ultrasound","ct","mri","ecg","echo","fluoroscopy","mammography","endoscopy","other"].map(m => (
                            <SelectItem key={m} value={m} className="uppercase">{m}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select value={radForm.urgency} onValueChange={v => setRadForm(f => ({ ...f, urgency: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="routine">Routine</SelectItem>
                          <SelectItem value="urgent">Urgent</SelectItem>
                          <SelectItem value="stat">STAT</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <Input placeholder="Body part (optional)" value={radForm.body_part} onChange={e => setRadForm(f => ({ ...f, body_part: e.target.value }))} />
                    <Textarea rows={2} placeholder="Clinical indication" value={radForm.clinical_indication} onChange={e => setRadForm(f => ({ ...f, clinical_indication: e.target.value }))} />
                    <AddAnother label="Add another scan" disabled={!radReady || radMut.isPending}
                      onClick={() => { setRadList((l) => [...l, radForm]); setRadForm({ ...emptyRad, urgency: radForm.urgency, clinical_indication: radForm.clinical_indication }); }} />
                    <OrderLines title="Scans to order" onRemove={(i) => setRadList((l) => l.filter((_, x) => x !== i))}
                      lines={radList.map((f) => [f.test_name || f.modality.toUpperCase(), f.body_part, f.urgency !== "routine" && f.urgency].filter(Boolean).join(" · "))} />
                    <Button size="sm" className="w-full" disabled={!(radList.length || radReady) || radMut.isPending} onClick={() => radMut.mutate()}>
                      {radMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{radList.length + (radReady ? 1 : 0) > 1 ? `Order ${radList.length + (radReady ? 1 : 0)} scans` : "Order scan"}
                    </Button>
                  </section>
                  <Separator />
                  <section className="space-y-2">
                    <SectionLabel icon={<Pill className="h-3.5 w-3.5" />} label="Order Medication" />
                    {prescribeForm}
                  </section>
                  <Separator />
                  <section className="space-y-2">
                    <SectionLabel icon={<Scissors className="h-3.5 w-3.5" />} label="Book Surgery" />
                    {/* Catalog-backed: 112 named procedures with surgeon fees,
                        migrated from Hope. Was free text. */}
                    <CatalogCombobox
                      value={theatreForm.procedure_name}
                      onChange={v => setTheatreForm(f => ({ ...f, procedure_name: v, service_id: undefined }))}
                      onSelect={o => setTheatreForm(f => ({ ...f, service_id: o.raw?.service_id ?? undefined }))}
                      queryKey="opd-surgery-catalog"
                      fetcher={(q) => api.hospital.clinical.searchSurgeryCatalog(q)}
                      mapResults={(d) => (d?.procedures ?? []).map((p: any) => ({
                        id: `${p.service_id ? "s" : "n"}${p.id}`,   // two lists: their numbers overlap
                        label: p.name,
                        raw: p,
                        sublabel: p.surgeon_fee ? `Surgeon fee ₦${Number(p.surgeon_fee).toLocaleString()}` : p.category_name,
                      }))}
                      placeholder="Search procedures…"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Select value={theatreForm.urgency} onValueChange={v => setTheatreForm(f => ({ ...f, urgency: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {["elective", "urgent", "emergency"].map(u => (
                            <SelectItem key={u} value={u} className="capitalize">{u}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select value={theatreForm.case_type} onValueChange={v => setTheatreForm(f => ({ ...f, case_type: v }))}>
                        <SelectTrigger><SelectValue placeholder="Case type" /></SelectTrigger>
                        <SelectContent>
                          {["general", "regional", "local", "sedation"].map(t => (
                            <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input placeholder="Theatre (optional)" value={theatreForm.theatre_name}
                        onChange={e => setTheatreForm(f => ({ ...f, theatre_name: e.target.value }))} />
                      <StaffNameInput kind="doctor" prefillMe placeholder="Surgeon (optional)" value={theatreForm.surgeon_id}
                        onChange={v => setTheatreForm(f => ({ ...f, surgeon_id: v }))} />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input type="date" value={theatreForm.scheduled_date}
                        onChange={e => setTheatreForm(f => ({ ...f, scheduled_date: e.target.value }))} />
                      <Input type="time" value={theatreForm.start_time}
                        onChange={e => setTheatreForm(f => ({ ...f, start_time: e.target.value }))} />
                    </div>
                    <Textarea rows={2} placeholder="Notes (optional)" value={theatreForm.notes}
                      onChange={e => setTheatreForm(f => ({ ...f, notes: e.target.value }))} />
                    <AddAnother label="Add another procedure" disabled={!theatreForm.procedure_name.trim() || theatreMut.isPending}
                      onClick={() => { setTheatreList((l) => [...l, theatreForm]); setTheatreForm((f) => ({ ...f, procedure_name: "", service_id: undefined, notes: "" })); }} />
                    <OrderLines title="Procedures to book" onRemove={(i) => setTheatreList((l) => l.filter((_, x) => x !== i))}
                      lines={theatreList.map((f) => [f.procedure_name, f.urgency, f.scheduled_date].filter(Boolean).join(" · "))} />
                    <Button size="sm" className="w-full" disabled={!(theatreList.length || theatreForm.procedure_name.trim()) || theatreMut.isPending} onClick={() => theatreMut.mutate()}>
                      {theatreMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{theatreList.length + (theatreForm.procedure_name.trim() ? 1 : 0) > 1 ? `Book ${theatreList.length + (theatreForm.procedure_name.trim() ? 1 : 0)} procedures` : "Book surgery"}
                    </Button>
                    {theatreCases.length > 0 && (
                      <ul className="text-xs text-muted-foreground space-y-0.5">
                        {theatreCases.slice(0, 4).map((c: any) => <li key={c.id}>· {c.procedure_name} — {c.status}</li>)}
                      </ul>
                    )}
                  </section>
                </TabsContent>

                {/* ── Prescribe ── */}
                <TabsContent value="prescribe" className="mt-0 space-y-3">
                  {prescribeForm}
                </TabsContent>

                {/* ── Referral ── */}
                <TabsContent value="referral" className="mt-0 space-y-3">
                  <div className="space-y-1">
                    <Label>Referring To *</Label>
                    <Input value={referralForm.referring_to} onChange={e => setReferralForm(f => ({ ...f, referring_to: e.target.value }))} placeholder="e.g. Cardiology Dept, Lagos Island General Hospital" />
                  </div>
                  <div className="space-y-1">
                    <Label>Reason for Referral *</Label>
                    <Textarea rows={3} value={referralForm.reason} onChange={e => setReferralForm(f => ({ ...f, reason: e.target.value }))} placeholder="Clinical reason for referral..." />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label>Urgency</Label>
                      <Select value={referralForm.urgency} onValueChange={v => setReferralForm(f => ({ ...f, urgency: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="routine">Routine</SelectItem>
                          <SelectItem value="urgent">Urgent</SelectItem>
                          <SelectItem value="emergency">Emergency</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1"><Label>Referring Doctor</Label><StaffNameInput kind="doctor" prefillMe value={referralForm.referring_doctor} onChange={v => setReferralForm(f => ({ ...f, referring_doctor: v }))} /></div>
                  </div>
                  <div className="space-y-1">
                    <Label>Additional Notes</Label>
                    <Textarea rows={2} value={referralForm.additional_notes} onChange={e => setReferralForm(f => ({ ...f, additional_notes: e.target.value }))} />
                  </div>
                  <Button className="w-full gap-1.5" disabled={!referralForm.referring_to.trim() || !referralForm.reason.trim() || referralMut.isPending} onClick={() => referralMut.mutate()}>
                    {referralMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}Generate Referral Letter
                  </Button>
                </TabsContent>
              </div>
            </Tabs>

            {/* Footer action bar */}
            <Separator className="shrink-0" />
            <div className="px-5 py-3 flex flex-wrap gap-2 shrink-0">
              {canBegin && (
                <p className="flex w-full items-center gap-2 rounded-md border border-blue-600/40 bg-blue-500/10 px-3 py-1.5 text-sm text-blue-900 dark:text-blue-200" data-tour-id="consult-begin-hint">
                  <Play className="h-4 w-4 shrink-0" />
                  <span><b>Not begun yet.</b> Press Begin consultation when the patient is with you; the row turns green. Writing the note begins it too.</span>
                </p>
              )}
              {canBegin && (
                <Button size="sm" className="gap-1.5 bg-blue-600 font-semibold text-white hover:bg-blue-700" data-tour-id="consult-begin" disabled={beginMut.isPending} onClick={() => beginMut.mutate()}
                        title="Starts the consultation: the patient is with you, and the row turns green">
                  {beginMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Begin consultation
                </Button>
              )}
              {canCall && (
                <Button size="sm" variant="outline" className="gap-1.5" disabled={callMut.isPending} onClick={() => callMut.mutate()}>
                  <PhoneCall className="h-3.5 w-3.5" /> Call Patient
                </Button>
              )}
              {canCallForResults && (
                <Button size="sm" className="gap-1.5 bg-teal-700 text-white hover:bg-teal-800" disabled={resultsCallMut.isPending} onClick={() => resultsCallMut.mutate()}
                        title="You have read the results: their number comes up on the queue and the waiting-room screen">
                  <PhoneCall className="h-3.5 w-3.5" /> {encounter?.results_called_at ? "Call again" : "Doctor will see you now"}
                </Button>
              )}
              {(plan || (status === "awaiting_results" && testsOut === 0)) && (
                <p className="flex w-full items-center gap-2 rounded-md border border-teal-600/40 bg-teal-500/10 px-3 py-1.5 text-sm text-teal-900 dark:text-teal-200">
                  <Hourglass className="h-4 w-4 shrink-0" />
                  <span><b>{testsOut === 0 ? "Results are ready." : plan === "returning" ? "Coming back for the results." : "Waiting for results."}</b>{" "}
                    {testsOut > 0 ? `${testsOn.length - testsOut} of ${testsOn.length} back.` : "Read them, then resume or end the consultation."}</span>
                  {testsOut > 0 && plan && (
                    <button type="button" className="ml-auto text-xs font-medium underline" disabled={endConsultMut.isPending} onClick={() => endConsultMut.mutate(plan === "waiting" ? "returning" : "waiting")}>
                      {plan === "waiting" ? "They are going home instead" : "They are waiting here instead"}</button>
                  )}
                </p>
              )}
              {ended && (
                <p className="flex w-full items-center gap-2 rounded-md border border-emerald-600/40 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-900 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0" /><span><b>Consultation ended.</b> {status === "pharmacy_dispensing" ? "The pharmacy gives the medicines next." : "The cashier is next."} You can still add a note here, or resume.</span>
                </p>
              )}
              {canReopen && (
                <Button size="sm" variant="outline" className="gap-1.5" disabled={reviewMut.isPending} onClick={() => reviewMut.mutate()}
                        title="The patient is with you again: the same consultation goes on, nothing more is charged">
                  {reviewMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Resume consultation
                </Button>
              )}
              {canPause && (
                <Button size="sm" variant="outline" className="gap-1.5" disabled={pauseMut.isPending} onClick={() => pauseMut.mutate()}>
                  <Pause className="h-3.5 w-3.5" /> Pause
                </Button>
              )}
              {canResume && (
                <Button size="sm" variant="outline" className="gap-1.5" disabled={resumeMut.isPending} onClick={() => resumeMut.mutate()}>
                  <Play className="h-3.5 w-3.5" /> Resume
                </Button>
              )}
              {canEndConsult && (
                <>
                  <Button size="sm" className="gap-1.5 bg-blue-700 hover:bg-blue-800" data-tour-id="consult-end" disabled={endConsultMut.isPending} onClick={endNow}
                          title="You are done with this patient. Nothing has to be prescribed or ordered first.">
                    {endConsultMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ChevronRight className="h-3.5 w-3.5" />} End consultation
                  </Button>
                  {testsOut > 0 && !plan && <>
                  <Button size="sm" variant="outline" className="gap-1.5 border-teal-600/50 text-teal-800 hover:bg-teal-500/10 dark:text-teal-300"
                          disabled={endConsultMut.isPending} onClick={() => endConsultMut.mutate("waiting")}
                          title="The patient stays in the hospital and keeps their place; you read the results and call them in. Nothing more is charged.">
                    <ChevronRight className="h-3.5 w-3.5" /> Waits for results
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 border-teal-600/50 text-teal-800 hover:bg-teal-500/10 dark:text-teal-300"
                          disabled={endConsultMut.isPending} onClick={() => endConsultMut.mutate("returning")}
                          title="The patient goes home and comes back for the results. Another day, the result review is charged; the same day, nothing.">
                    <CalendarPlus className="h-3.5 w-3.5" /> Returns for results
                  </Button>
                  </>}
                </>
              )}
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setUploading(true)}
                      title="Upload what the doctor wrote on paper, from this computer, to this visit">
                <UploadIcon className="h-3.5 w-3.5" /> Upload doctor's note
              </Button>
              {!admitted && status !== "discharged" && (
                <Button size="sm" variant="outline" className="gap-1.5" data-tour-id="consult-send-clinic" onClick={() => setSendOn(true)}
                        title="Refer the patient to another clinic today, such as the physician: same visit, same number">
                  <Share2 className="h-3.5 w-3.5" /> Send to another clinic
                </Button>
              )}
              <Button size="sm" variant="outline" className="gap-1.5" data-tour-id="consult-follow-up" onClick={() => setFollowUp(true)}>
                <CalendarPlus className="h-3.5 w-3.5" /> Book follow-up
              </Button>
              {!admitted && status !== "discharged" && (
                <Button size="sm" variant="outline" className="gap-1.5" data-tour-id="opd-request-admission" disabled={admitMut.isPending} onClick={() => admitMut.mutate()}>
                  <BedDouble className="h-3.5 w-3.5" /> Request Admission
                </Button>
              )}
              {canDischarge && (
                <Button size="sm" variant="outline" className="gap-1.5 border-green-500/40 text-green-600 hover:bg-green-500/10"
                  disabled={dischargeMut.isPending}
                  onClick={() => setDischargeText("")}>
                  <LogOut className="h-3.5 w-3.5" /> Discharge
                </Button>
              )}
              <Button size="sm" variant="ghost" className="gap-1.5 ml-auto"
                onClick={() => { navigate(`/hospital/patients/${initialEncounter.mrn}`); onClose(); }}>
                <ExternalLink className="h-3.5 w-3.5" /> Open Full Chart
              </Button>
            </div>
          </>
        )}
      </SheetContent>
      <BookAppointmentDialog open={followUp} onOpenChange={setFollowUp} type="follow_up"
        patient={{ id: initialEncounter.patient_id, mrn: initialEncounter.mrn, first_name: patient?.first_name, middle_name: patient?.middle_name, last_name: patient?.last_name }} />
      <Dialog open={endAsk !== null} onOpenChange={(o) => { if (!o) setEndAsk(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{endAsk === "draft" ? "Your note is not signed yet" : endAsk === "none" ? "End without a note?" : "End this consultation?"}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{endAsk === "draft"
            ? "It is not on the record until you press Sign note. You can sign it first, or end now and sign it later: it waits under Notes to finish, at the top of Queue & Flow."
            : endAsk === "none" ? "Nothing has been written for this consultation. You can end it as it is, or write a note first."
            : "Are you sure? You can open the patient's record at any time to add to it."}</p>
          {testsOut > 0 && !plan && (
            <div className="space-y-2 rounded-md border border-teal-600/40 bg-teal-500/10 px-3 py-2 text-sm">
              <p><b>{testsOut} {testsOut === 1 ? "test or scan is" : "tests or scans are"} not back.</b> To see the patient again with the results, choose one. They stay on the queue until you have read them.</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={endConsultMut.isPending} onClick={() => { setEndAsk(null); endConsultMut.mutate("waiting"); }}>Waits for results</Button>
                <Button size="sm" variant="outline" disabled={endConsultMut.isPending} onClick={() => { setEndAsk(null); endConsultMut.mutate("returning"); }}>Returns for results</Button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => { if (endAsk !== "sure") setTab("notes"); setEndAsk(null); }}>{endAsk === "draft" ? "Go and sign it" : endAsk === "none" ? "Write a note" : "Not yet"}</Button>
            <Button autoFocus data-tour-id="consult-end-yes" disabled={endConsultMut.isPending} onClick={() => { setEndAsk(null); endConsultMut.mutate(null); }}>{endAsk === "sure" ? "Yes, end it" : "End consultation"}</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={dischargeText !== null} onOpenChange={(o) => { if (!o) setDischargeText(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Discharge summary</DialogTitle></DialogHeader>
          {!!encounter.bed_id && <DischargeSteps encounterId={encounterId} patient={[patient?.first_name, patient?.last_name].filter(Boolean).join(" ") || undefined} />}
          <DischargeSummaryEditor encounterId={encounterId} value={dischargeText ?? ""} onChange={setDischargeText} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDischargeText(null)}>Cancel</Button>
            <Button className="bg-green-600 hover:bg-green-700" disabled={dischargeMut.isPending || !(dischargeText ?? "").trim() || summaryUnfinished(dischargeText ?? "")}
              onClick={() => dischargeMut.mutate((dischargeText ?? "").trim())}>
              {dischargeMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Discharge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {uploading && <ScannedNoteDialog open onOpenChange={setUploading} patientId={Number((encounter as any).patient_id ?? (initialEncounter as any).patient_id)}
        patientName={(encounter as any).patient_name ?? (initialEncounter as any).patient_name} encounterId={Number((encounter as any).id ?? (initialEncounter as any).id)} writtenBy={(encounter as any).consulting_doctor} />}
      {sendOn && <SendToClinicDialog visit={{ ...(initialEncounter as any), ...(encounter as any) }} onClose={() => setSendOn(false)} onSent={onClose} />}
    </Sheet>
  );
}

function VitalCell({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border border-border/60 px-2 py-1.5">
      <p className="text-xs text-muted-foreground uppercase">{label}</p>
      <p className="font-medium">{value}</p>
    </div>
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
