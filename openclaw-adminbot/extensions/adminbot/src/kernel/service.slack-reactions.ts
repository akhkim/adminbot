// One-tap answers to AdminBot's Slack nudges.
//
// A nudge that asks a member about one thing ends with a legend: ✅ done, ⏳ two more weeks,
// 🚫 does not apply. A pass reads the reactions on each such DM (conversations.history returns them
// inline, so the bot's existing `im:history` scope is enough) and records every answer it finds as
// a `slack_reaction.answer` proposal keyed on the nudge and the emoji, so one tap is one record.
//
// What an answer may change is built here, from the thing the nudge asked about, never from the
// member's text: a reaction has no text. The rule is the same one a plain email reply meets
// (service.reminder-reply-auto.ts), minus the words:
//   - ✅ closes a PaperFlow stage. A paper slot is settled by its artifact, and a ledger row by
//     whatever its sweep checks, so "done" on those is recorded and left for a person.
//   - ⏳ snoozes the reminder for the fixed cap, never longer. Letter deadlines are not snoozed.
//   - 🚫 marks a stage as not applying or waives a slot; anything else is left for a person.
// Only the member's own reaction counts, and two different answers from them are left for a person.

import type {
  AdminBotEmailReviewResolution,
  AdminBotReminderReplyTarget,
} from "../contracts/email-review.js";
import type { AdminBotServiceStore } from "./service.js";
import { reminderReplySnoozeDays, type ReminderSend } from "./service.reminder-replies.js";

export type SlackReactionIntent = "done" | "needs_time" | "not_applicable";

/** Slack's names for the emoji. The extra names are the ones a phone keyboard offers first. */
const reactionIntents: Readonly<Record<string, SlackReactionIntent>> = {
  white_check_mark: "done",
  heavy_check_mark: "done",
  ballot_box_with_check: "done",
  hourglass_flowing_sand: "needs_time",
  hourglass: "needs_time",
  no_entry_sign: "not_applicable",
  no_entry: "not_applicable",
};

export const slackReactionEmoji: Readonly<Record<SlackReactionIntent, string>> = {
  done: "✅",
  needs_time: "⏳",
  not_applicable: "🚫",
};

/** How long a sent nudge stays answerable by a reaction. */
export const slackReactionLookbackDays = 30;

/** The line appended to a nudge that takes a one-tap answer. */
export const slackReactionLegend =
  "Answer with a reaction on this message: ✅ done · ⏳ I need two more weeks · 🚫 this doesn't apply to me. Anything else, just reply here.";

export function withSlackReactionLegend(message: string): string {
  return message.includes(slackReactionLegend)
    ? message
    : `${message.trimEnd()}\n\n${slackReactionLegend}`;
}

export type SlackReaction = { name: string; users?: readonly string[] };

/**
 * The member's answer, from the reactions on one message.
 *
 * Only reactions the member themselves added: anybody else's ✅ (or the bot's own, should it ever
 * seed them) says nothing about the member. A skin tone is the same emoji. Two different answers
 * from the member are a conflict, which a person sorts out.
 */
export function readSlackReactionAnswer(
  reactions: readonly SlackReaction[] | undefined,
  slackUserId: string,
): { intent: SlackReactionIntent; emoji: string } | { conflict: string[] } | undefined {
  const mine = new Map<SlackReactionIntent, string>();
  for (const reaction of reactions ?? []) {
    const name = reaction.name.split("::")[0] ?? "";
    const intent = reactionIntents[name];
    if (intent && reaction.users?.includes(slackUserId) && !mine.has(intent)) {
      mine.set(intent, name);
    }
  }
  if (mine.size === 0) {
    return undefined;
  }
  if (mine.size > 1) {
    return { conflict: [...mine.values()] };
  }
  const [[intent, emoji]] = [...mine.entries()] as [[SlackReactionIntent, string]];
  return { intent, emoji };
}

export type SlackReactionResolution = Exclude<
  AdminBotEmailReviewResolution,
  { kind: "dismissed" | "paper_venue_decision" | "rec_letter_submitted" | "rec_letter_confirmed" }
>;

export const slackReactionNotes = {
  done: "member reacted ✅ (done) on the Slack reminder",
  skipped: "member reacted 🚫 (does not apply) on the Slack reminder",
  waived: "member reacted 🚫 (not needed) on the Slack reminder",
} as const;

/**
 * The one write a reaction supports on the single open thing a nudge asked about, or why a person
 * decides instead. `now` is the reaction pass's clock, kept on the record so the execute-time
 * re-check rebuilds the same snooze.
 */
