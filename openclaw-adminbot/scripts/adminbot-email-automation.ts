#!/usr/bin/env -S node --import tsx

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import {
  adminBotPaperflowEvidenceMinConfidence,
  authoredReplyText,
  createAdminBotSqliteService,
  createGogAdminBotExecutor,
  ensureAdminBotEmailReviewSchema,
  isAdminBotPaperflowStage,
  isUndoReply,
  looksLikeZoomRecordingNotice,
  noticeToMeeting,
  reminderReplySenderEvidence,
  renderEmailBodyHtml,
  resolveReminderReplyAutoConfig,
} from "../extensions/adminbot/api.js";
import type { AdminBotActionExecutor } from "../extensions/adminbot/api.js";
import {
  getSlackWriteClient,
  resolveSlackAccount,
} from "../extensions/slack/api.js";
import { loadConfig } from "../src/config/config.js";
import type { OpenClawConfig } from "../src/config/types/openclaw.js";
import { resolveSecretInputString } from "../src/secrets/resolve-secret-input-string.js";
import {
  resolveCalendarEvent,
  validTimeZone,
  type ResolvedCalendarEvent,
} from "./adminbot-calendar-timezones.js";
import { downloadLinkedDriveFiles } from "./adminbot-drive-download.js";
import { deliveryFailureReason, parseDeliveryFailure } from "./adminbot-email-bounce.js";
import { adminbotServiceDatabasePath } from "./adminbot-service-database.js";
import {
  AdminBotEmailModel,
  GMAIL_SCAN_DEFAULT_LOOKBACK_MS,
  gmailScanQuery,
  type EmailReplyPurpose,
  type ModelCalendarRequest,
  type ModelClassification,
  type ModelEmailDraft,
  type ModelImage,
  type PaperflowCandidate,
} from "./adminbot-email-model.js";
import { isMainModule } from "./lib/is-main-module.mjs";
import { writeRunMetrics } from "./lib/adminbot-run-metrics.js";

