import {
  InventoryDashboardData,
  WorkforceDashboardData,
  ExecutiveBriefing,
  Alert,
  StaffMember,
  OpsKpis,
  OpsForecast,
  ExecutiveSummaryResponse,
  ArTrendsResponse,
  HrSummaryResponse,
  RiskSignalsResponse,
  RecommendationsResponse,
  AnomaliesResponse,
  ProcurementAnalysis,
  ProcurementShipment,
  SupplierScorecardRow,
} from "@shared/dashboard-types";
import { authClient } from "@/lib/auth-client";
import { apiUrl } from "@/lib/api-base";

/** A doctor-authored note template: each phrase belongs to one SOAP section. */
/** What the patient came for, and how the front desk bills it (royan_visit_purposes). */
export type VisitPurpose = {
  code: string;
  label: string;
  description?: string | null;
  charge_registration: boolean;
  charge_consultation: boolean;
  needs_specialty: boolean;
  default_department: string;
  services: { id: number; service_code: string; name: string; base_price: number | string; category: string }[];
  is_active?: boolean;
  service_count?: number;
  // A short list the desk picks from (Procedure: circumcision, wound dressing), kept on the fee schedule page.
  desk_service_ids?: number[] | null;
  desk_services?: { id: number; service_code: string; name: string; base_price: number | string; category: string }[];
};

export type NoteTemplateWrite = {
  name: string;
  category?: string | null;
  is_shared: boolean;
  phrases: { context_type: string; text: string }[];
};

/** A colleague's note on a visit, not signed yet. `draft` comes to a doctor only. */
/** One run of the Reliability Console's own check of its findings. */
export type ReliabilityCheck = {
  checked: number; open: number; watching: number; fixed: number; skipped: number;
  proposals_closed: number; checked_at: string; by: string;
};
export type HospitalSettingsList = { categories: { name: string; about: string }[]; settings: HospitalSetting[] };
export type HospitalSetting = {
  key: string;
  group: string;
  label: string;
  help: string;
  kind: "toggle" | "choice";
  on?: string;
  off?: string;
  choices: { value: string; label: string }[];
  default: string;
  value: string;
  changed: boolean;
};
export type OtherNoteDraft ={ user_id?: string; name: string; saved_at: string; missing?: string[]; draft?: any };

export type ApiErrorKind ="session" | "permission" | "validation" | "not_found" | "transport" | "server" | "unknown";

export class ApiError extends Error {
  status: number;
  code?: string;
  kind: ApiErrorKind;
  detail?: unknown;

  constructor(message: string, status: number, kind: ApiErrorKind, code?: string, detail?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.kind = kind;
    this.code = code;
    this.detail = detail;
  }
}

function classifyApiErrorKind(status: number): ApiErrorKind {
  if (status === 401) return "session";
  if (status === 403) return "permission";
  if (status === 404) return "not_found";
  if (status === 400 || status === 422) return "validation";
  if (status >= 500) return "server";
  if (status === 0) return "transport";
  return "unknown";
}

async function toApiError(res: Response, fallbackMessage: string): Promise<ApiError> {
  let detail: any = null;
  try {
    detail = await res.json();
  } catch {
    detail = null;
  }

  const detailPayload = detail?.detail ?? detail?.error ?? detail;

  // FastAPI's own request-validation errors (missing/invalid field, before the
  // route handler even runs) shape `detail` as an ARRAY of {loc, msg, type}
  // objects, not a string — the single-string case below never matches it,
  // so this was silently falling through to the generic fallback message
  // and hiding the actual reason (e.g. "Discharge Summary is required")
  // from the user entirely.
  let message: string | undefined;
  if (typeof detailPayload === "string") {
    message = detailPayload;
  } else if (Array.isArray(detailPayload)) {
    message = detailPayload
      .map((e: any) => {
        const field = Array.isArray(e?.loc) ? e.loc[e.loc.length - 1] : undefined;
        return field && e?.msg ? `${field}: ${e.msg}` : e?.msg;
      })
      .filter(Boolean)
      .join("; ");
  } else if (detailPayload?.message) {
    message = detailPayload.message;
  }
  message = message || res.statusText || fallbackMessage;

  const code = typeof detailPayload === "object" && !Array.isArray(detailPayload) ? detailPayload?.code : undefined;

  return new ApiError(message, res.status, classifyApiErrorKind(res.status), code, detailPayload);
}

function redirectToLoginIfNeeded() {
  if (typeof window === "undefined") return;
  if (window.location.hash !== "#/login") {
    window.location.hash = "#/login";
  }
}

/** fetch, waiting a moment when the front server says "too many at once" (429 with no Retry-After): it did not pass the
 *  request on, so sending it again never does a thing twice. */
async function fetch429(url: string, init: RequestInit): Promise<Response> {
  for (let n = 0; ; n++) {
    const res = await fetch(url, init);
    if (res.status !== 429 || res.headers.has("Retry-After") || n === 3) return res;
    await new Promise((r) => setTimeout(r, 400 * 2 ** n + Math.random() * 300));
  }
}

async function getBearerToken(): Promise<string> {
  let token = authClient.getAccessToken();
  if (!token) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      const reason = authClient.getLastAuthError();
      throw new ApiError(
        reason ? `No active session (${reason})` : "No active session",
        401,
        "session",
      );
    }
    token = authClient.getAccessToken();
  }
  if (!token) {
    const reason = authClient.getLastAuthError();
    throw new ApiError(
      reason ? `Session expired (${reason})` : "Session expired",
      401,
      "session",
    );
  }
  return token;
}

async function fetchJson<T>(endpoint: string): Promise<T> {
  let token = await getBearerToken();
  let res = await fetch429(apiUrl(endpoint), {
    cache: "no-store",
    headers: {
      "Authorization": `Bearer ${token}`
    }
  });

  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await fetch429(apiUrl(endpoint), { cache: "no-store", headers: { "Authorization": `Bearer ${token}` } });
  }

  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${endpoint}`);
    console.error(`API Error ${endpoint}:`, apiError.message);
    throw apiError;
  }
  return res.json().then(d => d.data ?? d);
}

/** One X-ray / CT study on the app's image server (radiology/images). */
export type PacsStudy = {
  id: string; study_uid: string; date?: string; time?: string; description: string; accession: string; modalities: string[];
  images: number | null; series_count: number; patient_id?: string; patient_name?: string; patient_birth_date?: string;
  institution?: string; received?: string; this_order?: boolean; same_day?: boolean;
};

async function fetchRaw<T = any>(endpoint: string): Promise<T> {
  let token = await getBearerToken();
  let res = await fetch429(apiUrl(endpoint), { cache: "no-store", headers: { "Authorization": `Bearer ${token}` } });

  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await fetch429(apiUrl(endpoint), { cache: "no-store", headers: { "Authorization": `Bearer ${token}` } });
  }

  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${endpoint}`);
    console.error(`API Error ${endpoint}:`, apiError.message);
    throw apiError;
  }
  return res.json();
}

async function sendJson<T>(
  endpoint: string,
  // DELETE was omitted from this union even though seven call sites use it
  // (soft-deletes for problems, allergies, care plans, templates…). The calls
  // worked — the method string is passed straight through to fetch — but the
  // mismatch surfaced only once tsc was re-enabled.
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body: Record<string, any>,
): Promise<T> {
  let token = await getBearerToken();
  let res = await fetch429(apiUrl(endpoint), {
    method,
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await fetch429(apiUrl(endpoint), {
      method,
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${method} ${endpoint}`);
    console.error(`API Error ${method} ${endpoint}:`, apiError.message);
    throw apiError;
  }

  return res.json();
}

/** Like sendJson, but for endpoints that stream a file (e.g. .docx) instead of
 * JSON — returns the raw blob plus the filename from Content-Disposition. */
async function sendJsonForDownload(
  endpoint: string,
  method: "POST" | "PUT" | "PATCH",
  body: Record<string, any>,
): Promise<{ blob: Blob; filename: string }> {
  let token = await getBearerToken();
  const doFetch = () => fetch429(apiUrl(endpoint), {
    method,
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  let res = await doFetch();

  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await doFetch();
  }

  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${method} ${endpoint}`);
    console.error(`API Error ${method} ${endpoint}:`, apiError.message);
    throw apiError;
  }

  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="?([^"]+)"?/);
  const filename = match ? match[1] : "download";
  const blob = await res.blob();
  return { blob, filename };
}

/** GET a file (e.g. a .docx) with the session token and save it in the browser. */
async function downloadGet(endpoint: string): Promise<void> {
  let token = await getBearerToken();
  const doFetch = () => fetch429(apiUrl(endpoint), { headers: { Authorization: `Bearer ${token}` } });
  let res = await doFetch();
  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await doFetch();
  }
  if (!res.ok) throw await toApiError(res, `Download failed for ${endpoint}`);
  const match = (res.headers.get("Content-Disposition") || "").match(/filename="?([^"]+)"?/);
  triggerBlobDownload(await res.blob(), match ? match[1] : "download");
}

/** GET with the session token and hand back the raw Response - for large files streamed straight to disk. */
async function fetchResponse(endpoint: string): Promise<Response> {
  let token = await getBearerToken();
  const doFetch = () => fetch429(apiUrl(endpoint), { headers: { Authorization: `Bearer ${token}` } });
  let res = await doFetch();
  if (res.status === 401 && await authClient.refresh()) { token = await getBearerToken(); res = await doFetch(); }
  if (!res.ok) throw await toApiError(res, `Download failed for ${endpoint}`);
  return res;
}

/** GET a file (e.g. an inspection photo) with the session token, as a blob - for <img> via URL.createObjectURL. */
async function fetchBlob(endpoint: string): Promise<Blob> {
  let token = await getBearerToken();
  const doFetch = () => fetch429(apiUrl(endpoint), { headers: { Authorization: `Bearer ${token}` } });
  let res = await doFetch();
  if (res.status === 401 && await authClient.refresh()) { token = await getBearerToken(); res = await doFetch(); }
  if (!res.ok) throw await toApiError(res, `Could not load ${endpoint}`);
  return res.blob();
}

/** GET a PDF with the session token and open it in a new tab (falls back to saving it if pop-ups are blocked). */
async function openPdfGet(endpoint: string): Promise<void> {
  const tab = window.open("", "_blank");
  let token = await getBearerToken();
  const doFetch = () => fetch429(apiUrl(endpoint), { headers: { Authorization: `Bearer ${token}` } });
  let res = await doFetch();
  if (res.status === 401 && await authClient.refresh()) { token = await getBearerToken(); res = await doFetch(); }
  if (!res.ok) { tab?.close(); throw await toApiError(res, `Could not open ${endpoint}`); }
  const blob = await res.blob();
  if (tab) tab.location.href = URL.createObjectURL(blob);
  else triggerBlobDownload(blob, "document.pdf");
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function fetchPublicJson<T>(endpoint: string): Promise<T> {
  const res = await fetch429(apiUrl(endpoint), { cache: "no-store" });
  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${endpoint}`);
    console.error(`API Error ${endpoint}:`, apiError.message);
    throw apiError;
  }
  return res.json().then(d => d.data ?? d);
}

async function sendPublicJson<T>(
  endpoint: string,
  method: "POST" | "PUT" | "PATCH",
  body: Record<string, any>,
): Promise<T> {
  const res = await fetch429(apiUrl(endpoint), {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${method} ${endpoint}`);
    console.error(`API Error ${method} ${endpoint}:`, apiError.message);
    throw apiError;
  }
  return res.json();
}

