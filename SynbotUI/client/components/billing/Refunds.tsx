/**
 * Refunds (client, 26 Dec 2026). The cashier sees every patient owed money back in one place and starts the refund; the
 * accounts team pays it and presses Refund paid; Roy Books follows and it leaves both lists. The cashier never pays the
 * money out. Roy also lists what it finds by itself: a drug changed, returned or not given after its bill was paid, and a
 * bill paid for more than it charges.
 * Or the patient keeps the money for another service (28 Dec 2026): it comes off the bill and goes on the patient card at
 * once. No cash goes out, so the cashier does it; finance is told.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { askText } from "@/lib/ask";
import { api } from "@/lib/api-client";
import { naira, fmtDate } from "@/components/billing/billing-shared";

const SOURCE: Record<string, string> = { pharmacy: "Pharmacy", ward: "Ward", overpaid: "Paid over the bill", cashier: "Cashier" };
const METHOD: Record<string, string> = { cash: "Cash", transfer: "Bank transfer", pos: "POS reversal", cheque: "Cheque" };

function useRefundAction() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return (fn: () => Promise<any>, done: string) => fn()
    .then((r: any) => {
      // a test or scan taken off is cancelled in the lab or radiology too; one already started is named, to tell them
      const o = r?.orders ?? {};
      const said = [o.cancelled?.length ? `Taken off the lab/radiology list: ${o.cancelled.join(", ")}.` : "",
        o.already_started?.length ? `Already started, tell the department: ${o.already_started.join(", ")}.` : ""].filter(Boolean).join(" ");
      toast({ title: done, description: said || undefined });
      void qc.invalidateQueries({ queryKey: ["refunds"] }); void qc.invalidateQueries({ queryKey: ["billing-panel-detail"] });
    })
    .catch((e: any) => toast({ title: "Not done", description: e.message, variant: "destructive" }));
}

function Who({ r }: { r: any }) {
  return (
    <div className="min-w-0">
      <p className="font-medium">{r.patient_name || "Patient"} <span className="font-mono text-xs text-muted-foreground">{r.mrn}</span></p>
      <p className="text-xs text-muted-foreground">Bill <span className="font-mono">{r.bill_number}</span>{r.phone ? ` · ${r.phone}` : ""}</p>
    </div>
  );
}

/** The Refunds list. mode "cashier": what Roy found, and what waits for finance. mode "finance": what to pay. */
export function RefundsPanel({ mode, onOpenBill }: { mode: "cashier" | "finance"; onOpenBill?: (billId: number) => void }) {
  const [state, setState] = useState<"open" | "done">("open");
  const { data, isLoading } = useQuery({ queryKey: ["refunds", state], queryFn: () => api.hospital.billing.refunds(state), refetchInterval: 30_000 });
  const act = useRefundAction();
  const [paying, setPaying] = useState<any>(null);
  const rows: any[] = data?.refunds ?? [];
  const found = [...rows.filter((r) => r.status === "suggested"), ...(data?.overpaid ?? [])];
  const waiting = rows.filter((r) => r.status === "requested");

  const start = async (r: any) => {
    const why = await askText(`Start the refund of ${naira(r.amount)} to ${r.patient_name || "the patient"}? Say why (as you agreed it with the patient). Finance is told and pays it.`, r.reason ?? "");
    if (why === null) return;
    void act(() => r.status === "overpaid" ? api.hospital.billing.startOverpaidRefund(r.billing_id, why) : api.hospital.billing.startSuggestedRefund(r.id, why),
      "Refund started: finance has been told");
  };
  const toCard = async (r: any) => {
    const why = await askText(`Put ${naira(r.amount)} on ${r.patient_name || "the patient"}'s card for another service? It comes off the bill; no cash goes out. Say why.`, r.reason ?? "");
    if (why === null) return;
    void act(() => r.status === "overpaid" ? api.hospital.billing.overpaidToCard(r.billing_id, why) : api.hospital.billing.suggestedToCard(r.id, why),
      "Put on the patient card");
  };
  const dismiss = async (r: any) => {
    const why = await askText("No refund needed? Say why (for example: the patient was not charged for it in the end).", "");
    if (why) void act(() => api.hospital.billing.dismissRefund(r.id, why), "Set aside");
  };
  const decline = async (r: any) => {
    const why = await askText("Why is this refund not paid? The cashier is told.", "");
    if (why) void act(() => api.hospital.billing.declineRefund(r.id, why), "Declined: the cashier has been told");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={state === "open" ? "default" : "outline"} onClick={() => setState("open")}>
          {mode === "finance" ? "To pay" : "Open"}
        </Button>
        <Button size="sm" variant={state === "done" ? "default" : "outline"} onClick={() => setState("done")}>Done</Button>
        <p className="text-xs text-muted-foreground">
          {mode === "finance" ? "The cashier starts a refund on the bill; you pay it, then press Refund paid. Roy Books follows and the cashier is told."
            : "Start a refund from the bill (Refund) or from what Roy found below. Finance pays it; it leaves this list once paid. Or put the money on the patient card for another service: that is done at once."}
        </p>
      </div>
      {isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : state === "done" ? (
        <div className="divide-y rounded-md border">
          {rows.length === 0 && <p className="p-4 text-sm text-muted-foreground">No refunds closed yet.</p>}
          {rows.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <Who r={r} />
              <span className="ml-auto font-semibold tabular-nums">{naira(r.amount)}</span>
              <span className="w-full text-xs text-muted-foreground sm:w-auto">
                {r.status === "to_card" ? `Put on the patient card ${fmtDate(r.decided_at)} by ${r.decided_by_name ?? "the cashier"}: ${r.reason}`
                  : r.status === "refunded" ? `Paid ${fmtDate(r.decided_at)} by ${r.decided_by_name ?? "finance"}, ${METHOD[r.method] ?? r.method}${r.reference ? ` ${r.reference}` : ""}`
                  : r.status === "declined" ? `Declined by ${r.decided_by_name ?? "finance"}: ${r.decision_note}` : `Set aside: ${r.decision_note}`}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <>
          {mode === "cashier" && (
            <section className="space-y-2" data-tour-id="refunds-found">
              <h3 className="text-sm font-semibold">Roy found these <span className="font-normal text-muted-foreground">(talk to the patient, then start or set aside)</span></h3>
              <div className="divide-y rounded-md border">
                {found.length === 0 && <p className="p-4 text-sm text-muted-foreground">Nothing found: no drug changed or returned after payment, and no bill paid over.</p>}
                {found.map((r) => (
                  <div key={`${r.status}-${r.id ?? r.billing_id}`} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                    <Who r={r} />
                    <span className="text-xs text-muted-foreground">{SOURCE[r.source] ?? r.source}: {r.reason}</span>
                    <span className="ml-auto font-semibold tabular-nums">{naira(r.amount)}</span>
                    <Button size="sm" className="h-7 text-xs" onClick={() => void start(r)}>Start refund</Button>
                    <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => void toCard(r)} data-tour-id="refunds-to-card">
                      <CreditCard className="h-3 w-3" /> Put on card</Button>
                    {r.status === "suggested" && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void dismiss(r)}>Not needed</Button>}
                    {onOpenBill && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onOpenBill(r.billing_id)}>Open bill</Button>}
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="space-y-2">
            {mode === "finance" ? <h3 className="text-sm font-semibold" data-tour-id="refunds-to-pay">Refunds to pay</h3>
              : <h3 className="text-sm font-semibold" data-tour-id="refunds-waiting">Waiting for finance to pay</h3>}
            <div className="divide-y rounded-md border">
              {waiting.length === 0 && <p className="p-4 text-sm text-muted-foreground">{mode === "finance" ? "No refund waiting to be paid." : "None waiting."}</p>}
              {waiting.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                  <Who r={r} />
                  <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                    <p>{r.reason}</p>
                    {(r.lines ?? []).length > 0 && <p>{r.lines.map((l: any) => `${l.description} x ${l.quantity}`).join(", ")}</p>}
                    <p>Started by {r.requested_by_name ?? "the cashier"}, {fmtDate(r.requested_at)}</p>
                  </div>
                  <span className="font-semibold tabular-nums">{naira(r.amount)}</span>
                  {mode === "finance" ? <>
                    <Button size="sm" className="h-7 text-xs" onClick={() => setPaying(r)}>Refund paid</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void decline(r)}>Decline</Button>
                  </> : onOpenBill && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onOpenBill(r.billing_id)}>Open bill</Button>}
                </div>
              ))}
            </div>
          </section>
        </>
      )}
      {paying && <RefundPaidDialog r={paying} onClose={() => setPaying(null)} />}
    </div>
  );
}

