// Delivery records for outbound Slack and email sends: what is tracked, how an attempt is
// recorded, when a failed send may be retried, and how a lost outcome is checked against the
// provider before anything is sent again.
//
// The rule every function here keeps: a message that may have gone out is never sent again until
// the provider has been asked and said no. A Slack send killed at the timeout, or a gog send that
// raised after reaching Google, is `needs_check`; the retry pass looks for it first.
import type { MailThreadReader } from "../connectors/gmail-threads.js";
import { gogFailedBeforeSending } from "../connectors/mail-send-failure.js";
import type { SlackConversationReader } from "../connectors/slack-conversations.js";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import type {
  AdminBotDelivery,
  AdminBotDeliveryAttempt,
  AdminBotDeliveryChannel,
  AdminBotDeliveryProof,
} from "../contracts/deliveries.js";
import type { DeliveryLedger } from "../persistence/deliveries.js";

const SLACK_TYPES = new Set([
  "slack.send_message",
  "paper_publish.nudge_author",
  "poster_print.notify",
]);
const EMAIL_TYPES = new Set([
  "email.send",
  "email.reply",
  "logistics.rec_letter_reminder",
  "logistics.urgent_signature_notice",
  "logistics.rec_letter_overdue_check",
  "professor.escalation_digest",
  "duplicate_check.ask",
  "reminder_reply.confirm",
]);

/** Waits before each retry. Three retries after the first attempt unless configured otherwise. */
export const DEFAULT_RETRY_DELAYS_SECONDS = [120, 600, 1800];

/**
 * `ADMINBOT_DELIVERY_RETRY_DELAYS_SECONDS`, e.g. "120,600,1800": one wait per retry. Empty or
 * "0" turns automatic retry off; anything unreadable falls back to the default.
 */
export function resolveRetryDelaysSeconds(env: NodeJS.ProcessEnv = process.env): number[] {
  const raw = env.ADMINBOT_DELIVERY_RETRY_DELAYS_SECONDS?.trim();
  if (raw === undefined) {
    return DEFAULT_RETRY_DELAYS_SECONDS;
  }
  if (raw === "" || raw === "0") {
    return [];
  }
  const delays = raw.split(",").map((part) => Number(part.trim()));
  return delays.every((delay) => Number.isFinite(delay) && delay > 0)
    ? delays.slice(0, 10)
    : DEFAULT_RETRY_DELAYS_SECONDS;
}

type DeliveryTarget = {
  channel: AdminBotDeliveryChannel;
  recipient: string;
  member_id?: string;
};

function payloadOf(proposal: AdminBotStoredProposal): Record<string, unknown> {
  const payload = proposal.proposed_payload;
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value.filter((entry) => typeof entry === "string").join(",");
  }
  return "";
}

/** The channel and recipient of an outbound send, or undefined for anything that is not one. */
export function deliveryTarget(proposal: AdminBotStoredProposal): DeliveryTarget | undefined {
  const payload = payloadOf(proposal);
  const memberId = text((proposal.target as { recipientMemberId?: unknown })?.recipientMemberId);
  const withMember = memberId ? { member_id: memberId } : {};
  const slack =
    SLACK_TYPES.has(proposal.type) ||
    (proposal.type === "member_nudge.send" && payload.channel === "slack");
  if (slack) {
    const recipient = text(payload.target);
    return recipient ? { channel: "slack", recipient, ...withMember } : undefined;
  }
  const email =
    EMAIL_TYPES.has(proposal.type) ||
    (proposal.type === "member_nudge.send" && payload.channel === "email");
  if (email) {
    const recipient = text(payload.to);
    return recipient ? { channel: "email", recipient, ...withMember } : undefined;
  }
  return undefined;
}

/** The provider ids out of a connector's artifacts. Only the keys the connectors really return. */
export function deliveryProof(artifacts: Record<string, string>): AdminBotDeliveryProof {
  const proof: AdminBotDeliveryProof = {};
  for (const key of [
    "slack_channel",
    "slack_ts",
    "gmail_message_id",
    "gmail_thread_id",
    "rfc_message_id",
  ] as const) {
    const value = artifacts[key]?.trim();
    if (value) {
      proof[key] = value;
    }
  }
  if (proof.slack_channel && proof.slack_ts) {
    proof.slack_permalink = slackPermalink(proof.slack_channel, proof.slack_ts);
  }
  return proof;
}

