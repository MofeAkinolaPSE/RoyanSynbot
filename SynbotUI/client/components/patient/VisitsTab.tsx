import { useState } from "react";
import { BookOpen, Loader2, Printer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { printNotes } from "@/lib/note-text";
import { encounterStatusColor } from "@/lib/encounter-status";
import { usePastVisits } from "@/components/opd/PastVisits";

const fmt = (v?: string | null) =>
  v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

/** Every visit the patient has made, each opening straight into its Encounter Story. */
export function VisitsTab({ patientId, mrn, onOpenStory }: {
  patientId?: number | string; mrn?: string; onOpenStory: (encounterId: number) => void;
}) {
  const { visits, loading } = usePastVisits(patientId);
  const [limit, setLimit] = useState(25);

  if (loading) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (visits.length === 0) return <p className="rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">No visits on record.</p>;

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {visits.length} visit{visits.length === 1 ? "" : "s"}, newest first. Open a visit's <b>Story</b> for everything that happened on it, in order.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Date</TableHead>
            <TableHead>Visit</TableHead>
            <TableHead>Complaint</TableHead>
            <TableHead>Doctor</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Notes</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {visits.slice(0, limit).map((v: any) => (
            <TableRow key={v.id} className="cursor-pointer" onClick={() => onOpenStory(Number(v.id))}>
              <TableCell className="whitespace-nowrap text-xs tabular-nums">{fmt(v.created_at)}</TableCell>
              <TableCell className="text-xs capitalize">
                {[v.encounter_type, v.department].filter(Boolean).join(" · ") || "—"}
                {v.is_migrated && <Badge variant="outline" className="ml-1.5 h-4 px-1 text-[10px] normal-case">before go-live</Badge>}
              </TableCell>
              <TableCell className="max-w-[260px] text-xs">{v.chief_complaint || <span className="text-muted-foreground">—</span>}</TableCell>
              <TableCell className="text-xs">{v.consulting_doctor || <span className="text-muted-foreground">—</span>}</TableCell>
              <TableCell>
                <Badge variant="outline" className={cn("text-xs capitalize", encounterStatusColor(v.status))}>{String(v.status ?? "—").replace(/_/g, " ")}</Badge>
              </TableCell>
              <TableCell className="text-right text-xs tabular-nums">{v.notes.length || "—"}</TableCell>
              <TableCell className="w-[1%] text-right" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-end gap-1">
                  <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => onOpenStory(Number(v.id))}>
                    <BookOpen className="h-3.5 w-3.5" /> Story
                  </Button>
                  {mrn && v.notes.length > 0 && (
                    <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" title="Print this visit's notes"
                      onClick={() => printNotes(mrn, { encounter: v.id })}>
                      <Printer className="h-3.5 w-3.5" /> Notes
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {visits.length > limit && (
        <Button variant="ghost" size="sm" className="w-full" onClick={() => setLimit((l) => l + 50)}>Show older visits ({visits.length - limit} more)</Button>
      )}
    </div>
  );
}
