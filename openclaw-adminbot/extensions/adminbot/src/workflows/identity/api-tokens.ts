// Personal API tokens: minting, listing and revoking them, resolving one on a request, and the
// browser-approved `adminbot login` handshake. See docs/adminbot/api-tokens.md for the design.
//
// Separate from AdminBotAuthService, which owns passwords and browser sessions: the two share the
// store and the principal shape, and nothing else.
import { randomUUID } from "node:crypto";
import {
  adminBotIsAlumniMember,
  type AdminBotAuditEvent,
  type AdminBotLabMember,
  type AdminBotPrivilegeLevel,
} from "../../contracts/actions.js";
import { adminBotIsAdminOrAbove, adminBotIsMaintainer } from "../../contracts/actions.js";
import type { AdminBotApiToken } from "../../contracts/api-tokens.js";
import { ADMINBOT_CLI_DEVICE_PATH } from "../../contracts/control-ui.js";
import {
  DEVICE_LOGIN_POLL_SECONDS,
  DEVICE_LOGIN_TTL_MS,
  MemoryDeviceLoginStore,
  formatUserCode,
  hashDeviceCode,
  newDeviceCode,
  newUserCode,
  normalizeUserCode,
  type DeviceLogin,
  type DeviceLoginStore,
} from "./api-token-device-logins.js";
import {
  API_TOKEN_IDLE_REVOKE_MS,
  API_TOKEN_NO_EXPIRY,
  ApiTokenRateLimiter,
  apiTokenHint,
  apiTokenLevels,
  apiTokensAllowed,
  clampApiTokenDays,
  cleanApiTokenName,
  hashApiToken,
  isApiTokenShaped,
  isPowerUserToken,
  mintApiTokenSecret,
  newApiTokenId,
} from "./api-token-format.js";
import type { AdminBotAuthResponse, AdminBotAuthStore, AdminBotMemberPrincipal } from "./auth.js";

/**
 * Where the Control UI asks the member to approve a CLI login: `/device`, which is My Profile with
 * the code box open (My Profile already sends a signed-out visitor through sign-in and back). The
 * path carries no code: the member types the code from their own terminal, and only that code
 * finds and approves the request (RFC 8628 without a "complete" link). A link someone else sent
 * approves nothing. The CLI prints this link even with --no-browser, so it must open the box by
 * itself; a bare `/profile` did not, and members found no place to type the code.
 */
export const ADMINBOT_CLI_LOGIN_PATH = ADMINBOT_CLI_DEVICE_PATH;

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
// Coarser than the token stamp: the member row is the roster's payload, so writing it on every
// CLI burst would churn the row that every overview read parses. Ten minutes is far finer than
// any reader needs (the dormant sweep thinks in days).
const MEMBER_CLI_STAMP_INTERVAL_MS = 10 * 60 * 1000;
const SEEN_IPS_MAX = 50;
// Unknown user codes, per member: the browser session is already signed in, so this only slows
// somebody guessing at codes from a session they have taken over.
const FAILURE_LIMIT = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
// Anonymous `adminbot login` starts, per IP. The whole lab can sit behind one campus NAT address,
// so this is set for a room full of people signing in after the same nudge, not for one laptop:
// at 10, one person retrying could lock everyone on the network out. A request lives as long as
// the window, so this is also the most pending requests one address can hold.
export const DEVICE_STARTS_PER_IP = 60;
const DEVICE_START_WINDOW_MS = 10 * 60 * 1000;

type Place = { city?: string; country?: string };

export type AdminBotApiTokenStore = Pick<
  AdminBotAuthStore,
  | "getApiToken"
  | "getApiTokenByHash"
  | "getLabMember"
  | "listApiTokensForMember"
  | "patchLabMemberAuthFields"
  | "recordAudit"
  | "revokeApiToken"
  | "revokeApiTokensForMember"
  | "saveApiToken"
  | "touchApiToken"
>;

