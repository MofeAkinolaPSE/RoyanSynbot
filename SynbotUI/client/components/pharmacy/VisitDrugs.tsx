import { useState } from "react";
import { CheckCheck, ChevronDown, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/pharmacy/pharmacy-shared";
import { ConfirmGivenDialog, IssueDrugsDialog } from "@/components/pharmacy/WardDrugs";

const OVER = ["cancelled", "returned", "discontinued"];

/** "2 to give, 5 issued in part, 1 issued in full, 3 cancelled" - where a visit's drugs stand, in one line. */
export function drugsInWords(drugs: any[]): string {
  const n = (f: (d: any) => boolean) => drugs.filter(f).length;
  const ward = drugs.some((d) => d.is_open);
  const waits = (pay: string | null) => n((d) => (d.status ?? "pending") === "pending" && (d.pay_state ?? null) === pay);
  return ([[waits(null), "to give"], [waits("submitted"), "submitted for payment"], [waits("paid"), "paid, to give"], [n((d) => d.status === "partially_dispensed"), ward ? "issued in part" : "given in part"],
    [n((d) => d.status === "dispensed"), ward ? "issued in full" : "given"], [n((d) => d.status === "discontinued"), "stopped"],
    [n((d) => ["cancelled", "returned"].includes(d.status)), "cancelled"]] as [number, string][])
    .filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`).join(", ");
}

/**
 * Every drug of the visit, folded (client, 17 Dec 2026): a ward patient had ten, and the list pushed the Issue form off the
 * screen. Folded it is one line; open it scrolls on its own, what is still to give first. A ward patient's drugs are
 * issued together to one nurse, and closed together ("Nothing more to give") on what the nurse says the patient received.
 */
export function VisitDrugs({ drugs, currentId, encounterId, patient, nurse, onPick, onCheckPrice, onDone, onIssued }: {
  drugs: any[]; currentId: string; encounterId?: number | string; patient?: string; nurse?: string;
  /** A private patient: "To give" opens the price first. */
  onCheckPrice?: (d: any) => void;
  onPick?: (d: any) => void; onDone: () => void; onIssued?: (nurse: string) => void;
}) {
  const [asking, setAsking] = useState<"issue" | "finish" | null>(null);
  const [open, setOpen] = useState(drugs.length <= 3);
  const rank = (d: any) => (OVER.includes(d.status) ? 3 : d.status === "dispensed" ? 2 : d.status === "partially_dispensed" ? 1 : 0);
  const list = [...drugs].sort((a, b) => rank(a) - rank(b) || Number(a.id) - Number(b.id));
  const ward = drugs.filter((d) => d.is_open && !OVER.includes(d.status));
  const at = list.findIndex((d) => String(d.id) === currentId);
  return (
    <div className="mt-3 rounded-md border-2 border-primary/30 bg-background/60" data-tour-id="pharmacy-visit-drugs">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-primary/5">
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", !open && "-rotate-90")} />
        <span className="min-w-0 flex-1">
          <span className="font-semibold">Drugs on this visit: {drugs.length}</span>
          <span className="ml-2 text-xs text-muted-foreground">{drugsInWords(drugs)}</span>
        </span>
        <span className="shrink-0 text-xs font-medium text-primary">{open ? "Hide" : "Show all"}</span>
      </button>
      {open && (
        <ul className="max-h-[30vh] divide-y overflow-y-auto border-t">
          {list.map((d, idx) => {
            const current = String(d.id) === currentId;
            const how = [d.dosage ?? d.dose, d.frequency, d.duration].filter((x) => x && x !== "as directed").join(" · ");
            return (
              <li key={d.id} className={cn("flex items-center", current ? "bg-primary/10" : "hover:bg-muted/50")}>
                <button type="button" disabled={current || !onPick} onClick={() => onPick?.(d)}
                  className={cn("min-w-0 flex-1 px-3 py-1.5 text-left text-sm",
                    current && "font-semibold", OVER.includes(d.status) && "opacity-60")}>
                  <span className="block truncate">
                    <span className={cn("mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold",
                      current ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>{idx + 1}</span>
                    {d.drug_name ?? "Drug"}
                    <span className="font-normal text-muted-foreground">{how ? ` · ${how}` : ""}{d.quantity ? ` · × ${Number(d.quantity)}` : ""}</span>
                  </span>
                </button>
                {onCheckPrice && !d.is_open && (d.status ?? "pending") === "pending" ? (
                  <button type="button" className="mr-3 shrink-0 rounded hover:ring-2 hover:ring-primary/40" title="Check the price, then give it"
                    onClick={() => onCheckPrice(d)}><StatusBadge status={d.status} given={d.given} of={d.quantity} ward={d.is_open} pay={d.pay_state} /></button>
                ) : <span className="mr-3 shrink-0"><StatusBadge status={d.status} given={d.given} of={d.quantity} ward={d.is_open} /></span>}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-1.5 text-xs">
        {at >= 0 && <span className="text-muted-foreground">Showing {at + 1} of {list.length}</span>}
        {onPick && at >= 0 && at < list.length - 1 && !OVER.includes(list[at + 1].status) && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onPick(list[at + 1])}>Next drug</Button>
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
      {asking === "finish" && encounterId && <ConfirmGivenDialog encounterId={encounterId} patient={patient} mode="pharmacy" onDone={onDone} onClose={() => setAsking(null)} />}
    </div>
  );
}
