/**
 * Composing a SOAP draft into the strings the backend stores.
 *
 * POST /queue/encounters/{id}/notes accepts subjective/objective/assessment/
 * plan/icd10_codes and, when `content` is omitted, composes its own
 * " | "-joined fallback (queue_clinical.py). We send an explicit `content`
 * instead so the human-readable record is exactly what the clinician saw —
 * including the staged orders, which royan_encounter_notes has no column to
 * link and would otherwise vanish from the note entirely.
 *
 * summariseSoap() intentionally mirrors the existing timeline renderer in
 * components/patient/EncounterStoryPanel.tsx (S:/O:/A:/P: joined by two
 * spaces) so a note reads identically in the composer, the Notes tab and the
 * encounter timeline. If that display ever changes, change it here.
 */

import type { DiagnosisEntry, DraftOrder, SoapDraft } from "./soap-gate";

export interface ComposedNote {
  note_type: "soap";
  subjective: string | null;
  objective: string | null;
  assessment: string | null;
  plan: string | null;
  icd10_codes: string[] | null;
  content: string;
}

const clean = (v: string | null | undefined): string => (v ?? "").trim();
const orNull = (v: string): string | null => (v ? v : null);

/**
 * Subjective is captured as three discrete fields ("it should come in
 * different input fields") but stored as one labelled block, so the structure
 * the doctor worked in survives into the record.
 */
