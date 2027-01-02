/**
 * Admitted means in a bed (client, 2 Jan 2027). Two outpatients showed Admitted at the pharmacy: their visits had been
 * opened as Inpatient with no bed, so Roy held their orders off the cashier's bills as if on a ward bill. A visit marked
 * Inpatient or Emergency (from the list) with no bed, no open emergency and no admission request waiting is listed here until
 * someone asks for a bed for it or puts it back to outpatient. The warning beside the care setting says what it does.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BedDouble, Loader2, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

export function NotAdmitted() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery({ queryKey: ["not-admitted"], queryFn: () => api.hospital.queue.notAdmitted(), refetchInterval: 60_000, retry: false });
  const done = () => { qc.invalidateQueries({ queryKey: ["not-admitted"] }); qc.invalidateQueries({ queryKey: ["admission-requests"] }); qc.invalidateQueries({ queryKey: ["pharmacy-rx"] }); };
  const back = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => api.hospital.queue.backToOutpatient(id, reason),
    onSuccess: (r: any) => { toast({ title: "Back to outpatient", description: r?.bills?.length ? `Sent to the cashier: ${r.bills.join(", ")}.` : "Orders are billed as for any outpatient." }); done(); },
    onError: (e: any) => toast({ title: "Could not change the visit", description: e?.message, variant: "destructive" }),
  });
  const ask = useMutation({
    mutationFn: (id: number) => api.hospital.queue.requestAdmission(id, { reason: "Marked inpatient with no bed: a bed is needed", urgency: "routine" }),
    onSuccess: () => { toast({ title: "Asked for a bed", description: "The patient is on the admission requests, for a nurse to give a bed." }); done(); },
    onError: (e: any) => toast({ title: "Could not ask for a bed", description: e?.message, variant: "destructive" }),
  });
  const rows: any[] = data?.visits ?? [];
  if (!rows.length) return null;
  return (
    <div className="space-y-1.5 rounded-md border-2 border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-tour-id="not-admitted">
      <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-4 w-4 text-amber-600" /> Marked inpatient, no bed: {rows.length}</p>
      <p className="text-xs text-muted-foreground">
        Roy treats these visits as admitted (orders on a ward bill, not sent to the cashier), but the patient has no bed. Ask for a bed if they are staying; otherwise <b>Make outpatient</b>.
      </p>
      <ul className="divide-y rounded-md border bg-background">
        {rows.map((r) => (
          <li key={r.encounter_id} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
            <span className="min-w-0 flex-1">
              <b>{r.patient_name}</b> <span className="font-mono text-xs text-muted-foreground">{r.mrn}</span>
              <span className="block text-xs text-muted-foreground">{r.label}{r.department ? ` · ${r.department}` : ""} · opened {new Date(r.created_at).toLocaleString()}{r.bed_asked_at ? " · bed asked for over a day ago" : ""}</span>
            </span>
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={ask.isPending || !!r.bed_asked_at} onClick={() => ask.mutate(Number(r.encounter_id))}>
              <BedDouble className="h-3.5 w-3.5" /> Ask for a bed
            </Button>
            <Button size="sm" className="h-7 gap-1 text-xs" disabled={back.isPending}
              onClick={() => {
                const reason = window.prompt(`Put ${r.patient_name}'s visit back to outpatient? Orders then go to the cashier as for any outpatient.\n\nWhy (for the record)?`, "Not admitted: the visit was opened as inpatient by mistake");
                if (reason && reason.trim().length >= 3) back.mutate({ id: Number(r.encounter_id), reason: reason.trim() });
              }}>
              {back.isPending && back.variables?.id === Number(r.encounter_id) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserRound className="h-3.5 w-3.5" />} Make outpatient
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Beside a care setting: what choosing anything but Outpatient does (client, 2 Jan 2027). */
export function CareSettingWarning({ value }: { value?: string }) {
  if (!value || value === "outpatient") return null;
  return (
    <p className="rounded-md border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200" data-tour-id="care-setting-warning">
      {value === "inpatient"
        ? "Inpatient: the patient waits for a bed, and their orders go on a ward bill, not to the cashier. Only for a patient who is being admitted; anyone else is Outpatient."
        : value === "emergency"
          ? "Emergency: care first, payment after, and orders are held off the cashier. For a real emergency use the Emergency button; anyone else is Outpatient."
          : "Treated as admitted, so orders go on a ward bill, not to the cashier, until a nurse gives a bed. Only for a patient who is being admitted; anyone else is Outpatient."}
    </p>
  );
}
