// Who counts as an active lab member, and what happens to someone who stops being one.
//
// This is a pure decision function. It reads no calendar, Slack or database; the caller hands it
// each member's attendance and update dates, so the thresholds can be tuned (and tested) without
// touching a data source. It also never deactivates anyone. It returns what *should* happen --
// warn, or escalate to a person -- and the proposal path owns doing it, so a bad threshold costs
// a wrong nudge rather than a revoked account.
//
// The rule (agreed in the 2026-12-09 meeting):
//   active = a Monday meeting attended in the last `meetingWindowDays` (3 weeks)
//            OR a weekly project update posted in the last `updateWindowDays` (a month)
// Slack message counts are deliberately not part of it.
//
// Nobody is evaluated unless the rule applies to them. It does not apply to Zhijing, to admins, or
// to anyone on the exempt list, and each member has their own switch, so the lab can turn it off
// per person without a deploy.

import type { AdminBotActiveMemberPolicySettings } from "../../contracts/actions.js";

const DAY_MS = 86_400_000;

export type ActivePolicyConfig = {
  /** Master switch. Off, nobody is evaluated. */
  enabled: boolean;
  meetingWindowDays: number;
  updateWindowDays: number;
  /** Warnings sent before a person is looped in. */
  maxWarnings: number;
  /** Members here for at least `veteranAfterDays` get this many extra warnings: gentler on old hands. */
  veteranExtraWarnings: number;
  veteranAfterDays: number;
  /** A new member is not judged until they have been around for one full window. */
  graceDays: number;
  /** Member ids the rule never applies to (Zhijing, Andrew, Ayush, ...). */
  exemptMemberIds: ReadonlySet<string>;
  /** Privileges the rule never applies to. */
  exemptPrivileges: ReadonlySet<string>;
};

export const DEFAULT_ACTIVE_POLICY: ActivePolicyConfig = {
  enabled: true,
  meetingWindowDays: 21,
  updateWindowDays: 30,
  maxWarnings: 3,
  veteranExtraWarnings: 1,
  veteranAfterDays: 365,
  graceDays: 30,
  exemptMemberIds: new Set(),
  exemptPrivileges: new Set(["admin"]),
};

export type ActivePolicyMember = {
  id: string;
  privileges: readonly string[];
  /** Per-person switch. Only an explicit `false` exempts; unset means the rule applies. */
  active_rule_enabled?: boolean;
  /** ISO timestamp the member joined, if known. Unknown is treated as long-standing. */
  joined_at?: string;
  /** ISO dates of Monday meetings the member attended. */
  meeting_attendance: readonly string[];
  /** ISO dates of weekly project updates the member posted. */
  project_updates: readonly string[];
  /** Warnings already sent in the current lapse. */
  warnings_sent: number;
  /** Ids of the leads of the member's projects. */
  project_lead_ids: readonly string[];
};

export type ActivePolicyExemptReason =
  | "rule-disabled"
  | "member-switch-off"
  | "exempt-member"
  | "exempt-privilege";

export type ActivePolicyDecision =
  | { status: "exempt"; reason: ActivePolicyExemptReason }
  | { status: "active"; reason: "recent-meeting" | "recent-update" | "new-member" }
  | { status: "warn"; warning_number: number; of: number }
  /**
   * Warnings are used up. Open the 3-person chat with Zhijing, and tell the project leads first:
   * `notify_lead_ids` is who to warn before anything further happens.
   */
  | { status: "escalate"; notify_lead_ids: string[] };

function latest(dates: readonly string[]): number {
  let best = Number.NEGATIVE_INFINITY;
  for (const date of dates) {
    const time = Date.parse(date);
    if (Number.isFinite(time) && time > best) {
      best = time;
    }
  }
  return best;
}

export function evaluateActiveMember(
  member: ActivePolicyMember,
  now: Date,
  config: ActivePolicyConfig = DEFAULT_ACTIVE_POLICY,
): ActivePolicyDecision {
  if (!config.enabled) {
    return { status: "exempt", reason: "rule-disabled" };
  }
  if (member.active_rule_enabled === false) {
    return { status: "exempt", reason: "member-switch-off" };
  }
  if (config.exemptMemberIds.has(member.id)) {
    return { status: "exempt", reason: "exempt-member" };
  }
  if (member.privileges.some((privilege) => config.exemptPrivileges.has(privilege))) {
    return { status: "exempt", reason: "exempt-privilege" };
  }

  const nowMs = now.getTime();
  if (nowMs - latest(member.meeting_attendance) <= config.meetingWindowDays * DAY_MS) {
    return { status: "active", reason: "recent-meeting" };
  }
  if (nowMs - latest(member.project_updates) <= config.updateWindowDays * DAY_MS) {
    return { status: "active", reason: "recent-update" };
  }

  const joined = member.joined_at ? Date.parse(member.joined_at) : Number.NaN;
  const tenureDays = Number.isFinite(joined) ? (nowMs - joined) / DAY_MS : Number.POSITIVE_INFINITY;
  if (tenureDays < config.graceDays) {
    return { status: "active", reason: "new-member" };
  }

  const allowed =
    config.maxWarnings + (tenureDays >= config.veteranAfterDays ? config.veteranExtraWarnings : 0);
  if (member.warnings_sent < allowed) {
    return { status: "warn", warning_number: member.warnings_sent + 1, of: allowed };
  }
  // Never warn someone about themselves, and never list a lead twice.
  const notify = [...new Set(member.project_lead_ids)].filter((id) => id !== member.id);
  return { status: "escalate", notify_lead_ids: notify };
}

