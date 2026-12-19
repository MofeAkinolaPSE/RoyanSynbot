import { ArrowDown, ChevronRight, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SectionState } from "@/lib/soap-gate";
import { SoapLetterBadge, SectionStatusBadge } from "./soap-shared";
import { HelpHint } from "@/components/help/HelpHint";

/**
 * Chrome for one SOAP section: letter badge, title, status, template-button
 * slot, and the lock treatment.
 *
 * A locked section is RENDERED, not hidden — greyed, non-collapsible, with its
 * blockedReason printed inline. Hiding future sections would read as a missing
 * feature; showing them disabled with "Add a chief complaint to continue"
 * teaches the sequence the MD insisted on.
 */
export function SoapSectionShell({
  letter,
  title,
  hint,
  state,
  templateSlot,
  summary,
  expanded,
  onToggle,
  onNext,
  onNextBox,
  onLeave,
  nextLabel,
  children,
}: {
  letter: string;
  title: string;
  hint?: string;
  state: SectionState;
  templateSlot?: React.ReactNode;
  summary?: React.ReactNode;
  expanded: boolean;
  onToggle: () => void;
  /** "Continue to <next section>" - shown once this section has what it needs; the doctor decides when to move on. */
  onNext?: () => void;
  /** Put the cursor in the section's next box (also Alt+Down). */
  onNextBox?: () => void;
  /** Fired when focus leaves this whole section; the node now focused (or null) drives a safe auto-advance. */
  onLeave?: (next: Node | null) => void;
  nextLabel?: string;
  children: React.ReactNode;
}) {
  const locked = state.status === "locked";
  const open = expanded && !locked;

  return (
    <div
      className={cn(
        "rounded-lg border transition-colors",
        locked ? "border-dashed bg-muted/30" : "bg-card",
        state.status === "active" && "border-blue-500/40",
      )}
      // Auto-advance only when focus genuinely leaves the section (a deliberate move-on), never while typing — the
      // earlier keystroke-based version collapsed the section after the first character.
      data-soap-section={letter.toLowerCase()}
      onBlur={onLeave ? (e) => { const next = e.relatedTarget as Node | null; if (!e.currentTarget.contains(next)) onLeave(next); } : undefined}
    >
      <div
        className={cn(
          "flex items-center gap-2 px-3 py-2",
          !locked && "cursor-pointer select-none",
        )}
        onClick={() => !locked && onToggle()}
        role={locked ? undefined : "button"}
        aria-expanded={open}
        aria-disabled={locked}
      >
        <SoapLetterBadge letter={letter} status={state.status} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn("text-sm font-medium", locked && "text-muted-foreground")}>{title}</span>
            {locked && <Lock className="h-3 w-3 text-muted-foreground" />}
            {locked && <HelpHint id="note-locked-section" />}
            <SectionStatusBadge status={state.status} />
          </div>
          {locked ? (
            // The whole point of rendering a locked section: say why.
            <p className="mt-0.5 text-xs text-muted-foreground">{state.blockedReason}</p>
          ) : !open && summary ? (
            <div className="mt-0.5 truncate text-xs text-muted-foreground">{summary}</div>
          ) : hint && open ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
          ) : null}
        </div>
        {!locked && templateSlot && (
          <div onClick={(e) => e.stopPropagation()} className="shrink-0">
            {templateSlot}
          </div>
        )}
      </div>

      {open && (
        <div className="space-y-3 border-t px-3 py-3">
          {children}
          <div className="flex justify-end gap-2">
            {/* the cursor stays in the note: pressing this must not count as leaving the box */}
            {onNextBox && <Button type="button" size="sm" variant="ghost" className="gap-1" title="Tab" onMouseDown={(e) => e.preventDefault()} onClick={onNextBox}>
              Next box <ArrowDown className="h-3.5 w-3.5" />
            </Button>}
            {onNext && state.status === "complete" && (
              <Button type="button" size="sm" variant="outline" className="gap-1" title="The ` key, above Tab" onClick={onNext}>
                Continue to {nextLabel} <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
