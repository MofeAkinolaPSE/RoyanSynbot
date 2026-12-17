import { cn } from "@/lib/utils";

/** On an HMO patient's visit, who pays for one service: the HMO, or the patient themselves (client, 17 Dec 2026). */
export function WhoPays({ patientPays, onChange, className }: { patientPays: boolean; onChange: (patientPays: boolean) => void; className?: string }) {
  return (
    <div className={cn("flex items-center gap-2 text-xs", className)} role="group" aria-label="Who pays for this one">
      <span className="text-muted-foreground">Who pays</span>
      <span className="inline-flex rounded-md border bg-muted p-0.5">
        {([[false, "HMO"], [true, "Patient pays"]] as const).map(([v, label]) => (
          <button key={label} type="button" aria-pressed={patientPays === v} onClick={() => onChange(v)}
            className={cn("rounded px-2.5 py-0.5 font-medium", patientPays !== v ? "hover:bg-primary/10" : v ? "bg-sky-700 text-white shadow" : "bg-primary text-primary-foreground shadow")}>{label}</button>
        ))}
      </span>
    </div>
  );
}
