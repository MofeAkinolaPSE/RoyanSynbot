import { useMemo, useState } from "react";
import { plainPreview, RichText } from "@/components/shared/RichTextEditor";
import { isRich } from "@/lib/rich-text";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Loader2, DoorOpen, ClipboardCheck, HeartPulse, Stethoscope, FileText,
  FlaskConical, ScanLine, Pill, ReceiptText, Banknote, LogOut, AlertTriangle,
  ChevronRight, Printer, ExternalLink, HeartHandshake, FileImage,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Addenda, NoteActions } from "@/components/soap/NoteActions";
import { cleanNoteText, isNursingNote, printNotes } from "@/lib/note-text";
import { DATE_SOURCE_HINT, visitDate } from "@/lib/visit-date";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { encounterStatusColor } from "@/lib/encounter-status";
import { OpenScannedNote, ScannedNoteDialog } from "@/components/patient/ScannedNotes";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { RemoveFromRecordButton, RemovedEntries, type RemovableKind } from "@/components/patient/RemoveFromRecord";

interface EncounterStoryPanelProps {
  encounterId: number;
  patientName?: string;
  /** For the print buttons (notes of this visit). */
  patientMrn?: string;
  onClose: () => void;
  /** HMO team: the one claims form for the whole visit, one click away. */
  claimsForm?: boolean;
  /**
   * Open the record a timeline row refers to.
   *
   * The story panel deliberately does not open these itself: it is a Sheet, and
   * so is every workspace panel. Stacking two right-hand Sheets means two
   * competing focus traps. Instead the chart owns the panels and decides — it
   * closes the story, opens the record, and restores the story afterwards.
   */
  onOpenRecord?: (kind: StoryRecordKind, record: any) => void;
}

