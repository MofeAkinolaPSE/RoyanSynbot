/**
 * Hospital calendar (reportGUide.md s10; reworked with the client, 17 Dec 2026): the whole hospital on one page, month
 * or week. It starts with what matters that day - events, who is on duty, theatre, admissions, discharges, babies due,
 * audits, servicing, expiries, leave, deliveries. The booked appointments (over a hundred a day) are off until asked for.
 * A kind with many entries on a day is one line ("13 Drugs expiring"). Click a day for everything on it, then walk from
 * entry to entry; "Open the record" opens that very record. Dragging an entry moves the record itself. Each person sees
 * only the kinds their role opens; what they switch on or off is remembered on their computer.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, ExternalLink, Loader2, Plus, Trash2, User } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/workspace/PageHeader";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { Mrn } from "@/components/shared/Mrn";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { fmtDay } from "./ReportComposer";

type Dict = Record<string, any>;
const COLOR: Record<string, string> = {
  event: "bg-primary", on_duty: "bg-blue-500", theatre: "bg-violet-500", admission: "bg-emerald-600", discharge: "bg-slate-500",
  baby_due: "bg-fuchsia-500", appointment: "bg-sky-500", audit: "bg-indigo-500", equipment: "bg-teal-500", maintenance: "bg-cyan-600",
  expiry: "bg-amber-500", delivery: "bg-lime-600", leave: "bg-pink-500", follow_up: "bg-orange-500",
};
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const STORE = "hospital-calendar";
const saved = (): { on: Record<string, boolean>; view: "month" | "week" } => {
  try { return { on: {}, view: "month", ...JSON.parse(localStorage.getItem(STORE) || "{}") }; } catch { return { on: {}, view: "month" }; }
};
const Dot = ({ s, className }: { s: string; className?: string }) => <span className={cn("inline-block h-2 w-2 shrink-0 rounded-full", COLOR[s] ?? "bg-slate-400", className)} />;

export default function HospitalCalendar() {
  const qc = useQueryClient();
  const [prefs, setPrefs] = useState(saved);
  const keep = (p: Partial<typeof prefs>) => setPrefs((o) => { const n = { ...o, ...p }; localStorage.setItem(STORE, JSON.stringify(n)); return n; });
  const [at, setAt] = useState(() => new Date());
  const [day, setDay] = useState<string | null>(null);        // the day whose panel is open
  const [only, setOnly] = useState<string | null>(null);      // one kind on that day
  const [entry, setEntry] = useState<Dict | null>(null);      // one entry on that day
  const [drag, setDrag] = useState<Dict | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [adding, setAdding] = useState<string | null>(null);

  const week = prefs.view === "week";
  const first = useMemo(() => monday(week ? at : new Date(at.getFullYear(), at.getMonth(), 1)), [at, week]);
  const days = useMemo(() => Array.from({ length: week ? 7 : 42 }, (_, i) => addDays(first, i)), [first, week]);
  const from = iso(days[0]), to = iso(days[days.length - 1]);

  // the kinds this person may see (asked once, without entries), then only the ones switched on are read
  const kindsQ = useQuery({ queryKey: ["hospital-calendar", "kinds"], queryFn: () => api.hospitalCalendar.feed(iso(new Date()), iso(new Date()), []), staleTime: 600_000 });
  const sources: Dict[] = kindsQ.data?.sources ?? [];
  const isOn = (s: Dict) => prefs.on[s.key] ?? !s.off;
  const on = sources.filter(isOn).map((s) => s.key as string);
  const q = useQuery({
    queryKey: ["hospital-calendar", from, to, on.join(",")], queryFn: () => api.hospitalCalendar.feed(from, to, on),
    enabled: !!kindsQ.data, placeholderData: (old: any) => old,
  });
  const label = (k: string) => sources.find((s) => s.key === k)?.label ?? k;
  const toggle = (s: Dict) => keep({ on: { ...prefs.on, [s.key]: !isOn(s) } });

  const byDay = useMemo(() => {
    const m: Record<string, Dict[]> = {};
    const shown = new Set(on);
    for (const e of q.data?.events ?? []) {
      if (!shown.has(e.source)) continue;
      const s = new Date(e.date + "T12:00:00"), end = e.end ? new Date(e.end + "T12:00:00") : s;
      for (let d = s < days[0] ? new Date(days[0]) : new Date(s); iso(d) <= iso(end) && iso(d) <= to; d = addDays(d, 1)) (m[iso(d)] ??= []).push(e);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, on.join(","), days]);
  /** A day's entries under their kinds, in the order the kinds are listed. */
  const groups = (k: string) => sources.map((s) => ({ ...s, list: (byDay[k] ?? []).filter((e) => e.source === s.key) } as Dict)).filter((g) => g.list.length);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["hospital-calendar"] });
  const close = () => { setDay(null); setOnly(null); setEntry(null); };
  const move = useMutation({
    mutationFn: ({ e, date }: { e: Dict; date: string }) => api.hospitalCalendar.reschedule(e.source, e.id, date),
    onSuccess: (_r, v) => { toast.success(`Moved to ${fmtDay(v.date)}${v.e.source === "event" ? "" : ": the record itself was updated"}`); close(); refresh(); },
    onError: (err: any) => toast.error(err?.message || "Could not move it"),
  });
  const removeEvent = useMutation({
    mutationFn: (id: string) => api.hospitalCalendar.removeEvent(id),
    onSuccess: () => { toast.success("Event removed"); close(); refresh(); },
    onError: (err: any) => toast.error(err?.message || "Could not remove it"),
  });
  const today = iso(new Date());
  const go = (n: number) => setAt(week ? addDays(at, 7 * n) : new Date(at.getFullYear(), at.getMonth() + n, 1));
  const openDay = (k: string, kind: string | null = null) => { setDay(k); setOnly(kind); setEntry(null); };
  const openEntry = (k: string, e: Dict) => { setDay(k); setEntry(e); setMoveTo(e.date); };

  // the entries the panel walks through: the day's, or one kind of them
  const walk = day ? groups(day).filter((g) => !only || g.key === only).flatMap((g) => g.list as Dict[]) : [];
  const here = entry ? walk.findIndex((e) => e.key === entry.key) : -1;
  const appointments = sources.find((s) => s.key === "appointment");
  const title = week ? `${fmtDay(from)} to ${fmtDay(to)}` : at.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const perKind = week ? 8 : 2;      // more than this of one kind on a day is one line
  const inRange = (d: Date) => week || d.getMonth() === at.getMonth();

  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={CalendarDays} title="Hospital calendar" subtitle="What is happening across the hospital. Click a day to see all of it."
        actions={<div className="flex flex-wrap items-center gap-1">
          {q.data?.can_add && <Button size="sm" className="mr-2" onClick={() => setAdding(today)}><Plus className="mr-1 h-4 w-4" />Add an event</Button>}
          <div className="mr-2 flex rounded-md border p-0.5">
            {(["month", "week"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={prefs.view === v} onClick={() => keep({ view: v })}
                className={cn("rounded px-2.5 py-1 text-xs font-medium capitalize", prefs.view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{v}</button>
            ))}
          </div>
          <Button size="icon" variant="outline" aria-label={week ? "The week before" : "The month before"} onClick={() => go(-1)}><ChevronLeft className="h-4 w-4" /></Button>
          <Button size="sm" variant="outline" onClick={() => setAt(new Date())}>Today</Button>
          <Button size="icon" variant="outline" aria-label={week ? "The next week" : "The next month"} onClick={() => go(1)}><ChevronRight className="h-4 w-4" /></Button>
        </div>} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-2 text-lg font-semibold">{title}</span>
        {q.isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="What to show">
        {sources.map((s) => (
          <button key={s.key} type="button" aria-pressed={isOn(s)} onClick={() => toggle(s)}
            className={cn("flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs", isOn(s) ? "bg-card font-medium" : "border-dashed text-muted-foreground")}>
            {isOn(s) ? <Dot s={s.key} /> : <span className="h-2 w-2 rounded-full border border-muted-foreground" />}
            {s.off && !isOn(s) ? `Show ${String(s.label).toLowerCase()}` : s.label}
          </button>
        ))}
      </div>
      {(kindsQ.error || q.error) && <p className="text-sm text-destructive">{((kindsQ.error || q.error) as any)?.message}</p>}

      {/* boxes when there is room; on a phone the days that have something, one under another */}
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="hidden grid-cols-7 border-b text-xs font-medium text-muted-foreground md:grid">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="px-2 py-1.5">{d}</div>)}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-7">
          {days.map((d) => {
            const k = iso(d);
            const gs = groups(k);
            return (
              <div key={k} onClick={() => openDay(k)}
                onDragOver={(e) => { if (drag) e.preventDefault(); }}
                onDrop={(e) => { e.preventDefault(); if (drag && k !== drag.date) move.mutate({ e: drag, date: k }); setDrag(null); }}
                className={cn("min-w-0 cursor-pointer border-b p-2 transition-colors hover:bg-muted/40 md:border-r md:p-1", week ? "md:min-h-[320px]" : "md:min-h-[112px]",
                  !inRange(d) && "bg-muted/30", (!gs.length || !inRange(d)) && "max-md:hidden")}>
                <button type="button" onClick={(e) => { e.stopPropagation(); openDay(k); }} aria-label={`Everything on ${fmtDay(k)}`}
                  className="mb-1 flex w-full items-center justify-between rounded px-1 text-xs md:justify-end">
                  <span className="font-semibold md:hidden">{d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</span>
                  <span className={cn("hidden h-5 min-w-5 items-center justify-center rounded-full px-1 md:flex", k === today ? "bg-primary font-bold text-primary-foreground" : !inRange(d) && "text-muted-foreground")}>{d.getDate()}</span>
                </button>
                <div className="space-y-0.5">
                  {gs.map((g) => g.list.length > perKind ? (
                    <button key={g.key} type="button" onClick={(e) => { e.stopPropagation(); openDay(k, g.key); }}
                      className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs hover:bg-muted">
                      <Dot s={g.key} /><span className="min-w-0 break-words"><b>{g.list.length}</b> {String(g.label).toLowerCase()}</span>
                    </button>
                  ) : (g.list as Dict[]).map((e) => (
                    <button key={e.key} type="button" draggable={g.movable && e.movable && k === e.date} onDragStart={() => setDrag(e)} onDragEnd={() => setDrag(null)}
                      onClick={(x) => { x.stopPropagation(); setOnly(null); openEntry(k, e); }} title={`${e.title}${e.detail ? ` - ${e.detail}` : ""}`}
                      className={cn("flex w-full items-start gap-1.5 rounded px-1 py-0.5 text-left text-xs hover:bg-muted", e.tone === "danger" && "text-red-600", g.movable && e.movable && "cursor-grab")}>
                      <Dot s={e.source} className="mt-1" />
                      <span className={cn("min-w-0 break-words", !week && "line-clamp-2")}>{e.time && <span className="text-muted-foreground">{e.time} </span>}{e.title}</span>
                    </button>
                  )))}
                </div>
              </div>
            );
          })}
          {!q.isLoading && !days.some((d) => inRange(d) && (byDay[iso(d)] ?? []).length) && (
            <p className="p-4 text-sm text-muted-foreground md:hidden">Nothing on the calendar {week ? "this week" : "this month"}.</p>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Events, audits, servicing, maintenance, deliveries and HMO follow-ups can be dragged to another day, and the record moves with them. The rest are changed on their own pages.</p>

      <DetailSheet open={!!day} onOpenChange={(o) => { if (!o) close(); }} icon={CalendarDays}
        title={entry ? entry.title : day ? fmtDay(day) : ""}
        description={entry ? `${label(entry.source)} · ${fmtDay(entry.date)}${entry.end && entry.end !== entry.date ? ` to ${fmtDay(entry.end)}` : ""}${entry.time ? `, ${entry.time}` : ""}`
          : day ? `${walk.length || "No"} ${walk.length === 1 ? "entry" : "entries"}${only ? ` · ${label(only)}` : ""}` : undefined}>
        {entry && day ? (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="ghost" className="gap-1 px-2" onClick={() => setEntry(null)}><ArrowLeft className="h-4 w-4" />{fmtDay(day)}</Button>
              {walk.length > 1 && here >= 0 && (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Button size="icon" variant="outline" className="h-8 w-8" aria-label="The one before" disabled={here === 0} onClick={() => openEntry(day, walk[here - 1])}><ChevronLeft className="h-4 w-4" /></Button>
                  {here + 1} of {walk.length}
                  <Button size="icon" variant="outline" className="h-8 w-8" aria-label="The next one" disabled={here === walk.length - 1} onClick={() => openEntry(day, walk[here + 1])}><ChevronRight className="h-4 w-4" /></Button>
                </span>
              )}
            </div>
            {entry.mrn && <p className="font-mono text-xs text-muted-foreground"><Mrn v={entry.mrn} /></p>}
            {entry.detail && <p className="whitespace-pre-wrap">{entry.detail}</p>}
            {entry.status && <p className="text-muted-foreground">Status: {entry.source === "appointment" && entry.status === "booked" ? "booked, not marked as arrived" : String(entry.status).replace(/_/g, " ")}</p>}
            <div className="flex flex-wrap gap-2">
              {entry.link && <Button asChild size="sm"><Link to={entry.link}><ExternalLink className="mr-1.5 h-4 w-4" />Open the record</Link></Button>}
              {entry.mrn && !String(entry.link).startsWith("/hospital/patients/") && (
                <Button asChild size="sm" variant="outline"><Link to={`/hospital/patients/${entry.mrn}`}><User className="mr-1.5 h-4 w-4" />Patient's record</Link></Button>
              )}
              {entry.source === "event" && q.data?.can_add && (
                <Button size="sm" variant="outline" className="text-destructive" disabled={removeEvent.isPending}
                  onClick={() => { if (window.confirm(`Remove "${entry.title}" from the calendar?`)) removeEvent.mutate(entry.id); }}><Trash2 className="mr-1.5 h-4 w-4" />Remove</Button>
              )}
            </div>
            {entry.movable && sources.find((s) => s.key === entry.source)?.movable && (
              <div className="space-y-1.5 rounded-lg border p-3">
                <Label htmlFor="cal-move">Move to</Label>
                <div className="flex gap-2">
                  <Input id="cal-move" type="date" min={today} value={moveTo} onChange={(e) => setMoveTo(e.target.value)} />
                  <Button disabled={!moveTo || moveTo === entry.date || move.isPending} onClick={() => move.mutate({ e: entry, date: moveTo })}>Move</Button>
                </div>
              </div>
            )}
          </div>
        ) : day && (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap gap-2">
              {only && <Button size="sm" variant="ghost" className="gap-1 px-2" onClick={() => setOnly(null)}><ArrowLeft className="h-4 w-4" />Everything this day</Button>}
              {appointments && !only && (
                <Button size="sm" variant="outline" onClick={() => toggle(appointments)}><Dot s="appointment" className="mr-1.5" />{isOn(appointments) ? "Hide the appointments" : "Show the appointments"}</Button>
              )}
              {q.data?.can_add && !only && <Button size="sm" variant="outline" onClick={() => setAdding(day)}><Plus className="mr-1 h-4 w-4" />Add an event</Button>}
            </div>
            {!walk.length && !q.isFetching && <p className="text-muted-foreground">Nothing on this day.</p>}
            {groups(day).filter((g) => !only || g.key === only).map((g) => (
              <section key={g.key}>
                <p className="mb-1 flex items-center gap-2 font-semibold"><Dot s={g.key} />{g.label}<span className="font-normal text-muted-foreground">{g.list.length}</span></p>
                <ul className="divide-y rounded-lg border">
                  {(only ? g.list : g.list.slice(0, 6)).map((e: Dict) => (
                    <li key={e.key}>
                      <button type="button" className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-muted/50" onClick={() => openEntry(day, e)}>
                        <span className="w-11 shrink-0 text-xs leading-5 text-muted-foreground">{e.time ?? ""}</span>
                        <span className="min-w-0 flex-1"><span className={cn("block break-words", e.tone === "danger" && "text-red-600")}>{e.title}</span>
                          {e.detail && <span className="block break-words text-xs text-muted-foreground">{e.detail}</span>}</span>
                        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
                {!only && g.list.length > 6 && <button type="button" className="mt-1 px-1 text-xs font-medium text-primary hover:underline" onClick={() => setOnly(g.key)}>See all {g.list.length}</button>}
              </section>
            ))}
          </div>
        )}
      </DetailSheet>
      {adding && <AddEvent date={adding} onClose={() => setAdding(null)} onDone={() => { setAdding(null); refresh(); }} />}
    </div>
  );
}

function AddEvent({ date, onClose, onDone }: { date: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", date, end_date: "", time: "", place: "", note: "", holiday: false });
  const set = (k: keyof typeof f) => (e: any) => setF((o) => ({ ...o, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => api.hospitalCalendar.addEvent({ ...f, end_date: f.end_date || undefined, time: f.time || undefined }),
    onSuccess: () => { toast.success("On the hospital calendar"); onDone(); },
    onError: (e: any) => toast.error(e?.message || "Could not add it"),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>Add a hospital event</DialogTitle></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (f.title.trim() && f.date) save.mutate(); }}>
          <div className="space-y-1"><Label htmlFor="ev-title">What is happening *</Label><Input id="ev-title" autoFocus value={f.title} onChange={set("title")} placeholder="e.g. HEFAMAA inspection" /></div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1"><Label htmlFor="ev-date">Day *</Label><Input id="ev-date" type="date" value={f.date} onChange={set("date")} /></div>
            <div className="space-y-1"><Label htmlFor="ev-end">Last day</Label><Input id="ev-end" type="date" min={f.date} value={f.end_date} onChange={set("end_date")} /></div>
            <div className="space-y-1"><Label htmlFor="ev-time">Time</Label><Input id="ev-time" type="time" value={f.time} onChange={set("time")} /></div>
          </div>
          <div className="space-y-1"><Label htmlFor="ev-place">Where</Label><Input id="ev-place" value={f.place} onChange={set("place")} /></div>
          <div className="space-y-1"><Label htmlFor="ev-note">Note</Label><Input id="ev-note" value={f.note} onChange={set("note")} /></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.holiday} onChange={(e) => setF((o) => ({ ...o, holiday: e.target.checked }))} /> Public holiday</label>
          <p className="text-xs text-muted-foreground">All staff see it on this calendar. Leave the time empty for a whole-day event.</p>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!f.title.trim() || !f.date || save.isPending}>Add</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
