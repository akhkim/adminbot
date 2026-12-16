import { describe, expect, it, vi } from "vitest";
import type {
  AdminBotAuditEvent,
  AdminBotLabMember,
  AdminBotPaperRecord,
  AdminBotSettings,
  AdminBotStoredProposal,
} from "../contracts/actions.js";
import { activenessInviteBlock, runActivenessSweep } from "./service.activeness.js";
import { AdminBotMemoryStore, AdminBotService as RealService } from "./service.js";
import type { AdminBotService, AdminBotServiceStore } from "./service.js";

function setup(
  options: {
    settings?: Partial<AdminBotSettings>;
    papers?: Array<Partial<AdminBotPaperRecord>>;
    extraMembers?: Array<Partial<AdminBotLabMember>>;
  } = {},
) {
  // The lab switch defaults on here so the older tests keep exercising the live path.
  const settings = { activeness_enabled: true, ...options.settings } as AdminBotSettings;
  // Handed back so a test can change the lab's settings between runs.
  const proposals: AdminBotStoredProposal[] = [];
  const events: AdminBotAuditEvent[] = [];
  // A blank profile is enough to be warned, so no meetings are needed.
  const members = [
    {
      id: "m1",
      name: "Ana",
      privilege_level: "member",
      member_type: "full",
      slack_user_id: "U1",
    },
    { id: "a1", name: "Boss", privilege_level: "admin", member_type: "full", slack_user_id: "U2" },
    ...(options.extraMembers ?? []),
  ] as AdminBotLabMember[];
  const store = {
    getSettings: () => settings,
    listPapers: () => (options.papers ?? []) as AdminBotPaperRecord[],
    listProposalsByType: (type: string) => proposals.filter((proposal) => proposal.type === type),
    listLabMembers: () => members,
    listMeetings: () => [],
    listPaperWeeklyUpdates: () => [],
    listAuditEventsSince: (type: string) => events.filter((event) => event.type === type),
    recordAudit: (event: AdminBotAuditEvent) => events.push(event),
  } as unknown as AdminBotServiceStore;
  const ok = { ok: true, payload: { id: "p", payload_hash: "h", status: "executed" } };
  const service = {
    sendMemberNudge: vi.fn(async () => ({
      ok: true,
      payload: { deliveries: [{ outcome: "executed" }] },
    })),
    createProposal: vi.fn((proposal: Record<string, unknown>) => {
      if (proposal.type === "slack.send_message") {
        // Pending, as a T3 action is: it is stored and never executed by the sweep.
        proposals.push({ ...proposal, id: `lead${proposals.length}`, status: "pending" } as never);
      }
      return ok;
    }),
    approve: vi.fn(() => ok),
    execute: vi.fn(async () => ok),
  };
  const run = (day: string, live = true) =>
    runActivenessSweep(service as unknown as AdminBotService, store, {
      actor: "system",
      live,
      now: new Date(`${day}T12:00:00Z`),
    });
  return { events, service, store, run, proposals, settings };
}

