/**
 * Urology's own prices (client, 22 Dec 2026): the services urology bills on its own bills (URB-), at the prices already
 * on the hospital's list. Whoever has the Urology department changes them here; the server checks. An admin (or
 * whoever may change every price) also decides which services are urology's.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIdentity } from "@/lib/identity";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Line, useMissingPrices } from "@/components/billing/PricesToSet";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

export function UrologyPrices() {
  const uroCo = useIdentity().running("urology");      // the company that runs the urology clinic (Settings › Hospital identity)
  const [text, setText] = useState("");
  const missing = useMissingPrices();
  const { data, isLoading } = useQuery({ queryKey: ["urology-prices", uroCo], queryFn: () => api.hospital.coverage.services({ company: uroCo, limit: 2000 }) });
  const all: any[] = data?.services ?? [];
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter((s) => words.every((w) => `${s.name} ${s.service_code ?? ""}`.toLowerCase().includes(w)));
  return (
    <div className="space-y-4">
      <Card data-tour-id="uro-prices">
        <CardHeader className="space-y-2 pb-3">
          <CardTitle className="text-base">Urology's prices</CardTitle>
          <p className="text-sm text-muted-foreground">
            What urology charges on its own bills: consultations, procedures and urology's other services. Type a new price and press Save.
            New bills use it; bills already made keep their price.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-sm"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="h-9 pl-8" placeholder="Search, e.g. cystoscopy or stent" value={text} onChange={(e) => setText(e.target.value)} /></div>
            <span className="text-xs text-muted-foreground">{rows.length} service{rows.length === 1 ? "" : "s"}</span>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? <p className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>
            : !rows.length ? <p className="py-8 text-center text-sm text-muted-foreground">{all.length ? "Nothing by that name." : "No services are urology's yet. An admin marks them below."}</p>
            : <ul className="max-h-[560px] divide-y overflow-y-auto border-t">{rows.map((s) => <Line key={s.id} r={{ kind: "service", id: s.id, name: s.name, category: s.category, price: s.base_price }} canChange />)}</ul>}
        </CardContent>
      </Card>
      {missing.data?.can_change && <WhichCompany />}
    </div>
  );
}

/** Which company bills a service: the hospital or urology. Only an admin or whoever may change every price. */
function WhichCompany() {
  const uroCo = useIdentity().running("urology");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [term, setTerm] = useState("");
  const found = useQuery({ queryKey: ["uro-which", term.trim()], queryFn: () => api.hospital.coverage.services({ q: term.trim(), limit: 30 }), enabled: term.trim().length >= 3 });
  const list: any[] = (found.data?.services ?? []).filter((s: any) => s.service_code !== "PHARM-GENERIC");
  const move = useMutation({
    mutationFn: ({ id, uro }: { id: number; uro: boolean }) => api.hospital.coverage.updateService(id, { company: uro ? uroCo : "" }),
    onSuccess: (_d, v) => {
      toast({ title: v.uro ? "Now on urology's bills" : "Back on the hospital's bills", description: "Bills made from now on. Bills already made stay as they are." });
      for (const k of ["urology-prices", "uro-which", "service-price-list"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => toast({ title: "Not changed", description: e?.message, variant: "destructive" }),
  });
  return (
    <Card data-tour-id="uro-which-company">
      <CardHeader className="space-y-2 pb-3">
        <CardTitle className="text-base">Which services are urology's</CardTitle>
        <p className="text-sm text-muted-foreground">Find a service and choose who bills it. Urology's go on urology's own bill and into Urology Books.</p>
        <div className="relative w-full max-w-sm"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder="At least 3 letters, e.g. cath" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
      </CardHeader>
      {term.trim().length >= 3 && (
        <CardContent className="p-0">
          {found.isFetching ? <p className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>
            : !list.length ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing by that name.</p>
            : <ul className="divide-y border-t">{list.map((s) => {
              const uro = s.company === uroCo;
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
                  <span className="min-w-[12rem] flex-1 text-sm font-medium">{s.name}</span>
                  <span className="text-xs text-muted-foreground">{uro ? "Urology bills it" : "The hospital bills it"}</span>
                  <Button size="sm" variant="outline" className="h-8" disabled={move.isPending} onClick={() => move.mutate({ id: s.id, uro: !uro })}>
                    {uro ? "Give back to the hospital" : "Make it urology's"}
                  </Button>
                </li>
              );
            })}</ul>}
        </CardContent>
      )}
    </Card>
  );
}
