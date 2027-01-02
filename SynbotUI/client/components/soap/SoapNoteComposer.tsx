import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, ChevronRight, CornerUpRight, FileSignature, FileStack, Keyboard, Loader2, RotateCcw, Stethoscope, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useSoapDraft } from "@/hooks/use-soap-draft";
import { isFreeTextDx, FREE_TEXT_DX, type DiagnosisEntry } from "@/lib/soap-gate";
import { composeNotePayload } from "@/lib/soap-format";
import { SOAP_SECTIONS, FieldLabel } from "./soap-shared";
import { SoapProgressStepper } from "./SoapProgressStepper";
import { SoapSectionShell } from "./SoapSectionShell";
import { SoapTemplateButton } from "./pickers/SoapTemplateButton";
import { WholeTemplatePicker } from "./pickers/WholeTemplatePicker";
import { CopyForwardDialog } from "./CopyForwardDialog";
import { ColleagueNotes } from "./ColleagueNotes";
import { DiagnosisPicker } from "./pickers/DiagnosisPicker";
import { ORDER_KEYS, PlanOrderBar } from "./orders/PlanOrderBar";
import type { OrderKind } from "./orders/OrderDialog";
import { PatientContextStrip } from "./PatientContextStrip";
import { SmartPhraseTextarea } from "./SmartPhraseTextarea";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { HelpHint } from "@/components/help/HelpHint";
import { VisitDrugs } from "@/components/pharmacy/PrescribedDrug";
import { prescribeAsking } from "@/components/shared/OrderLines";
import { brand } from "@/lib/identity";

/**
 * Doctor SOAP note composer.
 *
 * CONTAINER-AGNOSTIC BY DESIGN — renders no Sheet, no Dialog, no Tabs, and
 * invalidates no queries. That is precisely what lets the same component serve
 * both existing note UIs (the OPD panel's Notes tab and the PatientProfile
 * dialog) without either one's container or cache keys leaking into the other.
 * Callers do their own invalidation in onSigned.
 *
 * Wave 2 scope: discrete fields + strict S->O->A->P gating + draft persistence
 * + sign. The per-section template pickers, diagnosis search and the six Plan
 * order dialogs arrive in Wave 3; the seams for them are marked below.
 */
const SECTION_ORDER = ["s", "o", "a", "p"] as const;

export interface SoapNoteComposerProps {
  encounterId: string | number;
  patientId?: string | number;
  patientSex?: string | null;
  /** Shown in the diagnosis modal header, mirroring the legacy screen. */
  patientName?: string | null;
  patientMeta?: string | null;
  /** Surfaced on the medication dialog as a prescribing warning. */
  allergies?: string[] | null;
  bloodGroup?: string | null;
  genotype?: string | null;
  /** Antenatal patients only; the context strip hides it when absent. */
  obstetric?: { gravida?: number | null; para?: number | null; lmp?: string | null; ga_weeks?: number | null } | null;
  latestVitalsId?: number | null;
  /** The latest vitals in words, put into the examination with one press. */
  vitalsLine?: string;
  department?: string;
  /** Caller invalidates its own queries here. */
  onSigned?: (note: unknown) => void;
  /** Lets the container guard its close affordance. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Open the unfinished note as it was left, without asking: the person pressed Finish the note. */
  resume?: boolean;
  /** A note written later for a visit on a day gone by, e.g. "28 Dec 2026": said at the top, and no orders are sent from it
   * (they would be billed on that old visit). The server marks the note as a late entry (client, 2 Jan 2027). */
  lateFor?: string | null;
  className?: string;
}

