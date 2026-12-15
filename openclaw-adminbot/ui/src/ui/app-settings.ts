import {
  ADMINBOT_CHECKIN_MEETING_PARAM,
  ADMINBOT_CHECKIN_STATE_PARAM,
  ADMINBOT_CLI_DEVICE_PATH,
  ADMINBOT_PASSWORD_RESET_PATH,
} from "../../../extensions/adminbot/src/contracts/control-ui.js";
// Control UI module implements app settings behavior.
import { roleScopesAllow } from "../../../src/shared/operator-scope-compat.js";
import { t } from "../i18n/index.ts";
import { isAdminPrivilegeLevel } from "./adminbot/access.ts";
import { registerAdminBotPageReads } from "./adminbot/auth/page-reads.ts";
import { loadStoredMemberSession } from "./adminbot/auth/session.ts";
import { ensureAdminQueuesForTab } from "./adminbot/controllers/admin-queues.ts";
import {
  loadAdminBot,
  loadAdminBotSensitiveInfo,
  pendingAdminBotLoad,
  type AdminBotHost,
} from "./adminbot/controllers/admin.ts";
import { loadAdminBotVenueSources } from "./adminbot/controllers/conference-papers.ts";
import {
  loadAdminBotRegistrations,
  type AdminBotRegistrationsHost,
} from "./adminbot/data/registrations.ts";
import { needsLabPapers, papersMissingFor } from "./adminbot/papers-required.ts";
import {
  isProfileBlocked,
  profileAccessState,
  type ProfileGateState,
} from "./adminbot/views/profile-gate.ts";
import { refreshChat } from "./app-chat.ts";
import {
  startLogsPolling,
  startNodesPolling,
  stopLogsPolling,
  stopNodesPolling,
  startDebugPolling,
  stopDebugPolling,
} from "./app-polling.ts";
import { scheduleChatScroll, scheduleLogsScroll } from "./app-scroll.ts";
import { resetChatViewStateIfLoaded } from "./chat/view-reset.ts";
import {
  beginControlUiRefresh,
  controlUiNowMs,
  finishControlUiRefresh,
  recordControlUiPerformanceEvent,
  roundedControlUiDurationMs,
  scheduleControlUiTabVisibleTiming,
} from "./control-ui-performance.ts";
import { loadAgentFiles, type AgentFilesState } from "./controllers/agent-files.ts";
import {
  loadAgentIdentities,
  loadAgentIdentity,
  type AgentIdentityState,
} from "./controllers/agent-identity.ts";
import { loadAgentSkills, type AgentSkillsState } from "./controllers/agent-skills.ts";
import { loadAgents, type AgentsState } from "./controllers/agents.ts";
import { loadChannels, type ChannelsState } from "./controllers/channels.ts";
import { loadConfig, loadConfigSchema, type ConfigState } from "./controllers/config.ts";
import {
  loadCronJobsPage,
  loadCronRuns,
  loadCronStatus,
  type CronState,
} from "./controllers/cron.ts";
import { loadDebug, type DebugState } from "./controllers/debug.ts";
import { loadDevices, type DevicesState } from "./controllers/devices.ts";
import { loadExecApprovals, type ExecApprovalsState } from "./controllers/exec-approvals.ts";
import { loadLogs, type LogsState } from "./controllers/logs.ts";
import {
  loadModelAuthStatusState,
  type ModelAuthStatusState,
} from "./controllers/model-auth-status.ts";
import { loadNodes, type NodesState } from "./controllers/nodes.ts";
import { loadPresence, type PresenceState } from "./controllers/presence.ts";
import { loadSessions, type SessionsState } from "./controllers/sessions.ts";
import { loadSkills, reconcileSkillsAgentId, type SkillsState } from "./controllers/skills.ts";
import { loadUsage, type UsageState } from "./controllers/usage.ts";
import { resolveCronJobLastRunStatus } from "./cron-status.ts";
import { syncCustomThemeStyleTag } from "./custom-theme.ts";
import { notePageIntent, trackPageActivity } from "./loading/page-activity.ts";
import { prefetchTabDataNow } from "./loading/page-data-prefetch.ts";
import { prefetchTab } from "./loading/page-prefetch.ts";
import { rememberPageScroll, restorePageScroll } from "./loading/page-scroll.ts";
import { isMonitoredAuthProvider } from "./model-auth-helpers.ts";
import {
  inferBasePathFromPathname,
  normalizeBasePath,
  normalizePath,
  isSubpathOfTab,
  pathForTab,
  pathIsRoot,
  tabFromPath,
  type Tab,
} from "./navigation.ts";
import { syncSignedOutViewWithLocation } from "./signed-out-view.ts";
import {
  normalizeTextScale,
  saveLocalUserIdentity,
  saveSettings,
  type LocalUserIdentity,
  type UiSettings,
} from "./storage.ts";
import { normalizeOptionalString } from "./string-coerce.ts";
import { startThemeTransition, type ThemeTransitionContext } from "./theme-transition.ts";
import { resolveTheme, type ResolvedTheme, type ThemeMode, type ThemeName } from "./theme.ts";
import type { AgentsListResult, AttentionItem } from "./types.ts";
import { normalizeLocalUserIdentity } from "./user-identity.ts";

export { setLastActiveSessionKey } from "./app-last-active-session.ts";

