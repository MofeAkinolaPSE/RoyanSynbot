/**
 * Scancare referrals (Scancare meeting, 11 Dec 2026).
 *
 * Outside doctors send clients to Scancare and earn a rebate: a share (5% to start, a setting) of what the client
 * paid, due once the bill is settled. Clients sent by Royan Hospital, and those who walked in, earn no rebate.
 *
 *   ReferrerPicker     choose the referring doctor on a walk-in registration (or add a new one there)
 *   ReferredPatients   "Patients referred": every scan and lab test in a period, who referred it, price / paid / rebate
 *   ReferringDoctors   the doctors (with bank details), each doctor's dues for a period, Mark paid, the rate
 */
import { Mrn } from "@/components/shared/Mrn";
import { CompanyTag, brand, useIdentity } from "@/lib/identity";
import { printDocument } from "@/lib/print-document";
import { totalsRow } from "@/lib/csv-totals";
import { RemoveFromRecordButton, useCanRemoveRecords } from "@/components/patient/RemoveFromRecord";
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, ChevronDown, ChevronRight, Loader2, Pencil, Plus, Printer, Search, Stethoscope, UserPlus, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CsvButton } from "@/components/books/kit";
import { CsvImportButton } from "@/components/shared/CsvImportButton";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/AuthProvider";
import { cn } from "@/lib/utils";

const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const fmtDate = (v?: string | null) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const iso = (d: Date) => d.toLocaleDateString("en-CA");      // the day here: in UTC the 1st began on the 30th
const monthStart = () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), 1)); };

const REBATE_LABEL: Record<string, string> = { due: "to pay now", paid: "paid to the doctor", "paid before Roy": "paid before Roy", "awaiting payment": "when the client pays", "not billed": "not billed yet" };

/** The doctor's share on one scan or test, and where it stands. */
function Rebate({ r }: { r: any }) {
  if (r.referral_source !== "doctor" || r.rebate_status === "none") return <>—</>;
  const sure = r.rebate_status === "due" || r.rebate_status === "paid" || r.rebate_status === "paid before Roy";
  return (
    <>
      <span className={cn("tabular-nums", sure ? "font-semibold" : "text-muted-foreground")}>{naira(sure ? r.rebate : r.expected)}</span>
      <div className={cn("text-xs", r.rebate_status.startsWith("paid") ? "text-emerald-700 dark:text-emerald-300" : r.rebate_status === "due" ? "text-primary" : "text-amber-700 dark:text-amber-300")}>{REBATE_LABEL[r.rebate_status]}</div>
    </>
  );
}

/** The days a report covers, and where its lines come from (client, 2 Jan 2027: "state the exact days it covers"). */
export function coversText(c: any): string {
  if (!c) return "";
  const part = (p: any, who: string) => p ? `${who}: ${fmtDate(p.from)} to ${fmtDate(p.to)} (${p.count} ${p.count === 1 ? "line" : "lines"})` : "";
  const parts = [part(c.old_system, "from the old system"), part(c.roy, "from Roy")].filter(Boolean);
  return `Covers ${fmtDate(c.from)} to ${fmtDate(c.to)}${parts.length ? `: ${parts.join("; ")}` : ": nothing in these days"}.`
    + (c.old_system && c.paid_before ? ` Rebates on the old system's work before ${fmtDate(c.paid_before)} were paid outside Roy; each scan is counted once.` : "");
}

function Covers({ c }: { c: any }) {
  const text = coversText(c);
  return text ? <p className="text-xs text-muted-foreground" data-testid="report-covers">{text}</p> : null;
}

function Figures({ items }: { items: [string, string, string?][] }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map(([label, value, note]) => (
        <Card key={label}><CardContent className="p-3">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 text-xl font-bold tabular-nums">{value}</p>
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </CardContent></Card>
      ))}
    </div>
  );
}

export const SOURCE_LABEL: Record<string, string> = { self: "Walk-in (self)", royan: "Royan Hospital", doctor: "Referring doctor" };   // drawn through brand()

/** A rebate percentage: the usual ones to press, or any other typed in.
 *  The Other box keeps what is being typed (client, 29 Dec 2026): it used to empty itself whenever the digits so far
 *  matched a button, so 20% could not be typed ("2" became the 2% button, then "0" the 0% one) and 5% looked like a cap. */
