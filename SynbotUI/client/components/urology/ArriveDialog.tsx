/**
 * Arrive a patient at the urology clinic (client, 22 Dec 2026): from the urology dashboard, as the main front desk
 * does. The visit opens at the Urology clinic; the urology consultation goes on urology's own bill (URB-), the
 * registration fee (when due) on Royan's, and the patient shows on the urology doctor's dashboard.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search, UserCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mrn } from "@/components/shared/Mrn";
import { Segmented } from "@/components/shared/Segmented";
import { useDoctorsToday } from "@/components/frontdesk/DoctorsToday";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

type PayerKind = "private" | "hmo" | "staff";
const payerOf = (p: any): PayerKind => (p?.patient_type === "hmo" ? "hmo" : p?.patient_type === "staff" ? "staff" : "private");
const nameOf = (p: any) => [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(" ");

export function ArriveDialog({ open, patient: given, onClose }: { open: boolean; patient?: any; onClose: (done?: boolean) => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [term, setTerm] = useState("");
  const [patient, setPatient] = useState<any>(null);
  const [payer, setPayer] = useState<PayerKind>("private");
  const [doctorId, setDoctorId] = useState("");
  const [complaint, setComplaint] = useState("");
  useEffect(() => {
    if (!open) return;
    setPatient(given ?? null); setPayer(payerOf(given)); setTerm(""); setComplaint(""); setDoctorId("");
  }, [open, given]);

  const found = useQuery({ queryKey: ["uro-find", term], queryFn: () => api.hospital.patients.search(term.trim()),
    enabled: open && !patient && term.trim().length >= 2 });
  const results: any[] = found.data?.patients ?? found.data?.results ?? (Array.isArray(found.data) ? found.data : []);
  const doctorsQ = useDoctorsToday();
  const all: any[] = doctorsQ.data?.doctors ?? [];
  const urologists = all.filter((d) => /urolog/i.test(`${d.specialty ?? ""} ${d.department ?? ""}`));
  const others = all.filter((d) => !urologists.includes(d));

  const arrive = useMutation({
    mutationFn: () => api.hospital.queue.open({
      patient_id: patient.id, department: "OPD", encounter_type: "outpatient", chief_complaint: complaint.trim() || undefined,
      payer_type: payer, doctor_id: doctorId || undefined, consultation_specialty: "Urology", visit_purpose: "specialist",
    }),
    onSuccess: (data: any) => {
      const enc = data?.encounter ?? data;
      const bill = data?.bill?.bill;
      toast({ title: data?.already_active ? `${nameOf(patient)} is already on today's queue` : `Arrived at urology: ${enc?.queue_number ?? ""}`.trim(),
        description: bill?.bill_number ? `Bill ${bill.bill_number} is with the cashier.` : "They are on the urology doctor's dashboard." });
      void qc.invalidateQueries({ queryKey: ["urology-today"] });
      void qc.invalidateQueries({ queryKey: ["doctor-queue"] });
      onClose(true);
    },
    onError: (e: any) => toast({ title: "Could not arrive the patient", description: e?.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><UserCheck className="h-4 w-4 text-primary" /> Arrive a patient at urology</DialogTitle>
          <DialogDescription>The visit opens at the Urology clinic. The urology consultation goes on urology's own bill.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {patient ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-base font-semibold">{nameOf(patient)}</p>
                <p className="text-sm text-muted-foreground"><Mrn v={patient.mrn} />{patient.phone ? ` · ${patient.phone}` : ""}</p>
              </div>
              {!given && <Button variant="ghost" size="sm" className="gap-1" onClick={() => setPatient(null)}><X className="h-4 w-4" /> Change</Button>}
            </div>
          ) : (
            <div className="space-y-2">
              <Label>Find the patient</Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input autoFocus className="pl-8" placeholder="Name, hospital number, card or phone" value={term} onChange={(e) => setTerm(e.target.value)} />
              </div>
              {found.isFetching && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Looking…</p>}
              {term.trim().length >= 2 && !found.isFetching && !results.length && (
                <p className="text-sm text-muted-foreground">Nobody by that. Register them first (Register a patient).</p>
              )}
              <ul className="max-h-56 divide-y overflow-y-auto rounded-md border empty:hidden">
                {results.slice(0, 12).map((p) => (
                  <li key={p.id}>
                    <button className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted/50"
                      onClick={() => { setPatient(p); setPayer(payerOf(p)); }}>
                      <span className="truncate font-medium">{nameOf(p)}</span>
                      <span className="shrink-0 text-sm text-muted-foreground"><Mrn v={p.mrn} /></span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="space-y-1.5">
            <Label>Who pays</Label>
            <Segmented size="sm" label="Who pays" value={payer} onChange={(v) => setPayer(v as PayerKind)}
              options={[{ value: "private", label: "Private" }, { value: "hmo", label: "HMO" }, { value: "staff", label: "Staff" }]} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="uro-doctor">Doctor</Label>
            <select id="uro-doctor" className="h-9 w-full rounded-md border border-input bg-card px-2 text-sm" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
              <option value="">Any urology doctor</option>
              {urologists.length > 0 && <optgroup label="Urology">{urologists.map((d) => <option key={d.id} value={d.id}>{d.full_name}{d.on_seat ? "" : " (not on seat)"}</option>)}</optgroup>}
              {others.length > 0 && <optgroup label="Other doctors">{others.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}</optgroup>}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="uro-complaint">What they came for</Label>
            <Input id="uro-complaint" placeholder="e.g. stent removal, PSA result, review" value={complaint} onChange={(e) => setComplaint(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose()}>Cancel</Button>
          <Button disabled={!patient || arrive.isPending} onClick={() => arrive.mutate()}>
            {arrive.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Arrive at urology
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
