import { describe, expect, it } from "vitest";
import {
  activePolicyFromSettings,
  DEFAULT_ACTIVE_POLICY,
  evaluateActiveMember,
  mergeActiveMemberPolicySettings,
  validateActiveMemberPolicySettings,
  type ActivePolicyMember,
} from "./active-policy.js";

const NOW = new Date("2026-12-09T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function member(overrides: Partial<ActivePolicyMember> = {}): ActivePolicyMember {
  return {
    id: "m1",
    privileges: ["member"],
    joined_at: daysAgo(200),
    meeting_attendance: [],
    project_updates: [],
    warnings_sent: 0,
    project_lead_ids: ["lead1"],
    ...overrides,
  };
}

describe("evaluateActiveMember", () => {
  it("counts a meeting inside the 3-week window", () => {
    expect(evaluateActiveMember(member({ meeting_attendance: [daysAgo(20)] }), NOW)).toEqual({
      status: "active",
      reason: "recent-meeting",
    });
  });

  it("counts a project update inside a month, but not a meeting outside 3 weeks alone", () => {
    const d = evaluateActiveMember(
      member({ meeting_attendance: [daysAgo(22)], project_updates: [daysAgo(29)] }),
      NOW,
    );
    expect(d).toEqual({ status: "active", reason: "recent-update" });
    expect(evaluateActiveMember(member({ meeting_attendance: [daysAgo(22)] }), NOW).status).toBe(
      "warn",
    );
  });

  it("never evaluates admins, listed members, or anyone with their switch off", () => {
    const config = { ...DEFAULT_ACTIVE_POLICY, exemptMemberIds: new Set(["zhijing"]) };
    expect(evaluateActiveMember(member({ privileges: ["admin"] }), NOW, config)).toEqual({
      status: "exempt",
      reason: "exempt-privilege",
    });
    expect(evaluateActiveMember(member({ id: "zhijing" }), NOW, config)).toEqual({
      status: "exempt",
      reason: "exempt-member",
    });
    expect(evaluateActiveMember(member({ active_rule_enabled: false }), NOW, config)).toEqual({
      status: "exempt",
      reason: "member-switch-off",
    });
    expect(evaluateActiveMember(member(), NOW, { ...config, enabled: false })).toEqual({
      status: "exempt",
      reason: "rule-disabled",
    });
  });

  it("gives a new member a grace period", () => {
    expect(evaluateActiveMember(member({ joined_at: daysAgo(10) }), NOW)).toEqual({
      status: "active",
      reason: "new-member",
    });
  });

  it("warns three times, then escalates and names the leads to tell first", () => {
    expect(evaluateActiveMember(member({ warnings_sent: 2 }), NOW)).toEqual({
      status: "warn",
      warning_number: 3,
      of: 3,
    });
    expect(evaluateActiveMember(member({ warnings_sent: 3 }), NOW)).toEqual({
      status: "escalate",
      notify_lead_ids: ["lead1"],
    });
  });

  it("gives long-standing members one extra warning", () => {
    const old = member({ joined_at: daysAgo(500), warnings_sent: 3 });
    expect(evaluateActiveMember(old, NOW)).toEqual({ status: "warn", warning_number: 4, of: 4 });
    expect(evaluateActiveMember({ ...old, warnings_sent: 4 }, NOW).status).toBe("escalate");
  });

  it("does not list the member or a duplicate as their own lead", () => {
    const d = evaluateActiveMember(
      member({ warnings_sent: 3, project_lead_ids: ["m1", "lead1", "lead1"] }),
      NOW,
    );
    expect(d).toEqual({ status: "escalate", notify_lead_ids: ["lead1"] });
  });
});

describe("active member policy settings", () => {
  it("falls back to the defaults when nothing is stored", () => {
    expect(activePolicyFromSettings(undefined)).toEqual(DEFAULT_ACTIVE_POLICY);
  });

  it("maps stored toggles onto the config and honours them", () => {
    const config = activePolicyFromSettings({
      meeting_window_days: 7,
      exempt_member_ids: ["m1"],
    });
    expect(config.meetingWindowDays).toBe(7);
    expect(config.updateWindowDays).toBe(30);
    expect(evaluateActiveMember(member(), NOW, config)).toEqual({
      status: "exempt",
      reason: "exempt-member",
    });
    expect(
      evaluateActiveMember(member({ id: "m2", meeting_attendance: [daysAgo(10)] }), NOW, config)
        .status,
    ).toBe("warn");
  });

  it("master switch off exempts everyone", () => {
    const config = activePolicyFromSettings({ enabled: false });
    expect(evaluateActiveMember(member(), NOW, config)).toEqual({
      status: "exempt",
      reason: "rule-disabled",
    });
  });

  it("validates fields and refuses unknown keys", () => {
    expect(validateActiveMemberPolicySettings({})).toBeUndefined();
    expect(validateActiveMemberPolicySettings({ meeting_window_days: 0 })).toMatch(/between 1/);
    expect(validateActiveMemberPolicySettings({ max_warnings: 1.5 })).toMatch(/whole number/);
    expect(validateActiveMemberPolicySettings({ enabled: "yes" })).toMatch(/true or false/);
    expect(validateActiveMemberPolicySettings({ exempt_member_ids: [""] })).toMatch(/non-empty/);
    expect(validateActiveMemberPolicySettings({ nope: 1 })).toMatch(/unknown field/);
    expect(validateActiveMemberPolicySettings([])).toMatch(/object/);
  });

  it("falls back to defaults if a stored value is invalid", () => {
    expect(activePolicyFromSettings({ meeting_window_days: -3 })).toEqual(DEFAULT_ACTIVE_POLICY);
  });

  it("merges field by field and replaces lists", () => {
    expect(
      mergeActiveMemberPolicySettings(
        { meeting_window_days: 14, exempt_member_ids: ["a", "b"] },
        { update_window_days: 45, exempt_member_ids: [" c ", "c"] },
      ),
    ).toEqual({ meeting_window_days: 14, update_window_days: 45, exempt_member_ids: ["c"] });
  });
});
