// Who to take out of a public Slack channel for not writing in it, and who must never be.
//
// The lab head's rule: in every public channel, a member with no message in the last five weeks is
// removed and told they may rejoin, to cut the notification noise for everyone else. This module
// is the decision and nothing else -- no Slack, no store, no clock -- so the rule can be read and
// tested on its own. The reads live in connectors/slack-public-channels.ts and the proposals in
// kernel/service.public-channel-inactivity.ts.
//
// Most of what follows is the list of things it refuses to decide. A removal is cheap to undo for
// the person (they rejoin) but it is still AdminBot acting on somebody, so every doubt is a keep:
//
// - A channel whose history read failed or was cut short is skipped whole. "No message seen" from a
//   partial read is not "no message sent", and the difference is somebody active being removed.
// - A Slack account no roster row claims is reported, never removed, the same refusal
//   active-channel-audit.ts makes: the roster not knowing somebody is a gap in the roster.
// - The PI, admins, maintainers, the activeness exemptions, bots, deleted and Slack Connect
//   accounts are kept whatever their history says.
// - Somebody who joined the channel (a `channel_join` inside the window) or the lab (a roster row
//   created inside the window) is kept: five quiet weeks cannot have passed yet.
// - The default channel (#general) cannot be left, and the two active channels belong to the
//   activeness policy, which has its own warn-then-pause ladder. A second, different rule over the
//   same room would remove people that policy has decided to keep.

import { adminBotIsAdminOrAbove, type AdminBotLabMember } from "../../contracts/actions.js";
import { ADMINBOT_ACTIVE_CHANNELS } from "./access-audit.js";

export const PUBLIC_CHANNEL_INACTIVITY_DEFAULT_DAYS = 35;
/** Below a week the rule stops being "quiet for a while" and starts being "away on holiday". */
export const PUBLIC_CHANNEL_INACTIVITY_MIN_DAYS = 7;
export const PUBLIC_CHANNEL_INACTIVITY_MAX_DAYS = 365;

const DAY_MS = 86_400_000;
const SLACK_USER_ID = /^[UW][A-Z0-9]+$/u;
const SLACK_CHANNEL_ID = /^C[A-Z0-9]+$/u;

/** One Slack account as the reader saw it. */
export type PublicChannelAccount = {
  id: string;
  is_bot: boolean;
  deleted: boolean;
  /** Slack Connect or another organization's account: not the lab's to remove. */
  external: boolean;
  first_name?: string;
};

/** One public channel as the reader saw it. Timestamps are ISO strings. */
export type PublicChannelRead = {
  id: string;
  name: string;
  /** Slack's default channel (#general), which nobody can leave. */
  is_general: boolean;
  members: string[];
  /**
   * True only when every page of members, history and thread replies in the window was read. The
   * reader sets it false, with `history_error`, for anything else -- including a channel it chose
   * not to read and one the bot is not in.
   */
  history_complete: boolean;
  history_error?: string;
  /** Newest message (top-level or thread reply) each user wrote inside the window. */
  last_posted_at: Record<string, string>;
  /** Newest `channel_join` each user has inside the window. */
  joined_at: Record<string, string>;
};

export type PublicChannelInactivitySnapshot = {
  /** The oldest instant the reader looked at; must be at or before the policy's cutoff. */
  window_start: string;
  channels: PublicChannelRead[];
  accounts: Record<string, PublicChannelAccount>;
};

export type PublicChannelSkipReason =
  | "default_channel"
  | "activeness_policy"
  | "exempt_channel"
  | "history_incomplete"
  | "invalid_channel_id"
  | "invalid_member_id";

export type PublicChannelKeepReason =
  | "bot"
  | "deleted"
  | "external"
  | "posted_recently"
  | "joined_channel_recently"
  | "joined_lab_recently"
  | "protected_role"
  | "activeness_exempt";

export type PublicChannelReviewReason =
  | "unknown_account"
  | "no_roster_row"
  | "ambiguous_roster_match";

export type PublicChannelVerdict =
  | { verdict: "keep"; reason: PublicChannelKeepReason }
  | { verdict: "needs_review"; reason: PublicChannelReviewReason }
  | { verdict: "remove"; member: AdminBotLabMember };

export type PublicChannelRemoval = {
  channel_id: string;
  channel_name: string;
  user_id: string;
  member_id: string;
  member_name: string;
  first_name: string;
};