describe("runActivenessSweep", () => {
  it("changes nothing in a preview", async () => {
    const { run, service, events } = setup();
    const result = await run("2026-12-07", false);
    expect(result.actions.map((row) => row.member_id)).toEqual(["m1"]);
    expect(service.sendMemberNudge).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("warns once, pauses a week later, and then blocks re-invites", async () => {
    const { run, service, store } = setup();
    await run("2026-12-07");
    await run("2026-12-08");
    // One warning, on two channels.
    expect(service.sendMemberNudge).toHaveBeenCalledTimes(2);
    expect(activenessInviteBlock(store, "jinesis-active", "U1")).toBeUndefined();
    await run("2026-12-15");
    expect(service.execute).toHaveBeenCalledTimes(2);
    expect(activenessInviteBlock(store, "jinesis-active", "U1")).toContain("paused");
    expect(activenessInviteBlock(store, "proj-x", "U1")).toBeUndefined();
  });

  it("starts no clock when neither channel reaches the member", async () => {
    const { run, service, events } = setup();
    service.sendMemberNudge.mockResolvedValue({ ok: true, payload: { deliveries: [] } });
    const result = await run("2026-12-07");
    expect(result.needs_person).toEqual(["m1"]);
    expect(events).toEqual([]);
  });
});

describe("activeness exemptions and the lab switch", () => {
  const paperWith = (extra: Partial<AdminBotPaperRecord> = {}) => ({
    id: "p1",
    authors: ["Ana"],
    first_author_member_id: "m1",
    mentor_member_id: "l1",
    ...extra,
  });
  // An admin, so the lead is not itself warned and the proposals counted are only about m1.
  const lead = { id: "l1", name: "Lee", privilege_level: "admin", member_type: "full" } as const;

  it("skips an exempt member entirely, even a blank profile", async () => {
    const { run, service, events } = setup({ settings: { activeness_exempt_member_ids: ["m1"] } });
    const result = await run("2026-12-07");
    expect(result.actions).toEqual([]);
    expect(service.sendMemberNudge).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("lets an exempt admin be listed, and lets back in an exempt member who was paused", async () => {
    const { run, store, events, settings } = setup();
    await run("2026-12-07");
    await run("2026-12-15");
    expect(activenessInviteBlock(store, "jinesis-active", "U1")).toContain("paused");
    settings.activeness_exempt_member_ids = ["m1", "a1"];
    const result = await run("2026-12-16");
    expect(result.actions.map((row) => [row.member_id, row.step])).toEqual([["m1", "restore"]]);
    expect(activenessInviteBlock(store, "jinesis-active", "U1")).toBeUndefined();
    expect(events.at(-1)?.type).toBe("members.activeness_restored");
  });

  it("drops a warning given before the exemption, so lifting it does not pause at once", async () => {
    const { run, events, settings } = setup();
    await run("2026-12-07");
    settings.activeness_exempt_member_ids = ["m1"];
    const result = await run("2026-12-08");
    expect(result.actions.map((row) => row.step)).toEqual(["clear"]);
    delete settings.activeness_exempt_member_ids;
    const later = await run("2026-12-20");
    // A fresh warning, not a pause.
    expect(later.actions.map((row) => row.step)).toEqual(["warn"]);
    expect(events.filter((event) => event.type === "members.activeness_paused")).toEqual([]);
  });

  it("stays a preview unless the lab setting is on, whatever the caller asks", async () => {
    for (const settings of [{ activeness_enabled: false }, { activeness_enabled: undefined }]) {
      const { run, service, events } = setup({ settings });
      const result = await run("2026-12-07", true);
      expect(result.live).toBe(false);
      expect(result.lab_enabled).toBe(false);
      expect(result.actions.map((row) => row.member_id)).toEqual(["m1"]);
      expect(service.sendMemberNudge).not.toHaveBeenCalled();
      expect(events).toEqual([]);
    }
  });

  it("acts when both the caller and the lab setting say so", async () => {
    const { run, service } = setup();
    const result = await run("2026-12-07", true);
    expect(result).toMatchObject({ live: true, lab_enabled: true });
    expect(service.sendMemberNudge).toHaveBeenCalled();
  });

  it("files a pending warning for each project lead and sends nothing", async () => {
    const { run, service, proposals } = setup({
      papers: [paperWith()],
      extraMembers: [{ ...lead, slack_user_id: "ULEAD1" }],
    });
    const result = await run("2026-12-07");
    expect(result.actions[0]?.lead_member_ids).toEqual(["l1"]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      type: "slack.send_message",
      status: "pending",
      target: { target: "user:ULEAD1" },
    });
    expect(service.approve).not.toHaveBeenCalled();
    expect(service.execute).not.toHaveBeenCalled();
    // Filing again for the same warning is a no-op, including at the pause step.
    await run("2026-12-15");
    expect(proposals).toHaveLength(1);
  });

  it("files nothing for leads in a preview, and none for a member on no paper", async () => {
    const preview = setup({
      papers: [paperWith()],
      extraMembers: [{ ...lead, slack_user_id: "ULEAD1" }],
    });
    await preview.run("2026-12-07", false);
    expect(preview.proposals).toEqual([]);
    const loner = setup({ extraMembers: [{ ...lead, slack_user_id: "ULEAD1" }] });
    const result = await loner.run("2026-12-07");
    expect(result.actions[0]?.lead_member_ids).toBeUndefined();
    expect(loner.proposals).toEqual([]);
  });

  it("skips exempt leads and leads of rejected papers", async () => {
    const { run, proposals } = setup({
      settings: { activeness_exempt_member_ids: ["l1"] },
      papers: [
        paperWith(),
        paperWith({ id: "p2", mentor_member_id: "l2", venue_decision: "reject" }),
      ],
      extraMembers: [
        { ...lead, slack_user_id: "ULEAD1" },
        {
          id: "l2",
          name: "Lou",
          privilege_level: "member",
          member_type: "full",
          slack_user_id: "ULEAD2",
        },
      ],
    });
    const result = await run("2026-12-07");
    expect(result.actions.find((row) => row.member_id === "m1")?.lead_member_ids).toBeUndefined();
    expect(proposals).toEqual([]);
  });
});

describe("activeness settings through the service", () => {
  const lab = () => {
    const service = new RealService(new AdminBotMemoryStore());
    for (const id of ["zhijing", "andrew", "ayush"]) {
      service.upsertLabMember({ id, name: id, privilege_level: "admin" } as never);
    }
    return service;
  };

  it("stores the switch and an exempt list that may name admins", () => {
    const service = lab();
    const saved = service.updateSettings({
      activeness_enabled: true,
      activeness_exempt_member_ids: [" zhijing ", "andrew", "ayush", "andrew"],
    });
    expect(saved.ok && saved.payload).toMatchObject({
      activeness_enabled: true,
      activeness_exempt_member_ids: ["zhijing", "andrew", "ayush"],
    });
    // A later save that names neither field keeps both.
    service.updateSettings({ cv_recency_window_months: 6 });
    const kept = service.getSettings();
    expect(kept.ok && kept.payload.activeness_exempt_member_ids).toHaveLength(3);
  });

  it("switches off and clears the list", () => {
    const service = lab();
    service.updateSettings({ activeness_enabled: true, activeness_exempt_member_ids: ["ayush"] });
    const cleared = service.updateSettings({
      activeness_enabled: false,
      activeness_exempt_member_ids: [],
    });
    expect(cleared.ok && cleared.payload.activeness_enabled).toBe(false);
    expect(cleared.ok && cleared.payload.activeness_exempt_member_ids).toBeUndefined();
  });

  it("refuses an unknown member or a malformed value, and stores nothing", () => {
    const service = lab();
    const unknown = service.updateSettings({ activeness_exempt_member_ids: ["nobody"] });
    expect(!unknown.ok && unknown.status).toBe(400);
    const bad = service.updateSettings({ activeness_enabled: "yes" } as never);
    expect(!bad.ok && bad.status).toBe(400);
    const stored = service.getSettings();
    expect(stored.ok && stored.payload.activeness_exempt_member_ids).toBeUndefined();
  });
});
