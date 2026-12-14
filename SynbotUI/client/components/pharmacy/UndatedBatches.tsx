import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEditBatch } from "@/components/pharmacy/BatchEditDialog";

/** Batches on the shelf with no expiry date: read the date off the pack, type it, Save. The batch then leaves this list. */
export function UndatedBatches({ rows, canEdit, onOpen }: { rows: any[]; canEdit: boolean; onOpen: (formularyId: number) => void }) {
  const [q, setQ] = useState("");
  const [dates, setDates] = useState<Record<number, string>>({});
  const edit = useEditBatch();
  const find = q.trim().toLowerCase();
  const shown = rows.filter((r) => !find || `${r.drug_name} ${r.batch_number}`.toLowerCase().includes(find));
  return (
    <div className="space-y-2">
      <Input className="max-w-sm bg-card" placeholder="Find a drug or batch" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead className="text-right">On hand</TableHead>
              {canEdit && <TableHead className="w-[290px]">Expiry date on the pack</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => {
              const value = dates[r.id] ?? "";
              const save = () => { if (value) edit.mutate({ id: r.id, patch: { expiry_date: value } }); };
              return (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => onOpen(r.formulary_id)}>
                  <TableCell className="text-sm font-medium">{r.drug_name ?? `Drug ${r.formulary_id}`}</TableCell>
                  <TableCell className="font-mono text-xs">{r.batch_number}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{Number(r.quantity_on_hand).toLocaleString()}</TableCell>
                  {canEdit && (
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-2">
                        <Input type="date" aria-label={`Expiry date of ${r.drug_name}`} className="w-44" value={value}
                          onChange={(e) => setDates((d) => ({ ...d, [r.id]: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
                        <Button size="sm" disabled={!value || (edit.isPending && edit.variables?.id === r.id)} onClick={save}>Save</Button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {shown.length === 0 && <p className="text-sm text-muted-foreground">No match.</p>}
    </div>
  );
}