export type PublicChannelInactivityPlan = {
  cutoff: string;
  removals: PublicChannelRemoval[];
  skipped_channels: Array<{
    channel_id: string;
    channel_name: string;
    reason: PublicChannelSkipReason;
    detail?: string;
  }>;
  needs_review: Array<{
    channel_id: string;
    channel_name: string;
    user_id: string;
    reason: PublicChannelReviewReason;
  }>;
  kept: Record<PublicChannelKeepReason, number>;
};

/** What the policy is told about the lab, beyond the snapshot. */
export type PublicChannelPolicyContext = {
  members: readonly AdminBotLabMember[];
  /** The head professor, the lab manager and the PI approvers, by member id. */
  piMemberIds: ReadonlySet<string>;
  /** settings.activeness_exempt_member_ids. */
  exemptMemberIds: ReadonlySet<string>;
  /** Channel names (with or without `#`) or ids an admin has taken out of the policy. */
  exemptChannels: readonly string[];
  inactivityDays: number;
  now: Date;
};

export function publicChannelInactivityDays(value: number | undefined): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= PUBLIC_CHANNEL_INACTIVITY_MIN_DAYS &&
    value <= PUBLIC_CHANNEL_INACTIVITY_MAX_DAYS
    ? value
    : PUBLIC_CHANNEL_INACTIVITY_DEFAULT_DAYS;
}

export function publicChannelCutoff(now: Date, inactivityDays: number): Date {
  return new Date(now.getTime() - inactivityDays * DAY_MS);
}

