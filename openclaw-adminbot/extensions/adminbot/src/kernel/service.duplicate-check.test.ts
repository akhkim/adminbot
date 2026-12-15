// AdminBot asks an author whether two paper records are the same paper, and acts on the reply:
// a plain "same" from an authenticated author merges them, a plain "different" closes the
// question, and anything else waits in the email review queue with the question's id.
import { describe, expect, it } from "vitest";
import { AdminBotMemoryStore } from "../persistence/memory.js";
import {
  duplicateCheckBody,
  duplicateCheckSubject,
  mergedPaperRecord,
  plainDuplicateAnswer,
} from "./service.duplicate-check.js";
import { AdminBotService } from "./service.js";
import { reminderReplySenderEvidence } from "./service.reminder-reply-auto.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

const DANA = "dana@uni.example";
const LEE = "lee@uni.example";
const PAT = "pat@uni.example";
const ASK_ID = "<ask-1@mail.gmail.com>";
const THREAD = "dupthread-1";

type Sent = { to: string; subject: string; body: string };

async function asked(options: { submissionId?: string; ask?: false } = {}) {
  const store = new AdminBotMemoryStore();
  const sent: Sent[] = [];
  const service = new AdminBotService(store, {
    paperflowBotEmail: "adminbot@example.org",
    executor: {
      execute: async (proposal) => {
        if (proposal.type !== "duplicate_check.ask") {
          return { handled: false };
        }
        sent.push(proposal.proposed_payload as Sent);
        return {
          handled: true,
          artifacts: {
            gmail_thread_id: `dupthread-${sent.length}`,
            rfc_message_id: `<ask-${sent.length}@mail.gmail.com>`,
          },
        };
      },
    },
  });
  for (const [id, name, email] of [
    ["dana", "Dana Example", DANA],
    ["lee", "Lee Sample", LEE],
    ["pat", "Pat Other", PAT],
  ] as const) {
    unwrap(service.upsertLabMember({ id, name, privilege_level: "member", email } as never));
  }
  unwrap(
    service.upsertPaper({
      id: "p-keep",
      title: "Measuring Evaluation Awareness",
      authors: ["Dana Example"],
      current_step: "submission",
      notes: "Main record.",
    } as never),
  );
  unwrap(
    service.upsertPaper({
      id: "p-dup",
      title: "Measuring Eval Awareness",
      authors: ["Dana Example", "Lee Sample"],
      current_step: "submission",
    } as never),
  );
  if (options.submissionId) {
    // Written by the OpenReview sync, never by a request, so it goes straight to the store.
    const dup = store.getPaper("p-dup")!;
    store.savePaper({
      ...dup,
      openreview_sync: { submission_id: options.submissionId },
    } as never);
  }
  if (options.ask === false) {
    return { store, service, sent, askId: undefined };
  }
  const ask = unwrap(
    await service.askDuplicatePaperCheck({
      survivorId: "p-keep",
      duplicateId: "p-dup",
      memberId: "dana",
    }),
  );
  expect(ask.sent).toBe(true);
  return { store, service, sent, askId: ask.action_id };
}

/** What Gmail's own Authentication-Results says for a member mailing from their own domain. */
function gmailPass(from: string): string {
  const domain = from.split("@")[1];
  return [
    "mx.google.com;",
    `dkim=pass header.i=@${domain} header.s=s1 header.b=abc;`,
    `spf=pass (google.com: domain of ${from} designates 1.2.3.4 as permitted sender) smtp.mailfrom=${from};`,
    `dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=${domain}`,
  ].join(" ");
}

function evidence(
  overrides: {
    from?: string;
    headers?: string[];
    inReplyTo?: string;
    body?: string;
    subject?: string;
  } = {},
) {
  const from = overrides.from ?? DANA;
  return reminderReplySenderEvidence({
    from,
    inReplyTo: overrides.inReplyTo ?? ASK_ID,
    authenticationResults: overrides.headers ?? [gmailPass(from)],
    subject: overrides.subject ?? 'Re: Are these the same paper? "Measuring Evaluation Awareness"',
    body: overrides.body ?? "same",
  });
}

function reply(
  service: AdminBotService,
  overrides: {
    messageId?: string;
    from?: string;
    body?: string;
    answer?: "same" | "different" | "unclear";
    confidence?: number;
    threadId?: string;
    evidence?: ReturnType<typeof evidence>;
  } = {},
) {
  const from = overrides.from ?? DANA;
  const body = overrides.body ?? "same";
  return service.answerDuplicateCheck({
    messageId: overrides.messageId ?? "m-1",
    threadId: overrides.threadId ?? THREAD,
    sender: from,
    subject: "Re: duplicate",
    reading: { answer: overrides.answer ?? "same", confidence: overrides.confidence ?? 0.97 },
    senderEvidence: overrides.evidence ?? evidence({ from, body }),
  });
}

