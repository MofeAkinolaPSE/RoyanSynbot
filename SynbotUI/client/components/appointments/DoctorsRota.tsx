/**
 * The doctors' rota as a map of the month: doctors down the side, days across. The hospital fills it (two days on, two off,
 * taking turns); a doctor sees everybody's days and can take an open day themselves - one that has the doctors it needs is
 * closed, so two people never land on the same day by accident.
 */
import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { refreshAppointments } from "./BookAppointmentDialog";
import { dayLabel, isoDay, plusDays } from "./days";

type Duty = { code: string; label: string; starts: string; ends: string; needed: number; bookable: boolean; active: boolean };
const COLOR: Record<string, string> = {
  morning: "bg-amber-200 text-amber-950", afternoon: "bg-sky-200 text-sky-950", night: "bg-indigo-700 text-white", on_call: "bg-teal-200 text-teal-950",
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function DoctorsRota() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [month, setMonth] = useState(isoDay(new Date()).slice(0, 7));
  const [cell, setCell] = useState<{ doctor: any; date: string } | null>(null);
  const [filling, setFilling] = useState(false);
  const [times, setTimes] = useState(false);
  const [everyone, setEveryone] = useState(false);
  const A = api.hospital.appointments;
  const q = useQuery({ queryKey: ["doctors-rota", month], queryFn: () => A.rota(month), refetchInterval: 60_000 });
  const apptQ = useQuery({ queryKey: ["appointments", "rota", cell?.date], enabled: !!cell, queryFn: () => A.list({ date: cell!.date, limit: 200 }) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["doctors-rota"] }); void qc.invalidateQueries({ queryKey: ["my-duties"] }); refreshAppointments(qc); };
  const put = useMutation({
    mutationFn: (p: { doctor_id: string; date: string; code: string | null }) => A.setRotaDay(p),
    onSuccess: () => { setCell(null); refresh(); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });

  const r = q.data;
  const shifts = useMemo(() => new Map<string, any>((r?.shifts ?? []).map((s: any) => [`${s.doctor_id} ${s.date}`, s])), [r]);
  // how many patients each doctor has booked on each day
  const booked = useMemo(() => new Map<string, number>((r?.booked ?? []).map((b: any) => [`${b.doctor_id} ${b.date}`, b.n])), [r]);
  if (q.isLoading) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  if (!r) return <p className="text-sm text-destructive">{(q.error as any)?.message ?? "The rota could not be opened."}</p>;

  const days: string[] = [];
  for (let d = r.first; d <= r.last; d = plusDays(d, 1)) days.push(d);
  const duties: Duty[] = r.duties.filter((d: Duty) => d.active);
  const away = (doctor: string, day: string) => r.away.find((a: any) => a.doctor_id === doctor && a.day_from <= day && day <= a.day_to);
  const count = (day: string, code: string) => r.shifts.filter((s: any) => s.date === day && s.code === code).length;
  const move = (n: number) => { const [y, m] = month.split("-").map(Number); setMonth(isoDay(new Date(y, m - 1 + n, 1)).slice(0, 7)); };
  // me, then the doctors with something this month; the rest of the list on request
  const busy = new Set<string>([...r.shifts, ...r.booked].map((x: any) => x.doctor_id));
  const mine = r.doctors.filter((d: any) => d.id === r.me), on = r.doctors.filter((d: any) => d.id !== r.me && busy.has(d.id)), idle = r.doctors.filter((d: any) => d.id !== r.me && !busy.has(d.id));
  const doctors = [...mine, ...on, ...(everyone || !on.length ? idle : [])];
  const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00`).getDay());
  const patients = cell ? ((apptQ.data?.appointments ?? []) as any[]).filter((a) => String(a.doctor_id) === cell.doctor.id && !["cancelled", "no_show"].includes(a.status)) : [];
  const chosen = cell && shifts.get(`${cell.doctor.id} ${cell.date}`);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="icon" variant="outline" className="h-9 w-9" aria-label="Month before" onClick={() => move(-1)}><ChevronLeft className="h-4 w-4" /></Button>
        <h2 className="w-44 text-center font-semibold">{MONTHS[Number(month.slice(5)) - 1]} {month.slice(0, 4)}</h2>
        <Button size="icon" variant="outline" className="h-9 w-9" aria-label="Next month" onClick={() => move(1)}><ChevronRight className="h-4 w-4" /></Button>
        <div className="flex flex-wrap gap-3 px-2 text-xs">
          {duties.map((d) => <span key={d.code} className="flex items-center gap-1.5"><span className={cn("inline-block h-4 w-5 rounded-sm text-center font-semibold", COLOR[d.code])}>{d.label[0]}</span>{d.label} {d.starts} to {d.ends}, {d.needed} needed</span>)}
          <span className="flex items-center gap-1.5"><span className="inline-block h-4 w-5 rounded-sm bg-muted text-center">x</span>Away</span>
        </div>
        {r.can_edit && (
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" data-tour-id="rota-times" onClick={() => setTimes(true)}>Duty times</Button>
            <Button size="sm" data-tour-id="rota-fill" onClick={() => setFilling(true)}>Fill the rota</Button>
          </div>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {r.can_edit ? "Press any day to put a doctor on or off. " : r.me ? "Press a day on your row to take it. A day that has its doctors is closed. " : ""}
        The small number is the patients booked that day. Once a doctor is on the rota, patients can only be booked on their days.
      </p>

      <div className="overflow-x-auto rounded-md border" data-tour-id="rota-map">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 min-w-40 bg-background px-2 py-1 text-left font-medium">Doctor</th>
              {days.map((d) => <th key={d} className={cn("min-w-8 px-0 py-1 text-center font-medium", weekend(d) && "bg-muted", d === r.today && "bg-primary text-primary-foreground")}><span className="block font-normal">{dayLabel(d).slice(0, 2)}</span>{Number(d.slice(8))}</th>)}
            </tr>
          </thead>
          <tbody>
            {doctors.map((doc: any) => (
              <tr key={doc.id} className="border-t">
                <th scope="row" title={doc.full_name} className={cn("sticky left-0 z-10 max-w-56 truncate bg-background px-2 py-1 text-left font-normal", doc.id === r.me && "font-semibold")}>{doc.full_name}{doc.id === r.me ? " (you)" : ""}</th>
                {days.map((d) => {
                  const s = shifts.get(`${doc.id} ${d}`), duty = s && r.duties.find((x: Duty) => x.code === s.code), gone = away(doc.id, d), n = booked.get(`${doc.id} ${d}`);
                  const can = (d >= r.today || !!n) && (r.can_edit || doc.id === r.me);
                  const what = duty ? `${duty.label}${s.picked_by_self ? ", own choice" : ""}` : gone ? gone.why : "off";
                  return (
                    <td key={d} className={cn("border-l p-0", weekend(d) && "bg-muted/50")}>
                      <button type="button" disabled={!can} title={`${doc.full_name}, ${dayLabel(d)}: ${what}${n ? `, ${n} booked` : ""}`} aria-label={`${doc.full_name}, ${dayLabel(d)}: ${what}`}
                        className={cn("relative block h-10 w-full pb-3 min-w-8 font-semibold", duty && COLOR[s.code], s?.picked_by_self && "underline", !duty && gone && "bg-muted text-muted-foreground", can && "hover:ring-2 hover:ring-inset hover:ring-primary", d < r.today && "opacity-60")}
                        onClick={() => setCell({ doctor: doc, date: d })}>
                        {duty ? duty.label[0] : gone ? "x" : ""}
                        {n ? <span className="absolute bottom-0 right-1 text-xs font-normal">{n}</span> : null}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            {duties.map((x) => (
              <tr key={x.code} className="border-t">
                <th scope="row" className="sticky left-0 z-10 bg-background px-2 py-1 text-left font-medium">{x.label}: doctors in</th>
                {days.map((d) => { const n = count(d, x.code), short = n < x.needed && d >= r.today; return <td key={d} className={cn("border-l text-center tabular-nums", short ? "font-semibold text-red-700 dark:text-red-400" : "text-muted-foreground")}>{n}</td>; })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {on.length > 0 && idle.length > 0 && (
        <Button size="sm" variant="outline" onClick={() => setEveryone(!everyone)}>{everyone ? "Hide the doctors with nothing this month" : `Show the ${idle.length} doctors with nothing this month`}</Button>
      )}

      {r.booked_when_off.length > 0 && (
        <div className="rounded-md border border-amber-500 p-3 text-sm">
          <p className="font-semibold">Booked on a day the doctor is off: call them</p>
          <ul className="mt-1 space-y-0.5">{r.booked_when_off.map((a: any) => <li key={a.id}>{dayLabel(String(a.slot_date).slice(0, 10))} {a.slot_time}: {a.patient_name}{a.phone ? `, ${a.phone}` : ""}, with {a.doctor}</li>)}</ul>
        </div>
      )}

      <Dialog open={!!cell} onOpenChange={(o) => !o && setCell(null)}>
        <DialogContent className="sm:max-w-sm">
          {cell && (
            <>
              <DialogHeader><DialogTitle>{dayLabel(cell.date)}</DialogTitle><DialogDescription>{cell.doctor.full_name}</DialogDescription></DialogHeader>
              <div className="space-y-2">
                {cell.date >= r.today && duties.map((d) => {
                  const on = r.shifts.filter((s: any) => s.date === cell.date && s.code === d.code && s.doctor_id !== cell.doctor.id).map((s: any) => r.doctors.find((x: any) => x.id === s.doctor_id)?.full_name);
                  const full = !r.can_edit && on.length >= d.needed;
                  return (
                    <Fragment key={d.code}>
                      <Button className="h-auto w-full justify-between py-2" variant={chosen?.code === d.code ? "default" : "outline"} disabled={put.isPending || full} onClick={() => put.mutate({ doctor_id: cell.doctor.id, date: cell.date, code: d.code })}>
                        <span>{d.label}, {d.starts} to {d.ends}</span><span className="text-xs">{full ? "Covered" : `${on.length} of ${d.needed}`}</span>
                      </Button>
                      {on.length > 0 && <p className="text-xs text-muted-foreground">On it: {on.join(", ")}</p>}
                    </Fragment>
                  );
                })}
                {chosen && cell.date >= r.today && <Button variant="outline" className="w-full" disabled={put.isPending} onClick={() => put.mutate({ doctor_id: cell.doctor.id, date: cell.date, code: null })}>Off</Button>}
                {patients.length > 0 && (
                  <div className="border-t pt-2 text-sm"><p className="font-medium">Booked</p>
                    <ul>{patients.map((a) => <li key={a.id}>{String(a.slot_time ?? "").slice(0, 5)} {a.patient_name}</li>)}</ul></div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      {filling && <FillDialog rota={r} duties={duties} onClose={() => setFilling(false)} onDone={refresh} />}
      {times && <TimesDialog duties={r.duties} onClose={() => setTimes(false)} onDone={refresh} />}
    </div>
  );
}

function FillDialog({ rota, duties, onClose, onDone }: { rota: any; duties: Duty[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [who, setWho] = useState<string[]>([]);
  const start = rota.today > rota.first ? rota.today : rota.first;
  const [f, setF] = useState({ code: duties[0]?.code ?? "", first: start, last: rota.last, on: 2, off: 2, take_turns: true });
  const go = useMutation({
    mutationFn: () => api.hospital.appointments.fillRota({ doctor_ids: who, ...f }),
    onSuccess: (r: any) => {
      toast({ title: `${r.made} days filled`, description: r.skipped?.length ? `Left out because they are away: ${r.skipped.slice(0, 4).map((s: any) => `${s.doctor} ${dayLabel(String(s.date))}`).join(", ")}${r.skipped.length > 4 ? ` and ${r.skipped.length - 4} more` : ""}` : undefined });
      onClose(); onDone();
    },
    onError: (e: any) => toast({ title: "Not filled", description: e.message, variant: "destructive" }),
  });
  const num = (k: "on" | "off", label: string) => (
    <div><Label htmlFor={`fill-${k}`}>{label}</Label><Input id={`fill-${k}`} type="number" min={k === "on" ? 1 : 0} max={31} value={f[k]} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} /></div>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Fill the rota</DialogTitle><DialogDescription>Replaces what these doctors have between the two dates. Leave and days off are left out.</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
          <fieldset><legend className="text-sm font-medium">Doctors, in the order they take turns</legend>
            <div className="mt-1 grid max-h-48 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
              {rota.doctors.map((d: any) => (
                <label key={d.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={who.includes(d.id)} onChange={(e) => setWho(e.target.checked ? [...who, d.id] : who.filter((x) => x !== d.id))} />
                  {who.includes(d.id) && who.length > 1 ? <b>{who.indexOf(d.id) + 1}.</b> : null}{d.full_name}</label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            <div><Label htmlFor="fill-code">Duty</Label><select id="fill-code" className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })}>{duties.map((d) => <option key={d.code} value={d.code}>{d.label}</option>)}</select></div>
            {num("on", "Days on")}{num("off", "Days off")}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="fill-first">From</Label><Input id="fill-first" type="date" min={rota.today} value={f.first} onChange={(e) => setF({ ...f, first: e.target.value })} /></div>
            <div><Label htmlFor="fill-last">To</Label><Input id="fill-last" type="date" min={f.first} value={f.last} onChange={(e) => setF({ ...f, last: e.target.value })} /></div>
          </div>
          {who.length > 1 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.take_turns} onChange={(e) => setF({ ...f, take_turns: e.target.checked })} />Take turns: the next doctor starts when the one before goes off</label>}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!who.length || !f.code || f.on < 1 || go.isPending}>Fill</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TimesDialog({ duties, onClose, onDone }: { duties: Duty[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [list, setList] = useState(duties);
  const set = (code: string, p: Partial<Duty>) => setList((l) => l.map((d) => (d.code === code ? { ...d, ...p } : d)));
  const save = useMutation({
    mutationFn: () => api.hospital.appointments.saveDuties(list),
    onSuccess: () => { toast({ title: "Duty times saved" }); onClose(); onDone(); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Duty times</DialogTitle><DialogDescription>When each duty runs and how many doctors it needs.</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {list.map((d) => (
            <div key={d.code} className="grid items-center gap-2 sm:grid-cols-[1fr_7rem_7rem_4.5rem_auto]">
              <Input aria-label="Name" value={d.label} onChange={(e) => set(d.code, { label: e.target.value })} />
              <Input aria-label={`${d.label} starts`} type="time" value={d.starts} onChange={(e) => set(d.code, { starts: e.target.value })} />
              <Input aria-label={`${d.label} ends`} type="time" value={d.ends} onChange={(e) => set(d.code, { ends: e.target.value })} />
              <Input aria-label={`${d.label}: doctors needed`} title="Doctors needed" type="number" min={1} max={50} value={d.needed} onChange={(e) => set(d.code, { needed: Number(e.target.value) })} />
              <span className="flex gap-3 text-sm"><label className="flex items-center gap-1"><input type="checkbox" checked={d.active} onChange={(e) => set(d.code, { active: e.target.checked })} />In use</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={d.bookable} onChange={(e) => set(d.code, { bookable: e.target.checked })} />Patients can book</label></span>
            </div>
          ))}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
