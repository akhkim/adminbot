/**
 * Daily public-channel inactivity sweep: the I/O around workflows/members/public-channel-inactivity.ts.
 *
 * Same shape as service.active-channels.ts -- read everything first, then one T3 proposal per
 * removal, self-approved under a named system identity and executed -- plus one DM per person per
 * run naming every channel they were taken out of. Two switches gate the live path, as the
 * activeness sweep does: the lab setting and the caller's `live`. Either missing is a preview that
 * files nothing.
 */
import type { AdminBotSettings } from "../contracts/actions.js";
import {
  buildPublicChannelRemovalNotice,
  judgePublicChannelMember,
  planPublicChannelInactivity,
  publicChannelCutoff,
  publicChannelInactivityDays,
  publicChannelSkipReason,
  type PublicChannelInactivityPlan,
  type PublicChannelInactivitySnapshot,
  type PublicChannelPolicyContext,
  type PublicChannelRemoval,
} from "../workflows/members/public-channel-inactivity.js";
import type { AdminBotService, AdminBotServiceStore } from "./service.js";

export const PUBLIC_CHANNEL_INACTIVITY_APPROVER = "system:public-channel-inactivity-policy";

/** Reads every public channel the bot can see, back to at least `oldest`. */
export type PublicChannelInactivityReader = (window: {
  oldest: Date;
  now: Date;
}) => Promise<PublicChannelInactivitySnapshot>;

type Store = Pick<AdminBotServiceStore, "listLabMembers" | "listProposalsByType" | "getSettings">;

export type PublicChannelInactivityResult = {
  enabled: boolean;
  live: boolean;
  inactivity_days: number;
  cutoff?: string;
  /** Who a live run would remove; in a preview this is the whole answer. */
  would_remove: PublicChannelRemoval[];
  removed: Array<PublicChannelRemoval & { proposal_id: string }>;
  notified: Array<{ user_id: string; channel_ids: string[]; proposal_id: string }>;
  skipped_channels: PublicChannelInactivityPlan["skipped_channels"];
  needs_review: PublicChannelInactivityPlan["needs_review"];
  kept?: PublicChannelInactivityPlan["kept"];
  failed: Array<{ channel_id?: string; user_id: string; reason: string }>;
};

function policyContext(
  store: Store,
  settings: AdminBotSettings | undefined,
  piApproverIds: readonly string[],
  now: Date,
): PublicChannelPolicyContext {
  const members = store.listLabMembers();
  if (!members.length) {
    throw new Error("Refusing cleanup with an empty member database");
  }
  return {
    members,
    piMemberIds: new Set(
      [
        ...piApproverIds,
        settings?.head_professor_member_id,
        settings?.lab_manager_member_id,
      ].filter((id): id is string => Boolean(id?.trim())),
    ),
    exemptMemberIds: new Set(settings?.activeness_exempt_member_ids ?? []),
    exemptChannels: settings?.public_channel_inactivity_exempt_channels ?? [],
    inactivityDays: publicChannelInactivityDays(settings?.public_channel_inactivity_days),
    now,
  };
}

/**
 * Executes `type` proposal `key`, creating it when absent. An executed or rejected one is left
 * alone (a re-run the same day is a no-op, a human rejection stands); a pending one is retried.
 */
async function proposeApproveExecute(
  service: AdminBotService,
  store: Store,
  type: "slack.remove_from_channel" | "slack.send_message",
  key: string,
  matches: (payload: Record<string, unknown> | undefined) => boolean,
  create: () => ReturnType<AdminBotService["createProposal"]>,
  note: string,
): Promise<
  { status: "done" | "skipped"; proposal_id: string } | { status: "failed"; reason: string }
> {
  const previous = store.listProposalsByType(type).find((p) => p.idempotency_key === key);
  if (previous && !matches(previous.proposed_payload as Record<string, unknown> | undefined)) {
    return { status: "failed", reason: "Conflicting proposal under the same key" };
  }
  if (previous?.status === "executed") {
    return { status: "skipped", proposal_id: previous.id };
  }
  if (previous?.status === "rejected") {
    return { status: "failed", reason: "A person rejected this proposal" };
  }
  const proposed = previous ? { ok: true as const, payload: previous } : create();
  if (!proposed.ok) {
    return { status: "failed", reason: proposed.error.message };
  }
  // Standing authorization for this fixed policy only, recorded under its own system identity.
  const approved = service.approve(proposed.payload.id, {
    payload_hash: proposed.payload.payload_hash,
    approver_role: "admin",
    approver_id: PUBLIC_CHANNEL_INACTIVITY_APPROVER,
    note,
  });
  if (!approved.ok) {
    return { status: "failed", reason: approved.error.message };
  }
  const result = await service.execute(proposed.payload.id, {
    dry_run: false,
    idempotency_key: key,
  });
  if (!result.ok) {
    return { status: "failed", reason: result.error.message };
  }
  if (result.payload.status !== "executed") {
    return { status: "failed", reason: "The action was not delivered" };
  }
  return { status: "done", proposal_id: proposed.payload.id };
}