export type AdminBotApiTokenServiceOptions = {
  store: AdminBotApiTokenStore;
  /** ADMINBOT_API_TOKEN_LEVELS as given; see apiTokenLevels. */
  levels?: string;
  geolocateIp?: (ip: string) => Promise<Place | undefined>;
  /**
   * Fired (not awaited) the first time a token is used from an address it has not been used from.
   * Unwired by default: an email alert is a new outbound message and needs the owner's sign-off.
   */
  onApiTokenNewIp?: (event: {
    member_id: string;
    token_id: string;
    token_name: string;
    ip: string;
    place?: string;
  }) => void;
  /** The Control UI origin the CLI sends people to for approval; see resolveAdminBotControlUiUrl. */
  controlUiUrl: string;
  deviceLogins?: DeviceLoginStore;
  rateLimiter?: ApiTokenRateLimiter;
  warn?: (message: string) => void;
  now?: () => Date;
};

/** A token as its owner sees it: never the hash, never the secret. */
export type AdminBotApiTokenView = {
  id: string;
  name: string;
  hint: string;
  token_role?: "power_user";
  /** GET and HEAD only; see AdminBotApiToken.scopes. */
  read_only?: true;
  created_at: string;
  expires_at: string;
  created_ip?: string;
  last_used_at?: string;
  last_used_ip?: string;
  last_used_place?: string;
  ip_count: number;
  revoked_at?: string;
  revoked_reason?: string;
  /** True for the token this request was made with. */
  current?: boolean;
};

export type AdminBotApiTokenResolution =
  | { ok: true; principal: AdminBotMemberPrincipal }
  | { ok: false; status: 401 }
  | { ok: false; status: 429; retry_after_seconds: number };

export type AdminBotDeviceLoginStart = {
  token_role?: "power_user";
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
};

export type AdminBotDeviceLoginPoll =
  | { status: "authorization_pending" | "slow_down" | "access_denied" | "expired_token" }
  | {
      status: "approved";
      token: string;
      api_token: AdminBotApiTokenView;
      member: { id: string; name: string };
    };

/**
 * True when a token may not touch credentials: change a password or sign-in email, view as
 * someone, or mint another token. Every token otherwise has its owner's website rights; these
 * stay behind a browser sign-in for everyone but a maintainer, who can do them from the CLI too.
 */
export function adminBotIsRestrictedToken(principal: AdminBotMemberPrincipal): boolean {
  const token = principal.apiToken;
  return Boolean(
    token &&
    (token.role || token.readOnly || !adminBotIsMaintainer(principal.member.privilege_level)),
  );
}

/** The one scope a read-only token carries. */
export const API_TOKEN_READ_ONLY_SCOPE = "read_only";

/**
 * The methods a read-only token may send. GET and HEAD only: a few routes that merely read are
 * POSTs (the guidebook question, the `*-preview` dry runs), and letting POST through by route
 * would make "read-only" a list someone has to keep right, not a property of the method.
 */
export function apiTokenMethodAllowed(principal: AdminBotMemberPrincipal, method: string): boolean {
  return !principal.apiToken?.readOnly || method === "GET" || method === "HEAD";
}

export class AdminBotApiTokenService {
  private readonly store: AdminBotApiTokenStore;
  private readonly levels: Set<AdminBotPrivilegeLevel>;
  private readonly powerUserLimiter = new ApiTokenRateLimiter(30);
  private readonly geolocateIp?: AdminBotApiTokenServiceOptions["geolocateIp"];
  private readonly onApiTokenNewIp?: AdminBotApiTokenServiceOptions["onApiTokenNewIp"];
  private readonly controlUiUrl: string;
  private readonly deviceLogins: DeviceLoginStore;
  private readonly rateLimiter: ApiTokenRateLimiter;
  private readonly warn: (message: string) => void;
  private readonly now: () => Date;
  private readonly failures = new Map<string, number[]>();
  // Token+address pairs whose new-IP bookkeeping is in progress, so a burst of requests from a new
  // address writes one audit line rather than one per request.
  private readonly newIpInFlight = new Set<string>();

  constructor(options: AdminBotApiTokenServiceOptions) {
    this.store = options.store;
    this.levels = apiTokenLevels(options.levels);
    this.geolocateIp = options.geolocateIp;
    this.onApiTokenNewIp = options.onApiTokenNewIp;
    this.controlUiUrl = options.controlUiUrl.replace(/\/+$/u, "");
    this.now = options.now ?? (() => new Date());
    this.deviceLogins = options.deviceLogins ?? new MemoryDeviceLoginStore(this.now);
    this.rateLimiter = options.rateLimiter ?? new ApiTokenRateLimiter();
    this.warn = options.warn ?? ((message: string) => console.warn(message));
  }