describe("plainDuplicateAnswer", () => {
  it("reads a plain same or different, with greeting, thanks and name", () => {
    expect(plainDuplicateAnswer("same", "Dana Example")).toBe("same");
    expect(plainDuplicateAnswer("Hi,\n\nYes, same paper. Thanks!\n\nDana", "Dana Example")).toBe(
      "same",
    );
    expect(plainDuplicateAnswer("They're different papers", "Dana Example")).toBe("different");
    expect(plainDuplicateAnswer("No, not the same", "Dana Example")).toBe("different");
  });

  it("leaves anything else to a reader", () => {
    expect(plainDuplicateAnswer("yes", "Dana Example")).toBeUndefined();
    expect(plainDuplicateAnswer("no", "Dana Example")).toBeUndefined();
    expect(plainDuplicateAnswer("yes, different", "Dana Example")).toBeUndefined();
    expect(plainDuplicateAnswer("no, same", "Dana Example")).toBeUndefined();
    expect(
      plainDuplicateAnswer("same, but keep the second title please", "Dana Example"),
    ).toBeUndefined();
    expect(
      plainDuplicateAnswer("same\n\nAlso, when is the deadline?", "Dana Example"),
    ).toBeUndefined();
  });
});

describe("mergedPaperRecord", () => {
  it("keeps the survivor's fields, unions authors, and notes the duplicate's submission", () => {
    const merged = mergedPaperRecord(
      {
        id: "a",
        title: "Kept title",
        authors: ["Dana Example"],
        current_step: "drafting",
        venue_decision: "pending",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      } as never,
      {
        id: "b",
        title: "Other title",
        authors: ["dana example", "Lee Sample"],
        current_step: "submission",
        venue_decision: "reject",
        target_venue: "ICLR",
        openreview_sync: { submission_id: "OR123" },
        created_at: "2026-02-01T00:00:00.000Z",
        updated_at: "2026-02-01T00:00:00.000Z",
      } as never,
      "2026-12-15T00:00:00.000Z",
    );
    expect(merged.id).toBe("a");
    expect(merged.title).toBe("Kept title");
    expect(merged.authors).toEqual(["Dana Example", "Lee Sample"]);
    expect(merged.current_step).toBe("submission");
    expect(merged.venue_decision).toBe("reject");
    expect((merged as { target_venue?: string }).target_venue).toBe("ICLR");
    expect(merged.notes).toContain("Merged duplicate record b (submission OR123)");
    expect(merged.created_at).toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("askDuplicatePaperCheck", () => {
  it("sends the fixed question once to the author's roster address", async () => {
    const { service, sent, askId } = await asked();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(DANA);
    expect(sent[0]!.body).toContain('Please reply "same" or "different".');
    const again = unwrap(
      await service.askDuplicatePaperCheck({
        survivorId: "p-keep",
        duplicateId: "p-dup",
        memberId: "dana",
      }),
    );
    expect(again).toMatchObject({ action_id: askId, already_asked: true });
    expect(sent).toHaveLength(1);
    expect(service.listDuplicateCheckSends()[0]).toMatchObject({
      gmail_thread_id: THREAD,
      rfc_message_id: ASK_ID,
    });
  });

  it("refuses to ask someone who is not an author", async () => {
    const { service } = await asked();
    const refused = await service.askDuplicatePaperCheck({
      survivorId: "p-keep",
      duplicateId: "p-dup",
      memberId: "pat",
    });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.status).toBe(409);
  });

  it("cannot be created, merged or closed through the proposal API", async () => {
    const { service, store } = await asked();
    for (const type of ["duplicate_check.ask", "duplicate_check.merge", "duplicate_check.close"]) {
      const made = service.createProposal({
        type,
        summary: "forged",
        target: { service: "adminbot", channel: "adminbot", target: "p-keep" },
        proposed_payload: {},
        undo_plan: "none",
      } as never);
      expect(made.ok).toBe(false);
      expect(!made.ok && made.status).toBe(403);
    }
    expect(store.getPaper("p-dup")).toBeDefined();
  });

  it("refuses an ask whose text is not the fixed question", async () => {
    const { service, store } = await asked();
    const send = service.listDuplicateCheckSends()[0]!;
    const proposal = store.getProposal(send.action_id)!;
    expect(proposal.proposed_payload).toMatchObject({
      subject: duplicateCheckSubject(store.getPaper("p-keep")!),
      body: duplicateCheckBody({
        memberName: "Dana Example",
        survivor: store.getPaper("p-keep")!,
        duplicate: store.getPaper("p-dup")!,
      }),
    });
  });
});

describe("answerDuplicateCheck", () => {
  it('merges on a plain "same" from an author: authors, slots, weekly updates, notes, audit', async () => {
    const { service, store, askId } = await asked({ submissionId: "OR-dup-1" });
    unwrap(
      service.setPaperSlot({
        paperId: "p-dup",
        slot: "submission",
        input: { url: "https://openreview.net/forum?id=dup" },
        memberId: "dana",
        privileged: true,
      }),
    );
    store.savePaperWeeklyUpdate({
      paper_id: "p-dup",
      member_id: "lee",
      week_start: "2026-12-07",
      body: "Ran the ablations.",
      created_at: "2026-12-13T00:00:00.000Z",
      updated_at: "2026-12-13T00:00:00.000Z",
    });

    const result = unwrap(await reply(service));
    expect(result.mode).toBe("merged");
    expect(result.ask_action_id).toBe(askId);

    expect(store.getPaper("p-dup")).toBeUndefined();
    const kept = store.getPaper("p-keep")!;
    expect(kept.authors).toEqual(["Dana Example", "Lee Sample"]);
    expect(kept.notes).toContain("Main record.");
    expect(kept.notes).toContain("Merged duplicate record p-dup (submission OR-dup-1)");
    expect(store.listPaperSlots("p-keep").find((slot) => slot.slot === "submission")?.status).toBe(
      "provided",
    );
    expect(store.listPaperWeeklyUpdates({ paperId: "p-keep" })).toEqual([
      expect.objectContaining({ member_id: "lee", body: "Ran the ablations." }),
    ]);
    expect(store.listPaperSlots("p-dup")).toEqual([]);

    const merged = store.listAuditEvents().find((event) => event.type === "paper.merged");
    expect(merged?.details).toMatchObject({
      survivor_id: "p-keep",
      duplicate_id: "p-dup",
      duplicate_submission_id: "OR-dup-1",
      member_id: "dana",
      message_id: "m-1",
      retired_record: expect.objectContaining({ id: "p-dup" }),
    });
  });

  it("treats the same reply again, or a second author's same answer, as already done", async () => {
    const { service } = await asked();
    expect(unwrap(await reply(service)).mode).toBe("merged");
    expect(unwrap(await reply(service)).mode).toBe("duplicate");
    const second = unwrap(await reply(service, { messageId: "m-2", from: LEE }));
    expect(second.mode).toBe("duplicate");
  });

  it("sends a later contradicting answer to review instead of undoing the merge", async () => {
    const { service, store } = await asked();
    expect(unwrap(await reply(service)).mode).toBe("merged");
    const late = unwrap(
      await reply(service, {
        messageId: "m-2",
        from: LEE,
        body: "different",
        answer: "different",
      }),
    );
    expect(late.mode).toBe("review");
    expect(store.getEmailReview("m-2")?.reason).toContain('already answered "same"');
  });

  it('closes on a plain "different" and leaves both records', async () => {
    const { service, store } = await asked();
    const result = unwrap(await reply(service, { body: "different", answer: "different" }));
    expect(result.mode).toBe("closed");
    expect(store.getPaper("p-dup")).toBeDefined();
    expect(store.getPaper("p-keep")!.authors).toEqual(["Dana Example"]);
    expect(store.listAuditEvents().some((event) => event.type === "duplicate_check.closed")).toBe(
      true,
    );
  });

  it("files an unclear reply for review, linked to the question", async () => {
    const { service, store, askId } = await asked();
    const result = unwrap(
      await reply(service, { body: "I think so, ask Lee?", answer: "unclear", confidence: 0.6 }),
    );
    expect(result.mode).toBe("review");
    const review = store.getEmailReview("m-1");
    expect(review?.category).toBe("duplicate_check");
    expect(review?.reason).toContain(askId);
    expect(review?.reason).toContain("p-keep / p-dup");
    expect(store.getPaper("p-dup")).toBeDefined();
  });

  it("ignores mail that is not on a duplicate check's thread", async () => {
    const { service, store } = await asked();
    expect(unwrap(await reply(service, { threadId: "other-thread" })).mode).toBe("none");
    expect(store.getEmailReview("m-1")).toBeUndefined();
  });

  const refusals: Array<[string, Parameters<typeof reply>[1], string]> = [
    [
      "an unauthenticated sender",
      {
        evidence: evidence({ headers: ["mx.google.com; spf=fail smtp.mailfrom=dana@uni.example"] }),
      },
      "not authenticated",
    ],
    ["a roster member who is not an author", { from: PAT }, "not an author"],
    ["an address not on the roster", { from: "stranger@else.example" }, "not a roster address"],
    [
      "a reply that does not reference the question",
      { evidence: evidence({ inReplyTo: "<something-else@mail.gmail.com>" }) },
      "not a direct reply",
    ],
    [
      "a forwarded mail",
      {
        evidence: evidence({
          subject: "Fwd: duplicate",
          body: "same\n\n---------- Forwarded message ---------\nFrom: someone",
        }),
      },
      "forwarded",
    ],
    ["a reading that disagrees with the text", { answer: "different" }, "does not agree"],
    ["a reading below the confidence bar", { confidence: 0.6 }, "confident"],
    ["a reply that is more than the answer", { body: "same, but keep the second title" }, "plain"],
  ];
  for (const [name, overrides, why] of refusals) {
    it(`does not merge on ${name}`, async () => {
      const { service, store } = await asked();
      const result = unwrap(await reply(service, overrides));
      expect(result.mode).toBe("review");
      expect(result.why).toContain(why);
      expect(store.getPaper("p-dup")).toBeDefined();
      expect(store.listAuditEvents().some((event) => event.type === "paper.merged")).toBe(false);
    });
  }
});

describe("runDuplicatePaperChecks", () => {
  // p-keep and p-dup in the shared fixture have different titles; p-later repeats p-keep's exactly.
  async function withCopy(authors = ["Lee Sample", "Dana Example"]) {
    const lab = await asked({ ask: false });
    unwrap(
      lab.service.upsertPaper({
        id: "p-later",
        title: "Measuring evaluation awareness.",
        authors,
        current_step: "submission",
      } as never),
    );
    return lab;
  }

  it("lists the pair and whom it would ask without sending on a dry run", async () => {
    const { service, sent } = await withCopy();
    const run = unwrap(await service.runDuplicatePaperChecks());
    expect(run.dry_run).toBe(true);
    expect(run.candidates).toEqual([
      expect.objectContaining({
        survivor_id: "p-keep",
        duplicate_id: "p-later",
        reason: "same_title",
        member_id: "dana",
        status: "would_ask",
      }),
    ]);
    expect(sent).toEqual([]);
  });

  it("asks the survivor's first lab author once, then never again", async () => {
    const { service, sent } = await withCopy();
    const run = unwrap(await service.runDuplicatePaperChecks({ dryRun: false }));
    expect(run.candidates).toEqual([
      expect.objectContaining({ duplicate_id: "p-later", status: "asked", member_id: "dana" }),
    ]);
    expect(sent).toEqual([expect.objectContaining({ to: DANA })]);

    const again = unwrap(await service.runDuplicatePaperChecks({ dryRun: false }));
    expect(again.candidates).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("does not ask again after a different answer closed the pair", async () => {
    const { service, sent } = await withCopy();
    unwrap(await service.runDuplicatePaperChecks({ dryRun: false }));
    const closed = unwrap(await reply(service, { body: "different", answer: "different" }));
    expect(closed.mode).toBe("closed");
    const later = unwrap(await service.runDuplicatePaperChecks({ dryRun: false }));
    expect(later.candidates).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("skips a pair somebody already asked about in the other order", async () => {
    const { service, sent } = await withCopy();
    unwrap(
      await service.askDuplicatePaperCheck({
        survivorId: "p-later",
        duplicateId: "p-keep",
        memberId: "lee",
      }),
    );
    const run = unwrap(await service.runDuplicatePaperChecks({ dryRun: false }));
    expect(run.candidates).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("holds questions over the cap for the next pass", async () => {
    const { service, sent } = await withCopy();
    const run = unwrap(await service.runDuplicatePaperChecks({ dryRun: false, limit: 0 }));
    expect(run.candidates).toEqual([expect.objectContaining({ status: "deferred" })]);
    expect(sent).toEqual([]);
  });

  it("reports a pair with no lab member on either author list instead of guessing", async () => {
    const { service, sent } = await asked({ ask: false });
    for (const id of ["p-x1", "p-x2"]) {
      unwrap(
        service.upsertPaper({
          id,
          title: "An External Collaboration",
          authors: ["Someone Outside"],
          current_step: "submission",
        } as never),
      );
    }
    const run = unwrap(await service.runDuplicatePaperChecks({ dryRun: false }));
    expect(run.candidates).toEqual([
      expect.objectContaining({ survivor_id: "p-x1", duplicate_id: "p-x2", status: "unroutable" }),
    ]);
    expect(sent).toEqual([]);
  });
});