const POLICY_KEYS = [
  "enabled",
  "meeting_window_days",
  "update_window_days",
  "max_warnings",
  "veteran_extra_warnings",
  "veteran_after_days",
  "grace_days",
  "exempt_member_ids",
  "exempt_privileges",
] as const;

function isWhole(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isIdList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 500 &&
    value.every((item) => typeof item === "string" && item.trim() !== "" && item.length <= 200)
  );
}

/** Returns a message for the first invalid field, or undefined. Unknown keys are refused. */
export function validateActiveMemberPolicySettings(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "active member policy must be an object";
  }
  const policy = value as Record<string, unknown>;
  for (const key of Object.keys(policy)) {
    if (!(POLICY_KEYS as readonly string[]).includes(key)) {
      return `active member policy has an unknown field: ${key}`;
    }
  }
  if (policy.enabled !== undefined && typeof policy.enabled !== "boolean") {
    return "active member policy enabled must be true or false";
  }
  // A zero-day window would flag everyone, so the floor is 1; past two years it stops meaning anything.
  for (const key of ["meeting_window_days", "update_window_days"] as const) {
    if (policy[key] !== undefined && !isWhole(policy[key], 1, 730)) {
      return `active member policy ${key} must be a whole number between 1 and 730`;
    }
  }
  if (policy.max_warnings !== undefined && !isWhole(policy.max_warnings, 1, 20)) {
    return "active member policy max_warnings must be a whole number between 1 and 20";
  }
  if (
    policy.veteran_extra_warnings !== undefined &&
    !isWhole(policy.veteran_extra_warnings, 0, 20)
  ) {
    return "active member policy veteran_extra_warnings must be a whole number between 0 and 20";
  }
  for (const key of ["veteran_after_days", "grace_days"] as const) {
    if (policy[key] !== undefined && !isWhole(policy[key], 0, 3650)) {
      return `active member policy ${key} must be a whole number between 0 and 3650`;
    }
  }
  for (const key of ["exempt_member_ids", "exempt_privileges"] as const) {
    if (policy[key] !== undefined && !isIdList(policy[key])) {
      return `active member policy ${key} must be a list of non-empty strings`;
    }
  }
  return undefined;
}

function cleanList(values: readonly string[]): string[] {
  return [...new Set(values.map((item) => item.trim()))];
}

/** Field-by-field merge of an already validated patch; lists are replaced, not appended. */
export function mergeActiveMemberPolicySettings(
  current: AdminBotActiveMemberPolicySettings | undefined,
  patch: AdminBotActiveMemberPolicySettings,
): AdminBotActiveMemberPolicySettings {
  const next: AdminBotActiveMemberPolicySettings = { ...current, ...patch };
  if (patch.exempt_member_ids) {
    next.exempt_member_ids = cleanList(patch.exempt_member_ids);
  }
  if (patch.exempt_privileges) {
    next.exempt_privileges = cleanList(patch.exempt_privileges);
  }
  return next;
}

/** Stored settings (any subset) onto the defaults. Invalid stored values fall back to defaults. */
export function activePolicyFromSettings(
  stored: AdminBotActiveMemberPolicySettings | undefined,
): ActivePolicyConfig {
  const d = DEFAULT_ACTIVE_POLICY;
  if (!stored || validateActiveMemberPolicySettings(stored)) {
    return d;
  }
  return {
    enabled: stored.enabled ?? d.enabled,
    meetingWindowDays: stored.meeting_window_days ?? d.meetingWindowDays,
    updateWindowDays: stored.update_window_days ?? d.updateWindowDays,
    maxWarnings: stored.max_warnings ?? d.maxWarnings,
    veteranExtraWarnings: stored.veteran_extra_warnings ?? d.veteranExtraWarnings,
    veteranAfterDays: stored.veteran_after_days ?? d.veteranAfterDays,
    graceDays: stored.grace_days ?? d.graceDays,
    exemptMemberIds: new Set(stored.exempt_member_ids ?? d.exemptMemberIds),
    exemptPrivileges: new Set(stored.exempt_privileges ?? d.exemptPrivileges),
  };
}
