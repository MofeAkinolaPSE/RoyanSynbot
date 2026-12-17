/**
 * Coming back for results (client, 17 Dec 2026): patients who went home until a test is out. They are on nobody's queue.
 * When the result is ready the desk can phone them; when they arrive, "Patient is back" puts the same visit on today's
 * queue - no new arrival, no new consultation. On another day the result review is billed; the same day nothing is.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2, Phone, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/** "Patient is back for the result", with the message that says what happens next. */
export function useResultsReturn(onDone?: () => void) {
  const { toast } = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number | string) => api.hospital.queue.resultsReturn(id),
    onSuccess: (r: any) => {
      const due = Number(r.bill?.patient_balance ?? 0);
      toast({
        title: `${r.queue_number || "The patient"} is back on the queue`,
        description: r.bill?.error ?? (due > 0 ? `Result review ₦${due.toLocaleString("en-NG")}: the patient pays at the cashier, then sees the doctor.`
          : r.bill ? "The result review is on the HMO's bill. The doctor has been told." : "Nothing to pay. The doctor has been told."),
      });
      for (const k of ["results-returns", "clinical-queue", "queue", "fd-active-encounter-check"]) void qc.invalidateQueries({ queryKey: [k] });
      onDone?.();
    },
    onError: (e: any) => toast({ title: "Not put on the queue", description: e?.message, variant: "destructive" }),
  });
}

export function ResultsReturns() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [all, setAll] = useState(false);
  const { data } = useQuery({ queryKey: ["results-returns"], queryFn: () => api.hospital.queue.resultsReturns(), refetchInterval: 60_000 });
  const back = useResultsReturn();
  useRealtimeChannel("encounter_updates", (m: any) => {
    const e = m?.event ? m : m?.payload ?? m?.data ?? {};
    void qc.invalidateQueries({ queryKey: ["results-returns"] });
    if (e.event === "doctor_ready") toast({ title: e.title, description: e.body, duration: 30_000 });
    if (e.event === "results_called") {
      toast({ title: `${e.queue_number ?? "Patient"}: the doctor will see them now`, description: [e.patient_name, e.room, e.doctor].filter(Boolean).join(" · ") });
    }
  });
  const visits: any[] = data?.visits ?? [];
  if (!visits.length) return null;
  const shown = all ? visits : visits.slice(0, 5);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
        <CalendarClock className="h-4 w-4 text-primary" />
        <CardTitle className="text-sm">Coming back for results ({visits.length})</CardTitle>
        {data.ready > 0 && <Badge variant="outline" className="border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-300">{data.ready} ready: tell the patient</Badge>}
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y">
          {shown.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-2.5 text-sm">
              <div className="min-w-[10rem] flex-1">
                <p className="font-medium">{v.patient_name} <span className="font-mono text-xs font-normal text-muted-foreground"><Mrn v={v.mrn} /></span></p>
                <p className="text-xs text-muted-foreground">Seen {new Date(v.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}{v.consulting_doctor ? ` by ${v.consulting_doctor}` : ""}</p>
              </div>
              <span className={cn("text-xs", v.ready || v.results_called_at ? "font-semibold text-teal-700 dark:text-teal-300" : "text-muted-foreground")}>
                {v.results_called_at ? "The doctor is ready: ring them to come" : v.ready ? "Results ready" : `Still out: ${v.still_out}`}
              </span>
              {v.phone && <a href={`tel:${v.phone}`} className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"><Phone className="h-3 w-3" />{v.phone}</a>}
              <Button size="sm" variant={v.ready ? "default" : "outline"} className="h-8 gap-1.5" disabled={back.isPending} onClick={() => back.mutate(v.id)}
                      title={v.same_day ? "Same day: nothing to pay" : "Another day: the result review is billed"}>
                {back.isPending && back.variables === v.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserCheck className="h-3.5 w-3.5" />} Patient is back
              </Button>
            </li>
          ))}
        </ul>
        {visits.length > 5 && <button type="button" className="w-full border-t px-5 py-2 text-xs text-primary hover:bg-muted/40" onClick={() => setAll((a) => !a)}>{all ? "Show fewer" : `Show all ${visits.length}`}</button>}
      </CardContent>
    </Card>
  );
}
