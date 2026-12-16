/**
 * The staff roster as a calendar (client, 14 Dec 2026): everyone's shifts at once, each day naming who is in, with your
 * own name picked out on the days you work. The same calendar is in HR › Shift roster and in everybody's My Workspace ›
 * Staff roster; HR, management and operations can change it, everyone else reads it.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, Plus, Rows3, Search, Trash2 } from "lucide-react";
import { Segmented } from "@/components/shared/Segmented";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useNarrow } from "@/hooks/use-mobile";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Shift = { id: string | null; staff_id: string; date: string; code: string; department?: string | null; starts: string; ends: string; notes?: string | null };
type Person = { id: string; name: string; department?: string | null; designation?: string | null; role?: string | null };

// one solid colour a shift, the same in the key, the day boxes and the grid
const TONE: Record<string, string> = {
  morning: "bg-amber-400 text-amber-950", afternoon: "bg-orange-500 text-white", night: "bg-indigo-700 text-white",
  on_call: "bg-teal-600 text-white", clinic: "bg-sky-600 text-white", away: "bg-slate-400 text-slate-950",
};
const SHORT: Record<string, string> = { morning: "D", afternoon: "A", night: "N", on_call: "OC", clinic: "C", away: "–" };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const at = (s: string) => new Date(`${s}T00:00:00`);
const longDay = (s: string) => at(s).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function RosterCalendar() {
  const [month, setMonth] = useState(() => iso(new Date()).slice(0, 7));
  const [view, setView] = useState<"calendar" | "people">("calendar");
  const [who, setWho] = useState<"all" | "me">("all");
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ staff?: string; date?: string } | null>(null);
  const q = useQuery({ queryKey: ["hr-shifts", "roster", month], queryFn: () => api.hr.roster(month) });
  const r: any = q.data;

  const people = useMemo(() => new Map<string, Person>((r?.people ?? []).map((p: Person) => [p.id, p])), [r]);
  const label = useMemo(() => {
    const m: Record<string, string> = { clinic: "Clinic hours", away: "Away" };
    for (const d of r?.duties ?? []) m[d.code] = d.label;
    return (c: string) => m[c] ?? c.replace(/_/g, " ");
  }, [r]);
  const deptOf = (s: Shift) => s.department || people.get(s.staff_id)?.department || "";
  const depts = useMemo(() => [...new Set<string>([...(r?.people ?? []).map((p: Person) => p.department), ...(r?.shifts ?? []).map((s: Shift) => s.department)].filter(Boolean))].sort(), [r]);
  const shows = (id: string, d: string) => {
    const p = people.get(id);
    return !!p && (who === "all" || id === r?.me) && (!dept || d === dept) && (!search || `${p.name} ${p.designation ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  };
  const shifts: Shift[] = (r?.shifts ?? []).filter((s: Shift) => shows(s.staff_id, deptOf(s)));
  const away: { staff_id: string; date: string }[] = (r?.away ?? []).filter((a: any) => shows(a.staff_id, people.get(a.staff_id)?.department || ""));
  const byDay = useMemo(() => {
    const m = new Map<string, Shift[]>();
    for (const s of shifts) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    // your own name first, then by shift, then by name
    for (const l of m.values()) l.sort((a, b) => Number(b.staff_id === r?.me) - Number(a.staff_id === r?.me) || a.starts.localeCompare(b.starts) || (people.get(a.staff_id)?.name ?? "").localeCompare(people.get(b.staff_id)?.name ?? ""));
    return m;
  }, [shifts, people, r]);
  const days = useMemo(() => {
    if (!r) return [] as string[];
    const out: string[] = [];
    for (const d = at(r.from); iso(d) <= r.to; d.setDate(d.getDate() + 1)) out.push(iso(d));
    return out;
  }, [r]);
  const go = (n: number) => { const d = at(`${month}-01`); d.setMonth(d.getMonth() + n); setMonth(iso(d).slice(0, 7)); setOpenDay(null); };
  const mine = (r?.shifts ?? []).filter((s: Shift) => s.staff_id === r?.me && s.date >= r?.today).sort((a: Shift, b: Shift) => a.date.localeCompare(b.date))[0] as Shift | undefined;
  const codes = [...new Set<string>([...(r?.duties ?? []).filter((d: any) => d.active).map((d: any) => d.code), ...(r?.shifts ?? []).map((s: Shift) => s.code)])];

  return (
    <div className="space-y-3" data-tour-id="staff-roster">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button size="icon" variant="outline" aria-label="Previous month" onClick={() => go(-1)}><ChevronLeft /></Button>
          <h2 className="min-w-44 text-center text-lg font-bold">{at(`${month}-01`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</h2>
          <Button size="icon" variant="outline" aria-label="Next month" onClick={() => go(1)}><ChevronRight /></Button>
        </div>
        <Segmented label="View" value={view} onChange={setView} options={[{ value: "calendar", label: "Calendar", icon: CalendarDays }, { value: "people", label: "By person", icon: Rows3 }]} />
        {r?.me && <Segmented label="Whose" value={who} onChange={setWho} options={[{ value: "all", label: "Everyone" }, { value: "me", label: "Only me" }]} />}
        <select aria-label="Department" className="h-10 rounded-md border border-input bg-card px-2 text-sm" value={dept} onChange={(e) => setDept(e.target.value)}>
          <option value="">All departments</option>{depts.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <div className="relative w-full sm:w-56"><Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Find a name" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        {r?.can_edit && <Button className="ml-auto" onClick={() => setAdding({})}><Plus />Add to the roster</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {codes.map((c) => <span key={c} className="inline-flex items-center gap-1.5"><span className={cn("inline-flex h-5 min-w-6 items-center justify-center rounded px-1 text-xs font-bold", TONE[c])}>{SHORT[c] ?? c[0]?.toUpperCase()}</span>{label(c)}</span>)}
        {r?.me && <span className="inline-flex items-center gap-1.5"><span className="h-5 w-6 rounded border-2 border-primary bg-primary/20" />Your days</span>}
        {mine && <span className="ml-auto font-semibold">Your next shift: {longDay(mine.date)}, {mine.starts} to {mine.ends}</span>}
      </div>

      {q.isLoading ? <Loader2 className="mx-auto my-12 h-6 w-6 animate-spin text-muted-foreground" />
        : q.isError ? <p className="rounded-xl border bg-card p-6 text-sm text-red-600">{(q.error as any)?.message || "Could not load the roster"}</p>
        : <>
          {(r.shifts ?? []).length === 0 && <p className="rounded-lg border bg-card px-4 py-3 text-sm">Nobody is on the roster this month yet.{r.can_edit ? " Use Add to the roster, or click a day." : " HR puts it up; it will show here."}</p>}
          {view === "calendar" ? (
            <div className="rounded-xl border bg-card">
              <div className="grid grid-cols-1 lg:grid-cols-7">
                {WEEK.map((w) => <div key={w} className="hidden border-b lg:block bg-muted px-2 py-1.5 text-center text-sm font-bold">{w}</div>)}
                {days.map((d) => {
                  const list = byDay.get(d) ?? [], isMine = list.some((s) => s.staff_id === r.me), out = !d.startsWith(month);
                  return (
                    <button key={d} type="button" onClick={() => setOpenDay(d)} aria-label={`${longDay(d)}: ${list.length} on the roster`}
                      className={cn("flex min-w-0 flex-col gap-1 border-b lg:min-h-28 lg:border-r p-1.5 text-left align-top transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        out && "bg-muted/60 max-lg:hidden", isMine && "bg-primary/10 shadow-[inset_0_0_0_2px_hsl(var(--primary))]")}>
                      <span className="flex items-center justify-between">
                        <span className={cn("inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1 text-sm font-bold", d === r.today && "bg-primary text-primary-foreground", out && "font-normal text-muted-foreground")}><span className="mr-1 lg:hidden">{at(d).toLocaleDateString("en-GB", { weekday: "long" })}</span>{Number(d.slice(8))}</span>
                        {list.length > 0 && <span className="text-xs font-semibold text-muted-foreground">{list.length} in</span>}
                      </span>
                      {list.slice(0, 5).map((s, i) => (
                        <span key={i} className={cn("flex w-full items-center gap-1 rounded px-1 text-xs", s.staff_id === r.me && "bg-primary py-0.5 font-bold text-primary-foreground")}>
                          <span className={cn("inline-flex h-4 min-w-5 shrink-0 items-center justify-center rounded px-0.5 text-xs font-bold", TONE[s.code])}>{SHORT[s.code] ?? "?"}</span>
                          <span className="truncate">{s.staff_id === r.me ? "You" : people.get(s.staff_id)?.name}</span>
                        </span>
                      ))}
                      {list.length > 5 && <span className="px-1 text-xs font-semibold text-primary">+{list.length - 5} more</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : <PeopleGrid r={r} days={days.filter((d) => d.startsWith(month))} shifts={shifts} away={away}
                people={(r.people as Person[]).filter((p) => shows(p.id, p.department || "") || shifts.some((s) => s.staff_id === p.id))}
                onCell={(staff, date) => (r.can_edit && date >= r.today ? setAdding({ staff, date }) : setOpenDay(date))} />}
        </>}
      {openDay && r && <DaySheet day={openDay} r={r} list={byDay.get(openDay) ?? []} away={away.filter((a) => a.date === openDay)} people={people} label={label}
        onClose={() => setOpenDay(null)} onAdd={() => { setAdding({ date: openDay }); setOpenDay(null); }} />}
      {adding && r && <AddDialog r={r} start={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}

/** One row a person, one column a day. You are the first row. */
function PeopleGrid({ r, days, shifts, away, people, onCell }: {
  r: any; days: string[]; shifts: Shift[]; away: { staff_id: string; date: string }[]; people: Person[]; onCell: (staff: string, date: string) => void;
}) {
  const [everyone, setEveryone] = useState(false);
  const narrow = useNarrow(1100);
  const at2 = useMemo(() => {
    const m = new Map<string, Shift[]>();
    for (const s of shifts) { const k = `${s.staff_id} ${s.date}`; m.set(k, [...(m.get(k) ?? []), s]); }
    return m;
  }, [shifts]);
  const gone = useMemo(() => new Set(away.map((a) => `${a.staff_id} ${a.date}`)), [away]);
  const busy = new Set([...shifts.map((s) => s.staff_id), ...away.map((a) => a.staff_id)]);
  const rows = people.filter((p) => everyone || r.can_edit || busy.has(p.id) || p.id === r.me)
    .sort((a, b) => Number(b.id === r.me) - Number(a.id === r.me) || Number(busy.has(b.id)) - Number(busy.has(a.id)) || a.name.localeCompare(b.name));
  return (
    <div className="space-y-2">
      {/* no room for a column a day: each person with the days they work */}
      {narrow ? <ul className="divide-y rounded-xl border bg-card">{rows.map((p) => (
        <li key={p.id} className={cn("space-y-1.5 px-3 py-2", p.id === r.me && "bg-primary/10")}>
          <p className="font-semibold">{p.name}{p.id === r.me && " (you)"} <span className="text-xs font-normal text-muted-foreground">{p.designation || p.department}</span></p>
          <div className="flex flex-wrap gap-1">
            {days.filter((d) => at2.has(`${p.id} ${d}`) || gone.has(`${p.id} ${d}`)).map((d) => {
              const here = at2.get(`${p.id} ${d}`) ?? [];
              return <button key={d} type="button" onClick={() => onCell(p.id, d)} aria-label={`${p.name}, ${longDay(d)}`}
                className={cn("rounded px-1.5 py-1 text-xs font-bold", here.length ? TONE[here[0].code] : TONE.away)}>
                {at(d).toLocaleDateString("en-GB", { weekday: "short" })} {Number(d.slice(8))} · {here.length ? SHORT[here[0].code] : "away"}</button>;
            })}
            {!days.some((d) => at2.has(`${p.id} ${d}`) || gone.has(`${p.id} ${d}`)) && <span className="text-xs text-muted-foreground">No shifts this month.</span>}
            {r.can_edit && <button type="button" onClick={() => onCell(p.id, days.includes(r.today) ? r.today : days[0])} className="rounded border px-1.5 py-1 text-xs font-semibold text-primary">Add a shift</button>}
          </div>
        </li>))}</ul> :
      <div data-no-fit className="max-h-[70vh] overflow-auto rounded-xl border bg-card">
        <table className="border-separate border-spacing-0 text-sm">
          <thead><tr>
            <th className="sticky left-0 top-0 z-20 min-w-48 border-b border-r bg-muted px-2 py-1.5 text-left">Name</th>
            {days.map((d) => <th key={d} className={cn("sticky top-0 z-10 min-w-9 border-b px-1 py-1 text-center text-xs font-semibold", d === r.today ? "bg-primary text-primary-foreground" : "bg-muted")}>
              <div>{at(d).toLocaleDateString("en-GB", { weekday: "narrow" })}</div><div className="text-sm font-bold">{Number(d.slice(8))}</div></th>)}
          </tr></thead>
          <tbody>{rows.map((p) => {
            const me = p.id === r.me;
            return (
              <tr key={p.id}>
                <th scope="row" className={cn("sticky left-0 z-10 border-b border-r px-2 py-1 text-left font-semibold", me ? "bg-primary text-primary-foreground" : "bg-card")}>
                  {p.name}{me && " (you)"}<div className={cn("text-xs font-normal", me ? "text-primary-foreground/90" : "text-muted-foreground")}>{p.designation || p.department}</div></th>
                {days.map((d) => {
                  const here = at2.get(`${p.id} ${d}`) ?? [], off = gone.has(`${p.id} ${d}`);
                  return (
                    <td key={d} className={cn("border-b border-r p-0.5 text-center", me && "bg-primary/10", d === r.today && "bg-primary/10")}>
                      <button type="button" onClick={() => onCell(p.id, d)} aria-label={`${p.name}, ${longDay(d)}${here.length ? `: ${here[0].starts} to ${here[0].ends}` : off ? ": away" : ""}`}
                        title={here.map((s) => `${s.starts} to ${s.ends}`).join(", ") || (off ? "Away" : undefined)}
                        className={cn("inline-flex h-8 w-8 items-center justify-center rounded text-xs font-bold hover:ring-2 hover:ring-primary", here.length ? TONE[here[0].code] : off ? TONE.away : "")}>
                        {here.length ? SHORT[here[0].code] : off ? SHORT.away : ""}</button>
                    </td>
                  );
                })}
              </tr>
            );
          })}</tbody>
        </table>
      </div>}
      {!r.can_edit && rows.length < people.length && <Button size="sm" variant="outline" onClick={() => setEveryone(true)}>Show the {people.length - rows.length} with no shifts this month too</Button>}
    </div>
  );
}