function RatePick({ label, value, onChange, choices, hint }: { label: string; value: string; onChange: (v: string) => void; choices: { v: string; label: string }[]; hint?: string }) {
  const [typing, setTyping] = useState<string | null>(null);
  const on = (v: string) => typing === null && value === v;
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        {choices.map((c) => (
          <button key={c.label} type="button" aria-pressed={on(c.v)} onClick={() => { setTyping(null); onChange(c.v); }}
            className={cn("h-9 rounded-md border px-3 text-sm font-medium", on(c.v) ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted")}>{c.label}</button>
        ))}
        <Input type="number" min={0} max={100} step="0.5" className="h-9 w-24" placeholder="Other" aria-label={`${label}, another percentage`}
          value={typing ?? (choices.some((c) => c.v === value) ? "" : value)}
          onChange={(e) => { setTyping(e.target.value); onChange(e.target.value); }} onBlur={() => setTyping(null)} />
        <span className="text-sm">%</span>
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function useCanPay() {
  const roles: string[] = (useAuth().roles ?? []).map((r: string) => String(r).toLowerCase());
  return roles.some((r) => ["admin", "finance", "management", "accountant", "cfo"].includes(r));
}

/** The doctors' percentages and the file of doctors: Scancare Marketing too. Paying a rebate stays with finance. */
function useCanSetRates() {
  const roles: string[] = (useAuth().roles ?? []).map((r: string) => String(r).toLowerCase());
  return useCanPay() || roles.includes("scancare_marketing");
}

function Period({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  return (
    <div className="flex items-end gap-2">
      <div className="space-y-1"><Label className="text-xs">From</Label><Input type="date" className="h-9 w-[150px]" value={from} onChange={(e) => onFrom(e.target.value)} /></div>
      <div className="space-y-1"><Label className="text-xs">To</Label><Input type="date" className="h-9 w-[150px]" value={to} onChange={(e) => onTo(e.target.value)} /></div>
    </div>
  );
}

// ── Add / edit a referring doctor ───────────────────────────────────────────

const EMPTY = { name: "", facility: "", phone: "", email: "", bank_name: "", account_name: "", account_number: "", notes: "", rebate_percent: "" };

export function ReferrerDialog({ open, referrer, initialName, onClose }: {
  open: boolean; referrer?: any | null; initialName?: string; onClose: (saved?: any) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const canRate = useCanSetRates();
  const [f, setF] = useState<Record<string, string>>(EMPTY);
  const [seeded, setSeeded] = useState<string | null>(null);
  const key = open ? String(referrer?.id ?? "new") + (initialName ?? "") : null;
  if (open && seeded !== key) {
    setSeeded(key);
    setF(referrer ? Object.fromEntries(Object.keys(EMPTY).map((k) => [k, referrer[k] == null ? "" : k === "rebate_percent" ? String(Number(referrer[k])) : String(referrer[k])])) : { ...EMPTY, name: initialName ?? "" });
  }
  if (!open && seeded !== null) setSeeded(null);
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, any> = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null]));
      if (canRate) body.rebate_percent = f.rebate_percent.trim() ? Number(f.rebate_percent) : null; else delete body.rebate_percent;
      return referrer ? api.hospital.radiology.updateReferrer(referrer.id, body) : api.hospital.radiology.createReferrer(body);
    },
    onSuccess: (r: any) => {
      toast({ title: referrer ? "Doctor updated" : `${r.referrer?.name} added` });
      for (const k of ["scancare-referrers", "scancare-dues", "scancare-referrals"]) void qc.invalidateQueries({ queryKey: [k] });
      onClose(r.referrer);
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const field = (k: string, label: string, placeholder?: string, span2 = false) => (
    <div className={cn("space-y-1", span2 && "col-span-2")}>
      <Label className="text-xs">{label}</Label>
      <Input value={f[k] ?? ""} placeholder={placeholder} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{referrer ? "Edit referring doctor" : "Add a referring doctor"}</DialogTitle>
          <DialogDescription>{brand("An outside doctor who sends clients to Scancare. The bank details are where their rebate is paid.")}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {field("name", "Doctor's name *", "e.g. Dr Omesiri Jokoh")}
          {field("facility", "Hospital / clinic", "e.g. Jokoh Ojodu PHC")}
          {field("phone", "Phone")}
          {field("email", "Email")}
          <p className="col-span-2 mt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bank details for the rebate</p>
          {field("bank_name", "Bank", "e.g. Guaranty Trust Bank")}
          {field("account_number", "Account number")}
          {field("account_name", "Account name", undefined, true)}
          {canRate && (
            <div className="col-span-2 space-y-1">
              <Label className="text-xs">Their share of what clients pay (%)</Label>
              <div className="flex items-center gap-2">
                <Input type="number" min={0} max={100} step="0.5" className="w-28" value={f.rebate_percent} placeholder="General" onChange={(e) => setF({ ...f, rebate_percent: e.target.value })} />
                <span className="text-xs text-muted-foreground">Leave empty to use the general percentage. Rebates already paid do not change.</span>
              </div>
            </div>
          )}
          {field("notes", "Notes", undefined, true)}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose()}>Cancel</Button>
          <Button disabled={!f.name?.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{referrer ? "Save" : "Add doctor"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Picker used on a walk-in registration ───────────────────────────────────

export function ReferrerPicker({ value, onChange }: { value: any | null; onChange: (r: any | null) => void }) {
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ["scancare-referrers", q], queryFn: () => api.hospital.radiology.referrers({ search: q || undefined }), staleTime: 30_000 });
  const rows: any[] = list.data?.referrers ?? [];
  if (value) {
    return (
      <div className="flex items-center justify-between rounded-md border border-primary/40 bg-primary/[0.04] px-3 py-2 text-sm">
        <span><Stethoscope className="mr-1.5 inline h-3.5 w-3.5 text-primary" />Dr {value.name}{value.facility && <span className="text-muted-foreground"> · {value.facility}</span>}</span>
        <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => onChange(null)}><X className="h-3.5 w-3.5" /></Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search referring doctors or their clinic…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Button type="button" variant="outline" className="gap-1.5" onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> New doctor</Button>
      </div>
      <div className="max-h-40 overflow-y-auto rounded-md border">
        {list.isLoading ? <p className="p-2 text-xs text-muted-foreground">Loading…</p>
          : rows.length === 0 ? <p className="p-2 text-xs text-muted-foreground">No doctor matches. Add them with <b>New doctor</b>.</p>
          : rows.map((r) => (
            <button key={r.id} type="button" onClick={() => onChange(r)} className="flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-primary/[0.07]">
              <span>Dr {r.name}{r.facility && <span className="text-muted-foreground"> · {r.facility}</span>}</span>
              <span className="text-[11px] text-muted-foreground">{r.referrals} client{r.referrals === 1 ? "" : "s"} sent</span>
            </button>
          ))}
      </div>
      <ReferrerDialog open={adding} initialName={q} onClose={(r) => { setAdding(false); if (r) onChange(r); }} />
    </div>
  );
}

// ── Patients referred (report) ──────────────────────────────────────────────

export function ReferredPatients() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(iso(new Date()));
  const [source, setSource] = useState<string>("");
  const [doctor, setDoctor] = useState<any | null>(null);
  const [pick, setPick] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["scancare-referrals", from, to, source, doctor?.id],
    queryFn: () => api.hospital.radiology.referrals({ date_from: from, date_to: to, source: source || undefined, referrer_id: doctor?.id }),
  });
  const rows: any[] = data?.rows ?? [];
  const t = data?.totals ?? {};
  const canRemove = useCanRemoveRecords();      // admin and management take a wrong or repeated line off (client, 21 Dec 2026)
  const by = data?.by_source ?? {};
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Period from={from} to={to} onFrom={setFrom} onTo={setTo} />
        <div className="inline-flex rounded-md border bg-muted p-0.5 text-xs">
          {[["", "All"], ["doctor", "Referring doctors"], ["royan", brand("Royan Hospital")], ["self", "Walk-in"]].map(([k, label]) => (
            <button key={k} type="button" onClick={() => setSource(k)}
              className={cn("rounded px-2.5 py-1 font-medium", source === k ? "bg-primary text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>{label}{k === source ? ` (${rows.length})` : ""}</button>
          ))}
        </div>
        {doctor ? (
          <Badge variant="outline" className="h-9 gap-1.5 px-3 text-sm">Dr {doctor.name}<button onClick={() => setDoctor(null)}><X className="h-3.5 w-3.5" /></button></Badge>
        ) : <Button variant="outline" size="sm" className="h-9" onClick={() => setPick(true)}>One doctor…</Button>}
        <div className="ml-auto"><CsvButton filename={`scancare-referrals-${from}-to-${to}`} rows={rows} columns={[
          { key: "ordered_at", label: "Date" }, { key: "patient_name", label: "Patient" }, { key: "mrn", label: "Patient ID" }, { key: "test_name", label: "Scan or test" }, { key: "kind", label: "Type" },
          { key: "referral_source", label: "Referred by" }, { key: "referrer_name", label: "Referring doctor" }, { key: "referrer_facility", label: "Facility" },
          { key: "amount", label: "Price" }, { key: "paid", label: "Paid" }, { key: "rebate", label: "Rebate earned" }, { key: "expected", label: "Rebate when the client pays" }, { key: "rebate_status", label: "Rebate" }]} /></div>
      </div>
      <p className="text-sm text-muted-foreground">
        Every Scancare scan and lab test in the period and who sent the client. A referring doctor earns <b>{data?.rate_percent ?? 5}%</b> of what the client pays{data?.lab_rate_percent != null && <> ({data.lab_rate_percent}% on lab tests)</>}, or their own percentage if they have one, once the bill is settled.
        Royan Hospital referrals and walk-ins earn no rebate.
        {!source && rows.length > 0 && <> This period: {by.doctor ?? 0} from referring doctors, {by.royan ?? 0} from Royan Hospital, {by.self ?? 0} walk-ins.</>}
      </p>
      {data && <Figures items={[["Clients", String(t.clients ?? 0), `${t.services ?? 0} scans and tests`], ["Charged", naira(t.amount), `${naira(t.paid)} paid`],
        ["Doctors' rebate earned", naira(t.rebate), t.rebate_paid ? `${naira(t.rebate_paid)} already paid out` : undefined], ["More when clients pay", naira(t.expected)]]} />}
      {data && <Covers c={data.covers} />}
      <Card><CardContent className="p-0">
        {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Patient</TableHead><TableHead>Scan or test</TableHead><TableHead>Referred by</TableHead>
              <TableHead className="text-right">Price</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Rebate</TableHead>
              {canRemove && <TableHead className="w-24" />}
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={canRemove ? 7 : 6} className="py-10 text-center text-muted-foreground">{brand("No Scancare scans or tests in this period.")}</TableCell></TableRow>
              ) : rows.map((r) => (
                <TableRow key={`${r.kind}-${r.order_id}`}>
                  <TableCell>
                    <div className="text-sm font-medium">{r.patient_name || "—"}</div>
                    <div className="font-mono text-xs text-muted-foreground"><Mrn v={r.mrn} /><CompanyTag code={r.registered_entity}>{(n) => <span className="ml-1.5 rounded bg-primary/10 px-1 font-sans text-[10px] text-primary">{n} reg.</span>}</CompanyTag></div>
                  </TableCell>
                  <TableCell className="text-xs">{r.test_name || r.modality}<div className="text-muted-foreground">{fmtDate(r.ordered_at)}</div></TableCell>
                  <TableCell className="text-xs">
                    {r.referral_source === "doctor" ? <>Dr {r.referrer_name}{r.referrer_facility && <div className="text-muted-foreground">{r.referrer_facility}</div>}</> : brand(SOURCE_LABEL[r.referral_source] ?? "")}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{naira(r.amount)}{!r.bill_id && <div className="text-xs text-amber-700 dark:text-amber-300">not billed yet</div>}</TableCell>
                  <TableCell className="text-right tabular-nums">{naira(r.paid)}</TableCell>
                  <TableCell className="text-right"><Rebate r={r} /></TableCell>
                  {canRemove && <TableCell className="text-right">{!r.rebate_payment_id && <RemoveFromRecordButton short kind={r.kind} id={r.order_id} label={`${r.test_name || r.modality}, ${r.patient_name || r.mrn}`} />}</TableCell>}
                </TableRow>
              ))}
              {rows.length > 0 && (
                <TableRow className="bg-muted/40 font-semibold">
                  <TableCell colSpan={3}>Total ({rows.length})</TableCell>
                  <TableCell className="text-right tabular-nums">{naira(t.amount)}</TableCell>
                  <TableCell className="text-right tabular-nums">{naira(t.paid)}</TableCell>
                  <TableCell className="text-right tabular-nums">{naira(t.total_rebate)}</TableCell>
                  {canRemove && <TableCell />}
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
      <Dialog open={pick} onOpenChange={setPick}>
        <DialogContent><DialogHeader><DialogTitle>Show one referring doctor</DialogTitle></DialogHeader>
          <ReferrerPicker value={null} onChange={(r) => { setDoctor(r); setSource("doctor"); setPick(false); }} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Referring doctors: the list, dues, Mark paid, rate ──────────────────────

const low = (v: unknown) => String(v ?? "").toLowerCase();
const n0 = (v: unknown) => Number(v) || 0;

/** The doctors' dues a search, a filter and a sort leave: every word must be found in the doctor or a client they sent. */
export function filterDues(rows: any[], q: string, show: string, sort: string): any[] {
  const words = low(q).split(/\s+/).filter(Boolean).map((w) => w.replace(/^dr\.?$/, "")).filter(Boolean);
  const out = rows.filter((d) => {
    if (show === "to_pay" && !(n0(d.rebate_to_pay) > 0)) return false;
    if (show === "expected" && !(n0(d.expected) > 0)) return false;
    if (show === "earlier" && !(n0(d.earlier) > 0)) return false;
    if (show === "paid" && !(n0(d.rebate_paid) > 0)) return false;
    if (show === "no_bank" && d.bank_name) return false;
    if (!words.length) return true;
    const hay = [d.name, d.facility, d.bank_name, d.account_name, d.account_number, d.phone,
      ...(d.lines ?? []).map((l: any) => l.patient_name)].map(low).join(" | ");
    return words.every((w) => hay.includes(w));
  });
  if (sort === "to_pay") out.sort((a, b) => n0(b.rebate_to_pay) + n0(b.earlier) - n0(a.rebate_to_pay) - n0(a.earlier));
  if (sort === "clients") out.sort((a, b) => n0(b.clients) - n0(a.clients));
  if (sort === "name") out.sort((a, b) => low(a.name).localeCompare(low(b.name)));
  return out;
}

/** The total row of the doctors shown. */
export function sumDues(rows: any[]) {
  const s = (k: string) => Math.round(rows.reduce((t, d) => t + n0(d[k]), 0) * 100) / 100;
  return { clients: s("clients"), services: s("services"), amount: s("amount"), paid: s("paid"), total_rebate: s("total_rebate"), rebate_to_pay: s("rebate_to_pay"), expected: s("expected") };
}

export function ReferringDoctors() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const canPay = useCanPay(), canRate = useCanSetRates();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(iso(new Date()));
  const [editing, setEditing] = useState<any | null | undefined>(undefined);   // undefined = closed, null = new
  const [paying, setPaying] = useState<any | null>(null);
  const [payForm, setPayForm] = useState({ paid_on: iso(new Date()), paid_from: "bank" as "bank" | "cash", reference: "" });
  const [search, setSearch] = useState("");
  const [rateEdit, setRateEdit] = useState<string | null>(null);
  const [labEdit, setLabEdit] = useState("");

  const dues = useQuery({ queryKey: ["scancare-dues", from, to], queryFn: () => api.hospital.radiology.referrerDues({ date_from: from, date_to: to }) });
  const [show, setShow] = useState("");       // which doctors: active, on the list only, paid a rebate or not
  const doctors = useQuery({ queryKey: ["scancare-referrers", "all", search, show], queryFn: () => api.hospital.radiology.referrers({ search: search || undefined, show: show || undefined, include_inactive: true, limit: 200 }) });
  const payments = useQuery({ queryKey: ["scancare-rebate-payments"], queryFn: () => api.hospital.radiology.rebatePayments() });
  const allDues: any[] = dues.data?.doctors ?? [];
  // Find a doctor in the dues (client, 31 Dec 2026: "Scancare referring doctors need search name"): by the doctor's
  // name, clinic, bank or account number, or the name of a client they sent; narrowed to who is owed, and sorted.
  const [dueQ, setDueQ] = useState("");
  const [dueShow, setDueShow] = useState("");
  const [dueSort, setDueSort] = useState("");
  const dueRows: any[] = filterDues(allDues, dueQ, dueShow, dueSort);
  const narrowed = dueRows.length !== allDues.length;
  const t = narrowed ? sumDues(dueRows) : (dues.data?.totals ?? {});
  const list: any[] = doctors.data?.referrers ?? [];
  const rate = dues.data?.rate_percent ?? 5;
  const labRate = dues.data?.lab_rate_percent;
  const howMany = Number(doctors.data?.count ?? list.length);

  const pay = useMutation({
    mutationFn: () => api.hospital.radiology.payReferrer(paying.referrer_id, { date_from: from, date_to: to, ...payForm, reference: payForm.reference.trim() || undefined }),
    onSuccess: (r: any) => {
      toast({ title: `Paid ${naira(r.payment?.amount)} to Dr ${paying.name}`, description: r.journal_number ? brand(`Draft journal ${r.journal_number} is in Scancare Books to post.`) : undefined });
      setPaying(null);
      void qc.invalidateQueries({ queryKey: ["scancare-dues"] });
      void qc.invalidateQueries({ queryKey: ["scancare-referrals"] });
      void qc.invalidateQueries({ queryKey: ["scancare-rebate-payments"] });
      void qc.invalidateQueries({ queryKey: ["scancare-referrers"] });
    },
    onError: (e: any) => toast({ title: "Could not record the payment", description: e?.message, variant: "destructive" }),
  });
  const setRate = useMutation({
    mutationFn: (v: number) => api.hospital.radiology.setRebateRate(v, labEdit.trim() ? Number(labEdit) : null),
    onSuccess: () => { setRateEdit(null); toast({ title: "Rebate rate saved" }); void qc.invalidateQueries({ queryKey: ["scancare-dues"] }); void qc.invalidateQueries({ queryKey: ["scancare-referrals"] }); },
    onError: (e: any) => toast({ title: "Could not save the rate", description: e?.message, variant: "destructive" }),
  });
  // the lab rebate on or off in one press (client, 2 Jan 2027): off = 0% on lab tests, on = the same as scans
  const labOn = labRate == null || Number(labRate) > 0;
  const setLab = useMutation({
    mutationFn: (on: boolean) => api.hospital.radiology.setRebateRate(Number(rate), on ? null : 0),
    onSuccess: (_r, on) => { toast({ title: on ? "Lab tests earn a rebate again" : "Lab tests no longer earn a rebate", description: "Rebates already paid do not change." });
      void qc.invalidateQueries({ queryKey: ["scancare-dues"] }); void qc.invalidateQueries({ queryKey: ["scancare-referrals"] }); },
    onError: (e: any) => toast({ title: "Could not change the lab rebate", description: e?.message, variant: "destructive" }),
  });
  const { letterheadOf, running } = useIdentity();
  const DUE_COLS: [string, string][] = [["name", "Doctor"], ["facility", "Facility"], ["bank_name", "Bank"], ["account_name", "Account name"], ["account_number", "Account number"],
    ["clients", "Clients"], ["services", "Scans and tests"], ["total_rebate", "Total rebate"], ["rebate_paid", "Paid to the doctor"], ["rebate_to_pay", "To pay now"],
    ["expected", "When clients pay"], ["earlier", "Unpaid from before"]];
  const printDues = () => {
    const body = dueRows.map((d) => DUE_COLS.map(([k]) => (typeof d[k] === "number" && k !== "account_number" ? d[k] : d[k] ?? "")));
    const total = totalsRow(DUE_COLS.map(([, l]) => l), body);
    printDocument({
      title: `Referring doctor dues, ${fmtDate(from)} to ${fmtDate(to)}`, kind: brand("Scancare"), letterhead: letterheadOf(running("imaging")), landscape: true,
      subtitle: `${rate}% on scans, ${labRate ?? rate}% on lab tests${narrowed ? ` · ${dueRows.length} of ${allDues.length} doctors` : ""}`,
      blocks: [
        { kind: "kpis", items: [{ label: "Clients referred", value: String(t.clients ?? 0), sub: `${t.services ?? 0} scans and tests` }, { label: "Total rebate", value: naira(t.total_rebate) },
          { label: "To pay now", value: naira(t.rebate_to_pay) }, { label: "When clients pay", value: naira(t.expected) }] },
        { kind: "note", text: coversText(dues.data?.covers) },
        { kind: "table", columns: DUE_COLS.map(([, l]) => l), rows: total ? [...body, total] : body, total: !!total },
      ],
    });
  };
  const toggleActive = useMutation({
    mutationFn: (r: any) => api.hospital.radiology.updateReferrer(r.id, { is_active: !r.is_active }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["scancare-referrers"] }),
  });

  const [open, setOpen] = useState<number | null>(null);      // the doctor whose clients are listed

  return (
    <div className="space-y-5">
      <Dialog open={rateEdit !== null} onOpenChange={(o) => { if (!o) setRateEdit(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle>Referring doctors' rebate</DialogTitle>
            <DialogDescription>The share of what a client pays that goes to the doctor who sent them. Rebates already paid do not change.</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <RatePick label="On scans" value={rateEdit ?? ""} onChange={setRateEdit} choices={[{ v: "0", label: "0%" }, { v: "2", label: "2%" }, { v: "5", label: "5%" }]} />
            <RatePick label="On lab tests" value={labEdit} onChange={setLabEdit} hint="0%: lab tests earn no rebate."
              choices={[{ v: "", label: "Same as scans" }, { v: "0", label: "0%" }, { v: "2", label: "2%" }, { v: "5", label: "5%" }]} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRateEdit(null)}>Cancel</Button>
            <Button disabled={setRate.isPending || rateEdit === "" || Number(rateEdit) < 0 || Number(rateEdit) > 100 || Number(labEdit || 0) > 100} onClick={() => setRate.mutate(Number(rateEdit))}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {dues.data && <Figures items={[["Clients referred", String(t.clients ?? 0), `${t.services ?? 0} scans and tests`], ["Total rebate", naira(t.total_rebate), "their share of what clients are charged"],
        ["To pay now", naira(t.rebate_to_pay), "their clients have paid"], ["When clients pay", naira(t.expected), "bills still open"]]} />}
      {dues.data && <Covers c={dues.data.covers} />}
      {/* Dues for the period */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base"><Banknote className="h-4 w-4 text-primary" /> Referring doctor dues</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                Each doctor earns <b>{rate}%</b> on scans and <b>{labRate ?? rate}%</b> on lab tests of what their clients pay at {brand("Scancare")}, once each bill is settled. A doctor with their own percentage earns that instead. Press a doctor to see every client behind the figure.
              </p>
            </div>
            <div className="flex items-end gap-2">
              {canRate && dues.data && (
                <label className="flex h-9 items-center gap-2 rounded-md border px-3 text-sm" data-tour-id="scancare-lab-rebate">
                  <Switch checked={labOn} disabled={setLab.isPending} onCheckedChange={(on) => setLab.mutate(on)} aria-label="Lab tests earn a rebate" />
                  Lab tests earn a rebate
                </label>
              )}
              {canRate && <Button variant="outline" className="h-9 gap-1.5" data-tour-id="scancare-rebate-rates" onClick={() => { setRateEdit(String(rate)); setLabEdit(labRate != null ? String(labRate) : ""); }}><Pencil className="h-4 w-4" /> Rebate: {rate}% scans, {labRate ?? rate}% lab</Button>}
              <Period from={from} to={to} onFrom={setFrom} onTo={setTo} />
              <Button size="sm" variant="outline" disabled={!dueRows.length} onClick={printDues}><Printer className="mr-1.5 h-4 w-4" /> Print</Button>
              <CsvButton filename={`scancare-doctor-dues-${from}-to-${to}`} rows={dueRows} columns={[
                { key: "name", label: "Doctor" }, { key: "facility", label: "Facility" }, { key: "bank_name", label: "Bank" },
                { key: "account_name", label: "Account name" }, { key: "account_number", label: "Account number" }, { key: "clients", label: "Clients" }, { key: "services", label: "Scans and tests" },
                { key: "scan_amount", label: "Radiology amount" }, { key: "scan_paid", label: "Radiology paid" }, { key: "lab_amount", label: "Laboratory amount" },
                { key: "lab_paid", label: "Laboratory paid" }, { key: "total_rebate", label: "Total rebate" }, { key: "rebate_paid", label: "Paid to the doctor" }, { key: "rebate_to_pay", label: "To pay now" },
                { key: "expected", label: "When clients pay" }, { key: "earlier", label: "Unpaid from before" }]} />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2" data-tour-id="scancare-dues-search">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="h-9 w-72 pl-8" placeholder="Search doctor, clinic, bank or a client…" value={dueQ} onChange={(e) => setDueQ(e.target.value)} aria-label="Search the doctors' dues" />
              {dueQ && <button type="button" className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground" onClick={() => setDueQ("")} aria-label="Clear the search"><X className="h-4 w-4" /></button>}
            </div>
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={dueShow} onChange={(e) => setDueShow(e.target.value)} aria-label="Which doctors">
              <option value="">All doctors</option>
              <option value="to_pay">To pay now</option>
              <option value="expected">Waiting for clients to pay</option>
              <option value="earlier">Unpaid from before</option>
              <option value="paid">Paid out already</option>
              <option value="no_bank">No bank details</option>
            </select>
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={dueSort} onChange={(e) => setDueSort(e.target.value)} aria-label="Sort by">
              <option value="">Sort: as listed</option>
              <option value="to_pay">Most to pay first</option>
              <option value="clients">Most clients first</option>
              <option value="name">By name, A to Z</option>
            </select>
            {narrowed && (
              <span className="text-xs text-muted-foreground">
                {dueRows.length} of {allDues.length} doctors{" "}
                <button type="button" className="text-primary hover:underline" onClick={() => { setDueQ(""); setDueShow(""); }}>Show all</button>
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {dues.isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Doctor</TableHead><TableHead className="text-right">Clients</TableHead><TableHead className="text-right">Charged</TableHead>
                <TableHead className="text-right">Clients paid</TableHead><TableHead className="text-right">Total rebate</TableHead>
                <TableHead className="text-right">To pay now</TableHead><TableHead className="text-right">When clients pay</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {dueRows.length === 0 ? (
                  <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">{allDues.length && narrowed ? "No doctor matches. Change the search or the filter, or press Show all." : "No referrals from outside doctors in this period."}</TableCell></TableRow>
                ) : dueRows.map((d) => (
                  <Fragment key={d.referrer_id}>
                    <TableRow>
                      <TableCell>
                        <button type="button" className="flex items-start gap-1.5 text-left" aria-expanded={open === d.referrer_id} onClick={() => setOpen(open === d.referrer_id ? null : d.referrer_id)}>
                          {open === d.referrer_id ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />}
                          <span><span className="text-sm font-medium hover:underline">Dr {d.name}</span>{d.rebate_percent != null && <Badge variant="outline" className="ml-1.5 text-xs">{Number(d.rebate_percent)}%</Badge>}<span className="block text-xs text-muted-foreground">{d.facility}</span>
                            <span className="block text-xs">{d.bank_name ? <span className="text-muted-foreground">{d.bank_name} · {d.account_number}</span> : <span className="text-amber-700 dark:text-amber-300">no bank details</span>}</span></span>
                        </button>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{d.clients}<div className="text-xs text-muted-foreground">{d.services} scan{d.services === 1 ? "" : "s"} and tests</div></TableCell>
                      <TableCell className="text-right tabular-nums">{naira(d.amount)}{d.lab_amount > 0 && <div className="text-xs text-muted-foreground">lab {naira(d.lab_amount)}</div>}</TableCell>
                      <TableCell className="text-right tabular-nums">{naira(d.paid)}</TableCell>
                      <TableCell className="text-right tabular-nums">{naira(d.total_rebate)}{d.rebate_paid > 0 && <div className="text-xs text-emerald-700 dark:text-emerald-300">{naira(d.rebate_paid)} paid out</div>}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{naira(d.rebate_to_pay)}
                        {d.rebate_to_pay > 0 && <div className="text-xs font-normal text-muted-foreground">on {naira(d.rebate_on)}, {d.clients_settled} client{d.clients_settled === 1 ? "" : "s"}</div>}
                        {d.earlier > 0 && <button type="button" className="block w-full text-right text-xs font-normal text-amber-700 hover:underline dark:text-amber-300" onClick={() => setFrom(String(d.earlier_from).slice(0, 10))}>and {naira(d.earlier)} from before</button>}</TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">{d.expected ? naira(d.expected) : "—"}</TableCell>
                      <TableCell className="w-[1%] text-right">
                        {canPay && d.rebate_to_pay > 0 && (
                          <Button size="sm" className="h-8 gap-1 px-2 text-xs" onClick={() => { setPayForm({ paid_on: iso(new Date()), paid_from: "bank", reference: "" }); setPaying(d); }}>
                            <Banknote className="h-3.5 w-3.5" /> Mark paid
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                    {open === d.referrer_id && (
                      <TableRow className="hover:bg-transparent"><TableCell colSpan={8} className="bg-muted/30 p-3">
                        {(d.lines ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No clients in these dates. The unpaid amount is from before.</p> : (
                          <table className="w-full text-sm">
                            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-medium">Client</th><th className="font-medium">Scan or test</th><th className="font-medium">Date</th><th className="text-right font-medium">Price</th><th className="text-right font-medium">Paid</th><th className="text-right font-medium">Rebate</th></tr></thead>
                            <tbody>{d.lines.map((l: any) => (
                              <tr key={`${l.kind}-${l.order_id}`} className="border-t align-top">
                                <td className="py-1.5 font-medium">{l.patient_name || "—"}</td><td>{l.test_name || l.modality}</td><td className="whitespace-nowrap">{fmtDate(l.ordered_at)}</td>
                                <td className="text-right tabular-nums">{naira(l.amount)}</td><td className="text-right tabular-nums">{naira(l.paid)}</td><td className="text-right"><Rebate r={l} /></td>
                              </tr>
                            ))}</tbody>
                          </table>
                        )}
                      </TableCell></TableRow>
                    )}
                  </Fragment>
                ))}
                {dueRows.length > 1 && (
                  <TableRow className="bg-muted/40 font-semibold">
                    <TableCell>{narrowed ? `Total of these ${dueRows.length}` : "Total"}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.clients}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(t.amount)}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(t.paid)}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(t.total_rebate)}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(t.rebate_to_pay)}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(t.expected)}</TableCell>
                    <TableCell />
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* The doctors */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base"><Stethoscope className="h-4 w-4 text-primary" /> Referring doctors ({howMany.toLocaleString()})</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <select className="h-9 rounded-md border bg-background px-2 text-sm" value={show} onChange={(e) => setShow(e.target.value)} aria-label="Which doctors">
                <option value="">Every doctor</option><option value="active">Sent a client in the last year</option><option value="never">On the list, no client yet</option>
                <option value="paid">Paid a rebate before</option><option value="unpaid">Sent clients, never paid</option>
              </select>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input className="h-9 w-56 pl-8" placeholder="Search doctor or clinic…" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              {canRate && (
                <CsvImportButton label="Load from a file" title="Referring doctors from a file" required={["name"]} per={800}
                  columns={["name", "facility", "phone", "email", "bank_name", "account_name", "account_number"]}
                  about="New doctors are added with their phone and bank details. A doctor already on the list only has empty details filled in, so nothing typed here changes."
                  save={(rows) => api.hospital.radiology.importReferrers(rows)} words={{ added: "added", filled: "completed", unchanged: "already complete" }}
                  onDone={() => void qc.invalidateQueries({ queryKey: ["scancare-referrers"] })} />
              )}
              <Button size="sm" className="h-9 gap-1.5" onClick={() => setEditing(null)}><Plus className="h-4 w-4" /> Add doctor</Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Doctor</TableHead><TableHead>Phone</TableHead><TableHead>Bank details</TableHead>
              <TableHead className="text-right">Share</TableHead><TableHead className="text-right">Clients sent</TableHead><TableHead className="text-right">Rebates paid</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {list.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">{search || show ? "No doctor or clinic matches." : <>No referring doctors yet. Add the first with <b>Add doctor</b>.</>}</TableCell></TableRow>
              ) : list.map((r) => (
                <TableRow key={r.id} className={cn(!r.is_active && "opacity-60")}>
                  <TableCell><div className="text-sm font-medium">Dr {r.name}{!r.is_active && <Badge variant="outline" className="ml-1.5 text-[10px]">inactive</Badge>}</div><div className="text-xs text-muted-foreground">{r.facility}</div></TableCell>
                  <TableCell className="text-xs">{r.phone || "—"}{r.email && <div className="text-muted-foreground">{r.email}</div>}</TableCell>
                  <TableCell className="text-xs">{r.bank_name || <span className="text-amber-700 dark:text-amber-300">not given</span>}{r.account_number && <div className="font-mono text-muted-foreground">{r.account_number}{r.account_name ? ` · ${r.account_name}` : ""}</div>}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.rebate_percent != null ? <b>{Number(r.rebate_percent)}%</b> : <span className="text-muted-foreground">{rate}%</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.referrals}{r.last_referral && <div className="text-[11px] text-muted-foreground">last {fmtDate(r.last_referral)}</div>}</TableCell>
                  <TableCell className="text-right tabular-nums">{naira(r.rebates_paid)}</TableCell>
                  <TableCell className="w-[1%] whitespace-nowrap text-right">
                    <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => setEditing(r)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => toggleActive.mutate(r)}>{r.is_active ? "Deactivate" : "Reactivate"}</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {howMany > list.length && <p className="border-t px-4 py-2 text-center text-sm text-muted-foreground">Showing {list.length} of {howMany.toLocaleString()}. Search for a doctor or clinic to find the others.</p>}
        </CardContent>
      </Card>

      {/* Payments made */}
      {(payments.data?.payments ?? []).length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Rebates paid</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Paid on</TableHead><TableHead>Doctor</TableHead><TableHead>Period</TableHead><TableHead className="text-right">Clients</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Reference</TableHead><TableHead>Journal</TableHead></TableRow></TableHeader>
              <TableBody>
                {(payments.data?.payments ?? []).map((p: any) => (
                  <TableRow key={p.id}>
                    <TableCell className="text-xs">{fmtDate(p.paid_on)}</TableCell>
                    <TableCell className="text-sm">Dr {p.referrer_name}<div className="text-xs text-muted-foreground">{p.facility}</div></TableCell>
                    <TableCell className="text-xs">{fmtDate(p.date_from)} – {fmtDate(p.date_to)}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.orders}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{naira(p.amount)}</TableCell>
                    <TableCell className="text-xs">{p.reference || "—"} · {p.paid_from}</TableCell>
                    <TableCell className="font-mono text-xs">{p.journal_number || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <ReferrerDialog open={editing !== undefined} referrer={editing ?? null} onClose={() => setEditing(undefined)} />

      <Dialog open={!!paying} onOpenChange={(o) => { if (!o) setPaying(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Pay Dr {paying?.name}</DialogTitle>
            <DialogDescription>
              {naira(paying?.rebate_to_pay)} for {paying?.clients_settled} client{paying?.clients_settled === 1 ? "" : "s"} who have paid, {fmtDate(from)} – {fmtDate(to)}.
              Those referrals are marked paid, and a draft journal (Referral Rebates / {payForm.paid_from === "bank" ? "Bank" : "Cash"}) goes to {brand("Scancare Books")} to post.
            </DialogDescription>
          </DialogHeader>
          {paying && (
            <div className="space-y-3">
              <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                {paying.bank_name ? <>{paying.bank_name} · <span className="font-mono">{paying.account_number}</span>{paying.account_name ? ` · ${paying.account_name}` : ""}</>
                  : <span className="text-amber-700 dark:text-amber-300">No bank details on file. Add them under Referring doctors.</span>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Paid on</Label><Input type="date" value={payForm.paid_on} onChange={(e) => setPayForm({ ...payForm, paid_on: e.target.value })} /></div>
                <div className="space-y-1"><Label className="text-xs">Paid from</Label>
                  <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={payForm.paid_from} onChange={(e) => setPayForm({ ...payForm, paid_from: e.target.value as "bank" | "cash" })}>
                    <option value="bank">Bank transfer</option><option value="cash">Cash</option>
                  </select></div>
                <div className="col-span-2 space-y-1"><Label className="text-xs">Transfer reference</Label><Input value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} /></div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPaying(null)}>Cancel</Button>
            <Button disabled={pay.isPending} onClick={() => pay.mutate()}>{pay.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Mark {naira(paying?.rebate_to_pay)} paid</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
