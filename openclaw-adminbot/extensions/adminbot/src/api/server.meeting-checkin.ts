// The public meeting check-in page: `/m/<token>` (contracts/meeting-checkins.ts).
//
// Anybody holding the link may use it, so it is answered before any session is read and before
// the CORS gate -- a form posted from this very page carries this service's own Origin, which is
// not one of the Control UI origins the gate admits. Nothing here is readable cross-site: a POST
// answers with a confirmation page (no CORS headers), and the name lookup answers only lab
// members' names for a known token, which the page itself shows anyone who types.
//
// The Zoom address is never in the form page. It appears only on the confirmation a check-in
// answers with (which then forwards there), so the link cannot be skimmed for it without going
// through the form.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AdminBotMeetingCheckinLink } from "../contracts/meeting-checkins.js";
import { ADMINBOT_CHECKIN_NAME_MAX } from "../contracts/meeting-checkins.js";
import type { AdminBotService } from "../kernel/service.js";
import type { MeetingCheckinResult } from "../kernel/service.meeting-checkins.js";
import { sendJson, sendRedirect } from "./server.http.js";

export const MEETING_CHECKIN_PREFIX = "/m/";

const WINDOW_MS = 10 * 60 * 1000;
const POSTS_PER_WINDOW = 20;
const LOOKUPS_PER_WINDOW = 120;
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The check-in form. Dynamic (the error, the typed name), so it is not cached. */
export function renderMeetingCheckinPage(
  link: Pick<AdminBotMeetingCheckinLink, "id" | "topic" | "weekday" | "time" | "timezone">,
  options: { nonce: string; error?: string; name?: string },
): string {
  const action = `${MEETING_CHECKIN_PREFIX}${encodeURIComponent(link.id)}`;
  const when = `${WEEKDAYS[link.weekday] ?? ""} ${link.time} (${link.timezone})`;
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Check in: ${escapeHtml(link.topic)}</title>
<style nonce="${options.nonce}">${PAGE_STYLE}</style>
</head>
<body>
<main>
  <h1>${escapeHtml(link.topic)}</h1>
  <p class="when">${escapeHtml(when)}</p>
  ${error}
  <form method="post" action="${escapeHtml(action)}" autocomplete="off">
    <label for="name">Your name</label>
    <input id="name" name="name" list="names" required maxlength="${ADMINBOT_CHECKIN_NAME_MAX}"
      value="${escapeHtml(options.name ?? "")}" autofocus>
    <datalist id="names"></datalist>
    <button type="submit">Check in and join</button>
  </form>
  <p class="note">This records that you joined, then opens the Zoom meeting.</p>
</main>
<script nonce="${options.nonce}">
  (() => {
    const input = document.getElementById("name");
    const list = document.getElementById("names");
    let timer = 0;
    let last = "";
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2 || q === last) return;
        last = q;
        try {
          const res = await fetch(${JSON.stringify(action)} + "/names?q=" + encodeURIComponent(q));
          if (!res.ok) return;
          const body = await res.json();
          list.replaceChildren(...(body.names || []).map((name) => {
            const option = document.createElement("option");
            option.value = name;
            return option;
          }));
        } catch {}
      }, 150);
    });
  })();