type SettingsHost = ProfileGateState & {
  settings: UiSettings;
  userName?: string | null;
  userAvatar?: string | null;
  password?: string;
  theme: ThemeName;
  themeMode: ThemeMode;
  themeResolved: ResolvedTheme;
  applySessionKey: string;
  sessionKey: string;
  tab: Tab;
  connected: boolean;
  chatHasAutoScrolled: boolean;
  logsAtBottom: boolean;
  eventLog: unknown[];
  eventLogBuffer: unknown[];
  basePath: string;
  agentsList?: AgentsListResult | null;
  selectedAgentId?: string | null;
  agentsSelectedId?: string | null;
  agentsPanel?: "overview" | "files" | "tools" | "skills" | "channels" | "cron";
  pendingGatewayUrl?: string | null;
  // Signed-out overlays, restored from the URL on popstate alongside the tab.
  authGateVisible?: boolean;
  guestReimbursements?: boolean;
  pendingGatewayToken?: string | null;
  passwordResetToken?: string;
  checkinReturn?: import("./adminbot/auth/checkin-return.ts").CheckinReturn | null;
  // The code from `adminbot auth login`'s link, shown on My Profile for the member to approve.
  cliLoginOpen?: boolean;
  // On /device, the standalone page `adminbot login` prints. The address stays /device while it shows.
  cliDevicePage?: boolean;
  loginMode?: import("./adminbot/auth/flow.ts").LoginMode;
  requestUpdate?: () => void;
  updateComplete?: Promise<unknown>;
  controlUiRefreshSeq?: number;
  controlUiTabPaintSeq?: number;
  controlUiOverviewRefreshSeq?: number;
  controlUiCronRefreshSeq?: number;
  sessionsChangedReloadTimer?: number | ReturnType<typeof globalThis.setTimeout> | null;
  // This visit arrived on the root and has not been navigated since, so the tab on screen is a
  // default nobody chose. Read once the session says who is looking -- see applyViewerHome.
  landedWithoutATab?: boolean;
  // Lab Members' ARR-eligible reviewers filter; the old ARR tab's path turns it on.
  adminBotMembersArrFilter?: boolean;
};

type LocalUserIdentityHost = {
  userName?: string | null;
  userAvatar?: string | null;
};

type SettingsAppHost = SettingsHost &
  AgentFilesState &
  AgentIdentityState &
  AgentSkillsState &
  AgentsState &
  ChannelsState &
  ConfigState &
  CronState &
  DebugState &
  DevicesState &
  ExecApprovalsState &
  LogsState &
  NodesState &
  PresenceState &
  SessionsState &
  SkillsState &
  ModelAuthStatusState &
  AdminBotHost &
  AdminBotRegistrationsHost &
  UsageState & {
    memberPrivilegeLevel?: string | null;
    overviewLogCursor: number | null;
    overviewLogLines: string[];
    attentionItems: AttentionItem[];
    hello: { auth?: { role?: string; scopes?: string[] } } | null;
  };

// Which read each AdminBot page opens with, so choosing or approaching a tab can start it early.
registerAdminBotPageReads();

export function applySettings(host: SettingsHost, next: UiSettings) {
  const normalized = {
    ...next,
    textScale: normalizeTextScale(next.textScale),
    lastActiveSessionKey:
      normalizeOptionalString(next.lastActiveSessionKey) ??
      normalizeOptionalString(next.sessionKey) ??
      "main",
  };
  host.settings = normalized;
  saveSettings(normalized);
  syncCustomThemeStyleTag(normalized.customTheme);
  if (next.theme !== host.theme || next.themeMode !== host.themeMode) {
    host.theme = next.theme;
    host.themeMode = next.themeMode;
    applyResolvedTheme(host, resolveTheme(next.theme, next.themeMode));
  }
  applyBorderRadius(normalized.borderRadius);
  applyTextScale(normalized.textScale);
  host.applySessionKey = host.settings.lastActiveSessionKey;
}

export function applyLocalUserIdentity(
  host: LocalUserIdentityHost,
  next: Partial<LocalUserIdentity>,
) {
  const normalized = normalizeLocalUserIdentity({
    name: host.userName,
    avatar: host.userAvatar,
    ...next,
  });
  host.userName = normalized.name;
  host.userAvatar = normalized.avatar;
  saveLocalUserIdentity(normalized);
}

function applySessionSelection(host: SettingsHost, session: string) {
  host.sessionKey = session;
  applySettings(host, {
    ...host.settings,
    sessionKey: session,
    lastActiveSessionKey: session,
  });
}

/** Set to true when the token is read from a query string (?token=) instead of a URL fragment. */
export let warnQueryToken = false;

declare global {
  interface Window {
    __OPENCLAW_NATIVE_CONTROL_AUTH__?: {
      gatewayUrl?: string | null;
      token?: string | null;
      password?: string | null;
    };
  }
}

function applyNativeControlAuth(host: SettingsHost) {
  const nativeAuth = window["__OPENCLAW_NATIVE_CONTROL_AUTH__"];
  if (!nativeAuth) {
    return;
  }
  try {
    delete window["__OPENCLAW_NATIVE_CONTROL_AUTH__"];
  } catch {
    window["__OPENCLAW_NATIVE_CONTROL_AUTH__"] = undefined;
  }

  const gatewayUrl = normalizeOptionalString(nativeAuth.gatewayUrl);
  const token = normalizeOptionalString(nativeAuth.token);
  const password = normalizeOptionalString(nativeAuth.password);
  const nextSettings = {
    ...host.settings,
    ...(gatewayUrl ? { gatewayUrl } : {}),
    ...(token ? { token } : {}),
  };
  if (gatewayUrl || (token && token !== host.settings.token)) {
    applySettings(host, nextSettings);
  }
  if (password && password !== host.password) {
    host.password = password;
  }
}

/** Whether `pathname` is the /device page, under the app's base path if it has one. */
function isCliDevicePath(pathname: string | undefined, basePath: string | undefined): boolean {
  const path = (pathname ?? "").replace(/\/+$/, "").toLowerCase();
  return path === `${normalizeBasePath(basePath ?? "").toLowerCase()}${ADMINBOT_CLI_DEVICE_PATH}`;
}

