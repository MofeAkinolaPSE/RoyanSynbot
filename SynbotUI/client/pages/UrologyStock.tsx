/**
 * Urology's prices and stock (admin, 23 Dec 2026): moved off the urology dashboard, which keeps only today's
 * patients. The stock is urology's own store, the same screens as Department Stores > Urology.
 */
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Boxes, Loader2, Lock, Tag } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/workspace/PageHeader";
import { Segmented } from "@/components/shared/Segmented";
import { UrologyPrices } from "@/components/urology/UrologyPrices";
import { StoreApiContext } from "@/components/books/DepartmentStock";
import { StorePage } from "@/components/stores/DeptStorePages";
import { STORES_API } from "@/pages/DepartmentStores";
import { api } from "@/lib/api-client";

export default function UrologyStock() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "prices" ? "prices" : "stock";
  const access = useQuery({ queryKey: ["cf-access"], queryFn: () => api.clinicalFollowup.access(), staleTime: 60_000 });

  if (access.isLoading) return <p className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></p>;
  if (!access.data?.granted) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <Card><CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <Lock className="h-6 w-6 text-muted-foreground" />
          <p className="text-lg font-semibold">The Urology department is not open to your account</p>
          <p className="text-sm text-muted-foreground">An admin gives it to each person on User Access.</p>
        </CardContent></Card>
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <PageHeader icon={Boxes} title="Urology prices & stock" subtitle="Urology's own store and what urology charges for each service." />
      <Segmented size="lg" label="Show" value={tab} onChange={(v) => setParams(v === "stock" ? {} : { tab: v }, { replace: true })}
        options={[{ value: "stock", label: "Stock", icon: Boxes }, { value: "prices", label: "Prices", icon: Tag }]} />
      {tab === "prices" ? <UrologyPrices />
        : <StoreApiContext.Provider value={STORES_API}><StorePage dept="UROLOGY" /></StoreApiContext.Provider>}
    </div>
  );
}
