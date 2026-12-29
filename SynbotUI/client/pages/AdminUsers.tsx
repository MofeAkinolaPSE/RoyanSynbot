/**
 * User Access - logins, their roles, and what each role opens (reportGUide.md s4).
 *
 * A person can hold several roles; access is the union. Roles come from one server catalogue
 * (backend/src/roles.py). Each role is a page template (client, 7 Dec 2026): ticking it ticks its pages, which
 * the admin can then untick or add to (components/admin/RolePicker.tsx), using the sidebar's own rule so the
 * checklist cannot drift from the menu. Every login gets its HR profile on creation, so the person is in HR and on
 * the Team tab at once. Every change records a reason in the audit log.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { KeyRound, Mail, Shield, ShieldCheck, Trash2, UserPlus, Users, UserX } from "lucide-react";
import { api } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { canChangeAllPrices, canChangeOwnPrices, ownPriceLists, pricesWord, switchPrices } from "@/lib/price-access";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { FilterBar } from "@/components/workspace/FilterBar";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { emptyAccess, hiddenToSave, PageAccess, RolePicker, type Access, type RoleDef } from "@/components/admin/RolePicker";
import { TourPreview } from "@/components/tour/TourPreview";
import { brand } from "@/lib/identity";

type UserRecord = {
  id: string; email: string; roles: string[]; is_active: boolean; created_at?: string;
  full_name?: string | null; unit?: string | null; job_title?: string | null; team?: string; has_profile?: boolean;
  // items 5.1 / 5.2
  personal_email?: string | null; must_change_password?: boolean; credentials_sent_at?: string | null;
  credentials_sent_to?: string | null; password_changed_at?: string | null; temp_password_expired?: boolean;
  books_companies?: string[];   // whose books they may open: RHL, SCN (17 Dec 2026)
  grants?: string[];            // admin features given whatever their roles, e.g. prices (22 Dec 2026)
  hidden_pages?: string[];   // pages unticked from their roles' template (7 Dec 2026)
  phone?: string | null;
};

const USERNAME_LOGIN = "username_login";   // Sign in with the username alone (22 Dec 2026)
const ATTESTATION = "I attest this access management action is authorized and policy-compliant.";
const SPECIAL_CHARS = "!@#$%^&*()-_=+[]{};:,.?/";
const CLINICAL = new Set(["doctor", "nurse", "pharmacist", "lab", "radiology", "physiotherapist"]);

function passwordProblem(pwd: string): string | null {
  if (pwd.length < 10) return "At least 10 characters";
  if (!/[a-z]/.test(pwd)) return "At least one lowercase letter";
  if (!/[A-Z]/.test(pwd)) return "At least one uppercase letter";
  if (!/[0-9]/.test(pwd)) return "At least one number";
  if (![...SPECIAL_CHARS].some((c) => pwd.includes(c))) return `At least one special character (${SPECIAL_CHARS})`;
  return null;
}

const errText = (e: any, fallback: string) => e?.message || fallback;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
const shortDate = (s?: string | null) => (s ? new Date(s).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "");

export default function AdminUsers() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [statusTarget, setStatusTarget] = useState<UserRecord | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<UserRecord | null>(null);
  const [sendTarget, setSendTarget] = useState<UserRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UserRecord | null>(null);

  const usersQ = useQuery({ queryKey: ["admin-users"], queryFn: () => api.users.list(1000) });   // same key and size as Staff Registrations
  const catalogQ = useQuery({ queryKey: ["user-role-catalog"], queryFn: () => api.users.roles(), staleTime: 300_000 });
  const catalog: RoleDef[] = catalogQ.data?.roles ?? [];
  const temp = !!catalogQ.data?.temp_passwords;   // item 5.2: this server makes temporary passwords (off for Royan)
  const labelOf = (k: string) => catalog.find((r) => r.key === k)?.label ?? k;

  const users = useMemo<UserRecord[]>(
    () => (Array.isArray(usersQ.data) ? usersQ.data : []).filter((u: any) => typeof u?.id === "string" && Array.isArray(u?.roles)),
    [usersQ.data],
  );
  const rows = useMemo(() => users.filter((u) =>
    (!search || `${u.full_name ?? ""} ${u.email} ${u.unit ?? ""} ${u.job_title ?? ""}`.toLowerCase().includes(search.toLowerCase())) &&
    (!roleFilter || u.roles.includes(roleFilter)) &&
    (!statusFilter || (statusFilter === "active" ? u.is_active : !u.is_active))), [users, search, roleFilter, statusFilter]);

  const active = users.filter((u) => u.is_active);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-users"] }); };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon={Shield} title="User Access"
                  subtitle="Logins and what each person can open · every login has an HR profile · every change is audited"
                  actions={<Button size="sm" data-tour-id="users-new" onClick={() => setCreating(true)}><UserPlus className="mr-1.5 h-4 w-4" />New user</Button>} />

      <KpiStrip items={[
        { label: "Active logins", value: active.length, icon: Users, sub: `${users.length - active.length} deactivated`,
          onClick: () => setStatusFilter("active") },
        { label: "Clinical staff logins", value: active.filter((u) => u.roles.some((r) => CLINICAL.has(r))).length, icon: ShieldCheck,
          sub: "doctors, nurses, pharmacy, lab, radiology, physio" },
        { label: "Admins", value: active.filter((u) => u.roles.includes("admin")).length, icon: Shield,
          sub: "can change anyone's access", onClick: () => setRoleFilter("admin") },
        { label: "Logins without an HR profile", value: users.filter((u) => !u.has_profile).length, icon: UserX,
          tone: users.some((u) => !u.has_profile) ? "warning" : "default", sub: "created when their access is next changed" },
      ]} />

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: "Search name, email, unit or job title" }}
        selects={[
          { label: "Role", value: roleFilter, onChange: setRoleFilter, placeholder: "All roles",
            options: catalog.map((r) => ({ value: r.key, label: r.label })) },
          { label: "Status", value: statusFilter, onChange: setStatusFilter, placeholder: "Active and deactivated",
            options: [{ value: "active", label: "Active" }, { value: "inactive", label: "Deactivated" }] },
        ]} />

      <IdleSignOutSetting />

      <div className="rounded-xl border bg-card">
        {usersQ.isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading users...</p>
          : usersQ.isError ? <p className="p-6 text-sm text-destructive">Users could not be loaded: {errText(usersQ.error, "error")}</p>
          : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Person</TableHead><TableHead>Team · unit</TableHead><TableHead>Roles</TableHead><TableHead data-tour-id="users-prices">Prices</TableHead>
                <TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.length === 0 && <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">No users match.</TableCell></TableRow>}
                {rows.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell>
                      <div className="font-medium">{u.full_name || <span className="text-muted-foreground">no name recorded</span>}</div>
                      <div className="text-xs text-muted-foreground">{u.email}{u.job_title ? ` · ${u.job_title}` : ""}</div>
                      {u.personal_email && <div className="text-xs text-muted-foreground">Personal: {u.personal_email}</div>}
                      <SignInState u={u} temp={temp} />
                    </TableCell>
                    <TableCell className="text-sm">
                      {u.team || "-"}{u.unit && u.unit !== u.team ? <span className="text-muted-foreground"> · {u.unit}</span> : null}
                      {!u.has_profile && <div className="text-xs text-amber-600">no HR profile yet</div>}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">{u.roles.map((r) => <Badge key={r} variant={r === "admin" ? "default" : "secondary"} className="text-xs">{labelOf(r)}</Badge>)}</div>
                      {!!u.hidden_pages?.length && <div className="mt-1 text-xs text-muted-foreground">{u.hidden_pages.length} page{u.hidden_pages.length > 1 ? "s" : ""} unticked from the role</div>}
                    </TableCell>
                    <TableCell>
                      {/* who can change prices, switched in Edit (22 Dec 2026) */}
                      <button type="button" className="text-left" onClick={() => setEditing(u)} title="Change in Edit: Changing prices">
                        <Badge variant="outline" className={cn("whitespace-nowrap text-xs", pricesWord(u.roles, u.grants ?? []) === "All prices" ? "border-amber-500/50 text-amber-700 dark:text-amber-400"
                          : pricesWord(u.roles, u.grants ?? []) === "Own list" ? "border-sky-500/40 text-sky-700 dark:text-sky-400" : "text-muted-foreground")}>{pricesWord(u.roles, u.grants ?? [])}</Badge>
                      </button>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={u.is_active ? "border-emerald-500/40 text-emerald-600" : "text-muted-foreground"}>
                        {u.is_active ? "Active" : "Deactivated"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Button size="sm" variant="outline" data-tour-id="users-edit" onClick={() => setEditing(u)}>Edit</Button>
                        <Button size="sm" variant="ghost" disabled={!u.is_active} data-tour-id="users-send-signin" onClick={() => setSendTarget(u)}><Mail className="mr-1 h-3.5 w-3.5" />Send sign-in details</Button>
                        <Button size="sm" variant="ghost" data-tour-id="users-password" onClick={() => setPasswordTarget(u)}><KeyRound className="mr-1 h-3.5 w-3.5" />Password</Button>
                        <Button size="sm" variant="ghost" data-tour-id="users-deactivate" onClick={() => setStatusTarget(u)}>{u.is_active ? "Deactivate" : "Activate"}</Button>
                        <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setDeleteTarget(u)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <TourPreview />

      <CreateUserSheet open={creating} onClose={() => setCreating(false)} catalog={catalog} units={catalogQ.data?.units ?? []} onDone={refresh} temp={temp} />
      <EditAccessSheet user={editing} onClose={() => setEditing(null)} catalog={catalog} units={catalogQ.data?.units ?? []} onDone={refresh} onSendDetails={setSendTarget} />
      <DeleteDialog user={deleteTarget} onClose={() => setDeleteTarget(null)} onDone={refresh} />
      <StatusDialog user={statusTarget} onClose={() => setStatusTarget(null)} onDone={refresh} />
      <PasswordDialog user={passwordTarget} onClose={() => setPasswordTarget(null)} onDone={refresh} temp={temp} />
      <SendDetailsDialog user={sendTarget} onClose={() => setSendTarget(null)} onDone={refresh} temp={temp} />
    </div>
  );
}

