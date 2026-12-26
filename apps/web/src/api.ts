import type {
  Account,
  Algo,
  AlgoRollout,
  AlgoSettings,
  AlgoSettingsInput,
  AlgoUpdateInput,
  AlgoUpdatePreview,
  AlgoUpdateResult,
  ApiToken,
  AuditPage,
  Credential,
  HiddenDimension,
  InstanceConfigInput,
  ManagedInstance,
  ManagedInstanceDetail,
  OfferedAccount,
  ParameterFile,
  ParameterIssue,
  ParameterTemplate,
  ParameterTemplateInput,
  ParameterTemplateUpdate,
  AccountDeals,
  AccountDetail,
  ChallengeProfile,
  ChallengeTemplate,
  CreatedApiToken,
  EmergencyStopReport,
  GlobalPause,
  HolidayCalendar,
  HolidayCalendarInput,
  HostStatus,
  ImageRollout,
  SettingsRollout,
  InstanceDetail,
  InstanceStatus,
  LogFilter,
  LogPeriod,
  Exposure,
  JournalCalendar,
  JournalEntry,
  JournalInput,
  Markets,
  MarketsInput,
  LogSearchResult,
  Overview,
  PauseWindow,
  PlatformInfo,
  PositionChange,
  Schedule,
  ScheduleInput,
  ScheduleRules,
  Statistics,
  StatisticsDimension,
  Trades,
  SystemInfo,
  TradeChart,
  SilenceSettings,
} from "@wickwatch/core";

/** `code` is an i18n key suffix: error.adapter.* or error.api.* */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Parameter problems of a rejected configuration (`invalid_parameters`); `message` names a rejected field. */
    readonly details: { issues?: ParameterIssue[]; unknown?: string[]; message?: string } = {},
  ) {
    super(`API error ${status}: ${code}`);
  }
}

// Relative to <base href>, so the SPA works under any BASE_PATH.
const url = (path: string) => new URL(`api/v1/${path}`, document.baseURI);

let onUnauthenticated: (() => void) | undefined;

/** Called when the session has expired, e.g. to show the login page. */
export function setUnauthenticatedHandler(handler: () => void): void {
  onUnauthenticated = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await respond(path, init);
  return res.status === 204 ? (undefined as T) : ((await res.json().catch(() => undefined)) as T);
}

/** The answer of a successful request; throws an ApiError for any other. */
async function respond(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url(path), { headers: { accept: "application/json" }, ...init });
  } catch {
    throw new ApiError(0, "network");
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => undefined);
    const code = typeof body === "object" && body && "error" in body ? String(body.error) : "internal";
    if (res.status === 401 && code === "unauthenticated") onUnauthenticated?.();
    const details = typeof body === "object" && body ? (body as ApiError["details"]) : {};
    throw new ApiError(res.status, code, {
      ...(details.issues ? { issues: details.issues } : {}),
      ...(details.unknown ? { unknown: details.unknown } : {}),
      ...(typeof details.message === "string" ? { message: details.message } : {}),
    });
  }
  return res;
}

const send = <T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) =>
  request<T>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });

const post = <T>(path: string, body?: unknown) => send<T>("POST", path, body);

export type InstanceAction = "start" | "stop" | "restart";

export type {
  ApiToken,
  AuditPage,
  AuditRecord,
  CreatedApiToken,
  ManagedInstanceDetail,
  OfferedAccount,
} from "@wickwatch/core";

export interface SessionUser {
  username: string;
  role: "admin" | "viewer";
  totpEnabled: boolean;
  /** API tokens the user created; they outlive a password change unless deleted with it. */
  apiTokens: number;
}

export interface SessionInfo {
  setupRequired: boolean;
  masterKeyConfigured: boolean;
  user?: SessionUser;
}

/** One of the logged-in user's sessions, in the profile. */
export interface LoginSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  /** When it ends at the latest. */
  expiresAt: string;
  /** Logged in with "stay logged in". */
  remember: boolean;
  userAgent?: string;
  current: boolean;
}

export interface TotpSetup {
  secret: string;
  uri: string;
  /** PNG data URL of the QR code. */
  qr: string;
}

/** Without `days` all trades; `filters` has the keys to keep per dimension, all of one without any. */
export interface StatisticsQuery {
  days?: number;
  filters: Partial<Record<StatisticsDimension | "withNote", readonly string[]>>;
  timeZone: string;
}
const statisticsParams = ({ days, filters, timeZone }: StatisticsQuery) =>
  new URLSearchParams([
    ...(days === undefined ? [] : [["days", String(days)]]),
    ...Object.entries(filters).flatMap(([dimension, keys]) => keys.map((key) => [dimension, key])),
    ["timeZone", timeZone],
  ]).toString();

