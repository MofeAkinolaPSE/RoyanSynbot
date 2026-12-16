import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { idleMinutes, idleNow, touch } from "@/lib/idle";

const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "mousemove", "scroll"] as const;
/** The waiting-room screen is meant to be left alone. */
const unattended = () => window.location.hash.startsWith("#/hospital/display") && document.visibilityState === "visible";

/** Signs a person out when nobody has touched Roy for the time set on User Access, with a minute's warning. */
export function IdleSignOut({ onIdle }: { onIdle: (minutes: number) => void }) {
  const [left, setLeft] = useState<number | null>(null);

  useEffect(() => {
    let last = 0, done = false;
    const check = () => {
      if (done) return true;
      if (unattended()) touch();
      const s = idleNow();
      if (s.out) { done = true; onIdle(idleMinutes()); return true; }
      setLeft(s.secondsLeft);
      return false;
    };
    const onActivity = () => {
      const now = Date.now();
      if (now - last < 2000) return;
      last = now;
      if (check()) return;   // back at a computer left too long: the first move must not bring the session back
      touch();
      setLeft(null);
    };
    if (!check()) touch();
    const timer = setInterval(check, 1000);
    ACTIVITY.forEach((e) => window.addEventListener(e, onActivity, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      ACTIVITY.forEach((e) => window.removeEventListener(e, onActivity, { capture: true }));
      document.removeEventListener("visibilitychange", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (left === null) return null;
  return (
    <div role="alertdialog" aria-label="Signing out" className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-sm space-y-3 rounded-lg border bg-background p-5 text-center shadow-lg">
        <p className="text-base font-semibold">Are you still there?</p>
        <p className="text-sm text-muted-foreground">
          Nobody has used Roy for a while. You will be signed out in <span className="font-semibold tabular-nums text-foreground">{left}</span> second{left === 1 ? "" : "s"}.
        </p>
        <Button className="w-full" onClick={() => { touch(); setLeft(null); }}>Stay signed in</Button>
      </div>
    </div>
  );
}
