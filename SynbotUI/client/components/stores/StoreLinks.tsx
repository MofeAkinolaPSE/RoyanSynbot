/**
 * A store tied to the work (client, 23 Dec 2026).
 *  ServiceItems    what each service uses from this store: when the service is charged to a patient, its items come off
 *                  the shelf by themselves, and go back if the charge is taken off (urology's first; the lab's tests have
 *                  their own list).
 *  PharmacyItems   the pharmacy items this department uses: the pharmacy keeps them, the department sees them and what the
 *                  pharmacy has, says which are its own, and adds others.
 */
import { useContext, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Search, Trash2, Check, X, Pill, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SearchSelect } from "@/components/shared/SearchSelect";
import { StoreApiContext, DEPT_LABEL } from "@/components/books/DepartmentStock";
import { act } from "@/components/books/kit";
import { type Dict, naira, num, fmtDate } from "@/lib/books-api";

function useStoreQuery<T = any>(path: string, params?: Dict, enabled = true) {
  const api = useContext(StoreApiContext);
  return useQuery<T>({ queryKey: [api.prefix, path, params], queryFn: () => api.get(path, params), enabled, staleTime: 0 });
}

export function ServiceItems({ dept }: { dept: string }) {
  const api = useContext(StoreApiContext);
  const qc = useQueryClient();
  const label = DEPT_LABEL[dept] ?? dept;
  const { data, isLoading } = useStoreQuery<Dict>(`/inventory/departments/${dept}/services`);
  const [service, setService] = useState("");
  const [item, setItem] = useState("");
  const [qty, setQty] = useState("1");
  const [busy, setBusy] = useState(false);
  const links: Dict[] = data?.links ?? [];
  const byService = useMemo(() => {
    const m = new Map<string, Dict[]>();
    links.forEach((l) => m.set(l.service_name, [...(m.get(l.service_name) ?? []), l]));
    return Array.from(m.entries());
  }, [links]);
  const own = data?.own_company;
  const serviceOptions = (data?.services ?? []).map((s: Dict) => ({ value: String(s.id), label: s.name, note: own && s.company === own ? label : s.category ?? "" }));
  const itemOptions = (data?.items ?? []).map((i: Dict) => ({ value: i.item_name, label: i.item_name, note: `${num(i.usable)} on the shelf` }));
  const save = async (l: Dict) => {
    setBusy(true);
    const r = await act(() => api.post(`/inventory/departments/${dept}/services`, { links: [l] }), l.status === "off" ? "Taken off the service" : "Saved: it comes off the shelf each time the service is charged");
    setBusy(false);
    if (r) { void qc.invalidateQueries({ queryKey: [api.prefix] }); if (l.status !== "off") { setItem(""); setQty("1"); } }
  };

  return (
    <div className="space-y-4" data-tour-id="store-service-items">
      <p className="text-sm text-foreground/80">
        When one of these services is charged to a patient, its items come off the {label} shelf by themselves (from the batch that
        expires first) and show under <span className="font-medium">Who it was used for</span>. If the charge is taken off the bill, they go back.
        Charges made before an item was added here are left as they are.
      </p>
      <Card><CardContent className="space-y-3 p-4">
        <p className="text-sm font-semibold">Add what a service uses</p>
        <div className="grid gap-2 sm:grid-cols-[2fr_2fr_6rem_auto] sm:items-end">
          <label className="space-y-1 text-xs text-muted-foreground">Service
            <SearchSelect label="Service" value={service} onChange={setService} options={serviceOptions} placeholder="Choose the service…" /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Item from this store
            <SearchSelect label="Item" value={item} onChange={setItem} options={itemOptions} placeholder="Choose the item…" /></label>
          <label className="space-y-1 text-xs text-muted-foreground">How many
            <Input type="number" min="0.001" step="any" value={qty} onChange={(e) => setQty(e.target.value)} className="h-9" /></label>
          <Button className="gap-1.5" disabled={!service || !item || !(Number(qty) > 0) || busy}
            onClick={() => void save({ service_id: Number(service), item_name: item, quantity: Number(qty), status: "agreed" })}>
            <Plus className="h-4 w-4" /> Add</Button>
        </div>
      </CardContent></Card>
      {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : byService.length === 0 ? <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
            <Wrench className="mx-auto mb-2 h-6 w-6 opacity-30" />No service takes items from this store yet. Add one above.</CardContent></Card>
        : <Card><CardContent className="overflow-x-auto p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Service</TableHead><TableHead>Uses</TableHead><TableHead className="text-right">Each time</TableHead>
                <TableHead className="text-right">Taken (30 days)</TableHead><TableHead>Since</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {byService.map(([name, ls]) => ls.map((l, i) => (
                  <TableRow key={l.id}>
                    <TableCell className="font-semibold">{i === 0 ? name : ""}</TableCell>
                    <TableCell>{l.item_name}</TableCell>
                    <TableCell className="text-right tabular-nums">{num(l.quantity)}</TableCell>
                    <TableCell className="text-right tabular-nums">{num(l.taken_30d)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{fmtDate(l.since)}{l.decided_by ? ` · ${l.decided_by}` : ""}</TableCell>
                    <TableCell className="text-right"><Button size="sm" variant="ghost" className="h-8 gap-1 text-red-600" disabled={busy}
                      onClick={() => void save({ service_id: l.service_id, item_name: l.item_name, quantity: l.quantity, status: "off" })}>
                      <Trash2 className="h-3.5 w-3.5" /> Remove</Button></TableCell>
                  </TableRow>
                )))}
              </TableBody>
            </Table>
          </CardContent></Card>}
    </div>
  );
}

const WHY_BADGE: Record<string, string> = { use: "From use", name: "By name", hope: "From Hope", set: "Added" };

export function PharmacyItems({ dept }: { dept: string }) {
  const api = useContext(StoreApiContext);
  const qc = useQueryClient();
  const label = DEPT_LABEL[dept] ?? dept;
  const { data, isLoading, error } = useStoreQuery<Dict>(`/inventory/departments/${dept}/pharmacy-items`);
  const [find, setFind] = useState("");
  const [adding, setAdding] = useState("");
  const found = useStoreQuery<Dict>("/pharmacy-search", { q_text: adding }, adding.trim().length >= 3);
  const rows: Dict[] = data?.items ?? [];
  const shown = rows.filter((r) => !find || String(r.name).toLowerCase().includes(find.toLowerCase()));
  const mine = new Set(rows.map((r) => r.formulary_id));
  const set = async (formulary_id: number, status: "agreed" | "off", what: string) => {
    const r = await act(() => api.post(`/inventory/departments/${dept}/pharmacy-items`, { formulary_id, status }), what);
    if (r) void qc.invalidateQueries({ queryKey: [api.prefix] });
  };

  return (
    <div className="space-y-4" data-tour-id="store-pharmacy-items">
      <p className="text-sm text-foreground/80">
        Items the pharmacy keeps that {label} uses. The pharmacy still holds and gives them out; this shows {label} what there is.
        Roy suggested them from what was given to {label}'s patients and from the names: keep the right ones with
        <span className="font-medium"> Ours</span>, remove the rest with <span className="font-medium">Not ours</span>, and add any that are missing.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative w-full sm:w-64"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input placeholder="Find in this list…" value={find} onChange={(e) => setFind(e.target.value)} className="h-8 pl-8 text-sm" /></div>
        <div className="relative w-full sm:w-72">
          <Plus className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input placeholder="Add a pharmacy item: type 3 letters…" value={adding} onChange={(e) => setAdding(e.target.value)} className="h-8 pl-8 text-sm" />
          {adding.trim().length >= 3 && (
            <div className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-md">
              {found.isLoading ? <p className="p-2 text-xs text-muted-foreground">Looking…</p>
                : (found.data?.items ?? []).length === 0 ? <p className="p-2 text-xs text-muted-foreground">Nothing in the pharmacy's list by that name.</p>
                : (found.data!.items as Dict[]).map((f) => (
                  <button key={f.id} type="button" disabled={mine.has(f.id)} onClick={() => { setAdding(""); void set(f.id, "agreed", `${f.name} added to ${label}`); }}
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50">
                    <span>{f.name}</span><span className="text-xs text-muted-foreground">{mine.has(f.id) ? "already listed" : f.category}</span>
                  </button>
                ))}
            </div>
          )}
        </div>
        {(data?.removed ?? 0) > 0 && <span className="text-xs text-muted-foreground">{data!.removed} marked not {label}'s</span>}
      </div>
      <Card><CardContent className="overflow-x-auto p-0">
        {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : error ? <p className="p-8 text-center text-sm text-red-600">Could not load the pharmacy's items.</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Item</TableHead><TableHead className="text-right">At the pharmacy</TableHead><TableHead className="text-right">Price</TableHead>
              <TableHead className="text-right">Given (30 days)</TableHead><TableHead>Why it is here</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {shown.length === 0 && <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                <Pill className="mx-auto mb-2 h-6 w-6 opacity-30" />{rows.length ? "No item matches." : `No pharmacy items for ${label} yet. Add one above.`}</TableCell></TableRow>}
              {shown.map((r) => (
                <TableRow key={r.formulary_id}>
                  <TableCell><div className="font-medium">{r.name}</div>
                    <div className="text-xs text-muted-foreground">{[r.strength, r.unit, r.category].filter(Boolean).join(" · ")}</div></TableCell>
                  <TableCell className={`text-right tabular-nums ${Number(r.at_pharmacy) > 0 ? "" : "text-amber-700 dark:text-amber-400"}`}>
                    {Number(r.at_pharmacy) > 0 ? num(r.at_pharmacy) : "None"}
                    {r.nearest_expiry && <div className="text-xs text-muted-foreground">expires {fmtDate(r.nearest_expiry)}</div>}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.price ? naira(r.price) : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{num(r.given_30d)}</TableCell>
                  <TableCell className="max-w-[22rem] text-xs">
                    {r.status === "agreed" ? <Badge className="mr-1.5 bg-green-100 text-green-800 hover:bg-green-100 dark:bg-green-950/40 dark:text-green-300"><Check className="mr-0.5 h-3 w-3" />Ours</Badge>
                      : <Badge variant="outline" className="mr-1.5">{WHY_BADGE[r.source] ?? "Suggested"}</Badge>}
                    <span className="text-muted-foreground">{r.why}</span></TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {r.status !== "agreed" && <Button size="sm" variant="outline" className="mr-1 h-8 gap-1" onClick={() => void set(r.formulary_id, "agreed", `${r.name} is ${label}'s`)}>
                      <Check className="h-3.5 w-3.5" /> Ours</Button>}
                    <Button size="sm" variant="ghost" className="h-8 gap-1" onClick={() => void set(r.formulary_id, "off", `${r.name} taken off ${label}'s list`)}>
                      <X className="h-3.5 w-3.5" /> Not ours</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
    </div>
  );
}
