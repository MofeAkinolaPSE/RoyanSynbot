/**
 * Money left on the patient's card in Hope, to check before it counts (client, 30 Dec 2026). Hope's card history may be
 * out of date: the money may have been used or refunded in a way Hope did not record. So it is shown here, apart from
 * the card, and is not in the books. Finance, billing or the cashier asks the patient (and looks at their Hope receipts),
 * then either brings the amount onto the card or marks it as already used. Who decided, when and why is kept; an admin
 * or finance can undo a decision while the money brought over is not spent.
 *
 * compact: one line for the bill, with a button to open the patient card.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { naira } from "@/components/billing/billing-shared";

const day = (s?: string | null) => (s ? new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-");

export function HopeCardCheck({ patientId, compact, onOpen, onChanged }: { patientId: number | string; compact?: boolean; onOpen?: () => void; onChanged?: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<null | "bring" | "used" | "undo">(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [showAll, setShowAll] = useState(false);

  const { data: h } = useQuery({
    queryKey: ["hope-card", String(patientId)],
    queryFn: () => api.hospital.billing.hopeCard(patientId),
    enabled: !!patientId,
    staleTime: 60_000,
  });
  const done = () => {
    setMode(null); setReason(""); setAmount("");
    for (const k of ["hope-card", "patient-wallet", "hope-cards"]) void qc.invalidateQueries({ queryKey: [k] });
    onChanged?.();
  };
  const act = useMutation({
    mutationFn: () => mode === "bring" ? api.hospital.billing.hopeCardBringOver(patientId, Number(amount), reason.trim())
      : mode === "used" ? api.hospital.billing.hopeCardUsed(patientId, reason.trim())
      : api.hospital.billing.hopeCardUndo(patientId, reason.trim()),
    onSuccess: () => {
      toast({ title: mode === "bring" ? `${naira(Number(amount))} is now on the patient card` : mode === "used" ? "Marked as already used: nothing came over" : "Decision undone",
              description: mode === "bring" ? "It can pay bills like any money on the card. Kept in the audit log with your reason." : "Kept in the audit log with your reason." });
      done();
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });

  if (!h || h.state === "nothing") return null;
  const c = h.check;

  if (compact) {
    if (h.state !== "to_check") return null;
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border-2 border-dashed border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm" data-tour-id="bill-hope-card">
        <History className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
        <span className="min-w-0 flex-1">The old Hope card shows <b>{naira(h.balance)}</b>{h.looks_wrong ? " (some Hope amounts look wrong)" : ""}. Not on the card and not in the books until it is checked.</span>
        {onOpen && <Button size="sm" variant="outline" className="h-8" onClick={onOpen}>Check it</Button>}
      </div>
    );
  }

  if (c) {
    return (
      <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground" data-tour-id="hope-card-decided">
        <p className="flex flex-wrap items-center justify-between gap-2">
          <span><History className="mr-1 inline h-3.5 w-3.5" />
            Old Hope card ({naira(c.hope_balance)}): {c.decision === "on_card" ? <b className="text-foreground">{naira(c.amount)} brought onto the card</b> : <b className="text-foreground">already used, nothing brought over</b>}
            {" "}by {c.decided_by_name}, {day(c.decided_at)}. “{c.reason}”{c.spent > 0 ? ` · ${naira(c.spent)} of it spent` : ""}
          </span>
          {h.can_undo && mode !== "undo" && <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => setMode("undo")}><Undo2 className="h-3 w-3" /> Undo</Button>}
        </p>
        {mode === "undo" && (
          <div className="mt-2 flex gap-2">
            <Input className="h-8" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why it is undone, e.g. wrong patient" aria-label="Why it is undone" />
            <Button size="sm" variant="outline" className="h-8" onClick={() => setMode(null)}>Cancel</Button>
            <Button size="sm" className="h-8" disabled={reason.trim().length < 3 || act.isPending} onClick={() => act.mutate()}>Undo</Button>
          </div>
        )}
      </div>
    );
  }

  const entries: any[] = h.entries ?? [];
  const typed = Number(amount);
  return (
    <div className="space-y-2 rounded-md border-2 border-dashed border-amber-500/60 bg-amber-500/5 p-3 text-sm" data-tour-id="hope-card-check">
      <p className="flex items-center gap-1.5 font-semibold"><History className="h-4 w-4 text-amber-700 dark:text-amber-400" /> Old Hope card: {naira(h.balance)} to check</p>
      <p className="text-xs text-muted-foreground">
        Hope's card history leaves this much, but it may be old: the money may have been used or refunded in a way Hope did not record.
        It is <b>not on the card and not in the books</b>. Ask the patient, and look at their Hope receipts, before you bring it over.
      </p>
      <div className="grid grid-cols-3 gap-2 text-xs">
        <span>Loaded <b className="block tabular-nums">{naira(h.loaded)}</b></span>
        <span>Paid from the card <b className="block tabular-nums">{naira(h.paid_from_card)}</b></span>
        <span>Refunded <b className="block tabular-nums">{naira(h.refunded)}</b></span>
      </div>
      <p className="text-xs text-muted-foreground">Last used in Hope: {day(h.last_used)}</p>
      {h.looks_wrong && <p className="rounded bg-red-500/10 px-2 py-1 text-xs text-red-700 dark:text-red-400">Some amounts in Hope look wrong (marked below): a card or account number was typed as money. Type only what the patient really has.</p>}
      <div className="rounded border bg-background">
        <ul className="divide-y text-xs">
          {(showAll ? entries : entries.slice(0, 5)).map((e, i) => (
            <li key={i} className={cn("flex justify-between gap-2 px-2 py-1", e.odd && "bg-red-500/10")}>
              <span>{day(e.on)} · {e.kind}{e.how ? `, ${e.how}` : ""}</span>
              <span className={cn("tabular-nums", e.odd && "font-semibold text-red-700 dark:text-red-400")}>{naira(e.amount)}{e.odd ? " (wrong?)" : ""}</span>
            </li>
          ))}
        </ul>
        {entries.length > 5 && <button type="button" className="w-full border-t px-2 py-1 text-xs text-primary hover:underline" onClick={() => setShowAll((x) => !x)}>{showAll ? "Show fewer" : `Show the last ${entries.length}`}</button>}
      </div>

      {!h.can_decide ? (
        <p className="text-xs text-muted-foreground">Finance, billing or the cashier checks it with the patient.</p>
      ) : !mode ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="h-8" onClick={() => { setMode("bring"); setAmount(h.looks_wrong ? "" : String(h.balance)); }}>The patient still has it</Button>
          <Button size="sm" variant="outline" className="h-8" onClick={() => setMode("used")}>Already used: nothing to bring over</Button>
        </div>
      ) : (
        <div className="space-y-2 rounded-md border bg-background p-2">
          {mode === "bring" && (
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="hope-amount">Amount the patient still has (₦), no more than {naira(h.balance)}</label>
              <Input id="hope-amount" className="h-8" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium" htmlFor="hope-reason">How did you check it?</label>
            <Input id="hope-reason" className="h-8" value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={mode === "bring" ? "e.g. patient showed the Hope receipt of 12 Nov 2026" : "e.g. patient says it was used for the delivery"} />
          </div>
          <p className="text-xs text-muted-foreground">
            {mode === "bring" ? "It goes on the patient card and into the books, as money the hospital holds for the patient. No money is received today, so it is not in your end of day." : "Nothing goes on the card. This patient is no longer on the list to check."}
            {" "}Your name, the time and the reason are kept.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="h-8 flex-1" onClick={() => setMode(null)}>Cancel</Button>
            <Button size="sm" className="h-8 flex-1 gap-1" disabled={act.isPending || reason.trim().length < 3 || (mode === "bring" && !(typed > 0 && typed <= h.balance + 0.005))} onClick={() => act.mutate()}>
              {act.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {mode === "bring" ? `Put ${typed > 0 ? naira(typed) : ""} on the card` : "Confirm: already used"}
            </Button>
          </div>
        </div>
      )}
      {(h.history ?? []).length > 0 && (
        <p className="text-xs text-muted-foreground">Undone before: {(h.history as any[]).map((u) => `${u.decision === "on_card" ? naira(u.amount) + " brought over" : "marked used"}, undone by ${u.undone_by_name} (“${u.undo_reason}”)`).join("; ")}</p>
      )}
    </div>
  );
}

/** Billing > Old Hope cards: the patients whose Hope card still shows money nobody has checked. */
export function HopeCardsToCheck({ onOpenPatient }: { onOpenPatient?: (mrn: string) => void }) {
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const t = term.trim();
  const { data, isLoading } = useQuery({
    queryKey: ["hope-cards", t],
    queryFn: () => api.hospital.billing.hopeCards(t || undefined),
    staleTime: 30_000,
  });
  const rows: any[] = data?.patients ?? [];
  return (
    <div className="space-y-3" data-tour-id="hope-cards-list">
      <div className="rounded-md border bg-amber-500/5 px-3 py-2 text-sm">
        <p className="font-semibold">Money left on old Hope cards, to check</p>
        <p className="text-xs text-muted-foreground">
          Hope's card history leaves money on these patients' cards. It may be old, so none of it is on the Roy card or in the books.
          Check each with the patient when they come, or work through the list: press a patient, then The patient still has it, or Already used.
          {data?.decided ? ` Done so far: ${data.decided.brought_over} brought over (${naira(data.decided.amount)}), ${data.decided.already_used} already used.` : ""}
        </p>
      </div>
      <Input className="h-9 max-w-sm" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Find by name or hospital number" aria-label="Find a patient" />
      {isLoading ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading Hope's cards</p>
        : !rows.length ? <p className="text-sm text-muted-foreground">Nobody left to check{t ? " with that name or number" : ""}.</p> : (
        <div className="divide-y rounded-md border">
          {rows.map((r) => (
            <div key={r.patient_id}>
              <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => setOpen(open === r.patient_id ? null : r.patient_id)}>
                <span className="min-w-0"><span className="font-medium">{r.name || "Patient"}</span> <span className="font-mono text-xs text-muted-foreground">{r.mrn}</span>
                  <span className="block text-xs text-muted-foreground">Last used in Hope {day(r.last_used)}</span></span>
                <span className={cn("shrink-0 font-semibold tabular-nums", r.looks_wrong && "text-red-700 dark:text-red-400")}>{naira(r.balance)}{r.looks_wrong ? " (wrong?)" : ""}</span>
              </button>
              {open === r.patient_id && (
                <div className="space-y-2 px-3 pb-3">
                  <HopeCardCheck patientId={r.patient_id} />
                  {onOpenPatient && r.mrn && <button type="button" className="text-xs text-primary hover:underline" onClick={() => onOpenPatient(r.mrn)}>Open the patient's record</button>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
