/**
 * When a doctor can be booked: the week set once, extra days, and days off. A doctor sets their own; the desk, nurses and
 * management set anybody's. Days the doctor usually worked in Hope are offered to start from. Approved leave is kept in
 * HR and closes those days by itself.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff, CalendarPlus, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { refreshAppointments } from "./BookAppointmentDialog";
import { dayLabel, isoDay } from "./days";

type Line = { weekday: number; starts: string; ends: string };
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const LENGTHS = [10, 15, 20, 30, 45, 60];
const span = (a: string, b: string) => (a === b ? dayLabel(a) : `${dayLabel(a)} to ${dayLabel(b)}`);

/** `own`: the signed-in doctor's hours only; otherwise a list of doctors to choose from. */
export function ClinicHours({ own }: { own: boolean }) {
  const [doctorId, setDoctorId] = useState(own ? "me" : "");
  const doctorsQ = useQuery({ queryKey: ["bookable-doctors"], queryFn: () => api.hospital.appointments.bookableDoctors(), enabled: !own });
  const doctors = doctorsQ.data?.doctors ?? [];
  const unset = doctors.filter((d) => !d.has_hours).length;
  return (
    <div className="space-y-4">
      {!own && (
        <div className="flex flex-wrap items-center gap-3">
          <select aria-label="Doctor" className="h-9 w-full max-w-sm rounded-md border bg-background px-2 text-sm" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">{doctorsQ.isLoading ? "Loading doctors..." : "Choose a doctor"}</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.full_name} {d.has_hours ? `(${d.days.map((n) => DAYS[n - 1].slice(0, 3)).join(", ") || "extra days only"})` : "(no hours yet)"}
              </option>
            ))}
          </select>
          {doctors.length > 0 && (
            <span className="text-sm text-muted-foreground">{unset ? `${unset} of ${doctors.length} doctors have no hours yet` : "Every doctor's hours are set"}</span>
          )}
        </div>
      )}
      {doctorId ? <Editor key={doctorId} doctorId={doctorId} />
        : <p className="text-sm text-muted-foreground">Choose a doctor to see or set when patients can be booked with them.</p>}
    </div>
  );
}