  /** Whether this member could hold a token at all; the UI uses it to show or hide the section. */
  allowedFor(principal: AdminBotMemberPrincipal): boolean {
    return this.eligible(principal.member);
  }

  // `cli_role` no longer gates anything: every member whose level may hold a token can sign the
  // CLI in, and every token has its owner's website rights (authorizePersonalTokenRequest). The
  // field stays readable, and an already-enrolled member keeps getting the fixed-lifetime pilot
  // token format, which an older server refuses rather than reading as a wildcard.
  /**
   * Who may hold a token: the deployment's levels, and never alumni, trial members or external
   * collaborators, whatever ADMINBOT_API_TOKEN_LEVELS says. Checked at login, minting and on
   * every request.
   */
  private eligible(member: AdminBotMemberPrincipal["member"]): boolean {
    return (
      apiTokensAllowed(member, this.levels) &&
      !adminBotIsAlumniMember(member) &&
      (member.privilege_level === "member" || adminBotIsAdminOrAbove(member.privilege_level))
    );
  }

  private prefersPilotFormat(member: AdminBotMemberPrincipal["member"]): boolean {
    return member.cli_role === "power_user";
  }

  // ---- Resolving a request ------------------------------------------------------------------

  /**
   * The member a bearer token acts as, or why not. Checked on every request, in this order: the
   * token exists and is live, it has not sat idle past the limit, its owner still exists and may
   * still hold tokens, and it is under its rate limit. A demoted owner is refused rather than
   * revoked, so restoring their level restores their tokens.
   */
  async resolve(raw: string, remoteIp: string | undefined): Promise<AdminBotApiTokenResolution> {
    if (!isApiTokenShaped(raw)) {
      return { ok: false, status: 401 };
    }
    const token = await this.store.getApiTokenByHash(hashApiToken(raw));
    const now = this.now();
    const nowIso = now.toISOString();
    if (!token || token.revoked_at || token.expires_at <= nowIso) {
      return { ok: false, status: 401 };
    }
    const lastUse = Date.parse(token.last_used_at ?? token.created_at);
    if (now.getTime() - lastUse > API_TOKEN_IDLE_REVOKE_MS) {
      if (await this.store.revokeApiToken(token.id, nowIso, "idle")) {
        await this.audit("auth.api_token.revoked", token.member_id, {
          token_id: token.id,
          name: token.name,
          reason: "idle",
        });
      }
      return { ok: false, status: 401 };
    }
    const member = await this.store.getLabMember(token.member_id);
    const powerUser = token.scopes.length === 1 && token.scopes[0] === "power_user";
    const wildcard = token.scopes.length === 1 && token.scopes[0] === "*";
    const readOnly = token.scopes.length === 1 && token.scopes[0] === API_TOKEN_READ_ONLY_SCOPE;
    if (
      !member ||
      powerUser !== isPowerUserToken(raw) ||
      !(powerUser || wildcard || readOnly) ||
      !this.eligible(member)
    ) {
      return { ok: false, status: 401 };
    }
    // Every machine belonging to a pilot shares one budget.
    const wait = powerUser
      ? this.powerUserLimiter.take(member.id, now.getTime())
      : this.rateLimiter.take(token.id, now.getTime());
    if (wait > 0) {
      return { ok: false, status: 429, retry_after_seconds: wait };
    }
    await this.noteUse(token, remoteIp, now);
    await this.noteMemberCliUse(member, now);
    return {
      ok: true,
      principal: {
        kind: "member",
        member,
        session: {
          token_hash: token.token_hash,
          member_id: token.member_id,
          created_at: token.created_at,
          expires_at: token.expires_at,
          last_seen_at: nowIso,
        },
        apiToken: {
          id: token.id,
          name: token.name,
          // No role: every token, of either format, does what its owner's browser session does.
          // The routes' own checks for the owner's level apply exactly as on the website. A
          // read-only token additionally sends nothing but GET and HEAD.
          ...(readOnly ? { readOnly: true as const } : {}),
        },
      },
    };
  }

