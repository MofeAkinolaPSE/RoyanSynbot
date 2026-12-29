/**
 * SOAP draft state.
 *
 * A reducer rather than a dozen useState calls: gating derives from the WHOLE
 * draft (see lib/soap-gate.ts), every section mutates a different branch, and
 * the persistence layer needs one serialisable object to write. Splitting it
 * into separate state slots would mean recomputing the gate from scattered
 * values on every render and would make draft restore fiddly.
 */
import { api, type OtherNoteDraft } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  emptySoapDraft,
  evaluateSoapGate,
  isDraftDirty,
  type DiagnosisEntry,
  type DraftOrder,
  type SoapDraft,
} from "@/lib/soap-gate";

const STORAGE_PREFIX = "synbot_soap_draft_v1";
const SAVE_DEBOUNCE_MS = 500;
const SERVER_DEBOUNCE_MS = 2500;

export type SoapAction =
  | { type: "setChiefComplaint"; value: string }
  | { type: "setHpc"; value: string }
  | { type: "setRos"; value: string }
  | { type: "setGeneral"; value: string }
  | { type: "setSystem"; system: string; value: string }
  | { type: "removeSystem"; system: string }
  | { type: "addDiagnosis"; diagnosis: DiagnosisEntry }
  | { type: "removeDiagnosis"; icdCode: string }
  | { type: "setPrimaryDiagnosis"; icdCode: string }
  | { type: "setAssessmentText"; value: string }
  | { type: "setPlanText"; value: string }
  | { type: "addOrder"; order: DraftOrder }
  | { type: "removeOrder"; tempId: string }
  | { type: "ordersSent"; tempIds: string[] }
  | { type: "appendTo"; field: "hpc" | "ros" | "general" | "assessmentText" | "planText"; text: string }
  // Merge a whole set of sections into the draft at once — the primitive behind
  // both "apply a full template" and "copy a previous note forward". Every field
  // is APPENDED, never overwritten, so applying a template or copying a note can
  // only ever add to what the clinician has already written, never lose it.
  | { type: "applySections"; sections: ApplySections }
  | { type: "replace"; draft: SoapDraft }
  | { type: "reset" };

/** Structured payload merged by "applySections" (template-apply / copy-forward). */
export interface ApplySections {
  chief_complaint?: string;
  hpc?: string;
  ros?: string;
  general?: string;
  systemic?: string;
  assessment?: string;
  plan?: string;
  diagnoses?: DiagnosisEntry[];
}

/** Append `add` onto `existing`, keeping paragraphing sane; blank `add` is a no-op. */
function joinText(existing: string, add: string | undefined, sep = "\n"): string {
  const t = (add ?? "").trim();
  if (!t) return existing;
  return existing.trim() ? `${existing.replace(/\s+$/, "")}${sep}${t}` : t;
}

