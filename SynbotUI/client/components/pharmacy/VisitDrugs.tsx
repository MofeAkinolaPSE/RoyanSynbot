import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCheck, ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { StatusBadge } from "@/components/pharmacy/pharmacy-shared";

const OVER = ["cancelled", "returned", "discontinued"];

/** "2 to give, 5 given in part, 1 given, 3 cancelled" - where a visit's drugs stand, in one line. */
export function drugsInWords(drugs: any[]): string {
  const n = (f: (d: any) => boolean) => drugs.filter(f).length;
  return ([[n((d) => (d.status ?? "pending") === "pending"), "to give"], [n((d) => d.status === "partially_dispensed"), "given in part"],
    [n((d) => d.status === "dispensed"), "given"], [n((d) => d.status === "discontinued"), "stopped"],
    [n((d) => ["cancelled", "returned"].includes(d.status)), "cancelled"]] as [number, string][])
    .filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`).join(", ");
}

/**
 * Every drug of the visit, folded (client, 17 Dec 2026): a ward patient had ten, and the list pushed the Issue form off the
 * screen. Folded it is one line; open it scrolls on its own, what is still to give first. When the patient is going home,
 * "Nothing more to give" closes the ward drugs given in part - each issue is already on the bill.
 */
export function VisitDrugs({ drugs, currentId, encounterId, onPick, onDone }: {
  drugs: any[]; currentId: string; encounterId?: number | string; onPick?: (d: any) => void; onDone: () => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(drugs.length <= 3);
  const rank = (d: any) => (OVER.includes(d.status) ? 3 : d.status === "dispensed" ? 2 : d.status === "partially_dispensed" ? 1 : 0);
  const list = [...drugs].sort((a, b) => rank(a) - rank(b) || Number(a.id) - Number(b.id));
  const part = drugs.filter((d) => d.is_open && d.status === "partially_dispensed");
  const finish = useMutation({
    mutationFn: () => api.hospital.pharmacy.finishDrugs(encounterId!),
    onSuccess: (r: any) => {
      const left = (r?.waiting ?? []).map((w: any) => w.drug_name).join(", ");
      toast({ title: `${r?.closed?.length ?? 0} drug${r?.closed?.length === 1 ? "" : "s"} closed as given`,
              description: left ? `Still to give, or record as not given: ${left}.` : "The pharmacy is done. The patient can be billed and discharged." });
      onDone();
    },
    onError: (e: any) => toast({ title: "Could not close them", description: e?.message, variant: "destructive" }),
  });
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
              <li key={d.id}>
                <button type="button" disabled={current || !onPick} onClick={() => onPick?.(d)}
                  className={cn("flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm",
                    current ? "bg-primary/10 font-semibold" : "hover:bg-muted/50", OVER.includes(d.status) && "opacity-60")}>
                  <span className="min-w-0 truncate">
                    <span className={cn("mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold",
                      current ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>{idx + 1}</span>
                    {d.drug_name ?? "Drug"}
                    <span className="font-normal text-muted-foreground">{how ? ` · ${how}` : ""}{d.quantity ? ` · × ${Number(d.quantity)}` : ""}</span>
                  </span>
                  <StatusBadge status={d.status} given={d.given} of={d.quantity} />
                </button>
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
        {part.length > 0 && encounterId && (
          <Button size="sm" variant="outline" className="ml-auto h-7 gap-1 px-2 text-xs" disabled={finish.isPending} data-tour-id="pharmacy-finish-drugs"
            title="The patient is going home: what was given is all they get"
            onClick={() => { if (window.confirm(`Nothing more to give this patient?\n\n${part.length} drug${part.length === 1 ? "" : "s"} given in part will be closed as given. The bill stays at what was issued.`)) finish.mutate(); }}>
            {finish.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCheck className="h-3 w-3" />} Nothing more to give
          </Button>
        )}
      </div>
    </div>
  );
}
