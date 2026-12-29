/**
 * Prices still to set (client, 17 Dec 2026): every service, vaccine and test without a price, with a box to type it in.
 * Cashiers and the HMO desk price what has none; finance and management also change a price that is already set.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Search, Tag } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { brand } from "@/lib/identity";

const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const KINDS: Record<string, string> = { consultation: "Consultation", immunisation: "Vaccine", lab: "Lab test", imaging: "Scan (Scancare)", procedure: "Procedure", ward: "Ward", misc: "Other" };
const SETTERS = ["admin", "finance", "management", "cashier", "hmo"];

export function useCanSetPrices() {
  return (useAuth().roles ?? []).some((r) => SETTERS.includes(String(r).toLowerCase()));
}
export function useMissingPrices(enabled = true) {
  return useQuery({ queryKey: ["missing-prices"], queryFn: () => api.hospital.coverage.missingPrices(), enabled, staleTime: 60_000, retry: false });
}

export function Line({ r, canChange }: { r: any; canChange: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const has = Number(r.price) > 0;
  const [v, setV] = useState("");
  const save = useMutation({
    mutationFn: () => api.hospital.coverage.setPrice(r.kind, r.id, Number(v)),
    onSuccess: () => { toast({ title: `${r.name}: ${naira(v)}`, description: "New bills use this price." }); setV(""); for (const k of ["missing-prices", "find-prices", "service-price-list", "urology-prices", "visit-purposes", "lab-catalog", "vaccine-prices"]) void qc.invalidateQueries({ queryKey: [k] }); },
    onError: (e: any) => toast({ title: "Price not saved", description: e?.message, variant: "destructive" }),
  });
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-2">
      <span className="min-w-[12rem] flex-1 text-sm font-medium">{r.name}{Number(r.asked) > 0 && !has && <Badge className="ml-2 bg-amber-600 text-white hover:bg-amber-600">asked for {r.asked} time{Number(r.asked) === 1 ? "" : "s"}</Badge>}</span>
      <span className="w-28 text-xs text-muted-foreground">{brand(KINDS[r.category] ?? r.category)}</span>
      {has && <span className="text-sm tabular-nums">{naira(r.price)}</span>}
      {(!has || canChange) && (
        <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (Number(v) > 0) save.mutate(); }}>
          <Input className="h-8 w-32" type="number" min="1" step="any" inputMode="decimal" placeholder={has ? "New price ₦" : "Price ₦"} aria-label={`Price of ${r.name}`} value={v} onChange={(e) => setV(e.target.value)} />
          <Button type="submit" size="sm" className="h-8" disabled={!(Number(v) > 0) || save.isPending}>{save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}</Button>
        </form>
      )}
    </li>
  );
}

/** Every service the hospital charges for, with its price: circumcision, dressings, procedures, consultations, vaccines and
 *  the rest (client, 18 Dec 2026: the fee schedule did not show them). It is the list every bill is priced from. */
export function ServicePriceList() {
  const [kind, setKind] = useState("all");
  const [text, setText] = useState("");
  const missing = useMissingPrices();
  const { data, isLoading } = useQuery({ queryKey: ["service-price-list"], queryFn: () => api.hospital.coverage.services({ limit: 2000 }) });
  // every service on the list (22 Dec 2026): ones filed as lab were hidden here, so nobody could find or price them
  const all: any[] = (data?.services ?? []).filter((s: any) => s.service_code !== "PHARM-GENERIC");
  const kinds = Array.from(new Set(all.map((s) => s.category ?? "misc"))).sort();
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter((s) => (kind === "all" || (s.category ?? "misc") === kind) && words.every((w) => `${s.name} ${s.service_code ?? ""}`.toLowerCase().includes(w)));
  return (
    <Card data-tour-id="fee-other-services">
      <CardHeader className="space-y-2 pb-3">
        <CardTitle className="text-base">All services and their prices</CardTitle>
        <p className="text-sm text-muted-foreground">The list every bill is priced from: procedures, dressings, consultations, vaccines, ward and other services. Lab tests are on the Laboratory page and drugs in the Pharmacy.</p>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-sm"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="h-9 pl-8" placeholder="Search, e.g. circumcision or dressing" value={text} onChange={(e) => setText(e.target.value)} /></div>
          <select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Kind of service" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="all">Every kind</option>{kinds.map((k) => <option key={k} value={k}>{brand(KINDS[k] ?? `${k[0].toUpperCase()}${k.slice(1)}`)}</option>)}</select>
          <span className="text-xs text-muted-foreground">{rows.length} service{rows.length === 1 ? "" : "s"}</span>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? <p className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>
          : !rows.length ? <p className="py-8 text-center text-sm text-muted-foreground">Nothing by that name. Add it at the top with “Add a service”.</p>
          : <ul className="max-h-[640px] divide-y overflow-y-auto border-t">{rows.map((s) => <Line key={s.id} r={{ kind: "service", id: s.id, name: s.name, category: s.category, price: s.base_price }} canChange={!!missing.data?.can_change} />)}</ul>}
      </CardContent>
    </Card>
  );
}

