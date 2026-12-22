/**
 * Admin features given to the signed-in person (client, 22 Dec 2026), e.g. "prices": Can change prices. An admin has
 * all of them. The server checks them too; this only decides what the page offers.
 */
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";

export type GrantKey = "prices";

export function useGrant(key: GrantKey): boolean {
  const { roles } = useAuth();
  const { data } = useQuery({ queryKey: ["my-grants"], queryFn: () => api.staff.myGrants(), staleTime: 60_000 });
  // an admin has it unless switched off; until the answer comes, an admin is shown the boxes and the server decides
  return data ? !!data[key] : roles.includes("admin");
}

export const PRICE_LOCKED = "Your account cannot change prices. An admin gives Can change prices on User Access.";