export function soapReducer(state: SoapDraft, action: SoapAction): SoapDraft {
  switch (action.type) {
    case "setChiefComplaint":
      return { ...state, subjective: { ...state.subjective, chief_complaint: action.value } };
    case "setHpc":
      return { ...state, subjective: { ...state.subjective, hpc: action.value } };
    case "setRos":
      return { ...state, subjective: { ...state.subjective, ros: action.value } };

    case "setGeneral":
      return { ...state, objective: { ...state.objective, general: action.value } };
    case "setSystem":
      return {
        ...state,
        objective: {
          ...state.objective,
          systems: { ...state.objective.systems, [action.system]: action.value },
        },
      };
    case "removeSystem": {
      const { [action.system]: _drop, ...rest } = state.objective.systems;
      return { ...state, objective: { ...state.objective, systems: rest } };
    }

    case "addDiagnosis": {
      // De-duplicate by code; the first diagnosis added becomes primary.
      if (state.assessment.diagnoses.some((d) => d.icd_code === action.diagnosis.icd_code)) {
        return state;
      }
      const isFirst = state.assessment.diagnoses.length === 0;
      return {
        ...state,
        assessment: {
          ...state.assessment,
          diagnoses: [
            ...state.assessment.diagnoses,
            { ...action.diagnosis, is_primary: action.diagnosis.is_primary ?? isFirst },
          ],
        },
      };
    }
    case "removeDiagnosis": {
      const remaining = state.assessment.diagnoses.filter((d) => d.icd_code !== action.icdCode);
      // Never leave a list with no primary — promote the first survivor.
      if (remaining.length && !remaining.some((d) => d.is_primary)) {
        remaining[0] = { ...remaining[0], is_primary: true };
      }
      return { ...state, assessment: { ...state.assessment, diagnoses: remaining } };
    }
    case "setPrimaryDiagnosis":
      return {
        ...state,
        assessment: {
          ...state.assessment,
          diagnoses: state.assessment.diagnoses.map((d) => ({
            ...d,
            is_primary: d.icd_code === action.icdCode,
          })),
        },
      };
    case "setAssessmentText":
      return { ...state, assessment: { ...state.assessment, text: action.value } };

    case "setPlanText":
      return { ...state, plan: { ...state.plan, text: action.value } };
    case "addOrder":
      return { ...state, plan: { ...state.plan, orders: [...state.plan.orders, action.order] } };
    case "removeOrder":
      return {
        ...state,
        plan: { ...state.plan, orders: state.plan.orders.filter((o) => o.tempId !== action.tempId) },
      };

    case "ordersSent":
      return { ...state, plan: { ...state.plan, orders: state.plan.orders.map((o) => (action.tempIds.includes(o.tempId) ? { ...o, sent: true } : o)) } };

    case "appendTo": {
      const join = (existing: string) => (existing.trim() ? `${existing.replace(/\s+$/, "")}\n${action.text}` : action.text);
      switch (action.field) {
        case "hpc":
          return { ...state, subjective: { ...state.subjective, hpc: join(state.subjective.hpc) } };
        case "ros":
          return { ...state, subjective: { ...state.subjective, ros: join(state.subjective.ros) } };
        case "general":
          return { ...state, objective: { ...state.objective, general: join(state.objective.general) } };
        case "assessmentText":
          return { ...state, assessment: { ...state.assessment, text: join(state.assessment.text) } };
        case "planText":
          return { ...state, plan: { ...state.plan, text: join(state.plan.text) } };
        default:
          return state;
      }
    }

    case "applySections": {
      const s = action.sections;
      let next: SoapDraft = {
        ...state,
        subjective: {
          // Chief complaint is a single line — join with " / " rather than a newline.
          chief_complaint: joinText(state.subjective.chief_complaint, s.chief_complaint, " / "),
          hpc: joinText(state.subjective.hpc, s.hpc),
          ros: joinText(state.subjective.ros, s.ros),
        },
        objective: {
          ...state.objective,
          general: joinText(state.objective.general, s.general),
          systems: s.systemic
            ? { ...state.objective.systems, Systemic: joinText(state.objective.systems.Systemic ?? "", s.systemic) }
            : state.objective.systems,
        },
        assessment: { ...state.assessment, text: joinText(state.assessment.text, s.assessment) },
        plan: { ...state.plan, text: joinText(state.plan.text, s.plan) },
      };
      if (s.diagnoses?.length) {
        const have = new Set(next.assessment.diagnoses.map((d) => d.icd_code));
        const diags = [...next.assessment.diagnoses];
        for (const d of s.diagnoses) {
          if (!d.icd_code || have.has(d.icd_code)) continue;
          have.add(d.icd_code);
          diags.push({ ...d, is_primary: d.is_primary ?? diags.length === 0 });
        }
        // Never leave a non-empty list without a primary.
        if (diags.length && !diags.some((d) => d.is_primary)) diags[0] = { ...diags[0], is_primary: true };
        next = { ...next, assessment: { ...next.assessment, diagnoses: diags } };
      }
      return next;
    }

    case "replace":
      return action.draft;
    case "reset":
      return emptySoapDraft();
    default:
      return state;
  }
}

