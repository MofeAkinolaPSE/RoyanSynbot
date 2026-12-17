/**
 * One service or lab test, HMO by HMO (client, 17 Dec 2026): what each HMO is charged, the name and code it uses, and
 * whether it covers it. Every line can be changed or taken off, and an HMO added with its charge. An HMO that is not
 * listed is charged our list price.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Pencil, Plus, Search, Tags, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SearchSelect } from "@/components/shared/SearchSelect";
import { WorkspaceSheet, PanelHeaderIdentity } from "@/components/shared/panel-shared";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: any) => (v == null ? "—" : `₦${Number(v).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`);
type Draft = { hmo: string; price: string; name: string; code: string; covered: boolean };

export function CoverSelect({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <select aria-label="Covered" className="h-8 rounded-md border bg-background px-2 text-sm" value={value ? "yes" : "no"} onChange={(e) => onChange(e.target.value === "yes")}>
      <option value="yes">Covered</option><option value="no">Not covered</option>
    </select>
  );
}
export const CoverText = ({ covered }: { covered?: boolean | null }) => (covered === false
  ? <span className="font-medium text-red-700 dark:text-red-400">Not covered</span> : <span className="text-muted-foreground">Covered</span>);

export function ServicePayerPricesPanel({ service, kind = "service", onClose }: {
  service: { id: number | string; name: string; category?: string; base_price?: number };
  kind?: "service" | "lab" | "drug"; onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [adding, setAdding] = useState(false);
  const [find, setFind] = useState("");
  const { data, isLoading, error } = useQuery({
    queryKey: ["service-payer-prices", kind, service.id],
    queryFn: () => api.hospital.coverage.servicePayerPrices(service.id, kind),
  });
  const hmosQ = useQuery({ queryKey: ["hmos"], queryFn: () => api.hospital.coverage.hmos(), staleTime: 60_000 });
  const hmos: any[] = hmosQ.data?.hmos ?? hmosQ.data ?? [];
  const prices: any[] = data?.prices ?? [];
  const listed = new Set(prices.map((p) => String(p.hmo_id)));
  const t = find.trim().toLowerCase();
  const shown = prices.filter((p) => !t || `${p.hmo_name} ${p.hmo_code ?? ""} ${p.payer_name ?? ""} ${p.payer_code ?? ""}`.toLowerCase().includes(t));
  const list = Number(service.base_price ?? 0);

  const refresh = () => {
    setEdit(null); setAdding(false);
    for (const k of ["service-payer-prices", "hmo-terms", "services-catalog", "patient-hmo-terms"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const fail = (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" });
  const save = useMutation({
    mutationFn: (d: Draft) => api.hospital.coverage.saveHmoTerm(d.hmo, { kind, id: service.id, price: Number(d.price), payer_name: d.name, payer_code: d.code, covered: d.covered }),
    onSuccess: () => { toast({ title: "Saved", description: "New bills use this." }); refresh(); }, onError: fail,
  });
  const drop = useMutation({
    mutationFn: (p: any) => api.hospital.coverage.dropHmoTerm(p.hmo_id, kind, service.id),
    onSuccess: (_d, p) => { toast({ title: `${p.hmo_name} taken off`, description: "It is charged our list price now." }); refresh(); }, onError: fail,
  });
  const ready = !!edit && edit.price !== "" && Number(edit.price) >= 0 && !!edit.hmo;

  return (
    <WorkspaceSheet onClose={onClose} header={
      <PanelHeaderIdentity icon={<Tags className="h-5 w-5 text-primary" />} title={service.name}
        badges={service.category ? <Badge variant="outline" className="text-xs capitalize">{service.category}</Badge> : undefined}
        subline={`Our list price ${naira(list)} · ${prices.length} HMO${prices.length === 1 ? "" : "s"} with their own charge`} />}>
      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Find an HMO" value={find} onChange={(e) => setFind(e.target.value)} />
          </div>
          {data?.can_edit && !adding && (
            <Button className="gap-1.5" onClick={() => { setAdding(true); setEdit({ hmo: "", price: list ? String(list) : "", name: "", code: "", covered: true }); }}><Plus className="h-4 w-4" /> Add an HMO</Button>
          )}
        </div>
        {adding && edit && (
          <div className="space-y-3 rounded-md border border-primary/40 p-3">
            <div className="space-y-1"><Label className="text-xs">HMO</Label>
              <SearchSelect label="HMO" value={edit.hmo} onChange={(v) => setEdit({ ...edit, hmo: v })} searchPlaceholder="Search an HMO"
                options={[{ value: "", label: "Choose the HMO" }, ...hmos.filter((h) => !listed.has(String(h.id))).map((h) => ({ value: String(h.id), label: h.name, also: h.code ?? "" }))]} /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1"><Label className="text-xs">Charge to this HMO (₦)</Label><Input type="number" min="0" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Covered by this HMO</Label><div><CoverSelect value={edit.covered} onChange={(v) => setEdit({ ...edit, covered: v })} /></div></div>
              <div className="space-y-1"><Label className="text-xs">The HMO's name for it</Label><Input placeholder="Same as ours" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">The HMO's code</Label><Input value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setAdding(false); setEdit(null); }}>Cancel</Button>
              <Button disabled={!ready || save.isPending} onClick={() => save.mutate(edit)}>{save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Add</Button>
            </div>
          </div>
        )}
        {error && <p className="text-destructive">{(error as any).message}</p>}
        {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow><TableHead>HMO</TableHead><TableHead>Its name · code</TableHead><TableHead className="text-right">Charge</TableHead><TableHead>Cover</TableHead><TableHead className="w-24" /></TableRow></TableHeader>
              <TableBody>
                {shown.length === 0 && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">{prices.length ? "No HMO matches." : "No HMO has its own charge yet. All are charged our list price."}</TableCell></TableRow>}
                {shown.map((p) => {
                  const on = !adding && edit?.hmo === String(p.hmo_id) ? edit : null;
                  return (
                    <TableRow key={p.id}>
                      <TableCell className="font-medium">{p.hmo_name}</TableCell>
                      <TableCell>{on ? (
                        <div className="space-y-1"><Input className="h-8" placeholder="Same name as ours" value={on.name} onChange={(e) => setEdit({ ...on, name: e.target.value })} />
                          <Input className="h-8" placeholder="Code" value={on.code} onChange={(e) => setEdit({ ...on, code: e.target.value })} /></div>
                      ) : [p.payer_name, p.payer_code].filter(Boolean).join(" · ") || <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell className="text-right tabular-nums">{on
                        ? <Input className="ml-auto h-8 w-28 text-right" type="number" min="0" autoFocus value={on.price} onChange={(e) => setEdit({ ...on, price: e.target.value })} />
                        : <span className={cn("font-semibold")}>{naira(p.price)}</span>}</TableCell>
                      <TableCell>{on ? <CoverSelect value={on.covered} onChange={(v) => setEdit({ ...on, covered: v })} /> : <CoverText covered={p.covered} />}</TableCell>
                      <TableCell className="whitespace-nowrap text-right">{on ? (<>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Save" disabled={!ready || save.isPending} onClick={() => save.mutate(on)}>{save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 text-green-600" />}</Button>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Cancel" onClick={() => setEdit(null)}><X className="h-4 w-4" /></Button>
                      </>) : data?.can_edit && (<>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Change ${p.hmo_name}`} onClick={() => { setAdding(false); setEdit({ hmo: String(p.hmo_id), price: String(p.price ?? ""), name: p.payer_name ?? "", code: p.payer_code ?? "", covered: p.covered !== false }); }}><Pencil className="h-4 w-4 text-muted-foreground" /></Button>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Take ${p.hmo_name} off`} disabled={drop.isPending}
                          onClick={() => { if (window.confirm(`Take ${p.hmo_name} off? It will be charged our list price (${naira(list)}).`)) drop.mutate(p); }}><Trash2 className="h-4 w-4 text-muted-foreground" /></Button>
                      </>)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </WorkspaceSheet>
  );
}