  /**
   * Stamp the member's `last_cli_at`, so terminal use counts as being here. The session path has
   * `noteAccountUse` for this; a token request never reaches it, which is why a CLI-only member
   * used to read as dormant forever. A failed write is swallowed: presence is a hint for the
   * sweep, and a request must never fail because the hint could not be recorded.
   */
  private async noteMemberCliUse(member: AdminBotLabMember, now: Date): Promise<void> {
    const last = member.last_cli_at ? Date.parse(member.last_cli_at) : Number.NaN;
    if (Number.isFinite(last) && now.getTime() - last < MEMBER_CLI_STAMP_INTERVAL_MS) {
      return;
    }
    try {
      await this.store.patchLabMemberAuthFields(member.id, { last_cli_at: now.toISOString() });
    } catch {
      // See above: never fail the request over a presence stamp.
    }
  }

  private async noteUse(token: AdminBotApiToken, ip: string | undefined, now: Date): Promise<void> {
    const nowIso = now.toISOString();
    const newIp = Boolean(ip) && !token.seen_ips.includes(ip!);
    const stale =
      !token.last_used_at || Date.parse(token.last_used_at) <= now.getTime() - TOUCH_INTERVAL_MS;
    if (!newIp && !stale && (!ip || token.last_used_ip === ip)) {
      return;
    }
    const seen = ip ? [ip, ...token.seen_ips.filter((s) => s !== ip)] : token.seen_ips;
    await this.store.touchApiToken(token.id, {
      last_used_at: nowIso,
      ...(ip ? { last_used_ip: ip } : {}),
      ...(token.last_used_place && !newIp ? { last_used_place: token.last_used_place } : {}),
      seen_ips: seen.slice(0, SEEN_IPS_MAX),
    });
    if (!newIp || !ip) {
      return;
    }
    const key = `${token.id}|${ip}`;
    if (this.newIpInFlight.has(key)) {
      return;
    }
    this.newIpInFlight.add(key);
    // Fire-and-forget: the request never waits on a geolocation lookup or an audit write.
    void (async () => {
      try {
        const place = placeLabel(await this.geolocateIp?.(ip).catch(() => undefined));
        if (place) {
          await this.store.touchApiToken(token.id, {
            last_used_at: nowIso,
            last_used_ip: ip,
            last_used_place: place,
            seen_ips: seen.slice(0, SEEN_IPS_MAX),
          });
        }
        // The token's first ever use is its creation address or the CLI's; still worth a line, but
        // the hook is for an address that differs from one already seen.
        await this.audit("auth.api_token.new_ip", token.member_id, {
          token_id: token.id,
          name: token.name,
          ip,
          ...(place ? { place } : {}),
          first_use: token.seen_ips.length === 0,
        });
        if (token.seen_ips.length > 0) {
          this.onApiTokenNewIp?.({
            member_id: token.member_id,
            token_id: token.id,
            token_name: token.name,
            ip,
            ...(place ? { place } : {}),
          });
        }
      } catch (error) {
        this.warn(`api token new-ip bookkeeping failed: ${errorMessage(error)}`);
      } finally {
        this.newIpInFlight.delete(key);
      }
    })();
  }

  // ---- Managing one's own tokens ------------------------------------------------------------

  async list(principal: AdminBotMemberPrincipal): Promise<AdminBotApiTokenView[]> {
    // Revoked and expired rows stay in the store for the audit trail, but listing them made a
    // revoked token look alive on My Profile and in `adminbot auth tokens list`.
    const nowIso = this.now().toISOString();
    const tokens = await this.store.listApiTokensForMember(principal.member.id);
    return tokens
      .filter((token) => !token.revoked_at && token.expires_at > nowIso)
      .map((token) => toView(token, principal.apiToken?.id));
  }

