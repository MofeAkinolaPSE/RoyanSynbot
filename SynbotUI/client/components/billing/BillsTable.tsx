import { MonthlyTag } from "@/components/billing/MonthlyBilling";
import { CheckCircle2, CircleDashed, CircleDot, FileSignature, ReceiptText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Mrn } from "@/components/shared/Mrn";
import { BillBadge, naira, RoomLine } from "@/components/billing/billing-shared";
import { cn } from "@/lib/utils";

type Service = { name: string; state: "given" | "part" | "waiting" | null; payer?: string | null; amount?: number; due?: boolean };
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
  // Some of the visit is paid and some is not (client, 19 Dec 2026): what is still to pay comes first, each with its price.
  const due = services.filter((s) => s.due), settled = services.filter((s) => !s.due);
  if (due.length && settled.length) return (
    <div className="space-y-1">
      <div>
        <p className="font-semibold text-red-700 dark:text-red-400">To pay ({due.length})</p>
        {due.slice(0, 4).map((s, i) => (
          <p key={i} className="flex justify-between gap-2"><span className="line-clamp-1">{s.name}</span><span className="shrink-0 tabular-nums">{naira(s.amount)}</span></p>
        ))}
        {due.length > 4 && <p className="text-muted-foreground">and {due.length - 4} more</p>}
      </div>
      <p className="text-muted-foreground" title={settled.map((s) => s.name).join(", ")}>
        <span className="font-semibold text-green-700 dark:text-green-400">Paid ({settled.length})</span> <span className="line-clamp-2">{settled.map((s) => s.name).join(", ")}</span>
      </p>
      {bill.given && <p className="text-muted-foreground">{bill.given.done} of {bill.given.of} given</p>}
    </div>
  );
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
/** One record for a visit, however many bills were written on it (client, 18 Dec 2026): the services together, the sums
 *  together, one Receive and one invoice. `parts` are the bills themselves, each still opened by its number. */
export function byVisit(bills: any[]): any[] {
  const groups = new Map<string, any[]>();
  for (const b of bills) {
    const k = b.encounter_id ? `e${b.encounter_id}:${b.entity ?? "ROYAN"}` : `b${b.id}`;
    groups.set(k, [...(groups.get(k) ?? []), b]);
  }
  return Array.from(groups.values()).map((all) => {
    // a void bill was replaced: its sums do not count beside the bills that stand
    const live = all.filter((b) => b.status !== "void"), g = live.length ? live : all;
    if (g.length === 1) return { ...g[0], parts: g };
    const sum = (k: string) => g.reduce((n, b) => n + Number(b[k] ?? 0), 0);
    const owes = g.filter((b) => ["pending", "partial", "disputed"].includes(String(b.status)) && Number(b.outstanding ?? 0) > 0);
    const given = g.map((b) => b.given).filter(Boolean);
    const paid = sum("amount_paid");
    return {
      ...g[0], parts: g, services: g.filter((b) => b.status !== "void").flatMap((b) => (b.services ?? []).map((s: any) => ({ ...s, due: owes.includes(b) }))),
      // paid bills and new ones together is not a part payment: that is money short on one bill
      more: paid > 0 && owes.length > 0 && owes.every((b) => !(Number(b.amount_paid) > 0)), given: given.length ? { done: given.reduce((n, x) => n + x.done, 0), of: given.reduce((n, x) => n + x.of, 0) } : null,
      patient_balance: sum("patient_balance"), subtotal: sum("subtotal"), hmo_covered: sum("hmo_covered"), discount: sum("discount"), amount_paid: paid,
      outstanding: owes.reduce((n, b) => n + Number(b.outstanding ?? 0), 0), released_at: owes.length && owes.every((b) => b.released_at) ? owes[0].released_at : null,
      status: owes.some((b) => b.status === "disputed") ? "disputed" : owes.length ? (paid > 0 ? "partial" : "pending") : (g.find((b) => b.status !== "void") ?? g[0]).status,
      claim_form: g.some((b) => b.claim_form && b.claim_form !== "signed") ? g.find((b) => b.claim_form && b.claim_form !== "signed").claim_form : g.find((b) => b.claim_form)?.claim_form,
      monthly: g.find((b) => b.monthly)?.monthly,
    };
  });
}

/** An HMO pays all of it: the cashier has nothing to take, whatever the bill's status says. */
const hmoPays = (b: any) => Number(b.hmo_covered) > 0 && Number(b.outstanding ?? 0) <= 0 && ["pending", "partial"].includes(String(b.status));
const Paid = ({ b }: { b: any }) => hmoPays(b)
  ? <span className="inline-flex whitespace-nowrap rounded-full border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-xs font-semibold text-violet-800 dark:text-violet-300">HMO pays</span>
  : b.more ? <span className="inline-flex whitespace-nowrap rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300" title="Some items are paid, the others are still to pay.">More to pay</span>
  : <BillBadge status={b.status} />;

