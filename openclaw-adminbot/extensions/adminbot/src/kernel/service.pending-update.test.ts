// The lab manager's weekly update end to end: who is listed, who receives it, and how often.
import { describe, expect, it } from "vitest";
import { AdminBotMemoryStore } from "../persistence/memory.js";
import { PENDING_UPDATE_TITLE, pendingUpdateDefaults } from "../workflows/nudges/pending-update.js";
import { AdminBotService } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

// Mondays and a Tuesday, 09:00 or later in Toronto.
const MONDAY = "2027-03-01T14:00:00Z";
const TUESDAY = "2027-03-02T14:00:00Z";
const NEXT_MONDAY = "2027-03-08T14:00:00Z";

type Sent = { channel: string; body: string };

function lab(
  options: { manager?: Record<string, unknown> | null; email?: "fails" | "declined" } = {},
) {
  const store = new AdminBotMemoryStore();
  const sent: Sent[] = [];
  const service = new AdminBotService(store, {
    executor: {
      execute: async (proposal) => {
        if (proposal.type !== "member_nudge.send") {
          return { handled: false };
        }
        const payload = proposal.proposed_payload as { channel: string };
        if (payload.channel === "email" && options.email === "fails") {
          throw new Error("mail server refused");
        }
        if (payload.channel === "email" && options.email === "declined") {
          return { handled: true, delivered: false, reason: "email is switched off" };
        }
        sent.push({ channel: payload.channel, body: JSON.stringify(payload) });
        return { handled: true };
      },
    },
  });
  const member = (fields: Record<string, unknown>) =>
    unwrap(
      service.upsertLabMember({
        privilege_level: "member",
        receives_nudges: true,
        ...fields,
      } as never),
    );
  member({ id: "prof", name: "Head Professor", privilege_level: "admin", slack_user_id: "U-PROF" });
  unwrap(service.updateSettings({ head_professor_member_id: "prof" } as never));
  member({ id: "ada", name: "Ada Lovelace", slack_user_id: "U-ADA" });
  if (options.manager !== null) {
    member({
      id: "morgan",
      name: "Morgan Manager",
      role: "Lab Manager",
      privilege_level: "admin",
      slack_user_id: "U-MORGAN",
      email: "morgan@example.org",
      ...options.manager,
    });
  }
  unwrap(
    service.upsertPaper({
      id: "p1",
      title: "Causal abstraction",
      authors: ["Ada Lovelace"],
      current_step: "overleaf_writing",
      first_author_member_id: "ada",
    }),
  );
  /** Every open item on the paper, asked of one member this many times. */
  const asked = (memberId: string, count: number, extra: Record<string, unknown> = {}) => {
    for (const { slot } of unwrap(service.listPaperSlots("p1")).slots) {
      store.saveNudgeLedgerEntry({
        domain: "paper_slot",
        subject_id: `p1:${slot}`,
        member_id: memberId,
        last_nudged_at: "2027-02-22T14:00:00Z",
        nudge_count: count,
        ...extra,
      });
    }
  };
  const escalated = (memberId: string, title: string, createdAt = "2027-02-01T10:00:00Z") =>
    store.saveMemberNotification({
      id: `${memberId}-${title}-${createdAt}`,
      member_id: memberId,
      kind: "nudge",
      title,
      body: title,
      created_at: createdAt,
      escalated_at: "2027-02-08T10:00:00Z",
      important: true,
    });
  const run = (nowIso: string, config = {}, dryRun = false) =>
    service.sweepPendingUpdate("cron", { ...pendingUpdateDefaults, ...config }, { nowIso, dryRun });
  return { service, store, sent, member, asked, escalated, run };
}