const execFileAsync = promisify(execFile);
// Every address, calendar and channel below identifies a specific workspace, so it is deployment
// configuration and not a tracked constant. They are read through functions rather than at module
// load: this file is imported for its pure classifiers too, and a top-level throw would take those
// down on a box that only ever runs the tests.
function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is not set — the email automation cannot run without it`,
    );
  }
  return value;
}

/** The mailbox the automation reads and sends as. */
const botEmail = () => requireEnv("ADMINBOT_BOT_EMAIL");
/** The shared lab calendar events are written to and read access is granted on. */
const jinesisCalendar = () => requireEnv("ADMINBOT_LAB_EMAIL");
/**
 * Zhijing's personal calendar ("Jin Trips and Advising Meetings"), where her flights and other
 * travel go -- never the lab calendar. The bot account has writer access to it.
 *
 * The id is not a secret, so it is written down here as well as read from the environment: the
 * point of a default is that a deployment missing the variable still puts a flight on the right
 * calendar rather than on the lab's, which every member can read.
 */
export const PERSONAL_CALENDAR_DEFAULT =
  "a716d3228cbb947fbf5716598420b8a2ee5e05df9d2505cadcc6455881a985f9@group.calendar.google.com";
const personalCalendar = () =>
  process.env.ADMINBOT_PERSONAL_CALENDAR_ID?.trim() ||
  PERSONAL_CALENDAR_DEFAULT;
/** Where reimbursement and error reports go; the first configured contact address. */
const adminRecipient = () =>
  addressList("ADMINBOT_CONTACT_EMAILS")[0] ??
  requireEnv("ADMINBOT_CONTACT_EMAILS");
/**
 * Who hears about a "something broke" email: `ADMINBOT_ERROR_REPORT_EMAILS` (the maintainer), or
 * the admin contact when that is unset. Comma-separated, so more than one person can be alerted.
 */
const errorReportRecipients = () => {
  const configured = addressList("ADMINBOT_ERROR_REPORT_EMAILS");
  return configured.length > 0 ? configured : [adminRecipient()];
};
/** The Slack Connect channel onboarding invites land in. */
const slackChannel = () => requireEnv("ADMINBOT_ONBOARDING_CHANNEL_ID");

function addressList(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

// Unset means nobody is privileged, not everybody: an unconfigured deployment must classify every
// sender as untrusted rather than hand a stranger the onboarding path.
const onboardingSenders = () =>
  new Set(addressList("ADMINBOT_ONBOARDING_SENDERS"));
const privilegedSenders = () =>
  new Set([...onboardingSenders(), ...addressList("ADMINBOT_CONTACT_EMAILS")]);

/**
 * Who may email a calendar request: the configured senders, plus everyone who can already edit
 * the personal calendar.
 *
 * Zhijing asked that the two lists stay aligned -- whoever she shares the calendar with (her
 * secretary, the lab account) can also forward an itinerary to the bot and have it land, without
 * anybody maintaining a second list of addresses. Read from the calendar's own ACL each pass, so
 * removing someone from the calendar removes their email access too. Owners and writers only;
 * readers cannot add events in the calendar UI either. The bot's own account and group calendar
 * ids are not people and never count.
 *
 * Calendar events only. Editing a calendar says nothing about reimbursements, CV talk entries or
 * onboarding, which stay with privilegedSenders().
 */
export function calendarEditorAddresses(acl: unknown, botAccount?: string): Set<string> {
  const rules = Array.isArray(acl)
    ? acl
    : acl && typeof acl === "object"
      ? (((acl as Record<string, unknown>).rules ?? (acl as Record<string, unknown>).items) as unknown[]) ?? []
      : [];
  const bot = botAccount?.trim().toLowerCase();
  const editors = new Set<string>();
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!rule || typeof rule !== "object") continue;
    const { role, scope } = rule as { role?: unknown; scope?: { type?: unknown; value?: unknown } };
    if (role !== "owner" && role !== "writer") continue;
    if (scope?.type !== "user" || typeof scope.value !== "string") continue;
    const address = scope.value.trim().toLowerCase();
    if (!address.includes("@") || address.endsWith("calendar.google.com") || address === bot) {
      continue;
    }
    editors.add(address);
  }
  return editors;
}
const APPLICATION_FORM =
  "https://docs.google.com/forms/d/e/1FAIpQLSdyRYBiLPFUaaUC5v4ATIUwQpYPgmjRja33qwZFvH6BoIRCAA/viewform";
// Onboarding emails cite the launch URL, but `requiredVerbatim` matches the origin: the model writes
// the link with or without the trailing slash, and the origin is a prefix of both renderings.
const CONTROL_UI_URL = "https://jinesis-admin.vercel.app/";
const CONTROL_UI_ORIGIN = "https://jinesis-admin.vercel.app";
const DEFAULT_TIMEZONE = "America/Toronto";

/**
 * Where a message ends up once this pass is finished with it.
 *
 * Labels rather than a trash call, which is what this used to do. Deleting a handled message made
 * the inbox a to-do list, which is the right shape, but it also threw away the only record of what
 * the automation actually did with a message -- and the failures, which are the ones somebody has
 * to act on, were left sitting in the inbox looking exactly like mail nobody had processed yet.
 *
 * So: every message the pass touches gets exactly one of these, and only the completed ones leave
 * the inbox. What is left in the inbox is then precisely the work outstanding, and each piece of it
 * says why it is there.
 */
const OUTCOME_LABELS = {
  completed: "AdminBot/Handled",
  // Calendar requests get their own handled label. Their threads carry flight itineraries,
  // advising slots and other private detail, so they are kept apart from routine handled mail and
  // easy to find (or clear out) as a set.
  calendar_completed: "AdminBot/Calendar Handled",
  needs_review: "AdminBot/Needs Review",
  failed: "AdminBot/Error",
} as const;

export type EmailOutcome = keyof typeof OUTCOME_LABELS;

const ALL_OUTCOME_LABELS = Object.values(OUTCOME_LABELS);

/**
 * The label change one outcome makes.
 *
 * Pure and exported so the filing rule can be asserted without a mailbox. The rule is small but
 * it is the whole feature: which labels come off matters as much as which goes on, because a
 * message that failed last hour and was handled this hour must not end up carrying both.
 */
export function outcomeLabelChange(outcome: EmailOutcome): {
  add: string[];
  remove: string[];
} {
  const add = OUTCOME_LABELS[outcome];
  const remove = ALL_OUTCOME_LABELS.filter((label) => label !== add);
  // Only a completed message leaves the inbox. What is left in the inbox is then exactly the work
  // still outstanding, which is the entire point of labelling rather than trashing.
  if (outcome === "completed" || outcome === "calendar_completed") {
    remove.push("INBOX");
  }
  return { add: [add], remove };
}

export type EmailMessage = {
  id: string;
  threadId: string;
  from: string;
  fromName?: string;
  subject: string;
  body: string;
  internalDate?: string;
  /** Every Authentication-Results header, top (the receiving server's) first. Empty when absent. */
  authenticationResults?: string[];
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
};

export type OnboardingDecision = "trial" | "direct" | "decline";

type Classification = ModelClassification;

type CalendarEvent = ResolvedCalendarEvent;

type TalkEntry = {
  title: string;
  venue: string;
  location: string;
  date: string;
  upcoming: boolean;
};

type CommandResult = { stdout: string; stderr: string };

export type EmailAutomationSummary = {
  found: number;
  completed: number;
  failed: number;
  needs_review: number;
  skipped: number;
  errors: string[];
  /** Where this pass started reading, so a run that caught up says so in its own output. */
  scanned_since?: string;
  /** Where the watermark now stands. Absent when a failure held it back. */
  scanned_through?: string;
};

type GuidedDraftRequest = {
  purpose: EmailReplyPurpose;
  recipientName?: string;
  guidance: string;
  requiredFacts: string[];
  requiredVerbatim?: string[];
};

function loadDotEnv(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/u)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u);
    if (!match || process.env[match[1]]) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function findExecutable(candidates: string[]): string {
  for (const candidate of candidates) {
    if (candidate.includes("/") && fs.existsSync(candidate)) return candidate;
  }
  return candidates.at(-1) ?? "";
}

const GOG = findExecutable([
  process.env.GOG_BIN ?? "",
  path.join(os.homedir(), ".local", "bin", "gog"),
  "gog",
]);
const GWS = findExecutable([
  process.env.GWS_BIN ?? "",
  path.join(os.homedir(), ".npm-global", "bin", "gws"),
  "gws",
]);

/**
 * What this pass is allowed to do to a calendar, as an allowlist of verbs.
 *
 * The automation now creates events from a trusted sender's mail without a person seeing them
 * first, so the other half of that bargain has to be enforced rather than merely true today: an
 * automated pass may add to a calendar and read it, and may never take anything off it. An
 * allowlist rather than a list of forbidden verbs because the forbidden set is open-ended --
 * `delete`, `remove`, `trash`, `clear`, and whatever the CLI grows next all have to be refused,
 * and so does an `update` that empties an event out. Everything the automation actually does is
 * `calendar create` and `calendar acl insert`, so nothing legitimate is on the far side of this.
 */
const ALLOWED_CALENDAR_VERBS = new Set([
  "create",
  "list",
  "get",
  "show",
  "events",
  "acl",
]);
const ALLOWED_CALENDAR_ACL_VERBS = new Set(["insert", "list", "get"]);
const ALLOWED_CALENDAR_EVENTS_VERBS = new Set([
  "list",
  "get",
  "insert",
  "create",
]);

/**
 * Why a calendar command is refused, or undefined when it is allowed.
 *
 * Pure and exported so the rule can be asserted without a Google account -- the guarantee "this
 * automation cannot delete a calendar event" is only worth as much as its test.
 */
export function calendarCommandRefusal(args: string[]): string | undefined {
  const [head, verb, next] = args;
  if (head !== "calendar") {
    return undefined;
  }
  const describe = (): string =>
    `refusing calendar command "${args.slice(0, 3).join(" ")}": the email automation may create and read calendar entries, never delete or modify them`;
  if (!verb || !ALLOWED_CALENDAR_VERBS.has(verb)) {
    return describe();
  }
  // `calendar acl <calendarId>` is how gog lists a calendar's sharing, which is a read.
  const aclListsCalendar = Boolean(next && (next.includes("@") || next === "primary"));
  if (verb === "acl" && !(next && (ALLOWED_CALENDAR_ACL_VERBS.has(next) || aclListsCalendar))) {
    return describe();
  }
  if (verb === "events" && !(next && ALLOWED_CALENDAR_EVENTS_VERBS.has(next))) {
    return describe();
  }
  return undefined;
}

async function command(
  executable: string,
  args: string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<CommandResult> {
  // Every shell-out in this file funnels through here, which is the only place the rule can be
  // enforced once rather than remembered at each call site.
  const refusal = calendarCommandRefusal(args);
  if (refusal) {
    throw new Error(refusal);
  }
  const result = await execFileAsync(executable, args, {
    encoding: "utf8",
    timeout: options.timeout ?? 45_000,
    maxBuffer: 16 * 1024 * 1024,
    env: options.env ?? process.env,
  });
  return { stdout: result.stdout, stderr: result.stderr };
}

function parseJson<T>(text: string): T {
  const trimmed = text.trim();
  if (!trimmed) return [] as T;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first >= 0 && last > first)
      return JSON.parse(trimmed.slice(first, last + 1)) as T;
    throw new Error("Command did not return valid JSON");
  }
}

function normalizeAddress(value: string): string {
  const angle = value.match(/<([^>]+)>/u)?.[1];
  return (angle ?? value).trim().toLowerCase();
}

function displayName(value: string): string | undefined {
  const before = value
    .split("<", 1)[0]
    ?.replace(/^['"]|['"]$/gu, "")
    .trim();
  return before || undefined;
}

function firstName(message: EmailMessage): string {
  const candidate =
    message.fromName?.split(/\s+/u)[0] ?? message.from.split("@", 1)[0];
  return candidate.replace(/[^\p{L}\p{N}'-]/gu, "") || "there";
}

function allEmailAddresses(text: string): string[] {
  return [
    ...new Set(
      (text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu) ?? []).map((x) =>
        x.toLowerCase(),
      ),
    ),
  ];
}

export function authorizeClassification(
  message: EmailMessage,
  classification: ModelClassification,
  onboardingThread?: { candidate_email: string; decision: OnboardingDecision },
  calendarEditors: ReadonlySet<string> = new Set(),
): Classification {
  const sender = normalizeAddress(message.from);
  // A personal-calendar editor is as trusted as a configured sender, but only for a calendar
  // request: it is processed automatically, with no review, exactly like Zhijing's own.
  // A problem report is trusted from the same people: whoever can edit the personal calendar is
  // somebody the lab handed real work to (Zhijing's assistant, the secretary account), and a
  // report of what went wrong with that work is exactly what they should be able to send.
  const privileged =
    privilegedSenders().has(sender) ||
    ((classification.category === "calendar_event" ||
      classification.category === "error_report") &&
      calendarEditors.has(sender));
  // A task from one of the handful of configured lab addresses is taken at its word. The confidence
  // gate exists for mail from strangers, where a misread costs an unwanted action; here the sender
  // is already trusted for exactly this, and holding their requests meant every "put this in the
  // calendar" note waited on a human, which is the thing the automation exists to avoid.
  //
  // These three are the tasks people hand over by forwarding something -- a seminar announcement,
  // a talk notice, a receipt -- so the forward is the normal shape of the request and not a reason
  // to distrust it. What makes that safe is not the sender's certainty but how little each one can
  // do, and it is worth being explicit about, because "execute what this email says" would not be
  // safe and this is not that:
  //
  //   calendar_event  creates an event and only creates one. Nothing in this pass removes or
  //                   invites; a misread is a wrong row the same person deletes in the calendar UI.
  //                   Inviting attendees is `calendar.send_invite`, a separate T3 action.
  //   talk_entry      writes one row to the talk list. Same shape, same remedy.
  //   reimbursement   fills the two forms and mails the package to `adminRecipient()` -- the lab's
  //                   own admin, not a funder -- with the funding source and signature fields
  //                   deliberately left blank "for human review". The forms arrive needing a person
  //                   before they go anywhere, so the review is downstream and unavoidable rather
  //                   than something this gate was providing.
  //
  // None of the three can reach an outside party or rewrite a record on the automation's own
  // authority, which is the line. A category that could would not belong here however well the
  // sender is known -- and the extraction checks below still hold reimbursement back when the
  // numbers are incomplete, because a form with the wrong figures wastes the reviewer's time
  // whoever sent it. Authority still comes from the actual Gmail From header and never from the
  // forwarded body: the classifier prompt refuses to read instructions out of quoted text, and
  // nothing here lets content name its own category or its own sender.
  //
  // error_report sits with them for the same reason: its only effect is a copy of the email in
  // the maintainer's inbox and a one-line acknowledgement to the person who wrote it, and a
  // misread costs one email somebody skims. Holding it behind the gate is what left problem reports
  // sitting unread in the review queue, which is the failure this category exists to end.
  const trustedRequestCategory =
    classification.category === "calendar_event" ||
    classification.category === "talk_entry" ||
    classification.category === "reimbursement" ||
    classification.category === "error_report";
  const trustedRequest = trustedRequestCategory && privileged;
  if (classification.confidence < 0.8 && !trustedRequest) {
    return {
      ...classification,
      category: "unknown",
      reason: `model confidence below automation threshold: ${classification.reason}`,
    };
  }
  if (classification.category === "onboarding_followup") {
    const tracked = onboardingThread;
    // No tracked thread is still unknown: with nothing to bind the reply to, there is no candidate
    // whose record this could update, and guessing one from the sender is how the wrong person's
    // onboarding advances.
    if (!tracked) {
      return {
        ...classification,
        category: "unknown",
        reason: "onboarding follow-up matched no tracked onboarding thread",
      };
    }
    // The address it arrives from no longer has to match. The thread is the identifier: these
    // threads are looked up by `thread_id OR candidate_email` and are ones AdminBot itself opened
    // with one candidate, so a reply on one is that candidate's reply. Requiring the sender to
    // equal the tracked address held up the ordinary case -- somebody reads lab mail in Gmail and
    // replies from there, or writes back from the new university account the thread is *about* --
    // and every one of those waited on a human to read it and agree it was the same person.
    //
    // Bound to the tracked candidate rather than the sender, so a reply from a second address
    // updates the candidate the thread names instead of opening a record under whatever address
    // happened to send it. What the handler then does with the message is unchanged: it still only
    // accepts a department address that appears in the mail, which is the guard that matters.
    return {
      ...classification,
      decision: tracked.decision,
      candidateEmail: tracked.candidate_email.toLowerCase(),
      ...(sender === tracked.candidate_email.toLowerCase()
        ? {}
        : {
            reason: `${classification.reason} (replied from ${sender}, bound to the thread's candidate ${tracked.candidate_email.toLowerCase()})`,
          }),
    };
  }
  if (classification.category === "onboarding_instruction") {
    if (!onboardingSenders().has(sender)) {
      return {
        ...classification,
        category: "unknown",
        reason: "onboarding instruction is not from an authorized Gmail sender",
      };
    }
    if (!classification.decision || !classification.candidateEmail) {
      return {
        ...classification,
        category: "unknown",
        reason:
          "onboarding instruction is missing a decision or candidate email",
      };
    }
    return classification;
  }
  // A bcc closes a stage, and a closed stage stops the chase -- silently, because the failure is a
  // message that never gets sent. So it has to come from inside the lab. The roster check is done
  // by the caller (it needs the store); here we only refuse the obviously-outside case where the
  // sender is not a known address at all and the pass has no roster to consult.
  // A stranger's "it's broken" stays in the review queue: an alert path anybody on the internet
  // can trigger is a way to fill the maintainer's inbox.
  const privilegedCategory =
    classification.category === "calendar_event" ||
    classification.category === "reimbursement" ||
    classification.category === "talk_entry" ||
    classification.category === "error_report";
  if (privilegedCategory && !privileged) {
    return {
      ...classification,
      category: "unknown",
      reason: `${classification.category} request is not from an authorized Gmail sender`,
    };
  }
  return classification;
}

/** The reply a reporter gets, so they know the report reached a person and is not in a queue. */
export const ERROR_REPORT_ACK =
  "Thanks, this has been passed to the AdminBot maintainer, who will look at it and reply. " +
  "If it is urgent, message Ayush on Slack as well.";

/** Longest stretch of the reporter's email copied into the alert; the thread link has the rest. */
const ERROR_REPORT_BODY_LIMIT = 4000;

/**
 * The alert the maintainer receives for a problem report. Pure, so its content is testable.
 */
export function errorReportAlert(
  message: EmailMessage,
  reason: string,
): { subject: string; body: string } {
  const who = message.fromName ? `${message.fromName} <${message.from}>` : message.from;
  const when =
    message.internalDate && Number.isFinite(Number(message.internalDate))
      ? new Date(Number(message.internalDate)).toISOString()
    : "unknown";
  const text = message.body.trim();
  const excerpt =
    text.length > ERROR_REPORT_BODY_LIMIT
      ? `${text.slice(0, ERROR_REPORT_BODY_LIMIT)}\n[... cut; the rest is in the thread]`
      : text || "(empty body)";
  return {
    subject: `[AdminBot problem report] ${message.subject || "(no subject)"}`,
    body: [
      `${who} reported a problem by emailing AdminBot.`,
      "",
      `Subject: ${message.subject || "(no subject)"}`,
      `Received: ${when}`,
      `Why it was read as a problem report: ${reason}`,
      `Thread in the AdminBot mailbox: https://mail.google.com/mail/u/0/#all/${message.threadId}`,
      "",
      "What they wrote:",
      "",
      excerpt,
      "",
      "They were sent an acknowledgement saying the maintainer will reply.",
    ].join("\n"),
  };
}

