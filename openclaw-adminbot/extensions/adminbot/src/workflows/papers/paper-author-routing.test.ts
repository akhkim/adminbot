import { describe, expect, it } from "vitest";
import type { AdminBotLabMember } from "../../contracts/actions.js";
import { resolvePaperNudgeRouting } from "./paper-author-routing.js";

function member(id: string, extra: Partial<AdminBotLabMember> = {}): AdminBotLabMember {
  return {
    id,
    name: id.toUpperCase(),
    email: `${id}@lab.test`,
    receives_nudges: true,
    ...extra,
  } as AdminBotLabMember;
}

function plan(members: AdminBotLabMember[], extra: { throughPosition?: number } = {}) {
  return resolvePaperNudgeRouting({
    authorLinks: [
      ...members.map((m) => ({ name: m.name, member_id: m.id })),
      { name: "Outside Person" },
    ],
    members: new Map(members.map((m) => [m.id, m])),
    ...extra,
  });
}

describe("resolvePaperNudgeRouting", () => {
  it("skips a first author off the nudge list and asks the next one", () => {
    const result = plan([member("a", { receives_nudges: false }), member("b")]);
    expect(result.mode).toBe("authors");
    if (result.mode !== "authors") return;
    expect(result.recipients.map((r) => r.member_id)).toEqual(["b"]);
    expect(result.skipped[0]).toMatchObject({ member_id: "a", reason: "not_on_nudge_list" });
  });

  it("walks past several off-list authors to the first nudgeable one", () => {
    const result = plan([
      member("a", { receives_nudges: false }),
      member("b", { receives_nudges: false }),
      member("c", { receives_nudges: false }),
      member("d"),
    ]);
    expect(result.mode === "authors" && result.recipients.map((r) => r.member_id)).toEqual(["d"]);
  });

  it("skips alumni with the server's reason and asks the next author", () => {
    const result = plan([member("a", { status: "alumni" }), member("b")]);
    expect(result.mode === "authors" && result.recipients.map((r) => r.member_id)).toEqual(["b"]);
    expect(result.skipped[0]).toMatchObject({ reason: "alumni", detail: "member is alumni" });
  });

  it("asks nudgeable authors up to position 3, and skips authors outside the lab", () => {
    const result = plan([member("a"), member("b"), member("c"), member("d")]);
    expect(result.mode === "authors" && result.recipients.map((r) => r.member_id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(result.skipped.map((s) => s.reason)).toEqual(
      expect.arrayContaining(["beyond_through_position", "external_author"]),
    );
  });

  it("includes eligible authors past position ten once, respecting exclusions and opt-outs", () => {
    const authors = [
      member("first"),
      ...Array.from({ length: 9 }, (_, i) => member(String(i), { receives_nudges: false })),
      member("last"),
      member("last"),
      member("skip"),
      member("former", { status: "alumni" }),
      member("private", { do_not_contact: true }),
    ];
    const result = plan(authors, { allEligible: true, excludeMemberIds: ["skip"] });
    expect(result.mode === "authors" && result.recipients.map((r) => r.member_id)).toEqual([
      "first",
      "last",
    ]);
    expect(plan(authors.slice(1, 10), { allEligible: true }).mode).toBe("none");
  });

  it("prefers Slack when the member has a live account, else email", () => {
    const result = plan([member("a", { slack_user_id: "U1" }), member("b")]);
    expect(result.mode === "authors" && result.recipients.map((r) => r.channel)).toEqual([
      "slack",
      "email",
    ]);
  });

  it("sends one group email, To plus CC, when every linked author is off the list", () => {
    const result = plan([
      member("a", { receives_nudges: false }),
      member("b", { receives_nudges: false }),
      member("c", { receives_nudges: false, status: "alumni" }),
    ]);
    expect(result.mode).toBe("group_email");
    if (result.mode !== "group_email") return;
    expect(result.group_email).toMatchObject({
      to: "a@lab.test",
      cc: ["b@lab.test"],
      member_ids: ["a", "b"],
    });
  });

  it("returns an error when nobody on the paper has an email", () => {
    const result = plan([member("a", { receives_nudges: false, email: "" })]);
    expect(result.mode).toBe("none");
  });
});
