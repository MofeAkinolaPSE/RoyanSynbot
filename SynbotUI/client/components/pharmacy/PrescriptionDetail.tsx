import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Loader2, Pill } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { historyDate } from "@/components/shared/DepartmentHistory";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const LOOK: Record<string, string> = {
  dispensed: "border-emerald-500/50 text-emerald-700 dark:text-emerald-400", partially_dispensed: "border-amber-500/50 text-amber-700 dark:text-amber-400",
  pending: "border-amber-500/50 text-amber-700 dark:text-amber-400", cancelled: "border-red-500/50 text-red-700 dark:text-red-400",
};

/** One entry of a patient's medication history, opened (client, 17 Dec 2026): what was ordered, what was given, when, by
 *  whom and from which batch. */
export function PrescriptionDetail({ id, patientName, onClose, onStory }: { id: number | string | null; patientName?: string; onClose: () => void; onStory?: (encounterId: number) => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["rx-detail", String(id)], queryFn: () => api.hospital.pharmacy.getRx(String(id)), enabled: id != null });
  const rx: any = data?.prescription ?? {};
  const given: any[] = data?.dispensing_records ?? [];
  const hope = !!rx.external_source;
  const status = given.length && rx.status === "pending" ? "dispensed" : rx.status;      // Hope never closed its own
  const facts: [string, any][] = [
    ["Dose", rx.dosage], ["How often", rx.frequency], ["For how long", rx.duration], ["Route", rx.route],
    ["Ordered", hope ? null : `${Number(rx.quantity ?? 0).toLocaleString()} ${rx.unit ?? ""}`],
    ["Given", given.length ? `${Number(data?.total_dispensed ?? 0).toLocaleString()} ${hope ? "in all" : rx.unit ?? ""}` : "nothing yet"],
    ["Prescribed by", rx.paper_prescriber ?? rx.prescribed_by_name ?? (rx.prescribed_by && !/^[0-9a-f-]{30,}$|hope_ingest/i.test(rx.prescribed_by) ? rx.prescribed_by : null)],
    ["Instructions", rx.special_instructions],
  ];
  return (
    <Dialog open={id != null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 text-base"><Pill className="h-4 w-4 text-primary" /> {isLoading ? "Opening…" : hope && given.length > 1 ? `${given.length} drugs` : rx.drug_name}
            {status && <Badge variant="outline" className={cn("capitalize", LOOK[status])}>{String(status).replace(/_/g, " ")}</Badge>}</DialogTitle>
          <DialogDescription>{[patientName ?? rx.patient_name, historyDate(rx.prescribed_at), hope ? "from Hope" : null].filter(Boolean).join(" · ")}</DialogDescription>
        </DialogHeader>
        {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : error ? <p className="py-6 text-center text-sm text-destructive">It could not be opened. {(error as any)?.message}</p> : (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="font-medium">{v}</dd></div>)}
            </dl>
            <div>
              <h4 className="mb-1.5 text-sm font-semibold">What was given</h4>
              {given.length === 0 ? <p className="rounded-md border px-3 py-4 text-center text-sm text-muted-foreground">
                {rx.not_given_reason ? `Not given: ${rx.not_given_reason}` : "Nothing was given on this prescription."}</p> : (
                <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm">
                  <thead><tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                    <th className="px-3 py-1.5 font-medium">Drug</th><th className="px-3 font-medium">Date</th><th className="px-3 text-right font-medium">Quantity</th><th className="px-3 text-right font-medium">Cost</th><th className="px-3 font-medium">Given by</th></tr></thead>
                  <tbody>{given.map((g) => (
                    <tr key={g.id} className="border-b align-top last:border-0">
                      <td className="px-3 py-1.5 font-medium">{g.drug_name ?? rx.drug_name}{g.batch_number && <span className="block text-xs font-normal text-muted-foreground">batch {g.batch_number}</span>}</td>
                      <td className="whitespace-nowrap px-3 py-1.5">{historyDate(g.dispensed_at)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{Number(g.quantity_dispensed ?? 0).toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{naira(Number(g.quantity_dispensed ?? 0) * Number(g.unit_cost ?? 0))}</td>
                      <td className="px-3 py-1.5 text-muted-foreground">{g.dispensed_by_name ?? (g.external_source ? "Hope" : "—")}{g.collected_by && <span className="block text-xs">to {g.collected_by}</span>}</td>
                    </tr>))}</tbody>
                </table></div>)}
            </div>
            {onStory && rx.encounter_id && <Button variant="outline" size="sm" className="gap-1" onClick={() => onStory(Number(rx.encounter_id))}>See the whole visit <ChevronRight className="h-3.5 w-3.5" /></Button>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
