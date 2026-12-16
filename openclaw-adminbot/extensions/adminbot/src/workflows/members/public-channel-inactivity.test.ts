import { describe, expect, it } from "vitest";
import type { AdminBotLabMember } from "../../contracts/actions.js";
import {
  buildPublicChannelRemovalNotice,
  planPublicChannelInactivity,
  publicChannelInactivityDays,
  type PublicChannelInactivitySnapshot,
  type PublicChannelPolicyContext,
  type PublicChannelRead,
} from "./public-channel-inactivity.js";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const OLD = "2026-01-01T00:00:00.000Z";
const RECENT = "2026-05-20T00:00:00.000Z";

function member(
  id: string,
  slack: string,
  extra: Partial<AdminBotLabMember> = {},
): AdminBotLabMember {
  return {
    id,
    name: `Test ${id}`,
    email: `${id.toLowerCase()}@example.org`,
    member_type: "student",
    privilege_level: "member",
    slack_user_id: slack,
    created_at: OLD,
    updated_at: OLD,
    ...extra,
  } as AdminBotLabMember;
}

function channel(extra: Partial<PublicChannelRead> = {}): PublicChannelRead {
  return {
    id: "CPAPERS01",
    name: "papers",
    is_general: false,
    members: ["UQUIET01"],
    history_complete: true,
    last_posted_at: {},
    joined_at: {},
    ...extra,
  };
}

function account(
  id: string,
  extra: Partial<{ is_bot: boolean; deleted: boolean; external: boolean }> = {},
) {
  return { id, is_bot: false, deleted: false, external: false, ...extra };
}

function snapshot(channels: PublicChannelRead[], ids: string[]): PublicChannelInactivitySnapshot {
  return {
    window_start: "2026-04-01T00:00:00.000Z",
    channels,
    accounts: Object.fromEntries(ids.map((id) => [id, account(id)])),
  };
}

function context(extra: Partial<PublicChannelPolicyContext> = {}): PublicChannelPolicyContext {
  return {
    members: [member("M-QUIET", "UQUIET01")],
    piMemberIds: new Set(),
    exemptMemberIds: new Set(),
    exemptChannels: [],
    inactivityDays: 35,
    now: NOW,
    ...extra,
  };
}

