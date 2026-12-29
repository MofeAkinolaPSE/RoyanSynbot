/**
 * "What's new": a button in the top bar, and a line above the page the first time a person signs in after an update.
 * The line never covers the work. Opening the list or closing the line marks it seen on the person's own record, so it
 * is not shown again on another computer.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { LATEST_UPDATE, whatsNewFor, type NewThing } from "@/lib/whats-new";
import { useWalkthrough } from "./WalkthroughProvider";
import { useBrandWords, useIdentity } from "@/lib/identity";

export function useWhatsNew(roles: string[] | null | undefined) {
  const [open, setOpen] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const items = whatsNewFor(roles);
  const seen = () => {
    if (unseen) void api.staff.updateTourState({ seen_update: LATEST_UPDATE }).catch(() => {});   // told again next time, no harm
    setUnseen(false);
  };
  return {
    items, open, unseen: unseen && items.length > 0, seen,
    show: () => { setOpen(true); seen(); },
    close: () => setOpen(false),
    /** From the person's record: is there an update they have not been told about? */
    check: (state: any) => setUnseen(String(state?.seen_update ?? "") < LATEST_UPDATE),
  };
}
type State = ReturnType<typeof useWhatsNew>;

export function WhatsNewButton({ s, className }: { s: State; className?: string }) {
  if (!s.items.length) return null;
  return (
    <button type="button" onClick={s.show} className={className}>
      <Sparkles className="h-3.5 w-3.5" /> What's new
      {s.unseen && <span className="h-2 w-2 rounded-full bg-primary" aria-label="not read yet" />}
    </button>
  );
}

export function WhatsNewLine({ s }: { s: State }) {
  const { assistantName } = useIdentity();
  if (!s.unseen) return null;
  return (
    <div role="status" className="relative z-10 mx-3 mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-primary/40 bg-card px-4 py-2 text-sm sm:mx-6">
      <Sparkles className="h-4 w-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1"><b>{assistantName} has been updated.</b> {s.items.length === 1 ? "1 change touches" : `${s.items.length} changes touch`} your work.</span>
      <Button size="sm" className="h-8" onClick={s.show}>See what's new</Button>
      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Close" onClick={s.seen}><X className="h-4 w-4" /></Button>
    </div>
  );
}

export function WhatsNewDialog({ s }: { s: State }) {
  const navigate = useNavigate();
  const { start } = useWalkthrough();
  const bw = useBrandWords();
  const showMe = (n: NewThing) => {
    s.close();
    if (n.href) navigate(n.href);
    if (n.guide) setTimeout(() => start(n.guide!), n.href ? 600 : 0);      // the page first, then its guide
  };
  const dates = Array.from(new Set(s.items.map((n) => n.date)));
  return (
    <Dialog open={s.open} onOpenChange={(o) => { if (!o) s.close(); }}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>What's new</DialogTitle>
          <DialogDescription>The changes that touch your work. Show me explains it on the page, step by step.</DialogDescription>
        </DialogHeader>
        {dates.map((d) => (
          <section key={d}>
            <h3 className="text-sm font-semibold text-muted-foreground">{new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</h3>
            <ul className="divide-y">
              {s.items.filter((n) => n.date === d).map((n) => (
                <li key={n.title} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">{bw(n.title)}</p>
                    <p className="text-sm text-muted-foreground">{bw(n.body)}</p>
                  </div>
                  {n.guide && <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => showMe(n)}>Show me</Button>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}
