import { describe, expect, it, vi } from "vitest";
import type { AdminBotAuditEvent, AdminBotLabMember } from "../contracts/actions.js";
import { activenessInviteBlock, runActivenessSweep } from "./service.activeness.js";
import type { AdminBotService, AdminBotServiceStore } from "./service.js";

function setup() {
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
  ] as AdminBotLabMember[];
  const store = {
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
    createProposal: vi.fn(() => ok),
    approve: vi.fn(() => ok),
    execute: vi.fn(async () => ok),
  };
  const run = (day: string, live = true) =>
    runActivenessSweep(service as unknown as AdminBotService, store, {
      actor: "system",
      live,
      now: new Date(`${day}T12:00:00Z`),
    });
  return { events, service, store, run };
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
