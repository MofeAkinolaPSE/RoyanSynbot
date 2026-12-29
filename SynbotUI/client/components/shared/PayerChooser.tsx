/**
 * Who pays for this patient, asked at registration (11 Dec 2026). Before this the form only had a free-text HMO
 * box, and a patient with none was taken as private, so a staff-scheme (RHS) patient could not be registered as one.
 *
 *   Private  the patient pays
 *   Monthly  the patient pays, once a month: every visit goes on a running tab (17 Dec 2026)
 *   HMO      one of the HMOs, with the membership number
 *   Staff    (RHS) a staff scheme - Royan, Placeware or Scancare staff - with the staff number
 *   Scancare Radiology and Lab   (Scancare's counter only, 12 Dec 2026) the client pays at Scancare's till, at
 *            Scancare's own price list; on the patient's record that is simply a private patient
 *
 * The register call takes { patient_type, payer_scheme_id, hmo_id (the membership / staff number) } and opens the
 * patient's primary policy on that scheme, which the front desk then uses for each visit.
 */
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/shared/SearchSelect";
import { Segmented } from "@/components/shared/Segmented";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

export type PayerType = "private" | "monthly" | "hmo" | "staff" | "scancare";
export interface Payer { type: PayerType; scheme_id: string; member: string }
export const EMPTY_PAYER: Payer = { type: "private", scheme_id: "", member: "" };
/** Scancare's counter starts here: its own clients pay at its till, at its own prices. */
export const SCANCARE_PAYER: Payer = { type: "scancare", scheme_id: "", member: "" };
const selfPay = (p: Payer) => p.type === "private" || p.type === "monthly" || p.type === "scancare";

/** The register payload's payer fields. */
export function payerFields(p: Payer) {
  if (selfPay(p)) return { patient_type: "private", monthly_billing: p.type === "monthly", payer_scheme_id: undefined, hmo_id: undefined, hmo_provider: undefined };
  return { patient_type: p.type, payer_scheme_id: p.scheme_id ? Number(p.scheme_id) : undefined, hmo_id: p.member.trim() || undefined, hmo_provider: undefined };
}
/** True when the chosen payer is complete enough to register. */
export const payerReady = (p: Payer) => selfPay(p) || !!p.scheme_id;
/** "ROYAN STAFF" -> "Royan staff" */
const staffLabel = (n: string) => { const s = n.trim().toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };

export function PayerChooser({ value, onChange, allowStaff = true, scancare = false, monthly = false, className }: {
  value: Payer; onChange: (p: Payer) => void; allowStaff?: boolean; scancare?: boolean; monthly?: boolean; className?: string;
}) {
  const covered = !selfPay(value);
  const hmos = useQuery({ queryKey: ["coverage-hmos"], queryFn: () => api.hospital.coverage.hmos(), staleTime: 300_000, enabled: covered });
  const staff = useQuery({ queryKey: ["staff-schemes"], queryFn: () => api.hospital.queue.staffSchemes(), staleTime: 300_000, enabled: covered });
  const staffIds = new Set((staff.data?.schemes ?? []).map((s) => String(s.id)));
  const options: { id: number | string; name: string }[] = value.type === "staff"
    ? (staff.data?.schemes ?? [])
    : ((hmos.data?.hmos ?? []) as any[]).filter((h) => !staffIds.has(String(h.id)) && !h.self_pay);
  const types: [PayerType, string][] = [
    ...(scancare ? [["scancare", brand("Scancare Radiology & Lab")] as [PayerType, string]] : []),
    ["private", "Private"], ...(monthly ? [["monthly", "Monthly billing"] as [PayerType, string]] : []), ["hmo", "HMO"], ...(allowStaff ? [["staff", "Company staff (RHS)"] as [PayerType, string]] : [])];
  return (
    <div className={cn("space-y-2", className)}>
      <Segmented label="Who pays" value={value.type} options={types.map(([v, label]) => ({ value: v, label }))}
        onChange={(k) => onChange({ type: k, scheme_id: "", member: value.type === k ? value.member : "" })} />
      {value.type === "scancare" && <p className="text-xs text-muted-foreground">{brand("The client pays at Scancare, at Scancare's own price list.")}</p>}
      {value.type === "monthly" && <p className="text-xs text-muted-foreground">Nothing is paid at each visit. Everything goes on a running tab, and the cashier makes one bill at the end of the month.</p>}
      {covered && (
        <div className={cn("grid gap-2", value.type === "staff" ? "grid-cols-1" : "grid-cols-2")}>
          <div className="space-y-1">
            <Label className="text-xs">{value.type === "staff" ? "Which staff? *" : "HMO *"}</Label>
            {value.type === "staff" ? (
              <div>
                {staff.isLoading && <span className="text-xs text-muted-foreground">Loading…</span>}
                <Segmented label="Which staff" value={value.scheme_id} onChange={(v) => onChange({ ...value, scheme_id: v })}
                  options={options.map((o) => ({ value: String(o.id), label: staffLabel(o.name) }))} />
              </div>
            ) : (
              <SearchSelect label="HMO" value={value.scheme_id} onChange={(v: string) => onChange({ ...value, scheme_id: v })} searchPlaceholder="Search an HMO"
                options={[{ value: "", label: hmos.isLoading ? "Loading…" : "Choose…" }, ...options.map((o) => ({ value: String(o.id), label: o.name }))]} />)}
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{value.type === "staff" ? "Staff number" : "Membership number"}</Label>
            <Input value={value.member} onChange={(e) => onChange({ ...value, member: e.target.value })} />
          </div>
        </div>
      )}
    </div>
  );
}