/** Shape written to localStorage. Versioned so a format change can be ignored. */
interface StoredDraft {
  v: 1;
  savedAt: string;
  draft: SoapDraft;
  by?: string;                 // who wrote it: a shared computer never offers one doctor's note to another
}

function storageKey(encounterId: string | number) {
  return `${STORAGE_PREFIX}:${encounterId}`;
}

function readStored(encounterId: string | number): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(storageKey(encounterId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft;
    if (parsed?.v !== 1 || !parsed.draft?.subjective) return null;
    if (parsed.by && parsed.by !== authClient.getSubject()) return null;
    return parsed;
  } catch {
    // Corrupt or unavailable storage must never block note-writing.
    return null;
  }
}

/** Is a note being written for this visit and not signed yet (on this computer)? */
export const hasUnsignedDraft = (encounterId: string | number) => readStored(encounterId) != null;

export interface UseSoapDraftResult {
  draft: SoapDraft;
  dispatch: React.Dispatch<SoapAction>;
  gate: ReturnType<typeof evaluateSoapGate>;
  isDirty: boolean;
  /** A recovered draft awaiting an explicit Restore/Discard decision. */
  pendingRestore: { savedAt: string; draft: SoapDraft } | null;
  restorePending: () => void;
  discardPending: () => void;
  /** Clear both in-memory and persisted state (call after a successful sign). */
  clearDraft: () => void;
  /** When it was last saved on the server; null: not yet. */
  savedAt: string | null;
  /** Save now, for the button. False: the server could not be reached, and it stays on this computer. */
  saveNow: () => Promise<boolean>;
  /** Others with an unsigned note on this visit (a doctor also gets what they wrote). */
  others: OtherNoteDraft[];
  /** Carry on a colleague's unsigned note: it replaces this one and becomes yours to finish and sign. */
  takeOver: (o: OtherNoteDraft) => Promise<void>;
}

/** The note as it is written: kept on this computer at once and on the server a moment later, so it can be finished on any
 *  computer (client, 18 Dec 2026). `resume`: the person asked to finish it, so it opens as it was left. */