function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5" data-tour-id="users-reason">
      <Label>Reason <span className="text-destructive">*</span></Label>
      <Textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Why this change - kept in the audit log" />
    </div>
  );
}

/** How long a computer may be left before the person on it is signed out (client, 16 Dec 2026). */
function IdleSignOutSetting() {
  const q = useQuery({ queryKey: ["idle-sign-out"], queryFn: () => api.users.idleSignOut() });
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (minutes: number) => api.users.setIdleSignOut(minutes),
    onSuccess: (d) => { qc.setQueryData(["idle-sign-out"], d); toast.success(d.minutes ? `People are signed out after ${d.minutes} minutes without using Roy` : "People stay signed in until they sign out"); },
    onError: (e: any) => toast.error(errText(e, "Not saved")),
  });
  if (!q.data) return null;
  const choices = Array.from(new Set([10, 15, 20, 30, 45, 60, 120, q.data.minutes])).filter(Boolean).sort((a, b) => a - b);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-4 py-3 text-sm">
      <span className="font-medium">Sign people out when nobody has used Roy for</span>
      <select aria-label="Sign out after" className="h-9 rounded-md border bg-background px-2" value={q.data.minutes} disabled={m.isPending}
        onChange={(e) => m.mutate(Number(e.target.value))}>
        {choices.map((n) => <option key={n} value={n}>{n} minutes</option>)}
        <option value={0}>Never</option>
      </select>
      <span className="text-xs text-muted-foreground">They are warned a minute before. The pharmacy signing tablet and the waiting-room screen stay on. People already signed in get a change within the hour.</span>
    </div>
  );
}

