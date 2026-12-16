/**
 * Consent for one named thing (client, 16 Dec 2026): consent is a legal document, so the form says which procedure it is
 * for, where on the body, what was explained, and who signed - not just "surgery". "Other" is typed. The patient (or
 * the person signing for them) signs on this screen; or save it and print the form to sign on paper.
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Printer, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SignaturePad } from "@/components/pharmacy/SignaturePad";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type ConsentType = { key: string; label: string; group: string; procedure: boolean };
const RELATIONSHIPS = ["Patient", "Parent", "Guardian", "Husband / wife", "Son / daughter", "Brother / sister", "Next of kin", "Other"];
const blank = {
  consent_type: "", other_type: "", procedure_name: "", procedure_site: "", risks_explained: "", benefits: "", alternatives: "",
  explained_by: "", signed_by_name: "", signer_relationship: "Patient", witness_name: "", notes: "", consented: true,
  theatre_case_id: null as number | null,
};
const readFile = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f); });

export const consentPrintUrl = (patientId: number | string, consentId: number | string) => `#/hospital/patients/${patientId}/consent/${consentId}/print`;

export function ConsentDialog({ open, onOpenChange, patientId, patientName, encounterId, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; patientId: number; patientName: string; encounterId?: number | null; onSaved: () => void;
}) {
  const { toast } = useToast();
  const [f, setF] = useState(blank);
  const [sig, setSig] = useState<File | null>(null);
  const set = (p: Partial<typeof blank>) => setF((x) => ({ ...x, ...p }));
  useEffect(() => { if (open) { setF({ ...blank, signed_by_name: patientName }); setSig(null); } }, [open, patientName]);
  const { data } = useQuery({
    queryKey: ["consent-options", patientId],
    queryFn: () => api.hospital.consent.options(patientId),
    enabled: open,
  });
  const types: ConsentType[] = data?.types ?? [];
  const groups = useMemo(() => Array.from(new Set(types.map((t) => t.group))), [types]);
  const type = types.find((t) => t.key === f.consent_type);
  const missing = !type ? "Choose what the consent is for"
    : type.key === "other" && !f.other_type.trim() ? "Type what the consent is for"
    : type.procedure && !f.procedure_name.trim() ? "Name the procedure"
    : !f.signed_by_name.trim() ? "Say who is signing" : null;

  const save = useMutation({
    mutationFn: async (_print: boolean) => {
      const { theatre_case_id, ...rest } = f;
      return api.hospital.consent.add(patientId, {
        ...rest, theatre_case_id, encounter_id: encounterId ?? null,
        ...(type?.procedure ? {} : { procedure_name: null, procedure_site: null, theatre_case_id: null }),
        other_type: type?.key === "other" ? f.other_type : null,
        signature: sig ? await readFile(sig) : null,
      });
    },
    onSuccess: (r: any, print) => {
      toast({ title: f.consented ? "Consent recorded" : "Refusal recorded", description: sig ? undefined : "Not signed on the screen: print it and have it signed." });
      onSaved();
      onOpenChange(false);
      if (print) window.open(consentPrintUrl(patientId, r.consent.id), "_blank");
    },
    onError: (e: any) => toast({ title: "Consent not saved", description: e?.message, variant: "destructive" }),
  });
  const text = (label: string, key: "risks_explained" | "benefits" | "alternatives" | "notes", placeholder: string) => (
    <div className="space-y-1"><Label>{label}</Label>
      <Textarea rows={2} value={f[key]} onChange={(e) => set({ [key]: e.target.value })} placeholder={placeholder} /></div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Consent form</DialogTitle>
          <DialogDescription>{patientName}. One form for each procedure or treatment.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-1">
          <div className="space-y-1">
            <Label htmlFor="consent-type">Consent for *</Label>
            <select id="consent-type" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={f.consent_type} onChange={(e) => set({ consent_type: e.target.value, theatre_case_id: null })}>
              <option value="">Choose…</option>
              {groups.map((g) => <optgroup key={g} label={g}>{types.filter((t) => t.group === g).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</optgroup>)}
            </select>
          </div>
          {type?.key === "other" && (
            <div className="space-y-1"><Label htmlFor="consent-other">What is the consent for? *</Label>
              <Input id="consent-other" autoFocus maxLength={200} value={f.other_type} onChange={(e) => set({ other_type: e.target.value })} placeholder="Type it here" /></div>
          )}
          {type?.procedure && (
            <>
              {(data?.theatre_cases ?? []).length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">Booked in theatre:</span>
                  {data.theatre_cases.map((c: any) => (
                    <button key={c.id} type="button" onClick={() => set({ theatre_case_id: f.theatre_case_id === c.id ? null : c.id, procedure_name: c.procedure_name })}
                      className={cn("rounded-full border px-3 py-1", f.theatre_case_id === c.id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>{c.procedure_name}</button>
                  ))}</div>
              )}
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <div className="space-y-1"><Label htmlFor="consent-procedure">Procedure *</Label>
                  <Input id="consent-procedure" list="consent-procedures" maxLength={300} value={f.procedure_name} onChange={(e) => set({ procedure_name: e.target.value, theatre_case_id: null })}
                    placeholder={type.key === "biopsy" ? "e.g. Excision biopsy of breast lump" : "Type or choose the exact procedure"} />
                  <datalist id="consent-procedures">{(data?.procedures ?? []).map((p: string) => <option key={p} value={p} />)}</datalist></div>
                <div className="space-y-1"><Label htmlFor="consent-site">Site / side</Label>
                  <Input id="consent-site" maxLength={200} value={f.procedure_site} onChange={(e) => set({ procedure_site: e.target.value })} placeholder="e.g. Left breast" /></div>
              </div>
            </>
          )}
          {type && (
            <>
              {text("Risks and possible complications explained", "risks_explained", "What the patient was told could go wrong")}
              <div className="grid gap-3 sm:grid-cols-2">
                {text("Benefits explained", "benefits", "Why it is being done")}
                {text("Alternatives explained", "alternatives", "Other options, including doing nothing")}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1"><Label>Explained by</Label><Input value={f.explained_by} onChange={(e) => set({ explained_by: e.target.value })} placeholder="Doctor's name" /></div>
                <div className="space-y-1"><Label>Witness</Label><Input value={f.witness_name} onChange={(e) => set({ witness_name: e.target.value })} placeholder="Nurse or relative" /></div>
                <div className="space-y-1"><Label>Signed by *</Label><Input value={f.signed_by_name} onChange={(e) => set({ signed_by_name: e.target.value })} /></div>
                <div className="space-y-1"><Label>Who they are</Label>
                  <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={f.signer_relationship}
                    onChange={(e) => set({ signer_relationship: e.target.value, signed_by_name: e.target.value === "Patient" ? patientName : f.signed_by_name === patientName ? "" : f.signed_by_name })}>
                    {RELATIONSHIPS.map((r) => <option key={r}>{r}</option>)}</select></div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {([[true, "Agrees", CheckCircle2, "border-green-600 bg-green-50 text-green-800 dark:bg-green-950/30 dark:text-green-300"],
                   [false, "Refuses", XCircle, "border-red-600 bg-red-50 text-red-800 dark:bg-red-950/30 dark:text-red-300"]] as const).map(([v, label, Icon, on]) => (
                  <button key={label} type="button" aria-pressed={f.consented === v} onClick={() => set({ consented: v })}
                    className={cn("flex h-11 items-center justify-center gap-2 rounded-md border-2 font-semibold", f.consented === v ? on : "border-border text-muted-foreground")}>
                    <Icon className="h-5 w-5" /> {label}</button>
                ))}
              </div>
              {text("Notes", "notes", "Anything else to keep on the form")}
              <div className="space-y-1"><Label>Signature</Label>
                <SignaturePad label={`${f.signed_by_name || "They"} sign${f.signed_by_name ? "s" : ""} here`} onChange={setSig} />
                <p className="text-xs text-muted-foreground">Or leave it empty, save and print, and have the paper signed.</p></div>
            </>
          )}
        </div>
        <DialogFooter className="items-center gap-2">
          {missing && type && <span className="mr-auto text-sm text-amber-700">{missing}</span>}
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="outline" className="gap-1.5" disabled={!!missing || save.isPending} onClick={() => save.mutate(true)}><Printer className="h-4 w-4" /> Save and print</Button>
          <Button disabled={!!missing || save.isPending} onClick={() => save.mutate(false)}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Biopsy: Excision biopsy of breast lump (left)" - the line a consent is known by. */
export function consentTitle(c: any): string {
  const kind = c.consent_type === "other" ? (c.other_type || "Other") : String(c.consent_type ?? "Consent").replace(/_/g, " ");
  const name = kind.charAt(0).toUpperCase() + kind.slice(1);
  return c.procedure_name ? `${name}: ${c.procedure_name}${c.procedure_site ? ` (${c.procedure_site})` : ""}` : name;
}
