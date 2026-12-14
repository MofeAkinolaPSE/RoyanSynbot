import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Plus, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { askConfirm } from "@/lib/ask";
import { cn } from "@/lib/utils";

type Item = { item_name: string; quantity: number | string; status: "agreed" | "suggested"; why?: string; usable?: number | string | null };
type Test = { id: number; name: string; items: Item[] };
type LinkBody = { catalog_id: number; item_name: string; quantity?: number | string; status?: "agreed" | "off" };
const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 3 });
/** "1 per test", or for a kit that does many tests "1 for 50 tests". */
const perTest = (q: unknown) => { const v = Number(q); return v >= 1 || v <= 0 ? `${n(v)} per test` : `1 for ${Math.round(1 / v)} tests`; };

/** Which store items each test uses. Suggested from what the lab has used before; once the lab agrees, recording a
 *  test's result takes its items off the shelf and writes down the patient (the lab's request, 12 Dec 2026). */
export function TestItemsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { roles } = useAuth();
  const canSet = roles.some((r) => ["admin", "lab", "lab_tech", "laboratory", "management"].includes(r));
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"linked" | "all">("linked");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ test: Test; item: string; mode: "each" | "kit"; n: string; isNew: boolean } | null>(null);
  const { data, isLoading, error } = useQuery<any>({ queryKey: ["stores", "test-items"], queryFn: () => api.hospital.stores.get("/test-items", { department: "LAB" }) });
  const tests: Test[] = data?.tests ?? [];
  const s = search.trim().toLowerCase();
  const rows = tests.filter((t) => (show === "all" || s || t.items.length > 0) &&
    (!s || t.name.toLowerCase().includes(s) || t.items.some((i) => i.item_name.toLowerCase().includes(s))));
  const waiting: LinkBody[] = tests.flatMap((t) => t.items.filter((i) => i.status === "suggested")
    .map((i) => ({ catalog_id: t.id, item_name: i.item_name, quantity: i.quantity, status: "agreed" as const })));

  const save = async (links: LinkBody[], ok: string) => {
    setBusy(true);
    try {
      await api.hospital.stores.post("/test-items", { department: "LAB", links });
      toast({ title: ok });
      await qc.invalidateQueries({ queryKey: ["stores"] });
      return true;
    } catch (e: any) {
      toast({ title: "Could not save", description: e?.message, variant: "destructive" });
      return false;
    } finally { setBusy(false); }
  };
  const openEdit = (test: Test, i?: Item) => {
    const q = Number(i?.quantity ?? 1);
    setEdit({ test, item: i?.item_name ?? "", mode: q < 1 ? "kit" : "each", n: String(q < 1 ? Math.round(1 / q) : q), isNew: !i });
  };
  const editQty = edit ? (edit.mode === "kit" ? 1 / Number(edit.n) : Number(edit.n)) : 0;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        What each test uses from the lab store. Once you agree, recording a test's result takes its items off the shelf and writes down the patient, the test and the day.
        Nothing is taken off for a suggestion you have not agreed to.
      </p>
      {canSet && waiting.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-primary/5 px-4 py-3">
          <p className="max-w-2xl text-sm"><span className="font-semibold">{waiting.length === 1 ? "1 suggestion is" : `${waiting.length} suggestions are`} waiting for you.</span> They come from what the lab has used before. Look through them, remove any that are wrong, then agree to the rest.</p>
          <Button disabled={busy} onClick={async () => {
            if (await askConfirm(`Agree to all ${waiting.length} suggestions?\nFrom now on, recording a result for these tests takes the items off the lab's shelf.`)) void save(waiting, "Agreed");
          }}>Agree to all {waiting.length}</Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input className="h-9 pl-8 text-sm" placeholder="Search a test or an item" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {([["linked", "Tests with items"], ["all", "All tests"]] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setShow(k)} aria-pressed={show === k}
            className={cn("rounded-full border px-3 py-1 text-xs", show === k ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{label}</button>
        ))}
      </div>
      <Card><CardContent className="p-0">
        {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : error ? <p className="py-10 text-center text-sm text-destructive">{(error as any)?.message ?? "Could not load the tests."}</p> : (
          <Table>
            <TableHeader><TableRow><TableHead className="w-[32%]">Test</TableHead><TableHead>Uses</TableHead><TableHead className="w-[110px]" /></TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 && <TableRow><TableCell colSpan={3} className="py-10 text-center text-muted-foreground">No tests match.</TableCell></TableRow>}
              {rows.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="align-top text-sm font-medium">{t.name}</TableCell>
                  <TableCell className="space-y-2">
                    {t.items.length === 0 && <span className="text-xs text-muted-foreground">Nothing yet</span>}
                    {t.items.map((i) => (
                      <div key={i.item_name} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                        <button type="button" disabled={!canSet} title={canSet ? "Change how much it uses" : undefined} className="text-left font-medium enabled:hover:underline" onClick={() => openEdit(t, i)}>{i.item_name}</button>
                        <span className="text-xs text-muted-foreground">{perTest(i.quantity)}; {i.usable == null ? "not on the shelf" : `${n(i.usable)} left`}</span>
                        {i.status === "agreed"
                          ? <Badge variant="outline" className="border-emerald-500/50 text-emerald-700 dark:text-emerald-400">Automatic</Badge>
                          : <>
                              {i.why && <span className="text-xs text-muted-foreground">{i.why}</span>}
                              {canSet && (
                                <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={busy}
                                  onClick={() => void save([{ catalog_id: t.id, item_name: i.item_name, quantity: i.quantity, status: "agreed" }], "Agreed")}><Check className="h-3.5 w-3.5" /> Agree</Button>
                              )}
                            </>}
                        {canSet && (
                          <button type="button" aria-label={`${t.name} does not use ${i.item_name}`} title="This test does not use it" disabled={busy} className="text-muted-foreground hover:text-destructive"
                            onClick={() => void save([{ catalog_id: t.id, item_name: i.item_name, quantity: i.quantity, status: "off" }], "Removed")}><X className="h-4 w-4" /></button>
                        )}
                      </div>
                    ))}
                  </TableCell>
                  <TableCell className="align-top">{canSet && <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => openEdit(t)}><Plus className="h-3.5 w-3.5" /> Add item</Button>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{edit?.test.name}</DialogTitle><DialogDescription>The item this test uses, and how much of it.</DialogDescription></DialogHeader>
          {edit && (
            <div className="space-y-3">
              <div className="space-y-1"><Label>Item</Label>
                {edit.isNew ? (
                  <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={edit.item} onChange={(e) => setEdit({ ...edit, item: e.target.value })}>
                    <option value="">Choose an item</option>
                    {(data?.items ?? []).map((i: any) => <option key={i.item_name} value={i.item_name}>{i.item_name} ({n(i.usable)} left)</option>)}
                  </select>
                ) : <p className="text-sm font-medium">{edit.item}</p>}
              </div>
              <div className="space-y-1"><Label>How much</Label>
                <div className="flex gap-2">
                  <select className="h-9 flex-1 rounded-md border bg-background px-2 text-sm" value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value as "each" | "kit" })}>
                    <option value="each">Each test uses this many</option>
                    <option value="kit">One kit or bottle does this many tests</option>
                  </select>
                  <Input type="number" min="1" className="h-9 w-24" value={edit.n} onChange={(e) => setEdit({ ...edit, n: e.target.value })} />
                </div></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
            <Button disabled={busy || !edit?.item || !isFinite(editQty) || editQty < 0.001}
              onClick={async () => { if (edit && await save([{ catalog_id: edit.test.id, item_name: edit.item, quantity: editQty, status: "agreed" }], "Saved")) setEdit(null); }}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
