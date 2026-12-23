// The lab manager's weekly update on unanswered reminders: the half with a clock, a ledger and a
// way to send. Who is listed and how it reads is pure (workflows/nudges/pending-update.ts).
//
// It goes out through sendMemberNudge like every other nudge, once per channel, so proposals, audit
// rows, formatting and the automatic retry of a failed send (kernel/deliveries.ts) all apply.
import {
  adminBotIsAlumniMember,
  adminBotReceivesNudges,
  type AdminBotLabMember,
  type AdminBotMemberNotification,
  type AdminBotMemberNudgeRequest,
  type AdminBotMemberNudgeResult,
  type AdminBotPaperRecord,
} from "../contracts/actions.js";
import { adminBotOutreachEmail } from "../contracts/member-outreach-email.js";
import { parseAdminBotMemberRoles } from "../contracts/member-roles.js";
import type { AdminBotNudgeLedgerRecord } from "../contracts/paper-cycle.js";
import { missingMandatoryProfileFields } from "../contracts/profile-completion.js";
import {
  isPendingUpdateTime,
  PENDING_UPDATE_TITLE,
  pendingUpdateClock,
  pendingUpdateMessage,
  pendingUpdateSubject,
  type PendingPerson,
  type PendingUpdateConfig,
} from "../workflows/nudges/pending-update.js";
import {
  isValidTimezone,
  PROFESSOR_DIGEST_DEFAULT_TIMEZONE,
} from "../workflows/nudges/professor-digest.js";
import type { NudgeItem } from "../workflows/papers/paper-slots.js";
import type { AdminBotServiceResponse, AdminBotServiceStore } from "./service.js";

/** One ledger row per channel, so a channel that never got its turn is caught up on its own. */
const DOMAIN = "pending_update";
const CHANNELS = ["slack", "email"] as const;
type Channel = (typeof CHANNELS)[number];

type Deps = {
  store: Pick<
    AdminBotServiceStore,
    | "getLabMember"
    | "listEscalatedMemberNotifications"
    | "listLabMembers"
    | "listMemberNotifications"
    | "listNudgeLedger"
    | "saveMemberNotification"
    | "saveNudgeLedgerEntry"
  >;
  labManagerMemberId: string | undefined;
  headProfessorMemberId: string | undefined;
  /** Every open item on every live paper, with the members it is asked of. */
  openPaperItems: (
    now: Date,
  ) => Array<{ paper: AdminBotPaperRecord; item: NudgeItem; memberIds: string[] }>;
  /** Reminder titles this update restates from live records instead of repeating the card. */
  profileTitles: ReadonlySet<string>;
  evidenceTitle: string;
  sendMemberNudge: (
    request: AdminBotMemberNudgeRequest,
  ) => Promise<AdminBotServiceResponse<AdminBotMemberNudgeResult>>;
  recordAudit: (event: {
    type: "pending_update.swept";
    actor: string;
    details: Record<string, unknown>;
  }) => void;
};

export type PendingUpdateSweepResult = {
  /** "sent", or why nothing went out. */
  outcome: "sent" | "preview" | "disabled" | "not_yet" | "already_sent" | "nothing_pending";
  /** The Monday of the week this run belongs to, in the lab manager's timezone. */
  week: string;
  recipient_member_id: string;
  people?: number;
  subject?: string;
  message?: string;
  /** What happened on each channel this run used. */
  channels?: Partial<Record<Channel, "executed" | "not_delivered" | "failed" | "unknown">>;
  /** Channels with no address on file for the lab manager. */
  unavailable_channels?: Channel[];
};

/**
 * One update a week to the lab manager, on Slack, by email and in the portal.
 *
 * The cron runs hourly for reliability, not frequency: the first run at or after the send time
 * sends, and the rest of the week stops at the ledger. A week with nobody to list sends nothing.
 */
