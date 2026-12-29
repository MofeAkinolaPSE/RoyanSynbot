import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClipboardList, Loader2, X } from "lucide-react";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { api, type VisitPurpose } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { brand } from "@/lib/identity";

type Flag = "charge_registration" | "charge_consultation" | "needs_specialty" | "is_active";

const FLAGS: { key: Flag; label: string; help: string }[] = [
  { key: "charge_registration", label: "New patients pay registration", help: "Charge the new-patient registration fee on this kind of visit" },
  { key: "charge_consultation", label: "Consultation fee", help: "Charge the doctor's / specialty's consultation fee" },
  { key: "needs_specialty", label: "Pick a specialist clinic", help: "The front desk must choose the specialty, so its own fee applies" },
  { key: "is_active", label: "Offered at the desk", help: "Switch a visit type off to hide it from the front desk" },
];

/**
 * Visit types (items 2.2 / 2.3): what the front desk bills for each kind of visit. Finance switches the rules here,
 * e.g. whether a new patient pays registration on a dressing visit, without a code change.
 */
export function VisitTypeRules() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({ queryKey: ["visit-purposes-all"], queryFn: () => api.hospital.billing.visitPurposesAll() });
  const save = useMutation({
    mutationFn: ({ code, patch }: { code: string; patch: Partial<Record<Flag, boolean>> & { desk_service_ids?: number[] } }) => api.hospital.billing.saveVisitPurpose(code, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["visit-purposes-all"] });
      void qc.invalidateQueries({ queryKey: ["visit-purposes"] });
      toast({ title: "Visit type saved" });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const rows: VisitPurpose[] = data?.purposes ?? [];

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <ClipboardList className="h-4 w-4" /> Visit types and what the front desk charges
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          The front desk picks what the patient came for; these rules decide the bill. Vaccines, dressings, procedures and
          tests are priced from the service list, the lab list and the scan list. Emergency and admitted patients are never held for payment.
        </p>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Visit type</TableHead>
                <TableHead>Also billed</TableHead>
                {FLAGS.map((f) => <TableHead key={f.key} className="text-center text-xs" title={f.help}>{f.label}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => (
                <TableRow key={p.code} className={p.is_active === false ? "opacity-60" : undefined}>
                  <TableCell>
                    <p className="text-sm font-medium">{p.label}</p>
                    {p.description && <p className="text-xs text-muted-foreground">{p.description}</p>}
                  </TableCell>
                  <TableCell className="text-xs">
                    {p.code === "lab" ? <Badge variant="outline">Tests added by the lab</Badge>
                      : p.code === "scan" ? <Badge variant="outline">{brand("Scans added by ScanCare (own bill)")}</Badge>
                      : p.desk_service_ids?.length ? <DeskList p={p} busy={save.isPending}
                          onSave={(ids) => save.mutate({ code: p.code, patch: { desk_service_ids: ids } })} />
                      : (p as any).initial_service ? <Badge variant="outline">Booking fee, then follow-ups</Badge>
                      : (p.service_count ?? 0) > 0 ? <Badge variant="outline">Added by the nurse ({p.service_count} items)</Badge>
                      : <span className="text-muted-foreground">-</span>}
                  </TableCell>
                  {FLAGS.map((f) => (
                    <TableCell key={f.key} className="text-center">
                      <input
                        type="checkbox"
                        title={f.help}
                        checked={!!p[f.key]}
                        disabled={save.isPending || (p.code === "consultation" && f.key === "is_active")}
                        onChange={(e) => save.mutate({ code: p.code, patch: { [f.key]: e.target.checked } })}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** The short list the front desk picks from for this visit type (Procedure: circumcision, wound dressing...). */
function DeskList({ p, busy, onSave }: { p: VisitPurpose; busy: boolean; onSave: (ids: number[]) => void }) {
  const items = p.desk_services ?? [];
  const ids = items.map((s) => Number(s.id));
  return (
    <div className="min-w-[16rem] space-y-1">
      <p className="text-muted-foreground">The front desk picks from:</p>
      <div className="flex flex-wrap gap-1">
        {items.map((s) => (
          <Badge key={s.id} variant="outline" className="gap-1 font-normal">
            {s.name} · {Number(s.base_price) ? `₦${Number(s.base_price).toLocaleString()}` : "no price"}
            <button type="button" disabled={busy || ids.length <= 1} title={ids.length <= 1 ? "Keep at least one" : "Remove from the desk list"}
              onClick={() => onSave(ids.filter((x) => x !== Number(s.id)))}><X className="h-3 w-3" /></button>
          </Badge>
        ))}
      </div>
      <CatalogCombobox
        value=""
        onChange={() => undefined}
        onSelect={(o) => { if (!ids.includes(Number(o.id))) onSave([...ids, Number(o.id)]); }}
        queryKey="desk-list-services"
        fetcher={(q) => api.hospital.coverage.services({ q, limit: 20 })}
        mapResults={(d) => (d?.services ?? []).filter((s: any) => s.category !== "imaging").map((s: any) => ({
          id: s.id, label: s.name, sublabel: s.base_price ? `₦${Number(s.base_price).toLocaleString()}` : "not priced",
        }))}
        placeholder="Add a procedure from the price list…"
        className="h-7 text-xs"
        disabled={busy}
      />
    </div>
  );
}