  /**
   * A token made directly from My Profile or by `adminbot auth tokens create`, for a CI job or a
   * machine without a browser. Being signed in is enough, as with gh and Modal: no password.
   *
   * `read_only: true` makes a token that can read everything its owner can and change nothing,
   * for a script or a developer's tool that only needs data. It is never the pilot format: that
   * one exists to fence writes, which a read-only token cannot make at all.
   */
  async create(
    principal: AdminBotMemberPrincipal,
    input: { name: unknown; expires_in_days?: unknown; read_only?: unknown; remoteIp?: string },
  ): Promise<AdminBotAuthResponse<{ token: string; api_token: AdminBotApiTokenView }>> {
    const refused = this.refuseMinting(principal);
    if (refused) {
      return refused;
    }
    const name = cleanApiTokenName(input.name);
    if (!name) {
      return fail(400, "a token needs a name, e.g. the machine or agent that will use it");
    }
    if (input.read_only !== undefined && typeof input.read_only !== "boolean") {
      return fail(400, "read_only must be true or false");
    }
    const { secret, token } = await this.mint(principal.member, name, input.expires_in_days, {
      ...(input.remoteIp ? { ip: input.remoteIp } : {}),
      via: principal.apiToken ? "api_token" : "profile",
      ...(input.read_only ? { readOnly: true } : {}),
    });
    return { ok: true, status: 201, payload: { token: secret, api_token: toView(token) } };
  }

  async revoke(
    principal: AdminBotMemberPrincipal,
    tokenId: string,
  ): Promise<AdminBotAuthResponse<{ revoked: true }>> {
    if (principal.impersonator) {
      return fail(403, "stop viewing as this member before changing their tokens");
    }
    // The route passes any path segment; only something shaped like an id reaches the store.
    const token = /^tok_[0-9a-f]{20}$/u.test(tokenId)
      ? await this.store.getApiToken(tokenId)
      : undefined;
    // Somebody else's token reads as missing, so ids cannot be probed.
    if (!token || token.member_id !== principal.member.id) {
      return fail(404, "no such token");
    }
    const at = this.now().toISOString();
    if (await this.store.revokeApiToken(token.id, at, "revoked_by_owner")) {
      await this.audit("auth.api_token.revoked", principal.member.id, {
        token_id: token.id,
        name: token.name,
        reason: "revoked_by_owner",
      });
    }
    return { ok: true, status: 200, payload: { revoked: true } };
  }

  /** Allowed with a token, so an agent that suspects a leak can pull every credential at once. */
  async revokeAll(
    principal: AdminBotMemberPrincipal,
  ): Promise<AdminBotAuthResponse<{ revoked: number }>> {
    if (principal.impersonator) {
      return fail(403, "stop viewing as this member before changing their tokens");
    }
    const revoked = await this.store.revokeApiTokensForMember(
      principal.member.id,
      this.now().toISOString(),
      "revoked_all_by_owner",
    );
    await this.audit("auth.api_token.revoked_all", principal.member.id, { revoked });
    return { ok: true, status: 200, payload: { revoked } };
  }

  // ---- `adminbot login`: browser approval ---------------------------------------------------

