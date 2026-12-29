import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { CheckCircle, AlertCircle, Copy, Sun, Moon, ChevronDown, Workflow as WorkflowIcon } from "lucide-react";
import { toast } from "sonner";
import { getSynbotConfig } from "@/lib/wp-config";
import { authClient } from "@/lib/auth-client";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { useAuth } from "@/components/AuthProvider";
import { BackupPanel } from "@/components/admin/BackupPanel";
import { HospitalSettingsPanel } from "@/components/admin/HospitalSettingsPanel";
import { HospitalIdentityPanel } from "@/components/admin/HospitalIdentityPanel";
import { ModulesPanel } from "@/components/admin/ModulesPanel";
import { SetupChecklist, useSetup } from "@/components/admin/SetupChecklist";
import { DataPacksPanel } from "@/components/admin/DataPacksPanel";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";

type SettingsPayload = {
  apiUrl: string;
  features: {
    forecasting: boolean;
    workflow: boolean;
    riskScoring: boolean;
  };
};

const STORAGE_KEY = "royan_ui_settings";

const hashId = () => (typeof window === "undefined" ? "" : decodeURIComponent(window.location.hash.replace(/^#/, "")));

/** A settings card that stays folded until its title is clicked, or a link points at it (/settings#backups). */
export function Fold({ id, title, about, children }: { id: string; title: string; about?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => hashId() === id);
  useEffect(() => {
    const onHash = () => { if (hashId() === id) setOpen(true); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [id]);
  useEffect(() => {
    if (open && hashId() === id) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, [open, id]);
  return (
    <section id={id} className="pw-surface-interactive scroll-mt-4 rounded-xl">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={`${id}-body`}
        className="flex w-full items-start justify-between gap-4 rounded-xl p-6 text-left hover:bg-muted/30"
      >
        <span>
          <span className="block text-xl font-semibold text-foreground">{title}</span>
          {about && <span className="mt-1 block text-sm text-muted-foreground">{about}</span>}
        </span>
        <ChevronDown className={`mt-1 h-5 w-5 flex-shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div id={`${id}-body`} className="space-y-4 px-6 pb-6">{children}</div>}
    </section>
  );
}

function loadStoredSettings(): Partial<SettingsPayload> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<SettingsPayload>;
    return typeof parsed === "object" && parsed ? parsed : {};
  } catch {
    return {};
  }
}

const Settings = () => {
  const { roles } = useAuth();
  const isAdmin = roles.includes("admin");
  const setup = useSetup(isAdmin);
  const { data: version } = useQuery({ queryKey: ["app-version"], queryFn: api.hospitalSettings.version, enabled: isAdmin, staleTime: 10 * 60_000, retry: false });
  const { theme, setTheme } = useTheme();
  const isDark = theme === "dark" || (theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const config = getSynbotConfig();
  const stored = loadStoredSettings();
  const token = authClient.getAccessToken();

  const [apiUrl, setApiUrl] = useState(
    (typeof stored.apiUrl === "string" && stored.apiUrl) || config.apiBaseUrl || ""
  );
  const [showJwt, setShowJwt] = useState(false);
  const [saveStatus, setSaveStatus] = useState<
    "idle" | "saving" | "success" | "error"
  >("idle");

  const [features, setFeatures] = useState({
    forecasting: stored.features?.forecasting ?? false,
    workflow: stored.features?.workflow ?? false,
    riskScoring: stored.features?.riskScoring ?? false,
  });

  const hasConfigApi = Boolean(config.apiBaseUrl && config.apiBaseUrl.trim());
  const hasSessionToken = Boolean(token && token.trim());
  const isValidApiUrl = useMemo(() => {
    if (!apiUrl.trim()) return false;
    try {
      const parsed = new URL(apiUrl.trim());
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, [apiUrl]);

  const handleSave = async () => {
    if (!isValidApiUrl) {
      setSaveStatus("error");
      toast.error("Enter a valid HTTP(S) API URL before saving");
      return;
    }

    setSaveStatus("saving");
    try {
      const payload: SettingsPayload = {
        apiUrl: apiUrl.trim(),
        features,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      setSaveStatus("success");
      toast.success("Local settings saved successfully");
      setTimeout(() => setSaveStatus("idle"), 3000);
    } catch {
      setSaveStatus("error");
      toast.error("Unable to save local settings");
    }
  };

  const toggleFeature = (
    feature: "forecasting" | "workflow" | "riskScoring"
  ) => {
    setFeatures((prev) => ({ ...prev, [feature]: !prev[feature] }));
  };

  const copyToClipboard = () => {
    if (!apiUrl.trim()) {
      toast.error("No API URL to copy");
      return;
    }
    navigator.clipboard.writeText(apiUrl);
    toast.success("API URL copied to clipboard");
  };

  const revealJwt = () => {
    if (!hasSessionToken) {
      toast.error("No active session token found");
      return;
    }
    setShowJwt(!showJwt);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={motionTransitions.standard}
      className="pw-page-surface max-w-6xl space-y-8 p-8"
    >
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-foreground">Settings</h1>
        <p className="text-muted-foreground mt-2">
          Local UI preferences and runtime session/config visibility
        </p>
        {isAdmin && version && (
          <p className="mt-1 text-xs text-muted-foreground" title="Made with deploy/release.sh and installed with bash update.sh --version=...">
            This server runs {version.release ? "release" : "version"} <span className="font-mono">{version.version}</span>
          </p>
        )}
      </div>

      {isAdmin && setup.data?.pending && (
        <Fold id="setup" title="First-time setup" about={`The steps that set the app up for ${setup.data.name || "this hospital"}. Tick each one off, and finish when they are done.`}>
          <SetupChecklist status={setup.data} />
        </Fold>
      )}

      {isAdmin && (
        <Fold id="hospital-identity" title="Hospital identity" about="Who this hospital is: the assistant's name, the colour, and each company with the details its papers print.">
          <HospitalIdentityPanel />
        </Fold>
      )}

      {isAdmin && (
        <Fold id="modules" title="Modules" about="The parts of Roy this hospital uses, and what this hospital calls them. A page switched off leaves everyone's menu; switch it back on and it returns with its records. Click a name to rename it.">
          <ModulesPanel />
        </Fold>
      )}

      {isAdmin && (
        <Fold id="processes" title="Processes" about="How a patient moves through this hospital, as steps: kept on the Workflow page.">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">The outpatient visit, admission, discharge, walk-in tests and any workflow of your own now live on the Workflow page.</p>
            <Button asChild variant="outline"><Link to="/workflow"><WorkflowIcon className="mr-2 h-4 w-4" />Open workflows</Link></Button>
          </div>
        </Fold>
      )}

      {isAdmin && (
        <Fold id="data-packs" title="Data packs" about="Reference lists that come with the app: lab tests, diagnoses, checklists and more. Installing adds what is missing and updates what the hospital has not changed; it never deletes.">
          <DataPacksPanel />
        </Fold>
      )}

      {isAdmin && (
        <Fold id="hospital-rules" title="Hospital rules" about="How this hospital runs a few things that hospitals do differently. A change applies at once and is kept in the audit log.">
          <HospitalSettingsPanel />
        </Fold>
      )}

      {isAdmin && (
        <Fold id="backups" title="Backups" about="Every night the whole database is saved on the server (and a second copy on another disk), and new X-ray / CT images are copied to the backup disk.">
          <BackupPanel />
        </Fold>
      )}

      {(!hasConfigApi || !hasSessionToken) && (
        <div className="flex gap-3 rounded-xl border border-warning/30 bg-warning/15 p-4">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-warning" />
          <div>
            <p className="font-medium text-warning">Runtime configuration warning</p>
            <p className="mt-1 text-sm text-warning">
              {!hasConfigApi && "API base URL is not provided by runtime config. "}
              {!hasSessionToken && "No active authenticated session token is available."}
            </p>
          </div>
        </div>
      )}

      {/* API Configuration */}
      <Fold id="api" title="API configuration" about="Where this browser sends its requests, and the session it signed in with.">
        <div>

          {/* API Base URL */}
          <div className="space-y-2 mb-6">
            <Label htmlFor="api-url" className="text-base font-medium">
              Backend API Base URL
            </Label>
            <div className="flex gap-2">
              <Input
                id="api-url"
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                className="flex-1"
                placeholder="https://api.example.com"
              />
              <Button
                variant="outline"
                size="icon"
                onClick={copyToClipboard}
                title="Copy URL"
                disabled={!apiUrl.trim()}
              >
                <Copy className="w-4 h-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Persisted in browser storage only; backend config still controls actual server routing
            </p>
            {!isValidApiUrl && apiUrl.trim() && (
              <p className="text-xs text-destructive">Provide a valid HTTP(S) URL.</p>
            )}
          </div>

          {/* JWT Token */}
          <div className="space-y-2">
            <Label htmlFor="jwt-token" className="text-base font-medium">
              Admin JWT Token
            </Label>
            <div className="flex gap-2">
              <Input
                id="jwt-token"
                type={showJwt ? "text" : "password"}
                value={token ?? ""}
                readOnly
                className="flex-1 font-mono text-sm"
                placeholder="No active token"
              />
              <Button variant="outline" onClick={revealJwt} disabled={!hasSessionToken}>
                {showJwt ? "Hide" : "Show"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Displayed from in-memory authenticated session only
            </p>
          </div>
        </div>
      </Fold>

      {/* Appearance */}
      <Fold id="appearance" title="Appearance" about="Choose your preferred colour scheme. Takes effect immediately.">
        <div>
          <div className="pw-surface-base flex items-center justify-between rounded-xl p-4">
            <div className="flex items-center gap-3">
              {isDark ? <Moon className="h-5 w-5 text-muted-foreground" /> : <Sun className="h-5 w-5 text-warning" />}
              <div>
                <p className="font-medium text-foreground">Dark Mode</p>
                <p className="text-sm text-muted-foreground">
                  {isDark ? "Currently using dark theme" : "Currently using light theme"}
                </p>
              </div>
            </div>
            <Switch
              checked={isDark}
              onCheckedChange={(checked) => setTheme(checked ? "dark" : "light")}
              aria-label="Toggle dark mode"
            />
          </div>
        </div>
      </Fold>

      {/* Feature Toggles */}
      <Fold id="features" title="Feature toggles" about="Optional screens for this browser.">
        <div>

          <div className="space-y-4">
            {/* Enable Forecasting */}
            <div className="pw-surface-base flex items-center justify-between rounded-xl p-4">
              <div>
                <p className="font-medium text-foreground">
                  Enable Forecasting
                </p>
                <p className="text-sm text-muted-foreground">
                  Enable AR/AP trend forecasting in Finance Analytics
                </p>
              </div>
              <Switch
                checked={features.forecasting}
                onCheckedChange={() => toggleFeature("forecasting")}
              />
            </div>

            {/* Enable Workflow Engine */}
            <div className="pw-surface-base flex items-center justify-between rounded-xl p-4">
              <div>
                <p className="font-medium text-foreground">
                  Enable Workflow Engine
                </p>
                <p className="text-sm text-muted-foreground">
                  Enable approval workflows and pending intents
                </p>
              </div>
              <Switch
                checked={features.workflow}
                onCheckedChange={() => toggleFeature("workflow")}
              />
            </div>

            {/* Enable CRM Risk Scoring */}
            <div className="pw-surface-base flex items-center justify-between rounded-xl p-4">
              <div>
                <p className="font-medium text-foreground">
                  Enable CRM Risk Scoring
                </p>
                <p className="text-sm text-muted-foreground">
                  Enable AI-powered risk scoring for opportunities
                </p>
              </div>
              <Switch
                checked={features.riskScoring}
                onCheckedChange={() => toggleFeature("riskScoring")}
              />
            </div>
          </div>
        </div>
      </Fold>

      {/* Security Notice */}
      <div className="flex gap-3 rounded-xl border border-info/30 bg-info/15 p-4">
        <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-info" />
        <div>
          <p className="font-medium text-info">Security Notice</p>
          <p className="mt-1 text-sm text-info">
            This page stores only client-side preferences. Critical platform configuration,
            access controls, and auditable policy changes remain server-managed.
          </p>
        </div>
      </div>

      {/* Save Button */}
      <div className="flex gap-3 items-center">
        <Button
          onClick={handleSave}
          disabled={saveStatus === "saving" || !isValidApiUrl}
          size="lg"
          className="min-w-32"
        >
          {saveStatus === "saving" ? (
            <>
              <div className="animate-spin mr-2 h-4 w-4 border-2 border-current border-t-transparent rounded-full" />
              Saving...
            </>
          ) : saveStatus === "success" ? (
            <>
              <CheckCircle className="w-4 h-4 mr-2" />
              Saved
            </>
          ) : (
            "Save Settings"
          )}
        </Button>

        {saveStatus === "success" && (
          <div className="flex items-center gap-2 text-success">
            <CheckCircle className="w-5 h-5" />
            <span className="text-sm font-medium">All changes saved</span>
          </div>
        )}
      </div>
    </motion.div>
  );
};

export default Settings;
