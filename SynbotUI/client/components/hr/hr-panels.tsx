/**
 * HR on live data: who's online and on the clock, hours this week per person (saved +
 * running), the directory built from User Access, timesheet review and the monthly
 * payroll run that feeds Roy Books (backend/src/services/hr_hub.py).
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Circle, Clock, Download, Loader2, MessageSquare, Pencil, Plus, Search,
  Timer, UserCheck, UserPlus, Users, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { DEPARTMENTS, Dict, Dot, Empty, fmtDur, hhmm, PRESENCE, Section, when } from "@/components/staff/ws-kit";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const naira = (n: number | string | null | undefined) => `₦${Number(n || 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;

async function downloadAuthed(url: string, filename: string) {
  const token = authClient.getAccessToken();
  const r = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await r.blob());
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = new Date(s + "T12:00:00"); d.setDate(d.getDate() + n); return iso(d); };
const weekLabel = (s: string) => {
  const a = new Date(s + "T12:00:00"), b = new Date(addDays(s, 6) + "T12:00:00");
  return `${a.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – ${b.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
};
const hx = (n: number) => (Math.round((n || 0) * 10) / 10).toFixed(1);
const thisMonday = () =>{ const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
const h1 = (n: number) =>(n ? (Math.round(n * 10) / 10).toFixed(1) : "–");

export function WeekPicker({ week, onChange, current }: { week: string; onChange: (w: string) => void; current: string }) {
  return (
    <div className="flex items-center gap-1 text-sm">
      <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => onChange(addDays(week, -7))}><ChevronLeft className="h-4 w-4" /></Button>
      <span className="min-w-[170px] text-center font-medium">{week === current ? "This week" : weekLabel(week)}</span>
      <Button size="icon" variant="ghost" className="h-8 w-8" disabled={week >= current} onClick={() => onChange(addDays(week, 7))}><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
}

function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => { if (!on) return; const id = setInterval(() => set((n) => n + 1), 30_000); return () => clearInterval(id); }, [on]);
}

// ── Overview ────────────────────────────────────────────────────────────────

export function OverviewPanel({ onPerson, gotoTimesheets }: { onPerson: (key: string) => void; gotoTimesheets: () => void }) {
  const [week, setWeek] = useState<string>("");
  const q = useQuery({ queryKey: ["hr", "overview", week], queryFn: () => api.hrHub.overview(week || undefined), refetchInterval: 60_000 });
  const d = q.data;
  useTick(!!d?.on_clock?.length);
  if (!d) return q.isLoading ? <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin" /> : <p className="text-sm text-destructive">Could not load HR overview.</p>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WeekPicker week={week || d.week} current={thisMonday()} onChange={(w) => setWeek(w)} />
        <span className="text-xs text-muted-foreground">Live · updated {hhmm(d.as_of)}{d.is_current && d.hours_live > 0 ? " · includes clocks still running" : ""}</span>
      </div>
      <KpiStrip items={[
        { label: "Online now", value: d.online.length, icon: Circle, tone: d.online.length ? "success" : "default",
          sub: d.online.map((o: Dict) => o.name.split(" ")[0]).join(", ") || "nobody" },
        { label: "On the clock now", value: d.on_clock.length, icon: Timer, tone: d.on_clock.length ? "success" : "default",
          sub: d.on_clock.map((o: Dict) => o.name.split(" ")[0]).join(", ") || "nobody clocked in" },
        { label: d.is_current ? "Hours this week (all staff)" : "Hours that week (all staff)", value: `${hx(d.hours_total)}h`, icon: Clock,
          sub: (d.hours_live > 0 ? `${hx(d.hours_saved)}h saved + ${hx(d.hours_live)}h running · ` : "") +
            `${d.people_with_hours} of ${d.headcount} people${d.people_with_hours ? `, avg ${hx(d.avg_per_person)}h` : ""}` },
        { label: "Awaiting approval", value: d.pending_approval.entries, icon: UserCheck, tone: d.pending_approval.entries ? "warning" : "default",
          sub: `${hx(d.pending_approval.hours)}h submitted`, onClick: gotoTimesheets },
      ]} />
      {d.long_clocks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:bg-amber-500/10">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          Clocks running over 12 hours: {d.long_clocks.map((l: Dict) => `${l.name} (since ${when(l.clocked_in_at)})`).join(", ")} - they will be asked for their real finish time.
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-4">
        <Section title="Hours by person" className="overflow-x-auto xl:col-span-3">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="pb-2 text-left font-medium">Team member</th>
                {DAYS.map((x) => <th key={x} className="pb-2 text-right font-medium">{x}</th>)}
                <th className="pb-2 text-right font-medium">Total</th>
                <th className="pb-2 pl-3 text-left font-medium">of target</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {d.grid.map((r: Dict) => (
                <tr key={r.key} className="cursor-pointer hover:bg-muted/40" onClick={() => onPerson(r.key)}>
                  <td className="py-2">
                    <div className="flex items-center gap-2">
                      <Dot status={r.status} />
                      <div className="min-w-0">
                        <div className="truncate font-medium">{r.name}</div>
                        <div className="truncate text-xs text-muted-foreground">{r.job_title ? `${r.job_title} · ` : ""}{r.department}{!r.has_login ? " · no login" : ""}</div>
                      </div>
                    </div>
                  </td>
                  {DAYS.map((x) => <td key={x} className={`py-2 text-right tabular-nums ${r.days[x] ? "" : "text-muted-foreground/40"}`}>{h1(r.days[x])}</td>)}
                  <td className="py-2 text-right font-semibold tabular-nums">
                    {h1(r.total)}
                    {r.live > 0 && <div className="text-xs font-normal text-emerald-600">{h1(r.live)} running</div>}
                  </td>
                  <td className="py-2 pl-3">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, r.pct ?? 0)}%` }} /></div>
                      <span className="text-xs text-muted-foreground">{r.pct ?? 0}%</span>
                      {r.pending > 0 && <Badge variant="outline" className="h-5 px-1.5 text-xs">{r.pending} to approve</Badge>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t text-xs font-semibold">
                <td className="pt-2">Everyone</td>
                {d.by_day.map((x: Dict) => <td key={x.day} className="pt-2 text-right tabular-nums">{h1(x.hours)}</td>)}
                <td className="pt-2 text-right tabular-nums">{h1(d.hours_total)}</td><td />
              </tr>
            </tfoot>
          </table>
        </Section>
        <div className="space-y-4">
          <Section title="On the clock now">
            {d.on_clock.length === 0 ? <Empty>Nobody is clocked in.</Empty> : (
              <ul className="space-y-2 text-sm">
                {d.on_clock.map((o: Dict) => (
                  <li key={o.key} className="flex cursor-pointer items-center gap-2" onClick={() => onPerson(o.key)}>
                    <Dot status={o.status} /><span className="flex-1 truncate">{o.name}</span>
                    <span className="text-xs text-muted-foreground">{o.status === "on_break" ? "break · " : ""}{fmtDur((Date.now() - new Date(o.clocked_in_at).getTime()) / 1000)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section title="Hours by department">
            {d.by_department.length === 0 ? <Empty>No hours this week yet.</Empty> : (
              <div className="space-y-2">
                {d.by_department.map((x: Dict) => (
                  <div key={x.department} className="text-xs">
                    <div className="flex justify-between"><span>{x.department}</span><span className="tabular-nums">{h1(x.hours)}h</span></div>
                    <div className="mt-0.5 h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${(100 * x.hours) / d.hours_total}%` }} /></div>
                  </div>
                ))}
              </div>
            )}
          </Section>
          <Section title="Last 8 weeks">
            <div className="h-32">
              <ResponsiveContainer>
                <BarChart data={d.weeks.map((w: Dict) => ({ ...w, label: new Date(w.week + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) }))}>
                  <XAxis dataKey="label" fontSize={10} tickLine={false} axisLine={false} />
                  <YAxis hide />
                  <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} formatter={(v: any) => [`${v}h`, "Hours"]} />
                  <Bar dataKey="hours" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}

// ── Directory ───────────────────────────────────────────────────────────────

// Active = with a login + without a login, so the chips add up; "With a login" is the User Access active count.
const DIR_FILTERS: [string, string][] = [["active", "Active"], ["withlogin", "With a login"], ["nologin", "No login"],
  ["working", "At work now"], ["online", "Online"], ["inactive", "Deactivated"], ["dupes", "Possible duplicates"]];

export function DirectoryPanel({ onPerson, canEdit = false }: { onPerson: (key: string) => void; canEdit?: boolean }) {
  const q = useQuery({ queryKey: ["hr", "people"], queryFn: () => api.hrHub.people(), refetchInterval: 60_000 });
  const [flt, setFlt] = useState("active");
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [joining, setJoining] = useState<string | null>(null);
  const d = q.data;
  const rows: Dict[] = useMemo(() => (d?.people ?? []).filter((p: Dict) => {
    const ok = { active: p.active, withlogin: p.active && p.has_login, nologin: p.active && !p.has_login,
      working: ["working", "on_break"].includes(p.status), online: p.status !== "offline" && p.status !== "inactive",
      inactive: !p.active, dupes: !!p.same_as }[flt as "active"];
    return ok && (!dept || p.department === dept) &&
      (!search || `${p.name} ${p.email ?? ""} ${p.job_title ?? ""} ${p.phone ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  }), [d, flt, dept, search]);
  const join = async (p: Dict) => {
    if (!window.confirm(`Make "${p.name}" (this HR record) the HR record of the login ${p.same_as.email}?\n\n` +
      "The empty record User Access made for that login is filed away; its unit, job title, phone and personal email fill any gaps here.")) return;
    setJoining(p.key);
    try {
      await api.hrHub.linkLogin(p.key, p.same_as.user_id);
      toast.success(`${p.name} joined to ${p.same_as.email}`);
      await q.refetch();
    } catch (e: any) {
      toast.error(e?.message || "Could not join the records");
    } finally {
      setJoining(null);
    }
  };
  if (!d) return <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin" />;
  const c = d.counts;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">One record per person, grouped by team. When someone registers or is given a login, it is attached to their existing record here rather than creating a second one; "no login" means they have not been given access yet.</p>
      {c.logins !== undefined && (
        <div className="grid gap-2 rounded-xl border bg-card p-3 text-xs sm:grid-cols-2">
          <div><span className="font-medium">Logins: {c.logins}</span> <span className="text-muted-foreground">- {c.logins_active} active, {c.logins_inactive} deactivated. The same people as User Access.</span></div>
          <div><span className="font-medium">HR records without a login: {c.hr_only}</span> <span className="text-muted-foreground">- {c.no_login} active, {c.hr_only_inactive} deactivated. Mostly imported staff lists; give a login on User Access.</span></div>
          {c.duplicates > 0 && (
            <div className="text-amber-700 dark:text-amber-400 sm:col-span-2">
              {c.duplicates} HR record{c.duplicates > 1 ? "s" : ""} without a login {c.duplicates > 1 ? "have" : "has"} the same name as someone with a login - probably the same person twice.{" "}
              <button className="underline" onClick={() => setFlt("dupes")}>Review them</button>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {DIR_FILTERS.map(([k, l]) => {
          const n = { active: c.active, withlogin: c.with_login, nologin: c.no_login, working: c.working, online: c.online,
            inactive: c.inactive, dupes: c.duplicates }[k as "active"];
          if (n === undefined || (k === "dupes" && !n)) return null;
          return <button key={k} onClick={() => setFlt(k)} className={`rounded-full border px-3 py-1 text-xs ${flt === k ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10"}`}>{l} · {n}</button>;
        })}
        <div className="ml-auto flex gap-2">
          <select value={dept} onChange={(e) => setDept(e.target.value)} className="h-8 rounded-md border bg-background px-2 text-xs">
            <option value="">All departments</option>{d.by_department.map((x: Dict) => <option key={x.department} value={x.department}>{x.department} ({x.count})</option>)}
          </select>
          <div className="relative"><Search className="absolute left-2 top-2 h-4 w-4 text-muted-foreground" /><Input className="h-8 w-52 pl-7" placeholder="Name, email, phone" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        </div>
      </div>
      {rows.length === 0 ? <Empty>No one matches.</Empty> : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[760px] text-sm">
            <thead><tr className="border-b text-xs text-muted-foreground">
              <th className="px-3 py-2 text-left font-medium">Name</th><th className="px-3 py-2 text-left font-medium">Department</th>
              <th className="px-3 py-2 text-left font-medium">Contact</th><th className="px-3 py-2 text-left font-medium">Now</th>
              <th className="px-3 py-2 text-right font-medium">Hours (week)</th><th className="px-3 py-2 text-right font-medium">Open tasks</th>
              <th className="px-3 py-2 text-left font-medium">Access</th>
            </tr></thead>
            <tbody className="divide-y">
              {rows.slice().sort((a, b) => (a.department || "").localeCompare(b.department || "") || a.name.localeCompare(b.name)).flatMap((p, i, all) => [
                ...(i === 0 || all[i - 1].department !== p.department ? [(
                  <tr key={`h-${p.department}`} className="bg-muted/40">
                    <td colSpan={7} className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {p.department || "No team"} · {all.filter((x) => x.department === p.department).length}
                      <span className="ml-2 font-normal normal-case">{all.filter((x) => x.department === p.department && x.has_login).length} with a login</span>
                    </td>
                  </tr>)] : []),
                <tr key={p.key} className="cursor-pointer hover:bg-muted/40" onClick={() => onPerson(p.key)}>
                  <td className="px-3 py-2">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-muted-foreground">{p.job_title || <span className="italic">no job title yet</span>}</div>
                  </td>
                  <td className="px-3 py-2">{p.department}</td>
                  <td className="px-3 py-2 text-xs"><div>{p.email ?? "—"}</div><div className="text-muted-foreground">{p.phone ?? ""}</div></td>
                  <td className="px-3 py-2 text-xs"><span className="inline-flex items-center gap-1.5"><Dot status={p.status} />{PRESENCE[p.status]?.label}</span></td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.hours_week ? `${p.hours_week}h` : "–"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.open_tasks || "–"}{p.overdue_tasks ? <span className="text-red-600"> ({p.overdue_tasks} late)</span> : ""}</td>
                  <td className="px-3 py-2 text-xs">
                    {p.has_login ? (p.roles ?? []).join(", ") : <Badge variant="outline" className="text-xs">no login</Badge>}
                    {p.same_as && (
                      <div className="mt-1 text-amber-700 dark:text-amber-400" onClick={(e) => e.stopPropagation()}>
                        Same name as login {p.same_as.email}
                        {canEdit && (
                          <Button size="sm" variant="outline" className="ml-2 h-6 px-2 text-xs" disabled={joining === p.key} onClick={() => join(p)}>
                            {joining === p.key ? "Joining..." : "Join"}
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>,
              ])}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function PersonSheet({ personKey, onClose, canEdit }: { personKey: string | null; onClose: () => void; canEdit: boolean }) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["hr", "person", personKey], queryFn: () => api.hrHub.person(personKey as string), enabled: !!personKey });
  const p = q.data;
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState<Dict>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setEdit(false); }, [personKey]);
  useEffect(() => { if (p) setF({ name: p.name, department: p.department, unit: p.unit ?? "", job_title: p.job_title ?? "", phone: p.phone ?? "",
    start_date: p.start_date ?? "", weekly_hours: String(p.weekly_hours ?? 40), monthly_gross: String(p.monthly_gross ?? 0),
    employment_type: p.employment_type ?? "full_time", personal_email: p.personal?.personal_email ?? "" }); }, [p]);
  const save = async () => {
    setBusy(true);
    try {
      await api.hrHub.updatePerson(p.key, { ...f, weekly_hours: Number(f.weekly_hours), monthly_gross: Number(f.monthly_gross), start_date: f.start_date || null });
      toast.success("Profile saved"); setEdit(false); q.refetch();
    }
    catch (e: any) { toast.error(e?.message || "Could not save"); } finally { setBusy(false); }
  };
  const maxW = Math.max(1, ...(p?.weeks ?? []).map((w: Dict) => w.hours));
  return (
    <DetailSheet open={!!personKey} onOpenChange={(v) => !v && onClose()} icon={Users} title={p?.name ?? "Staff member"}
      description={p ? `${p.job_title ? p.job_title + " · " : ""}${p.unit ? p.unit + " · " : ""}${p.department}${p.email ? " · " + p.email : ""}` : undefined}>
      {!p ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5"><Dot status={p.status} />{PRESENCE[p.status]?.label}</span>
            {p.clock && <span className="text-muted-foreground">clocked in {when(p.clock.started_at)} · {fmtDur(p.clock.worked_seconds)} so far{p.clock.on_break ? " · on break" : ""}</span>}
            {!p.has_login && <Badge variant="outline">No login - create one on User Access</Badge>}
            <div className="ml-auto flex gap-1.5">
              {p.user_id && <Button size="sm" variant="outline" className="h-7" onClick={() => nav(`/workspace?tab=messages&with=${p.user_id}`)}><MessageSquare className="mr-1 h-3.5 w-3.5" />Message</Button>}
              {canEdit && !edit && <Button size="sm" variant="outline" className="h-7" onClick={() => setEdit(true)}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>}
            </div>
          </div>
          {edit ? (
            <div className="grid grid-cols-2 gap-3 rounded-lg border p-3">
              <div className="col-span-2 space-y-1"><Label className="text-xs">Full name</Label><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Team</Label>
                <Select value={f.department} onValueChange={(v) => setF({ ...f, department: v })}><SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{DEPARTMENTS.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1"><Label className="text-xs">Unit / department</Label><Input value={f.unit} placeholder="e.g. Gynaecology, OPD" onChange={(e) => setF({ ...f, unit: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Job title</Label><Input value={f.job_title} onChange={(e) => setF({ ...f, job_title: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Phone</Label><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Personal email</Label><Input type="email" value={f.personal_email} onChange={(e) => setF({ ...f, personal_email: e.target.value })} placeholder="e.g. Gmail" /></div>
              <div className="space-y-1"><Label className="text-xs">Employment</Label>
                <Select value={f.employment_type} onValueChange={(v) => setF({ ...f, employment_type: v })}><SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{[["full_time", "Full time"], ["part_time", "Part time"], ["contract", "Contract"], ["locum", "Locum"]].map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1"><Label className="text-xs">Monthly gross pay (₦)</Label><Input type="number" min={0} value={f.monthly_gross} onChange={(e) => setF({ ...f, monthly_gross: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Start date</Label><Input type="date" value={f.start_date ?? ""} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Contracted hours / week</Label><Input type="number" min={1} max={80} value={f.weekly_hours} onChange={(e) => setF({ ...f, weekly_hours: e.target.value })} /></div>
              <div className="col-span-2 flex gap-2"><Button size="sm" disabled={busy} onClick={save}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button><Button size="sm" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button></div>
            </div>
          ) : (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-lg bg-muted/40 p-3 text-xs">
              <dt className="text-muted-foreground">Phone</dt><dd>{p.phone ?? "—"}</dd>
              <dt className="text-muted-foreground">Personal email</dt><dd className="truncate">{p.personal?.personal_email ?? "—"}</dd>
              <dt className="text-muted-foreground">Staff no.</dt><dd>{p.staff_number ?? "—"}</dd>
              <dt className="text-muted-foreground">Unit</dt><dd>{p.unit ?? "—"}{p.specialty ? ` · ${p.specialty}` : ""}</dd>
              <dt className="text-muted-foreground">Employment</dt><dd>{(p.employment_type ?? "—").replace("_", " ")}{p.on_leave ? " · on leave today" : ""}</dd>
              <dt className="text-muted-foreground">Monthly gross</dt><dd>{p.monthly_gross ? naira(p.monthly_gross) : "not set - payroll skips them"}</dd>
              <dt className="text-muted-foreground">Started</dt><dd>{p.start_date ? new Date(p.start_date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—"}</dd>
              <dt className="text-muted-foreground">Contracted</dt><dd>{p.weekly_hours}h / week</dd>
              <dt className="text-muted-foreground">Access</dt><dd>{p.has_login ? (p.roles ?? []).join(", ") : "no login"}</dd>
            </dl>
          )}
          {p.personal && (
            <div className="rounded-lg border p-3 text-xs">
              <p className="mb-1.5 font-medium">
                Filled in by {p.name?.split(" ")[0] ?? "the staff member"}
                {p.personal.updated_at && ` · ${new Date(p.personal.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}
              </p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                {p.personal.license_number && <><dt className="text-muted-foreground">Licence no.</dt><dd>{p.personal.license_number}</dd></>}
                {p.personal.alt_phone && <><dt className="text-muted-foreground">Second phone</dt><dd>{p.personal.alt_phone}</dd></>}
                {p.personal.date_of_birth && <><dt className="text-muted-foreground">Date of birth</dt>
                  <dd>{new Date(p.personal.date_of_birth).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</dd></>}
                {p.personal.gender && <><dt className="text-muted-foreground">Gender</dt><dd className="capitalize">{p.personal.gender}</dd></>}
                {p.personal.address && <><dt className="text-muted-foreground">Address</dt><dd>{p.personal.address}</dd></>}
                {(p.personal.next_of_kin_name || p.personal.next_of_kin_phone) && <><dt className="text-muted-foreground">Next of kin</dt>
                  <dd>{[p.personal.next_of_kin_name, p.personal.next_of_kin_relationship && `(${p.personal.next_of_kin_relationship})`, p.personal.next_of_kin_phone].filter(Boolean).join(" ")}</dd></>}
              </dl>
            </div>
          )}
          <div className="grid grid-cols-4 gap-2 text-center">
            {[["Open tasks", p.work.open_tasks], ["Done this week", p.work.done_week], ["Done 30 days", p.work.done_30d], ["Requests answered", p.work.requests_answered_30d]].map(([l, v]) => (
              <div key={l as string} className="rounded-lg border p-2"><div className="text-lg font-bold">{v}</div><div className="text-xs text-muted-foreground">{l}</div></div>
            ))}
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold text-muted-foreground">This week</div>
            <div className="grid grid-cols-7 gap-1 text-center text-xs">
              {p.week_days.map((x: Dict) => <div key={x.day} className="rounded-md bg-muted/50 py-1"><div className="text-muted-foreground">{x.day}</div><div className="font-medium">{h1(x.hours)}</div></div>)}
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold text-muted-foreground">Last 8 weeks</div>
            <div className="flex h-16 items-end gap-1">
              {p.weeks.map((w: Dict) => (
                <div key={w.week} className="flex flex-1 flex-col items-center gap-0.5" title={`${w.week}: ${w.hours}h`}>
                  <div className="w-full rounded-t bg-primary/70" style={{ height: `${Math.max(2, (w.hours / maxW) * 52)}px` }} />
                  <span className="text-xs text-muted-foreground">{h1(w.hours)}</span>
                </div>
              ))}
            </div>
          </div>
          {(p.payroll?.length > 0 || p.leave?.length > 0) && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-semibold text-muted-foreground">Payroll</div>
                {!p.payroll?.length ? <p className="text-xs text-muted-foreground">None yet.</p> : (
                  <ul className="space-y-1 text-xs">{p.payroll.map((r: Dict) => (
                    <li key={r.id} className="flex justify-between gap-2"><span>{new Date(r.period_year, r.period_month - 1, 1).toLocaleDateString("en-GB", { month: "short", year: "numeric" })}</span>
                      <span className="text-muted-foreground">{naira(r.net_salary)} net · {r.status}</span></li>))}</ul>)}
              </div>
              <div>
                <div className="mb-1 text-xs font-semibold text-muted-foreground">Leave</div>
                {!p.leave?.length ? <p className="text-xs text-muted-foreground">None.</p> : (
                  <ul className="space-y-1 text-xs">{p.leave.map((r: Dict) => (
                    <li key={r.id} className="flex justify-between gap-2"><span>{r.leave_type} · {Number(r.days_count)}d from {new Date(r.start_date).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
                      <span className="text-muted-foreground">{r.status}</span></li>))}</ul>)}
              </div>
            </div>
          )}
          <div>
            <div className="mb-1 text-xs font-semibold text-muted-foreground">Recent clock sessions</div>
            {p.sessions.length === 0 ? <p className="text-xs text-muted-foreground">No clock sessions yet.</p> : (
              <ul className="space-y-1 text-xs">
                {p.sessions.map((s: Dict) => (
                  <li key={s.id} className="flex justify-between gap-2">
                    <span>{when(s.started_at)} → {s.ended_at ? hhmm(s.ended_at) : <span className="text-emerald-600">running</span>}</span>
                    <span className="text-muted-foreground">{fmtDur(s.worked_seconds)}{s.breaks ? ` · ${s.breaks} break${s.breaks > 1 ? "s" : ""}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </DetailSheet>
  );
}

export function AddPersonSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const blank = { name: "", email: "", department: "Nursing", unit: "", job_title: "", phone: "", monthly_gross: "" };
  const [f, setF] = useState<Dict>(blank);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const submit = async () => {
    setBusy(true);
    try { await api.hrHub.addPerson({ ...f, monthly_gross: Number(f.monthly_gross || 0) }); toast.success("Staff record added"); onOpenChange(false); setF(blank); }
    catch (e: any) { toast.error(e?.message || "Could not add"); } finally { setBusy(false); }
  };
  return (
    <DetailSheet open={open} onOpenChange={onOpenChange} icon={UserPlus} title="Add a staff record"
      description="For someone who does not need to sign in (yet). To give someone access, create their login on User Access - they appear here automatically."
      footer={<div className="flex w-full gap-2"><Button variant="outline" className="flex-1" onClick={() => nav("/admin/users")}>Go to User Access</Button>
        <Button className="flex-1" disabled={busy || !f.name.trim() || !f.email.includes("@")} onClick={submit}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add record</Button></div>}>
      <div className="space-y-2"><Label>Full name</Label><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      <div className="space-y-2"><Label>Email</Label><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2"><Label>Team</Label>
          <Select value={f.department} onValueChange={(v) => setF({ ...f, department: v })}><SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{DEPARTMENTS.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent></Select></div>
        <div className="space-y-2"><Label>Unit / department</Label><Input value={f.unit} placeholder="e.g. Female Ward" onChange={(e) => setF({ ...f, unit: e.target.value })} /></div>
        <div className="space-y-2"><Label>Job title</Label><Input value={f.job_title} onChange={(e) => setF({ ...f, job_title: e.target.value })} /></div>
        <div className="space-y-2"><Label>Phone</Label><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
      </div>
      <div className="space-y-2"><Label>Monthly gross pay (₦)</Label><Input type="number" min={0} value={f.monthly_gross} onChange={(e) => setF({ ...f, monthly_gross: e.target.value })} />
        <p className="text-xs text-muted-foreground">Payroll is prepared from this each month. Leave empty if they are not on payroll.</p></div>
    </DetailSheet>
  );
}

// ── Timesheets ──────────────────────────────────────────────────────────────

export function TimesheetsPanel({ canEdit, onPerson }: { canEdit: boolean; onPerson: (key: string) => void }) {
  const [week, setWeek] = useState<string>("");
  const [person, setPerson] = useState<string>("");
  const q = useQuery({ queryKey: ["hr", "timesheets", week, person], queryFn: () => api.hrHub.timesheets(week || undefined, person || undefined), refetchInterval: 60_000 });
  const people = useQuery({ queryKey: ["hr", "people"], queryFn: () => api.hrHub.people() });
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<{ id: string; mode: "reject" | "adjust"; hours: string; note: string } | null>(null);
  const d = q.data;
  const act = async (fn: () => Promise<any>, ok: string) => {
    try { await fn(); toast.success(ok); setEdit(null); q.refetch(); } catch (e: any) { toast.error(e?.message || "That did not work"); }
  };
  const today = iso(new Date());
  const cur = d?.week;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {d && <WeekPicker week={week || d.week} current={thisMonday()} onChange={setWeek} />}
        <select value={person} onChange={(e) => setPerson(e.target.value)} className="h-8 rounded-md border bg-background px-2 text-xs">
          <option value="">Everyone</option>{(people.data?.people ?? []).map((p: Dict) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => downloadAuthed(api.hrHub.timesheetsCsvUrl(week || undefined), `timesheets-${cur ?? "week"}.csv`).catch((e) => toast.error(e.message))}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
          {canEdit && <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus className="mr-1.5 h-4 w-4" />Add hours</Button>}
          {canEdit && d?.totals.submitted > 0 && <Button size="sm" onClick={() => act(() => api.hrHub.approveWeek({ week: d.week, person: person || undefined }), "Week approved")}><CheckCircle2 className="mr-1.5 h-4 w-4" />Approve all submitted</Button>}
        </div>
      </div>
      {!d ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : (
        <>
          <KpiStrip items={[
            { label: "Hours recorded", value: `${hx(d.totals.hours)}h`, icon: Clock, sub: `${d.entries.length} entries` },
            { label: "Running now (not yet saved)", value: `${hx(d.totals.live)}h`, icon: Timer, tone: d.live.length ? "success" : "default", sub: `${d.live.length} on the clock` },
            { label: "Waiting for approval", value: `${hx(d.totals.submitted)}h`, icon: UserCheck, tone: d.totals.submitted ? "warning" : "default" },
            { label: "Approved", value: `${hx(d.totals.approved)}h`, icon: CheckCircle2, tone: "success" },
          ]} />
          {d.people.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {d.people.map((g: Dict) => (
                <button key={g.person} onClick={() => onPerson(g.person)} className="rounded-lg border bg-card px-3 py-1.5 text-left text-xs hover:border-primary/40">
                  <div className="font-medium">{g.name}</div>
                  <div className="text-muted-foreground">{h1(g.hours)}h{g.live ? ` + ${h1(g.live)}h running` : ""}{g.submitted ? ` · ${h1(g.submitted)}h to approve` : ""}</div>
                </button>
              ))}
            </div>
          )}
          {d.entries.length === 0 && d.live.length === 0 ? <Empty>No hours recorded for this week. Hours appear here as soon as people clock out from their workspace.</Empty> : (
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full min-w-[820px] text-sm">
                <thead><tr className="border-b text-xs text-muted-foreground">
                  <th className="px-3 py-2 text-left font-medium">Date</th><th className="px-3 py-2 text-left font-medium">Team member</th>
                  <th className="px-3 py-2 text-right font-medium">Hours</th><th className="px-3 py-2 text-left font-medium">How</th>
                  <th className="px-3 py-2 text-left font-medium">Note</th><th className="px-3 py-2 text-left font-medium">Status</th>
                  {canEdit && <th className="px-3 py-2 text-right font-medium" />}
                </tr></thead>
                <tbody className="divide-y">
                  {d.live.map((l: Dict) => (
                    <tr key={`live-${l.person}`} className="bg-emerald-50/50 dark:bg-emerald-500/5">
                      <td className="px-3 py-2">{new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</td>
                      <td className="px-3 py-2 font-medium">{l.name}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{l.hours_so_far.toFixed(2)}</td>
                      <td className="px-3 py-2 text-xs">clock · since {hhmm(l.started_at)}</td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">{l.on_break ? "on a break" : "working"}</td>
                      <td className="px-3 py-2"><Badge variant="outline" className="border-emerald-500 text-emerald-600">running</Badge></td>
                      {canEdit && <td />}
                    </tr>
                  ))}
                  {[...d.entries].reverse().map((e: Dict) => (
                    <tr key={e.id} className={e.status === "rejected" ? "opacity-60" : ""}>
                      <td className="px-3 py-2">{new Date(e.date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</td>
                      <td className="px-3 py-2"><button className="font-medium hover:underline" onClick={() => onPerson(e.person)}>{e.name}</button><div className="text-xs text-muted-foreground">{e.department}</div></td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{Number(e.hours_worked).toFixed(2)}</td>
                      <td className="px-3 py-2 text-xs">{e.source === "clock" ? "clock in/out" : e.source === "hr" ? `added by ${e.recorded_by_name ?? "HR"}` : "manual"}</td>
                      <td className="max-w-[240px] px-3 py-2 text-xs text-muted-foreground"><div className="truncate" title={e.activity_note ?? ""}>{e.activity_note ?? "—"}</div>
                        {e.review_note && <div className="truncate text-amber-700" title={e.review_note}>HR: {e.review_note}</div>}</td>
                      <td className="px-3 py-2">
                        <Badge variant="outline" className={e.status === "approved" ? "border-emerald-500 text-emerald-600" : e.status === "rejected" ? "border-red-500 text-red-600" : "border-amber-500 text-amber-600"}>
                          {e.status === "submitted" ? "to approve" : e.status}
                        </Badge>
                        {e.approved_by_name && <div className="text-xs text-muted-foreground">{e.approved_by_name}</div>}
                      </td>
                      {canEdit && (
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          {e.status === "submitted" && <Button size="sm" variant="ghost" className="h-7 px-2 text-emerald-600" onClick={() => act(() => api.hrHub.review(e.id, "approve"), "Approved")}><CheckCircle2 className="h-4 w-4" /></Button>}
                          <Button size="sm" variant="ghost" className="h-7 px-2" title="Adjust hours" onClick={() => setEdit({ id: e.id, mode: "adjust", hours: String(e.hours_worked), note: "" })}><Pencil className="h-3.5 w-3.5" /></Button>
                          {e.status !== "rejected" && <Button size="sm" variant="ghost" className="h-7 px-2 text-red-600" title="Reject" onClick={() => setEdit({ id: e.id, mode: "reject", hours: "", note: "" })}><XCircle className="h-4 w-4" /></Button>}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <DetailSheet open={!!edit} onOpenChange={(v) => !v && setEdit(null)} title={edit?.mode === "reject" ? "Reject entry" : "Adjust hours"} icon={Pencil}
        description="The team member is told, with your reason."
        footer={<Button className="w-full" disabled={!edit?.note.trim() || (edit?.mode === "adjust" && !(Number(edit.hours) > 0))}
          onClick={() => edit && act(() => api.hrHub.review(edit.id, edit.mode, { hours: Number(edit.hours), note: edit.note }), edit.mode === "reject" ? "Rejected" : "Adjusted")}>Save</Button>}>
        {edit?.mode === "adjust" && <div className="space-y-2"><Label>Correct hours</Label><Input type="number" step="0.25" min="0.25" max="24" value={edit.hours} onChange={(e) => setEdit({ ...edit, hours: e.target.value })} /></div>}
        <div className="space-y-2"><Label>Reason</Label><Textarea rows={3} value={edit?.note ?? ""} onChange={(e) => edit && setEdit({ ...edit, note: e.target.value })} /></div>
      </DetailSheet>
      <AddHoursSheet open={adding} onOpenChange={setAdding} people={people.data?.people ?? []} onDone={() => q.refetch()} maxDate={today} />
    </div>
  );
}

function AddHoursSheet({ open, onOpenChange, people, onDone, maxDate }: { open: boolean; onOpenChange: (v: boolean) => void; people: Dict[]; onDone: () => void; maxDate: string }) {
  const [f, setF] = useState<Dict>({ person: "", date: maxDate, hours: "8", note: "" });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try { await api.hrHub.addEntry({ ...f, hours: Number(f.hours) }); toast.success("Hours recorded"); onOpenChange(false); onDone(); setF({ person: "", date: maxDate, hours: "8", note: "" }); }
    catch (e: any) { toast.error(e?.message || "Could not record"); } finally { setBusy(false); }
  };
  return (
    <DetailSheet open={open} onOpenChange={onOpenChange} icon={Plus} title="Add hours for someone" description="For a missed clock-in. Recorded as approved by you."
      footer={<Button className="w-full" disabled={busy || !f.person || !(Number(f.hours) > 0)} onClick={submit}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Record</Button>}>
      <div className="space-y-2"><Label>Team member</Label>
        <Select value={f.person || undefined} onValueChange={(v) => setF({ ...f, person: v })}><SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
          <SelectContent>{people.filter((p) => p.active).map((p) => <SelectItem key={p.key} value={p.key}>{p.name} · {p.department}</SelectItem>)}</SelectContent></Select></div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2"><Label>Date</Label><Input type="date" max={maxDate} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
        <div className="space-y-2"><Label>Hours</Label><Input type="number" step="0.25" min="0.25" max="24" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></div>
      </div>
      <div className="space-y-2"><Label>Note</Label><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Forgot to clock in - confirmed with supervisor" /></div>
    </DetailSheet>
  );
}
