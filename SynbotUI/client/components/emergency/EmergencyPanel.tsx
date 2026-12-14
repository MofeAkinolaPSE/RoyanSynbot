/** The emergency as the patient's side panel, over any page: ?emergency=<id>. It opens when the team is called, from the red
 *  bar and from the inpatient queue, and fills in by itself as things happen. Nobody loses the page they were on. */
import { lazy, Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

const Board = lazy(() => import("./EmergencyBoard").then((m) => ({ default: m.EmergencyBoard })));

export function useEmergencyPanel() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("emergency");
  const show = (id: number | string | null) => {
    const next = new URLSearchParams(params);
    if (id == null) next.delete("emergency"); else next.set("emergency", String(id));
    setParams(next);
  };
  return { id: raw && /^\d+$/.test(raw) ? raw : null, show };
}

export function EmergencyPanel({ enabled }: { enabled: boolean }) {
  const { id, show } = useEmergencyPanel();
  if (!enabled || !id) return null;
  return (
    <Sheet open onOpenChange={(o) => { if (!o) show(null); }}>
      <SheetContent side="right" className={cn(PANEL_WIDTH.wide, "overflow-y-auto p-4 pt-12")} onOpenAutoFocus={(e) => e.preventDefault()} aria-describedby={undefined}>
        <SheetTitle className="sr-only">Emergency</SheetTitle>
        <Suspense fallback={<Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />}><Board key={id} id={id} side /></Suspense>
      </SheetContent>
    </Sheet>
  );
}
