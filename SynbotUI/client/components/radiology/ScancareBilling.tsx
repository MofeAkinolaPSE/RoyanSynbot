import { useIdentity, brand } from "@/lib/identity";
import { Mrn } from "@/components/shared/Mrn";
import { findTerm, patientLine, typeBorn } from "@/lib/patient-line";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EMPTY_PAYER, PayerChooser, SCANCARE_PAYER, payerFields, payerReady, type Payer } from "@/components/shared/PayerChooser";
import { ReferrerPicker } from "@/components/radiology/ScancareReferrals";
import { Segmented } from "@/components/shared/Segmented";
import { FlaskConical, Loader2, Plus, ReceiptText, ScanLine, Sparkles, UserPlus, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

type NewClient = { first_name: string; middle_name: string; last_name: string; phone: string; gender: string; date_of_birth: string };
const NEW_CLIENT: NewClient = { first_name: "", middle_name: "", last_name: "", phone: "", gender: "female", date_of_birth: "" };
/** `price` is what this client is charged when it was changed here; `special` is a test that is on no list. */
type Picked = { kind: "scan" | "lab"; id: number; name: string; list: number; price?: string; special?: boolean };
const NO_SPECIAL = { name: "", price: "", kind: "scan" as "scan" | "lab" };

/** A client walks in: find them (or register them in a few fields), say who pays, pick scans, lab tests or both, and
 *  raise one Scancare invoice. The lab tests go on the hospital laboratory's queue by themselves; the sample is taken
 *  once the invoice is paid here. */
export function WalkInBill({ open, onClose, initialClient }: { open: boolean; onClose: (bill?: any) => void; initialClient?: any | null }) {
  const { running, badge } = useIdentity();
  // a client registered at the scan counter's own company (Scancare), not the main company
  const runs = (code?: string | null) => !!badge(code) && code === running("imaging");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [born, setBorn] = useState("");      // many patients share a name: the date of birth picks the right one
  const term = findTerm(q, born);
  const [client, setClient] = useState<any | null>(null);
  useEffect(() => { if (open && initialClient) setClient(initialClient); }, [open, initialClient]);
  const [newClient, setNewClient] = useState<NewClient | null>(null);
  const [kind, setKind] = useState<"scan" | "lab" | "special">("scan");
  const [special, setSpecial] = useState(NO_SPECIAL);
  const [testQ, setTestQ] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [payer, setPayer] = useState<Payer>(SCANCARE_PAYER);
  const [source, setSource] = useState<"self" | "royan" | "doctor">("self");
  const [referrer, setReferrer] = useState<any | null>(null);
  const [indication, setIndication] = useState("");
  const reset = () => { setQ(""); setBorn(""); setClient(null); setNewClient(null); setKind("scan"); setSpecial(NO_SPECIAL); setTestQ(""); setPicked([]); setPayer(SCANCARE_PAYER); setSource("self"); setReferrer(null); setIndication(""); };
  const found = useQuery({ queryKey: ["scancare-client", term], queryFn: () => api.hospital.patients.search(term), enabled: open && !!term && !client });
  const matches: any[] = found.data?.patients ?? (Array.isArray(found.data) ? found.data : []);

  // A client already on file starts on the payer of their record (their HMO or staff scheme); everyone else pays here.
  const hmos = useQuery({ queryKey: ["coverage-hmos"], queryFn: () => api.hospital.coverage.hmos(), staleTime: 300_000, enabled: open });
  const staff = useQuery({ queryKey: ["staff-schemes"], queryFn: () => api.hospital.queue.staffSchemes(), staleTime: 300_000, enabled: open });
  const listsReady = !!hmos.data && !!staff.data;
  useEffect(() => {
    if (!client || !listsReady) return;
    if (client.chosen_payer) { setPayer(client.chosen_payer); return; }
    const name = String(client.insurance?.hmo_name ?? client.hmo_provider ?? "").trim().toLowerCase();
    const member = String(client.insurance?.membership_id ?? client.hmo_id ?? "");
    const same = (o: any) => String(o.name ?? "").trim().toLowerCase() === name;
    const scheme = (staff.data?.schemes ?? []).find((s: any) => (client.staff_scheme_id && String(s.id) === String(client.staff_scheme_id)) || (name && same(s)));
    const hmo = name ? ((hmos.data?.hmos ?? []) as any[]).find((h) => same(h) && !h.self_pay) : undefined;
    setPayer(scheme ? { type: "staff", scheme_id: String(scheme.id), member } : hmo ? { type: "hmo", scheme_id: String(hmo.id), member } : SCANCARE_PAYER);
  }, [client?.id, listsReady]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Scancare's own price list, whoever pays: Scancare and Royan are separate businesses,
  // as the server charges it (12 Dec 2026).
  const prices = useQuery({ queryKey: ["scancare-prices"], queryFn: () => api.hospital.radiology.scancarePrices(),
                            enabled: open, staleTime: 300_000 });
  const own = prices.data;
  const listed = (t: Picked) => (t.special ? 0 : Number(own?.[t.kind]?.[String(t.id)] || t.list || 0));
  const priceOf = (t: Picked) => (t.price !== undefined ? Number(t.price) || 0 : listed(t));
  const charge = (t: Picked, price: string) => setPicked((ps) => ps.map((x) => (x === t ? { ...x, price } : x)));
  const addSpecial = () => {
    setPicked((ps) => [...ps, { kind: special.kind, id: -Date.now(), name: special.name.trim(), list: 0, price: special.price, special: true }]);
    setSpecial({ ...NO_SPECIAL, kind: special.kind });
  };

  const scans = useQuery({ queryKey: ["radiology-catalog-search", testQ], queryFn: () => api.hospital.clinical.searchRadiologyCatalog(testQ || undefined), enabled: open && kind === "scan" });
  const labs = useQuery({ queryKey: ["lab-catalog", testQ], queryFn: () => api.hospital.lab.listCatalog({ q: testQ.trim() || undefined }), enabled: open && kind === "lab", staleTime: 60_000 });
  const catalogue: Picked[] = (kind === "special" ? [] : (kind === "scan" ? scans : labs).data?.tests ?? [])
    .map((t: any) => ({ kind, id: Number(t.id), name: t.name, list: Number(t.base_price ?? t.price ?? 0) }))
    .filter((t: Picked) => !picked.some((p) => p.kind === t.kind && p.id === t.id));
  const total = picked.reduce((n, t) => n + priceOf(t), 0);
  const unpriced = picked.filter((t) => !priceOf(t));
  const hasLab = picked.some((t) => t.kind === "lab");

  const save = useMutation({
    mutationFn: async () => {
      let patient = client;
      if (!patient && newClient) {
        // Registered at Scancare: a Royan MRN (one record across both), marked as a Scancare registration
        const r = await api.hospital.patients.register({ ...newClient, middle_name: newClient.middle_name.trim() || undefined,
          date_of_birth: newClient.date_of_birth || undefined, address: undefined, ...payerFields(payer), registered_entity: running("imaging") } as any);
        if (r?.duplicate) throw new Error(`Already registered: ${(r.matches ?? []).map((m: any) => `${m.name} (${m.mrn})`).join(", ")}. Search for them instead.`);
        patient = { ...r.patient, chosen_payer: payer };
        setClient(patient); setNewClient(null);   // registered: a retry after an error must not register them again
      }
      if (!patient?.id) throw new Error("Choose or register the client");
      return api.hospital.radiology.scancareWalkIn({ patient_id: patient.id,
        studies: picked.filter((t) => !t.special && t.kind === "scan").map((t) => t.id), lab_tests: picked.filter((t) => !t.special && t.kind === "lab").map((t) => t.id),
        special: picked.filter((t) => t.special).map((t) => ({ name: t.name, price: priceOf(t), kind: t.kind })),
        prices: Object.fromEntries(picked.filter((t) => !t.special && t.price !== undefined && priceOf(t) !== listed(t)).map((t) => [`${t.kind}:${t.id}`, priceOf(t)])),
        payer_type: payer.type, payer_hmo_id: payer.scheme_id ? Number(payer.scheme_id) : undefined, membership_id: payer.member.trim() || undefined,
        referral_source: source, referrer_id: source === "doctor" ? referrer?.id : undefined,
        clinical_indication: indication.trim() || undefined });
    },
    onSuccess: (r: any) => {
      const owed = Number(r.bill?.patient_balance ?? 0);
      const queue = r.encounter?.queue_number ? ` (${r.encounter.queue_number})` : "";
      toast({ title: brand(`Scancare invoice ${r.bill?.bill_number ?? ""} raised`),
              description: `${owed > 0 ? `${naira(owed)} to pay` : "Nothing to pay here: billed to their cover"}.`
                + (r.lab_orders?.length ? ` The lab has ${r.lab_orders.length === 1 ? "the test" : "the tests"} on its queue${queue}${owed > 0 ? "; send the client there once they have paid" : "; send the client there"}.` : "") });
      for (const k of ["hospital-bills", "radiology-orders", "lab-orders", "clinical-queue", "scancare-overview"]) void qc.invalidateQueries({ queryKey: [k] });
      reset();
      onClose(r.bill);
    },
    onError: (e: any) => toast({ title: "Could not raise the invoice", description: e?.message, variant: "destructive" }),
  });
  const ready = (client || (newClient && newClient.first_name.trim() && newClient.last_name.trim() && newClient.phone.trim())) && payerReady(payer)
    && picked.length > 0 && unpriced.length === 0 && (source !== "doctor" || !!referrer);
  const setNew = (k: keyof NewClient) => (e: { target: { value: string } }) => newClient && setNewClient({ ...newClient, [k]: e.target.value });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{brand("Scancare walk-in registration")}</DialogTitle>
          <DialogDescription>{brand("Find the client or register them here (they get a hospital number and are marked as registered at Scancare), then choose scans, lab tests or both. They pay here; lab tests go straight to the laboratory's queue.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-xs">Client</Label>
            {client ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>{client.first_name} {client.middle_name} {client.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={client.mrn} /></span>{runs(client.registered_entity) && <span className="ml-1.5 rounded bg-primary/10 px-1 text-[10px] text-primary">{badge(client.registered_entity)}</span>}</span>
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => { setClient(null); setPayer(SCANCARE_PAYER); }}><X className="h-3.5 w-3.5" /></Button>
              </div>
            ) : newClient ? (
              <div className="grid grid-cols-2 gap-2 rounded-md border p-3">
                <Input placeholder="First name" value={newClient.first_name} onChange={setNew("first_name")} />
                <Input placeholder="Middle name" value={newClient.middle_name} onChange={setNew("middle_name")} />
                <Input placeholder="Last name" value={newClient.last_name} onChange={setNew("last_name")} />
                <Input placeholder="Phone" value={newClient.phone} onChange={setNew("phone")} />
                <select className="h-9 rounded-md border bg-background px-2 text-sm" value={newClient.gender} onChange={setNew("gender")}>
                  <option value="female">Female</option><option value="male">Male</option></select>
                <div className="flex items-center gap-2"><Label className="shrink-0 text-xs">Date of birth</Label>
                  <Input type="date" value={newClient.date_of_birth} onChange={setNew("date_of_birth")} /></div>
                <Button size="sm" variant="ghost" className="col-span-2 justify-self-end" onClick={() => setNewClient(null)}>Search instead</Button>
              </div>
            ) : (
              <>
                <div className="flex gap-2">
                  <Input placeholder="Search name, phone or hospital number" value={q} onChange={(e) => setQ(e.target.value)} />
                  <div className="flex shrink-0 items-center gap-1.5"><Label htmlFor="find-born" className="whitespace-nowrap text-xs">Date of birth</Label>
                    <Input id="find-born" inputMode="numeric" placeholder="dd/mm/yyyy" className="w-[7.5rem]" value={born} onChange={(e) => setBorn(typeBorn(e.target.value))} /></div>
                </div>
                {term && !found.isFetching && matches.length === 0 && <p className="text-xs text-muted-foreground">Nobody matches{born ? ". Check the date of birth, or clear it to search by name only" : ""}.</p>}
                {matches.length > 0 && <div className="max-h-64 space-y-1 overflow-y-auto">
                {matches.slice(0, 20).map((p) => (
                  <button key={p.id} className="block w-full rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setClient(p)}>
                    {p.first_name} {p.middle_name} {p.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>{runs(p.registered_entity) && <span className="ml-1.5 rounded bg-primary/10 px-1 text-[10px] text-primary">{badge(p.registered_entity)}</span>}
                    <span className="block text-xs font-medium">{patientLine(p)}</span></button>
                ))}</div>}
                <Button size="sm" variant="outline" onClick={() => setNewClient(NEW_CLIENT)}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> New client
                </Button>
              </>
            )}
          </div>
          {(client || newClient) && (
            <div className="space-y-1">
              <Label className="text-xs">Who pays</Label>
              <PayerChooser value={payer} onChange={setPayer} scancare />
            </div>
          )}
          <div className="space-y-2">
            <Label>Tests</Label>
            <Segmented label="Kind of test" value={kind} onChange={(k) => { setKind(k); setTestQ(""); }} options={[
              { value: "scan", label: "Radiology / scans", icon: ScanLine, count: picked.filter((t) => !t.special && t.kind === "scan").length },
              { value: "lab", label: "Laboratory tests", icon: FlaskConical, count: picked.filter((t) => !t.special && t.kind === "lab").length },
              { value: "special", label: "Special test", icon: Sparkles, count: picked.filter((t) => t.special).length }]} />
            {picked.map((t) => (
              <div key={`${t.kind}:${t.id}`} className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-1.5 text-sm">
                <span className="flex min-w-0 items-center gap-1.5">{t.kind === "lab" ? <FlaskConical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ScanLine className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                  <span className="min-w-0"><span className="block font-medium">{t.name}</span>
                    {t.special ? <span className="text-xs text-muted-foreground">Special test, done by {t.kind === "lab" ? "the laboratory" : brand("Scancare")}</span>
                      : t.price !== undefined && priceOf(t) !== listed(t) && <span className="text-xs text-amber-700 dark:text-amber-400">List price {listed(t) ? naira(listed(t)) : "not set"}</span>}</span></span>
                <span className="flex shrink-0 items-center gap-1"><span className="text-muted-foreground">₦</span>
                  <Input type="number" min="0" inputMode="decimal" aria-label={`Price of ${t.name}`} title="Change the price for this client" placeholder="Price"
                    className="h-8 w-28 text-right font-semibold tabular-nums" value={t.price ?? (listed(t) ? String(listed(t)) : "")} onChange={(e) => charge(t, e.target.value)} />
                  <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setPicked(picked.filter((x) => x !== t))}><X className="h-3.5 w-3.5" /></Button></span>
              </div>
            ))}
            {kind === "special" ? (
              <div className="space-y-2 rounded-md border bg-card p-3">
                <p className="text-xs text-muted-foreground">A test that is not on either list: write what it is and what it costs.</p>
                <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
                  <Input aria-label="Special test" placeholder="What is the test?" value={special.name} onChange={(e) => setSpecial({ ...special, name: e.target.value })} />
                  <Input aria-label="Price of the special test" type="number" min="0" inputMode="decimal" placeholder="Price (₦)" value={special.price} onChange={(e) => setSpecial({ ...special, price: e.target.value })} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">Done by</span>
                  <Segmented size="sm" label="Done by" value={special.kind} onChange={(k) => setSpecial({ ...special, kind: k })} options={[{ value: "scan", label: brand("Scancare") }, { value: "lab", label: "The laboratory" }]} />
                  <Button size="sm" className="ml-auto gap-1" disabled={special.name.trim().length < 2 || !(Number(special.price) > 0)} onClick={addSpecial}><Plus className="h-3.5 w-3.5" /> Add this test</Button>
                </div>
              </div>
            ) : <>
            <Input placeholder={kind === "scan" ? "Search the radiology tariff (e.g. ultrasound pelvis)" : "Search lab tests (e.g. FBC, malaria, urinalysis)"} value={testQ} onChange={(e) => setTestQ(e.target.value)} />
            <div className="max-h-40 overflow-y-auto rounded-md border">
              {(kind === "scan" ? scans : labs).isLoading && <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin" /></div>}
              {catalogue.slice(0, 40).map((t) => (
                <button key={t.id} type="button" className="flex w-full justify-between px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setPicked([...picked, t])}>
                  <span>{t.name}</span><span className="text-muted-foreground">{priceOf(t) ? naira(priceOf(t)) : "no price"}</span></button>
              ))}
            </div></>}
            {hasLab && <p className="text-xs text-muted-foreground">{brand("The lab tests go to the Royan laboratory's queue. The lab takes the sample once this invoice is paid.")}</p>}
            {unpriced.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">Type a price for {unpriced.map((t) => t.name).join(", ")}, or remove it.</p>}
          </div>
          <div className="space-y-2">
            <Label className="text-xs">Referral</Label>
            <Segmented label="Referral" value={source} onChange={(v) => setSource(v as typeof source)} options={[
              { value: "self", label: "Walk-in (self)" }, { value: "royan", label: brand("Referred by Royan Hospital") }, { value: "doctor", label: "Referred by a doctor" }]} />
            {source === "doctor" && <ReferrerPicker value={referrer} onChange={setReferrer} />}
          </div>
          <Input placeholder="Clinical indication (optional)" value={indication} onChange={(e) => setIndication(e.target.value)} />
        </div>
        <DialogFooter className="items-center">
          <span className="mr-auto text-sm font-semibold">Total {naira(total)}</span>
          <Button disabled={!ready || save.isPending || (payer.type !== "private" && prices.isLoading)} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}<ReceiptText className="mr-1 h-4 w-4" /> {brand("Raise Scancare invoice")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Register a client at Scancare (11 Dec 2026): Scancare's own front desk. One record with the hospital (a Royan
 *  number), marked as registered at Scancare so it carries the Scancare badge everywhere. After registering, the
 *  walk-in opens on them, with the payer chosen here, to pick the tests and the referral. */
export function ScancareRegisterDialog({ open, onClose, part = "imaging" }: { open: boolean; onClose: (patient?: any) => void; part?: "imaging" | "urology" }) {
  const { running } = useIdentity();
  const entity = running(part);      // the company that runs the scan counter or the urology clinic (Settings › Hospital identity)
  const { toast } = useToast();
  // Urology's desk (22 Dec 2026) registers the same way: one Royan number, marked with the urology tag.
  const uro = part === "urology";
  const start = uro ? EMPTY_PAYER : SCANCARE_PAYER;
  const empty = { first_name: "", middle_name: "", last_name: "", phone: "", gender: "female", date_of_birth: "", email: "", address: "" };
  const [f, setF] = useState(empty);
  const [payer, setPayer] = useState<Payer>(start);
  const close = (p?: any) => { setF(empty); setPayer(start); onClose(p); };
  const save = useMutation({
    mutationFn: async () => {
      const r = await api.hospital.patients.register({
        ...f, middle_name: f.middle_name.trim() || undefined, date_of_birth: f.date_of_birth || undefined, email: f.email.trim() || undefined, address: f.address.trim() || undefined,
        ...payerFields(payer), registered_entity: entity } as any);
      if (r?.duplicate) throw new Error(`Already registered: ${(r.matches ?? []).map((m: any) => `${m.name} (${m.mrn})`).join(", ")}. Find them under Walk-in registration.`);
      return r;
    },
    onSuccess: (r: any) => {
      toast(uro ? { title: `Registered at urology: ${r.patient?.mrn ?? r.mrn ?? ""}`, description: "Now arrive them at the urology clinic." }
        : { title: brand(`Registered at Scancare: ${r.patient?.mrn ?? r.mrn ?? ""}`), description: "Now choose their scans or lab tests, and who sent them." });
      close(r.patient ? { ...r.patient, chosen_payer: payer } : undefined);
    },
    onError: (e: any) => toast({ title: "Could not register", description: e?.message, variant: "destructive" }),
  });
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ready = f.first_name.trim() && f.last_name.trim() && f.phone.trim() && payerReady(payer);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><UserPlus className="h-4 w-4 text-primary" /> {uro ? "Register a urology patient" : brand("Register a Scancare client")}</DialogTitle>
          <DialogDescription>{uro ? brand("They get the same Royan hospital number as everyone else, with the urology tag.")
            : brand("They get a hospital number, shared with Royan Hospital, and are marked as registered at Scancare.")}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">First name *</Label><Input value={f.first_name} onChange={set("first_name")} /></div>
          <div className="space-y-1"><Label className="text-xs">Middle name</Label><Input value={f.middle_name} onChange={set("middle_name")} /></div>
          <div className="space-y-1"><Label className="text-xs">Last name *</Label><Input value={f.last_name} onChange={set("last_name")} /></div>
          <div className="space-y-1"><Label className="text-xs">Phone *</Label><Input value={f.phone} onChange={set("phone")} /></div>
          <div className="space-y-1"><Label className="text-xs">Gender</Label>
            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.gender} onChange={set("gender")}>
              <option value="female">Female</option><option value="male">Male</option></select></div>
          <div className="space-y-1"><Label className="text-xs">Date of birth</Label><Input type="date" value={f.date_of_birth} onChange={set("date_of_birth")} /></div>
          <div className="space-y-1"><Label className="text-xs">Email</Label><Input type="email" value={f.email} onChange={set("email")} placeholder="for results" /></div>
          <div className="col-span-2 space-y-1"><Label className="text-xs">Address</Label><Input value={f.address} onChange={set("address")} /></div>
          <div className="col-span-2 space-y-1 border-t pt-3"><Label className="text-xs">Who pays</Label><PayerChooser value={payer} onChange={setPayer} scancare={!uro} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => close()}>Cancel</Button>
          <Button disabled={!ready || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{uro ? "Register and arrive" : "Register and choose tests"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