/** Opens the /device page from inside the app (My Profile's "Enter a terminal code"). */
export function openCliDevicePage(host: SettingsHost) {
  host.cliDevicePage = true;
  if (typeof window === "undefined" || !window.location?.href) {
    return;
  }
  const url = new URL(window.location.href);
  url.pathname = `${normalizeBasePath(host.basePath ?? "")}${ADMINBOT_CLI_DEVICE_PATH}`;
  url.search = "";
  url.hash = "";
  updateBrowserHistory(url, false);
}

export function applySettingsFromUrl(host: SettingsHost) {
  applyNativeControlAuth(host);
  // /device, the link the CLI prints, is a page of its own (cli-device-page.ts) chosen by path alone,
  // so it is read before the early return below for addresses with no query. Signed out, the sign-in
  // form shows first and the page follows. Any query on it is ignored.
  if (isCliDevicePath(window.location.pathname, host.basePath)) {
    host.cliDevicePage = true;
    host.authGateVisible = true;
  }
  if (!window.location.search && !window.location.hash) {
    return;
  }
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.search);
  const hashParams = new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);

  const gatewayUrlRaw = params.get("gatewayUrl") ?? hashParams.get("gatewayUrl");
  const nextGatewayUrl = normalizeOptionalString(gatewayUrlRaw) ?? "";
  const gatewayUrlChanged = Boolean(nextGatewayUrl && nextGatewayUrl !== host.settings.gatewayUrl);
  // Prefer fragment tokens over query tokens. Fragments avoid server-side request
  // logs and referrer leakage; query-param tokens remain a one-time legacy fallback
  // for compatibility with older deep links.
  const queryToken = params.get("token");
  const hashToken = hashParams.get("token");
  const hasTokenParam = hashToken != null || queryToken != null;
  const token = normalizeOptionalString(hashToken ?? queryToken);
  const session = normalizeOptionalString(params.get("session") ?? hashParams.get("session"));
  const shouldResetSessionForToken = Boolean(token && !session && !gatewayUrlChanged);
  let shouldCleanUrl = false;

  if (params.has("token")) {
    params.delete("token");
    shouldCleanUrl = true;
  }

  if (hasTokenParam) {
    if (queryToken != null) {
      warnQueryToken = true;
      console.warn(
        "[openclaw] Auth token passed as query parameter (?token=). Use URL fragment instead: #token=<token>. Query parameters may appear in server logs.",
      );
    }
    if (token && gatewayUrlChanged) {
      host.pendingGatewayToken = token;
    } else if (token && token !== host.settings.token) {
      applySettings(host, { ...host.settings, token });
    }
    hashParams.delete("token");
    shouldCleanUrl = true;
  }

  if (shouldResetSessionForToken) {
    host.sessionKey = "main";
    applySettings(host, {
      ...host.settings,
      sessionKey: "main",
      lastActiveSessionKey: "main",
    });
  }

  if (params.has("password") || hashParams.has("password")) {
    // Never hydrate password from URL params; strip only.
    params.delete("password");
    hashParams.delete("password");
    shouldCleanUrl = true;
  }

  if (session) {
    applySessionSelection(host, session);
  }

  if (gatewayUrlRaw != null) {
    host.pendingGatewayUrl = gatewayUrlChanged ? nextGatewayUrl : null;
    host.pendingGatewayToken = gatewayUrlChanged ? (token ?? null) : null;
    params.delete("gatewayUrl");
    hashParams.delete("gatewayUrl");
    shouldCleanUrl = true;
  }

  // AdminBot base URL is non-secret; static deployments (e.g. Vercel) pass it as
  // a param so the member login gate can reach the AdminBot service when the
  // page host cannot serve it on :8765.
  // The one-time token from a password-reset email. Consumed into state and stripped from the URL
  // in the same pass as the others, so it never lingers in the address bar, history, or a shared
  // link after the form has it.
  const passwordResetRaw = params.get("passwordReset") ?? hashParams.get("passwordReset");
  if (passwordResetRaw != null) {
    const token = normalizeOptionalString(passwordResetRaw);
    if (token) {
      host.passwordResetToken = token;
      host.loginMode = "reset-confirm";
      // The lifecycle synchronizes signed-out UI from the cleaned URL immediately after this pass.
      // Keep the login surface in that URL or the reset state remains in memory behind the landing
      // page, which looks like the link redirected to the wrong place.
      host.authGateVisible = true;
      params.set("signedOut", "login");
    }
    params.delete("passwordReset");
    hashParams.delete("passwordReset");
    shouldCleanUrl = true;
  }

  // From "Sign in" on a meeting check-in page. Left in the URL, unlike the token above: the state is
  // worthless without the cookie it is paired with, and a phone that reloads this tab while the
  // member is in their password manager would otherwise forget which meeting to go back to.
  const checkinMeeting = normalizeOptionalString(params.get(ADMINBOT_CHECKIN_MEETING_PARAM));
  const checkinState = normalizeOptionalString(params.get(ADMINBOT_CHECKIN_STATE_PARAM));
  if (checkinMeeting && checkinState) {
    host.checkinReturn = { meeting: checkinMeeting, state: checkinState };
    host.authGateVisible = true;
    params.set("signedOut", "login");
    shouldCleanUrl = true;
  }

  // The link `adminbot auth login` opened on My Profile. It only opens the approval card; the member
  // types the code from their own terminal there. Any value is ignored on purpose (older CLIs put
  // the code here), so a link someone else sent never carries a code that could be approved.
  if (params.has("cliLogin") || hashParams.has("cliLogin")) {
    host.cliLoginOpen = true;
    params.delete("cliLogin");
    hashParams.delete("cliLogin");
    shouldCleanUrl = true;
  }

  // /reset-password, the path reset emails now point at. The token above is what actually opens the
  // confirm form; this handles the rest of the journey -- a link opened twice, or after the token
  // expired, lands on "ask me for a new one" rather than on the landing page with no explanation of
  // why the member is looking at it. Checked after the token so a good link still wins the mode.
  if (
    typeof window !== "undefined" &&
    window.location?.pathname?.replace(/\/+$/, "") === ADMINBOT_PASSWORD_RESET_PATH
  ) {
    host.authGateVisible = true;
    if (!host.passwordResetToken) {
      host.loginMode = "reset-request";
    }
    shouldCleanUrl = true;
  }

  const adminBotUrlRaw = params.get("adminBotUrl") ?? hashParams.get("adminBotUrl");
  if (adminBotUrlRaw != null) {
    const nextAdminBotUrl = normalizeOptionalString(adminBotUrlRaw);
    if (nextAdminBotUrl && nextAdminBotUrl !== host.settings.adminBotUrl) {
      applySettings(host, { ...host.settings, adminBotUrl: nextAdminBotUrl });
    }
    params.delete("adminBotUrl");
    hashParams.delete("adminBotUrl");
    shouldCleanUrl = true;
  }

  if (!shouldCleanUrl) {
    return;
  }
  url.search = params.toString();
  const nextHash = hashParams.toString();
  url.hash = nextHash ? `#${nextHash}` : "";
  updateBrowserHistory(url, true);
}

