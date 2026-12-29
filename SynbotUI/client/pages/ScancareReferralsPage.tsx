import { Link } from "react-router-dom";
import { ReferredPatients, ReferringDoctors } from "@/components/radiology/ScancareReferrals";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

const VIEWS = {
  referrals: { label: "Patients referred", href: "/hospital/scancare/referrals", about: "Every client sent to Scancare, and the doctor who sent them." },
  doctors: { label: "Referring doctors & rebates", href: "/hospital/scancare/doctors", about: "The doctors who send clients to Scancare, their rebate, and what each is owed." },
} as const;

/** Scancare's referrals, on pages of their own in the Scancare folder (client, 17 Dec 2026): the clients sent, and the doctors. */
export default function ScancareReferralsPage({ view }: { view: keyof typeof VIEWS }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-muted-foreground">{brand("Scancare")}</p>
          <h1 className="text-2xl font-bold tracking-tight">{VIEWS[view].label}</h1>
          <p className="text-sm text-muted-foreground">{VIEWS[view].about}</p>
        </div>
        <div className="inline-flex rounded-md border bg-background p-0.5">
          {Object.entries(VIEWS).map(([k, v]) => (
            <Link key={k} to={v.href} aria-current={k === view ? "page" : undefined}
              className={cn("rounded px-3 py-1.5 text-sm font-medium", k === view ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>{v.label}</Link>
          ))}
        </div>
      </div>
      {view === "referrals" ? <ReferredPatients /> : <ReferringDoctors />}
    </div>
  );
}