export function composeSubjective(d: SoapDraft): string {
  const { chief_complaint, hpc, ros } = d.subjective;
  return [
    clean(chief_complaint) && `Chief complaint: ${clean(chief_complaint)}`,
    clean(hpc) && `History of presenting complaint: ${clean(hpc)}`,
    clean(ros) && `Review of systems: ${clean(ros)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** General examination first, then each systemic block — the MD's own order. */
export function composeObjective(d: SoapDraft): string {
  const parts: string[] = [];
  if (clean(d.objective.general)) {
    parts.push(`General examination: ${clean(d.objective.general)}`);
  }
  for (const [system, text] of Object.entries(d.objective.systems ?? {})) {
    if (clean(text)) parts.push(`${system}: ${clean(text)}`);
  }
  return parts.join("\n");
}

/** Diagnoses as "Description [CODE]", primary first, then any free text. */
export function composeAssessment(d: SoapDraft): string {
  const dx = [...(d.assessment.diagnoses ?? [])].sort(
    (a, b) => Number(!!b.is_primary) - Number(!!a.is_primary),
  );
  const lines = dx.map((x, i) => {
    const primary = x.is_primary || (i === 0 && !dx.some((y) => y.is_primary));
    const certainty = x.certainty && x.certainty !== "confirmed" ? ` (${x.certainty.replace(/_/g, " ")})` : "";
    const code = x.icd_code.startsWith("TXT:") ? "" : ` [${x.icd_code}]`;   // free-text diagnosis: no code
    return `${primary ? "Primary" : "Secondary"}: ${x.description}${code}${certainty}`;
  });
  if (clean(d.assessment.text)) lines.push(clean(d.assessment.text));
  return lines.join("\n");
}

const ORDER_LABEL: Record<DraftOrder["kind"], string> = {
  medication: "Rx",
  allergy: "Allergy",
  immunization: "Immunisation",
  lab: "Lab",
  radiology: "Radiology",
  procedure: "Procedure",
};

/**
 * Plan narrative plus a rendered list of the staged orders.
 * Without this the note would say "as discussed" while the actual orders lived
 * only in other tables — unreadable as a standalone legal record.
 */
export function composePlan(d: SoapDraft): string {
  const parts: string[] = [];
  if (clean(d.plan.text)) parts.push(clean(d.plan.text));

  const orders = d.plan.orders ?? [];
  if (orders.length) {
    parts.push(
      ["Orders:", ...orders.map((o) => `- ${ORDER_LABEL[o.kind] ?? o.kind}: ${o.label}`)].join("\n"),
    );
  }
  return parts.join("\n\n");
}

export function collectIcd10Codes(diagnoses: DiagnosisEntry[] | undefined): string[] {
  return Array.from(
    new Set((diagnoses ?? []).map((d) => clean(d.icd_code)).filter((c) => c && !c.startsWith("TXT:"))),
  );
}

/**
 * The S:/O:/A:/P: one-liner used by the timeline and note lists.
 * Mirrors EncounterStoryPanel.tsx:97-102 exactly.
 */
export function summariseSoap(note: {
  subjective?: string | null;
  objective?: string | null;
  assessment?: string | null;
  plan?: string | null;
  content?: string | null;
}): string {
  const soap = [
    clean(note.subjective) && `S: ${clean(note.subjective)}`,
    clean(note.objective) && `O: ${clean(note.objective)}`,
    clean(note.assessment) && `A: ${clean(note.assessment)}`,
    clean(note.plan) && `P: ${clean(note.plan)}`,
  ]
    .filter(Boolean)
    .join("  ");
  return soap || clean(note.content);
}

/** Full readable note body, section-labelled — what we store as `content`. */
export function composeNoteContent(d: SoapDraft): string {
  const s = composeSubjective(d);
  const o = composeObjective(d);
  const a = composeAssessment(d);
  const p = composePlan(d);
  return [
    s && `SUBJECTIVE\n${s}`,
    o && `OBJECTIVE\n${o}`,
    a && `ASSESSMENT\n${a}`,
    p && `PLAN\n${p}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Build the exact POST body for /queue/encounters/{id}/notes. */
export function composeNotePayload(d: SoapDraft): ComposedNote {
  const codes = collectIcd10Codes(d.assessment.diagnoses);
  return {
    note_type: "soap",
    subjective: orNull(composeSubjective(d)),
    objective: orNull(composeObjective(d)),
    assessment: orNull(composeAssessment(d)),
    plan: orNull(composePlan(d)),
    icd10_codes: codes.length ? codes : null,
    content: composeNoteContent(d),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reverse direction: a stored note / a template -> draft sections.
//
// composeNotePayload writes labelled blocks ("Chief complaint: …", "General
// examination: …", "Primary: … [CODE]", a trailing "Orders:" list). These two
// helpers read that shape back so a previous note can be COPIED FORWARD into a
// fresh draft, and a template's phrases can be APPLIED across all four sections
// at once. Both feed the reducer's "applySections" action, which only ever
// appends — so a wrong guess here can never delete a clinician's work.
// ─────────────────────────────────────────────────────────────────────────────

/** Sections merged into a draft by copy-forward / template-apply. */
export interface AppliedSections {
  chief_complaint?: string;
  hpc?: string;
  ros?: string;
  general?: string;
  systemic?: string;
  assessment?: string;
  plan?: string;
  diagnoses?: DiagnosisEntry[];
}

/** Slice a block into {label -> value} by locating each label in order; values may be multi-line. */
function extractLabelled(block: string, labels: string[]): { map: Record<string, string>; rest: string } {
  const text = block ?? "";
  const hits = labels
    .map((label) => ({ label, idx: text.indexOf(label) }))
    .filter((h) => h.idx >= 0)
    .sort((a, b) => a.idx - b.idx);
  const map: Record<string, string> = {};
  for (let i = 0; i < hits.length; i++) {
    const start = hits[i].idx + hits[i].label.length;
    const end = i + 1 < hits.length ? hits[i + 1].idx : text.length;
    map[hits[i].label] = text.slice(start, end).replace(/^[:\s]+/, "").trim();
  }
  // Text before the first label (or the whole block when no label matched).
  const rest = hits.length ? text.slice(0, hits[0].idx).trim() : text.trim();
  return { map, rest };
}

const DIAGNOSIS_LINE = /^(Primary|Secondary):\s*(.+?)\s*\[([^\]]+)\]\s*(?:\(([^)]*)\))?\s*$/;

/**
 * Reverse a stored note back into draft sections for copy-forward.
 * Carries diagnoses forward (the problem usually persists between visits) but
 * deliberately DROPS the rendered "Orders:" list — orders are specific to the
 * visit that placed them and must not be silently re-issued on a new encounter.
 */
/** A note not signed yet (as it is being written) in the sections Copy forward carries; orders stay with their visit. */
export function draftToSections(d: any): AppliedSections {
  const t = (v: any) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const systems = Object.entries(d?.objective?.systems ?? {}).filter(([, v]) => t(v)).map(([k, v]) => `${k}: ${String(v).trim()}`).join("\n");
  return {
    chief_complaint: t(d?.subjective?.chief_complaint), hpc: t(d?.subjective?.hpc), ros: t(d?.subjective?.ros),
    general: t(d?.objective?.general), systemic: systems || undefined,
    assessment: t(d?.assessment?.text), plan: t(d?.plan?.text),
    diagnoses: Array.isArray(d?.assessment?.diagnoses) && d.assessment.diagnoses.length ? d.assessment.diagnoses : undefined,
  };
}

export function parseNoteToSections(note: {
  subjective?: string | null;
  objective?: string | null;
  assessment?: string | null;
  plan?: string | null;
  content?: string | null;
  icd10_codes?: string[] | null;
}): AppliedSections {
  const out: AppliedSections = {};

  // ── Subjective ──
  const subj = clean(note.subjective);
  if (subj) {
    const { map, rest } = extractLabelled(subj, [
      "Chief complaint:",
      "History of presenting complaint:",
      "Review of systems:",
    ]);
    if (map["Chief complaint:"]) out.chief_complaint = map["Chief complaint:"];
    out.hpc = [map["History of presenting complaint:"], rest].filter(Boolean).join("\n") || undefined;
    if (map["Review of systems:"]) out.ros = map["Review of systems:"];
  }

  // ── Objective ── Whole block into "General examination" (minus its own label):
  // re-splitting systemic prose reliably is not worth the risk of mangling it.
  const obj = clean(note.objective);
  if (obj) out.general = obj.replace(/^General examination:\s*/, "").trim();

  // ── Assessment ── structured diagnoses + any free text.
  const asmt = clean(note.assessment);
  if (asmt) {
    const diagnoses: DiagnosisEntry[] = [];
    const textLines: string[] = [];
    for (const line of asmt.split("\n")) {
      const m = line.match(DIAGNOSIS_LINE);
      if (m) {
        diagnoses.push({ icd_code: m[3].trim(), description: m[2].trim(), is_primary: m[1] === "Primary" });
      } else if (line.trim()) {
        textLines.push(line);
      }
    }
    if (diagnoses.length) out.diagnoses = diagnoses;
    if (textLines.length) out.assessment = textLines.join("\n");
  }

  // ── Plan ── narrative only; strip the trailing "Orders:" block.
  let plan = clean(note.plan);
  if (plan) {
    const oi = plan.indexOf("\n\nOrders:\n");
    if (oi >= 0) plan = plan.slice(0, oi);
    plan = plan.replace(/^Orders:\n[\s\S]*$/, "").trim();
    if (plan) out.plan = plan;
  }

  // Older free-text notes keep everything in `content`. Lose nothing: surface it in HPI.
  if (!out.chief_complaint && !out.hpc && !out.general && !out.assessment && !out.plan && !out.diagnoses) {
    const body = clean(note.content);
    if (body) out.hpc = body;
  }
  return out;
}

/** Group a template's phrase rows (context_type + text) into draft sections for apply-all. */
export function templateTextsToSections(
  texts: { context_type: string; text: string }[] | undefined,
): AppliedSections {
  const bucket: Record<string, string[]> = {};
  for (const t of texts ?? []) {
    const ctx = (t.context_type || "").toLowerCase();
    const text = clean(t.text);
    if (text) (bucket[ctx] ??= []).push(text);
  }
  const join = (ctx: string) => (bucket[ctx]?.length ? bucket[ctx].join("\n") : undefined);
  return {
    chief_complaint: join("chief_complaint"),
    // "subjective" phrases are history-of-complaint prose; ROS has its own context.
    hpc: join("subjective"),
    ros: join("review_of_systems"),
    // "general" and "objective" both land in the general-examination box.
    general: [join("objective"), join("general")].filter(Boolean).join("\n") || undefined,
    assessment: join("assessment"),
    plan: join("plan"),
  };
}

/**
 * Append text into an existing field at the caret, keeping paragraphing sane.
 * Used by every template/phrase insert.
 */
export function appendAtCaret(
  existing: string,
  insert: string,
  caret?: number | null,
): string {
  const add = insert.trim();
  if (!add) return existing;
  const base = existing ?? "";
  if (!base.trim()) return add;

  if (caret == null || caret < 0 || caret > base.length) {
    return `${base.replace(/\s+$/, "")}\n${add}`;
  }
  const before = base.slice(0, caret).replace(/[ \t]+$/, "");
  const after = base.slice(caret);
  const sep = before && !before.endsWith("\n") ? "\n" : "";
  const tail = after && !after.startsWith("\n") ? "\n" : "";
  return `${before}${sep}${add}${tail}${after}`;
}
