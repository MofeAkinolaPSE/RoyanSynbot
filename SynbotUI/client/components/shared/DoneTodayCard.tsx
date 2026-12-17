import { Mrn } from "@/components/shared/Mrn";
import type { ReactNode } from "react";
import { CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/** Midnight today (this computer's clock - Lagos at Royan). Every "done" list starts empty each morning. */
export function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export const doneToday = (iso?: string | null) => !!iso && new Date(iso) >= startOfToday();

export type DoneRow = { id: string | number; patient: string; mrn?: string; what: string; by?: string; at?: string | null;
  /** every item of the visit (one row per visit) */ ids?: Array<string | number> };

/**
 * The bottom half of every department queue, the same as Queue & Flow's "Recently discharged": whatever was
 * finished today leaves the main list and shows here; tomorrow the list starts clean. Unfinished work is never
 * moved here - it stays on the main list, whatever day it was ordered.
 */
export function DoneTodayCard({ title, rows, whatLabel = "Service", byLabel, onOpen, actions }: {
  title: string; rows: DoneRow[]; whatLabel?: string; byLabel?: string; onOpen?: (id: DoneRow["id"]) => void;
  /** buttons on each row (e.g. View report / View images); clicks on them do not open the row */
  actions?: (r: DoneRow) => ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <CheckCircle2 className="h-4 w-4 text-green-600" /> {title} ({rows.length})
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-foreground/70">Nothing finished yet today.</p>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Patient</TableHead><TableHead>{whatLabel}</TableHead>{byLabel && <TableHead>{byLabel}</TableHead>}<TableHead>Finished</TableHead>{actions && <TableHead />}
            </TableRow></TableHeader>
            <TableBody>{rows.map((r) => (
              <TableRow key={r.id} className={onOpen ? "cursor-pointer hover:bg-muted/30" : undefined} onClick={() => onOpen?.(r.id)}>
                <TableCell><div className="text-sm font-medium">{r.patient}</div>{r.mrn && <div className="font-mono text-xs text-foreground/70"><Mrn v={r.mrn} /></div>}</TableCell>
                <TableCell className="text-sm">{r.what}</TableCell>
                {byLabel && <TableCell className="text-sm">{r.by ?? "—"}</TableCell>}
                <TableCell className="text-sm">{r.at ? new Date(r.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—"}</TableCell>
                {actions && <TableCell className="text-right" onClick={(e) => e.stopPropagation()}><div className="flex flex-wrap justify-end gap-1.5">{actions(r)}</div></TableCell>}
              </TableRow>
            ))}</TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * One done-today row per patient visit (walkthrough, 9 Dec 2026): a patient's 2 drugs / 3 tests stay one row after
 * they are finished, as they were on the queue. The row opens the visit's first item; its panel switches between them.
 */
export function doneByVisit(list: any[], what: (r: any) => string, at: (r: any) => string | null | undefined): DoneRow[] {
  const groups = new Map<string, any[]>();
  for (const r of list) {
    const k = r.encounter_id ? `e${r.encounter_id}` : `p${r.patient_id}-${String(at(r) ?? "").slice(0, 10)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  return Array.from(groups.values()).map((g) => {
    const first = g[0];
    const latest = g.map(at).filter(Boolean).sort().pop() ?? null;
    return {
      id: first.id,
      ids: g.map((r) => r.id),
      patient: first.patient_name ?? `Patient ${first.patient_id}`,
      mrn: first.patient_mrn,
      what: g.length === 1 ? what(first) : `${g.length} items: ` + g.map((r, i) => `${i + 1}. ${what(r)}`).join("  ·  "),
      at: latest,
    };
  });
}
