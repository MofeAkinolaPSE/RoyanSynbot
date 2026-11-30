import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2, Pencil, Plus, Search, Trash2 } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { templateTextsToSections, type AppliedSections } from "@/lib/soap-format";
import { NoteTemplateEditor } from "./NoteTemplateEditor";

const RECENT_KEY = "synbot_recent_whole_templates";
const RECENT_MAX = 6;

function readRecent(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]") as string[];
  } catch {
    return [];
  }
}
function pushRecent(id: string) {
  try {
    const next = [id, ...readRecent().filter((x) => x !== id)].slice(0, RECENT_MAX);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* private mode — recents are a convenience */
  }
}

const SECTION_ROWS: [keyof AppliedSections, string][] = [
  ["chief_complaint", "S · Chief complaint"],
  ["hpc", "S · History"],
  ["ros", "S · Review of systems"],
  ["general", "O · Examination"],
  ["assessment", "A · Assessment"],
  ["plan", "P · Plan"],
];

/**
 * Pick ONE template and drop its whole content across S/O/A/P at once — the
 * client's headline ask: "I click on it, it copies all the content of the
 * template... broken into subjective, objective, assessment, plan... into the
 * new note, then I can edit and save."
 *
 * Distinct from SoapTemplateButton, which inserts a single section's phrases.
 * Here the doctor searches by name, previews the full note, and applies it in
 * one click. Templates are global (personal/shared/system), so the same list
 * serves the outpatient and inpatient note workspaces.
 */
export function WholeTemplatePicker({
  open,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onApply: (sections: AppliedSections) => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editor, setEditor] = useState<null | { id?: string; name?: string; shared?: boolean }>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!open) {
      setSearch("");
      setActiveId(null);
    }
  }, [open]);

  const { data: tplData, isLoading: loadingTemplates } = useQuery({
    queryKey: ["whole-note-templates"],
    queryFn: () => api.hospital.clinical.listNoteTemplates(),
    enabled: open,
    staleTime: 300_000,
  });

  const templates: any[] = useMemo(() => {
    const rows: any[] = tplData?.templates ?? [];
    const recent = readRecent();
    const q = search.trim().toLowerCase();
    return rows
      .filter((t) => !q || `${t.name} ${t.category ?? ""}`.toLowerCase().includes(q))
      .map((t) => ({ ...t, _recent: recent.indexOf(String(t.id)) }))
      .sort((a, b) => {
        const aR = a._recent === -1 ? 999 : a._recent;
        const bR = b._recent === -1 ? 999 : b._recent;
        if (aR !== bR) return aR - bR;
        if (!!a.is_mine !== !!b.is_mine) return a.is_mine ? -1 : 1;
        return String(a.name).localeCompare(String(b.name));
      });
  }, [tplData, search]);

  const active = templates.find((t) => String(t.id) === activeId);

  const { data: textData, isLoading: loadingTexts } = useQuery({
    queryKey: ["whole-note-template-texts", activeId],
    queryFn: () => api.hospital.clinical.listNoteTemplateTexts(activeId!),
    enabled: open && !!activeId,
    staleTime: 300_000,
  });

  const sections = useMemo(
    () => templateTextsToSections(textData?.texts),
    [textData],
  );
  const hasContent = SECTION_ROWS.some(([k]) => sections[k]);

  const remove = useMutation({
    mutationFn: () => api.hospital.clinical.deleteNoteTemplate(activeId!),
    onSuccess: () => {
      toast({ title: "Template deleted", description: active?.name });
      setActiveId(null);
      queryClient.invalidateQueries({ queryKey: ["whole-note-templates"] });
      queryClient.invalidateQueries({ queryKey: ["note-templates"] });
    },
    onError: (err: any) =>
      toast({ title: "Could not delete the template", description: err?.message, variant: "destructive" }),
  });

  const apply = () => {
    if (!active || !hasContent) return;
    pushRecent(String(active.id));
    onApply(sections);
    const n = SECTION_ROWS.filter(([k]) => sections[k]).length;
    toast({ title: "Template applied", description: `${active.name}: filled ${n} section${n === 1 ? "" : "s"}. Edit and sign as usual.` });
    onOpenChange(false);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>Insert full template</DialogTitle>
            <DialogDescription>
              Search a template and apply it — its subjective, objective, assessment and plan are copied into this note
              in one step. Nothing you have already written is removed; the template is added to it.
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates by name…"
              className="pl-8"
            />
          </div>

          <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-2">
            {/* Template list */}
            <ScrollArea className="h-56 rounded-md border sm:h-auto">
              {loadingTemplates ? (
                <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
              ) : templates.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">
                  {search ? "No template matches that." : "No templates yet. Create one with New template."}
                </p>
              ) : (
                <ul className="divide-y">
                  {templates.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        onClick={() => setActiveId(String(t.id))}
                        className={cn(
                          "flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm hover:bg-muted",
                          String(t.id) === activeId && "bg-muted",
                        )}
                      >
                        <span className="flex w-full items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
                          {t.is_mine ? (
                            <Badge variant="outline" className="shrink-0 text-xs">Yours</Badge>
                          ) : t.scope === "personal" ? (
                            <Badge variant="outline" className="shrink-0 text-xs">shared</Badge>
                          ) : null}
                        </span>
                        {t.category && <span className="pl-5 text-xs text-muted-foreground">{t.category}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </ScrollArea>

            {/* Preview */}
            <div className="flex min-h-0 flex-col rounded-md border">
              {!active ? (
                <p className="m-auto p-4 text-center text-sm text-muted-foreground">
                  Select a template to preview its full note.
                </p>
              ) : loadingTexts ? (
                <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading template…
                </div>
              ) : (
                <ScrollArea className="h-56 sm:h-auto sm:flex-1">
                  <div className="space-y-2 p-3">
                    {hasContent ? (
                      SECTION_ROWS.filter(([k]) => sections[k]).map(([k, label]) => (
                        <div key={k}>
                          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
                          <p className="whitespace-pre-wrap text-sm">{sections[k] as string}</p>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-muted-foreground">This template has no content.</p>
                    )}
                  </div>
                </ScrollArea>
              )}
            </div>
          </div>

          <DialogFooter className="flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => setEditor({})}>
                <Plus className="h-3.5 w-3.5" /> New template
              </Button>
              {active?.is_mine && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="gap-1"
                    onClick={() => setEditor({ id: String(active.id), name: active.name, shared: !!active.is_shared })}
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="gap-1 text-destructive hover:text-destructive"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </Button>
                </>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="button" disabled={!active || !hasContent} onClick={apply}>
                Apply template
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <NoteTemplateEditor
        open={!!editor}
        onOpenChange={(v) => !v && setEditor(null)}
        templateId={editor?.id ?? null}
        initialName={editor?.name}
        initialShared={editor?.shared}
        initialSection="subjective"
        onSaved={(id) => {
          queryClient.invalidateQueries({ queryKey: ["whole-note-templates"] });
          if (id) setActiveId(id);
        }}
      />

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{active?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              It disappears from your template list{active?.is_shared ? " and from other doctors' lists" : ""}. Notes
              already written with it are not changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
