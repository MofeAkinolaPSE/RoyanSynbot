import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

/** Move an admitted patient to another free bed, in this ward or another. The stay and everything on it goes on. */
export function MoveBedDialog({ wardId, bedId, label, onMoved }: {
  wardId: string; bedId: string; label: string; onMoved: () => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["beds", "available"],
    queryFn: () => api.hospital.wards.availableBeds(),
    enabled: open,
  });
  const beds: any[] = data?.beds ?? [];
  const name = (b: any) => [b.ward_name, b.room_name, `bed ${b.bed_number}`].filter(Boolean).join(" / ");

  const move = useMutation({
    mutationFn: () => api.hospital.wards.moveBed(wardId, bedId, Number(to)),
    onSuccess: () => {
      toast({ title: "Patient moved", description: name(beds.find((b) => String(b.id) === to) ?? {}) });
      setOpen(false);
      onMoved();
    },
    onError: (e: any) => toast({ title: "Could not move the patient", description: e.message, variant: "destructive" }),
  });

  return (
    <>
      <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setOpen(true)}>
        <ArrowRightLeft className="h-3.5 w-3.5" /> Move to another bed
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Move to another bed</DialogTitle>
            <DialogDescription>{label}. Nights so far are charged at this bed's rate, the next ones at the new bed's.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label>New bed</Label>
            <Select value={to} onValueChange={setTo}>
              <SelectTrigger><SelectValue placeholder={isLoading ? "Loading the free beds..." : beds.length ? "Choose a free bed" : "No free bed"} /></SelectTrigger>
              <SelectContent>
                {beds.map((b) => (
                  <SelectItem key={b.id} value={String(b.id)}>
                    {name(b)}{Number(b.daily_rate || b.room_daily_rate) > 0 ? ` - \u20a6${Number(b.daily_rate || b.room_daily_rate).toLocaleString()} a night` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!to || move.isPending} onClick={() => move.mutate()}>
              {move.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Move
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