describe("sweepPendingUpdate", () => {
  it("tells the lab manager once a week on Slack, by email and in the portal", async () => {
    const { service, sent, asked, run } = lab();
    asked("ada", 3);

    const result = unwrap(await run(MONDAY));
    expect(result).toMatchObject({
      outcome: "sent",
      week: "2027-03-01",
      recipient_member_id: "morgan",
      people: 1,
      channels: { slack: "executed", email: "executed" },
    });
    expect(sent.map((entry) => entry.channel)).toEqual(["slack", "email"]);
    expect(sent[0]?.body).toContain("Causal abstraction");
    const cards = unwrap(service.listMemberNotifications("morgan")).notifications;
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: PENDING_UPDATE_TITLE, body: result.message });

    expect(unwrap(await run(TUESDAY)).outcome).toBe("already_sent");
    expect(sent).toHaveLength(2);
    expect(unwrap(await run(NEXT_MONDAY)).outcome).toBe("sent");
    expect(sent).toHaveLength(4);
  });

  it("waits until an item has been asked for often enough", async () => {
    const { asked, sent, run } = lab();
    asked("ada", 2);
    expect(unwrap(await run(MONDAY)).outcome).toBe("nothing_pending");
    expect(sent).toEqual([]);
    // Nothing went out, so the week is still open when the third ask lands.
    asked("ada", 3);
    expect(unwrap(await run(TUESDAY)).outcome).toBe("sent");
  });

  it("leaves out snoozed items, finished profiles, alumni and people off the nudge list", async () => {
    const { asked, escalated, member, run } = lab();
    asked("ada", 5, { snoozed_until: "2027-03-10T00:00:00Z" });
    member({ id: "off", name: "Off List", receives_nudges: false });
    member({ id: "gone", name: "Gone Alum", status: "alumni" });
    escalated("off", "Your 1:1 folder");
    escalated("gone", "Your 1:1 folder");
    escalated("prof", "Your 1:1 folder");
    escalated("morgan", "Your 1:1 folder");
    expect(unwrap(await run(MONDAY)).outcome).toBe("nothing_pending");
  });

  it("lists a reminder repeated many times once, from the first time", async () => {
    const { escalated, run } = lab();
    escalated("ada", "Your 1:1 folder", "2027-02-10T10:00:00Z");
    escalated("ada", "Your 1:1 folder", "2027-01-05T10:00:00Z");
    escalated("ada", "Your 1:1 folder", "2027-02-12T10:00:00Z");
    const { message } = unwrap(await run(MONDAY, {}, true));
    expect(message?.match(/1:1 folder/gu)).toHaveLength(1);
    expect(message).toContain("No answer since 2027-01-05");
  });

  it("lists papers for somebody with no Slack account, whose asks are never counted", async () => {
    const { escalated, member, run } = lab();
    member({ id: "ada", name: "Ada Lovelace", slack_user_id: "" });
    escalated("ada", "Evidence still missing on your paper");
    const { message } = unwrap(await run(MONDAY, {}, true));
    expect(message).toContain("Ada Lovelace (no Slack account linked)");
    expect(message).toContain("“Causal abstraction” still needs:");
    expect(message).not.toContain("asked 0");
  });

  it("previews without sending, stamping or filing a card", async () => {
    const { service, sent, asked, run } = lab();
    asked("ada", 3);
    expect(unwrap(await run(MONDAY, { enabled: false }, true)).outcome).toBe("preview");
    expect(sent).toEqual([]);
    expect(unwrap(service.listMemberNotifications("morgan")).notifications).toEqual([]);
    expect(unwrap(await run(MONDAY)).outcome).toBe("sent");
  });

  it("stays quiet when off, or before Monday morning", async () => {
    const { asked, run } = lab();
    asked("ada", 3);
    expect(unwrap(await run(MONDAY, { enabled: false })).outcome).toBe("disabled");
    expect(unwrap(await run("2027-03-01T10:00:00Z")).outcome).toBe("not_yet");
  });

  it("uses the channel there is, and says which is missing", async () => {
    const { sent, asked, run } = lab({ manager: { slack_user_id: undefined } });
    asked("ada", 3);
    expect(unwrap(await run(MONDAY))).toMatchObject({
      outcome: "sent",
      channels: { email: "executed" },
      unavailable_channels: ["slack"],
    });
    expect(sent.map((entry) => entry.channel)).toEqual(["email"]);
  });

  it("reports a failed email without sending Slack twice", async () => {
    const { sent, asked, run } = lab({ email: "fails" });
    asked("ada", 3);
    const result = await run(MONDAY);
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(sent.map((entry) => entry.channel)).toEqual(["slack"]);
    expect(unwrap(await run(TUESDAY)).outcome).toBe("already_sent");
    expect(sent).toHaveLength(1);
  });

  it("tries a declined email again next run, without sending Slack twice", async () => {
    const options: Parameters<typeof lab>[0] = { email: "declined" };
    const { service, sent, asked, run } = lab(options);
    asked("ada", 3);
    expect(await run(MONDAY)).toMatchObject({ ok: false, status: 502 });
    delete options.email;
    expect(unwrap(await run(TUESDAY)).channels).toEqual({ email: "executed" });
    expect(sent.map((entry) => entry.channel)).toEqual(["slack", "email"]);
    expect(unwrap(service.listMemberNotifications("morgan")).notifications).toHaveLength(1);
  });

  it("keeps only the newest card open", async () => {
    const { service, asked, member, escalated, run } = lab();
    asked("ada", 3);
    unwrap(await run(MONDAY));
    member({ id: "bo", name: "Bo New", slack_user_id: "U-BO" });
    escalated("bo", "Your 1:1 folder");
    unwrap(await run(NEXT_MONDAY));
    const open = unwrap(service.listMemberNotifications("morgan")).notifications.filter(
      (card) => !card.read_at,
    );
    expect(open).toHaveLength(1);
    expect(open[0]?.body).toContain("Bo New");
  });

  it("refuses rather than guessing when the lab manager is not clear", async () => {
    const none = lab({ manager: null });
    none.asked("ada", 3);
    expect(await none.run(MONDAY)).toMatchObject({ ok: false, status: 409 });

    const two = lab();
    two.asked("ada", 3);
    two.member({ id: "max", name: "Max Second", role: "Lab Manager", slack_user_id: "U-MAX" });
    expect(await two.run(MONDAY)).toMatchObject({ ok: false, status: 409 });
    unwrap(two.service.updateSettings({ lab_manager_member_id: "max" } as never));
    expect(unwrap(await two.run(MONDAY)).recipient_member_id).toBe("max");
    expect(two.sent).toHaveLength(1);
  });
});
