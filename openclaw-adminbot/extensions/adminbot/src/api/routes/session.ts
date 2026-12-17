// Who is calling: the session cookie and its attributes, the bearer token, and the principal a
// request resolves to. The /auth/ routes in auth.ts set and clear what this module reads.
//
// Cut from server.ts.

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { adminBotIsAdminOrAbove } from "../../contracts/actions.js";
import { isApiTokenShaped } from "../../workflows/identity/api-token-format.js";
import {
  adminBotIsRestrictedToken,
  apiTokenMethodAllowed,
} from "../../workflows/identity/api-tokens.js";
import type {
  AdminBotAuthResponse,
  AdminBotMemberPrincipal,
} from "../../workflows/identity/auth.js";
import { sendJson } from "../server.http.js";
import type { AdminBotRouteContext, AdminBotPrincipal } from "./context.js";
import { deviceClock, remoteIp } from "./origin.js";
import { contractOperation, pilotOperation } from "./pilot-access.js";
import { noteUsagePrincipal } from "./usage.js";

export const SESSION_COOKIE = "adminbot_session";

export const SESSION_COOKIE_MAX_AGE_SECONDS = 604800;

// `Secure` whenever the request arrived over TLS -- see requestIsSecure. It used to be omitted
// unconditionally, on the grounds that the service is reached over loopback plain HTTP; that is
// true of the cron wrappers, and false of every browser that reaches it through the public proxy,
// which is where a session cookie is actually issued. HttpOnly and SameSite=Lax are unconditional.
export function sessionCookieAttributes(secure: boolean): string {
  return `HttpOnly; SameSite=Lax; Path=/${secure ? "; Secure" : ""}`;
}

export function setSessionCookie(res: ServerResponse, token: string, secure: boolean): void {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; ${sessionCookieAttributes(secure)}; Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`,
  );
}

// Same attributes as the cookie being cleared: a browser only replaces a cookie when the pair
// matches, so a logout that forgot Secure would leave the real cookie in place.
export function clearSessionCookie(res: ServerResponse, secure: boolean): void {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; ${sessionCookieAttributes(secure)}; Max-Age=0`);
}

// Behind a reverse proxy (Render, Fly, etc.), req.socket.remoteAddress is the proxy's own
// address, not the real caller's — the actual IP only shows up in X-Forwarded-For, which the
// proxy sets and the app must not trust unless it knows every request actually passes through
// that proxy (otherwise a direct caller could hand-write the header to spoof it).
/**
 * Whether this request reached us over TLS, and so whether its session cookie may be `Secure`.
 *
 * Decided per request rather than once at startup because both are true of the same deployment:
 * the service is reached over loopback plain HTTP by the cron wrappers and the verify commands,
 * and over HTTPS by real browsers through the public proxy (ADMINBOT_PUBLIC_URL). A cookie marked
 * `Secure` on the loopback path would never come back, and one left unmarked on the public path
 * travels in the clear the first time anything addresses that host over http://.
 *
 * `x-forwarded-proto` only when the proxy is trusted, exactly as remoteIp treats x-forwarded-for:
 * an untrusted client could otherwise set it, though here the lie is self-harming (it only adds a
 * restriction to the attacker's own cookie).
 */
export function requestIsSecure(req: IncomingMessage, trustProxyHeaders: boolean): boolean {
  if (trustProxyHeaders) {
    const header = req.headers["x-forwarded-proto"];
    const first = (Array.isArray(header) ? header[0] : header)?.split(",")[0]?.trim();
    if (first) {
      return first.toLowerCase() === "https";
    }
  }
  return Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

export function sendAuthResult<T>(
  res: ServerResponse,
  result: AdminBotAuthResponse<T>,
  secure: boolean,
): void {
  if (result.ok) {
    if (result.sessionToken) {
      setSessionCookie(res, result.sessionToken, secure);
    }
    sendJson(res, result.status, result.payload);
    return;
  }
  const body =
    typeof result.retry_after_seconds === "number"
      ? { error: result.error, retry_after_seconds: result.retry_after_seconds }
      : { error: result.error };
  sendJson(res, result.status, body);
}

// Resolve a bearer once, including when an /auth handler asks for it again.
const tokenPrincipals = new WeakMap<IncomingMessage, AdminBotMemberPrincipal>();

/** Apply the CLI token boundary (scoped by the owner's web role) before public, auth, and normal dispatch, including future routes. */
export async function authorizePersonalTokenRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AdminBotRouteContext,
  url: URL,
): Promise<boolean> {
  const bearer = bearerToken(req);
  if (!bearer || !isApiTokenShaped(bearer)) return true;
  const principal = await resolvePrincipal(req, ctx);
  if (principal?.kind !== "member" || !principal.apiToken) {
    sendJson(res, 401, { error: { message: "API token expired, revoked or ineligible" } });
    return false;
  }
  // An unscoped token goes to the route like its owner's browser session, and the route's own
  // checks for their level decide. Only someone else's sign-in email stays on the website, except
  // for a maintainer; the /auth/ credential routes ask adminBotIsRestrictedToken themselves.
  if (!principal.apiToken.role) {
    if (
      adminBotIsRestrictedToken(principal) &&
      contractOperation(url.pathname, req.method)?.path === "/lab/members/{members_id}/email"
    ) {
      sendJson(res, 403, {
        error: { message: "Change sign-in emails on the website: a token cannot." },
      });
      return false;
    }
    return true;
  }
  const admin = adminBotIsAdminOrAbove(principal.member.privilege_level);
  const op = pilotOperation(url.pathname, req.method, admin);
  if (op) {
    if (
      !admin &&
      op.id === "post-reference-check-pdf" &&
      url.searchParams.get("checker") === "gptzero"
    ) {
      sendJson(res, 403, {
        error: { message: "The GPTZero check is a paid service: use the website." },
      });
      return false;
    }
    if (!admin && op.path.startsWith("/papers/{papers_id}")) {
      // PUT creates a new project or rechecks authorship against the stored row
      // inside upsertOwnPaper. Every other operation requires an existing paper.
      if (!(op.id === "put-papers-by-papers-id")) {
        const paper = ctx.store.getPaper(decodeURIComponent(url.pathname.split("/")[2]!));
        if (!paper || !ctx.service.memberOwnsPaper(principal.member, paper)) {
          sendJson(res, 404, { error: { message: "Project not found" } });
          return false;
        }
      }
    }
    return true;
  }
  sendJson(res, 403, {
    error: {
      message: "Outside CLI token access. Run adminbot permissions for allowed operations.",
    },
  });
  return false;
}