export function useSoapDraft(encounterId: string | number, resume = false): UseSoapDraftResult {
  const [draft, dispatch] = useReducer(soapReducer, undefined, emptySoapDraft);
  const [pendingRestore, setPendingRestore] = useState<{ savedAt: string; draft: SoapDraft } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleared = useRef(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [others, setOthers] = useState<OtherNoteDraft[]>([]);
  const serverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsent = useRef<SoapDraft | null>(null);      // written since the last save on the server

  const gate = useMemo(() => evaluateSoapGate(draft), [draft]);
  const isDirty = useMemo(() => isDraftDirty(draft), [draft]);

  // Offer any recovered draft — never restore silently. Quietly resurrecting
  // text into a medico-legal document the clinician did not knowingly reopen
  // is not acceptable; they must choose.
  useEffect(() => {
    let gone = false;
    const offer = (d: { savedAt: string; draft: SoapDraft }) => {
      if (resume) dispatch({ type: "replace", draft: d.draft });
      else setPendingRestore(d);
    };
    const stored = readStored(encounterId);
    const local = stored && isDraftDirty(stored.draft) ? { savedAt: stored.savedAt, draft: stored.draft } : null;
    api.hospital.queue.noteDraft(encounterId).then((r) => {
      if (gone) return;
      setOthers(r?.others ?? []);
      const there = r?.mine?.draft?.subjective && isDraftDirty(r.mine.draft) ? { savedAt: r.mine.saved_at, draft: r.mine.draft as SoapDraft } : null;
      // a colleague carried this person's note on (it is theirs now): the copy left on this computer is not offered again
      const handedOn = !there && (r?.others ?? []).some((o) => o.draft?.begun_by && local && new Date(o.saved_at) >= new Date(local.savedAt));
      if (handedOn) { try { window.localStorage.removeItem(storageKey(encounterId)); } catch { /* ignore */ } }
      const best = there && (!local || new Date(there.savedAt) >= new Date(local.savedAt)) ? there : handedOn ? null : local;
      if (!best) return;
      if (unsent.current) setPendingRestore(best);      // already writing: offered, never put over what is on the screen
      else offer(best);
    }).catch(() => { if (!gone && local) offer(local); });
    return () => { gone = true; };
  }, [encounterId, resume]);

  const push = useCallback(async (): Promise<boolean> => {
    if (serverTimer.current) clearTimeout(serverTimer.current);
    const d = unsent.current;
    if (!d) return true;
    unsent.current = null;
    const g = evaluateSoapGate(d);
    const missing = (["s", "o", "a", "p"] as const).filter((k) => g[k].status !== "complete" && g[k].blockedReason).map((k) => g[k].blockedReason!.toLowerCase());
    try {
      const r = await api.hospital.queue.saveNoteDraft(encounterId, { draft: d, missing });
      if (!cleared.current) setSavedAt(r.saved_at);
      // the note began a visit nobody had begun: the panel and the lists show it at once (client, 29 Dec 2026)
      if (r.begun) window.dispatchEvent(new CustomEvent("roy:visit-begun", { detail: encounterId }));
      return true;
    } catch {
      if (!cleared.current) unsent.current = unsent.current ?? d;      // sent again with the next change
      return false;
    }
  }, [encounterId]);

  // leaving the note sends what is not saved yet
  useEffect(() => () => { void push(); }, [push]);

  // Debounced persistence so an interrupted session keeps its work.
  useEffect(() => {
    if (cleared.current) return;
    if (!isDirty) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try {
        const payload: StoredDraft = { v: 1, savedAt: new Date().toISOString(), draft, by: authClient.getSubject() ?? undefined };
        window.localStorage.setItem(storageKey(encounterId), JSON.stringify(payload));
      } catch {
        /* quota or private mode — losing autosave is survivable, crashing is not */
      }
    }, SAVE_DEBOUNCE_MS);
    unsent.current = draft;
    if (serverTimer.current) clearTimeout(serverTimer.current);
    serverTimer.current = setTimeout(() => void push(), SERVER_DEBOUNCE_MS);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [draft, isDirty, encounterId, push]);

  const restorePending = useCallback(() => {
    if (!pendingRestore) return;
    dispatch({ type: "replace", draft: pendingRestore.draft });
    setPendingRestore(null);
  }, [pendingRestore]);

  const discardPending = useCallback(() => {
    setPendingRestore(null);
    void api.hospital.queue.dropNoteDraft(encounterId).catch(() => {});
    try {
      window.localStorage.removeItem(storageKey(encounterId));
    } catch {
      /* ignore */
    }
  }, [encounterId]);

  const clearDraft = useCallback(() => {
    cleared.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (serverTimer.current) clearTimeout(serverTimer.current);
    unsent.current = null;      // the server drops its copy when the note is signed
    setSavedAt(null);
    dispatch({ type: "reset" });
    setPendingRestore(null);
    try {
      window.localStorage.removeItem(storageKey(encounterId));
    } catch {
      /* ignore */
    }
    // Allow autosave again for a subsequent note on the same encounter.
    setTimeout(() => {
      cleared.current = false;
    }, SAVE_DEBOUNCE_MS + 50);
  }, [encounterId]);

  const takeOver = useCallback(async (o: OtherNoteDraft) => {
    if (!o.draft || !o.user_id) return;
    const next = { ...emptySoapDraft(), ...o.draft } as SoapDraft;
    const r = await api.hospital.queue.takeOverNoteDraft(encounterId, o.user_id, next);
    unsent.current = null;
    setPendingRestore(null);
    dispatch({ type: "replace", draft: { ...next, begun_by: r.begun_by } });
    setSavedAt(r.saved_at);
    setOthers((l) => l.filter((x) => x.user_id !== o.user_id));
  }, [encounterId]);

  return { draft, dispatch, gate, isDirty, pendingRestore, restorePending, discardPending, clearDraft, savedAt, saveNow: push, others, takeOver };
}
