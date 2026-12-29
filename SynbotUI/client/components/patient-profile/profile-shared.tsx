/**
 * The patient profile's shared helpers and types (moved unchanged out of pages/PatientProfile.tsx, stage 2, Dec 2026),
 * used by the page and by its tabs in this folder.
 */
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { CellStack, type RecordColumn } from "@/components/patient/RecordTable";
import { Badge } from "@/components/ui/badge";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Patient {
  id: string | number;
  mrn: string;
  first_name: string;
  middle_name?: string | null;
  last_name: string;
  date_of_birth?: string;
  gender?: string;
  phone?: string;
  email?: string;
  address?: string;
  blood_group?: string;
  genotype?: string;
  allergies?: string[];
  next_of_kin_name?: string;
  next_of_kin_phone?: string;
  card_number?: string | null;
  hmo_provider?: string;
  hmo_id?: string;
  registered_at?: string;
  is_active?: boolean;
  // Added to royan_patients by migration 159 for the immunization booklet
  // header (father's/guardian's name and place of birth). The page already
  // reads both; the interface simply never caught up.
  father_name?: string;
  place_of_birth?: string;
  mother_patient_id?: number | string | null;
}

export interface Insurance {
  active: boolean;
  hmo_name?: string;
  plan_name?: string;
  membership_id?: string;
  legacy_only?: boolean;
}

export interface TimelineItem {
  type: "encounter" | "lab_order" | "prescription" | "bill";
  timestamp: string;
  record: Record<string, any>;
}

export interface ProfileData {
  patient: Patient & { insurance?: Insurance; current_encounter?: any };
  insurance?: Insurance;
  active_encounter?: Record<string, any>;
  last_encounter?: Record<string, any>;
  encounters: any[];
  lab_orders: any[];
  prescriptions: any[];
  bills: any[];
  appointments: any[];
  postings: any[];
  immunisations: any[];
  timeline: TimelineItem[];
  // Shipped by services/patient_context.py but never declared here — the page
  // reads data.clinical_notes for the Notes tab and only compiled because tsc
  // was disabled by an invalid tsconfig value.
  clinical_notes?: any[];
  // Also present in the payload and still unrendered; declared so a future
  // reader can see what is actually available rather than re-deriving it.
  discharges?: any[];
  payments?: any[];
  insurance_claims?: any[];
  radiology?: any[];
  coverage_authorizations?: any[];
  insurance_records?: any[];
  section_counts?: Record<string, number>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function calcAge(dob?: string): string {
  if (!dob) return "—";
  const years = new Date().getFullYear() - new Date(dob).getFullYear();
  return `${years} yrs`;
}

// Hope's historical dump never captured the actual drug/test name for
// pharmacy or lab records (its "pharmacy" export turned out to be billing
// invoice data with no medication fields at all, and lab orders only carry
// an internal catalog ID) — the ETL writes these exact sentinel strings when
// the source has nothing to map. Render them as an honest "no detail
// captured" state instead of fake-looking clinical content a clinician could
// mistake for real dosing/test information.
export const HOPE_PLACEHOLDER_NAMES = new Set(["Imported prescription", "Imported lab order"]);
export function isPlaceholderRecord(name: string | undefined, source: string | undefined): boolean {
  return source === "hope" && !!name && HOPE_PLACEHOLDER_NAMES.has(name);
}

// Same root cause, a different shape: Hope's dump resolves "who" (a doctor,
// orderer, prescriber) to either a bare internal numeric ID (appointment
// slots' doctor_name, most of lab_orders.ordered_by) or a generic ETL-bot
// sentinel ("hope_ingest", all of prescriptions.prescribed_by — the source
// never captured a real prescriber at all). Showing either as if it were a
// real name is misleading; label them honestly until the reference/catalog
// tables get re-extracted from Hope to resolve the IDs to real names.
export function isRawIdAttribution(value: string | undefined | null): boolean {
  return !!value && /^\d+$/.test(value.trim());
}
export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export function formatAttribution(value: string | undefined | null): string | null {
  if (!value) return null;
  if (value === "hope_ingest") return "Not recorded by source system";
  if (value === "system") return "System";
  if (isRawIdAttribution(value)) return `Staff ID ${value} (name not yet resolved)`;
  // A bare JWT-sub uuid answers nobody's "who did this" — the backend now
  // resolves these to names (see whoDid); this is the honest fallback for the
  // few legacy/unresolvable rows so a raw uuid never reaches the screen.
  if (UUID_RE.test(value.trim())) return "Staff (name not yet resolved)";
  return value;
}
/**
 * "Who did this" for a record: prefer the name the backend resolved
 * (`*_name`), fall back to formatting the raw id. Keeps every attribution site
 * one short call instead of repeating the `name ?? format(id)` dance.
 */
export function whoDid(name: string | undefined | null, id: string | undefined | null): string | null {
  const n = (name ?? "").trim();
  if (n) return n;
  return formatAttribution(id);
}

export function fmtDate(ts?: string): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
}

// Builds the recordDetail payload for a prescription row — shared by the
// Active and Past Medications lists so dispensing history (added once here)
// shows up consistently in both instead of drifting between two copies.
/**
 * royan_ward_stay_history stores admitted_at/discharged_at and no duration, and
 * the endpoint computes none, so length of stay is derived here. An open stay
 * measures to now, which is what a ward round actually wants to know.
 */
