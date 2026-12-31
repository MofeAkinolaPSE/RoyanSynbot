import { NotInStock } from "@/components/pharmacy/NotInStock";
import { findTerm, patientLine, typeBorn } from "@/lib/patient-line";
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PayerChooser, EMPTY_PAYER, payerFields, payerReady, type Payer } from "@/components/shared/PayerChooser";
import { WhoPays } from "@/components/billing/WhoPays";
import { FlaskConical, Loader2, Pill, Plus, ReceiptText, Stethoscope, Syringe, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
type Kind = "lab" | "drug" | "vaccine" | "service";
const ICON = { lab: FlaskConical, drug: Pill, vaccine: Syringe, service: Stethoscope };
type Picked = { kind: Kind; id: number; name: string; price: number; qty: number; patientPays?: boolean; left?: number; dosage?: string; frequency?: string; duration?: string };

/** A patient comes only for a lab test or to buy medicines over the counter (11 Dec 2026): the cashier finds or
 *  registers them, picks the tests / medicines, and one click opens the visit - no vitals, no doctor - on the lab queue
 *  (or the pharmacy's, medicines only), places the orders and raises the bill, which opens to take payment.
 *  Scans are booked at Scancare's own front desk.
 *  A patient already on a visit gets it on that visit, with any other service on the price list; on an HMO visit each one
 *  is the HMO's or the patient's to pay (client, 17 Dec 2026).
 *  `pharmacy`: the pharmacist's own way in (client, 19 Dec 2026). Medicines only, for a customer from outside (a name is
 *  enough) or any patient, private, HMO or staff; the money is taken at the cashier and the medicine handed over as usual. */
export function ServiceWalkIn({ open, onClose, initialClient, pharmacy = false }: {
  pharmacy?: boolean;
  open: boolean; onClose: (bills?: any[]) => void; initialClient?: any | null;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [born, setBorn] = useState("");      // many patients share a name: the date of birth picks the right one
  const term = findTerm(q, born);
  const [client, setClient] = useState<any | null>(null);
  useEffect(() => { if (open && initialClient) { setClient(initialClient); if (initialClient.vaccine) setKind("vaccine"); } }, [open, initialClient]);
  const [newClient, setNewClient] = useState<{ first_name: string; middle_name: string; last_name: string; phone: string; gender: string; date_of_birth: string } | null>(null);
  const [payer, setPayer] = useState<Payer>(EMPTY_PAYER);
  const [kind, setKind] = useState<Kind>(pharmacy ? "drug" : "lab");
  const [testQ, setTestQ] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [indication, setIndication] = useState("");
  const reset = () => { setQ(""); setBorn(""); setClient(null); setNewClient(null); setPayer(EMPTY_PAYER); setKind(pharmacy ? "drug" : "lab"); setTestQ(""); setPicked([]); setIndication(""); };

  const found = useQuery({ queryKey: ["service-walkin-client", term], queryFn: () => api.hospital.patients.search(term), enabled: open && !!term && !client });
  const matches: any[] = found.data?.patients ?? (Array.isArray(found.data) ? found.data : []);
  const labCat = useQuery({ queryKey: ["lab-catalog", testQ], queryFn: () => api.hospital.lab.listCatalog({ q: testQ.trim() || undefined }),
                            enabled: open && kind === "lab", staleTime: 60_000 });
  const drugCat = useQuery({ queryKey: ["counter-drugs", testQ, pharmacy], queryFn: () => api.hospital.billing.counterDrugs(testQ.trim() || undefined, pharmacy),
                             enabled: open && kind === "drug", staleTime: 60_000 });
  const svcCat = useQuery({ queryKey: ["counter-services", kind, testQ], queryFn: () => api.hospital.coverage.services({ q: testQ.trim() || undefined, category: kind === "vaccine" ? "immunisation" : undefined, limit: 60 }),
                            enabled: open && (kind === "service" || kind === "vaccine"), staleTime: 60_000 });
  // the visit they are already on: what is added joins it, and who pays follows it
  const here = useQuery({ queryKey: ["service-walkin-visit", client?.id], queryFn: () => api.hospital.queue.getActiveEncounter(client.id), enabled: open && !!client?.id, staleTime: 0 });
  const visit = client ? here.data?.active_encounter : null;
  // on the ward: what is added joins the stay and its one bill (client, 31 Dec 2026: meals billed here one by one, each on its own bill)
  const onWard = !!visit && (!!visit.bed_id || visit.encounter_type === "inpatient");
  const pays = client ? visit?.payer_type ?? client.patient_type : payer.type;
  const byHmo = pays === "hmo" || pays === "staff";
  const notHere = kind === "vaccine" ? [] : ["lab", "pharmacy", "imaging", "immunisation"];
  const options: Picked[] = (kind === "lab" ? labCat.data?.tests ?? [] : kind === "drug" ? drugCat.data?.drugs ?? []
    : (svcCat.data?.services ?? []).filter((s: any) => !notHere.includes(s.category)))
    .map((t: any) => ({ kind, id: Number(t.id), name: t.name + (kind === "drug" && t.form && t.form !== "other" ? ` (${t.form})` : ""), price: Number(t.base_price ?? t.price ?? 0), qty: 1, left: t.on_hand }))
    .filter((t: Picked) => !picked.some((p) => p.kind === t.kind && p.id === t.id));
  const total = picked.reduce((n, p) => n + p.price * p.qty, 0);

  const save = useMutation({
    mutationFn: async () => {
      let patient = client;
      if (!patient && newClient) {
        const r = await api.hospital.patients.register({ ...newClient, date_of_birth: newClient.date_of_birth || undefined, address: undefined,
          ...payerFields(payer) } as any);
        if (r?.duplicate && pharmacy && r.matches?.length) {      // a customer who bought here before: the same record
          const m = r.matches[0];
          patient = window.confirm(`${m.name} (${m.mrn}${m.phone ? `, ${m.phone}` : ""}) is on file already. Is it the same person?\n\nOK: yes, use that record. Cancel: no, a different person.`)
            ? m : (await api.hospital.patients.register({ ...newClient, date_of_birth: newClient.date_of_birth || undefined, address: undefined, ...payerFields(payer) } as any, true)).patient;
        } else if (r?.duplicate) throw new Error(`Already registered: ${(r.matches ?? []).map((m: any) => `${m.name} (${m.mrn})`).join(", ")}. Search for them instead.`);
        else patient = r.patient;
      }
      if (!patient?.id) throw new Error("Choose or register the patient");
      return api.hospital.billing.serviceVisit({
        patient_id: Number(patient.id),
        lab_tests: picked.filter((p) => p.kind === "lab").map((p) => p.id),
        drugs: picked.filter((p) => p.kind === "drug").map((p) => ({ formulary_id: p.id, quantity: p.qty, dosage: p.dosage?.trim() || undefined, frequency: p.frequency?.trim() || undefined, duration: p.duration?.trim() || undefined, patient_pays: byHmo && !!p.patientPays })),
        services: picked.filter((p) => p.kind === "service" || p.kind === "vaccine").map((p) => ({ service_id: p.id, quantity: p.qty, patient_pays: byHmo && !!p.patientPays })),
        patient_pays_labs: byHmo ? picked.filter((p) => p.kind === "lab" && p.patientPays).map((p) => p.id) : [],
        clinical_indication: indication.trim() || undefined,
      });
    },
    onSuccess: (r: any) => {
      const bills: any[] = (r?.bills ?? []).map((b: any) => b?.bill ?? b).filter(Boolean);   // each is {ok, bill, items}
      toast({ title: r?.already_active ? `Added to their visit${r?.encounter?.queue_number ? ` ${r.encounter.queue_number}` : ""}` : !r?.encounter ? "The bill is made" : `${picked.every((p) => p.kind === "vaccine") ? "On the immunization queue" : picked.every((p) => p.kind === "drug") ? "On the pharmacy queue" : "On the lab queue"}${r?.encounter?.queue_number ? ` as ${r.encounter.queue_number}` : ""}`,
              description: bills.length ? `Bill ${bills.map((b) => b.bill_number).filter(Boolean).join(", ")} - ${pharmacy ? (byHmo ? "the HMO pays what it covers. It is under To Dispense." : "the customer pays at the cashier, then it is ready under To Dispense.") : "take the payment."}`
                                        : r?.unpriced?.length ? `No price on file for ${r.unpriced.join(", ")}.` : undefined });
      for (const k of ["pharmacy-rx", "pharmacy-stats", "hospital-bills", "hospital-unbilled-encounters", "immunisation-queue", "clinical-queue", "lab-orders", "radiology-orders"])
        void qc.invalidateQueries({ queryKey: [k] });
      reset();
      onClose(bills);
    },
    onError: (e: any) => toast({ title: "Could not add them", description: e?.message, variant: "destructive" }),
  });
  // a child's next vaccines come chosen from the schedule; the cashier keeps them or changes them (client, 17 Dec 2026)
  const due = useQuery({ queryKey: ["vaccines-due", client?.id], queryFn: () => api.hospital.mch.vaccinesDue(client.id), enabled: open && !!client?.id && kind === "vaccine", staleTime: 60_000 });
  const [offered, setOffered] = useState<number | null>(null);
  const dueRows: any[] = due.data?.due ?? [];
  useEffect(() => {
    if (!open) { setOffered(null); return; }
    if (kind !== "vaccine" || !client?.id || !due.data || offered === client.id) return;
    setOffered(client.id);
    const add = dueRows.filter((d) => d.service_id).map((d) => ({ kind: "vaccine" as Kind, id: Number(d.service_id), name: d.name, price: Number(d.price ?? 0), qty: 1 }));
    setPicked((now) => (now.some((p) => p.kind === "vaccine") ? now : [...now, ...add.filter((a, i) => add.findIndex((x) => x.id === a.id) === i)]));
  }, [open, kind, client?.id, due.data, offered]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = (client || (newClient && newClient.first_name.trim() && newClient.last_name.trim() && (pharmacy || newClient.phone.trim()) && payerReady(payer)))
    && picked.length > 0 && !here.isLoading;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FlaskConical className="h-4 w-4 text-primary" /> {pharmacy ? "Direct sale or prescription" : visit ? "Add a service" : "Make a bill"}</DialogTitle>
          {onWard && (
            <div className="rounded-md border-2 border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-tour-id="walkin-on-ward">
              <b>This patient is on the ward.</b> What you add or bill here goes on their stay, on the one bill for the stay, whatever visit was chosen: no bill of its own.
              Meals, oxygen, nursing services and the like are best added by the ward, from the patient's bed (<b>Wards &amp; Beds</b>, the bed, <b>Add to the bill</b>).
            </div>
          )}
          <DialogDescription>{pharmacy && !visit ? <>For somebody from outside who only wants medicines (press <b>Customer from outside</b>), or for any patient of the hospital. The bill goes to the cashier, or to the HMO, and the medicines wait under To Dispense.</> : visit ? <>It joins the visit they are already on{visit.queue_number ? <> (<b>{visit.queue_number}</b>)</> : ""}, on a bill of its own. Nothing is registered again.</> : <>Choose the patient, then what to bill. Lab tests, medicines and vaccines send the patient to the lab, the pharmacy or the immunization nurse, with no vitals and no doctor. <b>Other services</b> {brand("alone make a bill and nothing else, for example a charge that was missed. For a scan, send the patient to Scancare.")}</>}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-xs">{pharmacy ? "Customer or patient" : "Patient"}</Label>
            {client ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>{client.first_name ?? client.patient_name} {client.last_name ?? ""} <span className="font-mono text-xs text-muted-foreground"><Mrn v={client.mrn ?? client.patient_mrn} /></span></span>
                {!initialClient && <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setClient(null)}><X className="h-3.5 w-3.5" /></Button>}
              </div>
            ) : newClient ? (
              <div className="grid grid-cols-2 gap-2 rounded-md border p-3">
                <Input placeholder="First name" value={newClient.first_name} onChange={(e) => setNewClient({ ...newClient, first_name: e.target.value })} />
                <Input placeholder="Middle name" value={newClient.middle_name} onChange={(e) => setNewClient({ ...newClient, middle_name: e.target.value })} />
                <Input placeholder="Last name" value={newClient.last_name} onChange={(e) => setNewClient({ ...newClient, last_name: e.target.value })} />
                <Input placeholder={pharmacy ? "Phone (if they give it)" : "Phone"} value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} />
                <select className="h-9 rounded-md border bg-background px-2 text-sm" value={newClient.gender} onChange={(e) => setNewClient({ ...newClient, gender: e.target.value })}>
                  <option value="female">Female</option><option value="male">Male</option></select>
                <div className="col-span-2 flex items-center gap-2"><Label className="text-xs">Date of birth</Label>
                  <Input type="date" className="w-44" value={newClient.date_of_birth} onChange={(e) => setNewClient({ ...newClient, date_of_birth: e.target.value })} />
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setNewClient(null)}>Search instead</Button></div>
                <div className="col-span-2 space-y-1 border-t pt-2"><Label className="text-xs">Who pays</Label><PayerChooser value={payer} onChange={setPayer} /></div>
              </div>
            ) : (
              <>
                <div className="flex gap-2">
                  <Input autoFocus placeholder="Search name, phone or hospital number" value={q} onChange={(e) => setQ(e.target.value)} />
                  <div className="flex shrink-0 items-center gap-1.5"><Label htmlFor="find-born" className="whitespace-nowrap text-xs">Date of birth</Label>
                    <Input id="find-born" inputMode="numeric" placeholder="dd/mm/yyyy" className="w-[7.5rem]" value={born} onChange={(e) => setBorn(typeBorn(e.target.value))} /></div>
                </div>
                {term && !found.isFetching && matches.length === 0 && <p className="text-xs text-muted-foreground">Nobody matches{born ? ". Check the date of birth, or clear it to search by name only" : ""}.</p>}
                {matches.length > 0 && <div className="max-h-64 space-y-1 overflow-y-auto">
                {matches.slice(0, 20).map((p) => (
                  <button key={p.id} className="block w-full rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setClient(p)}>
                    {p.first_name} {p.middle_name} {p.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>
                    <span className="block text-xs font-medium">{patientLine(p)}</span></button>
                ))}</div>}
                <Button size="sm" variant="outline" onClick={() => setNewClient({ first_name: "", middle_name: "", last_name: "", phone: "", gender: "female", date_of_birth: "" })}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> {pharmacy ? "Customer from outside" : "New patient"}
                </Button>
              </>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs">{visit ? "What to add" : "What they came for"}</Label>
              <div className="inline-flex rounded-md border bg-muted p-0.5 text-xs">
                {([["lab", "Lab tests", FlaskConical], ["drug", "Medicines", Pill], ["vaccine", "Vaccines", Syringe], ["service", "Other services", Stethoscope]] as [Kind, string, typeof Pill][]).filter(([k]) => pharmacy ? k === "drug" : true).map(([k, label, Icon]) => (
                  <button key={k} type="button" onClick={() => setKind(k)}
                    className={cn("flex items-center gap-1 rounded px-3 py-1 font-medium", kind === k ? "bg-primary text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>
                    <Icon className="h-3.5 w-3.5" />{label}</button>
                ))}
              </div>
            </div>
            {kind === "vaccine" && dueRows.length > 0 && (
              <p className="rounded-md bg-primary/5 px-3 py-2 text-xs">On the schedule: <b>{dueRows.map((d) => d.vaccine_name).join(", ")}</b>, {dueRows[0].overdue ? "was due" : "due"} {new Date(dueRows[0].due_date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}.
                {dueRows.some((d) => !d.service_id) ? ` Not on the price list: ${dueRows.filter((d) => !d.service_id).map((d) => d.vaccine_name).join(", ")}.` : ""} Take off or add any before you bill.</p>
            )}
            {picked.map((p) => { const Icon = ICON[p.kind]; return (
              <div key={`${p.kind}:${p.id}`} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border px-3 py-1.5 text-sm">
                <span className="flex items-center gap-1.5"><Icon className="h-3.5 w-3.5 text-muted-foreground" />{p.name}</span>
                <span className="flex items-center gap-2">
                  {p.kind !== "lab" && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">Qty
                      <Input type="number" min={1} step={1} className="h-7 w-16 px-1.5 text-sm" value={p.qty}
                        onChange={(e) => setPicked(picked.map((x) => (x === p ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))} />
                      {p.price ? `× ${naira(p.price)} =` : ""}</span>
                  )}
                  {p.price ? naira(p.price * p.qty) : <span className="text-xs text-amber-600">no price</span>}
                  <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setPicked(picked.filter((x) => x !== p))}><X className="h-3.5 w-3.5" /></Button></span>
                {pharmacy && p.kind === "drug" && (
                  <span className="grid basis-full grid-cols-3 gap-1.5">
                    {([["dosage", "Dose, e.g. 1 tablet"], ["frequency", "How often"], ["duration", "For how long"]] as const).map(([k, ph]) => (
                      <Input key={k} className="h-7 px-1.5 text-xs" placeholder={ph} value={p[k] ?? ""} onChange={(e) => setPicked(picked.map((x) => (x === p ? { ...x, [k]: e.target.value } : x)))} />))}
                  </span>
                )}
                {byHmo && <WhoPays className="basis-full" patientPays={!!p.patientPays} onChange={(v) => setPicked(picked.map((x) => (x === p ? { ...x, patientPays: v } : x)))} />}
              </div>
            ); })}
            <Input placeholder={kind === "vaccine" ? "Search vaccines (e.g. rotavirus, HPV, hepatitis B)" : kind === "service" ? "Search services (e.g. dressing, injection, ECG)" : kind === "lab" ? "Search lab tests (e.g. FBC, malaria, urinalysis)" : "Search medicines (e.g. paracetamol, ORS, vitamin C)"} value={testQ} onChange={(e) => setTestQ(e.target.value)} />
            <div className="max-h-48 overflow-y-auto rounded-md border">
              {(kind === "lab" ? labCat : kind === "drug" ? drugCat : svcCat).isLoading && <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin" /></div>}
              {options.slice(0, 40).map((t) => (
                <button key={`${t.kind}:${t.id}`} className="flex w-full justify-between px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setPicked([...picked, t])}>
                  <span>{t.name}</span><span className="text-muted-foreground">{pharmacy && t.left != null ? `${Number(t.left).toLocaleString()} in stock · ` : ""}{t.price ? naira(t.price) : "no price"}</span></button>
              ))}
              {kind === "drug" && <NotInStock data={drugCat.data} />}
            </div>
          </div>
          {!pharmacy && <Input placeholder="Clinical indication / note for the lab (optional)" value={indication} onChange={(e) => setIndication(e.target.value)} />}
        </div>
        <DialogFooter className="items-center">
          <span className="mr-auto text-sm font-semibold">Total {naira(total)}{byHmo && <span className="block text-xs font-normal text-muted-foreground">List prices. What the HMO covers goes at their agreed price.</span>}</span>
          <Button disabled={!ready || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}<ReceiptText className="mr-1 h-4 w-4" /> {pharmacy ? (byHmo ? "Prescribe and bill" : "Send the bill to the cashier") : visit ? "Add and bill" : "Bill and send on"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
