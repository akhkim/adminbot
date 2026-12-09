// The meeting check-in page's HTML (server.meeting-checkin.ts serves it). No framework and no asset
// requests: one document, styled inline, that works with scripts off.
//
// It wears AdminBot's own skin -- the tokens of ui/src/styles/base.css and the sign-in gate's
// layout, in both themes.
import type {
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinNext,
  AdminBotMeetingCheckinWindow,
} from "../contracts/meeting-checkins.js";
import {
  ADMINBOT_CHECKIN_DAILY_CAP,
  ADMINBOT_CHECKIN_NAME_MAX,
  ADMINBOT_CHECKIN_PAGE_MARK,
} from "../contracts/meeting-checkins.js";
import type { MeetingCheckinResult } from "../kernel/service.meeting-checkins.js";

export const MEETING_CHECKIN_PREFIX = "/m/";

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

export type CheckinPageLink = Pick<
  AdminBotMeetingCheckinLink,
  "id" | "topic" | "weekday" | "weekdays" | "every_weeks" | "time" | "timezone" | "zoom_join_url"
>;

/** "Mondays and Thursdays", "Every other Monday". */
export function scheduleLabel(
  link: Pick<CheckinPageLink, "weekday" | "weekdays" | "every_weeks">,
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
      // After the zone when one follows: "09:30 Toronto (15:30 your time)".
      const zone = node.nextElementSibling;
      (zone && zone.matches("[data-zone]") ? zone : node).after(note);
    }
  })();
</script>`;
}

/** Who the page already knows, so checking in is one tap. */
export type CheckinViewer =
  | { kind: "account"; name: string }
  /** What this device typed last time, repeated back as typed: it is not looked up. */
  | { kind: "remembered"; typed: string }
  | { kind: "none" };

/** The lab mark (ui/public/apple-touch-icon.png) at 56px, inline so the page loads nothing. */
const LOGO =
  "data:image/webp;base64,UklGRp4CAABXRUJQVlA4IJICAABwDgCdASo4ADgAPsFUoUynpKMiKgro8BgJQBjX3t7BMjeXZpyJ5fv4Oc4mtDob7yNS5TmIuw+0Jom68PWmwgdSNPXok13t5pqMusUmV+8Yu5ePMqqHneROs1JYKbhaNvDQMYI0Heoe+v1phGeF6Ri9U+bT/6fYsSzo4kgAAP731hD9ciocvImCzY+9L986iORb0y6RIzrI/spty9kRhrP3zhGfwr0qyIPkXxqh3HUdg3XJh5zXawwXQ/IGku92O5OTfuoExZ+ZXPM/tJO94rBRaCAHjeic8UsBLtaSezYNWtQh9EfIz00jPf0FZoszq4YT8828X4x7fC+H/CcxAJEjZjn9mtmL/79Dtg9uRpFGNH86tp0unKqypTucbNkNvk9HIY85S0Rtu15206Ts2U8CWZepcPodn0INbqwtDybgJYFfL6AxMEflB2tQcaqXYZUbegrESh0fe3vvsTJdYdqchSYgs+20t4CymJMypKBxKi6VN7nbUYWUu/wGAYRVbDTQB5CE0mtL6RJJmoEDWI3nOVBn1cAOaRn6xKGx1q/sv3uHZ1yLDRxzjGS5vqSyDJhJbx3vbMYuDDwMvIXWik6KMmkxoHaTftv+J/v42VdVQHzVxaudmkop5yAcEb1y8PiCikTA1bty6WA5fiouHzmW5F0vG7Nmhv7k2GOYGeH0zagGk1ywtO65iYfzkFtTZueRzUSVT1Z4Ip1jP53SUHdemavlhf3cBnpUKJp7FwZKlAoMwuiTuyrkODG79BIBiNZmKv40d4VazpO3n3+fK2tcQ8qRiHEwbUmFfk1ciCLod7GTRCqUeQqVaieCRZHwBAswmD4Imo+Wx+Zs983W7XlxiounLc5vJvUloHDv1ZgAAAAA";

/**
 * Follows the theme picked in the portal, which keeps it in this origin's localStorage
 * (ui/src/ui/storage.ts). Without one, the visitor's system setting stands.
 */
function themeScript(nonce: string): string {
  return `<script nonce="${nonce}">
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("openclaw.control.settings.v1")) continue;
      const mode = JSON.parse(localStorage.getItem(key)).themeMode;
      if (mode === "light" || mode === "dark") { document.documentElement.dataset.theme = mode; break; }
    }
  } catch {}
