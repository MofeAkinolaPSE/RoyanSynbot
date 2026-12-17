import { MonthlyTag } from "@/components/billing/MonthlyBilling";
import { CheckCircle2, CircleDashed, CircleDot, FileSignature, ReceiptText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Mrn } from "@/components/shared/Mrn";
import { BillBadge, naira } from "@/components/billing/billing-shared";
import { cn } from "@/lib/utils";

type Service = { name: string; state: "given" | "part" | "waiting" | null; payer?: string | null };
const STATE = {
  given: { Icon: CheckCircle2, cls: "text-green-600 dark:text-green-400", say: "Given" },
  part: { Icon: CircleDot, cls: "text-amber-600 dark:text-amber-400", say: "Started, not finished" },
  waiting: { Icon: CircleDashed, cls: "text-muted-foreground", say: "Not given yet" },
} as const;

/** What is on a bill, each with whether the patient has had it. A fee has no tick: there is nothing to hand over. */
function OnBill({ bill }: { bill: any }) {
  const services: Service[] = bill.services ?? [];
  if (!services.length) return <span className="text-muted-foreground">Nothing itemised</span>;
  const mixed = services.some((s) => s.payer === "hmo" || s.payer === "staff");
  return (
    <div className="space-y-0.5">
      {services.slice(0, 3).map((s, i) => {
        const st = s.state ? STATE[s.state] : null;
        return (
          <p key={i} className="flex items-start gap-1.5" title={st?.say}>
            {st ? <st.Icon aria-label={st.say} className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", st.cls)} /> : <span className="w-3.5 shrink-0" />}
            <span className="line-clamp-1">{s.name}</span>
            {mixed && s.payer === "private" && <span className="shrink-0 font-medium text-sky-700 dark:text-sky-300">patient pays</span>}
          </p>
        );
      })}
      <p className="pl-5 text-muted-foreground">
        {[services.length > 3 ? `and ${services.length - 3} more` : null, bill.given ? `${bill.given.done} of ${bill.given.of} given` : null].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}

function ClaimForm({ state }: { state?: string | null }) {
  if (!state) return <span className="text-muted-foreground">Not needed</span>;
  return state === "signed"
    ? <span className="inline-flex items-center gap-1 font-medium text-green-700 dark:text-green-400"><CheckCircle2 className="h-3.5 w-3.5" /> Signed</span>
    : <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400"><FileSignature className="h-3.5 w-3.5" /> Not signed</span>;
}

const PAYER: Record<string, string> = { hmo: "HMO", staff: "RHS", private: "Private" };

/** The cashier's bills (client, 17 Dec 2026): who it is and where they were seen, what is on the bill and what they have
 *  had, what is owed, whether it is paid, and whether the claims form is signed. Royan's and Scancare's are the same. */
export function BillsTable({ bills, onOpen, empty }: { bills: any[]; onOpen: (bill: any, receive: boolean) => void; empty: React.ReactNode }) {
  return (
    <Table className="[&_td]:px-1.5 [&_td]:py-2.5 [&_td]:align-top [&_th]:px-1.5 sm:[&_td]:px-3 sm:[&_th]:px-3">
      <TableHeader>
        <TableRow>
          <TableHead>Patient</TableHead>
          <TableHead className="max-md:hidden">On the bill</TableHead>
          <TableHead className="text-right">Patient Due</TableHead>
          <TableHead className="max-sm:hidden">Payment</TableHead>
          <TableHead className="max-lg:hidden">Claims form</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {bills.length === 0 ? (
          <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground"><ReceiptText className="mx-auto mb-2 h-6 w-6 opacity-30" />{empty}</TableCell></TableRow>
        ) : bills.map((b) => {
          const owing = Number(b.outstanding ?? 0);
          const hmo = b.payer_type === "hmo" || b.payer_type === "staff";
          const seen = [b.seen_at ?? (b.care_type === "ipd" ? "Inpatient" : b.care_type ? "Outpatient" : null), b.queue_number].filter(Boolean).join(" · ");
          return (
            <TableRow key={b.id} className="cursor-pointer hover:bg-muted" onClick={() => onOpen(b, false)}>
              <TableCell className="text-xs">
                <p className="text-sm font-medium">{b.patient_name ?? (b.patient_id != null ? `Patient ${b.patient_id}` : "No patient")}</p>
                {b.patient_mrn && <p className="font-mono text-muted-foreground"><Mrn v={b.patient_mrn} /></p>}
                <p><span className={cn("font-semibold", b.payer_type === "hmo" ? "text-violet-700 dark:text-violet-300" : b.payer_type === "staff" ? "text-sky-700 dark:text-sky-300" : "text-foreground/70")}>
                  {PAYER[b.payer_type] ?? "Private"}</span>{hmo && b.hmo_name ? ` · ${b.hmo_name}` : ""}{b.payer_type === "hmo" && b.membership_id ? ` · ${b.membership_id}` : ""}</p>
                {b.monthly && <p><MonthlyTag />{b.monthly === "tab" && ["pending", "disputed"].includes(b.status) && <span className="ml-1 text-muted-foreground">on the tab</span>}</p>}
                {seen && <p className="font-medium text-teal-700 dark:text-teal-300">{seen}</p>}
                <p className="text-muted-foreground">{b.bill_number ?? `#${b.id}`}{b.billed_at ? ` · ${new Date(b.billed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}</p>
                <div className="mt-1 space-y-1 md:hidden"><OnBill bill={b} /></div>
                <div className="mt-1 flex flex-wrap items-center gap-2 lg:hidden"><span className="sm:hidden"><BillBadge status={b.status} /></span>{b.claim_form && <ClaimForm state={b.claim_form} />}</div>
              </TableCell>
              <TableCell className="max-w-[320px] text-xs max-md:hidden"><OnBill bill={b} /></TableCell>
              <TableCell className="whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
                <p className={cn("text-sm font-semibold", owing > 0 ? "text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400")}>{naira(b.patient_balance)}</p>
                {Number(b.subtotal) !== Number(b.patient_balance) && <p>Total {naira(b.subtotal)}</p>}
                {Number(b.hmo_covered) > 0 && <p>HMO {naira(b.hmo_covered)}</p>}
                {Number(b.discount) > 0 && <p>Discount {naira(b.discount)}</p>}
              </TableCell>
              <TableCell className="whitespace-nowrap text-xs tabular-nums max-sm:hidden">
                <BillBadge status={b.status} />
                {Number(b.amount_paid) > 0 && <p className="mt-1 text-muted-foreground">{naira(b.amount_paid)} paid</p>}
                {owing > 0 && Number(b.amount_paid) > 0 && <p className="font-medium text-red-700 dark:text-red-400">{naira(owing)} owing</p>}
                {b.released_at && owing > 0 && <p className="text-muted-foreground">Released</p>}
              </TableCell>
              <TableCell className="text-xs max-lg:hidden"><ClaimForm state={b.claim_form} /></TableCell>
              <TableCell className="w-[1%] text-right" onClick={(e) => e.stopPropagation()}>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {["pending", "partial"].includes(String(b.status)) && owing > 0 && <Button size="sm" className="h-7 px-2 text-xs" onClick={() => onOpen(b, true)}>Receive</Button>}
                  {b.claim_form && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice?claims=1`, "_blank")}>Claims form</Button>}
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice`, "_blank")}>Invoice</Button>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
