/**
 * The inpatient drug chart (client, 17 Dec 2026).
 *
 *   DrugChart        one stay: what the pharmacy sent, each drug's doses day by day, and one press for "Given"
 *   MedicationRound  the nursing station's list: who needs a drug now, in which bed
 *
 * The nurse presses Given when the patient has had the dose. The chart then shows when the next one is due, and keeps the
 * count the discharge needs (backend services/drug_chart.py), so nothing is left to confirm when the patient goes home.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, Check, CheckCircle2, Clock, Loader2, PackageCheck, Pill, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Id = number | string;
const hm = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 });
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function dayName(d: Date): string {
  const t = new Date(), y = new Date(Date.now() - 86_400_000), m = new Date(Date.now() + 86_400_000);
  if (dayKey(d) === dayKey(t)) return "Today";
  if (dayKey(d) === dayKey(y)) return "Yesterday";
  if (dayKey(d) === dayKey(m)) return "Tomorrow";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}
/** "22:00", or "Tomorrow 06:00" when it is another day. */
export function dueText(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return dayKey(d) === dayKey(new Date()) ? hm(d) : `${dayName(d)} ${hm(d)}`;
}
const amount = (d: any, units?: number | null) => (units ?? d.per_dose) ? `${n(units ?? d.per_dose)} ${d.unit ?? ""}${Number(units ?? d.per_dose) > 1 ? "s" : ""}`.trim() : d.dosage || "";
const directions = (d: any) => [d.dosage, d.frequency, d.route, d.duration].filter(Boolean).join(" · ");

const REASONS = [["refused", "Patient refused"], ["held", "Held by the doctor"], ["not_available", "Not available"], ["omitted", "Missed"]] as const;

