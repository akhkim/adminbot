// The public meeting check-in page: `/m/<token>` (contracts/meeting-checkins.ts).
//
// Anybody holding the link may open it, so it is answered before the normal auth gate and before
// the CORS gate -- a form posted from this very page carries this service's own Origin, which is
// not necessarily one of the Control UI origins the gate admits. Nothing here is readable
// cross-site: a POST answers with a confirmation page (no CORS headers), and name lookups require
// a member session. Only a valid session can credit a roster member.
//
// What somebody typed is shown back as typed, never as the roster has it, and a repeat check-in does
// not say when the first one was. Typed identities never credit a roster member.
//
// While check-in is open the Zoom address is not in the form page: it appears on the confirmation
// a check-in answers with (which then forwards there), so joining goes through the form. Before
// the window opens, or on a day with no meeting, the page says so and offers the Zoom button
// plainly -- nothing can be recorded then, so there is nothing to skip.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AdminBotLabMember } from "../contracts/actions.js";
import { buildCheckinSignInUrl, resolveAdminBotControlUiUrl } from "../contracts/control-ui.js";
import { ADMINBOT_CHECKIN_NAME_MAX } from "../contracts/meeting-checkins.js";
import type { AdminBotMeetingCheckinLocation } from "../contracts/meeting-checkins.js";
import type { AdminBotService } from "../kernel/service.js";
import { zoomForWindow } from "../kernel/service.meeting-checkins.js";
import { zonedClock } from "../workflows/meetings/checkin-window.js";
import {
  MEETING_CHECKIN_PREFIX,
  renderMeetingCheckinClosed,
  renderMeetingCheckinConfirmation,
  renderMeetingCheckinFull,
  renderMeetingCheckinLimited,
  renderMeetingCheckinPage,
  renderMeetingCheckinUnknown,
  type CheckinViewer,
} from "./meeting-checkin-page.js";
import {
  CHECKIN_SESSION_COOKIE,
  CHECKIN_STATE_COOKIE,
  CHECKIN_STATE_MAX_AGE_SECONDS,
  createMeetingCheckinSignin,
  isCheckinSecret,
  newCheckinSecret,
  type MeetingCheckinSignin,
} from "./meeting-checkin-signin.js";
import { isSameRequestOrigin } from "./routes/origin.js";
import { cookieToken, SESSION_COOKIE_MAX_AGE_SECONDS } from "./routes/session.js";
import { sendJson, sendRedirect } from "./server.http.js";

const WINDOW_MS = 10 * 60 * 1000;
// Per address, and a lab on campus Wi-Fi is one address (shared NAT): room for a full meeting to
// arrive at once. Behind a proxy the address is right only with ADMINBOT_TRUST_PROXY=1; without it
// everybody is the tunnel's loopback address and shares these.
const POSTS_PER_WINDOW = 60;
const LOOKUPS_PER_WINDOW = 600;
const MAX_TRACKED = 10_000;
const MAX_FORM_BYTES = 2048;

/**
 * Per-address fixed windows for the check-in page: posts and name lookups counted apart, so
 * typing a name (one lookup per keystroke or so) never uses up the check-in itself.
 *
 * `check` returns the seconds to wait, or 0.
 */
export function createMeetingCheckinLimiter(now: () => number = Date.now) {
  const windows = new Map<string, { posts: number; lookups: number; resetAt: number }>();
  return {
    check(ip: string | undefined, kind: "post" | "lookup"): number {
      const time = now();
      const address = ip ?? "unknown";
      let window = windows.get(address);
      if (!window || window.resetAt <= time) {
        if (windows.size >= MAX_TRACKED) {
          for (const [key, entry] of windows) {
            if (entry.resetAt <= time) {
              windows.delete(key);
            }
          }
          if (windows.size >= MAX_TRACKED) {
            return Math.ceil(WINDOW_MS / 1000);
          }
        }
        window = { posts: 0, lookups: 0, resetAt: time + WINDOW_MS };
        windows.set(address, window);
      }
      const used = kind === "post" ? window.posts : window.lookups;
      if (used >= (kind === "post" ? POSTS_PER_WINDOW : LOOKUPS_PER_WINDOW)) {
        return Math.max(1, Math.ceil((window.resetAt - time) / 1000));
      }
      if (kind === "post") {
        window.posts++;
      } else {
        window.lookups++;
      }
      return 0;
    },
  };
}

export type MeetingCheckinLimiter = ReturnType<typeof createMeetingCheckinLimiter>;

/** Remembers what somebody typed, on this device, for one-tap check-in next time. */
export const CHECKIN_REMEMBER_COOKIE = "adminbot_checkin";
const REMEMBER_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

