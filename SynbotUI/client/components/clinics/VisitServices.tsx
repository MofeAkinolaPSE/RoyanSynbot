import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, ReceiptText, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { WhoPays } from "@/components/billing/WhoPays";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const STATE: Record<string, [string, string]> = {
  not_billed: ["Waits for a price", "border-amber-500/50 text-amber-700 dark:text-amber-400"],
  to_pay: ["To pay at the cashier", "border-red-500/50 text-red-700 dark:text-red-400"],
  paid: ["Paid", "border-green-600/50 text-green-700 dark:text-green-400"],
  covered: ["On the HMO bill", "border-violet-500/50 text-violet-700 dark:text-violet-300"],
  released: ["Released by the cashier", "border-sky-500/50 text-sky-700 dark:text-sky-300"],
};

/** What a clinic does for the patient, from the price list (client, 17 Dec 2026): added here, it is at the cashier
 *  straight away, with the clinic's name on the bill, and the clinic sees when it is paid. */
export function VisitServicesButton({ encounterId, patient, payerType, className }: { encounterId: number | string; patient: string; payerType?: string | null; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" className={cn("h-7 gap-1 text-xs", className)} data-tour-id="clinic-services" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <ReceiptText className="h-3.5 w-3.5" /> Services
      </Button>
      {open && <VisitServices encounterId={encounterId} patient={patient} byHmo={payerType === "hmo" || payerType === "staff"} onClose={() => setOpen(false)} />}
    </>
  );
}

function VisitServices({ encounterId, patient, byHmo, onClose }: { encounterId: number | string; patient: string; byHmo: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 250); return () => clearTimeout(t); }, [text]);
  const [picked, setPicked] = useState<{ id: number; name: string; price: number; qty: number; patientPays: boolean }[]>([]);
  const here = useQuery({ queryKey: ["visit-services", String(encounterId)], queryFn: () => api.hospital.billing.visitServices(encounterId), refetchInterval: 20_000 });
  const list = useQuery({ queryKey: ["counter-services", "clinic", term], queryFn: () => api.hospital.coverage.services({ q: term, limit: 40 }), enabled: term.length >= 2, staleTime: 60_000 });
  const options = ((list.data?.services ?? []) as any[]).filter((s) => !["lab", "pharmacy", "imaging", "immunisation"].includes(s.category) && !picked.some((p) => p.id === s.id));
  const refresh = () => { for (const k of ["visit-services", "hospital-bills", "hospital-unbilled-encounters", "specialist-clinics", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const add = useMutation({
    mutationFn: () => api.hospital.billing.addVisitServices(encounterId, picked.map((p) => ({ service_id: p.id, quantity: p.qty, patient_pays: byHmo && p.patientPays }))),
    onSuccess: (r) => {
      toast({ title: r.bill ? `Sent to the cashier: ${r.bill.bill_number}` : "Added to the visit",
        description: [r.bill && Number(r.bill.patient_balance) > 0 ? `${naira(r.bill.patient_balance)} for the patient to pay` : null, r.unpriced?.length ? `No price yet for ${r.unpriced.join(", ")}: the cashier sets it.` : null].filter(Boolean).join(". ") || undefined });
      setPicked([]); setText(""); refresh();
    },
    onError: (e: any) => toast({ title: "Not added", description: e?.message, variant: "destructive" }),
  });
  const done = useMutation({ mutationFn: (id: number) => api.hospital.billing.visitServiceDone(encounterId, id), onSuccess: refresh,
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }) });
  const rows = here.data?.services ?? [];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" onClick={(e) => e.stopPropagation()}>
        <DialogHeader><DialogTitle>Services for {patient}</DialogTitle>
          <DialogDescription>Choose what the clinic is doing for the patient. It goes to the cashier straight away; here you see when it is paid.</DialogDescription></DialogHeader>
        {rows.length > 0 && (
          <div className="divide-y rounded-md border">
            {rows.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">{s.description}{Number(s.quantity) !== 1 && ` × ${Number(s.quantity)}`}</span>
                <Badge variant="outline" className={cn("text-xs", STATE[s.state]?.[1])}>{STATE[s.state]?.[0] ?? s.state}</Badge>
                {s.done_at ? <span className="inline-flex items-center gap-1 text-xs text-green-700 dark:text-green-400"><CheckCircle2 className="h-3.5 w-3.5" /> Done</span>
                  : <Button size="sm" variant="outline" className="h-7 text-xs" disabled={done.isPending} onClick={() => done.mutate(s.id)}>Mark done</Button>}
              </div>
            ))}
          </div>
        )}
        <div className="space-y-2">
          {picked.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1">{p.name}</span>
              <Input aria-label={`How many: ${p.name}`} type="number" min={1} className="h-7 w-16" value={p.qty} onChange={(e) => setPicked(picked.map((x) => (x === p ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))} />
              <span className="tabular-nums">{p.price ? naira(p.price * p.qty) : "no price"}</span>
              <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Remove ${p.name}`} onClick={() => setPicked(picked.filter((x) => x !== p))}><X className="h-3.5 w-3.5" /></Button>
              {byHmo && <WhoPays className="basis-full" patientPays={p.patientPays} onChange={(v) => setPicked(picked.map((x) => (x === p ? { ...x, patientPays: v } : x)))} />}
            </div>
          ))}
          <Input autoFocus placeholder="Search the price list (e.g. ECG, dressing, injection)" value={text} onChange={(e) => setText(e.target.value)} />
          {term.length >= 2 && (
            <div className="max-h-52 overflow-y-auto rounded-md border">
              {list.isLoading && <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin" /></div>}
              {!list.isLoading && options.length === 0 && <p className="px-3 py-3 text-xs text-muted-foreground">Not on the price list. Lab tests, scans, medicines and vaccines are ordered from their own pages.</p>}
              {options.map((s) => (
                <button key={s.id} type="button" className="flex w-full justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-muted"
                  onClick={() => { setPicked([...picked, { id: s.id, name: s.name, price: Number(s.base_price ?? 0), qty: 1, patientPays: false }]); setText(""); }}>
                  <span>{s.name}</span><span className="text-muted-foreground">{Number(s.base_price) ? naira(s.base_price) : "no price"}</span></button>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button disabled={!picked.length || add.isPending} onClick={() => add.mutate()}>{add.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Send to the cashier</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
