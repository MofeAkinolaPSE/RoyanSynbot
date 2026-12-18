/**
 * Item 3.3: today's theatre queue, by stage.
 *
 * Waiting (booked for today, or booked earlier and not done yet) -> Pre-op -> In theatre -> Recovery -> Done today.
 * Cases come from the doctor's plan (a procedure booked into theatre) and from the front desk (a "Procedure" visit
 * for circumcision and the like). Each card shows whether the patient has arrived, what is owed, and the next step.
 * A step that needs a record first (pre-op checklist, operative notes, post-op record) opens that record instead.
 * A day case goes home from "Done today" once the post-op record says discharge criteria are met and nothing is owed.
 */
import { payerWords } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { handlePayFirst } from "@/lib/pay-first";
import { useAuth } from "@/components/AuthProvider";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Clock, Home, Loader2, Scissors } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { UrgencyBadge } from "@/components/theatre/theatre-shared";

const COLUMNS: { key: string; label: string; tone: string }[] = [
  { key: "scheduled", label: "Waiting", tone: "border-slate-300" },
  { key: "pre_op", label: "Pre-op", tone: "border-amber-300" },
  { key: "in_theatre", label: "In theatre", tone: "border-sky-400" },
  { key: "recovery", label: "Recovery", tone: "border-blue-400" },
  { key: "completed", label: "Done today", tone: "border-green-400" },
];

/** The next stage for a case, or the record to fill in before it can move. */
function nextStep(c: any): { label: string; status?: string; tab?: string } | null {
  switch (c.status) {
    case "scheduled": return { label: "Start pre-op", status: "pre_op" };
    case "pre_op": return c.pre_op_done ? { label: "Into theatre", status: "in_theatre" } : { label: "Pre-op checklist", tab: "preop" };
    case "in_theatre": return c.op_notes_done ? { label: "To recovery", status: "recovery" } : { label: "Operative notes", tab: "opnotes" };
    case "recovery": return c.post_op_done ? { label: "Completed", status: "completed" } : { label: "Post-op record", tab: "postop" };
    default: return null;
  }
}

