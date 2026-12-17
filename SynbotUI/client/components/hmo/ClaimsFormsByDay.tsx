/**
 * Claims forms by day (client, 16 Dec 2026): every HMO visit's claims form for a day or a range of days, who has signed
 * it, and one button to print them all - or the ones ticked. One patient's older forms are under Claims history.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FileText, Loader2, Minus, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { naira } from "@/components/billing/billing-shared";
import { api } from "@/lib/api-client";

const lagosDay = (back = 0) => new Date(Date.now() - back * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
const PRINT_MAX = 150;

export function ClaimsFormsByDay() {
  const [from, setFrom] = useState(lagosDay());
  const [to, setTo] = useState(lagosDay());
  const [hmo, setHmo] = useState("");
  const [state, setState] = useState<"all" | "signed" | "unsigned">("all");
  const [find, setFind] = useState("");
  const [ticks, setTicks] = useState<Record<number, boolean>>({});   // ticked by hand; otherwise every visit with a bill prints
  const { data, isLoading, error } = useQuery({
    queryKey: ["hmo-claims-forms", from, to],
    queryFn: () => api.hospital.coverage.hmoClaimsForms(from, to),
    enabled: !!from && !!to && from <= to,
    refetchInterval: 30_000,
  });
  useEffect(() => setTicks({}), [from, to]);
  const isOn = (f: any): boolean => ticks[f.encounter_id] ?? !!f.bills;
  const all: any[] = data?.forms ?? [];
  const hmos = useMemo(() => Array.from(new Set(all.map((f) => f.hmo_name as string))).sort(), [all]);
  const term = find.trim().toLowerCase();
  const shown = all.filter((f) => (!hmo || f.hmo_name === hmo)
    && (state === "all" || (state === "signed") === !!f.claim_signed_at)
    && (!term || `${f.patient_name} ${f.mrn} ${f.card ?? ""}`.toLowerCase().includes(term)));
  const picked = shown.filter(isOn);
  const toggle = (ids: number[], on: boolean) => setTicks((s) => ({ ...s, ...Object.fromEntries(ids.map((i) => [i, on])) }));
  const day = (back: number) => { setFrom(lagosDay(back)); setTo(lagosDay(back)); };
  const status = (f: any) => (f.hmo_verified_at ? <span className="whitespace-nowrap rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950/40 dark:text-green-300">Confirmed</span>
    : f.claim_signed_at ? <span className="whitespace-nowrap rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800 dark:bg-blue-950/40 dark:text-blue-300">Complete, to confirm</span>
      : <span className="whitespace-nowrap text-xs text-amber-700">{f.to_post > 0 ? "At the pharmacy" : "Patient to sign"}</span>);
  const mark = (v: any) => (v ? <Check className="h-4 w-4 text-green-700" aria-label="Yes" /> : <Minus className="h-4 w-4 text-muted-foreground" aria-label="Not yet" />);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-1.5">
          <Button size="sm" variant={from === to && from === lagosDay() ? "default" : "outline"} onClick={() => day(0)}>Today</Button>
          <Button size="sm" variant={from === to && from === lagosDay(1) ? "default" : "outline"} onClick={() => day(1)}>Yesterday</Button>
        </div>
        <label className="space-y-1 text-xs text-muted-foreground">From<Input type="date" className="h-9 w-40" value={from} max={lagosDay()}
          onChange={(e) => { const v = e.target.value; setFrom(v); if (v > to || from === to) setTo(v); }} /></label>
        <label className="space-y-1 text-xs text-muted-foreground">To<Input type="date" className="h-9 w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="space-y-1 text-xs text-muted-foreground">HMO
          <select className="block h-9 max-w-[220px] rounded-md border bg-background px-2 text-sm text-foreground" value={hmo} onChange={(e) => setHmo(e.target.value)}>
            <option value="">All HMOs</option>{hmos.map((h) => <option key={h}>{h}</option>)}
          </select></label>
        <label className="space-y-1 text-xs text-muted-foreground">Patient signed
          <select className="block h-9 rounded-md border bg-background px-2 text-sm text-foreground" value={state} onChange={(e) => setState(e.target.value as any)}>
            <option value="all">Signed and not</option><option value="signed">Signed</option><option value="unsigned">Not signed</option>
          </select></label>
        <Input className="h-9 w-52" placeholder="Name, MRN or card number" value={find} onChange={(e) => setFind(e.target.value)} />
        <Button className="ml-auto gap-1.5" disabled={!picked.length || picked.length > PRINT_MAX}
          onClick={() => window.open(`#/hospital/hmo/claims-print?visits=${picked.map((f) => f.encounter_id).join(",")}`, "_blank")}>
          <Printer className="h-4 w-4" /> Print {picked.length} form{picked.length === 1 ? "" : "s"}
        </Button>
      </div>
      {picked.length > PRINT_MAX && <p className="text-sm text-amber-700">Print up to {PRINT_MAX} at a time: choose one HMO or fewer days.</p>}
      <Card><CardContent className="overflow-x-auto p-0">
        {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : error ? (
          <p className="p-8 text-center text-sm text-red-600">{(error as any)?.message ?? "The claims forms could not be loaded."}</p>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-10"><input type="checkbox" aria-label="Tick all" checked={shown.length > 0 && picked.length === shown.length}
                onChange={(e) => toggle(shown.map((f) => f.encounter_id), e.target.checked)} /></TableHead>
              <TableHead>Attended</TableHead><TableHead>Patient</TableHead><TableHead>HMO · card</TableHead><TableHead>Bill</TableHead>
              <TableHead className="text-right">HMO share</TableHead><TableHead>Claims form</TableHead><TableHead>Pharmacist confirmed</TableHead><TableHead>HMO checked</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {shown.length === 0 && <TableRow><TableCell colSpan={10} className="py-10 text-center text-muted-foreground">
                {all.length ? "No claims form matches." : "No HMO patients were seen here on these days. Visits before the system went live are under Claims history."}</TableCell></TableRow>}
              {shown.map((f) => (
                <TableRow key={f.encounter_id}>
                  <TableCell><input type="checkbox" aria-label={`Print ${f.patient_name}'s form`} checked={isOn(f)} onChange={(e) => toggle([f.encounter_id], e.target.checked)} /></TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{new Date(f.created_at).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</TableCell>
                  <TableCell><div className="font-semibold">{f.patient_name}</div><div className="font-mono text-xs text-muted-foreground"><Mrn v={f.mrn} /></div></TableCell>
                  <TableCell><div>{f.hmo_name}</div><div className="font-mono text-xs text-muted-foreground">{f.card ?? "no card no."}</div></TableCell>
                  <TableCell className="font-mono text-xs">{f.bills ?? "no bill yet"}</TableCell>
                  <TableCell className="text-right font-semibold">{naira(f.hmo_share)}</TableCell>
                  <TableCell>{status(f)}</TableCell>
                  <TableCell>{mark(f.claim_pharmacist_signed_at)}</TableCell>
                  <TableCell>{mark(f.hmo_verified_at)}</TableCell>
                  <TableCell><Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => window.open(`#/hospital/encounter/${f.encounter_id}/claims-form`, "_blank")}>
                    <FileText className="h-3.5 w-3.5" /> Open</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
    </div>
  );
}
