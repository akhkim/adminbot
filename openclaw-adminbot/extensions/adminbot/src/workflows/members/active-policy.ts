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
