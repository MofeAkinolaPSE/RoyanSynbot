import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

const SAY_SO_AFTER_MS = 6000;

/** A whole page still opening. It never stays a bare "Loading…": after a few seconds it says what it is waiting for and
 *  what the person can do (client, 21 Dec 2026: receipts stuck on "Loading…"). */
export function WaitingPage({ why, }: { why?: string | null }) {
  const [long, setLong] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLong(true), SAY_SO_AFTER_MS); return () => clearTimeout(t); }, []);
  return (
    <div className="pw-page-surface flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center text-muted-foreground">
      <p className="flex items-center gap-2"><Loader2 className="h-5 w-5 animate-spin" />Loading…</p>
      {(long || why) && (
        <div role="status" className="space-y-3">
          <p className="text-sm">This is taking longer than usual. {why ? `${why} ` : ""}Roy keeps trying.</p>
          <div className="flex justify-center gap-2">
            <Button size="sm" onClick={() => window.location.reload()}>Try again</Button>
            <Button size="sm" variant="outline" onClick={() => { window.location.hash = "#/login"; }}>Sign in</Button>
          </div>
        </div>
      )}
    </div>
  );
}
