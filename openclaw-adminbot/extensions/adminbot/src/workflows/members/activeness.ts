// The lab's activeness policy: who is warned, whose active channels are paused, and who comes back.
//
// Pure rules only; kernel/service.activeness.ts reads the data and carries the answer out. The
// numbers are exported so the message a member receives states the same rules the sweep applies.
import {
  adminBotIsAdminOrAbove,
  adminBotIsAlumniMember,
  adminBotIsFullMemberType,
  adminBotMandatoryProfileFieldLabels,
  type AdminBotLabMember,
  type AdminBotMeetingRecord,
} from "../../contracts/actions.js";
import { missingMandatoryProfileFields } from "../../contracts/profile-completion.js";
import { couldHaveAttended, hasKnownAttendance, wasPresent } from "../meetings/attendance-nudge.js";

export const ADMINBOT_ACTIVENESS_RULES = {
  /** A meeting attended or a project update inside this many days counts as active. */
  window_days: 30,
  /** Time between the warning and any action. */
  warning_days: 7,
  /** Still quiet this long after a pause: an admin is asked to look. Nothing automatic. */
  review_after_paused_days: 30,
  /** Fewer recorded meetings than this in the window is too little to call anybody quiet. */
  minimum_meetings: 2,
} as const;

export type ActivenessReason = "quiet" | "profile_incomplete";
export type ActivenessStep = "warn" | "pause" | "restore" | "clear" | "review";

/** What the policy has already done to this member, read back from the audit log. */
export type ActivenessState = {
  warned_at?: string;
  paused_at?: string;
  restored_at?: string;
  reviewed_at?: string;
};

export type ActivenessVerdict = {
  reasons: ActivenessReason[];
  missing_fields: string[];
  step?: ActivenessStep;
};

const DAY_MS = 86_400_000;
const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();

/**
 * Admins are always active; the policy is about full members who are still here. A member an
 * admin has exempted (settings `activeness_exempt_member_ids`) is outside it too, and that beats
 * everything else: `exempt` is checked first, whatever the member's type, status or history.
 */
export function isSubjectToActiveness(member: AdminBotLabMember, exempt = false): boolean {
  return (
    !exempt &&
    !adminBotIsAdminOrAbove(member.privilege_level) &&
    member.status !== "external" &&
    !adminBotIsAlumniMember(member) &&
    adminBotIsFullMemberType(member.member_type)
  );
}

function isQuiet(
  member: AdminBotLabMember,
  meetings: readonly AdminBotMeetingRecord[],
  lastUpdateAt: string | undefined,
  restoredAt: string | undefined,
  now: Date,
): boolean {
  const since = daysAgo(now, ADMINBOT_ACTIVENESS_RULES.window_days);
  // An admin's restore buys a whole fresh window, the same as showing up would.
  if ((lastUpdateAt && lastUpdateAt >= since) || (restoredAt && restoredAt >= since)) {
    return false;
  }
  const recent = meetings.filter(
    (meeting) =>
      meeting.started_at >= since &&
      hasKnownAttendance(meeting) &&
      couldHaveAttended(meeting, member),
  );
  return (
    recent.length >= ADMINBOT_ACTIVENESS_RULES.minimum_meetings &&
    !recent.some((meeting) => wasPresent(meeting, member))
  );
}

export function judgeActiveness(input: {
  member: AdminBotLabMember;
  meetings: readonly AdminBotMeetingRecord[];
  lastUpdateAt?: string;
  state: ActivenessState;
  now: Date;
  /** The member is on the lab's exemption list. */
  exempt?: boolean;
}): ActivenessVerdict {
  const { member, state, now } = input;
  // Somebody made an admin, alumnus or exempt after a pause is simply let back in.
  if (!isSubjectToActiveness(member, input.exempt === true)) {
    // A warning left over from before the exemption would otherwise count the day it is lifted.
    const step = state.paused_at ? "restore" : state.warned_at ? "clear" : undefined;
    return { reasons: [], missing_fields: [], ...(step ? { step } : {}) };
  }
  const missing = missingMandatoryProfileFields(member);
  const reasons: ActivenessReason[] = [];
  if (isQuiet(member, input.meetings, input.lastUpdateAt, state.restored_at, now)) {
    reasons.push("quiet");
  }
  if (missing.length > 0) {
    reasons.push("profile_incomplete");
  }
  const verdict = { reasons, missing_fields: missing };
  if (reasons.length === 0) {
    if (state.paused_at) {
      return { ...verdict, step: "restore" };
    }
    return state.warned_at ? { ...verdict, step: "clear" } : verdict;
  }
  if (state.paused_at) {
    const due =
      reasons.includes("quiet") &&
      !state.reviewed_at &&
      state.paused_at <= daysAgo(now, ADMINBOT_ACTIVENESS_RULES.review_after_paused_days);
    return due ? { ...verdict, step: "review" } : verdict;
  }
  if (!state.warned_at) {
    return { ...verdict, step: "warn" };
  }
  return state.warned_at <= daysAgo(now, ADMINBOT_ACTIVENESS_RULES.warning_days)
    ? { ...verdict, step: "pause" }
    : verdict;
}

/** The warning, with the rules in it so nobody has to guess how AdminBot decides. */
export function buildActivenessWarning(verdict: ActivenessVerdict): string {
  const rules = ADMINBOT_ACTIVENESS_RULES;
  const asks: string[] = [];
  if (verdict.reasons.includes("quiet")) {
    asks.push(
      `We have no meeting attendance or project update from you in the last ${rules.window_days} days. Join a lab meeting or post a weekly update.`,
    );
  }
  if (verdict.reasons.includes("profile_incomplete")) {
    const labels = verdict.missing_fields.map(
      (key) =>
        adminBotMandatoryProfileFieldLabels[
          key as keyof typeof adminBotMandatoryProfileFieldLabels
        ] ?? key,
    );
    asks.push(`Your profile is missing: ${labels.join(", ")}.`);
  }
  return [
    ...asks,
    `If this is still open in ${rules.warning_days} days, AdminBot pauses your access to the lab's active Slack channels. It adds you back once this is sorted. Your email and other accounts are not touched.`,
    "If you are away or this looks wrong, tell a lab admin.",
  ].join("\n\n");
}
