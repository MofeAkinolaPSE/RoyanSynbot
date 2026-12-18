/**
 * The lab raises tests itself: choose the patient, add as many tests as are wanted, then order them all together on one
 * bill (client, 18 Dec 2026). They go on the patient's open visit, or open a lab-only one.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Search, TestTube, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { askNotice } from "@/lib/ask";

interface Pick { name: string; code?: string; specimen_type?: string; typed?: boolean }
export const patientLabel = (p: any): string =>
  p?.full_name || [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(" ") || `Patient ${p?.id}`;

function useTyped(v: string) {
  const [t, setT] = useState("");
  useEffect(() => { const h = setTimeout(() => setT(v.trim()), 300); return () => clearTimeout(h); }, [v]);
  return t.length >= 2 && v.trim().length >= 2 ? t : "";
}

export function OrderTestsDialog({ patient: given, onClose }: { patient?: any | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [patient, setPatient] = useState<any | null>(given ?? null);
  const [who, setWho] = useState("");
  const [tests, setTests] = useState<Pick[]>([]);
  const [text, setText] = useState("");
  const [urgency, setUrgency] = useState("routine");
  const [notes, setNotes] = useState("");
  const box = useRef<HTMLInputElement>(null);

  const whoTerm = useTyped(who), term = useTyped(text);
  const people = useQuery({ queryKey: ["patients-search", "lab", whoTerm], queryFn: () => api.hospital.patients.search(whoTerm), enabled: !!whoTerm && !patient });
  const found = useQuery({ queryKey: ["lab-catalog-search", term], queryFn: () => api.hospital.lab.searchCatalog(term), enabled: !!term });
  const has = (n: string) => tests.some((t) => t.name.toLowerCase() === n.trim().toLowerCase());
  const options: any[] = term ? (found.data?.tests ?? []) : [];

  const add = (t: Pick) => {
    if (!has(t.name)) setTests((l) => [...l, t]);
    setText(""); box.current?.focus();
  };

  const order = useMutation({
    mutationFn: () => api.hospital.lab.placeOrders({
      patient_id: Number(patient.id), urgency, notes: notes.trim() || undefined,
      tests: tests.map((t) => ({ test_name: t.name, test_code: t.code || undefined, sample_type: t.specimen_type || undefined })),
    }),
    onSuccess: (r: any) => {
      const what = `${tests.map((t) => t.name).join(", ")} for ${patientLabel(patient)}`;
      const title = tests.length > 1 ? `${tests.length} tests ordered` : "Test ordered";
      const owed = Number(r?.bill?.patient_balance ?? 0);
      const noPrice = r?.unpriced ? `\nNo price on file for ${r.unpriced}: the cashier sets it and takes the payment.` : "";
      onClose();
      // the patient pays before the specimen: a pop-up, so it is not missed (12 Dec 2026)
      if ((r?.payment && !r.payment.ok) || noPrice) {
        void askNotice(`${title}${r?.payment?.ok === false ? " - payment needed first" : ""}\n${what}\n${r?.bill && owed > 0
          ? `Bill ${r.bill.bill_number}: ₦${owed.toLocaleString("en-NG")}. Send the patient to the cashier; the specimen and the results open once it is paid.`
          : r?.payment?.reason ?? ""}${noPrice}`);
      } else toast({ title, description: `${what}${r?.bill ? ` - on bill ${r.bill.bill_number}` : ""}` });
      for (const k of ["hospital-bills", "clinical-queue", "lab-orders", "lab-stats"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => toast({ title: "Could not order", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !order.isPending) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Order tests</DialogTitle>
          <DialogDescription>Add every test the patient needs, then order them together on one bill. A private patient pays before the specimen is taken.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-1">
          <div className="space-y-1">
            <Label>Patient <span className="text-destructive">*</span></Label>
            {patient ? (
              <div className="flex items-center justify-between rounded-md border bg-muted/40 px-3 py-2">
                <p className="min-w-0 truncate text-sm font-medium">{patientLabel(patient)} <span className="font-mono text-xs font-normal text-muted-foreground">{patient.mrn}</span></p>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => { setPatient(null); setWho(""); }}>Change</Button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
                  <Input className="pl-8" autoFocus placeholder="Name, MRN, card number or phone" value={who} onChange={(e) => setWho(e.target.value)} autoComplete="off" />
                </div>
                {whoTerm && (
                  <ul className="max-h-48 divide-y overflow-y-auto rounded-md border bg-popover">
                    {people.isLoading && <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>}
                    {people.data && !(people.data.patients ?? []).length && <li className="px-3 py-2 text-sm text-muted-foreground">No patient found.</li>}
                    {(people.data?.patients ?? []).map((p: any) => (
                      <li key={p.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground" onClick={() => setPatient(p)}>
                        <span className="font-medium">{patientLabel(p)}</span> <span className="font-mono text-xs opacity-75">{p.mrn}{p.phone ? ` · ${p.phone}` : ""}</span>
                      </button></li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          <div className="space-y-1">
            <Label>Tests <span className="text-destructive">*</span>{tests.length > 0 && <span className="font-normal text-muted-foreground"> · {tests.length} to order</span>}</Label>
            {tests.length > 0 && (
              <ol className="divide-y rounded-md border">
                {tests.map((t, i) => (
                  <li key={t.name} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <span className="w-5 shrink-0 tabular-nums text-muted-foreground">{i + 1}.</span>
                    <span className="min-w-0 flex-1 font-medium">{t.name}{(t.specimen_type || t.typed) && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{t.typed ? "not in the catalogue" : t.specimen_type}</span>}</span>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${t.name}`} onClick={() => setTests((l) => l.filter((x) => x !== t))}><X className="h-4 w-4" /></Button>
                  </li>
                ))}
              </ol>
            )}
            <div className="relative">
              <TestTube className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
              <Input ref={box} className="pl-8" placeholder={tests.length ? "Add another test" : "Search the test catalogue"} value={text} autoComplete="off"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { const first = options.find((t) => !has(t.name)); if (e.key === "Enter" && first) { e.preventDefault(); add(first); } }} />
            </div>
            {term && (
              <ul className="max-h-48 divide-y overflow-y-auto rounded-md border bg-popover">
                {found.isLoading && <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>}
                {options.map((t: any) => (
                  <li key={t.id}><button type="button" disabled={has(t.name)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:opacity-60" onClick={() => add(t)}>
                    <Plus className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1 font-medium">{t.name}</span>
                    <span className="text-xs opacity-75">{has(t.name) ? "added" : [t.code, t.specimen_type].filter(Boolean).join(" · ")}</span>
                  </button></li>
                ))}
                {found.data && !options.length && (
                  <li><button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground" onClick={() => add({ name: text.trim(), typed: true })}>
                    <Plus className="h-3.5 w-3.5 shrink-0" /> Not in the catalogue. Add “{text.trim()}” as typed
                  </button></li>
                )}
              </ul>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Urgency</Label>
              <Select value={urgency} onValueChange={setUrgency}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="routine">Routine</SelectItem><SelectItem value="urgent">Urgent</SelectItem><SelectItem value="stat">STAT</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Notes (optional)</Label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. repeat sample" />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!patient || !tests.length || order.isPending} onClick={() => order.mutate()}>
            {order.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{tests.length > 1 ? `Order ${tests.length} tests` : "Order test"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