async function draftGuidedEmail(
  message: EmailMessage,
  model: AdminBotEmailModel,
  request: GuidedDraftRequest,
): Promise<ModelEmailDraft> {
  const draft = await model.draft(message, {
    purpose: request.purpose,
    recipientName: request.recipientName,
    guidance: request.guidance,
    requiredFacts: request.requiredFacts,
  });
  const allowedText = request.requiredFacts.join("\n");
  for (const value of request.requiredVerbatim ?? []) {
    if (!draft.body.includes(value)) {
      throw new Error(
        `generated ${request.purpose} email omitted required text: ${value}`,
      );
    }
  }
  for (const url of draft.body.match(/https?:\/\/[^\s)>]+/gu) ?? []) {
    if (!allowedText.includes(url)) {
      throw new Error(
        `generated ${request.purpose} email introduced an unapproved link`,
      );
    }
  }
  for (const email of allEmailAddresses(draft.body)) {
    if (!allowedText.toLowerCase().includes(email)) {
      throw new Error(
        `generated ${request.purpose} email introduced an unapproved address`,
      );
    }
  }
  if (!draft.body.trimEnd().endsWith("Zhijing")) {
    throw new Error(
      `generated ${request.purpose} email omitted the required sender signature`,
    );
  }
  return draft;
}
/**
 * Exported for the watermark tests. Whether the mailbox scan resumes is the difference between a
 * missed hour and a message nobody ever reads, so it is worth pinning without a Gmail account.
 */
export class StateStore {
  readonly db: DatabaseSync;

  constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS adminbot_email_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        subject TEXT,
        category TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        received_at TEXT,
        resolved_at TEXT,
        resolved_by TEXT,
        resolution TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adminbot_email_effects (
        message_id TEXT NOT NULL,
        effect_key TEXT NOT NULL,
        status TEXT NOT NULL,
        result_json TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(message_id, effect_key)
      );
      CREATE TABLE IF NOT EXISTS adminbot_onboarding_threads (
        thread_id TEXT PRIMARY KEY,
        candidate_email TEXT NOT NULL,
        decision TEXT NOT NULL,
        source_message_id TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adminbot_email_scan (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        scanned_through TEXT NOT NULL
      );
    `);
    ensureAdminBotEmailReviewSchema(this.db);
  }

  close(): void {
    this.db.close();
  }

  /**
   * How far the mailbox has been read, as a point this pass may resume from.
   *
   * Undefined on a mailbox this box has never scanned, which the caller turns into the default
   * one-hour window rather than a first run that reads the whole archive.
   */
  scannedThrough(): Date | undefined {
    const row = this.db
      .prepare("SELECT scanned_through FROM adminbot_email_scan WHERE id = 1")
      .get() as { scanned_through?: string } | undefined;
    const at = row?.scanned_through
      ? Date.parse(row.scanned_through)
      : Number.NaN;
    return Number.isNaN(at) ? undefined : new Date(at);
  }

  /**
   * Move the watermark forward, never back.
   *
   * Only advanced by a pass that finished with nothing failed: a failure means some message in that
   * window has not been dealt with, and moving the mark past it is the silent drop this watermark
   * exists to stop. Monotonic because two passes overlapping -- a manual run beside the cron --
   * must not rewind the mailbox.
   */
  markScannedThrough(at: Date): void {
    this.db
      .prepare(
        `INSERT INTO adminbot_email_scan (id, scanned_through) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET scanned_through=excluded.scanned_through
         WHERE excluded.scanned_through > adminbot_email_scan.scanned_through`,
      )
      .run(at.toISOString());
  }

  /**
   * Whether this message has already reached a terminal state.
   *
   * Asked before the classifier rather than only inside `begin`, which is where the same question
   * used to be settled: the window can now overlap by design, so a message already dealt with must
   * cost a row lookup and not a 122B model call. `failed` can be retried; `processing` needs
   * reconciliation before a replay because its external effect may already have happened.
   */
  isSettled(messageId: string): boolean {
    const status = this.status(messageId);
    return (
      status === "completed" ||
      status === "needs_review" ||
      status === "reviewed"
    );
  }

  status(messageId: string): string | undefined {
    return (this.db.prepare("SELECT status FROM adminbot_email_messages WHERE message_id = ?")
      .get(messageId) as { status?: string } | undefined)?.status;
  }

  hasInProgressMessages(): boolean {
    return Boolean(
      this.db.prepare("SELECT 1 FROM adminbot_email_messages WHERE status = 'processing' LIMIT 1").get(),
    );
  }

  getOnboarding(
    threadId: string,
  ): { candidate_email: string; decision: OnboardingDecision } | undefined {
    return this.db
      .prepare(
        "SELECT candidate_email, decision FROM adminbot_onboarding_threads WHERE thread_id = ? OR candidate_email = ?",
      )
      .get(threadId, threadId) as
      { candidate_email: string; decision: OnboardingDecision } | undefined;
  }

  saveOnboarding(
    threadId: string,
    candidateEmail: string,
    decision: OnboardingDecision,
    sourceId: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO adminbot_onboarding_threads
      (thread_id, candidate_email, decision, source_message_id, status, updated_at)
      VALUES (?, ?, ?, ?, 'waiting', ?)
      ON CONFLICT(thread_id) DO UPDATE SET candidate_email=excluded.candidate_email,
        decision=excluded.decision, source_message_id=excluded.source_message_id,
        status='waiting', updated_at=excluded.updated_at`,
      )
      .run(
        threadId,
        candidateEmail,
        decision,
        sourceId,
        new Date().toISOString(),
      );
  }

  // Takes a bare {category, reason} rather than a Classification: the recording-notice branch below
  // never consults the model, so it has no model classification to hand over.
  begin(
    message: EmailMessage,
    classification: { category: string; reason: string },
  ): boolean {
    const claimed = this.db
      .prepare(
        `INSERT INTO adminbot_email_messages
      (message_id, thread_id, sender, subject, category, status, reason, attempts, received_at,
       updated_at)
      VALUES (?, ?, ?, ?, ?, 'processing', ?, 1, ?, ?)
      ON CONFLICT(message_id) DO UPDATE SET status='processing', category=excluded.category,
        thread_id=excluded.thread_id, sender=excluded.sender, subject=excluded.subject,
        reason=excluded.reason, received_at=COALESCE(excluded.received_at, received_at),
        attempts=adminbot_email_messages.attempts + 1, last_error=NULL,
        resolved_at=NULL, resolved_by=NULL, resolution=NULL, updated_at=excluded.updated_at
      WHERE adminbot_email_messages.status NOT IN
        ('completed', 'needs_review', 'reviewed', 'processing')`,
      )
      .run(
        message.id,
        message.threadId,
        message.from,
        message.subject,
        classification.category,
        classification.reason,
        message.internalDate && Number.isFinite(Number(message.internalDate))
          ? new Date(Number(message.internalDate)).toISOString()
          : null,
        new Date().toISOString(),
      ).changes;
    return claimed === 1;
  }

  attempts(messageId: string): number {
    const row = this.db
      .prepare("SELECT attempts FROM adminbot_email_messages WHERE message_id = ?")
      .get(messageId) as { attempts?: number } | undefined;
    return row?.attempts ?? 0;
  }

  finish(
    messageId: string,
    status: "completed" | "failed" | "needs_review",
    error?: string,
  ): void {
    this.db
      .prepare(
        "UPDATE adminbot_email_messages SET status=?, last_error=?, updated_at=? WHERE message_id=?",
      )
      .run(status, error ?? null, new Date().toISOString(), messageId);
  }

  async effect<T>(
    messageId: string,
    key: string,
    operation: () => Promise<T>,
  ): Promise<T | undefined> {
    const claimed = this.db
      .prepare(
        `INSERT INTO adminbot_email_effects(message_id,effect_key,status,updated_at)
      VALUES (?,?,'started',?) ON CONFLICT(message_id,effect_key) DO NOTHING`,
      )
      .run(messageId, key, new Date().toISOString()).changes;
    if (claimed !== 1) {
      const existing = this.db
        .prepare(
          "SELECT status, result_json FROM adminbot_email_effects WHERE message_id=? AND effect_key=?",
        )
        .get(messageId, key) as
        | { status: string; result_json?: string }
        | undefined;
      if (existing?.status === "completed") {
        return existing.result_json
          ? (JSON.parse(existing.result_json) as T)
          : undefined;
      }
      throw new Error(
        `effect ${key} was started previously; manual review prevents a duplicate`,
      );
    }
    const result = await operation();
    this.db
      .prepare(
        "UPDATE adminbot_email_effects SET status='completed',result_json=?,updated_at=? WHERE message_id=? AND effect_key=?",
      )
      .run(
        JSON.stringify(result ?? null),
        new Date().toISOString(),
        messageId,
        key,
      );
    return result;
  }
}

export class GoogleClient {
  private args(args: string[]): string[] {
    return [...args, "--account", botEmail(), "--json", "--no-input"];
  }

  async search(since: Date): Promise<EmailMessage[]> {
    const result = await command(
      GOG,
      this.args([
        "gmail",
        "messages",
        "search",
        gmailScanQuery(since),
        "--max",
        "100",
        "--full",
        "--results-only",
      ]),
      { timeout: 60_000 },
    );
    const payload = parseJson<unknown>(result.stdout);
    const rows = Array.isArray(payload)
      ? payload
      : ((payload as { messages?: unknown[] })?.messages ??
        (payload as { results?: unknown[] })?.results ??
        []);
    return rows
      .map((row) => normalizeMessage(row))
      .filter((row): row is EmailMessage => Boolean(row));
  }

  async raw(messageId: string): Promise<Record<string, unknown>> {
    const result = await command(
      GOG,
      this.args([
        "gmail",
        "raw",
        messageId,
        "--format",
        "full",
        "--results-only",
      ]),
    );
    return parseJson<Record<string, unknown>>(result.stdout);
  }

  async reply(messageId: string, body: string): Promise<unknown> {
    const result = await command(
      GOG,
      this.args(["gmail", "reply", messageId, "--body", body, "--no-quote"]),
    );
    return parseJson(result.stdout);
  }

  async send(
    to: string,
    subject: string,
    body: string,
    attachments: string[] = [],
  ): Promise<unknown> {
    const args = [
      "gmail",
      "send",
      "--to",
      to,
      "--subject",
      subject,
      "--body",
      body,
    ];
    // These bodies are model-drafted prose rather than template copy, so they carry no bullet
    // syntax -- but they hit the same delivery wrap, which turns a drafted paragraph into ragged
    // ~70-character lines. The renderer handles a paragraphs-only body fine.
    const html = renderEmailBodyHtml(body);
    if (html) {
      args.push("--body-html", html);
    }
    for (const attachment of attachments) args.push("--attach", attachment);
    const result = await command(GOG, this.args(args), { timeout: 60_000 });
    return parseJson(result.stdout);
  }

