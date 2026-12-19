import { Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Several orders written before they are sent (client, 17 Dec 2026): each one added sits here, and they all go together
 * with one press. `lines` are what the doctor reads; taking one off does not touch the others; editing one puts it back in the form.
 */
export function OrderLines({ title, lines, onRemove, onEdit }: { title: string; lines: string[]; onRemove: (i: number) => void; onEdit?: (i: number) => void }) {
  if (!lines.length) return null;
  return (
    <div className="rounded-md border border-primary/30 bg-primary/5 p-2">
      <p className="px-1 pb-1 text-xs font-medium">{title} ({lines.length}), not sent yet</p>
      <ul className="space-y-1">
        {lines.map((l, i) => (
          <li key={`${i}${l}`} className="flex items-center gap-2 rounded bg-background px-2 py-1 text-sm">
            <span className="min-w-0 flex-1 break-words">{l}</span>
            {onEdit && <button type="button" aria-label={`Edit ${l}`} onClick={() => onEdit(i)} className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><Pencil className="h-3.5 w-3.5" /></button>}
            <button type="button" aria-label={`Remove ${l}`} onClick={() => onRemove(i)} className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"><X className="h-3.5 w-3.5" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AddAnother({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return <Button type="button" size="sm" variant="outline" className="w-full gap-1.5" disabled={disabled} onClick={onClick}><Plus className="h-3.5 w-3.5" /> {label}</Button>;
}

/** Sends them one after the other. What could not be sent comes back, so it stays on the list with the reason. */
export async function sendEach<T>(items: T[], send: (item: T) => Promise<any>): Promise<{ sent: any[]; failed: T[]; reasons: string[] }> {
  const sent: any[] = [], failed: T[] = [], reasons: string[] = [];
  for (const item of items) {
    try {
      const r = await send(item);
      if (r === null) failed.push(item); else sent.push(r);   // null = the person said no to this one
    } catch (e: any) {
      failed.push(item);
      reasons.push(e?.message ?? "Not sent");
    }
  }
  return { sent, failed, reasons };
}

/** The server found the same medicine prescribed lately: ask, and send it again only when the prescriber says so. */
export async function prescribeAsking(send: (override: boolean) => Promise<any>): Promise<any> {
  const r = await send(false);
  if (!r?.duplicate_alert) return r;
  return window.confirm(`${r.message}\n\nPrescribe it anyway?`) ? send(true) : null;
}