export function setTab(host: SettingsHost, next: Tab) {
  applyTabSelection(host, next, { refreshPolicy: "always", syncUrl: true });
}

function applyThemeTransition(
  host: SettingsHost,
  nextTheme: ResolvedTheme,
  applyTheme: () => void,
  context?: ThemeTransitionContext,
) {
  startThemeTransition({
    nextTheme,
    applyTheme,
    context,
    currentTheme: host.themeResolved,
  });
}

export function setTheme(host: SettingsHost, next: ThemeName, context?: ThemeTransitionContext) {
  applyThemeTransition(
    host,
    resolveTheme(next, host.themeMode),
    () => applySettings(host, { ...host.settings, theme: next }),
    context,
  );
}

export function setThemeMode(
  host: SettingsHost,
  next: ThemeMode,
  context?: ThemeTransitionContext,
) {
  applyThemeTransition(
    host,
    resolveTheme(host.theme, next),
    () => applySettings(host, { ...host.settings, themeMode: next }),
    context,
  );
}

async function refreshAgentsTab(host: SettingsHost, app: SettingsAppHost) {
  await Promise.all([loadAgents(app), loadConfig(app)]);
  const agentIds = host.agentsList?.agents?.map((entry) => entry.id) ?? [];
  if (agentIds.length > 0) {
    void loadAgentIdentities(app, agentIds);
  }
  const agentId =
    host.agentsSelectedId ?? host.agentsList?.defaultId ?? host.agentsList?.agents?.[0]?.id;
  if (!agentId) {
    return;
  }
  void loadAgentIdentity(app, agentId);
  switch (host.agentsPanel) {
    case "files":
      void loadAgentFiles(app, agentId);
      return;
    case "skills":
      void loadAgentSkills(app, agentId);
      return;
    case "channels":
      void loadChannels(app, false);
      return;
    case "cron":
      void loadCron(host);
    case "overview":
    case "tools":
    case undefined:
  }
}

function loadConfigSchemaAfterPrimary(
  host: SettingsHost,
  app: SettingsAppHost,
  primaryRefresh: Promise<unknown>,
) {
  void primaryRefresh.then(
    () => {
      void loadConfigSchema(app).finally(() => host.requestUpdate?.());
    },
    () => undefined,
  );
}

type TabRefreshOptions = { chatStartup?: boolean };
const pendingProfileRefreshes = new WeakMap<
  SettingsHost,
  {
    requestId: symbol;
    memberId: string | null | undefined;
    sessionToken: string | undefined;
    promise: Promise<void>;
  }
>();

// All entry points (navigation, gateway startup, and the loading view) await the same access
// check. Once it resolves, continue the normal loader for the CURRENT tab, exactly once.
export function refreshActiveTab(host: SettingsHost, opts?: TabRefreshOptions): Promise<void> {
  const memberId = host.memberId;
  const sessionToken = loadStoredMemberSession()?.sessionToken;
  const existing = pendingProfileRefreshes.get(host);
  if (existing && existing.memberId === memberId && existing.sessionToken === sessionToken) {
    return existing.promise;
  }
  if (profileAccessState(host) !== "loading") return refreshAccessibleTab(host, opts);
  const app = host as unknown as SettingsAppHost;
  const requestId = Symbol();
  const pending = (async () => {
    const current = () =>
      host.memberId === memberId && loadStoredMemberSession()?.sessionToken === sessionToken;
    const inFlight = pendingAdminBotLoad(app);
    if (inFlight) await inFlight;
    if (!current()) return;
    if (profileAccessState(host) === "loading" && !app.adminBotError) {
      await loadAdminBot(app, "general", false);
    }
    if (!current()) return;
    if (profileAccessState(host) !== "loading") {
      // The access check is finished. Subsequent navigation must not join a different tab's load.
      if (pendingProfileRefreshes.get(host)?.requestId === requestId)
        pendingProfileRefreshes.delete(host);
      await refreshAccessibleTab(host, opts);
    }
    host.requestUpdate?.();
  })();
  pendingProfileRefreshes.set(host, { requestId, memberId, sessionToken, promise: pending });
  const clear = () => {
    if (pendingProfileRefreshes.get(host)?.requestId === requestId)
      pendingProfileRefreshes.delete(host);
  };
  void pending.then(clear, clear);
  return pending;
}