</script>`;
}

function documentShell(
  title: string,
  nonce: string,
  body: string,
  options: { head?: string; signIn?: string } = {},
): string {
  const signIn = options.signIn
    ? `<a class="signin" href="${escapeHtml(options.signIn)}?signin=1">Sign in</a>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${ADMINBOT_CHECKIN_PAGE_MARK}
${options.head ?? ""}<title>${escapeHtml(title)}</title>
${themeScript(nonce)}
<style nonce="${nonce}">${PAGE_STYLE}</style>
</head>
<body>
<header class="topbar"><span class="brand">Jinesis<span>Lab</span></span>${signIn}</header>
<main>
  <img class="logo" src="${LOGO}" width="28" height="28" alt="">
${body}
</main>
</body>
</html>`;
}

/** The meeting this is, and when: its usual slot, or today's own time when it was moved. */
function meetingLines(
  link: CheckinPageLink,
  today?: { time?: string; starts_at?: string; moved_from?: string },
): string {
  const slot = today?.moved_from ? "Today" : escapeHtml(scheduleLabel(link));
  const time = timeTag(today?.time ?? link.time, today?.starts_at);
  const moved = today?.moved_from
    ? `\n  <p class="when moved">This week only: moved from ${escapeHtml(dayLabel(today.moved_from, weekdayOfDate(today.moved_from)))}, ${escapeHtml(link.time)}</p>`
    : "";
  return `  <p class="topic">${escapeHtml(link.topic)}</p>
  <p class="when">${slot} · ${time} <span data-zone>${escapeHtml(zoneLabel(link.timezone))}</span></p>${moved}`;
}

/** "Toronto" from "America/Toronto": what people call the clock they are on. */
function zoneLabel(timezone: string): string {
  return (timezone.split("/").at(-1) ?? timezone).replace(/_/gu, " ");
}

function checkinPath(link: CheckinPageLink): string {
  return `${MEETING_CHECKIN_PREFIX}${encodeURIComponent(link.id)}`;
}

/** A roster suggestion starts sign-in; the authenticated account, not the tapped name, checks in. */
function suggestionScript(nonce: string, action: string): string {
  return `<script nonce="${nonce}">
  (() => {
    const input = document.getElementById("name");
    const list = document.getElementById("names");
    let timer = 0;
    const show = (names) => {
      list.hidden = !names.length;
      list.replaceChildren(...names.map((name) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "name";
        row.textContent = name;
        row.addEventListener("click", () => {
          window.location.assign(${JSON.stringify(`${action}?signin=1`)});
        });
        return row;
      }));
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2 || q.includes("@")) return show([]);
      timer = setTimeout(async () => {
        try {
          const res = await fetch(${JSON.stringify(action)} + "/names?q=" + encodeURIComponent(q));
          const names = res.ok ? (await res.json()).names || [] : [];
          if (input.value.trim() === q) show(names);
        } catch {}
      }, 150);
    });
  })();
</script>`;
}

function locationFields(): string {
  return `<input type="hidden" name="latitude"><input type="hidden" name="longitude"><input type="hidden" name="accuracy_m">`;
}

function locationScript(nonce: string): string {
  return `<script nonce="${nonce}">
  (() => {
    const form = document.querySelector("form[data-location]");
    if (!form) return;
    let submitting = false;
    let sent = false;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (submitting) return;
      submitting = true;
      const button = form.querySelector("button.primary");
      if (button) button.textContent = "Checking you in…";
      const send = (position) => {
        if (sent) return;
        sent = true;
        if (position) {
          form.elements.latitude.value = String(position.coords.latitude);
          form.elements.longitude.value = String(position.coords.longitude);
          form.elements.accuracy_m.value = String(position.coords.accuracy);
        }
        form.submit();
      };
      if (!navigator.geolocation) { send(); return; }
      // The browser's own timeout starts only once its permission question is answered, so a
      // question left unanswered would hold up the check-in for good.
      setTimeout(() => send(), 8000);
      try {
        navigator.geolocation.getCurrentPosition(send, () => send(), {
          enableHighAccuracy: false, maximumAge: 0, timeout: 5000,
        });
      } catch { send(); }
    });
    // Back from Zoom to a page the browser kept: start over instead of a button that does nothing.
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) window.location.reload();
    });
  })();