export async function sweepPendingUpdate(
  deps: Deps,
  actor: string,
  config: PendingUpdateConfig,
  options: { nowIso?: string; dryRun?: boolean } = {},
): Promise<AdminBotServiceResponse<PendingUpdateSweepResult>> {
  const now = options.nowIso ? new Date(options.nowIso) : new Date();
  const manager = resolveLabManager(deps);
  if (!manager.ok) {
    return manager.error;
  }
  const { member } = manager;
  const zone =
    config.timezone ??
    (member.timezone && isValidTimezone(member.timezone)
      ? member.timezone
      : PROFESSOR_DIGEST_DEFAULT_TIMEZONE);
  const clock = pendingUpdateClock(now, zone);
  const base = { week: clock.week, recipient_member_id: member.id };
  const done = (
    outcome: PendingUpdateSweepResult["outcome"],
    extra: Partial<PendingUpdateSweepResult> = {},
  ): AdminBotServiceResponse<PendingUpdateSweepResult> => ({
    ok: true,
    status: 200,
    payload: { outcome, ...base, ...extra },
  });

  if (!options.dryRun) {
    if (!config.enabled) {
      return done("disabled");
    }
    if (!isPendingUpdateTime(clock, config)) {
      return done("not_yet");
    }
  }
  const reachable = CHANNELS.filter((channel) =>
    channel === "slack" ? member.slack_user_id : adminBotOutreachEmail(member),
  );
  const unavailable = CHANNELS.filter((channel) => !reachable.includes(channel));
  if (!reachable.length) {
    return failure(409, `${member.name} has neither a Slack account nor an email on the roster`);
  }
  const sentThisWeek = (channel: Channel) => {
    const at = ledgerEntry(deps, channel, member.id)?.last_nudged_at;
    return Boolean(at) && pendingUpdateClock(new Date(at as string), zone).week === clock.week;
  };
  const due = options.dryRun ? reachable : reachable.filter((channel) => !sentThisWeek(channel));
  if (!due.length) {
    return done("already_sent");
  }

  const people = collectPendingPeople(deps, member.id, now, config);
  if (!people.length) {
    return done("nothing_pending");
  }
  const subject = pendingUpdateSubject(people.length);
  const message = pendingUpdateMessage(people);
  const summary = {
    people: people.length,
    subject,
    message,
    ...(unavailable.length ? { unavailable_channels: unavailable } : {}),
  };
  if (options.dryRun) {
    return done("preview", summary);
  }

  retireOldCards(deps, member.id, message, now);
  const channels: NonNullable<PendingUpdateSweepResult["channels"]> = {};
  const errors: string[] = [];
  for (const channel of due) {
    const sent = await deps.sendMemberNudge({
      channel,
      recipient_member_ids: [member.id],
      subject,
      title: PENDING_UPDATE_TITLE,
      message,
      kind: "nudge",
    });
    const delivery = sent.ok ? sent.payload.deliveries?.[0] : undefined;
    if (!delivery) {
      // Nothing was attempted, so the row stays unstamped and the next hourly run tries again.
      const reason = sent.ok ? sent.payload.skipped[0]?.reason : sent.error.message;
      errors.push(`${channel}: ${reason ?? "not sent"}`);
      continue;
    }
    channels[channel] = delivery.outcome;
    // A failed or uncertain send belongs to kernel/deliveries.ts, which checks and retries it; a
    // second attempt from here could put the same update in front of them twice. One a connector
    // declined is retried by nobody, so it stays unstamped for the next hourly run.
    if (delivery.outcome !== "not_delivered") {
      stamp(deps, channel, member.id, now.toISOString());
    }
    if (delivery.outcome !== "executed") {
      errors.push(`${channel}: ${delivery.reason ?? delivery.outcome}`);
    }
  }
  deps.recordAudit({
    type: "pending_update.swept",
    actor,
    details: {
      ...base,
      people: people.length,
      channels,
      ...(unavailable.length ? { unavailable_channels: unavailable } : {}),
      ...(errors.length ? { errors } : {}),
    },
  });
  if (errors.length) {
    return failure(
      502,
      `the update for ${member.name} did not go out on every channel (${errors.join("; ")})`,
    );
  }
  return done("sent", { ...summary, channels });
}

/**
 * The lab manager in the settings, else the one active member holding the Lab Manager role.
 *
 * Never a wider audience as a fallback: this names people who have not answered, which is for the
 * person following up and not for every admin.
 */
function resolveLabManager(
  deps: Deps,
):
  | { ok: true; member: AdminBotLabMember }
  | { ok: false; error: AdminBotServiceResponse<PendingUpdateSweepResult> } {
  const refuse = (message: string) => ({ ok: false, error: failure(409, message) }) as const;
  const eligible = (member: AdminBotLabMember) =>
    !adminBotIsAlumniMember(member) && member.id !== deps.headProfessorMemberId;
  if (deps.labManagerMemberId) {
    const member = deps.store.getLabMember(deps.labManagerMemberId);
    return member && eligible(member)
      ? { ok: true, member }
      : refuse("the lab manager in Settings cannot receive this update; choose another member");
  }
  const holders = deps.store
    .listLabMembers()
    .filter(
      (member) =>
        eligible(member) &&
        parseAdminBotMemberRoles(member.role).some((role) => role.toLowerCase() === "lab manager"),
    );
  const [only] = holders;
  if (!only) {
    return refuse("no lab manager: set one in Settings, or give a member the Lab Manager role");
  }
  return holders.length === 1
    ? { ok: true, member: only }
    : refuse("more than one member has the Lab Manager role; choose the lab manager in Settings");
}

