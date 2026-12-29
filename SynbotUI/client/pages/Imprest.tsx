import { Wallet } from "lucide-react";
import { PageHeader } from "@/components/workspace/PageHeader";
import { ImprestWorkspace } from "@/components/imprest/ImprestWorkspace";
import { BooksShell } from "@/components/books/BooksShell";

/** My Workspace › Imprest: where the admin officer runs the petty-cash float (client, 29 Dec 2026). */
export default function Imprest() {
  return (
    <div className="space-y-5 p-4 md:p-8">
      <PageHeader icon={Wallet} title="Imprest (petty cash)"
                  subtitle="Small cash spends as they happen, each posted at once to its expense account; retired and topped up on the MD's approval." />
      <ImprestWorkspace />
    </div>
  );
}

/** Roy Books › Imprest: the same, for finance to follow and set up. */
export function BooksImprest() {
  return (
    <BooksShell title="Imprest (petty cash)" subtitle="The petty-cash float: spends, retirements and top-ups">
      <ImprestWorkspace />
    </BooksShell>
  );
}