</script>`;
}

/**
 * Signed-in members check in with their account. Visitors can submit a guest entry for review.
 */
export function renderMeetingCheckinPage(
  link: CheckinPageLink,
  window: Extract<AdminBotMeetingCheckinWindow, { state: "open" }>,
  options: { nonce: string; viewer?: CheckinViewer; error?: string; name?: string },
): string {
  const action = checkinPath(link);
  const viewer = options.error ? { kind: "none" as const } : (options.viewer ?? { kind: "none" });
  const live =
    window.status === "on_time"
      ? `<p class="state open"><span class="dot"></span>Check-in open · on time until ${window.on_time_until}</p>`
      : `<p class="state late"><span class="dot"></span>Already started · you'll be marked late</p>`;
  let who: string;
  if (viewer.kind === "none") {
    const error = options.error
      ? `\n    <p class="error" id="error" role="alert">${escapeHtml(options.error)}</p>`
      : "";
    who = `<h1>Hey there! Who are you?</h1>
  <form method="post" action="${escapeHtml(action)}" data-location>
    <label for="name">Your name or email</label>
    <input class="field" id="name" name="name" required maxlength="${ADMINBOT_CHECKIN_NAME_MAX}"
      autocomplete="off" autocapitalize="words" spellcheck="false"${options.error ? ' aria-invalid="true" aria-describedby="error"' : ""}
      value="${escapeHtml(options.name ?? "")}" autofocus>${error}
    <div id="names" role="group" aria-label="Tap your name to sign in" aria-live="polite" hidden></div>
    <label class="remember"><input type="checkbox" name="remember" value="1" checked> Remember me on this device</label>
    ${locationFields()}
    <button class="primary" type="submit">Check in and join</button>
  </form>
  <p class="aside">Lab member? <a href="${escapeHtml(action)}?signin=1">Sign in to AdminBot</a> for attendance credit. Guests can check in above for admin review.</p>
  <p class="detail">Your browser may ask to share your location when you check in. Sharing is optional.</p>
${suggestionScript(options.nonce, action)}`;
  } else {
    const [name, hidden] =
      viewer.kind === "account"
        ? [viewer.name, `<input type="hidden" name="as" value="account">`]
        : [viewer.typed, `<input type="hidden" name="name" value="${escapeHtml(viewer.typed)}">`];
    who = `<h1>Welcome back, ${escapeHtml(name)}</h1>
  <form method="post" action="${escapeHtml(action)}" data-location>
    ${hidden}
    ${locationFields()}
    <button class="primary" type="submit">Check in and join</button>
  </form>
  <p class="aside"><a href="${escapeHtml(action)}?as=other">Not you?</a></p>
  <p class="detail">Your browser may ask to share your location when you check in. Sharing is optional.</p>`;
  }
  return documentShell(
    `Check in: ${link.topic}`,
    options.nonce,
    `${meetingLines(link, { ...window, time: window.time ?? link.time })}
  ${live}
  ${who}
  ${locationScript(options.nonce)}
${localTimeScript(options.nonce, link.timezone)}`,
    viewer.kind === "account" ? {} : { signIn: action },
  );
}

/**
 * Before the window opens, or on a day the series does not meet. Nothing is recorded; the Zoom
 * button is there for anyone who wants to wait in the room. Early on a meeting day, the page
 * reloads itself when the window opens (if that is within the hour), so leaving it open works.
 */
