/**
 * Patients the front desk sent here with "Lab test only" or "Scan only (ScanCare)".
 *
 * The front desk does not pick the tests (user, 5 Dec 2026): the patient tells the attendant what they need. The
 * attendant picks all the tests / scans at once and presses Add: they are ordered, put on the cashier's bill (lab
 * tests on Royan's, scans on ScanCare's) and the patient leaves this card for the normal worklist (client, 17 Dec 2026:
 * patients stayed up here for days after their tests were billed).
 */
import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Plus, Receipt, Search, UserRound, X } from "lucide-react";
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
const price = (t: any) => (t.base_price ? `₦${Number(t.base_price).toLocaleString()}` : "no price");

function AddTests({ purpose, row, onDone }: { purpose: Purpose; row: any; onDone: () => void }) {
  const { toast } = useToast();
  const what = purpose === "lab" ? "test" : "scan";
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<any[]>([]);
  const results = useQuery({
    queryKey: ["walkin-catalog", purpose, term],
    queryFn: () => (purpose === "lab" ? api.hospital.lab.searchCatalog(term) : api.hospital.clinical.searchRadiologyCatalog(term || undefined)),
    enabled: term.trim().length >= 2,
  });
  const list: any[] = (results.data?.tests ?? []).slice(0, 12);
  const has = (t: any) => picked.some((p) => p.id === t.id);
  const toggle = (t: any) => setPicked((v) => (has(t) ? v.filter((p) => p.id !== t.id) : [...v, t]));

  const add = useMutation({
    mutationFn: async () => {
      const left = [...picked];
      for (const t of picked) {
        await (purpose === "lab"
          ? api.hospital.lab.placeOrder({ patient_id: row.patient_id, encounter_id: row.encounter_id, test_name: t.name,
              test_code: t.code || undefined, sample_type: t.specimen_type || undefined, urgency: "routine",
              notes: "Walk-in from the front desk" })
          : api.hospital.radiology.createOrder({ patient_id: row.patient_id, encounter_id: row.encounter_id, modality: t.modality || "other",
              radiology_catalog_id: t.id, test_name: t.name, urgency: "routine", ordered_by: "Walk-in from the front desk" }));
        left.shift();
        setPicked([...left]);      // a failure half way: only what is left is tried again
      }
      try {
        return { bill: await api.hospital.billing.sendToCashier(row.encounter_id) as any };
      } catch (e: any) {
        return { billError: e?.message || "The bill could not be made" };
      }
    },
    onSuccess: (d: any) => {
      const bills = (d.bill?.bills ?? []).map((b: any) => b?.bill?.bill_number).filter(Boolean).join(", ");
      if (d.billError) {
        toast({ title: `${row.patient_name} is in the order queue, but not on a bill yet`, variant: "destructive",
          description: `${d.billError}. The cashier can bill the waiting orders from Billing & Cashier.` });
      } else {
        toast({ title: `${row.patient_name} is in the order queue`, description: bills ? `Sent to the cashier, bill ${bills}` : "Sent to the cashier" });
      }
      onDone();
    },
    onError: (e: any) => { toast({ title: `Could not add the ${what}`, description: e?.message, variant: "destructive" }); },
  });

  return (
    <div className="space-y-2 rounded-md bg-muted/40 p-2">
      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <Input autoFocus className="h-9 bg-background pl-8 text-sm" value={term} onChange={(e) => setTerm(e.target.value)}
          placeholder={purpose === "lab" ? "Type a test, tick it, then type the next: FBC, malaria, widal…" : "Type a scan, tick it, then type the next: abdominal ultrasound, chest X-ray…"} />
      </div>
      {term.trim().length >= 2 && (
        <div className="max-h-52 overflow-y-auto rounded border bg-background">
          {results.isLoading ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Searching…</p>
            : list.length === 0 ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Nothing matches.</p>
            : list.map((t) => (
              <button key={t.id} type="button" disabled={add.isPending} onClick={() => toggle(t)}
                className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-muted/50">
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${has(t) ? "border-primary bg-primary text-primary-foreground" : ""}`}>
                  {has(t) && <Check className="h-3 w-3" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{t.name}{t.modality ? ` · ${t.modality}` : ""}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{price(t)}</span>
              </button>
            ))}
        </div>
      )}
      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {picked.map((t) => (
            <Badge key={t.id} variant="secondary" className="gap-1 text-xs">
              {t.name} · {price(t)}
              <button type="button" aria-label={`Remove ${t.name}`} disabled={add.isPending} onClick={() => toggle(t)}><X className="h-3 w-3" /></button>
            </Badge>
          ))}
          <Button size="sm" className="ml-auto h-8 gap-1.5" disabled={add.isPending} onClick={() => add.mutate()}>
            {add.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Receipt className="h-3.5 w-3.5" />}
            Add {picked.length === 1 ? `the ${what}` : `${picked.length} ${what}s`} and send to cashier
          </Button>
        </div>
      )}
    </div>
  );
}

export function FrontDeskWalkIns({ purpose }: { purpose: Purpose }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["front-desk-walk-ins", purpose], queryFn: () => api.hospital.queue.walkIns(purpose), refetchInterval: 30_000 });
  const rows: any[] = q.data?.walk_ins ?? [];
  const refresh = () => {
    setOpen(null);
    void qc.invalidateQueries({ queryKey: ["front-desk-walk-ins", purpose] });
    void qc.invalidateQueries({ queryKey: [purpose === "lab" ? "lab-orders" : "radiology-orders"] });
  };

  if (rows.length === 0) return null;
  return (
    <Card className="border-violet-400/40">
      <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
        <UserRound className="h-4 w-4 text-violet-600" />
        <CardTitle className="text-sm" data-tour-id="frontdesk-walkins">Sent from the front desk</CardTitle>
        <span className="text-xs text-muted-foreground">
          {purpose === "lab" ? "Add the tests the patient asks for; they are billed and move to the order queue"
            : "Add the scans the patient asks for; they go on the ScanCare bill and move to the worklist"}
        </span>
        <Badge variant="outline" className="ml-auto text-xs">{rows.length}</Badge>
      </CardHeader>
      <CardContent className="max-h-[420px] space-y-2 overflow-y-auto pt-0">
        {rows.map((r) => (
          <div key={r.encounter_id} className="space-y-1.5 rounded-md border px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{r.queue_number}</span>
              <span className="text-sm font-medium">{r.patient_name}</span>
              <span className="text-xs text-muted-foreground"><Mrn v={r.mrn} /> · waiting {since(r.created_at)}</span>
              {r.payer_type && r.payer_type !== "private" && <Badge variant="outline" className="text-xs">{r.payer_type === "staff" ? "RHS" : "HMO"}</Badge>}
              <Button size="sm" variant={open === r.encounter_id ? "outline" : "default"} className="ml-auto h-8 gap-1 text-xs"
                onClick={() => setOpen(open === r.encounter_id ? null : r.encounter_id)}>
                {open === r.encounter_id ? "Close" : <><Plus className="h-3.5 w-3.5" />{purpose === "lab" ? "Add tests" : "Add scans"}</>}
              </Button>
            </div>
            {open === r.encounter_id && <AddTests purpose={purpose} row={r} onDone={refresh} />}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