export function slackReactionResolution(
  targets: readonly AdminBotReminderReplyTarget[],
  intent: SlackReactionIntent,
  now: Date,
): { target: AdminBotReminderReplyTarget; resolution: SlackReactionResolution } | { why: string } {
  const open = targets.filter((target) => target.open);
  if (open.length !== 1) {
    return {
      why:
        open.length === 0
          ? targets.length
            ? "the item it answers is no longer open"
            : "nothing on file matches the reminder"
          : "the reminder asked about more than one item",
    };
  }
  const target = open[0]!;
  const stage =
    target.domain === "paperflow_stage" && target.paper_id && target.stage
      ? { paper_id: target.paper_id, stage: target.stage }
      : undefined;
  if (intent === "done") {
    return stage
      ? {
          target,
          resolution: { kind: "paperflow_evidence", ...stage, note: slackReactionNotes.done },
        }
      : { why: `✅ cannot settle ${target.label} without the thing itself` };
  }
  if (intent === "not_applicable") {
    if (stage) {
      return {
        target,
        resolution: { kind: "paperflow_skipped", ...stage, note: slackReactionNotes.skipped },
      };
    }
    if (target.domain === "paper_slot" && target.paper_id && target.slot) {
      return {
        target,
        resolution: {
          kind: "paper_slot_waived",
          paper_id: target.paper_id,
          slot: target.slot,
          note: slackReactionNotes.waived,
        },
      };
    }
    return { why: `🚫 cannot settle ${target.label} without an admin` };
  }
  if (target.domain === "rec_letter_reminder" || target.domain === "rec_letter_overdue") {
    return { why: "a letter deadline is not snoozed" };
  }
  return {
    target,
    resolution: {
      kind: "reminder_snoozed",
      domain: target.domain,
      subject_id: target.subject_id,
      member_id: target.member_id,
      until: new Date(now.getTime() + reminderReplySnoozeDays * 24 * 60 * 60 * 1000).toISOString(),
    },
  };
}

/** The `slack_reaction.answer` payload: the record of one tap, and what it may change. */
export type SlackReactionAnswerPayload = {
  nudge_action_id: string;
  member_id: string;
  slack_user_id: string;
  slack_ts: string;
  reaction: string;
  /** Absent when the member left two different answers. */
  intent?: SlackReactionIntent;
  /** The reaction pass's clock; the execute arm rebuilds the resolution from it. */
  read_at: string;
  label: string;
  /** Absent when a person decides: executing then records that it was seen, and changes nothing. */
  resolution?: SlackReactionResolution;
  why?: string;
};

export function slackReactionAnswerPayload(value: unknown): SlackReactionAnswerPayload | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  const strings = [
    "nudge_action_id",
    "member_id",
    "slack_user_id",
    "slack_ts",
    "reaction",
    "read_at",
  ];
  if (!strings.every((key) => typeof row[key] === "string" && row[key])) {
    return undefined;
  }
  if (
    row.intent !== undefined &&
    !(row.intent === "done" || row.intent === "needs_time" || row.intent === "not_applicable")
  ) {
    return undefined;
  }
  return row as unknown as SlackReactionAnswerPayload;
}

/** A Slack nudge that asked for a one-tap answer, and where its message is. */
export type SlackReactionNudge = ReminderSend & { slack_ts: string; slack_user_id: string };

/**
 * Every delivered Slack nudge in the lookback that carried the reaction legend and whose message
 * ts was kept, newest first. A send without a ts (an older send, or output that could not be read)
 * is skipped: there is nothing to read the reaction from.
 */
export function listSlackReactionNudges(
  store: Pick<AdminBotServiceStore, "listProposalsByType" | "getExecutionResult">,
  now: Date,
): SlackReactionNudge[] {
  const since = now.getTime() - slackReactionLookbackDays * 24 * 60 * 60 * 1000;
  const out: SlackReactionNudge[] = [];
  for (const proposal of store.listProposalsByType("member_nudge.send")) {
    const payload = record(proposal.proposed_payload);
    const target = record(proposal.target);
    if (payload.channel !== "slack" || payload.reactions !== true) {
      continue;
    }
    const result = store.getExecutionResult(proposal.id);
    const ts = result?.artifacts?.slack_ts;
    if (
      !result ||
      result.status !== "executed" ||
      result.dry_run ||
      !ts ||
      Date.parse(result.executed_at) < since
    ) {
      continue;
    }
    const memberId = typeof target.recipientMemberId === "string" ? target.recipientMemberId : "";
    const slackUserId = typeof payload.target === "string" ? payload.target : "";
    if (!memberId || !slackUserId) {
      continue;
    }
    out.push({
      action_id: proposal.id,
      type: "member_nudge.send",
      subject: "",
      body: typeof payload.message === "string" ? payload.message : "",
      sent_at: result.executed_at,
      member_id: memberId,
      slack_ts: ts,
      slack_user_id: slackUserId,
    });
  }
  return out.sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** One answer a reaction pass found, as the route reports it. */
export type SlackReactionAnswerRow = {
  nudge_action_id: string;
  member_id: string;
  reaction: string;
  mode: "apply" | "review";
  label: string;
  why?: string;
  action_id?: string;
  status?: "executed" | "pending" | "failed" | "already_recorded";
  error?: string;
};
