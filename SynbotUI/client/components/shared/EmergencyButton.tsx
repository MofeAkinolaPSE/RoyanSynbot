/**
 * Emergency: opens the visit in A&E at once, puts the patient on the inpatient queue, calls every team that is in and every
 * doctor on seat, and opens the patient's side panel, which fills in as things become known. On a patient's
 * record it is for that patient; on the front desk and the nursing station it is for whoever just came in, known or not.
 * Nothing in the window has to be filled: Enter is enough.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Siren, X } from "lucide-react";
import { useEmergencyPanel } from "@/components/emergency/EmergencyPanel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Who = { id?: number | string; mrn?: string; first_name?: string; last_name?: string };
const nameOf = (p: Who) => [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn || "this patient";
const EMPTY = { gender: "", age_about: "", complaint: "", type_code: "", place: "" };

export function EmergencyButton({ patient, className }: { patient?: Who; className?: string }) {
  const qc = useQueryClient();
  const panel = useEmergencyPanel();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Who | null>(null);
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const wait = useRef<ReturnType<typeof setTimeout>>();
  const [f, setF] = useState(EMPTY);
  const who = patient ?? found;

  const typesQ = useQuery({ queryKey: ["emergency-types"], queryFn: () => api.hospital.emergency.types(), enabled: open, staleTime: 600_000 });
  const searchQ = useQuery({ queryKey: ["book-patient-search", term], queryFn: () => api.hospital.patients.search(term), enabled: open && !who && term.length >= 3 });
  const matches: any[] = Array.isArray(searchQ.data) ? searchQ.data : (searchQ.data?.patients ?? []);

  const show = () => { setFound(null); setText(""); setTerm(""); setF(EMPTY); setOpen(true); };
  const go = useMutation({
    mutationFn: () => {
      const [first, ...rest] = text.trim().split(/\s+/);
      // what was typed is the name, unless it is a phone or hospital number
      const named = !who && text.trim() && !/\d/.test(text) ? { first_name: first, last_name: rest.join(" ") || undefined } : {};
      const filled = Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim()));
      return api.hospital.emergency.open({ ...filled, ...named, patient_id: who ? (who.id ?? who.mrn) : undefined });
    },
    onSuccess: (r) => {
      setOpen(false);
      for (const k of ["patient-profile", "clinical-queue", "fd-active-encounter-check", "fd-hospital-status", "doctor-ready-queue", "emergency-live", "admission-requests", "inpatient-queue"])
        void qc.invalidateQueries({ queryKey: [k] });
      toast({
        title: `Emergency open: ${r.patient.name}`,
        description: `${r.told ? `${r.told} ${r.told === 1 ? "person" : "people"} called.` : "Nobody else is signed in."}${r.nobody_from.length ? ` Nobody signed in from ${r.nobody_from.join(", ")}: phone them.` : ""}${
          r.phone.length ? ` On seat but not signed in: ${r.phone.map((d) => [d.name, d.phone].filter(Boolean).join(" ")).join(", ")}.` : ""} The patient is on the inpatient queue.`,
        variant: r.told && !r.nobody_from.length && !r.phone.length ? undefined : "destructive",
      });
      panel.show(r.emergency_id);
    },
    onError: (e: any) => toast({ title: "Could not open the emergency", description: e.message, variant: "destructive" }),
  });
  const pick = (k: keyof typeof EMPTY, v: string) => setF((x) => ({ ...x, [k]: x[k] === v ? "" : v }));

  return (
    <>
      <Button variant="destructive" size="sm" data-tour-id="desk-emergency" className={cn("gap-2", className)}
        disabled={!!patient && !patient.id && !patient.mrn} onClick={show}>
        <Siren className="h-3.5 w-3.5" />Emergency
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg" onOpenAutoFocus={(e) => { e.preventDefault(); document.getElementById("emergency-go")?.focus(); }}>
          <DialogHeader>
            <DialogTitle>{who ? `Emergency: ${nameOf(who)}` : "Emergency"}</DialogTitle>
            <DialogDescription>Calls every team and every doctor on seat, and puts the patient on the inpatient queue. Everything below can wait.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!go.isPending) go.mutate(); }}>
            <Button id="emergency-go" type="submit" variant="destructive" className="h-12 w-full gap-2 text-base" disabled={go.isPending}>
              {go.isPending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Siren className="h-5 w-5" />}Call the team now
            </Button>
            {!patient && (found ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span><b>{nameOf(found)}</b> <span className="text-muted-foreground"><Mrn v={found.mrn} /></span></span>
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label="Choose someone else" onClick={() => setFound(null)}><X className="h-4 w-4" /></Button>
              </div>
            ) : (
              <div>
                <Input aria-label="Name, phone or hospital number" placeholder="Name, phone or hospital number, if known" value={text}
                  onChange={(e) => { const v = e.target.value; setText(v); clearTimeout(wait.current); wait.current = setTimeout(() => setTerm(v.trim()), 300); }} />
                {term.length >= 3 && matches.length > 0 && (
                  <ul className="mt-1 max-h-40 overflow-y-auto rounded-md border">
                    {matches.slice(0, 8).map((p) => (
                      <li key={p.id}>
                        <button type="button" className="flex w-full justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setFound(p)}>
                          <span>{nameOf(p)}</span><span className="text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {["male", "female"].map((g) => (
                    <Button key={g} type="button" size="sm" variant={f.gender === g ? "default" : "outline"} className="capitalize" aria-pressed={f.gender === g}
                      onClick={() => pick("gender", g)}>{g}</Button>
                  ))}
                  <Input aria-label="About how old" placeholder="About how old" className="h-9 w-36" value={f.age_about} onChange={(e) => setF((x) => ({ ...x, age_about: e.target.value }))} />
                </div>
              </div>
            ))}
            <Input aria-label="What happened" placeholder="What happened, if known" value={f.complaint} onChange={(e) => setF((x) => ({ ...x, complaint: e.target.value }))} />
            <div className="flex flex-wrap gap-1.5">
              {(typesQ.data?.types ?? []).filter((t) => t.active && t.code !== "unknown").map((t) => (
                <Button key={t.code} type="button" size="sm" variant={f.type_code === t.code ? "default" : "outline"} className="h-8 px-2.5 text-xs" aria-pressed={f.type_code === t.code}
                  onClick={() => pick("type_code", t.code)}>{t.label}</Button>
              ))}
            </div>
            <Input aria-label="Where" placeholder="Where they are: gate, reception, A&E bed 1" value={f.place} onChange={(e) => setF((x) => ({ ...x, place: e.target.value }))} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