async function refreshAccessibleTab(host: SettingsHost, opts?: TabRefreshOptions) {
  const app = host as unknown as SettingsAppHost;
  if (isProfileBlocked(host)) {
    if (host.tab !== "profile") {
      host.tab = "profile";
      host.landedWithoutATab = false;
      syncUrlWithTab(host, "profile", true);
    }
    host.requestUpdate?.();
    return;
  }
  // Navigation should reuse the session's dashboard read where the page has its own Refresh button.
  // Lab Members with a member session reads the paged roster, whose rows carry their own paper
  // tags, so it skips the lab-wide paper list (same rule as app-render.ts).
  const needsPapers =
    needsLabPapers(host.tab) && !(host.tab === "adminbotMembers" && loadStoredMemberSession());
  const loadAdminBotOnce = () =>
    app.adminBotLoading || (app.adminBotData?.loadedAt && (!needsPapers || !papersMissingFor(app)))
      ? Promise.resolve()
      : loadAdminBot(
          app,
          // A plain member asked in "admin" mode spends five reads on queues the service refuses.
          isAdminPrivilegeLevel(app.memberPrivilegeLevel) ? "admin" : "general",
          needsPapers,
          Boolean(app.adminBotData?.loadedAt && needsPapers && papersMissingFor(app)),
        );
  const refreshRun = beginControlUiRefresh(host, host.tab);
  // The admin queues this page draws (proposals, email review, nudges...), read alongside the
  // page's own loads and only when this session has not read them yet; see admin-queues.ts.
  const adminQueues = ensureAdminQueuesForTab(app, host.tab);
  try {
    switch (host.tab) {
      case "config":
      case "communications":
      case "appearance":
      case "automation":
      case "mcp":
      case "infrastructure":
      case "aiAgents":
        {
          const primaryRefresh = loadConfig(app);
          loadConfigSchemaAfterPrimary(host, app, primaryRefresh);
          await primaryRefresh;
        }
        break;
      case "overview":
        await loadOverview(host);
        break;
      case "adminbotSettings":
        await Promise.all([loadAdminBotOnce(), loadAdminBotSensitiveInfo(app, true)]);
        break;
      case "adminbot":
      case "adminbotMembers":
      case "adminbotPapers":
      case "adminbotAnnouncements":
      case "adminbotTimeAvailability":
        await loadAdminBotOnce();
        break;
      // Needs the roster too: the interests box is prefilled from the viewer's own topics, which
      // only exist once the member list has loaded.
      case "adminbotConferencePapers": {
        const profile = loadAdminBotOnce();
        await Promise.all([profile, loadAdminBotVenueSources(app, profile)]);
        break;
      }
      // The audience filters read the roster and the papers; the event list is a separate read.
      case "adminbotCalendar": {
        const loadEvents = (app as { loadCalendarEvents?: () => Promise<void> }).loadCalendarEvents;
        await Promise.all([loadAdminBotOnce(), loadEvents?.call(app) ?? Promise.resolve()]);
        break;
      }
      case "adminbotRegistrations":
        await loadAdminBotRegistrations(app);
        break;
      case "adminbotDeadlines":
        // Deadlines is bundled and has no server state to refresh.
        break;
      case "adminbotWorkshopNudges":
        // Matching is deliberately administrator-triggered: opening the route must not start an
        // Ollama-backed sweep over the native paper store.
        break;
      case "activity":
        break;
      case "channels":
        await loadChannelsTab(host);
        break;
      case "usage":
        await loadUsage(app);
        break;
      case "sessions":
        await Promise.all([loadConfig(app), loadSessions(app)]);
        break;
      case "cron":
        await loadCron(host);
        break;
      case "skills":
        await loadAgents(app);
        reconcileSkillsAgentId(app, app.agentsList);
        await loadSkills(app);
        break;
      case "agents":
        await refreshAgentsTab(host, app);
        break;
      case "nodes":
        await loadNodes(app);
        await Promise.allSettled([loadDevices(app), loadConfig(app), loadExecApprovals(app)]);
        break;
      case "chat": {
        try {
          await refreshChat(host as unknown as Parameters<typeof refreshChat>[0], {
            awaitHistory: opts?.chatStartup === true,
            startup: opts?.chatStartup === true,
          });
          scheduleChatScroll(
            host as unknown as Parameters<typeof scheduleChatScroll>[0],
            !host.chatHasAutoScrolled,
          );
        } finally {
          void loadModelAuthStatusState(app).catch(() => undefined);
        }
        break;
      }
      case "debug":
        await loadDebug(app);
        host.eventLog = host.eventLogBuffer;
        break;
      case "logs":
        host.logsAtBottom = true;
        await loadLogs(app, { reset: true });
        scheduleLogsScroll(host as unknown as Parameters<typeof scheduleLogsScroll>[0], true);
        break;
    }
    await adminQueues;
    finishControlUiRefresh(host, refreshRun, "ok");
  } catch (err) {
    finishControlUiRefresh(host, refreshRun, "error");
    throw err;
  }
}

export function inferBasePath() {
  if (typeof window === "undefined") {
    return "";
  }
  const configured = window["__OPENCLAW_CONTROL_UI_BASE_PATH__"];
  const normalizedConfigured = normalizeOptionalString(configured);
  if (normalizedConfigured) {
    return normalizeBasePath(normalizedConfigured);
  }
  return inferBasePathFromPathname(window.location.pathname);
}

export function syncThemeWithSettings(host: SettingsHost) {
  syncCustomThemeStyleTag(host.settings.customTheme);
  const normalizedTheme =
    host.settings.theme === "custom" && !host.settings.customTheme
      ? "claw"
      : (host.settings.theme ?? "claw");
  host.theme = normalizedTheme;
  host.themeMode = host.settings.themeMode ?? "dark";
  if (normalizedTheme !== host.settings.theme) {
    host.settings = { ...host.settings, theme: normalizedTheme };
    saveSettings(host.settings);
  }
  applyResolvedTheme(host, resolveTheme(host.theme, host.themeMode));
  applyBorderRadius(host.settings.borderRadius ?? 50);
  applyTextScale(host.settings.textScale);
}

