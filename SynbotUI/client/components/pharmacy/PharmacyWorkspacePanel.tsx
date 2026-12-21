import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useRef, useState } from "react";
import { handlePayFirst } from "@/lib/pay-first";
import { useAuth } from "@/components/AuthProvider";
import { SignaturePad } from "@/components/pharmacy/SignaturePad";
import { VisitDrugs } from "@/components/pharmacy/VisitDrugs";
import { ClaimSignature } from "@/components/pharmacy/ClaimSignature";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  User, Pill, ClipboardList, ShieldAlert, Undo2, PenLine, Eye,
  ExternalLink, HeartPulse, Loader2, XCircle, Percent, Ban
} from "lucide-react";
import { PriceCheckDialog } from "@/components/pharmacy/PriceCheckDialog";
import { RxChangeDialog, orderLine, changedFields } from "@/components/pharmacy/RxChangeDialog";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { SectionLabel, PANEL_WIDTH } from "@/components/shared/panel-shared";
import { HmoServicesCheck } from "@/components/hmo/HmoServicesCheck";
import { computeDispenseQuantity } from "@/lib/clinical-options";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { historyDate } from "@/components/shared/DepartmentHistory";
import { EncounterStoryPanel } from "@/components/patient/EncounterStoryPanel";
import { CoverAlert, type Cover } from "@/components/pharmacy/CoverAlert";
import { MedicationHistoryTab } from "@/components/pharmacy/MedicationHistoryTab";
import {
  StatusBadge, MedAdminStatusBadge, WorkflowProgress, DetailRow, elapsed,
} from "@/components/pharmacy/pharmacy-shared";

interface PharmacyWorkspacePanelProps {
  prescription: {
    id: string | number;
    patient_id?: string | number;
    patient_mrn?: string;
    patient_name?: string;
    patient_gender?: string;
    patient_dob?: string;
    drug_name?: string;
    dosage?: string;
    frequency?: string;
    route?: string;
    quantity?: number;
    unit?: string;
    status?: string;
    prescribed_at?: string;
  };
  onClose: () => void;
  initialTab?: string;
  /** Open another prescription from the same visit in this panel (the "All drugs on this visit" list). */
  onSwitch?: (rx: any) => void;
}

const emptyDispenseForm = { quantity_dispensed: "", batch_id: "", batch_number: "", expiry_date: "", unit_cost: "", counselling_given: false, counselling_notes: "",
  collected_by: "", posted_after: false, given_at: "" };
// the nurse collecting a visit's drugs: kept from one drug to the next, so a ward patient's ten drugs ask for the name once
const collector = new Map<string, string>();
const emptyAdministerForm = { dose_given: "", route: "", site: "", status: "given", omission_reason: "", witnessed_by: "", notes: "" };
const emptyReturnForm = { quantity_returned: "", reason: "", restock: false };