  async markRead(messageId: string): Promise<void> {
    await command(GOG, this.args(["gmail", "mark-read", messageId]));
  }

  /**
   * Create whichever outcome labels the mailbox does not have yet.
   *
   * Once per run, not once per message: labels are a property of the mailbox, and re-checking
   * three of them for every message would be forty API calls an hour to learn nothing. Gmail
   * rejects a duplicate label rather than returning the existing one, so this reads the list
   * first instead of creating blindly and swallowing the error -- swallowing it would also
   * swallow a genuine permissions failure, and then every file below would fail one at a time
   * with a confusing message.
   */
  async ensureOutcomeLabels(): Promise<void> {
    const result = await command(
      GOG,
      this.args(["gmail", "labels", "list", "--results-only"]),
    );
    const payload = parseJson<unknown>(result.stdout);
    const rows = Array.isArray(payload)
      ? payload
      : ((payload as { labels?: unknown[] })?.labels ?? []);
    const existing = new Set(
      rows.flatMap((row) => {
        const name =
          row && typeof row === "object"
            ? (row as { name?: unknown }).name
            : undefined;
        return typeof name === "string" && name ? [name] : [];
      }),
    );
    for (const label of ALL_OUTCOME_LABELS) {
      if (existing.has(label)) {
        continue;
      }
      await command(GOG, this.args(["gmail", "labels", "create", label]));
    }
  }

  /**
   * File a message under its outcome.
   *
   * The other two outcome labels are always removed, so a message that failed last hour and was
   * handled this hour does not carry both. Only a completed message leaves the inbox: the whole
   * point is that what remains in the inbox is what still needs a person.
   */
  /** Owners and writers of a calendar, from its ACL (a read; see calendarEditorAddresses). */
  async calendarEditors(calendarId: string): Promise<Set<string>> {
    const result = await command(GOG, this.args(["calendar", "acl", calendarId, "--json"]));
    return calendarEditorAddresses(
      JSON.parse(result.stdout || "{}"),
      process.env.GOG_ACCOUNT ?? process.env.ADMINBOT_BOT_EMAIL,
    );
  }

  async file(messageId: string, outcome: EmailOutcome): Promise<void> {
    const { add, remove } = outcomeLabelChange(outcome);
    await command(
      GOG,
      this.args([
        "gmail",
        "messages",
        "modify",
        messageId,
        "--add",
        add.join(","),
        "--remove",
        remove.join(","),
      ]),
    );
  }

  async createEvent(
    event: CalendarEvent,
    calendarId: string,
  ): Promise<unknown> {
    const args = [
      "calendar",
      "create",
      calendarId,
      "--summary",
      event.summary,
      "--from",
      event.start,
      "--to",
      event.end,
      // Silent: AdminBot's calendar writes never email anyone (connectors/gog.ts).
      "--send-updates",
      "none",
    ];
    if (event.allDay) {
      args.push("--all-day");
    } else {
      args.push(
        "--start-timezone",
        event.startTimeZone ?? DEFAULT_TIMEZONE,
        "--end-timezone",
        event.endTimeZone ?? event.startTimeZone ?? DEFAULT_TIMEZONE,
      );
    }
    if (event.description) args.push("--description", event.description);
    if (event.location) args.push("--location", event.location);
    const result = await command(GOG, this.args(args));
    return parseJson(result.stdout);
  }

  async addCalendarReader(email: string): Promise<unknown> {
    const result = await command(
      GWS,
      [
        "calendar",
        "acl",
        "insert",
        "--params",
        // Silent: AdminBot's calendar writes never email anyone (connectors/gog.ts).
        JSON.stringify({
          calendarId: jinesisCalendar(),
          sendNotifications: false,
        }),
        "--json",
        JSON.stringify({
          role: "reader",
          scope: { type: "user", value: email },
        }),
      ],
      { timeout: 45_000 },
    );
    return parseJson(result.stdout);
  }

  /**
   * The mail's image attachments, read into memory for the local model.
   *
   * Bounded because they go into one request: a handful of screenshots is what a calendar request
   * carries, and a 40 MB photo dump is not one. Anything over the bounds is skipped rather than
   * failing the message -- the text may still be enough.
   */
  async imageAttachments(message: EmailMessage): Promise<ModelImage[]> {
    const raw = await this.raw(message.id);
    const parts = collectAttachmentParts(raw)
      .filter((part) => IMAGE_MIME_TYPES.has(part.mimeType))
      .filter((part) => part.size <= MAX_IMAGE_BYTES)
      .slice(0, MAX_IMAGES);
    if (parts.length === 0) return [];
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "adminbot-images-"),
    );
    try {
      const images: ModelImage[] = [];
      for (const [index, part] of parts.entries()) {
        const destination = path.join(directory, `image-${index + 1}`);
        await command(
          GOG,
          this.args([
            "gmail",
            "attachment",
            message.id,
            part.attachmentId,
            "--out",
            destination,
          ]),
          { timeout: 60_000 },
        );
        images.push({
          mimeType: part.mimeType,
          base64: fs.readFileSync(destination).toString("base64"),
        });
      }
      return images;
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }

  async downloadAttachments(
    message: EmailMessage,
    directory: string,
  ): Promise<string[]> {
    const raw = await this.raw(message.id);
    const parts = collectAttachmentParts(raw);
    const files: string[] = [];
    for (const [index, part] of parts.entries()) {
      const safeName = path.basename(
        part.filename || `attachment-${index + 1}`,
      );
      const destination = path.join(directory, safeName);
      await command(
        GOG,
        this.args([
          "gmail",
          "attachment",
          message.id,
          part.attachmentId,
          "--out",
          destination,
        ]),
        {
          timeout: 60_000,
        },
      );
      files.push(destination);
    }
    return files;
  }
}

function normalizeMessage(value: unknown): EmailMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const id = String(row.id ?? row.messageId ?? "");
  if (!id) return undefined;
  const rawFrom = String(
    row.from ?? row.sender ?? headerValue(row, "From") ?? "",
  );
  return {
    id,
    threadId: String(row.threadId ?? row.thread_id ?? id),
    from: normalizeAddress(rawFrom),
    fromName: displayName(rawFrom),
    subject: String(row.subject ?? headerValue(row, "Subject") ?? ""),
    body: String(row.body ?? row.text ?? row.snippet ?? ""),
    internalDate: row.internalDate ? String(row.internalDate) : undefined,
    authenticationResults: headerValues(row, "Authentication-Results"),
    ...optionalHeader(row, "replyTo", "Reply-To"),
    ...optionalHeader(row, "inReplyTo", "In-Reply-To"),
    ...optionalHeader(row, "references", "References"),
  };
}

function headerValue(row: Record<string, unknown>, name: string): unknown {
  return headerValues(row, name)[0];
}

/**
 * Every value of one header, in message order, from Gmail's ordered `payload.headers` list only.
 *
 * Order is what makes Authentication-Results trustworthy: the top one is the one Gmail added on
 * receipt. A flat map of header names loses that order (and which copy is whose), so it is not
 * read; a message in that shape has no headers, and so reads as unauthenticated.
 */
function headerValues(row: Record<string, unknown>, name: string): string[] {
  const wanted = name.toLowerCase();
  const list = (row.payload as { headers?: unknown } | undefined)?.headers;
  if (!Array.isArray(list)) {
    return [];
  }
  const values: string[] = [];
  for (const header of list as Array<{ name?: unknown; value?: unknown }>) {
    if (
      typeof header?.name === "string" &&
      header.name.toLowerCase() === wanted &&
      typeof header.value === "string"
    ) {
      values.push(header.value);
    }
  }
  return values;
}

/** The headers sender evidence is built from, read from a Gmail API message. */
export function reminderReplyHeaders(
  row: Record<string, unknown>,
): Pick<EmailMessage, "authenticationResults" | "replyTo" | "inReplyTo" | "references"> {
  return {
    authenticationResults: headerValues(row, "Authentication-Results"),
    ...optionalHeader(row, "replyTo", "Reply-To"),
    ...optionalHeader(row, "inReplyTo", "In-Reply-To"),
    ...optionalHeader(row, "references", "References"),
  };
}

function optionalHeader<K extends "replyTo" | "inReplyTo" | "references">(
  row: Record<string, unknown>,
  key: K,
  name: string,
): Partial<Record<K, string>> {
  const value = headerValue(row, name);
  return typeof value === "string" && value.trim()
    ? ({ [key]: value.trim() } as Partial<Record<K, string>>)
    : {};
}

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 4;

type AttachmentPart = {
  filename: string;
  attachmentId: string;
  mimeType: string;
  size: number;
};

function collectAttachmentParts(
  raw: Record<string, unknown>,
): AttachmentPart[] {
  const result: AttachmentPart[] = [];
  const visit = (part: unknown): void => {
    if (!part || typeof part !== "object") return;
    const item = part as Record<string, unknown>;
    const body = item.body as
      | { attachmentId?: string; size?: number }
      | undefined;
    const attachmentId = body?.attachmentId;
    const filename = String(item.filename ?? "");
    if (attachmentId)
      result.push({
        filename,
        attachmentId,
        mimeType: String(item.mimeType ?? "").toLowerCase(),
        size: Number(body?.size ?? 0),
      });
    for (const child of (item.parts as unknown[] | undefined) ?? [])
      visit(child);
  };
  visit(raw.payload ?? raw);
  return result;
}

// The model names zones from its own knowledge and sometimes invents one -- "Europe/Frankfurt" for
// a Frankfurt departure. validTimeZone drops those; resolveCalendarEvent then falls back to the
// airport table, a zone the email states, or the calendar's zone, in that order.
export { validTimeZone };

/**
 * Which calendar a request may write to.
 *
 * The personal calendar is one person's, so only the configured lab senders may put something on
 * it; anybody else asking for it is held for a person rather than quietly moved onto the lab
 * calendar, which every member can read -- a flight itinerary landing there is the leak this
 * whole split exists to prevent.
 */
export function resolveCalendarTarget(
  sender: string,
  requested: "personal" | "lab",
  privileged: ReadonlySet<string> = privilegedSenders(),
): "personal" | "lab" {
  const address = normalizeAddress(sender);
  if (requested === "personal" && !privileged.has(address)) {
    throw new Error(
      `personal-calendar request from ${address}, who is not a configured sender; queued for review`,
    );
  }
  return requested;
}

async function extractCalendarRequest(
  message: EmailMessage,
  model: AdminBotEmailModel,
  google: GoogleClient,
): Promise<{ calendar: "personal" | "lab"; events: CalendarEvent[] }> {
  const images = await google.imageAttachments(message);
  return calendarEventsFromRequest(await model.calendar(message, images));
}