/** A day opened: who is in, at what hours, and who is away. */
function DaySheet({ day, r, list, away, people, label, onClose, onAdd }: {
  day: string; r: any; list: Shift[]; away: { staff_id: string }[]; people: Map<string, Person>; label: (c: string) => string; onClose: () => void; onAdd: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const remove = useMutation({
    mutationFn: (id: string) => api.hr.deleteShift(id),
    onSuccess: () => { toast({ title: "Taken off the roster" }); void qc.invalidateQueries({ queryKey: ["hr-shifts"] }); void qc.invalidateQueries({ queryKey: ["hr-stats"] }); },
    onError: (e: any) => toast({ title: "Could not change the roster", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{longDay(day)}</DialogTitle><DialogDescription>{list.length ? `${list.length} on the roster` : "Nobody is on the roster."}</DialogDescription></DialogHeader>
        <div className="space-y-1.5">{list.map((s, i) => {
          const p = people.get(s.staff_id), me = s.staff_id === r.me;
          return (
            <div key={i} className={cn("flex items-center gap-3 rounded-md border bg-card px-3 py-2", me && "border-2 border-primary bg-primary/10")}>
              <span className={cn("inline-flex min-w-16 justify-center rounded px-2 py-0.5 text-xs font-bold", TONE[s.code])}>{label(s.code)}</span>
              <div className="flex-1 text-sm"><div className="font-semibold">{p?.name}{me && " (you)"}</div><div className="text-xs text-muted-foreground">{[p?.designation, s.department || p?.department, s.notes].filter(Boolean).join(" · ")}</div></div>
              <span className="text-sm font-semibold tabular-nums">{s.starts} to {s.ends}</span>
              {r.can_edit && s.id && day >= r.today && <Button size="icon" variant="ghost" className="text-red-600" aria-label={`Take ${p?.name} off ${longDay(day)}`} disabled={remove.isPending} onClick={() => remove.mutate(s.id!)}><Trash2 /></Button>}
            </div>
          );
        })}</div>
        {away.length > 0 && <p className="text-sm"><b>Away:</b> {away.map((a) => people.get(a.staff_id)?.name).filter(Boolean).join(", ")}</p>}
        <DialogFooter>{r.can_edit && day >= r.today && <Button onClick={onAdd}><Plus />Add someone</Button>}<Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Put people on a shift: one day, or a pattern such as two days on, two off. */
function AddDialog({ r, start, onClose }: { r: any; start: { staff?: string; date?: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const duties: any[] = (r.duties ?? []).filter((d: any) => d.active);
  const first = duties[0];
  const [picked, setPicked] = useState<string[]>(start.staff ? [start.staff] : []);
  const [find, setFind] = useState("");
  const [f, setF] = useState({ code: first?.code ?? "morning", starts: first?.starts ?? "08:00", ends: first?.ends ?? "20:00", first: start.date && start.date >= r.today ? start.date : r.today, last: "", on: "1", off: "0", notes: "" });
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const people: Person[] = r.people ?? [];
  const found = find.trim() ? people.filter((p) => !picked.includes(p.id) && `${p.name} ${p.department ?? ""} ${p.designation ?? ""}`.toLowerCase().includes(find.toLowerCase())).slice(0, 8) : [];
  const save = useMutation({
    mutationFn: () => api.hr.putOnRoster({ staff_ids: picked, shift_type: f.code, start_time: f.starts, end_time: f.ends, first: f.first, last: f.last || undefined,
      on_days: f.last ? Number(f.on) || 1 : 1, off_days: f.last ? Number(f.off) || 0 : 0, notes: f.notes || undefined }),
    onSuccess: (x) => {
      toast({ title: `${x.made} shift${x.made === 1 ? "" : "s"} on the roster`, description: x.skipped.length ? `Left out, away: ${x.skipped.slice(0, 4).map((s) => `${s.name} ${s.said}`).join(", ")}${x.skipped.length > 4 ? "…" : ""}` : undefined });
      void qc.invalidateQueries({ queryKey: ["hr-shifts"] }); void qc.invalidateQueries({ queryKey: ["hr-stats"] }); onClose();
    },
    onError: (e: any) => toast({ title: "Could not change the roster", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Add to the roster</DialogTitle><DialogDescription>What these people already have on those days is replaced.</DialogDescription></DialogHeader>
        <div className="space-y-1.5"><Label>Who</Label>
          {picked.length > 0 && <div className="flex flex-wrap gap-1.5">{picked.map((id) => <Button key={id} size="sm" onClick={() => setPicked(picked.filter((x) => x !== id))} title="Take off this list">{people.find((p) => p.id === id)?.name} ×</Button>)}</div>}
          <Input placeholder="Type a name or department" value={find} onChange={(e) => setFind(e.target.value)} />
          {found.length > 0 && <div className="max-h-48 overflow-y-auto rounded-md border bg-card">{found.map((p) => (
            <button key={p.id} type="button" className="flex w-full justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-primary/10" onClick={() => { setPicked([...picked, p.id]); setFind(""); }}>
              <span className="font-semibold">{p.name}</span><span className="text-muted-foreground">{p.designation || p.department}</span></button>))}</div>}
        </div>
        <div className="space-y-1.5"><Label>Shift</Label>
          <Segmented label="Shift" value={f.code} onChange={(c) => { const d = duties.find((x) => x.code === c); setF((x) => ({ ...x, code: c, starts: d?.starts ?? x.starts, ends: d?.ends ?? x.ends })); }}
            options={duties.map((d) => ({ value: d.code as string, label: d.label }))} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5"><Label>From</Label><Input type="time" value={f.starts} onChange={(e) => set("starts", e.target.value)} /></div>
          <div className="space-y-1.5"><Label>To</Label><Input type="time" value={f.ends} onChange={(e) => set("ends", e.target.value)} /></div>
          <div className="space-y-1.5"><Label>Day</Label><Input type="date" min={r.today} value={f.first} onChange={(e) => set("first", e.target.value)} /></div>
          <div className="space-y-1.5"><Label>Repeat until <span className="font-normal text-muted-foreground">(optional)</span></Label><Input type="date" min={f.first} value={f.last} onChange={(e) => set("last", e.target.value)} /></div>
          {f.last && <>
            <div className="space-y-1.5"><Label>Days on</Label><Input type="number" min="1" max="31" value={f.on} onChange={(e) => set("on", e.target.value)} /></div>
            <div className="space-y-1.5"><Label>Then days off</Label><Input type="number" min="0" max="31" value={f.off} onChange={(e) => set("off", e.target.value)} /></div>
          </>}
        </div>
        <div className="space-y-1.5"><Label>Note <span className="font-normal text-muted-foreground">(optional)</span></Label><Input value={f.notes} onChange={(e) => set("notes", e.target.value)} /></div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!picked.length || !f.first || !f.starts || !f.ends || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" />}Put on the roster</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
