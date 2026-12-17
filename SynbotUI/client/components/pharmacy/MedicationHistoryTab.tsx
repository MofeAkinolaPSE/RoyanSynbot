import { useQuery } from "@tanstack/react-query";
import { Loader2, Pill } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { SectionLabel, DetailRow } from "@/components/shared/panel-shared";
import { PatientHistoryList } from "@/components/shared/DepartmentHistory";
import { api } from "@/lib/api-client";

/**
 * One patient's complete medication history.
 *
 * "pharmacy can view the complete dosage regimen. So for a particular patient,
 * you can see the entire history just by clicking on that patient."
 *
 * The regimen is built from what was DISPENSED, not what was prescribed: one
 * drug per row, and what the patient actually received. Below it every
 * prescription, each opening the visit around it.
 */
const fmtDate = (v: any) => (v ? new Date(v).toLocaleDateString() : "—");

export function MedicationHistoryTab({ patientId, patientName, onStory }: { patientId: number | string; patientName?: string; onStory: (encounterId: number) => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ["medication-history", patientId],
    queryFn: () => api.hospital.pharmacy.medicationHistory(patientId),
    enabled: !!patientId,
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const c = data?.counts ?? {};
  const regimen: any[] = data?.regimen ?? [];
  const rx: any[] = data?.prescriptions ?? [];
  const list = <PatientHistoryList dept="pharmacy" patientId={patientId} patientName={patientName} onStory={onStory} />;

  if (!regimen.length && !rx.length) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        No medication recorded for this patient.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline" className="gap-1"><Pill className="h-3 w-3" />{c.distinct_drugs ?? 0} drugs</Badge>
        <Badge variant="outline">{c.prescriptions ?? 0} prescriptions</Badge>
        <Badge variant="outline">{c.dispensing ?? 0} dispensed</Badge>
        {Number(c.never_collected) > 0 && (
          <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">
            {c.never_collected} never collected
          </Badge>
        )}
      </div>

      <section>
        <SectionLabel icon={<Pill className="h-3.5 w-3.5" />} label="Regimen — what this patient has actually received" />
        {regimen.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            Nothing has been dispensed to this patient.
          </p>
        ) : (
          <ul className="space-y-1">
            {regimen.map((g) => (
              <li
                key={g.drug_name}
                className="flex items-start justify-between gap-2 border-b border-border/30 py-1.5 last:border-0"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium">{g.drug_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {g.times_dispensed}× · {Number(g.total_quantity).toLocaleString()} units total
                  </p>
                </div>
                <div className="shrink-0 text-right text-xs text-muted-foreground">
                  <div>last {fmtDate(g.last_dispensed)}</div>
                  <div>since {fmtDate(g.first_dispensed)}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Separator />

      <section>
        <SectionLabel icon={<Pill className="h-3.5 w-3.5" />} label="Prescriptions" />
        {list}
      </section>
    </div>
  );
}
