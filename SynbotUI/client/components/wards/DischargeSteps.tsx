import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, ClipboardCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { ConfirmGivenDialog } from "@/components/pharmacy/WardDrugs";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { SectionLabel } from "@/components/shared/panel-shared";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/** Said while the discharge is being written, when the bill may not be right yet. */
export function DischargeWarning({ encounterId }: { encounterId: number | string }) {
  const { data } = useQuery({ queryKey: ["discharge-steps", String(encounterId)], queryFn: () => api.hospital.pharmacy.dischargeSteps(encounterId) });
  const left = (data?.steps ?? []).filter((s: any) => !s.done && ["confirm", "pharmacy"].includes(s.key));
  if (!left.length) return null;
  return (
    <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <span>The drugs are not settled, so the bill may charge for some the patient did not receive. {left.map((s: any) => `${s.who}: ${s.label.toLowerCase()} (${s.detail.toLowerCase()})`).join(". ")}.</span>
    </p>
  );
}

/**
 * The way home, step by step, with where this patient stands and whose turn it is (client, 17 Dec 2026): the nurse
 * confirms the drugs, the pharmacy closes them, the bill is made and paid, the patient is discharged. Only money owed
 * stops a discharge; the steps before it make the bill right.
 */
export function DischargeSteps({ encounterId, patient, className }: { encounterId: number | string; patient?: string; className?: string }) {
  const { roles } = useAuth();
  const [confirm, setConfirm] = useState<"nurse" | "pharmacy" | null>(null);
  const { data } = useQuery({ queryKey: ["discharge-steps", String(encounterId)], queryFn: () => api.hospital.pharmacy.dischargeSteps(encounterId), refetchInterval: 30_000 });
  const steps: any[] = data?.steps ?? [];
  if (!steps.length) return null;
  const has = (...r: string[]) => (roles ?? []).some((x) => [...r, "admin"].includes(String(x).toLowerCase()));
  const act: Record<string, { label: string; go: () => void } | undefined> = {
    confirm: has("nurse", "doctor") ? { label: "Confirm what was given", go: () => setConfirm("nurse") } : undefined,
    pharmacy: has("pharmacist") ? { label: "Nothing more to give", go: () => setConfirm("pharmacy") } : undefined,
  };
  return (
    <section className={cn("space-y-2", className)} data-tour-id="discharge-steps">
      <div className="flex items-center gap-2">
        <SectionLabel icon={<ClipboardCheck className="h-3.5 w-3.5" />} label="Going home: the steps" />
        <span className="ml-auto"><ShowMeHow guide="" only={["discharge-inpatient"]} label="Show me how" /></span>
      </div>
      <ol className="divide-y rounded-md border">
        {steps.map((s, i) => {
          const next = s.key === data.next;
          const a = act[s.key];
          return (
            <li key={s.key} className={cn("flex items-center gap-3 px-3 py-2", next && "bg-primary/10")}>
              <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                s.done ? "bg-emerald-600 text-white" : next ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                {s.done ? <Check className="h-3.5 w-3.5" aria-label="Done" /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{s.label} <span className="font-normal text-muted-foreground">· {s.who}</span></span>
                <span className="block text-xs text-muted-foreground">{s.detail}</span>
              </span>
              {a && !s.done && <Button size="sm" variant={next ? "default" : "outline"} className="h-8 shrink-0 text-xs" onClick={a.go}>{a.label}</Button>}
            </li>
          );
        })}
      </ol>
      {confirm && <ConfirmGivenDialog encounterId={encounterId} patient={patient} mode={confirm} onClose={() => setConfirm(null)} />}
    </section>
  );
}