/** Slack's archive link: `p` + the ts without its dot. Opens the message for workspace members. */
export function slackPermalink(channel: string, ts: string): string {
  return `https://slack.com/archives/${channel}/p${ts.replace(".", "")}`;
}

/**
 * Slack errors that prove the message was refused before posting. Retrying the first four helps
 * nobody; `ratelimited` is the one transient refusal.
 */
const SLACK_REFUSED =
  /\b(channel_not_found|user_not_found|not_in_channel|is_archived|ratelimited|invalid_auth|account_inactive|no_permission|msg_too_long|no_text)\b/u;
const SLACK_PERMANENT =
  /\b(channel_not_found|user_not_found|not_in_channel|is_archived|msg_too_long|no_text|no_permission)\b/u;

/**
 * Whether a failed attempt may have reached the recipient. Only an error that proves the request
 * never got to the provider counts as not sent; a timeout, a killed process or a bare non-zero
 * exit is a maybe.
 */
export function failureMayHaveSent(channel: AdminBotDeliveryChannel, message: string): boolean {
  if (/executable was not found/u.test(message)) {
    return false;
  }
  if (channel === "email") {
    return !gogFailedBeforeSending(message);
  }
  return !SLACK_REFUSED.test(message);
}

/** A failure no retry can fix: the recipient or the payload is wrong, not the moment. */
export function failureIsPermanent(message: string): boolean {
  return SLACK_PERMANENT.test(message) || /proposed_payload\./u.test(message);
}

function newRecord(
  proposal: AdminBotStoredProposal,
  target: DeliveryTarget,
  nowIso: string,
): AdminBotDelivery {
  return {
    action_id: proposal.id,
    action_type: proposal.type,
    channel: target.channel,
    ...(target.member_id ? { member_id: target.member_id } : {}),
    recipient: target.recipient,
    status: "sending",
    attempt_count: 0,
    attempts: [],
    created_at: nowIso,
    updated_at: nowIso,
  };
}

/** Marks a send as in flight. Undefined for an action that is not an outbound message. */
export function beginDeliveryAttempt(
  ledger: DeliveryLedger,
  proposal: AdminBotStoredProposal,
  nowIso: string,
): AdminBotDelivery | undefined {
  const target = deliveryTarget(proposal);
  if (!target) {
    return undefined;
  }
  const record = ledger.get(proposal.id) ?? newRecord(proposal, target, nowIso);
  record.status = "sending";
  record.attempt_count += 1;
  delete record.next_attempt_at;
  record.updated_at = nowIso;
  ledger.save(record);
  return record;
}

export type DeliveryAttemptResult =
  | { kind: "delivered"; artifacts: Record<string, string> }
  | { kind: "not_delivered"; reason: string }
  | { kind: "error"; message: string };

/** Records how an attempt ended. A failure is left `failed`; scheduling a retry is separate. */
export function finishDeliveryAttempt(
  ledger: DeliveryLedger,
  record: AdminBotDelivery,
  result: DeliveryAttemptResult,
  nowIso: string,
): AdminBotDelivery {
  const attempt: AdminBotDeliveryAttempt = { at: nowIso, outcome: "delivered" };
  if (result.kind === "delivered") {
    record.status = "delivered";
    const proof = deliveryProof(result.artifacts);
    if (Object.keys(proof).length) {
      record.proof = proof;
    }
    delete record.last_error;
    delete record.needs_check;
  } else if (result.kind === "not_delivered") {
    record.status = "failed";
    record.last_error = result.reason;
    attempt.outcome = "not_delivered";
    attempt.error = result.reason;
  } else {
    const maybe = failureMayHaveSent(record.channel, result.message);
    record.status = "failed";
    record.last_error = result.message;
    attempt.outcome = maybe ? "unknown" : "failed";
    attempt.error = result.message;
    if (maybe) {
      record.needs_check = true;
    }
  }
  record.attempts.push(attempt);
  record.updated_at = nowIso;
  ledger.save(record);
  return record;
}

