import { Mrn } from "@/components/shared/Mrn";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
type Line = { id: number; name: string; unit?: string; price: number | null; on_hand: number; quantity: string; dosage: string; frequency: string; duration: string };

/**
 * A paper prescription (pharmacy meeting, Dec 2026): a physician clinic - a visiting specialist who does not use the
 * system - writes on paper, and the pharmacy enters it here. It opens a pharmacy visit for the patient with the drugs
 * as prescriptions, raises the bill (an HMO patient's goes to the HMO, a private patient pays at the cashier), and the
 * drugs show on the pharmacy queue to dispense - so the stock, the bill and the claim all follow, and the patient signs
 * for what was given.
 */
export function PaperPrescriptionDialog({ open, onClose }: { open: boolean; onClose: (done?: boolean) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [patient, setPatient] = useState<any | null>(null);
  const [prescriber, setPrescriber] = useState("");
  const [dq, setDq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const reset = () => { setQ(""); setPatient(null); setPrescriber(""); setDq(""); setLines([]); };

  const found = useQuery({ queryKey: ["paper-rx-patient", q], queryFn: () => api.hospital.patients.search(q),
                           enabled: open && !patient && q.trim().length >= 2 });
  const matches: any[] = (found.data as any)?.patients ?? (Array.isArray(found.data) ? (found.data as any) : []);
  const drugs = useQuery({ queryKey: ["paper-rx-drugs", dq], queryFn: () => api.hospital.billing.counterDrugs(dq.trim(), true),
                           enabled: open && dq.trim().length >= 2, staleTime: 30_000 });
  const options: any[] = (drugs.data?.drugs ?? []).filter((d: any) => !lines.some((l) => l.id === d.id));

  const save = useMutation({
    mutationFn: () => api.hospital.billing.serviceVisit({
      patient_id: Number(patient.id), lab_tests: [], paper_prescriber: prescriber.trim(),
      drugs: lines.map((l) => ({ formulary_id: l.id, quantity: Number(l.quantity), dosage: l.dosage.trim() || undefined,
                                 frequency: l.frequency.trim() || undefined, duration: l.duration.trim() || undefined })),
    }),
    onSuccess: (r: any) => {
      const bills: any[] = (r?.bills ?? []).map((b: any) => b?.bill ?? b).filter(Boolean);
      toast({ title: "Paper prescription entered - on the pharmacy queue",
              description: bills.length ? `Bill ${bills.map((b) => b.bill_number).filter(Boolean).join(", ")}. Dispense each drug, then the patient signs.` : undefined });
      for (const k of ["pharmacy-rx", "pharmacy-stats", "hospital-bills", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] });
      reset();
      onClose(true);
    },
    onError: (e: any) => toast({ title: "Could not enter it", description: e?.message, variant: "destructive" }),
  });
  const ready = !!patient && prescriber.trim().length >= 3 && lines.length > 0 && lines.every((l) => Number(l.quantity) > 0);
  const set = (id: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, [k]: v } : l)));
  const total = lines.reduce((n, l) => n + (l.price ?? 0) * Number(l.quantity || 0), 0);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Enter a paper prescription</DialogTitle>
          <DialogDescription>From a physician clinic that wrote on paper. The drugs go on the pharmacy queue and the bill follows (HMO or private).</DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <Label>Patient</Label>
          {patient ? (
            <div className="flex items-center justify-between rounded-md border-2 border-primary/40 px-3 py-2 text-sm">
              <span><span className="font-medium">{patient.full_name ?? `${patient.first_name ?? ""} ${patient.last_name ?? ""}`}</span>
                <span className="text-muted-foreground"> · <Mrn v={patient.mrn} />{patient.payer_type ? ` · ${patient.payer_type}` : ""}</span></span>
              <Button size="sm" variant="ghost" onClick={() => setPatient(null)}>Change</Button>
            </div>
          ) : (
            <>
              <Input placeholder="Name, hospital number or phone" value={q} onChange={(e) => setQ(e.target.value)} />
              {q.trim().length >= 2 && (
                <div className="max-h-40 overflow-y-auto rounded-md border">
                  {found.isLoading && <p className="p-2 text-xs text-muted-foreground">Searching…</p>}
                  {!found.isLoading && matches.length === 0 && <p className="p-2 text-xs text-muted-foreground">No patient found - register them at the front desk first.</p>}
                  {matches.slice(0, 10).map((p: any) => (
                    <button key={p.id} type="button" onClick={() => setPatient(p)} className="block w-full border-b px-3 py-1.5 text-left text-sm last:border-0 hover:bg-muted/60">
                      {p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`} <span className="text-muted-foreground">· <Mrn v={p.mrn} /></span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="space-y-1">
          <Label>Prescribed by <span className="text-red-600">*</span></Label>
          <StaffNameInput kind="doctor" value={prescriber} onChange={setPrescriber} placeholder="Choose the doctor, or type a visiting doctor's name" />
        </div>

        <div className="space-y-1">
          <Label>Drugs</Label>
          <Input placeholder="Find a drug" value={dq} onChange={(e) => setDq(e.target.value)} />
          {dq.trim().length >= 2 && (
            <div className="max-h-40 overflow-y-auto rounded-md border">
              {options.slice(0, 15).map((d: any) => (
                <button key={d.id} type="button" className="flex w-full items-center justify-between gap-2 border-b px-3 py-1.5 text-left text-sm last:border-0 hover:bg-muted/60"
                  onClick={() => { setLines((ls) => [...ls, { id: d.id, name: d.name, unit: d.unit, price: d.price, on_hand: Number(d.on_hand ?? 0), quantity: "1", dosage: "", frequency: "", duration: "" }]); setDq(""); }}>
                  <span className="min-w-0 truncate"><Plus className="mr-1 inline h-3 w-3" />{d.name}</span>
                  <span className="shrink-0 text-xs">{d.price != null ? naira(d.price) : "no price"} · {Number(d.on_hand ?? 0) > 0 ? `${Number(d.on_hand).toLocaleString()} in stock` : <span className="text-red-600">out of stock</span>}</span>
                </button>
              ))}
            </div>
          )}
          {lines.map((l) => (
            <div key={l.id} className="rounded-md border p-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">{l.name}</span>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">{l.price != null ? `${naira(l.price)} per ${String(l.unit ?? "unit").toLowerCase()}` : "no price"}
                  <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}><X className="h-3.5 w-3.5" /></button></span>
              </div>
              <div className="mt-1 grid grid-cols-4 gap-1.5">
                <Input className="h-8" type="number" min="0" placeholder="Quantity" value={l.quantity} onChange={(e) => set(l.id, "quantity", e.target.value)} />
                <Input className="h-8" placeholder="Dose" value={l.dosage} onChange={(e) => set(l.id, "dosage", e.target.value)} />
                <Input className="h-8" placeholder="Frequency" value={l.frequency} onChange={(e) => set(l.id, "frequency", e.target.value)} />
                <Input className="h-8" placeholder="Duration" value={l.duration} onChange={(e) => set(l.id, "duration", e.target.value)} />
              </div>
            </div>
          ))}
          {lines.length > 0 && <p className="text-right text-sm">Total: <span className="font-semibold">{naira(total)}</span></p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => { reset(); onClose(); }}>Cancel</Button>
          <Button disabled={!ready || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Enter and bill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
