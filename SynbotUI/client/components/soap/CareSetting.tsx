/** Inpatient or outpatient, on every note and above every place a note is written (management, 19 Dec 2026). */
import { BedDouble, Footprints } from "lucide-react";
import { cn } from "@/lib/utils";
import { isInpatientNote } from "@/lib/note-text";

export function SettingTag({ note, className }: { note: any; className?: string }) {
  if (!note?.care_setting) return null;
  const inside = isInpatientNote(note);
  return (
    <span className={cn("inline-block whitespace-nowrap rounded border px-1.5 text-[11px] font-semibold leading-5",
      inside ? "border-indigo-500/50 bg-indigo-500/10 text-indigo-800 dark:text-indigo-300" : "border-teal-600/40 bg-teal-500/10 text-teal-800 dark:text-teal-300", className)}>
      {inside ? "Inpatient" : "Outpatient"}
    </span>
  );
}

/** Above the form: what the note will be kept as. */
export function WritingFor({ inpatient, where }: { inpatient: boolean; where?: string | null }) {
  const Icon = inpatient ? BedDouble : Footprints;
  return (
    <p data-tour-id="note-setting" className={cn("flex items-start gap-2 rounded-md border-l-4 px-3 py-1.5 text-sm",
      inpatient ? "border-l-indigo-500 bg-indigo-500/10" : "border-l-teal-600 bg-teal-500/10")}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <span><b>{inpatient ? "Inpatient note" : "Outpatient note"}</b>{where ? ` · ${where}` : ""}<span className="text-muted-foreground"> · kept with the patient's {inpatient ? "inpatient" : "outpatient"} notes</span></span>
    </p>
  );
}
