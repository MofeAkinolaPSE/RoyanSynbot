import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PenLine } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SignatureManager } from "@/components/staff/SignatureManager";
import { api } from "@/lib/api-client";

/**
 * Writing a note signs it (client, 17 Dec 2026). Whoever has no signature on file is asked for it here, once, where they
 * write; with one on file this shows nothing.
 */
export function SignatureReminder() {
  const [open, setOpen] = useState(false);
  const { data, isSuccess } = useQuery({ queryKey: ["my-signature"], queryFn: () => api.staff.getMySignature(), retry: false, staleTime: 300_000 });
  const missing = isSuccess && !data?.signature;
  return (
    <>
      {missing && (
        <button type="button" onClick={() => setOpen(true)}
          className="flex w-full items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-left text-sm text-amber-900 hover:bg-amber-500/20 dark:text-amber-200">
          <PenLine className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">Your signature is not on file, so your notes carry only your name.</span>
          <span className="shrink-0 font-semibold underline">Add it</span>
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader><DialogTitle>My signature</DialogTitle></DialogHeader>
          <SignatureManager />
        </DialogContent>
      </Dialog>
    </>
  );
}