export function SoapNoteComposer({
  encounterId,
  patientId,
  patientSex,
  patientName,
  patientMeta,
  allergies,
  bloodGroup,
  genotype,
  obstetric,
  latestVitalsId,
  vitalsLine,
  onSigned,
  onDirtyChange,
  resume,
  lateFor,
  className,
}: SoapNoteComposerProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const {
    draft,
    dispatch,
    gate,
    isDirty,
    pendingRestore,
    restorePending,
    discardPending,
    clearDraft,
    savedAt, saveNow, others, takeOver,
  } = useSoapDraft(encounterId, resume);

  const [expanded, setExpanded] = useState<"s" | "o" | "a" | "p">("s");
  const [dxOpen, setDxOpen] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [copyFwdOpen, setCopyFwdOpen] = useState(false);
  const [orderKind, setOrderKind] = useState<OrderKind | null>(null);

  // The doctor moves on when they choose (each section's Continue button, or the stepper). This used to follow the gate
  // forward on its own - and a section counts as complete after ONE character of chief complaint / examination, so the
  // section closed under the doctor's fingers after the first letter they typed (Oct 2026).

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // everything still needed to sign, all of it at once, and where the first one is
  const missing = useMemo(() => SECTION_ORDER.filter((k) => gate[k].status !== "complete" && gate[k].blockedReason), [gate]);
  const blockedReason = gate.canSign ? null : `To sign: ${missing.map((k) => gate[k].blockedReason!.toLowerCase()).join(", ")}`;

  const toSend = draft.plan.orders.filter((o) => !o.sent).length;

  // Auto-advance: when the doctor finishes a section and moves on to the next part of the note, open the next section
  // so they flow S -> O -> A -> P without reaching for the Continue button. Deliberately conservative:
  //  • only when the section is already complete, and we're still sitting on it;
  //  • only when focus moved to ANOTHER part of this note (next field / control) — not to a template or diagnosis
  //    dialog (those focus a portal outside the note), and not to somewhere else on the page;
  //  • never on a keystroke (this runs on focus leaving, not on input) — the keystroke version used to collapse the
  //    section after the first character typed.
  const composerRef = useRef<HTMLDivElement>(null);
  // pressed Finish the note: the writing is on the screen, not the notes above it (again once those have loaded)
  useEffect(() => {
    if (!resume) return;
    const go = () => composerRef.current?.scrollIntoView({ block: "start" });
    const t = [300, 1200].map((ms) => setTimeout(go, ms));
    return () => t.forEach(clearTimeout);
  }, [resume]);
  const advanceIfDone = (sec: "s" | "o" | "a" | "p", next: Node | null) => {
    if (expanded !== sec || gate[sec].status !== "complete") return;
    if (!next || !composerRef.current?.contains(next) || !(next as Element).closest?.("[data-soap-section]")) return;
    const i = SECTION_ORDER.indexOf(sec);
    if (i >= 0 && i < SECTION_ORDER.length - 1) setExpanded(SECTION_ORDER[i + 1]);
  };

  // ---- The whole note from the keyboard (asked for 12 Dec 2026) ----
  // Enter is a new line in the same box, always (client, 19 Dec 2026; for one day it changed section and the doctors did not
  // want it). Two single keys move: the ` key above Tab goes to the next section, S to O to A to P, and Tab to the next box,
  // running on into the next section. From the Plan both land on Sign note, where Enter signs. Shift+Tab goes back. ~ still types. It is the same for
  // everybody: a button that changed it was kept per computer, so one press on a shared one turned it off for every
  // doctor after (client, 17 Dec 2026).
  const signRef = useRef<HTMLButtonElement>(null);
  const boxesOf = (sec: string) =>
    Array.from(composerRef.current?.querySelectorAll<HTMLElement>(`[data-soap-section="${sec}"] :is(input, textarea)`) ?? []);
  const goTo = (sec: (typeof SECTION_ORDER)[number], last = false) => {
    setExpanded(sec);
    // the section is drawn first, then its first box takes the cursor
    setTimeout(() => {
      const boxes = boxesOf(sec), box = boxes[last ? boxes.length - 1 : 0];
      box?.focus({ preventScroll: true });
      box?.closest("[data-soap-section]")?.scrollIntoView({ block: "start", behavior: "smooth" }); // the sign bar covers the foot of the panel
    }, 30);
  };
  // A form or a template window closed: the cursor goes back into the note, so the keys go on working.
  const windowOpen = dxOpen || tplOpen || orderKind != null;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !windowOpen) {
      const t = setTimeout(() => { if (!composerRef.current?.contains(document.activeElement)) goTo(expanded ?? "s"); }, 150);
      wasOpen.current = false;
      return () => clearTimeout(t);
    }
    wasOpen.current = windowOpen;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowOpen]);
  const moveBox = (by: 1 | -1) => {
    const el = document.activeElement as HTMLElement | null;
    const sec = el?.closest?.("[data-soap-section]")?.getAttribute("data-soap-section") ?? expanded ?? "s";
    const boxes = boxesOf(sec);
    const at = el ? boxes.indexOf(el) : -1;
    const to = boxes[at < 0 ? 0 : (at + by + boxes.length) % boxes.length];
    to?.focus();
    to?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const onward = (sec: (typeof SECTION_ORDER)[number]) => {
    const following = SECTION_ORDER[SECTION_ORDER.indexOf(sec) + 1];
    if (following) { goTo(following); return; }
    if (!gate.canSign) {   // something needed is still empty: go there instead of to a button that cannot be pressed
      if (missing[0] && missing[0] !== sec) goTo(missing[0]);
      return;
    }
    signRef.current?.focus();
    signRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const onKeys = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    // dialogs opened from the note pass their keys up here too: those are not ours
    if (e.defaultPrevented || e.nativeEvent.isComposing || !composerRef.current?.contains(el)) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const n = ["Digit1", "Digit2", "Digit3", "Digit4"].indexOf(e.code);
      const order = (Object.entries(ORDER_KEYS) as [OrderKind, string][]).find(([, k]) => e.code === `Key${k}`)?.[0];
      if (n >= 0) goTo(SECTION_ORDER[n]);
      else if (order && !lateFor) { setExpanded("p"); setOrderKind(order); }
      else if (e.code === "KeyG") { setExpanded("a"); setDxOpen(true); }
      else if (e.code === "KeyT") setTplOpen(true);
      else if (e.code === "ArrowDown" || e.code === "ArrowUp") moveBox(e.code === "ArrowDown" ? 1 : -1);
      else return;
      e.preventDefault();
      return;
    }
    const section = e.code === "Backquote" && !e.shiftKey, tab = e.key === "Tab";
    if (!(section || tab) || e.ctrlKey || e.metaKey || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    const sec = el.closest("[data-soap-section]")?.getAttribute("data-soap-section") as (typeof SECTION_ORDER)[number] | null;
    if (!sec) return;
    e.preventDefault();
    if (section) { onward(sec); return; }
    const boxes = boxesOf(sec), to = boxes.indexOf(el) + (e.shiftKey ? -1 : 1);
    if (boxes[to]) moveBox(e.shiftKey ? -1 : 1);
    else if (!e.shiftKey) onward(sec);
    else if (sec !== "s") goTo(SECTION_ORDER[SECTION_ORDER.indexOf(sec) - 1], true);
  };

  /**
   * Submit the plan's orders: at once from "Send now", or after the note is safely stored. Each is independent;
   * one failure must not abort the rest, and none of them can cost the
   * clinician their note. Returns the labels that failed so the user is told
   * exactly what did not go through rather than getting a generic error.
   */
  const submitOrders = async (): Promise<{ failed: string[]; sent: string[] }> => {
    const failed: string[] = [];
    const sent: string[] = [];
    const pid = patientId != null ? Number(patientId) : undefined;
    const eid = Number(encounterId);

    for (const o of draft.plan.orders.filter((x) => !x.sent)) {
      const p: any = o.payload ?? {};
      try {
        switch (o.kind) {
          case "lab":
            await api.hospital.lab.placeOrder({
              patient_id: pid, encounter_id: eid,
              test_name: p.name, urgency: p.urgency || "routine",
              notes: p.clinical_indication || undefined,
            });
            break;
          case "radiology":
            await api.hospital.radiology.createOrder({
              patient_id: pid, encounter_id: eid,
              test_name: p.name, modality: p.modality || "other",
              urgency: p.urgency || "routine",
              clinical_indication: p.clinical_indication || undefined,
            });
            break;
          case "medication":
            if (await prescribeAsking((override) => api.hospital.pharmacy.createRx({
              patient_id: pid, encounter_id: eid,
              drug_name: p.name, dosage: p.dosage,
              route: p.route || undefined, frequency: p.frequency || "as directed",
              duration: p.duration || undefined,
              quantity: p.quantity ? Number(p.quantity) : undefined,
              ...(override ? { override_duplicate: true } : {}),
            })) === null) { failed.push(`${o.label} (prescribed lately, not repeated)`); continue; }
            break;
          case "allergy":
            if (pid != null) {
              await api.hospital.pharmacy.addAllergy(pid, {
                allergen: p.name, severity: p.severity || undefined,
                reaction: p.reaction || undefined,
              });
            }
            break;
          case "immunization":
            if (pid != null) {
              await api.hospital.mch.logImmunisation(pid, {
                vaccine_name: p.name,
                dose_number: p.dose_number ? Number(p.dose_number) : undefined,
                batch_number: p.batch_number || undefined,
              });
            }
            break;
          case "procedure":
            await api.hospital.theatre.scheduleCase({
              patient_id: pid, encounter_id: eid,
              procedure_name: p.name,
              service_id: p.service_id || undefined,
              scheduled_date: p.scheduled_date || undefined,
              notes: p.notes || undefined,
            });
            break;
        }
        sent.push(o.tempId);
      } catch (e: any) {
        // say why: a vaccine waits for payment (its bill is raised), a field is missing...
        failed.push(e?.message ? `${o.label} (${e.message})` : o.label);
      }
    }
    // Billed at once, as on the Orders tab: an order nobody billed was held at the lab and the pharmacy. (The server skips
    // an admitted patient: those stay on the running bill. If it fails, the cashier has it under Awaiting Generation.)
    if (sent.length) {
      await api.hospital.billing.sendToCashier(eid).catch(() => null);
      void qc.invalidateQueries();
    }
    return { failed, sent };
  };

  const sendMut = useMutation({
    mutationFn: submitOrders,
    onSuccess: ({ failed, sent }) => {
      if (sent.length) {
        dispatch({ type: "ordersSent", tempIds: sent });
        toast({ title: `${sent.length} order${sent.length === 1 ? "" : "s"} sent`, description: "Your note is kept here. Sign it when you are ready." });
      }
      if (failed.length) toast({ title: `${failed.length} not sent, still on the plan`, description: failed.join("; "), variant: "destructive" });
    },
  });

  const signMut = useMutation({
    mutationFn: async () => {
      // Note FIRST — it is the legal record. A failing order POST must never
      // cost the clinician their documentation.
      const payload = composeNotePayload(draft);
      const res = await api.hospital.queue.addNote(String(encounterId), {
        ...payload,
        vitals_id: latestVitalsId ?? undefined,
      });
      const { failed: failedOrders } = await submitOrders();
      return { ...(res as any), failedOrders };
    },
    onSuccess: (res: any) => {
      // Note first, orders second — the note is the legal record, and a failed
      // order POST must never cost the clinician their documentation.
      // (Order fan-out lands with the Plan dialogs in Wave 3.)
      clearDraft();

      // The backend signs only when the acting user maps to a royan_staff row
      // (queue_clinical.py resolves royan_staff.user_id from the JWT `sub`).
      // An unlinked account gets a SAVED-BUT-UNSIGNED note. Never let that pass
      // silently under a button labelled "Sign note" — an unsigned note is not
      // the medico-legal record the clinician believes they just created.
      const signed = !!res?.note?.signed_at;
      const failed: string[] = res?.failedOrders ?? [];

      if (!signed) {
        toast({
          title: "Note saved — NOT signed",
          description:
            "Your account is not linked to a staff record, so the note could not be signed. Ask an administrator to link it, then add a signed addendum.",
          variant: "destructive",
        });
      } else if (failed.length) {
        // The note is safe; say precisely which orders are not.
        toast({
          title: `Note signed — ${failed.length} order${failed.length > 1 ? "s" : ""} failed`,
          description: `Re-enter from the Orders tab: ${failed.join("; ")}`,
          variant: "destructive",
        });
      } else {
        toast({ title: "Note signed", description: "Saved on the patient's record. To change it, open Notes and press Modify this note." });
      }
      onSigned?.(res);
    },
    onError: (err: any) =>
      toast({
        title: "Could not sign note",
        description: err?.message ?? "Please try again.",
        variant: "destructive",
      }),
  });

  const applyDiagnoses = (added: DiagnosisEntry[]) => {
    for (const d of added) dispatch({ type: "addDiagnosis", diagnosis: d });
  };
  const [freeDx, setFreeDx] = useState("");
  const addFreeDx = () => {
    const text = freeDx.trim();
    if (!text) return;
    dispatch({ type: "addDiagnosis", diagnosis: { icd_code: `${FREE_TEXT_DX}${text}`, description: text, certainty: "working" } });
    setFreeDx("");
  };

  const sectionSummary = {
    s: draft.subjective.chief_complaint,
    o: draft.objective.general || Object.values(draft.objective.systems)[0] || "",
    a: draft.assessment.diagnoses.map((d) => d.description).join(", "),
    p: draft.plan.text,
  } as const;

  return (
    <div ref={composerRef} className={cn("space-y-3", className)} onKeyDown={onKeys}>
      {lateFor && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span><b>A late entry for the visit of {lateFor}.</b> It is saved on that visit with today's date and time, and it says so under the note.</span>
        </div>
      )}
      {/* Recovered draft — offered, never silently restored. Quietly
          resurrecting text into a medico-legal document the clinician did not
          knowingly reopen is not acceptable. */}
      {pendingRestore && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
          <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <div className="flex-1">
            <p className="font-medium text-amber-800 dark:text-amber-300">
              You have a note on this visit that is not signed yet, saved {new Date(pendingRestore.savedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </p>
            <p className="text-amber-700/80 dark:text-amber-400/80">
              Carry on from where you stopped, or delete it and start again.
            </p>
          </div>
          <div className="flex shrink-0 gap-1">
            <Button size="sm" className="h-8" data-tour-id="note-carry-on" onClick={restorePending}>
              Finish this note
            </Button>
            <Button size="sm" variant="outline" className="h-8" onClick={discardPending}>
              Start again
            </Button>
          </div>
        </div>
      )}

      <ColleagueNotes others={others} takeOver={takeOver} writing={isDirty} begunBy={draft.begun_by} />

      {/* Stays visible for the whole note, mirroring the pinned context strip
          on Royan's legacy SOAP screen. */}
      <PatientContextStrip
        patientId={patientId}
        allergies={allergies}
        bloodGroup={bloodGroup}
        genotype={genotype}
        obstetric={obstetric}
      />

      <div className="flex items-center gap-2">
        <div data-tour-id="soap-stepper" className="min-w-0 flex-1">
          <SoapProgressStepper gate={gate} onJump={goTo} />
        </div>
        <ShowMeHow guide="" only={["soap-note", "note-addendum", "personal-template"]} label="Help" />
      </div>

      {/* Whole-note shortcuts: drop a full template across every section, or
          carry a previous note forward — the two the client named as "key for
          the doctors". The per-section Template buttons below still insert one
          section at a time. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          data-tour-id="soap-whole-template"
          onClick={() => setTplOpen(true)}
        >
          <FileStack className="h-3.5 w-3.5" /> Templates
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          data-tour-id="soap-copy-forward"
          disabled={patientId == null}
          title={patientId == null ? "No patient is linked to this note" : "Copy a previous note forward"}
          onClick={() => setCopyFwdOpen(true)}
        >
          <CornerUpRight className="h-3.5 w-3.5" /> Copy forward
        </Button>
        {/* The keyboard help is folded away until asked for (urology head, 23 Dec 2026: less on the page) */}
        <button type="button" onClick={() => setKeysOpen(!keysOpen)} aria-expanded={keysOpen} data-tour-id="soap-keyboard"
          className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
          <Keyboard className="h-3.5 w-3.5" /> Keyboard shortcuts {keysOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
      </div>
      {keysOpen && <p className="text-xs text-muted-foreground">
        <b className="text-foreground">Enter: new line</b> · <b className="text-foreground"><kbd className="rounded border bg-background px-1.5">`</kbd> (the key above Tab): next section</b>, S to O to A to P, then Sign note · <b className="text-foreground">Tab: next box</b>, Shift+Tab back · Alt+1 to 4: any section · Alt+M medicine · Alt+L lab · Alt+R scan · Alt+G diagnosis · Alt+T template
      </p>}

      {/* ── S ─────────────────────────────────────────────────────────────── */}
      <SoapSectionShell
        letter="S" onNextBox={() => moveBox(1)}
        title={SOAP_SECTIONS[0].title}
        hint={SOAP_SECTIONS[0].hint}
        state={gate.s}
        summary={sectionSummary.s}
        expanded={expanded === "s"}
        onToggle={() => expanded !== "s" && goTo("s")}
        nextLabel="Objective"
        onNext={() => goTo("o")}
        onLeave={(next) => advanceIfDone("s", next)}
        templateSlot={
          <span data-tour-id="soap-template-subjective">
          <SoapTemplateButton
            sources={["note", "exam-hpi"]}
            /* Only 11 chief_complaint and 11 review_of_systems phrases exist
               across all 528 templates, vs 2,883 subjective. Pooling all three
               keeps the picker useful; a CC-only list would look broken. */
            contextTypes={["subjective", "chief_complaint", "review_of_systems"]}
            patientSex={patientSex}
            onInsert={(t) => dispatch({ type: "appendTo", field: "hpc", text: t })}
            currentText={draft.subjective.hpc}
          />
          </span>
        }
      >
        <div>
          <FieldLabel required>Chief complaint</FieldLabel>
          <Textarea
            rows={2}
            data-tour-id="soap-chief-complaint"
            value={draft.subjective.chief_complaint}
            onChange={(e) => dispatch({ type: "setChiefComplaint", value: e.target.value })}
            placeholder="e.g. Headache for 3 days"
          />
        </div>
        <div>
          <FieldLabel>History of presenting complaint</FieldLabel>
          <SmartPhraseTextarea
            rows={4}
            value={draft.subjective.hpc}
            onChange={(v) => dispatch({ type: "setHpc", value: v })}
            placeholder="Onset, duration, character, aggravating and relieving factors, associated symptoms…"
          />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <FieldLabel className="mb-0">Review of systems</FieldLabel>
            <SoapTemplateButton
              sources={["exam-ros"]}
              patientSex={patientSex}
              label="ROS"
              onInsert={(t) => dispatch({ type: "appendTo", field: "ros", text: t })}
            />
          </div>
          <SmartPhraseTextarea
            rows={3}
            value={draft.subjective.ros}
            onChange={(v) => dispatch({ type: "setRos", value: v })}
            placeholder="Optional — systems reviewed and their findings"
          />
        </div>
      </SoapSectionShell>

      {/* ── O ─────────────────────────────────────────────────────────────── */}
      <SoapSectionShell
        letter="O" onNextBox={() => moveBox(1)}
        title={SOAP_SECTIONS[1].title}
        hint={SOAP_SECTIONS[1].hint}
        state={gate.o}
        summary={sectionSummary.o}
        expanded={expanded === "o"}
        onToggle={() => expanded !== "o" && goTo("o")}
        nextLabel="Assessment"
        onNext={() => goTo("a")}
        onLeave={(next) => advanceIfDone("o", next)}
        templateSlot={
          <SoapTemplateButton
            sources={["exam-pe", "note"]}
            contextTypes={["objective"]}
            patientSex={patientSex}
            onInsert={(t) => dispatch({ type: "appendTo", field: "general", text: t })}
            currentText={draft.objective.general}
          />
        }
      >
        <div>
          {/* General first, then systemic — the order the MD described:
              "General examination, no pallor, no jaundice... Then chest,
              respiratory system, cardiovascular system." */}
          <div className="mb-1 flex items-center justify-between">
            <FieldLabel className="mb-0">General examination</FieldLabel>
            {vitalsLine && !draft.objective.general.includes(vitalsLine) && (
              <button type="button" className="text-xs font-semibold text-primary hover:underline"
                onClick={() => dispatch({ type: "appendTo", field: "general", text: vitalsLine })}>Put the vitals in this note</button>
            )}
          </div>
          <SmartPhraseTextarea
            data-tour-id="soap-objective-general"
            rows={3}
            value={draft.objective.general}
            onChange={(v) => dispatch({ type: "setGeneral", value: v })}
            placeholder="e.g. No pallor, no jaundice, afebrile, not in respiratory distress"
          />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <FieldLabel className="mb-0">Systemic examination</FieldLabel>
            <SoapTemplateButton
              sources={["exam-pe"]}
              patientSex={patientSex}
              label="Findings"
              onInsert={(t) =>
                dispatch({
                  type: "setSystem",
                  system: "Systemic",
                  value: draft.objective.systems.Systemic
                    ? `${draft.objective.systems.Systemic}\n${t}`
                    : t,
                })
              }
            />
          </div>
          <Textarea
            rows={4}
            value={draft.objective.systems.Systemic ?? ""}
            onChange={(e) => dispatch({ type: "setSystem", system: "Systemic", value: e.target.value })}
            placeholder="Chest, cardiovascular, abdomen, neurological…"
          />
        </div>
      </SoapSectionShell>

      {/* ── A ─────────────────────────────────────────────────────────────── */}
      <SoapSectionShell
        letter="A" onNextBox={() => moveBox(1)}
        title={SOAP_SECTIONS[2].title}
        hint={SOAP_SECTIONS[2].hint}
        state={gate.a}
        summary={sectionSummary.a}
        expanded={expanded === "a"}
        onToggle={() => expanded !== "a" && goTo("a")}
        nextLabel="Plan"
        onNext={() => goTo("p")}
        onLeave={(next) => advanceIfDone("a", next)}
        templateSlot={
          <SoapTemplateButton
            sources={["note"]}
            contextTypes={["assessment"]}
            onInsert={(t) => dispatch({ type: "appendTo", field: "assessmentText", text: t })}
            currentText={draft.assessment.text}
          />
        }
      >
        <div>
          <div className="mb-1 flex items-center justify-between">
            <FieldLabel className="mb-0">Diagnoses</FieldLabel>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 gap-1 px-2 text-xs"
              data-tour-id="soap-add-diagnosis"
              onClick={() => setDxOpen(true)}
            >
              <Stethoscope className="h-3 w-3" />
              Add diagnosis
            </Button>
            <HelpHint id="diagnosis-code-readonly" />
          </div>
          {draft.assessment.diagnoses.length > 0 && (
            <div className="mb-2 space-y-1">
              {draft.assessment.diagnoses.map((d: DiagnosisEntry) => (
                <div
                  key={d.icd_code}
                  className="flex items-center gap-2 rounded-md border bg-muted/40 px-2 py-1 text-xs"
                >
                  <Badge
                    variant="outline"
                    className={cn("font-mono text-xs", d.is_primary && "border-blue-500/40 text-blue-600")}
                  >
                    {isFreeTextDx(d) ? "free text" : d.icd_code}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate">{d.description}</span>
                  {d.is_primary ? (
                    <span className="shrink-0 text-xs text-muted-foreground">primary</span>
                  ) : (
                    <button
                      type="button"
                      className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => dispatch({ type: "setPrimaryDiagnosis", icdCode: d.icd_code })}
                    >
                      make primary
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${d.icd_code}`}
                    onClick={() => dispatch({ type: "removeDiagnosis", icdCode: d.icd_code })}
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Type a diagnosis in words when the ICD search has no match (it is recorded without a code). */}
          <div className="mb-2 flex gap-1.5">
            <Input
              className="h-7 text-xs"
              placeholder="Or type a diagnosis in your own words, then Enter"
              value={freeDx}
              onChange={(e) => setFreeDx(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && freeDx.trim()) { e.preventDefault(); addFreeDx(); } }}
            />
            <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={!freeDx.trim()} onClick={addFreeDx}>
              Add
            </Button>
          </div>
          {draft.assessment.diagnoses.length === 0 && (
            <p className="rounded-md border border-dashed px-2 py-2 text-center text-xs text-muted-foreground">
              No diagnosis yet (optional): search ICD-10 or type one in words.
            </p>
          )}
        </div>
        <div>
          <FieldLabel>Assessment notes</FieldLabel>
          <Textarea
            rows={3}
            value={draft.assessment.text}
            onChange={(e) => dispatch({ type: "setAssessmentText", value: e.target.value })}
            placeholder="Clinical reasoning, differentials…"
          />
        </div>
      </SoapSectionShell>

      {/* ── P ─────────────────────────────────────────────────────────────── */}
      <div data-tour-id="soap-plan-section">
      <SoapSectionShell
        letter="P" onNextBox={() => moveBox(1)}
        title={SOAP_SECTIONS[3].title}
        hint={SOAP_SECTIONS[3].hint}
        state={gate.p}
        summary={sectionSummary.p}
        expanded={expanded === "p"}
        onToggle={() => expanded !== "p" && goTo("p")}
        templateSlot={
          <SoapTemplateButton
            sources={["note"]}
            contextTypes={["plan"]}
            onInsert={(t) => dispatch({ type: "appendTo", field: "planText", text: t })}
            currentText={draft.plan.text}
          />
        }
      >
        {lateFor ? (
          <p className="rounded-md border border-dashed px-2 py-1.5 text-xs text-muted-foreground">
            Orders are not sent from a note on an earlier visit: they would be billed on that day. Send them from today's visit.
          </p>
        ) : (
        <div data-tour-id="soap-order-bar">
        <PlanOrderBar
          orders={draft.plan.orders}
          onAdd={(o) => dispatch({ type: "addOrder", order: o })}
          onRemove={(id) => dispatch({ type: "removeOrder", tempId: id })}
          patientSex={patientSex}
          allergies={allergies}
          onSend={() => sendMut.mutate()}
          sending={sendMut.isPending || signMut.isPending}
          openKind={orderKind}
          onOpenKind={setOrderKind}
        />
        </div>
        )}
        <VisitDrugs encounterId={encounterId} title="Medicines sent on this visit" onChanged={(rx, did, after) => {
          // the note lists what was sent: it follows the change
          const o = draft.plan.orders.find((x) => x.sent && x.kind === "medication" && x.payload?.name === rx.drug_name);
          if (!o) return;
          dispatch({ type: "removeOrder", tempId: o.tempId });
          if (did === "edited" && after) dispatch({ type: "addOrder", order: { ...o, payload: { ...o.payload, name: after.drug_name },
            label: [after.drug_name, after.dosage, after.route, after.frequency, after.duration && `x${after.duration}`].filter(Boolean).join(" ") } });
        }} />
        <div>
          <FieldLabel>Plan</FieldLabel>
          <SmartPhraseTextarea
            rows={4}
            value={draft.plan.text}
            onChange={(v) => dispatch({ type: "setPlanText", value: v })}
            placeholder="Investigations, treatment, follow-up…"
          />
        </div>
      </SoapSectionShell>
      </div>

      {/* Always in sight, however long the note is (client, 17 Dec 2026) */}
      <div className="sticky -bottom-4 z-20 -mx-1 flex items-center gap-2 rounded-lg border-2 border-primary/40 bg-card px-3 py-2.5 shadow-lg">
        <div className="min-w-0 flex-1">
          {blockedReason ? (
            <button type="button" className="flex items-start gap-1.5 text-left text-xs font-medium text-amber-900 hover:underline dark:text-amber-300" onClick={() => missing[0] && goTo(missing[0])}>
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>{blockedReason}</span>
            </button>
          ) : (
            <p className="text-xs text-muted-foreground">
              Ready to sign. You can still modify it afterwards.
            </p>
          )}
          {isDirty && savedAt && <p className="text-xs text-muted-foreground">Saved {new Date(savedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</p>}
        </div>
        <HelpHint id="note-signed-lock" className="mr-1.5" side="top" align="end" />
        {toSend > 0 && (
          <Button type="button" className="h-10 shrink-0 bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800" disabled={sendMut.isPending || signMut.isPending} onClick={() => sendMut.mutate()}
            title={brand("Send what is on the plan to the pharmacy, lab or Scancare now. The note can be signed later.")}>
            {sendMut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Send {toSend} order{toSend === 1 ? "" : "s"}
          </Button>
        )}
        {isDirty && (
          <Button type="button" variant="outline" className="h-10 shrink-0 px-4 text-sm font-semibold" data-tour-id="soap-finish-later"
            onClick={async () => {
              const ok = await saveNow();
              toast(ok ? { title: "Saved, not signed yet", description: "Finish it on any computer: Notes to finish, at the top of Queue & Flow and of your dashboard." }
                : { title: "Saved on this computer only", description: "Roy could not be reached. Keep this note open and try again.", variant: "destructive" });
            }}>Finish later</Button>
        )}
        <Button
          ref={signRef}
          data-tour-id="soap-sign-button"
          onClick={() => {
            if (gate.canSign) { signMut.mutate(); return; }
            toast({ title: "Not signed yet", description: blockedReason ?? undefined });
            if (missing[0]) goTo(missing[0]);
          }}
          disabled={signMut.isPending || sendMut.isPending}
          className={cn("h-10 shrink-0 px-5 text-sm font-semibold", !gate.canSign && "opacity-60")}
        >
          {signMut.isPending ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <FileSignature className="mr-1.5 h-3.5 w-3.5" />
          )}
          Sign note
        </Button>
      </div>

      <DiagnosisPicker
        open={dxOpen}
        onOpenChange={setDxOpen}
        existing={draft.assessment.diagnoses}
        onApply={applyDiagnoses}
        suggestFrom={[draft.subjective.chief_complaint, draft.subjective.hpc, draft.assessment.text]
          .filter(Boolean).join(". ")}
        patientName={patientName ?? undefined}
        patientMeta={patientMeta ?? undefined}
      />

      <WholeTemplatePicker
        open={tplOpen}
        onOpenChange={setTplOpen}
        onApply={(sections) => {
          dispatch({ type: "applySections", sections });
          setExpanded("s");
        }}
      />

      <CopyForwardDialog
        open={copyFwdOpen}
        onOpenChange={setCopyFwdOpen}
        patientId={patientId}
        currentEncounterId={encounterId}
        onApply={(sections) => {
          dispatch({ type: "applySections", sections });
          setExpanded("s");
        }}
      />
    </div>
  );
}

export default SoapNoteComposer;
