/**
 * Item 3.1: today's immunisation queue.
 *
 * Everyone the front desk checked in for "Immunisation" (baby or mother) who is still in the building, with the last
 * dose on record and the dose due next (or the oldest one missed). "Open record" opens the child's vaccination card
 * for this visit: the nurse ticks the doses given, each is billed on the visit and comes off the immunisation store.
 * Once paid, "Finish" closes the visit.
 */
import { payerWords } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, Loader2, Syringe } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StockNeeded } from "@/components/stores/StockNeeded";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

function age(dob?: string | null) {
  if (!dob) return "";
  const days = Math.floor((Date.now() - new Date(dob).getTime()) / 86400000);
  if (days < 60) return `${days} days`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365.25)} years`;
}

export function ImmunisationQueue() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["immunisation-queue"], queryFn: () => api.hospital.mch.immunisationQueue(), refetchInterval: 30_000 });
  const rows: any[] = q.data?.queue ?? [];
  const finish = useMutation({
    mutationFn: (encounterId: number) => api.hospital.mch.finishImmunisationVisit(encounterId),
    onSuccess: () => { toast({ title: "Visit finished" }); void qc.invalidateQueries({ queryKey: ["immunisation-queue"] }); },
    onError: (e: any) => toast({ title: "Cannot finish yet", description: e?.message, variant: "destructive" }),
  });

  return (
    <Card className="border-primary/30">
      <CardHeader className="flex-row items-center gap-2 space-y-0 pb-2">
        <Syringe className="h-4 w-4 text-primary" />
        <CardTitle className="text-sm" data-tour-id="immunisation-queue">Today's immunisation queue</CardTitle>
        <span className="text-xs text-muted-foreground">checked in at the front desk</span>
        <Badge variant="outline" className="ml-auto text-xs">{rows.length}</Badge>
      </CardHeader>
      <CardContent className="space-y-2 pt-0">
        <StockNeeded department="IMMUNISATION" items={q.data?.stock_needed ?? []} />
        {q.isLoading && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading…</p>}
        {!q.isLoading && rows.length === 0 && (
          <p className="text-xs text-muted-foreground">Nobody is waiting. Patients appear here when the front desk checks them in for "Immunisation".</p>
        )}
        {rows.map((r) => {
          const due = r.oldest_overdue ?? r.next_due;
          const overdue = !!r.oldest_overdue;
          return (
            <div key={r.encounter_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2">
              <span className="font-mono text-xs text-muted-foreground">{r.queue_number}</span>
              <div className="min-w-[10rem]">
                <p className="text-sm font-medium">{r.patient_name}</p>
                <p className="text-xs text-muted-foreground"><Mrn v={r.mrn} />{r.date_of_birth ? ` · ${age(r.date_of_birth)}` : ""}{payerWords(r) ? ` · ${payerWords(r)}` : ""}</p>
              </div>
              <div className="text-xs">
                <p className="text-muted-foreground">Last dose</p>
                <p>{r.last_dose ? `${r.last_dose.vaccine_name}${r.last_dose.dose_number ? ` (dose ${r.last_dose.dose_number})` : ""} · ${fmtDate(r.last_dose.date_given)}` : "None on record"}</p>
              </div>
              <div className="text-xs">
                <p className="text-muted-foreground">{overdue ? "Missed" : "Due next"}</p>
                <p className={cn(overdue && "font-medium text-red-600")}>
                  {due ? `${due.vaccine_name} · ${fmtDate(due.due_date)}${overdue && due.days_overdue ? ` (${due.days_overdue} days ago)` : ""}` : "Schedule complete"}
                </p>
              </div>
              {r.given_today?.length > 0 && (
                <Badge variant="secondary" className="gap-1 text-xs"><CheckCircle2 className="h-3 w-3" />Given today: {r.given_today.join(", ")}</Badge>
              )}
              {(r.to_give ?? []).map((v: any, i: number) => (
                <Badge key={i} variant="outline" className={cn("gap-1 text-xs", v.paid ? "border-green-600/50 text-green-700 dark:text-green-400" : "border-amber-400 text-amber-700")}>
                  <Syringe className="h-3 w-3" />{v.name}: {v.paid ? "paid, give it" : "not paid yet"}</Badge>
              ))}
              {!r.to_give?.length && !r.given_today?.length && ((r.due_now ?? []).length > 0
                ? <Badge variant="outline" className="whitespace-normal text-xs">Due now: {r.due_now.map((v: any) => v.name).join(", ")}. To pay for at the cashier</Badge>
                : <Badge variant="outline" className="text-xs text-muted-foreground">Vaccine to choose and pay for at the cashier</Badge>)}
              {r.owed > 0 && <Badge variant="outline" className="border-amber-400 text-xs text-amber-700">₦{Number(r.owed).toLocaleString()} to pay</Badge>}
              <div className="ml-auto flex gap-1.5">
                <Button size="sm" className="h-7 text-xs" onClick={() => navigate(`/hospital/immunisation/${r.patient_id}?encounter=${r.encounter_id}`)}>
                  Open record
                </Button>
                <Button size="sm" variant="outline" className="h-7 text-xs" disabled={finish.isPending || !r.given_today?.length}
                  title={!r.given_today?.length ? "Record the dose given first" : r.owed > 0 ? "The patient pays at the cashier first" : undefined}
                  onClick={() => finish.mutate(r.encounter_id)}>
                  Finish
                </Button>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
