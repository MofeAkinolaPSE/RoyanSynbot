/**
 * A ward patient's drugs, all at once (client, 17 Dec 2026).
 *
 *   IssueDrugsDialog    tick the drugs, one nurse's name, Issue
 *   ConfirmGivenDialog  how much of each the patient received. The nurse confirms it; the pharmacist closes the drugs on it
 *                       ("Nothing more to give"), and the bill and the shelf follow (backend services/ward_drugs.py)
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCheck, CheckCircle2, Loader2, PackageCheck, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const when = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const CLOSED = ["cancelled", "returned", "discontinued"];
type Id = number | string;
/** The same drug prescribed twice stands together. */
const byName = (a: any, b: any) => String(a.drug_name).localeCompare(String(b.drug_name)) || Number(a.id) - Number(b.id);

function useWardDrugs(encounterId: Id) {
  return useQuery({ queryKey: ["ward-drugs", String(encounterId)], queryFn: () => api.hospital.pharmacy.wardDrugs(encounterId), staleTime: 0, refetchOnMount: "always" });
}

/** Everything on screen that shows this visit's drugs, bill or way home. */
export function useWardDrugsChanged() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["ward-drugs", "discharge-steps", "stay-drugs", "encounter-charges", "open-stays", "pharmacy-panel-visit-rx", "pharmacy-panel-rx",
      "pharmacy-rx", "pharmacy-prescriptions", "pharmacy-stats", "pharmacy-inventory", "hospital-bills"]) void qc.invalidateQueries({ queryKey: [k] });
  };
}

// ── Issue several ───────────────────────────────────────────────────────────