// Must stay in sync with the --radius-* tokens in ui/src/styles/base.css: this writes them
// as inline styles on <html>, which overrides the stylesheet. Drift here silently discards
// the token values for the whole app.
const BASE_RADII = { sm: 4, md: 6, lg: 8, xl: 12, full: 9999, default: 6 };

export function applyBorderRadius(value: number) {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  const scale = value / 50;
  root.style.setProperty("--radius-sm", `${Math.round(BASE_RADII.sm * scale)}px`);
  root.style.setProperty("--radius-md", `${Math.round(BASE_RADII.md * scale)}px`);
  root.style.setProperty("--radius-lg", `${Math.round(BASE_RADII.lg * scale)}px`);
  root.style.setProperty("--radius-xl", `${Math.round(BASE_RADII.xl * scale)}px`);
  root.style.setProperty("--radius-full", `${Math.round(BASE_RADII.full * scale)}px`);
  root.style.setProperty("--radius", `${Math.round(BASE_RADII.default * scale)}px`);
}

export function applyTextScale(value: unknown) {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  const scale = normalizeTextScale(value) / 100;
  root.style.setProperty("--control-ui-text-scale", scale.toFixed(2));
}

export function applyResolvedTheme(host: SettingsHost, resolved: ResolvedTheme) {
  host.themeResolved = resolved;
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.dataset.theme = resolved;
  // `data-theme` is the palette and `data-theme-mode` is the light/dark family it belongs to. The
  // custom escape hatch is a pasted dark palette, so it reports dark: anything keying off the mode
  // -- a scrollbar, a form control, a third-party embed -- has to be told which way round the
  // contrast runs, and "custom" tells it nothing.
  const family = resolved === "light" ? "light" : "dark";
  root.dataset.themeMode = family;
  root.style.colorScheme = family;
}

export function syncTabWithLocation(host: SettingsHost, replace: boolean) {
  if (typeof window === "undefined") {
    return;
  }
  const fromRoot = pathIsRoot(window.location.pathname, host.basePath);
  const resolved = tabFromPath(window.location.pathname, host.basePath) ?? "dashboard";
  setTabFromRoute(host, resolved);
  // After the selection above, which clears the flag as any navigation does. The member session
  // has not resumed yet, so who is looking is not knowable here; this records that the question is
  // still open so applyViewerHome can answer it when the roster arrives.
  host.landedWithoutATab = fromRoot;
  // The retired ARR tab redirected to Lab Members above; keep the URL on where it landed.
  syncUrlWithTab(host, resolved === "adminbotArrReviewers" ? host.tab : resolved, replace);
}

export function onPopState(host: SettingsHost) {
  if (typeof window === "undefined") {
    return;
  }
  // Ahead of the tab lookup: the sign-in gate and the guest reimbursement tool are overlays on the
  // current tab, so Back off one of them changes only this and leaves the path alone.
  syncSignedOutViewWithLocation(host);
  // Back onto /device shows that page again; Back off it returns to the app.
  host.cliDevicePage = isCliDevicePath(window.location.pathname, host.basePath);
  const resolved = tabFromPath(window.location.pathname, host.basePath);
  if (!resolved) {
    return;
  }

  const url = new URL(window.location.href);
  const session = normalizeOptionalString(url.searchParams.get("session"));
  if (session) {
    applySessionSelection(host, session);
  }

  setTabFromRoute(host, resolved);
  // Back within one tab (My Projects' own pages) changes no tab, so nothing else would re-render.
  host.requestUpdate?.();
}

export function setTabFromRoute(host: SettingsHost, next: Tab) {
  applyTabSelection(host, next, { refreshPolicy: "connected" });
}

function clearPendingSessionsChangedReload(host: SettingsHost) {
  if (host.sessionsChangedReloadTimer == null) {
    return;
  }
  globalThis.clearTimeout(host.sessionsChangedReloadTimer);
  host.sessionsChangedReloadTimer = null;
}

function updateBrowserHistory(url: URL, replace: boolean) {
  const history = typeof window === "undefined" ? undefined : window.history;
  if (!history) {
    return;
  }
  if (replace) {
    return history.replaceState({}, "", url.toString());
  }
  return history.pushState({}, "", url.toString());
}

function applyTabSelection(
  host: SettingsHost,
  requested: Tab,
  options: { refreshPolicy: "always" | "connected"; syncUrl?: boolean },
) {
  // ARR Eligible Reviewers used to be its own tab. It is now a filter on Lab Members, and its old
  // path (bookmarks, Slack links) lands there with the filter on. The URL is rewritten in place so
  // Back does not bounce through the retired path. Both tabs are member-level, so this changes
  // where the list is drawn, never who may read it.
  const arrRedirect = requested === "adminbotArrReviewers";
  const wanted: Tab = arrRedirect ? "adminbotMembers" : requested;
  const profileRedirect = isProfileBlocked(host) && wanted !== "profile";
  const next: Tab = profileRedirect ? "profile" : wanted;
  if (arrRedirect && next === "adminbotMembers") {
    host.adminBotMembersArrFilter = true;
  } else if (next !== "adminbotMembers") {
    host.adminBotMembersArrFilter = false;
  }
  const prev = host.tab;
  if (prev !== next) {
    // Navigation is something the viewer asked for: the progress line may show for what follows,
    // and each page keeps its own place in the shared content pane.
    notePageIntent();
    // The page's first read goes out now, beside the download of its code, not after it. The
    // code itself starts downloading here too, rather than when the page first renders, which on
    // a cold load waits for the session check.
    prefetchTabDataNow(next);
    prefetchTab(next);
    const pane = () => globalThis.document?.querySelector<HTMLElement>("main.content");
    rememberPageScroll(prev, pane());
    if (next !== "chat") {
      restorePageScroll(next, pane, () => host.tab === next);
    }
  }
  host.tab = next;
  // Whatever brought us here -- a click, Back, a deep link -- the tab on screen is now a choice,
  // so the viewer's home no longer gets to replace it.
  host.landedWithoutATab = false;
  if (prev !== next) {
    scheduleControlUiTabVisibleTiming(host, prev, next);
    clearPendingSessionsChangedReload(host);
  }

  // Cleanup chat module state when navigating away from chat
  if (prev === "chat" && next !== "chat") {
    resetChatViewStateIfLoaded();
  }

  if (next === "chat") {
    host.chatHasAutoScrolled = false;
  }
  (next === "logs" ? startLogsPolling : stopLogsPolling)(
    host as unknown as Parameters<typeof startLogsPolling>[0],
  );
  (next === "nodes" ? startNodesPolling : stopNodesPolling)(
    host as unknown as Parameters<typeof startNodesPolling>[0],
  );
  (next === "debug" ? startDebugPolling : stopDebugPolling)(
    host as unknown as Parameters<typeof startDebugPolling>[0],
  );

  if (options.refreshPolicy === "always" || host.connected) {
    void trackPageActivity(refreshActiveTab(host));
  }

  if (options.syncUrl || profileRedirect || arrRedirect) {
    syncUrlWithTab(host, next, profileRedirect || arrRedirect);
  }
}

