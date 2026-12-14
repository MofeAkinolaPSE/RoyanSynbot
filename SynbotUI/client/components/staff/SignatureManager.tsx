import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eraser, Loader2, PenLine, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const MAX_BYTES = 1_000_000;

/**
 * "My signature" — a clinician uploads their signature once, and it is then
 * stamped on anything they sign (signed notes today; printed records next).
 * Two ways to provide it, as the client asked: upload an image, or draw it.
 */
export function SignatureManager() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"upload" | "draw">("upload");

  const { data, isLoading } = useQuery({
    queryKey: ["my-signature"],
    queryFn: () => api.staff.getMySignature(),
  });
  const current = data?.signature ?? null;
  const showName = data?.show_name !== false;

  // Walkthrough, 9 Dec 2026: each person decides once whether their NAME prints on receipts and reports.
  // Their signature and role always print.
  const prefs = useMutation({
    mutationFn: (show: boolean) => api.staff.putMySignaturePreferences({ show_name: show }),
    onSuccess: (_r, show) => {
      toast({ title: show ? "Your name will print with your signature" : "Only your signature and role will print" });
      qc.invalidateQueries({ queryKey: ["my-signature"] });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });

  const save = useMutation({
    mutationFn: (image: string) => api.staff.putMySignature(image),
    onSuccess: () => {
      toast({ title: "Signature saved", description: "It will be applied to documents you sign." });
      qc.invalidateQueries({ queryKey: ["my-signature"] });
    },
    onError: (e: any) => toast({ title: "Could not save signature", description: e?.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: () => api.staff.deleteMySignature(),
    onSuccess: () => {
      toast({ title: "Signature removed" });
      qc.invalidateQueries({ queryKey: ["my-signature"] });
    },
    onError: (e: any) => toast({ title: "Could not remove signature", description: e?.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <PenLine className="h-4 w-4" /> My signature
        </CardTitle>
        <CardDescription>
          Upload or draw your signature once. When you sign a note, this signature is stamped on it and on printed
          records. Only you can set your own signature.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!isLoading && (
          <label className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <input type="checkbox" className="mt-1" checked={showName} disabled={prefs.isPending}
                   onChange={(e) => prefs.mutate(e.target.checked)} />
            <span>
              <span className="font-medium">Show my name on receipts and scan reports</span>
              <span className="block text-xs text-muted-foreground">
                Your signature and your role print on these. Untick to leave your name off. Lab reports
                print with no names or signatures; "Lab staff names" on the report puts them on.
              </span>
            </span>
          </label>
        )}
        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : current ? (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">On file</p>
            <div className="inline-flex items-center rounded-md border bg-white p-2">
              <img src={current.image_data} alt="Your signature" className="max-h-24 max-w-full object-contain" />
            </div>
            <p className="text-xs text-muted-foreground">
              Updated {current.updated_at ? new Date(current.updated_at).toLocaleString() : "—"}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="gap-1 text-destructive hover:text-destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No signature on file yet.</p>
        )}

        <div className="flex gap-1 rounded-md border p-1">
          {(["upload", "draw"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`flex-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
              }`}
            >
              {m === "upload" ? "Upload image" : "Draw it"}
            </button>
          ))}
        </div>

        {mode === "upload" ? (
          <UploadPane onSave={(img) => save.mutate(img)} saving={save.isPending} />
        ) : (
          <DrawPane onSave={(img) => save.mutate(img)} saving={save.isPending} />
        )}
      </CardContent>
    </Card>
  );
}

function UploadPane({ onSave, saving }: { onSave: (img: string) => void; saving: boolean }) {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const pick = (file?: File | null) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      toast({ title: "Use a PNG, JPEG or WebP image", variant: "destructive" });
      return;
    }
    if (file.size > MAX_BYTES) {
      toast({ title: "Image too large", description: "Please use an image under 1 MB.", variant: "destructive" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPreview(typeof reader.result === "string" ? reader.result : null);
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => pick(e.target.files?.[0])}
      />
      <Button variant="outline" size="sm" className="gap-1.5" onClick={() => inputRef.current?.click()}>
        <Upload className="h-3.5 w-3.5" /> Choose image…
      </Button>
      {preview && (
        <div className="space-y-2">
          <div className="inline-flex items-center rounded-md border bg-white p-2">
            <img src={preview} alt="Signature preview" className="max-h-24 max-w-full object-contain" />
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={saving} onClick={() => onSave(preview)}>
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save this signature
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function DrawPane({ onSave, saving }: { onSave: (img: string) => void; saving: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  // Size the backing store to the element so strokes are crisp.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.scale(dpr, dpr);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#0f172a";
    }
  }, []);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    drawing.current = true;
    const { x, y } = pos(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
    canvasRef.current?.setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const { x, y } = pos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    dirty.current = true;
    if (!hasInk) setHasInk(true);
  };
  const end = () => { drawing.current = false; };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    dirty.current = false;
    setHasInk(false);
  };

  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
        className="h-32 w-full touch-none rounded-md border bg-white"
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!hasInk || saving}
          onClick={() => {
            const img = canvasRef.current?.toDataURL("image/png");
            if (img) onSave(img);
          }}
        >
          {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save signature
        </Button>
        <Button size="sm" variant="ghost" className="gap-1.5" onClick={clear}>
          <Eraser className="h-3.5 w-3.5" /> Clear
        </Button>
      </div>
    </div>
  );
}
