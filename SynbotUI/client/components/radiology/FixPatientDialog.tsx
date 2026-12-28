import { Mrn } from "@/components/shared/Mrn";
/**
 * Images whose patient is not recognised (12 Dec 2026): find who they are, or register them from here.
 *
 * Opened by "Fix" on Recent studies and on Image server. Step 1 lists everyone on file who could be this patient
 * (similar name, same date of birth, nearly the same number) with a search; "This is them" moves the images to that
 * record. Step 2, when none is, registers them: name, sex and date of birth come from the console, the rest is filled
 * in here. Either way the images belong to a patient afterwards and the warning goes.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowLeftRight, CheckCircle2, ImageIcon, Loader2, Search, UserPlus, UserSearch } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PayerChooser, SCANCARE_PAYER, payerFields, payerReady, type Payer } from "@/components/shared/PayerChooser";
import { openImages } from "@/components/radiology/PatientImages";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useIdentity } from "@/lib/identity";

export type UnknownStudy = { id: string; patient_id?: string; patient_name?: string; description?: string; date?: string };
type Person = { id: number; mrn: string; name: string; date_of_birth?: string | null; gender?: string | null; phone?: string | null; why?: string[]; likely?: boolean };

const EMPTY = { first_name: "", middle_name: "", last_name: "", phone: "", gender: "", date_of_birth: "", email: "", address: "", next_of_kin_name: "", next_of_kin_phone: "" };
const day = (v?: string | null) => {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(v ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
};

export function FixPatientDialog({ study, onClose }: { study: UnknownStudy | null; onClose: () => void }) {
  return (
    <Dialog open={!!study} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        {study && <Body key={study.id} study={study} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({ study, onClose }: { study: UnknownStudy; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [step, setStep] = useState<"find" | "register">("find");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [f, setF] = useState(EMPTY);
  const [keep, setKeep] = useState(true);
  const { main, running, company } = useIdentity();
  const [entityPick, setEntity] = useState<"main" | "imaging">("main");
  const entity = entityPick === "main" ? main.code : running("imaging");      // the hospital, or the scan counter's own company
  const [payer, setPayer] = useState<Payer>(SCANCARE_PAYER);
  const [dupes, setDupes] = useState<Person[] | null>(null);

  useEffect(() => { const t = setTimeout(() => setTerm(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  const who = useQuery({ queryKey: ["pacs-who", study.id], queryFn: () => api.hospital.radiology.imageServerWho(study.id), retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const found = useQuery({ queryKey: ["pacs-who-search", term], queryFn: () => api.hospital.patients.search(term), enabled: step === "find" && term.length >= 2 });
  const w = who.data;
  useEffect(() => {
    if (!w) return;
    const g = w.suggested;
    setF((x) => ({ ...x, first_name: g.first_name, middle_name: g.middle_name, last_name: g.last_name, gender: g.gender ?? "", date_of_birth: g.date_of_birth ?? "" }));
    setEntity(w.number ? "main" : "imaging");      // a hospital number on the images: the hospital registered them
  }, [w]);

  const done = () => {
    for (const k of ["pacs-recent", "pacs-unmatched", "pacs-status", "radiology-orders", "patient-images"]) void qc.invalidateQueries({ queryKey: [k] });
    onClose();
  };
  const fail = (title: string) => (e: any) => toast({ title, description: e?.message, variant: "destructive" });
  const move = useMutation({
    mutationFn: (p: Person) => api.hospital.radiology.imageServerFixId(study.id, p.mrn),
    onSuccess: (_r, p) => { toast({ title: `The images are now ${p.name}'s`, description: p.mrn }); done(); },
    onError: fail("Could not move the images"),
  });
  const save = useMutation({
    mutationFn: (force: boolean) => {
      const t = (v: string) => v.trim() || undefined;
      return api.hospital.radiology.imageServerRegister(study.id, {
        first_name: f.first_name.trim(), middle_name: t(f.middle_name), last_name: f.last_name.trim(), phone: t(f.phone), gender: f.gender,
        date_of_birth: f.date_of_birth || undefined, email: t(f.email), address: t(f.address), next_of_kin_name: t(f.next_of_kin_name),
        next_of_kin_phone: t(f.next_of_kin_phone), ...payerFields(payer), registered_entity: entity, keep_number: keep }, force);
    },
    onSuccess: (r: any) => {
      if (r?.duplicate) { setDupes(r.matches ?? []); return; }
      if (r.linked) toast({ title: `Registered: ${r.mrn}`, description: "Their images are on their record. You can write the report." });
      else toast({ title: `Registered as ${r.mrn}, but the images were not moved`, description: `${r.link_problem ?? ""} Press Fix again and choose them.`, variant: "destructive" });
      done();
    },
    onError: fail("Could not register"),
  });

  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setDupes(null); };
  const busy = move.isPending || save.isPending;
  const ready = !!(f.first_name.trim() && f.last_name.trim() && f.phone.trim() && f.gender && payerReady(payer));
  const searched: Person[] = ((found.data as any)?.patients ?? []).slice(0, 8).map((p: any) => ({
    id: p.id, mrn: p.mrn, date_of_birth: p.date_of_birth, gender: p.gender, phone: p.phone,
    name: [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(" ") || p.full_name || p.name }));
  const possible: Person[] = w?.possible ?? [];
  const searching = term.length >= 2;

  const person = (p: Person) => (
    <div key={p.id} className={cn("flex items-center gap-3 rounded-md border p-2.5", p.likely && "border-primary/50 bg-primary/5")}>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{p.name} <span className="font-mono text-xs font-normal text-muted-foreground"><Mrn v={p.mrn} /></span></div>
        <div className="text-xs text-muted-foreground">{[p.gender, p.date_of_birth ? `born ${day(p.date_of_birth)}` : "no date of birth", p.phone].filter(Boolean).join(" · ")}</div>
        {!!p.why?.length && <div className="mt-1 flex flex-wrap gap-1">{p.why.map((x) => <Badge key={x} variant="outline" className="text-[10px] font-normal">{x}</Badge>)}</div>}
      </div>
      <Button size="sm" variant={p.likely ? "default" : "outline"} className="h-8 shrink-0" disabled={busy} onClick={() => move.mutate(p)}>
        {move.isPending && move.variables?.id === p.id && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}This is them
      </Button>
    </div>
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {step === "find" ? <UserSearch className="h-4 w-4 text-primary" /> : <UserPlus className="h-4 w-4 text-primary" />}
          {step === "find" ? "Whose images are these?" : "Register this patient"}
        </DialogTitle>
        <DialogDescription>
          {step === "find" ? "The number on these images is not on file. Check the patient is not already here under another number."
            : "Name, sex and date of birth came with the images. Check them with the patient and fill in the rest."}
        </DialogDescription>
      </DialogHeader>

      <div className="flex items-center gap-3 rounded-md bg-muted/50 px-3 py-2 text-sm">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{study.patient_name || "No name"} <span className="font-mono text-xs font-normal text-muted-foreground">{study.patient_id || "no ID"}</span></div>
          <div className="text-xs text-muted-foreground">
            {[w?.suggested.gender, w?.suggested.date_of_birth ? `born ${day(w.suggested.date_of_birth)}` : null, study.description, study.date ? `taken ${day(study.date)}` : null].filter(Boolean).join(" · ")}
          </div>
        </div>
        <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => void openImages(study as any, undefined, { beside: true })}><ImageIcon className="h-3.5 w-3.5" />Images</Button>
      </div>

      {who.isLoading ? (
        <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Checking everyone on file…</p>
      ) : who.error ? (
        <div className="space-y-2 py-6 text-center text-sm">
          <p className="text-muted-foreground">{(who.error as any)?.message || "Could not check the images."}</p>
          <Button size="sm" variant="outline" onClick={() => void who.refetch()}>Try again</Button>
        </div>
      ) : w?.already ? (
        <div className="space-y-3 py-4 text-center text-sm">
          <p className="flex items-center justify-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-green-600" />{w.already.name} ({w.already.mrn}) is on file now, so these images are matched.</p>
          <Button size="sm" onClick={done}>Done</Button>
        </div>
      ) : step === "find" ? (
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="h-9 pl-8" placeholder="Search by name, hospital number or phone" aria-label="Search patients" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {searching ? (
            found.isLoading ? <p className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></p>
              : found.error ? <p className="py-3 text-center text-sm text-destructive">The search did not work. Try again.</p>
              : searched.length ? <div className="space-y-1.5">{searched.map(person)}</div>
              : <p className="py-3 text-center text-sm text-muted-foreground">No patient found for “{term}”.</p>
          ) : possible.length ? (
            <div className="space-y-1.5"><p className="text-xs font-medium">On file, could be them ({possible.length})</p>{possible.map(person)}</div>
          ) : (
            <p className="flex items-center gap-1.5 rounded-md border border-green-600/30 bg-green-600/5 px-3 py-2 text-sm"><CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />No one on file has a similar name or number.</p>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button className="gap-1.5" disabled={busy} onClick={() => setStep("register")}><UserPlus className="h-4 w-4" />{possible.length ? "None of these: register them" : "Register this patient"}</Button>
          </DialogFooter>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field id="first" label="First name *"><Input id="fix-first" value={f.first_name} onChange={set("first_name")} /></Field>
            <Field id="last" label="Last name *" action={
              <button type="button" className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                onClick={() => setF({ ...f, first_name: f.last_name, last_name: f.first_name })}><ArrowLeftRight className="h-3 w-3" />Swap names</button>}>
              <Input id="fix-last" value={f.last_name} onChange={set("last_name")} /></Field>
            <Field id="middle" label="Middle name"><Input id="fix-middle" value={f.middle_name} onChange={set("middle_name")} /></Field>
            <Field id="phone" label="Phone *"><Input id="fix-phone" value={f.phone} onChange={set("phone")} /></Field>
            <Field id="gender" label="Gender *">
              <select id="fix-gender" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.gender} onChange={set("gender")}>
                <option value="">Choose…</option><option value="female">Female</option><option value="male">Male</option></select></Field>
            <Field id="dob" label="Date of birth"><Input id="fix-dob" type="date" value={f.date_of_birth} onChange={set("date_of_birth")} /></Field>
            <Field id="email" label="Email"><Input id="fix-email" type="email" value={f.email} onChange={set("email")} placeholder="for results" /></Field>
            <Field id="address" label="Address"><Input id="fix-address" value={f.address} onChange={set("address")} /></Field>
            <Field id="kin" label="Next of kin"><Input id="fix-kin" value={f.next_of_kin_name} onChange={set("next_of_kin_name")} /></Field>
            <Field id="kinphone" label="Next of kin's phone"><Input id="fix-kinphone" value={f.next_of_kin_phone} onChange={set("next_of_kin_phone")} /></Field>
          </div>

          <div className="space-y-1.5 border-t pt-3">
            <Label className="text-xs">Hospital number</Label>
            {w?.number ? (
              <div className="space-y-1 text-sm">
                <label className="flex items-center gap-2"><input type="radio" name="fix-number" checked={keep} onChange={() => setKeep(true)} />Keep <span className="font-mono">{w.number}</span>, as on the images</label>
                <label className="flex items-center gap-2"><input type="radio" name="fix-number" checked={!keep} onChange={() => setKeep(false)} />Give a new number (the one on the images is wrong)</label>
              </div>
            ) : <p className="text-sm text-muted-foreground">{w?.number_problem} They get the next hospital number, and the images are corrected to it.</p>}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Registered by</Label>
            <div className="flex gap-4 text-sm">
              {([["main", main.name], ["imaging", company(running("imaging")).name]] as const).filter((_, i) => i === 0 || running("imaging") !== main.code).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2"><input type="radio" name="fix-entity" checked={entityPick === k} onChange={() => setEntity(k)} />{label}</label>
              ))}
            </div>
          </div>
          <div className="space-y-1.5"><Label className="text-xs">Who pays</Label><PayerChooser value={payer} onChange={setPayer} scancare /></div>

          {dupes && (
            <div className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5">
              <p className="text-sm font-medium">Already on file with the same phone, or the same name and date of birth:</p>
              {dupes.map(person)}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => save.mutate(true)}>A different person (e.g. family sharing a phone): register anyway</Button>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" className="gap-1 sm:mr-auto" disabled={busy} onClick={() => { setStep("find"); setDupes(null); }}><ArrowLeft className="h-4 w-4" />Back</Button>
            <Button disabled={!ready || busy || !!dupes} onClick={() => save.mutate(false)}>
              {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Register and link the images
            </Button>
          </DialogFooter>
        </div>
      )}
    </>
  );
}

function Field({ id, label, action, children }: { id: string; label: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between"><Label htmlFor={`fix-${id}`} className="text-xs">{label}</Label>{action}</div>
      {children}
    </div>
  );
}
