/**
 * Vaccine prices, kept by the immunisation team (client follow-up on 3.1).
 *
 * Every vaccine on the schedule, what it is billed as and its price. A vaccine with no price is recorded but not
 * charged, so those are listed first. Setting a price changes the price-list item for every patient from now on
 * (bills already raised keep theirs); a vaccine with no item gets one. "Bill as" links it to an existing item instead.
 * Every change is logged with the old and new price and who made it.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, Syringe } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

const naira = (n?: number | null) => (n ? `₦${Number(n).toLocaleString()}` : "No price");

export function VaccinePrices({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["vaccine-prices"], queryFn: () => api.hospital.mch.vaccinePrices() });
  const rows: any[] = q.data?.vaccines ?? [];
  const unpriced = q.data?.unpriced ?? 0;
  const canEdit = !!q.data?.can_edit;
  const [open, setOpen] = useState(defaultOpen);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [linking, setLinking] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (v: { name: string; price?: number; service_id?: number }) =>
      api.hospital.mch.setVaccinePrice(v.name, { price: v.price, service_id: v.service_id }),
    onSuccess: (r: any) => {
      toast({ title: `${r.vaccine_name}: ${naira(r.price)}`, description: r.created_item ? `New price item "${r.service_name}"` : `Billed as ${r.service_name}` });
      setDraft((d) => { const n = { ...d }; delete n[r.vaccine_name]; return n; });
      setLinking(null);
      void qc.invalidateQueries({ queryKey: ["vaccine-prices"] });
      void qc.invalidateQueries({ queryKey: ["vaccine-billing"] });
    },
    onError: (e: any) => toast({ title: "Price not saved", description: e?.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 pb-2 cursor-pointer" onClick={() => setOpen((o) => !o)}>
        <Syringe className="h-4 w-4 text-primary" />
        <CardTitle className="text-sm">Vaccine prices</CardTitle>
        {unpriced > 0 && (
          <Badge variant="outline" className="gap-1 border-amber-400 text-xs text-amber-700">
            <AlertTriangle className="h-3 w-3" />{unpriced} not priced - recorded but not charged
          </Badge>
        )}
        <span className="ml-auto text-muted-foreground">{open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</span>
      </CardHeader>
      {open && (
        <CardContent className="space-y-1.5 pt-0">
          {q.isLoading && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading…</p>}
          {!canEdit && !q.isLoading && <p className="text-xs text-muted-foreground">Ask finance or the immunisation lead to change a price.</p>}
          {rows.map((r) => {
            const d = draft[r.vaccine_name];
            const changed = d !== undefined && d !== "" && Number(d) !== Number(r.price ?? 0);
            return (
              <div key={r.vaccine_name} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-1.5 ${r.unpriced ? "border-amber-300 bg-amber-50/40" : ""}`}>
                <div className="min-w-[11rem]">
                  <p className="text-sm font-medium">{r.vaccine_name}</p>
                  <p className="text-xs text-muted-foreground">{r.service_name ? `Billed as ${r.service_name}` : "No price-list item yet"}</p>
                </div>
                <span className={`text-sm ${r.unpriced ? "text-amber-700" : ""}`}>{naira(r.price)}</span>
                {r.last_change && (
                  <span className="text-xs text-muted-foreground">
                    last changed {new Date(r.last_change.changed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} by {r.last_change.changed_by}
                  </span>
                )}
                {canEdit && (
                  <div className="ml-auto flex items-center gap-1.5">
                    {linking === r.vaccine_name ? (
                      <div className="w-72">
                        <CatalogCombobox
                          value=""
                          onChange={() => undefined}
                          onSelect={(o) => save.mutate({ name: r.vaccine_name, service_id: Number(o.id) })}
                          queryKey="vaccine-price-link"
                          fetcher={(s) => api.hospital.coverage.services({ q: s, limit: 20 })}
                          mapResults={(x) => (x?.services ?? []).map((s: any) => ({
                            id: s.id, label: s.name, sublabel: s.base_price ? `₦${Number(s.base_price).toLocaleString()}` : "not priced",
                          }))}
                          placeholder="Search the price list…"
                          className="h-7 text-xs"
                        />
                      </div>
                    ) : (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setLinking(r.vaccine_name)}>Bill as…</Button>
                    )}
                    <Input type="number" min={0} step={500} className="h-7 w-28 text-xs" placeholder="New price ₦"
                      value={d ?? ""} onChange={(e) => setDraft((x) => ({ ...x, [r.vaccine_name]: e.target.value }))} />
                    <Button size="sm" className="h-7 text-xs" disabled={!changed || save.isPending}
                      onClick={() => save.mutate({ name: r.vaccine_name, price: Number(d) })}>
                      {r.service_id ? "Save" : "Set price"}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          <p className="pt-1 text-xs text-muted-foreground">
            A new price applies to doses recorded from now on; bills already raised keep their price. Every change is logged.
          </p>
        </CardContent>
      )}
    </Card>
  );
}
