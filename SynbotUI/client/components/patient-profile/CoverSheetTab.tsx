/**
 * The patient chart's Cover Sheet: problems, allergies, babies, postings, medicines, results, vitals, visits, reminders, immunizations, billing, stays, documents, imaging and the flowsheet.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { CoverSheetWidget } from "@/components/patient/CoverSheetWidget";
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { openScannedNote } from "@/components/patient/ScannedNotes";
import { PatientImages } from "@/components/radiology/PatientImages";
import { plainPreview } from "@/components/shared/RichTextEditor";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { type UseMutationResult } from "@tanstack/react-query";
import { Activity, AlertTriangle, Baby, BedDouble, Bell, CalendarClock, CheckCircle2, FileText, Landmark, ListChecks, Megaphone, Pill, Receipt, ScanLine, Syringe, Thermometer, TrendingUp, XCircle } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { type NavigateFunction } from "react-router-dom";
import { Insurance, Patient, fmtDate, fmtDateTime, formatAttribution, isPlaceholderRecord, lengthOfStay, whoDid } from "./profile-shared";

export interface CoverSheetTabProps {
  problems: any[];
  setProblemOpen: Dispatch<SetStateAction<boolean>>;
  setMainTab: Dispatch<SetStateAction<'timeline' | 'visits' | 'problems' | 'meds' | 'orders' | 'notes' | 'labs' | 'surgery' | 'consent' | 'specialist'>>;
  structuredAllergies: any[];
  patient: Patient & { insurance?: Insurance; current_encounter?: any; };
  setAllergyOpen: Dispatch<SetStateAction<boolean>>;
  babies: any[];
  navigate: NavigateFunction;
  postings: any[];
  setPostingOpen: Dispatch<SetStateAction<boolean>>;
  resolvePostingMut: UseMutationResult<any, any, number, unknown>;
  activeMeds: any[];
  setRxOpen: Dispatch<SetStateAction<boolean>>;
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
  resultedLabs: any[];
  setLabPanelOrder: Dispatch<any>;
  vitals: any[];
  lastVitals: any;
  setVitalsDialogOpen: Dispatch<SetStateAction<boolean>>;
  openStoryRecord: (kind: string, record: any) => void;
  appointmentsAndVisits: ({ kind: 'appointment'; date: any; label: any; status: any; record: any; } | { kind: 'visit'; date: any; approx: boolean; label: string; status: any; record: any; })[];
  setFollowUpOpen: Dispatch<SetStateAction<boolean>>;
  setStoryEncounterId: Dispatch<SetStateAction<number>>;
  reminders: any[];
  dismissReminderMut: UseMutationResult<any, any, number, unknown>;
  immunisations: any[];
  setImmunisationOpen: Dispatch<SetStateAction<boolean>>;
  billingTxns: any[];
  outstandingBalance: any;
  seesLedger: boolean;
  ledgerCount: number;
  ledgerLoading: boolean;
  ledger: any;
  wardStays: any[];
  patientDocs: any[];
  reportedImaging: any[];
  setRadPanelOrder: Dispatch<any>;
  setRadPanelTab: Dispatch<SetStateAction<string>>;
  patientNumId: number;
  flowsheet: any[];
}

export function CoverSheetTab({ problems, setProblemOpen, setMainTab, structuredAllergies, patient, setAllergyOpen, babies, navigate, postings, setPostingOpen, resolvePostingMut, activeMeds, setRxOpen, setRecordDetail, resultedLabs, setLabPanelOrder, vitals, lastVitals, setVitalsDialogOpen, openStoryRecord, appointmentsAndVisits, setFollowUpOpen, setStoryEncounterId, reminders, dismissReminderMut, immunisations, setImmunisationOpen, billingTxns, outstandingBalance, seesLedger, ledgerCount, ledgerLoading, ledger, wardStays, patientDocs, reportedImaging, setRadPanelOrder, setRadPanelTab, patientNumId, flowsheet }: CoverSheetTabProps) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3.5 rounded-2xl border border-slate-200 bg-slate-100/80 p-2.5 sm:p-3.5 dark:border-border dark:bg-muted/20">
      {/* Active Problems */}
      <CoverSheetWidget
        title="Active Problems" icon={ListChecks}
        count={problems.filter((p: any) => p.status === "active").length}
        isEmpty={problems.filter((p: any) => p.status === "active").length === 0}
        emptyLabel="No active problems"
        onAdd={() => setProblemOpen(true)} addLabel="Add problem"
        onViewAll={() => setMainTab("problems")}
      >
        <div className="space-y-1.5">
          {problems.filter((p: any) => p.status === "active").slice(0, 6).map((p: any) => (
            <div key={p.id} className="flex items-start justify-between gap-2 text-xs">
              <span className="min-w-0 truncate">{p.description}</span>
              {p.icd10_code && <span className="shrink-0 font-mono text-muted-foreground">{p.icd10_code}</span>}
            </div>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Allergies */}
      <CoverSheetWidget
        title="Allergies / Adverse Reactions" icon={AlertTriangle}
        count={structuredAllergies.length || patient.allergies?.length || 0}
        isEmpty={structuredAllergies.length === 0 && !patient.allergies?.length}
        emptyLabel="None recorded yet — ask the patient"
        helpHintId="allergies-empty"
        onAdd={() => setAllergyOpen(true)} addLabel="Add allergy"
      >
        <div className="space-y-1.5">
          {structuredAllergies.length > 0
            ? structuredAllergies.slice(0, 6).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate font-semibold">{a.allergen}</span>
                <Badge variant="outline" className="text-xs capitalize shrink-0">{a.severity}</Badge>
              </div>
            ))
            : (patient.allergies ?? []).slice(0, 6).map((a: string) => (
              <div key={a} className="font-semibold">{a}</div>
            ))}
        </div>
      </CoverSheetWidget>

      {/* Babies (mother-baby linkage) — only shown for patients with recorded deliveries */}
      {babies.length > 0 && (
        <CoverSheetWidget
          title="Babies" icon={Baby}
          count={babies.length}
          isEmpty={false}
        >
          <div className="space-y-1.5">
            {babies.map((b: any) => (
              <div key={b.id} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate">{b.first_name} {b.middle_name} {b.last_name} · {b.gender ?? "—"} · {b.date_of_birth}</span>
                <button
                  className="shrink-0 text-primary hover:underline"
                  onClick={() => navigate(`/hospital/patients/${b.mrn}`)}
                >
                  View
                </button>
              </div>
            ))}
          </div>
        </CoverSheetWidget>
      )}

      {/* Postings */}
      <CoverSheetWidget
        title="Postings" icon={Megaphone}
        count={postings.length}
        isEmpty={postings.length === 0}
        emptyLabel="No active postings"
        onAdd={() => setPostingOpen(true)} addLabel="Add posting"
      >
        <div className="space-y-1.5">
          {postings.slice(0, 6).map((p: any) => (
            <div key={p.id} className="flex items-start justify-between gap-2 text-xs">
              <div className="min-w-0">
                <Badge variant="outline" className={cn("text-xs capitalize mr-1.5",
                  p.severity === "critical" ? "border-primary/40 bg-primary/10 text-primary font-semibold" :
                  p.severity === "warning" ? "border-slate-400 bg-slate-100 text-slate-700" :
                  "border-slate-500/30 text-slate-700 dark:text-slate-400"
                )}>{p.posting_type}</Badge>
                <span className="align-middle">{p.message}</span>
              </div>
              <button
                className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => resolvePostingMut.mutate(p.id)}
                title="Resolve"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Active Medications */}
      <CoverSheetWidget
        title="Active Medications" icon={Pill}
        count={activeMeds.length}
        isEmpty={activeMeds.length === 0}
        emptyLabel="No active medications"
        onAdd={() => setRxOpen(true)} addLabel="Prescribe"
        onViewAll={() => setMainTab("meds")}
      >
        <div className="space-y-1.5">
          {activeMeds.slice(0, 6).map((rx: any) => {
            const noDetail = isPlaceholderRecord(rx.drug_name, rx.external_source);
            return (
              <button
                key={rx.id}
                onClick={() => setRecordDetail({
                  title: "Medication Details",
                  subtitle: noDetail ? "No drug detail captured" : rx.drug_name,
                  rows: [
                    ["Drug", noDetail ? "Not captured by source" : rx.drug_name],
                    ["Dosage", rx.dosage],
                    ["Frequency", rx.frequency],
                    ["Duration", rx.duration],
                    ["Route", rx.route],
                    ["Status", rx.status?.replace(/_/g, " ")],
                    ["Prescribed by", whoDid(rx.prescribed_by_name, rx.prescribed_by)],
                    ["Prescribed at", rx.prescribed_at ? fmtDateTime(rx.prescribed_at) : null],
                    ["Dispensed at", rx.dispensed_at ? fmtDateTime(rx.dispensed_at) : null],
                    ["Source", rx.external_source ?? "Native (prescribed in app)"],
                    ["External ID", rx.external_id],
                  ],
                })}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <span className={cn("min-w-0 truncate", noDetail && "italic text-muted-foreground")}>
                  {noDetail ? "No drug detail captured" : rx.drug_name}
                </span>
                <Badge variant="outline" className="text-xs capitalize shrink-0">{rx.status?.replace(/_/g, " ")}</Badge>
              </button>
            );
          })}
        </div>
      </CoverSheetWidget>

      {/* Recent Lab Results */}
      <CoverSheetWidget
        title="Recent Lab Results" icon={TrendingUp}
        count={resultedLabs.length}
        isEmpty={resultedLabs.length === 0}
        emptyLabel="No resulted labs yet"
        onViewAll={() => setMainTab("labs")}
      >
        <div className="space-y-1.5">
          {resultedLabs.slice(0, 6).map((o: any) => (
            <button
              key={o.id}
              // The lab panel already renders this record properly —
              // specimen chain, reference ranges, verify state, amend
              // history. Re-flattening it here gave a worse view of
              // the same data.
              onClick={() => setLabPanelOrder(o)}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className="min-w-0 truncate">{o.test_name}</span>
              <span className="shrink-0 text-muted-foreground">{o.result_summary}</span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Vitals */}
      <CoverSheetWidget
        title="Vitals" icon={Thermometer}
        helpHintId="vitals-recent-shown"
        count={vitals.length}
        isEmpty={!lastVitals}
        emptyLabel="No vitals recorded yet"
        onViewAll={vitals.length > 0 ? () => setVitalsDialogOpen(true) : undefined}
      >
        {lastVitals && (
          // Each set of vitals opens on its own: the latest in full, then the ones before it.
          <div className="space-y-1.5">
            {vitals.slice(0, 4).map((v: any, i: number) => {
              const parts: [string, string][] = [
                ...(v.bp_systolic != null ? [["BP", `${v.bp_systolic}/${v.bp_diastolic ?? "—"}`] as [string, string]] : []),
                ...(v.pulse != null ? [["Pulse", String(v.pulse)] as [string, string]] : []),
                ...(v.temperature != null ? [["Temp", `${v.temperature}°C`] as [string, string]] : []),
                ...(v.spo2 != null ? [["SpO2", `${v.spo2}%`] as [string, string]] : []),
                ...(v.respiratory_rate != null ? [["RR", String(v.respiratory_rate)] as [string, string]] : []),
                ...(v.weight != null ? [["Wt", `${v.weight}kg`] as [string, string]] : []),
                ...(v.height != null && i === 0 ? [["Ht", `${v.height}cm`] as [string, string]] : []),
              ];
              return (
                <button key={v.id ?? i} type="button" onClick={() => openStoryRecord("vitals", v)}
                  title="Open these vitals" className="block w-full text-left">
                  <p className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold tabular-nums text-slate-800 dark:text-foreground">{v.recorded_at ? fmtDateTime(v.recorded_at) : "—"}</span>
                    {i === 0 && <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">Latest</span>}
                  </p>
                  {i === 0 ? (
                    <span className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                      {parts.map(([k, val]) => <span key={k}><span className="text-muted-foreground">{k} </span>{val}</span>)}
                    </span>
                  ) : (
                    <span className="block truncate text-xs text-slate-600 dark:text-muted-foreground">{parts.map(([k, val]) => `${k} ${val}`).join(" · ") || "No readings"}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </CoverSheetWidget>

      {/* Appointments / Visits */}
      <CoverSheetWidget
        title="Appointments / Visits" icon={CalendarClock}
        count={appointmentsAndVisits.length}
        isEmpty={appointmentsAndVisits.length === 0}
        emptyLabel="No appointments or visits"
        onAdd={() => setFollowUpOpen(true)} addLabel="Schedule follow-up"
      >
        <div className="space-y-1.5">
          {appointmentsAndVisits.slice(0, 6).map((v, idx) => (
            <button
              key={idx}
              onClick={() => {
                // A visit is a full clinical encounter — open the
                // Encounter Story (the complete chronological record:
                // vitals, notes, orders, results, dispensing, billing)
                // instead of the flat status/date summary appointments
                // still use, since a booking has no "story" to tell.
                if (v.kind === "visit" && v.record.id) {
                  setStoryEncounterId(v.record.id);
                  return;
                }
                setRecordDetail({
                  title: "Appointment Details",
                  subtitle: `${fmtDate(v.date)} · ${v.label}`,
                  rows: [
                    ["Status", (v.record.ui_status ?? v.record.status)?.replace(/_/g, " ")],
                    ["Department", v.record.department],
                    ["Doctor", formatAttribution(v.record.doctor_name)],
                    ["Date", v.record.slot_date ? fmtDate(v.record.slot_date) : null],
                    ["Time", v.record.slot_time],
                    ["Duration", v.record.duration_mins != null ? `${v.record.duration_mins} min` : null],
                    ["Type", v.record.appointment_type],
                    ["Reason", v.record.reason],
                    ["Booked by", whoDid(v.record.booked_by_name, v.record.booked_by)],
                    ["Booked at", v.record.booked_at ? fmtDateTime(v.record.booked_at) : null],
                    ["Reminder sent", v.record.reminder_sent ? `Yes${v.record.reminder_sent_at ? " · " + fmtDateTime(v.record.reminder_sent_at) : ""}` : "No"],
                    ["Cancellation reason", v.record.cancellation_reason],
                    ["Notes", v.record.notes],
                    ["MRN", v.record.mrn],
                    ["Phone", v.record.patient_phone],
                    ["Source", v.record.external_source ?? "Native (booked in app)"],
                    ["External ID", v.record.external_id],
                  ],
                });
              }}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <div className="min-w-0">
                <p className="font-semibold tabular-nums text-slate-800 dark:text-foreground">{(v as any).approx ? "≈ " : ""}{fmtDate(v.date)}</p>
                <p className="truncate text-xs text-slate-500 dark:text-muted-foreground">{v.label}</p>
              </div>
              <span className="shrink-0 rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium capitalize text-slate-600 dark:border-border dark:bg-transparent dark:text-muted-foreground">{v.status?.replace(/_/g, " ")}</span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Clinical Reminders */}
      <CoverSheetWidget
        title="Clinical Reminders" icon={Bell}
        count={reminders.length}
        isEmpty={reminders.length === 0}
        emptyLabel="No reminders due"
      >
        <div className="space-y-1.5">
          {reminders.slice(0, 6).map((r: any) => (
            <div key={r.id} className="flex items-start justify-between gap-2 text-xs">
              <button
                onClick={() => setRecordDetail({
                  title: "Reminder Details",
                  subtitle: r.message,
                  rows: [
                    ["Message", r.message],
                    ["Severity", r.severity],
                    ["Rule", r.rule_key],
                    ["Due since", r.due_since ? fmtDate(r.due_since) : null],
                    ["Created", r.created_at ? fmtDateTime(r.created_at) : null],
                  ],
                })}
                className="min-w-0 text-left text-amber-600 dark:text-amber-400 hover:underline"
              >
                {r.message}
              </button>
              <button
                className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => dismissReminderMut.mutate(r.id)}
                title="Dismiss"
              >
                <XCircle className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Recent Immunizations */}
      <CoverSheetWidget
        title="Recent Immunizations" icon={Syringe}
        count={immunisations.length}
        isEmpty={immunisations.length === 0}
        emptyLabel="No immunizations recorded"
        onAdd={() => setImmunisationOpen(true)} addLabel="Log immunization"
      >
        <div className="space-y-1.5">
          {immunisations.slice(0, 6).map((im: any) => (
            <button
              key={im.id}
              onClick={() => setRecordDetail({
                title: "Immunization Details",
                subtitle: im.vaccine_name,
                rows: [
                  ["Vaccine", im.vaccine_name],
                  ["Dose #", im.dose_number],
                  ["Date given", im.date_given ? fmtDate(im.date_given) : null],
                  ["Batch #", im.batch_number],
                  ["Site", im.site],
                  ["Administered by", whoDid(im.administered_by_name, im.administered_by)],
                  ["Next due", im.next_due_date ? fmtDate(im.next_due_date) : null],
                  ["Reaction", im.reaction],
                  ["Notes", im.notes],
                ],
              })}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className="min-w-0 truncate">{im.vaccine_name}{im.dose_number ? ` (dose ${im.dose_number})` : ""}</span>
              <span className="shrink-0 text-muted-foreground">{fmtDate(im.date_given)}</span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>

      {/* ── Phase B2: migrated history that had no UI until now ────── */}

      {/* Billing — previously a bare count in the summary box and a
          navigate-away link, despite covering 93% of all patients. */}
      <CoverSheetWidget
        title="Billing History" icon={Receipt}
        helpHintId="billing-outstanding"
        count={billingTxns.length}
        isEmpty={billingTxns.length === 0}
        emptyLabel="No billing history"
      
        onViewAll={patient?.id ? () => navigate(`/hospital/billing?patient_id=${patient.id}&tab=history`) : undefined}>
        <div className="space-y-1.5">
          {outstandingBalance > 0 && (
            <div className="flex items-center justify-between rounded bg-amber-500/10 px-1.5 py-1 text-xs">
              <span className="text-amber-700 dark:text-amber-400">Outstanding</span>
              <span className="font-semibold text-amber-700 dark:text-amber-400">
                ₦{outstandingBalance.toLocaleString()}
              </span>
            </div>
          )}
          {billingTxns.slice(0, 5).map((b: any) => (
            <button
              key={b.id}
              onClick={() => setRecordDetail({
                title: "Billing Transaction",
                subtitle: b.bill_number,
                rows: [
                  ["Bill number", b.bill_number],
                  ["Date", b.transaction_date ? fmtDate(b.transaction_date) : null],
                  ["Category", b.payment_category],
                  ["Mode", b.mode_of_payment],
                  ["Amount", b.amount != null ? `₦${Number(b.amount).toLocaleString()}` : null],
                  ["Total", b.total_amount != null ? `₦${Number(b.total_amount).toLocaleString()}` : null],
                  ["Paid", b.amount_paid != null ? `₦${Number(b.amount_paid).toLocaleString()}` : null],
                  ["Pending", b.amount_pending != null ? `₦${Number(b.amount_pending).toLocaleString()}` : null],
                  ["Discount", b.discount_amount != null ? `₦${Number(b.discount_amount).toLocaleString()}` : null],
                  ["Remark", b.remark],
                ],
              })}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className="min-w-0 truncate">{b.bill_number || "—"}</span>
              <span className="shrink-0 text-muted-foreground">
                {b.total_amount != null ? `₦${Number(b.total_amount).toLocaleString()}` : fmtDate(b.transaction_date)}
              </span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Vouchers, discount requests and settlements carried over from
          Hope — 78,672 voucher entries that had an endpoint but no
          screen. Sits beside Billing History because it answers the
          same question from the accounts side. */}
      {seesLedger && <CoverSheetWidget
        title="Financial Ledger" icon={Landmark}
        count={ledgerCount}
        isLoading={ledgerLoading}
        isEmpty={ledgerCount === 0}
        emptyLabel="No ledger entries"
      >
        <div className="space-y-1.5">
          {(ledger?.voucher_entries ?? []).slice(0, 5).map((v: any) => (
            <button
              key={`v-${v.id}`}
              onClick={() => setRecordDetail({
                title: v.narration || "Voucher entry",
                subtitle: v.entry_date ? fmtDate(v.entry_date) : undefined,
                icon: Landmark,
                rows: [
                  ["Account", v.account_ref],
                  ["Debit", v.debit_amount ? `₦${Number(v.debit_amount).toLocaleString()}` : null],
                  ["Credit", v.credit_amount ? `₦${Number(v.credit_amount).toLocaleString()}` : null],
                  ["Type", v.entry_type],
                  ["Date", v.entry_date ? fmtDateTime(v.entry_date) : null],
                ],
              })}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className="min-w-0 truncate">{v.narration || v.entry_type || "Entry"}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {v.debit_amount ? `₦${Number(v.debit_amount).toLocaleString()}` :
                 v.credit_amount ? `₦${Number(v.credit_amount).toLocaleString()}` : "—"}
              </span>
            </button>
          ))}
          {(ledger?.discount_requests ?? []).length > 0 && (
            <p className="pt-1 text-xs text-muted-foreground">
              {ledger.discount_requests.length} discount request
              {ledger.discount_requests.length === 1 ? "" : "s"} on record
            </p>
          )}
          {(ledger?.settlements ?? []).length > 0 && (
            <p className="text-xs text-muted-foreground">
              {ledger.settlements.length} settlement
              {ledger.settlements.length === 1 ? "" : "s"}
            </p>
          )}
        </div>
      </CoverSheetWidget>}


      {/* Ward stays — no patient-centric admission view existed at all;
          royan_beds models live occupancy, not history. */}
      <CoverSheetWidget
        title="Ward Stays" icon={BedDouble}
        count={wardStays.length}
        isEmpty={wardStays.length === 0}
        emptyLabel="No inpatient stays"
      >
        <div className="space-y-1.5">
          {wardStays.slice(0, 6).map((w: any) => (
            <button
              key={w.id}
              onClick={() => setRecordDetail({
                title: w.ward_name || "Ward stay",
                subtitle: `${fmtDate(w.admitted_at)}${w.discharged_at ? ` → ${fmtDate(w.discharged_at)}` : " → current"}`,
                icon: BedDouble,
                badges: [
                  w.discharged_at
                    ? { label: "Discharged", tone: "default" as const }
                    : { label: "Currently admitted", tone: "success" as const },
                  ...(w.readmitted ? [{ label: "Readmission", tone: "warning" as const }] : []),
                ],
                rows: [
                  ["Ward", w.ward_name],
                  ["Room", w.room_name],
                  ["Bed", w.bed_label],
                  ["Admitted", w.admitted_at ? fmtDateTime(w.admitted_at) : null],
                  ["Discharged", w.discharged_at ? fmtDateTime(w.discharged_at) : "Still admitted"],
                  // Derived, not stored — royan_ward_stay_history has no
                  // length_of_stay column and the endpoint computes none.
                  ["Length of stay", lengthOfStay(w.admitted_at, w.discharged_at)],
                ],
              })}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className="min-w-0 truncate">
                {w.ward_name || "Ward"}
                {w.room_name ? ` · ${w.room_name}` : ""}
                {w.bed_label ? ` · Bed ${w.bed_label}` : ""}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {fmtDate(w.admitted_at)}
                {w.discharged_at ? ` → ${fmtDate(w.discharged_at)}` : " (current)"}
              </span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Documents — upload already worked, but nothing ever listed
          them back. Hope's binary files were not migrated, so these are
          index entries; is_migrated=false is surfaced honestly. */}
      <CoverSheetWidget
        title="Documents" icon={FileText}
        helpHintId="documents-index-only"
        count={patientDocs.length}
        isEmpty={patientDocs.length === 0}
        emptyLabel="No documents on file"
      >
        <div className="space-y-1.5">
          {patientDocs.slice(0, 6).map((d: any) => (
            <button
              key={d.id}
              onClick={() => d.has_file ? void openScannedNote(d.id) : setRecordDetail({
                title: "Document",
                subtitle: d.description || d.filename,
                rows: [
                  ["Description", d.description],
                  ["Filename", d.filename],
                  ["Type", d.mime_type],
                  ["Size", d.size_bytes ? `${Math.round(d.size_bytes / 1024)} KB` : null],
                  ["Date", d.document_date ? fmtDate(d.document_date) : null],
                  ["Comment", d.comment],
                  ["File", "Kept in the old system, not here"],
                ],
              })}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className={cn("min-w-0 truncate", d.has_file && "font-medium text-primary")}>{d.description || d.filename}{d.written_by ? ` · ${d.written_by}` : ""}</span>
              <span className="shrink-0 text-muted-foreground">{fmtDate(d.document_date)}</span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>

      {/* Radiology reports — 41,536 reports across 29,621 patients were
          reachable only by opening the Orders tab and clicking into a
          detail dialog. Reported studies now surface on the cover sheet
          with their impression, which is the line a doctor actually
          wants at a glance. */}
      <CoverSheetWidget
        title="Radiology: reports & images" icon={ScanLine}
        helpHintId="history-starts-before-golive"
        count={reportedImaging.length}
        isEmpty={false}
        onViewAll={reportedImaging.length > 6 ? () => setMainTab("orders") : undefined}
      >
        {reportedImaging.length === 0 && <p className="py-1 text-xs italic text-muted-foreground">No reported studies yet.</p>}
        <div className="space-y-1.5">
          {reportedImaging.slice(0, 6).map((r: any) => (
            <button
              key={r.id}
              // Opens on the report tab — a radiology row is clicked to
              // read the findings, not to inspect order metadata.
              onClick={() => { setRadPanelOrder(r); setRadPanelTab("report"); }}
              className="w-full text-left"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium">{r.test_name || r.modality}</span>
                <span className="shrink-0 text-muted-foreground">{fmtDate(r.reported_at)}</span>
              </div>
              {r.impression && (
                <p className="truncate text-xs text-muted-foreground">{plainPreview(r.impression)}</p>
              )}
            </button>
          ))}
        </div>
        {/* One radiology card: the reports, then the images the consoles sent with this MRN (old and new). */}
        <div className="mt-2 border-t pt-2">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Images on the image server</p>
          <PatientImages patientId={patientNumId ?? undefined} compact />
        </div>
      </CoverSheetWidget>

      {/* ICU nursing flowsheet — decoded from Hope's per-hour chart. */}
      <CoverSheetWidget
        title="Nursing Observations" icon={Activity}
        count={flowsheet.length}
        isEmpty={flowsheet.length === 0}
        emptyLabel="No flowsheet observations"
      >
        <div className="space-y-1.5">
          {flowsheet.slice(0, 6).map((f: any) => (
            <button
              key={f.id}
              onClick={() => setRecordDetail({
                title: f.observation_name || "Observation",
                subtitle: [f.category_name, f.sub_category_name].filter(Boolean).join(" · ") || undefined,
                icon: Activity,
                rows: [
                  ["Value", [f.value_text, f.unit].filter(Boolean).join(" ")],
                  ["Category", f.category_name],
                  ["Section", f.sub_category_name],
                  ["Recorded", f.observed_at ? fmtDateTime(f.observed_at) : (f.observed_date ?? null)],
                  ["Hour slot", f.hour_slot],
                  ["Recorded by", whoDid(f.recorded_by_name, f.recorded_by)],
                ],
              })}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <span className="min-w-0 truncate" title={f.sub_category_name || undefined}>
                {f.observation_name}
              </span>
              <span className="shrink-0 font-medium">
                {f.value_text}
                {f.unit ? ` ${f.unit}` : ""}
              </span>
            </button>
          ))}
        </div>
      </CoverSheetWidget>
    </div>
  );
}
