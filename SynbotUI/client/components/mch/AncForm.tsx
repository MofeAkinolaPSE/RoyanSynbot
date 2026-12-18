/**
 * Book a pregnancy, or put right anything on one already booked (client, 18 Dec 2026). The same order as the clinic's
 * booking form: dates, pregnancies, blood tests, history, risks and the delivery plan.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Mrn } from "@/components/shared/Mrn";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { bornOn } from "@/lib/patient-line";
import { cn } from "@/lib/utils";
import { addDays, ANC_STATUS_NAMES, BoolCheck, DateBox, emptyAnc, fmtDay, gestation, RISKS, stripEmptyStrings } from "@/components/mch/mch-shared";

const NUMBERS = ["gravida", "para", "height_cm"];
const DATES = ["lmp", "edd"];
const CHOICES: Record<string, string[]> = {
  blood_group: ["A", "B", "AB", "O"], rhesus: ["positive", "negative"], genotype: ["AA", "AS", "AC", "SS", "SC"], partner_genotype: ["AA", "AS", "AC", "SS", "SC"],
  hiv_status: ["negative", "positive"], hbsag: ["negative", "positive"], syphilis: ["negative", "positive"],
};
const NONE = "none";
const fullName = (p: any) => [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(" ");

/** The value as the form holds it, so what was changed can be told from what was not. */
function held(anc: any, k: string): any {
  const v = anc?.[k];
  if (typeof (emptyAnc as any)[k] === "boolean") return !!v;
  if (v == null || v === "unknown") return "";
  return DATES.includes(k) ? String(v).slice(0, 10) : NUMBERS.includes(k) ? Number(v) : v;
}