export function renderMeetingCheckinClosed(
  link: CheckinPageLink,
  window: Exclude<AdminBotMeetingCheckinWindow, { state: "open" }>,
  options: { nonce: string; secondsToOpen?: number; notice?: string; zoomJoinUrl?: string },
): string {
  const zoom = escapeHtml(options.zoomJoinUrl ?? link.zoom_join_url);
  const nextLine = (next: AdminBotMeetingCheckinNext | null, label = "Next") =>
    next
      ? `<p class="detail">${label}: <strong>${escapeHtml(dayLabel(next.date, next.weekday))}, ${timeTag(next.time ?? link.time, next.starts_at)}</strong> · check-in opens ${next.opens_at}</p>`
      : "";
  const refreshes =
    window.state === "early" &&
    options.secondsToOpen !== undefined &&
    options.secondsToOpen <= 3600;
  let headline: string;
  let detail: string;
  if (window.state === "early") {
    const time = window.time ?? link.time;
    // Early on the day a meeting was moved to a later time: the old slot says where it went.
    headline = window.moved_from
      ? `This week's meeting moved to ${escapeHtml(time)}`
      : `Check-in opens at ${window.opens_at}`;
    detail = `<p class="detail">${window.moved_from ? `Check-in opens at ${window.opens_at}. ` : ""}You're on time until ${window.on_time_until}.${refreshes ? " This page will be ready when it opens." : ""}</p>`;
  } else if (window.state === "moved") {
    const to = window.to;
    const when = `${to.date === window.occurrence_date ? "" : `${shortDayLabel(to.date, to.weekday).split(" ")[0]} `}${to.time ?? link.time}`;
    headline = `This week's meeting moved to ${escapeHtml(when)}`;
    detail = `${nextLine(to, "Now on")}<p class="detail">Use this same link then.</p>`;
  } else {
    headline = window.state === "cancelled" ? "No meeting this week" : "No meeting today";
    detail = nextLine(window.next);
  }
  const notice = options.notice
    ? `<p class="error" role="alert">${escapeHtml(options.notice)}</p>`
    : "";
  return documentShell(
    `Check in: ${link.topic}`,
    options.nonce,
    `${meetingLines(link, window.state === "early" ? { ...window, time: window.time ?? link.time } : undefined)}
  <h1>${headline}</h1>
  ${notice}
  ${detail}
  ${window.state === "cancelled" ? "" : `<a class="secondary" href="${zoom}" rel="noreferrer">Join Zoom</a>`}
${localTimeScript(options.nonce, link.timezone)}`,
    refreshes
      ? {
          head: `<meta http-equiv="refresh" content="${Math.max(5, Math.ceil(options.secondsToOpen ?? 0))}">\n`,
        }
      : {},
  );
}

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
export const CHECKIN_FORWARD_SECONDS = { plain: 3, note: 6 } as const;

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
  const counted =
    result.status && result.checked_in_at
      ? `${result.status === "on_time" ? "on time" : "late"} at ${meetingClock(result.checked_in_at, link.timezone)}`
      : "";
  const headline = result.duplicate ? "You're already checked in" : `Checked in ${counted}`;
  const details: string[] = [];
  if (result.duplicate) {
    if (counted) {
      details.push(`You were ${counted}.`);
    }
  } else if (result.status === "late") {
    details.push(`The meeting started at ${link.time}.`);
  }
  if (!result.matched) {
    details.push(
      "Guest check-in recorded for admin review. Lab members must sign in to AdminBot for attendance credit.",
    );
  }
  const wait = details.length ? CHECKIN_FORWARD_SECONDS.note : CHECKIN_FORWARD_SECONDS.plain;
  const zoom = escapeHtml(result.zoom_join_url);
  return documentShell(
    `Checked in: ${link.topic}`,
    options.nonce,
    `  <p class="topic">${escapeHtml(link.topic)}</p>
  <p class="when">${escapeHtml(result.display_name)}${result.duplicate ? "" : ` · ${VIA_LABEL[result.via]}`}</p>
  <h1 role="status" data-status="${result.duplicate ? "duplicate" : result.status}"><span class="mark ${result.status ?? "on_time"}" aria-hidden="true"></span>${escapeHtml(headline)}</h1>
  ${details.map((line) => `<p class="detail">${escapeHtml(line)}</p>`).join("\n  ")}
  <p class="detail" id="countdown">Joining your meeting in ${wait}…</p>
  <a class="primary" href="${zoom}" rel="noreferrer">Join now</a>
<script nonce="${options.nonce}">
  (() => {
    const line = document.getElementById("countdown");
    let left = ${wait};
    const timer = setInterval(() => {
      left -= 1;
      line.textContent = left > 0 ? "Joining your meeting in " + left + "…" : "Enjoy your meeting!";
      if (left <= 0) clearInterval(timer);
    }, 1000);
  })();
</script>`,
    { head: `<meta http-equiv="refresh" content="${wait};url=${zoom}">\n` },
  );
}

