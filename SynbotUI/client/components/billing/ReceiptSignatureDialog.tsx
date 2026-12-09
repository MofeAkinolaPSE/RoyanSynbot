/**
 * Walkthrough, 9 Dec 2026: the patient signs the receipt straight after paying - on the signing tablet at the cashier
 * (#/signing-tablet?station=cashier) or on the cashier's own screen. The signature prints on the receipt.
 * Skip leaves the receipt without one. Whatever is chosen, the receipt opens at the end.
 */
import { useEffect, useState } from "react";
import { Loader2, PenLine, Tablet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SignaturePad } from "@/components/pharmacy/SignaturePad";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const fileToDataUrl = (f: File) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result));
  r.onerror = rej;
  r.readAsDataURL(f);
});

export function ReceiptSignatureDialog({ paymentId, receiptNumber, onClose }: {
  paymentId: number | string | null; receiptNumber?: string; onClose: (signed: boolean) => void;
}) {
  const { toast } = useToast();
  const [mode, setMode] = useState<"choose" | "tablet" | "screen">("choose");
  const [requestId, setRequestId] = useState<number | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setMode("choose"); setRequestId(null); setFile(null); }, [paymentId]);

  // waiting for the tablet: poll until the patient signs
  useEffect(() => {
    if (mode !== "tablet" || !requestId) return;
    const t = setInterval(async () => {
      try {
        const r = await api.hospital.coverage.signRequestStatus(requestId);
        if (r?.request?.status === "signed") { clearInterval(t); toast({ title: "Signed on the tablet" }); onClose(true); }
        if (r?.request?.status === "cancelled") { clearInterval(t); setMode("choose"); }
      } catch { /* keep waiting */ }
    }, 2000);
    return () => clearInterval(t);
  }, [mode, requestId]); // eslint-disable-line react-hooks/exhaustive-deps

  const toTablet = async () => {
    setBusy(true);
    try {
      const r = await api.hospital.coverage.signReceiptRequest(paymentId!, "cashier");
      setRequestId(r.request.id);
      setMode("tablet");
    } catch (e: any) {
      toast({ title: "Could not reach the tablet", description: e?.message, variant: "destructive" });
    } finally { setBusy(false); }
  };

  const signHere = async () => {
    if (!file) return;
    setBusy(true);
    try {
      // the same request the tablet would answer, answered from this screen
      const r = await api.hospital.coverage.signReceiptRequest(paymentId!, "cashier-screen");
      await api.hospital.coverage.signComplete(r.request.id, await fileToDataUrl(file));
      toast({ title: "Signature added to the receipt" });
      onClose(true);
    } catch (e: any) {
      toast({ title: "Signature not saved", description: e?.message, variant: "destructive" });
    } finally { setBusy(false); }
  };

  const cancelTablet = async () => {
    if (requestId) await api.hospital.coverage.signRequestCancel(requestId).catch(() => undefined);
    setMode("choose");
  };

  return (
    <Dialog open={!!paymentId} onOpenChange={(o) => { if (!o) { void cancelTablet(); onClose(false); } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Patient's signature on the receipt</DialogTitle>
          <DialogDescription>Receipt {receiptNumber ?? ""} is issued. The patient signs to confirm the payment; the signature prints on the receipt.</DialogDescription>
        </DialogHeader>
        {mode === "choose" && (
          <div className="grid gap-2 sm:grid-cols-2">
            <Button className="h-16 gap-2" disabled={busy} onClick={toTablet}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Tablet className="h-5 w-5" />} Send to signing tablet
            </Button>
            <Button variant="outline" className="h-16 gap-2" onClick={() => setMode("screen")}>
              <PenLine className="h-5 w-5" /> Sign on this screen
            </Button>
          </div>
        )}
        {mode === "tablet" && (
          <div className="flex items-center gap-3 rounded-md border bg-muted/40 p-4 text-sm">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            Waiting for the patient to sign on the tablet…
            <Button size="sm" variant="ghost" className="ml-auto" onClick={cancelTablet}>Cancel</Button>
          </div>
        )}
        {mode === "screen" && (
          <div className="space-y-2">
            <SignaturePad onChange={setFile} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setMode("choose")}>Back</Button>
              <Button size="sm" disabled={!file || busy} onClick={signHere}>
                {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save signature
              </Button>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => { void cancelTablet(); onClose(false); }}>Skip - print without a signature</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