/**
 * The model's calendar request with every event's times placed in the right zones. Exported so
 * the replay harness (adminbot-calendar-email-replay.ts) runs the same step a live pass does.
 */
export function calendarEventsFromRequest(request: ModelCalendarRequest): {
  calendar: "personal" | "lab";
  events: CalendarEvent[];
} {
  // The personal calendar is kept in Toronto time (see the calendar-email skill), and so is the lab
  // calendar; an event with no zone and no place is read in that zone and says so in its notes.
  const events = request.events
    .filter((event) => event.summary && event.start && event.end)
    .map((event) => {
      const resolved = resolveCalendarEvent(event, DEFAULT_TIMEZONE);
      for (const correction of resolved.corrections) {
        console.warn(`[adminbot-email] calendar zone corrected (${event.summary}): ${correction}`);
      }
      return resolved.event;
    });
  return { calendar: request.calendar, events };
}

async function extractTalk(
  message: EmailMessage,
  model: AdminBotEmailModel,
): Promise<TalkEntry | undefined> {
  try {
    const talk = await model.talk(
      message,
      new Date().toISOString().slice(0, 10),
    );
    return talk.title && talk.venue && talk.date ? talk : undefined;
  } catch {
    return undefined;
  }
}

export function formatTalkLatex(talk: TalkEntry): string {
  const prefix = talk.upcoming ? "(Upcoming) " : "";
  const context = [talk.venue, talk.location].filter(Boolean).join(", ");
  return `\\item \\cvtalk{${escapeLatex(talk.title)}}{${escapeLatex(prefix + context)}}{${escapeLatex(talk.date)}}`;
}

