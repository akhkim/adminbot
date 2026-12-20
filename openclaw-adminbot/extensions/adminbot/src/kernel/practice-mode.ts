import { AsyncLocalStorage } from "node:async_hooks";
import type { AdminBotStoredProposal } from "../contracts/actions.js";

/**
 * Practice mode: a per-account switch for rehearsing the portal with nothing going out.
 *
 * An admin turns it on for a member (`settings.practice_accounts[memberId]`). While it is on, every
 * write that member's session makes is stopped before its route handler runs -- the server records
 * a `practice.blocked` audit row with the would-be request (recipients, subject, body) and answers
 * 409 `practice_not_sent`. Reads work as usual, so the member sees the real lab.
 *
 * Why stop every write rather than only the sends:
 *
 * - **Fail closed.** A route added next month is blocked for a practising account without anybody
 *   remembering to tag it as "outward". Only the few routes in PRACTICE_PASSTHROUGH run.
 * - **Nothing to leak.** A write that is never applied cannot show up for another member, in the
 *   roster sheet sync, or in a queue that a cron job sends from later. That is the whole DB-write
 *   policy: in practice, local writes are skipped too, and the audit row is the only trace.
 * - The cost is that a multi-step flow stops at its first write (a reimbursement draft cannot be
 *   carried into the next step). The practice log shows each step that was tried.
 * - One exception: a new member completing their own unfinished profile (api/profile-gate.ts
 *   `isOwnProfileCompletion`). The profile gate allows nothing else until it is done, so blocking it
 *   would lock them out; it is their own onboarding data and syncs to the roster like any profile.
 *
 * Other members and cron are untouched: the switch is read from the session of the request.
 */
export const PRACTICE_NOT_SENT_REASON = "practice — not sent";
export const PRACTICE_NOT_SENT_CODE = "practice_not_sent";

// --- Which account the current request acts for --------------------------------------------------

const practiceActor = new AsyncLocalStorage<string>();

/** Runs `run` with `memberId` as the practising actor; anything below it can ask. */
export function runWithPractice<T>(memberId: string, run: () => T): T {
  return practiceActor.run(memberId, run);
}

/** The member whose practice session this code is running under, if any. */
export function currentPracticeActor(): string | undefined {
  return practiceActor.getStore();
}

// --- Writes a practising account may still make ---------------------------------------------------

// Each of these changes nothing anybody else can see and sends nothing. Kept short on purpose:
// everything else is blocked.
const PRACTICE_PASSTHROUGH: ReadonlyArray<{ method: string; path: string }> = [
  { method: "POST", path: "/profile/openreview/export" },
  // Switching practice itself, and signing out.
  { method: "PUT", path: "/me/practice" },
  { method: "POST", path: "/auth/logout" },
  // The browser's own error reports.
  { method: "POST", path: "/ui/errors" },
  // Drafting an event from a sentence: a model call that returns a draft and stores nothing, and
  // the step before "create event" in the calendar-invite exercise.
  { method: "POST", path: "/calendar/event-draft" },
];

// Writes the page makes by itself, not because the member did something: the browser's answer to
// the location prompt, the device's city for the lab map (which other members see), marking
// notifications read, the tab-visit count admins see in the usage report. Still refused and
// audited like any write, but marked `background` so the "Not sent" panel does not open on every
// page load and the member's practice log shows only what they tried.
const PRACTICE_BACKGROUND: ReadonlyArray<{ method: string; path: string }> = [
  { method: "POST", path: "/profile/location-permission" },
  { method: "POST", path: "/profile/device-location" },
  { method: "POST", path: "/notifications/read" },
  { method: "POST", path: "/ui/tab-visits" },
];

export function practiceIsBackground(method: string, pathname: string): boolean {
  const upper = method.toUpperCase();
  return PRACTICE_BACKGROUND.some((entry) => entry.method === upper && entry.path === pathname);
}

export function practicePassesThrough(method: string, pathname: string): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD" || upper === "OPTIONS") {
    return true;
  }
  return PRACTICE_PASSTHROUGH.some((entry) => entry.method === upper && entry.path === pathname);
}

// --- The "Try these in practice mode" checklist --------------------------------------------------

export const PRACTICE_CHECKLIST = [
  { id: "mass_email", label: "Send a mass email to members" },
  { id: "nudge", label: "Nudge members on Slack" },
  { id: "calendar_invite", label: "Create a calendar event or send an invite" },
  { id: "reimbursement", label: "Go through the reimbursement steps" },
  { id: "member_edit", label: "Edit a member's record" },
] as const;

export type PracticeChecklistId = (typeof PRACTICE_CHECKLIST)[number]["id"];

/** Which checklist item a blocked write counts towards, if any. */
export function practiceChecklistItem(
  method: string,
  pathname: string,
  body: Record<string, unknown>,
): PracticeChecklistId | undefined {
  if (pathname === "/nudges/send") {
    return body.channel === "email" ? "mass_email" : "nudge";
  }
  if (pathname === "/papers/mailing-list/send" || pathname === "/papers/outreach/send") {
    return "mass_email";
  }
  if (/nudge/u.test(pathname)) {
    return "nudge";
  }
  if (pathname === "/calendar/events" || /^\/calendar\/events\/[^/]+(\/invite)?$/u.test(pathname)) {
    return "calendar_invite";
  }
  if (/(^|\/)reimbursements(\/|$)/u.test(pathname)) {
    return "reimbursement";
  }
  if (/^\/lab\/members(\/|$)/u.test(pathname) && method.toUpperCase() !== "GET") {
    return "member_edit";
  }
  return undefined;
}

