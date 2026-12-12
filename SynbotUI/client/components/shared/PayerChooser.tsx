/**
 * Who pays for this patient, asked at registration (11 Dec 2026). Before this the form only had a free-text HMO
 * box, and a patient with none was taken as private, so a staff-scheme (RHS) patient could not be registered as one.
 *
 *   Private  the patient pays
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
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export type PayerType = "private" | "hmo" | "staff" | "scancare";
export interface Payer { type: PayerType; scheme_id: string; member: string }
export const EMPTY_PAYER: Payer = { type: "private", scheme_id: "", member: "" };
/** Scancare's counter starts here: its own clients pay at its till, at its own prices. */
export const SCANCARE_PAYER: Payer = { type: "scancare", scheme_id: "", member: "" };
const selfPay = (p: Payer) => p.type === "private" || p.type === "scancare";

/** The register payload's payer fields. */
export function payerFields(p: Payer) {
  if (selfPay(p)) return { patient_type: "private", payer_scheme_id: undefined, hmo_id: undefined, hmo_provider: undefined };
  return { patient_type: p.type, payer_scheme_id: p.scheme_id ? Number(p.scheme_id) : undefined, hmo_id: p.member.trim() || undefined, hmo_provider: undefined };
}
/** True when the chosen payer is complete enough to register. */
export const payerReady = (p: Payer) => selfPay(p) || !!p.scheme_id;
/** "ROYAN STAFF" -> "Royan staff" */
const staffLabel = (n: string) => { const s = n.trim().toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };

export function PayerChooser({ value, onChange, allowStaff = true, scancare = false, className }: {
  value: Payer; onChange: (p: Payer) => void; allowStaff?: boolean; scancare?: boolean; className?: string;
}) {
  const covered = !selfPay(value);
  const hmos = useQuery({ queryKey: ["coverage-hmos"], queryFn: () => api.hospital.coverage.hmos(), staleTime: 300_000, enabled: covered });
  const staff = useQuery({ queryKey: ["staff-schemes"], queryFn: () => api.hospital.queue.staffSchemes(), staleTime: 300_000, enabled: covered });
  const staffIds = new Set((staff.data?.schemes ?? []).map((s) => String(s.id)));
  const options: { id: number | string; name: string }[] = value.type === "staff"
    ? (staff.data?.schemes ?? [])
    : ((hmos.data?.hmos ?? []) as any[]).filter((h) => !staffIds.has(String(h.id)) && !h.self_pay);
  const types: [PayerType, string][] = [
    ...(scancare ? [["scancare", "Scancare Radiology & Lab"] as [PayerType, string]] : []),
    ["private", "Private"], ["hmo", "HMO"], ...(allowStaff ? [["staff", "Staff (RHS)"] as [PayerType, string]] : [])];
  return (
    <div className={cn("space-y-2", className)}>
      <div className="inline-flex rounded-md border bg-muted p-0.5 text-xs">
        {types.map(([k, label]) => (
          <button key={k} type="button" onClick={() => onChange({ type: k, scheme_id: "", member: value.type === k ? value.member : "" })}
            className={cn("rounded px-3 py-1 font-medium", value.type === k ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>{label}</button>
        ))}
      </div>
      {value.type === "scancare" && <p className="text-xs text-muted-foreground">The client pays at Scancare, at Scancare's own price list.</p>}
      {covered && (
        <div className={cn("grid gap-2", value.type === "staff" ? "grid-cols-1" : "grid-cols-2")}>
          <div className="space-y-1">
            <Label className="text-xs">{value.type === "staff" ? "Which staff? *" : "HMO *"}</Label>
            {value.type === "staff" ? (
              <div className="flex flex-wrap gap-1.5">
                {staff.isLoading && <span className="text-xs text-muted-foreground">Loading…</span>}
                {options.map((o) => (
                  <button key={o.id} type="button" onClick={() => onChange({ ...value, scheme_id: String(o.id) })}
                    className={cn("rounded-md border px-3 py-1.5 text-xs font-medium", value.scheme_id === String(o.id) ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted")}>{staffLabel(o.name)}</button>
                ))}
              </div>
            ) : (
            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={value.scheme_id}
              onChange={(e) => onChange({ ...value, scheme_id: e.target.value })}>
              <option value="">{hmos.isLoading ? "Loading…" : "Choose…"}</option>
              {options.map((o) => <option key={o.id} value={String(o.id)}>{o.name}</option>)}
            </select>)}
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
