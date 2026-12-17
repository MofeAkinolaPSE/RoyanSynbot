/**
 * One HMO's terms (client, 17 Dec 2026): what this HMO pays for each service and test, and the name and code the HMO
 * itself uses for it. Anything without terms of its own is charged at the hospital's list price.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Pencil, Plus, Search, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CoverSelect, CoverText, ServicePayerPricesPanel } from "@/components/hmo/ServicePayerPricesPanel";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: any) => (v == null ? "—" : `₦${Number(v).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`);

export function HmoTerms({ hmoId, hmoName }: { hmoId: string; hmoName: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [onlyOwn, setOnlyOwn] = useState(false);
  const [edit, setEdit] = useState<{ key: string; price: string; name: string; code: string; covered: boolean } | null>(null);
  const [across, setAcross] = useState<any | null>(null);      // this service, HMO by HMO
  const blank = { name: "", category: "procedure", base_price: "", hmo_price: "" };
  const [adding, setAdding] = useState<typeof blank | null>(null);
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  useEffect(() => setEdit(null), [hmoId]);
  const q = useQuery({
    queryKey: ["hmo-terms", hmoId, term, onlyOwn],
    queryFn: () => api.hospital.coverage.hmoTerms(hmoId, { q: term || undefined, own_only: onlyOwn }),
    placeholderData: (old: any) => old,
  });
  const rows: any[] = q.data?.rows ?? [];
  const refresh = () => { for (const k of ["hmo-terms", "services-catalog", "service-payer-prices", "patient-hmo-terms"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const fail = (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" });
  const save = useMutation({
    mutationFn: (r: any) => api.hospital.coverage.saveHmoTerm(hmoId, { kind: r.kind, id: r.id, price: Number(edit!.price), payer_name: edit!.name, payer_code: edit!.code, covered: edit!.covered }),
    onSuccess: () => { toast({ title: "Saved", description: `New bills for ${hmoName} patients use this.` }); setEdit(null); refresh(); },
    onError: fail,
  });
  const drop = useMutation({
    mutationFn: (r: any) => api.hospital.coverage.dropHmoTerm(hmoId, r.kind, r.id),
    onSuccess: () => { toast({ title: "Back to our list price" }); refresh(); }, onError: fail,
  });
  const add = useMutation({
    mutationFn: () => api.hospital.coverage.createService({ name: adding!.name, category: adding!.category, base_price: Number(adding!.base_price) || 0, hmo_id: Number(hmoId), hmo_price: Number(adding!.hmo_price) }),
    onSuccess: () => { toast({ title: `${adding!.name} added`, description: `${hmoName} is charged ${naira(adding!.hmo_price)}.` }); setText(adding!.name); setAdding(null); refresh(); },
    onError: fail,
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-60 flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder={`Search by our name, or ${hmoName}'s name or code`} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyOwn} onChange={(e) => setOnlyOwn(e.target.checked)} /> Only what has {hmoName}'s own terms</label>
        {q.data?.can_edit && <Button className="gap-1.5" onClick={() => setAdding({ ...blank, name: text.trim() })}><Plus className="h-4 w-4" /> Add a service</Button>}
      </div>
      <p className="text-xs text-muted-foreground">
        {q.data ? `${Number(q.data.own).toLocaleString()} services and tests have ${hmoName}'s own price. The rest are charged at our list price.` : " "}
        {q.data && q.data.total > rows.length && ` Showing the first ${rows.length} of ${Number(q.data.total).toLocaleString()}: search for the one you need.`}
      </p>
      {q.error && <p className="text-sm text-destructive">{(q.error as any)?.message}</p>}
      <Card><CardContent className="overflow-x-auto p-0">
        {q.isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Our service</TableHead><TableHead>{hmoName}'s name</TableHead><TableHead>{hmoName}'s code</TableHead>
              <TableHead className="text-right">Our list price</TableHead><TableHead className="text-right">{hmoName} pays</TableHead><TableHead>Cover</TableHead><TableHead className="w-20" />
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 && <TableRow><TableCell colSpan={7} className="py-10 text-center text-muted-foreground">Nothing matches.</TableCell></TableRow>}
              {rows.map((r) => {
                const key = `${r.kind}:${r.id}`;
                const on = edit?.key === key;
                return (
                  <TableRow key={key}>
                    <TableCell className="font-medium"><button type="button" className="text-left hover:underline" title="See every HMO's charge for it" onClick={() => setAcross(r)}>{r.name}</button><div className="text-xs font-normal capitalize text-muted-foreground">{[r.code, r.category].filter(Boolean).join(" · ")}</div></TableCell>
                    <TableCell>{on ? <Input className="h-8" autoFocus placeholder="As they call it" value={edit!.name} onChange={(e) => setEdit({ ...edit!, name: e.target.value })} /> : r.payer_name || <span className="text-muted-foreground">same as ours</span>}</TableCell>
                    <TableCell>{on ? <Input className="h-8 w-28" value={edit!.code} onChange={(e) => setEdit({ ...edit!, code: e.target.value })} /> : <span className="font-mono text-xs">{r.payer_code || "—"}</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(r.list_price)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {on ? <Input className="ml-auto h-8 w-28 text-right" type="number" min="0" value={edit!.price} onChange={(e) => setEdit({ ...edit!, price: e.target.value })} />
                        : r.price == null ? <span className="text-muted-foreground">list price</span>
                        : <span className={cn("font-semibold", Number(r.price) < Number(r.list_price ?? 0) && "text-amber-700 dark:text-amber-400")}>{naira(r.price)}</span>}
                    </TableCell>
                    <TableCell>{on ? <CoverSelect value={edit!.covered} onChange={(v) => setEdit({ ...edit!, covered: v })} /> : <CoverText covered={r.covered} />}</TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {on ? (
                        <span className="inline-flex gap-1">
                          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Save" disabled={edit!.price === "" || save.isPending} onClick={() => save.mutate(r)}>{save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 text-green-600" />}</Button>
                          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Cancel" onClick={() => setEdit(null)}><X className="h-4 w-4" /></Button>
                        </span>
                      ) : q.data?.can_edit && (<>
                        {r.price != null && <Button size="icon" variant="ghost" className="h-8 w-8" title="Back to our list price" aria-label={`Charge ${hmoName} our list price for ${r.name}`} disabled={drop.isPending}
                          onClick={() => { if (window.confirm(`Charge ${hmoName} our list price (${naira(r.list_price)}) for ${r.name}?`)) drop.mutate(r); }}><Undo2 className="h-4 w-4 text-muted-foreground" /></Button>}
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Change ${hmoName}'s terms for ${r.name}`}
                          onClick={() => setEdit({ key, price: String(r.price ?? r.list_price ?? ""), name: r.payer_name ?? "", code: r.payer_code ?? "", covered: r.covered !== false })}><Pencil className="h-4 w-4 text-muted-foreground" /></Button>
                      </>)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
      {across && <ServicePayerPricesPanel kind={across.kind} service={{ id: across.id, name: across.name, category: across.category, base_price: Number(across.list_price ?? 0) }} onClose={() => setAcross(null)} />}
      <Dialog open={!!adding} onOpenChange={(o) => { if (!o) setAdding(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Add a service</DialogTitle>
            <DialogDescription>It goes on the hospital's list with {hmoName}'s charge. A service already on the list: search for it and use the pencil.</DialogDescription></DialogHeader>
          {adding && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2"><Label>Service</Label><Input autoFocus value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} /></div>
              <div className="space-y-1 sm:col-span-2"><Label>Type</Label>
                <select className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={adding.category} onChange={(e) => setAdding({ ...adding, category: e.target.value })}>
                  <option value="procedure">Procedure</option><option value="consultation">Consultation</option><option value="ward">Ward and nursing</option><option value="misc">Other</option>
                </select></div>
              <div className="space-y-1"><Label>Our list price (₦)</Label><Input type="number" min="0" value={adding.base_price} onChange={(e) => setAdding({ ...adding, base_price: e.target.value })} /></div>
              <div className="space-y-1"><Label>{hmoName} is charged (₦)</Label><Input type="number" min="0" value={adding.hmo_price} onChange={(e) => setAdding({ ...adding, hmo_price: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter><Button variant="outline" onClick={() => setAdding(null)}>Cancel</Button>
            <Button disabled={!adding || adding.name.trim().length < 2 || adding.hmo_price === "" || add.isPending} onClick={() => add.mutate()}>{add.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Add service</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
