/**
 * Who pays, and outpatient or inpatient, read the same way on every queue (client, 18 Dec 2026). The server's
 * who_pays service fills payer_type, payer_name, pays_privately, monthly_billing, membership_id, care and place.
 */
import { Badge } from "@/components/ui/badge";
import { MonthlyTag } from "@/components/billing/MonthlyBilling";
import { cn } from "@/lib/utils";

/** "HMO · AVON"; a company or family account by its own name. */
export const hmoLabel = (row: any): string => !row.payer_name ? "HMO" : row.payer_company || /\bHMO\b/i.test(row.payer_name) ? row.payer_name : `HMO · ${row.payer_name}`;

export function PayerTag({ row, member = false }: { row: any; member?: boolean }) {
  if (row.monthly_billing) return <MonthlyTag />;
  const number = member && row.membership_id && <div className="mt-0.5 font-mono text-xs text-muted-foreground">{row.membership_id}</div>;
  if (row.payer_type === "staff") return (
    <><Badge variant="outline" className="whitespace-nowrap border-sky-400 text-xs text-sky-800 dark:text-sky-300"
      title={`Billed to the staff scheme${row.payer_name ? `: ${row.payer_name}` : ""}`}>RHS · Staff</Badge>{number}</>
  );
  if (row.payer_type === "hmo" || row.pays_privately) return (
    <>
      <Badge variant="outline" className="max-w-[190px] whitespace-normal rounded-md border-violet-400 text-left text-xs leading-tight text-violet-800 dark:text-violet-300">{hmoLabel(row)}</Badge>
      {row.pays_privately ? <div className="mt-0.5 whitespace-nowrap text-xs text-muted-foreground">paying privately</div> : number}
    </>
  );
  return <span className="text-xs text-muted-foreground">Private</span>;
}

/** For one line of small text: "HMO · name", "RHS", or nothing for a private patient. */
export const payerWords = (row: any): string | null =>
  row.monthly_billing ? "Monthly billing" : row.payer_type === "staff" ? "RHS"
    : row.payer_type === "hmo" ? hmoLabel(row)
      : row.pays_privately ? `${hmoLabel(row)}, paying privately` : null;

export function CareTag({ row, className }: { row: any; className?: string }) {
  const ipd = row.care === "ipd";
  return (
    <div className={className}>
      <span title={ipd ? "Inpatient" : "Outpatient"} className={cn("rounded px-1.5 py-0.5 text-xs font-semibold",
        ipd ? "bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-200" : "bg-muted text-foreground")}>{ipd ? "IPD" : "OPD"}</span>
      {row.place && <div className="mt-0.5 text-xs text-muted-foreground">{row.place}</div>}
    </div>
  );
}

/** An HMO patient paying this visit themselves, at our own prices (client, 26 Dec 2026): plain on every screen it touches. */
export function PaysPrivatelyTag({ hmo, className }: { hmo?: string | null; className?: string }) {
  return (
    <span className={cn("inline-block rounded border border-violet-400 bg-violet-50 px-1.5 py-0.5 text-xs font-medium text-violet-900 dark:bg-violet-950/40 dark:text-violet-200", className)}
      title="The HMO stays on file; this visit is paid by the patient at private prices">
      {hmo ? `${hmoLabel({ payer_name: hmo })}, ` : "HMO patient, "}paying privately
    </span>
  );
}
