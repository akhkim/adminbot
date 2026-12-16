// One-tap answers on Slack nudges: the legend goes out on a nudge that asks about one thing, the
// member's own ✅ / ⏳ / 🚫 on that message is read back, and every answer is recorded once -- applied
// when it settles the item by itself, otherwise left for an admin.
import { describe, expect, it, vi } from "vitest";
import type { SlackMessageReaction } from "../connectors/slack-conversations.js";
import type { AdminBotReminderReplyTarget } from "../contracts/email-review.js";
import { AdminBotMemoryStore } from "../persistence/memory.js";
import { AdminBotService } from "./service.js";
import {
  readSlackReactionAnswer,
  slackReactionLegend,
  slackReactionResolution,
  withSlackReactionLegend,
} from "./service.slack-reactions.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

const DANA = "UDANA0001";
const LEE = "ULEE00001";
const TS = "1765800000.000100";

describe("readSlackReactionAnswer", () => {
  it("counts only the member's own reaction, whatever the skin tone", () => {
    expect(
      readSlackReactionAnswer([{ name: "white_check_mark::skin-tone-3", users: [DANA] }], DANA),
    ).toEqual({ intent: "done", emoji: "white_check_mark" });
    expect(readSlackReactionAnswer([{ name: "white_check_mark", users: [LEE] }], DANA)).toBe(
      undefined,
    );
  });

  it("ignores emoji that are not answers, and calls two different answers a conflict", () => {
    expect(readSlackReactionAnswer([{ name: "tada", users: [DANA] }], DANA)).toBe(undefined);
    expect(
      readSlackReactionAnswer(
        [
          { name: "white_check_mark", users: [DANA] },
          { name: "hourglass_flowing_sand", users: [DANA] },
        ],
        DANA,
      ),
    ).toEqual({ conflict: ["white_check_mark", "hourglass_flowing_sand"] });
    // Two names for one answer are one answer.
    expect(
      readSlackReactionAnswer(
        [
          { name: "white_check_mark", users: [DANA] },
          { name: "heavy_check_mark", users: [DANA] },
        ],
        DANA,
      ),
    ).toEqual({ intent: "done", emoji: "white_check_mark" });
  });
});

describe("slackReactionResolution", () => {
  const now = new Date("2026-12-15T10:00:00.000Z");
  const stage: AdminBotReminderReplyTarget = {
    domain: "paperflow_stage",
    subject_id: "p1:rebuttal",
    member_id: "dana",
    paper_id: "p1",
    stage: "rebuttal",
    label: "Rebuttal: Paper One",
    open: true,
  } as AdminBotReminderReplyTarget;
  const slot = {
    domain: "paper_slot",
    subject_id: "p1:slides",
    member_id: "dana",
    paper_id: "p1",
    slot: "slides",
    label: "Slides: Paper One",
    open: true,
  } as AdminBotReminderReplyTarget;

  it("✅ closes a stage, but never settles a slot that needs the artifact", () => {
    expect(slackReactionResolution([stage], "done", now)).toMatchObject({
      resolution: { kind: "paperflow_evidence", paper_id: "p1", stage: "rebuttal" },
    });
    expect(slackReactionResolution([slot], "done", now)).toEqual({
      why: "✅ cannot settle Slides: Paper One without the thing itself",
    });
  });

  it("🚫 skips a stage or waives a slot; ⏳ snoozes for the fixed two weeks", () => {
    expect(slackReactionResolution([stage], "not_applicable", now)).toMatchObject({
      resolution: { kind: "paperflow_skipped" },
    });
    expect(slackReactionResolution([slot], "not_applicable", now)).toMatchObject({
      resolution: { kind: "paper_slot_waived", slot: "slides" },
    });
    expect(slackReactionResolution([slot], "needs_time", now)).toMatchObject({
      resolution: { kind: "reminder_snoozed", until: "2026-12-29T10:00:00.000Z" },
    });
  });

  it("leaves several items, a closed item and a letter deadline for a person", () => {
    expect(slackReactionResolution([stage, slot], "not_applicable", now)).toEqual({
      why: "the reminder asked about more than one item",
    });
    expect(slackReactionResolution([{ ...slot, open: false }], "needs_time", now)).toEqual({
      why: "the item it answers is no longer open",
    });
    expect(
      slackReactionResolution(
        [{ ...slot, domain: "rec_letter_reminder" } as AdminBotReminderReplyTarget],
        "needs_time",
        now,
      ),
    ).toEqual({ why: "a letter deadline is not snoozed" });
  });
});