function normalizeChannel(value: string): string {
  return value.trim().replace(/^#/u, "").toLowerCase();
}

/** Why a whole channel is out of scope, or undefined when its members may be judged. */
export function publicChannelSkipReason(
  channel: PublicChannelRead,
  exemptChannels: readonly string[],
): { reason: PublicChannelSkipReason; detail?: string } | undefined {
  if (!SLACK_CHANNEL_ID.test(channel.id)) {
    return { reason: "invalid_channel_id" };
  }
  if (channel.is_general) {
    return { reason: "default_channel" };
  }
  const exempt = new Set(exemptChannels.map(normalizeChannel));
  if (exempt.has(normalizeChannel(channel.name)) || exempt.has(channel.id.toLowerCase())) {
    return { reason: "exempt_channel" };
  }
  if (ADMINBOT_ACTIVE_CHANNELS.includes(channel.name)) {
    return { reason: "activeness_policy" };
  }
  if (!channel.history_complete) {
    return {
      reason: "history_incomplete",
      ...(channel.history_error ? { detail: channel.history_error } : {}),
    };
  }
  // One malformed id means the member list is not what Slack holds; judging the rest of it would be
  // judging a list nobody can vouch for.
  if (channel.members.some((id) => !SLACK_USER_ID.test(id))) {
    return { reason: "invalid_member_id" };
  }
  return undefined;
}

function rosterMatches(members: readonly AdminBotLabMember[], userId: string): AdminBotLabMember[] {
  return members.filter(
    (member) =>
      member.slack_user_id?.trim() === userId ||
      (member.alternate_slack_user_ids ?? []).some((id) => id.trim() === userId),
  );
}

function isProtected(member: AdminBotLabMember, context: PublicChannelPolicyContext): boolean {
  return adminBotIsAdminOrAbove(member.privilege_level) || context.piMemberIds.has(member.id);
}

/**
 * One member of one in-scope channel. Exported so the live pass can re-ask it against a fresh
 * roster before each removal: a promotion or an exemption made mid-sweep must be honored.
 */
export function judgePublicChannelMember(
  channel: PublicChannelRead,
  userId: string,
  accounts: Readonly<Record<string, PublicChannelAccount>>,
  context: PublicChannelPolicyContext,
): PublicChannelVerdict {
  const account = accounts[userId];
  if (!account) {
    return { verdict: "needs_review", reason: "unknown_account" };
  }
  if (account.is_bot) {
    return { verdict: "keep", reason: "bot" };
  }
  if (account.deleted) {
    return { verdict: "keep", reason: "deleted" };
  }
  if (account.external) {
    return { verdict: "keep", reason: "external" };
  }
  const cutoff = publicChannelCutoff(context.now, context.inactivityDays).toISOString();
  const posted = channel.last_posted_at[userId];
  if (posted && posted >= cutoff) {
    return { verdict: "keep", reason: "posted_recently" };
  }
  const joined = channel.joined_at[userId];
  if (joined && joined >= cutoff) {
    return { verdict: "keep", reason: "joined_channel_recently" };
  }
  const matched = rosterMatches(context.members, userId);
  // Protection first: an account two rows claim is still kept if either of them is the PI.
  if (matched.some((member) => isProtected(member, context))) {
    return { verdict: "keep", reason: "protected_role" };
  }
  if (matched.some((member) => context.exemptMemberIds.has(member.id))) {
    return { verdict: "keep", reason: "activeness_exempt" };
  }
  if (matched.length === 0) {
    return { verdict: "needs_review", reason: "no_roster_row" };
  }
  if (new Set(matched.map((member) => member.id)).size > 1) {
    return { verdict: "needs_review", reason: "ambiguous_roster_match" };
  }
  const member = matched[0];
  if (member.created_at && member.created_at >= cutoff) {
    return { verdict: "keep", reason: "joined_lab_recently" };
  }
  return { verdict: "remove", member };
}

function firstName(member: AdminBotLabMember, account: PublicChannelAccount | undefined): string {
  const preferred = member.preferred_name?.trim().split(/\s+/u)[0];
  const fromName = member.name.trim().split(/\s+/u)[0];
  return preferred || fromName || account?.first_name?.trim() || "there";
}

export function planPublicChannelInactivity(
  snapshot: PublicChannelInactivitySnapshot,
  context: PublicChannelPolicyContext,
): PublicChannelInactivityPlan {
  const cutoff = publicChannelCutoff(context.now, context.inactivityDays);
  // A reader that looked at less than the whole window would make everybody quiet since its start
  // look inactive. Refused for the whole run, not per channel: it is the reader that is wrong.
  if (!(snapshot.window_start <= cutoff.toISOString())) {
    throw new Error("Public channel snapshot does not cover the inactivity window");
  }
  const plan: PublicChannelInactivityPlan = {
    cutoff: cutoff.toISOString(),
    removals: [],
    skipped_channels: [],
    needs_review: [],
    kept: {
      bot: 0,
      deleted: 0,
      external: 0,
      posted_recently: 0,
      joined_channel_recently: 0,
      joined_lab_recently: 0,
      protected_role: 0,
      activeness_exempt: 0,
    },
  };
  for (const channel of snapshot.channels) {
    const skip = publicChannelSkipReason(channel, context.exemptChannels);
    if (skip) {
      plan.skipped_channels.push({ channel_id: channel.id, channel_name: channel.name, ...skip });
      continue;
    }
    for (const userId of new Set(channel.members)) {
      const verdict = judgePublicChannelMember(channel, userId, snapshot.accounts, context);
      if (verdict.verdict === "keep") {
        plan.kept[verdict.reason] += 1;
      } else if (verdict.verdict === "needs_review") {
        plan.needs_review.push({
          channel_id: channel.id,
          channel_name: channel.name,
          user_id: userId,
          reason: verdict.reason,
        });
      } else {
        plan.removals.push({
          channel_id: channel.id,
          channel_name: channel.name,
          user_id: userId,
          member_id: verdict.member.id,
          member_name: verdict.member.name,
          first_name: firstName(verdict.member, snapshot.accounts[userId]),
        });
      }
    }
  }
  return plan;
}

function describeWindow(days: number): string {
  if (days % 7 === 0) {
    const weeks = days / 7;
    return weeks === 1 ? "week" : `${weeks} weeks`;
  }
  return `${days} days`;
}

function joinChannels(channelIds: readonly string[]): string {
  const links = channelIds.map((id) => `<#${id}>`);
  if (links.length <= 1) {
    return links.join("");
  }
  return `${links.slice(0, -1).join(", ")} and ${links.at(-1)}`;
}

/** The one DM a person gets per run, naming every channel they were taken out of. */
export function buildPublicChannelRemovalNotice(params: {
  firstName: string;
  channelIds: readonly string[];
  inactivityDays: number;
}): string {
  const plural = params.channelIds.length > 1;
  return (
    `Hi ${params.firstName}, to cut down on notifications for everyone, I've removed you from ` +
    `${joinChannels(params.channelIds)} because there were no messages from you there in the last ` +
    `${describeWindow(params.inactivityDays)}. You're welcome to rejoin any time if ` +
    `${plural ? "any of them is" : "the channel is"} still relevant to you.`
  );
}