/**
 * Puts a failed record on the retry schedule, or gives up. Returns undefined when the record is
 * not a failure a retry could help (delivered, kill-switched, permanent).
 */
export function scheduleDeliveryRetry(
  ledger: DeliveryLedger,
  actionId: string,
  delaysSeconds: readonly number[],
  now: Date,
): AdminBotDelivery | undefined {
  const record = ledger.get(actionId);
  if (!record || record.status !== "failed") {
    return undefined;
  }
  const last = record.attempts.at(-1);
  if (!last || last.outcome === "not_delivered" || failureIsPermanent(record.last_error ?? "")) {
    return undefined;
  }
  const retriesUsed = record.attempt_count - 1;
  const delay = delaysSeconds[retriesUsed];
  if (delay === undefined) {
    record.status = "gave_up";
    delete record.next_attempt_at;
  } else {
    record.status = "retrying";
    record.next_attempt_at = new Date(now.getTime() + delay * 1000).toISOString();
  }
  record.updated_at = now.toISOString();
  ledger.save(record);
  return record;
}

/** Found, with the provider's ids; absent; or undefined when the provider could not be asked. */
export type DeliveryCheck = { found: true; proof: AdminBotDeliveryProof } | { found: false };

export type DeliveryVerifier = (
  record: AdminBotDelivery,
  proposal: AdminBotStoredProposal,
) => Promise<DeliveryCheck | undefined>;

/** Slack mrkdwn back to plain words: `<url|label>` and `<url>` to the url, entities decoded. */
function plainSlackText(value: string): string {
  return value
    .replace(/<([^|>]+)(?:\|[^>]*)?>/gu, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\s+/gu, " ")
    .trim();
}

/** How far before the first attempt a matching message may be dated (clock skew, queueing). */
const MATCH_WINDOW_MS = 2 * 60 * 1000;

function earliest(record: AdminBotDelivery): number {
  const first = record.attempts[0]?.at ?? record.created_at;
  return Date.parse(first) - MATCH_WINDOW_MS;
}

/**
 * Checks the provider for a send: the DM history for Slack, the mailbox for email. Built from the
 * read-only readers the service already has; a reader that is missing means "cannot check".
 */
export function createDeliveryVerifier(readers: {
  readSlackConversation?: SlackConversationReader;
  readMailThreads?: MailThreadReader;
}): DeliveryVerifier {
  return async (record, proposal) => {
    const payload = payloadOf(proposal);
    if (record.channel === "slack") {
      const read = readers.readSlackConversation;
      // Only a DM can be read this way; a channel post has no reader here.
      if (!read || !/^[UW][A-Z0-9]{2,}$/u.test(record.recipient)) {
        return undefined;
      }
      const conversation = await read(record.recipient);
      const expected = plainSlackText(text(payload.message)).slice(0, 80);
      const since = earliest(record);
      const hit = conversation.messages.find(
        (message) =>
          message.from_us &&
          (record.proof?.slack_ts
            ? message.ts === record.proof.slack_ts
            : Date.parse(message.at) >= since &&
              expected.length > 0 &&
              plainSlackText(message.text).includes(expected)),
      );
      return hit
        ? {
            found: true,
            proof: {
              slack_channel: conversation.channel,
              slack_ts: hit.ts,
              slack_permalink: slackPermalink(conversation.channel, hit.ts),
            },
          }
        : { found: false };
    }
    const read = readers.readMailThreads;
    if (!read) {
      return undefined;
    }
    const to = record.recipient.toLowerCase();
    const subject = text(payload.subject);
    const since = earliest(record);
    const threads = await read([record.recipient]);
    for (const thread of threads) {
      const hit = thread.messages.find(
        (message) =>
          message.from_us &&
          (record.proof?.gmail_message_id
            ? message.id === record.proof.gmail_message_id
            : message.to.some((address) => address.toLowerCase().includes(to)) &&
              (!subject || message.subject.trim() === subject) &&
              Boolean(message.date) &&
              Date.parse(message.date) >= since),
      );
      if (hit) {
        return {
          found: true,
          proof: { gmail_message_id: hit.id, gmail_thread_id: hit.thread_id },
        };
      }
    }
    return { found: false };
  };
}