const minsSince = (ts?: string | null) => {
  if (!ts) return null;
  const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export function TheatreQueue({ onOpen }: { onOpen: (c: any, tab?: string) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { roles } = useAuth();
  const q = useQuery({ queryKey: ["theatre-queue"], queryFn: () => api.hospital.theatre.queue(), refetchInterval: 30_000 });
  const stages: Record<string, any[]> = q.data?.stages ?? {};
  const counts = q.data?.counts ?? {};
  const refresh = () => {
    for (const k of ["theatre-queue", "theatre-cases", "theatre-schedule", "theatre-stats"]) void qc.invalidateQueries({ queryKey: [k] });
  };

  const advance = useMutation({
    mutationFn: ({ id, status }: { id: number; status: string }) => api.hospital.theatre.advanceStatus(id, { status }),
    onSuccess: refresh,
    onError: async (e: any, v) => {
      if (await handlePayFirst(e, "theatre_case", v.id, roles, toast, refresh)) return;
      toast({ title: "Cannot move the case", description: e?.message, variant: "destructive" });
    },
  });
  const home = useMutation({
    mutationFn: (id: number) => api.hospital.theatre.sendHome(id),
    onSuccess: (r: any) => { toast({ title: "Sent home", description: r?.summary }); refresh(); },
    onError: (e: any) => toast({ title: "Cannot send home yet", description: e?.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
        <Scissors className="h-4 w-4 text-blue-500" />
        <CardTitle className="text-sm" data-tour-id="theatre-queue">Today's theatre queue</CardTitle>
        {counts.emergency > 0 && <Badge variant="destructive" className="text-xs">{counts.emergency} emergency</Badge>}
        {counts.not_arrived > 0 && <Badge variant="outline" className="text-xs">{counts.not_arrived} not arrived</Badge>}
        {counts.overdue > 0 && <Badge variant="outline" className="border-amber-400 text-xs text-amber-700">{counts.overdue} booked earlier, not done</Badge>}
        {counts.owed > 0 && <Badge variant="outline" className="border-amber-400 text-xs text-amber-700">{counts.owed} with money owed</Badge>}
        {q.isFetching && <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      </CardHeader>
      <CardContent className="pt-0">
        {q.isLoading ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading…</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-5">
            {COLUMNS.map((col) => {
              const list = stages[col.key] ?? [];
              return (
                <div key={col.key} className={cn("min-h-[6rem] rounded-md border-t-4 bg-muted/30 p-2", col.tone)}>
                  <p className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {col.label}<span>{list.length}</span>
                  </p>
                  <div className="space-y-2">
                    {list.length === 0 && <p className="text-xs text-muted-foreground">-</p>}
                    {list.map((c) => {
                      const step = nextStep(c);
                      const wait = c.status === "scheduled" ? minsSince(c.arrived ? c.checked_in_at : null)
                        : c.status === "in_theatre" ? minsSince(c.actual_start_time) : null;
                      return (
                        <div key={c.id} className="space-y-1 rounded-md border bg-background p-2 text-xs">
                          <button type="button" className="block w-full text-left" onClick={() => onOpen(c)}>
                            <p className="text-sm font-medium leading-tight">{c.patient_name}</p>
                            <p className="text-muted-foreground"><Mrn v={c.patient_mrn} />{payerWords(c) ? ` · ${payerWords(c)}` : ""}</p>
                            <p className="mt-0.5 font-medium">{c.procedure_name}</p>
                            <p className="text-muted-foreground">
                              {[c.surgeon_id && `Surgeon: ${c.surgeon_id}`, c.start_time, c.theatre_name].filter(Boolean).join(" · ") || (c.notes === "Booked at the front desk" ? "Booked at the front desk" : "")}
                            </p>
                          </button>
                          <div className="flex flex-wrap gap-1">
                            {c.urgency !== "elective" && <UrgencyBadge urgency={c.urgency} />}
                            {c.status === "scheduled" && !c.arrived && <Badge variant="outline" className="text-[10px]">Not arrived</Badge>}
                            {c.overdue && <Badge variant="outline" className="gap-0.5 border-amber-400 text-[10px] text-amber-700"><AlertTriangle className="h-2.5 w-2.5" />Booked {c.scheduled_date}</Badge>}
                            {c.owed > 0 && <Badge variant="outline" className="border-amber-400 text-[10px] text-amber-700">₦{Number(c.owed).toLocaleString()} owed</Badge>}
                            {c.encounter_type && c.encounter_type !== "outpatient" && <Badge variant="secondary" className="text-[10px]">Admitted</Badge>}
                            {wait && <Badge variant="outline" className="gap-0.5 text-[10px]"><Clock className="h-2.5 w-2.5" />{wait}</Badge>}
                          </div>
                          {step && (
                            <Button size="sm" variant={step.status ? "default" : "outline"} className="h-6 w-full text-xs"
                              disabled={advance.isPending}
                              onClick={() => step.status ? advance.mutate({ id: c.id, status: step.status }) : onOpen(c, step.tab)}>
                              {step.label}
                            </Button>
                          )}
                          {c.status === "completed" && c.can_send_home && (
                            <Button size="sm" variant="outline" className="h-6 w-full gap-1 text-xs" disabled={home.isPending}
                              title={c.owed > 0 ? "The patient pays at the cashier first" : undefined}
                              onClick={() => home.mutate(c.id)}>
                              <Home className="h-3 w-3" />Send home
                            </Button>
                          )}
                          {c.status === "completed" && c.day_case && !c.can_send_home && <p className="text-[10px] text-muted-foreground">Gone home</p>}
                          {c.status === "completed" && !c.day_case && <p className="text-[10px] text-muted-foreground">Back to the ward</p>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
