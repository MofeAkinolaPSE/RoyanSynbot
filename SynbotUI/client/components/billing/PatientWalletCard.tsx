import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Loader2, Plus, ArrowDownCircle, ArrowUpCircle, Printer } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { books, naira } from "@/lib/books-api";
import { PaymentMethodFix, methodName } from "@/components/billing/PaymentMethodFix";
import { chequeAgain } from "@/components/billing/billing-shared";
import { cn } from "@/lib/utils";
import { HopeCardCheck } from "@/components/billing/HopeCardCheck";

const LOAD_METHODS: [string, string][] = [
  ["cash", "Cash"], ["transfer", "Bank transfer"], ["pos", "POS / card"], ["cheque", "Cheque"],
];

interface WalletData {
  balance: string;
  entries: { on: string; kind: "load" | "spend"; amount: string; method?: string; reference?: string; note?: string; document?: string; receipt_id?: string; left_over?: boolean; hope?: boolean }[];
}

/**
 * Patient prepaid card. The patient loads money (it posts as an on-account
 * receipt — their credit balance in Roy Books), and at the till that balance
 * pays bills ("Patient card" payment method). Balance and history live here so
 * the card is all on one page, as the client asked.
 */
export function PatientWalletCard({ patientId, onChanged }: { patientId: number; onChanged?: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("")      // chosen every time: it was left on Cash for a transfer (client, 18 Dec 2026);
  const [reference, setReference] = useState("");

  const [justPaid, setJustPaid] = useState<{ id: string; amount: string } | null>(null);
  const printReceipt = (id: string) => window.open(`#/hospital/patient-card/${patientId}/receipt/${id}`, "_blank");

  const { data, isLoading } = useQuery({
    queryKey: ["patient-wallet", patientId],
    queryFn: () => books.get<WalletData>(`/patients/${patientId}/wallet`),
  });

  const topup = useMutation({
    mutationFn: (confirmCheque?: boolean) => books.post<any>(`/patients/${patientId}/wallet/topup`, {
      amount: Number(amount), method, reference: reference.trim() || undefined, confirm_cheque: confirmCheque === true,
    }),
    onSuccess: (r: any) => {
      if (r?.receipt?.id) setJustPaid({ id: String(r.receipt.id), amount });
      toast({ title: "Card loaded", description: `${naira(amount)} added to the patient's card.` });
      setOpen(false); setAmount(""); setReference(""); setMethod("");
      qc.invalidateQueries({ queryKey: ["patient-wallet", patientId] });
      onChanged?.();
    },
    onError: (e: any) => chequeAgain(e) ? topup.mutate(true) : toast({ title: "Could not load the card", description: e?.message, variant: "destructive" }),
  });

  const balance = Number(data?.balance ?? 0);
  const entries = data?.entries ?? [];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between text-base">
          <span className="flex items-center gap-2"><CreditCard className="h-4 w-4" /> Patient card</span>
          {!open && (
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => setOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> Load money
            </Button>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <HopeCardCheck patientId={patientId} onChanged={onChanged} />
        <div className="rounded-md border bg-muted/40 px-3 py-2">
          <p className="text-xs text-muted-foreground">Available balance</p>
          <p className="text-2xl font-bold">{isLoading ? "…" : naira(balance)}</p>
          <p className="text-xs text-muted-foreground">Use it at the till with the "Patient card" payment method.</p>
        </div>

        {justPaid && !open && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-green-600/40 bg-green-500/10 px-3 py-2 text-sm">
            <span className="font-medium">{naira(justPaid.amount)} paid into the card.</span>
            <Button size="sm" className="h-8 gap-1.5" onClick={() => printReceipt(justPaid.id)}><Printer className="h-3.5 w-3.5" /> Print receipt</Button>
          </div>
        )}

        {open && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-xs font-medium">Load money onto the card</p>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Amount (₦)</Label>
                <Input type="number" min="0" value={amount} onChange={e => setAmount(e.target.value)} placeholder="e.g. 500000" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Paid by</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger aria-label="Paid by"><SelectValue placeholder="Choose: cash, transfer, POS or cheque" /></SelectTrigger>
                  <SelectContent>
                    {LOAD_METHODS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{method === "cheque" ? "Cheque number and bank" : "Reference (optional)"}</Label>
              <Input value={reference} onChange={e => setReference(e.target.value)} placeholder={method === "cheque" ? "Needed, e.g. 001234 · GTBank" : "Transfer ref / POS slip"} />
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="flex-1" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="sm" className="flex-1 gap-1.5" disabled={topup.isPending} onClick={() => !(Number(amount) > 0) ? toast({ title: "Type the amount" }) : !method ? toast({ title: "Choose how it was paid", description: "Cash, bank transfer, POS or cheque. The end of day counts it under that." })
                : method === "cheque" && !reference.trim() ? toast({ title: "Write the cheque number" }) : topup.mutate()}>
                {topup.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Load {Number(amount) > 0 ? naira(amount) : ""}
              </Button>
            </div>
          </div>
        )}

        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">Recent activity</p>
          {entries.length === 0 ? (
            <p className="text-xs text-muted-foreground">No card activity yet.</p>
          ) : (
            <ScrollArea className="max-h-44">
              <ul className="divide-y text-xs">
                {entries.map((e, i) => (
                  <li key={i} className="flex items-center gap-2 py-1.5">
                    {e.kind === "load"
                      ? <ArrowDownCircle className="h-3.5 w-3.5 shrink-0 text-green-600" />
                      : <ArrowUpCircle className="h-3.5 w-3.5 shrink-0 text-blue-600" />}
                    <span className="min-w-0 flex-1 truncate">
                      {e.hope ? "Brought over from the Hope card" : e.left_over ? "Left over from a bill payment" : e.kind === "load" ? `Loaded${e.method ? `, ${methodName(e.method)}` : ""}` : "Paid bill"}
                      {e.document ? ` · ${e.document}` : ""}
                      {e.reference ? ` · ${e.reference}` : ""}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{e.on}</span>
                    <span className={cn("shrink-0 font-medium", e.kind === "load" ? "text-green-600" : "text-blue-600")}>
                      {e.kind === "load" ? "+" : "−"}{naira(e.amount)}
                    </span>
                    {e.kind === "load" && !e.left_over && !e.hope && e.receipt_id && <PaymentMethodFix kind="deposit" id={e.receipt_id} method={e.method} />}
                    {e.kind === "load" && !e.left_over && !e.hope && e.receipt_id && (
                      <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2 text-xs" onClick={() => printReceipt(e.receipt_id!)}><Printer className="h-3 w-3" /> Receipt</Button>
                    )}
                  </li>
                ))}
              </ul>
            </ScrollArea>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
