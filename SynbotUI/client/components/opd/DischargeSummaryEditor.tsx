/**
 * Item 4.4: the discharge summary box, used by every discharge dialog (OPD queue, doctor's panel, specialist clinics,
 * patient profile, ward bed).
 *
 * The summary is already written when the box opens (client, 17 Dec 2026): complaint, diagnoses, findings, vitals, every
 * result, procedures, ward stay, medicines, condition at discharge and the follow-up booked. The doctor reads it, changes
 * what they want and discharges. Results not back yet are listed, because discharge should normally wait for them.
 */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RichTextEditor } from "@/components/shared/RichTextEditor";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const GAP = /\[(?:to complete|condition at discharge|follow-up)[^\]]*\]/i;

/** True while a [to complete] gap from an older draft is still in the text: callers disable their Discharge button. */
export const summaryUnfinished = (text: string) => GAP.test(text);

export function DischargeSummaryEditor({ encounterId, value, onChange, required = true, rows = 10, label = "Discharge summary", disposition }: {
  encounterId: string | number | null | undefined;
  value: string;
  onChange: (text: string) => void;
  required?: boolean;
  rows?: number;
  label?: string;
  /** Where the patient is going (home, refer, admit, deceased): the condition at discharge says so. */
  disposition?: string;
}) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<string[] | null>(null);

  const written = useRef("");      // the last text put in by the system: replaced freely until somebody changes it
  const draft = async (byItself = false) => {
    if (!encounterId) return;
    if (!byItself && value.trim() && value !== written.current && !window.confirm("Replace what is in the box with the summary from this visit?")) return;
    setLoading(true);
    try {
      const d = await api.hospital.queue.dischargeDraft(encounterId, disposition);
      const text = byItself && !written.current && d.existing?.trim() ? d.existing : d.text;
      written.current = text;
      onChange(text);
      setPending(d.pending ?? []);
    } catch (e: any) {
      toast({ title: "Could not draft the summary", description: e?.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  // Written as the box opens, and again when the disposition changes, unless the doctor has already typed in it.
  useEffect(() => {
    if (encounterId && (!value.trim() || value === written.current)) void draft(true);
  }, [encounterId, disposition]); // eslint-disable-line react-hooks/exhaustive-deps

  const gaps = summaryUnfinished(value);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>{label} {required && <span className="text-red-500">*</span>}</Label>
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={!encounterId || loading} onClick={() => void draft()}
          title="Write the summary again from this visit's notes, results, procedures and medicines">
          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} Write it again
        </Button>
      </div>
      {/* Word-style formatting (bold, lists, alignment...): plain text until something is formatted (lib/rich-text) */}
      <RichTextEditor minRows={rows} value={value} onChange={onChange} className="font-mono text-xs leading-relaxed"
        placeholder="Writing the summary from this visit…" />
      {pending && pending.length > 0 && (
        <p className="flex items-start gap-1.5 rounded bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Not back yet: {pending.join(", ")}. Discharge normally waits for every result requested; if you go ahead, the summary says they are awaited.</span>
        </p>
      )}
      {gaps && <p className="text-xs text-red-600">Fill in the [to complete] parts or delete them.</p>}
    </div>
  );
}