export async function resolvePrincipal(
  req: IncomingMessage,
  ctx: AdminBotRouteContext,
): Promise<AdminBotPrincipal | undefined> {
  const principal = await findPrincipal(req, ctx);
  // Every authenticated route, the /auth ones included, comes through here, which makes it the one
  // place usage telemetry can learn who a request was without each route telling it.
  noteUsagePrincipal(req, principal);
  return principal;
}

async function findPrincipal(
  req: IncomingMessage,
  ctx: AdminBotRouteContext,
): Promise<AdminBotPrincipal | undefined> {
  const bearer = bearerToken(req);
  if (bearer) {
    // Service-principal check first with a constant-time compare. If the env token is unset the
    // service principal is unavailable and this path fails closed.
    if (ctx.serviceToken && constantTimeEqual(bearer, ctx.serviceToken)) {
      return { kind: "service" };
    }
    // A personal API token never falls through to the session table (or the cookie below): a
    // revoked or expired one is simply unauthenticated. Bearer only, so a token cannot ride along
    // in a cookie or a link.
    if (isApiTokenShaped(bearer)) {
      const cached = tokenPrincipals.get(req);
      if (cached) return cached;
      const resolved = await ctx.apiTokens.resolve(bearer, remoteIp(req, ctx.trustProxyHeaders));
      if (resolved.ok) {
        // Here and not in each route: every authenticated request resolves its bearer through this
        // function, so a read-only token cannot reach a write that forgot to check.
        if (!apiTokenMethodAllowed(resolved.principal, req.method ?? "GET")) {
          throw new ApiTokenReadOnlyError();
        }
        tokenPrincipals.set(req, resolved.principal);
        return resolved.principal;
      }
      if (resolved.status === 429) {
        throw new ApiTokenRateLimitedError(resolved.retry_after_seconds);
      }
      return undefined;
    }
    const member = await ctx.auth.resolveSession(bearer);
    if (member) {
      // Every authenticated member request lands here, which is what makes it the place for the
      // daily IP reading. noteAccountUse is a no-op unless the member has not been read today (or
      // the address or browser zone changed), so this costs a map lookup on the hot path. The
      // service token returned above and never gets here.
      ctx.auth.noteAccountUse(member, remoteIp(req, ctx.trustProxyHeaders), deviceClock(req));
      return member;
    }
  }
  const cookie = cookieToken(req);
  if (cookie) {
    const member = await ctx.auth.resolveSession(cookie);
    if (member) {
      ctx.auth.noteAccountUse(member, remoteIp(req, ctx.trustProxyHeaders), deviceClock(req));
      return member;
    }
  }
  return undefined;
}

/**
 * Thrown by resolvePrincipal when a read-only API token sends anything but GET or HEAD. The server
 * answers it with 403 wherever principal resolution happened, like ApiTokenRateLimitedError.
 */
export class ApiTokenReadOnlyError extends Error {
  constructor() {
    super("this API token is read-only: it can send GET and HEAD requests only");
    this.name = "ApiTokenReadOnlyError";
  }
}

/**
 * Thrown by resolvePrincipal when an API token is over its per-minute limit. The server answers it
 * with 429 and Retry-After wherever principal resolution happened, so no caller has to.
 */
export class ApiTokenRateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("too many requests for this API token; slow down");
    this.name = "ApiTokenRateLimitedError";
  }
}

export function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string") {
    return undefined;
  }
  const match = /^Bearer\s+(.+)$/u.exec(header.trim());
  return match?.[1]?.trim() || undefined;
}

export function cookieToken(
  req: IncomingMessage,
  name: string = SESSION_COOKIE,
): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== "string") {
    return undefined;
  }
  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index === -1) {
      continue;
    }
    if (pair.slice(0, index).trim() === name) {
      return pair.slice(index + 1).trim() || undefined;
    }
  }
  return undefined;
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left);
  const rightBuf = Buffer.from(right);
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}
