import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PayerChooser, EMPTY_PAYER, payerFields, payerReady, type Payer } from "@/components/shared/PayerChooser";
import { FlaskConical, Loader2, Pill, Plus, ReceiptText, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
type Picked = { kind: "lab" | "drug"; id: number; name: string; price: number; qty: number };

/** A patient comes only for a lab test or to buy medicines over the counter (11 Dec 2026): the cashier finds or
 *  registers them, picks the tests / medicines, and one click opens the visit - no vitals, no doctor - on the lab queue
 *  (or the pharmacy's, medicines only), places the orders and raises the bill, which opens to take payment.
 *  Scans are booked at Scancare's own front desk. */
export function ServiceWalkIn({ open, onClose, initialClient }: {
  open: boolean; onClose: (bills?: any[]) => void; initialClient?: any | null;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [client, setClient] = useState<any | null>(null);
  useEffect(() => { if (open && initialClient) setClient(initialClient); }, [open, initialClient]);
  const [newClient, setNewClient] = useState<{ first_name: string; middle_name: string; last_name: string; phone: string; gender: string; date_of_birth: string } | null>(null);
  const [payer, setPayer] = useState<Payer>(EMPTY_PAYER);
  const [kind, setKind] = useState<"lab" | "drug">("lab");
  const [testQ, setTestQ] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [indication, setIndication] = useState("");
  const reset = () => { setQ(""); setClient(null); setNewClient(null); setPayer(EMPTY_PAYER); setKind("lab"); setTestQ(""); setPicked([]); setIndication(""); };

  const found = useQuery({ queryKey: ["service-walkin-client", q], queryFn: () => api.hospital.patients.search(q), enabled: open && q.trim().length >= 2 && !client });
  const matches: any[] = found.data?.patients ?? (Array.isArray(found.data) ? found.data : []);
  const labCat = useQuery({ queryKey: ["lab-catalog", testQ], queryFn: () => api.hospital.lab.listCatalog({ q: testQ.trim() || undefined }),
                            enabled: open && kind === "lab", staleTime: 60_000 });
  const drugCat = useQuery({ queryKey: ["counter-drugs", testQ], queryFn: () => api.hospital.billing.counterDrugs(testQ.trim() || undefined),
                             enabled: open && kind === "drug", staleTime: 60_000 });
  const options: Picked[] = (kind === "lab" ? labCat.data?.tests ?? [] : drugCat.data?.drugs ?? [])
    .map((t: any) => ({ kind, id: Number(t.id), name: t.name + (kind === "drug" && t.form && t.form !== "other" ? ` (${t.form})` : ""), price: Number(t.base_price ?? t.price ?? 0), qty: 1 }))
    .filter((t: Picked) => !picked.some((p) => p.kind === t.kind && p.id === t.id));
  const total = picked.reduce((n, p) => n + p.price * p.qty, 0);

  const save = useMutation({
    mutationFn: async () => {
      let patient = client;
      if (!patient && newClient) {
        const r = await api.hospital.patients.register({ ...newClient, date_of_birth: newClient.date_of_birth || undefined, address: undefined,
          ...payerFields(payer) } as any);
        if (r?.duplicate) throw new Error(`Already registered: ${(r.matches ?? []).map((m: any) => `${m.name} (${m.mrn})`).join(", ")}. Search for them instead.`);
        patient = r.patient;
      }
      if (!patient?.id) throw new Error("Choose or register the patient");
      return api.hospital.billing.serviceVisit({
        patient_id: Number(patient.id),
        lab_tests: picked.filter((p) => p.kind === "lab").map((p) => p.id),
        drugs: picked.filter((p) => p.kind === "drug").map((p) => ({ formulary_id: p.id, quantity: p.qty })),
        clinical_indication: indication.trim() || undefined,
      });
    },
    onSuccess: (r: any) => {
      const bills: any[] = (r?.bills ?? []).map((b: any) => b?.bill ?? b).filter(Boolean);   // each is {ok, bill, items}
      toast({ title: `On the lab queue${r?.encounter?.queue_number ? ` as ${r.encounter.queue_number}` : ""}`,
              description: bills.length ? `Bill ${bills.map((b) => b.bill_number).filter(Boolean).join(", ")} - take the payment.`
                                        : r?.unpriced?.length ? `No price on file for ${r.unpriced.join(", ")}.` : undefined });
      for (const k of ["hospital-bills", "hospital-unbilled-encounters", "clinical-queue", "lab-orders", "radiology-orders"])
        void qc.invalidateQueries({ queryKey: [k] });
      reset();
      onClose(bills);
    },
    onError: (e: any) => toast({ title: "Could not book the tests", description: e?.message, variant: "destructive" }),
  });
  const ready = (client || (newClient && newClient.first_name.trim() && newClient.last_name.trim() && newClient.phone.trim() && payerReady(payer)))
    && picked.length > 0;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FlaskConical className="h-4 w-4 text-primary" /> Lab / medicines walk-in</DialogTitle>
          <DialogDescription>For a patient who came only for a lab test or to buy medicines over the counter: no vitals and no doctor. Pick them, take the payment, and the patient goes to the lab (or the pharmacy). For a scan, send the patient to Scancare.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-xs">Patient</Label>
            {client ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>{client.first_name ?? client.patient_name} {client.last_name ?? ""} <span className="font-mono text-xs text-muted-foreground">{client.mrn ?? client.patient_mrn}</span></span>
                {!initialClient && <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setClient(null)}><X className="h-3.5 w-3.5" /></Button>}
              </div>
            ) : newClient ? (
              <div className="grid grid-cols-2 gap-2 rounded-md border p-3">
                <Input placeholder="First name" value={newClient.first_name} onChange={(e) => setNewClient({ ...newClient, first_name: e.target.value })} />
                <Input placeholder="Middle name" value={newClient.middle_name} onChange={(e) => setNewClient({ ...newClient, middle_name: e.target.value })} />
                <Input placeholder="Last name" value={newClient.last_name} onChange={(e) => setNewClient({ ...newClient, last_name: e.target.value })} />
                <Input placeholder="Phone" value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} />
                <select className="h-9 rounded-md border bg-background px-2 text-sm" value={newClient.gender} onChange={(e) => setNewClient({ ...newClient, gender: e.target.value })}>
                  <option value="female">Female</option><option value="male">Male</option></select>
                <div className="col-span-2 flex items-center gap-2"><Label className="text-xs">Date of birth</Label>
                  <Input type="date" className="w-44" value={newClient.date_of_birth} onChange={(e) => setNewClient({ ...newClient, date_of_birth: e.target.value })} />
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setNewClient(null)}>Search instead</Button></div>
                <div className="col-span-2 space-y-1 border-t pt-2"><Label className="text-xs">Who pays</Label><PayerChooser value={payer} onChange={setPayer} /></div>
              </div>
            ) : (
              <>
                <Input autoFocus placeholder="Search name, phone or hospital number" value={q} onChange={(e) => setQ(e.target.value)} />
                {matches.slice(0, 6).map((p) => (
                  <button key={p.id} className="block w-full rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setClient(p)}>
                    {p.first_name} {p.middle_name} {p.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /> · {p.phone ?? ""}</span></button>
                ))}
                <Button size="sm" variant="outline" onClick={() => setNewClient({ first_name: "", middle_name: "", last_name: "", phone: "", gender: "female", date_of_birth: "" })}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> New patient
                </Button>
              </>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs">Tests</Label>
              <div className="inline-flex rounded-md border bg-muted p-0.5 text-xs">
                {([["lab", "Lab tests", FlaskConical], ["drug", "Medicines (over the counter)", Pill]] as const).map(([k, label, Icon]) => (
                  <button key={k} type="button" onClick={() => setKind(k)}
                    className={cn("flex items-center gap-1 rounded px-3 py-1 font-medium", kind === k ? "bg-primary text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>
                    <Icon className="h-3.5 w-3.5" />{label}</button>
                ))}
              </div>
            </div>
            {picked.map((p) => (
              <div key={`${p.kind}:${p.id}`} className="flex items-center justify-between rounded-md border px-3 py-1.5 text-sm">
                <span className="flex items-center gap-1.5">{p.kind === "lab" ? <FlaskConical className="h-3.5 w-3.5 text-muted-foreground" /> : <Pill className="h-3.5 w-3.5 text-muted-foreground" />}{p.name}</span>
                <span className="flex items-center gap-2">
                  {p.kind === "drug" && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">Qty
                      <Input type="number" min={1} step={1} className="h-7 w-16 px-1.5 text-sm" value={p.qty}
                        onChange={(e) => setPicked(picked.map((x) => (x === p ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))} />
                      {p.price ? `× ${naira(p.price)} =` : ""}</span>
                  )}
                  {p.price ? naira(p.price * p.qty) : <span className="text-xs text-amber-600">no price</span>}
                  <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setPicked(picked.filter((x) => x !== p))}><X className="h-3.5 w-3.5" /></Button></span>
              </div>
            ))}
            <Input placeholder={kind === "lab" ? "Search lab tests (e.g. FBC, malaria, urinalysis)" : "Search medicines (e.g. paracetamol, ORS, vitamin C)"} value={testQ} onChange={(e) => setTestQ(e.target.value)} />
            <div className="max-h-48 overflow-y-auto rounded-md border">
              {(kind === "lab" ? labCat.isLoading : drugCat.isLoading) && <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin" /></div>}
              {options.slice(0, 40).map((t) => (
                <button key={`${t.kind}:${t.id}`} className="flex w-full justify-between px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setPicked([...picked, t])}>
                  <span>{t.name}</span><span className="text-muted-foreground">{t.price ? naira(t.price) : "no price"}</span></button>
              ))}
            </div>
          </div>
          <Input placeholder="Clinical indication / note for the lab (optional)" value={indication} onChange={(e) => setIndication(e.target.value)} />
        </div>
        <DialogFooter className="items-center">
          <span className="mr-auto text-sm font-semibold">Total {naira(total)}</span>
          <Button disabled={!ready || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}<ReceiptText className="mr-1 h-4 w-4" /> Bill and send on
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