function fmtDateTime(ts?: string | null): string {
  if (!ts) return "—";
  const d = new Date(ts);
  // Imported records carry a day, not a time (stored as midnight UTC).
  const dayOnly = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
  return d.toLocaleString("en-GB", dayOnly
    ? { day: "numeric", month: "short", year: "numeric" }
    : { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

type StoryEvent = {
  at: string;
  icon: any;
  iconClass: string;
  title: string;
  meta?: string;
  detail?: React.ReactNode;
  /**
   * What this moment refers to, so the row can be opened.
   *
   * buildStory used to drop `o.id` / `n.id` / `b.id` while flattening, which
   * left the timeline readable but inert — there was nothing to open even if a
   * click handler existed.
   */
  open?: { kind: StoryRecordKind; record: any };
  /** Which filter chip this moment belongs to. */
  group?: StoryGroup;
  /** admin: this entry can be taken off the record (test / filler data) */
  remove?: { kind: RemovableKind; id: number; label: string };
};

export type StoryRecordKind = "lab" | "radiology" | "note" | "vitals" | "bill" | "prescription";
type StoryGroup = "visit" | "vitals" | "doctor" | "nursing" | "drugs" | "labs" | "scans" | "money" | "discharge";
/**
 * The story is told in the order a visit is read clinically: the visit opened
 * (date first), the vitals, what the doctor said, the nurses' notes, what was
 * prescribed, what was tested, what was scanned, what it cost, the discharge.
 */
const SECTIONS: { key: StoryGroup; label: string; icon: any }[] = [
  { key: "visit", label: "Visit opened", icon: DoorOpen },
  { key: "vitals", label: "Vitals & triage", icon: HeartPulse },
  { key: "doctor", label: "Doctor", icon: Stethoscope },
  { key: "nursing", label: "Nurses", icon: HeartHandshake },
  { key: "drugs", label: "Prescribed & dispensed", icon: Pill },
  { key: "labs", label: "Tests & results", icon: FlaskConical },
  { key: "scans", label: "Scans & imaging", icon: ScanLine },
  { key: "money", label: "Bills & payments", icon: ReceiptText },
  { key: "discharge", label: "Discharge", icon: LogOut },
];
const GROUPS: { key: StoryGroup | "all"; label: string }[] = [
  { key: "all", label: "Everything" }, { key: "doctor", label: "Doctor" }, { key: "nursing", label: "Nurses" },
  { key: "drugs", label: "Drugs" }, { key: "labs", label: "Tests" }, { key: "scans", label: "Scans" },
  { key: "vitals", label: "Vitals" }, { key: "money", label: "Bills & payments" },
];

/** Several encounters of one visit read as one: the main encounter, everything inside all of them. */
function mergeVisit(parts: any[], mainId: number): any {
  const ok = parts.filter(Boolean);
  if (ok.length === 0) return undefined;
  const main = ok.find((d) => Number(d?.encounter?.id) === mainId) ?? ok[0];
  const keys = ["vitals", "notes", "lab_orders", "lab_results", "radiology_orders", "doctor_orders", "prescriptions", "dispensing", "bills", "payments", "scanned_notes"];
  const out: any = { ...main };
  for (const k of keys) {
    const seen = new Set<string>();
    out[k] = ok.flatMap((d) => d?.[k] ?? []).filter((r: any) => {
      const id = r?.id != null ? `${k}:${r.id}` : null;
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id); return true;
    });
  }
  return out;
}

// ── Building the story: every domain contributes its own moments (an order
// placed, a result returned, a drug dispensed) rather than one flat "visit
// happened" row — that's what turns a status summary into an actual
// narrative of the encounter. ──────────────────────────────────────────────
function buildStory(data: any): StoryEvent[] {
  const enc = data?.encounter ?? {};
  const events: StoryEvent[] = [];

  if (enc.created_at) {
    events.push({
      at: enc.created_at, icon: DoorOpen, iconClass: "text-slate-500", group: "visit",
      title: "Visit opened",
      meta: [enc.department, enc.encounter_type?.replace(/_/g, " ")].filter(Boolean).join(" · "),
      detail: enc.chief_complaint ? <p>Chief complaint: {enc.chief_complaint}</p> : undefined,
    });
  }
  if (enc.triage_at) {
    events.push({
      at: enc.triage_at, icon: ClipboardCheck, iconClass: "text-amber-500", group: "vitals",
      title: "Triaged",
      meta: enc.triage_level ? `Level: ${enc.triage_level.replace(/_/g, " ")}` : undefined,
      detail: enc.triage_notes ? <p>{enc.triage_notes}</p> : undefined,
    });
  }

  for (const v of data?.vitals ?? []) {
    const parts = [
      v.bp_systolic != null && v.bp_diastolic != null ? `BP ${v.bp_systolic}/${v.bp_diastolic}` : null,
      v.pulse != null ? `Pulse ${v.pulse}` : null,
      v.temperature != null ? `Temp ${v.temperature}°C` : null,
      v.spo2 != null ? `SpO2 ${v.spo2}%` : null,
      v.respiratory_rate != null ? `RR ${v.respiratory_rate}` : null,
      v.weight != null ? `Wt ${v.weight}kg` : null,
    ].filter(Boolean);
    events.push({
      at: v.recorded_at ?? v.created_at, icon: HeartPulse, iconClass: "text-sky-500",
      title: "Vitals recorded", group: "vitals",
      meta: v.recorded_by ? `By ${v.recorded_by}` : undefined,
      open: { kind: "vitals", record: v },
      detail: parts.length > 0 ? <p className="text-xs">{parts.join(" · ")}</p> : undefined,
    });
  }

  if (enc.consultation_at) {
    const codes = Array.isArray(enc.diagnosis_codes) ? enc.diagnosis_codes : [];
    events.push({
      at: enc.consultation_at, icon: Stethoscope, iconClass: "text-primary",
      title: "Consultation", group: "doctor",
      meta: enc.consulting_doctor ? `Dr. ${enc.consulting_doctor}` : undefined,
      detail: (codes.length > 0 || enc.diagnosis_notes) ? (
        <div className="space-y-1">
          {codes.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {codes.map((c: string) => <Badge key={c} variant="outline" className="text-xs font-mono">{c}</Badge>)}
            </div>
          )}
          {enc.diagnosis_notes && <p>{enc.diagnosis_notes}</p>}
        </div>
      ) : undefined,
    });
  }

  for (const n of data?.notes ?? []) {
    const soap = [
      n.subjective && `S: ${n.subjective}`,
      n.objective && `O: ${n.objective}`,
      n.assessment && `A: ${n.assessment}`,
      n.plan && `P: ${n.plan}`,
    ].filter(Boolean).join("\n");
    events.push({
      at: n.created_at, icon: FileText, iconClass: isNursingNote(n) ? "text-rose-500" : "text-violet-500",
      group: isNursingNote(n) ? "nursing" : "doctor",
      title: n.note_title || (n.note_type ? `${n.note_type.replace(/_/g, " ")} note` : "Clinical note"),
      meta: [n.care_setting && (n.care_setting === "inpatient" ? "Inpatient note" : "Outpatient note"), n.author_name && `By ${n.author_name}`].filter(Boolean).join(" · ") || undefined,
      detail: <><p className="whitespace-pre-wrap text-sm leading-relaxed">{cleanNoteText(soap || n.content) || "—"}</p><Addenda note={n} /><NoteActions note={n} encounterId={enc.id} className="mt-2" /></>,
      open: { kind: "note", record: n },
      remove: n.id ? { kind: "note", id: n.id, label: n.note_title || "Clinical note" } : undefined,
    });
  }

  for (const s of data?.scanned_notes ?? []) {
    events.push({
      at: s.created_at, icon: FileImage, iconClass: "text-violet-600", group: s.kind === "nursing_note" ? "nursing" : "doctor",
      title: s.kind_label ?? "Scanned document",
      meta: [s.written_by && `Written by ${s.written_by}`, s.document_date && `dated ${fmtDateTime(String(s.document_date).slice(0, 10))}`, s.uploaded_by_name && `added by ${s.uploaded_by_name}`].filter(Boolean).join(" · "),
      detail: <div className="flex flex-wrap items-center gap-2">{s.comment && <p className="min-w-0 flex-1">{s.comment}</p>}<OpenScannedNote id={s.id} /></div>,
    });
  }

  const resultsByOrder = new Map<number, any>();
  for (const r of data?.lab_results ?? []) resultsByOrder.set(r.lab_order_id, r);
  for (const o of data?.lab_orders ?? []) {
    events.push({
      at: o.ordered_at, icon: FlaskConical, iconClass: "text-purple-500", group: "labs",
      title: `Lab ordered: ${o.test_name}`,
      meta: [o.urgency, o.status?.replace(/_/g, " ")].filter(Boolean).join(" · "),
      open: { kind: "lab", record: o },
      remove: { kind: "lab", id: o.id, label: o.test_name },
    });
    const res = resultsByOrder.get(o.id);
    if (res) {
      events.push({
        at: res.resulted_at, icon: FlaskConical, iconClass: res.is_critical ? "text-red-500" : "text-green-500", group: "labs",
        title: `Lab result: ${o.test_name}`,
        meta: res.interpretation ? res.interpretation.replace(/_/g, " ") : undefined,
        open: { kind: "lab", record: o },
        detail: (
          <div className="space-y-1">
            {res.is_critical && (
              <p className="flex items-center gap-1 text-red-600 font-medium"><AlertTriangle className="h-3 w-3" /> Critical result</p>
            )}
            {res.result_summary && <p>{res.result_summary}</p>}
            {res.reference_range && <p className="text-xs text-muted-foreground">Reference: {res.reference_range}</p>}
            <ViewReportButton kind="lab" orderIds={[o.id]} variant="ghost" className="-ml-2 h-7" />
          </div>
        ),
      });
    }
  }

  for (const o of data?.radiology_orders ?? []) {
    events.push({
      at: o.ordered_at, icon: ScanLine, iconClass: "text-indigo-500", group: "scans",
      title: `Radiology ordered: ${o.modality?.toUpperCase() ?? "Imaging"}${o.body_part ? ` — ${o.body_part}` : ""}`,
      meta: [o.urgency, o.status?.replace(/_/g, " ")].filter(Boolean).join(" · "),
      detail: o.clinical_indication ? <p>{o.clinical_indication}</p> : undefined,
      open: { kind: "radiology", record: o },
      remove: { kind: "scan", id: o.id, label: o.test_name || `${o.modality?.toUpperCase() ?? "Scan"}${o.body_part ? ` ${o.body_part}` : ""}` },
    });
    if (o.reported_at) {
      events.push({
        at: o.reported_at, icon: ScanLine, iconClass: "text-green-500", group: "scans",
        title: `Radiology report: ${o.modality?.toUpperCase() ?? "Imaging"}`,
        meta: o.radiologist_id ? `By ${o.radiologist_id}` : undefined,
        open: { kind: "radiology", record: o },
        detail: (
          <div className="space-y-1">
            {o.impression && <p><span className="text-muted-foreground">Impression: </span>{plainPreview(o.impression)}</p>}
            {o.findings && <p><span className="text-muted-foreground">Findings: </span>{plainPreview(o.findings)}</p>}
            <ViewReportButton kind="scan" orderIds={[o.id]} variant="ghost" className="-ml-2 h-7" />
          </div>
        ),
      });
    }
  }

  const dispensingByRx = new Map<number, any[]>();
  for (const d of data?.dispensing ?? []) {
    const list = dispensingByRx.get(d.prescription_id) ?? [];
    list.push(d);
    dispensingByRx.set(d.prescription_id, list);
  }
  // Hope: what the doctor ordered that day (its pharmacy sale says only what was handed over)
  for (const o of data?.doctor_orders ?? []) {
    events.push({
      at: o.ordered_at, icon: Pill, iconClass: "text-orange-500", group: "drugs",
      title: `Ordered by the doctor: ${o.drug_name}`,
      meta: [o.form, o.days ? `${o.days} day${o.days === "1" ? "" : "s"}` : null, o.doctor ? `By ${o.doctor}` : null, o.stopped ? "stopped" : null].filter(Boolean).join(" · "),
      detail: o.instruction ? <p>{o.instruction}</p> : undefined,
    });
  }
  for (const rx of data?.prescriptions ?? []) {
    const handedOver = rx.external_source === "hope" && (dispensingByRx.get(rx.id) ?? []).length > 0;   // the lines below say it, drug by drug
    if (!handedOver && rx.drug_name !== "Imported prescription") events.push({
      at: rx.prescribed_at, icon: Pill, iconClass: "text-orange-500", group: "drugs",
      title: `Prescribed: ${rx.drug_name}`,
      meta: [rx.dosage, rx.frequency, rx.route].filter(Boolean).join(" · "),
      detail: rx.special_instructions ? <p>{rx.special_instructions}</p> : undefined,
      remove: { kind: "prescription", id: rx.id, label: rx.drug_name },
    });
    for (const d of dispensingByRx.get(rx.id) ?? []) {
      events.push({
        at: d.dispensed_at, icon: Pill, iconClass: "text-green-500", group: "drugs",
        title: `Dispensed: ${d.drug_name}`,
        meta: `${d.quantity_dispensed ?? "—"} ${d.unit ?? ""}${d.dispensed_by ? ` · By ${d.dispensed_by}` : ""}`,
        detail: d.batch_number ? <p className="text-xs text-muted-foreground">Batch {d.batch_number}</p> : undefined,
      });
    }
  }

  const paymentsByBill = new Map<number, any[]>();
  for (const p of data?.payments ?? []) {
    const list = paymentsByBill.get(p.billing_id) ?? [];
    list.push(p);
    paymentsByBill.set(p.billing_id, list);
  }
  for (const b of data?.bills ?? []) {
    events.push({
      at: b.billed_at, icon: ReceiptText, iconClass: "text-gold", group: "money",
      title: `Bill generated: ${b.bill_number ?? `#${b.id}`}`,
      meta: `₦${Number(b.subtotal ?? 0).toLocaleString()} · ${b.status?.replace(/_/g, " ")}`,
      open: { kind: "bill", record: b },
    });
    for (const p of paymentsByBill.get(b.id) ?? []) {
      events.push({
        at: p.received_at, icon: Banknote, iconClass: "text-green-500", group: "money",
        open: { kind: "bill", record: b },
        title: `Payment received`,
        meta: `₦${Number(p.amount ?? 0).toLocaleString()} · ${p.payment_method?.replace(/_/g, " ")}${p.reference ? ` · Ref ${p.reference}` : ""}`,
      });
    }
  }

  if (enc.discharge_at) {
    events.push({
      at: enc.discharge_at, icon: LogOut, iconClass: "text-green-600", group: "discharge",
      title: "Discharged",
      meta: enc.discharge_by ? `By ${enc.discharge_by}` : undefined,
      detail: enc.discharge_summary ? (
        <div className="space-y-1.5">
          {isRich(enc.discharge_summary)
            ? <RichText text={enc.discharge_summary} />
            : <p className="whitespace-pre-wrap">{cleanNoteText(enc.discharge_summary)}</p>}
          <button type="button" className="text-xs font-medium text-primary hover:underline"
            onClick={() => { void api.hospital.queue.dischargePdf(enc.id).catch((e: any) => window.alert(e?.message ?? "Could not open the summary")); }}>
            Print discharge summary
          </button>
        </div>
      ) : undefined,
    });
  }

  return events
    .filter(e => !!e.at)
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

export function EncounterStoryPanel({ encounterId, patientName, patientMrn, onClose, onOpenRecord, claimsForm }: EncounterStoryPanelProps) {
  const [group, setGroup] = useState<StoryGroup | "all">("all");
  const [timeOrder, setTimeOrder] = useState(false);
  const [adding, setAdding] = useState(false);
  const firstQ = useQuery({
    queryKey: ["encounter-story", encounterId],
    queryFn: () => api.hospital.queue.get(String(encounterId)),
  });
  const patientId = firstQ.data?.encounter?.patient_id;
  // The visit this encounter belongs to: an imported day's OPD, billing,
  // pharmacy and lab encounters are one visit and are told as one story.
  const visitsQ = useQuery({
    queryKey: ["patient-visits", String(patientId)],
    queryFn: () => api.hospital.clinical.listPatientVisits(patientId!, 300),
    enabled: !!patientId, staleTime: 60_000,
  });
  const visit = useMemo(() => ((visitsQ.data?.visits ?? []) as any[])
    .find((v) => (v.encounter_ids ?? []).some((id: any) => Number(id) === Number(encounterId))), [visitsQ.data, encounterId]);
  const otherIds: number[] = (visit?.encounter_ids ?? []).map(Number).filter((id: number) => id !== Number(encounterId));
  const others = useQueries({
    queries: otherIds.map((id) => ({
      queryKey: ["encounter-story", id],
      queryFn: () => api.hospital.queue.get(String(id)),
    })),
  });
  const othersKey = others.map((o) => o.dataUpdatedAt).join(",");
  const isLoading = firstQ.isLoading || (!!patientId && visitsQ.isLoading) || others.some((o) => o.isLoading);
  const mainId = Number(visit?.main_encounter_id ?? encounterId);
  const data = useMemo(() => mergeVisit([firstQ.data, ...others.map((o) => o.data)], mainId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [firstQ.data, mainId, othersKey]);

  const enc = data?.encounter;
  const story = useMemo(() => buildStory(data), [data]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: story.length };
    for (const e of story) c[e.group ?? "visit"] = (c[e.group ?? "visit"] ?? 0) + 1;
    return c;
  }, [story]);
  const shown = group === "all" ? story : story.filter((e) => e.group === group);
  const mrn = patientMrn ?? data?.encounter?.mrn ?? data?.encounter?.patient_mrn;
  const visitIds: number[] = visit?.encounter_ids?.map(Number) ?? [Number(encounterId)];
  const imported = visit?.is_migrated ?? !!enc?.external_source;
  const departments: string[] = (visit?.departments?.length ? visit.departments : [enc?.department]).filter(Boolean);
  const noteCount = (counts.doctor ?? 0) + (counts.nursing ?? 0);

  const renderEvent = (ev: StoryEvent, i: number) => {
    const Icon = ev.icon;
    const canOpen = !!ev.open && !!onOpenRecord;
    const body = (
      <>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="text-sm font-medium">{ev.title}</p>
          <span className="text-xs text-muted-foreground whitespace-nowrap">{fmtDateTime(ev.at)}</span>
        </div>
        {ev.meta && <p className="text-xs text-muted-foreground mt-0.5">{ev.meta}</p>}
        {ev.detail && <div className="mt-1 rounded-md border bg-background px-2.5 py-1.5 text-xs text-foreground">{ev.detail}</div>}
      </>
    );
    return (
      <li key={i} className="ml-5">
        <span className="absolute -left-[11px] flex h-6 w-6 items-center justify-center rounded-full border bg-background">
          <Icon className={cn("h-3.5 w-3.5", ev.iconClass)} />
        </span>
        {canOpen ? (
          <button type="button" onClick={() => onOpenRecord!(ev.open!.kind, ev.open!.record)}
            className="group block w-full rounded-md -mx-2 px-2 py-1 text-left transition-colors hover:bg-primary/[0.06]">
            {body}
            <span className="mt-1 inline-flex items-center gap-1 rounded border border-primary/30 px-1.5 py-0.5 text-xs font-medium text-primary group-hover:bg-primary/10">
              Open {ev.open!.kind === "radiology" ? "scan" : ev.open!.kind === "lab" ? "test" : ev.open!.kind} <ChevronRight className="h-3 w-3" />
            </span>
          </button>
        ) : body}
        {ev.remove && <RemoveFromRecordButton kind={ev.remove.kind} id={ev.remove.id} label={ev.remove.label} className="-ml-2 h-6 gap-1 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700" />}
      </li>
    );
  };

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.wide, "overflow-y-auto p-0 flex flex-col")} side="right">
        <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
          <div className="min-w-0">
            <SheetTitle className="text-base leading-tight">
              Visit Story{patientName ? ` — ${patientName}` : ""}
            </SheetTitle>
            {enc && (
              <>
                <p className="mt-1.5 text-lg font-semibold text-foreground" title={visit ? DATE_SOURCE_HINT[visit.date_source] : undefined}>
                  {visit ? visitDate(visit) : fmtDateTime(enc.created_at)}
                  {enc.discharge_at && <span className="ml-2 text-xs font-normal text-muted-foreground">discharged {fmtDateTime(enc.discharge_at)}</span>}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {imported ? (
                    <Badge variant="outline" className="text-xs text-muted-foreground">Past visit (imported)</Badge>
                  ) : (
                    <Badge variant="outline" className={cn("text-xs capitalize", encounterStatusColor(enc.status))}>
                      {enc.status?.replace(/_/g, " ")}
                    </Badge>
                  )}
                  {departments.length > 0 && <span className="text-xs text-muted-foreground">{departments.join(" · ")}</span>}
                  {visit?.date_source === "estimated" && <span className="text-xs text-amber-700 dark:text-amber-300">approximate date</span>}
                </div>
                {(visit?.chief_complaint || enc.chief_complaint) && (
                  <p className="mt-1 text-sm text-foreground"><span className="text-muted-foreground">Complaint: </span>{visit?.chief_complaint || enc.chief_complaint}</p>
                )}
              </>
            )}
          </div>
          {/* Direct-open buttons: the documents of this visit, one click away. */}
          {enc && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {claimsForm && (
                <Button size="sm" className="h-8 gap-1.5" onClick={() => window.open(`#/hospital/encounter/${mainId}/claims-form`, "_blank")}>
                  <FileText className="h-3.5 w-3.5" /> Claims form for this visit
                </Button>
              )}
              {mrn && noteCount > 0 && (
                <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => printNotes(mrn, { encounter: visitIds.join(",") })}>
                  <Printer className="h-3.5 w-3.5" /> Print this visit's notes
                </Button>
              )}
              <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setAdding(true)}>
                <FileImage className="h-3.5 w-3.5" /> Upload doctor's note
              </Button>
              {enc.discharge_summary && (
                <Button size="sm" variant="outline" className="h-8 gap-1.5"
                  onClick={() => { void api.hospital.queue.dischargePdf(enc.id).catch((e: any) => window.alert(e?.message ?? "Could not open the summary")); }}>
                  <LogOut className="h-3.5 w-3.5" /> Discharge summary
                </Button>
              )}
              {mrn && (
                <Button size="sm" variant="ghost" className="h-8 gap-1.5" onClick={() => window.open(`#/hospital/patients/${encodeURIComponent(mrn)}`, "_blank")}>
                  <ExternalLink className="h-3.5 w-3.5" /> Full chart
                </Button>
              )}
            </div>
          )}
          {story.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {GROUPS.filter((g) => g.key === "all" || (counts[g.key] ?? 0) > 0).map((g) => (
                <button key={g.key} type="button" onClick={() => setGroup(g.key)}
                  className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors",
                    group === g.key ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
                  {g.label} <span className="tabular-nums opacity-75">{counts[g.key] ?? 0}</span>
                </button>
              ))}
              {group === "all" && (
                <div className="ml-auto inline-flex rounded-md border bg-muted p-0.5 text-xs">
                  {([[false, "By section"], [true, "In time order"]] as const).map(([v, label]) => (
                    <button key={label} type="button" onClick={() => setTimeOrder(v)}
                      className={cn("rounded px-2 py-0.5 font-medium", timeOrder === v ? "bg-primary text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </SheetHeader>

        {enc?.patient_id && (
          <ScannedNoteDialog open={adding} onOpenChange={setAdding} patientId={Number(enc.patient_id)} patientName={patientName} encounterId={mainId}
            visitLabel={visit ? visitDate(visit) : fmtDateTime(enc.created_at)} />
        )}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {enc?.patient_id && <div className="mb-3"><RemovedEntries patientId={enc.patient_id} /></div>}
          {isLoading ? (
            <div className="flex justify-center py-14"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : shown.length === 0 && story.length > 0 ? (
            <p className="text-sm text-muted-foreground text-center py-14">Nothing of this kind on this visit.</p>
          ) : story.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-14">No recorded activity for this visit yet.</p>
          ) : group !== "all" || timeOrder ? (
            <ol className="relative border-l border-border ml-2.5 space-y-5">{shown.map(renderEvent)}</ol>
          ) : (
            <div className="space-y-5">
              {SECTIONS.map((sec) => {
                const evs = story.filter((e) => (e.group ?? "visit") === sec.key);
                if (evs.length === 0) return null;
                const SecIcon = sec.icon;
                return (
                  <section key={sec.key}>
                    <h4 className="mb-2.5 flex items-center gap-2 border-b pb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                      <span className="flex h-5 w-5 items-center justify-center rounded bg-primary/10 text-primary"><SecIcon className="h-3 w-3" /></span>
                      {sec.label}
                      {evs.length > 1 && <span className="rounded-full bg-slate-100 px-1.5 text-[10px] tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">{evs.length}</span>}
                    </h4>
                    <ol className="relative border-l border-border ml-2.5 space-y-4">{evs.map(renderEvent)}</ol>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
