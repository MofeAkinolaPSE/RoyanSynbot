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
import { SearchSelect } from "@/components/shared/SearchSelect";
import { cn } from "@/lib/utils";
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
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => {
    if (!open) return;
    setPatient(given ?? null); setPayer(payerOf(given)); setTerm(""); setComplaint(""); setDoctorId(""); setPicked([]);
  }, [open, given]);
  // urology's own services, to press instead of typing (admin, 23 Dec 2026: "it will be around the same services")
  const svcQ = useQuery({ queryKey: ["urology-prices"], queryFn: () => api.hospital.coverage.services({ company: "UROLOGY", limit: 2000 }),
    enabled: open, staleTime: 300_000 });
  const services: any[] = (svcQ.data?.services ?? svcQ.data?.items ?? (Array.isArray(svcQ.data) ? svcQ.data : []))
    .filter((s: any) => s.is_active !== false && !/consult/i.test(s.name ?? s.service_name ?? ""));
  const svcName = (s: any) => s.name ?? s.service_name ?? "";
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const pickedNames = services.filter((s) => picked.includes(Number(s.id))).map(svcName);

  const found = useQuery({ queryKey: ["uro-find", term], queryFn: () => api.hospital.patients.search(term.trim()),
    enabled: open && !patient && term.trim().length >= 2 });
  const results: any[] = found.data?.patients ?? found.data?.results ?? (Array.isArray(found.data) ? found.data : []);
  const doctorsQ = useDoctorsToday();
  const all: any[] = doctorsQ.data?.doctors ?? [];
  const urologists = all.filter((d) => /urolog/i.test(`${d.specialty ?? ""} ${d.department ?? ""}`));
  const others = all.filter((d) => !urologists.includes(d));

  const arrive = useMutation({
    mutationFn: () => api.hospital.queue.open({
      patient_id: patient.id, department: "OPD", encounter_type: "outpatient",
      chief_complaint: [...pickedNames, complaint.trim()].filter(Boolean).join(", ") || undefined,
      payer_type: payer, doctor_id: doctorId || undefined, consultation_specialty: "Urology", visit_purpose: "specialist",
      service_ids: picked.length ? picked : undefined,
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
            <Label>Doctor</Label>
            <SearchSelect label="Doctor" value={doctorId} onChange={setDoctorId} placeholder="Any urology doctor" searchPlaceholder="Type a doctor's name…"
              options={[{ value: "", label: "Any urology doctor" },
                ...urologists.map((d) => ({ value: String(d.id), label: d.full_name, note: d.on_seat ? "Urology" : "Urology · not on seat" })),
                ...others.map((d) => ({ value: String(d.id), label: d.full_name, note: d.specialty ?? undefined }))]} />
          </div>
          <div className="space-y-1.5" data-tour-id="uro-arrive-services">
            <Label>What they came for</Label>
            {services.length > 0 && (
              <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                {services.map((s) => {
                  const on = picked.includes(Number(s.id));
                  return (
                    <button key={s.id} type="button" onClick={() => toggle(Number(s.id))} aria-pressed={on}
                      className={cn("rounded-full border px-2.5 py-1 text-sm", on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>
                      {svcName(s)}
                    </button>
                  );
                })}
              </div>
            )}
            {picked.length > 0 && <p className="text-xs text-muted-foreground">With the consultation, these go on urology's bill.</p>}
            <Input id="uro-complaint" placeholder="Anything else, e.g. PSA result, review" value={complaint} onChange={(e) => setComplaint(e.target.value)} />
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