function CreateUserSheet({ open, onClose, catalog, units, onDone, temp }: {
  open: boolean; onClose: () => void; catalog: RoleDef[]; units: string[]; onDone: () => void; temp: boolean;
}) {
  const blank = { email: "", password: "", full_name: "", unit: "", job_title: "", reason: "", personal_email: "" };
  const [f, setF] = useState(blank);
  const [access, setAccess] = useState<Access>(emptyAccess);
  const [uro, setUro] = useState(false);
  const roles = access.roles;
  // Item 5.2: email the sign-in details (personal or sign-in email) or not. IT types the password unless this server
  // makes temporary ones (SIGN_IN_TEMP_PASSWORDS), and then only when it is emailed.
  const [how, setHow] = useState<"personal" | "work" | "none">("personal");
  const typesPassword = !temp || how === "none";
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const pwd = typesPassword && f.password ? passwordProblem(f.password) : null;
  const personalOk = !f.personal_email.trim() || EMAIL_RE.test(f.personal_email.trim());
  const ready = EMAIL_RE.test(f.email.trim()) && personalOk && roles.length > 0 && f.reason.trim().length > 0 &&
    (!typesPassword || (!!f.password && !pwd)) && (how !== "personal" || !!f.personal_email.trim());
  const m = useMutation({
    mutationFn: () => api.users.create({
      email: f.email.trim().toLowerCase(), roles, hidden_pages: hiddenToSave(access), approval_reason: f.reason.trim(), attestation_text: ATTESTATION,
      password: typesPassword ? f.password : undefined, send_credentials_to: how === "none" ? undefined : how,
      personal_email: f.personal_email.trim() || undefined,
      full_name: f.full_name.trim() || undefined, unit: f.unit.trim() || undefined, job_title: f.job_title.trim() || undefined,
    }).then(async (r: any) => {
      // a urology template was chosen: the person's Urology department is switched on with the account
      if (uro && r?.id) await api.clinicalFollowup.admin.grant(String(r.id), f.reason.trim() || "Urology template").catch(() => toast.error("The user was created, but the Urology department could not be switched on: switch it on in their access."));
      return r;
    }),
    onSuccess: (r: any) => {
      if (r?.credentials_error) toast.error(`User created, but the sign-in details were not sent: ${r.credentials_error}. Use "Send sign-in details" to try again.`, { duration: 12000 });
      else if (r?.credentials_sent_to) toast.success(`User created - sign-in details emailed to ${r.credentials_sent_to}`);
      else toast.success(temp ? "User created - give them the password in person; they choose their own at first sign-in" : "User created - give them their password in person");
      setF(blank); setAccess(emptyAccess); setHow("personal"); setUro(false); onDone(); onClose();
    },
    onError: (e: any) => toast.error(errText(e, "Could not create the user")),
  });
  return (
    <DetailSheet open={open} onOpenChange={(o) => !o && onClose()} title="New user" icon={UserPlus}
                 description="Creates the login and the person's HR profile together."
                 footer={<Button disabled={!ready || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Creating..." : how === "none" ? "Create user" : "Create user and email details"}</Button>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2"><Label>Full name</Label><Input value={f.full_name} onChange={set("full_name")} placeholder="As it should appear to colleagues" /></div>
        <div className="space-y-1.5"><Label>Sign-in email <span className="text-destructive">*</span></Label><Input type="email" value={f.email} onChange={set("email")} placeholder="name@royanhospital.com" /></div>
        <div className="space-y-1.5">
          <Label>Personal email</Label>
          <Input type="email" value={f.personal_email} onChange={set("personal_email")} placeholder="e.g. their Gmail" />
          {!personalOk && <p className="text-xs text-destructive">That email does not look right</p>}
        </div>
        {typesPassword && (
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Password <span className="text-destructive">*</span></Label>
            <Input type="text" autoComplete="off" spellCheck={false} value={f.password} onChange={set("password")} placeholder="The password they will sign in with" />
            {pwd && <p className="text-xs text-destructive">{pwd}</p>}
          </div>
        )}
        <div className="space-y-1.5 sm:col-span-2">
          <Label>Email them their sign-in details?</Label>
          <div className="grid gap-2 sm:grid-cols-3">
            {([["personal", "Yes, to personal email"], ["work", "Yes, to sign-in email"], ["none", "No, I'll tell them"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setHow(k)}
                      className={cn("rounded-lg border p-2 text-left text-xs", how === k ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{l}</button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {how === "personal" && !f.personal_email.trim() ? "Add their personal email above. " : ""}
            {how === "none" ? "" : temp
              ? "A temporary password is emailed with their sign-in email; it stops working after 3 days if unused. "
              : "The email has their sign-in email and this password. "}
            {temp ? "They choose their own password the first time they sign in." : "To change their password later, they come to IT."}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label>Unit</Label>
          <Input list="hr-units" value={f.unit} onChange={set("unit")} placeholder="e.g. Gynaecology, OPD" />
          <datalist id="hr-units">{units.map((u) => <option key={u} value={u} />)}</datalist>
        </div>
        <div className="space-y-1.5"><Label>Job title</Label><Input value={f.job_title} onChange={set("job_title")} /></div>
      </div>
      <div className="space-y-2">
        <Label>Role template <span className="text-destructive">*</span> <span className="font-normal text-muted-foreground">- click their role and the pages it opens are ticked below; click more than one if they do more than one job</span></Label>
        <RolePicker catalog={catalog} value={access} onChange={setAccess} onJobTitle={(t) => setF((x) => ({ ...x, job_title: t }))} onUrology={() => setUro(true)} />
        {uro && (
          <label className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
            <input type="checkbox" checked={uro} onChange={(e) => setUro(e.target.checked)} />
            Switch on the Urology department for them (desk, follow-up and stents, cashier, stock, prices)
          </label>
        )}
      </div>
      <PageAccess catalog={catalog} value={access} onChange={setAccess} />
      <ReasonField value={f.reason} onChange={(v) => setF({ ...f, reason: v })} />
    </DetailSheet>
  );
}

// Everything about a login can be edited after it is created (client, 8 Dec 2026).
const DETAIL_FIELDS = [
  ["full_name", "Full name"], ["email", "Sign-in email"], ["personal_email", "Personal email"],
  ["unit", "Unit"], ["job_title", "Job title"], ["phone", "Phone"],
] as const;
type DetailKey = (typeof DETAIL_FIELDS)[number][0];
const detailsOf = (u: UserRecord | null): Record<DetailKey, string> => ({
  full_name: u?.full_name ?? "", email: u?.email ?? "", personal_email: u?.personal_email ?? "",
  unit: u?.unit ?? "", job_title: u?.job_title ?? "", phone: u?.phone ?? "",
});

function EditAccessSheet({ user, onClose, catalog, units, onDone, onSendDetails }: {
  user: UserRecord | null; onClose: () => void; catalog: RoleDef[]; units: string[]; onDone: () => void;
  onSendDetails: (u: UserRecord) => void;
}) {
  const qc = useQueryClient();
  const [access, setAccess] = useState<Access>(emptyAccess);
  const roles = access.roles;
  const [reason, setReason] = useState("");
  const [forId, setForId] = useState<string | null>(null);
  const [cfWanted, setCfWanted] = useState<boolean | null>(null);
  const [booksWanted, setBooksWanted] = useState<string[] | null>(null);
  const [grantsWanted, setGrantsWanted] = useState<string[] | null>(null);
  const [det, setDet] = useState<Record<DetailKey, string>>(detailsOf(null));
  const original: Access = useMemo(() => ({ roles: user?.roles ?? [], hidden: user?.hidden_pages ?? [], auto: [] }), [user]);
  if (user && forId !== user.id) { setForId(user.id); setAccess(original); setReason(""); setCfWanted(null); setBooksWanted(null); setGrantsWanted(null); setDet(detailsOf(user)); }
  const origDet = detailsOf(user);
  const norm = (k: DetailKey, v: string) => (k === "email" || k === "personal_email" ? v.trim().toLowerCase() : v.trim());
  const detChanges = DETAIL_FIELDS.map(([k]) => k).filter((k) => norm(k, det[k]) !== norm(k, origDet[k]));
  const detailsChanged = detChanges.length > 0;
  const signInOk = EMAIL_RE.test(det.email.trim());
  const personalOk = !det.personal_email.trim() || EMAIL_RE.test(det.personal_email.trim());
  const detailsOk = signInOk && personalOk && !!det.full_name.trim();
  const saveDetails = () => api.users.updateDetails(user!.id, {
    ...Object.fromEntries(detChanges.map((k) => [k, norm(k, det[k]) || null])),   // name and sign-in email are checked non-empty
    reason: reason.trim() || undefined,
  });
  const sendM = useMutation({
    mutationFn: async () => { if (detailsChanged) await saveDetails(); },
    onSuccess: () => {
      if (detailsChanged) onDone();
      const u = { ...user!, email: norm("email", det.email), personal_email: norm("personal_email", det.personal_email) || null };
      onClose(); onSendDetails(u);
    },
    onError: (e: any) => toast.error(errText(e, "Could not save their details")),
  });
  const before = new Set(user?.roles ?? []);
  const added = roles.filter((r) => !before.has(r));
  const removed = (user?.roles ?? []).filter((r) => !roles.includes(r));
  const label = (k: string) => catalog.find((r) => r.key === k)?.label ?? k;

  // Clinical Follow-up is a per-user module entitlement, separate from roles (admin is not exempt).
  const grantsQ = useQuery({ queryKey: ["cf-grants"], queryFn: () => api.clinicalFollowup.admin.grants(), staleTime: 30_000 });
  const cfCurrent = !!(grantsQ.data?.grants ?? []).find((g: any) => g.user_id === user?.id && g.active);
  const cfValue = cfWanted ?? cfCurrent;
  const cfChanged = cfWanted !== null && cfWanted !== cfCurrent;
  const pagesChanged = hiddenToSave(access).join("|") !== hiddenToSave(original).join("|");
  const rolesChanged = added.length + removed.length > 0 || pagesChanged;
  const booksNow = (user?.books_companies ?? []).slice().sort();
  const books = (booksWanted ?? booksNow).slice().sort();
  const booksChanged = books.join() !== booksNow.join();
  const opensBooks = roles.some((r) => ["admin", "finance", "management", "auditor"].includes(r));
  // admin features given to this person whatever their roles (client, 22 Dec 2026): Can change prices
  const grantsNow = (user?.grants ?? []).slice().sort();
  const grantsList = (grantsWanted ?? grantsNow).slice().sort();
  const grantsChanged = grantsList.join() !== grantsNow.join();
  const notUsername = (g: string) => g !== USERNAME_LOGIN;
  const pricesChanged = grantsList.filter(notUsername).join() !== grantsNow.filter(notUsername).join();
  const usernameOn = grantsList.includes(USERNAME_LOGIN);
  const usernameChanged = usernameOn !== grantsNow.includes(USERNAME_LOGIN);
  const isAdmin = roles.includes("admin");
  const changed = rolesChanged || cfChanged || booksChanged || grantsChanged;
  // Detail changes on their own need no reason; role and module changes still do.
  const canSave = (changed || detailsChanged) && detailsOk && roles.length > 0 && (!changed || !!reason.trim());

  const m = useMutation({
    mutationFn: async () => {
      if (detailsChanged) await saveDetails();
      if (rolesChanged) await api.users.setRoles(user!.id, roles, reason.trim(), hiddenToSave(access));
      if (booksChanged) await api.users.setBooks(user!.id, books, reason.trim());
      if (grantsChanged) await api.users.setGrants(user!.id, grantsList, reason.trim());
      if (cfChanged) {
        if (cfValue) await api.clinicalFollowup.admin.grant(user!.id, reason.trim());
        else await api.clinicalFollowup.admin.revoke(user!.id, reason.trim());
      }
    },
    onSuccess: () => {
      toast.success(changed ? "Access updated - it applies when their session next refreshes" : "Details saved");
      qc.invalidateQueries({ queryKey: ["cf-grants"] });
      qc.invalidateQueries({ queryKey: ["clinical-followup-access"] });
      onDone(); onClose();
    },
    onError: (e: any) => toast.error(errText(e, "Could not change access")),
  });
  return (
    <DetailSheet open={!!user} onOpenChange={(o) => !o && onClose()} title="Edit user" icon={Shield}
                 description={user ? `${user.full_name || user.email} · ${user.email}` : undefined}
                 footer={<Button disabled={!canSave || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving..." : "Save changes"}</Button>}>
      {/* Changing prices, for every person (client, 22 Dec 2026): who has it today can be switched off, and anybody given it.
          Checked by the server at once, without signing in again. */}
      <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3" data-tour-id="grant-prices">
        <Label>Changing prices</Label>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Can change all prices</p>
            <p className="text-xs text-muted-foreground">
              The price lists (services, consultation and doctors' fees, ward and room rates, the fee schedule), a price typed on a
              bill or a charge, and every department's list. {isAdmin ? "On for an admin unless switched off here." : "Off: they bill at the list's price."}
            </p>
          </div>
          <Switch aria-label="Can change all prices" checked={canChangeAllPrices(roles, grantsList)}
            onCheckedChange={(v) => setGrantsWanted(switchPrices(roles, grantsList, "all", v))} />
        </div>
        {ownPriceLists(roles).length > 0 && (
          <div className="flex items-start justify-between gap-3 border-t pt-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">Can change their department's own prices</p>
              <p className="text-xs text-muted-foreground">Their role keeps: {ownPriceLists(roles).join(", ")}. Switch off to stop them changing these too.</p>
            </div>
            <Switch aria-label="Can change their department's own prices" checked={canChangeOwnPrices(roles, grantsList)}
              onCheckedChange={(v) => setGrantsWanted(switchPrices(roles, grantsList, "own", v))} />
          </div>
        )}
        {pricesChanged && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Changes when you press Save changes (give the reason below).</p>}
      </div>

      {/* Signing in with the username alone, for whoever the admin chooses (client, 22 Dec 2026) */}
      <div className="space-y-2 rounded-lg border p-3" data-tour-id="grant-username">
        <Label>Signing in</Label>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Sign in with the username alone</p>
            <p className="text-xs text-muted-foreground">
              {user?.email ? <>They can type just <span className="font-medium text-foreground">{user.email.split("@")[0]}</span> instead of {user.email} on the sign-in page. </>
                : "They can type just the part of their email before the @ on the sign-in page. "}
              The password stays the same. Off: they sign in with their email.
            </p>
          </div>
          <Switch aria-label="Sign in with the username alone" checked={usernameOn}
            onCheckedChange={(v) => setGrantsWanted([...grantsList.filter(notUsername), ...(v ? [USERNAME_LOGIN] : [])])} />
        </div>
        {usernameChanged && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Changes when you press Save changes (give the reason below).</p>}
      </div>

      <div className="space-y-3 rounded-lg border p-3">
        <Label>Details</Label>
        <div className="grid gap-2 sm:grid-cols-2">
          {DETAIL_FIELDS.map(([k, l]) => (
            <div key={k} className="space-y-1">
              <div className="text-xs text-muted-foreground">{l}{(k === "full_name" || k === "email") && <span className="text-destructive"> *</span>}</div>
              <Input value={det[k]} type={k.includes("email") ? "email" : "text"} list={k === "unit" ? "edit-hr-units" : undefined}
                     onChange={(e) => setDet((d) => ({ ...d, [k]: e.target.value }))}
                     className={cn(detChanges.includes(k) && "border-primary")}
                     placeholder={k === "personal_email" ? "e.g. their Gmail" : k === "unit" ? "e.g. Gynaecology, OPD" : ""} />
            </div>
          ))}
          <datalist id="edit-hr-units">{units.map((u) => <option key={u} value={u} />)}</datalist>
        </div>
        {!signInOk && <p className="text-xs text-destructive">The sign-in email does not look right</p>}
        {!personalOk && <p className="text-xs text-destructive">The personal email does not look right</p>}
        {!det.full_name.trim() && <p className="text-xs text-destructive">A name is required</p>}
        {detChanges.includes("email") && signInOk && (
          <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            They will sign in with {det.email.trim().toLowerCase()} from now on. Their password does not change - send them their sign-in details so they know.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
          <p className="text-xs text-muted-foreground">
            {user?.credentials_sent_at
              ? `Sign-in details last emailed to ${user.credentials_sent_to} on ${shortDate(user.credentials_sent_at)}.`
              : "Their sign-in details have not been emailed yet."}
          </p>
          <Button size="sm" variant="outline" disabled={!user?.is_active || !detailsOk || sendM.isPending} onClick={() => sendM.mutate()}>
            <Mail className="mr-1.5 h-3.5 w-3.5" />Email sign-in details
          </Button>
        </div>
        {!user?.is_active && <p className="text-xs text-muted-foreground">Activate this login before emailing sign-in details.</p>}
      </div>
      <RolePicker catalog={catalog} value={access} onChange={setAccess} onJobTitle={(t) => setDet((d) => ({ ...d, job_title: t }))} onUrology={() => setCfWanted(true)} />
      {added.length + removed.length > 0 && (
        <div className="rounded-lg border p-3 text-xs">
          {added.length > 0 && <div><span className="font-medium text-emerald-600">Adds:</span> {added.map(label).join(", ")}</div>}
          {removed.length > 0 && <div><span className="font-medium text-red-600">Removes:</span> {removed.map(label).join(", ")}</div>}
        </div>
      )}
      <PageAccess catalog={catalog} value={access} onChange={setAccess} original={original} />

      {/* Whose books: given company by company, checked by the server on every request. */}
      <div className="space-y-1.5">
        <Label>Finance books</Label>
        <div className="divide-y rounded-lg border">
          {[["RHL", "Roy Books", brand("Royan Hospital's accounts")], ["SCN", brand("Scancare Books"), brand("Scancare's accounts")]].map(([code, name, about]) => {
            const on = books.includes(code);
            return (
              <div key={code} className="flex items-start justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{name}</p>
                  <p className="text-xs text-muted-foreground">{about}. {on ? "They can open these books." : "They cannot see these books."}
                    {on !== booksNow.includes(code) && <span className={cn("ml-1 font-medium", on ? "text-emerald-600" : "text-red-600")}>{on ? "Will turn ON" : "Will turn OFF"}</span>}</p>
                </div>
                <Switch aria-label={name} checked={on} onCheckedChange={(v) => setBooksWanted(v ? [...books, code] : books.filter((c) => c !== code))} />
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">{opensBooks ? "The menu and the company switch show only what is on here." : "None of their roles opens the finance books, so these switches only matter once they have the Finance, Auditor or Management role."}</p>
      </div>

      {/* Module entitlement: gated separately from roles, enforced server-side. */}
      <div className="space-y-1.5">
        <Label>Module access</Label>
        <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Urology department</p>
            <p className="text-xs text-muted-foreground">
              The urology desk and dashboard, follow-up and stents, urology's billing and cashier, Urology Books, and
              urology's own prices. A switch for each person, not a role: even an admin cannot open it until it is on here.{cfChanged && <span className={cn("ml-1 font-medium", cfValue ? "text-emerald-600" : "text-red-600")}>{cfValue ? "Will turn ON" : "Will turn OFF"}</span>}
            </p>
          </div>
          <Switch checked={cfValue} onCheckedChange={(v) => setCfWanted(v)} disabled={grantsQ.isLoading} />
        </div>
      </div>

      <ReasonField value={reason} onChange={setReason} />
    </DetailSheet>
  );
}

function StatusDialog({ user, onClose, onDone }: { user: UserRecord | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const next = user ? !user.is_active : true;
  const m = useMutation({
    mutationFn: () => api.users.setStatus(user!.id, { is_active: next, approval_reason: reason.trim(), attestation_text: ATTESTATION }),
    onSuccess: () => { toast.success(next ? "User activated" : "User deactivated"); setReason(""); onDone(); onClose(); },
    onError: (e: any) => toast.error(errText(e, "Could not change status")),
  });
  return (
    <Dialog open={!!user} onOpenChange={(o) => { if (!o) { setReason(""); onClose(); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{next ? "Activate" : "Deactivate"} {user?.full_name || user?.email}</DialogTitle>
          <DialogDescription>{next ? "They will be able to sign in again." : "They will not be able to sign in. Their records and history are kept."}</DialogDescription>
        </DialogHeader>
        <ReasonField value={reason} onChange={setReason} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={next ? "default" : "destructive"} disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>{next ? "Activate" : "Deactivate"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Delete a login for good (client, 8 Dec 2026). Deactivate is still the reversible choice. */
function DeleteDialog({ user, onClose, onDone }: { user: UserRecord | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [removeHr, setRemoveHr] = useState(false);
  const close = () => { setReason(""); setTyped(""); setRemoveHr(false); onClose(); };
  const matches = !!user && typed.trim().toLowerCase() === user.email.toLowerCase();
  const m = useMutation({
    mutationFn: () => api.users.remove(user!.id, { reason: reason.trim(), remove_hr: removeHr, confirm_email: typed.trim() }),
    onSuccess: (r) => {
      toast.success(`Login ${r.email} deleted${r.hr_record === "kept" ? " - their HR record is kept, deactivated" : r.hr_record === "removed" ? " and removed from HR" : ""}`);
      onDone(); close();
    },
    onError: (e: any) => toast.error(errText(e, "Could not delete the login")),
  });
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {user?.full_name || user?.email}</DialogTitle>
          <DialogDescription>
            The login {user?.email} is deleted for good: they cannot sign in, and their sign-in email can be used for a new login.
            To stop someone signing in for now, use Deactivate instead - it can be undone.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md bg-red-50 p-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
          Their clock-in sessions, notifications and Ask Roy chat history go with the login. Records they made (patients, results, payments) stay.
        </div>
        <label className="flex items-start gap-2 text-sm">
          <Switch checked={removeHr} onCheckedChange={setRemoveHr} className="mt-0.5" />
          <span>Also remove them from HR
            <span className="block text-xs text-muted-foreground">
              {removeHr ? "They leave the HR staff directory too. Payroll and leave history is kept on file."
                        : "Off: their HR record stays in the staff directory as deactivated, with payroll and leave history."}
            </span>
          </span>
        </label>
        <ReasonField value={reason} onChange={setReason} />
        <div className="space-y-1.5">
          <Label>Type <span className="font-mono">{user?.email}</span> to confirm</Label>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="destructive" disabled={!matches || !reason.trim() || m.isPending} onClick={() => m.mutate()}>
            <Trash2 className="mr-1.5 h-4 w-4" />{m.isPending ? "Deleting..." : "Delete login"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PasswordDialog({ user, onClose, onDone, temp }: { user: UserRecord | null; onClose: () => void; onDone: () => void; temp: boolean }) {
  const [pwd, setPwd] = useState("");
  const [reason, setReason] = useState("");
  const [mustChange, setMustChange] = useState(true);
  const problem = pwd ? passwordProblem(pwd) : null;
  const close = () => { setPwd(""); setReason(""); setMustChange(true); onClose(); };
  const m = useMutation({
    mutationFn: () => api.users.resetPassword(user!.id, { password: pwd, approval_reason: reason.trim(), attestation_text: ATTESTATION, must_change: temp && mustChange }),
    onSuccess: () => { toast.success("Password reset"); onDone(); close(); },
    onError: (e: any) => toast.error(errText(e, "Could not reset the password")),
  });
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reset password</DialogTitle>
          <DialogDescription>{user?.full_name || user?.email} · give them the new password in person, or use "Send sign-in details" to email it to them.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label>New password</Label>
          <Input type="password" value={pwd} onChange={(e) => setPwd(e.target.value)} />
          {problem && <p className="text-xs text-destructive">{problem}</p>}
        </div>
        {temp && (
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={mustChange} onCheckedChange={setMustChange} />They choose their own password when they next sign in
          </label>
        )}
        <ReasonField value={reason} onChange={setReason} />
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button disabled={!pwd || !!problem || !reason.trim() || m.isPending} onClick={() => m.mutate()}>Reset password</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Where they are with signing in (item 5.2). */
function SignInState({ u, temp }: { u: UserRecord; temp: boolean }) {
  if (!temp)
    return u.credentials_sent_at
      ? <div className="text-xs text-muted-foreground">Sign-in details emailed to {u.credentials_sent_to} on {shortDate(u.credentials_sent_at)}</div>
      : null;
  if (u.must_change_password && u.temp_password_expired)
    return <div className="text-xs text-red-600">Temporary password expired unused - send new sign-in details</div>;
  if (u.must_change_password)
    return (
      <div className="text-xs text-amber-600">
        {u.credentials_sent_at ? `Sign-in details sent to ${u.credentials_sent_to} on ${shortDate(u.credentials_sent_at)} · ` : ""}not signed in yet
      </div>
    );
  return null;
}

function SendDetailsDialog({ user, onClose, onDone, temp }: { user: UserRecord | null; onClose: () => void; onDone: () => void; temp: boolean }) {
  const [forId, setForId] = useState<string | null>(null);
  const [pwd, setPwd] = useState("");   // the password IT chooses (temporary passwords off)
  const pwdProblem = !temp && pwd ? passwordProblem(pwd) : null;
  const [personal, setPersonal] = useState("");
  const [to, setTo] = useState<"personal" | "work">("personal");
  const [reason, setReason] = useState("");
  if (user && forId !== user.id) {
    setForId(user.id); setPersonal(user.personal_email ?? ""); setTo(user.personal_email ? "personal" : "work"); setReason(""); setPwd("");
  }
  const close = () => { setForId(null); onClose(); };
  const personalChanged = (personal.trim().toLowerCase() || null) !== (user?.personal_email ?? null);
  const personalOk = !personal.trim() || EMAIL_RE.test(personal.trim());
  const dest = to === "personal" ? personal.trim() : user?.email;
  const m = useMutation({
    mutationFn: async () => {
      if (personalChanged) await api.users.setPersonalEmail(user!.id, personal.trim() || null);
      return api.users.sendCredentials(user!.id, { to, reason: reason.trim() || undefined, password: temp ? undefined : pwd });
    },
    onSuccess: (r) => { toast.success(`Sign-in details emailed to ${r.to}`); onDone(); close(); },
    onError: (e: any) => { toast.error(errText(e, "Could not send the sign-in details")); if (personalChanged) onDone(); },
  });
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send sign-in details</DialogTitle>
          <DialogDescription>
            {temp
              ? <>{user?.full_name || user?.email} gets an email with their sign-in email ({user?.email}) and a new temporary password.
                  They choose their own password when they sign in. You will not see the password.</>
              : <>{user?.full_name || user?.email} gets an email with their sign-in email ({user?.email}) and the password you type below.
                  That becomes their password.</>}
          </DialogDescription>
        </DialogHeader>
        {!temp && (
          <div className="space-y-1.5">
            <Label>Password <span className="text-destructive">*</span></Label>
            <Input type="text" autoComplete="off" spellCheck={false} value={pwd} onChange={(e) => setPwd(e.target.value)} placeholder="The password they will sign in with" />
            {pwdProblem && <p className="text-xs text-destructive">{pwdProblem}</p>}
          </div>
        )}
        <div className="space-y-1.5">
          <Label>Personal email</Label>
          <Input type="email" value={personal} onChange={(e) => setPersonal(e.target.value)} placeholder="e.g. their Gmail" />
          {!personalOk && <p className="text-xs text-destructive">That email does not look right</p>}
          {personalChanged && personalOk && <p className="text-xs text-muted-foreground">Saved on their HR profile when you send.</p>}
        </div>
        <div className="space-y-1.5">
          <Label>Send to</Label>
          <div className="grid grid-cols-2 gap-2">
            {([["personal", "Personal email", personal.trim() || "none yet"], ["work", "Sign-in email", user?.email ?? ""]] as const).map(([k, l, a]) => (
              <button key={k} type="button" onClick={() => setTo(k)}
                      className={cn("rounded-lg border p-2 text-left text-xs", to === k ? "border-primary bg-primary/5" : "hover:bg-muted")}>
                <div className="font-medium">{l}</div><div className="truncate text-muted-foreground">{a}</div>
              </button>
            ))}
          </div>
        </div>
        {user?.credentials_sent_at && (
          <p className="text-xs text-muted-foreground">Last sent to {user.credentials_sent_to} on {shortDate(user.credentials_sent_at)}. Sending again replaces that password.</p>
        )}
        <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          Their current password stops working and they are signed out on every device.
        </p>
        <div className="space-y-1.5">
          <Label>Reason</Label>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. New starter, forgot password" />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button disabled={!dest || !personalOk || (!temp && (!pwd || !!pwdProblem)) || m.isPending} onClick={() => m.mutate()}>
            <Mail className="mr-1.5 h-4 w-4" />{m.isPending ? "Sending..." : `Send to ${dest || "..."}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