export function PricesToSet() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [adding, setAdding] = useState<{ name: string; category: string; price: string } | null>(null);
  const missing = useMissingPrices();
  const term = text.trim();
  const found = useQuery({ queryKey: ["find-prices", term], queryFn: () => api.hospital.coverage.findPrices(term), enabled: term.length >= 2 });
  const rows: any[] = term.length >= 2 ? found.data?.rows ?? [] : missing.data?.rows ?? [];
  const canChange = !!missing.data?.can_change;
  const add = useMutation({
    mutationFn: () => api.hospital.coverage.addService({ name: adding!.name.trim(), category: adding!.category, price: Number(adding!.price) }),
    onSuccess: (r: any) => { toast({ title: `${r.name} added to the price list` }); setAdding(null); setText(r.name); void qc.invalidateQueries({ queryKey: ["missing-prices"] }); },
    // already on the list: show it, so its price can be changed there instead (22 Dec 2026)
    onError: (e: any) => { toast({ title: "Not added", description: e?.message, variant: "destructive" }); if (/already on the price list/.test(String(e?.message))) { setText(adding!.name.trim()); setAdding(null); } },
  });
  return (
    <Card data-tour-id="prices-to-set">
      <CardHeader className="space-y-2 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tag className="h-4 w-4 text-primary" /><CardTitle className="text-base">Prices to set</CardTitle>
          <Button size="sm" variant="outline" className="ml-auto h-8 gap-1.5" onClick={() => setAdding({ name: term, category: "consultation", price: "" })}><Plus className="h-4 w-4" /> Add a service</Button>
        </div>
        <p className="text-sm text-muted-foreground">These have no price, so they cannot be charged. Type the price and press Save. {canChange ? "Search to change any other price." : "Search to see any other price."}</p>
        <div className="relative max-w-sm"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder="Search a service, vaccine or test" value={text} onChange={(e) => setText(e.target.value)} /></div>
        {adding && (
          <form className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
            <Input className="h-9 min-w-[14rem] flex-1" autoFocus placeholder="e.g. Dental consultation" aria-label="Service name" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} />
            <select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Kind" value={adding.category} onChange={(e) => setAdding({ ...adding, category: e.target.value })}>
              {Object.entries(KINDS).filter(([k]) => k !== "lab").map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <Input className="h-9 w-32" type="number" min="1" step="any" placeholder="Price ₦" aria-label="Price" value={adding.price} onChange={(e) => setAdding({ ...adding, price: e.target.value })} />
            <Button type="submit" size="sm" className="h-9" disabled={adding.name.trim().length < 3 || !(Number(adding.price) > 0) || add.isPending}>Add</Button>
            <Button type="button" size="sm" variant="ghost" className="h-9" onClick={() => setAdding(null)}>Cancel</Button>
          </form>
        )}
      </CardHeader>
      <CardContent className="p-0">
        {missing.isLoading || (term.length >= 2 && found.isLoading) ? <p className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>
          : missing.error ? <p className="py-8 text-center text-sm text-destructive">{(missing.error as any).message}</p>
          : rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{term ? "Nothing by that name. Add it with “Add a service”." : "Everything on the list has a price."}</p>
          : <ul className="max-h-[560px] divide-y overflow-y-auto border-t">{rows.map((r) => <Line key={`${r.kind}${r.id}`} r={r} canChange={canChange} />)}</ul>}
      </CardContent>
    </Card>
  );
}
