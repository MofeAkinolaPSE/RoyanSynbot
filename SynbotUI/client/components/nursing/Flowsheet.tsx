/**
 * The flowsheet (client, 17 Dec 2026): one day of the patient on one sheet, a row for each observation and a column for
 * each time. Vitals, fluids and doses recorded anywhere in Roy come in by themselves; one entry here can hold them all.
 */
import { EditVitals } from "@/components/nursing/EditVitals";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const VITALS = [["temperature", "Temp °C"], ["pulse", "Pulse"], ["respiratory_rate", "Resp. rate"], ["bp_systolic", "BP upper"], ["bp_diastolic", "BP lower"],
  ["spo2", "SpO₂ %"], ["pain_score", "Pain /10"], ["gcs", "GCS /15"], ["blood_glucose", "Glucose mmol/L"]] as const;
const SUGGEST = ["Oxygen flow rate", "Oxygen therapy", "Position", "Consciousness (AVPU)", "Wound", "Drain output", "Foley catheter", "Stool", "Vomit", "Capillary refill",
  "Fetal heart rate", "Contractions", "Pupils", "IV site", "Feeding", "Skin / pressure area"];
const blank = { time: "", vitals: {} as Record<string, string>, intake: "", intakeName: "", output: "", outputName: "", others: [{ name: "", value: "" }] };
const dayText = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