async function sendFormData<T>(
  endpoint: string,
  method: "POST" | "PUT" | "PATCH",
  body: FormData,
): Promise<T> {
  let token = await getBearerToken();
  let res = await fetch429(apiUrl(endpoint), {
    method,
    headers: {
      "Authorization": `Bearer ${token}`,
    },
    body,
  });

  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await fetch429(apiUrl(endpoint), {
      method,
      headers: {
        "Authorization": `Bearer ${token}`,
      },
      body,
    });
  }

  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for ${method} ${endpoint}`);
    console.error(`API Error ${method} ${endpoint}:`, apiError.message);
    throw apiError;
  }

  return res.json();
}

async function sendDelete<T>(endpoint: string): Promise<T> {
  let token = await getBearerToken();
  let res = await fetch429(apiUrl(endpoint), {
    method: "DELETE",
    headers: {
      "Authorization": `Bearer ${token}`,
    },
  });

  if (res.status === 401) {
    const refreshed = await authClient.refresh();
    if (!refreshed) {
      redirectToLoginIfNeeded();
      throw new ApiError("Session expired", 401, "session");
    }
    token = await getBearerToken();
    res = await fetch429(apiUrl(endpoint), {
      method: "DELETE",
      headers: {
        "Authorization": `Bearer ${token}`,
      },
    });
  }

  if (!res.ok) {
    const apiError = await toApiError(res, `Request failed for DELETE ${endpoint}`);
    console.error(`API Error DELETE ${endpoint}:`, apiError.message);
    throw apiError;
  }

  return res.json();
}

export const api = {
  /** Settings > Backups (administrators): nightly database dump + PACS image copy (backend services/backups.py). */
  adminBackups: {
    summary: () => fetchRaw<any>("/admin/backups"),
    saveSettings: (body: { db_enabled: boolean; pacs_enabled: boolean; run_hour: number; keep_last: number }) =>
      sendJson<any>("/admin/backups/settings", "PUT", body),
    run: (what: "DATABASE" | "PACS") => sendJson<any>("/admin/backups/run", "POST", { what }),
    download: (id: string) => fetchResponse(`/admin/backups/${id}/download`),
  },
  // Settings › Hospital rules: the rules one hospital runs one way and another may run another way
  hospitalSettings: {
    list: () => fetchRaw<HospitalSettingsList>("/admin/settings"),
    save: (key: string, value: string) => sendJson<HospitalSettingsList>(`/admin/settings/${key}`, "PUT", { value }),
    // The Workflow page: each workflow as steps (services/workflows.py)
    workflows: () => fetchRaw<WorkflowList>("/admin/settings/workflows"),
    saveWorkflow: (key: string, steps: WorkflowStep[], meta: { name?: string; about?: string } = {}) =>
      sendJson<WorkflowList>(`/admin/settings/workflows/${key}`, "PUT", { steps, ...meta }),
    checkWorkflow: (key: string, steps: WorkflowStep[]) => sendJson<WorkflowCheck>(`/admin/settings/workflows/${key}/check`, "POST", { steps }),
    resetWorkflow: (key: string) => sendJson<WorkflowList>(`/admin/settings/workflows/${key}/reset`, "POST", {}),
    addWorkflow: (body: { name: string; about: string; copy_from: string | null; steps?: WorkflowStep[] }) => sendJson<WorkflowList>("/admin/settings/workflows", "POST", body),
    deleteWorkflow: (key: string) => sendJson<WorkflowList>(`/admin/settings/workflows/${key}`, "DELETE", {}),
    // A new client's first-login checklist (services/client_setup.py); pending is false on a hospital already running
    setup: () => fetchRaw<SetupStatus>("/admin/settings/setup"),
    markSetup: (step: string, done: boolean) => sendJson<SetupStatus>(`/admin/settings/setup/${step}`, "PUT", { done }),
    finishSetup: (pending = false) => sendJson<SetupStatus>("/admin/settings/setup/finish", "POST", { pending }),
    // The release this server runs (deploy/update.sh writes it; deploy/release.sh makes releases)
    version: () => fetchRaw<{ version: string; release: boolean }>("/admin/settings/version"),
    // Settings › Data packs: reference lists that ship with the app (services/packs.py)
    packs: () => fetchRaw<{ packs: DataPack[] }>("/admin/settings/packs"),
    installPack: (key: string, dryRun = false) => sendJson<PackRunResult>(`/admin/settings/packs/${key}/install`, "POST", { dry_run: dryRun }),
  },
  dashboard: {
    inventory: () => fetchJson<InventoryDashboardData>("/dashboard/inventory"),
    workforce: () => fetchJson<WorkforceDashboardData>("/dashboard/workforce"),
    crm: () => fetchJson<any>("/dashboard/crm"),
    alerts: () => fetchJson<Alert[]>("/dashboard/alerts"),
    briefing: () => fetchJson<ExecutiveBriefing>("/dashboard/executive-briefing"),
    finance: () => fetchJson<any>("/dashboard/finance"),
    hospitalStatus: () => fetchJson<any>("/dashboard/hospital-status"),
    /** Executive overview, composed from each module's hub service (services/executive.py). */
    executive: (refresh = false) => fetchRaw<any>(`/dashboard/executive${refresh ? "?refresh=true" : ""}`),
    stockPayers: (refresh = false) => fetchRaw<any>(`/dashboard/stock-payers${refresh ? "?refresh=true" : ""}`),
    /** Revenue by department x payer (6.6): billed per department, by the payer each charge was billed to. */
    revenuePayers: (p: { from?: string; to?: string }) =>
      fetchRaw<any>(`/dashboard/revenue-payers?${new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()}`),
    revenuePayersDetail: (p: { department: string; group?: string; from?: string; to?: string }) =>
      fetchRaw<any>(`/dashboard/revenue-payers/detail?${new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()}`),
    /** Stock spend by department at cost, and what is left on the shelf (6.7 parts 2 and 3). */
    stockDepartments: (refresh = false) => fetchRaw<any>(`/dashboard/stock-departments${refresh ? "?refresh=true" : ""}`),
    stockDepartmentsDetail: (department: string) =>
      fetchRaw<any>(`/dashboard/stock-departments/detail?department=${encodeURIComponent(department)}`),
    stockPayersDetail: (p: { month?: string; payer?: string; formulary_id?: number }) =>
      fetchRaw<any>(`/dashboard/stock-payers/detail?${new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString()}`),
  },
  mdm: {
    departments: () =>
      fetchJson<{ entity_type: string; records: Array<{ id: number; code: string; name: string; short_name?: string }>; count: number }>(
        "/api/v1/mdm/department",
      ),
  },
  roles: {
    list: () => fetchPublicJson<{ roles: string[] }>("/roles"),
  },
  realtime: {
    // Exchanges the caller's JWT (sent properly, in a header) for a
    // short-lived, single-use ticket so the raw access token never has to
    // travel in a WebSocket URL (and therefore never lands in proxy logs).
    getWsTicket: () => sendJson<{ ticket: string; expires_in: number }>("/realtime/ws-ticket", "POST", {}),
  },
  presence: {
    summary: () => fetchRaw<{ count: number; staff: any[] }>("/realtime/presence/summary"),
  },
  capability: {
    proposals: (limit = 50) =>
      fetchJson<{ proposals: any[]; count: number }>(`/capability/proposals?limit=${limit}`),
    signals: (limit = 100, state: "active" | "fixed" | "dismissed" | "all" = "active") =>
      fetchJson<{ signals: any[]; count: number; last_check?: ReliabilityCheck | null }>(`/capability/signals?limit=${limit}&state=${state}`),
    verify: () => sendJson<ReliabilityCheck>("/capability/verify", "POST", {}),
    updateSignalStatus: (id: string, payload: { status: "fixed" | "dismissed" | "open"; notes?: string }) =>
      sendJson<{ updated: boolean; signal_id: string; old_status: string; new_status: string }>(`/capability/signals/${id}/status`, "PATCH", payload),
    discover: () =>
      sendJson<{ signals_ingested: number; proposals_created: number; proposals: string[] }>("/capability/discover", "POST", {}),
    updateProposalStatus: (id: string, payload: { status: string; notes?: string }) =>
      sendJson<{ updated: boolean; proposal_id: string; old_status: string; new_status: string }>(`/capability/proposals/${id}/status`, "PATCH", payload),
  },
  publicDepartments: {
    list: () => fetchPublicJson<{ records: Array<{ id: number; code: string; name: string; short_name?: string }> }>("/departments"),
  },
  registrations: {
    submit: (payload: {
      email: string;
      password: string;
      full_name: string;
      role: string;
      department: string;
      designation?: string;
      phone?: string;
      kyc_details?: Record<string, string>;
    }) => sendPublicJson<{ status: string; registration_id: string }>("/register", "POST", payload),
    // fetchRaw, not fetchJson — fetchJson unwraps `{data: [...]}` down to the
    // bare array, and AdminRegistrations.tsx reads `.data` off the *result*
    // (expecting the wrapper), so fetchJson here silently made the pending
    // list always resolve to []. See the same landmine fixed in staff.getMe().
    list: (status: string = "pending") => fetchRaw<{ data: any[] }>(`/staff/registrations?status=${status}`),
    detail: (id: string) => fetchRaw<{ data: any }>(`/staff/registrations/${encodeURIComponent(id)}`),
    /** HR records this person may already have (same email / same name), so approval links rather than duplicates. */
    hrMatches: (id: string) => fetchRaw<{ data: any[] }>(`/staff/registrations/${encodeURIComponent(id)}/hr-matches`),
    approve: (id: string, payload: { department_id_override?: number; approval_reason: string; attestation_text: string; link_staff_id?: string; create_new?: boolean }) =>
      sendJson<{ status: string; mode: string; staff_id: string; user_id: string; filled: string[] }>(`/staff/registrations/${encodeURIComponent(id)}/approve`, "POST", payload),
    reject: (id: string, payload: { reason: string }) =>
      sendJson<{ status: string }>(`/staff/registrations/${encodeURIComponent(id)}/reject`, "POST", payload),
  },
  staff: {
    // fetchJson unwraps to `d.data ?? d` — wrong here, since this response
    // carries profile_complete as a SIBLING of `data`, not inside it. Whenever
    // a staff row already exists, fetchJson would silently discard
    // profile_complete and return just the raw profile row, making
    // `res.profile_complete` always undefined and re-triggering ProfileSetup
    // (and, downstream, the tour) on every reload. fetchRaw returns the
    // response body untouched.
    getMe: () => fetchRaw<{ data: any; profile_complete: boolean }>("/staff/me"),
    /** The admin features this person has (an admin: all), e.g. prices (22 Dec 2026). */
    myGrants: () => fetchRaw<{ grants: string[]; prices: boolean; own_prices: boolean; own_lists: string[]; catalog: { key: string; label: string; about: string }[] }>("/staff/me/grants"),
    ensureProfile: (payload: Record<string, any>) =>
      sendJson<{ data: any; profile_complete: boolean }>("/staff/me/ensure-profile", "POST", payload),
    updateProfile: (payload: Record<string, any>) =>
      sendJson<{ data: any; profile_complete: boolean }>("/staff/me/profile", "PATCH", payload),
    updateTourState: (payload: Record<string, any>) =>
      sendJson<{ data: any }>("/staff/me/tour", "PATCH", payload),
    // Doctor signature: upload once, then it is stamped on anything you sign.
    // My details (5 Dec): the staff member fills in their own phone and essentials; HR reads them
    getMyDetails: () => fetchRaw<any>("/staff/me/details"),
    putMyDetails: (p: Record<string, any>) => sendJson<any>("/staff/me/details", "PUT", p),
    putMySignaturePreferences: (p: { show_name: boolean }) => sendJson<any>('/staff/me/signature/preferences', 'PUT', p),
    getMySignature: () =>
      fetchRaw<{ signature: { image_data: string; mime_type: string; updated_at: string } | null; show_name?: boolean }>("/staff/me/signature"),
    putMySignature: (image: string) =>
      sendJson<{ ok: boolean; updated_at: string }>("/staff/me/signature", "PUT", { image }),
    deleteMySignature: () =>
      sendJson<{ ok: boolean }>("/staff/me/signature", "DELETE", {}),
    list: (dept?: string) => fetchJson<StaffMember[]>(`/staff${dept ? `?department=${dept}` : ""}`),
    snapshot: () => fetchJson<StaffMember[]>(`/staff/snapshot`),
    // Server-side shift state, so a shift survives a device change and can
    // legitimately span days.
    clockStatus: () => fetchRaw<any>('/staff/clock/status'),
    clockIn: (note?: string) => sendJson<any>('/staff/clock/in', 'POST', { note }),
    clockOut: (note?: string) => sendJson<any>('/staff/clock/out', 'POST', { note }),
    clockCancel: () => sendJson<any>('/staff/clock/cancel', 'POST', {}),
    timesheets: (department?: string, limit: number = 50) =>
      fetchJson<any[]>(`/timesheets${department ? `?department=${encodeURIComponent(department)}&limit=${limit}` : `?limit=${limit}`}`),
    submitTimesheet: (payload: {
      staff_id: string;
      date: string;
      hours_worked: number;
      department: string;
      activity_note?: string;
    }) => sendJson<{ success: boolean; data: any }>("/timesheets", "POST", payload),
    create: (payload: { full_name: string; email: string; department: string; role?: string }) =>
      sendJson<{ success: boolean; data: any }>("/staff", "POST", payload),
    dashboard: (userId: string) => fetchRaw<any>(`/staff/${encodeURIComponent(userId)}/dashboard`),
    createTask: (userId: string, payload: Record<string, any>) =>
      sendJson<any>(`/staff/${encodeURIComponent(userId)}/tasks`, "POST", payload),
    updateTask: (userId: string, taskId: string, payload: Record<string, any>) =>
      sendJson<any>(`/staff/${encodeURIComponent(userId)}/tasks/${encodeURIComponent(taskId)}`, "PUT", payload),
  },
  sage: {
    /** @deprecated use importJobs() */
    history: () => fetchJson<any[]>("/sage/history"),
    importJobs: (limit = 20) =>
      fetchJson<{ data: any[] }>(`/imports/jobs?limit=${limit}&domain=sage`),
    supportedTypes: () =>
      Promise.resolve({ file_types: ["customers", "ar", "ap", "gl", "inventory", "staff"] }),
  },
  audit: {
    logs: () => fetchJson<any[]>("/audit/logs"),
    // SDIL — Data intelligence / relationship integrity audit
    integrity: () => fetchRaw<any>('/audit/integrity'),
    run: () => sendJson<any>('/audit/run', 'POST', {}),
  },
  workflow: {
     pending: () => fetchJson<any[]>("/workflow/pending"),
     approve: (
      intentId: string,
      approved: boolean,
      approverNote?: string | null,
      approvalReason?: string | null,
      attestationText?: string | null,
    ) =>
      sendJson<any>("/workflow/approve", "POST", {
        intent_id: intentId,
        approved,
        approver_note: approverNote ?? null,
        approval_reason: approvalReason ?? null,
        attestation_text: attestationText ?? null,
      }),
  },
  users: {
    list: async (limit: number = 100) => {
      const payload = await fetchRaw<{ users?: any[] }>(`/users?limit=${limit}`);
      return Array.isArray(payload?.users) ? payload.users : [];
    },
    /** Lightweight user list for task/project assignment dropdowns.
     *  Accessible by admin, management, manager, hr, finance. */
    idleSignOut: () => fetchRaw<{ minutes: number }>("/users/idle-sign-out"),
    setIdleSignOut: (minutes: number) => sendJson<{ minutes: number }>("/users/idle-sign-out", "PUT", { minutes }),
    directory: () => fetchRaw<Array<{ id: string; email: string; display_name?: string; roles: string[] }>>("/users/directory"),
    /** The role catalogue (what each role opens) and the HR units, for User Access. */
    roles: () => fetchRaw<{ roles: Array<{ key: string; label: string; team: string; about: string }>; units: string[]; temp_passwords?: boolean }>("/users/roles"),
    create: (payload: {
      email: string;
      password?: string;
      personal_email?: string;
      send_credentials_to?: "personal" | "work";
      roles: string[];
      approval_reason: string;
      attestation_text: string;
      full_name?: string;
      unit?: string;
      job_title?: string;
      hidden_pages?: string[];
      books_companies?: string[];
    }) => sendJson<any>("/users", "POST", payload),
    resetPassword: (
      userId: string,
      payload: {
        password: string;
        approval_reason: string;
        attestation_text: string;
        must_change?: boolean;
      },
    ) => sendJson<any>(`/users/${userId}/password`, "PUT", payload),
    // Items 5.1 / 5.2: personal email, emailed sign-in details, choosing your own password
    setPersonalEmail: (userId: string, personal_email: string | null) =>
      sendJson<{ personal_email: string | null }>(`/users/${userId}/personal-email`, "PUT", { personal_email }),
    sendCredentials: (userId: string, p: { to: "personal" | "work"; reason?: string; password?: string }) =>
      sendJson<{ ok: boolean; to: string; valid_hours: number }>(`/users/${userId}/send-credentials`, "POST", p),
    // 8 Dec 2026: every detail of a login is editable after creation, and a login can be deleted
    updateDetails: (userId: string, p: { email?: string; full_name?: string; unit?: string | null; job_title?: string | null;
                                         phone?: string | null; personal_email?: string | null; reason?: string }) =>
      sendJson<{ user_id: string; email: string; changes: Record<string, [any, any]> }>(`/users/${userId}/details`, "PATCH", p),
    remove: (userId: string, p: { reason: string; remove_hr: boolean; confirm_email: string }) =>
      sendJson<{ email: string; hr_record: "kept" | "removed" | "none" }>(`/users/${userId}/delete`, "POST", p),
    changeOwnPassword: (p: { current_password: string; new_password: string }) => sendJson<{ ok: boolean }>("/auth/password", "POST", p),
    setStatus: (
      userId: string,
      payload: {
        is_active: boolean;
        approval_reason: string;
        attestation_text: string;
      },
    ) => sendJson<any>(`/users/${userId}/status`, "PATCH", payload),
    /** Whose books they may open: RHL (Roy Books), SCN (Scancare Books). */
    setBooks: (userId: string, companies: string[], reason: string) => sendJson<any>(`/users/${userId}/books`, "PATCH", { companies, reason }),
    /** Admin features given to this person whatever their roles, e.g. prices (22 Dec 2026). */
    setGrants: (userId: string, grants: string[], reason: string) => sendJson<any>(`/users/${userId}/grants`, "PATCH", { grants, reason }),
    setRoles: (userId: string, roles: string[], reason: string, hidden_pages?: string[]) =>
      sendJson<any>(`/users/${userId}/roles`, "PATCH", { roles, reason, hidden_pages }),
  },
  /** Clinical Follow-up module (gated by a per-user entitlement, enforced server-side). */
  clinicalFollowup: {
    /** Whether the current user may see/open the module, and in which tenant. Never 403s. */
    access: () => fetchRaw<{ granted: boolean; organisation?: string | null; organisation_code?: string | null; facility?: string | null }>("/clinical-followup/access"),
    /** Role-scoped landing summary (403 if not entitled). */
    summary: () => fetchRaw<any>("/clinical-followup/summary"),
    dashboard: () => fetchRaw<any>("/clinical-followup/dashboard"),
    /** The urology desk (22 Dec 2026): today's urology patients, urology's money today, and the follow-up tiles. */
    urologyToday: () => fetchRaw<any>("/clinical-followup/urology/today"),
    patients: {
      search: (q: string) => fetchRaw<{ patients: any[] }>(`/clinical-followup/patients/search?q=${encodeURIComponent(q)}`),
      summary: (id: number | string) => fetchRaw<any>(`/clinical-followup/patients/${id}/summary`),
      /** The patient's lab tests and scans ordered at Royan (last four months), for a follow-up. */
      royanOrders: (id: number | string) => fetchRaw<{ orders: any[] }>(`/clinical-followup/patients/${id}/royan-orders`),
    },
    staff: () => fetchRaw<{ staff: Array<{ id: string; email: string; roles: string[] }> }>("/clinical-followup/staff"),
    stents: {
      list: (filter = "in_situ", patientId?: number) => fetchRaw<{ stents: any[] }>(`/clinical-followup/stents?filter=${filter}${patientId ? `&patient_id=${patientId}` : ""}`),
      get: (id: number | string) => fetchRaw<any>(`/clinical-followup/stents/${id}`),
      create: (body: Record<string, any>) => sendJson<any>("/clinical-followup/stents", "POST", body),
      update: (id: number | string, body: Record<string, any>) => sendJson<any>(`/clinical-followup/stents/${id}`, "PATCH", body),
      remove: (id: number | string, body: { removed_at: string; detail?: string }) => sendJson<any>(`/clinical-followup/stents/${id}/remove`, "POST", body),
      exchange: (id: number | string, body: Record<string, any>) => sendJson<any>(`/clinical-followup/stents/${id}/exchange`, "POST", body),
      runReminders: () => sendJson<any>("/clinical-followup/stents/run-reminders", "POST", {}),
    },
    episodes: {
      list: (params?: { queue?: string; q?: string; limit?: number; offset?: number }) => {
        const qs = new URLSearchParams();
        if (params?.queue) qs.set("queue", params.queue);
        if (params?.q) qs.set("q", params.q);
        if (params?.limit) qs.set("limit", String(params.limit));
        if (params?.offset) qs.set("offset", String(params.offset));
        const s = qs.toString();
        return fetchRaw<any>("/clinical-followup/episodes" + (s ? "?" + s : ""));
      },
      get: (id: number | string) => fetchRaw<any>(`/clinical-followup/episodes/${id}`),
      create: (body: { patient_id: number; title?: string; priority?: string; encounter_id?: number }) =>
        sendJson<any>("/clinical-followup/episodes", "POST", body),
      addInvestigation: (episodeId: number | string, body: { type: string; test_name: string; test_code?: string; required_for_readiness?: boolean; priority?: string }) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/investigations`, "POST", body),
      /** Several at once (22 Dec 2026): Royan's own orders (complete by themselves) or tests done elsewhere. */
      addInvestigations: (episodeId: number | string, items: Array<{ type: string; test_name: string; source_table?: string; source_id?: number; done_outside?: boolean; expected_by?: string; required_for_readiness?: boolean }>) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/investigations/batch`, "POST", { items }),
      review: (episodeId: number | string, body: { outcome: string; notes?: string }) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/review`, "POST", body),
      contact: (episodeId: number | string, body: { method: string; outcome: string; notes?: string; next_action_at?: string }) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/contact`, "POST", body),
      earlyContact: (episodeId: number | string, reason: string) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/early-contact`, "POST", { reason }),
      complete: (episodeId: number | string, reason: string) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/complete`, "POST", { reason }),
      setRequirement: (episodeId: number | string, body: { investigation_id: number; membership_status: string; reason?: string }) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/requirement`, "POST", body),
      reassign: (episodeId: number | string, body: { owner_user_id?: string; owner_team?: string; reason: string }) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/reassign`, "POST", body),
    },
    investigations: {
      setStatus: (id: number | string, status: string) => sendJson<any>(`/clinical-followup/investigations/${id}/status`, "PATCH", { status }),
      enterResult: (id: number | string, body: { result_summary?: string; result_payload?: Record<string, any>; interpretation?: string; finalise: boolean; amend_reason?: string }) =>
        sendJson<any>(`/clinical-followup/investigations/${id}/result`, "POST", body),
    },
    notifications: {
      list: (unreadOnly = false) => fetchRaw<{ notifications: any[] }>(`/clinical-followup/notifications${unreadOnly ? "?unread_only=true" : ""}`),
      ack: (id: number | string) => sendJson<any>(`/clinical-followup/notifications/${id}/ack`, "POST", {}),
    },
    finance: {
      summary: () => fetchRaw<any>("/clinical-followup/finance/summary"),
      charges: (params?: { status?: string }) => fetchRaw<{ charges: any[] }>(`/clinical-followup/charges${params?.status ? `?status=${encodeURIComponent(params.status)}` : ""}`),
      episodeCharges: (episodeId: number | string) => fetchRaw<{ charges: any[] }>(`/clinical-followup/episodes/${episodeId}/charges`),
      addCharge: (episodeId: number | string, body: { description: string; amount?: number; unit_amount?: number; quantity?: number; service_code?: string; investigation_id?: number }) =>
        sendJson<any>(`/clinical-followup/episodes/${episodeId}/charges`, "POST", body),
      voidCharge: (id: number | string, reason: string) => sendJson<any>(`/clinical-followup/charges/${id}/void?reason=${encodeURIComponent(reason)}`, "POST", {}),
      postToLedger: () => sendJson<any>("/clinical-followup/finance/post", "POST", {}),
      recordPayment: (body: { patient_id: number; amount: number; method?: string; reference?: string }) =>
        sendJson<any>("/clinical-followup/finance/receipts", "POST", body),
    },
    settings: {
      get: () => fetchRaw<any>("/clinical-followup/settings"),
      update: (body: Record<string, any>) => sendJson<any>("/clinical-followup/settings", "PATCH", body),
    },
    admin: {
      setupBooks: () => sendJson<any>("/clinical-followup/admin/setup-books", "POST", {}),
      grants: () => fetchRaw<{ grants: any[] }>("/clinical-followup/admin/grants"),
      grant: (userId: string, reason: string) => sendJson<any>("/clinical-followup/admin/grants", "POST", { user_id: userId, reason }),
      revoke: (userId: string, reason: string) =>
        sendJson<any>(`/clinical-followup/admin/grants/${userId}?reason=${encodeURIComponent(reason)}`, "DELETE", {}),
    },
  },
  imports: {
    sage: (payload: FormData, asyncMode: boolean = false) =>
      sendFormData<any>(`/sage/import${asyncMode ? "?async_mode=true" : ""}`, "POST", payload),
    /**
     * Upload a single Sage CSV file for one document type.
     * POST /sage/import/csv  { file_type, file }
     */
    importCsv: (fileType: string, file: File) => {
      const fd = new FormData();
      fd.append("file_type", fileType);
      fd.append("file", file);
      return sendFormData<{
        file_type: string;
        target_table: string;
        batch_id: string;
        rows_parsed: number;
        rows_inserted: number;
        validation_error_count: number;
        validation_errors: string[];
        status: string;
        imported_at: string;
      }>("/sage/import/csv", "POST", fd);
    },
    hr: (payload: FormData, asyncMode: boolean = false) =>
      sendFormData<any>(`/hr/import${asyncMode ? "?async_mode=true" : ""}`, "POST", payload),
    ops: (payload: FormData, asyncMode: boolean = false) =>
      sendFormData<any>(`/ops/import${asyncMode ? "?async_mode=true" : ""}`, "POST", payload),
    crm: (payload: FormData, asyncMode: boolean = false) =>
      sendFormData<any>(`/crm/import${asyncMode ? "?async_mode=true" : ""}`, "POST", payload),
  },
  finance: {
    gl: () => fetchJson<any[]>("/analytics/gl"),
    trend: () => fetchJson<any>("/analytics/trend"),
    transactions: () => fetchJson<any[]>("/analytics/transactions"),
    profitability: () => fetchJson<any>("/analytics/profitability"),
    arAging: () => fetchRaw<any>("/reports/ar_aging"),
    arAgingCustomers: (bucket: string) =>
      fetchRaw<any>(`/reports/ar_aging/customers?bucket=${encodeURIComponent(bucket)}`),

    // --- Tier-1 Finance Module (from 078 requirements) ---

    /** Unified AR aging: buckets + per-customer rows + triggered alerts */
    arAgingDetail: (bucket?: string) => {
      const q = bucket ? `?bucket=${encodeURIComponent(bucket)}` : "";
      return fetchRaw<any>(`/finance/ar/aging${q}`);
    },

    /** List active alert rules + unacknowledged events */
    listArAlerts: () => fetchRaw<any>("/finance/ar/alerts"),
    /** Create a new threshold alert rule */
    createArAlert: (payload: {
      threshold_amount: number;
      days_overdue_min?: number;
      customer_id?: string;
      description?: string;
      notify_emails?: string[];
    }) => sendJson<any>("/finance/ar/alerts", "POST", payload),
    /** Deactivate an alert rule */
    deleteArAlert: (ruleId: string) => sendDelete<any>(`/finance/ar/alerts/${encodeURIComponent(ruleId)}`),
    /** Acknowledge (dismiss) a triggered alert event */
    ackAlertEvent: (eventId: string) => sendJson<any>(`/finance/ar/alerts/${encodeURIComponent(eventId)}/ack`, "POST", {}),

    /** Invoice-to-payment matching */
    matchInvoices: (payload: { period?: string }) =>
      sendJson<any>("/finance/ar/match", "POST", payload),

    /** P&L from GL journal entries */
    pl: (period?: string) => {
      const q = period ? `?period=${encodeURIComponent(period)}` : "";
      return fetchRaw<any>(`/finance/reports/pl${q}`);
    },
    /** P&L as audit-stamped PDF — returns URL for direct browser download */
    plPdfUrl: (period?: string) => {
      const q = period ? `?period=${encodeURIComponent(period)}` : "";
      return `/finance/reports/pl/pdf${q}`;
    },

    /** Audit export log */
    exportLog: (limit = 50) => fetchRaw<any>(`/finance/exports/log?limit=${limit}`),

    /** Tier-2: 12-week rolling cash flow forecast */
    cashflowForecast: (weeks = 12) => fetchRaw<any>(`/finance/forecast/cashflow?weeks=${weeks}`),

    /** Tier-2: Payroll summary + period variance */
    payrollSummary: (period?: string) => {
      const q = period ? `?period=${encodeURIComponent(period)}` : "";
      return fetchRaw<any>(`/finance/payroll/summary${q}`);
    },

    /** Tier-2: Payroll PDF download URL (caller fetches with auth header) */
    payrollPdfUrl: (period?: string) => {
      const q = period ? `?period=${encodeURIComponent(period)}` : "";
      return `/finance/payroll/pdf${q}`;
    },

    // -----------------------------------------------------------------------
    // Tier 3 — Vendor Payment Approval Workflow
    // -----------------------------------------------------------------------

    /** List vendor payment requests. Optional status filter. */
    listVendorPayments: (status?: string, limit = 50, offset = 0) => {
      const p = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (status) p.set("status", status);
      return fetchRaw<any>(`/finance/vendor/payments?${p}`);
    },

    /** Create a new vendor payment request. */
    createVendorPayment: (payload: {
      vendor_id: string;
      vendor_name?: string;
      amount: number;
      currency?: string;
      payment_date?: string;
      reference?: string;
      description?: string;
    }) => sendJson<any>("/finance/vendor/payments", "POST", payload),

    /** Approve a pending vendor payment. */
    approveVendorPayment: (id: string, note?: string) =>
      sendJson<any>(`/finance/vendor/payments/${id}/approve`, "PATCH", { note: note ?? null }),

    /** Reject a vendor payment. */
    rejectVendorPayment: (id: string, note?: string) =>
      sendJson<any>(`/finance/vendor/payments/${id}/reject`, "PATCH", { note: note ?? null }),

    /** Mark an approved vendor payment as paid. */
    markVendorPaymentPaid: (id: string) =>
      sendJson<any>(`/finance/vendor/payments/${id}/mark-paid`, "PATCH", {}),

    /** Cancel (soft-delete) a pending vendor payment. */
    cancelVendorPayment: (id: string) =>
      sendDelete<any>(`/finance/vendor/payments/${id}`),

    // -----------------------------------------------------------------------
    // Tier 3 — Credit Risk Scoring
    // -----------------------------------------------------------------------

    /** Get credit risk scores for all customers. */
    creditRiskScores: () => fetchRaw<any>("/finance/credit/risk"),

    // -----------------------------------------------------------------------
    // Tier 3 — Budget vs. Actual
    // -----------------------------------------------------------------------

    /** List budget targets, optional period/department filters. */
    listBudgetTargets: (period?: string, department?: string) => {
      const p = new URLSearchParams();
      if (period) p.set("period", period);
      if (department) p.set("department", department);
      return fetchRaw<any>(`/finance/budget/targets${p.toString() ? "?" + p : ""}`);
    },

    /** Upsert a budget target. */
    upsertBudgetTarget: (payload: {
      department: string;
      category?: string;
      period: string;
      budgeted_amount: number;
      note?: string;
    }) => sendJson<any>("/finance/budget/targets", "POST", payload),

    /** Delete a budget target by ID. */
    deleteBudgetTarget: (id: string) => sendDelete<any>(`/finance/budget/targets/${id}`),

    /** Get budget vs. actual variance for a period. */
    budgetVariance: (period?: string) => {
      const q = period ? `?period=${encodeURIComponent(period)}` : "";
      return fetchRaw<any>(`/finance/budget/variance${q}`);
    },

    /** Per-department revenue, broken down by payer type (HMO/Staff/Private). */
    departmentSummary: (params?: { date_from?: string; date_to?: string; department?: string }) => {
      const q = new URLSearchParams();
      if (params?.date_from) q.set("date_from", params.date_from);
      if (params?.date_to) q.set("date_to", params.date_to);
      if (params?.department) q.set("department", params.department);
      const s = q.toString();
      return fetchRaw<any>(`/finance/department-summary${s ? "?" + s : ""}`);
    },

    /** Patients segregated per HMO for a given month, with billing totals. */
    hmoMonthlySegregation: (month?: string) => {
      const q = month ? `?month=${encodeURIComponent(month)}` : "";
      return fetchRaw<any>(`/finance/hmo/monthly-segregation${q}`);
    },

    /** Full itemized billing detail for one encounter (HMO drill-down popup). */
    hmoEncounterDetail: (encounterId: number | string) =>
      fetchRaw<any>(`/finance/hmo/encounter-detail/${encounterId}`),
  },
  intelligence: {
    executiveSummary: () => fetchRaw<ExecutiveSummaryResponse>("/intelligence/executive_summary"),
    riskSignals: () => fetchRaw<RiskSignalsResponse>("/intelligence/risk_signals"),
    recommendations: () => fetchRaw<RecommendationsResponse>("/intelligence/recommendations"),
    anomalies: () => fetchRaw<AnomaliesResponse>("/intelligence/anomalies"),
  },
  analytics: {
    arTrends: (periods: number = 6) => fetchRaw<ArTrendsResponse>(`/analytics/ar_trends?periods=${periods}`),
  },
  crm: {
    riskScores: () => fetchRaw<any>("/crm/risk_scores"),
  },
  threads: {
    list: () => fetchRaw<any[]>("/threads"),
    listChannels: () => fetchRaw<any[]>("/threads/channels"),
    createChannel: (payload: {
      title: string;
      channel_key: string;
      member_ids?: string[];
      context_type?: string;
      context_id?: string;
    }) => sendJson<any>("/threads/channels", "POST", payload),
    listMessages: (threadId: string, limit: number = 100, offset: number = 0) =>
      fetchRaw<any[]>(`/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}&offset=${offset}`),
    postMessage: (threadId: string, payload: { content: string; metadata?: Record<string, any> }) =>
      sendJson<any>(`/threads/${encodeURIComponent(threadId)}/messages`, "POST", payload),
    addMember: (threadId: string, payload: { user_id: string; role?: string }) =>
      sendJson<any>(`/threads/${encodeURIComponent(threadId)}/members`, "POST", payload),
    removeMember: (threadId: string, userId: string) =>
      sendDelete<any>(`/threads/${encodeURIComponent(threadId)}/members/${encodeURIComponent(userId)}`),
    setPresence: (threadId: string, status: "online" | "away" | "offline") =>
      sendJson<any>(`/threads/${encodeURIComponent(threadId)}/presence`, "POST", { status }),
    getPresence: (threadId: string) => fetchRaw<any[]>(`/threads/${encodeURIComponent(threadId)}/presence`),
    markRead: (threadId: string, last_read_message_id?: string) =>
      sendJson<any>(`/threads/${encodeURIComponent(threadId)}/read`, "POST", { last_read_message_id }),
    unreadSummary: () => fetchRaw<{ items: any[] }>("/threads/unread/summary"),
  },
  leadFinder: {
    sourceProspects: (payload: {
      industry?: string;
      region?: string;
      source?: string;
      limit?: number;
      seed_companies?: Array<Record<string, any>>;
    }) => sendJson<any>("/crm/lead-finder/prospects/source", "POST", payload),
    scoreIngestProspect: (
      prospectId: string,
      payload: {
        expected_value?: number;
        urgency?: "low" | "medium" | "high";
        fit_signals?: Record<string, any>;
        source?: string;
        assigned_rep?: string;
        stage?: string;
      },
    ) => sendJson<any>(`/crm/lead-finder/prospects/${encodeURIComponent(prospectId)}/score-ingest`, "POST", payload),
    assignLead: (payload: {
      lead_id: number;
      rep_user_id: string;
      follow_up_type?: string;
      follow_up_hours?: number;
      notes?: string;
    }) => sendJson<any>("/crm/lead-finder/assign", "POST", payload),
    pipeline: (limit: number = 100) => fetchRaw<any>(`/crm/lead-finder/pipeline?limit=${limit}`),

    /** Google Places-powered location search (mock fallback when no API key) */
    searchByLocation: (payload: {
      location: string;
      business_type?: string;
      radius_m?: number;
      limit?: number;
      industry?: string;
      region?: string;
    }) => sendJson<any>("/crm/lead-finder/search", "POST", payload),

    /** Download all prospects as CSV — returns a fetch Response (caller handles blob) */
    exportProspects: (limit: number = 1000) =>
      fetchRaw<any>(`/crm/lead-finder/export?limit=${limit}`),
  },
  events: {
    trace: (eventId: string) => fetchRaw<any>(`/events/${encodeURIComponent(eventId)}/trace`),
  },
  kg: {
    nodes: (params?: { node_type?: string; search?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.node_type) q.set("node_type", params.node_type);
      if (params?.search) q.set("search", params.search);
      q.set("limit", String(params?.limit ?? 100));
      return fetchRaw<{ count: number; nodes: any[] }>(`/kg/nodes?${q.toString()}`);
    },
    subgraph: (nodeId: number, params?: { depth?: number; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.depth != null) q.set("depth", String(params.depth));
      if (params?.limit != null) q.set("limit", String(params.limit));
      const query = q.toString();
      return fetchRaw<any>(`/kg/subgraph/${nodeId}${query ? `?${query}` : ""}`);
    },
    reason: (payload: {
      source_node_id: number;
      target_node_id: number;
      max_depth?: number;
      edge_types?: string[];
      limit?: number;
    }) => sendJson<any>("/kg/reason", "POST", payload),
  },
  leads: {
    // Create a lead via existing backend `/submit_lead`
    create: (payload: Record<string, any>) => sendJson<any>("/submit_lead", "POST", payload),
    // Try to fetch a lead by id (backend route optional)
    get: (leadId: number) => fetchJson<any>(`/leads/${leadId}`),
    // Admin list (backend may expose `/admin/leads` in future)
    list: (limit: number = 100) => fetchJson<any[]>(`/admin/leads?limit=${limit}`),
  },
  orders: {
    // Submit order endpoint (uses `lead_id` when present)
    submit: (payload: Record<string, any>) => sendJson<any>("/submit_order", "POST", payload),
    // Recent orders list (backend route optional)
    recent: (limit: number = 50) => fetchJson<any[]>(`/orders?limit=${limit}`),
  },
  procurement: {
    shipments: (params?: { status?: string; supplier_name?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.status) q.set("status", params.status);
      if (params?.supplier_name) q.set("supplier_name", params.supplier_name);
      q.set("limit", String(params?.limit ?? 100));
      return fetchRaw<{ data: ProcurementShipment[]; count: number }>(`/procurement/import-agent/shipments?${q.toString()}`);
    },
    analyze: (payload?: { threshold_days?: number; daily_cost?: number }) =>
      sendJson<{ data: ProcurementAnalysis }>("/procurement/import-agent/analyze", "POST", payload ?? {}),
    scorecard: () =>
      fetchRaw<{ data: SupplierScorecardRow[] }>("/procurement/import-agent/scorecard"),
    transition: (shipmentId: string, payload: { next_status: string; reason?: string }) =>
      sendJson<{ data: ProcurementShipment }>(`/procurement/import-agent/shipments/${shipmentId}/status`, "PATCH", payload),
    escalate: (
      shipmentId: string,
      payload?: { reason?: string; notify_regulatory?: boolean; notify_executive_dashboard?: boolean },
    ) =>
      sendJson<{ status: string; shipment_id: string; reason: string }>(
        `/procurement/import-agent/shipments/${shipmentId}/escalate`,
        "POST",
        payload ?? {},
      ),
  },
    ops: {
      kpis: () => fetchRaw<OpsKpis>("/ops/kpis"),
      forecastStockTurnover: (window: number = 3, horizon: number = 3) =>
        fetchRaw<OpsForecast>(`/ops/forecast/stock_turnover?window=${window}&horizon=${horizon}`),
    },
  inventory: {
    stock: async (skus?: string[]) => {
      // TODO: support skus param via POST body if needed
      const data = await fetchRaw("/stock");
      return data.stock as any[];
    },
    latestSnapshot: () => fetchJson<any[]>("/stock"),
    // simple search endpoint used by staff UI autocomplete
    search: (query: string) => fetchJson<any[]>(`/inventory?query=${encodeURIComponent(query)}`),
    recordMovement: (payload: {
      item_id: string;
      change: number;
      movement_type: string;
      source?: string;
      destination?: string;
      created_by?: string;
      metadata?: Record<string, any>;
    }) => sendJson<{ status: string; movement: any }>("/inventory/movements", "POST", payload),
  },
  projects: {
    readiness: () => fetchRaw<{ ready: boolean; reason?: string; checks?: Record<string, boolean> }>("/controls/readiness"),
    list: (limit: number = 50, status?: string) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (status) q.set("status", status);
      return fetchRaw<{ data: any[] }>(`/controls/projects?${q.toString()}`).then(r => r.data);
    },
    create: (payload: {
      name: string;
      description?: string;
      status?: string;
      activity_type?: string;
      supplier_name?: string;
      assigned_staff_id?: string;
      workflow_stage?: string;
      po_reference?: string;
      temperature_profile?: string;
      nafdac_sampling_status?: string;
      quality_check_status?: string;
      quality_notes?: string;
    }) =>
      sendJson<any>("/controls/projects", "POST", payload).then((r) => r?.data ?? r),
    transitionStage: (
      projectId: string,
      payload: {
        workflow_stage: string;
        reason_code?: string;
        nafdac_sampling_status?: string;
        quality_check_status?: string;
        quality_notes?: string;
      },
    ) =>
      sendJson<any>(`/controls/projects/${encodeURIComponent(projectId)}/stage`, "POST", payload)
        .then((r) => r?.data ?? r),
  },
  suppliers: {
    list: () => fetchRaw<any[]>("/suppliers"),
    create: (payload: Record<string, any>) => sendJson<any>("/suppliers", "POST", payload),
    metrics: (supplierName: string) =>
      fetchRaw<any>(`/suppliers/${encodeURIComponent(supplierName)}/metrics`),
  },
  calendar: {
    /** mine: only events I attend or created (My Schedule). */
    list: (month?: string, mine = false) => {
      const qs = new URLSearchParams();
      if (month) qs.set("month", month);
      if (mine) qs.set("mine", "true");
      return fetchRaw<{ events: any[] }>(`/calendar/events${qs.toString() ? `?${qs}` : ""}`);
    },
    create: (payload: {
      title: string;
      description?: string;
      event_type?: string;
      start_time: string;
      end_time?: string;
      location?: string;
      all_day?: boolean;
      metadata?: Record<string, any>;
    }) => sendJson<{ data: any }>("/calendar/events", "POST", payload),
    update: (eventId: string, payload: Record<string, any>) =>
      sendJson<{ data: any }>(`/calendar/events/${eventId}`, "PATCH", payload),
    delete: (eventId: string) =>
      sendDelete<{ status: string }>(`/calendar/events/${eventId}`),
    /** Pharma logistics: returns batches expiring within window_days (default 30). */
    logisticsAlerts: (windowDays = 30) =>
      fetchRaw<{
        alerts: Array<{
          event_id: string;
          title: string;
          event_type: string;
          batch_id?: string;
          product_name?: string;
          expiry_date: string;
          days_until_expiry: number;
          is_cold_chain: boolean;
          is_nafdac_regulated: boolean;
        }>;
        total: number;
        window_days: number;
      }>(`/calendar/logistics/alerts?window_days=${windowDays}`),
  },
  tasks: {
    /** mine: only tasks assigned to me or created by me (My Schedule). */
    list: (status?: string, mine = false) => {
      const qs = new URLSearchParams();
      if (status) qs.set("status", status);
      if (mine) qs.set("mine", "true");
      return fetchRaw<{ tasks: any[] }>(`/tasks${qs.toString() ? `?${qs}` : ""}`);
    },
    create: (payload: {
      title: string;
      description?: string;
      priority?: string;
      due_date?: string;
      assigned_to?: string;
    }) => sendJson<{ data: any }>("/tasks", "POST", payload),
    update: (taskId: string, payload: Record<string, any>) =>
      sendJson<{ data: any }>(`/tasks/${taskId}`, "PATCH", payload),
    delete: (taskId: string) =>
      sendDelete<{ status: string }>(`/tasks/${taskId}`),
  },
  agents: {
    list: () => fetchRaw<{ agents: any[]; count: number }>("/agents/list"),
    execute: (question: string, mode?: string) =>
      sendJson<{
        agents_executed: string[];
        merged: any;
        insights: any[];
        errors?: any[];
      }>("/agents/execute", "POST", { question, mode }),
    run: (agentName: string, context?: Record<string, any>) =>
      sendJson<{ agent: string; insight: any; success: boolean }>(
        `/agents/run/${agentName}`,
        "POST",
        context || {},
      ),
    cached: (agentName: string) =>
      fetchRaw<{ key: string; value: any }>(`/cache/get/${agentName}`),
    cacheTtl: (agentName: string) =>
      fetchRaw<{ key: string; ttl_seconds: number | null }>(`/cache/ttl/${agentName}`),
  },
  // ── Phase 12 — Facility Audits & Equipment Maintenance (hospital-native;
  // distinct from the pharma `compliance` namespace above) ─────────────────
  facility: {
    listAudits: (params?: { status?: string; department?: string }) => {
      const qs = new URLSearchParams();
      if (params?.status)     qs.set('status', params.status);
      if (params?.department) qs.set('department', params.department);
      return fetchRaw<any>('/facility/audits?' + qs);
    },
    createAudit: (payload: { audit_title: string; department: string; scheduled_date: string; risk_level?: string }) =>
      sendJson<any>('/facility/audits', 'POST', payload),
    getAudit: (id: string) => fetchRaw<any>('/facility/audits/' + id),
    startAudit: (id: string) => sendJson<any>(`/facility/audits/${id}/start`, 'PATCH', {}),
    completeAudit: (id: string, payload: { findings?: string; recommendations?: string; score?: number }) =>
      sendJson<any>(`/facility/audits/${id}/complete`, 'PATCH', payload),
    listMaintenance: (statusFilter?: 'all' | 'overdue' | 'upcoming') => {
      const qs = statusFilter && statusFilter !== 'all' ? '?status_filter=' + statusFilter : '';
      return fetchRaw<any>('/facility/maintenance' + qs);
    },
    createMaintenance: (payload: {
      equipment_name: string; equipment_type?: string; location?: string;
      maintenance_type?: string; description?: string; due_date: string;
    }) => sendJson<any>('/facility/maintenance', 'POST', payload),
    getMaintenance: (id: string) => fetchRaw<any>('/facility/maintenance/' + id),
    completeMaintenance: (id: string, payload: { completion_notes?: string; next_due_date?: string }) =>
      sendJson<any>(`/facility/maintenance/${id}/complete`, 'PATCH', payload),
    stats: () => fetchRaw<any>('/facility/stats'),
  },
  knowledge: {
    getDocuments: (docType?: string, department?: string, page = 1) => {
      const params = new URLSearchParams();
      if (docType) params.set("doc_type", docType);
      if (department) params.set("department", department);
      params.set("page", String(page));
      return fetchRaw<{ data: any[]; page: number; page_size: number }>(
        `/api/documents?${params.toString()}`
      );
    },
    getDocument: (id: string) => fetchRaw<any>(`/api/documents/${encodeURIComponent(id)}`),
    ingestFile: (formData: FormData) =>
      sendFormData<{ status: string; document_id: string; chunks: number; filename: string; message: string }>(
        "/knowledge/ingest",
        "POST",
        formData
      ),
    search: (q: string, department?: string, docType?: string) => {
      const params = new URLSearchParams({ q });
      if (department) params.set("department", department);
      if (docType) params.set("doc_type", docType);
      return fetchRaw<any>(`/knowledge/search?${params.toString()}`);
    },
    getGaps: (status?: string, page = 1) => {
      const params = new URLSearchParams({ page: String(page) });
      if (status) params.set("status", status);
      return fetchRaw<{ data: any[]; page: number }>(`/knowledge/gaps?${params.toString()}`);
    },
    resolveGap: (gapId: number) =>
      fetchRaw<any>(`/knowledge/gaps/${gapId}/resolve`),
  },
  salesCrm: {
    pipeline: (limit: number = 200) =>
      fetchRaw<any>(`/crm/sales/pipeline?limit=${limit}`),

    moveStage: (leadId: number, stage: string, notes?: string) =>
      sendJson<any>(`/crm/sales/leads/${leadId}/stage`, "PATCH", { stage, notes }),

    createFollowUp: (payload: {
      lead_id?: number;
      customer_id?: number;
      assigned_rep?: string;
      reminder_type?: string;
      due_at: string;
      note?: string;
    }) => sendJson<any>("/crm/sales/followups", "POST", payload),

    dueReminders: (hours: number = 24, repId?: string) => {
      const q = new URLSearchParams({ hours: String(hours) });
      if (repId) q.set("rep_id", repId);
      return fetchRaw<any>(`/crm/sales/followups/due?${q.toString()}`);
    },

    updateReminder: (reminderId: string, status: string, note?: string) =>
      sendJson<any>(`/crm/sales/followups/${encodeURIComponent(reminderId)}`, "PATCH", {
        status,
        note,
      }),

    queueBulkMessage: (payload: {
      channel: string;
      message_text: string;
      subject?: string;
      recipient_filter?: Record<string, any>;
    }) => sendJson<any>("/crm/sales/bulk-message", "POST", payload),

    listBulkMessages: (limit: number = 20) =>
      fetchRaw<any[]>(`/crm/sales/bulk-message?limit=${limit}`),

    weeklyReport: (weekStart?: string) => {
      const q = weekStart ? `?week_start=${weekStart}` : "";
      return fetchRaw<any>(`/crm/sales/weekly-report${q}`);
    },

    query: (query: string) =>
      sendJson<{ query: string; answer: string }>("/crm/sales/query", "POST", { query }),

    leaderboard: (days: number = 30) =>
      fetchRaw<any>(`/crm/sales/leaderboard?days=${days}`),

    dispatchBulkMessage: (jobId: string) =>
      sendJson<any>(`/crm/sales/bulk-message/${encodeURIComponent(jobId)}/dispatch`, "POST", {}),

    getLeadBrief: (leadId: number) =>
      fetchRaw<any>(`/crm/sales/leads/${leadId}/brief`),

    getProductAvailability: (leadId: number) =>
      fetchRaw<any>(`/crm/sales/leads/${leadId}/product-availability`),

    getPurchaseHistory: (leadId: number, limit = 20) =>
      fetchRaw<any>(`/crm/sales/leads/${leadId}/purchase-history?limit=${limit}`),

    weeklyReportPdfUrl: (weekStart?: string) => {
      const q = weekStart ? `?week_start=${weekStart}` : "";
      return apiUrl(`/crm/sales/weekly-report/pdf${q}`);
    },

    // Gap-fill: Lead CRUD
    createLead: (payload: {
      company_name: string;
      contact_person?: string;
      contact_phone?: string;
      product_interest?: string[];
      stage?: string;
      expected_value?: number;
      payment_terms?: string;
      notes?: string;
      next_action?: string;
      assigned_rep?: string;
    }) => sendJson<any>("/crm/sales/leads", "POST", payload),

    updateLead: (leadId: number, payload: Record<string, any>) =>
      sendJson<any>(`/crm/sales/leads/${leadId}`, "PATCH", payload),

    // Gap-fill: Interaction log
    logInteraction: (leadId: number, payload: {
      interaction_type: string;
      summary: string;
      outcome?: string;
      next_step?: string;
      occurred_at?: string;
    }) => sendJson<any>(`/crm/sales/leads/${leadId}/interactions`, "POST", payload),

    listInteractions: (leadId: number, limit = 50) =>
      fetchRaw<any>(`/crm/sales/leads/${leadId}/interactions?limit=${limit}`),

    // Gap-fill: Sales targets
    createTarget: (payload: {
      rep_id?: string;
      period: string;
      period_type: string;
      target_value: number;
      target_deals?: number;
    }) => sendJson<any>("/crm/sales/targets", "POST", payload),

    listTargets: (period?: string, repId?: string) => {
      const q = new URLSearchParams();
      if (period) q.set("period", period);
      if (repId) q.set("rep_id", repId);
      return fetchRaw<any>(`/crm/sales/targets${q.toString() ? `?${q.toString()}` : ""}`);
    },

    targetsVsActuals: (period: string) =>
      fetchRaw<any>(`/crm/sales/targets/vs-actuals?period=${encodeURIComponent(period)}`),
  },


  // -------------------------------------------------------------------------
  // Quality Control
  // -------------------------------------------------------------------------


  // ── Report Intelligence API ────────────────────────────────────────────────
  reports: {
    /** Run the ReportGenerationAgent for any report type. Returns full narrative. */
    generate: (payload: { report_type?: string; intent_text?: string }) =>
      sendJson<{
        report_type: string;
        section_title: string;
        full_report: string;
        findings: string[];
        recommendations: string[];
        quality_score: number;
        rag_hits: number;
        data_rows: number;
        status: string;
      }>("/reports/generate", "POST", payload),

    /** Run the agent and stream the result as a branded .docx, triggering a
     * browser download. `entity_id` scopes the report to one specific record
     * (only honored by report types that define id_column, e.g. facility_audit,
     * equipment_maintenance) instead of the usual aggregate-across-recent-rows
     * narrative. */
    generateDocx: async (payload: { report_type?: string; intent_text?: string; entity_id?: string }) => {
      const { blob, filename } = await sendJsonForDownload("/reports/generate/docx", "POST", payload);
      triggerBlobDownload(blob, filename);
    },

    /** List recently stored reports (optionally filtered by type). */
    history: (report_type?: string, limit = 10) => {
      const p = new URLSearchParams({ limit: String(limit) });
      if (report_type) p.set("report_type", report_type);
      return fetchRaw<{ reports: any[] }>(`/reports/history?${p}`);
    },

    /** Get full narrative of a single stored report by ID. */
    detail: (reportId: string) =>
      fetchRaw<any>(`/reports/history/${encodeURIComponent(reportId)}`),

    /** Download a stored report as .docx by ID — returns the fetch URL (caller adds auth). */
    detailDocxUrl: (reportId: string) =>
      `/reports/history/${encodeURIComponent(reportId)}/docx`,

    // Reports about one record (reportGUide.md s12): type -> record -> review -> report
    catalog: () => fetchRaw<{ types: any[]; kind_labels: Record<string, string> }>("/reports/catalog"),
    subjects: (kind: string, search = "") =>
      fetchRaw<{ items: any[] }>(`/reports/subjects/${encodeURIComponent(kind)}?search=${encodeURIComponent(search)}`),
    dossier: (report_type: string, kind: string, id: string) =>
      fetchRaw<any>(`/reports/dossier?${new URLSearchParams({ report_type, kind, id })}`),
    downloadDossier: (report_type: string, kind: string, id: string) =>
      downloadGet(`/reports/dossier/docx?${new URLSearchParams({ report_type, kind, id })}`),
    fromRecord: (payload: { report_type: string; kind: string; id: string; notes?: string }) =>
      sendJson<any>("/reports/from-record", "POST", payload),
    library: (kind?: string, subjectId?: string) => {
      const p = new URLSearchParams();
      if (kind) p.set("kind", kind);
      if (subjectId) p.set("subject_id", subjectId);
      return fetchRaw<{ reports: any[] }>(`/reports/library?${p}`);
    },
    record: (id: string) => fetchRaw<any>(`/reports/record/${encodeURIComponent(id)}`),
    approveRecord: (id: string) => sendJson<any>(`/reports/record/${encodeURIComponent(id)}/approve`, "POST", {}),
    downloadRecord: (id: string) => downloadGet(`/reports/record/${encodeURIComponent(id)}/docx`),
  },

  // Procurement & Stores (reportGUide.md s6)
  stores: {
    overview: () => fetchRaw<any>("/procurement/overview"),
    plan: (refresh = false) => fetchRaw<any>(`/procurement/reorder-plan${refresh ? "?refresh=true" : ""}`),
    orders: (status?: string) => fetchRaw<{ orders: any[] }>(`/procurement/orders${status ? `?status=${status}` : ""}`),
    byStore: () => fetchRaw<{ stores: any[]; as_of: string; totals: any }>("/procurement/by-store"),
    delivery: (ref: string) => fetchRaw<any>(`/procurement/delivery?ref=${encodeURIComponent(ref)}`),
    orderStory: (key: string) => fetchRaw<any>(`/procurement/order/${key}`),
    raise: (p: { formulary_id: number; quantity: number; urgency?: string; notes?: string; supplier_id?: string }) =>
      sendJson<any>("/procurement/orders", "POST", p),
    approve: (id: number) => sendJson<any>(`/procurement/orders/${id}/approve`, "POST", {}),
    place: (id: number, p: { supplier_id: string; expected_date: string; quantity?: number }) =>
      sendJson<any>(`/procurement/orders/${id}/place`, "POST", p),
    cancel: (id: number, reason: string) => sendJson<any>(`/procurement/orders/${id}/cancel`, "POST", { reason }),
    suppliers: () => fetchRaw<any>("/procurement/suppliers"),
  },

  // Data checks: records that look wrong, for the roles they affect (admin sees all)
  dataFlags: {
    list: (p: { status?: string; refs?: string[] } = {}) =>
      fetchRaw<{ flags: any[]; count: number }>(`/controls/data-flags?status=${p.status ?? "OPEN"}${p.refs?.length ? `&refs=${encodeURIComponent(p.refs.join(","))}` : ""}`),
    check: () => sendJson<{ flags: any[]; count: number }>("/controls/data-flags/check", "POST", {}),
    dismiss: (id: number, note: string) => sendJson<any>(`/controls/data-flags/${id}/dismiss`, "POST", { note }),
  },

  // Patient Relations - HMO & corporate accounts (reportGUide.md s7)
  relations: {
    overview: () => fetchRaw<any>("/relations/overview"),
    payers: () => fetchRaw<any>("/relations/payers"),
    payer: (id: number | string) => fetchRaw<any>(`/relations/payers/${id}`),
    logContact: (id: number | string, p: { kind: string; summary: string; follow_up_on?: string }) =>
      sendJson<any>(`/relations/payers/${id}/contacts`, "POST", p),
    done: (contactId: string) => sendJson<any>(`/relations/contacts/${contactId}/done`, "POST", {}),
  },

  // The calendar over the records (reportGUide.md s10)
  hospitalCalendar: {
    feed: (from: string, to: string, sources?: string[]) =>
      fetchRaw<any>(`/calendar/hospital?${new URLSearchParams({ from, to, ...(sources ? { sources: sources.join(",") } : {}) })}`),
    addEvent: (p: { title: string; date: string; end_date?: string; time?: string; place?: string; note?: string; holiday?: boolean }) =>
      sendJson<{ id: string }>("/calendar/hospital/events", "POST", p),
    removeEvent: (id: string) => sendDelete<any>(`/calendar/hospital/events/${id}`),
    reschedule: (source: string, id: string, date: string) =>
      sendJson<any>("/calendar/hospital/reschedule", "POST", { source, id, date }),
  },

  // -------------------------------------------------------------------------
  // HOSPITAL DOMAIN  (Phase 4+ routers)
  // -------------------------------------------------------------------------
  hospital: {
    patients: {
      register: (payload: Record<string, any>, force = false) =>
        sendJson<any>('/patients/register' + (force ? '?force=true' : ''), 'POST', {
          ...payload,
          blood_group: payload.blood_group ?? payload.blood_type,
        }),
      /** When this patient's card was given and runs out (three years), and the renewal fee. */
      card: (mrn: string) => fetchRaw<import('@/components/shared/PatientCard').CardState>('/patients/' + encodeURIComponent(mrn) + '/card'),
      renewCard: (mrn: string, body: { card_number: string | null; collect: boolean; given_on: string | null }) =>
        sendJson<import('@/components/shared/PatientCard').CardState & { bill_number: string | null; card_also_on: string | null }>('/patients/' + encodeURIComponent(mrn) + '/card/renew', 'POST', body),
      cardRenewals: (when: 'today' | 'soon' | 'expired') =>
        fetchRaw<{ total: number; warn_days: number; rows: (Pick<import('@/components/shared/PatientCard').CardState, 'state' | 'given_on' | 'year_only' | 'expires_on' | 'card_number'> & { id: number; mrn: string; name: string; phone: string | null; last_seen: string | null })[] }>('/patients/card-renewals?when=' + when),
      importCardNumbers: (rows: { mrn: string; card_number: string }[]) => sendJson<any>('/patients/card-numbers/import', 'POST', { rows }),
      cardNumbers: (mrns: string[]) => sendJson<any>('/patients/card-numbers', 'POST', { mrns }),
      search: (q: string) =>
        fetchRaw<any>('/patients/search?q=' + encodeURIComponent(q)),
      /** The patient list A-Z (first name, then surname), a page at a time. */
      listAz: (offset = 0, limit = 50) =>
        fetchRaw<any>(`/patients/search?sort=name&limit=${limit}&offset=${offset}`),
      // Billing, encounters and the ledger all hold the numeric id, not the MRN.
      getById: (id: number | string) => fetchRaw<any>('/patients/by-id/' + id),
      get: (mrn: string) =>
        fetchRaw<any>('/patients/' + encodeURIComponent(mrn)),
      profile: (mrn: string) =>
        fetchRaw<any>('/patients/' + encodeURIComponent(mrn) + '/profile'),
      relationshipTree: (mrn: string) =>
        fetchRaw<any>('/patients/' + encodeURIComponent(mrn) + '/relationship-tree'),
      /** Another HMO, a staff scheme, or private: the open visit and what is billed from now follow. */
      changePayer: (mrn: string, p: { patient_type: string; monthly_billing?: boolean; payer_scheme_id?: number; membership_id?: string }) =>
        sendJson<any>('/patients/' + encodeURIComponent(mrn) + '/payer', 'PUT', p),
      update: (mrn: string, payload: Record<string, any>) => {
        const body = { ...payload };
        // Only fall back to the legacy blood_type name when blood_group is
        // truly absent — `??` alone would also catch an explicit
        // `blood_group: null` (a deliberate "clear this field" signal, see
        // patient_registration.py's exclude_unset handling) and silently
        // turn it into undefined, dropping the key from the request instead
        // of clearing it.
        if (body.blood_group === undefined && body.blood_type !== undefined) {
          body.blood_group = body.blood_type;
        }
        delete body.blood_type;
        return sendJson<any>('/patients/' + encodeURIComponent(mrn), 'PATCH', body);
      },
    },
    queue: {
      open: (payload: Record<string, any>) =>
        sendJson<any>('/queue/encounters', 'POST', payload),
      requestAdmission: (encounterId: number | string, p?: { ward_preference?: string; reason?: string; urgency?: string }) =>
        sendJson<any>('/queue/encounters/' + encounterId + '/request-admission', 'POST', p ?? {}),
      listAdmissionRequests: (status = 'pending') =>
        fetchRaw<any>('/queue/admission-requests?status=' + encodeURIComponent(status)),
      decideAdmission: (requestId: number | string, p: { accept: boolean; bed_id?: number; note?: string }) =>
        sendJson<any>('/queue/admission-requests/' + requestId + '/decision', 'POST', p),
      /** Visits marked inpatient, emergency or day case with no bed (2 Jan 2027). */
      notAdmitted: () => fetchRaw<{ visits: any[]; count: number }>('/queue/not-admitted'),
      /** A visit marked inpatient with no bed goes back to outpatient (2 Jan 2027). */
      backToOutpatient: (encounterId: number | string, reason: string) =>
        sendJson<any>('/queue/encounters/' + encounterId + '/back-to-outpatient', 'POST', { reason }),
      listInpatients: () => fetchRaw<any>('/queue/inpatients'),
      /** The patient's diagnosis now, and the ones before it. */
      patientDiagnosis: (patientId: number | string) => fetchRaw<{ diagnoses: any[] }>('/queue/patients/' + patientId + '/diagnosis'),
        /** Doctors on seat today (room, clock, roster, leave) for the front desk's check-in picker. */
        doctorsToday: () => fetchRaw<any>('/queue/doctors-today'),
        doctorsListed: () => fetchRaw<{ staff: { id: string; full_name: string; designation?: string; department?: string; listed: boolean }[] }>('/queue/doctors-listed'),
        setDoctorListed: (id: string, listed: boolean | null) => sendJson<any>(`/queue/doctors/${id}/listed`, 'PATCH', { listed }),
        nursesOnline: () => fetchRaw<any>('/queue/nurses-online'),
        // Item 4.2: prompt a doctor about a patient (app + SMS / email) and the doctor's answer
        promptDoctor: (encounterId: number | string, p: { reason: string; message?: string; channels?: string[]; doctor_staff_id?: string; doctor_user_id?: string }) =>
          sendJson<any>('/queue/encounters/' + encounterId + '/prompt-doctor', 'POST', p),
        doctorPrompts: (encounterId: number | string) => fetchRaw<{ prompts: any[] }>('/queue/encounters/' + encounterId + '/doctor-prompts'),
        doctorContact: (p: { staff_id?: string; user_id?: string }) => {
          const qs = new URLSearchParams();
          if (p.staff_id) qs.set('staff_id', p.staff_id);
          if (p.user_id) qs.set('user_id', p.user_id);
          return fetchRaw<any>('/queue/doctor-prompts/contact?' + qs);
        },
        myDoctorPrompts: () => fetchRaw<{ prompts: any[] }>('/queue/doctor-prompts/mine'),
        respondDoctorPrompt: (id: number | string, response: string) =>
          sendJson<any>('/queue/doctor-prompts/' + id + '/respond', 'POST', { response }),
        /** RHS staff schemes a staff visit can be billed to (ROYAN STAFF first). */
        staffSchemes: () => fetchRaw<{ schemes: { id: number; name: string }[] }>('/queue/staff-schemes'),
        // Patients the front desk sent to the lab ("Lab test only") or ScanCare ("Scan only"); the department adds the tests.
        walkIns: (purpose: 'lab' | 'scan') => fetchRaw<any>('/queue/walk-ins?purpose=' + purpose),
      listRoomAssignments: (day?: string) =>
        fetchRaw<any>('/queue/room-assignments' + (day ? '?assigned_on=' + encodeURIComponent(day) : '')),
      assignRoom: (p: { doctor_id: string; room: string; assigned_on?: string; notes?: string }) =>
        sendJson<any>('/queue/room-assignments', 'POST', p),
      clearRoomAssignment: (id: number | string) =>
        sendJson<any>('/queue/room-assignments/' + id, 'DELETE', {}),
      /** Same visit, another clinic: what it adds to the bill, then the move itself. */
      clinicQuote: (id: string | number, specialty: string, doctorId?: string) => fetchRaw<{ fee: number; already: boolean; description?: string | null }>(
        '/queue/encounters/' + id + '/send-to-clinic?specialty=' + encodeURIComponent(specialty) + (doctorId ? '&doctor_id=' + encodeURIComponent(doctorId) : '')),
      sendToClinic: (id: string | number, p: { specialty: string; doctor_id?: string; reason?: string; charge?: boolean }) =>
        sendJson<any>('/queue/encounters/' + id + '/send-to-clinic', 'POST', p),
      /** Today's specialist clinic patients, whose doctors may write on paper. */
      paperClinic: () => fetchRaw<{ patients: any[] }>('/queue/paper-clinic'),
      /** This visit only: the patient pays, or back to their HMO (22 Dec 2026). Bills not paid yet are raised again. */
      changeVisitPayer: (encounterId: string | number, payer: 'private' | 'hmo', reason?: string) =>
        sendJson<{ ok: boolean; payer: 'private' | 'hmo'; bills: { old: string; old_id: number; bill: any }[]; kept: string[] }>('/queue/encounters/' + encounterId + '/payer', 'POST', { payer, reason }),
      getActiveEncounter: (patientId: string | number) =>
        fetchRaw<{ active_encounter: any | null; results_visit?: any | null }>('/queue/patients/' + patientId + '/active-encounter'),
      list: (params?: { status?: string; department?: string; doctor?: string; patient_id?: number; active_only?: boolean; exclude_inpatients?: boolean; clinic?: string; limit?: number; within_hours?: number; older_than_hours?: number }) => {
        const qs = new URLSearchParams();
        if (params?.status)      qs.set('status', params.status);
        if (params?.department)  qs.set('department', params.department);
        if (params?.doctor)      qs.set('doctor', params.doctor);
        if (params?.patient_id)  qs.set('patient_id', String(params.patient_id));
        if (params?.active_only) qs.set('active_only', 'true');
        if (params?.clinic)      qs.set('clinic', params.clinic);
        if (params?.limit)       qs.set('limit', String(params.limit));
        if (params?.exclude_inpatients) qs.set('exclude_inpatients', 'true');
        if (params?.within_hours) qs.set('within_hours', String(params.within_hours));
        if (params?.older_than_hours) qs.set('older_than_hours', String(params.older_than_hours));
        return fetchRaw<any>('/queue/encounters' + (qs.toString() ? '?' + qs : ''));
      },
      // Item 3.4: each specialist clinic with today's queue counts
      specialistClinics: () => fetchRaw<{ clinics: any[]; active: number }>('/queue/specialist-clinics'),
      get:       (id: string) => fetchRaw<any>('/queue/encounters/' + id),
      triage:    (id: string, p: Record<string, any>) => sendJson<any>('/queue/encounters/' + id + '/triage', 'POST', {
        ...p,
        triage_level: p.triage_level ?? p.triage_priority,
      }),
      consult:      (id: string, p: Record<string, any>) => sendJson<any>('/queue/encounters/' + id + '/consult', 'POST', p),
      /** The doctor opening an outpatient becomes its doctor (23 Dec 2026). */
      takeOver:     (id: string) => sendJson<{ switched: boolean; why?: string; from?: string; to?: string }>('/queue/encounters/' + id + '/take-over', 'POST', {}),
      advance:      (id: string, p: Record<string, any>) => sendJson<any>('/queue/encounters/' + id + '/advance', 'POST', p),
      discharge:    (id: string, p: Record<string, any>) => sendJson<any>('/queue/encounters/' + id + '/discharge', 'POST', p),
      dischargeDraft: (id: string | number, disposition?: string) => fetchRaw<{ text: string; pending: string[]; existing?: string | null }>('/queue/encounters/' + id + '/discharge-summary/draft' + (disposition ? '?disposition=' + disposition : '')),
      dischargePdf:   (id: string | number) => openPdfGet('/queue/encounters/' + id + '/discharge-summary/pdf'),
      nursingDone:  (id: string | number) => sendJson<any>('/queue/encounters/' + id + '/nurse-done', 'POST', {}),
      callPatient:  (id: string | number, room?: string) => sendJson<any>('/queue/encounters/' + id + '/call', 'POST', { room }),
      assignNurse:  (id: string | number, nurseId: string | null) => sendJson<any>('/queue/encounters/' + id + '/assign-nurse', 'PATCH', { nurse_id: nurseId }),
      takePatient:  (id: string | number) => sendJson<any>('/queue/encounters/' + id + '/take-patient', 'POST', {}),
      /** A note while it is written: saved on the server, so it can be finished on any computer. */
      noteDraft: (id: string | number) => fetchRaw<{ mine: { draft: any; saved_at: string } | null; others: OtherNoteDraft[] }>('/queue/encounters/' + id + '/note-draft'),
      /** Carry on a colleague's note not signed yet on this visit: it becomes yours to finish and sign. */
      takeOverNoteDraft: (id: string | number, fromUserId: string, draft: any) =>
        sendJson<{ saved_at: string; begun_by: string }>('/queue/encounters/' + id + '/note-draft/take-over', 'POST', { from_user_id: fromUserId, draft }),
      /** The patient's notes not signed yet, by other doctors, on any visit (Copy forward). */
      patientNoteDrafts: (patientId: string | number, encounterId?: string | number) =>
        fetchRaw<{ drafts: any[] }>('/queue/patients/' + patientId + '/note-drafts' + (encounterId != null ? '?encounter_id=' + encounterId : '')),
      saveNoteDraft: (id: string | number, p: { draft: any; missing: string[] }) => sendJson<{ saved_at: string; begun?: boolean }>('/queue/encounters/' + id + '/note-draft', 'PUT', p),
      dropNoteDraft: (id: string | number) => sendDelete<any>('/queue/encounters/' + id + '/note-draft'),
      notesToFinish: () => fetchRaw<{ drafts: any[]; none: any[]; count: number }>('/queue/note-drafts/mine'),
      listNotes:    (id: string) => fetchRaw<any>('/queue/encounters/' + id + '/notes'),
      /** Everything recorded on one encounter, newest first (vitals, notes, drugs, labs, scans, charges…). */
      activity:     (id: string | number) => fetchRaw<any>('/queue/encounters/' + id + '/activity'),
      /** The front desk officer and the nurses who attended to the patient on this visit (22 Dec 2026). */
      attendedBy:   (id: string | number) => fetchRaw<{ front_desk: { name: string; title?: string | null; at?: string | null } | null;
                      nurses: { name: string; title?: string | null; did: string[]; at?: string | null }[] }>('/queue/encounters/' + id + '/attended-by'),
      /** Results I have seen ("lab:12" -> when), for the given kind:id keys. */
      resultsSeen:  (keys: string[]) => fetchRaw<{ seen: Record<string, string> }>('/clinical/results/seen?ids=' + encodeURIComponent(keys.join(','))),
      /** Mark results seen by me: they leave my "Results back". */
      markResultsSeen: (items: { kind: "lab" | "scan"; order_id: number }[], how: "opened" | "marked" = "opened") =>
        sendJson<{ marked: number }>('/clinical/results/seen', 'POST', { items, how }),
      addNote:      (id: string, p: Record<string, any>) => sendJson<any>('/queue/encounters/' + id + '/notes', 'POST', p),
      pauseConsultation:  (id: string | number, reason?: string) => sendJson<any>('/queue/encounters/' + id + '/pause', 'POST', { reason }),
      resumeConsultation: (id: string | number) => sendJson<any>('/queue/encounters/' + id + '/resume', 'POST', {}),
      resultsCall:        (id: string | number, room?: string) => sendJson<any>('/queue/encounters/' + id + '/results-call', 'POST', { room }),
      /** The doctor has the result and wants the patient: called in, or the front desk rings them. */
      resultsReady:       (id: string | number, p: { test?: string; room?: string } = {}) => sendJson<{ called_in: boolean; phone?: string; told: number }>('/queue/encounters/' + id + '/results-ready', 'POST', p),
      resultsPlan:        (id: string | number, plan: "waiting" | "returning") => sendJson<any>('/queue/encounters/' + id + '/results-plan', 'POST', { plan }),
      resultsReturn:      (id: string | number) => sendJson<any>('/queue/encounters/' + id + '/results-return', 'POST', {}),
      resultsReturns:     () => fetchRaw<any>('/queue/results-returns'),
      endConsultation:    (id: string | number, p?: Record<string, any>) => sendJson<any>('/queue/encounters/' + id + '/end-consultation', 'POST', p ?? {}),
    },
    display: {
      getQueue: (department?: string) =>
        fetchRaw<any>('/integrations/queue/display' + (department ? '?department=' + encodeURIComponent(department) : '')),
    },
    wards: {
      list: () => fetchRaw<any>('/wards'),
      create: (p: Record<string, any>) => sendJson<any>('/wards', 'POST', p),
      beds: (wardId: string) => fetchRaw<any>('/wards/' + wardId + '/beds'),
      availableBeds: () => fetchRaw<any>('/wards/beds/available'),
      /** Going live: patients on the ward in Hope, to be confirmed into their beds here. */
      carryOver: () => fetchRaw<any>('/wards/carry-over'),
      carryOverConfirm: (stayId: number, p: { bed_id?: number | null; chief_complaint?: string; diagnosis?: string; note?: string | null }) =>
        sendJson<any>('/wards/carry-over/' + stayId + '/confirm', 'POST', p),
      carryOverGoneHome: (stayId: number, reason: string) =>
        sendJson<any>('/wards/carry-over/' + stayId + '/gone-home', 'POST', { reason }),
      carryOverUndo: (stayId: number) => sendJson<any>('/wards/carry-over/' + stayId + '/undo', 'POST', {}),
      addBed: (wardId: string, p: Record<string, any>) => sendJson<any>('/wards/' + wardId + '/beds', 'POST', p),
      admitBed: (wardId: string, bedId: string, p: Record<string, any>) =>
        sendJson<any>('/wards/' + wardId + '/beds/' + bedId + '/admit', 'POST', p),
      /** Open (or reuse) an inpatient encounter for the bed's occupant so ward staff can record vitals/notes/orders. */
      ensureEncounter: (wardId: string, bedId: string) =>
        sendJson<any>('/wards/' + wardId + '/beds/' + bedId + '/encounter', 'POST', {}),
      /** Discharged from a bed before paying, not paid yet (28 Dec 2026): they leave the list once paid. */
      awaitingPayment: () => fetchRaw<{ patients: any[]; count: number; total: number }>('/wards/awaiting-payment'),
      /** Discharge the occupant and free the bed in one action — closes the inpatient encounter too. */
      freeBed: (wardId: string, bedId: string, p?: { discharge_summary?: string }) =>
        sendJson<any>('/wards/' + wardId + '/beds/' + bedId + '/discharge', 'POST', p ?? {}),
      moveBed: (wardId: string, bedId: string, toBedId: number) =>
        sendJson<any>('/wards/' + wardId + '/beds/' + bedId + '/move', 'POST', { to_bed_id: toBedId }),
      updateBedStatus: (wardId: string, bedId: string, p: { status: string; notes?: string }) =>
        sendJson<any>('/wards/' + wardId + '/beds/' + bedId + '/status', 'PATCH', p),
    },
    billing: {
      createBill: (p: Record<string, any>) => sendJson<any>('/billing_hospital/bills', 'POST', p),
      revenueSplit: (p?: { date_from?: string; date_to?: string }) => {
        const qs = new URLSearchParams();
        if (p?.date_from) qs.set('date_from', p.date_from);
        if (p?.date_to) qs.set('date_to', p.date_to);
        const s = qs.toString();
        return fetchRaw<any>('/billing_hospital/revenue-split' + (s ? '?' + s : ''));
      },
      encounterCharges: (encounterId: number | string) =>
        fetchRaw<any>('/billing_hospital/encounters/' + encounterId + '/charges'),
      billStay: (encounterId: number | string) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/bill-stay', 'POST', {}),
      addEncounterCharge: (encounterId: number | string, p: Record<string, any>) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/charges', 'POST', p),
      /** How many, and the price, of a charge that is on no bill yet. */
      changeEncounterCharge: (encounterId: number | string, chargeId: number | string, p: { quantity: number; unit_price: number }) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/charges/' + chargeId, 'PATCH', p),
      removeEncounterCharge: (encounterId: number | string, chargeId: number | string) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/charges/' + chargeId, 'DELETE', {}),
      listAdjustments: (billId: number | string) =>
        fetchRaw<any>('/billing_hospital/bills/' + billId + '/adjustments'),
      adjustBill: (billId: number | string, p: Record<string, any>) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/adjust', 'POST', p),
      reverseAdjustment: (billId: number | string, adjustmentId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/adjustments/' + adjustmentId + '/reverse',
          'POST', { adjustment_type: 'reversal', amount: 1, reason }),
      wardRates: () => fetchRaw<any>('/billing_hospital/ward-rates'),
      // Room rates, which are what actually bills: the charge resolves
      // bed -> room -> ward, so with 19 of 21 rooms priced, editing a ward rate
      // changes nothing for those beds.
      listRooms: () => fetchRaw<any>('/wards/rooms'),
      setRoomRate: (roomId: number | string, daily_rate: number) =>
        sendJson<any>('/wards/rooms/' + roomId + '/rate', 'PATCH', { daily_rate }),
      setWardRate: (wardId: number | string, daily_rate: number) =>
        sendJson<any>('/billing_hospital/ward-rates/' + wardId, 'PATCH', { daily_rate }),
      requestDiscount: (billId: number | string, amount: number, reason?: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/request-discount', 'POST', { amount, reason }),
      pendingDiscounts: () => fetchRaw<any>('/billing_hospital/bills/pending-discounts'),
      // NOTE the field name: this endpoint takes `approve`, while the pharmacy
      // APPROVAL endpoint takes `approved`. Normalised here so callers pass a
      // plain boolean and cannot get it wrong — sending the other spelling
      // fails validation with a 422 rather than doing nothing visible.
      discountDecision: (billId: number | string, approved: boolean, note?: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/discount-decision', 'POST', { approve: approved, note }),
      decideDiscount: (billId: number | string, approve: boolean, note?: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/discount-decision', 'POST', { approve, note }),
      createBillFromEncounter: (p: Record<string, any>) => sendJson<any>('/billing_hospital/bills/from-encounter', 'POST', p),
      listBills: (params?: { status?: string; q?: string; clinic?: string; patient_id?: number; encounter_id?: number; entity?: string; limit?: number; payer?: string; care?: string; private_only?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.private_only) qs.set('private_only', 'true');
        if (params?.payer)       qs.set('payer', params.payer);
        if (params?.entity)      qs.set('entity', params.entity);
        if (params?.care)        qs.set('care', params.care);
        if (params?.q)           qs.set('q', params.q);
        if (params?.clinic)      qs.set('clinic', params.clinic);
        if (params?.limit)       qs.set('limit', String(params.limit));
        if (params?.status)      qs.set('status', params.status);
        if (params?.patient_id)  qs.set('patient_id', String(params.patient_id));
        if (params?.encounter_id) qs.set('encounter_id', String(params.encounter_id));
        return fetchRaw<any>('/billing_hospital/bills' + (qs.toString() ? '?' + qs : ''));
      },
      getBill: (id: string) => fetchRaw<any>('/billing_hospital/bills/' + id),
      getSuggestedItems: (encounterId: string | number) =>
        fetchRaw<any>('/billing_hospital/encounters/' + encounterId + '/suggested-items'),
      getInvoice: (billId: string | number, visit = false, soFar = true) =>
        fetchRaw<any>('/billing_hospital/bills/' + billId + '/invoice?visit=' + visit + '&so_far=' + soFar),
      /** The visit's unpaid bills joined into one, to take one payment on. */
      oneBillForVisit: (encounterId: number | string, entity?: string) =>     // no company: the main one
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/one-bill' + (entity ? '?entity=' + entity : ''), 'POST', {}),
      /** Only some items are paid for now: they get a bill of their own, the rest stay to pay on another. */
      splitBill: (id: string, itemIds: number[]) => sendJson<{ bill: any; rest: any | null }>('/billing_hospital/bills/' + id + '/split', 'POST', { item_ids: itemIds }),
      recordPayment: (id: string, p: Record<string, any>) => sendJson<any>('/billing_hospital/bills/' + id + '/payment', 'POST', {
        ...p,
        reference: p.reference ?? p.reference_number,
      }),
      /** One payment made in more than one way (part cash, part POS): one receipt, each part counted under its own method. */
      recordPaymentsTogether: (id: string, parts: { payment_method: string; amount: number; reference?: string }[], confirmCheque = false) =>
        sendJson<any>('/billing_hospital/bills/' + id + '/payments', 'POST', { parts, confirm_cheque: confirmCheque }),
      waiveBill:     (id: string, p: Record<string, any>) => sendJson<any>('/billing_hospital/bills/' + id + '/waive', 'POST', p),
      /** Cashier only: this private patient pays for everything after all the care is given (off: pays at each step again). */
      payAfterCare: (encounterId: number | string, on: boolean, reason?: string) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/pay-after-care', 'POST', { on, reason }),
      /** Refunds (client, 26 Dec 2026): the cashier starts them, finance pays them. */
      refunds: (state: 'open' | 'done' = 'open') => fetchRaw<any>('/billing_hospital/refunds?state=' + state),
      refundable: (billId: number | string) => fetchRaw<{ refundable: number; overpaid: number }>('/billing_hospital/bills/' + billId + '/refundable'),
      startRefund: (billId: number | string, p: { lines?: { bill_item_id: number; quantity: number }[]; amount?: number; reason: string }) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/refunds', 'POST', p),
      startOverpaidRefund: (billId: number | string, reason?: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/refunds/overpaid', 'POST', { reason }),
      startSuggestedRefund: (id: number, reason?: string) => sendJson<any>('/billing_hospital/refunds/' + id + '/start', 'POST', { reason }),
      dismissRefund: (id: number, reason: string) => sendJson<any>('/billing_hospital/refunds/' + id + '/dismiss', 'POST', { reason }),
      /** The patient keeps the money for another service: it comes off the bill and goes on the patient card (28 Dec 2026). */
      refundToCard: (billId: number | string, p: { lines?: { bill_item_id: number; quantity: number }[]; amount?: number; reason: string }) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/refunds/to-card', 'POST', p),
      overpaidToCard: (billId: number | string, reason?: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/refunds/overpaid/to-card', 'POST', { reason }),
      suggestedToCard: (id: number, reason?: string) => sendJson<any>('/billing_hospital/refunds/' + id + '/to-card', 'POST', { reason }),
      refundPaid: (id: number, p: { method: string; reference?: string; note?: string }) => sendJson<any>('/billing_hospital/refunds/' + id + '/paid', 'POST', p),
      declineRefund: (id: number, reason: string) => sendJson<any>('/billing_hospital/refunds/' + id + '/decline', 'POST', { reason }),
      createClaim:   (p: Record<string, any>) => sendJson<any>('/billing_hospital/claims', 'POST', {
        ...p,
        billing_id: p.billing_id ?? p.bill_id,
        hmo_provider: p.hmo_provider ?? p.insurer_name,
      }),
      listClaims: (params?: { status?: string; entity?: string }) => {
        const qs = new URLSearchParams();
        if (params?.entity) qs.set('entity', params.entity);
        if (params?.status) qs.set('status', params.status);
        return fetchRaw<any>('/billing_hospital/claims' + (qs.toString() ? '?' + qs : ''));
      },
      updateClaim: (id: string, p: Record<string, any>) => sendJson<any>('/billing_hospital/claims/' + id, 'PATCH', p),
      /** HMO month-end claims (22 Dec 2026): each HMO's month, one HMO's schedule, mark it sent, take it back. */
      hmoMonth: (month: string, entity?: string) => fetchRaw<any>(`/billing_hospital/hmo-month?month=${month}${entity ? `&entity=${entity}` : ""}`),
      hmoMonthLines: (hmoId: number, month: string, entity?: string) =>
        fetchRaw<any>(`/billing_hospital/hmo-month/${hmoId}?month=${month}${entity ? `&entity=${entity}` : ""}`),
      hmoMonthSend: (hmoId: number, p: { month: string; entity: string; include_unsigned: boolean; note?: string }) =>
        sendJson<any>(`/billing_hospital/hmo-month/${hmoId}/send`, 'POST', p),
      hmoMonthTakeBack: (hmoId: number, p: { month: string; entity: string; reason: string }) =>
        sendJson<any>(`/billing_hospital/hmo-month/${hmoId}/take-back`, 'POST', p),
      getStats: (params?: { entity?: string }) => {
        const qs = new URLSearchParams();
        if (params?.entity && params.entity !== 'ALL') qs.set('entity', params.entity);
        return fetchRaw<any>('/billing_hospital/stats' + (qs.toString() ? '?' + qs : ''));
      },
      writeOffBill: (id: string, p: Record<string, any> = {}) =>
        sendJson<any>('/billing_hospital/bills/' + id + '/write-off', 'POST', p),
      openStays: () => fetchRaw<any>('/billing_hospital/open-stays'),
      /** Patients billed once a month, with what is on each one's tab. */
      monthlyAccounts: (patientId?: number) => fetchRaw<any>('/billing_hospital/monthly' + (patientId ? '?patient_id=' + patientId : '')),
      monthlyAccount: (patientId: number) => fetchRaw<any>('/billing_hospital/monthly/' + patientId),
      generateMonthlyBill: (patientId: number, upto?: string) => sendJson<any>('/billing_hospital/monthly/' + patientId + '/bill', 'POST', { upto }),
      listUnbilledEncounters: (params?: { q?: string; clinic?: string }) => {
        const qs = new URLSearchParams();
        if (params?.q) qs.set('q', params.q);
        if (params?.clinic) qs.set('clinic', params.clinic);
        return fetchRaw<any>('/billing_hospital/unbilled-encounters' + (qs.toString() ? '?' + qs : ''));
      },
      // What a clinic did for the patient, from the price list: it goes to the cashier straight away
      visitServices: (encounterId: number | string) => fetchRaw<{ services: any[] }>('/billing_hospital/encounters/' + encounterId + '/services'),
      addVisitServices: (encounterId: number | string, services: { service_id: number; quantity: number; patient_pays?: boolean; notes?: string; detail?: string; asked_by?: string; used_on?: string; unit_price?: number }[]) =>
        sendJson<{ bill?: any; unpriced: string[] }>('/billing_hospital/encounters/' + encounterId + '/services', 'POST', { services }),
      /** An admitted patient: the daily nursing fee, what can be added to the stay, and what the notes say that the bill does not. */
      stayServices: (encounterId: number | string) => fetchRaw<any>('/billing_hospital/encounters/' + encounterId + '/stay-services'),
      stayAnswer: (encounterId: number | string, kind: string, answer: 'on' | 'off' | 'no') =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/stay-answers', 'POST', { kind, answer }),
      visitServiceDone: (encounterId: number | string, lineId: number) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/services/' + lineId + '/done', 'POST', {}),
      // Stage billing (front desk -> doctor -> cashier -> services), corrections and printed documents.
      voidPayment: (paymentId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/payments/' + paymentId + '/void', 'POST', { reason }),
      paymentFromCard: (paymentId: number | string) =>
        sendJson<any>('/billing_hospital/payments/' + paymentId + '/from-card', 'POST', {}),
      voidBill: (billId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/void', 'POST', { reason }),
      /** Charge nothing for the stay or visit, discharge the patient and free the bed (admin, finance, management). */
      // the patient goes home and the bed is free; every unpaid bill stays on their account (client, 28 Dec 2026)
      dischargeOwing: (encounterId: number | string, reason: string) =>
        sendJson<{ ok: boolean; owed: number; bills: { bill_number: string; owed: number }[]; beds_freed: number }>('/billing_hospital/encounters/' + encounterId + '/discharge-owing', 'POST', { reason }),
      cancelStay: (encounterId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/encounters/' + encounterId + '/cancel-stay', 'POST', { reason }),
      // Cashier changes the lines of an unpaid bill (void and re-raise; returns the corrected bill)
      reviseBill: (billId: number | string, p: { keep: Record<string, number>; add?: any[]; prices?: Record<string, number>; names?: Record<string, string>; leave_off?: boolean; reason?: string }) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/revise', 'POST', p),
      /** The registration fee off an unpaid bill, any visit, any time (22 Dec 2026); returns the bill as it now is, or none when it was the only line. */
      takeOffRegistration: (billId: number | string, reason?: string) =>
        sendJson<{ ok: boolean; old_bill_id: number; bill: any | null }>('/billing_hospital/bills/' + billId + '/no-registration', 'POST', { reason }),
      billAddable: (billId: number | string) => fetchRaw<any>('/billing_hospital/bills/' + billId + '/addable'),
      /** The patient came back for what was held back: bill the ticked items as an add-on to this bill (money already received on it). */
      /** A ward patient's bills from the stay on another visit of theirs: onto the stay, billed as one (31 Dec 2026). */
      gatherStay: (encounterId: number | string) => sendJson<any>('/billing_hospital/encounters/' + encounterId + '/gather-stay', 'POST', {}),
      /** Ward stays with bills from the stay on another visit or none, still to pay (31 Dec 2026). */
      splitStays: () => fetchRaw<{ stays: any[]; count: number; owed: number }>('/billing_hospital/split-stays'),
      /** This stay's bills that are not on it. */
      stayOthers: (encounterId: number | string) => fetchRaw<{ bills: any[]; owed: number }>('/billing_hospital/encounters/' + encounterId + '/stay-others'),
      billAddOn: (billId: number | string, items: { source: string; source_id: string }[]) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/add-on', 'POST', { items }),
      /** Money left on the patient's Hope card: shown to check, it counts only when staff confirm it (30 Dec 2026). */
      hopeCard: (patientId: number | string) => fetchRaw<any>('/billing_hospital/patients/' + patientId + '/hope-card'),
      hopeCardBringOver: (patientId: number | string, amount: number, reason: string) =>
        sendJson<any>('/billing_hospital/patients/' + patientId + '/hope-card/bring-over', 'POST', { amount, reason }),
      hopeCardUsed: (patientId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/patients/' + patientId + '/hope-card/already-used', 'POST', { reason }),
      hopeCardUndo: (patientId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/patients/' + patientId + '/hope-card/undo', 'POST', { reason }),
      hopeCards: (q?: string) => fetchRaw<any>('/billing_hospital/hope-cards' + (q ? '?q=' + encodeURIComponent(q) : '')),
      releaseBill: (billId: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/bills/' + billId + '/release', 'POST', { reason }),
      releaseOrder: (source: string, source_id: number | string, reason: string) =>
        sendJson<any>('/billing_hospital/releases', 'POST', { source, source_id: String(source_id), reason }),
      /** Raise the bill for one order nobody billed, so the patient can pay for it at the cashier. */
      billOrder: (source: string, source_id: number | string) =>
        sendJson<any>('/billing_hospital/orders/bill', 'POST', { source, source_id: String(source_id) }),
      clearance: (source: string, source_id: number | string) =>
        fetchRaw<any>('/billing_hospital/clearance?source=' + encodeURIComponent(source) + '&source_id=' + encodeURIComponent(String(source_id))),
      claimsForm: (billId: number | string) => fetchRaw<any>('/billing_hospital/bills/' + billId + '/claims-form'),
      claimsFormByEncounter: (encounterId: number | string, asSigned = false) =>
        fetchRaw<any>('/billing_hospital/encounters/' + encounterId + '/claims-form' + (asSigned ? '?as_signed=true' : '')),
      patientAccount: (patientId: number | string) => fetchRaw<any>('/billing_hospital/patients/' + patientId + '/account'),
      /** What the patient still owes from bills not fully paid (part payments), oldest first. */
      patientOwed: (patientId: number | string, excludeBill?: number | string) =>
        fetchRaw<any>('/billing_hospital/patients/' + patientId + '/owed' + (excludeBill ? '?exclude_bill=' + excludeBill : '')),
      sendToCashier: (encounterId: number | string) =>
        sendJson<any>('/queue/encounters/' + encounterId + '/send-to-cashier', 'POST', {}),
      /** Lab / scan only: open the visit on the lab queue (no vitals, no doctor), order the tests and bill them. */
      serviceVisit: (p: { patient_id: number; lab_tests: number[]; scans?: number[]; clinical_indication?: string; paper_prescriber?: string;
                          drugs?: { formulary_id: number; quantity: number; dosage?: string; frequency?: string; duration?: string; patient_pays?: boolean }[];
                          services?: { service_id: number; quantity: number; patient_pays?: boolean }[]; patient_pays_labs?: number[];
                          payer_type?: string; membership_id?: string; payer_hmo_id?: number }) =>
        sendJson<any>('/queue/service-visit', 'POST', p),
      /** Medicines the cashier can sell over the counter, with the price the bill will charge. */
      counterDrugs: (q?: string, includeControlled = false, encounterId?: number | string, everyDrug = false) => fetchRaw<{ drugs: any[]; not_in_stock?: string[] }>('/queue/counter-drugs?q=' + encodeURIComponent(q ?? '') + (includeControlled ? '&include_controlled=true' : '') + (encounterId ? '&encounter_id=' + encounterId : '') + (everyDrug ? '&in_stock=false' : '')),
      /** Admin: take a test / filler entry off a patient's record (kept, can be put back). */
      removeVisit: (encounterId: number | string, reason: string) =>
        sendJson<{ ok: boolean; archive_id: number; label: string; removed: Record<string, number>; voided_bills: number }>(
          '/clinical/records/remove-visit', 'POST', { encounter_id: Number(encounterId), reason }),
      removeRecordEntry: (kind: 'lab' | 'scan' | 'note' | 'prescription', id: number | string, reason: string, keepCharge = false) =>
        sendJson<{ ok: boolean; archive_id: number; label: string; off_bill?: string | null }>('/clinical/records/remove', 'POST', { kind, id: Number(id), reason, keep_charge: keepCharge }),
      /** The bill a lab test is on, and whether removing the test takes it off. */
      removalCharge: (orderId: number | string, kind: 'lab' | 'scan' = 'lab') =>
        fetchRaw<{ state: 'none' | 'open' | 'settled' | 'verified'; bill_number?: string; amount?: number; other_lines?: number; message?: string | null }>('/clinical/records/charge?kind=' + kind + '&order_id=' + orderId),
      removedRecordEntries: (patientId?: number | string) =>
        fetchRaw<{ removed: any[] }>('/clinical/records/removed' + (patientId ? '?patient_id=' + patientId : '')),
      restoreRecordEntry: (archiveId: number | string) =>
        sendJson<{ ok: boolean }>('/clinical/records/removed/' + archiveId + '/restore', 'POST', {}),
      frontDeskQuote: (encounterId: number | string) =>
        fetchRaw<any>('/billing_hospital/encounters/' + encounterId + '/front-desk-quote'),
      consultationQuote: (p: { patient_id: number | string; department?: string; doctor_id?: string; specialty?: string; kind?: string;
                           purpose?: string; service_ids?: string; payer_type?: string; payer_hmo_id?: number | string; lab_test_ids?: string; scan_ids?: string }) => {
        const qs = new URLSearchParams();
        Object.entries(p).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') qs.set(k, String(v)); });
        return fetchRaw<any>('/billing_hospital/consultation-quote?' + qs.toString());
      },
      consultationTariffs: () => fetchRaw<any>('/billing_hospital/consultation-tariffs'),
      // Visit types (items 2.2 / 2.3): each with its fee rule and the services the desk can pick for it.
      visitPurposes: () => fetchRaw<{ purposes: VisitPurpose[] }>('/billing_hospital/visit-purposes'),
      visitPurposesAll: () => fetchRaw<{ purposes: VisitPurpose[] }>('/billing_hospital/visit-purposes/all'),
      saveVisitPurpose: (code: string, p: Partial<Pick<VisitPurpose, "label" | "description" | "charge_registration" | "charge_consultation" | "needs_specialty" | "default_department" | "is_active" | "desk_service_ids">>) =>
        sendJson<VisitPurpose>('/billing_hospital/visit-purposes/' + code, 'PUT', p),
      saveConsultationTariff: (id: number | string | 'new', p: Record<string, any>) =>
        sendJson<any>('/billing_hospital/consultation-tariffs/' + id, 'PUT', p),
      saveDoctorFee: (doctorId: string, p: Record<string, any>) =>
        sendJson<any>('/billing_hospital/doctor-fees/' + doctorId, 'PUT', p),
      saveBillingSettings: (p: Record<string, any>) => sendJson<any>('/billing_hospital/billing-settings', 'PUT', p),
      importConsultationTariffs: (rows: Record<string, any>[]) =>
        sendJson<any>('/billing_hospital/consultation-tariffs/import', 'POST', { rows }),
    },
    // Department stores (Immunization, Lab, Urology...) run by the departments themselves.
    /** Supplier invoices recorded at receipt (item 6.1): list, attach a scan/photo, open a file. */
    supplierInvoices: {
      list: (p: { status?: string; department?: string; bill_id?: string } = {}) =>
        fetchRaw<{ invoices: any[] }>('/stock/stores/invoices?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()),
      upload: (invoiceId: number | string, file: File) => {
        const fd = new FormData();
        fd.append('file', file);
        return sendFormData<any>('/stock/stores/invoices/' + invoiceId + '/files', 'POST', fd);
      },
      open: (invoiceId: number | string, fileId: number | string) => openPdfGet('/stock/stores/invoices/' + invoiceId + '/files/' + fileId),
      linkBill: (invoiceId: number | string, billNumber: string) =>
        sendJson<any>('/stock/stores/invoices/' + invoiceId + '/link-bill', 'POST', { bill_number: billNumber }),
    },
    stores: {
      get: (path: string, params?: Record<string, any>) => {
        const qs = new URLSearchParams();
        Object.entries(params ?? {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') qs.set(k, String(v)); });
        return fetchRaw<any>('/stock/stores' + path + (qs.toString() ? '?' + qs : ''));
      },
      post: (path: string, body: Record<string, any>) => sendJson<any>('/stock/stores' + path, 'POST', body),
    },
    /** The Emergency button and the board everyone works from (routers/emergency.py). */
    emergency: {
      open: (p: Record<string, any>) => sendJson<{ emergency_id: number; encounter: any; already_active: boolean; again: boolean; told: number;
        nobody_from: string[]; phone: { name: string; phone?: string | null }[]; patient: { id: number; mrn: string; name: string }; bill?: any }>('/emergency', 'POST', p),
      live: () => fetchRaw<{ emergencies: any[]; ring: number[]; asks: any[]; can_direct?: boolean }>('/emergency/live'),
      recent: () => fetchRaw<any>('/emergency/recent'),
      types: () => fetchRaw<{ types: { code: string; label: string; active: boolean; suggest: Record<string, string[]> }[]; asks: { code: string; label: string }[] }>('/emergency/types'),
      saveType: (code: string, p: { label: string; active: boolean; suggest: Record<string, string[]> }) => sendJson<any>('/emergency/types/' + encodeURIComponent(code), 'PUT', p),
      board: (id: number | string) => fetchRaw<any>('/emergency/' + id),
      answer: (id: number | string, answer: 'coming' | 'cannot') => sendJson<any>(`/emergency/${id}/answer`, 'POST', { answer }),
      ask: (id: number | string, code: string, text?: string) => sendJson<{ told: number; teams: string[] }>(`/emergency/${id}/ask`, 'POST', { code, text: text || undefined }),
      askState: (id: number | string, askId: number, state: 'waiting' | 'on_it' | 'done' | 'cannot') => sendJson<any>(`/emergency/${id}/ask/${askId}`, 'POST', { state }),
      note: (id: number | string, text: string) => sendJson<any>(`/emergency/${id}/note`, 'POST', { text }),
      advise: (id: number | string, text: string) => sendJson<{ told: number }>(`/emergency/${id}/advice`, 'POST', { text }),
      adviceDone: (id: number | string, adviceId: number) => sendJson<any>(`/emergency/${id}/advice/${adviceId}`, 'POST', {}),
      details: (id: number | string, p: Record<string, any>) => sendJson<any>(`/emergency/${id}/details`, 'POST', p),
      check: (id: number | string, text: string, done: boolean) => sendJson<any>(`/emergency/${id}/check`, 'POST', { text, done }),
      setType: (id: number | string, code: string) => sendJson<any>(`/emergency/${id}/type`, 'POST', { code }),
      identify: (id: number | string, p: Record<string, any>) => sendJson<{ patient: { mrn: string; name: string } }>(`/emergency/${id}/identify`, 'POST', p),
      close: (id: number | string, outcome: string, text?: string) => sendJson<any>(`/emergency/${id}/close`, 'POST', { outcome, text: text || undefined }),
    },
    appointments: {
      one: (id: number | string) => fetchRaw<{ appointment: any }>('/appointments/' + id),
      // The doctors' rota: who works which day or night
      rota: (month: string) => fetchRaw<any>('/appointments/rota?month=' + month),
      myDuties: () => fetchRaw<{ duties: { date: string; label: string; starts: string; ends: string }[] }>('/appointments/rota/mine'),
      setRotaDay: (p: { doctor_id: string; date: string; code: string | null }) => sendJson<any>('/appointments/rota/day', 'POST', p),
      fillRota: (p: Record<string, any>) => sendJson<any>('/appointments/rota/fill', 'POST', p),
      saveDuties: (list: Record<string, any>[]) => sendJson<any>('/appointments/rota/duties', 'PUT', list),
      createSlot: (p: Record<string, any>) => sendJson<any>('/appointments/slots', 'POST', {
        ...p,
        doctor_id: p.doctor_id || undefined,
        doctor_name: p.doctor_name ?? p.provider_name,
        slot_date: p.slot_date ?? p.date,
        slot_time: p.slot_time ?? p.start_time,
        max_patients: p.max_patients ?? p.capacity,
        department: p.department === 'General OPD' ? 'OPD' : p.department,
      }),
      listSlots: (params?: { date?: string; provider?: string; availableOnly?: boolean; mine?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.mine)     qs.set('mine', 'true');
        if (params?.date)     qs.set('slot_date', params.date);
        if (params?.provider) qs.set('doctor_name', params.provider);
        if (params?.availableOnly === false) qs.set('available_only', 'false');
        return fetchRaw<any>('/appointments/slots' + (qs.toString() ? '?' + qs : ''));
      },
      deleteSlot: (id: string) => sendDelete<any>('/appointments/slots/' + id),
      book: (p: Record<string, any>) => sendJson<any>('/appointments/book', 'POST', p),
      // Doctors' clinic hours, and booking into the free times they leave
      bookableDoctors: () => fetchRaw<{ me: string | null; doctors: { id: string; full_name: string; specialty?: string | null; has_hours: boolean; days: number[]; next_free: { date: string; time: string } | null }[] }>('/appointments/bookable-doctors'),
      freeTimes: (doctorId: string, from: string, days = 7) =>
        fetchRaw<{ days: { date: string; free: { time: string; mins: number }[]; booked: number; closed: string | null }[] }>(`/appointments/free-times?doctor_id=${doctorId}&date_from=${from}&days=${days}`),
      bookTime: (p: Record<string, any>) =>
        sendJson<{ ok: boolean; appointments: any[]; missed: { date: string; why: string }[]; doctor: { id: string; full_name: string } }>('/appointments/book-time', 'POST', p),
      hours: (doctorId: string) => fetchRaw<any>('/appointments/hours/' + doctorId),
      setHours: (doctorId: string, lines: Record<string, any>[]) => sendJson<any>('/appointments/hours/' + doctorId, 'PUT', { lines }),
      addClinicDay: (doctorId: string, p: Record<string, any>) => sendJson<any>('/appointments/hours/' + doctorId + '/day', 'POST', p),
      addDaysOff: (doctorId: string, p: Record<string, any>) => sendJson<any>('/appointments/hours/' + doctorId + '/off', 'POST', p),
      removeClinicDay: (doctorId: string, kind: 'day' | 'off', id: number) => sendDelete<any>(`/appointments/hours/${doctorId}/${kind}/${id}`),
      list: (params?: { date?: string; date_to?: string; status?: string; mine?: boolean; patient_id?: number; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.limit)   qs.set('limit',   String(params.limit));
        if (params?.mine)    qs.set('mine',    'true');
        if (params?.date)    qs.set('date',    params.date);
        if (params?.date_to) qs.set('date_to', params.date_to);
        if (params?.status)  qs.set('status',  params.status === 'scheduled' ? 'booked' : params.status);
        return fetchRaw<any>('/appointments' + (qs.toString() ? '?' + qs : ''));
      },
      arrive:   (id: string) => sendJson<any>('/appointments/' + id + '/arrive',   'PATCH', {}),
      complete: (id: string) => sendJson<any>('/appointments/' + id + '/complete', 'PATCH', {}),
      cancel:   (id: string, p: Record<string, any>) => sendJson<any>('/appointments/' + id + '/cancel', 'PATCH', p),
      noShow:   (id: string) => sendJson<any>('/appointments/' + id + '/no-show', 'PATCH', {}),
      // Scheduling Control Center additions
      calendar: (params?: { date_from?: string; date_to?: string; doctor_name?: string; doctor_id?: string; department?: string; mine?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.mine)        qs.set('mine',        'true');
        if (params?.date_from)   qs.set('date_from',   params.date_from);
        if (params?.date_to)     qs.set('date_to',     params.date_to);
        if (params?.doctor_id)   qs.set('doctor_id',   params.doctor_id);
        else if (params?.doctor_name) qs.set('doctor_name', params.doctor_name);
        if (params?.department)  qs.set('department',  params.department);
        return fetchRaw<any>('/appointments/calendar' + (qs.toString() ? '?' + qs : ''));
      },
      doctors:  () => fetchRaw<{ doctors: { doctor_name: string; department: string }[] }>('/appointments/doctors'),
      nextSlot: (params?: { doctor_name?: string; department?: string }) => {
        const qs = new URLSearchParams();
        if (params?.doctor_name) qs.set('doctor_name', params.doctor_name);
        if (params?.department)  qs.set('department',  params.department);
        return fetchRaw<any>('/appointments/next-slot' + (qs.toString() ? '?' + qs : ''));
      },
      remind: (id: string) => sendJson<any>('/appointments/' + id + '/remind', 'POST', {}),
    },
    coverage: {
      quote: (p: Record<string, any>) => sendJson<any>('/coverage/quote', 'POST', p),
      estimateBill: (p: Record<string, any>) => sendJson<any>('/coverage/estimate-bill', 'POST', p),
      /** HMO patients: everyone under cover, or with dates those attended to as HMO patients in that period. */
      patients: (params?: { hmo_id?: string | number; search?: string; date_from?: string; date_to?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.hmo_id) qs.set('hmo_id', String(params.hmo_id));
        if (params?.search) qs.set('search', params.search);
        if (params?.date_from) qs.set('date_from', params.date_from);
        if (params?.date_to) qs.set('date_to', params.date_to);
        if (params?.limit) qs.set('limit', String(params.limit));
        return fetchRaw<any>('/coverage/patients' + (qs.toString() ? '?' + qs : ''));
      },
      hmos: (all = false) => fetchRaw<any>('/coverage/hmos' + (all ? '?active_only=false' : '')),
      createHmo: (p: Record<string, any>) => sendJson<any>('/coverage/hmos', 'POST', p),
      updateHmo: (id: number | string, p: Record<string, any>) => sendJson<any>('/coverage/hmos/' + id, 'PATCH', p),
      listPlans: (hmo_id: number | string, activeOnly = true) =>
        fetchRaw<any>('/coverage/hmos/' + hmo_id + '/plans' + (activeOnly ? '' : '?active_only=false')),
      createPlan: (hmo_id: number | string, p: Record<string, any>) =>
        sendJson<any>('/coverage/hmos/' + hmo_id + '/plans', 'POST', p),
      services: (params?: { category?: string; q?: string; limit?: number; company?: string } | string) => {
        // Legacy call sites passed a bare category string.
        const p = typeof params === 'string' ? { category: params } : (params ?? {});
        const qs = new URLSearchParams();
        if (p.category) qs.set('category', p.category);
        if (typeof params !== 'string' && params?.company) qs.set('company', params.company);
        if (p.q) qs.set('q', p.q);
        if (p.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return fetchRaw<any>('/coverage/services' + (s ? '?' + s : ''));
      },
      /** Every HMO's negotiated price for one service (migration 198). */
      servicePayerPrices: (serviceId: number | string, kind = 'service') =>
        fetchRaw<any>('/coverage/services/' + serviceId + '/payer-prices?kind=' + kind),
      /** One HMO's own prices, names and codes for our services and lab tests. */
      hmoTerms: (hmoId: number | string, params?: { q?: string; own_only?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.q) qs.set('q', params.q);
        if (params?.own_only) qs.set('own_only', 'true');
        return fetchRaw<any>('/coverage/hmos/' + hmoId + '/terms' + (qs.toString() ? '?' + qs : ''));
      },
      saveHmoTerm: (hmoId: number | string, p: { kind: string; id: number | string; price: number; payer_name?: string; payer_code?: string; covered?: boolean }) =>
        sendJson<any>('/coverage/hmos/' + hmoId + '/terms', 'PUT', p),
      dropHmoTerm: (hmoId: number | string, kind: string, id: number | string) =>
        sendJson<any>('/coverage/hmos/' + hmoId + '/terms?kind=' + kind + '&id=' + id, 'DELETE', {}),
      /** What the patient's HMO or staff scheme covers, and its price: everything marked not covered, and what `q` finds. */
      patientHmoTerms: (patientId: number | string, p: { encounter_id?: number | string; q?: string } = {}) =>
        fetchRaw<{ hmo: any; rows: any[]; not_covered: any[] }>('/coverage/patients/' + patientId + '/hmo-terms?'
          + new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))),
      createService: (p: Record<string, any>) => sendJson<any>('/coverage/services', 'POST', p),
      updateService: (id: string | number, p: Record<string, any>) => sendJson<any>('/coverage/services/' + id, 'PATCH', p),
      listRules: (hmo_id?: string) => fetchRaw<any>('/coverage/rules' + (hmo_id ? '?hmo_id=' + encodeURIComponent(hmo_id) : '')),
      createRule: (p: Record<string, any>) => sendJson<any>('/coverage/rules', 'POST', p),
      updateRule: (id: number | string, p: Record<string, any>) => sendJson<any>('/coverage/rules/' + id, 'PATCH', p),
      previewTariffImport: (hmoId: number | string, file: File) => {
        const fd = new FormData();
        fd.append('file', file);
        return sendFormData<any>('/coverage/hmos/' + hmoId + '/tariff-import/preview', 'POST', fd);
      },
      commitTariffImport: (hmoId: number | string, rows: any[]) =>
        sendJson<any>('/coverage/hmos/' + hmoId + '/tariff-import/commit', 'POST', { rows }),
      listPatientInsurance: (patientId: number | string) =>
        fetchRaw<any>('/coverage/patient-insurance?patient_id=' + patientId),
      createPatientInsurance: (p: Record<string, any>) => sendJson<any>('/coverage/patient-insurance', 'POST', p),
      updatePatientInsurance: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/coverage/patient-insurance/' + id, 'PATCH', p),
      listClaims: (params?: { patient_id?: number | string; status?: string; hmo_provider_id?: number | string }) => {
        const qs = new URLSearchParams();
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.status) qs.set('status', params.status);
        if (params?.hmo_provider_id) qs.set('hmo_provider_id', String(params.hmo_provider_id));
        const q = qs.toString();
        return fetchRaw<any>('/coverage/claims' + (q ? '?' + q : ''));
      },
      updateClaim: (id: number | string, p: Record<string, any>) => sendJson<any>('/coverage/claims/' + id, 'PATCH', p),
      requestAuthorization: (p: Record<string, any>) => sendJson<any>('/coverage/authorizations', 'POST', p),
      listAuthorizations: (status?: string) => fetchRaw<any>('/coverage/authorizations' + (status ? '?status=' + encodeURIComponent(status) : '')),
      resolveAuthorization: (id: number, p: Record<string, any>) => sendJson<any>('/coverage/authorizations/' + id, 'PATCH', p),
      /** HMO desk: the HMO patients on the queue now (and discharged in the last `days` days). */
      hmoDesk: (days = 0) => fetchRaw<any>('/coverage/hmo-desk?days=' + days),
      hmoDeskPatient: (encounterId: number | string) => fetchRaw<any>('/coverage/hmo-desk/' + encounterId),
      hmoClaimsHistory: (p: { q?: string; dob?: string; date_from?: string; date_to?: string }) =>
        fetchRaw<{ patients: any[]; total: number }>('/coverage/hmo-desk/claims-history?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][])),
      /** One row per visit (consultation, tests, drugs together), with who paid and how much. */
      patientVisits: (patientId: number | string) => fetchRaw<{ visits: any[] }>(`/coverage/patients/${patientId}/visits`),
      /** Every HMO visit's claims form on a day, or a range of days. */
      hmoClaimsForms: (from: string, to: string) => fetchRaw<{ forms: any[] }>(`/coverage/hmo-desk/claims-forms?date_from=${from}&date_to=${to}`),
      hmoClaimsFormsPrint: (visits: (number | string)[]) => fetchRaw<{ forms: any[] }>('/coverage/hmo-desk/claims-forms/print?visits=' + visits.join(',')),
      hmoDeskVerify: (encounterId: number | string, verified: boolean, note?: string) =>
        sendJson<any>('/coverage/hmo-desk/' + encounterId + '/verify', 'POST', { verified, note }),
      /** The patient's earlier HMO visits never signed for. */
      hmoEarlierUnsigned: (encounterId: number | string) => fetchRaw<any>('/coverage/hmo-desk/' + encounterId + '/earlier-unsigned'),
      /** The patient's signature for the visit's claims form, from the signature pad. */
      hmoDeskSignature: async (encounterId: number | string, file: File, also: number[] = []): Promise<{ signature_url: string; also_signed?: number[] }> => {
        const token = await getBearerToken();
        const form = new FormData();
        form.append('file', file);
        const res = await fetch429(apiUrl('/coverage/hmo-desk/' + encounterId + '/signature' + (also.length ? '?also=' + also.join(',') : '')), {
          method: 'POST', headers: { 'Authorization': `Bearer ${token}` }, body: form,
        });
        if (!res.ok) throw new ApiError('Signature upload failed', res.status, 'server');
        return res.json();
      },
      /** The HMO team's check of a visit's billed services (covered / not covered / HMO approval). */
      visitServices: (encounterId: number | string) => fetchRaw<any>('/coverage/visits/' + encounterId + '/services'),
      /** Prices still to set: what has none, finding any other, setting one, and a service not on the list. */
      missingPrices: () => fetchRaw<{ rows: any[]; count: number; can_change: boolean }>('/coverage/prices/missing'),
      findPrices: (q: string) => fetchRaw<{ rows: any[]; can_change: boolean }>('/coverage/prices/find?q=' + encodeURIComponent(q)),
      setPrice: (kind: string, id: number | string, price: number) => sendJson<any>('/coverage/prices/' + kind + '/' + id, 'PUT', { price }),
      addService: (p: { name: string; category: string; price: number }) => sendJson<any>('/coverage/prices', 'POST', p),
      decideService: (itemId: number | string, decision: 'covered' | 'not_covered', note?: string) =>
        sendJson<any>('/coverage/bill-items/' + itemId + '/decision', 'POST', { decision, note }),
      requestServiceApproval: (itemId: number | string, reason: string) =>
        sendJson<any>('/coverage/bill-items/' + itemId + '/request-approval', 'POST', { reason }),
      answerServiceApproval: (itemId: number | string, p: { approved: boolean; authorization_code?: string; note?: string }) =>
        sendJson<any>('/coverage/bill-items/' + itemId + '/approval', 'POST', p),
      approvalRequests: () => fetchRaw<any>('/coverage/approval-requests'),
      /** Signing tablet: send "please sign" to the tablet, which shows the pad; the signature lands on the claims form. */
      signRequest: (encounterId: number | string, station = 'pharmacy', first = false) =>
        sendJson<any>('/coverage/signing/requests', 'POST', { encounter_id: Number(encounterId), station, first }),
      /** Where the visit's claims form stands: on the tablet, signed by the patient, signed by the pharmacist. */
      signVisit: (encounterId: number | string) => fetchRaw<any>('/coverage/signing/visits/' + encounterId),
      signAsPharmacist: (encounterId: number | string) => sendJson<any>('/coverage/signing/visits/' + encounterId + '/pharmacist', 'POST', { signed: true }),
      /** The tablet's own calls: the form waiting to be signed, and "not my form". */
      signForm: (id: number | string) => fetchRaw<any>('/coverage/signing/requests/' + id + '/form'),
      signDecline: (id: number | string) => sendJson<any>('/coverage/signing/requests/' + id + '/decline', 'POST', {}),
      /** The patient signs a receipt (signing tablet at the cashier, or the cashier's screen). */
      signReceiptRequest: (paymentId: number | string, station = 'cashier') =>
        sendJson<any>('/coverage/signing/requests', 'POST', { payment_id: Number(paymentId), station }),
      signRequestStatus: (id: number | string) => fetchRaw<any>('/coverage/signing/requests/' + id),
      signRequestCancel: (id: number | string) => sendJson<any>('/coverage/signing/requests/' + id + '/cancel', 'POST', {}),
      signStation: (station: string) => fetchRaw<any>('/coverage/signing/station/' + encodeURIComponent(station)),
      signComplete: (id: number | string, imageData: string, also: number[] = []) =>
        sendJson<any>('/coverage/signing/requests/' + id + '/sign', 'POST', { image_data: imageData, also }),
    },
    hope: {
      sync: (entity: 'patients' | 'appointments' | 'admissions' | 'lab' | 'pharmacy' | 'billing', limit = 200) =>
        sendJson<any>('/hope/sync/' + entity + '?limit=' + String(limit), 'POST', {}),
    },
    clinical: {
      /** What a department has done, newest first, Hope's years included (pharmacy, lab, radiology, theatre, immunization, clinics). */
      /** Staff names to pick instead of type. */
      people: (kind: string) => fetchRaw<{ people: any[] }>('/clinical/people?kind=' + kind),
      deptHistory: (dept: string, p?: { search?: string; patient_id?: number; specialty?: string; date_from?: string; date_to?: string; limit?: number; offset?: number }) => {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(p ?? {})) if (v != null && v !== "") qs.set(k, String(v));
        return fetchRaw<any>('/clinical/history/' + dept + (qs.size ? '?' + qs : ''));
      },
      hopeDoctorOrders: (patientId: number | string) => fetchRaw<any>('/clinical/history/patient/' + patientId + '/orders'),
      searchIcd10: (q: string) => fetchRaw<any>('/clinical/icd10?q=' + encodeURIComponent(q)),
      /** ICD-10 diagnoses suggested from what the doctor has written (complaint, history, examination, assessment). */
      suggestIcd10: (text: string) => fetchRaw<any>('/clinical/icd10/suggest?text=' + encodeURIComponent(text.slice(0, 1500))),
      listNoteTitles: (department?: string) =>
        fetchRaw<any>('/clinical/note-titles' + (department ? '?department=' + encodeURIComponent(department) : '')),
      searchDrugs: (q: string) => fetchRaw<any>('/clinical/drugs?q=' + encodeURIComponent(q)),

      // ── Phase B0: migrated Hope reference data (migrations 179-195) ──────
      // NOTE: listNoteTitles above serves royan_note_titles (5 seed rows, the
      // note-type catalog). listNoteTemplates below serves royan_note_templates
      // (528 migrated phrase bundles). Different tables, different purposes.
      listNoteTemplates: (p?: { context_type?: string; scope?: string; q?: string }) => {
        const qs = new URLSearchParams();
        if (p?.context_type) qs.set('context_type', p.context_type);
        if (p?.scope) qs.set('scope', p.scope);
        if (p?.q) qs.set('q', p.q);
        const s = qs.toString();
        return fetchRaw<any>('/clinical/note-templates' + (s ? '?' + s : ''));
      },
      listNoteTemplateTexts: (templateId: number | string, contextType?: string) =>
        fetchRaw<any>('/clinical/note-templates/' + templateId + '/texts' +
          (contextType ? '?context_type=' + encodeURIComponent(contextType) : '')),
      // A doctor's own templates. Only the owner can update or delete one.
      createNoteTemplate: (body: NoteTemplateWrite) =>
        sendJson<any>('/clinical/note-templates', 'POST', body),
      updateNoteTemplate: (templateId: number | string, body: NoteTemplateWrite) =>
        sendJson<any>('/clinical/note-templates/' + templateId, 'PUT', body),
      deleteNoteTemplate: (templateId: number | string) =>
        sendJson<any>('/clinical/note-templates/' + templateId, 'DELETE', {}),

      listExamTemplates: (p?: { category?: string; patient_sex?: string | null }) => {
        const qs = new URLSearchParams();
        if (p?.category) qs.set('category', p.category);
        if (p?.patient_sex) qs.set('patient_sex', p.patient_sex);
        const s = qs.toString();
        return fetchRaw<any>('/clinical/exam-templates' + (s ? '?' + s : ''));
      },
      // Capped server-side: 44,405 findings exist, ~2,760 per ROS organ system.
      listExamFindings: (templateId: number | string, p?: { q?: string; defaults_only?: boolean; limit?: number }) => {
        const qs = new URLSearchParams();
        if (p?.q) qs.set('q', p.q);
        if (p?.defaults_only) qs.set('defaults_only', 'true');
        if (p?.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return fetchRaw<any>('/clinical/exam-templates/' + templateId + '/findings' + (s ? '?' + s : ''));
      },

      searchSmartPhrases: (q?: string, isNursing?: boolean) => {
        const qs = new URLSearchParams();
        if (q) qs.set('q', q);
        if (isNursing !== undefined) qs.set('is_nursing', String(isNursing));
        const s = qs.toString();
        return fetchRaw<any>('/clinical/smart-phrases' + (s ? '?' + s : ''));
      },
      listSmartPhraseOptions: (tokenId: string) =>
        fetchRaw<any>('/clinical/smart-phrase-options?token_id=' + encodeURIComponent(tokenId)),

      listOrderSets: () => fetchRaw<any>('/clinical/order-sets'),
      listOrderSetItems: (orderSetId: number | string) =>
        fetchRaw<any>('/clinical/order-sets/' + orderSetId + '/items'),

      searchRadiologyCatalog: (q?: string) =>
        fetchRaw<any>('/clinical/radiology-catalog' + (q ? '?q=' + encodeURIComponent(q) : '')),
      searchSurgeryCatalog: (q?: string) =>
        fetchRaw<any>('/clinical/surgery-catalog' + (q ? '?q=' + encodeURIComponent(q) : '')),
      searchAllergens: (q: string) =>
        fetchRaw<any>('/clinical/allergens?q=' + encodeURIComponent(q)),
      searchDiagnosisCatalog: (q?: string) =>
        fetchRaw<any>('/clinical/diagnosis-catalog' + (q ? '?q=' + encodeURIComponent(q) : '')),
      searchTariffCatalog: (q?: string) =>
        fetchRaw<any>('/clinical/tariff-catalog' + (q ? '?q=' + encodeURIComponent(q) : '')),

      // Patient-scoped note listing across ALL encounters. The only other note
      // listing is encounter-scoped (queue.listNotes), which is right for a
      // consultation but wrong for the Nurse Station.
      listPatientNotes: (patientId: number | string, p?: { note_type?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (p?.note_type) qs.set('note_type', p.note_type);
        if (p?.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return fetchRaw<any>('/clinical/patients/' + patientId + '/notes' + (s ? '?' + s : ''));
      },

      /**
       * Recent notes across every patient — the ward's activity rather than one
       * chart's. Backs the Nursing Station, where the question is "what has been
       * written since my last shift", not "what is on this patient".
       */
      listRecentNotes: (p?: { note_type?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (p?.note_type) qs.set('note_type', p.note_type);
        if (p?.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return fetchRaw<any>('/clinical/notes/recent' + (s ? '?' + s : ''));
      },

      // Patient-scoped migrated history (backs the new chart cards in B2)
      listFlowsheet: (patientId: number | string, limit = 200) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/flowsheet?limit=' + limit),
      listWardStays: (patientId: number | string) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/ward-stays'),
      listPatientDocuments: (patientId: number | string) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/documents'),
      addScannedNote: (p: { patient_id: number; encounter_id?: number; kind: string; written_by?: string; written_on?: string; comment?: string }, file: File) => {
        const fd = new FormData();
        for (const [k, v] of Object.entries(p)) if (v != null && v !== "") fd.append(k, String(v));
        fd.append("file", file);
        return sendFormData<any>('/clinical/scanned-notes', 'POST', fd);
      },
      scannedNoteFile: (id: number) => fetchBlob('/clinical/scanned-notes/' + id + '/file'),
      removeScannedNote: (id: number, reason: string) => sendJson<any>('/clinical/scanned-notes/' + id + '/remove', 'POST', { reason }),
      listMedicationAdministration: (patientId: number | string) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/medication-administration'),
      listPatientEncounters: (patientId: number | string, limit = 100) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/encounters?limit=' + limit),
      /** One row per real visit: an imported day's billing / pharmacy / lab / OPD encounters together. */
      listPatientVisits: (patientId: number | string, limit = 200) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/visits?limit=' + limit),
      financialLedger: (patientId: number | string, limit = 100) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/financial-ledger?limit=' + limit),
      doctorSchedule: (doctorRef?: string) =>
        fetchRaw<any>('/clinical/doctor-schedule' + (doctorRef ? '?doctor_ref=' + encodeURIComponent(doctorRef) : '')),
      hopeArchive: (sourceTable?: string, limit = 50) =>
        fetchRaw<any>('/clinical/hope-archive?limit=' + limit + (sourceTable ? '&source_table=' + encodeURIComponent(sourceTable) : '')),
      listBillingHistory: (patientId: number | string, limit = 100) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/billing-history?limit=' + limit),

      addNoteAddendum: (encounterId: number | string, noteId: number | string, p: { content: string; reason?: string }) =>
        sendJson<any>('/queue/encounters/' + encounterId + '/notes/' + noteId + '/addendum', 'POST', p),
      // Amend = correct the note in place (marked Corrected; the wording before is kept in its history)
      correctNote: (encounterId: number | string, noteId: number | string,
                    p: { subjective?: string; objective?: string; assessment?: string; plan?: string; content?: string; reason?: string; sign?: boolean }) =>
        sendJson<any>('/queue/encounters/' + encounterId + '/notes/' + noteId + '/correct', 'POST', p),
      listProblems: (patientId: number | string, status?: string) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/problems' + (status ? '?status=' + encodeURIComponent(status) : '')),
      addProblem: (patientId: number | string, p: Record<string, any>) =>
        sendJson<any>('/clinical/patients/' + patientId + '/problems', 'POST', p),
      updateProblem: (problemId: number | string, p: Record<string, any>) =>
        sendJson<any>('/clinical/problems/' + problemId, 'PATCH', p),
      deleteProblem: (problemId: number | string) =>
        sendJson<any>('/clinical/problems/' + problemId, 'DELETE', {}),
      // Postings — CPRS cover-sheet clinical flags/notices
      listPostings: (patientId: number | string, activeOnly = true) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/postings?active_only=' + activeOnly),
      addPosting: (patientId: number | string, p: Record<string, any>) =>
        sendJson<any>('/clinical/patients/' + patientId + '/postings', 'POST', p),
      resolvePosting: (postingId: number | string) =>
        sendJson<any>('/clinical/postings/' + postingId + '/resolve', 'PATCH', {}),
      // Clinical Reminders — CPRS cover-sheet due/overdue care-gap alerts
      listReminders: (patientId: number | string) =>
        fetchRaw<any>('/clinical/patients/' + patientId + '/reminders'),
      dismissReminder: (reminderId: number | string) =>
        sendJson<any>('/clinical/reminders/' + reminderId + '/dismiss', 'PATCH', {}),
    },
    consent: {
      list: (patientId: number | string) => fetchRaw<any>('/patients/' + patientId + '/consent'),
      options: (patientId: number | string) => fetchRaw<any>('/patients/' + patientId + '/consent/options'),
      get: (patientId: number | string, id: number | string) => fetchRaw<any>('/patients/' + patientId + '/consent/' + id),
      add: (patientId: number | string, p: Record<string, any>) =>
        sendJson<any>('/patients/' + patientId + '/consent', 'POST', p),
    },
    inpatientBill: {
      get: (encounterId: number | string) =>
        fetchRaw<any>('/billing_hospital/inpatient-bill/' + encounterId),
      addLine: (encounterId: number | string, p: Record<string, any>) =>
        sendJson<any>('/billing_hospital/inpatient-bill/' + encounterId + '/lines', 'POST', p),
    },
    // ── Phase 2 additions ────────────────────────────────────────────────
    pharmacy: {
      // Prescriptions (consolidated here to avoid duplicate key override —
      // see the `lab` block below for the same pattern)
      stats: () => fetchRaw<any>('/pharmacy/stats'),
      administrationQueue: (params?: { encounter_id?: number | string }) => {
        const qs = params?.encounter_id ? '?encounter_id=' + params.encounter_id : '';
        return fetchRaw<any>('/pharmacy/administration-queue' + qs);
      },
      /** The inpatient drug chart: one stay, the ward round, and the nurse's one press for each dose. */
      drugChart: (encounterId: string | number) => fetchRaw<any>('/pharmacy/encounters/' + encounterId + '/drug-chart'),
      medicationRound: () => fetchRaw<any>('/pharmacy/medication-round'),
      recordDose: (rxId: string | number, p: { status?: string; units?: number; at?: string; reason?: string; notes?: string }) =>
        sendJson<any>('/pharmacy/prescriptions/' + rxId + '/dose', 'POST', p),
      undoDose: (doseId: string | number) => sendJson<any>('/pharmacy/doses/' + doseId + '/undo', 'POST', {}),
      drugsReceived: (encounterId: string | number) => sendJson<any>('/pharmacy/encounters/' + encounterId + '/received', 'POST', {}),
      pendingApprovals: () => fetchRaw<any>('/pharmacy/prescriptions/pending-approval'),
      approvalDecision: (rxId: number | string, approved: boolean, note?: string) =>
        sendJson<any>('/pharmacy/prescriptions/' + rxId + '/approval-decision', 'POST', { approved, note }),
      requestApproval: (rxId: number | string, reason?: string) =>
        sendJson<any>('/pharmacy/prescriptions/' + rxId + '/request-approval', 'POST', { reason }),
      decideApproval: (rxId: number | string, approved: boolean, note?: string) =>
        sendJson<any>('/pharmacy/prescriptions/' + rxId + '/approval-decision', 'POST', { approved, note }),
      createRx: (p: Record<string, any>) => sendJson<any>('/pharmacy/prescriptions', 'POST', p),
      listRx: (params?: { status?: string; encounter_id?: string | number; patient_id?: string | number; view?: "active" | "done" | "ward" }) => {
        // Real backend status values only (pending|partially_dispensed|
        // dispensed|cancelled|returned) — the old active/partial alias-remap
        // shim is gone now that the panel replaces the pill-filtered page.
        const qs = new URLSearchParams();
        if (params?.status) qs.set('status', params.status);
        if (params?.encounter_id) qs.set('encounter_id', String(params.encounter_id));
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.view) qs.set('view', params.view);
        return fetchRaw<any>('/pharmacy/prescriptions' + (qs.toString() ? '?' + qs : ''));
      },
      getRx: (id: string | number) => fetchRaw<any>('/pharmacy/prescriptions/' + id),
      dispense: (id: string | number, p: Record<string, any>) => sendJson<any>('/pharmacy/prescriptions/' + id + '/dispense', 'POST',  p),
      cancel:   (id: string | number, p: Record<string, any> = {}) => sendJson<any>('/pharmacy/prescriptions/' + id + '/cancel',   'POST', p),
      // pharmacy meeting (Dec 2026): the pharmacist changes what is given (the doctor's order is kept), or records it not given
      confirmRxPrice: (id: string | number, keep = false) => sendJson<{ ok: boolean; unit_price: number; note?: string | null }>('/pharmacy/prescriptions/' + id + '/confirm-price' + (keep ? '?keep=true' : ''), 'POST', {}),
      changeIssue: (issueId: string | number, p: Record<string, any>) => sendJson<any>('/pharmacy/issues/' + issueId + '/change', 'POST', p),
      modifyRx: (id: string | number, p: Record<string, any>) => sendJson<any>('/pharmacy/prescriptions/' + id + '/modify', 'POST', p),
      /** A drug the patient's HMO does not cover: the patient pays, or the HMO desk asks the HMO. */
      whoPays: (id: string | number, choice: 'patient' | 'ask_hmo', reason?: string) => sendJson<any>('/pharmacy/prescriptions/' + id + '/who-pays', 'POST', { choice, reason }),
      notGiven: (id: string | number, reason: string) => sendJson<any>('/pharmacy/prescriptions/' + id + '/not-given', 'POST', { reason }),
      // open (inpatient) prescriptions: only the doctor stops one; open / one-off before anything is given
      discontinue: (id: string | number, reason: string, remove = false) => sendJson<any>('/pharmacy/prescriptions/' + id + '/discontinue', 'POST', { reason, remove }),
      // a ward patient's drugs: issue several to one nurse, the nurse confirms what was given, the pharmacist closes them
      wardDrugs: (encounterId: string | number) => fetchRaw<any>('/pharmacy/encounters/' + encounterId + '/ward-drugs'),
      dischargeSteps: (encounterId: string | number) => fetchRaw<any>('/pharmacy/encounters/' + encounterId + '/discharge-steps'),
      issueDrugs: (encounterId: string | number, p: { collected_by: string; lines: { prescription_id: number; quantity: number }[] }) =>
        sendJson<any>('/pharmacy/encounters/' + encounterId + '/issue-drugs', 'POST', p),
      confirmGiven: (encounterId: string | number, p: { nurse: string; lines: { prescription_id: number; given: number; restock?: boolean }[] }) =>
        sendJson<any>('/pharmacy/encounters/' + encounterId + '/confirm-given', 'POST', p),
      finishDrugs: (encounterId: string | number, p: { nurse?: string; lines: { prescription_id: number; given: number; restock?: boolean }[]; not_given: number[] }) =>
        sendJson<any>('/pharmacy/encounters/' + encounterId + '/finish-drugs', 'POST', p),
      setOpen: (id: string | number, is_open: boolean) => sendJson<any>('/pharmacy/prescriptions/' + id + '/open', 'POST', { is_open }),
      // ward requisitions, consumables in use, stock vs what is owed (pharmacy meeting, Dec 2026)
      requisitions: {
        departments: () => fetchRaw<{ departments: { code: string; name: string }[]; wards: string[] }>('/pharmacy/requisition-departments'),
        list: (status: 'open' | 'issued' | 'cancelled' | 'all' = 'open', mine = false) =>
          fetchRaw<any>('/pharmacy/requisitions?status=' + status + (mine ? '&mine=true' : '')),
        get: (id: number | string) => fetchRaw<any>('/pharmacy/requisitions/' + id),
        create: (p: Record<string, any>) => sendJson<any>('/pharmacy/requisitions', 'POST', p),
        issue: (id: number | string, p: { collected_by: string; lines?: { line_id: number; quantity: number }[] }) =>
          sendJson<any>('/pharmacy/requisitions/' + id + '/issue', 'POST', p),
        cancel: (id: number | string, reason: string) => sendJson<any>('/pharmacy/requisitions/' + id + '/cancel', 'POST', { reason }),
        inUse: (state: 'open' | 'finished' | 'all' = 'open', department?: string) =>
          fetchRaw<any>('/pharmacy/consumables-in-use?state=' + state + (department ? '&department=' + encodeURIComponent(department) : '')),
        openContainer: (p: Record<string, any>) => sendJson<any>('/pharmacy/consumables-in-use', 'POST', p),
        finished: (id: number | string) => sendJson<any>('/pharmacy/consumables-in-use/' + id + '/finished', 'POST', {}),
        spend: (months = 6) => fetchRaw<any>('/pharmacy/consumables-spend?months=' + months),
        stockVsOwed: () => fetchRaw<any>('/pharmacy/stock-vs-owed'),
      },
      administer: (id: string | number, p: Record<string, any>) => sendJson<any>('/pharmacy/prescriptions/' + id + '/administer', 'POST', p),
      // Allergies
      listAllergies: (patientId: number | string) =>
        fetchRaw<any>('/pharmacy/allergies/' + patientId),
      addAllergy: (patientId: number | string, p: Record<string, any>) =>
        sendJson<any>('/pharmacy/allergies/' + patientId, 'POST', p),
      removeAllergy: (allergyId: number | string) =>
        sendJson<any>('/pharmacy/allergies/record/' + allergyId, 'DELETE', {}),
      // Drug inventory
      listInventory: (params?: { drug_name?: string; low_stock?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.drug_name) qs.set('drug_name', params.drug_name);
        if (params?.low_stock) qs.set('low_stock', 'true');
        const q = qs.toString();
        return fetchRaw<any>('/pharmacy/inventory' + (q ? '?' + q : ''));
      },
      addInventoryItem: (p: Record<string, any>) =>
        sendJson<any>('/pharmacy/inventory', 'POST', p),
      updateInventoryItem: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/pharmacy/inventory/' + id, 'PATCH', p),
      adjustStock: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/pharmacy/inventory/' + id + '/adjust', 'POST', p),
      listExpiring: (withinDays?: number) =>
        fetchRaw<any>('/pharmacy/inventory/expiring' + (withinDays ? '?within_days=' + withinDays : '')),
      listExpired: () => fetchRaw<any>('/pharmacy/inventory/expired'),
      // Pharmacy Inventory workspace — batch/lot-aware stock, risk tiers, trends
      medicationHistory: (patientId: number | string) =>
        fetchRaw<any>('/pharmacy/patients/' + patientId + '/medication-history'),
      requestDispensingDiscount: (dispensingId: number | string, body: Record<string, any>) =>
        sendJson<any>('/pharmacy/dispensing/' + dispensingId + '/request-discount', 'POST', body),
      decideDispensingDiscount: (dispensingId: number | string, approved: boolean, note?: string) =>
        // `approve`, like the billing one — unlike approvalDecision below.
        sendJson<any>('/pharmacy/dispensing/' + dispensingId + '/discount-decision', 'POST',
                      { approve: approved, note }),
      pendingDispensingDiscounts: () =>
        fetchRaw<any>('/pharmacy/dispensing/pending-discounts'),
      inventory: {
        cards: (params?: { category?: string; risk_tier?: string; search?: string; stock?: 'live' | 'out' }) => {
          const qs = new URLSearchParams();
          if (params?.category) qs.set('category', params.category);
          if (params?.risk_tier) qs.set('risk_tier', params.risk_tier);
          if (params?.search) qs.set('search', params.search);
          if (params?.stock) qs.set('stock', params.stock);
          const q = qs.toString();
          return fetchRaw<any>('/pharmacy/inventory/cards' + (q ? '?' + q : ''));
        },
        drugs: (params?: { search?: string; category?: string; limit?: number }) => {
          const qs = new URLSearchParams();
          if (params?.search) qs.set('search', params.search);
          if (params?.category) qs.set('category', params.category);
          if (params?.limit) qs.set('limit', String(params.limit));
          const q = qs.toString();
          return fetchRaw<any>('/pharmacy/inventory/drugs' + (q ? '?' + q : ''));
        },
        drug: (formularyId: number | string) => fetchRaw<any>('/pharmacy/inventory/drugs/' + formularyId),
        // Bin (stock) card: every receipt + dispense in date order with a running balance.
        binCard: (formularyId: number | string, params?: { from?: string; to?: string }) => {
          const qs = new URLSearchParams();
          if (params?.from) qs.set('from', params.from);
          if (params?.to) qs.set('to', params.to);
          const q = qs.toString();
          return fetchRaw<any>('/pharmacy/inventory/drugs/' + formularyId + '/bin-card' + (q ? '?' + q : ''));
        },
        // Migrated per-batch pricing (mrp / purchase / cost / sale + margin).
        // royan_inventory_batches carries only a single unit_cost, so this is
        // the only view of actual margin per batch.
        drugRates: (formularyId: number | string) =>
          fetchRaw<any>('/pharmacy/inventory/drugs/' + formularyId + '/rates'),
        /** Who changed what this drug sells for, and when. */
        priceHistory: (formularyId: number | string) =>
          fetchRaw<any>('/pharmacy/inventory/drugs/' + formularyId + '/price-history'),
        addDrug: (p: Record<string, any>) => sendJson<any>('/pharmacy/inventory/drugs', 'POST', p),
        updateDrug: (formularyId: number | string, p: Record<string, any>) => sendJson<any>('/pharmacy/inventory/drugs/' + formularyId, 'PATCH', p),
        brandLists: (hmoId?: number | string) => fetchRaw<any>('/pharmacy/inventory/brand-lists' + (hmoId ? '?hmo_id=' + hmoId : '')),
        receiveBatch: (formularyId: number | string, p: Record<string, any>) =>
          sendJson<any>('/pharmacy/inventory/drugs/' + formularyId + '/receive', 'POST', p),
        consumables: () => fetchRaw<{ items: any[]; count: number; in_stock: number; out_of_stock: number; value: number }>('/pharmacy/inventory/consumables'),
        freeStock: () => fetchRaw<any>('/pharmacy/inventory/free-stock'),
        archiveFreeBatch: (batchId: number | string, reason: string) =>
          sendJson<any>('/pharmacy/inventory/batches/' + batchId + '/archive', 'POST', { reason }),
        adjustBatch: (batchId: number | string, p: { adjustment: number; reason?: string; notes?: string }) =>
          sendJson<any>('/pharmacy/inventory/batches/' + batchId + '/adjust', 'POST', p),
        editBatch: (batchId: number | string, p: { batch_number?: string; expiry_date?: string | null; manufacture_date?: string | null; location?: string | null }) =>
          sendJson<any>('/pharmacy/inventory/batches/' + batchId, 'PATCH', p),
        report: () => fetchRaw<any>('/pharmacy/inventory/report'),
        restockSuggestion: (formularyId: number | string) =>
          fetchRaw<any>('/pharmacy/inventory/restock-suggestion/' + formularyId),
        expired: (p?: { include_empty?: boolean }) =>
          fetchRaw<any>('/pharmacy/inventory/expired' + (p?.include_empty ? '?include_empty=true' : '')),
        expiring: () => fetchRaw<any>('/pharmacy/inventory/expiring-soon'),
        disposeBatch: (batchId: number | string, body: Record<string, any>) =>
          sendJson<any>('/pharmacy/inventory/batches/' + batchId + '/dispose', 'POST', body),
        summary: () => fetchRaw<any>('/pharmacy/inventory/summary'),
        trendsMostPrescribed: (params?: { window_days?: number; limit?: number }) => {
          const qs = new URLSearchParams();
          if (params?.window_days) qs.set('window_days', String(params.window_days));
          if (params?.limit) qs.set('limit', String(params.limit));
          const q = qs.toString();
          return fetchRaw<any>('/pharmacy/inventory/trends/most-prescribed' + (q ? '?' + q : ''));
        },
        trendsMostDispensed: (params?: { window_days?: number; limit?: number }) => {
          const qs = new URLSearchParams();
          if (params?.window_days) qs.set('window_days', String(params.window_days));
          if (params?.limit) qs.set('limit', String(params.limit));
          const q = qs.toString();
          return fetchRaw<any>('/pharmacy/inventory/trends/most-dispensed' + (q ? '?' + q : ''));
        },
        trendsRecentlyDispensed: (limit?: number) =>
          fetchRaw<any>('/pharmacy/inventory/trends/recently-dispensed' + (limit ? '?limit=' + limit : '')),
      },
      // Pharmacy > Sales returns (28 Dec 2026): the register, what can still come back, the second person's check
      salesReturns: (p: { from?: string; to?: string; q?: string; status?: 'all' | 'awaiting' | 'checked' }) => {
        const qs = new URLSearchParams();
        Object.entries(p).forEach(([k, v]) => { if (v) qs.set(k, String(v)); });
        return fetchRaw<{ from: string; to: string; returns: any[]; totals: { count: number; value: number; restocked: number; not_restocked: number; not_restocked_value: number; awaiting_check: number } }>('/pharmacy/sales-returns?' + qs);
      },
      salesReturnable: (q: string) => fetchRaw<{ items: any[] }>('/pharmacy/sales-returns/returnable?q=' + encodeURIComponent(q)),
      confirmSalesReturn: (id: number | string, note?: string) => sendJson<any>('/pharmacy/sales-returns/' + id + '/confirm', 'POST', { note }),
      // Sales on Return (SOR)
      createReturn: (p: Record<string, any>) => sendJson<any>('/pharmacy/returns', 'POST', p),
      sendDrugs: (encounterId: string | number) => sendJson<any>('/pharmacy/encounters/' + encounterId + '/send-drugs', 'POST', {}),
      salesReturn: (id: string | number, p: { quantity: number; reason: string; restock: boolean; dispensing_id?: number }) =>
        sendJson<any>('/pharmacy/prescriptions/' + id + '/sales-return', 'POST', p),
      listReturns: (params?: { patient_id?: number | string; dispensing_id?: number | string }) => {
        const qs = new URLSearchParams();
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.dispensing_id) qs.set('dispensing_id', String(params.dispensing_id));
        const q = qs.toString();
        return fetchRaw<any>('/pharmacy/returns' + (q ? '?' + q : ''));
      },
      // Drug-collection signature capture
      uploadSignature: async (dispensingId: string | number, file: File): Promise<{ signature_url: string }> => {
        const token = await getBearerToken();
        const form = new FormData();
        form.append('file', file);
        const res = await fetch429(apiUrl('/pharmacy/dispensing/' + dispensingId + '/signature'), {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}` },
          body: form,
        });
        if (!res.ok) throw new ApiError('Upload failed', res.status, 'server');
        return res.json();
      },
      signatureUrl: (filename: string) => apiUrl('/pharmacy/signatures/' + encodeURIComponent(filename)),
      // Replenishment — sku maps from drug_name; status ∈ recommended|approved|ordered|received|cancelled
      listReplenishmentRequests: (params?: { sku?: string; status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.sku) qs.set('sku', params.sku);
        if (params?.status) qs.set('status', params.status);
        const q = qs.toString();
        return fetchRaw<any>('/pharmacy/replenishment-requests' + (q ? '?' + q : ''));
      },
      createReplenishmentRequest: (p: { formulary_id?: number | string; drug_name?: string; requested_qty?: number; ward?: string; urgency?: string; unit?: string; notes?: string }) =>
        sendJson<any>('/pharmacy/replenishment-request', 'POST', p),
      updateReplenishmentStatus: (id: number | string, status: string) =>
        sendJson<any>('/pharmacy/replenishment-requests/' + id + '/status?status=' + encodeURIComponent(status), 'PATCH', {}),
    },
    nursing: {
      /** One day of the flowsheet: a row per observation, a column per time. */
      chart: (patientId: number | string, day?: string) => fetchRaw<any>('/nursing/chart/' + patientId + (day ? '?day=' + day : '')),
      addToChart: (p: Record<string, any>) => sendJson<any>('/nursing/chart', 'POST', p),
      recordVitals: (p: Record<string, any>) => sendJson<any>('/nursing/vitals', 'POST', p),
      /** Correct a saved set of vitals (client, 23 Dec 2026): only the fields sent change; empty clears one. */
      correctVitals: (id: number | string, p: Record<string, any>) => sendJson<any>('/nursing/vitals/' + id, 'PATCH', p),
      listVitals: (patientId: number | string, encounterId?: number | string, limit?: number) => {
        const q = new URLSearchParams();
        if (encounterId) q.set('encounter_id', String(encounterId));
        if (limit) q.set('limit', String(limit));
        const qs = q.toString() ? '?' + q.toString() : '';
        return fetchRaw<any>('/nursing/vitals/' + patientId + qs);
      },
      createCarePlan: (p: Record<string, any>) => sendJson<any>('/nursing/care-plans', 'POST', p),
      listCarePlans: (patientId: number | string, encounterId?: number | string) => {
        const qs = encounterId ? '?encounter_id=' + encounterId : '';
        return fetchRaw<any>('/nursing/care-plans/' + patientId + qs);
      },
      updateCarePlan: (planId: number | string, p: Record<string, any>) =>
        sendJson<any>('/nursing/care-plans/' + planId, 'PATCH', p),
      logFluid: (p: Record<string, any>) => sendJson<any>('/nursing/fluid-balance', 'POST', p),
      getFluidBalance: (encounterId: number | string) =>
        fetchRaw<any>('/nursing/fluid-balance/' + encounterId),
      recordMAR: (p: Record<string, any>) => sendJson<any>('/nursing/mar', 'POST', p),
      listMAR: (encounterId: number | string, status?: string) => {
        const qs = status ? '?status=' + encodeURIComponent(status) : '';
        return fetchRaw<any>('/nursing/mar/' + encounterId + qs);
      },
      updateMAR: (entryId: number | string, p: Record<string, any>) =>
        sendJson<any>('/nursing/mar/' + entryId, 'PATCH', p),
    },
    lab: {
      // Core lab methods (consolidated here to avoid duplicate key override)
      stats: () => fetchRaw<any>('/lab/stats'),
      openTests: (stage: "pending" | "processing") => fetchRaw<any>('/lab/open?stage=' + stage),
      closeNotDone: (ids: number[], reason: string) => sendJson<any>('/lab/orders/close', 'POST', { ids, reason }),
      closedTests: (days = 30) => fetchRaw<any>('/lab/closed?days=' + days),
      reopenClosed: (closureId: number) => sendJson<any>('/lab/closed/' + closureId + '/reopen', 'POST', {}),
      placeOrder: (p: Record<string, any>) => sendJson<any>('/lab/orders', 'POST', p),
      placeOrders: (p: { patient_id: number; tests: { test_name: string; test_code?: string; sample_type?: string }[]; urgency: string; notes?: string }) =>
        sendJson<any>('/lab/orders/batch', 'POST', p),
      listOrders: (params?: { status?: string; urgency?: string; patient_id?: number; ordered_by?: string; encounter_id?: number; view?: "active" | "done"; search?: string; date_from?: string; date_to?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.search) qs.set('search', params.search);
        if (params?.date_from) qs.set('date_from', params.date_from);
        if (params?.date_to) qs.set('date_to', params.date_to);
        if (params?.limit) qs.set('limit', String(params.limit));
        if (params?.view) qs.set('view', params.view);
        if (params?.encounter_id) qs.set('encounter_id', String(params.encounter_id));
        if (params?.status)     qs.set('status',     params.status);
        if (params?.urgency)    qs.set('urgency',    params.urgency);
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.ordered_by) qs.set('ordered_by', params.ordered_by);
        return fetchRaw<any>('/lab/orders' + (qs.toString() ? '?' + qs : ''));
      },
      getOrder: (id: string | number) => fetchRaw<any>('/lab/orders/' + id),
      collect: (id: string | number, p: Record<string, any> = {}) => sendJson<any>('/lab/orders/' + id + '/collect', 'POST', p),
      receive: (id: string | number, p: Record<string, any> = {}) => sendJson<any>('/lab/orders/' + id + '/receive', 'POST', p),
      reject: (id: string | number, p: Record<string, any>) => sendJson<any>('/lab/orders/' + id + '/reject', 'POST', p),
      recordResult: (id: string | number, p: Record<string, any>) => sendJson<any>('/lab/orders/' + id + '/result', 'POST', p),
      verify: (id: string | number, p: Record<string, any> = {}) => sendJson<any>('/lab/orders/' + id + '/verify', 'POST', p),
      amendResult: (id: string | number, p: Record<string, any>) => sendJson<any>('/lab/orders/' + id + '/result/amend', 'POST', p),
      getResultVersions: (id: string | number) => fetchRaw<any>('/lab/orders/' + id + '/results'),
      listCatalog: (p?: { q?: string; category?: string; include_inactive?: boolean }) => {
        const qs = new URLSearchParams();
        if (p?.q) qs.set('q', p.q);
        if (p?.category) qs.set('category', p.category);
        if (p?.include_inactive) qs.set('include_inactive', 'true');
        const s = qs.toString();
        return fetchRaw<any>('/lab/catalog' + (s ? '?' + s : ''));
      },
      testDetail: (id: number | string) => fetchRaw<any>('/lab/catalog/' + id + '/detail'),
      createCatalogEntry: (p: Record<string, any>) => sendJson<any>('/lab/catalog', 'POST', p),
      updateCatalogEntry: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/lab/catalog/' + id, 'PATCH', p),
      searchCatalog: (q: string, limit = 20) =>
        fetchRaw<any>('/lab/catalog/search?q=' + encodeURIComponent(q) + '&limit=' + limit),
      turnaround: () => fetchRaw<any>('/lab/turnaround'),
      critical:   () => fetchRaw<any>('/lab/critical'),
      // Item 4.1: critical-result alerts - the pop-up (mine), the lab's follow-up list, acknowledging, the red button
      myCriticalAlerts: () => fetchRaw<{ alerts: any[] }>('/lab/critical-alerts/mine'),
      criticalAlerts: (p: { hours?: number; order_id?: number | string } = {}) => {
        const qs = new URLSearchParams();
        if (p.hours) qs.set('hours', String(p.hours));
        if (p.order_id) qs.set('order_id', String(p.order_id));
        return fetchRaw<{ alerts: any[] }>('/lab/critical-alerts' + (qs.toString() ? '?' + qs : ''));
      },
      ackCriticalAlert: (id: number | string, note?: string) => sendJson<any>('/lab/critical-alerts/' + id + '/ack', 'POST', { note }),
      alertCriticalNow: (orderId: number | string) => sendJson<any>('/lab/orders/' + orderId + '/alert', 'POST', {}),
      listReferenceRanges: (testName?: string) => {
        const qs = testName ? '?test_name=' + encodeURIComponent(testName) : '';
        return fetchRaw<any>('/lab/reference-ranges' + qs);
      },
      createReferenceRange: (p: Record<string, any>) =>
        sendJson<any>('/lab/reference-ranges', 'POST', p),
      updateReferenceRange: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/lab/reference-ranges/' + id, 'PATCH', p),
      deleteReferenceRange: (id: number | string) =>
        sendJson<any>('/lab/reference-ranges/' + id, 'DELETE', {}),
      patientHistory: (patientId: number | string, testName?: string) => {
        const qs = testName ? '?test_name=' + encodeURIComponent(testName) : '';
        return fetchRaw<any>('/lab/patients/' + patientId + '/history' + qs);
      },
      sendOut: (orderId: number | string, p: Record<string, any>) =>
        sendJson<any>('/lab/orders/' + orderId + '/send-out', 'POST', p),
      uploadReport: async (orderId: string | number, file: File): Promise<{ report_file_url: string }> => {
        const token = await getBearerToken();
        const form = new FormData();
        form.append('file', file);
        const res = await fetch429(apiUrl('/lab/orders/' + orderId + '/report-upload'), {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}` },
          body: form,
        });
        if (!res.ok) throw new ApiError('Upload failed', res.status, 'server');
        return res.json();
      },
      reportUrl: (filename: string) => apiUrl('/lab/reports/' + encodeURIComponent(filename)),
      /** The printed lab report (Scancare template) for one or more orders of one patient. */
      report: (orderIds: Array<number | string>, showNames = false) =>
        fetchRaw<any>('/lab/report?orders=' + orderIds.join(',') + (showNames ? '&names=true' : '')),
      /** Report lines to fill for a test with no template (last used here, else Hope's). */
      parameters: (testName: string, orderId?: number | string) =>
        fetchRaw<any>('/lab/parameters?test_name=' + encodeURIComponent(testName) + (orderId ? '&order_id=' + orderId : '')),
      listTemplates: (params?: { test_name?: string; active_only?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.test_name) qs.set('test_name', params.test_name);
        if (params?.active_only === false) qs.set('active_only', 'false');
        const q = qs.toString();
        return fetchRaw<any>('/lab/templates' + (q ? '?' + q : ''));
      },
      createTemplate: (p: Record<string, any>) => sendJson<any>('/lab/templates', 'POST', p),
      /** Every test with the lines its result form opens with, who changed it, and what the lab should check. */
      templatesOverview: () => fetchRaw<any>('/lab/templates/overview'),
      templateEditor: (testName: string, catalogId?: number | string) =>
        fetchRaw<any>('/lab/templates/editor?test_name=' + encodeURIComponent(testName) + (catalogId ? '&catalog_id=' + catalogId : '')),
      /** Back to the original lines: the lab's own version is switched off. */
      resetTemplate: (testName: string) => sendJson<any>('/lab/templates/reset?test_name=' + encodeURIComponent(testName), 'POST', {}),
      getTemplateForTest: (testName: string) =>
        fetchRaw<any>('/lab/templates/for-test?test_name=' + encodeURIComponent(testName)),
    },
    // ── Phase 3 — Radiology ───────────────────────────────────────────────
    radiology: {
      createOrder: (p: Record<string, any>) => sendJson<any>('/radiology/orders', 'POST', p),
      /** The printed Scancare report for a scan. */
      report: (orderId: number | string) => fetchRaw<any>('/radiology/report/' + orderId),
      /** What the report form starts with: Scancare's standard wording for this study (measurements blanked). */
      reportTemplate: (orderId: number | string) => fetchRaw<any>('/radiology/orders/' + orderId + '/report-template'),
      scancareOverview: (p: { date_from?: string; date_to?: string; include_history?: boolean } = {}) => {
        const qs = new URLSearchParams();
        if (p.date_from) qs.set('date_from', p.date_from);
        if (p.date_to) qs.set('date_to', p.date_to);
        if (p.include_history) qs.set('include_history', 'true');
        return fetchRaw<any>('/radiology/scancare/overview' + (qs.toString() ? '?' + qs : ''));
      },
      /** Everything Scancare sold and received on a day. */
      scancareDaily: (from: string, to: string) => fetchRaw<any>(`/radiology/scancare/daily-report?date_from=${from}&date_to=${to}`),
      billStudy: (orderId: number | string, p: { catalog_id?: number; price?: number } = {}) => sendJson<any>('/radiology/orders/' + orderId + '/bill', 'POST', p),
      /** Scancare's own price list by catalogue id, for everyone who comes through Scancare, whoever pays. */
      scancarePrices: () =>
        fetchRaw<{ scancare: { id: number; name: string } | null; lab: Record<string, number>; scan: Record<string, number> }>('/radiology/scancare/price-list'),
      scancarePricePage: () => fetchRaw<any>('/radiology/scancare/prices'),
      setScancarePrices: (items: { kind: "scan" | "lab"; id: number; price: number | null }[]) => sendJson<any>('/radiology/scancare/prices', 'PUT', { items }),
      addScancareScan: (p: { name: string; modality: string; price: number }) => sendJson<any>('/radiology/scancare/scans', 'POST', p),
      scancareWalkIn: (p: { patient_id: number; studies: number[]; lab_tests?: number[]; special?: { name: string; price: number; kind: "scan" | "lab" }[]; prices?: Record<string, number>; payer_type?: string; payer_hmo_id?: number; membership_id?: string; urgency?: string; clinical_indication?: string; referred_by?: string;
                            referral_source?: "self" | "royan" | "doctor"; referrer_id?: number }) =>
        sendJson<any>('/radiology/scancare/walk-in', 'POST', p),
      // Scancare referrals: referring doctors, the referral report, doctors' rebate dues (backend scancare_referrals.py)
      referrers: (p: { search?: string; include_inactive?: boolean; show?: string; limit?: number } = {}) => {
        const qs = new URLSearchParams();
        if (p.show) qs.set('show', p.show);
        if (p.limit) qs.set('limit', String(p.limit));
        if (p.search) qs.set('search', p.search);
        if (p.include_inactive) qs.set('include_inactive', 'true');
        return fetchRaw<any>('/radiology/scancare/referrers' + (qs.toString() ? '?' + qs : ''));
      },
      createReferrer: (p: Record<string, any>) => sendJson<any>('/radiology/scancare/referrers', 'POST', p),
      importReferrers: (rows: Record<string, string>[]) => sendJson<any>('/radiology/scancare/referrers/import', 'POST', { rows }),
      updateReferrer: (id: number | string, p: Record<string, any>) => sendJson<any>('/radiology/scancare/referrers/' + id, 'PATCH', p),
      referrals: (p: { date_from?: string; date_to?: string; referrer_id?: number; source?: string } = {}) => {
        const qs = new URLSearchParams();
        Object.entries(p).forEach(([k, v]) => { if (v != null && v !== '') qs.set(k, String(v)); });
        return fetchRaw<any>('/radiology/scancare/referrals' + (qs.toString() ? '?' + qs : ''));
      },
      referrerDues: (p: { date_from?: string; date_to?: string } = {}) => {
        const qs = new URLSearchParams();
        Object.entries(p).forEach(([k, v]) => { if (v) qs.set(k, String(v)); });
        return fetchRaw<any>('/radiology/scancare/dues' + (qs.toString() ? '?' + qs : ''));
      },
      payReferrer: (id: number | string, p: { date_from?: string; date_to?: string; paid_on?: string; paid_from?: "bank" | "cash"; reference?: string }) =>
        sendJson<any>('/radiology/scancare/referrers/' + id + '/pay', 'POST', p),
      rebatePayments: (referrerId?: number | string) =>
        fetchRaw<any>('/radiology/scancare/rebate-payments' + (referrerId ? '?referrer_id=' + referrerId : '')),
      rebateSettings: () => fetchRaw<any>('/radiology/scancare/rebate-settings'),
      setRebateRate: (rate_percent: number, lab_rate_percent: number | null) => sendJson<any>('/radiology/scancare/rebate-settings', 'PUT', { rate_percent, lab_rate_percent }),
      chargePreview: (orderId: number | string) =>
        fetchRaw<any>('/radiology/orders/' + orderId + '/charge-preview'),
      /** Scancare image-server (PACS) viewer-URL link — read by everyone, set by admins. */
      pacsConfig: () => fetchRaw<{ viewer_url: string | null }>('/radiology/pacs-config'),
      setPacsConfig: (viewer_url: string) => sendJson<any>('/radiology/pacs-config', 'PUT', { viewer_url }),
      /** ScanCare images (PACS, Dec 2026): the app's own image server (Orthanc) the X-ray / CT consoles send to. */
      images: (p: { patient_id?: number | string; mrn?: string; order_id?: number | string }) => {
        const qs = new URLSearchParams();
        if (p.order_id) qs.set('order_id', String(p.order_id));
        else if (p.patient_id) qs.set('patient_id', String(p.patient_id));
        else if (p.mrn) qs.set('mrn', p.mrn);
        return fetchRaw<{ mrn: string; studies: PacsStudy[] }>('/radiology/images?' + qs);
      },
      orderFromStudy: (p: { study_uid: string; patient_id: number; modalities: string[]; description?: string; study_date?: string }) =>
        sendJson<{ ok: boolean; order_id: number; existing: boolean }>('/radiology/images/order-from-study', 'POST', p),
      linkImages: (order_id: number | string, study_uid: string | null) =>
        sendJson<any>('/radiology/images/link', 'POST', { order_id: Number(order_id), study_uid }),
      viewerSession: () => sendJson<{ ok: boolean; viewer_path: string }>('/radiology/images/viewer-session', 'POST', {}),
      imageServer: () => fetchRaw<any>('/radiology/image-server'),
      imageServerUnmatched: () => fetchRaw<{ studies: PacsStudy[] }>('/radiology/image-server/unmatched'),
      imageServerRecent: (limit = 100) => fetchRaw<{ studies: Array<PacsStudy & { received?: string; patient_id?: string; patient_name?: string;
        app_patient?: { id: number; mrn: string; name: string } | null }> }>(`/radiology/image-server/recent?limit=${limit}`),
      // Recent studies: admin takes a study off the list; the images stay on the server (29 Dec 2026)
      hideStudy: (study_id: string, reason: string) => sendJson<any>('/radiology/image-server/studies/' + encodeURIComponent(study_id) + '/hide', 'POST', { reason }),
      showStudy: (study_id: string) => sendJson<any>('/radiology/image-server/studies/' + encodeURIComponent(study_id) + '/hide', 'DELETE', {}),
      hiddenStudies: () => fetchRaw<{ studies: any[] }>('/radiology/image-server/hidden'),
      imageServerFixId: (study_id: string, mrn: string) => sendJson<any>('/radiology/image-server/unmatched/' + study_id, 'POST', { mrn }),
      imageServerWho: (study_id: string) => fetchRaw<{
        already: { id: number; mrn: string; name: string } | null;
        suggested: { first_name: string; middle_name: string; last_name: string; date_of_birth: string | null; gender: string | null };
        number: string | null; number_problem: string | null;
        possible: Array<{ id: number; mrn: string; name: string; gender: string | null; phone: string | null; date_of_birth: string | null; why: string[]; likely: boolean }>;
      }>('/radiology/image-server/unmatched/' + study_id + '/who'),
      imageServerRegister: (study_id: string, p: Record<string, unknown>, force = false) =>
        sendJson<any>('/radiology/image-server/unmatched/' + study_id + '/register' + (force ? '?force=true' : ''), 'POST', p),
      imageSources: () => fetchRaw<{ sources: Array<{ name: string; ae_title: string; host: string; port: number }>; our_ae_title: string }>('/radiology/image-server/sources'),
      saveImageSource: (p: { name: string; ae_title: string; host: string; port: number }) => sendJson<any>('/radiology/image-server/sources', 'PUT', p),
      deleteImageSource: (name: string) => sendJson<any>('/radiology/image-server/sources/' + encodeURIComponent(name), 'DELETE', {}),
      testImageSource: (name: string) => sendJson<{ ok: boolean; message: string }>('/radiology/image-server/sources/' + encodeURIComponent(name) + '/test', 'POST', {}),
      searchImageSource: (name: string, p: { date_from?: string; date_to?: string; patient_id?: string }) =>
        sendJson<{ count: number; sample: any[] }>('/radiology/image-server/sources/' + encodeURIComponent(name) + '/search', 'POST', p),
      fetchImageSource: (name: string, p: { date_from?: string; date_to?: string; patient_id?: string; method?: 'C-MOVE' | 'C-GET' }) =>
        sendJson<{ count: number; job_id: string | null; message?: string }>('/radiology/image-server/sources/' + encodeURIComponent(name) + '/fetch', 'POST', p),
      imageServerJobs: () => fetchRaw<{ jobs: Array<{ id: string; state: string; progress: number; created: string; finished?: string; error?: string; details?: string }> }>('/radiology/image-server/jobs'),
      listOrders: (params?: { status?: string; modality?: string; patient_id?: number; encounter_id?: number; urgency?: string; date?: string; ordered_by?: string; view?: "active" | "done"; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.limit) qs.set('limit', String(params.limit));
        if (params?.view) qs.set('view', params.view);
        if (params?.status) qs.set('status', params.status);
        if (params?.modality) qs.set('modality', params.modality);
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.encounter_id) qs.set('encounter_id', String(params.encounter_id));
        if (params?.urgency) qs.set('urgency', params.urgency);
        if (params?.date) qs.set('date', params.date);
        if (params?.ordered_by) qs.set('ordered_by', params.ordered_by);
        const q = qs.toString();
        return fetchRaw<any>('/radiology/orders' + (q ? '?' + q : ''));
      },
      getOrder: (id: number | string) => fetchRaw<any>('/radiology/orders/' + id),
      submitReport: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/radiology/orders/' + id + '/report', 'PATCH', p),
      amendReport: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/radiology/orders/' + id + '/report/amend', 'PATCH', p),
      verify: (id: number | string, p: Record<string, any> = {}) =>
        sendJson<any>('/radiology/orders/' + id + '/verify', 'POST', p),
      advanceStatus: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/radiology/orders/' + id + '/status', 'PATCH', p),
      patientHistory: (patientId: number | string, modality?: string) => {
        const qs = modality ? '?modality=' + encodeURIComponent(modality) : '';
        return fetchRaw<any>('/radiology/patients/' + patientId + '/history' + qs);
      },
      stats: () => fetchRaw<any>('/radiology/stats'),
      listTemplates: (params?: { modality?: string; search?: string; test_name?: string }) => {
        const qs = new URLSearchParams();
        if (params?.modality) qs.set('modality', params.modality);
        if (params?.search) qs.set('search', params.search);
        if (params?.test_name) qs.set('test_name', params.test_name);
        const q = qs.toString();
        return fetchRaw<any>('/radiology/templates' + (q ? '?' + q : ''));
      },
      getTemplate: (id: number | string) => fetchRaw<any>('/radiology/templates/' + id),
    },
    // ── Phase 4 — Surgical Theatre ────────────────────────────────────────
    theatre: {
      scheduleCase: (p: Record<string, any>) => sendJson<any>('/theatre/cases', 'POST', p),
      listCases: (params?: { status?: string; urgency?: string; surgeon_id?: string; date?: string; patient_id?: number }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set('status', params.status);
        if (params?.urgency) qs.set('urgency', params.urgency);
        if (params?.surgeon_id) qs.set('surgeon_id', params.surgeon_id);
        if (params?.date) qs.set('date', params.date);
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        const q = qs.toString();
        return fetchRaw<any>('/theatre/cases' + (q ? '?' + q : ''));
      },
      getCase: (id: number | string) => fetchRaw<any>('/theatre/cases/' + id),
      advanceStatus: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/theatre/cases/' + id + '/status', 'PATCH', p),
      submitPreOp: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/theatre/cases/' + id + '/pre-op', 'PATCH', p),
      submitAnaesthetic: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/theatre/cases/' + id + '/anaesthetic', 'PATCH', p),
      submitOperativeNotes: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/theatre/cases/' + id + '/operative-notes', 'PATCH', p),
      submitPostOp: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/theatre/cases/' + id + '/post-op', 'PATCH', p),
      dailySchedule: (date: string, theatreName?: string) => {
        const qs = '?date=' + encodeURIComponent(date) + (theatreName ? '&theatre_name=' + encodeURIComponent(theatreName) : '');
        return fetchRaw<any>('/theatre/schedule' + qs);
      },
      stats: () => fetchRaw<any>('/theatre/stats'),
      // Item 3.3: today's theatre queue by stage, and sending a day case home
      queue: (day?: string) => fetchRaw<any>('/theatre/queue' + (day ? '?day=' + encodeURIComponent(day) : '')),
      sendHome: (caseId: number | string) => sendJson<any>('/theatre/queue/' + caseId + '/send-home', 'POST', {}),
      verifyOperativeNotes: (id: number | string, p: Record<string, any> = {}) =>
        sendJson<any>('/theatre/cases/' + id + '/operative-notes/verify', 'POST', p),
      amendOperativeNotes: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/theatre/cases/' + id + '/operative-notes/amend', 'PATCH', p),
    },
    // ── Phase 5 — MCH / OB-GYN ───────────────────────────────────────────
    mch: {
      // ANC
      registerAnc: (p: Record<string, any>) => sendJson<any>('/mch/anc', 'POST', p),
      listAnc: (params?: { patient_id?: number; status?: string; view?: string; q?: string; limit?: number; offset?: number }) => {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== '') qs.set(k, String(v));
        return fetchRaw<any>('/mch/anc?' + qs);
      },
      ancChart: (id: number | string) => fetchRaw<any>('/mch/anc/' + id + '/chart'),
      updateVisit: (visitId: number | string, p: Record<string, any>) => sendJson<any>('/mch/visits/' + visitId, 'PATCH', p),
      removeVisit: (visitId: number | string) => sendJson<any>('/mch/visits/' + visitId, 'DELETE', {}),
      updateDelivery: (ancId: number | string, p: Record<string, any>) => sendJson<any>('/mch/anc/' + ancId + '/delivery', 'PATCH', p),
      deliveries: (params: { year?: number; q?: string }) => {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
        return fetchRaw<any>('/mch/deliveries?' + qs);
      },
      getAnc: (id: number | string) => fetchRaw<any>('/mch/anc/' + id),
      updateAnc: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/mch/anc/' + id, 'PATCH', p),
      // ANC Visits
      logVisit: (ancId: number | string, p: Record<string, any>) =>
        sendJson<any>('/mch/anc/' + ancId + '/visits', 'POST', p),
      listVisits: (ancId: number | string) =>
        fetchRaw<any>('/mch/anc/' + ancId + '/visits'),
      // Partograph
      addPartographEntry: (ancId: number | string, p: Record<string, any>) =>
        sendJson<any>('/mch/anc/' + ancId + '/partograph', 'POST', p),
      getPartograph: (ancId: number | string) =>
        fetchRaw<any>('/mch/anc/' + ancId + '/partograph'),
      // Delivery
      recordDelivery: (ancId: number | string, p: Record<string, any>) =>
        sendJson<any>('/mch/anc/' + ancId + '/delivery', 'POST', p),
      getDelivery: (ancId: number | string) =>
        fetchRaw<any>('/mch/anc/' + ancId + '/delivery'),
      // Newborn
      addNewbornAssessment: (deliveryId: number | string, p: Record<string, any>) =>
        sendJson<any>('/mch/delivery/' + deliveryId + '/newborn', 'POST', p),
      getNewbornAssessments: (deliveryId: number | string) =>
        fetchRaw<any>('/mch/delivery/' + deliveryId + '/newborn'),
      // Immunization
      logImmunisation: (patientId: number | string, p: Record<string, any>) =>
        sendJson<any>('/mch/patients/' + patientId + '/immunisation', 'POST', p),
      getImmunisationHistory: (patientId: number | string) =>
        fetchRaw<any>('/mch/patients/' + patientId + '/immunisation'),
      // Item 3.1: today's immunization queue, closing a visit, and what each dose is billed as
      vaccinesDue: (patientId: number | string) => fetchRaw<{ due: any[] }>('/mch/vaccines-due/' + patientId),
      immunisationQueue: () => fetchRaw<any>('/mch/immunisation-queue'),
      // Item 3.2: today's antenatal queue and closing an antenatal visit
      antenatalQueue: () => fetchRaw<any>('/mch/antenatal-queue'),
      finishAntenatalVisit: (encounterId: number | string) =>
        sendJson<any>('/mch/antenatal-queue/' + encounterId + '/finish', 'POST', {}),
      finishImmunisationVisit: (encounterId: number | string) =>
        sendJson<any>('/mch/immunisation-queue/' + encounterId + '/finish', 'POST', {}),
      /** An earlier dose: send it to the cashier, or write down that it was free. */
      chargeDose: (doseId: number, charge: boolean) => sendJson<any>('/mch/immunisation/' + doseId + '/charge', 'POST', { charge }),
      vaccineBilling: () => fetchRaw<{ services: { id: number; name: string; base_price: number | string }[]; map: Record<string, number | null> }>('/mch/vaccine-billing'),
      // Vaccine prices, kept by the immunization team (client follow-up on 3.1)
      vaccinePrices: () => fetchRaw<{ vaccines: any[]; unpriced: number; can_edit: boolean }>('/mch/vaccine-prices'),
      setVaccinePrice: (vaccineName: string, p: { price?: number; service_id?: number; reason?: string }) =>
        sendJson<any>('/mch/vaccine-prices/' + encodeURIComponent(vaccineName), 'PUT', p),
      // Babies (mother-baby linkage)
      listBabies: (motherPatientId: number | string) =>
        fetchRaw<any>('/mch/patients/' + motherPatientId + '/babies'),
      // Babies roster (hospital-wide, not scoped to one mother) + detail
      listBabiesRoster: (params?: { search?: string; status?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.search) qs.set('search', params.search);
        if (params?.status) qs.set('status', params.status);
        if (params?.limit)  qs.set('limit', String(params.limit));
        const s = qs.toString();
        return fetchRaw<any>('/mch/babies' + (s ? '?' + s : ''));
      },
      getBaby: (patientId: number | string) => fetchRaw<any>('/mch/babies/' + patientId),
      registerBaby: (payload: Record<string, any>) => sendJson<any>('/mch/babies/register', 'POST', payload),
      // Vaccine schedule reference data
      listVaccineSchedule: (params?: { patient_id?: number | string }) => {
        const qs = params?.patient_id ? '?patient_id=' + params.patient_id : '';
        return fetchRaw<any>('/mch/vaccine-schedule' + qs);
      },
      // Stats
      stats: () => fetchRaw<any>('/mch/stats'),
    },
  },
  // Patient feedback forms (item 8.8)
  feedback: {
    forms: () => fetchRaw<{ forms: any[]; public_url_set: boolean; relay?: { configured: boolean; synced_at?: string | null; last_error?: string | null; collected?: number } }>('/quality/feedback/forms'),
    sync: () => sendJson<{ collected?: number; skipped?: number | string; opened?: number; error?: string }>('/quality/feedback/sync', 'POST', {}),
    saveForm: (id: number | null, p: Record<string, any>) => id ? sendJson<any>('/quality/feedback/forms/' + id, 'PUT', p) : sendJson<any>('/quality/feedback/forms', 'POST', p),
    send: (p: { form_id: number; patient_id: number; channel: string; message?: string }) => sendJson<any>('/quality/feedback/send', 'POST', p),
    /** Patients discharged today / yesterday / in the last 7 days, and whether each has been sent the form. */
    queue: (period: "today" | "yesterday" | "7d") => fetchRaw<any>('/quality/feedback/queue?period=' + period),
    sendQueue: (p: { form_id: number; period: string }) => sendJson<{ ok: boolean; queued: number; campaigns: number[] }>('/quality/feedback/queue/send', 'POST', p),
    responses: (p: { form_id?: number; status?: string; max_rating?: number }) => fetchRaw<any>('/quality/feedback/responses?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()),
    review: (id: number, status: string, note?: string) => sendJson<any>('/quality/feedback/responses/' + id + '/review', 'POST', { status, note }),
  },
  // ── Phase 6 — Notifications / SMS ───────────────────────────────────────
  notifications: {
    // Item 4.3: email a verified result to the patient as a PDF
    resultEmailStatus: (kind: string, orderIds: Array<number | string>) =>
      fetchRaw<any>('/notifications/results/email?kind=' + kind + '&order_ids=' + orderIds.join(',')),
    emailResults: (p: { kind: string; order_ids: Array<number | string>; to_email?: string; save_email?: boolean; note?: string; company?: string; show_names?: boolean }) =>
      sendJson<any>('/notifications/results/email', 'POST', p),
    send: (p: Record<string, any>) => sendJson<any>('/notifications/send', 'POST', p),
    bulkSend: (p: Record<string, any>) => sendJson<any>('/notifications/bulk', 'POST', p),
    // Item 4.5: set-up status, test send, bulk campaigns, opt-outs
    setup: () => fetchRaw<any>('/notifications/setup'),
    testSend: (p: { channel: string; to: string; message: string; subject?: string }) => sendJson<any>('/notifications/setup/test', 'POST', p),
    audience: (p: Record<string, any>) => sendJson<any>('/notifications/audience', 'POST', p),
    campaignPreview: (p: Record<string, any>) => sendJson<any>('/notifications/campaigns/preview', 'POST', p),
    createCampaign: (p: Record<string, any>) => sendJson<any>('/notifications/campaigns', 'POST', p),
    campaigns: () => fetchRaw<{ campaigns: any[] }>('/notifications/campaigns'),
    campaign: (id: number | string) => fetchRaw<any>('/notifications/campaigns/' + id),
    campaignAction: (id: number | string, action: "pause" | "resume" | "cancel") => sendJson<any>('/notifications/campaigns/' + id + '/' + action, 'POST', {}),
    optouts: () => fetchRaw<{ optouts: any[] }>('/notifications/optouts'),
    addOptout: (p: { channel: string; recipient: string; reason?: string }) => sendJson<any>('/notifications/optouts', 'POST', p),
    removeOptout: (id: number) => sendJson<any>('/notifications/optouts/' + id, 'DELETE', {}),
    // Replies inbox: patients' emails back to the hospital
    inbox: (view: string, q?: string) => fetchRaw<any>('/notifications/inbox?view=' + view + (q ? '&q=' + encodeURIComponent(q) : '')),
    inboxUnread: () => fetchRaw<{ unread: number }>('/notifications/inbox/unread'),
    inboxCheck: () => sendJson<any>('/notifications/inbox/check', 'POST', {}),
    inboxThread: (id: number) => fetchRaw<any>('/notifications/inbox/' + id),
    inboxReply: (id: number, message: string) => sendJson<any>('/notifications/inbox/' + id + '/reply', 'POST', { message }),
    inboxStatus: (id: number, status: string) => sendJson<any>('/notifications/inbox/' + id + '/status', 'POST', { status }),
    appointmentReminder: (p: { days_ahead?: number; message_template?: string }) =>
      sendJson<any>('/notifications/appointment-reminder', 'POST', p),
    listLogs: (params?: { channel?: string; status?: string; patient_id?: number; campaign_name?: string; date?: string }) => {
      const qs = new URLSearchParams();
      if (params?.channel)       qs.set('channel', params.channel);
      if (params?.status)        qs.set('status', params.status);
      if (params?.patient_id)    qs.set('patient_id', String(params.patient_id));
      if (params?.campaign_name) qs.set('campaign_name', params.campaign_name);
      if (params?.date)          qs.set('date', params.date);
      return fetchRaw<any>('/notifications/logs?' + qs);
    },
    listTemplates: (params?: { channel?: string; category?: string }) => {
      const qs = new URLSearchParams();
      if (params?.channel)   qs.set('channel', params.channel);
      if (params?.category)  qs.set('category', params.category);
      return fetchRaw<any>('/notifications/templates?' + qs);
    },
    createTemplate: (p: Record<string, any>) => sendJson<any>('/notifications/templates', 'POST', p),
    updateTemplate: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/notifications/templates/' + id, 'PATCH', p),
    deleteTemplate: (id: number | string) =>
      sendJson<any>('/notifications/templates/' + id, 'DELETE', {}),
    stats: () => fetchRaw<any>('/notifications/stats'),
    /** Notify a patient (e.g. result ready) over SMS/WhatsApp (Termii) and/or email. */
    notifyPatient: (patientId: number | string, body: { channels?: string[]; kind?: string; message?: string; subject?: string; test_name?: string }) =>
      sendJson<{ ok: boolean; patient_id: number; message: string; results: { channel: string; status: string; reason?: string; stub?: boolean }[] }>(
        '/notifications/patient/' + patientId + '/notify', 'POST', body),
  },
  // ── Phase 6 — Telemedicine ───────────────────────────────────────────────
  telemedicine: {
    createSession: (p: Record<string, any>) => sendJson<any>('/telemedicine/sessions', 'POST', p),
    listSessions: (params?: { status?: string; doctor_id?: string; patient_id?: number; date?: string }) => {
      const qs = new URLSearchParams();
      if (params?.status)     qs.set('status', params.status);
      if (params?.doctor_id)  qs.set('doctor_id', params.doctor_id);
      if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
      if (params?.date)       qs.set('date', params.date);
      return fetchRaw<any>('/telemedicine/sessions?' + qs);
    },
    getSession: (id: number | string) => fetchRaw<any>('/telemedicine/sessions/' + id),
    advanceStatus: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/telemedicine/sessions/' + id + '/status', 'PATCH', p),
    getJoinLinks: (id: number | string) =>
      fetchRaw<any>('/telemedicine/sessions/' + id + '/join'),
    stats: () => fetchRaw<any>('/telemedicine/stats'),
  },
  // ── Phase 7 — Quality & Safety ────────────────────────────────────────────
  quality: {
    reportIncident: (p: Record<string, any>) => sendJson<any>('/quality/incidents', 'POST', p),
    listIncidents: (params?: { status?: string; severity?: string; category?: string; ward?: string; recall_id?: number; batch_id?: number }) => {
      const qs = new URLSearchParams();
      if (params?.recall_id) qs.set('recall_id', String(params.recall_id));
      if (params?.batch_id) qs.set('batch_id', String(params.batch_id));
      if (params?.status)   qs.set('status', params.status);
      if (params?.severity) qs.set('severity', params.severity);
      if (params?.category) qs.set('category', params.category);
      if (params?.ward)     qs.set('ward', params.ward);
      return fetchRaw<any>('/quality/incidents?' + qs);
    },
    getIncident: (id: number | string) => fetchRaw<any>('/quality/incidents/' + id),
    updateIncidentStatus: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/quality/incidents/' + id + '/status', 'PATCH', p),
    submitInvestigation: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/quality/incidents/' + id + '/investigation', 'PATCH', p),
    logInfection: (p: Record<string, any>) => sendJson<any>('/quality/infection-control', 'POST', p),
    listInfections: (params?: { ward?: string; event_type?: string }) => {
      const qs = new URLSearchParams();
      if (params?.ward)       qs.set('ward', params.ward);
      if (params?.event_type) qs.set('event_type', params.event_type);
      return fetchRaw<any>('/quality/infection-control?' + qs);
    },
    infectionStats: () => fetchRaw<any>('/quality/infection-control/stats'),
    submitHefamaa: (p: Record<string, any>) => sendJson<any>('/quality/hefamaa', 'POST', p),
    listHefamaa: (department?: string) => {
      const qs = department ? '?department=' + encodeURIComponent(department) : '';
      return fetchRaw<any>('/quality/hefamaa' + qs);
    },
    getHefamaa: (id: number | string) => fetchRaw<any>('/quality/hefamaa/' + id),
    stats: () => fetchRaw<any>('/quality/stats'),
    /** Compliance page: score and what pulls it down, HEFAMAA, audits (services/quality_hub.compliance). */
    complianceOverview: () => fetchRaw<any>('/quality/compliance-overview'),
    /** Pharmacy QC page: expiry, batches missing facts, medication incidents (quality_hub.pharmacy_qc). */
    pharmacyQc: () => fetchRaw<any>('/quality/pharmacy-qc'),
  },
  /** Cashier end of day (services/cashier_day.py): a day's takings split cash / POS / transfer, the cashier's count,
   *  accounts' review. */
  /** Monitoring and department scorecards (8.3; routers/qa_monitoring.py). */
  qaMonitoring: {
    overview: (from?: string, to?: string) => {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      return fetchRaw<any>('/quality/monitoring' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    department: (department: string, from?: string, to?: string) => {
      const qs = new URLSearchParams({ department });
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      return fetchRaw<any>('/quality/monitoring/department?' + qs.toString());
    },
    observations: (p?: { from?: string; to?: string; department?: string; category?: string; issues?: boolean }) => {
      const qs = new URLSearchParams();
      if (p?.from) qs.set('from', p.from);
      if (p?.to) qs.set('to', p.to);
      if (p?.department) qs.set('department', p.department);
      if (p?.category) qs.set('category', p.category);
      if (p?.issues) qs.set('issues', 'true');
      return fetchRaw<any>('/quality/monitoring/observations' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    addObservation: (p: Record<string, any>) => sendJson<any>('/quality/monitoring/observations', 'POST', p),
    staff: (q: string) => fetchRaw<any>('/quality/monitoring/staff?q=' + encodeURIComponent(q)),
  },
  /** Internal quality audits (8.5; routers/qa_audits.py). */
  qaAudits: {
    list: (p?: { status?: string; year?: number; search?: string; department?: string }) => {
      const qs = new URLSearchParams();
      if (p?.status) qs.set('status', p.status);
      if (p?.year) qs.set('year', String(p.year));
      if (p?.search) qs.set('search', p.search);
      if (p?.department) qs.set('department', p.department);
      return fetchRaw<any>('/quality/audits' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    templates: (all = false) => fetchRaw<any>('/quality/audits/templates' + (all ? '?all=true' : '')),
    saveTemplate: (id: number | null, p: Record<string, any>) =>
      id ? sendJson<any>('/quality/audits/templates/' + id, 'PUT', p) : sendJson<any>('/quality/audits/templates', 'POST', p),
    plan: (p: Record<string, any>) => sendJson<any>('/quality/audits', 'POST', p),
    get: (id: string) => fetchRaw<any>('/quality/audits/' + id),
    save: (id: string, p: Record<string, any>) => sendJson<any>('/quality/audits/' + id, 'PUT', p),
    complete: (id: string, p: Record<string, any>) => sendJson<any>('/quality/audits/' + id + '/complete', 'POST', p),
    reopen: (id: string, note: string) => sendJson<any>('/quality/audits/' + id + '/reopen', 'POST', { note }),
    remove: (id: string) => sendJson<any>('/quality/audits/' + id, 'DELETE', {}),
  },
  /** Training records (8.5; routers/qa_training.py). */
  qaTraining: {
    overview: () => fetchRaw<any>('/quality/training/overview'),
    topics: (all = false) => fetchRaw<any>('/quality/training/topics' + (all ? '?all=true' : '')),
    saveTopic: (id: number | null, p: Record<string, any>) =>
      id ? sendJson<any>('/quality/training/topics/' + id, 'PUT', p) : sendJson<any>('/quality/training/topics', 'POST', p),
    roles: () => fetchRaw<string[]>('/quality/training/roles'),
    sessions: (p?: { status?: string; year?: number; topic_id?: number; search?: string }) => {
      const qs = new URLSearchParams();
      if (p?.status) qs.set('status', p.status);
      if (p?.year) qs.set('year', String(p.year));
      if (p?.topic_id) qs.set('topic_id', String(p.topic_id));
      if (p?.search) qs.set('search', p.search);
      return fetchRaw<any>('/quality/training/sessions' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    addSession: (p: Record<string, any>) => sendJson<any>('/quality/training/sessions', 'POST', p),
    session: (id: number) => fetchRaw<any>('/quality/training/sessions/' + id),
    updateSession: (id: number, p: Record<string, any>) => sendJson<any>('/quality/training/sessions/' + id, 'PATCH', p),
    people: (id: number, p: Record<string, any>) => sendJson<any>('/quality/training/sessions/' + id + '/people', 'POST', p),
    addRecord: (p: Record<string, any>, file?: File | null) => {
      const fd = new FormData();
      fd.append('data', JSON.stringify(p));
      if (file) fd.append('file', file, file.name);
      return sendFormData<any>('/quality/training/records', 'POST', fd);
    },
    deleteRecord: (id: number) => sendJson<any>('/quality/training/records/' + id, 'DELETE', {}),
    certificate: (id: number) => fetchBlob('/quality/training/records/' + id + '/certificate'),
    compliance: (p?: { department?: string; role?: string; search?: string }) => {
      const qs = new URLSearchParams();
      if (p?.department) qs.set('department', p.department);
      if (p?.role) qs.set('role', p.role);
      if (p?.search) qs.set('search', p.search);
      return fetchRaw<any>('/quality/training/compliance' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    person: (p: { staff_id?: string; name?: string }) =>
      fetchRaw<any>('/quality/training/person?' + new URLSearchParams(p.staff_id ? { staff_id: p.staff_id } : { name: p.name ?? '' }).toString()),
    staff: (q: string) => fetchRaw<any>('/quality/training/staff?q=' + encodeURIComponent(q)),
    mine: () => fetchRaw<any>('/quality/training/mine'),
  },
  /** Policies and SOPs library (8.5; routers/qa_policies.py). */
  qaPolicies: {
    list: (p?: { status?: string; kind?: string; category?: string; search?: string; review?: string }) => {
      const qs = new URLSearchParams();
      Object.entries(p ?? {}).forEach(([k, v]) => { if (v) qs.set(k, String(v)); });
      return fetchRaw<any>('/quality/policies' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    create: (p: Record<string, any>, file?: File | null) => {
      const fd = new FormData();
      fd.append('data', JSON.stringify(p));
      if (file) fd.append('file', file, file.name);
      return sendFormData<any>('/quality/policies', 'POST', fd);
    },
    get: (id: number) => fetchRaw<any>('/quality/policies/' + id),
    update: (id: number, p: Record<string, any>) => sendJson<any>('/quality/policies/' + id, 'PATCH', p),
    newVersion: (id: number, p: Record<string, any>, file?: File | null) => {
      const fd = new FormData();
      fd.append('data', JSON.stringify(p));
      if (file) fd.append('file', file, file.name);
      return sendFormData<any>('/quality/policies/' + id + '/versions', 'POST', fd);
    },
    publish: (id: number, p: Record<string, any> = {}) => sendJson<any>('/quality/policies/' + id + '/publish', 'POST', p),
    reviewed: (id: number, note = '') => sendJson<any>('/quality/policies/' + id + '/reviewed', 'POST', { note }),
    retire: (id: number, note: string) => sendJson<any>('/quality/policies/' + id + '/retire', 'POST', { note }),
    read: (id: number) => sendJson<any>('/quality/policies/' + id + '/read', 'POST', {}),
    file: (id: number, versionId?: number) => fetchBlob('/quality/policies/' + id + '/file' + (versionId ? '?version_id=' + versionId : '')),
  },
  /** Requests to finance: equipment and items with the quotation attached (8.7; routers/finance_requests.py). */
  financeRequests: {
    meta: () => fetchRaw<any>('/finance/requests/meta'),
    list: (p?: { scope?: string; status?: string; department?: string; search?: string }) => {
      const qs = new URLSearchParams();
      Object.entries(p ?? {}).forEach(([k, v]) => { if (v) qs.set(k, String(v)); });
      return fetchRaw<any>('/finance/requests' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    source: (source_type: string, source_id: string) =>
      fetchRaw<any>('/finance/requests/source?' + new URLSearchParams({ source_type, source_id })),
    forSource: (source_type: string, source_id: string) =>
      fetchRaw<any[]>('/finance/requests/for?' + new URLSearchParams({ source_type, source_id })),
    create: (p: Record<string, any>, files: { file: File; kind: string; supplier?: string; amount?: string }[] = []) => {
      const fd = new FormData();
      fd.append('data', JSON.stringify({ ...p, files: files.map(({ kind, supplier, amount }) => ({ kind, supplier, amount })) }));
      files.forEach((f) => fd.append('files', f.file, f.file.name));
      return sendFormData<any>('/finance/requests', 'POST', fd);
    },
    get: (id: number) => fetchRaw<any>('/finance/requests/' + id),
    update: (id: number, p: Record<string, any>) => sendJson<any>('/finance/requests/' + id, 'PATCH', p),
    act: (id: number, p: Record<string, any>) => sendJson<any>('/finance/requests/' + id + '/act', 'POST', p),
    addFile: (id: number, info: { kind: string; supplier?: string; amount?: string }, file: File) => {
      const fd = new FormData();
      fd.append('data', JSON.stringify(info));
      fd.append('file', file, file.name);
      return sendFormData<any>('/finance/requests/' + id + '/files', 'POST', fd);
    },
    file: (id: number, fid: number) => fetchBlob('/finance/requests/' + id + '/files/' + fid),
    deleteFile: (id: number, fid: number) => sendDelete<any>('/finance/requests/' + id + '/files/' + fid),
  },
  /** Corrective and preventive actions (8.4; routers/qa_capa.py). */
  qaCapa: {
    list: (p?: { status?: string; mine?: boolean; search?: string; source_type?: string; source_id?: string | number }) => {
      const qs = new URLSearchParams();
      if (p?.status) qs.set('status', p.status);
      if (p?.mine) qs.set('mine', 'true');
      if (p?.search) qs.set('search', p.search);
      if (p?.source_type) qs.set('source_type', p.source_type);
      if (p?.source_id != null) qs.set('source_id', String(p.source_id));
      return fetchRaw<any>('/quality/capa' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    source: (source_type: string, source_id: string | number, item?: string) =>
      fetchRaw<any>('/quality/capa/source?' + new URLSearchParams({ source_type, source_id: String(source_id), ...(item ? { item } : {}) }).toString()),
    owners: (q: string) => fetchRaw<any>('/quality/capa/owners?q=' + encodeURIComponent(q)),
    create: (p: Record<string, any>) => sendJson<any>('/quality/capa', 'POST', p),
    get: (id: number | string) => fetchRaw<any>('/quality/capa/' + id),
    update: (id: number | string, p: Record<string, any>) => sendJson<any>('/quality/capa/' + id, 'PATCH', p),
  },
  /** Daily inspections (8.2; routers/qa_inspections.py). */
  qaInspections: {
    today: () => fetchRaw<any>('/quality/inspections/today'),
    checklists: (all = false) => fetchRaw<any>('/quality/inspections/checklists' + (all ? '?all=true' : '')),
    saveChecklist: (id: number | null, p: Record<string, any>) =>
      id ? sendJson<any>('/quality/inspections/checklists/' + id, 'PUT', p) : sendJson<any>('/quality/inspections/checklists', 'POST', p),
    rounds: (all = false) => fetchRaw<any>('/quality/inspections/rounds' + (all ? '?all=true' : '')),
    addRound: (p: Record<string, any>) => sendJson<any>('/quality/inspections/rounds', 'POST', p),
    updateRound: (id: number, p: Record<string, any>) => sendJson<any>('/quality/inspections/rounds/' + id, 'PATCH', p),
    areas: () => fetchRaw<any>('/quality/inspections/areas'),
    list: (p?: { from?: string; to?: string; area?: string; checklist_id?: number }) => {
      const qs = new URLSearchParams();
      if (p?.from) qs.set('date_from', p.from);
      if (p?.to) qs.set('date_to', p.to);
      if (p?.area) qs.set('area', p.area);
      if (p?.checklist_id) qs.set('checklist_id', String(p.checklist_id));
      return fetchRaw<any>('/quality/inspections' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    start: (p: { round_id?: number; checklist_id?: number; area?: string; department?: string; repeat?: string }) => sendJson<any>('/quality/inspections', 'POST', p),
    get: (id: number | string) => fetchRaw<any>('/quality/inspections/' + id),
    save: (id: number | string, p: { results?: any[]; notes?: string }) => sendJson<any>('/quality/inspections/' + id, 'PUT', p),
    submit: (id: number | string, p: { results?: any[]; notes?: string }) => sendJson<any>('/quality/inspections/' + id + '/submit', 'POST', p),
    discard: (id: number | string) => sendJson<any>('/quality/inspections/' + id, 'DELETE', {}),
    uploadPhoto: (id: number | string, file: Blob, p: { item_id?: string; stage: string; finding_id?: number }) => {
      const fd = new FormData();
      fd.append('file', file, 'photo.jpg');
      if (p.item_id) fd.append('item_id', p.item_id);
      fd.append('stage', p.stage);
      if (p.finding_id) fd.append('finding_id', String(p.finding_id));
      return sendFormData<any>('/quality/inspections/' + id + '/photos', 'POST', fd);
    },
    photo: (pid: number | string) => fetchBlob('/quality/inspections/photos/' + pid),
    deletePhoto: (pid: number | string) => sendJson<any>('/quality/inspections/photos/' + pid, 'DELETE', {}),
    findings: (p?: { status?: string; area?: string; search?: string }) => {
      const qs = new URLSearchParams();
      if (p?.status) qs.set('status', p.status);
      if (p?.area) qs.set('area', p.area);
      if (p?.search) qs.set('search', p.search);
      return fetchRaw<any>('/quality/inspections/findings' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    finding: (id: number | string) => fetchRaw<any>('/quality/inspections/findings/' + id),
    updateFinding: (id: number | string, p: Record<string, any>) => sendJson<any>('/quality/inspections/findings/' + id, 'PATCH', p),
  },
  /** QA dashboard and the complaints register (8.1; routers/qa_dashboard.py). */
  qa: {
    dashboard: (days = 30) => fetchRaw<any>('/quality/qa/dashboard?days=' + days),
    issues: (p: { tile: string; days?: number; kind?: string; department?: string }) => {
      const qs = new URLSearchParams({ tile: p.tile, days: String(p.days ?? 30) });
      if (p.kind) qs.set('kind', p.kind);
      if (p.department) qs.set('department', p.department);
      return fetchRaw<any>('/quality/qa/issues?' + qs.toString());
    },
    complaints: (p?: { status?: string; search?: string }) => {
      const qs = new URLSearchParams();
      if (p?.status) qs.set('status', p.status);
      if (p?.search) qs.set('search', p.search);
      return fetchRaw<any>('/quality/qa/complaints' + (qs.toString() ? '?' + qs.toString() : ''));
    },
    complaint: (id: number | string) => fetchRaw<any>('/quality/qa/complaints/' + id),
    logComplaint: (p: Record<string, any>) => sendJson<any>('/quality/qa/complaints', 'POST', p),
    updateComplaint: (id: number | string, p: Record<string, any>) => sendJson<any>('/quality/qa/complaints/' + id, 'PATCH', p),
    departments: () => fetchRaw<any>('/quality/qa/departments'),
  },
  cashierDay: {
    mine:(p?: { day?: string; cashier?: string }) => {
      const qs = new URLSearchParams();
      if (p?.day) qs.set('day', p.day);
      if (p?.cashier) qs.set('cashier', p.cashier);
      const s = qs.toString();
      return fetchRaw<any>('/billing_hospital/day/mine' + (s ? '?' + s : ''));
    },
    correctMethod: (p: { kind: 'payment' | 'deposit'; id: string; method: string }) => sendJson<any>('/billing_hospital/day/method', 'POST', p),
    all: (day?: string) => fetchRaw<any>('/billing_hospital/day/all' + (day ? '?day=' + day : '')),
    close: (p: { day: string; counted: Record<string, number>; note?: string }) => sendJson<any>('/billing_hospital/day/close', 'POST', p),
    review: (id: number, p: { status: string; note?: string }) => sendJson<any>('/billing_hospital/day/closes/' + id + '/review', 'POST', p),
    closes: (p?: { from?: string; to?: string; cashier?: string }) => {
      const qs = new URLSearchParams();
      if (p?.from) qs.set('from', p.from);
      if (p?.to) qs.set('to', p.to);
      if (p?.cashier) qs.set('cashier', p.cashier);
      const s = qs.toString();
      return fetchRaw<any>('/billing_hospital/day/closes' + (s ? '?' + s : ''));
    },
  },
  /** Pharmacy recalls (services/pharmacy_recalls.py): open from a batch or an invoice's drug line, trace to patients and
   *  their invoices, credit returns on the invoice, return stock to the supplier, close or void. */
  recalls: {
    list: (status?: string) => fetchRaw<any>('/quality/recalls' + (status ? '?status=' + status : '')),
    get: (id: number | string) => fetchRaw<any>('/quality/recalls/' + id),
    searchBatches: (q: string) => fetchRaw<any>('/quality/recalls/search/batches?q=' + encodeURIComponent(q)),
    searchInvoices: (q: string) => fetchRaw<any>('/quality/recalls/search/invoices?q=' + encodeURIComponent(q)),
    invoice: (kind: string, id: string) => fetchRaw<any>(`/quality/recalls/invoice/${kind}/${encodeURIComponent(id)}`),
    forInvoice: (kind: string, id: string) => fetchRaw<any>(`/quality/recalls/for-invoice/${kind}/${encodeURIComponent(id)}`),
    open: (p: Record<string, any>) => sendJson<any>('/quality/recalls', 'POST', p),
    retrace: (id: number, p: Record<string, any> = {}) => sendJson<any>(`/quality/recalls/${id}/retrace`, 'POST', p),
    addLine: (id: number, p: Record<string, any>) => sendJson<any>(`/quality/recalls/${id}/lines`, 'POST', p),
    updateLine: (lineId: number, p: Record<string, any>) => sendJson<any>(`/quality/recalls/lines/${lineId}`, 'PATCH', p),
    recordReturn: (lineId: number, p: Record<string, any>) => sendJson<any>(`/quality/recalls/lines/${lineId}/return`, 'POST', p),
    supplierReturn: (id: number, p: Record<string, any>) => sendJson<any>(`/quality/recalls/${id}/supplier-return`, 'POST', p),
    close: (id: number, p: Record<string, any> = {}) => sendJson<any>(`/quality/recalls/${id}/close`, 'POST', p),
    void: (id: number, p: Record<string, any>) => sendJson<any>(`/quality/recalls/${id}/void`, 'POST', p),
  },
  // ── Phase 7 — HR Shifts & Leave ───────────────────────────────────────────
  hr: {
    // Consolidated here to avoid duplicate key override — see `pharmacy`/`lab` for the same pattern
    summary: (periods: number = 3) => fetchRaw<HrSummaryResponse>(`/hr/analytics/summary?periods=${periods}`),
    createShift: (p: Record<string, any>) => sendJson<any>('/hr/shifts', 'POST', p),
    listShifts: (params?: { staff_id?: string; department?: string; shift_date?: string; week_start?: string; status?: string }) => {
      const qs = new URLSearchParams();
      if (params?.staff_id)   qs.set('staff_id', params.staff_id);
      if (params?.department) qs.set('department', params.department);
      if (params?.shift_date) qs.set('shift_date', params.shift_date);
      if (params?.week_start) qs.set('week_start', params.week_start);
      if (params?.status)     qs.set('status', params.status);
      return fetchRaw<any>('/hr/shifts?' + qs);
    },
    roster: (month: string) => fetchRaw<any>('/hr/roster?month=' + month),
    putOnRoster: (p: Record<string, any>) => sendJson<{ made: number; skipped: { name: string; date: string; said: string }[] }>('/hr/roster', 'POST', p),
    updateShift: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/hr/shifts/' + id, 'PATCH', p),
    deleteShift: (id: number | string) =>
      sendJson<any>('/hr/shifts/' + id, 'DELETE', {}),
    submitLeave: (p: Record<string, any>) => sendJson<any>('/hr/leave', 'POST', p),
    listLeave: (params?: { staff_id?: string; status?: string; leave_type?: string }) => {
      const qs = new URLSearchParams();
      if (params?.staff_id)   qs.set('staff_id', params.staff_id);
      if (params?.status)     qs.set('status', params.status);
      if (params?.leave_type) qs.set('leave_type', params.leave_type);
      return fetchRaw<any>('/hr/leave?' + qs);
    },
    getLeave: (id: number | string) => fetchRaw<any>('/hr/leave/' + id),
    updateLeaveStatus: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/hr/leave/' + id + '/status', 'PATCH', p),
    createPayroll: (p: Record<string, any>) => sendJson<any>('/hr/payroll', 'POST', p),
    listPayroll: (params?: { staff_id?: string; status?: string }) => {
      const qs = new URLSearchParams();
      if (params?.staff_id) qs.set('staff_id', params.staff_id);
      if (params?.status)   qs.set('status', params.status);
      return fetchRaw<any>('/hr/payroll?' + qs);
    },
    payrollSummary: (staffId: string) => fetchRaw<any>('/hr/payroll/' + staffId + '/summary'),
    stats: () => fetchRaw<any>('/hr/stats'),
  },
  admin: {
    /** Roy fixes (2 Jan 2027): Roy prepares a fix with its preview; an admin or the Roy fixes right confirms it. */
    royFixes: {
      list: () => fetchRaw<{ mode: "on" | "suggest" | "off"; can_set_mode: boolean; waiting: any[]; history: any[]; catalogue: any[];
                             problems: any[]; last_check: string | null; checks: any[] }>('/admin/roy/fixes'),
      /** Stage 2: Roy checks the records now (he does every 30 minutes). */
      runChecks: () => sendJson<{ new: number; open: number; ended: number }>('/admin/roy/fixes/checks/run', 'POST', {}),
      propose: (fix_key: string, params: Record<string, any>, reason?: string) => sendJson<any>('/admin/roy/fixes', 'POST', { fix_key, params, reason }),
      confirm: (id: number | string) => sendJson<any>('/admin/roy/fixes/' + id + '/confirm', 'POST', {}),
      reject: (id: number | string) => sendJson<any>('/admin/roy/fixes/' + id + '/reject', 'POST', {}),
      undo: (id: number | string, reason: string) => sendJson<any>('/admin/roy/fixes/' + id + '/undo', 'POST', { reason }),
      setMode: (mode: string) => sendJson<any>('/admin/roy/fixes/mode', 'PUT', { mode }),
    },
    feeSchedule: {
      list: (category?: string, activeOnly = true) => {
        const qs = new URLSearchParams();
        if (category) qs.set('category', category);
        qs.set('active_only', String(activeOnly));
        return fetchRaw<any>('/admin/fee-schedule?' + qs);
      },
      create: (p: Record<string, any>) => sendJson<any>('/admin/fee-schedule', 'POST', p),
      update: (id: number | string, p: Record<string, any>) =>
        sendJson<any>('/admin/fee-schedule/' + id, 'PATCH', p),
      delete: (id: number | string) => sendJson<any>('/admin/fee-schedule/' + id, 'DELETE', {}),
    },
  },
  // ── Phase 8 — Hospital Reports ────────────────────────────────────────────
  hospitalReports: {
    /** Hospital activity (7.1): a month or period by payer - attendance, departments, diagnoses, maternity, surgeries,
     *  immunizations. Numbers only. */
    activity: (p: { month?: string; from?: string; to?: string; payer?: string; sections?: string }) =>
      fetchRaw<any>('/hospital-reports/activity?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()),
    /** The activity report as a Word document that keeps its layout: a month, a year (YYYY) or a period. */
    activityDocx: (p: { month?: string; from?: string; to?: string; payer?: string }) =>
      downloadGet('/hospital-reports/activity/docx?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()),
    /** The key figures month by month (the medical records office's monthly returns): a year, a period, or a month's year to date. */
    activityByMonth: (p: { month?: string; from?: string; to?: string; payer?: string }) =>
      fetchRaw<{ from: string; to: string; months: string[]; rows: { section: string; key: string; label: string; values: Record<string, number> }[] }>('/hospital-reports/activity/by-month?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()),
    activityTrend: (p: { section: string; key: string; month?: string; months?: number; payer?: string }) =>
      fetchRaw<any>('/hospital-reports/activity/trend?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()),
    diseaseBurden: (params?: { start_date?: string; end_date?: string; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params?.start_date) qs.set('start_date', params.start_date);
      if (params?.end_date)   qs.set('end_date', params.end_date);
      if (params?.limit)      qs.set('limit', String(params.limit));
      return fetchRaw<any>('/hospital-reports/disease-burden?' + qs);
    },
    hmis: (month?: string) => {
      const qs = month ? '?month=' + encodeURIComponent(month) : '';
      return fetchRaw<any>('/hospital-reports/hmis' + qs);
    },
    nhiaExport: (params?: { start_date?: string; end_date?: string; hmo_id?: number; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params?.start_date) qs.set('start_date', params.start_date);
      if (params?.end_date)   qs.set('end_date', params.end_date);
      if (params?.hmo_id)     qs.set('hmo_id', String(params.hmo_id));
      if (params?.limit)      qs.set('limit', String(params.limit));
      return fetchRaw<any>('/hospital-reports/nhia-export?' + qs);
    },
    financialSummary: (params?: { start_date?: string; end_date?: string }) => {
      const qs = new URLSearchParams();
      if (params?.start_date) qs.set('start_date', params.start_date);
      if (params?.end_date)   qs.set('end_date', params.end_date);
      return fetchRaw<any>('/hospital-reports/financial-summary?' + qs);
    },
    patientDemographics: () => fetchRaw<any>('/hospital-reports/patient-demographics'),
    bedOccupancy: () => fetchRaw<any>('/hospital-reports/bed-occupancy'),
  },
  // ── Phase 8 — Payment Gateway ─────────────────────────────────────────────
  payments: {
    initiate: (p: Record<string, any>) => sendJson<any>('/payments/initiate', 'POST', p),
    verify: (reference: string) => fetchRaw<any>('/payments/' + reference),
    list: (params?: { patient_id?: number; encounter_id?: number; status?: string; gateway?: string; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params?.patient_id)   qs.set('patient_id',   String(params.patient_id));
      if (params?.encounter_id) qs.set('encounter_id', String(params.encounter_id));
      if (params?.status)       qs.set('status',       params.status);
      if (params?.gateway)      qs.set('gateway',      params.gateway);
      if (params?.limit)        qs.set('limit',        String(params.limit));
      return fetchRaw<any>('/payments?' + qs);
    },
  },
  // ── Phase 8 — Integrations (PACS + Kiosk) ────────────────────────────────
  integrations: {
    pacs: {
      push: (p: Record<string, any>) => sendJson<any>('/integrations/pacs/study', 'POST', p),
      get: (accession: string) => fetchRaw<any>('/integrations/pacs/study/' + accession),
      list: (params?: { patient_id?: number; status?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.patient_id) qs.set('patient_id', String(params.patient_id));
        if (params?.status)     qs.set('status',     params.status);
        if (params?.limit)      qs.set('limit',      String(params.limit));
        return fetchRaw<any>('/integrations/pacs/studies?' + qs);
      },
    },
    kiosk: {
      checkin: (p: Record<string, any>) => sendJson<any>('/integrations/kiosk/checkin', 'POST', p),
      queueStatus: () => fetchRaw<any>('/integrations/kiosk/queue-status'),
      listCheckins: (date?: string) => {
        const qs = date ? '?checkin_date=' + encodeURIComponent(date) : '';
        return fetchRaw<any>('/integrations/kiosk/checkins' + qs);
      },
    },
  },
  // ── Phase 9 — Specialist Clinic Templates ────────────────────────────────
  specialist: {
    listTemplates: (specialty?: string, activeOnly = true) => {
      const qs = new URLSearchParams();
      if (specialty) qs.set('specialty', specialty);
      qs.set('active_only', String(activeOnly));
      return fetchRaw<any>('/specialist/templates?' + qs);
    },
    getTemplate: (id: number | string) => fetchRaw<any>('/specialist/templates/' + id),
    createTemplate: (p: Record<string, any>) => sendJson<any>('/specialist/templates', 'POST', p),
    updateTemplate: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/specialist/templates/' + id, 'PATCH', p),
    deleteTemplate: (id: number | string) =>
      sendJson<any>('/specialist/templates/' + id, 'DELETE', {}),
    seedTemplates: () => sendJson<any>('/specialist/seed', 'POST', {}),
    // Clinic templates: Roy's library, add from it, copy, back to the library's version (services/clinic_templates.py)
    library: () => fetchRaw<{ library: ClinicLibraryItem[] }>('/specialist/library'),
    fromLibrary: (key: string, template_name?: string) =>
      sendJson<{ template: ClinicTemplate }>('/specialist/templates/from-library', 'POST', { key, template_name }),
    copyTemplate: (id: string, template_name: string) =>
      sendJson<{ template: ClinicTemplate }>(`/specialist/templates/${id}/copy`, 'POST', { template_name }),
    resetTemplate: (id: string) => sendJson<{ template: ClinicTemplate }>(`/specialist/templates/${id}/reset`, 'POST', {}),
    submitNote: (p: Record<string, any>) => sendJson<any>('/specialist/notes', 'POST', p),
    listNotes: (params?: { patient_id?: number; encounter_id?: number; specialty?: string; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params?.patient_id)   qs.set('patient_id',   String(params.patient_id));
      if (params?.encounter_id) qs.set('encounter_id', String(params.encounter_id));
      if (params?.specialty)    qs.set('specialty',    params.specialty);
      if (params?.limit)        qs.set('limit',        String(params.limit));
      return fetchRaw<any>('/specialist/notes?' + qs);
    },
    getNote:   (id: number | string) => fetchRaw<any>('/specialist/notes/' + id),
    amendNote: (id: number | string, p: Record<string, any>) =>
      sendJson<any>('/specialist/notes/' + id, 'PATCH', p),
  },
  medicalRecords: {
    listDocuments: (patientId?: number | string) => {
      const qs = patientId ? '?patient_id=' + patientId : '';
      return fetchRaw<any>('/documents' + qs);
    },
    createDocument: (p: Record<string, any>) => sendJson<any>('/documents', 'POST', p),
    uploadFile: async (documentId: string, file: File) => {
      const token = authClient.getAccessToken();
      const form = new FormData();
      form.append('file', file);
      const res = await fetch429(apiUrl(`/documents/${documentId}/upload-version`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      if (!res.ok) throw new Error('Upload failed');
      return res.json();
    },
    generateReferral: (encounterId: number | string, p: Record<string, any>) =>
      sendJson<any>('/documents/referral-letter/' + encounterId, 'POST', p),
  },
  // ── Staff Workspace (backend/src/routers/staff_workspace.py) — every member of staff ──
  workspace: {
    day: () => fetchRaw<any>("/workspace/day"),
    operational: () => fetchRaw<any>("/workspace/operational"),
    take: (rule: string, id: string, assign_to?: string) => sendJson<any>("/workspace/operational/take", "POST", { rule, id, assign_to }),
    time: () => fetchRaw<any>("/workspace/time"),
    clockIn: (payload: Record<string, any> = {}) => sendJson<any>("/workspace/time/start", "POST", payload),
    takeBreak: () => sendJson<any>("/workspace/time/break", "POST", {}),
    resume: () => sendJson<any>("/workspace/time/resume", "POST", {}),
    clockOut: (payload: Record<string, any> = {}) => sendJson<any>("/workspace/time/stop", "POST", payload),
    clockCancel: () => sendJson<any>("/workspace/time/cancel", "POST", {}),
    tasks: () => fetchRaw<any>("/workspace/tasks"),
    createTask: (payload: Record<string, any>) => sendJson<any>("/workspace/tasks", "POST", payload),
    task: (id: string) => fetchRaw<any>(`/workspace/tasks/${id}`),
    updateTask: (id: string, payload: Record<string, any>) => sendJson<any>(`/workspace/tasks/${id}`, "PATCH", payload),
    setStatus: (id: string, status: string, extra: Record<string, any> = {}) =>
      sendJson<any>(`/workspace/tasks/${id}/status`, "POST", { status, ...extra }),
    comment: (id: string, body: string) => sendJson<any>(`/workspace/tasks/${id}/comment`, "POST", { body }),
    requests: () => fetchRaw<any>("/workspace/requests"),
    createRequest: (payload: Record<string, any>) => sendJson<any>("/workspace/requests", "POST", payload),
    request: (id: string) => fetchRaw<any>(`/workspace/requests/${id}`),
    requestAction: (id: string, action: string, payload: Record<string, any> = {}) =>
      sendJson<any>(`/workspace/requests/${id}/${action}`, "POST", payload),
    inbox: (filter = "all") => fetchRaw<any>(`/workspace/inbox?filter=${filter}`),
    markRead: (ids?: number[]) => sendJson<any>("/workspace/inbox/read", "POST", { ids }),
    conversations: () => fetchRaw<any>("/workspace/conversations"),
    messages: (other: string) => fetchRaw<any>(`/workspace/messages/${other}`),
    send: (other: string, body: string) => sendJson<any>(`/workspace/messages/${other}`, "POST", { body }),
    team: () => fetchRaw<any>("/workspace/team"),
    progress: (range = "week") => fetchRaw<any>(`/workspace/progress?range=${range}`),
    journal: (range = "today") => fetchRaw<any[]>(`/workspace/journal?range=${range}`),
    parse: (text: string) => sendJson<any>("/workspace/parse", "POST", { text }),
    quick: (text: string) => sendJson<any>("/workspace/quick", "POST", { text }),
    escalationPolicy: () => fetchRaw<Record<string, { after_hours: number; to: string }[]>>("/workspace/escalation-policy"),
    saveEscalationPolicy: (subject: string, priority: string, steps: { after_hours: number; to: string }[]) =>
      sendJson<any>("/workspace/escalation-policy", "PUT", { subject, priority, steps }),
    runEscalations: () => sendJson<any>("/workspace/escalations/run", "POST", {}),
    prefs: () => fetchRaw<any>("/workspace/prefs"),
    savePrefs: (payload: Record<string, any>) => sendJson<any>("/workspace/prefs", "PUT", payload),
    leave: () => fetchRaw<any>("/workspace/leave"),
    requestLeave: (payload: Record<string, any>) => sendJson<any>("/workspace/leave", "POST", payload),
  },
  // ── HR hub (backend/src/routers/hr_hub.py) — live overview, directory, timesheets, payroll run ──
  hrHub: {
    overview: (week?: string) => fetchRaw<any>(`/hr/overview${week ? `?week=${week}` : ""}`),
    people: () => fetchRaw<any>("/hr/people"),
    person: (key: string) => fetchRaw<any>(`/hr/people/${encodeURIComponent(key)}`),
    addPerson: (payload: Record<string, any>) => sendJson<any>("/hr/people", "POST", payload),
    updatePerson: (key: string, payload: Record<string, any>) => sendJson<any>(`/hr/people/${encodeURIComponent(key)}`, "PATCH", payload),
    linkLogin: (staff_key: string, user_id: string) => sendJson<any>("/hr/link-login", "POST", { staff_key, user_id }),
    timesheets: (week?: string, person?: string) =>
      fetchRaw<any>(`/hr/timesheets?${new URLSearchParams({ ...(week ? { week } : {}), ...(person ? { person } : {}) }).toString()}`),
    timesheetsCsvUrl: (week?: string) => apiUrl(`/hr/timesheets.csv${week ? `?week=${week}` : ""}`),
    addEntry: (payload: Record<string, any>) => sendJson<any>("/hr/timesheets", "POST", payload),
    review: (id: string, action: string, payload: Record<string, any> = {}) => sendJson<any>(`/hr/timesheets/${id}/${action}`, "POST", payload),
    approveWeek: (payload: Record<string, any>) => sendJson<any>("/hr/timesheets/approve-week", "POST", payload),
    payrollRun: (period?: string) => fetchRaw<any>(`/hr/payroll-run${period ? `?period=${period}` : ""}`),
    preparePayroll: (period?: string) => sendJson<any>("/hr/payroll-run/prepare", "POST", { period }),
    payrollBulk: (action: "approve" | "pay", payload: Record<string, any>) => sendJson<any>(`/hr/payroll-run/${action}`, "POST", payload),
    updatePayroll: (id: string, payload: Record<string, any>) => sendJson<any>(`/hr/payroll-records/${id}`, "PATCH", payload),
    payrollAction: (id: string, action: "approve" | "pay" | "delete", payload: Record<string, any> = {}) =>
      sendJson<any>(`/hr/payroll-records/${id}/${action}`, "POST", payload),
    peopleSummary: () => fetchRaw<any>("/hr/people-summary"),
  },
};

// The Workflow page (services/workflows.py)
export type WorkflowStep = {
  id: string; type: string; label: string; who: string; note: string;
  /** The part (small workflow) it belongs to; what it needs before it and gives after it, beyond its kind's. */
  part?: string; needs?: string[]; gives?: string[];
  /** type "link": a whole workflow used as a part. In a checked part, the steps of a linked one carry where they come from. */
  link?: string; from?: string; within?: string; link_id?: string;
};
export type WorkflowFact = { fact: string; label: string; state?: "earlier" | "before" | "later"; by?: string };
export type WorkflowPart = { name: string; link: string | null; link_id: string | null; steps: WorkflowStep[]; needs: WorkflowFact[]; gives: WorkflowFact[] };
export type WorkflowCheck = { ok: boolean; problem: string; parts: WorkflowPart[]; starts_with: WorkflowFact[]; gives: WorkflowFact[]; gates: WorkflowGates };
export type WorkflowStepType = {
  type: string; label: string; who: string; repeat: boolean; does: string; required?: boolean; enforced?: boolean;
  /** The workflow a step comes from ("Common steps" for the shared ones), and that workflow's group. */
  source?: string; group?: string;
  /** What a step of this kind needs done before it, and gives to the steps after it. */
  needs?: string[]; gives?: string[];
};
export type WorkflowGates = { pay_before_consult?: boolean; pay_before_services?: boolean; pay_at_end?: boolean; pharmacy_check?: boolean };
export type WorkflowRules = { required: string[]; first: string | null; last: string | null; order: [string, string, string][] };
export type WorkflowProcess = {
  key: string; kind: "built_in" | "custom"; name: string; about: string; group: string; keywords: string; steps: WorkflowStep[];
  gates: WorkflowGates; changed: boolean; default: WorkflowStep[]; enforced: boolean; summary: string; rules: WorkflowRules;
  /** This workflow's own steps (offered first), what a step does here, and the steps whose place Roy follows. */
  home: string[]; does: Record<string, string>; enforced_types: string[];
  /** The saved steps checked: parts, needs and gives; the workflows that have this one as a part; this workflow's own needs/gives for a kind. */
  check: WorkflowCheck; used_in: { key: string; name: string }[]; contracts: Record<string, [string[], string[]]>;
};
export type PackCounts = { added: number; updated: number; same: number; kept: number };
export type PackRunResult = { key: string; version: string; dry_run: boolean; lists: Record<string, PackCounts> };
export type DataPack = {
  key: string; name: string; about: string; version: string;
  lists: { name: string; label: string; rows: number }[];
  installed: { version: string; at: string; by: string | null; result: Record<string, PackCounts> } | null;
};
export type SetupStep = { key: string; title: string; about: string; href: string; done: boolean };
export type SetupStatus = { pending: boolean; name?: string; steps: SetupStep[] };
export type WorkflowList = { processes: WorkflowProcess[]; catalog: WorkflowStepType[]; groups: string[]; facts: string[]; created?: string };

// Specialist Clinics > Clinic templates (services/clinic_templates.py)
export type ClinicField = {
  key: string; label: string;
  type: "section" | "text" | "textarea" | "number" | "yes_no" | "choice" | "multi" | "date" | "scale" | "side";
  options?: string[]; unit?: string; normal_low?: number; normal_high?: number; required?: boolean; help?: string;
};
export type ClinicDiagnosis = { code: string; label: string };
export type ClinicTemplate = {
  id: string; specialty: string; template_name: string; about: string; fields: ClinicField[]; default_order_sets: string[];
  diagnoses: ClinicDiagnosis[]; follow_up_weeks: number | null; source: string | null; active: boolean;
};
export type ClinicLibraryItem = {
  key: string; name: string; specialty: string; about: string; fields: ClinicField[]; order_sets: string[];
  diagnoses: ClinicDiagnosis[]; follow_up_weeks: number;
};
