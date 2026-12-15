import { describe, expect, it } from "vitest";
import type { AdminBotLabMember, AdminBotMeetingRecord } from "../../contracts/actions.js";
import { adminBotMemberAnswerableProfileFields } from "../../contracts/actions.js";
import { buildActivenessWarning, judgeActiveness } from "./activeness.js";

const now = new Date("2026-12-07T12:00:00Z");
const filled = Object.fromEntries(adminBotMemberAnswerableProfileFields.map((key) => [key, "x"]));
const member = (extra: Partial<AdminBotLabMember> = {}) =>
  ({
    ...filled,
    id: "m1",
    name: "Ana",
    privilege_level: "member",
    member_type: "full",
    joined_month: "2026-01",
    ...extra,
  }) as AdminBotLabMember;
const meeting = (day: string, present = "someone-else") =>
  ({
    id: day,
    started_at: `${day}T10:00:00Z`,
    attendees: [{ member_id: present, display_name: present, present: true }],
  }) as AdminBotMeetingRecord;
const missed = [meeting("2026-11-30"), meeting("2026-11-23")];
const judge = (extra: Partial<Parameters<typeof judgeActiveness>[0]> = {}) =>
  judgeActiveness({ member: member(), meetings: missed, state: {}, now, ...extra });

describe("activeness policy", () => {
  it("never touches admins or alumni, however quiet", () => {
    const blank = { id: "m1", name: "A", member_type: "full" } as AdminBotLabMember;
    expect(judge({ member: { ...blank, privilege_level: "admin" } }).step).toBeUndefined();
    expect(judge({ member: member({ member_type: "full, alumni" }) }).step).toBeUndefined();
  });

  it("exempts a listed member before any other rule", () => {
    expect(judge({ exempt: true }).step).toBeUndefined();
    expect(judge({ exempt: true, member: member({ id: "m1", name: "A" }) }).reasons).toEqual([]);
    // Exempt after a pause means back in; after only a warning means the warning is dropped.
    expect(judge({ exempt: true, state: { paused_at: "2026-11-01T00:00:00Z" } }).step).toBe(
      "restore",
    );
    expect(judge({ exempt: true, state: { warned_at: "2026-11-29T00:00:00Z" } }).step).toBe(
      "clear",
    );
    expect(judge({ exempt: false }).step).toBe("warn");
  });

  it("warns first, waits a week, then pauses", () => {
    expect(judge().step).toBe("warn");
    expect(judge({ state: { warned_at: "2026-12-04T00:00:00Z" } }).step).toBeUndefined();
    expect(judge({ state: { warned_at: "2026-11-29T00:00:00Z" } }).step).toBe("pause");
  });

  it("counts attendance or an update as active", () => {
    expect(judge({ meetings: [meeting("2026-11-30", "m1"), missed[1]] }).step).toBeUndefined();
    expect(judge({ lastUpdateAt: "2026-11-20T00:00:00Z" }).step).toBeUndefined();
  });

  it("never applies to a maintainer, who ranks above the admins it already skips", () => {
    const maintainer = member({ privilege_level: "maintainer", location: "" });
    expect(judge({ member: maintainer }).step).toBeUndefined();
  });

  it("does not call anybody quiet without enough attendance records", () => {
    expect(judge({ meetings: [missed[0]] }).step).toBeUndefined();
  });

  it("warns about a missing profile field and names it", () => {
    const verdict = judge({ member: member({ location: "" }), meetings: [] });
    expect(verdict.reasons).toEqual(["profile_incomplete"]);
    expect(buildActivenessWarning(verdict)).toContain("Location");
  });

  it("restores a paused member who comes back, and asks an admin about one who does not", () => {
    const state = { warned_at: "2026-10-01T00:00:00Z", paused_at: "2026-10-08T00:00:00Z" };
    expect(judge({ state, lastUpdateAt: "2026-12-01T00:00:00Z" }).step).toBe("restore");
    expect(judge({ state }).step).toBe("review");
  });
});
