// The public meeting check-in page: `/m/<token>` (contracts/meeting-checkins.ts).
//
// Anybody holding the link may use it, so it is answered before any session is read and before
// the CORS gate -- a form posted from this very page carries this service's own Origin, which is
// not one of the Control UI origins the gate admits. Nothing here is readable cross-site: a POST
// answers with a confirmation page (no CORS headers), and the name lookup answers only lab
// members' names for a known token, which the page itself shows anyone who types.
//
// While check-in is open the Zoom address is not in the form page: it appears on the confirmation
// a check-in answers with (which then forwards there), so joining goes through the form. Before
// the window opens, or on a day with no meeting, the page says so and offers the Zoom button
// plainly -- nothing can be recorded then, so there is nothing to skip.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AdminBotLabMember } from "../contracts/actions.js";
import type {
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinNext,
  AdminBotMeetingCheckinWindow,
} from "../contracts/meeting-checkins.js";
import { ADMINBOT_CHECKIN_NAME_MAX } from "../contracts/meeting-checkins.js";
import type { AdminBotService } from "../kernel/service.js";
import { zoomForWindow, type MeetingCheckinResult } from "../kernel/service.meeting-checkins.js";
import { zonedClock } from "../workflows/meetings/checkin-window.js";
import { sendJson } from "./server.http.js";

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
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Remembers what somebody typed, on this device, for one-tap check-in next time. */
export const CHECKIN_REMEMBER_COOKIE = "adminbot_checkin";
const REMEMBER_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

type PageLink = Pick<
  AdminBotMeetingCheckinLink,
  "id" | "topic" | "weekday" | "weekdays" | "every_weeks" | "time" | "timezone" | "zoom_join_url"
>;

/** "Mondays and Thursdays", "Every other Monday". */
export function scheduleLabel(
  link: Pick<PageLink, "weekday" | "weekdays" | "every_weeks">,
): string {
  const days = (link.weekdays?.length ? link.weekdays : [link.weekday]).map(
    (day) => WEEKDAYS[day] ?? "",
  );
  if ((link.every_weeks ?? 1) === 2) {
    return `Every other ${days.join(" and ")}`;
  }
  const plural = days.map((day) => `${day}s`);
  return plural.length > 1
    ? `${plural.slice(0, -1).join(", ")} and ${plural.at(-1)}`
    : (plural[0] ?? "");
}

/** "Monday 7 Dec". */
function dayLabel(date: string, weekday: number): string {
  const [, month = 1, day = 1] = date.split("-").map(Number);
  return `${WEEKDAYS[weekday] ?? ""} ${day} ${MONTHS[month - 1] ?? ""}`;
}

/** "Tue 8 Dec". */
function shortDayLabel(date: string, weekday: number): string {
  const [, month = 1, day = 1] = date.split("-").map(Number);
  return `${(WEEKDAYS[weekday] ?? "").slice(0, 3)} ${day} ${MONTHS[month - 1] ?? ""}`;
}