function useDose(after?: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fresh = () => { for (const k of ["drug-chart", "medication-round", "discharge-steps", "ward-drugs", "encounter-activity"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const fail = (e: any) => { fresh(); toast({ title: "Not recorded", description: e?.message, variant: "destructive" }); };
  const give = useMutation({
    mutationFn: ({ drug, ...p }: { drug: any; status?: string; units?: number; at?: string; reason?: string; notes?: string }) => api.hospital.pharmacy.recordDose(drug.id, p),
    onSuccess: (r: any, v) => {
      fresh();
      const d = r.drug, given = !v.status || v.status === "given";
      toast({ title: given ? `${d.drug_name}: given` : `${d.drug_name}: not given`,
        description: d.state === "more" ? "That was the last one on the ward. Ask the pharmacy for more." : d.state === "finished" ? "The course is finished." : d.due_at ? `Next dose ${dueText(d.due_at)}.` : undefined });
      after?.();
    },
    onError: fail,
  });
  const undo = useMutation({ mutationFn: (id: Id) => api.hospital.pharmacy.undoDose(id), onSuccess: () => { fresh(); toast({ title: "Dose taken off the chart" }); }, onError: fail });
  const receive = useMutation({ mutationFn: (encounterId: Id) => api.hospital.pharmacy.drugsReceived(encounterId), onSuccess: () => { fresh(); toast({ title: "Received on the ward" }); }, onError: fail });
  return { give, undo, receive };
}

/** The one press. Early doses ask first, so a drug is not given twice. */
function GivenButton({ drug, give, big }: { drug: any; give: ReturnType<typeof useDose>["give"]; big?: boolean }) {
  const busy = give.isPending && String((give.variables as any)?.drug?.id) === String(drug.id);
  const now = drug.state === "due" || drug.state === "late";
  return (
    <Button size="sm" disabled={give.isPending} variant={now ? "default" : "outline"} data-tour-id="drug-given"
      className={cn("shrink-0 gap-1.5 font-semibold", big ? "h-10 px-4" : "h-8 px-3", now && "bg-emerald-600 text-white hover:bg-emerald-700")}
      onClick={(e) => {
        e.stopPropagation();
        if (drug.state === "later" && !window.confirm(`The next dose of ${drug.drug_name} is due ${dueText(drug.due_at)}. Was it given now?`)) return;
        give.mutate({ drug });
      }}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Given
    </Button>
  );
}

/** Anything that is not "given now, as prescribed": another time or amount, or why it was not given. */
function OtherDose({ drug, onClose }: { drug: any; onClose: () => void }) {
  const { give } = useDose(onClose);
  const [status, setStatus] = useState("given");
  const [units, setUnits] = useState(drug.per_dose ? String(drug.per_dose) : "");
  const [at, setAt] = useState("");
  const [notes, setNotes] = useState("");
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{drug.drug_name}</DialogTitle><DialogDescription>{directions(drug)}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-1.5">
            {[["given", "Given"], ...REASONS].map(([k, label]) => (
              <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}
                className={cn("rounded-md border px-3 py-2 text-sm font-medium", k === "given" && "col-span-2",
                  status === k ? (k === "given" ? "border-emerald-600 bg-emerald-600 text-white" : "border-primary bg-primary text-primary-foreground") : "bg-card hover:bg-muted")}>{label}</button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {status === "given" && drug.per_dose && (
              <div className="space-y-1"><Label>How many {drug.unit ?? "units"}s</Label>
                <Input type="number" min="0.25" step="0.25" value={units} onChange={(e) => setUnits(e.target.value)} /></div>
            )}
            <div className="space-y-1"><Label>When (empty: now)</Label><Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label>Note (optional)</Label><Input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={give.isPending || (status === "given" && !!drug.per_dose && !(Number(units) > 0))}
            onClick={() => give.mutate({ drug, status, at: at ? new Date(at).toISOString() : undefined, notes: notes.trim() || undefined,
              reason: status !== "given" ? notes.trim() || undefined : undefined, units: status === "given" && drug.per_dose ? Number(units) : undefined })}>
            {give.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The doses as the day went: a green tick for each one given, a cross for one that was not, and the times still to come. */
function Doses({ drug, undo }: { drug: any; undo?: (id: Id) => void }) {
  type Mark = { at: Date; dose?: any; first?: boolean };
  const marks: Mark[] = (drug.doses ?? []).slice(-18).map((dose: any) => ({ at: new Date(dose.at), dose }));
  if (drug.due_at && drug.every_hours && ["due", "late", "later"].includes(drug.state)) {
    const left = drug.course ? drug.course - drug.given_count : 99;
    const end = new Date(); end.setHours(24, 0, 0, 0); end.setDate(end.getDate() + (drug.every_hours >= 24 ? 1 : 0));
    for (let i = 0, t = new Date(drug.due_at).getTime(); i < Math.min(left, 6) && (i === 0 || t < end.getTime()); i++, t += drug.every_hours * 3_600_000) marks.push({ at: new Date(t), first: i === 0 });
  }
  if (!marks.length) return null;
  const days = new Map<string, Mark[]>();
  marks.forEach((m) => days.set(dayKey(m.at), [...(days.get(dayKey(m.at)) ?? []), m]));
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {[...days.values()].map((ms) => (
        <div key={dayKey(ms[0].at)}>
          <p className="mb-1 text-xs text-muted-foreground">{dayName(ms[0].at)}</p>
          <div className="flex flex-wrap gap-1.5">
            {ms.map((m) => {
              const given = m.dose?.status === "given";
              const why = m.dose ? [given ? "Given" : m.dose.reason ?? "Not given", amount(drug, m.dose.units), m.dose.by && `by ${m.dose.by}`].filter(Boolean).join(" · ") : m.first ? "Next dose" : "Still to come";
              const late = m.first && drug.state === "late", due = m.first && drug.state === "due";
              return (
                <span key={`${m.dose?.kind ?? "next"}${m.dose?.id ?? m.at.getTime()}`} title={why} aria-label={`${hm(m.at)}: ${why}`}
                  className={cn("inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs tabular-nums",
                    m.dose ? given ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-400 bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100"
                      : late ? "border-2 border-red-600 font-semibold text-red-700 dark:text-red-400" : due ? "border-2 border-primary font-semibold text-primary" : "border-dashed text-muted-foreground")}>
                  {m.dose ? given ? <Check className="h-3 w-3" /> : <Ban className="h-3 w-3" /> : late ? <AlertTriangle className="h-3 w-3" /> : <Clock className="h-3 w-3" />}{hm(m.at)}
                  {m.dose?.can_undo && undo && (
                    <button type="button" aria-label={`Take back the ${hm(m.at)} dose`} title="Pressed by mistake? Take it back" className="-mr-1 ml-0.5 rounded-full p-0.5 hover:bg-black/20"
                      onClick={() => { if (window.confirm(`Take back the ${hm(m.at)} dose of ${drug.drug_name}?`)) undo(m.dose.id); }}><X className="h-3 w-3" /></button>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function Where({ d }: { d: any }) {
  if (d.state === "late") return <Badge className="bg-red-600 text-white hover:bg-red-600">Late: was due {dueText(d.due_at)}</Badge>;
  if (d.state === "due") return <Badge className="bg-primary text-primary-foreground">{d.doses?.length ? `Due ${dueText(d.due_at)}` : "First dose due"}</Badge>;
  if (d.state === "later") return <Badge variant="outline">Next {dueText(d.due_at)}</Badge>;
  if (d.state === "needed") return <Badge variant="outline">When needed</Badge>;
  if (d.state === "pharmacy") return <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">Waiting for the pharmacy</Badge>;
  if (d.state === "more") return <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">Finished on the ward: ask the pharmacy for more</Badge>;
  if (d.state === "stopped") return <Badge variant="secondary">Stopped{d.stopped_why ? `: ${d.stopped_why}` : ""}</Badge>;
  return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Course finished</Badge>;
}

export function DrugChart({ encounterId, hideWhenEmpty }: { encounterId: Id; hideWhenEmpty?: boolean }) {
  const { roles } = useAuth();
  const can = (roles ?? []).some((r) => ["nurse", "doctor", "admin"].includes(String(r).toLowerCase()));
  const [other, setOther] = useState<any | null>(null);
  const { give, undo, receive } = useDose();
  const { data, isLoading, refetch } = useQuery({ queryKey: ["drug-chart", String(encounterId)], queryFn: () => api.hospital.pharmacy.drugChart(encounterId), refetchInterval: 60_000 });
  useRealtimeChannel("encounter_updates", (m: any) => { if (String(m?.encounter_id ?? "") === String(encounterId)) void refetch(); });
  const drugs: any[] = data?.drugs ?? [];
  if (isLoading) return hideWhenEmpty ? null : <p className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>;
  if (!drugs.length) return hideWhenEmpty ? null : <p className="rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">No ward drugs yet. A drug prescribed on this stay appears here.</p>;
  const open = (d: any) => !["finished", "stopped"].includes(d.state);
  const sent = drugs.flatMap((d) => d.to_receive.map((x: any) => ({ ...x, drug: d })));
  const rank: Record<string, number> = { late: 0, due: 1, later: 2, needed: 3, more: 4, pharmacy: 5, finished: 6, stopped: 7 };
  return (
    <section className="space-y-3" data-tour-id="drug-chart">
      {sent.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-sky-500/50 bg-sky-500/10 px-3 py-2">
          <PackageCheck className="h-5 w-5 shrink-0 text-sky-700 dark:text-sky-300" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold">The pharmacy sent {sent.length === 1 ? "a drug" : `${sent.length} drugs`}{sent[0].collected_by ? ` with ${sent[0].collected_by}` : ""}</p>
            <p className="text-xs">{sent.map((x) => `${x.drug.drug_name} x${n(x.quantity)}`).join(", ")}</p>
          </div>
          {can && <Button size="sm" className="h-9" disabled={receive.isPending} onClick={() => receive.mutate(encounterId)}>{receive.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Received</Button>}
        </div>
      )}
      <ul className="space-y-2">
        {[...drugs].sort((a, b) => rank[a.state] - rank[b.state]).map((d) => {
          const total = d.per_dose ? Math.max(d.ordered, d.issued) : d.course;
          const had = d.per_dose ? d.used : d.given_count;
          return (
            <li key={d.id} className={cn("space-y-2.5 rounded-md border bg-card px-3 py-3", d.state === "late" && "border-red-500/60", d.state === "due" && "border-primary/60", !open(d) && "opacity-80")}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold leading-tight">{d.drug_name}</p>
                  <p className="text-sm">{directions(d)}</p>
                  {d.instructions && <p className="text-xs text-muted-foreground">{d.instructions}</p>}
                  <div className="mt-1.5"><Where d={d} /></div>
                </div>
                {can && ["late", "due", "later", "needed"].includes(d.state) && (
                  <div className="flex flex-col items-end gap-1">
                    <GivenButton drug={d} give={give} big />
                    <button type="button" className="text-xs text-primary hover:underline" onClick={() => setOther(d)}>Not given, or another time</button>
                  </div>
                )}
              </div>
              <Doses drug={d} undo={can ? (id) => undo.mutate(id) : undefined} />
              {Number(total) > 0 && (
                <div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${n(had)} of ${n(total)} given`}>
                    <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.min(100, (had / total) * 100)}%` }} /></div>
                  <p className="mt-1 text-xs text-muted-foreground">{n(had)} of {n(total)} {d.per_dose ? `${d.unit ?? "unit"}s` : "doses"} given{d.per_dose && d.issued ? ` · ${n(d.left)} left on the ward` : ""}</p>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {other && <OtherDose drug={other} onClose={() => setOther(null)} />}
    </section>
  );
}

/** Nursing station: every dose due now, the late ones first. */
export function MedicationRound({ onOpenBed }: { onOpenBed: (bed: any) => void }) {
  const { give } = useDose();
  const { data, isLoading, refetch } = useQuery({ queryKey: ["medication-round"], queryFn: () => api.hospital.pharmacy.medicationRound(), refetchInterval: 60_000 });
  useRealtimeChannel("encounter_updates", (m: any) => { if (["dose_recorded", "prescription_dispensed"].includes(m?.event)) void refetch(); });
  const rows: any[] = data?.doses ?? [], arrived: any[] = data?.arrived ?? [];
  const bedOf = (r: any) => ({ id: r.bed_id, ward_id: r.ward_id, ward_name: r.ward_name, bed_number: r.bed_number, status: "occupied", current_encounter_id: r.encounter_id, page: "drugs" });
  const bed = (r: any) => [r.ward_name, r.bed_number && `bed ${r.bed_number}`].filter(Boolean).join(" · ");
  return (
    <Card className={cn(data?.late > 0 && "border-red-500/50")} data-tour-id="medication-round">
      <CardHeader className="flex flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
        <Pill className="h-4 w-4 text-primary" />
        <CardTitle className="text-sm font-semibold">Drugs to give now</CardTitle>
        {data?.now > 0 && <Badge variant="outline">{data.now} due</Badge>}
        {data?.late > 0 && <Badge className="bg-red-600 text-white hover:bg-red-600">{data.late} late</Badge>}
      </CardHeader>
      <CardContent className="p-0">
        {arrived.map((r) => (
          <button key={r.encounter_id} type="button" onClick={() => onOpenBed(bedOf(r))} className="flex w-full items-center gap-2 border-b bg-sky-500/10 px-4 py-2 text-left text-sm hover:bg-sky-500/20">
            <PackageCheck className="h-4 w-4 shrink-0 text-sky-700 dark:text-sky-300" /><span className="min-w-0 flex-1">{r.count} from the pharmacy for <b>{r.patient_name}</b> · {bed(r)}</span><span className="font-medium text-primary">Open</span>
          </button>
        ))}
        {isLoading ? <p className="flex justify-center py-8"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></p>
          : rows.length === 0 ? <p className="flex items-center justify-center gap-2 px-4 py-6 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> No dose is due in the next two hours.</p>
          : (
            <ul className="max-h-[420px] divide-y overflow-y-auto">
              {rows.map((r) => (
                <li key={r.drug.id} onClick={() => onOpenBed(bedOf(r))} className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-muted/50">
                  <span className={cn("w-16 shrink-0 text-sm font-semibold tabular-nums", r.drug.state === "late" ? "text-red-700 dark:text-red-400" : r.drug.state === "due" ? "text-primary" : "text-muted-foreground")}>
                    {r.drug.state === "late" ? "Late" : r.drug.state === "due" ? "Now" : dueText(r.drug.due_at)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{r.patient_name} <span className="font-normal text-muted-foreground">· {bed(r)}</span></span>
                    <span className="block truncate text-xs">{r.drug.drug_name} · {directions(r.drug)}</span>
                  </span>
                  <GivenButton drug={r.drug} give={give} />
                </li>
              ))}
            </ul>
          )}
      </CardContent>
    </Card>
  );
}
