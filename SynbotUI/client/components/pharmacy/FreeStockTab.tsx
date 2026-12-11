/**
 * Free stock (pharmacy meeting, Dec 2026): stock a supplier gave free - a trial, a donation, a short-dated lot.
 * It is received with "Free stock" ticked (no invoice, nil cost), kept as its own batch, sold at the drug's selling
 * price, and whatever is left at the pharmacy's cut-off (1 January) or at expiry is archived here, with the reason.
 * Only free stock can be archived: stock the hospital paid for leaves through an adjustment Finance approves.
 * FreeStockReminder is the pop-up: from December to mid-January, and whenever free stock is within 30 days of
 * expiry, it asks once per session whether to archive.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Gift } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

const fmtDate = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-");
const naira = (n: unknown) => `₦${Number(n ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

function useFreeStock() {
  return useQuery({ queryKey: ["pharmacy-free-stock"], queryFn: () => api.hospital.pharmacy.inventory.freeStock(), staleTime: 30_000 });
}

export function FreeStockTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useFreeStock();
  const [archiving, setArchiving] = useState<any | null>(null);
  const [reason, setReason] = useState("");
  const rows: any[] = data?.batches ?? [];
  const archived: any[] = data?.archived ?? [];

  const mut = useMutation({
    mutationFn: () => api.hospital.pharmacy.inventory.archiveFreeBatch(archiving.id, reason.trim()),
    onSuccess: (r: any) => {
      toast({ title: `Archived ${Number(r.quantity).toLocaleString()} of ${r.drug}`, description: `Batch ${r.batch_number} is off the shelf${r.journal ? ` (${r.journal})` : ""}.` });
      setArchiving(null); setReason("");
      void qc.invalidateQueries();
    },
    onError: (e: any) => toast({ title: "Could not archive", description: e?.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base"><Gift className="h-4 w-4 text-emerald-600" /> Free stock on the shelf ({rows.length})</CardTitle>
          <p className="text-sm text-muted-foreground">
            Stock received free: press <strong>Refill</strong> on a drug (or Add drug) and choose <strong>Free stock</strong> at the top. It sells at the drug's selling price with no cost against it.
            Archive what is left at your cut-off (for example 1 January) or when it expires: it leaves the shelf and the books, and the reason is kept.
            Only free stock can be archived here.
          </p>
        </CardHeader>
        <CardContent>
          {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">No free stock on the shelf.</p>
          ) : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead>Given by</TableHead><TableHead>Received</TableHead><TableHead>Expiry</TableHead>
                <TableHead className="text-right">Received</TableHead><TableHead className="text-right">Left</TableHead><TableHead className="text-right">Sells for</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>{rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.drug}{r.strength ? ` ${r.strength}` : ""}</TableCell>
                  <TableCell className="font-mono text-xs">{r.batch_number}</TableCell>
                  <TableCell className="text-xs">{r.supplier || "-"}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{fmtDate(r.received_at)}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{fmtDate(r.expiry_date)} {r.expiring && <Badge variant="destructive" className="ml-1">expiring</Badge>}</TableCell>
                  <TableCell className="text-right">{Number(r.quantity_received ?? 0).toLocaleString()}</TableCell>
                  <TableCell className="text-right font-medium">{Number(r.quantity_on_hand).toLocaleString()}</TableCell>
                  <TableCell className="text-right">{r.selling_price ? naira(r.selling_price) : "-"}</TableCell>
                  <TableCell><Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => { setArchiving(r); setReason(data?.year_end ? "Year-end: free stock left at cut-off" : ""); }}>
                    <Archive className="h-3 w-3" /> Archive the rest</Button></TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {archived.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Archived free stock</CardTitle></CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead className="text-right">Archived</TableHead><TableHead>When</TableHead><TableHead>By</TableHead><TableHead>Why</TableHead></TableRow></TableHeader>
              <TableBody>{archived.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.drug}</TableCell><TableCell className="font-mono text-xs">{r.batch_number}</TableCell>
                  <TableCell className="text-right">{Number(r.archived_qty ?? 0).toLocaleString()}</TableCell>
                  <TableCell className="text-xs">{fmtDate(r.archived_at)}</TableCell><TableCell className="text-xs">{r.archived_by || "-"}</TableCell>
                  <TableCell className="text-xs">{r.archive_reason}</TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive the rest of this free stock?</DialogTitle>
            <DialogDescription>
              {archiving && <>{Number(archiving.quantity_on_hand).toLocaleString()} of {archiving.drug}, batch {archiving.batch_number}, leave the shelf and can no longer be dispensed. The record stays with your reason.</>}
            </DialogDescription>
          </DialogHeader>
          <Input placeholder="Why (e.g. year-end cut-off, expired, trial over)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setArchiving(null)}>Cancel</Button>
            <Button disabled={reason.trim().length < 3 || mut.isPending} onClick={() => mut.mutate()}>Archive</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The pop-up: at year end (December to mid-January) or when free stock is within 30 days of expiry, once a session. */
export function FreeStockReminder({ onOpen }: { onOpen: () => void }) {
  const { data } = useFreeStock();
  const [open, setOpen] = useState(false);
  const rows: any[] = data?.batches ?? [];
  const expiring = rows.filter((r) => r.expiring).length;
  const due = rows.length > 0 && (data?.year_end || expiring > 0);
  useEffect(() => {
    if (due && !sessionStorage.getItem("free-stock-reminded")) { setOpen(true); sessionStorage.setItem("free-stock-reminded", "1"); }
  }, [due]);
  if (!due) return null;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm dark:border-emerald-500/40 dark:bg-emerald-500/10">
        <span><Gift className="mr-1 inline h-4 w-4 text-emerald-600" />{rows.length} free-stock batch{rows.length === 1 ? "" : "es"} on the shelf
          {data?.year_end ? " - archive what is left at your year-end cut-off." : ""}{expiring ? ` ${expiring} expiring within 30 days.` : ""}</span>
        <Button size="sm" variant="outline" className="h-7" onClick={onOpen}>Review free stock</Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Free stock to archive?</DialogTitle>
            <DialogDescription>
              {rows.length} batch{rows.length === 1 ? "" : "es"} received free {rows.length === 1 ? "is" : "are"} still on the shelf
              {data?.year_end ? ". At the year-end cut-off, archive what is left so it is not carried into the new year" : ""}
              {expiring ? `. ${expiring} expire${expiring === 1 ? "s" : ""} within 30 days` : ""}.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Later</Button>
            <Button onClick={() => { setOpen(false); onOpen(); }}>Review free stock</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
