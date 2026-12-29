import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { books, naira } from "@/lib/books-api";
import { cn } from "@/lib/utils";

/** On the My Workspace page of the imprest's custodian and approver, whatever their role (29 Dec 2026): what is left,
 *  and what needs them. Finance names them in the imprest's setup; nobody else sees this. */
export function MyImprestCard() {
  const { data: m } = useQuery({ queryKey: ["imprest-mine"], queryFn: () => books.get<any>("/imprest/mine"), staleTime: 60_000, retry: false });
  if (!m?.show) return null;
  const waiting = m.waiting_retirement;
  const needsMe = (m.approver && waiting) || (m.custodian && m.low && !waiting);
  return (
    <div data-tour-id="my-imprest" className={cn("flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm",
      needsMe ? "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30" : "bg-card")}>
      <div className="flex items-center gap-3">
        {needsMe ? <AlertTriangle className="h-5 w-5 text-amber-600" /> : <Wallet className="h-5 w-5 text-primary" />}
        <div>
          <p className="font-semibold">{m.custodian ? "You keep the imprest (petty cash)" : "You approve the imprest top-ups"}</p>
          <p className="text-muted-foreground">
            {naira(m.balance)} left of {naira(m.float)}
            {m.approver && waiting ? ` · retirement ${waiting.number} (${naira(waiting.total)}) is waiting for your approval`
              : m.custodian && waiting ? ` · retirement ${waiting.number} is with the approver`
              : m.custodian && m.low ? " · the cash is low: retire the spends so it can be topped up" : ""}
          </p>
        </div>
      </div>
      <Button asChild size="sm" variant={needsMe ? "default" : "outline"}>
        <Link to="/imprest">{m.approver && waiting ? "Open and approve" : m.custodian ? "Record a spend" : "Open the imprest"}</Link>
      </Button>
    </div>
  );
}
