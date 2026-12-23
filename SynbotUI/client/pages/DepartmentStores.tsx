import { useParams } from "react-router-dom";
import { Boxes } from "lucide-react";
import { PageHeader } from "@/components/workspace/PageHeader";
import { StoreApiContext, DEPT_LABEL, type StoreApi } from "@/components/books/DepartmentStock";
import { StoresOverview, StorePage } from "@/components/stores/DeptStorePages";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { api } from "@/lib/api-client";

// The departments keep their own stock (finance meeting, Oct 2026): this is their page. Same screens and stock ledger
// as Roy Books › Stock, read and written through /stock/stores; putting a store in the books stays with finance.
export const STORES_API: StoreApi = {
  prefix: "stores",
  get: (path, params) => api.hospital.stores.get(path, params),
  post: (path, body) => api.hospital.stores.post(path, body),
  finance: false,
};

// Stores are promoted to their own sidebar folder (training, Nov 2026): an overview across all of them at
// /hospital/stores, and one page per store at /hospital/stores/:dept (lab, immunisation, urology, ward, …).
export default function DepartmentStores() {
  const { dept: deptParam } = useParams<{ dept?: string }>();
  const dept = deptParam ? deptParam.toUpperCase() : null;
  const label = dept ? (DEPT_LABEL[dept] ?? dept) : null;

  return (
    <StoreApiContext.Provider value={STORES_API}>
      <div className="space-y-5">
        <PageHeader
          icon={Boxes}
          title={label ? `${label} store` : "Department stores"}
          subtitle={label
            ? `${label}'s own stock: receive deliveries, record what was used, count the shelf and write off expired stock. Finance sees every movement in Roy Books.`
            : "Each department keeps its own stock — vaccines, lab reagents, urology and ward consumables. Open a store to work with it; finance sees every movement in Roy Books."}
          actions={<ShowMeHow only={["dept-stock"]} />}
        />
        {dept ? <StorePage dept={dept} /> : <StoresOverview />}
      </div>
    </StoreApiContext.Provider>
  );
}
