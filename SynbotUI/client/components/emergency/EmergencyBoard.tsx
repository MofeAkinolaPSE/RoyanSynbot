/**
 * The emergency board: where every team works one emergency from, on its own page or as the patient's side panel over
 * whatever page is open (EmergencyPanel). What is known so far, who is coming, what is needed and who is on it, what has
 * been ordered and prescribed, the medical director's advice, and what still has to be written down. Everything is one
 * press and nothing has an order to it - no emergency goes by the book, so it suggests and records but never holds
 * anybody back.
 */
import { EditVitals } from "@/components/nursing/EditVitals";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Check, Loader2, Siren, Stethoscope } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { useEmergencies } from "@/components/emergency/EmergencyAlert";
import { NursingWorkspacePanel } from "@/components/nursing/NursingWorkspacePanel";
import { MODALITY_HINTS, OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { RequisitionDialog } from "@/components/pharmacy/RequisitionDialog";
import { PrescribedDrug } from "@/components/pharmacy/PrescribedDrug";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { canViewByRoles, resolveRouteRoles } from "@/lib/nav-access";
import { cn } from "@/lib/utils";

const E = api.hospital.emergency;
const clock = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const ran = (from: string, to?: string | null) => {
  const m = Math.max(0, Math.round(((to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime()) / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const STATE: Record<string, string> = { waiting: "Waiting", on_it: "On it", done: "Done", cannot: "Can't" };

/** One line of what has happened, in words. */
function told(x: any, label: (code: string) => string, outcomes: Record<string, string>): string {
  const more = (sep: string) => (x.text ? `${sep}${x.text}` : "");
  switch (x.kind) {
    case "opened": return `Opened the emergency${more(": ")}`;
    case "answer": return x.code === "coming" ? "On the way" : "Can't come";
    case "ask": return `Needed: ${label(x.code)}${more(", ")}`;
    case "type": return `Kind: ${x.text}`;
    case "identified": return `The patient is ${x.text}`;
    case "closed": return `Ended: ${outcomes[x.code] ?? x.code}${more(". ")}`;
    case "advice": return `Advice: ${x.text}`;
    default: return x.text ?? "";
  }
}

export function EmergencyBoard({ id, side }: { id: string; side?: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { roles } = useAuth();
  const [text, setText] = useState("");
  const [say, setSay] = useState("");
  const [advice, setAdvice] = useState("");
  const [panel, setPanel] = useState<{ who: "nurse" | "doctor"; tab: string } | null>(null);
  const [ask, setAsk] = useState(false);
  const [naming, setNaming] = useState(false);
  const [ending, setEnding] = useState(false);
  useEmergencies();
  const q = useQuery({ queryKey: ["emergency", id], queryFn: () => E.board(id), refetchInterval: 15_000 });
  const refresh = () => { for (const k of ["emergency", "emergency-live"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const act = useMutation({
    mutationFn: (fn: () => Promise<any>) => fn(),
    onSettled: refresh,
    onError: (e: any) => toast({ title: "Not done", description: e.message, variant: "destructive" }),
  });

  if (q.isLoading) return <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />;
  if (!q.data) return <p className="text-sm text-destructive">{(q.error as any)?.message ?? "This emergency could not be opened."}</p>;
  const b = q.data, e = b.emergency, open = !e.closed_at;
  // a doctor, or the medical director signed in as management: prescribes, changes, stops and advises
  const isDoctor = !!b.can_direct;
  const clinical = isDoctor || roles.includes("nurse");
  const label = (code: string) => b.asks_list.find((a: any) => a.code === code)?.label ?? code;
  const call = (code: string) => act.mutate(() => E.ask(id, code, text.trim()).then((r) => {
    setText("");
    toast({ title: `${label(code)}: ${r.told ? `${r.told} told` : "nobody signed in"}`, description: r.told ? r.teams.join(", ") : `Phone ${r.teams.join(" or ")}.`, variant: r.told ? undefined : "destructive" });
  }));
  const order = (kind: "lab" | "scan", name: string) => act.mutate(() => {
    const base = { patient_id: Number(e.patient_id), encounter_id: Number(e.encounter_id), test_name: name };
    const done = kind === "lab" ? api.hospital.lab.placeOrder({ ...base, urgency: "stat" })
      : api.hospital.radiology.createOrder({ ...base, urgency: "stat", modality: MODALITY_HINTS.find(([, re]) => re.test(name.toUpperCase()))?.[0] ?? "other" });
    return done.then(() => toast({ title: `${name} ordered, urgent` }));
  });
  const orders = [["Lab", b.orders.labs], ["Scan", b.orders.scans], ["From the pharmacy", b.orders.items], ["Theatre", b.orders.theatre]] as [string, any[]][];
  const v = b.vitals[0];
  const off = !open || act.isPending;
  const encounter = { id: e.encounter_id, mrn: e.mrn, patient_mrn: e.mrn, patient_id: e.patient_id, patient_name: e.patient_name, status: e.visit_status, queue_number: e.queue_number, department: "A&E", encounter_type: "inpatient" };

  return (
    <div className="space-y-4">
      <div className={cn("flex flex-wrap items-start justify-between gap-3 rounded-lg border-2 p-4", open ? "border-red-600" : "border-border")}>
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold"><Siren className={cn("h-5 w-5", open ? "text-red-600" : "text-muted-foreground")} />{e.patient_name}</h1>
          <p className="text-sm text-muted-foreground">
            {[e.mrn, e.queue_number, e.gender, e.age_about && `about ${e.age_about}`, e.place, b.bed ? `${b.bed.ward ?? ""} bed ${b.bed.bed_number}` : open && "waiting for a bed"].filter(Boolean).join(" · ")}
          </p>
          {(e.allergies || e.blood_group) && <p className="text-sm font-medium">{[e.allergies && `Allergies: ${e.allergies}`, e.blood_group && `Blood group ${e.blood_group}`].filter(Boolean).join(" · ")}</p>}
        </div>
        <div className="flex flex-col items-end gap-2">
          <span className="text-sm tabular-nums">{open ? `${ran(e.opened_at)} since ${clock(e.opened_at)}` : `${b.outcomes[e.outcome] ?? "Closed"}, after ${ran(e.opened_at, e.closed_at)}`}</span>
          <div className="flex flex-wrap justify-end gap-2">
            <ShowMeHow only={["emergency"]} />
            {!e.identified && <Button size="sm" variant="outline" data-tour-id="emergency-identify" onClick={() => setNaming(true)}>Say who this is</Button>}
            <Button size="sm" variant="outline" onClick={() => navigate(`/hospital/patients/${e.mrn}`)}>Patient's record</Button>
            {open && canViewByRoles(roles, resolveRouteRoles("/hospital/queue")) && <Button size="sm" variant="outline" onClick={() => navigate("/hospital/queue?kind=ipd")}>Inpatient queue</Button>}
            {open && <Button size="sm" variant="outline" data-tour-id="emergency-end" onClick={() => setEnding(true)}>End the emergency</Button>}
          </div>
        </div>
      </div>

      {open && (
        <div className="flex flex-wrap items-center gap-2" data-tour-id="emergency-answer">
          <Button className={cn("text-white", b.my_answer === "coming" ? "bg-green-800" : "bg-green-700 hover:bg-green-800")} aria-pressed={b.my_answer === "coming"} disabled={off} onClick={() => act.mutate(() => E.answer(id, "coming"))}>
            {b.my_answer === "coming" && <Check className="mr-1 h-4 w-4" />}On my way</Button>
          <Button variant="outline" aria-pressed={b.my_answer === "cannot"} disabled={off} onClick={() => act.mutate(() => E.answer(id, "cannot"))}>{b.my_answer === "cannot" && <Check className="mr-1 h-4 w-4" />}I can't</Button>
          <span className="text-sm text-muted-foreground">
            {b.called} called. {b.team.filter((t: any) => t.answer === "coming").map((t: any) => t.name).join(", ") || "Nobody has answered yet"}
            {b.team.some((t: any) => t.answer === "coming") ? " coming." : "."}
          </span>
        </div>
      )}

      <Known key={e.id} e={e} save={(p) => act.mutate(() => E.details(id, p))} />

      {(b.advice.length > 0 || (open && isDoctor)) && (
        <div className="space-y-2 rounded-lg border-2 border-sky-600 p-3 text-sm" data-tour-id="emergency-advice">
          <p className="flex items-center gap-2 font-semibold"><Stethoscope className="h-4 w-4 text-sky-600" />Advice from the doctors</p>
          {b.advice.map((a: any) => (
            <div key={a.id} className="flex flex-wrap items-center gap-2">
              <p className={cn("min-w-48 flex-1", a.state === "waiting" && "font-semibold")}>{a.text} <span className="font-normal text-muted-foreground">{clock(a.at)}, {a.by_name}</span></p>
              {a.state === "done" ? <span className="text-green-700 dark:text-green-400">Done, {a.state_by}</span>
                : <Button size="sm" variant="outline" className="h-7" disabled={act.isPending} onClick={() => act.mutate(() => E.adviceDone(id, a.id))}>Done</Button>}
            </div>
          ))}
          {open && isDoctor && (
            <form className="flex gap-2" onSubmit={(x) => { x.preventDefault(); const t = advice.trim(); if (t) act.mutate(() => E.advise(id, t).then((r) => { setAdvice(""); toast({ title: `Advice sent to ${r.told}`, description: "It is on top of the panel and pops up for the doctors and nurses." }); })); }}>
              <Input aria-label="Advise the team" placeholder="Advise the team: what to give, change or do next" value={advice} onChange={(x) => setAdvice(x.target.value)} />
              <Button type="submit" disabled={!advice.trim() || act.isPending}>Advise</Button>
            </form>
          )}
        </div>
      )}

      <div className={cn("grid items-start gap-4", side ? "xl:grid-cols-3" : "lg:grid-cols-3")}>
        <div className={cn("flex flex-col gap-4", side ? "xl:col-span-2" : "lg:col-span-2")}>
          <Card data-tour-id="emergency-ask">
            <CardHeader className="pb-2"><CardTitle className="text-base">What is needed</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {b.asks.length > 0 && (
                <ul className="divide-y rounded-md border text-sm">
                  {b.asks.map((a: any) => (
                    <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span className="min-w-48 flex-1"><b>{a.label}</b>{a.text ? `: ${a.text}` : ""} <span className="text-muted-foreground">{clock(a.at)}, {a.by_name}</span></span>
                      <span className={cn("text-sm", a.state === "waiting" ? "font-semibold text-red-700 dark:text-red-400" : a.state === "done" ? "text-green-700 dark:text-green-400" : "")}>
                        {STATE[a.state]}{a.state_by ? `, ${a.state_by}` : ""}</span>
                      {open && a.state === "waiting" && <Button size="sm" className="h-7" disabled={off} onClick={() => act.mutate(() => E.askState(id, a.id, "on_it"))}>On it</Button>}
                      {open && a.state !== "done" && <Button size="sm" variant="outline" className="h-7" disabled={off} onClick={() => act.mutate(() => E.askState(id, a.id, "done"))}>Done</Button>}
                    </li>
                  ))}
                </ul>
              )}
              {open && (
                <>
                  <Input aria-label="Detail for the next call" placeholder="Detail, if any (adrenaline, 2 units O negative), then press what is needed" value={text} onChange={(x) => setText(x.target.value)} />
                  <div className="flex flex-wrap gap-2">
                    {[...b.asks_list].sort((x: any, y: any) => Number(b.suggest.ask.includes(y.code)) - Number(b.suggest.ask.includes(x.code))).map((a: any) => (
                      <Button key={a.code} size="sm" variant={b.suggest.ask.includes(a.code) ? "default" : "outline"} title={`Tells ${a.teams.join(", ")}`} disabled={off} onClick={() => call(a.code)}>{a.label}</Button>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          <Card data-tour-id="emergency-suggest">
            <CardHeader className="pb-2"><CardTitle className="text-base">Kind of emergency</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {b.types.map((t: any) => (
                  <Button key={t.code} size="sm" className="h-8 px-2.5 text-xs" variant={(e.type_code ?? "unknown") === t.code ? "default" : "outline"} aria-pressed={(e.type_code ?? "unknown") === t.code}
                    disabled={act.isPending} onClick={() => act.mutate(() => E.setType(id, t.code))}>{t.label}</Button>
                ))}
              </div>
              {open && b.suggest.check.length > 0 && (
                <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                  {b.suggest.check.map((c: any) => (
                    <label key={c.text} className="flex items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={!!c.done} disabled={off} onChange={(x) => { const on = x.target.checked; act.mutate(() => E.check(id, c.text, on)); }} />
                      <span>{c.text}{c.done && <span className="text-muted-foreground"> ({c.done})</span>}</span>
                    </label>
                  ))}
                </div>
              )}
              {open && clinical && (b.suggest.labs.length > 0 || b.suggest.scans.length > 0) && (
                <div>
                  <p className="mb-1 text-sm font-medium">Order now, urgent</p>
                  <div className="flex flex-wrap gap-1.5">
                    {([["lab", b.suggest.labs], ["scan", b.suggest.scans]] as ["lab" | "scan", any[]][]).flatMap(([kind, list]) => list.map((x) => (
                      <Button key={kind + x.name} size="sm" variant="outline" className="h-8 px-2.5 text-xs" disabled={off || x.done} onClick={() => order(kind, x.name)}>{x.done && <Check className="mr-1 h-3 w-3" />}{x.name}</Button>
                    )))}
                  </div>
                </div>
              )}
              <p className="text-xs text-muted-foreground">Suggestions only. The doctor decides.</p>
            </CardContent>
          </Card>

          {/* what is prescribed comes first for the people who decide it */}
          <Card className={isDoctor ? "order-first" : undefined}>
            <CardHeader className="pb-2"><CardTitle className="text-base">Treatment</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              {clinical && (
                <div className="flex flex-wrap gap-2" data-tour-id="emergency-write">
                  <Button size="sm" variant="outline" onClick={() => setPanel({ who: "nurse", tab: "vitals" })}>Vitals</Button>
                  <Button size="sm" variant="outline" onClick={() => setPanel(isDoctor ? { who: "doctor", tab: "notes" } : { who: "nurse", tab: "notes" })}>Write a note</Button>
                  {isDoctor && <Button size="sm" variant="outline" onClick={() => setPanel({ who: "doctor", tab: "prescribe" })}>Prescribe</Button>}
                  {isDoctor && <Button size="sm" variant="outline" onClick={() => setPanel({ who: "doctor", tab: "orders" })}>Other tests, scans, theatre</Button>}
                  <Button size="sm" variant="outline" onClick={() => setPanel({ who: "nurse", tab: "mar" })}>Drug given</Button>
                  <Button size="sm" variant="outline" onClick={() => setAsk(true)}>Items from the pharmacy</Button>
                  <Button size="sm" variant="outline" onClick={() => navigate("/hospital/wards")}>Beds</Button>
                </div>
              )}
              {v && (
                <p><b>Vitals {clock(v.at)}</b> {[v.bp_systolic && `BP ${v.bp_systolic}/${v.bp_diastolic ?? "?"}`, v.pulse && `pulse ${v.pulse}`, v.spo2 && `SpO2 ${v.spo2}%`, v.respiratory_rate && `breathing ${v.respiratory_rate}`,
                  v.temperature && `temp ${v.temperature}`, v.gcs && `GCS ${v.gcs}`, v.blood_glucose && `glucose ${v.blood_glucose}`].filter(Boolean).join(" · ")} <EditVitals vitals={v} className="ml-1" /></p>
              )}
              {b.orders.drugs.length > 0 && (
                <ul className="divide-y rounded-md border" data-tour-id="emergency-drugs">
                  {b.orders.drugs.map((d: any) => <li key={d.id} className="px-3 py-2"><PrescribedDrug rx={d} canDirect={isDoctor} onDone={refresh} /></li>)}
                </ul>
              )}
              {b.orders.drugs.length > 0 && orders.every(([, l]) => !l.length) ? null : orders.every(([, l]) => !l.length) ? <p className="text-muted-foreground">Nothing ordered yet.</p> : (
                <ul className="space-y-1">
                  {orders.flatMap(([kind, list]) => list.map((o) => (
                    <li key={kind + o.id} className="flex items-baseline gap-2"><span className="w-32 shrink-0 text-muted-foreground">{kind}</span><span className="min-w-0 flex-1">{o.name}</span><span className="text-muted-foreground">{String(o.status ?? "").replace(/_/g, " ")}</span></li>
                  )))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          {b.missing.length > 0 && (
            <div className="rounded-lg border border-amber-500 p-3 text-sm" data-tour-id="emergency-missing">
              <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4 text-amber-600" />To fill in when it settles</p>
              <ul className="mt-1 list-disc pl-6">{b.missing.map((m: string) => <li key={m}>{m}</li>)}</ul>
            </div>
          )}
          <Card data-tour-id="emergency-talk">
            <CardHeader className="pb-2"><CardTitle className="text-base">So far</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <form className="flex gap-2" onSubmit={(x) => { x.preventDefault(); const t = say.trim(); if (t) act.mutate(() => E.note(id, t).then(() => setSay(""))); }}>
                <Input aria-label="Message to the team" placeholder="Tell the team" value={say} onChange={(x) => setSay(x.target.value)} />
                <Button type="submit" disabled={!say.trim() || act.isPending}>Send</Button>
              </form>
              <ul className="max-h-96 space-y-2 overflow-y-auto">
                {[...b.events].reverse().map((x: any) => (
                  <li key={x.id}>
                    <span className="text-xs text-muted-foreground">{clock(x.at)} {x.by_name}</span>
                    <p className={cn(x.kind === "note" && "font-medium")}>{told(x, label, b.outcomes)}</p>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
          {open && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">In the hospital now</CardTitle></CardHeader>
              <CardContent className="flex flex-wrap gap-1.5">
                {b.seat.length > 0 && (
                  <ul className="w-full space-y-1 text-sm">
                    {b.seat.map((d: any) => (
                      <li key={d.name} className="flex flex-wrap justify-between gap-x-2"><span>{d.name}{d.room ? `, ${d.room}` : ""}</span>
                        <span className={cn(d.answer === "coming" ? "text-green-700 dark:text-green-400" : "text-muted-foreground")}>
                          {d.answer === "coming" ? "On the way" : d.answer === "cannot" ? "Can't come" : d.signed_in ? "Called" : `Not signed in, phone ${d.phone || "them"}`}</span></li>
                    ))}
                  </ul>
                )}
                {Object.entries(b.in_now).map(([team, n]) => <Badge key={team} variant={n ? "secondary" : "destructive"}>{team}: {n ? String(n) : "nobody"}</Badge>)}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {panel?.who === "nurse" && <NursingWorkspacePanel encounter={encounter as any} initialTab={panel.tab} onClose={() => { setPanel(null); refresh(); }} />}
      {panel?.who === "doctor" && <OpdEncounterPanel encounter={encounter as any} initialTab={panel.tab} onClose={() => { setPanel(null); refresh(); }} />}
      <RequisitionDialog open={ask} onClose={() => { setAsk(false); refresh(); }} patient={{ id: e.patient_id, name: e.patient_name }} />
      <WhoDialog open={naming} onClose={() => setNaming(false)} id={id} canMove={e.new_patient} gender={e.gender} onDone={refresh} />
      <EndDialog open={ending} onClose={() => setEnding(false)} id={id} outcomes={b.outcomes} missing={b.missing} onDone={refresh} />
    </div>
  );
}

/** What is known so far. It starts empty when nobody knew a name, and fills in as people find out: each box saves when you
 *  leave it, and everybody looking at the emergency sees it. */
function Known({ e, save }: { e: any; save: (p: Record<string, any>) => void }) {
  const [f, setF] = useState<Record<string, string>>({});
  // what somebody else saves shows here, unless this box is being typed in
  useEffect(() => { setF((o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== (e[k] ?? "")))); }, [e.complaint, e.place, e.age_about]); // eslint-disable-line react-hooks/exhaustive-deps
  const box = (k: string, label: string, hint: string, wide?: boolean) => (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <Label htmlFor={`known-${k}`} className="text-xs">{label}</Label>
      <Input id={`known-${k}`} placeholder={hint} value={f[k] ?? e[k] ?? ""} onChange={(x) => { const v = x.target.value; setF((o) => ({ ...o, [k]: v })); }}
        onKeyDown={(x) => { if (x.key === "Enter") (x.target as HTMLInputElement).blur(); }}
        onBlur={() => { if (f[k] !== undefined && f[k].trim() !== (e[k] ?? "")) save({ [k]: f[k].trim() }); }} />
    </div>
  );
  return (
    <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-5" data-tour-id="emergency-known">
      {box("complaint", "What happened", "Not known yet", true)}
      {box("place", "Where they are", "Gate, reception, A&E bed 1")}
      {box("age_about", "About how old", "Not known yet")}
      <div><Label htmlFor="known-gender" className="text-xs">Sex</Label>
        <select id="known-gender" className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={e.gender ?? ""} onChange={(x) => x.target.value && save({ gender: x.target.value })}>
          <option value="">Not known</option><option value="male">Male</option><option value="female">Female</option>
        </select></div>
    </div>
  );
}

/** Once somebody knows: the patient is already in the system (the visit moves to their record), or new. */
function WhoDialog({ open, onClose, id, canMove, gender, onDone }: { open: boolean; onClose: () => void; id: string; canMove: boolean; gender?: string | null; onDone: () => void }) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [f, setF] = useState<Record<string, string>>({});
  const found = useQuery({ queryKey: ["book-patient-search", search.trim()], queryFn: () => api.hospital.patients.search(search.trim()), enabled: open && canMove && search.trim().length >= 3 });
  const list: any[] = (Array.isArray(found.data) ? found.data : (found.data?.patients ?? [])).filter((p: any) => p.first_name !== "UNKNOWN");
  const save = useMutation({
    mutationFn: (p: Record<string, any>) => E.identify(id, p),
    onSuccess: (r) => { toast({ title: `This is ${r.patient.name}`, description: r.patient.mrn }); onClose(); onDone(); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const set = (k: string) => (x: React.ChangeEvent<HTMLInputElement>) => setF((o) => ({ ...o, [k]: x.target.value }));
  const field = (k: string, label: string, type = "text") => (
    <div><Label htmlFor={`who-${k}`}>{label}</Label><Input id={`who-${k}`} type={type} value={f[k] ?? ""} onChange={set(k)} /></div>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Who is this?</DialogTitle><DialogDescription>Everything done so far goes with them.</DialogDescription></DialogHeader>
        {canMove && (
          <div>
            <Label htmlFor="who-search">Been here before</Label>
            <Input id="who-search" placeholder="Name, phone or hospital number" value={search} onChange={(x) => setSearch(x.target.value)} />
            {list.length > 0 && (
              <ul className="mt-1 max-h-44 divide-y overflow-y-auto rounded-md border text-sm">
                {list.slice(0, 10).map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span>{p.first_name} {p.last_name} <span className="text-muted-foreground">{[p.mrn, p.gender, p.date_of_birth, p.phone].filter(Boolean).join(" · ")}</span></span>
                    <Button size="sm" variant="outline" className="h-7" disabled={save.isPending} onClick={() => save.mutate({ patient_id: p.id })}>This one</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <form className="space-y-3" onSubmit={(x) => { x.preventDefault(); save.mutate(Object.fromEntries(Object.entries({ gender: gender ?? "", ...f }).filter(([, v]) => v))); }}>
          {canMove && <p className="text-sm font-medium">New patient</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {field("first_name", "First name")}{field("last_name", "Surname")}
            <div><Label htmlFor="who-gender">Sex</Label>
              <select id="who-gender" className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={f.gender ?? gender ?? ""} onChange={(x) => setF((o) => ({ ...o, gender: x.target.value }))}>
                <option value="">Not known</option><option value="male">Male</option><option value="female">Female</option>
              </select></div>
            {field("date_of_birth", "Date of birth", "date")}{field("phone", "Phone")}<div className="hidden sm:block" />
            {field("next_of_kin_name", "Next of kin")}{field("next_of_kin_phone", "Next of kin's phone")}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Not yet</Button>
            <Button type="submit" disabled={!f.first_name?.trim() || !f.last_name?.trim() || save.isPending}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EndDialog({ open, onClose, id, outcomes, missing, onDone }: { open: boolean; onClose: () => void; id: string; outcomes: Record<string, string>; missing: string[]; onDone: () => void }) {
  const { toast } = useToast();
  const [outcome, setOutcome] = useState("");
  const [text, setText] = useState("");
  const end = useMutation({
    mutationFn: () => E.close(id, outcome, text.trim()),
    onSuccess: () => { toast({ title: "Emergency ended", description: "The visit carries on: on the inpatient queue if they are staying, on the outpatient queue if not." }); onClose(); onDone(); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>End the emergency</DialogTitle><DialogDescription>Stands the team down. The visit itself stays open until the patient is discharged.</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(x) => { x.preventDefault(); end.mutate(); }}>
          <div className="space-y-1">
            {Object.entries(outcomes).map(([code, label]) => (
              <label key={code} className="flex items-center gap-2 text-sm"><input type="radio" name="outcome" checked={outcome === code} onChange={() => setOutcome(code)} />{label}</label>
            ))}
          </div>
          <Input aria-label="Anything to add" placeholder="Anything to add" value={text} onChange={(x) => setText(x.target.value)} />
          {missing.length > 0 && <p className="text-sm text-muted-foreground">Still to fill in: {missing.join("; ")}. You can end it now and fill these in after.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!outcome || end.isPending}>End it</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