/**
 * The day's list is full, so this check-in was not kept. Said plainly and without forwarding: the
 * visitor has to read it, or they leave believing they were counted.
 */
export function renderMeetingCheckinFull(
  link: CheckinPageLink,
  options: { nonce: string; zoomJoinUrl: string },
): string {
  return documentShell(
    `Not recorded: ${link.topic}`,
    options.nonce,
    `  <p class="topic">${escapeHtml(link.topic)}</p>
  <h1 role="alert"><span class="mark late" aria-hidden="true"></span>Your check-in was not recorded</h1>
  <p class="detail">Today's guest list is full at ${ADMINBOT_CHECKIN_DAILY_CAP}. Lab members can still sign in to AdminBot to check in, or tell a lab admin you were here.</p>
  <a class="primary" href="${escapeHtml(options.zoomJoinUrl)}" rel="noreferrer">Join Zoom</a>`,
  );
}

/** Too many check-ins from one network. Still offers Zoom: they are trying to get to a meeting. */
export function renderMeetingCheckinLimited(
  link: CheckinPageLink,
  options: { nonce: string; zoomJoinUrl: string; retryAfter: number },
): string {
  const minutes = Math.max(1, Math.ceil(options.retryAfter / 60));
  return documentShell(
    `Not recorded: ${link.topic}`,
    options.nonce,
    `  <p class="topic">${escapeHtml(link.topic)}</p>
  <h1 role="alert"><span class="mark late" aria-hidden="true"></span>Your check-in was not recorded</h1>
  <p class="detail">Too many check-ins from this network. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.</p>
  <a class="secondary" href="${escapeHtml(options.zoomJoinUrl)}" rel="noreferrer">Join Zoom</a>`,
  );
}

export function renderMeetingCheckinUnknown(options: { nonce: string }): string {
  return documentShell(
    "Meeting check-in",
    options.nonce,
    `  <h1>This check-in link does not exist.</h1>
  <p class="detail">Ask whoever shared it for the current one.</p>`,
  );
}

const DARK = `--bg: #09090b; --hover: #1a1a1d; --text: #e4e4e7; --strong: #fafafa; --muted: #8f8f98;
    --line: #1f1f23; --line-hover: #3a3a42; --input: #26262b; --accent: #4d8dff;
    --accent-hover: #6ba0ff; --on-accent: #06080d; --ring: rgba(77, 141, 255, .25); --ok: #3fb950;
    --warn: #d29922; --danger: #f0616d; color-scheme: dark;`;

