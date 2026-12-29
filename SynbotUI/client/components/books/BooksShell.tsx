import { ReactNode, useEffect } from "react";
import { NavLink, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CalendarRange } from "lucide-react";
import { PageHeader } from "@/components/workspace/PageHeader";
import { api } from "@/lib/api-client";
import { fmtDate } from "@/lib/books-api";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { useBooks } from "./kit";
import { DrillProvider } from "./lineage";
import { GoLiveButton } from "./GoLiveButton";
import { useIdentity } from "@/lib/identity";

const NAV = [
  { to: "/finance/books", label: "Control Tower", end: true, tour: "books-nav-control-tower" },
  { to: "/finance/books/billing", label: "Billing & Cashier", tour: "books-nav-billing" },
  { to: "/finance/books/sales", label: "Receivables (Patients & HMOs)", tour: "books-nav-sales" },
  { to: "/finance/books/purchases", label: "Purchases & Payables", tour: "books-nav-purchases" },
  { to: "/finance/books/stock", label: "Stock", tour: "books-nav-stock" },
  { to: "/finance/books/banking", label: "Banking", tour: "books-nav-banking" },
  { to: "/finance/books/imprest", label: "Imprest", tour: "books-nav-imprest" },
  { to: "/finance/books/ledger", label: "Journals & Ledger", tour: "books-nav-ledger" },
  { to: "/finance/books/statements", label: "Financial Statements", tour: "books-nav-statements" },
  { to: "/finance/books/reports", label: "Report Center", tour: "books-nav-reports" },
  { to: "/finance/books/assets", label: "Fixed Assets", tour: "books-nav-assets" },
  { to: "/finance/books/close", label: "Close & Controls", tour: "books-nav-close" },
  { to: "/finance/books/setup", label: "Setup", tour: "books-nav-setup" },
];

// The companies kept in Roy Books. Scancare (imaging) is a separate business with its own books; every scan billed,
// even one a Royan doctor ordered, is Scancare's sale. Finance › Scancare Books opens these screens on Scancare.
export const COMPANIES = [
  { code: "RHL", label: "Royan Hospital", books: "Roy Books" },
  { code: "SCN", label: "Scancare", books: "Scancare Books" },
  // The Clinical Follow-up module keeps its own books: its service charges post here, never mixed with RHL/SCN.
  { code: "CLF", label: "Urology", books: "Urology Books" },
];

/** The companies with books of their own, from Settings › Hospital identity (COMPANIES until it loads). */
export function useBooksCompanies() {
  const { companies, running, company } = useIdentity();
  const list = companies.filter((c) => c.books_code).map((c) => ({ code: c.books_code as string, label: c.name, books: c.is_main ? "Roy Books" : `${c.short_name} Books` }));
  return { list: list.length ? list : COMPANIES, gated: company(running("urology")).books_code ?? "CLF" };
}

export function currentCompany(): string {
  try { return localStorage.getItem("roy_books_entity") || "RHL"; } catch { return "RHL"; }
}

/** Switch every Roy Books screen to another company's books (?company=SCN in a link does the same). */
export function useCompanySwitch() {
  const qc = useQueryClient();
  return (code: string) => {
    try {
      if (code === "RHL") localStorage.removeItem("roy_books_entity");
      else localStorage.setItem("roy_books_entity", code);
    } catch { /* storage blocked: stays on Royan */ }
    void qc.resetQueries({ queryKey: ["books"] });
  };
}

/** Only the companies whose books were given to this person (User Access); with one company there is nothing to switch. */
function CompanySwitch({ open }: { open?: string[] }) {
  const [params, setParams] = useSearchParams();
  const switchTo = useCompanySwitch();
  const wanted = params.get("company");
  // Clinical Follow-up keeps its own company (CLF). It is a gated module: only a user who holds the per-user grant
  // may see its books, so the CLF company is hidden otherwise — and the backend denies CLF either way, so this is
  // presentation, not the gate. The access check never 403s.
  const { data: cf, isSuccess } = useQuery({
    queryKey: ["clinical-followup-access"],
    queryFn: () => api.clinicalFollowup.access(),
    staleTime: 300_000,
  });
  const clfAllowed = !!cf?.granted;
  const { list: all, gated } = useBooksCompanies();
  const companies = all.filter((c) => (c.code === gated ? clfAllowed : !open || open.includes(c.code)));
  useEffect(() => {
    if (wanted && wanted !== currentCompany()) switchTo(wanted);
    if (wanted) { params.delete("company"); setParams(params, { replace: true }); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  // A user whose CLF access was turned off must not stay stuck on the CLF books (every call there now 403s).
  useEffect(() => {
    if (isSuccess && !clfAllowed && currentCompany() === "CLF") switchTo("RHL");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess, clfAllowed]);
  const cur = (wanted ?? currentCompany()) === "CLF" && !clfAllowed ? "RHL" : (wanted ?? currentCompany());
  if (!open || companies.length < 2) return null;
  return (
    <span className="inline-flex rounded-full border p-0.5 text-xs">
      {companies.map((c) => (
        <button key={c.code} type="button" onClick={() => switchTo(c.code)}
          className={`rounded-full px-3 py-1 ${cur === c.code ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
          {c.label}
        </button>
      ))}
    </span>
  );
}

/** Frame shared by every Roy Books screen: title, company, open period, section nav. */
export function BooksShell({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  const { data: ctx } = useBooks<any>(["context"], "/context");
  const { list: booksCos } = useBooksCompanies();
  const company = booksCos.find((c) => c.code === (ctx?.entity?.code ?? currentCompany())) ?? booksCos[0];
  const period = ctx?.period;
  return (
    <DrillProvider>
    <div className="books-compact space-y-5 p-4 md:p-8">
      <PageHeader icon={BookOpen} title={title}
                  subtitle={subtitle ? `${company.books} · ${subtitle}` : (ctx?.entity ? `${ctx.entity.name} · ${company.books}` : company.books)}
                  actions={<>
                    <ShowMeHow only={["roy-books-tour", "dept-stock"]} />
                    <CompanySwitch open={ctx?.entities?.map((e: any) => e.code)} />
                    {period && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs">
                        <CalendarRange className="h-3.5 w-3.5" />
                        {period.name} · {period.status.toLowerCase()}
                      </span>
                    )}
                    {ctx?.settings && (ctx.settings.cutover_date ? (
                      <span className="inline-flex items-center rounded-full border px-3 py-1 text-xs text-muted-foreground">
                        Live since {fmtDate(ctx.settings.cutover_date)}
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"
                            title="Hospital bills, payments and dispensing start posting once a cut-over date is set (Setup › Settings)">
                        Not live yet
                      </span>
                    ))}
                    {ctx?.settings && !ctx.settings.cutover_date && (
                      <GoLiveButton />
                    )}
                    {actions}
                  </>} />
      <nav className="flex flex-wrap gap-1.5 rounded-lg border bg-card p-1.5 shadow-sm">
        {NAV.map((n) => company.code === "SCN" && n.to === "/finance/books/billing" ? { ...n, to: "/hospital/scancare-billing", label: "Scancare Billing & Cashier" } : n).map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} data-tour-id={n.tour}
                   className={({ isActive }) => `whitespace-nowrap rounded-md border px-3 py-1.5 text-sm font-semibold transition-colors ${isActive ? "border-primary bg-primary text-primary-foreground shadow" : "border-border bg-card text-foreground hover:border-primary hover:bg-primary/10"}`}>
            {n.label}
          </NavLink>
        ))}
      </nav>
      {children}
    </div>
    </DrillProvider>
  );
}