  /** Anonymous: the CLI has no credential yet. Rate-limited per address. */
  async startDeviceLogin(input: {
    name: unknown;
    token_role?: unknown;
    expires_in_days?: unknown;
    remoteIp?: string;
  }): Promise<AdminBotAuthResponse<AdminBotDeviceLoginStart>> {
    const name = cleanApiTokenName(input.name);
    if (!name) {
      return fail(400, "a token needs a name, e.g. the machine or agent that will use it");
    }
    if (input.token_role !== undefined && input.token_role !== "power_user") {
      return fail(400, "unknown CLI token role");
    }
    const ipKey = `device-start:${input.remoteIp ?? "unknown"}`;
    const nowMs = this.now().getTime();
    const recent = this.recent(ipKey, nowMs, DEVICE_START_WINDOW_MS);
    if (recent.length >= DEVICE_STARTS_PER_IP) {
      return {
        ok: false,
        status: 429,
        error: { message: "too many sign-in requests from this address; try again later" },
        retry_after_seconds: Math.ceil((recent[0]! + DEVICE_START_WINDOW_MS - nowMs) / 1000),
      };
    }
    this.failures.set(ipKey, [...recent, nowMs]);
    const deviceCode = newDeviceCode();
    const created = this.now();
    let userCode = newUserCode();
    const days = clampApiTokenDays(input.expires_in_days);
    const login = (code: string): DeviceLogin => ({
      device_code_hash: hashDeviceCode(deviceCode),
      power_user: input.token_role === "power_user",
      user_code: code,
      name,
      ...(days ? { expires_in_days: days } : {}),
      ...(input.remoteIp ? { requested_ip: input.remoteIp } : {}),
      created_at: created.toISOString(),
      expires_at: new Date(created.getTime() + DEVICE_LOGIN_TTL_MS).toISOString(),
      status: "pending",
    });
    // A user-code collision is ~1 in 10^10; one retry with a fresh code is plenty.
    if (!this.deviceLogins.add(login(userCode))) {
      userCode = newUserCode();
      if (!this.deviceLogins.add(login(userCode))) {
        return fail(503, "too many sign-ins are waiting for approval; try again in a few minutes");
      }
    }
    await this.audit("auth.api_token.cli_login_started", undefined, {
      name,
      ...(input.remoteIp ? { ip: input.remoteIp } : {}),
    });
    const shown = formatUserCode(userCode);
    const base = `${this.controlUiUrl}${ADMINBOT_CLI_LOGIN_PATH}`;
    return {
      ok: true,
      status: 200,
      payload: {
        device_code: deviceCode,
        ...(input.token_role === "power_user" ? { token_role: "power_user" as const } : {}),
        user_code: shown,
        verification_uri: base,
        // No code in the link: see ADMINBOT_CLI_LOGIN_PATH.
        verification_uri_complete: base,
        expires_in: DEVICE_LOGIN_TTL_MS / 1000,
        interval: DEVICE_LOGIN_POLL_SECONDS,
      },
    };
  }

  /** What the approval page shows, so the member can check the code and name before approving. */
  async describeDeviceLogin(
    principal: AdminBotMemberPrincipal,
    rawCode: unknown,
  ): Promise<
    AdminBotAuthResponse<{
      user_code: string;
      name: string;
      token_role?: "power_user";
      web_role?: "admin" | "member";
      /** Absent: no fixed expiry. */
      expires_in_days?: number;
      requested_ip?: string;
      created_at: string;
      expires_at: string;
    }>
  > {
    const refused = this.refuseMinting(principal);
    if (refused) {
      return refused;
    }
    const found = this.pendingLogin(principal.member.id, rawCode);
    if (!found.ok) {
      return found;
    }
    const login = found.payload;
    const pilot = login.power_user || this.prefersPilotFormat(principal.member);
    return {
      ok: true,
      status: 200,
      payload: {
        user_code: formatUserCode(login.user_code),
        name: login.name,
        web_role: adminBotIsAdminOrAbove(principal.member.privilege_level)
          ? ("admin" as const)
          : ("member" as const),
        ...(pilot
          ? {
              token_role: "power_user" as const,
              expires_in_days: Math.min(login.expires_in_days ?? 30, 30),
            }
          : login.expires_in_days
            ? { expires_in_days: login.expires_in_days }
            : {}),
        ...(login.requested_ip ? { requested_ip: login.requested_ip } : {}),
        created_at: login.created_at,
        expires_at: login.expires_at,
      },
    };
  }

  /**
   * Approval in a signed-in browser, like `gh auth login`, with no password prompt. The code is the
   * only key: the link carries none, so the member has to type the one their terminal shows.
   */
  async approveDeviceLogin(
    principal: AdminBotMemberPrincipal,
    input: { user_code: unknown },
  ): Promise<AdminBotAuthResponse<{ approved: true }>> {
    const refused = this.refuseMinting(principal);
    if (refused) {
      return refused;
    }
    const found = this.pendingLogin(principal.member.id, input.user_code);
    if (!found.ok) {
      return found;
    }
    const powerUser = found.payload.power_user || this.prefersPilotFormat(principal.member);
    // Who approved, and the address that asked: if the approval was a mistake, this is the trail.
    // Written before the login flips to approved, so a failed audit write cannot leave a token
    // ready to mint with no record of who allowed it. The request is reserved first (synchronously,
    // before the await), so a second approver with the same code finds nothing pending.
    found.payload.status = "approving";
    try {
      await this.audit("auth.api_token.cli_login_approved", principal.member.id, {
        name: found.payload.name,
        power_user: powerUser,
        ...(found.payload.requested_ip ? { ip: found.payload.requested_ip } : {}),
      });
    } catch (error) {
      found.payload.status = "pending";
      throw error;
    }
    found.payload.status = "approved";
    found.payload.member_id = principal.member.id;
    found.payload.power_user = powerUser;
    return { ok: true, status: 200, payload: { approved: true } };
  }

