/**
 * "Add to follow-up" (UroFollow minutes, 22 Dec 2026): from the patient's page or the urology queue, start a
 * follow-up of tests and results, or record a stent. Shown only to people given the Urology department.
 */
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ClipboardList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export function AddToFollowUp({ patientId, className, label = "Add to follow-up" }: { patientId?: number | string | null; className?: string; label?: string }) {
  const navigate = useNavigate();
  const access = useQuery({ queryKey: ["cf-access"], queryFn: () => api.clinicalFollowup.access(), staleTime: 300_000 });
  if (!access.data?.granted || !patientId) return null;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();      // inside a clickable row, the row stays put
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={cn("gap-1.5 border-primary/50 bg-card font-semibold text-primary shadow-sm hover:bg-primary/10 hover:shadow-md", className)} onClick={stop} data-tour-id="add-to-followup">
          <ClipboardList className="h-3.5 w-3.5" />{label}<ChevronDown className="ml-auto h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={stop}>
        <DropdownMenuItem onSelect={() => navigate(`/clinical-followup?new=${patientId}`)}>Tests and results to follow up</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate(`/clinical-followup?view=stents&stent=${patientId}`)}>A stent to remove or change</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