function RefundPaidDialog({ r, onClose }: { r: any; onClose: () => void }) {
  const [method, setMethod] = useState("transfer");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const act = useRefundAction();
  const m = useMutation({ mutationFn: () => act(() => api.hospital.billing.refundPaid(r.id, { method, reference: reference.trim() || undefined, note: note.trim() || undefined }),
    "Refund paid: in Roy Books, and the cashier has been told").then(onClose) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Refund paid: {naira(r.amount)} to {r.patient_name || "the patient"}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">Bill {r.bill_number}. {r.reason}</p>
          <label className="block space-y-1"><span className="text-xs font-medium">How it was paid back</span>
            <select className="h-9 w-full rounded-md border bg-background px-2" value={method} onChange={(e) => setMethod(e.target.value)}>
              {Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
          <label className="block space-y-1"><span className="text-xs font-medium">Reference {method === "cash" ? "(optional)" : "(the transfer or POS reference)"}</span>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} /></label>
          <label className="block space-y-1"><span className="text-xs font-medium">Note (optional)</span>
            <Input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <p className="text-xs text-muted-foreground">Roy lowers the charge on the bill and pays the refund out of it in Roy Books, from the account set for {METHOD[method].toLowerCase()}.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={m.isPending || (method !== "cash" && !reference.trim())} onClick={() => m.mutate()}>
            {m.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Refund paid</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** On a paid bill: start a refund of some of its lines (or of money paid over the bill). */
export function StartRefundButton({ billId, items, size = "xs" }: { billId: number | string; items: any[]; size?: "xs" | "sm" }) {
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const act = useRefundAction();
  const left = useQuery({ queryKey: ["refunds", "refundable", billId], queryFn: () => api.hospital.billing.refundable(billId), enabled: open });
  const each = (it: any) => (Number(it.quantity) ? Number(it.patient_amount ?? 0) / Number(it.quantity) : 0);
  const lines = items.filter((it) => Number(it.patient_amount ?? 0) > 0);
  const chosen = lines.map((it) => ({ it, n: Math.min(Number(qty[it.id] || 0), Number(it.quantity)) })).filter((x) => x.n > 0);
  const total = chosen.reduce((s, x) => s + each(x.it) * x.n, 0);
  const body = () => ({ lines: chosen.map((x) => ({ bill_item_id: x.it.id, quantity: x.n })), reason: reason.trim() });
  const reset = () => { setOpen(false); setQty({}); setReason(""); };
  const send = useMutation({ mutationFn: () => act(() => api.hospital.billing.startRefund(billId, body()), "Refund started: finance has been told").then(reset) });
  const card = useMutation({ mutationFn: () => act(() => api.hospital.billing.refundToCard(billId, body()),
    "Put on the patient card: it came off the bill").then(reset) });
  const over = Number(left.data?.overpaid ?? 0);
  return (
    <>
      <Button size="sm" variant="outline" className={size === "xs" ? "h-7 gap-1 text-xs" : "gap-1.5"} onClick={() => setOpen(true)} data-tour-id="refund-start"
        title="The patient will not have a service they paid for: give the money back, or put it on their card for another service">
        <Undo2 className={size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5"} /> Refund
      </Button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>Refund, or put on the patient card</DialogTitle></DialogHeader>
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">Choose how many of each item the patient will not have. Then either <span className="font-medium text-foreground">put it on the patient card</span> (done at once, for another service) or <span className="font-medium text-foreground">start a refund</span> (finance pays the money back). The bill and Roy Books follow, and a test or scan not started yet comes off the lab's or radiology's list.
                {left.data && <> Up to <span className="font-semibold">{naira(left.data.refundable)}</span> paid on this bill can be refunded.</>}</p>
              {over > 0.009 && (
                <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs dark:bg-amber-950/30">
                  <span className="flex-1">{naira(over)} was paid over this bill.</span>
                  <Button size="sm" className="h-7 text-xs" onClick={() => void act(() => api.hospital.billing.startOverpaidRefund(billId, reason.trim() || undefined), "Refund started: finance has been told").then(() => setOpen(false))}>
                    Refund the {naira(over)}</Button>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void act(() => api.hospital.billing.overpaidToCard(billId, reason.trim() || undefined), "Put on the patient card").then(() => setOpen(false))}>
                    Put on card</Button>
                </div>
              )}
              <div className="max-h-64 divide-y overflow-y-auto rounded-md border">
                {lines.length === 0 && <p className="p-3 text-muted-foreground">Nothing on this bill was paid by the patient.</p>}
                {lines.map((it) => (
                  <div key={it.id} className="flex items-center gap-2 p-2">
                    <span className="min-w-0 flex-1">{it.description}<span className="block text-xs text-muted-foreground">{Number(it.quantity)} at {naira(each(it))}</span></span>
                    <Input className="h-8 w-20" type="number" min={0} max={Number(it.quantity)} step="any" placeholder="0"
                      value={qty[it.id] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [it.id]: e.target.value }))} />
                  </div>
                ))}
              </div>
              <label className="block space-y-1"><span className="text-xs font-medium">Why (for example: drug not in stock, test not done, the patient did not want it)</span>
                <Input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            </div>
            <DialogFooter className="items-center gap-2">
              <span className="mr-auto font-semibold">Comes back: {naira(total)}</span>
              <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="outline" className="gap-1.5" disabled={!chosen.length || reason.trim().length < 3 || card.isPending || send.isPending}
                onClick={() => card.mutate()} data-tour-id="refund-to-card" title="The patient keeps the money for another service: it goes on their card now">
                {card.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5" />}Put on patient card</Button>
              <Button disabled={!chosen.length || reason.trim().length < 3 || send.isPending || card.isPending} onClick={() => send.mutate()}>
                {send.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Start refund</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
