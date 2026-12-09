/**
 * Go live now (walkthrough, 9 Dec 2026): one button that switches Roy Books on and brings in everything the hospital
 * has done since the cut-over date, so the income statement, cash flow, receivables and payables show it at once.
 * Sage history loaded later is added up to its own date (the books are brought to Sage's trial balance there).
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Power } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act } from "@/components/books/kit";
import { books, Dict, monthStart } from "@/lib/books-api";

export function GoLiveButton({ size = "sm" }: { size?: "sm" | "default" }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(monthStart());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Dict | null>(null);
  const go = async () => {
    setBusy(true);
    const r = await act(() => books.post<Dict>("/setup/go-live", { cutover_date: date }), "Roy Books is live");
    setBusy(false);
    if (r) { setDone(r); void qc.invalidateQueries(); }
  };
  return (
    <>
      <Button size={size} className="gap-1.5" data-tour-id="books-go-live" onClick={() => { setDone(null); setOpen(true); }}>
        <Power className="h-3.5 w-3.5" /> Go live now
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Switch Roy Books on</DialogTitle></DialogHeader>
          {!done ? (
            <div className="space-y-3 text-sm">
              <p>From this date every bill, payment, discount, waiver, dispense, goods received and payroll posts to the books as it
                happens (accrual): the income statement, cash flow, balance sheet, receivables and payables show it straight away.
                What was done from this date until now is posted in one go.</p>
              <div className="space-y-1">
                <label className="text-xs font-medium">Live from (cut-over date)</label>
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-44" />
              </div>
              <p className="text-xs text-muted-foreground">The pharmacy's shelves become the opening stock the day before. When finance later uploads
                Sage up to the day before this date, its balances are added in and everything posted here stays.</p>
            </div>
          ) : (
            <div className="space-y-1 text-sm">
              <p>Live from <b>{String(done.cutover)}</b>. Opening stock: ₦{Number(done.opening_stock_value ?? 0).toLocaleString()}.</p>
              <p>Posted: {Object.entries((done.posted?.summary ?? {}) as Record<string, number>).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(", ") || "nothing to post"}
                {" "}of {done.posted?.processed ?? 0} records.</p>
              {(done.posted?.failed?.length ?? 0) > 0 && (
                <p className="text-amber-700">{done.posted.failed.length} could not post; they are listed under Close &amp; Controls with the reason and Retry.</p>
              )}
            </div>
          )}
          <DialogFooter>
            {!done ? (
              <>
                <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                <Button disabled={!date || busy} onClick={go}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Go live from this date</Button>
              </>
            ) : <Button onClick={() => setOpen(false)}>Done</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
