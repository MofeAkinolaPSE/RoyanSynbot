/**
 * Patients the front desk sent here with "Lab test only" or "Scan only (ScanCare)".
 *
 * The front desk does not pick the tests (user, 5 Dec 2026): the patient tells the attendant what they need. The
 * attendant adds the tests / scans to the visit, then sends the patient to the cashier - lab tests on the Royan
 * bill, scans on the ScanCare bill. Once paid, the sample is taken / the scan done from the normal worklist.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Receipt, Search, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

type Purpose = "lab" | "scan";

const since = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

function AddTest({ purpose, row, onDone }: { purpose: Purpose; row: any; onDone: () => void }) {
  const { toast } = useToast();
  const [term, setTerm] = useState("");
  const results = useQuery({
    queryKey: ["walkin-catalog", purpose, term],
    queryFn: () => (purpose === "lab" ? api.hospital.lab.searchCatalog(term) : api.hospital.clinical.searchRadiologyCatalog(term || undefined)),
    enabled: term.trim().length >= 2,
  });
  const list: any[] = (results.data?.tests ?? []).slice(0, 12);
  const add = useMutation({
    mutationFn: (t: any) =>
      purpose === "lab"
        ? api.hospital.lab.placeOrder({ patient_id: row.patient_id, encounter_id: row.encounter_id, test_name: t.name,
            test_code: t.code || undefined, sample_type: t.specimen_type || undefined, urgency: "routine",
            notes: "Walk-in from the front desk" })
        : api.hospital.radiology.createOrder({ patient_id: row.patient_id, encounter_id: row.encounter_id, modality: t.modality || "other",
            radiology_catalog_id: t.id, test_name: t.name, urgency: "routine", ordered_by: "Walk-in from the front desk" }),
    onSuccess: (_d, t) => { toast({ title: `${t.name} added` }); setTerm(""); onDone(); },
    onError: (e: any) => toast({ title: "Could not add it", description: e?.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-1">
      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <Input autoFocus className="h-8 pl-8 text-xs" value={term} onChange={(e) => setTerm(e.target.value)}
          placeholder={purpose === "lab" ? "Type the test, e.g. FBC, malaria, widal…" : "Type the scan, e.g. abdominal ultrasound, chest X-ray…"} />
      </div>
      {term.trim().length >= 2 && (
        <div className="max-h-44 overflow-y-auto rounded border bg-background">
          {results.isLoading ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Searching…</p>
            : list.length === 0 ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Nothing matches.</p>
            : list.map((t) => (
              <button key={t.id} type="button" disabled={add.isPending} onClick={() => add.mutate(t)}
                className="flex w-full items-center justify-between gap-2 px-2 py-1 text-left text-xs hover:bg-muted/50">
                <span className="truncate">{t.name}{t.modality ? ` · ${t.modality}` : ""}</span>
                <span className="shrink-0 text-muted-foreground">{t.base_price ? `₦${Number(t.base_price).toLocaleString()}` : "no price"}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function FrontDeskWalkIns({ purpose }: { purpose: Purpose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["front-desk-walk-ins", purpose], queryFn: () => api.hospital.queue.walkIns(purpose), refetchInterval: 30_000 });
  const rows: any[] = q.data?.walk_ins ?? [];
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["front-desk-walk-ins", purpose] });
    void qc.invalidateQueries({ queryKey: [purpose === "lab" ? "lab-orders" : "radiology-orders"] });
  };
  const cashier = useMutation({
    mutationFn: (encounterId: number) => api.hospital.billing.sendToCashier(encounterId),
    onSuccess: (d: any) => {
      const bills = (d?.bills ?? []).map((b: any) => b?.bill?.bill_number).filter(Boolean).join(", ");
      toast({ title: "Sent to the cashier", description: bills ? `Bill ${bills}` : undefined });
      refresh();
    },
    onError: (e: any) => toast({ title: "Could not bill it", description: e?.message, variant: "destructive" }),
  });

  if (!q.isLoading && rows.length === 0) return null;
  return (
    <Card className="border-violet-400/40">
      <CardHeader className="flex-row items-center gap-2 space-y-0 pb-2">
        <UserRound className="h-4 w-4 text-violet-600" />
        <CardTitle className="text-sm" data-tour-id="frontdesk-walkins">Sent from the front desk</CardTitle>
        <span className="text-xs text-muted-foreground">
          {purpose === "lab" ? "Lab test only - add the tests the patient asks for, then send them to the cashier"
            : "Scan only - add the scans, then send them to the cashier (ScanCare bill)"}
        </span>
        <Badge variant="outline" className="ml-auto text-xs">{rows.length}</Badge>
      </CardHeader>
      <CardContent className="space-y-2 pt-0">
        {q.isLoading && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading…</p>}
        {rows.map((r) => (
          <div key={r.encounter_id} className="space-y-1.5 rounded-md border px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{r.queue_number}</span>
              <span className="text-sm font-medium">{r.patient_name}</span>
              <span className="text-xs text-muted-foreground">{r.mrn} · waiting {since(r.created_at)}</span>
              {r.payer_type && r.payer_type !== "private" && <Badge variant="outline" className="text-xs">{r.payer_type === "staff" ? "RHS" : "HMO"}</Badge>}
              <div className="ml-auto flex gap-1.5">
                <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => setOpen(open === r.encounter_id ? null : r.encounter_id)}>
                  <Plus className="h-3.5 w-3.5" />{purpose === "lab" ? "Add test" : "Add scan"}
                </Button>
                <Button size="sm" className="h-7 gap-1 text-xs" disabled={r.unbilled === 0 || cashier.isPending}
                  title={r.unbilled === 0 ? "Nothing new to bill" : undefined} onClick={() => cashier.mutate(r.encounter_id)}>
                  <Receipt className="h-3.5 w-3.5" />Send to cashier{r.unbilled ? ` (${r.unbilled})` : ""}
                </Button>
              </div>
            </div>
            {r.orders.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {r.orders.map((o: any) => (
                  <Badge key={o.id} variant={o.billed ? "secondary" : "outline"} className="text-xs" title={o.billed ? "On a bill" : "Not billed yet"}>
                    {o.test_name}{o.billed ? " · billed" : ""}
                  </Badge>
                ))}
              </div>
            )}
            {open === r.encounter_id && <AddTest purpose={purpose} row={r} onDone={refresh} />}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