describe("planPublicChannelInactivity", () => {
  it("removes a roster member with no message in the window", () => {
    const plan = planPublicChannelInactivity(snapshot([channel()], ["UQUIET01"]), context());
    expect(plan.removals).toEqual([
      {
        channel_id: "CPAPERS01",
        channel_name: "papers",
        user_id: "UQUIET01",
        member_id: "M-QUIET",
        member_name: "Test M-QUIET",
        first_name: "Test",
      },
    ]);
    expect(plan.cutoff).toBe("2026-04-27T12:00:00.000Z");
  });

  it("keeps a member whose last message (top-level or reply) is inside the window", () => {
    const plan = planPublicChannelInactivity(
      snapshot([channel({ last_posted_at: { UQUIET01: RECENT } })], ["UQUIET01"]),
      context(),
    );
    expect(plan.removals).toEqual([]);
    expect(plan.kept.posted_recently).toBe(1);
  });

  it("treats a message just outside the window as inactive", () => {
    const plan = planPublicChannelInactivity(
      snapshot(
        [channel({ last_posted_at: { UQUIET01: "2026-04-27T11:59:59.000Z" } })],
        ["UQUIET01"],
      ),
      context(),
    );
    expect(plan.removals).toHaveLength(1);
  });

  it("keeps somebody who joined the channel or the lab inside the window", () => {
    const joinedChannel = planPublicChannelInactivity(
      snapshot([channel({ joined_at: { UQUIET01: RECENT } })], ["UQUIET01"]),
      context(),
    );
    expect(joinedChannel.kept.joined_channel_recently).toBe(1);
    const joinedLab = planPublicChannelInactivity(
      snapshot([channel()], ["UQUIET01"]),
      context({ members: [member("M-QUIET", "UQUIET01", { created_at: RECENT })] }),
    );
    expect(joinedLab.kept.joined_lab_recently).toBe(1);
    expect(joinedLab.removals).toEqual([]);
  });

  it("never removes the PI, admins, maintainers or exempt members", () => {
    const members = [
      member("M-PI", "UPI00001"),
      member("M-ADMIN", "UADMIN01", { privilege_level: "admin" }),
      member("M-MAINT", "UMAINT01", { privilege_level: "maintainer" }),
      member("M-EXEMPT", "UEXEMPT1"),
    ];
    const ids = members.map((entry) => entry.slack_user_id as string);
    const plan = planPublicChannelInactivity(
      snapshot([channel({ members: ids })], ids),
      context({
        members,
        piMemberIds: new Set(["M-PI"]),
        exemptMemberIds: new Set(["M-EXEMPT"]),
      }),
    );
    expect(plan.removals).toEqual([]);
    expect(plan.kept.protected_role).toBe(3);
    expect(plan.kept.activeness_exempt).toBe(1);
  });

  it("keeps bots, deleted and external accounts", () => {
    const snap = snapshot([channel({ members: ["UBOT0001", "UGONE001", "WEXT0001"] })], []);
    snap.accounts = {
      UBOT0001: account("UBOT0001", { is_bot: true }),
      UGONE001: account("UGONE001", { deleted: true }),
      WEXT0001: account("WEXT0001", { external: true }),
    };
    const plan = planPublicChannelInactivity(snap, context());
    expect(plan.removals).toEqual([]);
    expect(plan.kept).toMatchObject({ bot: 1, deleted: 1, external: 1 });
  });

  it("refuses accounts the roster does not claim, or claims twice", () => {
    const members = [
      member("M-A", "UDUP0001"),
      member("M-B", "UOTHER01", { alternate_slack_user_ids: ["UDUP0001"] }),
    ];
    const plan = planPublicChannelInactivity(
      snapshot(
        [channel({ members: ["UNOROW01", "UDUP0001", "UNOACCT1"] })],
        ["UNOROW01", "UDUP0001"],
      ),
      context({ members }),
    );
    expect(plan.removals).toEqual([]);
    expect(plan.needs_review.map((entry) => [entry.user_id, entry.reason])).toEqual([
      ["UNOROW01", "no_roster_row"],
      ["UDUP0001", "ambiguous_roster_match"],
      ["UNOACCT1", "unknown_account"],
    ]);
  });

  it("matches a member by an alternate Slack id", () => {
    const plan = planPublicChannelInactivity(
      snapshot([channel({ members: ["UALT0001"] })], ["UALT0001"]),
      context({
        members: [member("M-ALT", "UMAIN001", { alternate_slack_user_ids: ["UALT0001"] })],
      }),
    );
    expect(plan.removals.map((entry) => entry.member_id)).toEqual(["M-ALT"]);
  });

  it("skips #general, exempt, activeness-policy and unreadable channels whole", () => {
    const plan = planPublicChannelInactivity(
      snapshot(
        [
          channel({ id: "CGENERAL1", name: "general", is_general: true }),
          channel({ id: "CEXEMPT01", name: "announcements" }),
          channel({ id: "CEXEMPT02", name: "reading-group" }),
          channel({ id: "CACTIVE01", name: "jinesis-active" }),
          channel({
            id: "CPARTIAL1",
            name: "partial",
            history_complete: false,
            history_error: "ratelimited",
          }),
          channel({ id: "CBADID001", name: "bad", members: ["UQUIET01", "not-an-id"] }),
          channel({ id: "bad-channel", name: "weird" }),
        ],
        ["UQUIET01"],
      ),
      context({ exemptChannels: ["#Announcements", "cexempt02"] }),
    );
    expect(plan.removals).toEqual([]);
    expect(plan.skipped_channels.map((entry) => [entry.channel_name, entry.reason])).toEqual([
      ["general", "default_channel"],
      ["announcements", "exempt_channel"],
      ["reading-group", "exempt_channel"],
      ["jinesis-active", "activeness_policy"],
      ["partial", "history_incomplete"],
      ["bad", "invalid_member_id"],
      ["weird", "invalid_channel_id"],
    ]);
    expect(plan.skipped_channels[4]?.detail).toBe("ratelimited");
  });

  it("refuses a snapshot that does not reach back to the cutoff", () => {
    const snap = snapshot([channel()], ["UQUIET01"]);
    snap.window_start = "2026-05-01T00:00:00.000Z";
    expect(() => planPublicChannelInactivity(snap, context())).toThrow(/inactivity window/u);
  });

  it("uses the preferred name for the greeting", () => {
    const plan = planPublicChannelInactivity(
      snapshot([channel()], ["UQUIET01"]),
      context({ members: [member("M-QUIET", "UQUIET01", { preferred_name: "Sam" })] }),
    );
    expect(plan.removals[0]?.first_name).toBe("Sam");
  });
});

describe("publicChannelInactivityDays", () => {
  it("falls back to 35 for a missing or out-of-range value", () => {
    expect(publicChannelInactivityDays(undefined)).toBe(35);
    expect(publicChannelInactivityDays(3)).toBe(35);
    expect(publicChannelInactivityDays(10.5)).toBe(35);
    expect(publicChannelInactivityDays(42)).toBe(42);
  });
});

describe("buildPublicChannelRemovalNotice", () => {
  it("names every channel and the window in weeks", () => {
    expect(
      buildPublicChannelRemovalNotice({
        firstName: "Sam",
        channelIds: ["CAAA0001"],
        inactivityDays: 35,
      }),
    ).toBe(
      "Hi Sam, to cut down on notifications for everyone, I've removed you from <#CAAA0001> because there were no messages from you there in the last 5 weeks. You're welcome to rejoin any time if the channel is still relevant to you.",
    );
    expect(
      buildPublicChannelRemovalNotice({
        firstName: "Sam",
        channelIds: ["CAAA0001", "CBBB0001", "CCCC0001"],
        inactivityDays: 30,
      }),
    ).toContain(
      "<#CAAA0001>, <#CBBB0001> and <#CCCC0001> because there were no messages from you there in the last 30 days. You're welcome to rejoin any time if any of them is still relevant",
    );
  });
});
