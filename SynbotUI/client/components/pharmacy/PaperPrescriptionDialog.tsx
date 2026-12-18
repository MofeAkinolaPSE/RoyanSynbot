import { NotInStock } from "@/components/pharmacy/NotInStock";
import { Mrn, cardOf } from "@/components/shared/Mrn";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { openScannedNote } from "@/components/patient/ScannedNotes";
import { shrinkImage } from "@/lib/shrink-image";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
type Line = { id: number; name: string; unit?: string; price: number | null; on_hand: number; quantity: string; dosage: string; frequency: string; duration: string };

/**
 * A paper prescription (pharmacy meeting, Dec 2026): a physician clinic - a visiting specialist who does not use the
 * system - writes on paper, and the pharmacy enters it here. It opens a pharmacy visit for the patient with the drugs
 * as prescriptions, raises the bill (an HMO patient's goes to the HMO, a private patient pays at the cashier), and the
 * drugs show on the pharmacy queue to dispense - so the stock, the bill and the claim all follow, and the patient signs
 * for what was given. The list shows today's queue, the physician's and other specialist clinics first, and those in a bed;
 * nobody else, to avoid a mix-up (client, 18 Dec 2026). The doctor's sheet can be photographed here too.
 */
export function PaperPrescriptionDialog({ open, onClose, initial }: {
  open: boolean; onClose: (done?: boolean) => void;
  /** Opened from a patient of the physician's clinic: already chosen. */
  initial?: { patient_id: number; patient_name?: string; mrn?: string; clinic_specialty?: string | null; consulting_doctor?: string | null; queue_number?: string | null; sheets?: number[] | null } | null;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [patient, setPatient] = useState<any | null>(null);
  const [prescriber, setPrescriber] = useState("");
  const [dq, setDq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const reset = () => { setQ(""); setPatient(null); setPrescriber(""); setDq(""); setLines([]); setSheet(null); };
  const [sheet, setSheet] = useState<File | null>(null);
  useEffect(() => {
    if (!open || !initial) return;
    setPatient({ ...initial, id: initial.patient_id, full_name: initial.patient_name });
    setPrescriber(initial.consulting_doctor ?? "");
  }, [open, initial]);

  const drugBox = useRef<HTMLInputElement>(null);
  const sheetBox = useRef<HTMLInputElement>(null);
  const found = useQuery({ queryKey: ["paper-rx-inpatients"], queryFn: () => api.hospital.queue.listInpatients(), enabled: open, staleTime: 30_000 });
  const today = useQuery({ queryKey: ["clinical-queue", "paper-rx"], queryFn: () => api.hospital.queue.list({ within_hours: 24, exclude_inpatients: true, limit: 200 }), enabled: open, staleTime: 15_000 });
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const onWard: any[] = ((found.data as any)?.inpatients ?? (found.data as any)?.encounters ?? []).filter((p: any) => p.patient_id);
  const onQueue: any[] = [...((today.data as any)?.encounters ?? [])].sort((a, b) => Number(!!b.clinic_specialty) - Number(!!a.clinic_specialty));
  const matches = [...onQueue, ...onWard].filter((p, i, all) => all.findIndex((x) => Number(x.patient_id) === Number(p.patient_id)) === i).filter((p) => { const t = `${p.patient_name} ${p.mrn} ${cardOf(p.mrn) ?? ""} ${p.ward_name ?? ""} ${p.bed_number ?? ""} ${p.clinic_specialty ?? ""} ${p.queue_number ?? ""}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  const place = (p: any) => !p.ward_name && !p.bed_number ? [p.clinic_specialty ?? p.department, p.queue_number].filter(Boolean).join(" · ") : [p.ward_name, p.bed_number && `bed ${p.bed_number}`].filter(Boolean).join(", ");
  const drugs = useQuery({ queryKey: ["paper-rx-drugs", dq], queryFn: () => api.hospital.billing.counterDrugs(dq.trim(), true),
                           enabled: open && dq.trim().length >= 2, staleTime: 30_000 });
  const options: any[] = (drugs.data?.drugs ?? []).filter((d: any) => !lines.some((l) => l.id === d.id));

  const save = useMutation({
    mutationFn: async () => {
      const r: any = await api.hospital.billing.serviceVisit({
      patient_id: Number(patient.id), lab_tests: [], paper_prescriber: prescriber.trim(),
      drugs: lines.map((l) => ({ formulary_id: l.id, quantity: Number(l.quantity), dosage: l.dosage.trim() || undefined,
                                 frequency: l.frequency.trim() || undefined, duration: l.duration.trim() || undefined })),
      });
      if (sheet) {
        try {
          await api.hospital.clinical.addScannedNote({ patient_id: Number(patient.id), encounter_id: r?.encounter?.id, kind: "physician_note", written_by: prescriber.trim() }, await shrinkImage(sheet));
        } catch (e: any) { toast({ title: "The drugs are entered, but the sheet was not saved", description: e?.message, variant: "destructive" }); }
      }
      return r;
    },
    onSuccess: (r: any) => {
      const bills: any[] = (r?.bills ?? []).map((b: any) => b?.bill ?? b).filter(Boolean);
      toast({ title: "Paper prescription entered - on the pharmacy queue",
              description: bills.length ? `Bill ${bills.map((b) => b.bill_number).filter(Boolean).join(", ")}. Dispense each drug, then the patient signs.` : undefined });
      for (const k of ["pharmacy-rx", "pharmacy-stats", "hospital-bills", "clinical-queue", "paper-clinic"]) void qc.invalidateQueries({ queryKey: [k] });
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
          <DialogDescription>For a doctor who wrote on paper, such as a physician on a continuation sheet. The drugs go on the pharmacy queue and on this visit's bill, and an HMO patient signs for them as usual.</DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <Label>Patient <span className="text-red-600">*</span></Label>
          {patient ? (
            <div className="flex items-center justify-between rounded-md border-2 border-primary/40 px-3 py-2 text-sm">
              <span><span className="font-medium">{patient.full_name ?? `${patient.first_name ?? ""} ${patient.last_name ?? ""}`}</span>
                <span className="text-muted-foreground"> · <Mrn v={patient.mrn} />{place(patient) ? ` · ${place(patient)}` : ""}</span></span>
              <Button size="sm" variant="ghost" onClick={() => setPatient(null)}>Change</Button>
            </div>
          ) : (
            <>
              <Input placeholder="Find by name, hospital number, clinic or ward" value={q} onChange={(e) => setQ(e.target.value)} />
              <div className="max-h-48 overflow-y-auto rounded-md border">
                {(found.isLoading || today.isLoading) && <p className="p-2 text-xs text-muted-foreground">Loading the patients…</p>}
                {!found.isLoading && !today.isLoading && matches.length === 0 && <p className="p-2 text-xs text-muted-foreground">{words.length ? `Nobody on today's queue or on admission matches “${q}”. Register them at the front desk first.` : "Nobody is on the queue or on admission now."}</p>}
                {matches.map((p: any) => (
                  <button key={`${p.patient_id}`} type="button" onClick={() => { setPatient({ ...p, id: p.patient_id, full_name: p.patient_name }); if (p.clinic_specialty && p.consulting_doctor && !prescriber) setPrescriber(p.consulting_doctor); }} className="flex w-full items-center justify-between gap-2 border-b px-3 py-1.5 text-left text-sm last:border-0 hover:bg-muted/60">
                    <span className="min-w-0 truncate">{p.patient_name} <span className="text-muted-foreground">· <Mrn v={p.mrn} /></span></span>
                    <span className="shrink-0 text-xs text-teal-700 dark:text-teal-300">{place(p)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="space-y-1">
          <Label>Prescribed by <span className="text-red-600">*</span></Label>
          <StaffNameInput kind="doctor" value={prescriber} onChange={setPrescriber} placeholder="Choose the doctor, or type a visiting doctor's name" />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          {(patient?.sheets ?? []).map((id: number, i: number) => (
            <Button key={id} type="button" size="sm" variant="outline" onClick={() => void openScannedNote(id)}>Open the doctor's sheet{patient.sheets.length > 1 ? ` ${i + 1}` : ""}</Button>
          ))}
          <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => sheetBox.current?.click()}><Camera className="h-3.5 w-3.5" /> {sheet ? "Change the picture" : "Add a picture or scan of the sheet"}</Button>
          <input ref={sheetBox} type="file" accept="image/*,application/pdf" className="hidden" aria-label="The doctor's sheet" onChange={(e) => { setSheet(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          <span className="text-xs text-muted-foreground">{sheet ? sheet.name : "Optional. It is kept on the patient's record."}</span>
        </div>

        <div className="space-y-1">
          <Label>Drugs{lines.length > 0 && <span className="font-normal text-muted-foreground"> · {lines.length} on this prescription</span>}</Label>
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
          {lines.length > 0 && (
            <Button type="button" variant="outline" size="sm" className="w-full gap-1.5 border-dashed" onClick={() => { drugBox.current?.focus(); drugBox.current?.scrollIntoView({ block: "center" }); }}>
              <Plus className="h-4 w-4" /> Add another drug
            </Button>
          )}
          <Input ref={drugBox} placeholder={lines.length ? "Find the next drug" : "Find a drug"} value={dq} onChange={(e) => setDq(e.target.value)} />
          {dq.trim().length >= 2 && (
            <div className="max-h-40 overflow-y-auto rounded-md border">
              {options.slice(0, 15).map((d: any) => (
                <button key={d.id} type="button" className="flex w-full items-center justify-between gap-2 border-b px-3 py-1.5 text-left text-sm last:border-0 hover:bg-muted/60"
                  onClick={() => { setLines((ls) => [...ls, { id: d.id, name: d.name, unit: d.unit, price: d.price, on_hand: Number(d.on_hand ?? 0), quantity: "1", dosage: "", frequency: "", duration: "" }]); setDq(""); }}>
                  <span className="min-w-0 truncate"><Plus className="mr-1 inline h-3 w-3" />{d.name}</span>
                  <span className="shrink-0 text-xs">{d.price != null ? naira(d.price) : "no price"} · {Number(d.on_hand ?? 0) > 0 ? `${Number(d.on_hand).toLocaleString()} in stock` : <span className="text-red-600">out of stock</span>}</span>
                </button>
              ))}
              <NotInStock data={drugs.data} />
            </div>
          )}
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
