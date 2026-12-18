import { NotInStock } from "@/components/pharmacy/NotInStock";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pill, ShoppingBasket, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

type Line = { id: number; name: string; unit?: string; on_hand: number; drug: boolean; charge: boolean; quantity: string; dose: string };

/** A medicine for a patient, or something the ward uses (gloves, gauze, Dettol). */
const isDrug = (d: any) => d.charge_to_patient !== false && (d.category ?? "drug") !== "consumable";

/**
 * Ask the pharmacy. What is asked decides where it goes, so the nurse does not have to (client, 14 Dec 2026):
 *   - a consumable is a requisition: the pharmacy issues it and records who collected it;
 *   - a drug for a patient goes on that patient's prescriptions, which the pharmacy gives from and bills to the stay.
 */
export function RequisitionDialog({ open, onClose, patient, wardName }: {
  open: boolean; onClose: () => void; patient?: { id: number | string; name?: string } | null; wardName?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [place, setPlace] = useState("");
  const [urgency, setUrgency] = useState("routine");
  const [notes, setNotes] = useState("");
  const [orderedBy, setOrderedBy] = useState("");
  const [dq, setDq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const reset = () => { setPlace(""); setUrgency("routine"); setNotes(""); setOrderedBy(""); setDq(""); setLines([]); };

  const places = useQuery({ queryKey: ["requisition-departments"], queryFn: () => api.hospital.pharmacy.requisitions.departments(),
                            enabled: open && !wardName, staleTime: 600_000 });
  const drugs = useQuery({ queryKey: ["requisition-drugs", dq], queryFn: () => api.hospital.billing.counterDrugs(dq.trim(), true),
                           enabled: open && dq.trim().length >= 2, staleTime: 30_000 });
  // consumables first: that is what the ward mostly asks for
  const options: any[] = (drugs.data?.drugs ?? []).filter((d: any) => !lines.some((l) => l.id === d.id))
    .sort((a: any, b: any) => Number(isDrug(a)) - Number(isDrug(b)));
  const theirDrugs = patient ? lines.filter((l) => l.drug) : [];

  const save = useMutation({
    mutationFn: () => api.hospital.pharmacy.requisitions.create({
      department: place === "Theatre" ? "THEATRE" : "WARD", ward_name: wardName || place || undefined, urgency,
      notes: notes.trim() || undefined, ordered_by: orderedBy.trim() || undefined,
      lines: lines.map((l) => ({ formulary_id: l.id, quantity: Number(l.quantity), dose: l.dose.trim() || undefined,
                                 patient_id: patient && l.charge ? Number(patient.id) : undefined })),
    }),
    onSuccess: (r: any) => {
      const rx: any[] = r?.prescriptions ?? [];
      const running = rx.filter((d) => d.already_running).map((d) => d.drug_name);
      toast({
        title: "Sent to the pharmacy",
        description: [
          r?.id ? "You will be told when the items are ready to collect." : "",
          rx.length > running.length ? `The drug is on ${patient?.name ?? "the patient"}'s prescriptions.` : "",
          running.length ? `${running.join(", ")} is already running: the pharmacy is told more is needed.` : "",
        ].filter(Boolean).join(" "),
      });
      for (const k of ["requisitions", "stay-drugs", "stay-activity", "encounter-charges", "pharmacy-prescriptions"])
        void qc.invalidateQueries({ queryKey: [k] });
      reset();
      onClose();
    },
    onError: (e: any) => toast({ title: "Could not send it", description: e?.message, variant: "destructive" }),
  });
  const ready = lines.length > 0 && lines.every((l) => Number(l.quantity) > 0);
  const set = (id: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const add = (d: any) => {
    setLines((ls) => [...ls, { id: d.id, name: d.name, unit: d.unit, on_hand: d.on_hand, drug: isDrug(d),
                               charge: d.charge_to_patient !== false, quantity: "1", dose: "" }]);
    setDq("");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ask the pharmacy{patient?.name ? ` · ${patient.name}` : ""}</DialogTitle>
          <DialogDescription>
            {patient ? "Consumables come to the ward. A drug goes on this patient's prescriptions and their bill."
              : "Consumables for the ward. For a patient's drug, open the patient's bed and ask from there."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label>What do you need?</Label>
          <Input autoFocus value={dq} placeholder="Search, e.g. gloves, cannula, ceftriaxone" onChange={(e) => setDq(e.target.value)} />
          {dq.trim().length >= 2 && (
            <div className="max-h-56 overflow-y-auto rounded-md border bg-card text-sm">
              {drugs.isFetching && <p className="flex items-center gap-2 p-2 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…</p>}
              {options.map((d) => (
                <button key={d.id} type="button" className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left last:border-0 hover:bg-muted" onClick={() => add(d)}>
                  <span className="flex min-w-0 items-center gap-2">
                    {isDrug(d) ? <Pill className="h-3.5 w-3.5 shrink-0 text-violet-600" /> : <ShoppingBasket className="h-3.5 w-3.5 shrink-0 text-teal-600" />}
                    <span className="truncate font-medium">{d.name}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{isDrug(d) ? "Drug" : "Consumable"} · {d.on_hand} in stock</span>
                </button>
              ))}
              {!drugs.isFetching && options.length === 0 && <p className="p-2 text-muted-foreground">Nothing in stock matches.</p>}
              <NotInStock data={drugs.data} />
            </div>
          )}
        </div>
        {lines.length > 0 && (
          <ul className="divide-y rounded-md border bg-card text-sm">
            {lines.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{l.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {patient && l.drug ? "Goes on the patient's prescriptions and bill"
                      : patient && l.charge ? "For this patient, on their bill" : l.drug ? "Ward stock (emergency tray)" : "Ward use, not charged"}
                    {Number(l.quantity) > l.on_hand && <span className="text-amber-700"> · only {l.on_hand} in stock</span>}
                  </p>
                </div>
                {patient && l.drug && <Input className="h-9 w-36" placeholder="Dose, e.g. 1g IV" aria-label={`Dose of ${l.name}`} value={l.dose} onChange={(e) => set(l.id, { dose: e.target.value })} />}
                <Input className="h-9 w-20" type="number" min="0" aria-label={`Quantity of ${l.name}`} value={l.quantity} onChange={(e) => set(l.id, { quantity: e.target.value })} />
                <Badge variant="secondary" className="min-w-14 justify-center">{l.unit ?? "unit"}</Badge>
                <button type="button" aria-label={`Remove ${l.name}`} className="text-muted-foreground hover:text-foreground" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}>
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="req-soon">How soon</Label>
            <select id="req-soon" className="h-10 w-full rounded-md border border-input bg-card px-2 text-sm" value={urgency} onChange={(e) => setUrgency(e.target.value)}>
              <option value="routine">Routine</option><option value="urgent">Urgent</option><option value="stat">Now (stat)</option>
            </select></div>
          {!wardName && (
            <div className="space-y-1"><Label htmlFor="req-place">Where to</Label>
              <select id="req-place" className="h-10 w-full rounded-md border border-input bg-card px-2 text-sm" value={place} onChange={(e) => setPlace(e.target.value)}>
                <option value="">The ward</option>
                {(places.data?.wards ?? []).map((w) => <option key={w} value={w}>{w}</option>)}
                <option value="Theatre">Theatre</option>
              </select></div>
          )}
          {theirDrugs.length > 0 && (
            <div className="space-y-1"><Label htmlFor="req-doctor">Doctor who ordered the drug <span className="font-normal text-muted-foreground">(if known)</span></Label>
              <StaffNameInput kind="doctor" id="req-doctor" value={orderedBy} onChange={setOrderedBy} /></div>
          )}
        </div>
        <Textarea rows={2} placeholder="Note for the pharmacy (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={() => { reset(); onClose(); }}>Cancel</Button>
          <Button disabled={!ready || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Send to the pharmacy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
