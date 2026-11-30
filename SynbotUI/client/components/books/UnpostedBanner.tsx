import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { books } from "@/lib/books-api";

/**
 * Finance safety net. Every bill, payment and dispense is meant to post to the
 * books by itself; if one is ever missed (a dropped background posting), it must
 * not sit outside the books unseen. A 5-minute auto-sweep normally keeps this
 * empty — this surfaces anything still missing where the cashier/accountant
 * actually works, with one click to post it and complete the patient ledgers.
 */
export function UnpostedBanner() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [posting, setPosting] = useState(false);

  const { data } = useQuery({
    queryKey: ["billing-unposted"],
    queryFn: () => books.get<any[]>("/integrations/unposted"),
    refetchInterval: 120_000,
  });
  const items = Array.isArray(data) ? data : [];
  if (items.length === 0) return null;

  const postNow = async () => {
    setPosting(true);
    try {
      const to = new Date().toISOString().slice(0, 10);
      const res = await books.post<any>("/integrations/backfill", { date_from: "2016-01-01", date_to: to });
      toast({
        title: "Posted to the books",
        description: `${res?.summary?.POSTED ?? 0} record(s) posted. Receivables and the patient ledgers are now up to date.`,
      });
      qc.invalidateQueries({ queryKey: ["billing-unposted"] });
    } catch (e: any) {
      toast({ title: "Could not post", description: e?.message, variant: "destructive" });
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-400/50 bg-amber-50 px-4 py-2.5 dark:border-amber-500/40 dark:bg-amber-500/10">
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
      <span className="min-w-0 flex-1 text-sm text-amber-800 dark:text-amber-300">
        <strong>{items.length} record{items.length === 1 ? "" : "s"} not yet in the books.</strong>{" "}
        Every bill, payment and dispense should post automatically — these were missed. Post them so the books and the
        patient ledgers are complete.
      </span>
      <Button size="sm" variant="outline" className="gap-1.5 shrink-0" disabled={posting} onClick={postNow}>
        {posting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />} Post now
      </Button>
    </div>
  );
}