function Editor({ doctorId }: { doctorId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const A = api.hospital.appointments;
  const q = useQuery({ queryKey: ["clinic-hours", doctorId], queryFn: () => A.hours(doctorId), retry: false });
  const [lines, setLines] = useState<Line[]>([]);
  const [visit, setVisit] = useState(20);
  const [dirty, setDirty] = useState(false);
  const [extra, setExtra] = useState({ on_date: "", starts: "09:00", ends: "13:00" });
  const [off, setOff] = useState({ day_from: "", day_to: "", reason: "" });
  const [toCall, setToCall] = useState<any[]>([]);
  useEffect(() => {
    if (!q.data || dirty) return;
    setLines(q.data.weekly.map((h: any) => ({ weekday: h.weekday, starts: h.starts, ends: h.ends })));
    if (q.data.weekly[0]) setVisit(q.data.weekly[0].visit_mins);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, dirty]);

  const done = (title: string) => (r: any) => {
    qc.setQueryData(["clinic-hours", doctorId], r);
    refreshAppointments(qc);
    toast({ title });
  };
  const fail = (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" });
  const save = useMutation({
    mutationFn: () => A.setHours(doctorId, lines.map((l) => ({ ...l, visit_mins: visit }))),
    onSuccess: (r) => { done("Clinic hours saved")(r); setDirty(false); }, onError: fail,
  });
  const addDay = useMutation({
    mutationFn: () => A.addClinicDay(doctorId, { ...extra, visit_mins: visit }),
    onSuccess: (r) => { setExtra((x) => ({ ...x, on_date: "" })); done("Extra day added")(r); }, onError: fail,
  });
  const addOff = useMutation({
    mutationFn: () => A.addDaysOff(doctorId, { ...off, day_to: off.day_to || off.day_from }),
    onSuccess: (r) => { setOff({ day_from: "", day_to: "", reason: "" }); setToCall(r.already_booked ?? []); done("Days off added")(r); }, onError: fail,
  });
  const remove = useMutation({ mutationFn: (p: { kind: "day" | "off"; id: number }) => A.removeClinicDay(doctorId, p.kind, p.id), onSuccess: done("Removed"), onError: fail });

  if (q.isLoading) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  if (q.error || !q.data) return <p className="rounded-md border p-4 text-sm">{(q.error as any)?.message ?? "Could not load the hours."}</p>;
  const h = q.data;
  const change = (f: (l: Line[]) => Line[]) => { setLines(f); setDirty(true); };
  const set = (i: number, p: Partial<Line>) => change((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  // A new day starts with the hours of the one above it, a second clinic the same day with the evening.
  const add = (weekday: number, second: boolean) => change((ls) => {
    const last = ls[ls.length - 1];
    return [...ls, second ? { weekday, starts: "16:00", ends: "18:00" } : { weekday, starts: last?.starts ?? "09:00", ends: last?.ends ?? "14:00" }];
  });
  const usual: Line[] = h.usual_in_hope ?? [];
  const today = isoDay(new Date());

  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <Card className="lg:col-span-3" data-tour-id="clinic-hours-week">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{doctorId === "me" ? "My clinic hours" : `${h.doctor.full_name}'s clinic hours`}</CardTitle>
          <CardDescription>The same every week until changed. Patients are offered only these times.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {usual.length > 0 && lines.length === 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
              <span className="min-w-0 flex-1 basis-56">In Hope, usually {usual.map((u) => `${DAYS[u.weekday - 1].slice(0, 3)} ${u.starts}-${u.ends}`).join(", ")}</span>
              <Button size="sm" variant="outline" onClick={() => change(() => usual.map(({ weekday, starts, ends }) => ({ weekday, starts, ends })))}>Start from these</Button>
            </div>
          )}
          {DAYS.map((label, n) => {
            const mine = lines.map((l, i) => ({ ...l, i })).filter((l) => l.weekday === n + 1);
            return (
              <div key={label} className="flex flex-wrap items-start gap-2 border-b py-1.5 last:border-0">
                <span className="w-24 shrink-0 pt-1.5 text-sm font-medium">{label}</span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  {mine.length === 0 && <span className="inline-block pt-1.5 text-sm text-muted-foreground">No clinic</span>}
                  {mine.map((l) => (
                    <div key={l.i} className="flex flex-wrap items-center gap-1.5 text-sm">
                      <Input type="time" aria-label={`${label} from`} className="h-8 w-32" value={l.starts} onChange={(e) => set(l.i, { starts: e.target.value })} />to
                      <Input type="time" aria-label={`${label} until`} className="h-8 w-32" value={l.ends} onChange={(e) => set(l.i, { ends: e.target.value })} />
                      <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${label} hours`}
                        onClick={() => change((ls) => ls.filter((_, j) => j !== l.i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                    </div>
                  ))}
                </div>
                <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" aria-label={`Add hours on ${label}`} onClick={() => add(n + 1, mine.length > 0)}>
                  <Plus className="mr-1 h-3.5 w-3.5" />Add</Button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <Label htmlFor="visit-mins" className="text-sm">One patient every</Label>
            <select id="visit-mins" className="h-8 rounded-md border bg-background px-2 text-sm" value={visit} onChange={(e) => { setVisit(Number(e.target.value)); setDirty(true); }}>
              {(LENGTHS.includes(visit) ? LENGTHS : [...LENGTHS, visit]).map((m) => <option key={m} value={m}>{m} minutes</option>)}
            </select>
            <Button className="ml-auto" data-tour-id="clinic-hours-save" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save hours</Button>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4 lg:col-span-2">
        <Card data-tour-id="clinic-hours-off">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><CalendarOff className="h-4 w-4" />Days off</CardTitle>
            <CardDescription>Nobody can be booked on these. Approved leave closes its days by itself.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {h.leave.map((l: any) => <p key={l.day_from} className="rounded-md border px-3 py-1.5">{span(l.day_from, l.day_to)} - on leave</p>)}
            {h.days_off.map((d: any) => (
              <div key={d.id} className="flex items-center gap-2 rounded-md border px-3 py-1">
                <span className="min-w-0 flex-1">{span(d.day_from, d.day_to)}{d.reason ? ` - ${d.reason}` : ""}</span>
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove days off" onClick={() => remove.mutate({ kind: "off", id: d.id })}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {toCall.length > 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
                <p className="font-medium">Already booked on those days. Call them to move:</p>
                {toCall.map((a) => <p key={a.id}>{dayLabel(a.slot_date)} {a.slot_time} - {a.patient_name} · {a.phone ?? "no phone"}</p>)}
              </div>
            )}
            <div className="flex flex-wrap items-end gap-2 pt-1">
              <div><Label className="text-xs" htmlFor="off-from">From</Label>
                <Input id="off-from" type="date" min={today} className="h-8 w-36" value={off.day_from} onChange={(e) => setOff((o) => ({ ...o, day_from: e.target.value }))} /></div>
              <div><Label className="text-xs" htmlFor="off-to">To</Label>
                <Input id="off-to" type="date" min={off.day_from || today} className="h-8 w-36" value={off.day_to} onChange={(e) => setOff((o) => ({ ...o, day_to: e.target.value }))} /></div>
              <Input aria-label="Reason" placeholder="Reason (optional)" className="h-8 min-w-[8rem] flex-1" value={off.reason} onChange={(e) => setOff((o) => ({ ...o, reason: e.target.value }))} />
              <Button size="sm" variant="outline" disabled={!off.day_from || addOff.isPending} onClick={() => addOff.mutate()}>Add</Button>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><CalendarPlus className="h-4 w-4" />Extra clinic days</CardTitle>
            <CardDescription>One day outside the usual week, for a visiting doctor or a catch-up clinic.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {h.extra_days.map((d: any) => (
              <div key={d.id} className="flex items-center gap-2 rounded-md border px-3 py-1">
                <span className="flex-1">{dayLabel(d.on_date)}, {d.starts} to {d.ends}</span>
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove extra day" onClick={() => remove.mutate({ kind: "day", id: d.id })}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            <div className="flex flex-wrap items-end gap-2">
              <Input aria-label="Extra day" type="date" min={today} className="h-8 w-36" value={extra.on_date} onChange={(e) => setExtra((x) => ({ ...x, on_date: e.target.value }))} />
              <Input aria-label="Extra day from" type="time" className="h-8 w-32" value={extra.starts} onChange={(e) => setExtra((x) => ({ ...x, starts: e.target.value }))} />
              <Input aria-label="Extra day until" type="time" className="h-8 w-32" value={extra.ends} onChange={(e) => setExtra((x) => ({ ...x, ends: e.target.value }))} />
              <Button size="sm" variant="outline" disabled={!extra.on_date || addDay.isPending} onClick={() => addDay.mutate()}>Add</Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