// The values are ui/src/styles/base.css's; the layout is the sign-in gate's (components.css).
const PAGE_STYLE = `
  :root { --bg: #ffffff; --hover: #f4f4f5; --text: #18181b; --strong: #09090b; --muted: #52525b;
    --line: #e4e4e7; --line-hover: #a1a1aa; --input: #d4d4d8; --accent: #2563eb;
    --accent-hover: #1d4ed8; --on-accent: #ffffff; --ring: rgba(37, 99, 235, .2); --ok: #15803d;
    --warn: #b45309; --danger: #dc2626; color-scheme: light;
    --ease: cubic-bezier(.16, 1, .3, 1); }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${DARK} } }
  :root[data-theme="dark"] { ${DARK} }
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column;
    background: var(--bg); color: var(--text); font: 400 14px/1.5 "Inter", -apple-system,
    BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
  .topbar { display: flex; align-items: center; justify-content: space-between; min-height: 70px;
    padding: 16px clamp(16px, 4vw, 40px); padding-top: max(16px, env(safe-area-inset-top)); }
  .brand { font-weight: 600; letter-spacing: -.015em; color: var(--strong); }
  .brand span { margin-left: .2em; font-weight: 300; color: var(--muted); }
  .signin { display: inline-flex; align-items: center; height: 38px; padding: 0 16px;
    border-radius: 6px; background: var(--strong); color: var(--bg); font-weight: 500;
    text-decoration: none; opacity: .9; transition: opacity 150ms ease; }
  .signin:hover { opacity: 1; }
  main { width: min(440px, 100%); margin: clamp(0px, 14vh, 128px) auto auto; padding: 24px 24px 96px;
    animation: rise 240ms var(--ease); }
  @keyframes rise { from { opacity: 0; transform: translateY(6px); } }
  .logo { display: block; border-radius: 50%; margin-bottom: 24px; opacity: .9; }
  p { margin: 0; }
  .topic { font-weight: 600; color: var(--strong); letter-spacing: -.015em; }
  .when { margin-top: 2px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  .when.moved { color: var(--warn); }
  .state { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-size: 12px;
    font-weight: 500; }
  .state.open { color: var(--accent); }
  .state.late { color: var(--warn); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; flex: none; }
  .open .dot { animation: pulse 1.8s ease-out infinite; }
  @keyframes pulse { from { box-shadow: 0 0 0 0 var(--ring); }
    to { box-shadow: 0 0 0 8px transparent; } }
  h1 { margin: 32px 0 0; font-size: 22px; line-height: 1.25; font-weight: 600;
    letter-spacing: -.03em; color: var(--strong); overflow-wrap: anywhere; text-wrap: balance; }
  .mark { display: inline-block; width: 10px; height: 10px; margin-right: 10px; border-radius: 50%;
    vertical-align: .08em; }
  .mark.on_time { background: var(--ok); }
  .mark.late { background: var(--warn); }
  form { margin-top: 20px; }
  label { display: block; font-size: 11px; font-weight: 600; color: var(--muted); }
  .field { display: block; width: 100%; height: 38px; margin-top: 6px; padding: 0 12px;
    font: inherit; font-size: 16px; color: var(--strong); background: transparent;
    border: 1px solid var(--input); border-radius: 6px; outline: none;
    transition: border-color 90ms, box-shadow 90ms; }
  .field:hover { border-color: var(--line-hover); }
  .field:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring); }
  .field[aria-invalid] { border-color: var(--danger); }
  #names { margin-top: 8px; }
  .name { display: flex; align-items: center; justify-content: space-between; width: 100%;
    min-height: 44px; padding: 0 12px; border: 0; border-bottom: 1px solid var(--line);
    background: transparent; color: var(--strong); font: inherit; font-weight: 500;
    text-align: left; cursor: pointer; }
  .name:last-child { border-bottom: 0; }
  .name::after { content: "Sign in"; color: var(--accent); }
  .name:hover { background: var(--hover); }
  .remember { display: flex; align-items: center; gap: 8px; min-height: 24px; margin-top: 16px;
    font-size: 12px; font-weight: 400; cursor: pointer; }
  .remember input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
  .primary, .secondary { display: flex; align-items: center; justify-content: center; width: 100%;
    height: 38px; margin-top: 20px; border: 1px solid transparent; border-radius: 6px;
    font: inherit; font-weight: 500; text-decoration: none; cursor: pointer;
    transition: background 90ms, border-color 90ms; }
  .primary { background: var(--accent); color: var(--on-accent); }
  .primary:hover { background: var(--accent-hover); }
  .secondary { border-color: var(--input); color: var(--strong); }
  .secondary:hover { border-color: var(--line-hover); background: var(--hover); }
  a:focus-visible, button:focus-visible, .remember input:focus-visible { outline: 2px solid var(--accent);
    outline-offset: 2px; }
  .name:focus-visible { outline-offset: -2px; }
  .aside { margin-top: 16px; font-size: 12px; }
  .aside a { color: var(--muted); text-underline-offset: 3px; }
  .aside a:hover { color: var(--strong); }
  .detail { margin-top: 8px; color: var(--muted); }
  .detail strong { font-weight: 500; color: var(--strong); }
  .error { margin-top: 8px; font-size: 12px; color: var(--danger); }
  @media (pointer: coarse) { .field, .primary, .secondary { height: 44px; } }
  @media (max-width: 480px) { main { margin-top: 0; padding-top: 40px; } }
  @media (prefers-reduced-motion: reduce) { main, .open .dot { animation: none; } }
`;
