/**
 * Profile photos for the people the daily Slack roster sync cannot see: Slack Connect members, whose
 * accounts belong to another organization and so are absent from `users.list`.
 *
 * Pure: nothing here reads Slack or touches the store. It decides one field, `avatar_url`, on
 * records that already exist. It never creates a member and never links a Slack ID, because linking
 * has side effects (see docs/operations/slack-roster-sync.md) and a photo refresh should have none.
 */
import type { AdminBotLabMember } from "../../contracts/actions.js";
import {
  classifySlackUser,
  rosterOptOutReason,
  slackMayWrite,
  type SlackDirectoryUser,
} from "./slack-roster-sync.js";

export type ExternalSlackRead = {
  /** Accounts from other organizations, each read with `users.info`. */
  users: SlackDirectoryUser[];
  /** Shared channels whose member list could not be read. */
  failed_channels: { channel: string; reason: string }[];
  /** Accounts Slack would not describe. Their stored photos are left as they are. */
  failed_users: { slack_user_id: string; reason: string }[];
};

/**
 * Reads external accounts: everyone in a shared channel the bot can see, plus `linkedIds` (the
 * roster's own Slack links), minus the workspace's own accounts.
 */
export type ExternalSlackUserReader = (linkedIds: readonly string[]) => Promise<ExternalSlackRead>;

export type ExternalSlackPhotoUpdate = {
  member_id: string;
  slack_user_id: string;
  matched_by: "slack_user_id" | "email";
  avatar_url: string;
};

export type ExternalSlackPhotoPlan = {
  updates: ExternalSlackPhotoUpdate[];
  /** Matched, and the stored photo is already the current one. */
  unchanged: number;
  /** Matched, but the person never uploaded a photo to Slack. */
  no_photo: number;
  /** Matched, but the member or an admin chose the stored photo. */
  kept_own_photo: number;
  /** External accounts with no roster record. Not imported. */
  unmatched: number;
  /** Bots, deactivated, placeholder and do-not-contact accounts or records. */
  skipped: number;
  /** An email that fits several records. Never guessed at. */
  ambiguous: { slack_user_id: string; member_ids: string[] }[];
};

const normalizeEmail = (value: string | undefined) => value?.trim().toLowerCase() || undefined;

export function planExternalSlackPhotos(params: {
  users: readonly SlackDirectoryUser[];
  members: readonly AdminBotLabMember[];
  placeholderIds?: ReadonlySet<string>;
}): ExternalSlackPhotoPlan {
  const plan: ExternalSlackPhotoPlan = {
    updates: [],
    unchanged: 0,
    no_photo: 0,
    kept_own_photo: 0,
    unmatched: 0,
    skipped: 0,
    ambiguous: [],
  };
  const bySlackId = new Map<string, AdminBotLabMember>();
  const byEmail = new Map<string, AdminBotLabMember[]>();
  for (const member of params.members) {
    const slackId = member.slack_user_id?.trim();
    if (slackId) {
      bySlackId.set(slackId, member);
      // A linked record is matched by its link alone: the same address on a different Slack
      // account is a second account, or a second person, and either way not this record's photo.
      continue;
    }
    const email = normalizeEmail(member.email);
    if (email) {
      byEmail.set(email, [...(byEmail.get(email) ?? []), member]);
    }
  }
  const planned = new Set<string>();
  for (const user of params.users) {
    const kind = classifySlackUser(user, params.placeholderIds);
    if (kind !== "member" && kind !== "single_channel_guest" && kind !== "multi_channel_guest") {
      plan.skipped += 1;
      continue;
    }
    let member = bySlackId.get(user.id);
    let matchedBy: ExternalSlackPhotoUpdate["matched_by"] = "slack_user_id";
    if (!member) {
      const email = normalizeEmail(user.email);
      const candidates = email ? (byEmail.get(email) ?? []) : [];
      if (candidates.length > 1) {
        plan.ambiguous.push({
          slack_user_id: user.id,
          member_ids: candidates.map((candidate) => candidate.id),
        });
        continue;
      }
      member = candidates[0];
      matchedBy = "email";
    }
    if (!member) {
      plan.unmatched += 1;
      continue;
    }
    if (rosterOptOutReason(member) || planned.has(member.id)) {
      plan.skipped += 1;
      continue;
    }
    const image = user.image?.trim();
    if (!image) {
      plan.no_photo += 1;
    } else if (member.avatar_url?.trim() === image) {
      plan.unchanged += 1;
    } else if (!slackMayWrite(member, "avatar_url")) {
      plan.kept_own_photo += 1;
    } else {
      planned.add(member.id);
      plan.updates.push({
        member_id: member.id,
        slack_user_id: user.id,
        matched_by: matchedBy,
        avatar_url: image,
      });
    }
  }
  return plan;
}