function weekdayOfDate(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/**
 * A start time on the meeting's clock, tagged with its instant so the page can add the viewer's
 * own clock when they are somewhere else (see LOCAL_TIME_SCRIPT).
 */
function timeTag(time: string, startsAt?: string): string {
  return startsAt
    ? `<time datetime="${escapeHtml(startsAt)}" data-local>${escapeHtml(time)}</time>`
    : escapeHtml(time);
}

/**
 * Adds " (09:00 your time)" after each tagged time when the viewer's clock reads differently at
 * that instant -- Mexico City or Europe on a Toronto meeting. Compares the rendered times, not zone
 * names, so Detroit on a Toronto meeting adds nothing, and it follows each side's DST by itself.
 */
function localTimeScript(nonce: string, timezone: string): string {
  return `<script nonce="${nonce}">
  (() => {
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!mine) return;
    const fmt = (zone) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit" });
    let theirs, local;
    try { theirs = fmt(${JSON.stringify(timezone)}); local = fmt(mine); } catch { return; }
    for (const node of document.querySelectorAll("time[data-local]")) {
      const at = new Date(node.getAttribute("datetime"));
      if (Number.isNaN(at.getTime())) continue;
      const there = theirs.format(at);
      const here = local.format(at);
      if (there === here) continue;
      const [hereDay, hereClock] = [here.slice(0, 3), here.slice(-5)];
      const note = document.createElement("span");
      note.className = "local";
      note.textContent = " (" + (there.slice(0, 3) === hereDay ? "" : hereDay + " ") + hereClock + " your time)";
      node.after(note);
    }
  })();
</script>`;
}

/** Who the page already knows, so checking in is one tap. */
export type CheckinViewer =
  | { kind: "account"; name: string }
  | { kind: "remembered"; name: string; typed: string }
  | { kind: "none" };

function documentShell(title: string, nonce: string, body: string, head = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0d12" media="(prefers-color-scheme: dark)">
${head}<title>${escapeHtml(title)}</title>
<style nonce="${nonce}">${PAGE_STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

function header(link: PageLink): string {
  return `  <p class="eyebrow">Meeting check-in</p>
  <h1>${escapeHtml(link.topic)}</h1>
  <p class="when">${escapeHtml(`${scheduleLabel(link)} · ${link.time} ${zoneLabel(link.timezone)}`)}</p>`;
}

/** "Toronto" from "America/Toronto": what people call the clock they are on. */
function zoneLabel(timezone: string): string {
  return (timezone.split("/").at(-1) ?? timezone).replace(/_/gu, " ");
}

/**
 * The check-in form, while the window is open. Signed in to AdminBot (or remembered on this
 * device), it is one button; otherwise one field that takes a name or an email.
 */
export function renderMeetingCheckinPage(
  link: PageLink,
  window: Extract<AdminBotMeetingCheckinWindow, { state: "open" }>,
  options: { nonce: string; viewer?: CheckinViewer; error?: string; name?: string },
): string {
  const action = `${MEETING_CHECKIN_PREFIX}${encodeURIComponent(link.id)}`;
  const viewer = options.error ? { kind: "none" as const } : (options.viewer ?? { kind: "none" });
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : "";
  const time = window.time ?? link.time;
  const live =
    window.status === "on_time"
      ? `<p class="pill open"><span class="dot"></span>Check-in open · on time until ${window.on_time_until}</p>`
      : `<p class="pill late"><span class="dot"></span>Started at ${timeTag(time, window.starts_at)} · you'll be marked late</p>`;
  const movedLine = window.moved_from
    ? `<p class="moved">This week only: moved from ${escapeHtml(dayLabel(window.moved_from, weekdayOfDate(window.moved_from)))}, ${escapeHtml(link.time)}</p>`
    : "";
  const windowLine = `<p class="window">Starts ${timeTag(time, window.starts_at)} · check-in opens ${window.opens_at} · on time until ${window.on_time_until}</p>`;
  let form: string;
  if (viewer.kind === "account" || viewer.kind === "remembered") {
    const hidden =
      viewer.kind === "account"
        ? `<input type="hidden" name="as" value="account">`
        : `<input type="hidden" name="name" value="${escapeHtml(viewer.typed)}">`;
    const who =
      viewer.kind === "account"
        ? `Signed in to AdminBot as <strong>${escapeHtml(viewer.name)}</strong>`
        : `Welcome back, <strong>${escapeHtml(viewer.name)}</strong>`;
    form = `<p class="who">${who}</p>
  <form method="post" action="${escapeHtml(action)}">
    ${hidden}
    <button type="submit">Check in and join</button>
  </form>
  <p class="switch"><a href="${escapeHtml(action)}?as=other">Not you? Check in with another name</a></p>`;
  } else {
    form = `<form method="post" action="${escapeHtml(action)}" autocomplete="on">
    <label for="name">Name or email</label>
    <input id="name" name="name" list="names" required maxlength="${ADMINBOT_CHECKIN_NAME_MAX}"
      autocomplete="email" autocapitalize="words" spellcheck="false"
      placeholder="Ada Lovelace or ada@example.org"
      value="${escapeHtml(options.name ?? "")}" autofocus>
    <datalist id="names"></datalist>
    <label class="remember"><input type="checkbox" name="remember" value="1" checked> Remember me on this device</label>
    <button type="submit">Check in and join</button>
  </form>
  <p class="switch"><a href="/?next=${encodeURIComponent(action)}">Sign in to AdminBot</a> for one-tap check-in.</p>`;
  }
  const nameScript =
    viewer.kind === "none"
      ? `<script nonce="${options.nonce}">
  (() => {
    const input = document.getElementById("name");
    const list = document.getElementById("names");
    let timer = 0;
    let last = "";
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2 || q.includes("@") || q === last) return;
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
</script>`
      : "";
  return documentShell(
    `Check in: ${link.topic}`,
    options.nonce,
    `${header(link)}
  ${live}
  ${movedLine}
  ${error}
  ${form}
  ${windowLine}
  <p class="note">Checking in records that you came, then opens the Zoom meeting.</p>
${nameScript}
${localTimeScript(options.nonce, link.timezone)}`,
  );
}

/**
 * Before the window opens, or on a day the series does not meet. Nothing is recorded; the Zoom
 * button is there for anyone who wants to wait in the room. Early on a meeting day, the page
 * reloads itself when the window opens (if that is within the hour), so leaving it open works.
 */
export function renderMeetingCheckinClosed(
  link: PageLink,
  window: Exclude<AdminBotMeetingCheckinWindow, { state: "open" }>,
  options: { nonce: string; secondsToOpen?: number; notice?: string; zoomJoinUrl?: string },
): string {
  const zoom = escapeHtml(options.zoomJoinUrl ?? link.zoom_join_url);
  const nextLine = (next: AdminBotMeetingCheckinNext | null, label = "Next") =>
    next
      ? `<p class="detail">${label}: <strong>${escapeHtml(dayLabel(next.date, next.weekday))}, ${timeTag(next.time ?? link.time, next.starts_at)}</strong> · check-in opens ${next.opens_at}</p>`
      : "";
  let status: string;
  let detail: string;
  let note = "Nothing is recorded outside a meeting.";
  if (window.state === "early") {
    const time = window.time ?? link.time;
    // Early on the day a meeting was moved to a later time: the old slot says where it went.
    status = window.moved_from
      ? `<p class="pill moved"><span class="dot"></span>This week's meeting moved to ${escapeHtml(time)}</p>`
      : `<p class="pill wait"><span class="dot"></span>Check-in opens at ${window.opens_at}</p>`;
    detail = `<p class="detail">The meeting starts at <strong>${timeTag(time, window.starts_at)}</strong>. Check-in opens at ${window.opens_at} and you're on time until ${window.on_time_until}.</p>`;
    note = "Keep this page open; it refreshes when check-in opens.";
  } else if (window.state === "moved") {
    const to = window.to;
    const when = `${to.date === window.occurrence_date ? "" : `${shortDayLabel(to.date, to.weekday).split(" ")[0]} `}${to.time ?? link.time}`;
    status = `<p class="pill moved"><span class="dot"></span>This week's meeting moved to ${escapeHtml(when)}</p>`;
    detail = nextLine(to, "Now on");
    note = "Nothing is recorded at the old time. Use this same link then.";
  } else if (window.state === "cancelled") {
    status = `<p class="pill off"><span class="dot"></span>No meeting this week</p>`;
    detail = `<p class="detail">This week's meeting is cancelled.</p>${nextLine(window.next)}`;
  } else {
    status = `<p class="pill off"><span class="dot"></span>No meeting today</p>`;
    detail = nextLine(window.next);
  }
  const refresh =
    window.state === "early" && options.secondsToOpen !== undefined && options.secondsToOpen <= 3600
      ? `<meta http-equiv="refresh" content="${Math.max(5, Math.ceil(options.secondsToOpen))}">\n`
      : "";
  const notice = options.notice
    ? `<p class="error" role="alert">${escapeHtml(options.notice)}</p>`
    : "";
  return documentShell(
    `Check in: ${link.topic}`,
    options.nonce,
    `${header(link)}
  ${status}
  ${notice}
  ${detail}
  ${window.state === "cancelled" ? "" : `<a class="join ghost" href="${zoom}" rel="noreferrer">Join Zoom</a>`}
  <p class="note">${note}</p>
${localTimeScript(options.nonce, link.timezone)}`,
    refresh,
  );
}

const PAGE_STYLE = `
  :root { color-scheme: light dark; --fg: #0b0d12; --muted: #5b6270; --line: #e3e6ec;
    --blue: #2563eb; --blue-soft: rgba(37, 99, 235, .1); --green: #16a34a; --amber: #d97706;
    --red: #dc2626; --bg: #fff;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg);
    background: var(--bg); }
  @media (prefers-color-scheme: dark) { :root { --fg: #eef0f4; --muted: #9aa1ad; --line: #262a33;
    --bg: #0b0d12; --blue: #3b82f6; --blue-soft: rgba(59, 130, 246, .16); } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { width: min(26rem, calc(100% - 3rem)); padding: 2.5rem 0; }
  .eyebrow { margin: 0 0 .5rem; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase;
    color: var(--blue); font-weight: 600; }
  h1 { font-size: 1.6rem; line-height: 1.2; font-weight: 650; margin: 0 0 .35rem; }
  .when { margin: 0 0 1.5rem; color: var(--muted); font-size: .95rem; }
  .pill { display: inline-flex; align-items: center; gap: .55rem; margin: 0 0 1.5rem;
    font-size: .9rem; font-weight: 600; }
  .dot { width: .6rem; height: .6rem; border-radius: 50%; background: currentColor; flex: none; }
  .pill.open { color: var(--blue); }
  .pill.open .dot { box-shadow: 0 0 0 0 var(--blue-soft); animation: pulse 1.8s ease-out infinite; }
  .pill.late { color: var(--amber); }
  .pill.wait { color: var(--muted); }
  .pill.off { color: var(--muted); }
  .pill.moved { color: var(--amber); }
  .moved { margin: -1rem 0 1.5rem; font-size: .85rem; color: var(--amber); }
  .local { color: var(--muted); font-weight: 400; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, .45); }
    100% { box-shadow: 0 0 0 .7rem rgba(37, 99, 235, 0); } }
  @media (prefers-reduced-motion: reduce) { .pill.open .dot { animation: none; } }
  .who { margin: 0 0 .25rem; font-size: 1.05rem; }
  label { display: block; font-size: .85rem; color: var(--muted); margin-bottom: .35rem; }
  input[type="text"], input:not([type]) { width: 100%; box-sizing: border-box; font: inherit;
    font-size: max(1.05rem, 16px); padding: .6rem 0; border: 0; border-bottom: 1px solid var(--line);
    background: transparent; color: inherit; outline: none; border-radius: 0; }
  input:not([type]):focus { border-bottom: 2px solid var(--blue); padding-bottom: calc(.6rem - 1px); }
  .remember { display: flex; align-items: center; gap: .5rem; margin: 1rem 0 0; font-size: .85rem; }
  .remember input { accent-color: var(--blue); width: 1rem; height: 1rem; margin: 0; }
  button, .join { display: block; width: 100%; box-sizing: border-box; text-align: center;
    margin-top: 1.5rem; font: inherit; font-size: 1rem; font-weight: 600; padding: .85rem 1.5rem;
    border: 0; border-radius: 999px; background: var(--blue); color: #fff; cursor: pointer;
    text-decoration: none; }
  button:active, .join:active { transform: scale(.99); }
  .join.ghost { background: var(--blue-soft); color: var(--blue); }
  .switch { margin: 1rem 0 0; font-size: .85rem; color: var(--muted); text-align: center; }
  .switch a { color: var(--blue); text-decoration: none; }
  .window { margin: 2rem 0 0; padding-top: 1rem; border-top: 1px solid var(--line);
    font-size: .85rem; color: var(--muted); }
  .error { color: var(--red); font-size: .9rem; margin: 0 0 1rem; }
  .note { margin-top: 1rem; font-size: .8rem; color: var(--muted); }
  .status { font-size: 1.25rem; font-weight: 650; margin: 0 0 .5rem; display: flex;
    align-items: center; gap: .55rem; }
  .status.on_time { color: var(--green); }
  .status.late { color: var(--amber); }
  .detail { margin: 0 0 .5rem; line-height: 1.5; }
  .via { color: var(--muted); font-size: .85rem; margin: 0 0 1rem; }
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

const VIA_LABEL = {
  account: "Checked in with your AdminBot account",
  email: "Checked in by email",
  name: "Checked in by name",
} as const;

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
      `We recorded you as “${result.display_name}” but couldn't match it to a lab member, so an ` +
        "admin will match it by hand. Next time, use your lab email or pick your name from the suggestions.",
    );
  }
  const wait = details.length ? CHECKIN_FORWARD_SECONDS.note : CHECKIN_FORWARD_SECONDS.plain;
  const zoom = escapeHtml(result.zoom_join_url);
  return documentShell(
    `Checked in: ${link.topic}`,
    options.nonce,
    `  <p class="eyebrow">Meeting check-in</p>
  <h1>${escapeHtml(link.topic)}</h1>
  ${result.matched ? `<p class="when">${escapeHtml(result.display_name)}</p>` : `<p class="when"></p>`}
  <p class="status ${result.status}" role="status" data-status="${result.status}"><span class="dot"></span>${escapeHtml(headline)}</p>
  <p class="via">${escapeHtml(VIA_LABEL[result.via])}</p>
  ${details.map((line) => `<p class="detail">${escapeHtml(line)}</p>`).join("\n  ")}
  <a class="join" href="${zoom}" rel="noreferrer">Join Zoom now</a>
  <p class="note">Opening Zoom in ${wait} seconds…</p>`,
    `<meta http-equiv="refresh" content="${wait};url=${zoom}">\n`,
  );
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

type CheckinForm = { name: string; remember: boolean; account: boolean };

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
        remember: parsed?.remember === true,
        account: parsed?.as === "account",
      };
    } catch {
      return { name: "", remember: false, account: false };
    }
  }
  const form = new URLSearchParams(body);
  return {
    name: form.get("name") ?? "",
    remember: form.get("remember") === "1",
    account: form.get("as") === "account",
  };
}