function collectPendingPeople(
  deps: Deps,
  managerId: string,
  now: Date,
  config: PendingUpdateConfig,
): PendingPerson[] {
  // Only people AdminBot is allowed to chase. Somebody taken off the nudge list was taken off on
  // purpose, and listing them here would be chasing them by another route.
  const roster = new Map(
    deps.store
      .listLabMembers()
      .filter(
        (member) =>
          !adminBotIsAlumniMember(member) &&
          adminBotReceivesNudges(member) &&
          member.id !== managerId &&
          member.id !== deps.headProfessorMemberId,
      )
      .map((member) => [member.id, member]),
  );
  const people = new Map<string, PendingPerson>();
  const personFor = (member: AdminBotLabMember): PendingPerson => {
    const existing = people.get(member.id);
    if (existing) {
      return existing;
    }
    const person: PendingPerson = {
      member_id: member.id,
      name: member.name,
      ...(member.slack_user_id ? {} : { noSlack: true }),
      missingProfileFields: 0,
      papers: [],
      reminders: [],
    };
    people.set(member.id, person);
    return person;
  };

  // The paper reminder's ledger only counts Slack messages that arrived, so somebody with no Slack
  // account is never "asked". For them the escalated portal card is the evidence of no answer.
  const evidenceUnread = new Set<string>();
  for (const notification of deps.store.listEscalatedMemberNotifications()) {
    const member = roster.get(notification.member_id);
    if (!member) {
      continue;
    }
    if (notification.title === deps.evidenceTitle) {
      evidenceUnread.add(member.id);
    } else if (deps.profileTitles.has(notification.title)) {
      const missing = missingMandatoryProfileFields(member).length;
      if (missing > 0) {
        personFor(member).missingProfileFields = missing;
      }
    } else {
      addReminder(personFor(member), notification);
    }
  }

  const ledger = new Map<string, AdminBotNudgeLedgerRecord>(
    deps.store
      .listNudgeLedger()
      .map((entry) => [`${entry.domain}|${entry.subject_id}|${entry.member_id}`, entry]),
  );
  for (const { paper, item, memberIds } of deps.openPaperItems(now)) {
    for (const memberId of memberIds) {
      const member = roster.get(memberId);
      if (!member) {
        continue;
      }
      const entry = ledger.get(`${item.domain}|${item.subjectId}|${memberId}`);
      // A snooze is an answer: they said when they will get to it.
      if (entry?.snoozed_until && Date.parse(entry.snoozed_until) > now.getTime()) {
        continue;
      }
      const asked = entry?.nudge_count ?? 0;
      const unreachable = !member.slack_user_id && evidenceUnread.has(memberId);
      if (asked < config.afterNudges && !unreachable) {
        continue;
      }
      const { papers } = personFor(member);
      const row = papers.find((candidate) => candidate.title === paper.title);
      if (row) {
        row.labels.push(item.label);
        row.timesAsked = Math.max(row.timesAsked, asked);
      } else {
        papers.push({ title: paper.title, labels: [item.label], timesAsked: asked });
      }
    }
  }
  return [...people.values()];
}

/** The same reminder is filed again on every pass, so a title is listed once, from its first. */
function addReminder(person: PendingPerson, notification: AdminBotMemberNotification): void {
  const existing = person.reminders.find((reminder) => reminder.title === notification.title);
  if (!existing) {
    person.reminders.push({ title: notification.title, since: notification.created_at });
  } else if (notification.created_at < existing.since) {
    existing.since = notification.created_at;
  }
}

/** Last week's card is out of date once this week's is filed, so only the newest stays open. */
function retireOldCards(deps: Deps, managerId: string, message: string, now: Date): void {
  for (const card of deps.store.listMemberNotifications(managerId)) {
    if (card.title === PENDING_UPDATE_TITLE && !card.resolved_at && card.body !== message) {
      deps.store.saveMemberNotification({
        ...card,
        read_at: card.read_at ?? now.toISOString(),
        resolved_at: now.toISOString(),
      });
    }
  }
}

function ledgerEntry(deps: Deps, channel: Channel, memberId: string) {
  return deps.store
    .listNudgeLedger(DOMAIN)
    .find((entry) => entry.subject_id === channel && entry.member_id === memberId);
}

function stamp(deps: Deps, channel: Channel, memberId: string, nowIso: string): void {
  deps.store.saveNudgeLedgerEntry({
    domain: DOMAIN,
    subject_id: channel,
    member_id: memberId,
    last_nudged_at: nowIso,
    nudge_count: (ledgerEntry(deps, channel, memberId)?.nudge_count ?? 0) + 1,
  });
}

function failure(
  status: number,
  message: string,
): AdminBotServiceResponse<PendingUpdateSweepResult> {
  return { ok: false, status, error: { message } };
}