function journalParams({ filters: { withNote = [], ...filters }, ...query }: StatisticsQuery) {
  const params = new URLSearchParams(statisticsParams({ ...query, filters }));
  // Both is all.
  if (withNote.length === 1) params.set("withNote", withNote[0] ?? "");
  return params;
}

export const api = {
  session: () => request<SessionInfo>("auth/session"),
  /** Throws ApiError "totp_required" when 2FA is on and no code was given. */
  /** `remember`: 30 days and a cookie that outlives the browser. */
  login: (body: { username: string; password: string; code?: string; remember?: boolean }) =>
    post<SessionUser>("auth/login", body),
  logout: () => post<undefined>("auth/logout"),
  setupTotp: (body: { token: string; username: string }) => post<TotpSetup>("auth/setup/totp", body),
  /** Without `code` the admin is created without 2FA. */
  setup: (body: { token: string; username: string; password: string; code?: string }) =>
    post<SessionUser>("auth/setup", body),
  totpSetup: () => post<TotpSetup>("auth/totp/setup"),
  totpEnable: (code: string) => post<undefined>("auth/totp/enable", { code }),
  /** Needs the password and a current code. */
  totpDisable: (password: string, code: string) => post<undefined>("auth/totp/disable", { password, code }),
  /** Logs out the user's other sessions; this one stays. `deleteApiTokens` also deletes the user's API tokens. */
  changePassword: (current: string, next: string, deleteApiTokens = false) =>
    post<undefined>("auth/password", { current, next, ...(deleteApiTokens ? { deleteApiTokens } : {}) }),
  sessions: () => request<LoginSession[]>("auth/sessions"),
  endSession: (id: string) => send<undefined>("DELETE", `auth/sessions/${encodeURIComponent(id)}`),
  /** Logs out the user's other sessions; this one stays. */
  endOtherSessions: () => send<undefined>("DELETE", "auth/sessions"),
  system: () => request<SystemInfo>("system"),
  overview: () => request<Overview>("overview"),
  accountDetail: (number: string) => request<AccountDetail>(`accounts/${encodeURIComponent(number)}/detail`),
  /** The account's deals of the last `days`, also those of no instance. Asks the broker: not for every poll. */
  accountDeals: (number: string, days: number) =>
    request<AccountDeals>(`accounts/${encodeURIComponent(number)}/deals?days=${String(days)}`),
  hideFromStatistics: (dimension: HiddenDimension, key: string) =>
    post<undefined>("statistics/hidden", { dimension, key }),
  showInStatistics: (id: number) => send<undefined>("DELETE", `statistics/hidden/${String(id)}`),
  statistics: (query: StatisticsQuery) => request<Statistics>(`statistics?${statisticsParams(query)}`),
  /** One page, newest first; `before` is `next` of the one before, `day` the only day wanted. */
  trades: (query: StatisticsQuery, { day, before }: { day?: string | undefined; before?: string | undefined } = {}) => {
    const params = journalParams(query);
    if (day !== undefined) params.set("day", day);
    if (before !== undefined) params.set("before", before);
    return request<Trades>(`trades?${params.toString()}`);
  },
  journalCalendar: (month: string, query: StatisticsQuery) => {
    const params = journalParams({ ...query, filters: { ...query.filters, month: [month] } });
    return request<JournalCalendar>(`journal/calendar?${params.toString()}`);
  },
  tradesCsv: async (query: StatisticsQuery, decimal: "point" | "comma") => {
    const res = await respond(`statistics/trades.csv?${statisticsParams(query)}&decimal=${decimal}`);
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    return { name: name ?? "wickwatch-trades.csv", blob: await res.blob() };
  },
  exposure: () => request<Exposure>("exposure"),
  markets: () => request<Markets>("markets"),
  saveMarkets: (markets: MarketsInput) => send<Markets>("PUT", "markets", markets),
  host: () => request<HostStatus>("host"),
  instanceAction: (ref: string, action: InstanceAction) =>
    post<undefined>(`instances/${encodeURIComponent(ref)}/${action}`),
  /** `all`: everything since the instance's first trade. */
  instance: (ref: string, days: number | "all") =>
    request<InstanceDetail>(
      `instances/${encodeURIComponent(ref)}?${days === "all" ? "all=true" : `days=${String(days)}`}`,
    ),
  /** URL for an EventSource with the live log (history first, then new lines). */
  logStreamUrl: (ref: string, tail = 200) =>
    url(`instances/${encodeURIComponent(ref)}/logs/stream?tail=${String(tail)}`),
  /** The log as a text file; `period` is how far back. */
  logDownloadUrl: (ref: string, period: LogPeriod) =>
    url(`instances/${encodeURIComponent(ref)}/logs/download?period=${period}`).toString(),
  /** The whole log of the period (with kept lines of replaced containers), searched on the server. */
  searchLog: (ref: string, q: string, filter: LogFilter, period: LogPeriod) =>
    request<LogSearchResult>(
      `instances/${encodeURIComponent(ref)}/logs/search?${new URLSearchParams({ q, filter, period }).toString()}`,
    ),
  closePosition: (account: string, positionId: string) =>
    post<undefined>(`accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/close`, {
      confirm: positionId,
    }),
  cancelOrder: (account: string, orderId: string) =>
    post<undefined>(`accounts/${encodeURIComponent(account)}/orders/${encodeURIComponent(orderId)}/cancel`, {
      confirm: orderId,
    }),
  /** Changes noticed on a position, open or closed (stop loss, take profit, volume, entry), oldest first. */
  positionChanges: (account: string, positionId: string) =>
    request<PositionChange[]>(
      `accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/changes`,
    ),
  /** The note and tags of a position, open or closed. */
  journalEntry: (account: string, positionId: string) =>
    request<JournalEntry>(
      `accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/journal`,
    ),
  saveJournalEntry: (account: string, positionId: string, entry: JournalInput) =>
    send<JournalEntry>(
      "PUT",
      `accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/journal`,
      entry,
    ),
  journalTags: () => request<string[]>("journal/tags"),
  /** Candles around a position, open (without `to`) or closed, and its stops over its life. */
  tradeChart: (
    account: string,
    positionId: string,
    query: { symbol: string; from: string; to?: string | undefined; period?: string | undefined },
  ) => {
    const params = new URLSearchParams({ symbol: query.symbol, from: query.from });
    if (query.to) params.set("to", query.to);
    if (query.period) params.set("period", query.period);
    return request<TradeChart>(
      `accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/chart?${params.toString()}`,
    );
  },
  algos: () => request<Algo[]>("algos"),
  audit: (query: { action?: string; target?: string; since?: string; before?: number; limit?: number }) => {
    const params = new URLSearchParams();
    if (query.action) params.set("action", query.action);
    if (query.target) params.set("target", query.target);
    if (query.since) params.set("since", query.since);
    if (query.before !== undefined) params.set("before", String(query.before));
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    const qs = params.toString();
    return request<AuditPage>(`audit${qs ? `?${qs}` : ""}`);
  },
  apiTokens: () => request<ApiToken[]>("api-tokens"),
  /** The answer holds the token itself, which is not shown again. Without `expiresInDays` it does not expire. */
  /** Needs the password and, with 2FA on, a current code. */
  createApiToken: (body: {
    name: string;
    role: "admin" | "viewer";
    expiresInDays?: number;
    password: string;
    code?: string;
  }) => post<CreatedApiToken>("api-tokens", body),
  deleteApiToken: (id: number) => send<undefined>("DELETE", `api-tokens/${String(id)}`),
  /** Address of the read-only MCP endpoint, for AI clients with an API token. */
  mcpUrl: () => new URL("mcp", document.baseURI).toString(),
  /** `algo` files it as a version of that algo instead of under the name it carries. */
  uploadAlgo: (file: File, version?: string, algo?: string) =>
    request<Algo>(
      `algos?fileName=${encodeURIComponent(file.name)}${version ? `&version=${encodeURIComponent(version)}` : ""}${
        algo ? `&algo=${encodeURIComponent(algo)}` : ""
      }`,
      { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } },
    ),
  /** Files a version under another algo name and/or gives it another version. */
  fileAlgo: (id: number, body: { name?: string; version?: string }) => send<Algo>("PATCH", `algos/${String(id)}`, body),
  deleteAlgo: (id: number) => send<undefined>("DELETE", `algos/${String(id)}`),
  algoSettings: () => request<AlgoSettings[]>("algo-settings"),
  saveAlgoSettings: (algoName: string, body: AlgoSettingsInput) =>
    send<AlgoSettings>("PUT", `algo-settings/${encodeURIComponent(algoName)}`, body),
  /** Reads a parameter file for an algo; the server stores nothing. */
  parseParameterFile: (algoId: number, file: File) =>
    request<ParameterFile>(`algos/${String(algoId)}/parameter-file`, {
      method: "POST",
      body: file,
      headers: { "content-type": "application/octet-stream" },
    }),
  /** Download link for a configuration version as a parameter file (admins). */
  parameterFileUrl: (name: string, version: number) =>
    url(`managed-instances/${encodeURIComponent(name)}/parameter-file?version=${String(version)}`).toString(),
  /** Values only for admins. */
  parameterTemplates: (algoName?: string) =>
    request<ParameterTemplate[]>(
      `parameter-templates${algoName === undefined ? "" : `?algo=${encodeURIComponent(algoName)}`}`,
    ),
  parameterTemplate: (id: number) => request<ParameterTemplate>(`parameter-templates/${String(id)}`),
  createParameterTemplate: (body: ParameterTemplateInput) => post<ParameterTemplate>("parameter-templates", body),
  updateParameterTemplate: (id: number, body: ParameterTemplateUpdate) =>
    send<ParameterTemplate>("PATCH", `parameter-templates/${String(id)}`, body),
  deleteParameterTemplate: (id: number) => send<undefined>("DELETE", `parameter-templates/${String(id)}`),
  holidayCalendars: () => request<HolidayCalendar[]>("holiday-calendars"),
  createHolidayCalendar: (body: HolidayCalendarInput) => post<HolidayCalendar>("holiday-calendars", body),
  updateHolidayCalendar: (id: number, body: HolidayCalendarInput) =>
    send<HolidayCalendar>("PUT", `holiday-calendars/${String(id)}`, body),
  deleteHolidayCalendar: (id: number) => send<undefined>("DELETE", `holiday-calendars/${String(id)}`),
  schedules: () => request<Schedule[]>("schedules"),
  /** The names of the instances a schedule can pause. */
  scheduleInstances: () => request<string[]>("schedules/instances"),
  createSchedule: (body: ScheduleInput) => post<Schedule>("schedules", body),
  updateSchedule: (id: number, body: ScheduleInput) => send<Schedule>("PUT", `schedules/${String(id)}`, body),
  deleteSchedule: (id: number) => send<undefined>("DELETE", `schedules/${String(id)}`),
  /** The pauses of the next 14 days that rules would make, before they are saved. */
  previewSchedule: (rules: ScheduleRules) => post<PauseWindow[]>("schedules/preview", { rules }),
  /** The schedules that pause an instance; it is paused while any of them pauses. */
  setInstanceLogRules: (name: string, enabled: boolean) =>
    send<undefined>("PUT", `managed-instances/${encodeURIComponent(name)}/log-rules`, { enabled }),
  /** What happens when the instance gives no sign of life any more. */
  setInstanceSilence: (name: string, settings: SilenceSettings) =>
    send<undefined>("PUT", `managed-instances/${encodeURIComponent(name)}/silence`, settings),
  setInstanceSchedules: (name: string, scheduleIds: number[]) =>
    send<undefined>("PUT", `managed-instances/${encodeURIComponent(name)}/schedules`, { scheduleIds }),
  managedInstances: () => request<ManagedInstance[]>("managed-instances"),
  managedInstance: (name: string) => request<ManagedInstanceDetail>(`managed-instances/${encodeURIComponent(name)}`),
  createManagedInstance: (body: { name: string; accountId: number; config: InstanceConfigInput }) =>
    post<ManagedInstance>("managed-instances", body),
  saveInstanceConfig: (name: string, config: InstanceConfigInput) =>
    post<ManagedInstance>(`managed-instances/${encodeURIComponent(name)}/configs`, config),
  deleteManagedInstance: (name: string) =>
    send<undefined>("DELETE", `managed-instances/${encodeURIComponent(name)}`, { confirm: name }),
  /** Creates or replaces the container with the current configuration; `start` also starts it. */
  /** `image` updates it to another platform version; without it the instance keeps its image. */
  deployInstance: (name: string, start: boolean, image?: string) =>
    post<{ status: InstanceStatus; configVersion: number }>(`managed-instances/${encodeURIComponent(name)}/deploy`, {
      confirm: name,
      start,
      ...(image ? { image } : {}),
    }),
  platform: () => request<PlatformInfo>("platform"),
  setPlatformImage: (image: string) => send<PlatformInfo>("PUT", "platform/image", { image }),
  /** Starts "update all" in the background; imageRollout() shows how far it is. */
  updateAllImages: () => post<ImageRollout>("managed-instances/update-images", { confirm: "all" }),
  imageRollout: () => request<{ rollout?: ImageRollout }>("managed-instances/update-images"),
  /** Starts "apply to all" in the background; settingsRollout() shows how far it is. */
  applySettings: (instances: string[]) =>
    post<SettingsRollout>("managed-instances/apply-settings", { confirm: "all", instances }),
  settingsRollout: () => request<{ rollout?: SettingsRollout }>("managed-instances/apply-settings"),
  /** The instances on another version of the algo, and what moving them to this one changes (admins). */
  algoUpdatePreview: (algoId: number) =>
    request<AlgoUpdatePreview>(`managed-instances/algo-update?algoId=${String(algoId)}`),
  /** Saves a configuration version on the algo per instance; with `deploy` starts a rollout (algoRollout()). */
  updateAlgo: (body: AlgoUpdateInput) => post<AlgoUpdateResult>("managed-instances/algo-update", body),
  algoRollout: () => request<{ rollout?: AlgoRollout }>("managed-instances/algo-rollout"),
  accountSymbols: (id: number) => request<string[]>(`accounts/${String(id)}/symbols`),
  accounts: () => request<Account[]>("accounts"),
  createAccount: (body: { number: string; displayName: string; credentialId: number }) =>
    post<Account>("accounts", body),
  updateAccount: (id: number, body: { displayName?: string; credentialId?: number }) =>
    send<Account>("PATCH", `accounts/${String(id)}`, body),
  deleteAccount: (id: number) => send<undefined>("DELETE", `accounts/${String(id)}`),
  credentials: () => request<Credential[]>("credentials"),
  createCredential: (body: { label: string; login: string; secret: string }) => post<Credential>("credentials", body),
  updateCredential: (id: number, body: { label?: string; login?: string; secret?: string }) =>
    send<Credential>("PATCH", `credentials/${String(id)}`, body),
  deleteCredential: (id: number) => send<undefined>("DELETE", `credentials/${String(id)}`),
  brokerAccounts: (credentialId: number) =>
    request<OfferedAccount[]>(`credentials/${String(credentialId)}/broker-accounts`),
  challengeTemplates: () => request<ChallengeTemplate[]>("challenge-templates"),
  challenge: (account: string) => request<ChallengeProfile>(`accounts/${encodeURIComponent(account)}/challenge`),
  saveChallenge: (account: string, profile: ChallengeProfile) =>
    send<ChallengeProfile>("PUT", `accounts/${encodeURIComponent(account)}/challenge`, profile),
  deleteChallenge: (account: string) => send<undefined>("DELETE", `accounts/${encodeURIComponent(account)}/challenge`),
  /** `instance: null`: the position belongs to no instance (e.g. a manual trade). */
  setAttribution: (account: string, positionId: string, instance: string | null) =>
    send<undefined>(
      "PUT",
      `accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/attribution`,
      {
        instance,
      },
    ),
  clearAttribution: (account: string, positionId: string) =>
    send<undefined>(
      "DELETE",
      `accounts/${encodeURIComponent(account)}/positions/${encodeURIComponent(positionId)}/attribution`,
    ),
  pauseAccount: (account: string) => post<{ since: string }>(`accounts/${encodeURIComponent(account)}/pause`),
  resumeAccount: (account: string) => send<undefined>("DELETE", `accounts/${encodeURIComponent(account)}/pause`),
  emergencyStop: (account: string) =>
    post<EmergencyStopReport>(`accounts/${encodeURIComponent(account)}/emergency-stop`, { confirm: account }),
  pause: (until?: string) =>
    post<{ pause: GlobalPause; stopped: string[]; failed: string[] }>("pause", {
      confirm: "pause",
      ...(until ? { until } : {}),
    }),
  resume: () => send<{ failed: string[]; leftStopped: string[]; notStopped: string[] }>("DELETE", "pause"),
};

const ADAPTER_CODES = ["auth_failed", "not_found", "unsupported", "invalid_input", "timeout", "unavailable", "paused"];

/** i18n key for an error: adapter codes under error.adapter.*, everything else under error.api.* */
/** The i18n key of an error code from the server, e.g. one reported per instance of a bulk action. */
export const codeKey = (code: string): string =>
  ADAPTER_CODES.includes(code) ? `error.adapter.${code}` : `error.api.${code}`;

export const errorKey = (error: unknown): string =>
  error instanceof ApiError ? codeKey(error.code) : "error.api.internal";

/** Starts the download of a file the server sends as an attachment (parameter file, log), as a download link would. */
export function downloadFile(href: string, name = "") {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
}

/** Saves a file that was fetched, so an error could be shown instead. */
export function saveBlob({ name, blob }: { name: string; blob: Blob }) {
  const href = URL.createObjectURL(blob);
  downloadFile(href, name);
  // Not at once: some browsers read it only after the click.
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 60_000);
}