export function AncForm({ open, onClose, anc, patient, encounterId, fromLab, onSaved }: {
  open: boolean;
  onClose: () => void;
  /** The pregnancy to change; leave out to book a new one. */
  anc?: any;
  patient?: any;
  encounterId?: number;
  /** Results the laboratory already has, offered for empty boxes. */
  fromLab?: Record<string, string>;
  onSaved: (record: any, patient: any) => void;
}) {
  const { toast } = useToast();
  const [f, setF] = useState<Record<string, any>>({ ...emptyAnc });
  const [who, setWho] = useState<any | null>(null);
  const [find, setFind] = useState("");
  const [term, setTerm] = useState("");
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    if (!open) return;
    setWho(patient ?? null); setFind(""); setTerm("");
    setF(anc ? { ...Object.fromEntries(Object.keys(emptyAnc).map((k) => [k, held(anc, k)])), status: anc.status ?? "active" } : { ...emptyAnc });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anc?.id, patient?.id]);
  useEffect(() => { const t = setTimeout(() => setTerm(find.trim()), 350); return () => clearTimeout(t); }, [find]);

  const search = useQuery({ queryKey: ["anc-form-patient", term], queryFn: () => api.hospital.patients.search(term), enabled: open && !anc && !who && term.length >= 2 });
  const results: any[] = Array.isArray(search.data) ? search.data : ((search.data as any)?.patients ?? []);

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, any> = { ...f };
      for (const k of NUMBERS) body[k] = body[k] === "" || body[k] == null ? "" : Number(body[k]);
      for (const k of ["patient_id", "encounter_id", "gestational_age_weeks"]) delete body[k];
      if (!anc) return api.hospital.mch.registerAnc({ ...stripEmptyStrings(body), patient_id: Number(who.id), encounter_id: encounterId });
      // only what was changed is sent; an emptied box clears the value
      const change: Record<string, any> = {};
      for (const [k, v] of Object.entries(body)) if (v !== (k === "status" ? anc.status : held(anc, k))) change[k] = v === "" ? null : v;
      if (Object.keys(change).length) await api.hospital.mch.updateAnc(anc.id, change);
      return { record: { ...anc, ...change } };
    },
    onSuccess: (res: any) => { toast({ title: anc ? "Pregnancy updated" : "Pregnancy booked" }); onSaved(res.record, who); onClose(); },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });

  const pick = (k: string, label: string) => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Select value={f[k] || NONE} onValueChange={(v) => set(k, v === NONE ? "" : v)}>
        <SelectTrigger className="h-8 text-sm" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Not known</SelectItem>
          {[...CHOICES[k], ...(f[k] && !CHOICES[k].includes(f[k]) ? [f[k]] : [])].map((o) => <SelectItem key={o} value={o} className="capitalize">{o}</SelectItem>)}
        </SelectContent>
      </Select>
      {!f[k] && fromLab?.[k] && <button type="button" className="text-left text-xs text-primary underline" onClick={() => set(k, fromLab[k])}>Laboratory: {fromLab[k]}. Use it</button>}
    </div>
  );
  const box = (k: string, label: string, type = "text") => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" htmlFor={`anc-${k}`}>{label}</Label>
      <Input id={`anc-${k}`} type={type} min={0} value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} className="h-8 text-sm" />
    </div>
  );
  const area = (k: string, label: string, placeholder?: string) => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" htmlFor={`anc-${k}`}>{label}</Label>
      <Textarea id={`anc-${k}`} value={f[k] ?? ""} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} className="min-h-[3.5rem] text-sm" />
    </div>
  );
  const risks = String(f.risk_factors || "").split(/;\s*/).filter(Boolean);
  const heading = (t: string) => <p className="border-b pb-1 text-sm font-semibold">{t}</p>;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{anc ? "Edit the pregnancy" : "Book a pregnancy"}</DialogTitle>
          <DialogDescription>{anc ? anc.patient_name : "Only the patient is required. Fill in the rest as it is known."}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {!anc && who && (
            <div className="flex items-center justify-between rounded-md border border-primary/40 bg-primary/5 px-3 py-2">
              <p className="text-sm font-medium">{fullName(who)} <span className="ml-2 text-xs text-muted-foreground"><Mrn v={who.mrn} /></span></p>
              {!encounterId && <Button variant="ghost" size="sm" onClick={() => setWho(null)}>Change</Button>}
            </div>
          )}
          {!anc && !who && (
            <div className="space-y-1.5">
              <Input autoFocus placeholder="Name, hospital number, phone or date of birth" value={find} onChange={(e) => setFind(e.target.value)} />
              {search.isFetching && <p className="text-xs text-muted-foreground">Searching…</p>}
              <div className="max-h-44 space-y-1 overflow-y-auto">
                {results.map((p) => (
                  <button key={p.id} type="button" className="w-full rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted/40" onClick={() => setWho(p)}>
                    {fullName(p)}<span className="ml-2 text-xs text-muted-foreground"><Mrn v={p.mrn} /> · {bornOn(p.date_of_birth)} · {p.phone ?? "no phone"}</span>
                  </button>
                ))}
              </div>
              {term.length >= 2 && !search.isFetching && results.length === 0 && <p className="text-xs text-muted-foreground">No patient found.</p>}
            </div>
          )}

          {heading("This pregnancy")}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground" htmlFor="anc-lmp">Last period (LMP)</Label>
              <DateBox id="anc-lmp" value={f.lmp} onChange={(v) => setF((p) => ({ ...p, lmp: v, edd: v ? addDays(v, 280) : p.edd }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground" htmlFor="anc-edd">Due date (EDD)</Label>
              <DateBox id="anc-edd" value={f.edd} onChange={(v) => set("edd", v)} />
            </div>
            {box("gravida", "Gravida", "number")}
            {box("para", "Para", "number")}
          </div>
          <p className="text-xs text-muted-foreground">
            {gestation(f) ? `${gestation(f)} today. ` : ""}The last period gives the due date. If a scan gives another one, type it over.
          </p>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Risks (tap to add or take off)</Label>
            <div className="flex flex-wrap gap-1.5">
              {[...RISKS, ...risks.filter((r) => !RISKS.includes(r))].map((r) => (
                <button key={r} type="button" aria-pressed={risks.includes(r)}
                  onClick={() => set("risk_factors", (risks.includes(r) ? risks.filter((x) => x !== r) : [...risks, r]).join("; "))}
                  className={cn("rounded-full border px-2.5 py-1 text-xs", risks.includes(r) ? "border-red-400 bg-red-50 font-medium text-red-700" : "hover:bg-muted/50")}>
                  {r}
                </button>
              ))}
            </div>
            <Input placeholder="Another risk, then Enter" className="h-8 max-w-xs text-sm" onKeyDown={(e) => {
              const v = e.currentTarget.value.replace(/;/g, ",").trim();
              if (e.key === "Enter" && v) { e.preventDefault(); set("risk_factors", [...risks, v].join("; ")); e.currentTarget.value = ""; }
            }} />
          </div>

          {heading("Blood tests")}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {pick("blood_group", "Blood group")}
            {pick("rhesus", "Rhesus")}
            {pick("genotype", "Genotype")}
            {pick("partner_genotype", "Partner's genotype")}
            {pick("hiv_status", "HIV")}
            {pick("hbsag", "Hepatitis B (HBsAg)")}
            {pick("syphilis", "Syphilis (VDRL)")}
            {box("height_cm", "Height (cm)", "number")}
          </div>
          <div className="flex flex-wrap gap-4">
            <BoolCheck label="Malaria prevention given" checked={!!f.malaria_prophylaxis} onChange={(v) => set("malaria_prophylaxis", v)} />
            <BoolCheck label="Tetanus vaccine given" checked={!!f.tetanus_toxoid} onChange={(v) => set("tetanus_toxoid", v)} />
            <BoolCheck label="On iron and folic acid" checked={!!f.iron_folic_acid} onChange={(v) => set("iron_folic_acid", v)} />
          </div>

          {heading("History and plan")}
          <div className="grid gap-3 sm:grid-cols-2">
            {area("obstetric_history", "Earlier pregnancies", "Year, how the baby was born, weight, alive and well")}
            {area("delivery_plan", "Delivery plan", "For example: planned caesarean at 38 weeks")}
            {area("medical_history", "Medical history")}
            {area("surgical_history", "Operations")}
            {area("family_history", "Family history")}
            {area("allergies", "Allergies")}
            {area("notes", "Notes")}
            <div className="space-y-3">
              {box("referred_from", "Referred from")}
              {anc && (
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Status</Label>
                  <Select value={f.status || "active"} onValueChange={(v) => set("status", v)}>
                    <SelectTrigger className="h-8 text-sm" aria-label="Status"><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(ANC_STATUS_NAMES).map(([k, n]) => <SelectItem key={k} value={k}>{n}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
            </div>
          </div>
          {anc?.updated_by && <p className="text-xs text-muted-foreground">Last changed by {anc.updated_by} on {fmtDay(anc.updated_at)}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending || (!anc && !who)} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{anc ? "Save changes" : "Book"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
