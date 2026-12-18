import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { typeBorn } from "@/lib/patient-line";
import { cn } from "@/lib/utils";
export { SectionLabel } from "@/components/shared/panel-shared";
// Re-exported so existing call sites keep their import path.
export { DetailRow } from "@/components/shared/panel-shared";

// Blank date/text inputs in these forms default to "", not undefined — sent
// as-is, an empty string in a date column ('') fails at the DB (Postgres
// rejects it for `date`, unlike NULL). Strip before every mutationFn call.
export function stripEmptyStrings<T extends Record<string, any>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== "") (out as any)[k] = v;
  }
  return out;
}

export const ANC_STATUS_COLORS: Record<string, string> = {
  active:      "bg-green-100 text-green-700 border-green-300",
  delivered:   "bg-blue-100 text-blue-700 border-blue-300",
  miscarriage: "bg-red-100 text-red-700 border-red-300",
  referred:    "bg-orange-100 text-orange-700 border-orange-300",
  closed:      "bg-slate-100 text-slate-600 border-slate-300",
};
/** What each status is called on the screen. */
export const ANC_STATUS_NAMES: Record<string, string> = {
  active: "Pregnant now", delivered: "Delivered", miscarriage: "Pregnancy lost", referred: "Referred out", closed: "Ended, outcome not written",
};
export const MODE_NAMES: Record<string, string> = { svd: "Normal delivery", assisted: "Vacuum / assisted", cs: "Caesarean", breech: "Breech delivery" };

/** Offered as one-tap choices on the form; anything else can be typed. */
export const RISKS = [
  "Previous caesarean", "High blood pressure in pregnancy", "Known hypertensive", "Diabetes", "Twins", "Fibroids", "Rhesus negative",
  "Sickle cell disease", "Hepatitis B positive", "Low-lying placenta", "Cervical cerclage", "IVF pregnancy", "Growth-restricted baby", "Asthma",
];

export const fmtDay = (d?: string | null) =>
  d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const addDays = (iso: string, n: number) => { const d = new Date(iso.slice(0, 10) + "T12:00:00"); d.setDate(d.getDate() + n); return isoDay(d); };
export const todayIso = () => isoDay(new Date());
/** Weeks and days pregnant on a day, from the last period, else from the due date. */
export function gestation(a: { lmp?: string | null; edd?: string | null }, on = todayIso()): string {
  const from = a.lmp || (a.edd ? addDays(a.edd, -280) : null);
  if (!from) return "";
  const days = Math.round((new Date(on + "T12:00:00").getTime() - new Date(from.slice(0, 10) + "T12:00:00").getTime()) / 86400000);
  return days < 0 || days > 320 ? "" : `${Math.floor(days / 7)}w${days % 7 ? ` ${days % 7}d` : ""}`;
}
export const highBp = (s?: number | string | null, d?: number | string | null) => Number(s) >= 140 || Number(d) >= 90;

const boxOf = (iso?: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "");
const isoOf = (t: string) => {
  const v = t.length === 10 ? t.split("/").reverse().join("-") : "";
  return v && !isNaN(new Date(v + "T12:00:00").getTime()) && addDays(v, 0) === v ? v : "";
};
/** A date typed day/month/year. Gives back yyyy-mm-dd once it is a real date, "" when cleared. */
export function DateBox({ value, onChange, id, className }: { value?: string | null; onChange: (iso: string) => void; id?: string; className?: string }) {
  const [text, setText] = useState(boxOf(value));
  useEffect(() => { if (value) setText(boxOf(value)); }, [value]);
  return (
    <Input id={id} inputMode="numeric" placeholder="dd/mm/yyyy" value={text}
      className={cn("h-8 text-sm", text.length === 10 && !isoOf(text) && "border-red-400", className)}
      onChange={(e) => {
        const t = typeBorn(e.target.value);
        setText(t);
        if (!t || isoOf(t)) onChange(isoOf(t));
      }} />
  );
}

export function RiskBadges({ risks, max }: { risks?: string | null; max?: number }) {
  const all = (risks ?? "").split(/;\s*/).filter(Boolean);
  if (!all.length) return null;
  const shown = max ? all.slice(0, max) : all;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {shown.map((r) => <Badge key={r} variant="outline" className="gap-1 border-red-300 text-xs font-medium text-red-700"><AlertTriangle className="h-3 w-3" />{r}</Badge>)}
      {all.length > shown.length && <Badge variant="outline" className="text-xs" title={all.join(", ")}>+{all.length - shown.length}</Badge>}
    </span>
  );
}

export const DELIVERY_MODE_COLORS: Record<string, string> = {
  svd:      "bg-green-100 text-green-700 border-green-300",
  assisted: "bg-yellow-100 text-yellow-700 border-yellow-300",
  cs:       "bg-sky-100 text-sky-700 border-sky-300",
  breech:   "bg-orange-100 text-orange-700 border-orange-300",
};

export function ANCStatusBadge({ status }: { status?: string }) {
  const s = status ?? "active";
  return (
    <Badge variant="outline" className={cn("text-xs", ANC_STATUS_COLORS[s] || "")}>
      {ANC_STATUS_NAMES[s] ?? s}
    </Badge>
  );
}

export function BoolCheck({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer">
      <div
        onClick={() => onChange(!checked)}
        className={cn(
          "w-4 h-4 rounded border flex items-center justify-center cursor-pointer transition-colors flex-shrink-0",
          checked ? "bg-green-100 border-green-500" : "border-border hover:border-ring"
        )}
      >
        {checked && <span className="w-2 h-2 rounded-full bg-green-600" />}
      </div>
      <span className="text-xs text-muted-foreground">{label}</span>
    </label>
  );
}

export const emptyAnc = {
  patient_id: "", encounter_id: "", gravida: "", para: "",
  lmp: "", edd: "", gestational_age_weeks: "",
  blood_group: "", rhesus: "",
  hiv_status: "", hbsag: "", syphilis: "",
  malaria_prophylaxis: false, tetanus_toxoid: false, iron_folic_acid: false,
  risk_factors: "", referred_from: "", notes: "",
  genotype: "", partner_genotype: "", height_cm: "", obstetric_history: "", medical_history: "", surgical_history: "", family_history: "",
  allergies: "", delivery_plan: "",
};

export const emptyVisit = {
  visit_date: "", gestational_age_weeks: "", weight_kg: "",
  bp_systolic: "", bp_diastolic: "", fundal_height_cm: "",
  fetal_heart_rate: "", presentation: "", engagement: "",
  oedema: false, proteinuria: false, urine_glucose: "", haemoglobin: "",
  malaria_rapid_test: "", drugs_given: "", counselling_given: "",
  next_visit_date: "", clinician_id: "", notes: "",
};

export const emptyDelivery = {
  delivery_date: "", delivery_time: "",
  mode_of_delivery: "svd", indication: "",
  duration_of_labour_hours: "", blood_loss_ml: "",
  placenta_complete: true, perineal_tear: "", episiotomy: false,
  maternal_complications: "", anaesthesia_type: "", attending_clinician: "", notes: "",
};

export const emptyNewborn = {
  sex: "male", birth_weight_kg: "", length_cm: "", head_circumference_cm: "",
  apgar_1min: "", apgar_5min: "", apgar_10min: "",
  gestational_age_at_birth: "",
  cry_at_birth: true, resuscitation_needed: false, resuscitation_type: "",
  congenital_anomalies: "",
  eye_prophylaxis: false, vitamin_k_given: false, bcg_given: false,
  opv0_given: false, hbv_given: false,
  breast_feeding_initiated: true, notes: "",
  father_name: "", place_of_birth: "",
};
