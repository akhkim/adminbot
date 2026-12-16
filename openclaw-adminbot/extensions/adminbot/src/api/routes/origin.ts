// Where a request comes from: the CORS allow-list, and the client address behind a proxy.
//
// Cut from server.ts. Origin checks run before anything else in routeRequest, so they own no route.

import type { IncomingMessage, ServerResponse } from "node:http";
import { usableDeviceZone } from "../../workflows/members/member-map.js";

export const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:18789",
  "http://127.0.0.1:18789",
];

/**
 * Whether `target` is a different origin from the one this request arrived on.
 *
 * Used to keep the `/` redirect from pointing at itself. The comparison is on host and protocol
 * only: behind the tunnel the request arrives as plain HTTP on 127.0.0.1 with the public host in
 * `x-forwarded-host`/`x-forwarded-proto`, so the forwarded pair is what a browser actually typed
 * and the socket is not. An unparseable target counts as foreign — the configured value is then
 * a URL this code cannot reason about, and refusing to redirect would strand the operator on the
 * console with no signal about why.
 */
export function isForeignOrigin(target: string, req: IncomingMessage): boolean {
  let targetUrl: URL;
  try {
    targetUrl = new URL(target);
  } catch {
    return true;
  }
  const forwardedHost = firstHeaderValue(req.headers["x-forwarded-host"]);
  const host = forwardedHost ?? req.headers.host;
  if (!host) {
    return true;
  }
  const forwardedProto = firstHeaderValue(req.headers["x-forwarded-proto"]);
  const proto = forwardedProto ?? "http";
  return targetUrl.host !== host || targetUrl.protocol !== `${proto}:`;
}

/** A header can arrive repeated or comma-joined; the first value is the original client's. */
export function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const first = raw?.split(",")[0]?.trim();
  return first || undefined;
}

const PREFLIGHT_MAX_AGE_SECONDS = 24 * 60 * 60;

export function isSameRequestOrigin(
  req: IncomingMessage,
  origin: string,
  trustProxyHeaders: boolean,
): boolean {
  const host = trustProxyHeaders
    ? (firstHeaderValue(req.headers["x-forwarded-host"]) ?? req.headers.host)
    : req.headers.host;
  const forwardedProto = trustProxyHeaders
    ? firstHeaderValue(req.headers["x-forwarded-proto"])
    : undefined;
  const proto =
    forwardedProto ?? ((req.socket as { encrypted?: boolean }).encrypted ? "https" : "http");
  try {
    return Boolean(host && new URL(`${proto}://${host}`).origin === origin);
  } catch {
    return false;
  }
}

export function applyCors(
  req: IncomingMessage,
  res: ServerResponse,
  allowedOrigins: Set<string>,
  // Origins already reported, so the warning fires once each rather than once per request. Held by
  // the service rather than the module so two services in one process cannot silence each other.
  refusedOrigins: Set<string>,
  trustProxyHeaders = false,
): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== "string") {
    return true;
  }
  // A page served by this service is same-origin and needs no CORS headers. The allow-list only
  // governs other sites; otherwise the service's own sign-in page can be unable to sign in.
  if (isSameRequestOrigin(req, origin, trustProxyHeaders)) {
    return true;
  }
  if (!allowedOrigins.has(origin)) {
    // A refused origin is otherwise completely silent: the service answers normally, the browser
    // discards the response for want of a header, and the page reports only that it could not
    // reach anything. Naming the rejected origin next to the allowed ones turns "it does not work"
    // into a diff — a scheme, a subdomain or a port is usually the whole story. Once per origin,
    // so a misconfigured client cannot flood the log.
    if (!refusedOrigins.has(origin)) {
      refusedOrigins.add(origin);
      console.warn(
        `[adminbot] refused cross-origin request from ${origin}; ADMINBOT_ALLOWED_ORIGINS is ${
          [...allowedOrigins].join(", ") || "(empty)"
        }`,
      );
    }
    return false;
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Idempotency-Key, Prefer, If-None-Match, X-AdminBot-Device-TZ, X-AdminBot-Device-TZ-Offset",
  );
  // A cross-origin script cannot read ETag unless it is exposed, and without it the console has
  // nothing to revalidate with.
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  // Every request from the console carries Authorization, so the browser asks permission first.
  // Without this it forgets the answer after five seconds and asks again before nearly every
  // request, which doubles the round trips of each click. Browsers cap the value themselves
  // (two hours in Chrome, a day in Firefox).
  res.setHeader("Access-Control-Max-Age", String(PREFLIGHT_MAX_AGE_SECONDS));
  return true;
}

export function parseOrigins(value: string | undefined): string[] | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

// The client address for rate limits and sign-in geolocation.
//
// Behind a proxy (ADMINBOT_TRUST_PROXY=1) the socket peer is the proxy, so the address comes from a
// header -- but only one the proxy itself wrote. A client can send its own X-Forwarded-For, and
// proxies *append* to it, so its first entry is whatever the client chose. In order:
//   1. CF-Connecting-IP: Cloudflare sets it at the edge and overwrites any copy the client sent.
//      Production reaches the service through a Cloudflare tunnel.
//   2. The right-most X-Forwarded-For entry: the address the nearest proxy saw connect to it.
// Without trusted proxy headers, both are ignored and the socket peer is used.
/**
 * The clock the member's browser reported: `X-AdminBot-Device-TZ` (an IANA zone name) and
 * `X-AdminBot-Device-TZ-Offset` (minutes east of UTC). Both optional and both untrusted -- the zone
 * is validated where it is used, and a malformed offset is dropped here.
 *
 * A zone that was sent but is unusable (UTC, Etc/*, GMT: what Firefox resistFingerprinting, Tor and
 * Brave report whatever the real clock) is dropped together with its offset, which is the same
 * fiction -- 0 -- and would otherwise be compared against the IP city as if it were a clock.
 */
export function deviceClock(
  req: IncomingMessage,
): { tz?: string; offsetMinutes?: number } | undefined {
  const tz = firstHeaderValue(req.headers["x-adminbot-device-tz"])?.trim().slice(0, 64);
  const rawOffset = firstHeaderValue(req.headers["x-adminbot-device-tz-offset"])?.trim();
  const offset = rawOffset && /^[+-]?\d{1,4}$/u.test(rawOffset) ? Number(rawOffset) : undefined;
  if (tz && !usableDeviceZone(tz)) {
    return undefined;
  }
  const offsetMinutes = offset !== undefined && Math.abs(offset) <= 14 * 60 ? offset : undefined;
  if (!tz && offsetMinutes === undefined) {
    return undefined;
  }
  return { ...(tz ? { tz } : {}), ...(offsetMinutes !== undefined ? { offsetMinutes } : {}) };
}

export function remoteIp(req: IncomingMessage, trustProxyHeaders: boolean): string | undefined {
  if (trustProxyHeaders) {
    const cloudflare = firstHeaderValue(req.headers["cf-connecting-ip"])?.trim();
    if (cloudflare) {
      return cloudflare;
    }
    const header = req.headers["x-forwarded-for"];
    const entries = (Array.isArray(header) ? header.join(",") : (header ?? ""))
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const nearest = entries.at(-1);
    if (nearest) {
      return nearest;
    }
  }
  return req.socket.remoteAddress ?? undefined;
}
