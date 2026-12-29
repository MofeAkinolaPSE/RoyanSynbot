/**
 * Arrive a patient at the urology clinic (client, 22 Dec 2026): from the urology dashboard, as the main front desk
 * does. The visit opens at the Urology clinic; the urology consultation goes on urology's own bill (URB-), the
 * registration fee (when due) on Royan's, and the patient shows on the urology doctor's dashboard.
 *
 * Admin and urology, 23 Dec 2026: "like the front desk". The consultation is chosen (first visit, follow-up, review, or
 * none) and priced before arriving; what they came for is searched from urology's services, not pressed from a wall of
 * buttons; the doctor is searched by name.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIdentity, brand } from "@/lib/identity";
import { Loader2, Search, UserCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mrn } from "@/components/shared/Mrn";
import { Segmented } from "@/components/shared/Segmented";
import { SearchSelect } from "@/components/shared/SearchSelect";
import { useDoctorsToday } from "@/components/frontdesk/DoctorsToday";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

type PayerKind = "private" | "hmo" | "staff";
const payerOf = (p: any): PayerKind => (p?.patient_type === "hmo" ? "hmo" : p?.patient_type === "staff" ? "staff" : "private");
const nameOf = (p: any) => [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(" ");
const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;
const KINDS = [
  { value: "auto", label: "Automatic" }, { value: "initial", label: "First visit" }, { value: "follow_up", label: "Follow-up" },
  { value: "review", label: "Review" }, { value: "other", label: "No consultation" },
];

export function ArriveDialog({ open, patient: given, onClose }: { open: boolean; patient?: any; onClose: (done?: boolean) => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const uroCo = useIdentity().running("urology");
  const [term, setTerm] = useState("");
  const [patient, setPatient] = useState<any>(null);
  const [payer, setPayer] = useState<PayerKind>("private");
  const [doctorId, setDoctorId] = useState("");
  const [kind, setKind] = useState("auto");
  const [picked, setPicked] = useState<number[]>([]);
  const [complaint, setComplaint] = useState("");
  useEffect(() => {
    if (!open) return;
    setPatient(given ?? null); setPayer(payerOf(given)); setTerm(""); setComplaint(""); setDoctorId(""); setKind("auto"); setPicked([]);
  }, [open, given]);

  // urology's own services; the consultation is chosen under Visit, so it is not offered twice
  const svcQ = useQuery({ queryKey: ["urology-prices", uroCo], queryFn: () => api.hospital.coverage.services({ company: uroCo, limit: 2000 }),
    enabled: open, staleTime: 300_000 });
  const services: any[] = (svcQ.data?.services ?? []).filter((s: any) => s.is_active !== false && !/consult/i.test(s.name ?? ""));
  const chosen = picked.map((id) => services.find((s) => Number(s.id) === id)).filter(Boolean);

  const found = useQuery({ queryKey: ["uro-find", term], queryFn: () => api.hospital.patients.search(term.trim()),
    enabled: open && !patient && term.trim().length >= 2 });
  const results: any[] = found.data?.patients ?? found.data?.results ?? (Array.isArray(found.data) ? found.data : []);
  const doctorsQ = useDoctorsToday();
  const all: any[] = doctorsQ.data?.doctors ?? [];
  const urologists = all.filter((d) => /urolog/i.test(`${d.specialty ?? ""} ${d.department ?? ""}`));
  const others = all.filter((d) => !urologists.includes(d));

  // what will be billed, worked out as the front desk does (urology's consultation on urology's bill)
  const quoteQ = useQuery({
    queryKey: ["uro-arrive-quote", patient?.id, doctorId, kind, picked.join(","), payer],
    queryFn: () => api.hospital.billing.consultationQuote({
      patient_id: patient!.id, department: "OPD", doctor_id: doctorId || undefined, specialty: "Urology",
      kind: kind === "auto" ? undefined : kind, purpose: "specialist",
      service_ids: picked.length ? picked.join(",") : undefined, payer_type: payer,
    }),
    enabled: open && !!patient?.id,
  });
  const quote = quoteQ.data;

  const arrive = useMutation({
    mutationFn: () => api.hospital.queue.open({
      patient_id: patient.id, department: "OPD", encounter_type: "outpatient",
      chief_complaint: [...chosen.map((s: any) => s.name), complaint.trim()].filter(Boolean).join(", ") || undefined,
      payer_type: payer, doctor_id: doctorId || undefined, consultation_specialty: "Urology", visit_purpose: "specialist",
      visit_kind: kind === "auto" ? undefined : kind,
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
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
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
          <div className="grid gap-4 sm:grid-cols-2">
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
          </div>
          <div className="space-y-1.5" data-tour-id="uro-arrive-visit">
            <Label>Urology consultation</Label>
            <Segmented size="sm" label="Urology consultation" value={kind} onChange={setKind} options={KINDS} />
            {kind === "auto" && quote?.consultation?.kind && (
              <p className="text-xs text-muted-foreground">Worked out from their visits: {String(quote.consultation.kind).replace(/_/g, " ")}.</p>
            )}
          </div>
          <div className="space-y-1.5" data-tour-id="uro-arrive-services">
            <Label>What they came for</Label>
            <SearchSelect label="What they came for" value="" placeholder="Search urology's services…" searchPlaceholder="Type a service, e.g. stent, cystoscopy"
              onChange={(v) => { const id = Number(v); if (id && !picked.includes(id)) setPicked((p) => [...p, id]); }}
              options={services.filter((s) => !picked.includes(Number(s.id))).map((s) => ({
                value: String(s.id), label: s.name, also: s.service_code ?? undefined,
                note: Number(s.base_price ?? s.price) ? naira(s.base_price ?? s.price) : "no price yet" }))} />
            {chosen.length > 0 && (
              <ul className="space-y-1">
                {chosen.map((s: any) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                    <span className="min-w-0 truncate">{s.name}</span>
                    <Button type="button" variant="ghost" size="sm" className="h-6 w-6 shrink-0 p-0" aria-label={`Take off ${s.name}`}
                      onClick={() => setPicked((p) => p.filter((x) => x !== Number(s.id)))}><X className="h-3.5 w-3.5" /></Button>
                  </li>
                ))}
              </ul>
            )}
            <Input id="uro-complaint" placeholder="Anything else for the doctor, e.g. PSA result" value={complaint} onChange={(e) => setComplaint(e.target.value)} />
          </div>
          {patient && (quoteQ.isLoading ? <p className="text-xs text-muted-foreground">Working out the fee…</p> : quote && (
            <div className="space-y-0.5 rounded-md border bg-muted/30 px-3 py-2 text-sm" data-tour-id="uro-arrive-bill">
              {(quote.lines ?? []).map((l: any, i: number) => (
                <div key={i} className="flex justify-between gap-3">
                  <span className="min-w-0">{l.description}{l.source === "registration" ? brand(" (new patient, Royan's bill)") : ""}{l.not_covered ? " · not covered, the patient pays" : ""}</span>
                  <span className="shrink-0 tabular-nums">{naira(l.amount)}</span>
                </div>
              ))}
              {(quote.lines ?? []).length === 0 && <p className="text-muted-foreground">Nothing to pay for this visit.</p>}
              <div className="flex justify-between border-t pt-1 font-semibold">
                <span>{payer === "private" ? "To pay at the cashier" : "Bill for this visit"}</span><span className="tabular-nums">{naira(quote.total)}</span>
              </div>
            </div>
          ))}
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
