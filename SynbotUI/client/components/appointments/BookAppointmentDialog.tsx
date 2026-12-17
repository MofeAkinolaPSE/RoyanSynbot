/**
 * Booking a patient with a doctor - the one window for it, opened from Appointments, the patient's record (follow-up),
 * My Schedule and the front desk. Patient, doctor, then a free time from the doctor's clinic hours; once, or repeating.
 * A doctor with no hours yet (or a time outside them) can still be booked by typing the time.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { dayLabel, isoDay, plusDays } from "./days";

type Patient = { id?: number | string; mrn?: string; first_name?: string; middle_name?: string; last_name?: string; phone?: string };
const TYPES = [["consultation", "Consultation"], ["follow_up", "Follow-up"], ["review", "Review"], ["procedure", "Procedure"], ["antenatal", "Antenatal"], ["vaccination", "Vaccination"]];
const REPEATS = [["", "Once"], ["week", "Every week"], ["2weeks", "Every 2 weeks"], ["4weeks", "Every 4 weeks"]];
const name = (p: Patient) => [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(" ");

/** Every screen that lists appointments keeps its own copy; a change on one shows on all of them. */
export function refreshAppointments(qc: ReturnType<typeof useQueryClient>) {
  for (const k of ["appointments", "appointments-day", "appointments-calendar", "appointments-patient", "sched-appointments",
    "doctor-apts", "booked-today", "free-times", "bookable-doctors"])
    void qc.invalidateQueries({ queryKey: [k] });
}

