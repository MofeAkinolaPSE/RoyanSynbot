import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

const FORMS = ["tablet", "capsule", "syrup", "injection", "cream", "ointment", "drops", "inhaler", "patch", "suppository", "other"];
const UNITS = ["tablet", "capsule", "bottle", "vial", "ampoule", "bag", "tube", "sachet", "suppository", "inhaler", "pack", "unit"];

/**
 * Correct a drug's details (client, 11 Dec 2026: the system "as easily modifiable as possible in the right places"):
 * the names, strength, form, the unit it is sold and counted in (the price is per this unit), and whether it needs a
 * prescription or is controlled. Go-live read the form and unit from the drug's name; this is where the pharmacist
 * puts right what it got wrong.
 */
export function DrugDetailsDialog({ drug, open, onOpenChange, onSaved }: {
  drug: { id: number | string; generic_name?: string; brand_name?: string; strength?: string; form?: string; unit?: string;
          requires_prescription?: boolean; is_controlled?: boolean } | null;
  open: boolean; onOpenChange: (o: boolean) => void; onSaved?: () => void;
}) {
  const { toast } = useToast();
  const [f, setF] = useState<Record<string, any>>({});
  const [initial, setInitial] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  // opened with only the id (the stock page): read the drug's details first
  const partial = !!drug && drug.generic_name === undefined && drug.brand_name === undefined;
  const full = useQuery({
    queryKey: ["inventory-drug", drug?.id],
    queryFn: () => api.hospital.pharmacy.inventory.drug(drug!.id),
    enabled: open,                                       // also brings who the product is for (payer_rule)
  });
  const src: any = partial ? full.data?.formulary : drug;
  const rule: any = full.data?.payer_rule;
  const hmos = useQuery({ queryKey: ["coverage-hmos"], queryFn: () => api.hospital.coverage.hmos(), staleTime: 300_000, enabled: open });
  const hmoList: any[] = (hmos.data as any)?.hmos ?? (Array.isArray(hmos.data) ? (hmos.data as any) : []);
  useEffect(() => {
    if (!open || !src) return;
    const init = {
      generic_name: src.generic_name ?? "", brand_name: src.brand_name ?? "", strength: src.strength ?? "",
      form: src.form ?? "other", unit: src.unit ?? "", requires_prescription: src.requires_prescription !== false,
      is_controlled: !!src.is_controlled, charge_to_patient: src.charge_to_patient !== false,
      sold_to: rule?.sold_to ?? src.sold_to ?? "all", generic_group: rule?.generic_group ?? src.generic_group ?? "",
      hmo_ids: (rule?.hmos ?? []).map((h: any) => String(h.hmo_id)).sort().join(","),
    };
    setF(init); setInitial(init);
  }, [open, drug?.id, !!src, !!rule]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!drug) return null;
  if (open && partial && !src) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto"><DialogHeader><DialogTitle>Edit drug details</DialogTitle></DialogHeader>
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        </DialogContent>
      </Dialog>
    );
  }

  const save = async () => {
    setBusy(true);
    try {
      // only what was changed is sent: a drug opened with part of its details never loses the rest
      const diff: Record<string, any> = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== initial[k]));
      if ("hmo_ids" in diff) diff.hmo_ids = String(f.hmo_ids || "").split(",").filter(Boolean);
      const res = await api.hospital.pharmacy.inventory.updateDrug(drug.id, diff);
      const n = Object.keys(res?.changed ?? {}).length;
      toast({ title: n ? "Drug details saved" : "Nothing changed", description: n ? `${n} field(s) updated. Prices stay per ${String(f.unit || "unit").toLowerCase()}.` : undefined });
      onOpenChange(false);
      onSaved?.();
    } catch (e: any) {
      toast({ title: "Could not save", description: e?.message, variant: "destructive" });
    } finally { setBusy(false); }
  };
  const txt = (k: string, label: string, ph?: string) => (
    <div className="space-y-1"><Label className="text-xs">{label}</Label>
      <Input value={f[k] ?? ""} placeholder={ph} onChange={(e) => setF((s) => ({ ...s, [k]: e.target.value }))} /></div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Edit drug details</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {txt("generic_name", "Generic name")}
          {txt("brand_name", "Brand name")}
          {txt("strength", "Strength", "e.g. 500mg, 125mg/5ml")}
          <div className="space-y-1"><Label className="text-xs">Form</Label>
            <select className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={f.form ?? "other"}
                    onChange={(e) => setF((s) => ({ ...s, form: e.target.value }))}>
              {FORMS.map((x) => <option key={x} value={x}>{x}</option>)}
            </select></div>
          <div className="col-span-2 space-y-1">
            <Label className="text-xs">Sold and counted per <span className="text-muted-foreground">(the selling price and the stock are per one of these)</span></Label>
            <Input list="drug-units" value={f.unit ?? ""} onChange={(e) => setF((s) => ({ ...s, unit: e.target.value }))} />
            <datalist id="drug-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.requires_prescription}
          onChange={(e) => setF((s) => ({ ...s, requires_prescription: e.target.checked }))} /> Needs a prescription (unticked: can be sold over the counter)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.is_controlled}
          onChange={(e) => setF((s) => ({ ...s, is_controlled: e.target.checked }))} /> Controlled drug</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.charge_to_patient}
          onChange={(e) => setF((s) => ({ ...s, charge_to_patient: e.target.checked }))} /> Charged to the patient it is used on
          <span className="text-xs text-muted-foreground">(unticked: the ward's own use - Dettol, plaster - opened at cost, nobody billed)</span></label>
        {/* Brands by payer (pharmacy meeting, Dec 2026) */}
        <div className="space-y-2 rounded-md border p-2">
          <p className="text-xs font-semibold">Who this product is for</p>
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.sold_to ?? "all"}
                  onChange={(e) => setF((s) => ({ ...s, sold_to: e.target.value }))}>
            <option value="all">Everyone</option>
            <option value="private">Private patients only</option>
            <option value="hmo">HMO patients only</option>
          </select>
          <div>
            <Label className="text-xs">Kept for these HMOs only <span className="text-muted-foreground">(none ticked: every HMO)</span></Label>
            <div className="mt-1 max-h-32 overflow-y-auto rounded border p-1">
              {hmoList.map((h: any) => {
                const ids = String(f.hmo_ids || "").split(",").filter(Boolean);
                const on = ids.includes(String(h.id));
                return (
                  <label key={h.id} className="flex items-center gap-2 px-1 text-xs">
                    <input type="checkbox" checked={on} onChange={() => setF((s) => ({ ...s,
                      hmo_ids: (on ? ids.filter((x) => x !== String(h.id)) : [...ids, String(h.id)]).sort().join(",") }))} /> {h.name}
                  </label>
                );
              })}
            </div>
          </div>
          {txt("generic_group", "Generic group (products that stand in for each other)", "e.g. AMOXICILLIN")}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy} onClick={() => void save()}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