  async denyDeviceLogin(
    principal: AdminBotMemberPrincipal,
    rawCode: unknown,
  ): Promise<AdminBotAuthResponse<{ denied: true }>> {
    const found = this.pendingLogin(principal.member.id, rawCode);
    if (!found.ok) {
      return found;
    }
    found.payload.status = "denied";
    await this.audit("auth.api_token.cli_login_denied", principal.member.id, {
      name: found.payload.name,
      ...(found.payload.requested_ip ? { ip: found.payload.requested_ip } : {}),
    });
    return { ok: true, status: 200, payload: { denied: true } };
  }

  /**
   * The CLI asking whether its request was approved. The token is minted here, on the first poll
   * after approval, and the request is then forgotten: the secret exists once, in this response.
   */
  async pollDeviceLogin(
    deviceCode: unknown,
  ): Promise<AdminBotAuthResponse<AdminBotDeviceLoginPoll>> {
    if (typeof deviceCode !== "string" || !deviceCode) {
      return fail(400, "device_code is required");
    }
    const hash = hashDeviceCode(deviceCode);
    const login = this.deviceLogins.byDeviceCodeHash(hash);
    const ok = (
      payload: AdminBotDeviceLoginPoll,
    ): AdminBotAuthResponse<AdminBotDeviceLoginPoll> => ({
      ok: true,
      status: 200,
      payload,
    });
    if (!login) {
      return ok({ status: "expired_token" });
    }
    if (login.status === "denied") {
      this.deviceLogins.remove(hash);
      return ok({ status: "access_denied" });
    }
    if (login.status === "pending" || login.status === "approving") {
      const nowMs = this.now().getTime();
      const tooSoon =
        login.last_polled_ms !== undefined &&
        nowMs - login.last_polled_ms < (DEVICE_LOGIN_POLL_SECONDS * 1000) / 2;
      login.last_polled_ms = nowMs;
      return ok({ status: tooSoon ? "slow_down" : "authorization_pending" });
    }
    this.deviceLogins.remove(hash);
    const member = login.member_id ? await this.store.getLabMember(login.member_id) : undefined;
    // Demoted or removed between approving and collecting: the approval no longer stands.
    if (!member || !this.eligible(member)) {
      return ok({ status: "access_denied" });
    }
    const { secret, token } = await this.mint(member, login.name, login.expires_in_days, {
      ...(login.requested_ip ? { ip: login.requested_ip } : {}),
      via: "cli_login",
      pilot: login.power_user,
    });
    return ok({
      status: "approved",
      token: secret,
      api_token: toView(token),
      member: { id: member.id, name: member.name },
    });
  }

  // ---- Internals ----------------------------------------------------------------------------

  /** Why this principal may not mint a token (or approve a sign-in that mints one), if it may not. */
  private refuseMinting(
    principal: AdminBotMemberPrincipal,
  ): AdminBotAuthResponse<never> | undefined {
    if (principal.impersonator) {
      return fail(403, "stop viewing as this member before creating tokens");
    }
    if (adminBotIsRestrictedToken(principal) || !this.allowedFor(principal)) {
      return fail(403, "API tokens are not available for your account");
    }
    return undefined;
  }

  private pendingLogin(memberId: string, rawCode: unknown): AdminBotAuthResponse<DeviceLogin> {
    const limited = this.failureLimited(memberId);
    if (limited) {
      return limited;
    }
    const code = normalizeUserCode(rawCode);
    const login = code ? this.deviceLogins.byUserCode(code) : undefined;
    if (!login || login.status !== "pending") {
      this.noteFailure(memberId);
      return fail(404, "that code is unknown or has expired; run adminbot login again");
    }
    return { ok: true, status: 200, payload: login };
  }