export async function runPublicChannelInactivitySweep(
  service: AdminBotService,
  store: Store,
  read: PublicChannelInactivityReader,
  options: { live?: boolean; preview?: boolean; piApproverIds?: readonly string[]; now?: Date },
): Promise<PublicChannelInactivityResult> {
  const now = options.now ?? new Date();
  const settings = store.getSettings();
  const enabled = settings?.public_channel_inactivity_enabled === true;
  const live = options.live === true && enabled;
  const piApproverIds = options.piApproverIds ?? [];
  const context = policyContext(store, settings, piApproverIds, now);
  const result: PublicChannelInactivityResult = {
    enabled,
    live,
    inactivity_days: context.inactivityDays,
    would_remove: [],
    removed: [],
    notified: [],
    skipped_channels: [],
    needs_review: [],
    failed: [],
  };
  // Off and nobody asked for a preview: do not read Slack at all. A daily cron that reads every
  // public channel's history for nothing is rate-limit budget other jobs need.
  if (!enabled && options.preview !== true) {
    return result;
  }
  // Every read finishes before any removal: the plan is made from one complete snapshot.
  const snapshot = await read({ oldest: publicChannelCutoff(now, context.inactivityDays), now });
  const plan = planPublicChannelInactivity(snapshot, context);
  Object.assign(result, {
    cutoff: plan.cutoff,
    would_remove: plan.removals,
    skipped_channels: plan.skipped_channels,
    needs_review: plan.needs_review,
    kept: plan.kept,
  });
  if (!live) {
    return result;
  }

  const dayKey = now.toISOString().slice(0, 10);
  const channels = new Map(snapshot.channels.map((channel) => [channel.id, channel]));
  for (const removal of plan.removals) {
    // Re-judged against a fresh roster and settings before each removal: a promotion, an
    // exemption or the switch being turned off during the sweep is honored at once.
    const freshSettings = store.getSettings();
    if (freshSettings?.public_channel_inactivity_enabled !== true) {
      result.failed.push({
        channel_id: removal.channel_id,
        user_id: removal.user_id,
        reason: "Sweep was turned off during the run",
      });
      break;
    }
    const channel = channels.get(removal.channel_id);
    const freshContext = policyContext(store, freshSettings, piApproverIds, now);
    if (
      !channel ||
      publicChannelSkipReason(channel, freshContext.exemptChannels) ||
      judgePublicChannelMember(channel, removal.user_id, snapshot.accounts, freshContext)
        .verdict !== "remove"
    ) {
      continue;
    }
    const key = `public-channel-inactivity:${dayKey}:${removal.channel_id}:${removal.user_id}`;
    const outcome = await proposeApproveExecute(
      service,
      store,
      "slack.remove_from_channel",
      key,
      (payload) => payload?.channel === removal.channel_id && payload?.user_id === removal.user_id,
      () =>
        service.createProposal({
          type: "slack.remove_from_channel",
          summary: `Remove ${removal.member_name} from #${removal.channel_name}: no message in ${context.inactivityDays} days`,
          target: {
            service: "slack",
            channel: "slack",
            target: removal.channel_id,
            recipientName: removal.member_name,
            member_id: removal.member_id,
          },
          evidence: [{ source: "adminbot", id: `lab_member:${removal.member_id}` }],
          proposed_payload: { channel: removal.channel_id, user_id: removal.user_id },
          idempotency_key: key,
          undo_plan: "Invite this account back to the channel; they may also rejoin it themselves.",
        }),
      `Standing policy: members with no message in a public channel for ${context.inactivityDays} days are removed from it and told they may rejoin. The PI, admins, maintainers, activeness exemptions, recent joiners, bots, external accounts and accounts without a roster row are never removed.`,
    );
    if (outcome.status === "failed") {
      result.failed.push({
        channel_id: removal.channel_id,
        user_id: removal.user_id,
        reason: outcome.reason,
      });
    } else if (outcome.status === "done") {
      result.removed.push({ ...removal, proposal_id: outcome.proposal_id });
    }
  }

  // One message per person, naming every channel removed today. Removals that were already done
  // by an earlier run today were notified by that run, so only this run's removals count.
  const byUser = new Map<string, PublicChannelRemoval[]>();
  for (const removal of result.removed) {
    byUser.set(removal.user_id, [...(byUser.get(removal.user_id) ?? []), removal]);
  }
  for (const [userId, removals] of byUser) {
    const channelIds = [...new Set(removals.map((removal) => removal.channel_id))].toSorted();
    const first = removals[0];
    const target = `user:${userId}`;
    const message = buildPublicChannelRemovalNotice({
      firstName: first.first_name,
      channelIds,
      inactivityDays: context.inactivityDays,
    });
    const key = `public-channel-inactivity-notice:${dayKey}:${userId}:${channelIds.join(",")}`;
    const outcome = await proposeApproveExecute(
      service,
      store,
      "slack.send_message",
      key,
      (payload) => payload?.target === target,
      () =>
        service.createProposal({
          type: "slack.send_message",
          risk_tier: "T3",
          summary: `Tell ${first.member_name} they were removed from ${channelIds.length} quiet public channel(s)`,
          target: {
            service: "slack",
            channel: "slack",
            target,
            recipientName: first.member_name,
            member_id: first.member_id,
          },
          evidence: [{ source: "adminbot", id: `lab_member:${first.member_id}` }],
          proposed_payload: { tool: "message", action: "send", channel: "slack", target, message },
          idempotency_key: key,
          undo_plan: "Send a follow-up in Slack if the removal is reversed.",
        }),
      "Standing policy: a member removed from quiet public channels is told once, naming every channel, and invited to rejoin.",
    );
    if (outcome.status === "failed") {
      result.failed.push({ user_id: userId, reason: `Notice not sent: ${outcome.reason}` });
    } else {
      result.notified.push({
        user_id: userId,
        channel_ids: channelIds,
        proposal_id: outcome.proposal_id,
      });
    }
  }
  return result;
}
