import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TemplateEditor } from "@/components/lab/TemplateEditor";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const brief = (l: any) => l.options?.length
  ? `${l.name} (${l.options.slice(0, 3).join(" / ")}${l.options.length > 3 ? " ..." : ""})`
  : [l.name, l.reference_range, l.unit].filter(Boolean).join(" ");

/** Every test with the lines its result form opens with; click one to change its units, ranges or answers. */
export function ResultTemplatesTab() {
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"all" | "check" | "saved">("all");
  const [open, setOpen] = useState<any | null>(null);
  const { data, isLoading, error } = useQuery<any>({ queryKey: ["lab-templates-overview"], queryFn: () => api.hospital.lab.templatesOverview(), staleTime: 60_000 });
  const s = search.trim().toLowerCase();
  const rows = ((data?.tests ?? []) as any[]).filter((t) =>
    (show === "all" || (show === "check" ? t.check : t.saved_at)) &&
    (!s || t.name.toLowerCase().includes(s) || t.lines.some((l: any) => String(l.name).toLowerCase().includes(s))));
  const chips: [typeof show, string, number | undefined][] = [["all", "All tests", data?.tests?.length], ["check", "To check", data?.to_check], ["saved", "Changed by the lab", data?.saved]];

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">What each test's result form opens with. Click a test to change its units, normal ranges or the answers to choose from.</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input className="h-9 pl-8 text-sm" placeholder="Search a test or a line" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {chips.map(([k, label, count]) => (
          <button key={k} type="button" onClick={() => setShow(k)} aria-pressed={show === k}
            className={cn("rounded-full border px-3 py-1 text-xs", show === k ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
            {label}{count != null ? ` (${count})` : ""}
          </button>
        ))}
      </div>
      <Card><CardContent className="p-0">
        {isLoading ? <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Reading every test's lines...</div>
          : error ? <p className="py-10 text-center text-sm text-destructive">Could not load the templates.</p>
          : (
            <Table>
              <TableHeader><TableRow><TableHead className="w-[30%]">Test</TableHead><TableHead>Lines</TableHead><TableHead className="w-[170px]" /></TableRow></TableHeader>
              <TableBody>
                {rows.length === 0 && <TableRow><TableCell colSpan={3} className="py-10 text-center text-muted-foreground">No tests match.</TableCell></TableRow>}
                {rows.map((t) => (
                  <TableRow key={t.id} className="cursor-pointer" onClick={() => setOpen(t)}>
                    <TableCell className="align-top text-sm font-medium">
                      <button type="button" className="text-left hover:underline" onClick={() => setOpen(t)}>{t.name}</button>
                    </TableCell>
                    <TableCell className="align-top text-xs text-muted-foreground">
                      {t.lines.length === 0 ? "No lines yet" : t.lines.slice(0, 6).map(brief).join("; ")}
                      {t.lines.length > 6 && `; and ${t.lines.length - 6} more`}
                    </TableCell>
                    <TableCell className="align-top">
                      {t.check && <Badge variant="outline" className="gap-1 border-amber-500/50 text-amber-700 dark:text-amber-400"><AlertTriangle className="h-3 w-3" /> Please check</Badge>}
                      {t.saved_at && <span className="text-xs text-muted-foreground">Set by {t.saved_by ?? "the lab"}</span>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </CardContent></Card>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader><DialogTitle>{open?.name}</DialogTitle><DialogDescription>The lines this test's result form opens with and prints on the report.</DialogDescription></DialogHeader>
          {open && <TemplateEditor testName={open.name} catalogId={open.id} onSaved={() => setOpen(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
