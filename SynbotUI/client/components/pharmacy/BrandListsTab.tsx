import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api-client";
import { useAuth } from "@/components/AuthProvider";
import { DrugDetailsDialog } from "@/components/pharmacy/DrugDetailsDialog";

const FOR: Record<string, string> = { all: "Everyone", private: "Private patients only", hmo: "HMO patients only" };

/**
 * Brands by payer (pharmacy meeting, Dec 2026): which products are kept for private patients, for HMO patients, and
 * for named HMOs. The doctor prescribes the drug; at dispensing the pharmacy is told when the product is not one the
 * patient's payer gets, and shown the ones that are. Set on each drug (Edit drug details → Who this product is for).
 */
export function BrandListsTab() {
  const qc = useQueryClient();
  const { roles, isPharmTech } = useAuth();
  const canEdit = (roles.includes("pharmacist") && !isPharmTech) || roles.includes("admin");
  const [hmo, setHmo] = useState("");
  const [drugQ, setDrugQ] = useState("");
  const [edit, setEdit] = useState<number | string | null>(null);
  const hmos = useQuery({ queryKey: ["coverage-hmos"], queryFn: () => api.hospital.coverage.hmos(), staleTime: 300_000 });
  const hmoList: any[] = (hmos.data as any)?.hmos ?? (Array.isArray(hmos.data) ? (hmos.data as any) : []);
  const lists = useQuery({ queryKey: ["brand-lists", hmo], queryFn: () => api.hospital.pharmacy.inventory.brandLists(hmo || undefined) });
  const products: any[] = lists.data?.products ?? [];
  const find = useQuery({ queryKey: ["brand-lists-find", drugQ], queryFn: () => api.hospital.billing.counterDrugs(drugQ.trim(), true, undefined, true),
                          enabled: drugQ.trim().length >= 2 });

  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-muted/30 p-3 text-sm">
        <p className="font-semibold">Brands by payer</p>
        <p className="text-muted-foreground">Keep a product for private patients, for HMO patients, or for named HMOs. When a prescription's product is not one the patient's payer gets, the dispense page says so and shows the ones that are. Products with no rule are for everyone.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <p className="text-xs text-muted-foreground">Show</p>
          <select className="h-10 rounded-md border bg-background px-2 text-sm" value={hmo} onChange={(e) => setHmo(e.target.value)}>
            <option value="">Every product with a rule</option>
            {hmoList.map((h: any) => <option key={h.id} value={h.id}>Kept for {h.name}</option>)}
          </select>
        </div>
        {canEdit && (
          <div className="relative">
            <p className="text-xs text-muted-foreground">Set a rule on a drug</p>
            <Input className="h-10 w-72" placeholder="Find a drug" value={drugQ} onChange={(e) => setDrugQ(e.target.value)} />
            {drugQ.trim().length >= 2 && (find.data?.drugs ?? []).length > 0 && (
              <div className="absolute z-10 mt-1 max-h-60 w-96 overflow-y-auto rounded-md border bg-background shadow">
                {(find.data?.drugs ?? []).map((d: any) => (
                  <button key={d.id} type="button" className="block w-full border-b px-3 py-1.5 text-left text-sm last:border-0 hover:bg-muted/60"
                          onClick={() => { setEdit(d.id); setDrugQ(""); }}>{d.name}</button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {lists.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : products.length === 0 ? (
        <p className="rounded-md border p-4 text-sm text-muted-foreground">{hmo ? "No product is kept for this HMO yet." : "No product has a rule yet: every product is for everyone."}</p>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader><TableRow><TableHead>Product</TableHead><TableHead>Generic group</TableHead><TableHead>Who it is for</TableHead><TableHead>Kept for HMOs</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{products.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="font-medium">{p.name}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{p.generic_group ?? "—"}</TableCell>
                <TableCell>{(p.hmos ?? []).length ? "Named HMOs only" : FOR[p.sold_to] ?? p.sold_to}</TableCell>
                <TableCell className="text-xs">{(p.hmos ?? []).map((h: any) => h.name).join(", ") || "—"}</TableCell>
                <TableCell className="text-right">{canEdit && <Button size="sm" variant="outline" onClick={() => setEdit(p.id)}>Change</Button>}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </div>
      )}
      <DrugDetailsDialog drug={edit != null ? { id: edit } : null} open={edit != null} onOpenChange={(o) => { if (!o) setEdit(null); }}
        onSaved={() => { void qc.invalidateQueries({ queryKey: ["brand-lists"] }); void qc.invalidateQueries({ queryKey: ["inventory-drug"] }); }} />
    </div>
  );
}
