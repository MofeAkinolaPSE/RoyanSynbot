import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, CsvButton, DateRange, Empty, ErrorNote, Loading, Section, Stat } from "@/components/books/kit";
import { api } from "@/lib/api-client";
import { Dict, fmtDate, naira, num, today } from "@/lib/books-api";
import { cn } from "@/lib/utils";

export type UsePick = { patient_id: number; lab_order_id?: number | null; service?: string | null; patient_name: string; mrn?: string | null };
const keyOf = (r: Dict) => `${r.patient_id}:${r.lab_order_id ?? r.service ?? ""}`;
const monthsAgo = (n: number) => { const d = new Date(); d.setMonth(d.getMonth() - n); return d.toISOString().slice(0, 10); };
const monthName = (m: string) => new Date(`${m}-01T12:00:00`).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
/** Whole items as they are, part of a kit with its decimals. */
const qty = (v: unknown) => num(v as any, Number.isInteger(Number(v ?? 0)) ? 0 : 2);

function useDebounced(text: string) {
  const [v, setV] = useState("");
  useEffect(() => { const t = setTimeout(() => setV(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  return v;
}

/** Patients a store item was used for, picked instead of typed (the lab, 12 Dec 2026). In the lab, the patients whose
 *  tests use this item come first. */
export function UsedForPicker({ dept, item, picked, onChange }: { dept: string; item: string; picked: UsePick[]; onChange: (p: UsePick[]) => void }) {
  const [text, setText] = useState("");
  const search = useDebounced(text);
  const { data, isLoading, error } = useQuery<Dict>({
    queryKey: ["stores", "use-candidates", dept, item, search],
    queryFn: () => api.hospital.stores.get(`/inventory/departments/${dept}/use-candidates`, { item, search }),
  });
  const rows: Dict[] = data?.rows ?? [];
  const on = new Set(picked.map(keyOf));
  const toggle = (r: Dict) => onChange(on.has(keyOf(r)) ? picked.filter((p) => keyOf(p) !== keyOf(r))
    : [...picked, { patient_id: r.patient_id, lab_order_id: r.lab_order_id, service: r.service, patient_name: r.patient_name, mrn: r.mrn }]);
  return (
    <div className="space-y-1.5">
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {picked.map((p) => (
            <button key={keyOf(p)} type="button" title="Remove" onClick={() => toggle(p)} className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs">{p.patient_name} ×</button>
          ))}
        </div>
      )}
      <div className="relative">
        <Search className="absolute left-2.5 top-3 h-3.5 w-3.5 text-muted-foreground" />
        <Input className="pl-8" placeholder="Patient name, number or test" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="max-h-56 divide-y overflow-y-auto rounded-md border">
        {isLoading && <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>}
        {!!error && <p className="px-3 py-3 text-xs text-destructive">Could not load the patients. Type the reason below instead.</p>}
        {!isLoading && !error && rows.length === 0 && <p className="px-3 py-3 text-xs text-muted-foreground">{search ? "No patient found." : "No recent patients. Search by name."}</p>}
        {rows.map((r) => (
          <label key={keyOf(r)} className={cn("flex cursor-pointer items-start gap-2 px-3 py-2 text-sm hover:bg-muted/50", r.used && "opacity-60")}>
            <input type="checkbox" className="mt-1" checked={on.has(keyOf(r))} disabled={!!r.used} onChange={() => toggle(r)} />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{r.patient_name}</span> <span className="text-xs text-muted-foreground"><Mrn v={r.mrn} /></span>
              <span className="block text-xs text-muted-foreground">{[r.service, r.at ? fmtDate(r.at) : null, r.used ? "already recorded" : null].filter(Boolean).join(", ")}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

const ServiceCell = ({ r }: { r: Dict }) => (
  <>{r.service ?? <span className="text-muted-foreground">not recorded</span>}
    {r.status === "none_left" && <Badge variant="outline" className="ml-1.5 border-red-400/50 text-red-600">none on the shelf</Badge>}</>
);
const PatientCell = ({ r }: { r: Dict }) => r.mrn
  ? <Link className="text-primary hover:underline" to={`/hospital/patients/${encodeURIComponent(r.mrn)}`}>{r.patient_name}</Link>
  : <>{r.patient_name ?? "not recorded"}</>;

/** "Used for" in an item's panel: the patients it went to, newest first. */
export function ItemUses({ dept, item }: { dept: string; item: string }) {
  const { data, isLoading, error } = useQuery<Dict>({
    queryKey: ["stores", "uses", dept, item],
    queryFn: () => api.hospital.stores.get(`/inventory/departments/${dept}/uses`, { item, date_from: monthsAgo(12), date_to: today() }),
  });
  if (isLoading) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const rows: Dict[] = data?.rows ?? [];
  if (!rows.length) return <Empty>Not used for a patient in the last 12 months.</Empty>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">Last 12 months: {qty(data?.total?.quantity)} used for {num(data?.total?.patients)} patients.{rows.length < Number(data?.total?.uses) ? ` The latest ${rows.length} are shown.` : ""}</p>
      <Table>
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Patient</TableHead><TableHead>{dept === "LAB" ? "Test" : "Service"}</TableHead><TableHead className="text-right">Qty</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map((r, i) => (
          <TableRow key={i}>
            <TableCell className="whitespace-nowrap text-xs">{fmtDate(r.at)}</TableCell>
            <TableCell className="text-sm"><PatientCell r={r} /></TableCell>
            <TableCell className="text-xs"><ServiceCell r={r} /></TableCell>
            <TableCell className="text-right">{qty(r.quantity)}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table>
    </div>
  );
}

/** The store's report: which item was used, for whom, for which test, on which day - and what it cost. */
export function StoreUsesReport({ dept, label }: { dept: string; label: string }) {
  const [range, setRange] = useState<{ from: string; to: string }>({ from: monthsAgo(1), to: today() });
  const [item, setItem] = useState("");
  const [text, setText] = useState("");
  const search = useDebounced(text);
  const service = dept === "LAB" ? "Test" : "Service";
  const { data, isLoading, error } = useQuery<Dict>({
    queryKey: ["stores", "uses", dept, item, search, range],
    queryFn: () => api.hospital.stores.get(`/inventory/departments/${dept}/uses`, { item, search, date_from: range.from, date_to: range.to }),
  });
  const rows: Dict[] = data?.rows ?? [], byItem: Dict[] = data?.by_item ?? [], byTest: Dict[] = data?.by_test ?? [], byMonth: Dict[] = data?.by_month ?? [];
  const top = useMemo(() => Math.max(1, ...byMonth.map((m) => Number(m.quantity))), [byMonth]);
  const t: Dict = data?.total ?? {};
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <DateRange from={range.from} to={range.to} onChange={(f, to) => setRange({ from: f ?? monthsAgo(1), to })} />
        <Input className="h-9 w-full sm:w-64" placeholder="Patient, number, test or item" value={text} onChange={(e) => setText(e.target.value)} />
        {item && <button type="button" className="h-9 rounded-full border border-primary/40 bg-primary/10 px-3 text-xs" onClick={() => setItem("")}>{item} ×</button>}
      </div>
      {isLoading && <Loading label="Reading what was used…" />}<ErrorNote error={error} />
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Items used" value={qty(t.quantity)} sub={`${num(t.uses)} times`} />
            <Stat label="Patients" value={num(t.patients)} />
            <Stat label="Cost of what was used" value={<Amount value={t.cost} bold />} sub="uses in Hope are at today's unit cost" />
            <Stat label="Used with none on the shelf" value={num(t.none_left)} tone={Number(t.none_left) ? "bad" : undefined}
              sub={Number(t.none_left) ? "receive what is missing, or count the item" : "every use came off the shelf"} />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <Section title="By item" actions={<CsvButton filename={`${dept.toLowerCase()}-used-by-item.csv`} rows={byItem} />}>
              {byItem.length === 0 ? <Empty>Nothing was used in this period.</Empty> : (
                <Table>
                  <TableHeader><TableRow><TableHead>Item</TableHead><TableHead className="text-right">Used</TableHead><TableHead className="text-right">Patients</TableHead><TableHead className="text-right">Cost</TableHead><TableHead className="text-right">Left</TableHead></TableRow></TableHeader>
                  <TableBody>{byItem.map((r) => (
                    <TableRow key={r.item_name}>
                      <TableCell className="text-sm font-medium"><button type="button" title="Show only this item" className="text-left hover:underline" onClick={() => setItem(r.item_name)}>{r.item_name}</button></TableCell>
                      <TableCell className="text-right">{qty(r.quantity)}</TableCell><TableCell className="text-right">{num(r.patients)}</TableCell>
                      <TableCell className="text-right"><Amount value={r.cost} blankZero /></TableCell><TableCell className="text-right">{r.left == null ? "-" : qty(r.left)}</TableCell>
                    </TableRow>
                  ))}</TableBody>
                </Table>
              )}
            </Section>
            <Section title={`By ${service.toLowerCase()}`} actions={<CsvButton filename={`${dept.toLowerCase()}-used-by-${service.toLowerCase()}.csv`} rows={byTest} />}>
              {byTest.length === 0 ? <Empty>Nothing was used in this period.</Empty> : (
                <Table>
                  <TableHeader><TableRow><TableHead>{service}</TableHead><TableHead className="text-right">Items used</TableHead><TableHead className="text-right">Patients</TableHead><TableHead className="text-right">Cost</TableHead></TableRow></TableHeader>
                  <TableBody>{byTest.map((r, i) => (
                    <TableRow key={i}><TableCell className="text-sm">{r.service ?? "not recorded"}</TableCell><TableCell className="text-right">{qty(r.quantity)}</TableCell><TableCell className="text-right">{num(r.patients)}</TableCell><TableCell className="text-right"><Amount value={r.cost} blankZero /></TableCell></TableRow>
                  ))}</TableBody>
                </Table>
              )}
            </Section>
          </div>
          {byMonth.length > 1 && (
            <Section title="Month by month">
              <div className="space-y-1.5">{byMonth.slice(-24).map((m) => (
                <div key={m.month} className="flex items-center gap-3 text-xs">
                  <span className="w-16 shrink-0 text-muted-foreground">{monthName(m.month)}</span>
                  <span className="h-2.5 rounded-sm bg-primary" style={{ width: `${(Number(m.quantity) / top) * 60}%` }} />
                  <span className="whitespace-nowrap tabular-nums">{qty(m.quantity)} used, {naira(m.cost)}</span>
                </div>
              ))}</div>
            </Section>
          )}
          <Section title={`Every use (${num(t.uses)})`} actions={<CsvButton filename={`${dept.toLowerCase()}-items-used.csv`} rows={rows} />}>
            {rows.length < Number(t.uses) && <p className="mb-2 text-xs text-muted-foreground">The latest {num(rows.length)} are listed. Choose an item or fewer days to see the rest; the totals above count all of them.</p>}
            {rows.length === 0 ? <Empty>Nothing from the {label} store was used for a patient in this period.</Empty> : (
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Date</TableHead><TableHead>Item</TableHead><TableHead className="text-right">Qty</TableHead><TableHead>Patient</TableHead><TableHead>{service}</TableHead>
                  <TableHead className="text-right">Cost</TableHead><TableHead className="text-right">Charged</TableHead><TableHead>Recorded</TableHead>
                </TableRow></TableHeader>
                <TableBody>{rows.map((r, i) => (
                  <TableRow key={i}>
                    <TableCell className="whitespace-nowrap text-xs">{fmtDate(r.at)}</TableCell>
                    <TableCell className="text-sm">{r.item_name}{r.batch_number && <span className="block text-xs text-muted-foreground">batch {r.batch_number}</span>}</TableCell>
                    <TableCell className="text-right">{qty(r.quantity)}</TableCell>
                    <TableCell className="text-sm"><PatientCell r={r} />{r.mrn && <span className="block text-xs text-muted-foreground"><Mrn v={r.mrn} /></span>}</TableCell>
                    <TableCell className="text-sm"><ServiceCell r={r} /></TableCell>
                    <TableCell className="text-right"><Amount value={r.cost} blankZero /></TableCell>
                    <TableCell className="text-right">{r.charged != null ? <><Amount value={r.charged} />{r.bill_number && <span className="block text-xs text-muted-foreground">{r.bill_number}</span>}</> : "-"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.hope ? "in Hope" : r.automatic ? "with the result" : `by ${r.by ?? "staff"}`}{r.journal_number && <span className="block">journal {r.journal_number}</span>}</TableCell>
                  </TableRow>
                ))}</TableBody>
              </Table>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