/** `claims`: the HMO's side of the bills, so the sum that stands out is what the HMO owes. */
export function BillsTable({ bills, onOpen, onMonthly, empty, claims = false }: { claims?: boolean; bills: any[]; onOpen: (bill: any, receive: boolean, parts?: any[]) => void; onMonthly?: (patientId: number) => void; empty: React.ReactNode }) {
  return (
    <Table className="[&_td]:px-1.5 [&_td]:py-2.5 [&_td]:align-top [&_th]:px-1.5 sm:[&_td]:px-3 sm:[&_th]:px-3">
      <TableHeader>
        <TableRow>
          <TableHead>Patient</TableHead>
          <TableHead className="max-md:hidden">On the bill</TableHead>
          <TableHead className="text-right">{claims ? "HMO owes" : "Patient Due"}</TableHead>
          <TableHead className="max-sm:hidden">Payment</TableHead>
          <TableHead className="max-lg:hidden">Claims form</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {bills.length === 0 ? (
          <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground"><ReceiptText className="mx-auto mb-2 h-6 w-6 opacity-30" />{empty}</TableCell></TableRow>
        ) : byVisit(bills).map((b) => {
          const owing = Number(b.outstanding ?? 0);
          const parts: any[] = b.parts, many = parts.length > 1;
          const onTab = b.monthly === "tab" && ["pending", "disputed"].includes(b.status);
          const main = parts.find((x) => Number(x.outstanding ?? 0) > 0) ?? parts[0];
          const hmo = b.payer_type === "hmo" || b.payer_type === "staff";
          const seen = [b.seen_at ?? (b.care_type === "ipd" ? "Inpatient" : b.care_type ? "Outpatient" : null), b.queue_number].filter(Boolean).join(" · ");
          return (
            <TableRow key={b.id} className="cursor-pointer hover:bg-muted" onClick={() => onTab && onMonthly ? onMonthly(b.patient_id) : onOpen(main, false)}>
              <TableCell className="text-xs">
                <p className="text-sm font-medium">{b.patient_name ?? (b.patient_id != null ? `Patient ${b.patient_id}` : "No patient")}</p>
                {b.patient_mrn && <p className="font-mono text-muted-foreground"><Mrn v={b.patient_mrn} /></p>}
                <p><span className={cn("font-semibold", b.payer_type === "hmo" ? "text-violet-700 dark:text-violet-300" : b.payer_type === "staff" ? "text-sky-700 dark:text-sky-300" : "text-foreground/70")}>
                  {PAYER[b.payer_type] ?? "Private"}</span>{hmo && b.hmo_name ? ` · ${b.hmo_name}` : ""}{b.payer_type === "hmo" && b.membership_id ? ` · ${b.membership_id}` : ""}</p>
                {b.monthly && <p><MonthlyTag />{onTab && <span className="ml-1 text-muted-foreground">on the tab</span>}</p>}
                {seen && <p className="font-medium text-teal-700 dark:text-teal-300">{seen}</p>}
                <RoomLine room={b.room} className="my-1 rounded border border-teal-600/30 bg-teal-500/10 px-2 py-1" />
                <p className="text-muted-foreground">{many ? parts.map((x, i) => (
                  <span key={x.id}>{i > 0 && ", "}<button type="button" className="underline underline-offset-2 hover:text-foreground" title={`Open this part by itself: ${naira(x.patient_balance)}`} onClick={(e) => { e.stopPropagation(); onOpen(x, false); }}>{x.bill_number ?? `#${x.id}`}</button></span>
                )) : b.bill_number ?? `#${b.id}`}{b.billed_at ? ` · ${new Date(b.billed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}</p>
                <div className="mt-1 space-y-1 md:hidden"><OnBill bill={b} /></div>
                <div className="mt-1 flex flex-wrap items-center gap-2 lg:hidden"><span className="sm:hidden"><Paid b={b} /></span>{b.claim_form && <ClaimForm state={b.claim_form} />}</div>
              </TableCell>
              <TableCell className="max-w-[320px] text-xs max-md:hidden"><OnBill bill={b} /></TableCell>
              <TableCell className="whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
                <p className={cn("text-sm font-semibold", claims ? "text-violet-800 dark:text-violet-300" : owing > 0 ? "text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400")}>{naira(claims ? b.hmo_covered : owing > 0 ? owing : b.patient_balance)}</p>
                {!claims && owing > 0 && Number(b.amount_paid) > 0 && <p>of {naira(b.patient_balance)}</p>}
                {Number(b.subtotal) !== Number(claims ? b.hmo_covered : b.patient_balance) && <p>Total {naira(b.subtotal)}</p>}
                {claims ? Number(b.patient_balance) > 0 && <p>Patient {naira(b.patient_balance)}</p> : Number(b.hmo_covered) > 0 && <p>HMO {naira(b.hmo_covered)}</p>}
                {Number(b.discount) > 0 && <p>Discount {naira(b.discount)}</p>}
              </TableCell>
              <TableCell className="whitespace-nowrap text-xs tabular-nums max-sm:hidden">
                <Paid b={b} />
                {Number(b.amount_paid) > 0 && <p className="mt-1 text-muted-foreground">{naira(b.amount_paid)} paid</p>}
                {owing > 0 && Number(b.amount_paid) > 0 && <p className="font-medium text-red-700 dark:text-red-400">{naira(owing)} {b.more ? "to pay" : "balance"}</p>}
                {b.released_at && owing > 0 && <p className="text-muted-foreground">Released</p>}
              </TableCell>
              <TableCell className="text-xs max-lg:hidden"><ClaimForm state={b.claim_form} /></TableCell>
              <TableCell className="w-[1%] text-right" onClick={(e) => e.stopPropagation()}>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {onTab && onMonthly ? <Button size="sm" variant="outline" className="h-7 px-2 text-xs" title="Paid once, at the end of the month" onClick={() => onMonthly(b.patient_id)}>Monthly bill</Button>
                    : ["pending", "partial"].includes(String(b.status)) && owing > 0 && <Button size="sm" className="h-7 px-2 text-xs" onClick={() => onOpen(main, true, parts)}>Receive</Button>}
                  {b.claim_form && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice?claims=1`, "_blank")}>Claims form</Button>}
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice${b.encounter_id ? "?visit=1" : ""}`, "_blank")}>Invoice</Button>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
