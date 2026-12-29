import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FlaskConical, Loader2, Plus, RotateCcw, Save, ScanLine, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Segmented } from "@/components/shared/Segmented";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

type Row = {
  kind: "scan" | "lab"; id: number; name: string; grp: string; list_price: number | null; price: number | null;
  previous_price: number | null; updated_by: string | null; updated_at: string | null;
};
const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const key = (r: { kind: string; id: number }) => `${r.kind}:${r.id}`;
const TYPES = [["ultrasound", "Ultrasound"], ["xray", "X-ray"], ["ct", "CT"], ["mri", "MRI"], ["mammography", "Mammography"],
  ["echo", "Echo"], ["ecg", "ECG"], ["other", "Other"]];

/**
 * Scancare's own prices, for its scans and for the lab tests it sells (client, 14 Dec 2026). What is saved here is what
 * the next Scancare invoice charges and what Scancare Books records; the hospital's own list is shown beside it and is
 * not changed from here.
 */
export function ScancarePrices() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [kind, setKind] = useState<"scan" | "lab">("scan");
  const [find, setFind] = useState("");
  const [only, setOnly] = useState("all");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState(60);
  const { data, isLoading, isError } = useQuery({ queryKey: ["scancare-price-page"], queryFn: () => api.hospital.radiology.scancarePricePage() });
  const rows: Row[] = data?.rows ?? [];
  const canEdit = !!data?.can_edit;

  const shown = useMemo(() => {
    const words = find.trim().toUpperCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => r.kind === kind && words.every((w) => `${r.name} ${r.grp}`.toUpperCase().includes(w))
      && (only === "all" || (only === "none" ? !r.price && !r.list_price : !!r.price && r.price !== r.list_price)));
  }, [data, kind, find, only]);   // eslint-disable-line react-hooks/exhaustive-deps

  const changes = Object.entries(edits).flatMap(([k, v]) => {
    const r = rows.find((x) => key(x) === k);
    const n = v.trim() === "" ? null : Number(v);
    const valid = n === null || (Number.isFinite(n) && n >= 0);
    return r && valid && (n || null) !== (r.price || null) ? [{ kind: r.kind, id: r.id, price: n }] : [];
  });
  const undo = (k: string) => setEdits((all) => Object.fromEntries(Object.entries(all).filter(([x]) => x !== k)));

  const refresh = () => {
    for (const k of ["scancare-price-page", "scancare-prices", "radiology-catalog-search"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const save = useMutation({
    mutationFn: () => api.hospital.radiology.setScancarePrices(changes),
    onSuccess: (r: any) => {
      toast({ title: `${r.changed} price${r.changed === 1 ? "" : "s"} saved`, description: brand("The next Scancare invoice charges them.") });
      setEdits({});
      refresh();
    },
    onError: (e: any) => toast({ title: "Prices not saved", description: e?.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Which list" value={kind} onChange={(v) => { setKind(v); setLimit(60); }} options={[
          { value: "scan", label: "Scans", icon: ScanLine, count: rows.filter((r) => r.kind === "scan").length },
          { value: "lab", label: "Laboratory tests", icon: FlaskConical, count: rows.filter((r) => r.kind === "lab").length }]} />
        <div className="relative min-w-52 flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Find a test" value={find} onChange={(e) => { setFind(e.target.value); setLimit(60); }} />
        </div>
        <select aria-label="Show" className="h-10 rounded-md border border-input bg-card px-2 text-sm" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="all">All tests</option>
          <option value="differs">Different from the hospital's price</option>
          <option value="none">No price yet</option>
        </select>
        {canEdit && <Button variant="outline" className="gap-1.5" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add a scan</Button>}
      </div>
      <p className="text-sm text-muted-foreground">
        These are Scancare's own prices. {canEdit
          ? "Change one and press Save: the next invoice charges it. Invoices already raised keep their price. Clear a price to go back to the hospital's."
          : "Your account can see them but not change them."}
      </p>
      <Card><CardContent className="p-0">
        {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : isError ? <p className="py-8 text-center text-sm text-destructive">The price list could not be loaded.</p>
          : shown.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No test matches.</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Test</TableHead><TableHead className="text-right">Hospital's price</TableHead>
              <TableHead className="w-52">{brand("Scancare's price")}</TableHead><TableHead>Last changed here</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {shown.slice(0, limit).map((r) => {
                const k = key(r);
                const dirty = changes.some((c) => key(c) === k);
                return (
                  <TableRow key={k} className={cn(dirty && "bg-primary/10 hover:bg-primary/10")}>
                    <TableCell><p className="text-sm font-medium">{r.name}</p><p className="text-xs capitalize text-muted-foreground">{r.grp}</p></TableCell>
                    <TableCell className="text-right text-sm tabular-nums text-muted-foreground">{r.list_price ? naira(r.list_price) : "none"}</TableCell>
                    <TableCell>
                      {canEdit ? (
                        <div className="flex items-center gap-1">
                          <span className="text-sm text-muted-foreground">₦</span>
                          <Input type="number" min="0" inputMode="decimal" className="h-9 w-32 text-right font-semibold tabular-nums"
                            aria-label={brand(`Scancare's price for ${r.name}`)} placeholder={r.list_price ? String(r.list_price) : "Set a price"}
                            value={edits[k] ?? (r.price != null ? String(r.price) : "")} onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} />
                          {dirty && <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Undo ${r.name}`} onClick={() => undo(k)}><RotateCcw className="h-3.5 w-3.5" /></Button>}
                        </div>
                      ) : <span className="text-sm font-semibold tabular-nums">{r.price || r.list_price ? naira(r.price || r.list_price) : "none"}</span>}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.updated_by && r.updated_at && `${r.updated_by}, ${new Date(r.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}
                      {r.updated_by && r.previous_price ? ` (was ${naira(r.previous_price)})` : ""}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {shown.length > limit && <Button variant="ghost" className="w-full" onClick={() => setLimit((n) => n + 100)}>Show more ({shown.length - limit} left)</Button>}
      </CardContent></Card>
      {changes.length > 0 && (
        <div className="sticky bottom-3 z-10 flex items-center justify-end gap-2 rounded-lg border bg-card p-3 shadow-lg">
          <span className="mr-auto text-sm font-semibold">{changes.length} price{changes.length === 1 ? "" : "s"} changed, not saved</span>
          <Button variant="outline" onClick={() => setEdits({})}>Discard</Button>
          <Button className="gap-1.5" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save prices
          </Button>
        </div>
      )}
      <AddScan open={adding} onClose={(done) => { setAdding(false); if (done) refresh(); }} />
    </div>
  );
}

function AddScan({ open, onClose }: { open: boolean; onClose: (done?: boolean) => void }) {
  const { toast } = useToast();
  const empty = { name: "", modality: "ultrasound", price: "" };
  const [f, setF] = useState(empty);
  const save = useMutation({
    mutationFn: () => api.hospital.radiology.addScancareScan({ name: f.name.trim(), modality: f.modality, price: Number(f.price) }),
    onSuccess: () => { toast({ title: `${f.name.trim()} added`, description: "Doctors and the counter can choose it now." }); setF(empty); onClose(true); },
    onError: (e: any) => toast({ title: "Not added", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add a scan</DialogTitle><DialogDescription>For a one-off, use "Special test" on the walk-in form instead.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><Label htmlFor="scan-name">Name</Label>
            <Input id="scan-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Ultrasound breast" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label htmlFor="scan-type">Type</Label>
              <select id="scan-type" className="h-10 w-full rounded-md border border-input bg-card px-2 text-sm" value={f.modality} onChange={(e) => setF({ ...f, modality: e.target.value })}>
                {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></div>
            <div className="space-y-1"><Label htmlFor="scan-price">Price (₦)</Label>
              <Input id="scan-price" type="number" min="0" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose()}>Cancel</Button>
          <Button disabled={!f.name.trim() || !(Number(f.price) > 0) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Add scan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