export function Flowsheet({ patientId, encounterId, onSaved }: { patientId: string | number; encounterId: string | number; onSaved?: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [day, setDay] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState(blank);
  const { data, isLoading, error } = useQuery({
    queryKey: ["nursing-chart", String(patientId), day ?? "latest"],
    queryFn: () => api.hospital.nursing.chart(patientId, day),
    refetchInterval: 60_000,
  });
  const days: string[] = data?.days ?? [];
  const times: { t: string; by: string }[] = data?.times ?? [];
  const vitalsAt = new Map<string, any[]>();
  for (const v of (data?.vitals ?? []) as any[]) vitalsAt.set(String(v.t).slice(0, 5), [...(vitalsAt.get(String(v.t).slice(0, 5)) ?? []), v]);
  const rows: any[] = data?.rows ?? [];
  const older = days.find((d) => d < (data?.day ?? ""));
  const newer = [...days].reverse().find((d) => d > (data?.day ?? "")) ?? (data && data.day < data.today ? data.today : undefined);

  const save = useMutation({
    mutationFn: () => api.hospital.nursing.addToChart({
      patient_id: Number(patientId), encounter_id: Number(encounterId),
      at: f.time ? `${data?.today}T${f.time}:00+01:00` : undefined,
      vitals: Object.fromEntries(Object.entries(f.vitals).filter(([, v]) => v !== "")),
      intake_ml: f.intake ? Number(f.intake) : undefined, intake_name: f.intakeName || undefined,
      output_ml: f.output ? Number(f.output) : undefined, output_name: f.outputName || undefined,
      others: f.others.filter((o) => o.name.trim() && o.value.trim()),
    }),
    onSuccess: (r: any) => {
      toast({ title: "On the flowsheet" });
      setF(blank);
      setAdding(false);
      setDay(r.day);
      for (const k of ["nursing-chart", "nursing-panel-vitals", "nursing-panel-fluid", "stay-activity"]) void qc.invalidateQueries({ queryKey: [k] });
      onSaved?.();
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const something = Object.values(f.vitals).some(Boolean) || f.intake || f.output || f.others.some((o) => o.name.trim() && o.value.trim());
  const other = (i: number, p: Partial<{ name: string; value: string }>) => setF((x) => ({ ...x, others: x.others.map((o, n) => (n === i ? { ...o, ...p } : o)) }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-md border">
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Earlier day" disabled={!older} onClick={() => setDay(older)}><ChevronLeft className="h-4 w-4" /></Button>
          <span className="min-w-[9.5rem] text-center text-sm font-medium">{data ? (data.day === data.today ? `Today, ${dayText(data.day)}` : dayText(data.day)) : "…"}</span>
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Later day" disabled={!newer} onClick={() => setDay(newer)}><ChevronRight className="h-4 w-4" /></Button>
        </div>
        {data && (data.fluids.in > 0 || data.fluids.out > 0) && (
          <span className="text-xs text-muted-foreground">Fluids: in {data.fluids.in} ml, out {data.fluids.out} ml, balance {data.fluids.balance > 0 ? "+" : ""}{data.fluids.balance} ml</span>
        )}
        {!adding && <Button size="sm" className="ml-auto gap-1.5" onClick={() => setAdding(true)}><Plus className="h-3.5 w-3.5" /> Add entry</Button>}
      </div>

      {adding && (
        <div className="space-y-3 rounded-md border bg-muted/20 p-3">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            <div className="space-y-1"><Label htmlFor="chart-time" className="text-xs">Time today</Label>
              <Input id="chart-time" type="time" className="h-9" value={f.time} onChange={(e) => setF((x) => ({ ...x, time: e.target.value }))} /></div>
            {VITALS.map(([k, label]) => (
              <div key={k} className="space-y-1"><Label htmlFor={`chart-${k}`} className="text-xs">{label}</Label>
                <Input id={`chart-${k}`} type="number" inputMode="decimal" step="any" className="h-9" value={f.vitals[k] ?? ""} onChange={(e) => setF((x) => ({ ...x, vitals: { ...x.vitals, [k]: e.target.value } }))} /></div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Input aria-label="Fluid in, ml" type="number" className="h-9" placeholder="Fluid in, ml" value={f.intake} onChange={(e) => setF((x) => ({ ...x, intake: e.target.value }))} />
            <Input aria-label="Which fluid in" className="h-9" placeholder="What, e.g. Normal saline" value={f.intakeName} onChange={(e) => setF((x) => ({ ...x, intakeName: e.target.value }))} />
            <Input aria-label="Fluid out, ml" type="number" className="h-9" placeholder="Fluid out, ml" value={f.output} onChange={(e) => setF((x) => ({ ...x, output: e.target.value }))} />
            <Input aria-label="Which fluid out" className="h-9" placeholder="What, e.g. Urine" value={f.outputName} onChange={(e) => setF((x) => ({ ...x, outputName: e.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Anything else observed</Label>
            {f.others.map((o, i) => (
              <div key={i} className="flex gap-2">
                <Input aria-label="Observation" list="chart-observations" className="h-9" placeholder="Observation" value={o.name} onChange={(e) => other(i, { name: e.target.value })} />
                <Input aria-label="Finding" className="h-9" placeholder="Finding" value={o.value} onChange={(e) => other(i, { value: e.target.value })} />
                {f.others.length > 1 && <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" aria-label="Remove this line" onClick={() => setF((x) => ({ ...x, others: x.others.filter((_, n) => n !== i) }))}><X className="h-4 w-4" /></Button>}
              </div>
            ))}
            <datalist id="chart-observations">{SUGGEST.map((s) => <option key={s} value={s} />)}</datalist>
            <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => setF((x) => ({ ...x, others: [...x.others, { name: "", value: "" }] }))}><Plus className="h-3 w-3" /> Another observation</Button>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => { setAdding(false); setF(blank); }}>Cancel</Button>
            <Button size="sm" disabled={!something || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Save entry</Button>
          </div>
        </div>
      )}

      {isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : error ? <p className="text-sm text-destructive">The flowsheet could not be loaded: {(error as any)?.message}</p>
        : rows.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
            Nothing recorded on this day yet. Press "Add entry": vitals, fluids and doses recorded on the other tabs also show here by themselves.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-muted/60">
                <tr>
                  <th className="sticky left-0 z-10 bg-muted px-3 py-2 text-left font-semibold">Observation</th>
                  {times.map((t) => <th key={t.t} className="whitespace-nowrap px-3 py-2 text-center font-semibold tabular-nums" title={t.by ? `Recorded by ${t.by}` : undefined}>{t.t}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => [
                  (i === 0 || rows[i - 1].group !== r.group) && (
                    <tr key={`g${r.group}`} className="border-t bg-primary/5"><td colSpan={times.length + 1} className="px-3 py-1 text-xs font-semibold uppercase tracking-wide text-primary">{r.group}</td></tr>
                  ),
                  <tr key={`${r.group}${r.name}`} className="border-t">
                    <td className="sticky left-0 z-10 bg-background px-3 py-1.5 font-medium">{r.name}{r.unit && <span className="ml-1 text-xs font-normal text-muted-foreground">{r.unit}</span>}</td>
                    {times.map((t) => <td key={t.t} className={cn("px-3 py-1.5 text-center tabular-nums", !r.values[t.t] && "text-muted-foreground/40")}>{r.values[t.t] ?? "·"}</td>)}
                  </tr>,
                ])}
              </tbody>
              <tfoot><tr className="border-t bg-muted/30 text-xs text-muted-foreground">
                <td className="sticky left-0 bg-muted px-3 py-1.5">Recorded by</td>
                {times.map((t) => <td key={t.t} className="max-w-[8rem] px-2 py-1.5 text-center">{t.by || "·"}</td>)}</tr>
              {/* the vitals of each column can be corrected here (client, 23 Dec 2026) */}
              {vitalsAt.size > 0 && <tr className="border-t bg-muted/30 text-xs text-muted-foreground">
                <td className="sticky left-0 bg-muted px-3 py-1.5">Correct vitals</td>
                {times.map((t) => <td key={t.t} className="px-2 py-1.5 text-center">{(vitalsAt.get(t.t) ?? []).map((v: any) => <EditVitals key={v.id} vitals={v} onSaved={onSaved} />)}</td>)}</tr>}
              </tfoot>
            </table>
          </div>
        )}
    </div>
  );
}