// --- What the would-be send looked like ----------------------------------------------------------

// Keys that name who a request reaches. Values are strings (addresses, member or Slack ids) or
// objects carrying one of `email`, `id`, `member_id`.
const RECIPIENT_KEYS = new Set([
  "to",
  "cc",
  "bcc",
  "recipients",
  "recipient",
  "recipient_member_ids",
  "member_ids",
  "members",
  "attendees",
  "add",
  "guests",
  "invitees",
  "emails",
  "email",
  "slack_user_id",
  "slack_user_ids",
  "user_ids",
  "user_id",
]);

// Keys a reader of the audit trail would look for to see "who would this have reached, saying
// what". Matched case-insensitively against the payload and target, one level deep and one level
// into nested objects, which covers every connector payload shape in use today.
const PREVIEW_KEYS = new Set([
  ...RECIPIENT_KEYS,
  "users",
  "channel",
  "channel_id",
  "channels",
  "subject",
  "title",
  "summary",
  "body",
  "text",
  "message",
  "html",
  "description",
  "start",
  "end",
  "location",
  "calendar_id",
]);

const MAX_STRING = 4_000;
const MAX_LIST = 200;

function clip(value: unknown, depth: number): unknown {
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… (truncated)` : value;
  }
  if (Array.isArray(value)) {
    const head = value.slice(0, MAX_LIST).map((item) => clip(item, depth + 1));
    return value.length > MAX_LIST ? [...head, `… and ${value.length - MAX_LIST} more`] : head;
  }
  if (value && typeof value === "object") {
    if (depth >= 3) {
      return "[object]";
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        clip(inner, depth + 1),
      ]),
    );
  }
  return value;
}

function pickPreviewFields(source: unknown): Record<string, unknown> {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return {};
  }
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
    if (PREVIEW_KEYS.has(key.toLowerCase())) {
      picked[key] = clip(value, 1);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      // One level down: gog and Slack payloads often nest the message under `email` / `event`.
      const nested = pickPreviewFields(value);
      if (Object.keys(nested).length) {
        picked[key] = nested;
      }
    }
  }
  return picked;
}

function recipientToken(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value.trim() || undefined;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["email", "member_id", "id", "slack_user_id"]) {
      if (typeof record[key] === "string" && record[key]) {
        return record[key] as string;
      }
    }
  }
  return undefined;
}

/** Every distinct recipient named anywhere in the body, two levels deep. */
export function practiceRecipients(body: unknown, depth = 0): string[] {
  if (!body || typeof body !== "object" || Array.isArray(body) || depth > 2) {
    return [];
  }
  const found = new Set<string>();
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (RECIPIENT_KEYS.has(key.toLowerCase())) {
      for (const item of Array.isArray(value) ? value : [value]) {
        const token = recipientToken(item);
        if (token) {
          found.add(token);
        }
      }
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const token of practiceRecipients(value, depth + 1)) {
        found.add(token);
      }
    }
  }
  return [...found];
}

export type PracticeRequestPreview = {
  method: string;
  path: string;
  /** Who it would have reached, as names where the member is known. */
  recipients: string[];
  recipient_count: number;
  subject?: string;
  body?: string;
  /** The recipient / subject / body-like fields of the request, clipped. */
  payload: unknown;
};

function firstString(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) {
      return clip(value, 0) as string;
    }
  }
  return undefined;
}

/**
 * The would-be request a practising member made, as the audit row and the "Not sent" panel show
 * it. `nameOf` turns a member id into "Name <email>" where it can.
 */
export function practiceRequestPreview(
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  nameOf: (token: string) => string = (token) => token,
): PracticeRequestPreview {
  const recipients = practiceRecipients(body).map(nameOf);
  const picked = pickPreviewFields(body);
  const subject = firstString(body, ["subject", "title", "summary"]);
  const text = firstString(body, ["body", "message", "text", "html", "description"]);
  return {
    method: method.toUpperCase(),
    path: pathname,
    recipients,
    recipient_count: recipients.length,
    ...(subject ? { subject } : {}),
    ...(text ? { body: text } : {}),
    payload: Object.keys(picked).length ? picked : clip(body, 0),
  };
}

/**
 * The would-be send of an approved action, as the `execution.practice` audit row keeps it: the
 * summary the approver saw, the target, and the recipient / subject / body-like fields of the
 * payload. Falls back to the whole (clipped) payload when none of those keys is present.
 */
export function practicePayloadPreview(proposal: AdminBotStoredProposal): Record<string, unknown> {
  const fromPayload = pickPreviewFields(proposal.proposed_payload);
  const fromTarget = pickPreviewFields(proposal.target);
  return {
    action_type: proposal.type,
    summary: proposal.summary,
    ...(Object.keys(fromTarget).length ? { target: fromTarget } : {}),
    payload: Object.keys(fromPayload).length
      ? fromPayload
      : clip(proposal.proposed_payload ?? null, 0),
  };
}

/** The sentence the member sees after a blocked write. */
export function practiceNotSentMessage(recipientCount: number): string {
  return recipientCount > 0
    ? `Not sent (practice). This is what would have gone to ${recipientCount} ${recipientCount === 1 ? "person" : "people"}.`
    : "Not sent (practice). Nothing was saved or sent; this is what the request would have done.";
}
