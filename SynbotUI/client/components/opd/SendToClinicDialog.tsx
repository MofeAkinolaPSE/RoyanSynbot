/**
 * Send a patient on to another clinic in the same visit (client, 18 Dec 2026): the general practitioner refers them to the
 * physician, who is here now. The visit, its number and its bill stay; the patient waits on the other clinic's queue.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const field = "h-10 w-full rounded-md border bg-background px-3 text-sm";

export function SendToClinicDialog({ visit, onClose, onSent }: {
  visit: { id: number | string; patient_name?: string | null; queue_number?: string | null; clinic_specialty?: string | null };
  onClose: () => void; onSent?: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [to, setTo] = useState("");
  const [doctor, setDoctor] = useState("");
  const [why, setWhy] = useState("");
  const [charge, setCharge] = useState(true);
  const clinics = useQuery({ queryKey: ["specialist-clinics"], queryFn: () => api.hospital.queue.specialistClinics(), staleTime: 60_000 });
  const doctors = useQuery({ queryKey: ["doctors-today"], queryFn: () => api.hospital.queue.doctorsToday(), staleTime: 60_000 });
  const fee = useQuery({ queryKey: ["send-to-clinic", visit.id, to, doctor], queryFn: () => api.hospital.queue.clinicQuote(visit.id, to, doctor || undefined), enabled: !!to, retry: false });
  const now = visit.clinic_specialty || "General Practice";
  const rank = (n: string) => (/physician/i.test(n) ? 0 : 1);
  const names = ["General Practice", ...(clinics.data?.clinics ?? []).map((c: any) => String(c.specialty))].filter((n) => n !== now)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const list: any[] = [...((doctors.data as any)?.doctors ?? [])].sort((a, b) => Number(b.on_seat) - Number(a.on_seat) || String(a.full_name).localeCompare(String(b.full_name)));

  const send = useMutation({
    mutationFn: () => api.hospital.queue.sendToClinic(visit.id, { specialty: to, doctor_id: doctor || undefined, reason: why.trim() || undefined, charge }),
    onSuccess: (r: any) => {
      toast({ title: `${visit.patient_name ?? "The patient"} is on the ${to} queue`,
        description: r?.bill_problem ?? [r?.queue_number && `Same number: ${r.queue_number}.`, r?.bill ? `${r.bill.bill_number} has the ${to} consultation.` : "No new consultation fee."].filter(Boolean).join(" "),
        variant: r?.bill_problem ? "destructive" : undefined });
      void qc.invalidateQueries();
      onSent?.();
      onClose();
    },
    onError: (e: any) => toast({ title: "Not sent", description: e?.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Send to another clinic</DialogTitle>
          <DialogDescription>{[visit.patient_name, visit.queue_number, `now with ${now}`].filter(Boolean).join(" · ")}. The visit and its number stay the same.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1"><Label htmlFor="stc-to">Clinic</Label>
            <select id="stc-to" className={field} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose the clinic</option>
              {names.map((n) => <option key={n} value={n}>{n}</option>)}
            </select></div>
          <div className="space-y-1"><Label htmlFor="stc-doc">Doctor (optional)</Label>
            <select id="stc-doc" className={field} value={doctor} onChange={(e) => setDoctor(e.target.value)}>
              <option value="">Any doctor in the clinic</option>
              {list.map((d) => <option key={d.id} value={d.id}>{d.full_name}{d.on_seat ? " (here today)" : ""}</option>)}
            </select></div>
          <div className="space-y-1"><Label htmlFor="stc-why">Why (optional)</Label>
            <Input id="stc-why" value={why} maxLength={500} placeholder="e.g. uncontrolled blood pressure" onChange={(e) => setWhy(e.target.value)} /></div>
          {to && (fee.data?.already
            ? <p className="text-sm text-muted-foreground">This visit already has a {to} consultation, so nothing more is charged.</p>
            : <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={charge} onChange={(e) => setCharge(e.target.checked)} />
                <span>Charge the {to} consultation{fee.data ? <b className="ml-1">{naira(fee.data.fee)}</b> : null}
                  <span className="block text-xs text-muted-foreground">It goes on this visit's bill. Untick it if nothing more is to be charged.</span></span>
              </label>)}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!to || send.isPending} onClick={() => send.mutate()}>
            {send.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Share2 className="mr-1.5 h-4 w-4" />}Send</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
