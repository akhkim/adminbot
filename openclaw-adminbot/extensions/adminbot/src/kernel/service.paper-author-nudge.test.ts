// POST /papers/{paper_id}/nudge's logic with every send mocked: nothing here reaches Slack or Gmail.
import { describe, expect, it, vi } from "vitest";
import type { AdminBotLabMember, AdminBotPaperRecord } from "../contracts/actions.js";
import { nudgePaperAuthors, type PaperAuthorNudgeDeps } from "./service.paper-author-nudge.js";

const PAPER = {
  id: "p1",
  title: "Causal Probing",
  authors: ["A", "B"],
  author_links: [
    { name: "A", member_id: "a" },
    { name: "B", member_id: "b" },
  ],
} as unknown as AdminBotPaperRecord;

function deps(members: Partial<AdminBotLabMember>[]) {
  const mocks = {
    sendMemberNudge: vi.fn(async () => ({
      ok: true as const,
      status: 200,
      payload: { created: [], skipped: [], portal_notified: [], deliveries: [] },
    })),
    createProposal: vi.fn(() => ({ ok: true as const, status: 201, payload: { id: "act_1" } })),
    execute: vi.fn(async () => ({
      ok: true as const,
      status: 200,
      payload: { status: "executed" },
    })),
    recordAudit: vi.fn(),
  };
  const all: PaperAuthorNudgeDeps = {
    getPaper: (id) => (id === PAPER.id ? PAPER : undefined),
    listLabMembers: () =>
      members.map((m) => ({
        email: `${m.id}@lab.test`,
        receives_nudges: true,
        ...m,
      })) as AdminBotLabMember[],
    cleanMessage: (message) => message.replace(/\n+Thanks, Ayush$/u, ""),
    ...(mocks as unknown as Pick<
      PaperAuthorNudgeDeps,
      "sendMemberNudge" | "createProposal" | "execute" | "recordAudit"
    >),
  };
  return { all, mocks };
}

describe("nudgePaperAuthors", () => {
  it("previews by default and sends nothing", async () => {
    const { all, mocks } = deps([{ id: "a", receives_nudges: false }, { id: "b" }]);
    const result = await nudgePaperAuthors(all, "p1", { message: "Please add the slides." });
    expect(result).toMatchObject({
      ok: true,
      payload: {
        dry_run: true,
        paper_url: expect.stringMatching(/\/my-work\/p1$/u),
        plan: { mode: "authors", recipients: [{ member_id: "b", channel: "email" }] },
      },
    });
    expect(mocks.sendMemberNudge).not.toHaveBeenCalled();
    expect(mocks.createProposal).not.toHaveBeenCalled();
  });

  it("live: sends to the next nudgeable author, with the paper page as the link", async () => {
    const { all, mocks } = deps([{ id: "a", receives_nudges: false }, { id: "b" }]);
    await nudgePaperAuthors(all, "p1", { message: "Please add the slides.", dry_run: false });
    expect(mocks.sendMemberNudge).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "email", recipient_member_ids: ["b"], tab: "myWork" }),
      expect.objectContaining({ url: expect.stringMatching(/\/my-work\/p1$/u) }),
    );
  });

  it("live: one group email, To and CC, when every author is off the list", async () => {
    const { all, mocks } = deps([
      { id: "a", receives_nudges: false },
      { id: "b", receives_nudges: false },
    ]);
    const result = await nudgePaperAuthors(all, "p1", {
      message: "Please add the slides.\n\nThanks, Ayush",
      dry_run: false,
    });
    expect(result.ok).toBe(true);
    const proposal = mocks.createProposal.mock.calls[0]![0] as {
      target: Record<string, unknown>;
      proposed_payload: Record<string, unknown>;
    };
    expect(proposal.target).toMatchObject({
      recipientMemberIds: ["a", "b"],
      paper_id: "p1",
    });
    expect(proposal.proposed_payload).toMatchObject({ to: "a@lab.test", cc: ["b@lab.test"] });
    const body = String(proposal.proposed_payload.body);
    expect(body).toContain("no-nudge list");
    expect(body).not.toContain("Ayush");
    expect(body.endsWith("-- AdminBot")).toBe(true);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      "paper_author_nudge.group_email_sent",
      expect.objectContaining({ paper_id: "p1", outcome: "executed" }),
    );
  });

  it("refuses to send when nobody has an email", async () => {
    const { all, mocks } = deps([{ id: "a", receives_nudges: false, email: "" }]);
    const result = await nudgePaperAuthors(all, "p1", { message: "x", dry_run: false });
    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(mocks.createProposal).not.toHaveBeenCalled();
  });
});
