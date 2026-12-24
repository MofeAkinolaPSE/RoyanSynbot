import { useState } from "react";
import { CheckCheck, ChevronDown, PackageCheck, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SendDrugsDialog, drugsToSend } from "@/components/pharmacy/SendDrugs";
import { drugIsOver, drugRank, groupDrugs } from "@/lib/group-drugs";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/pharmacy/pharmacy-shared";
import { ConfirmGivenDialog, IssueDrugsDialog } from "@/components/pharmacy/WardDrugs";

/** "2 to give, 5 issued in part, 1 issued in full, 3 cancelled" - where a visit's drugs stand, in one line. */
export function drugsInWords(drugs: any[]): string {
  const n = (f: (d: any) => boolean) => drugs.filter(f).length;
  const ward = drugs.some((d) => d.is_open);
  const waits = (pay: string | null) => n((d) => (d.status ?? "pending") === "pending" && (d.pay_state ?? null) === pay && !d.to_send);
  return ([[n((d) => !!d.to_send && (d.status ?? "pending") === "pending"), "to check and send to the cashier"], [waits(null), "to give"], [waits("submitted"), "submitted for payment"], [waits("paid"), "paid, to give"], [waits("after_care"), "to give, paid after care"], [n((d) => d.status === "partially_dispensed"), ward ? "issued in part" : "given in part"],
    [n((d) => d.status === "dispensed"), ward ? "issued in full" : "given"], [n((d) => d.status === "discontinued"), "stopped"],
    [n((d) => ["cancelled", "returned"].includes(d.status)), "cancelled"]] as [number, string][])
    .filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`).join(", ");
}

/**
 * Every drug of the visit, folded (client, 17 Dec 2026): a ward patient had ten, and the list pushed the Issue form off the
 * screen. Folded it is one line; open it scrolls on its own, what is still to give first. A ward patient's drugs are
 * issued together to one nurse, and closed together ("Nothing more to give") on what the nurse says the patient received.
 * The same drug prescribed again is one line with its total; pressing it lists each time (pharmacy, 21 Dec 2026).
 */
export function VisitDrugs({ drugs, currentId, encounterId, patient, nurse, onPick, onCheckPrice, onDone, onIssued, canSend }: {
  drugs: any[]; currentId: string; encounterId?: number | string; patient?: string; nurse?: string;
  /** The pharmacist (or technician) may send a private patient's checked drugs to the cashier. */
  canSend?: boolean;
  /** A private patient: "To give" opens the price first. */
  onCheckPrice?: (d: any) => void;
  onPick?: (d: any) => void; onDone: () => void; onIssued?: (nurse: string) => void;
}) {
  const [asking, setAsking] = useState<"issue" | "finish" | "send" | null>(null);
  const toSend = drugsToSend(drugs);
  const [open, setOpen] = useState(() => groupDrugs(drugs).length <= 3);
  const groups = groupDrugs(drugs);
  const [shown, setShown] = useState<Record<string, boolean>>({});       // a drug given several times, opened or closed by hand
  const list = groups.flatMap((g) => g.drugs);
  const ward = drugs.filter((d) => d.is_open && !drugIsOver(d));
  const at = list.findIndex((d) => String(d.id) === currentId);
  const next = at < 0 ? undefined : [...list.slice(at + 1), ...list.slice(0, at)].find((d) => drugRank(d) < 2) ?? list.slice(at + 1).find((d) => !drugIsOver(d));
  return (
    <div className="mt-3 rounded-md border-2 border-primary/30 bg-background/60" data-tour-id="pharmacy-visit-drugs">
      {toSend.drugs.length > 0 && encounterId && (
        <div className="flex flex-wrap items-center gap-2 border-b border-amber-300/70 bg-amber-50/80 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/30" data-tour-id="pharmacy-send-drugs">
          <span className="min-w-0 flex-1">
            <b>Not sent to the cashier yet: {toSend.drugs.length} drug{toSend.drugs.length === 1 ? "" : "s"}{toSend.total > 0 ? ` · ₦${toSend.total.toLocaleString()}` : ""}</b>
            <span className="block text-muted-foreground">Check each one (Change what is given, or Not given), then send them together. The patient pays, then collects.</span>
          </span>
          {canSend && (
            <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setAsking("send")}><Send className="h-3.5 w-3.5" /> Send to the cashier</Button>
          )}
        </div>
      )}
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-primary/5">
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", !open && "-rotate-90")} />
        <span className="min-w-0 flex-1">
          <span className="font-semibold">Drugs on this visit: {groups.length}</span>
          <span className="ml-2 text-xs text-muted-foreground">{groups.length < drugs.length ? `prescribed ${drugs.length} times: ` : ""}{drugsInWords(drugs)}</span>
        </span>
        <span className="shrink-0 text-xs font-medium text-primary">{open ? "Hide" : "Show all"}</span>
      </button>
      {open && (
        <ul className="max-h-[40vh] divide-y overflow-y-auto border-t">
          {groups.map((g, idx) => {
            const has = g.drugs.some((d) => String(d.id) === currentId);
            if (g.drugs.length === 1) return <li key={g.key}><DrugLine d={g.drugs[0]} no={idx + 1} current={has} onPick={onPick} onCheckPrice={onCheckPrice} /></li>;
            const out = shown[g.key] ?? false;
            const one = g.drugs.every((d) => d.status === g.drugs[0].status && !d.pay_state);
            const word = g.drugs.some((d) => d.is_open) ? "issued" : "given";
            return (
              <li key={g.key}>
                <button type="button" aria-expanded={out} onClick={() => setShown({ ...shown, [g.key]: !out })}
                  className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted/50", has && "bg-primary/10", g.rank === 3 && "opacity-60")}>
                  <LineNo n={idx + 1} current={has} />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate", has && "font-semibold")}>{g.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {g.drugs.length} times{g.rank < 3 && <> · <b className="text-foreground">{g.given > 0 ? `${word} ${g.given}${g.given < g.ordered ? ` of ${g.ordered}` : " in all"}` : `${g.ordered} in all`}</b></>}
                    </span>
                  </span>
                  {one ? <StatusBadge status={g.drugs[0].status} given={g.given} of={g.ordered} ward={g.drugs[0].is_open} />
                    : <span className="shrink-0 text-xs font-medium">{drugsInWords(g.drugs)}</span>}
                  <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", !out && "-rotate-90")} />
                </button>
                {out && (
                  <ul className="ml-6 divide-y border-l-2 border-t border-l-primary/30">
                    {g.drugs.map((d) => <li key={d.id}><DrugLine d={d} current={String(d.id) === currentId} onPick={onPick} onCheckPrice={onCheckPrice} /></li>)}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-1.5 text-xs">
        {at >= 0 && <span className="text-muted-foreground">Drug {groups.findIndex((g) => g.drugs.includes(list[at])) + 1} of {groups.length}</span>}
        {onPick && next && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onPick(next)}>Next drug</Button>
        )}
        {ward.length > 0 && encounterId && (
          <span className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" className="h-7 gap-1 px-2 text-xs" data-tour-id="pharmacy-issue-several" title="Tick the drugs, choose the nurse once, issue them together"
              onClick={() => setAsking("issue")}><PackageCheck className="h-3.5 w-3.5" /> Issue several</Button>
            <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" data-tour-id="pharmacy-finish-drugs" title="The patient is going home: close the drugs on what they received"
              onClick={() => setAsking("finish")}><CheckCheck className="h-3.5 w-3.5" /> Nothing more to give</Button>
          </span>
        )}
      </div>
      {asking === "issue" && encounterId && <IssueDrugsDialog encounterId={encounterId} patient={patient} nurse={nurse} onIssued={onIssued} onClose={() => setAsking(null)} />}
      {asking === "send" && encounterId && <SendDrugsDialog encounterId={encounterId} drugs={toSend.drugs} patient={patient} onDone={onDone} onClose={() => setAsking(null)} />}
      {asking === "finish" && encounterId && <ConfirmGivenDialog encounterId={encounterId} patient={patient} mode="pharmacy" onDone={onDone} onClose={() => setAsking(null)} />}
    </div>
  );
}

const LineNo = ({ n, current }: { n: number; current: boolean }) => (
  <span className={cn("inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold", current ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>{n}</span>
);
const day = (v: string) => new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** One prescription. Inside a drug given several times (no number) it says when, how many and to which nurse, not the name again. */
function DrugLine({ d, no, current, onPick, onCheckPrice }: { d: any; no?: number; current: boolean; onPick?: (d: any) => void; onCheckPrice?: (d: any) => void }) {
  const how = [d.dosage ?? d.dose, d.frequency, d.duration].filter((x) => x && x !== "as directed").join(" · ");
  const issues: any[] = d.issues ?? [];
  return (
    <div className={cn("flex items-center", current ? "bg-primary/10" : "hover:bg-muted/50")}>
      <button type="button" disabled={current || !onPick} onClick={() => onPick?.(d)}
        className={cn("flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-sm", current && "font-semibold", drugIsOver(d) && "opacity-60")}>
        {no != null && <LineNo n={no} current={current} />}
        <span className="min-w-0 flex-1">
          <span className="block truncate">
            {no != null ? <>{d.drug_name ?? "Drug"}<span className="font-normal text-muted-foreground">{how ? ` · ${how}` : ""}{d.quantity ? ` · × ${Number(d.quantity)}` : ""}</span></>
              : <>× {Number(d.quantity ?? 0)}<span className="font-normal text-muted-foreground"> · prescribed {day(d.prescribed_at)}{how ? ` · ${how}` : ""}</span></>}
          </span>
          {no == null && issues.map((i, k) => (
            <span key={k} className="block truncate text-xs font-normal text-muted-foreground">{d.is_open ? "Issued" : "Given"} {Number(i.quantity)}{i.to ? ` to ${i.to}` : ""}, {day(i.at)}</span>
          ))}
        </span>
      </button>
      {onCheckPrice && !d.is_open && (d.status ?? "pending") === "pending" ? (
        <button type="button" className="mr-3 shrink-0 rounded hover:ring-2 hover:ring-primary/40" title="Check the price, then give it"
          onClick={() => onCheckPrice(d)}><StatusBadge status={d.status} given={d.given} of={d.quantity} ward={d.is_open} pay={d.pay_state} /></button>
      ) : <span className="mr-3 shrink-0"><StatusBadge status={d.status} given={d.given} of={d.quantity} ward={d.is_open} /></span>}
    </div>
  );
}