describe("withSlackReactionLegend", () => {
  it("appends the legend once", () => {
    const once = withSlackReactionLegend("Please add your slides.");
    expect(once.endsWith(slackReactionLegend)).toBe(true);
    expect(withSlackReactionLegend(once)).toBe(once);
  });
});

async function nudged(options: { askReactions?: boolean; ts?: string | null } = {}) {
  const store = new AdminBotMemoryStore();
  const sent: Array<Record<string, unknown>> = [];
  const service = new AdminBotService(store, {
    executor: {
      execute: async (proposal) => {
        if (proposal.type !== "member_nudge.send") {
          return { handled: false };
        }
        sent.push(proposal.proposed_payload as Record<string, unknown>);
        return options.ts === null
          ? { handled: true }
          : { handled: true, artifacts: { slack_ts: options.ts ?? TS, slack_channel: "D0DANA" } };
      },
    },
  });
  unwrap(
    service.upsertLabMember({
      id: "dana",
      name: "Dana Example",
      privilege_level: "member",
      email: "dana@uni.example",
      slack_user_id: DANA,
    } as never),
  );
  const result = unwrap(
    await service.sendMemberNudge(
      {
        channel: "slack",
        recipient_member_ids: ["dana"],
        message: "Your weekly update is missing.",
        kind: "nudge",
      } as never,
      "adminbot",
      {
        appendPortalLink: false,
        ignoreNudgeList: true,
        ...(options.askReactions === false ? {} : { askReactions: true }),
      },
    ),
  );
  const nudgeId = result.created[0]!.id;
  // The sweep's stamp beside the send: this is the one thing the nudge asked about.
  store.saveNudgeLedgerEntry({
    domain: "profile_field",
    subject_id: "dana:pronouns",
    member_id: "dana",
    last_nudged_at: new Date().toISOString(),
    nudge_count: 1,
  } as never);
  return { store, service, sent, nudgeId };
}

function reader(reactions: SlackMessageReaction[] | undefined) {
  return vi.fn(async () => reactions);
}