function escapeLatex(value: string): string {
  return value.replace(/([%$#&_{}])/gu, "\\$1");
}

async function extractText(files: string[]): Promise<string> {
  if (!files.length) return "";
  const helper = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    "adminbot-reimbursement-from-email.py",
  );
  const result = await command("python3", [helper, "extract", ...files], {
    timeout: 90_000,
  });
  return result.stdout;
}

async function prepareReimbursement(
  message: EmailMessage,
  google: GoogleClient,
  directory: string,
  model: AdminBotEmailModel,
): Promise<string[]> {
  const attachments = await google.downloadAttachments(message, directory);
  const driveFiles = await downloadLinkedDriveFiles(
    `${message.subject}\n${message.body}`,
    directory,
  );
  const supportingFiles = [...new Set([...attachments, ...driveFiles])];
  const extracted = await extractText(supportingFiles);
  const data = await model.reimbursement(message, extracted);
  const missing = [
    ["claimant name", data.claimant_name],
    ["claimant email", data.claimant_email],
    ["claimant address", data.claimant_address],
    ["claimant title", data.claimant_title],
    ["travel period", data.travel_period || data.trip_dates],
    ["trip title", data.trip_title],
    ["trip location", data.trip_location],
    ["purpose", data.purpose],
  ]
    .filter(([, value]) => !String(value ?? "").trim())
    .map(([label]) => label);
  if (
    !data.expenses.length ||
    data.expenses.every((expense) => expense.amount === 0)
  ) {
    missing.push("at least one non-zero expense");
  }
  const requestedCurrency =
    data.currency === "OTHER"
      ? data.other_currency?.trim().toUpperCase()
      : data.currency;
  if (!requestedCurrency) {
    missing.push("requested reimbursement currency");
  }
  if (missing.length) {
    throw new Error(
      `reimbursement requires manual review; missing ${missing.join(", ")}`,
    );
  }
  if (data.expenses.length > 30) {
    throw new Error(
      "reimbursement requires manual review; the Compute Expense Form supports at most 30 expense rows",
    );
  }
  const mismatchedCurrencies = data.expenses
    .map((expense) => expense.currency?.trim().toUpperCase())
    .filter((currency): currency is string =>
      Boolean(currency && currency !== requestedCurrency),
    );
  if (mismatchedCurrencies.length) {
    throw new Error(
      `reimbursement requires manual review; expense amounts must be converted to ${requestedCurrency} before the forms are filled`,
    );
  }
  const fillData = {
    ...data,
    prepared_date: new Date().toISOString().slice(0, 10),
    supporting_files: supportingFiles.map((file) => path.basename(file)),
  };
  const input = path.join(directory, "reimbursement.json");
  fs.writeFileSync(input, JSON.stringify(fillData, null, 2));
  const helper = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    "adminbot-reimbursement-from-email.py",
  );
  const outputDir = path.join(directory, "forms");
  fs.mkdirSync(outputDir, { recursive: true });
  const result = await command("python3", [helper, "fill", input, outputDir], {
    timeout: 90_000,
  });
  const output = parseJson<{ files: string[] }>(result.stdout);
  return [...output.files, ...supportingFiles];
}

const SLACK_SECRET_FIELDS = [
  "botToken",
  "appToken",
  "userToken",
  "signingSecret",
] as const;

async function resolveSlackSecretRefs(
  sourceConfig: OpenClawConfig,
  env: NodeJS.ProcessEnv,
): Promise<OpenClawConfig> {
  const resolvedConfig = structuredClone(sourceConfig);
  const slack = resolvedConfig.channels?.slack;
  if (!slack) return resolvedConfig;

  const entries: Array<Record<string, unknown>> = [
    slack as Record<string, unknown>,
    ...Object.values(slack.accounts ?? {}).map(
      (account) => account as Record<string, unknown>,
    ),
  ];
  for (const entry of entries) {
    for (const field of SLACK_SECRET_FIELDS) {
      if (entry[field] === undefined) continue;
      const value = await resolveSecretInputString({
        config: sourceConfig,
        value: entry[field],
        env,
      });
      if (value) entry[field] = value;
      else delete entry[field];
    }
  }
  return resolvedConfig;
}

export async function resolveEmailAutomationSlackAccount(
  params: {
    cfg?: OpenClawConfig;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const sourceConfig = params.cfg ?? loadConfig({ skipPluginValidation: true });
  const resolvedConfig = await resolveSlackSecretRefs(
    sourceConfig,
    params.env ?? process.env,
  );
  return resolveSlackAccount({ cfg: resolvedConfig });
}

async function inviteTrial(email: string): Promise<unknown> {
  const account = await resolveEmailAutomationSlackAccount();
  if (!account.botToken) throw new Error("Slack bot token is not configured");
  return getSlackWriteClient(account.botToken).apiCall(
    "conversations.inviteShared",
    {
      channel: slackChannel(),
      emails: [email],
      external_limited: true,
    },
  );
}

async function inviteFullMember(email: string): Promise<unknown> {
  const account = await resolveEmailAutomationSlackAccount();
  if (!account.userToken)
    throw new Error("Slack user token is required for admin.users.invite");
  const client = getSlackWriteClient(account.userToken);
  const auth = await client.auth.test();
  const teamId = auth.team_id;
  if (!teamId) throw new Error("Slack auth.test did not return a team_id");
  return client.apiCall("admin.users.invite", {
    team_id: teamId,
    email,
    channel_ids: [slackChannel()],
  });
}

function extractResultThreadId(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const row = result as Record<string, unknown>;
  return (
    String(
      row.threadId ??
        row.thread_id ??
        (row.message as Record<string, unknown> | undefined)?.threadId ??
        "",
    ) || undefined
  );
}

/**
 * Close the PaperFlow stage a bcc'd venue mail proves has happened.
 *
 * Three gates before anything is written, in cheapening order: the sender has to be somebody in
 * the lab, the model has to pick a paper out of the closed candidate set, and the pick has to
 * survive being re-checked against that set. Failing any of them raises "queued for review",
 * which the caller turns into a needs-review label rather than a failure -- an unmatched bcc is
 * not an error, it is a message a human should glance at.
 */
async function recordPaperflowBcc(
  message: EmailMessage,
  model: AdminBotEmailModel,
  databasePath: string,
): Promise<{ paperId: string; stage: string; confidence: number }> {
  const { service, store, close } = createAdminBotSqliteService({
    databasePath,
  });
  try {
    const sender = normalizeAddress(message.from);
    const known = store
      .listLabMembers()
      .some((member) =>
        [member.email, member.calendar_email, member.correspondence_email]
          .filter((address): address is string => Boolean(address))
          .some((address) => address.trim().toLowerCase() === sender),
      );
    if (!known && !privilegedSenders().has(sender)) {
      throw new Error(
        `paperflow bcc from ${sender} is not a lab address; queued for review rather than closing a stage`,
      );
    }

    const open = service.collectPaperflowStageNudges();
    if (!open.ok) {
      throw new Error(open.error.message);
    }
    const candidates: PaperflowCandidate[] = open.payload.items.map((item) => {
      const paper = store.getPaper(item.paper_id);
      const submissionId = store
        .listPaperSlots(item.paper_id)
        .find(
          (row) => row.slot === "submission_id" && row.status === "provided",
        )?.value_text;
      const candidate: PaperflowCandidate = {
        paperId: item.paper_id,
        title: item.title,
        openStage: item.stage,
        authors: paper?.authors ?? [],
      };
      // The venue name and the submission id are the two strongest signals the matcher has after
      // the title, so they are attached when the lab has them and left off when it does not --
      // an empty string would read as "this paper has no venue" rather than "we never recorded it".
      if (item.venue) {
        candidate.venue = item.venue;
      }
      if (submissionId) {
        candidate.submissionId = submissionId;
      }
      return candidate;
    });

    const match = await model.paperflowEvidence(message, candidates);
    if (!match.paperId || !match.stage) {
      throw new Error(
        `paperflow bcc matched no open paper (${match.reason}); queued for review`,
      );
    }
    // The model was constrained to this set, but a constrained decode is a strong hint rather than
    // a guarantee, and the cost of trusting it wrongly is a paper nobody chases again.
    const candidate = candidates.find(
      (entry) => entry.paperId === match.paperId,
    );
    if (!candidate) {
      throw new Error(
        `paperflow bcc named a paper that has no open stage (${match.paperId}); queued for review`,
      );
    }
    // Held before the guard narrows it: after the narrowing the name is unavailable to quote back,
    // and "that is not a stage" is only useful if it says which one was meant.
    const namedStage: string = match.stage;
    if (!isAdminBotPaperflowStage(match.stage)) {
      throw new Error(
        `${namedStage} is not a PaperFlow stage; queued for review`,
      );
    }
    if (match.stage !== candidate.openStage) {
      throw new Error(
        `paperflow bcc named ${namedStage} but ${candidate.title} is waiting on ${candidate.openStage}; queued for review`,
      );
    }
    if (match.confidence < adminBotPaperflowEvidenceMinConfidence) {
      throw new Error(
        `paperflow bcc match was only ${Math.round(match.confidence * 100)}% confident on ${candidate.title}; queued for review`,
      );
    }

    const recorded = service.recordPaperflowEvidence({
      paperId: match.paperId,
      stage: match.stage,
      messageId: message.id,
      subject: message.subject,
      sender,
      confidence: match.confidence,
      recordedBy: "email_bcc",
      actor: "email_automation",
    });
    if (!recorded.ok) {
      throw new Error(recorded.error.message);
    }
    return {
      paperId: match.paperId,
      stage: match.stage,
      confidence: match.confidence,
    };
  } finally {
    close();
  }
}

/** Failed passes after which a message is parked for review instead of retried again. */
const EMAIL_MAX_ATTEMPTS = 24;

async function processMessage(
  message: EmailMessage,
  classification: Classification,
  state: StateStore,
  google: GoogleClient,
  model: AdminBotEmailModel,
  databasePath: string,
  calendarEditors: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  if (!(await state.begin(message, classification))) return false;
  try {
    if (classification.category === "unknown") {
      await state.finish(message.id, "needs_review", classification.reason);
      return true;
    }
    if (classification.category === "student_reachout") {
      const draft = await draftGuidedEmail(message, model, {
        purpose: "student_outreach",
        recipientName: firstName(message),
        guidance:
          "Acknowledge specific stated interests, explain that project matching happens through the application form, and invite an application without promising a position.",
        requiredFacts: [
          `The application form is ${APPLICATION_FORM}.`,
          "Submitting the form lets the lab match interests and skills to suitable projects.",
        ],
        requiredVerbatim: [APPLICATION_FORM],
      });
      await state.effect(message.id, "student_reply", () =>
        google.reply(message.id, draft.body),
      );
    } else if (classification.category === "onboarding_instruction") {
      const email = classification.candidateEmail;
      if (!email || !classification.decision) {
        throw new Error(
          "trusted onboarding email is missing a candidate email or decision",
        );
      }
      if (classification.decision === "trial") {
        await state.effect(message.id, "slack_connect", () =>
          inviteTrial(email),
        );
        await state.effect(message.id, "calendar_reader", () =>
          google.addCalendarReader(email),
        );
      } else if (classification.decision === "direct") {
        const draft = await draftGuidedEmail(message, model, {
          purpose: "direct_onboarding",
          recipientName: classification.candidateName ?? undefined,
          guidance:
            "Welcome the candidate and clearly sequence the department-email, reply, Slack, calendar, and member-account onboarding steps.",
          // The lab files the CS account request itself (the DCS roster sheet, see
          // extensions/adminbot/src/workflows/onboarding/dcs-roster-sheet.ts), so this copy must
          // not send anybody to a form. It used to name the Microsoft form and pin its URL in
          // requiredVerbatim, which would now be an instruction to duplicate a request the lab has
          // already made -- under a username the lab did not choose.
          requiredFacts: [
            `The recipient is ${email}.`,
            "The lab requests their @cs.toronto.edu account for them. There is no form for them to fill in and nothing for them to do yet.",
            `The account name and a temporary password arrive in a separate email from ${botEmail()} once the request is filed; the department creates the account from it, which usually takes a few working days.`,
            `Once the account works, send the @cs.toronto.edu address from this same mailbox — reply to this thread, or email ${botEmail()} — before the full Slack invitation is sent.`,
            "The Slack invitation is issued automatically on that reply; no lab admin has to be emailed.",
            `Create a member account at ${CONTROL_UI_URL} and work through the onboarding guide there.`,
            "Calendar access is part of onboarding.",
          ],
          requiredVerbatim: ["@cs.toronto.edu", botEmail(), CONTROL_UI_ORIGIN],
        });
        const sent = await state.effect(message.id, "direct_instructions", () =>
          google.send(email, draft.subject, draft.body),
        );
        const threadId = extractResultThreadId(sent) ?? message.threadId;
        await state.saveOnboarding(threadId, email, "direct", message.id);
        await state.effect(message.id, "calendar_reader", () =>
          google.addCalendarReader(email),
        );
      } else {
        const draft = await draftGuidedEmail(message, model, {
          purpose: "decline_candidate",
          recipientName: classification.candidateName ?? undefined,
          guidance:
            "Politely communicate the decline, thank the candidate, avoid unsupported evaluation details, and do not imply a future offer.",
          requiredFacts: [
            `The recipient is ${email}.`,
            "The lab is not offering a position at this time.",
          ],
        });
        await state.effect(message.id, "decline_email", () =>
          google.send(email, draft.subject, draft.body),
        );
      }
    } else if (classification.category === "onboarding_followup") {
      const addresses = [
        normalizeAddress(message.from),
        ...allEmailAddresses(message.body),
      ];
      const dcs = addresses.find((email) => email.endsWith("@cs.toronto.edu"));
      if (!dcs) {
        const draft = await draftGuidedEmail(message, model, {
          purpose: "request_department_email",
          recipientName: firstName(message),
          guidance:
            "Explain the remaining department-account dependency and ask for a reply in this thread after the address is ready.",
          requiredFacts: [
            "The department sends the account-creation instructions.",
            `The candidate must send the new @cs.toronto.edu address from this same mailbox, in this thread or to ${botEmail()}.`,
            "The full Slack invitation is issued automatically after that reply; no lab admin has to be emailed.",
          ],
          requiredVerbatim: ["@cs.toronto.edu", botEmail()],
        });
        await state.effect(message.id, "request_dcs_email", () =>
          google.reply(message.id, draft.body),
        );
      } else {
        await state.effect(message.id, "full_slack_invite", () =>
          inviteFullMember(dcs),
        );
        await state.effect(message.id, "calendar_reader_dcs", () =>
          google.addCalendarReader(dcs),
        );
        const draft = await draftGuidedEmail(message, model, {
          purpose: "confirm_onboarding",
          recipientName: firstName(message),
          guidance:
            "Confirm completion concisely, state which address received the Slack invitation and calendar access, and point at the member account as the remaining step.",
          requiredFacts: [
            `The full Jinesis AI Lab Slack invitation was sent to ${dcs}.`,
            `Calendar reader access was granted to ${dcs}.`,
            `The remaining step is to create a member account at ${CONTROL_UI_URL} and follow the onboarding guide there.`,
          ],
          requiredVerbatim: [dcs, CONTROL_UI_ORIGIN],
        });
        await state.effect(message.id, "onboarding_complete_reply", () =>
          google.reply(message.id, draft.body),
        );
      }
    } else if (classification.category === "calendar_event") {
      const request = await extractCalendarRequest(message, model, google);
      if (request.events.length === 0)
        throw new Error(
          "calendar request is missing a parseable event title or date; queued for review",
        );
      const target = resolveCalendarTarget(
        message.from,
        request.calendar,
        new Set([...privilegedSenders(), ...calendarEditors]),
      );
      const calendarId =
        target === "personal" ? personalCalendar() : jinesisCalendar();
      // One effect per event. The first keeps the old key, so a message that was mid-retry across
      // this change is not created twice; the rest are numbered after it.
      for (const [index, event] of request.events.entries()) {
        await state.effect(
          message.id,
          index === 0 ? "calendar_create" : `calendar_create_${index + 1}`,
          () => google.createEvent(event, calendarId),
        );
      }
    } else if (classification.category === "talk_entry") {
      if (!privilegedSenders().has(normalizeAddress(message.from))) {
        throw new Error(
          "talk-entry automation requires a trusted sender; queued for review",
        );
      }
      const talk = await extractTalk(message, model);
      if (!talk) throw new Error("talk email is missing title, venue, or date; queued for review");
      const latex = formatTalkLatex(talk);
      const draft = await draftGuidedEmail(message, model, {
        purpose: "deliver_talk_entry",
        guidance:
          "Tell the administrator the CV entry is ready, preserve the LaTeX line exactly, and identify the source thread without adding unsupported details.",
        requiredFacts: [
          `Deliver this exact LaTeX line: ${latex}`,
          `The source thread subject is ${message.subject}.`,
          `The recipient is ${adminRecipient()}.`,
        ],
        requiredVerbatim: [latex],
      });
      await state.effect(message.id, "send_talk_entry", () =>
        google.send(adminRecipient(), draft.subject, draft.body),
      );
    } else if (classification.category === "reimbursement") {
      if (!privilegedSenders().has(normalizeAddress(message.from))) {
        throw new Error(
          "reimbursement automation requires a trusted sender; queued for review",
        );
      }
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "adminbot-reimbursement-"),
      );
      const files = await prepareReimbursement(
        message,
        google,
        directory,
        model,
      );
      const draft = await draftGuidedEmail(message, model, {
        purpose: "deliver_reimbursement",
        guidance:
          "Explain that both completed reimbursement forms and all source receipts are attached and identify the fields requiring human review before submission.",
        requiredFacts: [
          `The source thread subject is ${message.subject}.`,
          "The completed Compute Expense Form, completed Trip Summary Form, and all supporting receipt files are attached.",
          "Funding source and signature fields were intentionally left for human review.",
          `The recipient is ${adminRecipient()}.`,
        ],
      });
      await state.effect(message.id, "send_reimbursement", () =>
        google.send(adminRecipient(), draft.subject, draft.body, files),
      );
    } else if (classification.category === "error_report") {
      // Written from the email itself, not by the model: the maintainer needs the reporter's own
      // words, and a model summary of a bug report is a second place for the bug to hide.
      const alert = errorReportAlert(message, classification.reason);
      for (const recipient of errorReportRecipients()) {
        await state.effect(message.id, `error_report_alert:${recipient}`, () =>
          google.send(recipient, alert.subject, alert.body),
        );
      }
      await state.effect(message.id, "error_report_ack", () =>
        google.reply(message.id, ERROR_REPORT_ACK),
      );
    } else if (classification.category === "paperflow_bcc") {
      // No reply and no acknowledgement. The author was told bcc'ing is all that is needed, and a
      // robot writing back "thanks, noted" to every forwarded decision is how people start
      // filtering the address they were asked to bcc.
      await state.effect(message.id, "paperflow_evidence", () =>
        recordPaperflowBcc(message, model, databasePath),
      );
    }
    await state.effect(message.id, "mark_read", () =>
      google.markRead(message.id),
    );
    await state.finish(message.id, "completed");
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // A message that has failed for about a day of hourly passes is not going to pass on its own,
    // and left as failed it holds the scan watermark and keeps every run red. Hand it to a person.
    await state.finish(
      message.id,
      reason.includes("manual review") ||
        reason.includes("queued for review") ||
        (await state.attempts(message.id)) >= EMAIL_MAX_ATTEMPTS
        ? "needs_review"
        : "failed",
      reason,
    );
    throw error;
  }
}
/**
 * File a forwarded Zoom recording notice, without consulting the model.
 *
 * This runs before classification for two reasons. The classifier has no category for a recording
 * notice, so every one of them would land in the needs-review pile a human is supposed to read.
 * And the notice is already structured -- topic, time, link, passcode on labelled lines -- so
 * spending a 122B model on it would be slower, more expensive and less reliable than a regex.
 *
 * Returns false when the mail turns out not to be a notice after all, so the caller falls through
 * to the normal path rather than swallowing the message.
 */