export function syncUrlWithTab(host: SettingsHost, tab: Tab, replace: boolean) {
  const href = typeof window === "undefined" ? undefined : window.location?.href;
  const pathname = typeof window === "undefined" ? undefined : window.location?.pathname;
  if (!href || !pathname) {
    return;
  }
  // The /device page keeps its own address until the member leaves it.
  if (host.cliDevicePage) {
    return;
  }
  const targetPath = normalizePath(pathForTab(tab, host.basePath));
  const currentPath = normalizePath(pathname);
  const url = new URL(href);

  if (tab === "chat" && host.sessionKey) {
    url.searchParams.set("session", host.sessionKey);
  } else {
    url.searchParams.delete("session");
  }

  // Arriving on a deep link (a reload, Back) keeps it; choosing the tab itself goes to its top.
  if (currentPath !== targetPath && !(replace && isSubpathOfTab(tab, currentPath, host.basePath))) {
    url.pathname = targetPath;
  }

  updateBrowserHistory(url, replace);
}

export function syncUrlWithSessionKey(
  _hostValue: SettingsHost,
  sessionKey: string,
  replace: boolean,
) {
  const href = typeof window === "undefined" ? undefined : window.location?.href;
  if (!href) {
    return;
  }
  const url = new URL(href);
  url.searchParams.set("session", sessionKey);
  updateBrowserHistory(url, replace);
}

export async function loadOverview(host: SettingsHost, opts?: { refresh?: boolean }) {
  const app = host as SettingsAppHost;
  const overviewSeq = (host.controlUiOverviewRefreshSeq ?? 0) + 1;
  host.controlUiOverviewRefreshSeq = overviewSeq;
  const isCurrentOverviewRefresh = () =>
    host.controlUiOverviewRefreshSeq === overviewSeq && host.tab === "overview";

  await Promise.allSettled([
    loadChannels(app, false),
    loadPresence(app),
    loadSessions(app),
    loadCronStatus(app),
    loadCronJobsPage(app),
  ]);
  if (isCurrentOverviewRefresh()) {
    buildAttentionItems(app);
  }

  const secondaryStartedAtMs = controlUiNowMs();
  void Promise.allSettled([
    loadDebug(app),
    loadSkills(app),
    // The primary overview loaders can finish after the user has navigated away.
    // Avoid starting the expensive usage RPC for stale overview refreshes.
    isCurrentOverviewRefresh() ? loadUsage(app) : Promise.resolve(),
    loadOverviewLogs(app),
    // `refresh: true` bypasses the gateway's 60s auth-status cache so a
    // user-initiated refresh surfaces post-re-auth state immediately.
    loadModelAuthStatusState(app, { refresh: opts?.refresh }),
  ]).then((results) => {
    if (!isCurrentOverviewRefresh()) {
      return;
    }
    const status = results.some((result) => result.status === "rejected") ? "error" : "ok";
    buildAttentionItems(app);
    recordControlUiPerformanceEvent(
      app,
      "control-ui.overview.secondary",
      {
        phase: "end",
        status,
        durationMs: roundedControlUiDurationMs(controlUiNowMs() - secondaryStartedAtMs),
      },
      { console: false },
    );
  });
}

export function hasOperatorReadAccess(
  auth: { role?: string; scopes?: readonly string[] } | null,
): boolean {
  if (!auth?.scopes) {
    return false;
  }
  return roleScopesAllow({
    role: auth.role ?? "operator",
    requestedScopes: ["operator.read"],
    allowedScopes: auth.scopes,
  });
}

export function hasOperatorWriteAccess(
  auth: { role?: string; scopes?: readonly string[] } | null,
): boolean {
  if (!auth?.scopes) {
    return true;
  }
  return roleScopesAllow({
    role: auth.role ?? "operator",
    requestedScopes: ["operator.write"],
    allowedScopes: auth.scopes,
  });
}

export function hasOperatorAdminAccess(
  auth: { role?: string; scopes?: readonly string[] } | null,
): boolean {
  if (!auth?.scopes) {
    return true;
  }
  return roleScopesAllow({
    role: auth.role ?? "operator",
    requestedScopes: ["operator.admin"],
    allowedScopes: auth.scopes,
  });
}

export function hasMissingSkillDependencies(
  missing: Record<string, unknown> | null | undefined,
): boolean {
  if (!missing) {
    return false;
  }
  return Object.values(missing).some((value) => Array.isArray(value) && value.length > 0);
}