describe("runSlackReactions", () => {
  it("sends the legend and keeps the message ts with the send", async () => {
    const { store, sent, nudgeId } = await nudged();
    expect(sent[0]).toMatchObject({ reactions: true });
    expect(String(sent[0]!.message)).toContain(slackReactionLegend);
    expect(store.getExecutionResult(nudgeId)?.artifacts).toMatchObject({ slack_ts: TS });
  });

  it("⏳ snoozes the reminder at once and records it once", async () => {
    const { store, service, nudgeId } = await nudged();
    const read = reader([{ name: "hourglass_flowing_sand", users: [DANA] }]);
    const first = unwrap(await service.runSlackReactions({ dryRun: false, reader: read }));
    expect(read).toHaveBeenCalledWith(DANA, TS);
    expect(first.answers).toEqual([
      expect.objectContaining({ nudge_action_id: nudgeId, mode: "apply", status: "executed" }),
    ]);
    const entry = store
      .listNudgeLedger()
      .find((row) => row.domain === "profile_field" && row.member_id === "dana");
    expect(Date.parse(entry?.snoozed_until ?? "")).toBeGreaterThan(Date.now());
    const applied = store.getProposal(first.answers[0]!.action_id!);
    expect(applied?.type).toBe("slack_reaction.apply");

    // The same tap read again is the same record, not a second write.
    const second = unwrap(await service.runSlackReactions({ dryRun: false, reader: read }));
    expect(second.answers[0]).toMatchObject({ status: "already_recorded" });
    expect(store.listProposalsByType("slack_reaction.apply")).toHaveLength(1);
  });

  it("files a ✅ it cannot apply for an admin, and changes nothing", async () => {
    const { store, service } = await nudged();
    const result = unwrap(
      await service.runSlackReactions({
        dryRun: false,
        reader: reader([{ name: "white_check_mark", users: [DANA] }]),
      }),
    );
    expect(result.answers[0]).toMatchObject({ mode: "review", status: "pending" });
    expect(store.listProposalsByType("slack_reaction.review")).toHaveLength(1);
    expect(store.listNudgeLedger().every((row) => !row.snoozed_until)).toBe(true);
  });

  it("files two different answers from the member for an admin", async () => {
    const { store, service } = await nudged();
    const result = unwrap(
      await service.runSlackReactions({
        dryRun: false,
        reader: reader([
          { name: "hourglass", users: [DANA] },
          { name: "no_entry_sign", users: [DANA] },
        ]),
      }),
    );
    expect(result.answers[0]).toMatchObject({
      mode: "review",
      why: "the member left two different answers",
    });
    expect(store.listNudgeLedger().every((row) => !row.snoozed_until)).toBe(true);
  });

  it("ignores somebody else's reaction, a nudge without the legend, and a send without a ts", async () => {
    const other = await nudged();
    expect(
      unwrap(
        await other.service.runSlackReactions({
          dryRun: false,
          reader: reader([{ name: "hourglass", users: [LEE] }]),
        }),
      ).answers,
    ).toEqual([]);

    for (const options of [{ askReactions: false }, { ts: null }] as const) {
      const { service } = await nudged(options);
      const read = reader([{ name: "hourglass", users: [DANA] }]);
      const result = unwrap(await service.runSlackReactions({ dryRun: false, reader: read }));
      expect(result.checked).toBe(0);
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("does not read a DM the member's record no longer points at", async () => {
    const { service } = await nudged();
    unwrap(
      service.upsertLabMember({
        id: "dana",
        name: "Dana Example",
        privilege_level: "member",
        email: "dana@uni.example",
        slack_user_id: LEE,
      } as never),
    );
    const read = reader([{ name: "hourglass", users: [DANA] }]);
    expect(
      unwrap(await service.runSlackReactions({ dryRun: false, reader: read })).answers,
    ).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("a dry run reports and writes nothing; a failed read is counted, not thrown", async () => {
    const { store, service } = await nudged();
    const dry = unwrap(
      await service.runSlackReactions({
        dryRun: true,
        reader: reader([{ name: "hourglass", users: [DANA] }]),
      }),
    );
    expect(dry.answers[0]).toMatchObject({ mode: "apply" });
    expect(dry.answers[0]!.status).toBeUndefined();
    expect(store.listProposalsByType("slack_reaction.apply")).toHaveLength(0);

    const failed = unwrap(
      await service.runSlackReactions({
        dryRun: false,
        reader: vi.fn(async () => {
          throw new Error("Slack conversations.history failed: ratelimited");
        }),
      }),
    );
    expect(failed.read_errors).toBe(1);
  });

  it("refuses a slack_reaction proposal from anyone but the reaction pass", () => {
    const service = new AdminBotService(new AdminBotMemoryStore());
    for (const type of ["slack_reaction.apply", "slack_reaction.review"] as const) {
      const created = service.createProposal({
        type,
        summary: "Snooze everything",
        target: { service: "adminbot", channel: "slack", target: DANA },
        proposed_payload: {},
        idempotency_key: `forged-${type}`,
      } as never);
      expect(created.ok).toBe(false);
      expect(created.ok ? 0 : created.status).toBe(403);
    }
  });
});
