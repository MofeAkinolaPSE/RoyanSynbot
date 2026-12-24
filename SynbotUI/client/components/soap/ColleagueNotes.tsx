import { useState } from "react";
import { ChevronDown, ChevronRight, Loader2, UserRoundPen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { askConfirm } from "@/lib/ask";
import type { OtherNoteDraft } from "@/lib/api-client";
import { draftToSections } from "@/lib/soap-format";

const when = (t: string) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A colleague's note on this visit, not signed yet (client, 24 Dec 2026): the doctor who reviews the results reads it
 *  and carries it on, adding the plan and the prescription, then signs it. The note then says who began it. */
export function ColleagueNotes({ others, takeOver, writing, begunBy }: {
  others: OtherNoteDraft[];
  takeOver: (o: OtherNoteDraft) => Promise<void>;
  /** something is already written in this note */
  writing: boolean;
  begunBy?: string;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const readable = others.filter((o) => o.draft && o.user_id);
  const named = others.filter((o) => !(o.draft && o.user_id));

  const carryOn = async (o: OtherNoteDraft) => {
    if (writing && !(await askConfirm(`Carry on ${o.name}'s note?\nIt takes the place of what you have written in this note so far.`))) return;
    setBusy(o.user_id!);
    try {
      await takeOver(o);
      toast({ title: `${o.name}'s note is yours to finish`, description: "Add what you need, then sign it. The note will say who began it." });
    } catch (e: any) {
      toast({ title: "Could not carry it on", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {begunBy && <p className="text-xs text-muted-foreground" data-tour-id="soap-begun-by"><UserRoundPen className="mr-1 inline h-3.5 w-3.5" />Begun by {begunBy}. You finish and sign it.</p>}
      {readable.map((o) => {
        const s = draftToSections(o.draft);
        const isOpen = open === o.user_id;
        const lines: [string, string | undefined][] = [["Complaint", s.chief_complaint], ["History", s.hpc], ["Examination", [s.general, s.systemic].filter(Boolean).join("\n") || undefined],
          ["Diagnosis", s.diagnoses?.map((d: any) => d.description || d.icd_code).join(", ")], ["Assessment", s.assessment], ["Plan", s.plan]];
        return (
          <div key={o.user_id} className="rounded-md border border-sky-500/40 bg-sky-500/5 p-2.5 text-xs" data-tour-id="soap-colleague-note">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="inline-flex min-w-0 flex-1 items-center gap-1 text-left font-medium text-sky-900 dark:text-sky-200" onClick={() => setOpen(isOpen ? null : o.user_id!)}>
                {isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
                <span>{o.name} began a note on this visit, not signed yet (saved {when(o.saved_at)}){s.chief_complaint ? `: ${s.chief_complaint}` : ""}</span>
              </button>
              <Button size="sm" className="h-7 gap-1 text-xs" disabled={!!busy} onClick={() => void carryOn(o)} data-tour-id="soap-carry-on-colleague">
                {busy === o.user_id ? <Loader2 className="h-3 w-3 animate-spin" /> : <UserRoundPen className="h-3 w-3" />} Carry on this note
              </Button>
            </div>
            {isOpen && (
              <dl className="mt-2 grid gap-1 border-t pt-2">
                {lines.filter(([, v]) => v).map(([k, v]) => <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-2"><dt className="text-muted-foreground">{k}</dt><dd className="whitespace-pre-wrap">{v}</dd></div>)}
                {(o.draft?.plan?.orders ?? []).length > 0 && <div className="grid grid-cols-[6.5rem_1fr] gap-2"><dt className="text-muted-foreground">Orders</dt><dd>{o.draft.plan.orders.map((x: any) => `${x.label}${x.sent ? " (sent)" : ""}`).join(", ")}</dd></div>}
              </dl>
            )}
          </div>
        );
      })}
      {named.length > 0 && <p className="text-xs text-muted-foreground">{named.map((o) => o.name).join(" and ")} also {named.length === 1 ? "has" : "have"} a note on this visit, not signed yet.</p>}
    </>
  );
}
