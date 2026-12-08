/**
 * The activeness sweep (rules in workflows/members/activeness.ts).
 *
 * What it has done to whom is the audit log, so there is no second record to drift from it. A run
 * is a preview unless the caller says `live`.
 */
import { randomUUID } from "node:crypto";
import type { AdminBotAuditEvent, AdminBotLabMember } from "../contracts/actions.js";
import { ADMINBOT_ACTIVE_CHANNELS } from "../workflows/members/access-audit.js";
import {
  buildActivenessWarning,
  isSubjectToActiveness,
  judgeActiveness,
  type ActivenessState,
  type ActivenessStep,
  type ActivenessVerdict,
} from "../workflows/members/activeness.js";
import type { AdminBotService, AdminBotServiceStore } from "./service.js";

type ActivenessStore = Pick<
  AdminBotServiceStore,
  | "listLabMembers"
  | "listMeetings"
  | "listPaperWeeklyUpdates"
  | "listAuditEventsSince"
  | "recordAudit"
>;

const EVENTS = {
  warned: "members.activeness_warned",
  cleared: "members.activeness_cleared",
  paused: "members.activeness_paused",
  restored: "members.activeness_restored",
  reviewed: "members.activeness_review_requested",
} as const;

const SLACK_ID = /^[UW][A-Z0-9]+$/u;

function activenessStates(
  store: Pick<AdminBotServiceStore, "listAuditEventsSince">,
): Map<string, ActivenessState> {
  const events = Object.values(EVENTS)
    .flatMap((type) => store.listAuditEventsSince(type, ""))
    .toSorted((left, right) => left.timestamp.localeCompare(right.timestamp));
  const states = new Map<string, ActivenessState>();
  for (const event of events) {
    const id = event.details?.member_id;
    if (typeof id !== "string") {
      continue;
    }
    const state = states.get(id) ?? {};
    const at = event.timestamp;
    if (event.type === EVENTS.warned) {
      states.set(id, { ...state, warned_at: at });
    } else if (event.type === EVENTS.paused) {
      states.set(id, { ...state, paused_at: at });
    } else if (event.type === EVENTS.reviewed) {
      states.set(id, { ...state, reviewed_at: at });
    } else if (event.type === EVENTS.restored) {
      states.set(id, { restored_at: at });
    } else {
      states.set(id, state.restored_at ? { restored_at: state.restored_at } : {});
    }
  }
  return states;
}

/** Why this invite must wait: the account belongs to somebody the policy has paused. */
export function activenessInviteBlock(
  store: Pick<AdminBotServiceStore, "listAuditEventsSince" | "listLabMembers">,
  channel: string,
  userId: string,
): string | undefined {
  if (!ADMINBOT_ACTIVE_CHANNELS.includes(channel)) {
    return undefined;
  }
  const states = activenessStates(store);
  const paused = store
    .listLabMembers()
    .find(
      (member) =>
        member.slack_user_id?.trim() === userId &&
        isSubjectToActiveness(member) &&
        states.get(member.id)?.paused_at,
    );
  return paused
    ? `${paused.name} is paused from #${channel} by the activeness policy; restore them first`
    : undefined;
}

/** Newest time each member wrote a weekly update or touched a paper. */
function lastUpdates(store: ActivenessStore): Map<string, string> {
  const latest = new Map<string, string>();
  const note = (id: string | undefined, at: string) => {
    if (id && at > (latest.get(id) ?? "")) {
      latest.set(id, at);
    }
  };
  for (const update of store.listPaperWeeklyUpdates()) {
    note(update.member_id, update.updated_at);
  }
  for (const type of ["paper_slot.updated", "paper.upserted"]) {
    for (const event of store.listAuditEventsSince(type, "")) {
      note(event.actor, event.timestamp);
    }
  }
  return latest;
}

function record(
  store: ActivenessStore,
  type: AdminBotAuditEvent["type"],
  actor: string,
  memberId: string,
  now: Date,
  reasons: readonly string[] = [],
) {
  store.recordAudit({
    id: `aud_${randomUUID()}`,
    timestamp: now.toISOString(),
    type,
    actor,
    details: { member_id: memberId, reasons: [...reasons] },
  });
}

/** Take a paused member out of the active channels through the usual proposal trail. */
async function removeFromActiveChannels(
  service: AdminBotService,
  member: AdminBotLabMember,
  userId: string,
  warnedAt: string,
): Promise<{ removed: number; failures: string[] }> {
  let removed = 0;
  const failures: string[] = [];
  for (const channel of ADMINBOT_ACTIVE_CHANNELS) {
    const key = `activeness-pause:${member.id}:${channel}:${warnedAt}`;
    const proposed = service.createProposal({
      type: "slack.remove_from_channel",
      summary: `Pause ${member.name} from #${channel} (activeness policy)`,
      target: {
        service: "slack",
        channel: "slack",
        target: channel,
        recipientMemberId: member.id,
      },
      proposed_payload: { channel, user_id: userId },
      idempotency_key: key,
      undo_plan: "Restore the member in AdminBot, which invites them back.",
    });
    if (!proposed.ok) {
      failures.push(proposed.error.message);
      continue;
    }
    const approved = service.approve(proposed.payload.id, {
      payload_hash: proposed.payload.payload_hash,
      approver_role: "admin",
      approver_id: "system:activeness-policy",
      note: "Standing policy: paused after an unanswered activeness warning. Admins are exempt.",
    });
    const result = approved.ok
      ? await service.execute(proposed.payload.id, { dry_run: false, idempotency_key: key })
      : approved;
    if (result.ok && result.payload.status === "executed") {
      removed += 1;
    } else {
      failures.push(
        result.ok ? `Removal from #${channel} was not delivered` : result.error.message,
      );
    }
  }
  return { removed, failures };
}