  private async mint(
    member: AdminBotMemberPrincipal["member"],
    name: string,
    days: unknown,
    origin: {
      ip?: string;
      via: "profile" | "api_token" | "cli_login";
      pilot?: boolean;
      readOnly?: boolean;
    },
  ): Promise<{ secret: string; token: AdminBotApiToken }> {
    const created = this.now();
    const memberId = member.id;
    const powerUser = !origin.readOnly && (origin.pilot ?? this.prefersPilotFormat(member));
    const secret = mintApiTokenSecret(powerUser);
    const requestedDays = clampApiTokenDays(days);
    const fixedDays = powerUser ? Math.min(requestedDays ?? 30, 30) : requestedDays;
    const token: AdminBotApiToken = {
      id: newApiTokenId(),
      token_hash: hashApiToken(secret),
      member_id: memberId,
      name,
      hint: apiTokenHint(secret),
      scopes: [powerUser ? "power_user" : origin.readOnly ? API_TOKEN_READ_ONLY_SCOPE : "*"],
      created_at: created.toISOString(),
      expires_at: fixedDays
        ? new Date(created.getTime() + fixedDays * 24 * 60 * 60 * 1000).toISOString()
        : API_TOKEN_NO_EXPIRY,
      ...(origin.ip ? { created_ip: origin.ip } : {}),
      seen_ips: [],
    };
    await this.store.saveApiToken(token);
    await this.audit("auth.api_token.created", memberId, {
      token_id: token.id,
      name,
      expires_at: token.expires_at,
      via: origin.via,
      scopes: token.scopes,
      ...(origin.ip ? { ip: origin.ip } : {}),
    });
    return { secret, token };
  }

  private failureLimited(memberId: string): AdminBotAuthResponse<never> | undefined {
    const nowMs = this.now().getTime();
    const recent = this.recent(`member:${memberId}`, nowMs, FAILURE_WINDOW_MS);
    if (recent.length < FAILURE_LIMIT) {
      return undefined;
    }
    return {
      ok: false,
      status: 429,
      error: { message: "too many failed attempts; try again later" },
      retry_after_seconds: Math.ceil((recent[0]! + FAILURE_WINDOW_MS - nowMs) / 1000),
    };
  }

  private noteFailure(memberId: string): void {
    const key = `member:${memberId}`;
    const nowMs = this.now().getTime();
    this.failures.set(key, [...this.recent(key, nowMs, FAILURE_WINDOW_MS), nowMs]);
  }

  private recent(key: string, nowMs: number, windowMs: number): number[] {
    const kept = (this.failures.get(key) ?? []).filter((at) => at > nowMs - windowMs);
    if (kept.length) {
      this.failures.set(key, kept);
    } else {
      this.failures.delete(key);
    }
    return kept;
  }

  private async audit(
    type: AdminBotAuditEvent["type"],
    actor: string | undefined,
    details: Record<string, unknown>,
  ): Promise<void> {
    await this.store.recordAudit({
      id: `aud_${randomUUID()}`,
      timestamp: this.now().toISOString(),
      type,
      ...(actor ? { actor } : {}),
      details,
    });
  }
}

function toView(token: AdminBotApiToken, currentId?: string): AdminBotApiTokenView {
  return {
    id: token.id,
    name: token.name,
    hint: token.hint,
    ...(token.scopes[0] === "power_user" ? { token_role: "power_user" as const } : {}),
    ...(token.scopes[0] === API_TOKEN_READ_ONLY_SCOPE ? { read_only: true as const } : {}),
    created_at: token.created_at,
    expires_at: token.expires_at,
    ...(token.created_ip ? { created_ip: token.created_ip } : {}),
    ...(token.last_used_at ? { last_used_at: token.last_used_at } : {}),
    ...(token.last_used_ip ? { last_used_ip: token.last_used_ip } : {}),
    ...(token.last_used_place ? { last_used_place: token.last_used_place } : {}),
    ip_count: token.seen_ips.length,
    ...(token.revoked_at ? { revoked_at: token.revoked_at } : {}),
    ...(token.revoked_reason ? { revoked_reason: token.revoked_reason } : {}),
    ...(currentId && currentId === token.id ? { current: true } : {}),
  };
}

function placeLabel(place: Place | undefined): string | undefined {
  const parts = [place?.city, place?.country].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(", ") : undefined;
}

function fail(status: number, message: string): AdminBotAuthResponse<never> {
  return { ok: false, status, error: { message } };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