export function BookAppointmentDialog({ open, onOpenChange, patient: given, doctorId: givenDoctor, type: givenType = "consultation" }: {
  open: boolean; onOpenChange: (v: boolean) => void; patient?: Patient | null; doctorId?: string; type?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const wait = useRef<ReturnType<typeof setTimeout>>();
  const [doctorId, setDoctorId] = useState("");
  const [from, setFrom] = useState(isoDay(new Date()));
  const [day, setDay] = useState("");
  const [time, setTime] = useState("");
  const [typed, setTyped] = useState(false);
  const [type, setType] = useState(givenType);
  const [repeat, setRepeat] = useState("");
  const [times, setTimes] = useState(4);
  const [reason, setReason] = useState("");
  const [missed, setMissed] = useState<{ date: string; why: string }[] | null>(null);

  const doctorsQ = useQuery({ queryKey: ["bookable-doctors"], queryFn: () => api.hospital.appointments.bookableDoctors(), enabled: open, staleTime: 30_000 });
  const doctors = doctorsQ.data?.doctors ?? [];
  const doctor = doctors.find((d) => d.id === doctorId);

  useEffect(() => {
    if (!open) return;
    setPatient(given ?? null); setSearch(""); setTerm(""); setDoctorId(givenDoctor ?? ""); setFrom(isoDay(new Date()));
    setDay(""); setTime(""); setTyped(false); setType(givenType); setRepeat(""); setTimes(4); setReason(""); setMissed(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A doctor booking from their own screen (a follow-up) starts on themselves.
  useEffect(() => {
    const me = doctorsQ.data?.me;
    if (open && !doctorId && !givenDoctor && me && doctors.some((d) => d.id === me)) setDoctorId(me);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doctorsQ.data]);

  // Start on the doctor's next free day.
  useEffect(() => {
    if (!doctor) return;
    const start = doctor.next_free?.date ?? isoDay(new Date());
    setTime(""); setTyped(!doctor.has_hours); setFrom(start); setDay(start);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doctorId, doctorsQ.isSuccess]);

  const foundQ = useQuery({ queryKey: ["book-patient-search", term], queryFn: () => api.hospital.patients.search(term), enabled: open && !patient && term.length >= 2 });
  const found: Patient[] = Array.isArray(foundQ.data) ? foundQ.data : (foundQ.data?.patients ?? []);
  const timesQ = useQuery({
    queryKey: ["free-times", doctorId, from], enabled: open && !!doctorId,
    queryFn: () => api.hospital.appointments.freeTimes(doctorId, from, 7),
  });
  const days = timesQ.data?.days ?? [];
  const chosen = useMemo(() => days.find((d) => d.date === day), [days, day]);
  const today = isoDay(new Date());

  const book = useMutation({
    mutationFn: () => api.hospital.appointments.bookTime({
      patient_id: patient!.id ?? patient!.mrn, doctor_id: doctorId, date: day, time, any_time: typed,
      repeat: repeat || undefined, times: repeat ? times : 1, reason: reason.trim() || undefined, appointment_type: type,
    }),
    onSuccess: (r) => {
      refreshAppointments(qc);
      const n = r.appointments.length;
      toast({ title: n > 1 ? `${n} visits booked with ${r.doctor.full_name}` : `Booked with ${r.doctor.full_name}, ${dayLabel(day)} ${time}` });
      if (r.missed.length) setMissed(r.missed); else onOpenChange(false);
    },
    onError: (e: any) => { void timesQ.refetch(); toast({ title: "Not booked", description: e.message, variant: "destructive" }); },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Book an appointment</DialogTitle>
          <DialogDescription>Choose the doctor, then one of their free times.</DialogDescription>
        </DialogHeader>
        {missed ? (
          <div className="space-y-3 text-sm">
            <p>The other visits are booked. These were not, and need another day:</p>
            <ul className="space-y-1">{missed.map((m) => <li key={m.date} className="rounded-md border px-3 py-2"><b>{dayLabel(m.date)}</b> - {m.why}</li>)}</ul>
            <DialogFooter><Button onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <div className="space-y-1.5">
              <Label>Patient</Label>
              {patient ? (
                <div className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{name(patient) || patient.mrn}</p>
                    <p className="font-mono text-xs text-muted-foreground"><Mrn v={patient.mrn} /></p>
                  </div>
                  {!given && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Change patient" onClick={() => setPatient(null)}><X className="h-3.5 w-3.5" /></Button>}
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input className="pl-8" autoFocus placeholder="Name, MRN or phone" value={search}
                      onChange={(e) => {
                        const v = e.target.value;
                        setSearch(v);
                        clearTimeout(wait.current);
                        wait.current = setTimeout(() => setTerm(v.trim()), 350);
                      }} />
                  </div>
                  {term.length >= 2 && (
                    <div className="max-h-44 space-y-1 overflow-y-auto">
                      {found.map((p) => (
                        <button key={p.id} type="button" onClick={() => setPatient(p)} className="w-full rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted/40">
                          {name(p)} <span className="text-xs text-muted-foreground">· <Mrn v={p.mrn} /> · {p.phone ?? "no phone"}</span>
                        </button>
                      ))}
                      {!foundQ.isFetching && found.length === 0 && <p className="text-xs text-muted-foreground">No patient found. Register them first.</p>}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="book-doctor">Doctor</Label>
              <select id="book-doctor" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                <option value="">{doctorsQ.isLoading ? "Loading doctors..." : "Choose the doctor"}</option>
                <optgroup label="Clinic hours set">
                  {doctors.filter((d) => d.has_hours).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.full_name}{d.specialty ? ` - ${d.specialty}` : ""} · {d.next_free ? `next free ${dayLabel(d.next_free.date)} ${d.next_free.time}` : "full for 3 weeks"}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="No hours set yet - type the time">
                  {doctors.filter((d) => !d.has_hours).map((d) => <option key={d.id} value={d.id}>{d.full_name}{d.specialty ? ` - ${d.specialty}` : ""}</option>)}
                </optgroup>
              </select>
            </div>

            {doctorId && (
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-1">
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-7 shrink-0" aria-label="Week before" disabled={from <= today}
                    onClick={() => { const f = plusDays(from, -7); setFrom(f < today ? today : f); }}><ChevronLeft className="h-4 w-4" /></Button>
                  <div className="grid min-w-0 flex-1 grid-cols-7 gap-1">
                    {days.map((d) => (
                      <button key={d.date} type="button" onClick={() => { setDay(d.date); if (!typed) setTime(""); }} title={d.closed ?? `${d.free.length} free`}
                        className={cn("min-w-0 rounded-md border px-0.5 py-1 text-center text-xs",
                          day === d.date ? "border-primary bg-primary/10" : "hover:bg-muted/40", !d.free.length && "text-muted-foreground")}>
                        <span className="block font-medium">{dayLabel(d.date).split(" ")[0]}</span>
                        <span className="block">{Number(d.date.slice(8))}</span>
                        <span className="block truncate text-xs">{d.free.length ? `${d.free.length} free` : d.closed ? "-" : "full"}</span>
                      </button>
                    ))}
                  </div>
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-7 shrink-0" aria-label="Next week" onClick={() => setFrom(plusDays(from, 7))}><ChevronRight className="h-4 w-4" /></Button>
                </div>
                {timesQ.isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : !typed && (
                  chosen?.free.length ? (
                    <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label={`Free times on ${dayLabel(day)}`}>
                      {chosen.free.map((t) => (
                        <button key={t.time} type="button" onClick={() => setTime(t.time)} aria-pressed={time === t.time}
                          className={cn("rounded-md border px-2.5 py-1 text-sm", time === t.time ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{t.time}</button>
                      ))}
                    </div>
                  ) : <p className="text-sm text-muted-foreground">{chosen ? `${dayLabel(day)}: ${chosen.closed ?? "every time is taken"}.` : "Pick a day."}</p>
                )}
                {typed && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" aria-label="Day" className="h-9 w-40" min={today} value={day}
                      onChange={(e) => { setDay(e.target.value); if (e.target.value >= today) setFrom(e.target.value); }} />
                    <Input type="time" aria-label="Time" className="h-9 w-32" value={time} onChange={(e) => setTime(e.target.value)} />
                    <span className="text-xs text-muted-foreground">
                      {doctor && !doctor.has_hours ? "No clinic hours set for this doctor - agree the time with them." : "Outside their hours - agree it with the doctor."}
                    </span>
                  </div>
                )}
                {doctor?.has_hours && (
                  <button type="button" className="text-xs text-primary underline" onClick={() => { setTyped((v) => !v); setTime(""); }}>
                    {typed ? "Back to free times" : "Another time, agreed with the doctor"}
                  </button>
                )}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="book-type">For</Label>
                <select id="book-type" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={type} onChange={(e) => setType(e.target.value)}>
                  {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="book-repeat">How often</Label>
                <div className="flex gap-2">
                  <select id="book-repeat" className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
                    {REPEATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  {repeat && (
                    <select aria-label="Number of visits" className="h-9 rounded-md border bg-background px-2 text-sm" value={times} onChange={(e) => setTimes(Number(e.target.value))}>
                      {[2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 26].map((n) => <option key={n} value={n}>{n} visits</option>)}
                    </select>
                  )}
                </div>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="book-reason">Reason</Label>
              <Input id="book-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. blood pressure review" />
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button disabled={!patient || !doctorId || !day || !time || book.isPending} onClick={() => book.mutate()}>
                {book.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {day && time ? `Book ${dayLabel(day)} ${time}${repeat ? ` (${times} visits)` : ""}` : "Book"}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