async function fileRecordingNotice(
  message: EmailMessage,
  state: StateStore,
  databasePath: string,
): Promise<boolean> {
  const meeting = noticeToMeeting({
    id: message.id,
    subject: message.subject,
    body: message.body,
    receivedAt: message.internalDate
      ? new Date(Number(message.internalDate)).toISOString()
      : new Date().toISOString(),
  });
  if (!meeting) {
    return false;
  }
  if (
    !(await state.begin(message, {
      category: "meeting_recording",
      reason: "Zoom cloud recording notice",
    }))
  ) {
    return true;
  }
  const { service, close } = createAdminBotSqliteService({ databasePath });
  try {
    const result = service.upsertMeeting(meeting);
    await state.finish(
      message.id,
      result.ok ? "completed" : "needs_review",
      result.ok ? undefined : result.error.message,
    );
  } finally {
    close();
  }
  return true;
}

/**
 * Act on an author's reply to a duplicate-paper question (service.duplicate-check.ts).
 *
 * Matched only by the Gmail thread of the question AdminBot sent, so a mail that is not on one
 * returns "none" and the pass goes on. On the thread, a plain "same" from an authenticated author
 * of either paper merges the two records, a plain "different" closes the question, and anything
 * else is filed in the email review queue with the question's id. No env switch: the question is
 * only ever sent by AdminBot, and the reply is held to the same sender bar as a reminder reply.
 *
 * Returns "handled" for a merge, a close, or a reply already acted on; "proposed" when it went to
 * the review queue; "skipped" when an earlier pass already claimed it.
 */
export async function fileDuplicateCheckReply(
  message: EmailMessage,
  state: Pick<StateStore, "begin" | "finish">,
  model: Pick<AdminBotEmailModel, "duplicateCheckReply">,
  databasePath: string,
  nowIso?: string,
  options: { fetchMessage?: (messageId: string) => Promise<Record<string, unknown>> } = {},
): Promise<"none" | "skipped" | "proposed" | "handled"> {
  const { service, close } = createAdminBotSqliteService({ databasePath });
  try {
    const ask = service
      .listDuplicateCheckSends(nowIso ? new Date(nowIso) : new Date())
      .find((send) => send.gmail_thread_id && send.gmail_thread_id === message.threadId);
    if (!ask) {
      return "none";
    }
    const reason = `reply to duplicate check ${ask.action_id} (${ask.survivor_id} / ${ask.duplicate_id})`;
    if (!state.begin(message, { category: "duplicate_check", reason })) {
      return "skipped";
    }
    try {
      const sender = normalizeAddress(message.from);
      let headers: Pick<
        EmailMessage,
        "authenticationResults" | "replyTo" | "inReplyTo" | "references"
      > = message;
      if (options.fetchMessage) {
        try {
          headers = reminderReplyHeaders(await options.fetchMessage(message.id));
        } catch {
          headers = { authenticationResults: [] };
        }
      }
      const senderEvidence = reminderReplySenderEvidence({
        from: sender,
        ...(headers.replyTo ? { replyTo: headers.replyTo } : {}),
        ...(headers.inReplyTo ? { inReplyTo: headers.inReplyTo } : {}),
        ...(headers.references ? { references: headers.references } : {}),
        authenticationResults: headers.authenticationResults ?? [],
        subject: message.subject,
        body: message.body,
      });
      // Only what the author wrote this time is read, as for a reminder reply.
      const read = await model.duplicateCheckReply(
        { ...message, body: authoredReplyText(message.body) },
        { subject: ask.subject, body: ask.body },
      );
      const answered = await service.answerDuplicateCheck({
        messageId: message.id,
        threadId: message.threadId,
        sender,
        subject: message.subject,
        ...(message.internalDate
          ? { receivedAt: new Date(Number(message.internalDate)).toISOString() }
          : {}),
        reading: { answer: read.answer, confidence: read.confidence },
        senderEvidence,
        ...(nowIso ? { nowIso } : {}),
      });
      if (!answered.ok) {
        state.finish(message.id, "needs_review", `duplicate check: ${answered.error.message}`);
        return "proposed";
      }
      const outcome = answered.payload;
      if (outcome.mode === "review" || outcome.mode === "none") {
        state.finish(
          message.id,
          "needs_review",
          `duplicate check: ${outcome.why ?? "not matched"}`,
        );
        return "proposed";
      }
      state.finish(
        message.id,
        "completed",
        outcome.mode === "duplicate"
          ? `duplicate check already answered (${outcome.outcome_action_id})`
          : `duplicate check ${outcome.mode} (${outcome.outcome_action_id})`,
      );
      return "handled";
    } catch (error) {
      state.finish(
        message.id,
        "needs_review",
        `duplicate check: ${error instanceof Error ? error.message : String(error)}`,
      );
      return "proposed";
    }
  } finally {
    close();
  }
}

/**
 * Turn a member's reply to an AdminBot reminder into a proposal an admin approves in one click.
 *
 * Runs before the classifier, which has no category for "yes, we submitted it" and would park it as
 * an opaque unknown while the reminder kept firing. The match itself is deterministic -- the Gmail
 * thread of the send, else the reminder's subject from the same sender -- so the model only reads
 * what the reply says, never who it is about. Nothing closes here: the service files a held review
 * and proposes `email_review.resolve`; the reminder is quiet only once an admin approves it.
 *
 * With ADMINBOT_REMINDER_REPLY_AUTO_ENABLED=1, a reply that passes the safe-auto rule is applied
 * instead (service.reminder-reply-auto.ts): Gmail authenticated the member's own roster address,
 * it is an In-Reply-To on the reminder's own thread, it is not forwarded, and it is a plain "done"
 * for one PaperFlow stage. That stage closes, the member gets a fixed receipt at their roster
 * address, and an authenticated "undo" from them puts it back. Everything else waits for an admin.
 *
 * Returns "none" when the mail does not answer a reminder, so the caller falls through to the
 * normal path; "skipped" when an earlier pass already claimed it; "handled" when it was applied or
 * undone; "proposed" otherwise, with the message left in needs_review.
 */
