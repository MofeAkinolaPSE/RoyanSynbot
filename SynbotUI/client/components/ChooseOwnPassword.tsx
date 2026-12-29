/**
 * Item 5.2: someone signed in with a temporary password (emailed by "Send sign-in details", or set by IT) chooses
 * their own before anything else opens. The server refuses every other call until they do.
 */
import { useState } from "react";
import { Check, Eye, EyeOff, KeyRound, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useAuth } from "./AuthProvider";
import { useIdentity } from "@/lib/identity";

const RULES: Array<[string, (p: string) => boolean]> = [
  ["At least 10 characters", (p) => p.length >= 10],
  ["A capital letter", (p) => /[A-Z]/.test(p)],
  ["A small letter", (p) => /[a-z]/.test(p)],
  ["A number", (p) => /\d/.test(p)],
  ["A symbol such as ! @ # - .", (p) => /[!@#$%^&*()\-_=+[\]{};:,.?/]/.test(p)],
];

export function ChooseOwnPassword() {
  const logo = useIdentity().main.logo;
  const { refresh, logout } = useAuth();
  const [current, setCurrent] = useState("");
  const [pwd, setPwd] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = RULES.every(([, t]) => t(pwd));
  const same = pwd.length > 0 && pwd === again;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api.users.changeOwnPassword({ current_password: current, new_password: pwd });
      await refresh();          // a fresh session without the "temporary password" mark opens the app
    } catch (err: any) {
      setError(err?.message || "Could not change the password");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pw-page-surface flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1">
          {logo && <img src={logo} alt="" className="mb-2 h-10 w-auto self-start" />}
          <CardTitle className="flex items-center gap-2 text-xl"><KeyRound className="h-5 w-5" /> Choose your own password</CardTitle>
          <CardDescription>
            You signed in with a temporary password. Choose one that only you know - you will use it from now on.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-3">
            <div className="space-y-1">
              <Label>Temporary password</Label>
              <Input type={show ? "text" : "password"} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>New password</Label>
              <div className="relative">
                <Input type={show ? "text" : "password"} autoComplete="new-password" value={pwd} onChange={(e) => setPwd(e.target.value)} className="pr-9" />
                <button type="button" className="absolute right-2 top-2.5 text-muted-foreground" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide" : "Show"}>
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <ul className="grid grid-cols-2 gap-x-3 pt-1 text-xs">
                {RULES.map(([label, test]) => (
                  <li key={label} className={cn("flex items-center gap-1", test(pwd) ? "text-green-700 dark:text-green-400" : "text-muted-foreground")}>
                    {test(pwd) ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}{label}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-1">
              <Label>New password again</Label>
              <Input type={show ? "text" : "password"} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
              {again && !same && <p className="text-xs text-destructive">The two passwords are not the same</p>}
            </div>
            {error && <p className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={!current || !ok || !same || busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save and continue
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => void logout()}>Sign out</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
