/**
 * Admin features given to the signed-in person (client, 22 Dec 2026), e.g. "prices": Can change prices. An admin has
 * all of them. The server checks them too; this only decides what the page offers.
 */
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";

export type GrantKey = "prices";

export function useGrant(key: GrantKey, alsoRoles: string[] = []): boolean {
  const { roles } = useAuth();
  const admin = roles.includes("admin") || roles.some((r) => alsoRoles.includes(r));
  const { data } = useQuery({ queryKey: ["my-grants"], queryFn: () => api.staff.myGrants(), staleTime: 60_000, enabled: !admin });
  return admin || !!data?.grants?.includes(key);
}

export const PRICE_LOCKED = "Only an admin, or someone given Can change prices on User Access, changes a price.";