export async function fileReminderReply(
  message: EmailMessage,
  state: Pick<StateStore, "begin" | "finish">,
  model: Pick<AdminBotEmailModel, "reminderReply">,
  databasePath: string,
  nowIso?: string,
  options: {
    env?: NodeJS.ProcessEnv;
    executor?: AdminBotActionExecutor;
    account?: string;
    /**
     * Fetch the message from Gmail (`gog gmail raw --format full`) for its ordered headers. In auto
     * mode the sender evidence is read from this, not from the search row; a failed fetch reads as
     * unauthenticated, so the reply can only be proposed.
     */
    fetchMessage?: (messageId: string) => Promise<Record<string, unknown>>;
  } = {},
): Promise<"none" | "skipped" | "proposed" | "handled"> {
  const auto = resolveReminderReplyAutoConfig(options.env ?? process.env).enabled;
  const { service, close } = createAdminBotSqliteService({
    databasePath,
    ...(auto ? { executor: options.executor ?? createGogAdminBotExecutor() } : {}),
  });
  const account = auto ? (options.account ?? botEmail()) : undefined;
  try {
    const sender = normalizeAddress(message.from);
    // What Gmail saw about who sent this. A mail without the headers reads as unauthenticated, so
    // it can still be proposed to an admin but never applies on its own.
    let headers: Pick<
      EmailMessage,
      "authenticationResults" | "replyTo" | "inReplyTo" | "references"
    > = message;
    if (auto && options.fetchMessage) {
      try {
        headers = reminderReplyHeaders(await options.fetchMessage(message.id));
      } catch {
        headers = { authenticationResults: [] };
      }
    }
    const senderEvidence = reminderReplySenderEvidence({
      from: sender,
      ...(headers.replyTo ? { replyTo: headers.replyTo } : {}),
      ...(headers.inReplyTo ? { inReplyTo: headers.inReplyTo } : {}),
      ...(headers.references ? { references: headers.references } : {}),
      authenticationResults: headers.authenticationResults ?? [],
      subject: message.subject,
      body: message.body,
    });
    // An "undo" answers AdminBot's receipt, not the reminder, so it is checked first. Only a
    // member's own applied reply on this thread can be undone; anything else falls through.
    if (
      auto &&
      isUndoReply(message.body) &&
      service.findUndoableReminderReply({ threadId: message.threadId, sender })
    ) {
      if (
        !state.begin(message, { category: "reminder_reply", reason: "undo of an applied reply" })
      ) {
        return "skipped";
      }
      const undone = await service.undoReminderReplyFromEmail({
        threadId: message.threadId,
        sender,
        messageId: message.id,
        senderEvidence,
        ...(account ? { account } : {}),
      });
      if (undone.ok) {
        state.finish(
          message.id,
          "completed",
          `undid ${undone.payload.apply_action_id}${undone.payload.confirm_error ? `; receipt not sent: ${undone.payload.confirm_error}` : ""}`,
        );
        return "handled";
      }
      state.finish(message.id, "needs_review", `undo request: ${undone.error.message}`);
      return "proposed";
    }
    const match = service.matchReminderReply({
      sender,
      subject: message.subject,
      threadId: message.threadId,
      ...(nowIso ? { nowIso } : {}),
    });
    if (!match) {
      return "none";
    }
    const asked = `reply to AdminBot reminder "${match.reminder_subject}"`;
    if (!state.begin(message, { category: "reminder_reply", reason: asked })) {
      return "skipped";
    }
    try {
      // Only what the member wrote this time is read: quoted history and a forwarded original are
      // someone else's words and must not steer the reading.
      const read = await model.reminderReply({ ...message, body: authoredReplyText(message.body) }, {
        subject: match.reminder_subject,
        body: match.reminder_body,
        asks: match.targets.map((target) => target.label),
      });
      const params = {
        messageId: message.id,
        threadId: message.threadId,
        sender,
        subject: message.subject,
        ...(message.internalDate
          ? { receivedAt: new Date(Number(message.internalDate)).toISOString() }
          : {}),
        reading: {
          intent: read.intent,
          note: read.note,
          ...(read.evidenceUrl ? { evidence_url: read.evidenceUrl } : {}),
          ...(read.until ? { until: read.until } : {}),
          moved_elsewhere: read.movedElsewhere,
          ...(read.decision ? { decision: read.decision } : {}),
          confidence: read.confidence,
        },
        senderEvidence,
        actor: "adminbot-email-automation",
        ...(nowIso ? { nowIso } : {}),
      };
      if (auto) {
        const handled = await service.autoApplyReminderReply({
          ...params,
          ...(account ? { account } : {}),
        });
        if (handled.ok && handled.payload.mode === "applied") {
          state.finish(
            message.id,
            "completed",
            `${asked}: applied ${handled.payload.apply_action_id}${handled.payload.confirm_error ? `; receipt not sent: ${handled.payload.confirm_error}` : ""}`,
          );
          return "handled";
        }
        if (handled.ok && handled.payload.mode === "duplicate") {
          // The store holds an apply of this message that executed: a re-run, not a new answer.
          // (One filed but never executed is run again by the service and reports "applied".)
          state.finish(
            message.id,
            "completed",
            `${asked}: already applied as ${handled.payload.apply_action_id ?? "an earlier action"}`,
          );
          return "handled";
        }
        state.finish(
          message.id,
          "needs_review",
          handled.ok
            ? handled.payload.mode === "proposed"
              ? `${asked}: ${read.intent}; proposed ${handled.payload.resolution} for admin approval${handled.payload.apply_error ? ` (apply failed: ${handled.payload.apply_error})` : ""}`
              : `${asked}: ${read.intent}; held for admin review`
            : `${asked}: ${handled.error.message}`,
        );
        return "proposed";
      }
      const proposed = service.proposeReminderReply(params);
      state.finish(
        message.id,
        "needs_review",
        proposed.ok
          ? `${asked}: ${read.intent}; proposed ${proposed.payload.resolution} for admin approval`
          : `${asked}: ${proposed.error.message}`,
      );
    } catch (error) {
      // The claim is held, so a failed read must still land somewhere a person looks rather than
      // staying "processing" and blocking the watermark.
      state.finish(
        message.id,
        "needs_review",
        `${asked}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return "proposed";
  } finally {
    close();
  }
}

export async function runEmailAutomation(): Promise<EmailAutomationSummary> {
  loadDotEnv(path.join(os.homedir(), ".openclaw", ".env"));
  process.env.GOG_ACCOUNT = botEmail();
  // The message ledger stays where it has always been: moving it would make every message since
  // the last time the two files agreed look unread, and re-run its replies and onboarding. What
  // the pass files for the lab -- meetings, paper stages -- goes to the database the service
  // reads, or nobody ever sees it.
  // A blank value is unset, not "": SQLite opens "" as a private temporary database, which would
  // forget every settled message at the end of the run and replay it on the next.
  const ledgerPath =
    process.env.ADMINBOT_DB_PATH?.trim() ||
    path.join(os.homedir(), ".openclaw", "state", "adminbot.sqlite");
  const databasePath = adminbotServiceDatabasePath();
  const state = new StateStore(ledgerPath);
  const google = new GoogleClient();
  const model = new AdminBotEmailModel();
  const summary: EmailAutomationSummary = {
    found: 0,
    completed: 0,
    failed: 0,
    needs_review: 0,
    skipped: 0,
    errors: [],
  };
  const runStart = new Date();
  // Where this pass starts reading: the watermark when there is one, an hour back when there is
  // not. gmailScanQuery clamps how far back a long outage may reach.
  try {
    const since =
      (await state.scannedThrough()) ??
      new Date(runStart.getTime() - GMAIL_SCAN_DEFAULT_LOOKBACK_MS);
    const messages = await google.search(since);
    summary.found = messages.length;
    summary.scanned_since = since.toISOString();
    // Nothing to file if nothing arrived, and an empty hour is most hours -- so the label check
    // is skipped rather than run on a pass that will not use it.
    if (messages.length > 0) {
      await google.ensureOutcomeLabels();
    }
    // Read once per pass, and only when there is mail to judge. If the ACL cannot be read the pass
    // falls back to the configured senders alone: an editor's request then waits for review, which
    // is the safe direction, and the pass itself carries on.
    let calendarEditors: ReadonlySet<string> = new Set();
    if (messages.length > 0) {
      try {
        calendarEditors = await google.calendarEditors(personalCalendar());
      } catch (error) {
        console.warn(
          `email automation: could not read the personal calendar's editors; using the configured senders only: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    // Filing is the last thing that happens to a message, whatever path it took, so it lives here
    // rather than in each branch. Its own failure is recorded and swallowed: a message that was
    // genuinely handled must not be reported as failed because a label could not be written, and
    // the label is a filing aid rather than part of the work.
    const file = async (
      messageId: string,
      outcome: EmailOutcome,
    ): Promise<void> => {
      try {
        await state.effect(messageId, `file_${outcome}`, () =>
          google.file(messageId, outcome),
        );
      } catch (error) {
        summary.errors.push(
          `${messageId}: could not file as ${outcome}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    for (const message of messages) {
      // Already dealt with on an earlier pass. The window overlaps on purpose now, so this is the
      // common case for most of what a resumed scan returns -- and it has to cost a row lookup
      // rather than a classification, or a catching-up pass would re-bill the model for a week of
      // settled mail.
      if (await state.isSettled(message.id)) {
        summary.skipped += 1;
        continue;
      }
      // Deterministic branch first: a recording notice is machine-readable and must never reach
      // the classifier, which would file it as unknown and park it for a human.
      if (looksLikeZoomRecordingNotice(message.subject, message.body)) {
        try {
          if (await fileRecordingNotice(message, state, databasePath)) {
            if ((await state.status(message.id)) === "needs_review") {
              summary.needs_review += 1;
              await file(message.id, "needs_review");
            } else {
              summary.completed += 1;
              await file(message.id, "completed");
            }
            continue;
          }
        } catch (error) {
          summary.failed += 1;
          summary.errors.push(
            `${message.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          await file(message.id, "failed");
          continue;
        }
      }
      // Also deterministic: a bounce is AdminBot's own mail coming back. The classifier would park it
      // as an opaque `unknown`; this parks it with the dead address and the server's reply instead,
      // which is what a reviewer needs to fix the member record.
      const bounce = parseDeliveryFailure(message);
      if (bounce) {
        try {
          if (
            await state.begin(message, {
              category: "delivery_failure",
              reason: deliveryFailureReason(bounce),
            })
          ) {
            await state.finish(message.id, "needs_review", deliveryFailureReason(bounce));
            summary.needs_review += 1;
            await file(message.id, "needs_review");
          } else {
            summary.skipped += 1;
          }
        } catch (error) {
          summary.failed += 1;
          summary.errors.push(
            `${message.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          await file(message.id, "failed");
        }
        continue;
      }
      // A reply to AdminBot's duplicate-paper question, matched by its thread: merged, closed or
      // filed for review here, before the reminder matcher could read "same" as something else.
      // A reply to one of AdminBot's own reminders: matched by thread or subject and sender, read
      // by the model, and turned into a held proposal rather than a guess at a category.
      try {
        let replied = await fileDuplicateCheckReply(
          message,
          state,
          model,
          databasePath,
          undefined,
          {
            fetchMessage: (id) => google.raw(id),
          },
        );
        if (replied === "none") {
          replied = await fileReminderReply(message, state, model, databasePath, undefined, {
            fetchMessage: (id) => google.raw(id),
          });
        }
        if (replied !== "none") {
          if (replied === "skipped") {
            summary.skipped += 1;
          } else if (replied === "handled") {
            summary.completed += 1;
            await file(message.id, "completed");
          } else {
            summary.needs_review += 1;
            await file(message.id, "needs_review");
          }
          continue;
        }
      } catch (error) {
        summary.failed += 1;
        summary.errors.push(
          `${message.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        await file(message.id, "failed");
        continue;
      }
      const onboarding =
        (await state.getOnboarding(message.threadId)) ??
        (await state.getOnboarding(normalizeAddress(message.from)));
      try {
        const fromAddress = normalizeAddress(message.from);
        const modelClassification = await model.classify(
          message,
          onboarding,
          // An editor counts as authorized here so the model can name a calendar request at all;
          // authorizeClassification still refuses them anything but calendar_event.
          privilegedSenders().has(fromAddress) || calendarEditors.has(fromAddress),
        );
        const classification = authorizeClassification(
          message,
          modelClassification,
          onboarding,
          calendarEditors,
        );
        const processed = await processMessage(
          message,
          classification,
          state,
          google,
          model,
          databasePath,
          calendarEditors,
        );
        if (!processed) {
          // Already handled on an earlier pass, so it already carries its label. Re-filing it
          // would be a second write saying the same thing.
          summary.skipped += 1;
          continue;
        }
        const status = await state.status(message.id);
        if (status === "completed") {
          summary.completed += 1;
          await file(
            message.id,
            classification.category === "calendar_event" ? "calendar_completed" : "completed",
          );
        }
        if (status === "needs_review") {
          summary.needs_review += 1;
          await file(message.id, "needs_review");
        }
      } catch (error) {
        if ((await state.status(message.id)) === "needs_review") {
          summary.needs_review += 1;
          await file(message.id, "needs_review");
        } else {
          summary.failed += 1;
          summary.errors.push(
            `${message.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          await file(message.id, "failed");
        }
      }
    }
    // Only a pass that dealt with everything it found may move the watermark. A failure left in the
    // window is a message that still has to be seen again, and advancing past it is exactly the
    // silent drop this is here to stop. The mark is the moment the scan *started*, so mail that
    // landed while the pass was running is read by the next one rather than skipped.
    // A crashed pass can leave a message in processing. begin() refuses to replay it because its
    // external effect may have happened, so keep the scan window open for manual reconciliation.
    if (await state.hasInProgressMessages()) {
      summary.failed += 1;
      summary.errors.push("an email remains in processing; review its effects before retrying");
    }
    if (summary.failed === 0) {
      await state.markScannedThrough(runStart);
      summary.scanned_through = runStart.toISOString();
    }
  } finally {
    state.close();
  }
  return summary;
}
if (isMainModule(import.meta.url)) {
  void runEmailAutomation()
    .then((summary) => {
      console.log(JSON.stringify(summary));
      writeRunMetrics({
        "emails.found": summary.found,
        "emails_status.completed": summary.completed,
        "emails_status.failed": summary.failed,
        "emails_status.needs_review": summary.needs_review,
        "emails_status.skipped": summary.skipped,
        errors: summary.errors.length,
      });
      if (
        summary.failed > 0 &&
        process.env.ADMINBOT_EMAIL_ALLOW_PARTIAL !== "1"
      ) {
        // The summary goes to stdout, but the cron heartbeat reports the last stderr line, so a
        // failed pass without this line reads "Last error: none recorded" on the health check.
        console.error(
          `email automation: ${summary.failed} message(s) failed; latest: ${summary.errors.at(-1) ?? "no error text"}`,
        );
        process.exitCode = 1;
      }
    })
    .catch((error) => {
      console.error(
        error instanceof Error ? (error.stack ?? error.message) : String(error),
      );
      // Last, so the cron heartbeat reports the message rather than the stack's bottom frame.
      if (error instanceof Error && error.stack) {
        console.error(`email automation: ${error.message}`);
      }
      process.exitCode = 1;
    });
}