async function loadOverviewLogs(host: SettingsAppHost) {
  if (!host.client || !host.connected) {
    return;
  }
  try {
    const res = await host.client.request("logs.tail", {
      cursor: host.overviewLogCursor || undefined,
      limit: 100,
      maxBytes: 50_000,
    });
    const payload = res as {
      cursor?: number;
      lines?: unknown;
    };
    const lines = Array.isArray(payload.lines)
      ? payload.lines.filter((line): line is string => typeof line === "string")
      : [];
    host.overviewLogLines = [...host.overviewLogLines, ...lines].slice(-500);
    if (typeof payload.cursor === "number") {
      host.overviewLogCursor = payload.cursor;
    }
  } catch {
    /* non-critical */
  }
}

function buildAttentionItems(host: SettingsAppHost) {
  const items: AttentionItem[] = [];

  if (host.lastError) {
    items.push({
      severity: "error",
      icon: "x",
      title: "Gateway Error",
      description: host.lastError,
    });
  }

  const hello = host.hello;
  const auth = (hello as { auth?: { role?: string; scopes?: string[] } } | null)?.auth ?? null;
  if (auth?.scopes && !hasOperatorReadAccess(auth)) {
    items.push({
      severity: "warning",
      icon: "key",
      title: "Missing operator.read scope",
      description:
        "This connection does not have the operator.read scope. Some features may be unavailable.",
      href: "https://docs.openclaw.ai/web/dashboard",
      external: true,
    });
  }

  const skills = host.skillsReport?.skills ?? [];
  const missingDeps = skills.filter((s) => !s.disabled && hasMissingSkillDependencies(s.missing));
  if (missingDeps.length > 0) {
    const names = missingDeps.slice(0, 3).map((s) => s.name);
    const more = missingDeps.length > 3 ? ` +${missingDeps.length - 3} more` : "";
    items.push({
      severity: "warning",
      icon: "zap",
      title: "Skills with missing dependencies",
      description: `${names.join(", ")}${more}`,
    });
  }

  const blocked = skills.filter((s) => s.blockedByAllowlist);
  if (blocked.length > 0) {
    items.push({
      severity: "warning",
      icon: "shield",
      title: `${blocked.length} skill${blocked.length > 1 ? "s" : ""} blocked`,
      description: blocked.map((s) => s.name).join(", "),
    });
  }

  const cronJobs = host.cronJobs ?? [];
  const failedCron = cronJobs.filter((j) => resolveCronJobLastRunStatus(j) === "error");
  if (failedCron.length > 0) {
    items.push({
      severity: "error",
      icon: "clock",
      title: `${failedCron.length} cron job${failedCron.length > 1 ? "s" : ""} failed`,
      description: failedCron.map((j) => j.name).join(", "),
    });
  }

  const now = Date.now();
  const overdue = cronJobs.filter(
    (j) => j.enabled && j.state?.nextRunAtMs != null && now - j.state.nextRunAtMs > 300_000,
  );
  if (overdue.length > 0) {
    items.push({
      severity: "warning",
      icon: "clock",
      title: `${overdue.length} overdue job${overdue.length > 1 ? "s" : ""}`,
      description: overdue.map((j) => j.name).join(", "),
    });
  }

  const modelAuth = host.modelAuthStatusResult;
  if (modelAuth) {
    // Use the same predicate as the Overview card so the two stay in sync.
    // Without this, a `missing` provider shows up on the card but never
    // produces the re-auth attention callout.
    const monitored = (modelAuth.providers ?? []).filter(isMonitoredAuthProvider);
    const expiredProviders = monitored.filter(
      (p) => p.status === "expired" || p.status === "missing",
    );
    if (expiredProviders.length > 0) {
      items.push({
        severity: "error",
        icon: "key",
        title: t("overview.cards.modelAuthAttentionExpiredTitle"),
        description: t("overview.cards.modelAuthAttentionExpiredDesc", {
          providers: expiredProviders.map((p) => p.displayName).join(", "),
        }),
      });
    }
    const expiringProviders = monitored.filter((p) => p.status === "expiring");
    if (expiringProviders.length > 0) {
      items.push({
        severity: "warning",
        icon: "key",
        title: t("overview.cards.modelAuthAttentionExpiringTitle"),
        description: expiringProviders
          .map((p) =>
            t("overview.cards.modelAuthAttentionExpiringEntry", {
              provider: p.displayName,
              when: p.expiry?.label ?? "soon",
            }),
          )
          .join(", "),
      });
    }
  }

  host.attentionItems = items;
}

export async function loadChannelsTab(host: SettingsHost) {
  const app = host as unknown as SettingsAppHost;
  const primaryRefresh = Promise.all([loadChannels(app, false), loadConfig(app)]);
  loadConfigSchemaAfterPrimary(host, app, primaryRefresh);
  await primaryRefresh;
}

export async function loadCron(host: SettingsHost) {
  const app = host as unknown as SettingsAppHost;
  const activeCronJobId = app.cronRunsScope === "job" ? app.cronRunsJobId : null;
  const cronSeq = (host.controlUiCronRefreshSeq ?? 0) + 1;
  host.controlUiCronRefreshSeq = cronSeq;
  const isCurrentCronRefresh = () =>
    host.controlUiCronRefreshSeq === cronSeq && host.tab === "cron";
  const useTableFilters = host.tab === "cron";
  const runsStartedAtMs = controlUiNowMs();
  const runsRefresh = loadCronRuns(app, activeCronJobId)
    .catch(() => "error" as const)
    .then((status) => {
      if (!isCurrentCronRefresh()) {
        return;
      }
      recordControlUiPerformanceEvent(
        app,
        "control-ui.cron.runs",
        {
          phase: "end",
          status,
          durationMs: roundedControlUiDurationMs(controlUiNowMs() - runsStartedAtMs),
        },
        { console: false },
      );
    });
  void runsRefresh;
  await Promise.all([
    loadChannels(app, false),
    loadCronStatus(app),
    loadCronJobsPage(app, { tableFilters: useTableFilters }),
  ]);
}
