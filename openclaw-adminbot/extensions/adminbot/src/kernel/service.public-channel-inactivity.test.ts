import { describe, expect, it, vi } from "vitest";
import type { PublicChannelInactivitySnapshot } from "../workflows/members/public-channel-inactivity.js";
import { AdminBotMemoryStore, AdminBotService } from "./service.js";
import {
  PUBLIC_CHANNEL_INACTIVITY_APPROVER,
  runPublicChannelInactivitySweep,
} from "./service.public-channel-inactivity.js";

const DAY_MS = 86_400_000;
// Roster rows are stamped with the real clock, so the sweep runs well after them: nobody here
// counts as a recent lab joiner unless a test says so.
const NOW = new Date(Date.now() + 200 * DAY_MS);
const RECENT = new Date(NOW.getTime() - 3 * DAY_MS).toISOString();

function lab(settings: Record<string, unknown> = { public_channel_inactivity_enabled: true }) {
  const store = new AdminBotMemoryStore();
  const execute = vi.fn(async () => ({ handled: true }));
  const service = new AdminBotService(store, { executor: { execute } });
  for (const [id, name, privilege] of [
    ["UQUIET01", "Quinn Quiet", "member"],
    ["UTALK001", "Tara Talk", "member"],
    ["UADMIN01", "Ada Admin", "admin"],
    ["UPI00001", "Pat Principal", "member"],
  ] as const) {
    const result = service.upsertLabMember({
      id,
      name,
      email: `${id.toLowerCase()}@example.org`,
      member_type: "full",
      privilege_level: privilege,
      slack_user_id: id,
    });
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  }
  const updated = service.updateSettings(settings);
  if (!updated.ok) {
    throw new Error(updated.error.message);
  }
  const snapshot: PublicChannelInactivitySnapshot = {
    window_start: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
    accounts: Object.fromEntries(
      ["UQUIET01", "UTALK001", "UADMIN01", "UPI00001", "UNOROW01"].map((id) => [
        id,
        { id, is_bot: false, deleted: false, external: false },
      ]),
    ),
    channels: [
      {
        id: "CPAPERS01",
        name: "papers",
        is_general: false,
        members: ["UQUIET01", "UTALK001", "UADMIN01", "UPI00001", "UNOROW01"],
        history_complete: true,
        last_posted_at: { UTALK001: RECENT },
        joined_at: {},
      },
      {
        id: "CTALKS001",
        name: "talks",
        is_general: false,
        members: ["UQUIET01"],
        history_complete: true,
        last_posted_at: {},
        joined_at: {},
      },
      {
        id: "CGENERAL1",
        name: "general",
        is_general: true,
        members: ["UQUIET01"],
        history_complete: true,
        last_posted_at: {},
        joined_at: {},
      },
    ],
  };
  const read = vi.fn(async () => snapshot);
  return { store, service, execute, read, snapshot };
}