function sendPage(res: ServerResponse, status: number, html: string, nonce: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  // Not "no-referrer": with that, browsers post the form with "Origin: null" and the same-origin
  // check refuses a signed-in member. Zoom still never learns the check-in address.
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; ` +
      "img-src data:; connect-src 'self'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'",
  );
  res.end(html);
}

function sendNotFound(res: ServerResponse): void {
  const nonce = randomBytes(16).toString("base64");
  sendPage(res, 404, renderMeetingCheckinUnknown({ nonce }), nonce);
}

type CheckinForm = {
  name: string;
  email: string;
  remember: boolean;
  account: boolean;
  location?: AdminBotMeetingCheckinLocation;
};

function checkinLocation(raw: Record<string, unknown>): AdminBotMeetingCheckinLocation | undefined {
  const latitude = Number(raw.latitude);
  const longitude = Number(raw.longitude);
  const accuracy = Number(raw.accuracy_m);
  if (
    raw.latitude === undefined ||
    raw.latitude === "" ||
    raw.longitude === undefined ||
    raw.longitude === "" ||
    raw.accuracy_m === undefined ||
    raw.accuracy_m === "" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(accuracy) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180 ||
    accuracy < 0 ||
    accuracy > 100_000
  ) {
    return undefined;
  }
  return { latitude, longitude, accuracy_m: accuracy };
}

async function readForm(req: IncomingMessage): Promise<CheckinForm | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_FORM_BYTES) {
      return undefined;
    }
    chunks.push(buffer);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  const type = req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "application/json") {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown> | null;
      return {
        name: typeof parsed?.name === "string" ? parsed.name : "",
        email: typeof parsed?.email === "string" ? parsed.email : "",
        remember: parsed?.remember === true,
        account: parsed?.as === "account",
        ...(parsed ? { location: checkinLocation(parsed) } : {}),
      };
    } catch {
      return { name: "", email: "", remember: false, account: false };
    }
  }
  const form = new URLSearchParams(body);
  return {
    name: form.get("name") ?? "",
    email: form.get("email") ?? "",
    remember: form.get("remember") === "1",
    account: form.get("as") === "account",
    location: checkinLocation({
      latitude: form.get("latitude") ?? undefined,
      longitude: form.get("longitude") ?? undefined,
      accuracy_m: form.get("accuracy_m") ?? undefined,
    }),
  };
}

/** The name and email this device remembered, if any. */
function rememberedTyped(req: IncomingMessage): { name: string; email?: string } | undefined {
  const cookies = req.headers.cookie;
  if (typeof cookies !== "string") {
    return undefined;
  }
  for (const pair of cookies.split(";")) {
    const index = pair.indexOf("=");
    if (index !== -1 && pair.slice(0, index).trim() === CHECKIN_REMEMBER_COOKIE) {
      try {
        const [name = "", email = ""] = decodeURIComponent(pair.slice(index + 1).trim()).split("\n");
        if (!name || name.length > ADMINBOT_CHECKIN_NAME_MAX) {
          return undefined;
        }
        return email && email.length <= ADMINBOT_CHECKIN_NAME_MAX ? { name, email } : { name };
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function rememberCookie(typed: string | null, secure: boolean): string {
  const value = typed === null ? "" : encodeURIComponent(typed);
  const age = typed === null ? 0 : REMEMBER_MAX_AGE_SECONDS;
  return `${CHECKIN_REMEMBER_COOKIE}=${value}; Max-Age=${age}; HttpOnly; SameSite=Lax; Path=${MEETING_CHECKIN_PREFIX}${secure ? "; Secure" : ""}`;
}

/** Only for this meeting's page, so signing in from two meetings at once does not collide. */
function stateCookie(meeting: string, state: string | null, secure: boolean): string {
  const age = state === null ? 0 : CHECKIN_STATE_MAX_AGE_SECONDS;
  return `${CHECKIN_STATE_COOKIE}=${state ?? ""}; Max-Age=${age}; HttpOnly; SameSite=Lax; Path=${MEETING_CHECKIN_PREFIX}${meeting}${secure ? "; Secure" : ""}`;
}

/**
 * The two ends of signing in through the Control UI (./meeting-checkin-signin.ts): leaving for it,
 * and coming back with a code. Returns whether the request was either.
 */
function serveSignIn(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  meeting: string,
  signin: MeetingCheckinSignin,
  secure: boolean,
  trustProxyHeaders: boolean,
): boolean {
  const page = `${MEETING_CHECKIN_PREFIX}${meeting}`;
  if (url.searchParams.get("signin") === "1") {
    res.setHeader("Referrer-Policy", "no-referrer");
    const controlUi = resolveAdminBotControlUiUrl();
    // No separate Control UI: the console on this host signs in and sets the cookie itself.
    if (isSameRequestOrigin(req, controlUi, trustProxyHeaders)) {
      sendRedirect(res, `/adminbot?next=${encodeURIComponent(page)}`);
      return true;
    }
    const state = newCheckinSecret();
    res.setHeader("Set-Cookie", stateCookie(meeting, state, secure));
    sendRedirect(res, buildCheckinSignInUrl({ controlUiUrl: controlUi, meeting, state }));
    return true;
  }
  const code = url.searchParams.get("code");
  if (code === null) {
    return false;
  }
  const session = isCheckinSecret(code)
    ? signin.redeem({ code, meeting, state: cookieToken(req, CHECKIN_STATE_COOKIE) })
    : undefined;
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Set-Cookie", [
    stateCookie(meeting, null, secure),
    ...(session
      ? [
          `${CHECKIN_SESSION_COOKIE}=${session}; Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax; Path=${MEETING_CHECKIN_PREFIX}${secure ? "; Secure" : ""}`,
        ]
      : []),
  ]);
  // Redirected either way, so the code leaves the address bar and history.
  sendRedirect(res, session ? page : `${page}?signin=failed`);
  return true;
}

/** Seconds from `now` until "HH:MM" today on the link's clock; negative once past. */
function secondsUntil(now: Date, opensAt: string, timezone: string): number {
  const clock = zonedClock(now, timezone);
  const [hours = 0, minutes = 0] = opensAt.split(":").map(Number);
  return (hours * 60 + minutes - clock.minutes) * 60 - now.getUTCSeconds();
}

/**
 * The session's member, when the visitor is signed in to AdminBot in this browser. Resolved by
 * the server (it owns the auth store); undefined for everyone else.
 */
export type MeetingCheckinWhoIs = (req: IncomingMessage) => Promise<AdminBotLabMember | undefined>;

/**
 * Answers `/m/<token>` and `/m/<token>/names`. Returns whether the request was one of them.
 */
export async function serveMeetingCheckin(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  service: AdminBotService,
  limiter: MeetingCheckinLimiter,
  ip: string | undefined,
  whoIs: MeetingCheckinWhoIs = async () => undefined,
  secure = false,
  trustProxyHeaders = false,
  signin: MeetingCheckinSignin = createMeetingCheckinSignin(),
): Promise<boolean> {
  if (!url.pathname.startsWith(MEETING_CHECKIN_PREFIX)) {
    return false;
  }
  // One regex for both paths, so the OpenAPI route discovery (tooling/openapi-routes.ts) can read
  // each branch's path from it.
  const match = /^\/m\/([^/]+)(\/names)?$/u.exec(url.pathname);
  if (!match) {
    sendNotFound(res);
    return true;
  }
  let token: string;
  try {
    token = decodeURIComponent(match[1]);
  } catch {
    token = "";
  }
  const checkins = service.meetingCheckins();

  if (match[2] && req.method === "GET") {
    const retryAfter = limiter.check(ip, "lookup");
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      sendJson(res, 429, { error: { message: "Too many lookups." } });
      return true;
    }
    res.setHeader("Cache-Control", "no-store");
    // A meeting URL is easy to forward. Do not let its holder enumerate the member roster.
    if (!(await whoIs(req))) {
      sendJson(res, 401, { names: [] });
      return true;
    }
    const result = checkins.nameSuggestions(token, url.searchParams.get("q") ?? "");
    sendJson(res, result.ok ? 200 : result.status, result.ok ? result.payload : { names: [] });
    return true;
  }
  if (match[2]) {
    sendNotFound(res);
    return true;
  }

  const link = checkins.linkForToken(token);
  if (!link) {
    sendNotFound(res);
    return true;
  }

  // HEAD (link unfurlers) answers like GET but is not an API operation: tested outside the `if`
  // so tooling/openapi-routes.ts lists only GET /m/{m_id} in the contract.
  const head = req.method === "HEAD";
  const closedPage = (status: number, notice?: string) => {
    const window = checkins.windowNow(link);
    if (window.state === "open") {
      return false;
    }
    const nonce = randomBytes(16).toString("base64");
    const secondsToOpen =
      window.state === "early"
        ? secondsUntil(checkins.clock(), window.opens_at, link.timezone)
        : undefined;
    sendPage(
      res,
      status,
      renderMeetingCheckinClosed(link, window, {
        nonce,
        secondsToOpen,
        notice,
        zoomJoinUrl: zoomForWindow(window, link),
      }),
      nonce,
    );
    return true;
  };

  if (!match[2] && (req.method === "GET" || head)) {
    if (serveSignIn(req, res, url, link.id, signin, secure, trustProxyHeaders)) {
      return true;
    }
    // Before the window or off the meeting day: say so, with the Zoom button, rather than
    // forwarding silently -- somebody early should know check-in is not open yet.
    if (closedPage(200)) {
      return true;
    }
    const window = checkins.windowNow(link);
    if (window.state !== "open") {
      return true;
    }
    let viewer: CheckinViewer = { kind: "none" };
    if (url.searchParams.get("as") !== "other") {
      const member = await whoIs(req);
      const typed = member ? undefined : rememberedTyped(req);
      viewer = member
        ? { kind: "account", name: member.name }
        : typed
          ? { kind: "remembered", typed: typed.name, ...(typed.email ? { email: typed.email } : {}) }
          : { kind: "none" };
    }
    const nonce = randomBytes(16).toString("base64");
    const error =
      viewer.kind === "none" && url.searchParams.get("signin") === "failed"
        ? "We couldn't bring your AdminBot sign-in here. Try Sign in again, or check in as a guest."
        : undefined;
    sendPage(res, 200, renderMeetingCheckinPage(link, window, { nonce, viewer, error }), nonce);
    return true;
  }

  if (!match[2] && req.method === "POST") {
    const retryAfter = limiter.check(ip, "post");
    if (retryAfter) {
      const nonce = randomBytes(16).toString("base64");
      const zoomJoinUrl = zoomForWindow(checkins.windowNow(link), link);
      res.setHeader("Retry-After", String(retryAfter));
      sendPage(
        res,
        429,
        renderMeetingCheckinLimited(link, { nonce, zoomJoinUrl, retryAfter }),
        nonce,
      );
      return true;
    }
    const form = await readForm(req);
    if (form === undefined) {
      res.statusCode = 413;
      res.setHeader("Cache-Control", "no-store");
      res.end("Too large.");
      return true;
    }
    if (
      form.account &&
      typeof req.headers.origin === "string" &&
      !isSameRequestOrigin(req, req.headers.origin, trustProxyHeaders)
    ) {
      res.statusCode = 403;
      res.setHeader("Cache-Control", "no-store");
      res.end("Open the meeting link directly to check in.");
      return true;
    }
    const member = form.account ? await whoIs(req) : undefined;
    if (form.account && !member) {
      const window = checkins.windowNow(link);
      if (window.state === "open") {
        const nonce = randomBytes(16).toString("base64");
        sendPage(
          res,
          401,
          renderMeetingCheckinPage(link, window, {
            nonce,
            error: "Your AdminBot sign-in has expired. Sign in again and reopen this link.",
          }),
          nonce,
        );
        return true;
      }
    }
    const result =
      !member && form.name.trim() && !form.email.trim()
        ? ({ ok: false, status: 400, error: { message: "Enter your email." } } as const)
        : checkins.checkIn(
            token,
            member
              ? { member, location: form.location }
              : { typed: form.name, email: form.email, location: form.location },
          );
    if (!result.ok) {
      const window = checkins.windowNow(link);
      if (window.state === "open") {
        const nonce = randomBytes(16).toString("base64");
        sendPage(
          res,
          result.status,
          renderMeetingCheckinPage(link, window, {
            nonce,
            error: result.error.message,
            name: form.name.slice(0, ADMINBOT_CHECKIN_NAME_MAX),
            email: form.email.slice(0, ADMINBOT_CHECKIN_NAME_MAX),
          }),
          nonce,
        );
        return true;
      }
      closedPage(result.status);
      return true;
    }
    if (result.payload.recorded) {
      if (!member && form.remember) {
        res.setHeader(
          "Set-Cookie",
          rememberCookie(`${form.name.trim()}\n${form.email.trim().toLowerCase()}`, secure),
        );
      }
      const nonce = randomBytes(16).toString("base64");
      sendPage(res, 200, renderMeetingCheckinConfirmation(link, result.payload, { nonce }), nonce);
      return true;
    }
    // Nothing recorded, and the page says so: outside the window, or past the day's cap.
    if (
      result.payload.reason === "closed" &&
      closedPage(200, "Check-in isn't open right now, so nothing was recorded.")
    ) {
      return true;
    }
    const nonce = randomBytes(16).toString("base64");
    sendPage(
      res,
      200,
      renderMeetingCheckinFull(link, { nonce, zoomJoinUrl: result.payload.zoom_join_url }),
      nonce,
    );
    return true;
  }

  res.statusCode = 405;
  res.setHeader("Allow", "GET, POST");
  res.end();
  return true;
}