export function lengthOfStay(admitted?: string | null, discharged?: string | null): string | null {
  if (!admitted) return null;
  const start = new Date(admitted).getTime();
  const end = discharged ? new Date(discharged).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const days = Math.floor((end - start) / 86_400_000);
  const hours = Math.floor(((end - start) % 86_400_000) / 3_600_000);
  const suffix = discharged ? "" : " so far";
  if (days === 0) return `${hours} hour${hours === 1 ? "" : "s"}${suffix}`;
  return `${days} day${days === 1 ? "" : "s"}${hours ? `, ${hours}h` : ""}${suffix}`;
}

/**
 * Structured SOAP columns first (notes written since the migration), falling
 * back to the older JSON-in-content convention. Extracted because the table
 * needs it in two columns and the panel needs it again on click.
 */
/**
 * The urgency left-border from the Laboratory worklist, so a stat order reads
 * the same on the chart as it does on the worklist.
 */
export const URGENCY_ACCENT: Record<string, string> = {
  stat: "border-l-red-500",
  urgent: "border-l-orange-500",
  routine: "border-l-transparent",
};

/**
 * Specialist notes carry an open-ended note_data blob whose keys vary by
 * template, so the columns are derived rather than declared. Falsy values are
 * dropped: an unticked checkbox is not a finding.
 */
/**
 * One column set for both medication tables. A placeholder row (legacy billing
 * line with no drug name) renders muted and says so, rather than showing an
 * empty cell that reads as missing data.
 */
export const MED_COLUMNS: RecordColumn<any>[] = [
  {
    header: "Drug",
    cell: (rx: any) => {
      const noDetail = isPlaceholderRecord(rx.drug_name, rx.external_source);
      return (
        <CellStack
          muted={noDetail}
          primary={noDetail ? "No drug detail captured" : rx.drug_name}
          secondary={noDetail ? "Legacy billing record only" : [rx.dosage, rx.frequency].filter(Boolean).join(" · ")}
        />
      );
    },
  },
  { header: "Route", width: "w-[100px]", className: "capitalize text-muted-foreground", cell: (rx: any) => rx.route ?? "—" },
  { header: "Duration", width: "w-[110px]", className: "text-muted-foreground", cell: (rx: any) => rx.duration ?? "—" },
  {
    header: "Status",
    width: "w-[130px]",
    cell: (rx: any) => (
      <Badge variant="outline" className="text-xs capitalize">
        {rx.status?.replace(/_/g, " ") ?? "—"}
      </Badge>
    ),
  },
];

export function specialistNoteRows(n: any): [string, any][] {
  if (!n?.note_data || typeof n.note_data !== "object") return [];
  return Object.entries(n.note_data as Record<string, any>)
    .filter(([, val]) => val != null && val !== "" && val !== false)
    .map(([key, val]): [string, any] => [
      key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      typeof val === "boolean" ? (val ? "Yes" : "No") : String(val),
    ]);
}

export function noteSoap(n: any): Record<string, string> | null {
  if (n.subjective || n.objective || n.assessment || n.plan) {
    return { subjective: n.subjective, objective: n.objective, assessment: n.assessment, plan: n.plan };
  }
  try { return JSON.parse(n.content); } catch { return null; }
}

export function rxRecordDetail(rx: any, noDetail: boolean): RecordDetail {
  if (noDetail) {
    return {
      title: "Prescription",
      subtitle: `${new Date(rx.prescribed_at ?? "").toLocaleDateString("en-NG")}`,
      rows: [
        ["Status", "No drug detail captured"],
        ["Notes", "Legacy billing record only — the source system didn't record a medication name or dosage."],
      ],
    };
  }
  const dispensing: any[] = Array.isArray(rx.dispensing) ? rx.dispensing : [];
  return {
    title: rx.drug_name ?? "Prescription",
    subtitle: `${rx.dosage ?? "—"} · ${rx.frequency ?? "—"}`,
    rows: [
      ["Duration", rx.duration],
      ["Route", rx.route],
      ["Quantity", rx.quantity != null ? `${rx.quantity} ${rx.unit ?? ""}`.trim() : null],
      ["Special instructions", rx.special_instructions],
      ["Status", rx.status?.replace(/_/g, " ")],
      ["Prescribed by", whoDid(rx.prescribed_by_name, rx.prescribed_by)],
      ["Prescribed at", rx.prescribed_at ? fmtDateTime(rx.prescribed_at) : null],
      ...(dispensing.length > 0
        ? dispensing.map((d, i): [string, any] => [
            dispensing.length > 1 ? `Dispensed (${i + 1}/${dispensing.length})` : "Dispensed",
            `${d.quantity_dispensed ?? "—"} ${d.unit ?? ""} · ${whoDid(d.dispensed_by_name, d.dispensed_by) ?? "—"} · ${d.dispensed_at ? fmtDateTime(d.dispensed_at) : "—"}${d.batch_number ? ` · Batch ${d.batch_number}` : ""}`,
          ])
        : [["Dispensed", rx.status === "pending" ? "Not yet dispensed" : null] as [string, any]]),
    ],
  };
}

export function fmtDateTime(ts?: string): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("en-NG", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

export function waitMins(ts?: string): string {
  if (!ts) return "";
  const mins = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m ago`;
}


// ─── Sub-components ───────────────────────────────────────────────────────────

export function InfoRow({ label, value, icon: Icon }: { label: string; value?: string | null; icon?: React.ElementType }) {
  return (
    <div className="flex items-start gap-2 text-sm">
      {Icon && <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate font-medium">{value || "—"}</p>
      </div>
    </div>
  );
}