/** The name or email this device remembered, if any. */
function rememberedTyped(req: IncomingMessage): string | undefined {
  const cookies = req.headers.cookie;
  if (typeof cookies !== "string") {
    return undefined;
  }
  for (const pair of cookies.split(";")) {
    const index = pair.indexOf("=");
    if (index !== -1 && pair.slice(0, index).trim() === CHECKIN_REMEMBER_COOKIE) {
      try {
        const value = decodeURIComponent(pair.slice(index + 1).trim());
        return value && value.length <= ADMINBOT_CHECKIN_NAME_MAX ? value : undefined;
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
      const remembered = typed ? checkins.memberForTyped(typed) : undefined;
      viewer = member
        ? { kind: "account", name: member.name }
        : typed
          ? { kind: "remembered", name: remembered?.name ?? typed, typed }
          : { kind: "none" };
    }
    const nonce = randomBytes(16).toString("base64");
    sendPage(res, 200, renderMeetingCheckinPage(link, window, { nonce, viewer }), nonce);
    return true;
  }

  if (!match[2] && req.method === "POST") {
    const retryAfter = limiter.check(ip, "post");
    if (retryAfter) {
      sendLimited(res, retryAfter);
      return true;
    }
    const form = await readForm(req);
    if (form === undefined) {
      res.statusCode = 413;
      res.setHeader("Cache-Control", "no-store");
      res.end("Too large.");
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
            error: "Your AdminBot sign-in has expired. Enter your name or email instead.",
          }),
          nonce,
        );
        return true;
      }
    }
    const result = checkins.checkIn(token, member ? { member } : { typed: form.name });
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
        res.setHeader("Set-Cookie", rememberCookie(form.name.trim(), secure));
      }
      const nonce = randomBytes(16).toString("base64");
      // A moved meeting's late note says the time it actually started.
      const window = checkins.windowNow(link);
      const time = window.state === "open" ? (window.time ?? link.time) : link.time;
      sendPage(
        res,
        200,
        renderMeetingCheckinConfirmation({ ...link, time }, result.payload, { nonce }),
        nonce,
      );
      return true;
    }
    // Nothing recorded. Outside the window that is said plainly; a full day (the cap) is the only
    // case left, and that one forwards to Zoom. 303, so a reload does not re-post the form.
    if (closedPage(200, "Check-in isn't open right now, so nothing was recorded.")) {
      return true;
    }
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
