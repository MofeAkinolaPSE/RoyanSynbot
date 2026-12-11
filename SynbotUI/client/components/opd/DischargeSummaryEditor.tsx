/**
 * Item 4.4: the discharge summary box, used by every discharge dialog (OPD queue, doctor's panel, specialist clinics,
 * patient profile, ward bed).
 *
 * "It should come in both ways": "Draft from this visit" writes the summary out from the encounter - complaint,
 * diagnoses, findings, vitals, every result, procedures, ward stay, medicines - and the doctor edits it. Or they type
 * their own. The gaps the record cannot fill are left as [to complete]; the discharge is refused until they are
 * filled in. Results not back yet are listed, because discharge should normally wait for them.
 */
import { useState } from "react";
import { AlertTriangle, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RichTextEditor } from "@/components/shared/RichTextEditor";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const GAP = /\[(?:to complete|condition at discharge|follow-up)[^\]]*\]/i;

/** True while the drafted [to complete] gaps are still in the text: callers disable their Discharge button. */
export const summaryUnfinished = (text: string) => GAP.test(text);

export function DischargeSummaryEditor({ encounterId, value, onChange, required = true, rows = 10, label = "Discharge summary" }: {
  encounterId: string | number | null | undefined;
  value: string;
  onChange: (text: string) => void;
  required?: boolean;
  rows?: number;
  label?: string;
}) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<string[] | null>(null);

  const draft = async () => {
    if (!encounterId) return;
    if (value.trim() && !window.confirm("Replace what is in the box with a draft from this visit?")) return;
    setLoading(true);
    try {
      const d = await api.hospital.queue.dischargeDraft(encounterId);
      onChange(d.text);
      setPending(d.pending ?? []);
    } catch (e: any) {
      toast({ title: "Could not draft the summary", description: e?.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const gaps = summaryUnfinished(value);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>{label} {required && <span className="text-red-500">*</span>}</Label>
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={!encounterId || loading} onClick={draft}
          title="Write the summary out from this visit's notes, results, procedures and medicines; you can edit it after">
          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} Draft from this visit
        </Button>
      </div>
      {/* Word-style formatting (bold, lists, alignment...): plain text until something is formatted (lib/rich-text) */}
      <RichTextEditor minRows={rows} value={value} onChange={onChange} className="font-mono text-xs leading-relaxed"
        placeholder="Write the summary, or press 'Draft from this visit' and edit it: diagnosis, treatment, condition at discharge, follow-up…" />
      {pending && pending.length > 0 && (
        <p className="flex items-start gap-1.5 rounded bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Not back yet: {pending.join(", ")}. Discharge normally waits for every result requested; if you go ahead, the summary says they are awaited.</span>
        </p>
      )}
      {gaps && <p className="text-xs text-red-600">Fill in the [to complete] parts (condition at discharge, follow-up) or delete them.</p>}
    </div>
  );
}
