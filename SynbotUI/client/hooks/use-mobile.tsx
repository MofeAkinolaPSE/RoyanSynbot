import * as React from "react";

const MOBILE_BREAKPOINT = 768;

/** Narrower than `px` right now - a phone, or any screen zoomed in. */
export function useNarrow(px: number) {
  return React.useSyncExternalStore(
    (on) => { const q = window.matchMedia(`(max-width: ${px - 1}px)`); q.addEventListener("change", on); return () => q.removeEventListener("change", on); },
    () => window.innerWidth < px,
    () => false,
  );
}

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(
    undefined,
  );

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    };
    mql.addEventListener("change", onChange);
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return !!isMobile;
}