export function PharmacyWorkspacePanel({ prescription: initialRx, onClose, initialTab, onSwitch }: PharmacyWorkspacePanelProps) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState(initialTab ?? "detail");

  const [dispenseForm, setDispenseForm] = useState({ ...emptyDispenseForm });
  const [safetyAlert, setSafetyAlert] = useState<{ kind: "allergy" | "ddi"; items: any[]; message: string } | null>(null);
  const [administerForm, setAdministerForm] = useState({ ...emptyAdministerForm });

  // A staff discount is requested here and approved by an admin elsewhere; the
  // pharmacist never applies one on their own authority.
  const [discountRowId, setDiscountRowId] = useState<number | null>(null);
  const [discountForm, setDiscountForm] = useState({ amount: "", discount_type: "staff", reason: "" });
  const [returnRowId, setReturnRowId] = useState<string | number | null>(null);
  const [returnForm, setReturnForm] = useState({ ...emptyReturnForm });
  const [signatureRowId, setSignatureRowId] = useState<string | number | null>(null);
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [signNow, setSignNow] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [wrongIssue, setWrongIssue] = useState<any | null>(null);      // one issue of a ward drug to correct
  const [story, setStory] = useState<number | null>(null);      // a past visit opened from the History tab
  // brands by payer (pharmacy meeting, Dec 2026): the dispense refused a product this patient's payer does not get
  const [brandAlert, setBrandAlert] = useState<{ message: string; alternatives: any[] } | null>(null);
  const [changeTo, setChangeTo] = useState<any | null>(null);
  const [coverOpen, setCoverOpen] = useState(false);      // the HMO does not cover this drug: say what happens
  const accepted = useRef<Record<string, boolean>>({});

  const rxId = String(initialRx.id);
  const { roles: payFirstRoles, isPharmTech } = useAuth();

  const { data, isLoading } = useQuery({
    queryKey: ["pharmacy-panel-rx", rxId],
    queryFn: () => api.hospital.pharmacy.getRx(rxId),
    refetchInterval: 15_000,
  });
  const rx: typeof initialRx & Record<string, any> = { ...initialRx, ...(data?.prescription ?? {}) };

  // Every drug the doctor prescribed on this visit (training, 2 Dec 2026: "you can see all the drugs that are being
  // dispensed on that dispense page") - the queue lists one row per drug, so a patient with three drugs looked like
  // three unrelated patients and the pharmacist could not see the whole order in one place.
  const encounterId = rx.encounter_id ?? (initialRx as any).encounter_id;
  const { data: visitRx } = useQuery({
    queryKey: ["pharmacy-panel-visit-rx", encounterId],
    queryFn: () => api.hospital.pharmacy.listRx({ encounter_id: encounterId }),
    enabled: !!encounterId,
    staleTime: 15_000,
  });
  const visitDrugs: any[] = Array.isArray((visitRx as any)?.prescriptions) ? (visitRx as any).prescriptions
    : Array.isArray(visitRx) ? (visitRx as any) : [];
  // An HMO patient's visit: the pharmacist can open the visit's Royan claims form (the patient signs it here)
  const { data: visitBills } = useQuery({
    queryKey: ["rx-visit-bills", rx.encounter_id],
    queryFn: () => api.hospital.billing.listBills({ encounter_id: Number(rx.encounter_id) }),
    enabled: !!rx.encounter_id,
    staleTime: 60_000,
  });
  const hmoBill = (visitBills?.bills ?? []).find((b: any) => b.payer_type === "hmo" && b.status !== "void");
  const dispensingRecords: any[] = data?.dispensing_records ?? [];
  const marEntries: any[] = data?.mar_entries ?? [];
  const returns: any[] = data?.returns ?? [];
  const totalDispensed: number = data?.total_dispensed ?? 0;
  const remainingQuantity: number = data?.remaining_quantity ?? (Number(rx.quantity ?? 0) - totalDispensed);
  // What the course works out to (freq × duration, countable units) — shown so
  // the pharmacist can see the full-course figure even when the prescription
  // was saved with a bare "1" (P14b).
  // "2 tablets (500mg)": the doctor set tablets per dose, so the course is per dose x frequency x days
  const courseQty = computeDispenseQuantity(rx.frequency, rx.duration, rx.unit, /^(\d+(?:\.\d+)?)\s+[a-z]+?s?\s*\(/i.exec(String(rx.dosage ?? ""))?.[1]);
  const availableBatches: any[] = data?.available_batches ?? [];
  const [checkPrice, setCheckPrice] = useState<any | null>(null);      // the drug whose price is being checked
  const priceByCheck = !!data?.price_check?.private && !rx.is_open && (rx.status ?? "pending") === "pending";
  const noneInStock = !!data?.resolved_formulary_id && availableBatches.length === 0;      // only stock in date is given out

  const returnsByDispensing = new Map<string, number>();
  for (const r of returns) {
    const key = String(r.dispensing_id);
    returnsByDispensing.set(key, (returnsByDispensing.get(key) ?? 0) + Number(r.quantity_returned ?? 0));
  }

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["pharmacy-panel-rx", rxId] });
    void qc.invalidateQueries({ queryKey: ["pharmacy-panel-visit-rx", encounterId] });
    void qc.invalidateQueries({ queryKey: ["pharmacy-rx"] });
    void qc.invalidateQueries({ queryKey: ["pharmacy-stats"] });
    void qc.invalidateQueries({ queryKey: ["pharmacy-inventory"] });
    void qc.invalidateQueries({ queryKey: ["pharmacy-returns"] });
  };

  const dispenseMut = useMutation({
    mutationFn: (overrideFlags: Record<string, boolean> = {}) => { accepted.current = { ...accepted.current, ...overrideFlags }; return api.hospital.pharmacy.dispense(rxId, {
      quantity_dispensed: Number(dispenseForm.quantity_dispensed),
      batch_id: dispenseForm.batch_id ? Number(dispenseForm.batch_id) : undefined,
      batch_number: dispenseForm.batch_id ? undefined : (dispenseForm.batch_number || undefined),
      expiry_date: dispenseForm.batch_id ? undefined : (dispenseForm.expiry_date || undefined),
      unit_cost: dispenseForm.unit_cost ? Number(dispenseForm.unit_cost) : undefined,
      counselling_given: dispenseForm.counselling_given,
      counselling_notes: dispenseForm.counselling_notes || undefined,
      collected_by: isOpen ? dispenseForm.collected_by.trim() || undefined : undefined,
      given_at: isOpen && dispenseForm.posted_after && dispenseForm.given_at ? new Date(dispenseForm.given_at).toISOString() : undefined,
      ...accepted.current,
    }); },
    onSuccess: (res: any) => {
      if (res?.ok === false) {
        if (res.cover_alert) { setCoverOpen(true); void qc.invalidateQueries({ queryKey: ["pharmacy-panel-rx", rxId] }); return; }
        if (res.brand_alert) { setBrandAlert({ message: res.message, alternatives: res.alternatives ?? [] }); return; }
        if (res.allergy_alert) setSafetyAlert({ kind: "allergy", items: res.allergies ?? [], message: res.message });
        else if (res.ddi_alert) setSafetyAlert({ kind: "ddi", items: res.interactions ?? [], message: res.message });
        return;
      }
      toast({ title: isOpen ? "Issued for this shift" : "Dispensed",
        description: isOpen ? `${dispenseForm.quantity_dispensed} ${rx.unit ?? ""} to ${dispenseForm.collected_by.trim()} - billed to the patient's visit`
          : `${dispenseForm.quantity_dispensed} ${rx.unit ?? ""} given${res.remaining_quantity > 0 ? `, ${res.remaining_quantity} still to give` : ", nothing left to give"}` });
      if (isOpen) collector.set(String(encounterId), dispenseForm.collected_by.trim());
      setDispenseForm({ ...emptyDispenseForm, collected_by: isOpen ? dispenseForm.collected_by : "" });
      setSafetyAlert(null);
      setBrandAlert(null);
      accepted.current = {};
      invalidateAll();
      // walkthrough (9 Dec 2026): go on to the next drug on the visit; when the last one is given, an HMO patient signs
      const next = visitDrugs.find((d) => String(d.id) !== rxId && (isOpen ? ["pending"] : ["pending", "partially_dispensed"]).includes(d.status));
      if (next && onSwitch) {
        setTimeout(() => onSwitch({ ...initialRx, ...next }), 400);
      } else if (hmoBill && rx.encounter_id && !isOpen) {
        setSignNow(true);       // a ward patient signs when they go home, not at each shift's issue
      }
    },
    onError: async (e: any) => {
      if (await handlePayFirst(e, "prescription", rxId, payFirstRoles, toast)) return;
      toast({ title: "Failed to dispense", description: e.message, variant: "destructive" });
    },
  });

  const administerMut = useMutation({
    mutationFn: () => api.hospital.pharmacy.administer(rxId, {
      dose_given: administerForm.dose_given || undefined,
      route: administerForm.route || undefined,
      site: administerForm.site || undefined,
      status: administerForm.status,
      omission_reason: administerForm.omission_reason || undefined,
      witnessed_by: administerForm.witnessed_by || undefined,
      notes: administerForm.notes || undefined,
    }),
    onSuccess: () => {
      toast({ title: "Administration recorded" });
      setAdministerForm({ ...emptyAdministerForm });
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Failed to record administration", description: e.message, variant: "destructive" }),
  });

  // Out of stock / not given (pharmacy meeting, Dec 2026): recorded with the reason and taken off the bill
  const notGivenMut = useMutation({
    mutationFn: (reason: string) => api.hospital.pharmacy.notGiven(rxId, reason),
    onSuccess: (res: any) => { toast({ title: "Recorded as not given", description: res?.bill_note }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Could not record it", description: e.message, variant: "destructive" }),
  });
  const askNotGiven = () => {
    const reason = window.prompt(`${rx.drug_name ?? "This drug"} is not given. Why?`, "Out of stock");
    if (reason && reason.trim()) notGivenMut.mutate(reason.trim());
  };

  const cancelMut = useMutation({
    mutationFn: () => api.hospital.pharmacy.cancel(rxId, {}),
    onSuccess: () => { toast({ title: "Prescription cancelled" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Failed to cancel", description: e.message, variant: "destructive" }),
  });

  const discountMut = useMutation({
    mutationFn: () =>
      api.hospital.pharmacy.requestDispensingDiscount(discountRowId!, {
        amount: Number(discountForm.amount),
        discount_type: discountForm.discount_type,
        reason: discountForm.reason.trim() || undefined,
      }),
    onSuccess: () => {
      setDiscountRowId(null);
      setDiscountForm({ amount: "", discount_type: "staff", reason: "" });
      void qc.invalidateQueries({ queryKey: ["pharmacy-prescription", rx.id] });
      toast({
        title: "Discount sent for approval",
        description: "Nothing is deducted until an administrator approves it.",
      });
    },
    onError: (e: any) =>
      toast({ title: "Could not request it", description: e?.message, variant: "destructive" }),
  });

  const returnMut = useMutation({
    mutationFn: () => api.hospital.pharmacy.createReturn({
      dispensing_id: returnRowId,
      quantity_returned: Number(returnForm.quantity_returned),
      reason: returnForm.reason || undefined,
      restock: returnForm.restock,
    }),
    onSuccess: () => {
      toast({ title: "Return recorded" });
      setReturnRowId(null);
      setReturnForm({ ...emptyReturnForm });
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Failed to record return", description: e.message, variant: "destructive" }),
  });

  const signatureMut = useMutation({
    mutationFn: () => {
      if (!signatureRowId || !signatureFile) return Promise.reject();
      return api.hospital.pharmacy.uploadSignature(signatureRowId, signatureFile);
    },
    onSuccess: () => {
      toast({ title: "Signature captured" });
      setSignatureRowId(null);
      setSignatureFile(null);
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Upload failed", description: e.message, variant: "destructive" }),
  });

  const status = rx.status;
  // open (inpatient) prescription (pharmacy meeting, Dec 2026): the nurse collects it shift by shift until the doctor stops it
  const isOpen = !!rx.is_open;
  const canDispense  = (isOpen || remainingQuantity > 0) && !["cancelled", "returned", "discontinued"].includes(status ?? "");
  const setOpenMut = useMutation({
    mutationFn: (v: boolean) => api.hospital.pharmacy.setOpen(rxId, v),
    onSuccess: (_r: any, v: boolean) => { toast({ title: v ? "Now an open prescription" : "Now a one-off prescription" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Could not change it", description: e.message, variant: "destructive" }),
  });

  // The dispense form starts with what the doctor prescribed (the quantity still to give) and the drug's price, so
  // the pharmacist checks and confirms instead of typing. Filled once per prescription; their edits are kept.
  const prefilledFor = useRef<string | null>(null);
  // another drug of the visit opened in this panel: its alerts and overrides start afresh
  useEffect(() => { setBrandAlert(null); setSafetyAlert(null); accepted.current = {}; }, [rxId]);
  useEffect(() => {
    if (!data || prefilledFor.current === rxId || !canDispense) return;
    prefilledFor.current = rxId;
    setDispenseForm((f) => ({
      ...f,
      // a ward drug is taken shift by shift, so the amount is typed - unless a paper prescription already says how many
      quantity_dispensed: f.quantity_dispensed || (rx.is_open && !rx.paper_prescriber ? "" : remainingQuantity > 0 ? String(remainingQuantity) : ""),
      collected_by: f.collected_by || (rx.is_open ? collector.get(String(encounterId)) ?? "" : ""),
      unit_cost: f.unit_cost || (data.unit_price ? String(data.unit_price) : ""),
    }));
    if (!initialTab) setTab("dispense");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, rxId, canDispense]);
  const canAdminister = ["dispensed", "partially_dispensed"].includes(status ?? "");
  const canCancel    = !["dispensed", "cancelled"].includes(status ?? "");
  // the pharmacist may change the order until it is fully given (a product change only before any is given)
  const canChange    = !["dispensed", "cancelled", "returned"].includes(status ?? "");
  // after it is given it can still be corrected, with the reason (client, 17 Dec 2026); Hope's records stay as they were
  const canAmend     = status === "dispensed" && !isOpen && !rx.external_source;
  const changes: any[] = data?.changes ?? [];
  const afterChange = () => {
    prefilledFor.current = null;          // the price / quantity are filled again from the changed order
    setBrandAlert(null);
    accepted.current = {};
    setDispenseForm({ ...emptyDispenseForm });
    invalidateAll();
    void qc.invalidateQueries({ queryKey: ["pharmacy-panel-visit-rx", encounterId] });
  };
  const selectedBatch = availableBatches.find((b: any) => String(b.id) === dispenseForm.batch_id) ?? availableBatches[0];

  return (
    <>
    {story && <EncounterStoryPanel encounterId={story} patientName={rx.patient_name} patientMrn={rx.patient_mrn} onClose={() => setStory(null)} />}
    <Sheet open={!story} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.default, "overflow-y-auto p-0 flex flex-col border-l-4 border-l-primary")} side="right">
        {isLoading && !data ? (
          <LoadingSkeleton />
        ) : (
          <>
            {/* Header */}
            <SheetHeader className="px-5 pt-5 pb-4 border-b-2 border-primary/20 bg-primary/10 shrink-0">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <Pill className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base leading-tight" data-tour-id="pharmacy-panel-title">{rx.drug_name ?? "Prescription"}</SheetTitle>
                  <ShowMeHow guide="panel:pharmacy" className="-ml-2 h-6 gap-1 px-2 text-xs text-primary" />
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="text-xs text-muted-foreground">{rx.patient_name ?? `Patient ID ${rx.patient_id}`}</span>
                    {rx.patient_mrn && <Badge variant="outline" className="text-xs font-mono"><Mrn v={rx.patient_mrn} /></Badge>}
                    <StatusBadge status={status} given={totalDispensed} of={rx.quantity} ward={rx.is_open} pay={visitDrugs.find((d) => String(d.id) === rxId)?.pay_state} />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">Rx #{rx.id} · Prescribed {elapsed(rx.prescribed_at)} ago</p>
                  {hmoBill && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="border-violet-400 text-xs font-semibold text-violet-800 dark:text-violet-300">
                        HMO · {hmoBill.hmo_name ?? "insured"}{hmoBill.membership_id ? ` · ${hmoBill.membership_id}` : ""}
                      </Badge>
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs"
                        onClick={() => window.open(`#/hospital/billing/${hmoBill.id}/invoice?claims=1`, "_blank")}>
                        Claims form
                      </Button>
                    </div>
                  )}
                </div>
              </div>
              {visitDrugs.length > 0 && (
                <VisitDrugs drugs={visitDrugs} currentId={rxId} encounterId={encounterId} patient={rx.patient_name} nurse={collector.get(String(encounterId)) || dispenseForm.collected_by}
                  onIssued={(n) => { collector.set(String(encounterId), n); setDispenseForm((f) => ({ ...f, collected_by: n })); }}
                  onDone={() => { invalidateAll(); if (hmoBill) setSignNow(true); }}
                  onCheckPrice={data?.price_check?.private && payFirstRoles.some((r) => ["pharmacist", "pharm_tech", "admin"].includes(r)) ? setCheckPrice : undefined}
                  onPick={onSwitch ? (d) => onSwitch({ ...initialRx, ...d }) : undefined} />
              )}
            </SheetHeader>

            {/* Tabs */}
            <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col min-h-0">
              <TabsList className="mx-5 mt-3 bg-muted border border-border shrink-0 flex-wrap h-auto">
                <TabsTrigger value="detail">Detail</TabsTrigger>
                <TabsTrigger value="dispense">Dispense</TabsTrigger>
                <TabsTrigger value="administer">Administer</TabsTrigger>
                <TabsTrigger value="history">History</TabsTrigger>
                {rx.encounter_id && <TabsTrigger value="signature">Patient's signature</TabsTrigger>}
              </TabsList>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                {/* ── Detail ── */}
                <TabsContent value="detail" className="mt-0 space-y-4">
                  {/* HMO patient: what the plan covers on this visit, per item (walkthrough, 8 Dec 2026). Nothing for private. */}
                  {rx.encounter_id && <HmoServicesCheck encounterId={rx.encounter_id} />}
                  <section>
                    <SectionLabel icon={<User className="h-3.5 w-3.5" />} label="Patient" />
                    <DetailRow label="Name"   value={rx.patient_name} />
                    <DetailRow label="MRN"    value={rx.patient_mrn && <Mrn v={rx.patient_mrn} />} mono />
                    <DetailRow label="Gender" value={rx.patient_gender} />
                    <DetailRow label="DOB"    value={rx.patient_dob} />
                  </section>
                  <Separator />
                  {rx.patient_id && <LatestVitals patientId={rx.patient_id} />}
                  <Separator />
                  <section>
                    <SectionLabel icon={<Pill className="h-3.5 w-3.5" />} label="Prescription Details" />
                    <DetailRow label="Drug"        value={rx.drug_name} />
                    <DetailRow label="Dosage"      value={rx.dosage} />
                    <DetailRow label="Frequency"   value={rx.frequency} />
                    <DetailRow label="Duration"    value={rx.duration} />
                    <DetailRow label="Route"       value={rx.route} />
                    <DetailRow label="Quantity"    value={rx.quantity != null ? `${rx.quantity} ${rx.unit ?? ""}` : undefined} />
                    {courseQty != null && (
                      <p className="text-xs text-muted-foreground -mt-1 mb-1 pl-1">
                        Full course works out to <span className="font-medium text-foreground">{courseQty} {rx.unit ?? ""}</span>
                        <span className="text-muted-foreground"> ({rx.frequency} × {rx.duration})</span>
                        {Number(rx.quantity) !== courseQty && (
                          <span className="text-amber-600 dark:text-amber-400"> — prescribed as {rx.quantity}</span>
                        )}
                      </p>
                    )}
                    <DetailRow label="Special Instructions" value={rx.special_instructions} />
                    {rx.not_given_reason && <DetailRow label="Not given" value={rx.not_given_reason} />}
                    <PharmacyChanges rx={rx} changes={changes} />
                    {rx.asked_by_name && <DetailRow label="Asked for by" value={`${rx.asked_by_name} (ward)`} />}
                    <DetailRow label={rx.asked_by_name ? "Entered by" : "Prescribed by"} value={rx.paper_prescriber ? `${rx.paper_prescriber} (paper prescription)` : (rx.prescribed_by_name ?? (rx.prescribed_by ? "Unknown staff" : undefined))} />
                    <DetailRow label="Prescribed at" value={rx.prescribed_at
                      ? new Date(rx.prescribed_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
                      : undefined}
                    />
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<ClipboardList className="h-3.5 w-3.5" />} label="Workflow" />
                    <WorkflowProgress status={status} />
                    <p className="text-xs text-muted-foreground mt-2">
                      {marEntries.length > 0
                        ? `${marEntries.length} dose(s) administered, last ${elapsed(marEntries[0]?.admin_time)} ago`
                        : "No doses administered yet"}
                    </p>
                  </section>
                </TabsContent>

                {/* ── Dispense ── */}
                <TabsContent value="dispense" className="mt-0 space-y-4">
                  {status === "discontinued" && (
                    <p className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:bg-red-950/30 dark:text-red-200">
                      Stopped{rx.discontinued_at ? ` ${new Date(rx.discontinued_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}: {rx.discontinue_reason ?? "by the doctor"}. Nothing more goes out.
                    </p>
                  )}
                  {isOpen ? (
                  <section className="rounded-md border border-sky-300 bg-sky-50/60 p-3 text-sm space-y-1 dark:bg-sky-950/20">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-medium text-sky-900 dark:text-sky-200">Open prescription (ward)</p>
                      <p className="text-xs text-muted-foreground">Issued so far: <span className="font-semibold text-foreground">{totalDispensed} of {Number(rx.quantity ?? 0)} {rx.unit}</span></p>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {status === "dispensed" ? "Given in full. If the doctor keeps it going, issue more below. "
                        : "The nurse collects it shift by shift. Once the full quantity is issued it is done; if the patient goes home first, press Nothing more to give above. "}
                      Each issue is billed to the patient's visit as it goes out
                      {rx.dosage || rx.frequency ? ` (order: ${[rx.dosage, rx.frequency].filter(Boolean).join(", ")})` : ""}.
                    </p>
                    {totalDispensed === 0 && status === "pending" && (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={setOpenMut.isPending}
                        onClick={() => setOpenMut.mutate(false)}>Make it a one-off ({rx.quantity} {rx.unit}, billed whole)</Button>
                    )}
                  </section>
                  ) : (
                  <section className="rounded-md border p-3 text-sm flex items-center justify-between">
                    <div>
                      <p className="text-xs text-muted-foreground">Total Dispensed</p>
                      <p className="font-semibold">{totalDispensed} / {rx.quantity} {rx.unit}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-muted-foreground">Remaining</p>
                      <p className={cn("font-semibold", remainingQuantity > 0 ? "text-yellow-500" : "text-green-500")}>{remainingQuantity} {rx.unit}</p>
                      {totalDispensed === 0 && status === "pending" && rx.encounter_id && (
                        <button type="button" className="text-xs text-sky-700 underline dark:text-sky-400" disabled={setOpenMut.isPending}
                          onClick={() => setOpenMut.mutate(true)}>Make it open (ward, per shift)</button>
                      )}
                    </div>
                  </section>
                  )}

                  {data?.cover && data.cover.ok === false && !accepted.current.cover_ok && (
                    <CoverAlert rxId={rxId} drug={rx.drug_name} cover={data.cover as Cover} open={coverOpen} onOpenChange={setCoverOpen} onDone={invalidateAll} onNotGiven={askNotGiven}
                      onGiveAnyway={canDispense && Number(dispenseForm.quantity_dispensed) > 0 ? () => dispenseMut.mutate({ cover_ok: true }) : undefined} />
                  )}
                  {/* Brands by payer (pharmacy meeting, Dec 2026): the product this patient's payer gets */}
                  {data?.payer && (
                    <BrandBox payer={data.payer} check={brandAlert ? { ok: false, why: brandAlert.message } : data.brand_check}
                      alternatives={brandAlert?.alternatives?.length ? brandAlert.alternatives : (data.alternatives ?? [])}
                      canChange={canChange && totalDispensed === 0}
                      onPick={(alt) => { setChangeTo(alt); setChangeOpen(true); }}
                      onOverride={brandAlert ? () => { if (window.confirm("Give this product even though it is not on this patient's brand list?")) dispenseMut.mutate({ brand_override: true }); } : undefined} />
                  )}
                  {/* Discount before payment (pharmacy meeting, Dec 2026): asked here, approved by an admin from anywhere;
                      the bill cannot be paid until it is decided. The cashier does not give discounts. */}
                  {data?.bill?.billing_id && !data.bill.paid && (
                    data.bill.discount_status === "pending" ? (
                      <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                        Discount of ₦{Number(data.bill.discount).toLocaleString()} on bill {data.bill.bill_number} is waiting for an admin's approval - the bill cannot be paid until it is decided.
                      </p>
                    ) : (
                      <Button size="sm" variant="outline" className="gap-1.5" onClick={async () => {
                        const amt = window.prompt(`Discount on ${rx.drug_name ?? "this drug"} (bill ${data.bill.bill_number}, ₦${Number(data.bill.amount ?? 0).toLocaleString()}). Amount in naira:`);
                        if (!amt || !(Number(amt) > 0)) return;
                        const why = window.prompt("Why? (the admin sees this)");
                        if (!why || !why.trim()) return;
                        try {
                          await api.hospital.billing.requestDiscount(data.bill.billing_id, Number(amt), `Pharmacy - ${rx.drug_name ?? ""}: ${why.trim()}`);
                          toast({ title: "Discount sent for approval", description: "The admin is notified. The bill waits for the decision." });
                          invalidateAll();
                        } catch (e: any) { toast({ title: "Could not request it", description: e?.message, variant: "destructive" }); }
                      }}>
                        <Percent className="h-3.5 w-3.5" /> Request a discount (admin approves)
                      </Button>
                    )
                  )}
                  {Number(data?.bill?.extra_due) > 0 && (
                    <div className="rounded-md border-2 border-amber-400 bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
                      <p className="font-semibold text-amber-900 dark:text-amber-200">₦{Number(data.bill.extra_due).toLocaleString()} still to pay for the change</p>
                      <p className="text-xs text-amber-900/80 dark:text-amber-200/80">The drug was changed after it was paid (bill {data.bill.extra_bills}). Send the patient to the cashier for the difference before handing it over.</p>
                    </div>
                  )}
                  {(rx.original_order || canChange || canAmend) && (
                    <section className="rounded-md border p-3 text-sm space-y-2">
                      <div>
                        <p className="text-xs text-muted-foreground">{rx.original_order ? (canAmend ? "Given (changed by the pharmacy)" : "Giving (changed by the pharmacy)") : canAmend ? "Given" : "Prescribed"}</p>
                        <p className="font-medium">{orderLine(rx)}</p>
                        {rx.original_order && <p className="text-xs text-muted-foreground mt-0.5">Doctor wrote: {orderLine(rx.original_order)}</p>}
                        {changes.some((c) => ["amended_after_dispense", "taken_back"].includes(c.kind)) && (
                          <button type="button" className="mt-0.5 text-xs font-medium text-amber-700 underline dark:text-amber-400" onClick={() => setTab("detail")}>
                            Changed after it was given: see who and why
                          </button>
                        )}
                      </div>
                      {canAmend && (
                        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setChangeOpen(true)}>
                          <PenLine className="h-3.5 w-3.5" /> Wrong drug or amount? Change what was given
                        </Button>
                      )}
                      {canChange && (
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setChangeOpen(true)}>
                            <PenLine className="h-3.5 w-3.5" /> Change what is given
                          </Button>
                          {totalDispensed === 0 && (
                            <Button size="sm" variant="outline" className="gap-1.5 text-red-600 border-red-500/30 hover:bg-red-500/10"
                              disabled={notGivenMut.isPending} onClick={askNotGiven}>
                              <Ban className="h-3.5 w-3.5" /> Not given (out of stock)
                            </Button>
                          )}
                        </div>
                      )}
                    </section>
                  )}

                  {dispensingRecords.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No dispensing events recorded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {dispensingRecords.map((d: any) => {
                        const returned = returnsByDispensing.get(String(d.id)) ?? 0;
                        const returnable = Number(d.quantity_dispensed ?? 0) - returned;
                        if (Number(d.quantity_dispensed) === 0) return (   // replaced by a later change: kept, struck out
                          <p key={d.id} className="rounded-md border border-dashed px-2 py-1.5 text-xs text-muted-foreground">
                            <span className="line-through">{d.drug_name}</span> · taken back{d.amended_at ? ` ${new Date(d.amended_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}{d.amend_reason ? `: ${d.amend_reason}` : ""}
                          </p>
                        );
                        return (
                          <div key={d.id} className="rounded-md border p-2 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{d.quantity_dispensed} {d.unit} {isOpen ? "issued" : "dispensed"}{d.collected_by ? ` - collected by ${d.collected_by}` : ""}</span>
                              <span className="text-muted-foreground">{elapsed(d.dispensed_at)} ago</span>
                            </div>
                            <div className="text-muted-foreground">
                              {[d.batch_number && `Batch ${d.batch_number}`, d.expiry_date && `Exp ${d.expiry_date}`, `by ${d.dispensed_by_name ?? (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(d.dispensed_by)) ? "the pharmacy" : d.dispensed_by)}`].filter(Boolean).join(" · ")}
                            </div>
                            {d.posted_after && <p className="text-amber-600">Emergency - given {new Date(d.dispensed_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}, posted after</p>}
                            {d.counselling_given && <p className="text-green-500">Counselling given</p>}
                            {returned > 0 && <p className="text-orange-500">{returned} {d.unit} returned</p>}
                            {d.discount_status && d.discount_status !== "none" && (
                              <p className={cn(
                                "text-xs",
                                d.discount_status === "approved" ? "text-green-600"
                                  : d.discount_status === "rejected" ? "text-muted-foreground"
                                  : "text-amber-600",
                              )}>
                                {d.discount_status === "pending"
                                  ? `Discount of ₦${Number(d.discount).toLocaleString()} awaiting approval`
                                  : d.discount_status === "approved"
                                  ? `₦${Number(d.discount).toLocaleString()} discount approved`
                                  : "Discount rejected"}
                              </p>
                            )}
                            <div className="flex gap-2 pt-1">
                              {Number(d.total_cost) > 0 &&
                               (!d.discount_status || d.discount_status === "none" || d.discount_status === "rejected") && (
                                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs gap-1"
                                  onClick={() => { setDiscountRowId(d.id); setDiscountForm({ amount: "", discount_type: "staff", reason: "" }); }}>
                                  <Percent className="h-3 w-3" /> Request Discount
                                </Button>
                              )}
                              {returnable > 0 && isOpen && !d.external_source && (
                                <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-xs" onClick={() => setWrongIssue({ ...d, net: returnable })}>
                                  <PenLine className="h-3 w-3" /> Wrong drug or amount?
                                </Button>
                              )}
                              {returnable > 0 && (
                                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs gap-1"
                                  onClick={() => { setReturnRowId(d.id); setReturnForm({ ...emptyReturnForm }); }}>
                                  <Undo2 className="h-3 w-3" /> Record Return
                                </Button>
                              )}
                              {d.signature_url ? (
                                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs gap-1"
                                  onClick={() => window.open(api.hospital.pharmacy.signatureUrl(String(d.signature_url).split("/").pop()!), "_blank")}>
                                  <Eye className="h-3 w-3" /> View Signature
                                </Button>
                              ) : null}
                            </div>

                            {discountRowId === d.id && (
                              <div className="mt-2 space-y-2 rounded border border-amber-500/30 bg-amber-500/5 p-2">
                                <div className="grid grid-cols-2 gap-2">
                                  <Input
                                    type="number" min="0" step="10"
                                    placeholder={`Amount (max ₦${Number(d.total_cost ?? 0).toLocaleString()})`}
                                    value={discountForm.amount}
                                    onChange={e => setDiscountForm(f => ({ ...f, amount: e.target.value }))}
                                  />
                                  <select
                                    className="h-9 rounded-md border bg-background px-2 text-xs"
                                    value={discountForm.discount_type}
                                    onChange={e => setDiscountForm(f => ({ ...f, discount_type: e.target.value }))}
                                  >
                                    <option value="staff">Staff</option>
                                    <option value="staff_dependant">Staff dependant</option>
                                    <option value="goodwill">Goodwill</option>
                                    <option value="hardship">Hardship</option>
                                    <option value="other">Other</option>
                                  </select>
                                </div>
                                <Input
                                  placeholder="Reason (optional)"
                                  value={discountForm.reason}
                                  onChange={e => setDiscountForm(f => ({ ...f, reason: e.target.value }))}
                                />
                                <p className="text-xs text-muted-foreground">
                                  An administrator approves this before anything is deducted.
                                </p>
                                <div className="flex justify-end gap-2">
                                  <Button size="sm" variant="ghost" className="h-7 text-xs"
                                    onClick={() => setDiscountRowId(null)}>Cancel</Button>
                                  <Button size="sm" className="h-7 text-xs"
                                    disabled={discountMut.isPending || !(Number(discountForm.amount) > 0)}
                                    onClick={() => discountMut.mutate()}>
                                    {discountMut.isPending && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                                    Send for approval
                                  </Button>
                                </div>
                              </div>
                            )}

                            {returnRowId === d.id && (
                              <div className="mt-2 rounded border border-orange-500/30 bg-orange-500/5 p-2 space-y-2">
                                <div className="grid grid-cols-2 gap-2">
                                  <Input placeholder={`Qty (max ${returnable})`} type="number" value={returnForm.quantity_returned}
                                    onChange={e => setReturnForm(f => ({ ...f, quantity_returned: e.target.value }))} />
                                  <div className="flex items-center gap-1.5">
                                    <Checkbox id={`restock-${d.id}`} checked={returnForm.restock}
                                      onCheckedChange={v => setReturnForm(f => ({ ...f, restock: !!v }))} />
                                    <Label htmlFor={`restock-${d.id}`} className="text-xs cursor-pointer">Restock</Label>
                                  </div>
                                </div>
                                <Input placeholder="Reason (optional)" value={returnForm.reason}
                                  onChange={e => setReturnForm(f => ({ ...f, reason: e.target.value }))} />
                                <div className="flex gap-2">
                                  <Button size="sm" variant="outline" className="h-6 text-xs flex-1" onClick={() => setReturnRowId(null)}>Cancel</Button>
                                  <Button size="sm" className="h-6 text-xs flex-1"
                                    disabled={!returnForm.quantity_returned || Number(returnForm.quantity_returned) > returnable || returnMut.isPending}
                                    onClick={() => returnMut.mutate()}>
                                    {returnMut.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Submit
                                  </Button>
                                </div>
                              </div>
                            )}

                            {signatureRowId === d.id && (
                              <div className="mt-2 rounded border border-border bg-muted/30 p-2 space-y-2">
                                <SignaturePad onChange={setSignatureFile} />
                                <Input type="file" accept="image/png,image/jpeg,image/webp" className="text-xs"
                                  title="Or upload a signature image from the signature tablet"
                                  onChange={e => setSignatureFile(e.target.files?.[0] ?? null)} />
                                <div className="flex gap-2">
                                  <Button size="sm" variant="outline" className="h-6 text-xs flex-1" onClick={() => setSignatureRowId(null)}>Cancel</Button>
                                  <Button size="sm" className="h-6 text-xs flex-1" disabled={!signatureFile || signatureMut.isPending}
                                    onClick={() => signatureMut.mutate()}>
                                    {signatureMut.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Save signature
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {safetyAlert && (
                    <div className="rounded-md border border-red-500/40 bg-red-500/5 p-3 space-y-2">
                      <div className="flex items-center gap-1.5 text-red-500 text-sm font-medium">
                        <ShieldAlert className="h-4 w-4" /> {safetyAlert.kind === "allergy" ? "Allergy Alert" : "Drug Interaction Alert"}
                      </div>
                      <p className="text-xs text-muted-foreground">{safetyAlert.message}</p>
                      <ul className="text-xs space-y-1">
                        {safetyAlert.items.map((it: any, i: number) => (
                          <li key={i} className="text-red-700 dark:text-red-400">
                            {safetyAlert.kind === "allergy"
                              ? `${it.allergen} — ${it.severity}${it.reaction ? ` (${it.reaction})` : ""}`
                              : `${it.drug} — ${it.severity}${it.description ? `: ${it.description}` : ""}`}
                          </li>
                        ))}
                      </ul>
                      <Button size="sm" variant="destructive" className="w-full" disabled={dispenseMut.isPending}
                        onClick={() => dispenseMut.mutate(safetyAlert.kind === "allergy" ? { override_allergy: true } : { acknowledge_ddi: true })}>
                        {dispenseMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                        Override & Dispense
                      </Button>
                    </div>
                  )}

                  {canDispense && !safetyAlert && (
                    <section className="space-y-2 border-t pt-3" data-tour-id="pharmacy-dispense-form">
                      <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{!isOpen ? "Dispense" : status === "dispensed" ? "Issue more" : "Issue for this shift"}</Label>
                      {isOpen && (
                        <div className="space-y-2 rounded-md border p-2">
                          <div className="space-y-1">
                            <Label className="text-xs">Collected by <span className="text-muted-foreground">(the nurse taking it to the ward)</span></Label>
                            <StaffNameInput kind="nurse" value={dispenseForm.collected_by}
                              onChange={v => setDispenseForm(f => ({ ...f, collected_by: v }))} />
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Checkbox id="posted-after" checked={dispenseForm.posted_after}
                              onCheckedChange={v => setDispenseForm(f => ({ ...f, posted_after: !!v }))} />
                            <Label htmlFor="posted-after" className="text-xs cursor-pointer">Emergency - it was given first, posting it now</Label>
                          </div>
                          {dispenseForm.posted_after && (
                            <div className="space-y-1">
                              <Label className="text-xs">When it was given</Label>
                              <Input type="datetime-local" value={dispenseForm.given_at}
                                onChange={e => setDispenseForm(f => ({ ...f, given_at: e.target.value }))} />
                            </div>
                          )}
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label className="text-xs">Quantity <span className="text-muted-foreground">{isOpen ? "(for this shift)" : `(prescribed ${remainingQuantity} ${rx.unit ?? ""} to give)`}</span></Label>
                          <Input placeholder={isOpen ? "Quantity for this shift" : `Quantity (max ${remainingQuantity})`} type="number" value={dispenseForm.quantity_dispensed}
                            onChange={e => setDispenseForm(f => ({ ...f, quantity_dispensed: e.target.value }))} />
                        </div>
                        <div className="space-y-1">
                          {/* The SELLING price of one (what the patient pays), never what the stock cost (pharmacy meeting, Dec 2026) */}
                          <Label className="text-xs">Selling price, per {(rx.unit ?? "unit").toString().toLowerCase()} (₦) <span className="text-muted-foreground">{data?.unit_price ? "as billed / price list" : "not on the price list - enter it"}</span></Label>
                          <Input placeholder="Selling price" type="number" value={dispenseForm.unit_cost} readOnly={(isPharmTech || priceByCheck) && !!data?.unit_price}
                            title={isPharmTech ? "Only a pharmacist changes the price - for less, request a discount after dispensing" : undefined}
                            onChange={e => setDispenseForm(f => ({ ...f, unit_cost: e.target.value }))} />
                          {priceByCheck && !isPharmTech && (
                            <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setCheckPrice(rx)}>Change price</button>
                          )}
                          {Number(dispenseForm.unit_cost) > 0 && Number(dispenseForm.quantity_dispensed) > 0 && (
                            <p className="text-xs text-muted-foreground">
                              {dispenseForm.quantity_dispensed} × ₦{Number(dispenseForm.unit_cost).toLocaleString()} = <span className="font-medium text-foreground">₦{(Number(dispenseForm.quantity_dispensed) * Number(dispenseForm.unit_cost)).toLocaleString()}</span>
                            </p>
                          )}
                          {selectedBatch?.selling_price != null && Number(selectedBatch.selling_price) > 0 && (
                            <p className="text-xs text-violet-700 dark:text-violet-400">Batch {selectedBatch.batch_number} sells at its own price: ₦{Number(selectedBatch.selling_price).toLocaleString()}</p>
                          )}
                        </div>
                        {availableBatches.length > 0 ? (
                          <div className="col-span-2 space-y-1">
                            <Label className="text-xs">Stock batch <span className="text-muted-foreground">(oldest first is right almost always)</span></Label>
                            <Select value={dispenseForm.batch_id || "auto"} onValueChange={v => setDispenseForm(f => ({ ...f, batch_id: v === "auto" ? "" : v }))}>
                              <SelectTrigger><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="auto">FIFO — recommended</SelectItem>
                                {availableBatches.map((b: any) => (
                                  <SelectItem key={b.id} value={String(b.id)}>
                                    {b.batch_number} — exp {b.expiry_date ?? "n/a"} — {b.quantity_on_hand} left
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ) : (
                          <>
                            {noneInStock && (
                              <p className="col-span-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                                Not in stock: none on the shelf is in date, so it cannot be dispensed. If you have it, receive it in Inventory or correct its count and expiry date there. To give another drug, change the prescription.
                              </p>
                            )}
                            {/* No stock batch on record for this drug: the pack's batch and expiry, only if you want them on record */}
                            <div className="space-y-1">
                              <Label className="text-xs">Batch number <span className="text-muted-foreground">(optional - printed on the pack)</span></Label>
                              <Input placeholder="e.g. B2304" value={dispenseForm.batch_number}
                                onChange={e => setDispenseForm(f => ({ ...f, batch_number: e.target.value }))} />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Expiry date <span className="text-muted-foreground">(optional)</span></Label>
                              <Input type="date" value={dispenseForm.expiry_date}
                                onChange={e => setDispenseForm(f => ({ ...f, expiry_date: e.target.value }))} />
                            </div>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Checkbox id="counselling" checked={dispenseForm.counselling_given}
                          onCheckedChange={v => setDispenseForm(f => ({ ...f, counselling_given: !!v }))} />
                        <Label htmlFor="counselling" className="text-xs cursor-pointer">Counselling given</Label>
                      </div>
                      {dispenseForm.counselling_given && (
                        <Textarea rows={2} placeholder="Counselling notes" value={dispenseForm.counselling_notes}
                          onChange={e => setDispenseForm(f => ({ ...f, counselling_notes: e.target.value }))} />
                      )}
                      <Button size="sm" className="w-full gap-1.5" data-tour-id="pharmacy-dispense-button"
                        disabled={noneInStock || !dispenseForm.quantity_dispensed.trim() || (!isOpen && Number(dispenseForm.quantity_dispensed) > remainingQuantity)
                          || (isOpen && (!dispenseForm.collected_by.trim() || (dispenseForm.posted_after && !dispenseForm.given_at))) || dispenseMut.isPending}
                        onClick={() => dispenseMut.mutate({})}>
                        {dispenseMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pill className="h-3.5 w-3.5" />}
                        {isOpen ? "Issue" : "Dispense"}
                      </Button>
                    </section>
                  )}
                </TabsContent>

                {/* ── Administer ── */}
                <TabsContent value="administer" className="mt-0 space-y-4">
                  {marEntries.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No administration events recorded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {marEntries.map((m: any) => (
                        <div key={m.id} className="rounded-md border p-2 text-xs space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">{m.dose_given} {m.route ? `· ${m.route}` : ""}{m.site ? ` · ${m.site}` : ""}</span>
                            <MedAdminStatusBadge status={m.status} />
                          </div>
                          <p className="text-muted-foreground">By {m.administered_by} · {elapsed(m.admin_time)} ago{m.witnessed_by ? ` · Witnessed by ${m.witnessed_by}` : ""}</p>
                          {m.omission_reason && <p className="text-orange-500">Reason: {m.omission_reason}</p>}
                          {m.notes && <p className="text-muted-foreground">{m.notes}</p>}
                        </div>
                      ))}
                    </div>
                  )}

                  {canAdminister && (
                    <section className="space-y-2 border-t pt-3">
                      <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Record Administration</Label>
                      <div className="grid grid-cols-2 gap-2">
                        <Input placeholder="Dose given" value={administerForm.dose_given || rx.dosage || ""}
                          onChange={e => setAdministerForm(f => ({ ...f, dose_given: e.target.value }))} />
                        <Input placeholder="Route" value={administerForm.route || rx.route || ""}
                          onChange={e => setAdministerForm(f => ({ ...f, route: e.target.value }))} />
                        <Input placeholder="Site (optional)" value={administerForm.site}
                          onChange={e => setAdministerForm(f => ({ ...f, site: e.target.value }))} />
                        <Select value={administerForm.status} onValueChange={v => setAdministerForm(f => ({ ...f, status: v }))}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {["given", "refused", "held", "not_available", "omitted"].map(s => (
                              <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {administerForm.status !== "given" && (
                        <Input placeholder="Reason" value={administerForm.omission_reason}
                          onChange={e => setAdministerForm(f => ({ ...f, omission_reason: e.target.value }))} />
                      )}
                      <StaffNameInput kind="nurse" placeholder="Witnessed by (optional)" value={administerForm.witnessed_by}
                        onChange={v => setAdministerForm(f => ({ ...f, witnessed_by: v }))} />
                      <Textarea rows={2} placeholder="Notes (optional)" value={administerForm.notes}
                        onChange={e => setAdministerForm(f => ({ ...f, notes: e.target.value }))} />
                      <Button size="sm" className="w-full gap-1.5" disabled={administerMut.isPending} onClick={() => administerMut.mutate()}>
                        {administerMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardList className="h-3.5 w-3.5" />}
                        Record Administration
                      </Button>
                    </section>
                  )}
                </TabsContent>

              {/* ── Signature: the HMO patient signs the visit's claims form on the tablet (walkthrough, 8 Dec 2026) ── */}
              {rx.encounter_id && (
                <TabsContent value="signature" className="mt-0 space-y-3">
                  <ClaimSignature encounterId={rx.encounter_id} />
                </TabsContent>
              )}

              <TabsContent value="history" className="mt-0">
                {/* The complete regimen, built from what was dispensed. */}
                <MedicationHistoryTab patientId={rx.patient_id} patientName={rx.patient_name} onStory={setStory} />
              </TabsContent>
              </div>
            </Tabs>

            {/* Footer action bar */}
            <Separator className="shrink-0" />
            <div className="px-5 py-3 flex flex-wrap gap-2 shrink-0">
              {canDispense && tab !== "dispense" && (
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setTab("dispense")}>
                  <Pill className="h-3.5 w-3.5" /> Go to Dispense
                </Button>
              )}
              {canAdminister && (
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setTab("administer")}>
                  <ClipboardList className="h-3.5 w-3.5" /> Administer
                </Button>
              )}
              {canCancel && (
                <Button size="sm" variant="outline" className="gap-1.5 text-red-500 border-red-500/30 hover:bg-red-500/10"
                  disabled={cancelMut.isPending}
                  onClick={() => { if (window.confirm("Cancel this prescription?")) cancelMut.mutate(); }}>
                  <XCircle className="h-3.5 w-3.5" /> Cancel
                </Button>
              )}
              <Button size="sm" variant="ghost" className="gap-1.5 ml-auto"
                disabled={!rx.patient_mrn}
                onClick={() => { if (rx.patient_mrn) { navigate(`/hospital/patients/${rx.patient_mrn}`); onClose(); } }}>
                <ExternalLink className="h-3.5 w-3.5" /> Open Patient Record
              </Button>
            </div>
          </>
        )}
      </SheetContent>
      {checkPrice && (
        <PriceCheckDialog rxId={checkPrice.id} canEdit={!isPharmTech} onClose={() => setCheckPrice(null)}
          onDone={(price) => {
            const d = checkPrice;
            setCheckPrice(null);
            if (String(d.id) === rxId) { setDispenseForm((f) => ({ ...f, unit_cost: String(price) })); setTab("dispense"); }
            else onSwitch?.({ ...initialRx, ...d });
          }} />
      )}
      <RxChangeDialog rx={rx} open={changeOpen} onOpenChange={(o) => { setChangeOpen(o); if (!o) setChangeTo(null); }} onDone={afterChange} partlyGiven={totalDispensed > 0 && isOpen} givenQty={totalDispensed}
        bill={data?.bill ?? null} currentPrice={data?.unit_price ? Number(data.unit_price) : undefined} initialDrug={changeTo} canTakeBack={totalDispensed > 0 && !isOpen} />
      {wrongIssue && (
        <RxChangeDialog open issueId={Number(wrongIssue.id)} canTakeBack partlyGiven={false} givenQty={wrongIssue.net}
          rx={{ ...rx, original_order: null, drug_name: wrongIssue.drug_name, quantity: wrongIssue.net, unit: wrongIssue.unit }}
          onOpenChange={(o) => { if (!o) setWrongIssue(null); }} onDone={afterChange} />
      )}
      {/* The visit's drugs are all given: the HMO patient signs the claims form now (walkthrough, 9 Dec 2026) */}
      <Dialog open={signNow} onOpenChange={setSignNow}>
        <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Claims form signatures</DialogTitle></DialogHeader>
          {rx.encounter_id && <ClaimSignature encounterId={rx.encounter_id} onClose={() => setSignNow(false)} />}
          <Button variant="ghost" size="sm" onClick={() => setSignNow(false)}>Later (Patient's signature tab)</Button>
        </DialogContent>
      </Dialog>
    </Sheet>
    </>
  );
}

/** The last vitals taken, whichever visit they were taken on: read before the dose is checked (client, 17 Dec 2026). */
function LatestVitals({ patientId }: { patientId: string | number }) {
  const { data, isLoading } = useQuery({ queryKey: ["rx-latest-vitals", String(patientId)], queryFn: () => api.hospital.nursing.listVitals(patientId), staleTime: 60_000 });
  const v: any = (data?.vitals ?? [])[0];
  const items: [string, any, string][] = v ? [
    ["Weight", v.weight ?? v.weight_kg, "kg"], ["Blood pressure", v.bp_systolic ? `${v.bp_systolic}/${v.bp_diastolic ?? "?"}` : null, "mmHg"],
    ["Temperature", v.temperature, "°C"], ["Pulse", v.pulse, "bpm"], ["SpO₂", v.spo2, "%"], ["Breathing", v.respiratory_rate, "/min"],
    ["Height", v.height ?? v.height_cm, "cm"], ["Blood sugar", v.blood_glucose ?? v.rbs, "mg/dl"],
  ].filter((x) => x[1] != null && x[1] !== "") as [string, any, string][] : [];
  return (
    <section>
      <SectionLabel icon={<HeartPulse className="h-3.5 w-3.5" />} label="Most recent vitals" />
      {isLoading ? <Skeleton className="h-12 w-full" /> : items.length === 0 ? <p className="text-xs text-muted-foreground">No vitals on record for this patient.</p> : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {items.map(([label, value, unit]) => (
              <div key={label} className="rounded-md border bg-muted/30 px-2.5 py-1.5">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-sm font-semibold">{value} <span className="text-xs font-normal text-muted-foreground">{unit}</span></p>
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">Taken {historyDate(v.recorded_at)}{v.recorded_by_name ? ` by ${v.recorded_by_name}` : ""}</p>
        </>
      )}
    </section>
  );
}

/** Who pays, whether the prescribed product is one their payer gets, and the products that stand in for it. */
function BrandBox({ payer, check, alternatives, canChange, onPick, onOverride }: {
  payer: any; check?: { ok: boolean; why?: string } | null; alternatives: any[]; canChange: boolean;
  onPick: (alt: any) => void; onOverride?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const bad = check && check.ok === false;
  const others = alternatives.filter((a) => !a.current);
  if (!bad && others.length === 0) {
    return <p className="text-xs text-muted-foreground">Paying: <span className="font-medium text-foreground">{payer.kind === "hmo" ? `HMO${payer.hmo_name ? ` · ${payer.hmo_name}` : ""}` : payer.kind === "staff" ? "Staff scheme" : "Private"}</span></p>;
  }
  const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;
  return (
    <section className={cn("rounded-md border p-3 text-sm space-y-2", bad ? "border-2 border-red-400 bg-red-50 dark:bg-red-950/20" : "")}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs">Paying: <span className="font-semibold">{payer.kind === "hmo" ? `HMO${payer.hmo_name ? ` · ${payer.hmo_name}` : ""}` : payer.kind === "staff" ? "Staff scheme" : "Private"}</span></p>
        {!bad && <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setOpen((o) => !o)}>{open ? "Hide" : `Other products of this drug (${others.length})`}</Button>}
      </div>
      {bad && <p className="font-medium text-red-700 dark:text-red-300">{check?.why}</p>}
      {(bad || open) && (
        <ul className="divide-y rounded border bg-background">
          {alternatives.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
              <span className="min-w-0">
                <span className={cn("font-medium", a.current && "underline")}>{a.name}</span>
                <span className="text-muted-foreground"> · {a.price != null ? naira(a.price) : "no price"} · {a.on_hand > 0 ? `${Number(a.on_hand).toLocaleString()} in stock` : "out of stock"}</span>
                {!a.payer_ok && <span className="ml-1 text-red-600">not for this patient</span>}
                {a.current && <span className="ml-1 text-muted-foreground">(prescribed)</span>}
              </span>
              {!a.current && a.payer_ok && canChange && (
                <Button size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" onClick={() => onPick(a)}>Give this instead</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {bad && !canChange && <p className="text-xs text-muted-foreground">Part of it was given already: change the quantity, or mark the rest not given.</p>}
      {onOverride && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onOverride}>Give it anyway</Button>}
    </section>
  );
}

/** The doctor's order and what the pharmacy changed (who, when, why, and what the bill did). */
function PharmacyChanges({ rx, changes }: { rx: Record<string, any>; changes: any[] }) {
  if (!rx.original_order && changes.length === 0) return null;
  return (
    <div className="mt-2 rounded-md border border-amber-300/70 bg-amber-50/60 p-2 text-xs dark:border-amber-700 dark:bg-amber-950/20">
      {rx.original_order && <p><span className="text-muted-foreground">Doctor wrote:</span> <span className="font-medium">{orderLine(rx.original_order)}</span></p>}
      {changes.map((c) => (
        <div key={c.id} className="mt-1.5 border-t border-amber-300/50 pt-1.5">
          <p className="font-medium">
            {c.kind === "taken_back" ? "Given by mistake, taken back" : c.kind === "not_given" ? "Not given" : c.kind === "amended_after_dispense" ? "Changed after it was given" : "Changed by the pharmacy"}
            <span className="font-normal text-muted-foreground"> · {c.changed_by_name ?? "staff"} · {c.changed_at ? new Date(c.changed_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}</span>
          </p>
          {changedFields(c.before, c.after).map((t) => <p key={t}>{t}</p>)}
          {c.reason && <p className="text-muted-foreground">Why: {c.reason}</p>}
          {c.after?.put_back?.length > 0 && <p className="text-muted-foreground">Back on the shelf: {c.after.put_back.map((b: any) => `${b.quantity} ${b.drug_name}`).join(", ")}</p>}
          {c.kind === "amended_after_dispense" && c.after?.restocked === false && <p className="text-muted-foreground">What came back was not put back on the shelf.</p>}
          {c.bill_note && <p className="text-muted-foreground">Bill: {c.bill_note}</p>}
        </div>
      ))}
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
