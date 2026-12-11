import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

type Line = { id: number; name: string; unit?: string; on_hand: number; charge: boolean; quantity: string; forPatient: boolean };

/**
 * Ask the pharmacy (pharmacy meeting, Dec 2026): the ward's requisition in the app instead of on paper. The pharmacy is
 * notified and issues it; the nurse is told when it is ready. With a patient (from their bed), an item charged to
 * patients can be for them - it goes on their bill; everything else is the ward's own use, opened at cost.
 */
export function RequisitionDialog({ open, onClose, patient, defaultDepartment = "WARD" }: {
  open: boolean; onClose: () => void; patient?: { id: number | string; name?: string } | null; defaultDepartment?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [dept, setDept] = useState(defaultDepartment);
  const [ward, setWard] = useState("");
  const [urgency, setUrgency] = useState("routine");
  const [notes, setNotes] = useState("");
  const [dq, setDq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  useEffect(() => { if (open) setDept(defaultDepartment); }, [open, defaultDepartment]);
  const reset = () => { setWard(""); setUrgency("routine"); setNotes(""); setDq(""); setLines([]); };

  const depts = useQuery({ queryKey: ["requisition-departments"], queryFn: () => api.hospital.pharmacy.requisitions.departments(),
                           enabled: open, staleTime: 600_000 });
  const drugs = useQuery({ queryKey: ["requisition-drugs", dq], queryFn: () => api.hospital.billing.counterDrugs(dq.trim(), true),
                           enabled: open && dq.trim().length >= 2, staleTime: 30_000 });
  const options: any[] = (drugs.data?.drugs ?? []).filter((d: any) => !lines.some((l) => l.id === d.id));

  const save = useMutation({
    mutationFn: () => api.hospital.pharmacy.requisitions.create({
      department: dept, ward_name: ward.trim() || undefined, urgency, notes: notes.trim() || undefined,
      lines: lines.map((l) => ({ formulary_id: l.id, quantity: Number(l.quantity),
                                 patient_id: patient && l.forPatient && l.charge ? Number(patient.id) : undefined })),
    }),
    onSuccess: () => {
      toast({ title: "Sent to the pharmacy", description: "You will be told when it is ready to collect." });
      void qc.invalidateQueries({ queryKey: ["requisitions"] });
      reset();
      onClose();
    },
    onError: (e: any) => toast({ title: "Could not send it", description: e?.message, variant: "destructive" }),
  });
  const ready = lines.length > 0 && lines.every((l) => Number(l.quantity) > 0);
  const set = (id: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ask the pharmacy</DialogTitle>
          <DialogDescription>
            The pharmacy is notified and you are told when it is ready to collect.
            {patient ? ` Items charged to patients can be for ${patient.name ?? "this patient"} - they go on their bill.` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-3 gap-2">
          <div className="space-y-1"><Label className="text-xs">Unit</Label>
            <select className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={dept} onChange={(e) => setDept(e.target.value)}>
              {(depts.data?.departments ?? [{ code: "WARD", name: "Ward" }]).map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
            </select></div>
          <div className="space-y-1"><Label className="text-xs">Ward / room <span className="text-muted-foreground">(optional)</span></Label>
            <Input value={ward} placeholder="e.g. Female ward" onChange={(e) => setWard(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs">How soon</Label>
            <select className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={urgency} onChange={(e) => setUrgency(e.target.value)}>
              <option value="routine">Routine</option><option value="urgent">Urgent</option><option value="stat">Now (stat)</option>
            </select></div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Add an item</Label>
          <Input value={dq} placeholder="Search drugs and consumables (2+ letters)" onChange={(e) => setDq(e.target.value)} />
          {dq.trim().length >= 2 && (
            <div className="max-h-48 overflow-y-auto rounded-md border text-sm">
              {drugs.isFetching && <p className="flex items-center gap-2 p-2 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…</p>}
              {options.map((d) => (
                <button key={d.id} type="button" className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted"
                  onClick={() => { setLines((ls) => [...ls, { id: d.id, name: d.name, unit: d.unit, on_hand: d.on_hand, charge: d.charge_to_patient !== false,
                                                              quantity: "1", forPatient: !!patient && d.charge_to_patient !== false }]); setDq(""); }}>
                  <span>{d.name}</span>
                  <span className="text-xs text-muted-foreground">{d.on_hand} {d.unit ?? ""} in the pharmacy{d.charge_to_patient === false ? " · ward use" : ""}</span>
                </button>
              ))}
              {!drugs.isFetching && options.length === 0 && <p className="p-2 text-muted-foreground">Nothing found.</p>}
            </div>
          )}
        </div>
        {lines.length > 0 && (
          <ul className="divide-y rounded-md border text-sm">
            {lines.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 font-medium">{l.name}</span>
                <Input className="h-8 w-20" type="number" min="0" value={l.quantity} onChange={(e) => set(l.id, { quantity: e.target.value })} />
                <span className="w-16 text-xs text-muted-foreground">{l.unit ?? ""}</span>
                {patient && l.charge ? (
                  <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={l.forPatient}
                    onChange={(e) => set(l.id, { forPatient: e.target.checked })} /> for {patient.name ?? "the patient"} (billed)</label>
                ) : (
                  <span className="text-xs text-muted-foreground">{l.charge ? "ward stock" : "ward use - not charged"}</span>
                )}
                <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}>
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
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