export function IssueDrugsDialog({ encounterId, patient, nurse: startNurse = "", onClose, onIssued }: {
  encounterId: Id; patient?: string; nurse?: string; onClose: () => void; onIssued?: (nurse: string) => void;
}) {
  const { toast } = useToast();
  const changed = useWardDrugsChanged();
  const { data, isLoading } = useWardDrugs(encounterId);
  const drugs: any[] = useMemo(() => (data?.drugs ?? []).filter((d: any) => d.is_open && !CLOSED.includes(d.status))
    .sort((a: any, b: any) => Number(b.remaining > 0) - Number(a.remaining > 0) || byName(a, b)), [data]);
  const [nurse, setNurse] = useState(startNurse);
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, string>>({});
  const [stopped, setStopped] = useState<any[] | null>(null);
  const can = (d: any) => !["pending", "rejected"].includes(d.approval_status ?? "");
  useEffect(() => {          // everything still to give is ticked, at what is left of the prescription
    if (!drugs.length || Object.keys(qty).length) return;
    setPick(Object.fromEntries(drugs.map((d) => [d.id, d.remaining > 0 && can(d)])));
    setQty(Object.fromEntries(drugs.map((d) => [d.id, String(d.remaining > 0 ? d.remaining : 1)])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drugs]);
  const chosen = drugs.filter((d) => pick[d.id]);
  const all = drugs.filter(can);
  const total = chosen.reduce((n, d) => n + Number(d.unit_price ?? 0) * (Number(qty[d.id]) || 0), 0);
  const bad = chosen.some((d) => !(Number(qty[d.id]) > 0));

  const issue = useMutation({
    mutationFn: () => api.hospital.pharmacy.issueDrugs(encounterId, { collected_by: nurse.trim(),
      lines: chosen.map((d) => ({ prescription_id: Number(d.id), quantity: Number(qty[d.id]) })) }),
    onSuccess: (r: any) => {
      changed();
      const n = r.issued?.length ?? 0;
      if (n) toast({ title: `${n} drug${n === 1 ? "" : "s"} issued to ${nurse.trim()}`, description: "They are on the patient's bill." });
      if (n) onIssued?.(nurse.trim());
      if (r.stopped?.length) { setStopped(r.stopped); setPick({}); } else onClose();
    },
    onError: (e: any) => { changed(); toast({ title: "Could not issue them", description: e?.message, variant: "destructive" }); },
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !issue.isPending) onClose(); }}>
      <DialogContent className="flex max-h-[92vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Issue drugs{patient ? ` for ${patient}` : ""}</DialogTitle>
          <DialogDescription>Tick what the nurse is collecting, choose the nurse once, then Issue.</DialogDescription>
        </DialogHeader>
        {stopped ? (
          <div className="space-y-2 overflow-y-auto">
            <p className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle className="h-4 w-4 text-amber-600" /> Not issued. Open each one and give it from the Dispense tab.</p>
            <ul className="divide-y rounded-md border">
              {stopped.map((x) => <li key={x.prescription_id} className="px-3 py-2 text-sm"><b>{x.drug_name}</b><div className="text-muted-foreground">{x.reason}</div></li>)}
            </ul>
          </div>
        ) : isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : drugs.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">There is no ward drug to issue on this visit.</p> : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border" data-tour-id="issue-drugs-list">
              <label className="sticky top-0 z-10 flex cursor-pointer items-center gap-3 border-b bg-muted px-3 py-2 text-sm font-medium">
                <Checkbox checked={all.length > 0 && all.every((d) => pick[d.id])} onCheckedChange={(v) => setPick(Object.fromEntries(all.map((d) => [d.id, !!v])))} />
                Tick all <span className="ml-auto font-normal text-muted-foreground">{chosen.length} of {drugs.length} ticked</span>
              </label>
              {drugs.map((d) => {
                const short = d.on_hand != null && Number(qty[d.id]) > d.on_hand;
                return (
                  <div key={d.id} className={cn("flex items-center gap-3 border-b px-3 py-2 last:border-0", pick[d.id] && "bg-primary/5")}>
                    <Checkbox id={`issue-${d.id}`} checked={!!pick[d.id]} disabled={!can(d)} onCheckedChange={(v) => setPick({ ...pick, [d.id]: !!v })} />
                    <label htmlFor={`issue-${d.id}`} className="min-w-0 flex-1 cursor-pointer">
                      <span className="block text-sm font-medium">{d.drug_name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {d.directions && <>{d.directions} · </>}issued {d.issued} of {d.prescribed}{d.unit_price ? ` · ${naira(d.unit_price)} each` : ""}
                        {!can(d) && <b className="text-amber-700 dark:text-amber-300"> · waiting for the front desk</b>}
                        {short && <b className="text-amber-700 dark:text-amber-300"> · only {d.on_hand} on the shelf</b>}
                      </span>
                    </label>
                    <Input type="number" min={0} step="any" aria-label={`Quantity of ${d.drug_name}`} className="h-9 w-20 text-right" value={qty[d.id] ?? ""}
                      onChange={(e) => { setQty({ ...qty, [d.id]: e.target.value }); if (can(d)) setPick({ ...pick, [d.id]: true }); }} />
                  </div>
                );
              })}
            </div>
            <div className="space-y-1"><Label className="text-xs">Collected by (nurse)</Label>
              <StaffNameInput kind="nurse" value={nurse} onChange={setNurse} aria-label="Collected by" /></div>
          </>
        )}
        <DialogFooter className="items-center gap-2">
          {!stopped && <span className="mr-auto text-sm">On the bill: <b className="tabular-nums">{naira(total)}</b></span>}
          <Button variant="outline" onClick={onClose} disabled={issue.isPending}>{stopped ? "Close" : "Cancel"}</Button>
          {!stopped && (
            <Button data-tour-id="issue-drugs-save" className="gap-1.5" disabled={!chosen.length || bad || nurse.trim().length < 2 || issue.isPending} onClick={() => issue.mutate()}>
              {issue.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageCheck className="h-4 w-4" />}
              {nurse.trim().length < 2 && chosen.length ? "Choose the nurse" : `Issue ${chosen.length} drug${chosen.length === 1 ? "" : "s"}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── What the patient was given ──────────────────────────────────────────────

export function ConfirmGivenDialog({ encounterId, patient, mode, onClose, onDone }: {
  encounterId: Id; patient?: string; mode: "nurse" | "pharmacy"; onClose: () => void; onDone?: () => void;
}) {
  const { toast } = useToast();
  const changed = useWardDrugsChanged();
  const { data, isLoading } = useWardDrugs(encounterId);
  const drugs: any[] = [...(data?.drugs ?? [])].sort(byName);
  const issued = drugs.filter((d) => d.is_open && d.issued > 0);
  const never = drugs.filter((d) => d.status === "pending" && !(d.issued > 0));
  const counter = drugs.filter((d) => !d.is_open && d.status === "partially_dispensed");
  const [given, setGiven] = useState<Record<string, string>>({});
  const [keepOff, setKeepOff] = useState<Record<string, boolean>>({});     // came back, but not good for the shelf
  const [still, setStill] = useState<Record<string, boolean>>({});         // never issued: the pharmacy will still give it
  const [nurse, setNurse] = useState("");
  const [seeded, setSeeded] = useState(false);
  const [result, setResult] = useState<any | null>(null);
  useEffect(() => {
    if (seeded || !data) return;
    setSeeded(true);
    setGiven(Object.fromEntries(issued.filter((d) => d.confirmed).map((d) => [d.id, String(Math.min(d.confirmed.quantity, d.issued))])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const same = (d: any) => d.confirmed && Number(given[d.id]) === Number(d.confirmed.quantity);
  const confirmedAll = issued.length > 0 && issued.every(same);
  const said = issued.find((d) => d.confirmed)?.confirmed;
  const filled = (d: any) => given[d.id] !== undefined && given[d.id] !== "";
  const over = (d: any) => filled(d) && (Number(given[d.id]) > d.issued || Number(given[d.id]) < 0);
  const missing = issued.filter((d) => !filled(d)).length;
  const askNurse = issued.length > 0 && !confirmedAll;
  const worth = issued.reduce((n, d) => n + (filled(d) && !over(d) ? (d.issued - Number(given[d.id])) * Number(d.unit_price ?? 0) : 0), 0);

  const save = useMutation({
    mutationFn: () => {
      const lines = issued.filter((d) => mode === "nurse" || !same(d) || keepOff[d.id]).map((d) => ({ prescription_id: Number(d.id), given: Number(given[d.id]), restock: !keepOff[d.id] }));
      return mode === "nurse" ? api.hospital.pharmacy.confirmGiven(encounterId, { nurse: nurse.trim(), lines })
        : api.hospital.pharmacy.finishDrugs(encounterId, { nurse: nurse.trim() || said?.by || undefined, lines, not_given: never.filter((d) => !still[d.id]).map((d) => Number(d.id)) });
    },
    onSuccess: (r: any) => {
      changed();
      if (mode === "nurse") {
        toast({ title: "Confirmed", description: r.to_return?.length
          ? `Take back to the pharmacy: ${r.to_return.map((x: any) => `${x.drug_name} × ${x.quantity}`).join(", ")}. The pharmacist takes it off the bill.`
          : "The pharmacist can now press Nothing more to give." });
        onDone?.(); onClose();
      } else setResult(r);
    },
    onError: (e: any) => { changed(); toast({ title: "Not saved", description: e?.message, variant: "destructive" }); },
  });
  const finishUp = () => { if (result) onDone?.(); onClose(); };
  const empty = !isLoading && issued.length === 0 && never.length === 0;
  const ready = !missing && !issued.some(over) && (!askNurse || nurse.trim().length > 1) && (issued.length > 0 || (mode === "pharmacy" && never.length > 0));

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !save.isPending) finishUp(); }}>
      <DialogContent className="flex max-h-[92vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === "nurse" ? "Confirm what was given" : "Nothing more to give"}{patient ? `: ${patient}` : ""}</DialogTitle>
          <DialogDescription>
            {result ? "The drugs are closed." : mode === "nurse"
              ? "The pharmacy issued these to the ward. Say how much the patient really received. The rest goes back to the pharmacy and is not charged."
              : confirmedAll ? `${said?.by} confirmed what the patient received. Check what came back, then close the drugs.`
              : "Ask the nurse how much of each drug the patient received. What was not given comes back and is not charged."}
          </DialogDescription>
        </DialogHeader>

        {result ? <FinishResult r={result} /> : isLoading || !seeded ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : empty ? <p className="py-8 text-center text-sm text-muted-foreground">The pharmacy has issued nothing to this patient, so there is nothing to confirm.</p> : (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
            {issued.length > 0 && (
              <div className="rounded-md border" data-tour-id="confirm-given-list">
                <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-muted px-3 py-2 text-sm font-medium">
                  <span className="flex-1">Issued by the pharmacy</span>
                  {missing > 0 && <Button size="sm" variant="outline" className="h-7 gap-1 bg-background text-xs" onClick={() => setGiven({ ...Object.fromEntries(issued.map((d) => [d.id, String(d.issued)])), ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== "")) })}>
                    <CheckCheck className="h-3.5 w-3.5" /> All of it was given</Button>}
                  <span className="w-20 text-right">Given</span>
                </div>
                {issued.map((d) => {
                  const back = filled(d) && !over(d) ? d.issued - Number(given[d.id]) : 0;
                  return (
                    <div key={d.id} className="border-b px-3 py-2 last:border-0">
                      <div className="flex items-center gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{d.drug_name}</p>
                          <p className="text-xs text-muted-foreground">
                            Issued <b className="text-foreground">{d.issued}</b>{d.collected.length > 0 && <> to {Array.from(new Set(d.collected.map((c: any) => c.by).filter(Boolean))).join(", ") || "the ward"}, {when(d.collected[d.collected.length - 1].at)}</>}
                            {d.doses_recorded > 0 && <> · {d.doses_recorded} dose{d.doses_recorded === 1 ? "" : "s"} written as given</>}
                            {d.confirmed && <> · {d.confirmed.by} said {d.confirmed.quantity}, {when(d.confirmed.at)}</>}
                          </p>
                        </div>
                        {mode === "nurse" && !filled(d) && <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => setGiven({ ...given, [d.id]: String(d.issued) })}>All {d.issued}</Button>}
                        <Input type="number" min={0} max={d.issued} step="any" aria-label={`Given of ${d.drug_name}`} placeholder="?"
                          className={cn("h-9 w-20 text-right", over(d) && "border-red-500", !filled(d) && "border-amber-500")} value={given[d.id] ?? ""}
                          onChange={(e) => setGiven({ ...given, [d.id]: e.target.value })} />
                      </div>
                      {over(d) && <p className="mt-1 text-right text-xs text-red-600">Only {d.issued} were issued. If more was given, the pharmacy issues the rest first.</p>}
                      {back > 0 && (
                        <div className="mt-1 flex flex-wrap items-center justify-end gap-x-3 text-xs">
                          <span className="flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300"><Undo2 className="h-3 w-3" /> {back} back to the pharmacy, {naira(back * Number(d.unit_price ?? 0))} off the bill</span>
                          {mode === "pharmacy" && (
                            <label className="flex cursor-pointer items-center gap-1.5">
                              <Checkbox checked={!keepOff[d.id]} onCheckedChange={(v) => setKeepOff({ ...keepOff, [d.id]: !v })} /> Put back on the shelf
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {mode === "pharmacy" && never.length > 0 && (
              <div className="rounded-md border">
                <p className="border-b bg-muted px-3 py-2 text-sm font-medium">Prescribed, never issued</p>
                {never.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center gap-2 border-b px-3 py-2 last:border-0">
                    <span className="min-w-0 flex-1 text-sm">{d.drug_name} <span className="text-muted-foreground">× {d.prescribed}</span></span>
                    <div className="inline-flex rounded-md border bg-muted p-0.5 text-xs">
                      {([[false, "Not given, close it"], [true, "Will still be given"]] as const).map(([v, label]) => (
                        <button key={label} type="button" aria-pressed={!!still[d.id] === v} onClick={() => setStill({ ...still, [d.id]: v })}
                          className={cn("rounded px-2.5 py-1 font-medium", !!still[d.id] === v ? "bg-primary text-primary-foreground shadow" : "hover:bg-primary/10")}>{label}</button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {mode === "pharmacy" && counter.length > 0 && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">Given in part, and billed whole: {counter.map((d) => d.drug_name).join(", ")}. Open each one and use <b>Change what was given</b>.</p>
            )}
            {askNurse && (
              <div className="space-y-1"><Label className="text-xs">{mode === "nurse" ? "Your name" : "Which nurse told you?"}</Label>
                <StaffNameInput kind="nurse" prefillMe={mode === "nurse"} value={nurse} onChange={setNurse} aria-label="Nurse" /></div>
            )}
          </div>
        )}

        <DialogFooter className="items-center gap-2">
          {!result && worth > 0 && <span className="mr-auto text-sm">Comes off the bill: <b className="tabular-nums">{naira(worth)}</b></span>}
          <Button variant={result ? "default" : "outline"} onClick={finishUp} disabled={save.isPending}>{result ? "Done" : empty ? "Close" : "Cancel"}</Button>
          {!result && !empty && (
            <Button data-tour-id="confirm-given-save" className="gap-1.5" disabled={!ready || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {missing ? `${missing} still to fill` : mode === "nurse" ? "Confirm" : "Close the drugs"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FinishResult({ r }: { r: any }) {
  const line = (label: string, items: string[]) => items.length > 0 && <div><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{items.join("; ")}</dd></div>;
  const back = (onShelf: boolean) => (r.returned ?? []).filter((x: any) => x.restocked === onShelf).map((x: any) => `${x.drug_name} × ${x.quantity}`);
  return (
    <div className="space-y-3 overflow-y-auto text-sm">
      <dl className="space-y-2 rounded-md border p-3">
        {line("Given to the patient", (r.closed ?? []).filter((x: any) => x.given > 0).map((x: any) => `${x.drug_name} × ${x.given}`))}
        {line("Back on the shelf", back(true))}
        {line("Came back, not for the shelf", back(false))}
        {line("Not given", r.not_given ?? [])}
        {line("The bill", r.bill_notes?.length ? r.bill_notes : ["Follows what was given"])}
      </dl>
      {r.waiting?.length > 0
        ? <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">Still with the pharmacy: {r.waiting.map((w: any) => w.drug_name).join(", ")}.</p>
        : <p className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" /> The pharmacy is done. The patient can be billed and discharged.</p>}
    </div>
  );
}