async function inviteBack(
  service: AdminBotService,
  member: AdminBotLabMember,
  stamp: string,
): Promise<string[]> {
  const userId = member.slack_user_id?.trim();
  if (!userId || !SLACK_ID.test(userId)) {
    return ["No linked Slack account to invite"];
  }
  const failures: string[] = [];
  for (const channel of ADMINBOT_ACTIVE_CHANNELS) {
    const proposed = service.createProposal({
      type: "slack.invite_to_channel",
      summary: `Add ${member.name} back to #${channel} (activeness restored)`,
      target: {
        service: "slack",
        channel: "slack",
        target: channel,
        recipientMemberId: member.id,
      },
      proposed_payload: { channel, user_id: userId },
      idempotency_key: `activeness-restore:${member.id}:${channel}:${stamp}`,
      undo_plan: "Remove the member from the channel.",
    });
    const result = proposed.ok
      ? await service.execute(proposed.payload.id, { dry_run: false })
      : proposed;
    if (!result.ok) {
      failures.push(result.error.message);
    }
  }
  return failures;
}

export type ActivenessRow = ActivenessVerdict & {
  member_id: string;
  name: string;
  step: ActivenessStep;
};

export async function runActivenessSweep(
  service: AdminBotService,
  store: ActivenessStore,
  options: { actor: string; live?: boolean; now?: Date },
) {
  const now = options.now ?? new Date();
  const live = options.live === true;
  const members = store.listLabMembers();
  const meetings = store.listMeetings();
  const updates = lastUpdates(store);
  const states = activenessStates(store);
  const actions: ActivenessRow[] = [];
  const failed: Array<{ member_id: string; reason: string }> = [];
  // Reported, not failed: a missing Slack link would otherwise turn the job red every day.
  const needs_person: string[] = [];

  for (const member of members) {
    const state = states.get(member.id) ?? {};
    const lastUpdateAt = updates.get(member.id);
    const verdict = judgeActiveness({
      member,
      meetings,
      ...(lastUpdateAt ? { lastUpdateAt } : {}),
      state,
      now,
    });
    const { step } = verdict;
    if (!step) {
      continue;
    }
    actions.push({ ...verdict, step, member_id: member.id, name: member.name });
    if (!live) {
      continue;
    }
    const fail = (reason: string) => failed.push({ member_id: member.id, reason });
    const done = (type: AdminBotAuditEvent["type"]) =>
      record(store, type, options.actor, member.id, now, verdict.reasons);

    if (step === "warn") {
      const title = "Please check in: active channel access";
      let reached = false;
      // Slack and email, so a muted app is not the only warning somebody gets.
      for (const channel of ["slack", "email"] as const) {
        const sent = await service.sendMemberNudge(
          {
            channel,
            recipient_member_ids: [member.id],
            message: buildActivenessWarning(verdict),
            kind: "nudge",
            title,
            ...(channel === "email" ? { subject: title } : {}),
            tab: "myOnboarding",
            important: true,
          },
          options.actor,
          { dedupePortalNotification: true },
        );
        if (!sent.ok) {
          fail(sent.error.message);
          continue;
        }
        for (const delivery of sent.payload.deliveries ?? []) {
          // "unknown" may have arrived, so it counts: warning twice is worse than once.
          if (delivery.outcome === "executed" || delivery.outcome === "unknown") {
            reached = true;
          } else {
            fail(delivery.reason ?? `${channel} warning was not delivered`);
          }
        }
      }
      // Nothing delivered means no clock started: nobody is paused without having been told.
      if (reached) {
        done(EVENTS.warned);
      } else {
        needs_person.push(member.id);
      }
    } else if (step === "pause") {
      const userId = member.slack_user_id?.trim();
      if (!userId || !SLACK_ID.test(userId)) {
        needs_person.push(member.id);
        continue;
      }
      const result = await removeFromActiveChannels(service, member, userId, state.warned_at ?? "");
      result.failures.forEach(fail);
      if (result.removed > 0) {
        done(EVENTS.paused);
      }
    } else if (step === "restore") {
      // Recorded first: the invite block reads this log and would refuse the invites otherwise.
      done(EVENTS.restored);
      (await inviteBack(service, member, state.paused_at ?? "")).forEach(fail);
    } else {
      // "clear" resets the warning; "review" only marks that an admin has been shown this person.
      done(step === "clear" ? EVENTS.cleared : EVENTS.reviewed);
    }
  }
  return { live, actions, failed, needs_person };
}

/** An admin's override: let somebody back in now and give them a fresh window. */
export async function restoreActiveness(
  service: AdminBotService,
  store: ActivenessStore,
  memberId: string,
  actor: string,
  now = new Date(),
) {
  const member = store.listLabMembers().find((row) => row.id === memberId);
  if (!member) {
    return undefined;
  }
  record(store, EVENTS.restored, actor, member.id, now);
  return { member_id: member.id, failed: await inviteBack(service, member, now.toISOString()) };
}