describe("public-channel inactivity sweep", () => {
  it("does not read Slack while the setting is off", async () => {
    const { store, service, read, execute } = lab({});
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      now: NOW,
    });
    expect(result).toMatchObject({ enabled: false, live: false, would_remove: [] });
    expect(read).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("previews who would go without proposing anything", async () => {
    const { store, service, read, execute } = lab({});
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      preview: true,
      live: true,
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(result.live).toBe(false);
    expect(result.would_remove.map((row) => [row.channel_id, row.user_id])).toEqual([
      ["CPAPERS01", "UQUIET01"],
      ["CTALKS001", "UQUIET01"],
    ]);
    expect(result.needs_review).toEqual([
      expect.objectContaining({ user_id: "UNOROW01", reason: "no_roster_row" }),
    ]);
    expect(result.skipped_channels).toEqual([
      expect.objectContaining({ channel_id: "CGENERAL1", reason: "default_channel" }),
    ]);
    expect(execute).not.toHaveBeenCalled();
    expect(store.listProposalsByType("slack.remove_from_channel")).toEqual([]);
  });

  it("is a preview when the setting is on but the caller is not live", async () => {
    const { store, service, read, execute } = lab();
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(result).toMatchObject({ enabled: true, live: false });
    expect(result.would_remove).toHaveLength(2);
    expect(execute).not.toHaveBeenCalled();
  });

  it("removes with audited T3 approvals and sends one DM naming every channel", async () => {
    const { store, service, read, execute } = lab();
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(result.failed).toEqual([]);
    expect(result.removed.map((row) => row.channel_id)).toEqual(["CPAPERS01", "CTALKS001"]);
    const removals = store.listProposalsByType("slack.remove_from_channel");
    expect(removals).toHaveLength(2);
    for (const proposal of removals) {
      expect(proposal).toMatchObject({
        status: "executed",
        risk_tier: "T3",
        proposed_payload: { user_id: "UQUIET01" },
        approvals: [{ approver_id: PUBLIC_CHANNEL_INACTIVITY_APPROVER }],
      });
      expect(proposal.undo_plan).toBeTruthy();
    }
    const notices = store.listProposalsByType("slack.send_message");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      status: "executed",
      approvals: [{ approver_id: PUBLIC_CHANNEL_INACTIVITY_APPROVER }],
      proposed_payload: {
        target: "user:UQUIET01",
        message: expect.stringContaining(
          "Hi Quinn, to cut down on notifications for everyone, I've removed you from <#CPAPERS01> and <#CTALKS001>",
        ),
      },
    });
    expect(result.notified).toEqual([
      expect.objectContaining({ user_id: "UQUIET01", channel_ids: ["CPAPERS01", "CTALKS001"] }),
    ]);
    expect(execute).toHaveBeenCalledTimes(3);

    // The same day again is a no-op: nothing new is filed, executed or sent.
    const again = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(again.removed).toEqual([]);
    expect(again.notified).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("keeps the PI approvers, the head professor and the lab manager", async () => {
    const { store, service, read } = lab({
      public_channel_inactivity_enabled: true,
      head_professor_member_id: "UQUIET01",
    });
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      now: NOW,
    });
    // Without the PI approver list the PI row is an ordinary member; the head professor is not.
    expect(result.removed.map((row) => row.user_id)).toEqual(["UPI00001"]);
  });

  it("honors an exemption made during the run", async () => {
    const { store, service, read, execute } = lab();
    execute.mockImplementationOnce(async () => {
      service.updateSettings({ activeness_exempt_member_ids: ["UQUIET01"] });
      return { handled: true };
    });
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(result.removed.map((row) => row.channel_id)).toEqual(["CPAPERS01"]);
    expect(result.notified[0]?.channel_ids).toEqual(["CPAPERS01"]);
  });

  it("stops when the switch is turned off during the run", async () => {
    const { store, service, read, execute } = lab();
    execute.mockImplementationOnce(async () => {
      service.updateSettings({ public_channel_inactivity_enabled: false });
      return { handled: true };
    });
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(result.removed).toHaveLength(1);
    expect(result.failed).toEqual([
      expect.objectContaining({ reason: "Sweep was turned off during the run" }),
    ]);
  });

  it("records a failed removal and sends no notice for it", async () => {
    const { store, service, read, execute } = lab();
    execute.mockImplementation(async () => {
      throw new Error("synthetic Slack failure");
    });
    const result = await runPublicChannelInactivitySweep(service, store, read, {
      live: true,
      piApproverIds: ["UPI00001"],
      now: NOW,
    });
    expect(result.removed).toEqual([]);
    expect(result.failed).toHaveLength(2);
    expect(store.listProposalsByType("slack.send_message")).toEqual([]);
  });

  it("refuses to run against an empty roster", async () => {
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store, { executor: { execute: vi.fn() } });
    await expect(
      runPublicChannelInactivitySweep(service, store, vi.fn(), { preview: true, now: NOW }),
    ).rejects.toThrow(/empty member database/u);
  });

  it("validates the settings", () => {
    const { service } = lab();
    expect(service.updateSettings({ public_channel_inactivity_days: 3 }).ok).toBe(false);
    expect(
      service.updateSettings({ public_channel_inactivity_enabled: "yes" as unknown as boolean }).ok,
    ).toBe(false);
    const saved = service.updateSettings({
      public_channel_inactivity_days: 42,
      public_channel_inactivity_exempt_channels: ["#announcements", " ", "announcements"],
    });
    expect(saved.ok && saved.payload).toMatchObject({
      public_channel_inactivity_days: 42,
      public_channel_inactivity_exempt_channels: ["announcements"],
    });
  });
});