</script>
</body>
</html>`;
}

const PAGE_STYLE = `
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { width: min(26rem, calc(100% - 3rem)); padding: 2rem 0; }
  h1 { font-size: 1.35rem; font-weight: 600; margin: 0 0 .25rem; }
  .when { margin: 0 0 1.75rem; opacity: .7; font-size: .9rem; }
  label { display: block; font-size: .85rem; margin-bottom: .4rem; }
  input { width: 100%; box-sizing: border-box; font: inherit; font-size: max(1rem, 16px);
    padding: .6rem 0; border: 0; border-bottom: 1px solid currentColor; background: transparent;
    color: inherit; outline: none; border-radius: 0; }
  input:focus { border-bottom-width: 2px; }
  button, .join { display: inline-block; margin-top: 1.5rem; font: inherit; font-weight: 600;
    padding: .7rem 1.5rem; border: 0; border-radius: 999px; background: #2563eb; color: #fff;
    cursor: pointer; text-decoration: none; }
  .error { color: #dc2626; font-size: .9rem; margin: 0 0 1rem; }
  .note { margin-top: 2rem; font-size: .8rem; opacity: .6; }
  .status { font-size: 1.15rem; font-weight: 600; margin: 0 0 .5rem; }
  .status.on_time { color: #16a34a; }
  .status.late { color: #d97706; }
  .detail { margin: 0 0 .5rem; line-height: 1.45; }
`;

/** "10:02", the meeting's own clock. */
function meetingClock(iso: string, timezone: string): string {
  try {
    return new Date(iso).toLocaleTimeString("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(11, 16);
  }
}

/** Seconds the confirmation stays up before forwarding: longer when there is more to read. */
export const CHECKIN_FORWARD_SECONDS = { plain: 2, note: 6 } as const;

/**
 * What a recorded check-in answers: how it counted, then on to Zoom by itself (a refresh, so it
 * works with scripts off) with a button for anyone who does not want to wait.
 */
export function renderMeetingCheckinConfirmation(
  link: Pick<AdminBotMeetingCheckinLink, "topic" | "time" | "timezone">,
  result: Extract<MeetingCheckinResult, { recorded: true }>,
  options: { nonce: string },
): string {
  const clock = meetingClock(result.checked_in_at, link.timezone);
  const counted = result.status === "on_time" ? "on time" : "late";
  const headline = result.duplicate
    ? `You're already checked in (${counted} at ${clock})`
    : `Checked in ${counted} at ${clock}`;
  const details: string[] = [];
  if (result.duplicate) {
    details.push("Your first check-in today is the one that counts. Nothing else to do.");
  } else if (result.status === "late") {
    details.push(`The meeting started at ${link.time}. You're marked late, but you're in.`);
  }
  if (!result.matched) {
    details.push(
      `We recorded you as “${result.display_name}” but couldn't match that name to a lab member, ` +
        "so an admin will match it by hand. Next time, pick your name from the suggestions.",
    );
  }
  const wait = details.length ? CHECKIN_FORWARD_SECONDS.note : CHECKIN_FORWARD_SECONDS.plain;
  const zoom = escapeHtml(result.zoom_join_url);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="${wait};url=${zoom}">
<title>Checked in: ${escapeHtml(link.topic)}</title>
<style nonce="${options.nonce}">${PAGE_STYLE}</style>
</head>
<body>
<main>
  <h1>${escapeHtml(link.topic)}</h1>
  ${result.matched ? `<p class="when">${escapeHtml(result.display_name)}</p>` : ""}
  <p class="status ${result.status}" role="status" data-status="${result.status}">${escapeHtml(headline)}</p>
  ${details.map((line) => `<p class="detail">${escapeHtml(line)}</p>`).join("\n  ")}
  <a class="join" href="${zoom}" rel="noreferrer">Join Zoom now</a>
  <p class="note">Opening Zoom in ${wait} seconds…</p>
</main>
</body>
</html>`;
}

function sendPage(res: ServerResponse, status: number, html: string, nonce: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; ` +
      "connect-src 'self'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'",
  );
  res.end(html);
}

function sendNotFound(res: ServerResponse): void {
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end("This check-in link does not exist.");
}

function sendLimited(res: ServerResponse, retryAfter: number): void {
  res.statusCode = 429;
  res.setHeader("Retry-After", String(retryAfter));
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end("Too many check-ins from this address. Please wait a few minutes.");
}

async function readFormName(req: IncomingMessage): Promise<string | undefined> {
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
      const parsed: unknown = JSON.parse(body);
      const name = (parsed as { name?: unknown } | null)?.name;
      return typeof name === "string" ? name : "";
    } catch {
      return "";
    }
  }
  return new URLSearchParams(body).get("name") ?? "";
}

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
    const result = checkins.nameSuggestions(token, url.searchParams.get("q") ?? "");
    res.setHeader("Cache-Control", "no-store");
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
  if (!match[2] && (req.method === "GET" || head)) {
    // Outside the meeting day there is nothing to record, so the link is just the Zoom link.
    if (!checkins.momentNow(link)) {
      sendRedirect(res, link.zoom_join_url);
      return true;
    }
    const nonce = randomBytes(16).toString("base64");
    sendPage(res, 200, renderMeetingCheckinPage(link, { nonce }), nonce);
    return true;
  }

  if (!match[2] && req.method === "POST") {
    const retryAfter = limiter.check(ip, "post");
    if (retryAfter) {
      sendLimited(res, retryAfter);
      return true;
    }
    const name = await readFormName(req);
    if (name === undefined) {
      res.statusCode = 413;
      res.setHeader("Cache-Control", "no-store");
      res.end("Too large.");
      return true;
    }
    const result = checkins.checkIn(token, name);
    if (!result.ok) {
      const nonce = randomBytes(16).toString("base64");
      sendPage(
        res,
        result.status,
        renderMeetingCheckinPage(link, {
          nonce,
          error: result.error.message,
          name: name.slice(0, ADMINBOT_CHECKIN_NAME_MAX),
        }),
        nonce,
      );
      return true;
    }
    if (result.payload.recorded) {
      const nonce = randomBytes(16).toString("base64");
      sendPage(res, 200, renderMeetingCheckinConfirmation(link, result.payload, { nonce }), nonce);
      return true;
    }
    // Nothing recorded (not the meeting day, or the day is full): straight on to Zoom. 303, so the
    // browser follows with a GET and a reload does not re-post the form.
    res.statusCode = 303;
    res.setHeader("Location", result.payload.zoom_join_url);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.end();
    return true;
  }

  res.statusCode = 405;
  res.setHeader("Allow", "GET, POST");
  res.end();
  return true;
}
