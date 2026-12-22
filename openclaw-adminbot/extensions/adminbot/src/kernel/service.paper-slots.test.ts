// Paper evidence slots at the service boundary: who may write one, what the overview says, and
// what the global nudge actually sends.
//
// Its own file rather than more of service.test.ts, which is already the longest in the extension.
import { describe, expect, it, vi } from "vitest";
import { AdminBotMemoryStore } from "../persistence/memory.js";
import { AdminBotService } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

/** A nudge only counts as sent when a connector handled it, so the send tests need one. */
function serviceWithDelivery(): AdminBotService {
  return new AdminBotService(undefined, {
    executor: {
      execute: async (proposal) => ({
        handled: proposal.type === "member_nudge.send",
      }),
    },
  });
}

function seed(service: AdminBotService): void {
  unwrap(
    service.upsertLabMember({
      receives_nudges: true,
      id: "ada",
      name: "Ada Lovelace",
      privilege_level: "member",
      slack_user_id: "U-ADA",
    } as never),
  );
  unwrap(
    service.upsertLabMember({
      receives_nudges: true,
      id: "bob",
      name: "Bob Coauthor",
      privilege_level: "member",
      slack_user_id: "U-BOB",
    } as never),
  );
  unwrap(
    service.upsertPaper({
      id: "p1",
      title: "Causal abstraction",
      authors: ["Ada Lovelace", "Bob Coauthor"],
      current_step: "overleaf_writing",
      first_author_member_id: "ada",
    }),
  );
}

const SHARE_URL = "https://www.overleaf.com/1234567890abcdefghijkl";

/** Files an Overleaf link the way the author's card does: as the author, on their own paper. */
function giveOverleaf(service: AdminBotService, slot: string, url: string): void {
  unwrap(
    service.setPaperSlot({
      paperId: "p1",
      slot,
      input: { url },
      memberId: "ada",
      privileged: false,
    }),
  );
}

describe("listPaperSlots", () => {
  it("answers with all 28 rows, so the card renders a checklist rather than a list of answers", () => {
    const service = new AdminBotService();
    seed(service);
    const { slots } = unwrap(service.listPaperSlots("p1"));
    expect(slots).toHaveLength(28);
    expect(slots.every((slot) => slot.status === "missing")).toBe(true);
  });

  it("404s on a paper that does not exist", () => {
    expect(new AdminBotService().listPaperSlots("nope")).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});

describe("setPaperSlot", () => {
  it("lets an author write their own paper", () => {
    const service = new AdminBotService();
    seed(service);
    const { slot } = unwrap(
      service.setPaperSlot({
        paperId: "p1",
        slot: "project_folder",
        input: { url: "https://docs.google.com/document/d/x" },
        memberId: "ada",
        privileged: false,
      }),
    );
    expect(slot.status).toBe("provided");
  });

  it("refuses a member who is not on the paper", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "eve",
        name: "Eve Outsider",
        privilege_level: "member",
      } as never),
    );
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "project_folder",
        input: { url: "https://docs.google.com/document/d/x" },
        memberId: "eve",
        privileged: false,
      }),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("rejects a slot name that is not in the registry", () => {
    const service = new AdminBotService();
    seed(service);
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "make_coffee",
        input: { done: true },
        memberId: "ada",
        privileged: true,
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("no longer takes the Overleaf project link, from an author or an admin", () => {
    const service = new AdminBotService();
    seed(service);
    for (const privileged of [false, true]) {
      expect(
        service.setPaperSlot({
          paperId: "p1",
          slot: "overleaf_edit",
          input: { url: "https://www.overleaf.com/project/65f2a1c9d4e3b7a801f6" },
          memberId: "ada",
          privileged,
        }),
      ).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("writes an audit line, so evidence has the same paper trail as everything else", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.setPaperSlot({
        paperId: "p1",
        slot: "pdf_ready",
        input: { done: true },
        memberId: "ada",
        privileged: false,
      }),
    );
    expect(service.listAuditEvents().some((event) => event.type === "paper_slot.updated")).toBe(
      true,
    );
  });
});

describe("the paper fields the slots hang off", () => {
  it("lets an author retarget their own paper", () => {
    const service = new AdminBotService();
    seed(service);
    const saved = unwrap(
      service.upsertOwnPaper("ada", { id: "p1", venue: "ICLR 2027", deadline: "2026-09-24" }),
    );
    expect(saved).toMatchObject({ venue: "ICLR 2027", deadline: "2026-09-24" });
  });

  it("lets an author record every acceptance field and preserves them on later edits", () => {
    const service = new AdminBotService();
    seed(service);
    giveOverleaf(service, "overleaf_share", SHARE_URL);
    const decided = unwrap(
      service.upsertOwnPaper("ada", {
        id: "p1",
        venue_decision: "accept",
        accepted_venue: "ICLR 2027",
        accepted_year: 2027,
        is_archival: true,
        presentation_type: "spotlight",
      }),
    );
    expect(decided).toMatchObject({
      venue_decision: "accept",
      accepted_venue: "ICLR 2027",
      accepted_year: 2027,
      is_archival: true,
      presentation_type: "spotlight",
    });

    const renamed = unwrap(service.upsertOwnPaper("ada", { id: "p1", title: "New title" }));
    expect(renamed).toMatchObject({
      title: "New title",
      venue_decision: "accept",
      accepted_venue: "ICLR 2027",
      accepted_year: 2027,
      is_archival: true,
      presentation_type: "spotlight",
    });

    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "eve",
        name: "Eve Outsider",
        privilege_level: "member",
      } as never),
    );
    expect(service.upsertOwnPaper("eve", { id: "p1", venue_decision: "reject" })).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("refuses an author's acceptance until an Overleaf link is on file", () => {
    const service = new AdminBotService();
    seed(service);
    const refused = service.upsertOwnPaper("ada", { id: "p1", venue_decision: "accept" });
    expect(refused).toMatchObject({ ok: false, status: 400 });
    expect(!refused.ok && refused.error.message).toContain("Overleaf");
    // Nothing was written: the decision is still unrecorded.
    expect(
      unwrap(service.listPapers()).papers.find((paper) => paper.id === "p1")?.venue_decision,
    ).toBeUndefined();
    // Every other decision is the author's to record without one.
    expect(
      unwrap(service.upsertOwnPaper("ada", { id: "p1", venue_decision: "reject" })),
    ).toMatchObject({ venue_decision: "reject" });
  });

  it("refuses it over a link that failed validation, which nobody can open", () => {
    const service = new AdminBotService();
    seed(service);
    giveOverleaf(
      service,
      "overleaf_share",
      "https://www.overleaf.com/project/65f2a1c9d4e3b7a801f6",
    );
    expect(
      unwrap(service.listPaperSlots("p1")).slots.find((row) => row.slot === "overleaf_share")
        ?.status,
    ).toBe("invalid");
    expect(service.upsertOwnPaper("ada", { id: "p1", venue_decision: "accept" })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("does not count a project link a paper still carries from before the slot was retired", () => {
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store);
    seed(service);
    store.savePaperSlot({
      paper_id: "p1",
      slot: "overleaf_edit",
      status: "provided",
      url: "https://www.overleaf.com/project/65f2a1c9d4e3b7a801f6",
    });
    expect(service.upsertOwnPaper("ada", { id: "p1", venue_decision: "accept" })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("accepts on the read-only link alone", () => {
    const service = new AdminBotService();
    seed(service);
    giveOverleaf(service, "overleaf_view", "https://www.overleaf.com/read/xzqvbnmklpqr");
    expect(
      unwrap(service.upsertOwnPaper("ada", { id: "p1", venue_decision: "accept" })),
    ).toMatchObject({ venue_decision: "accept" });
  });

  it("lets an admin waiver stand in for a paper that has no Overleaf project", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(service.upsertLabMember({ id: "zj", name: "Admin", privilege_level: "admin" } as never));
    unwrap(
      service.waivePaperSlot({
        paperId: "p1",
        slot: "overleaf_share",
        reason: "written in Word",
        memberId: "zj",
      }),
    );
    expect(
      unwrap(service.upsertOwnPaper("ada", { id: "p1", venue_decision: "accept" })),
    ).toMatchObject({ venue_decision: "accept" });
  });

  it("keeps an admin from waiving the PI's approval unless they are a named PI approver", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(service.upsertLabMember({ id: "zj", name: "Admin", privilege_level: "admin" } as never));
    const waive = (extra: { piApprover?: boolean; viewAs?: boolean } = {}) =>
      service.waivePaperSlot({
        paperId: "p1",
        slot: "pi_approval",
        reason: "approved elsewhere",
        memberId: "zj",
        ...extra,
      });
    expect(waive()).toMatchObject({ ok: false, status: 403 });
    expect(waive({ piApprover: true })).toMatchObject({ ok: true });
  });

  it("still saves the other fields of a paper accepted before the rule, link or no link", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertPaper({
        id: "p1",
        title: "Causal abstraction",
        authors: ["Ada Lovelace", "Bob Coauthor"],
        current_step: "overleaf_writing",
        venue_decision: "accept",
      }),
    );
    // The card re-sends the decision it already shows; that is not a move into "accept".
    expect(
      unwrap(
        service.upsertOwnPaper("ada", {
          id: "p1",
          venue_decision: "accept",
          accepted_venue: "ICLR 2027",
        }),
      ),
    ).toMatchObject({ venue_decision: "accept", accepted_venue: "ICLR 2027" });
  });

  it("leaves an admin's write alone -- the rule is on what an author may record", () => {
    const service = new AdminBotService();
    seed(service);
    expect(
      unwrap(
        service.upsertPaper({
          id: "p1",
          title: "Causal abstraction",
          authors: ["Ada Lovelace", "Bob Coauthor"],
          current_step: "overleaf_writing",
          venue_decision: "accept",
        }),
      ),
    ).toMatchObject({ venue_decision: "accept" });
  });

  it("clears optional acceptance details when the card sends Not said", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertPaper({
        id: "p1",
        title: "Causal abstraction",
        authors: ["Ada Lovelace", "Bob Coauthor"],
        current_step: "overleaf_writing",
        venue_decision: "accept",
        accepted_venue: "ICLR 2027",
        accepted_year: 2027,
        is_archival: true,
        presentation_type: "spotlight",
      }),
    );

    const cleared = unwrap(
      service.upsertOwnPaper("ada", {
        id: "p1",
        accepted_venue: "",
        accepted_year: "",
        is_archival: "",
        presentation_type: "",
      }),
    );
    expect(cleared).toMatchObject({ venue_decision: "accept" });
    expect(cleared.accepted_venue).toBeUndefined();
    expect(cleared.accepted_year).toBeUndefined();
    expect(cleared.is_archival).toBeUndefined();
    expect(cleared.presentation_type).toBeUndefined();
  });

  it("refuses malformed acceptance details instead of storing unusable values", () => {
    const service = new AdminBotService();
    seed(service);
    for (const field of [
      { venue_decision: "maybe" },
      { accepted_year: 1999 },
      { accepted_year: 2026.5 },
      { is_archival: "yes" },
      { presentation_type: "keynote" },
    ]) {
      expect(service.upsertOwnPaper("ada", { id: "p1", ...field })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  it("refuses the governance fields outright rather than silently dropping them", () => {
    const service = new AdminBotService();
    seed(service);
    for (const field of ["first_author_member_id", "attempt", "dormant_override"]) {
      expect(service.upsertOwnPaper("ada", { id: "p1", [field]: "bob" })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });
});

describe("listPaperSlotOverview", () => {
  it("counts what is in and names what is outstanding", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.setPaperSlot({
        paperId: "p1",
        slot: "project_folder",
        input: { url: "https://docs.google.com/document/d/x" },
        memberId: "ada",
        privileged: false,
      }),
    );
    const [row] = unwrap(service.listPaperSlotOverview()).papers;
    expect(row).toMatchObject({
      paper_id: "p1",
      provided_count: 1,
      missing_slots: ["overleaf_share"],
      first_author_member_id: "ada",
      dormant: false,
      closed: false,
      cycle_closed: false,
    });
  });
});

describe("collectPaperNudgeBatches", () => {
  it("says who would be messaged and exactly what they would receive, without sending", async () => {
    const service = serviceWithDelivery();
    seed(service);
    const { batches, papers_considered } = unwrap(service.collectPaperNudgeBatches());
    expect(papers_considered).toBe(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      member_id: "ada",
      member_name: "Ada Lovelace",
      deliverable: true,
      // The project folder, plus the availability line: the seeded member has none on file.
      item_count: 2,
    });
    expect(batches[0]?.message).toContain("Project folder or brainstorm doc");
    // Nothing left the service: reading the preview must not consume the cadence.
    expect(service.listNudgeLedgerForTest()).toEqual([]);
    const after = unwrap(await service.sendPaperSlotNudges("zhijing"));
    expect(after.created).toHaveLength(1);
  });

  it("flags a recipient with no Slack id instead of quietly dropping them", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada Lovelace",
        privilege_level: "member",
      } as never),
    );
    unwrap(
      service.upsertPaper({
        id: "p1",
        title: "Causal abstraction",
        authors: ["Ada Lovelace"],
        current_step: "overleaf_writing",
        first_author_member_id: "ada",
      }),
    );
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches[0]).toMatchObject({ member_id: "ada", deliverable: false });
  });

  it("asks the first author to fix a link the sheet found the PI cannot open", () => {
    const service = new AdminBotService(undefined, {
      paperLinkProblems: () =>
        new Map([
          ["p1", ["Overleaf: asks the PI to request access"]],
          ["gone", ["Drive: missing"]],
        ]),
    });
    seed(service);
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches).toHaveLength(1);
    // Project folder, the link, and the availability line the seeded member has not filled in.
    expect(batches[0]).toMatchObject({ member_id: "ada", item_count: 3 });
    expect(batches[0]?.message).toContain("Fix the paper link the PI cannot open");
    expect(batches[0]?.message).toContain("Overleaf: asks the PI to request access");
  });
});

describe("sendPaperSlotNudges", () => {
  it("messages the first author with exactly what is missing", async () => {
    const service = serviceWithDelivery();
    seed(service);
    const result = unwrap(await service.sendPaperSlotNudges("zhijing"));
    expect(result.created).toHaveLength(1);
    expect(result.created[0]?.summary).toContain("Ada Lovelace");
    // The counters live in the ledger now, keyed by who was asked -- that is what lets one sweep
    // batch a person's papers, profile and reimbursements into a single message.
    const ledger = service.listNudgeLedgerForTest("paper_slot");
    const entry = ledger.find((row) => row.subject_id === "p1:project_folder");
    expect(entry).toMatchObject({ member_id: "ada", nudge_count: 1 });
    expect(entry?.last_nudged_at).toBeTruthy();
  });

  it("says what is already in, links the paper, and never repeats the edit link", async () => {
    const service = serviceWithDelivery();
    seed(service);
    unwrap(
      service.setPaperSlot({
        paperId: "p1",
        slot: "project_folder",
        input: { url: "https://docs.google.com/document/d/x" },
        memberId: "ada",
        privileged: false,
      }),
    );
    giveOverleaf(service, "overleaf_share", SHARE_URL);
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    const message = batches.find((batch) => batch.member_id === "ada")?.message ?? "";
    expect(message).toMatch(
      /\*Causal abstraction\* — <https:\/\/[^|]+\/my-work\/p1[^|]*\|open it in AdminBot>/u,
    );
    expect(message).toContain(
      "Thanks, already in: <https://docs.google.com/document/d/x|project folder>",
    );
    expect(message).toContain("Overleaf edit link");
    expect(message).not.toContain(SHARE_URL);
    expect(message).toContain("/time-availability|Time availability>");

    const sent = unwrap(await service.sendPaperSlotNudges("zhijing"));
    const outbound = JSON.stringify(sent.created[0]?.proposed_payload ?? {});
    expect(outbound).toContain("open it in AdminBot");
    expect(outbound).not.toContain(SHARE_URL);
    // The paper links replace the bare portal address the funnel appends to other nudges.
    expect(outbound).not.toMatch(/\\n\\nhttps:\/\/[^\s"]+"/u);
  });

  it("keeps its own cadence, so running twice does not nag", async () => {
    const service = serviceWithDelivery();
    seed(service);
    unwrap(await service.sendPaperSlotNudges("cron"));
    const second = unwrap(await service.sendPaperSlotNudges("cron"));
    expect(second.created).toHaveLength(0);
  });

  it("asks a person at most once a week, even about a gap that opened after the last message", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-01T09:00:00Z"));
      const service = serviceWithDelivery();
      seed(service);
      expect(unwrap(await service.sendPaperSlotNudges("cron")).created).toHaveLength(1);
      // Waiving the folder opens the next slot, which has never been asked about on its own clock.
      unwrap(
        service.waivePaperSlot({
          paperId: "p1",
          slot: "project_folder",
          reason: "predates AdminBot",
          memberId: "zhijing",
        }),
      );
      vi.setSystemTime(new Date("2026-10-05T09:00:00Z"));
      expect(unwrap(await service.sendPaperSlotNudges("cron")).created).toHaveLength(0);
      vi.setSystemTime(new Date("2026-10-08T10:00:00Z"));
      expect(unwrap(await service.sendPaperSlotNudges("cron")).created).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet on a paper whose evidence is all in", async () => {
    const service = serviceWithDelivery();
    seed(service);
    unwrap(
      service.waivePaperSlot({
        paperId: "p1",
        slot: "project_folder",
        reason: "predates AdminBot",
        memberId: "zhijing",
      }),
    );
    const result = unwrap(await service.sendPaperSlotNudges("cron"));
    // The waiver unblocked the next slot, so there is still exactly one thing to ask for -- and it
    // is the next one, not the waived one.
    expect(result.created).toHaveLength(1);
    expect(result.created[0]?.summary).toContain("Ada");
  });

  it("does not stamp a slot when nobody could be reached", async () => {
    // No connector handles the proposal, so nothing was delivered.
    const service = new AdminBotService();
    seed(service);
    unwrap(await service.sendPaperSlotNudges("cron"));
    expect(service.listNudgeLedgerForTest("paper_slot")).toEqual([]);
  });

  it("sends only to the people an admin picked out of the preview", async () => {
    const service = serviceWithDelivery();
    seed(service);
    // Ada owes the project folder; nobody else owes anything on this paper.
    const result = unwrap(await service.sendPaperSlotNudges("zhijing", { recipientIds: ["bob"] }));
    expect(result.created).toHaveLength(0);
    // Ada was not messaged, so her cadence is untouched and she is still due next time.
    expect(service.listNudgeLedgerForTest()).toEqual([]);
    const second = unwrap(await service.sendPaperSlotNudges("zhijing", { recipientIds: ["ada"] }));
    expect(second.created).toHaveLength(1);
  });

  it("says nothing at all when there are no papers", async () => {
    const service = serviceWithDelivery();
    const result = unwrap(await service.sendPaperSlotNudges("cron"));
    expect(result).toMatchObject({
      created: [],
      skipped: [],
      papers_considered: 0,
    });
  });
});

describe("attendance on the slot overview", () => {
  it("counts who is travelling, so the admin table needs one request rather than one per paper", () => {
    const service = new AdminBotService();
    service.upsertPaper({
      id: "p1",
      title: "Accepted paper",
      authors: ["Alice", "Bob"],
      current_step: "submission",
      venue_decision: "accept",
    });
    const attend = (name: string, attending: string) =>
      service.setConferenceAttendee({
        paperId: "p1",
        name,
        attending,
        actorId: "admin",
        privileged: true,
      });
    attend("Alice", "yes");
    attend("Bob", "no");
    attend("Carol", "unknown");

    const row = service.listPaperSlotOverview().payload?.papers.find((p) => p.paper_id === "p1");
    expect(row?.attendance).toEqual({ yes: 1, no: 1, unknown: 1, going: ["Alice"] });
  });

  it("reports zeroes rather than nothing when nobody has been asked", () => {
    // The field is always present so the console never has to distinguish "no attendees" from
    // "this service is too old to say".
    const service = new AdminBotService();
    service.upsertPaper({
      id: "p2",
      title: "Quiet",
      authors: ["Alice"],
      current_step: "submission",
    });
    const row = service.listPaperSlotOverview().payload?.papers.find((p) => p.paper_id === "p2");
    expect(row?.attendance).toEqual({ yes: 0, no: 0, unknown: 0, going: [] });
  });
});

describe("the conference roll-call", () => {
  /** An accepted paper with all four acceptance details, so the conference branch is open. */
  function acceptedService(): AdminBotService {
    const service = serviceWithDelivery();
    seed(service);
    unwrap(
      service.upsertPaper({
        id: "p1",
        title: "Causal abstraction",
        authors: ["Ada Lovelace", "Bob Coauthor"],
        current_step: "overleaf_writing",
        first_author_member_id: "ada",
        venue_decision: "accept",
        accepted_venue: "EMNLP",
        // A year still ahead: once the conference has been held there is no roll-call to take.
        accepted_year: new Date().getUTCFullYear() + 1,
        is_archival: true,
        presentation_type: "poster",
      }),
    );
    return service;
  }

  it("invites only confirmed linked attendees through audited proposals, across venues and years", async () => {
    const deliveries: Array<{ type: string; proposed_payload: unknown }> = [];
    const service = new AdminBotService(undefined, {
      executor: {
        execute: async (proposal) => {
          deliveries.push(proposal);
          return { handled: true };
        },
      },
    });
    seed(service);
    for (const [id, venue, year] of [
      ["p1", "EMNLP", 2026],
      ["p2", "ICLR 2027", 2027],
    ] as const) {
      unwrap(
        service.upsertPaper({
          id,
          title: id,
          authors: ["Ada Lovelace", "Bob Coauthor"],
          author_links: [
            { name: "Ada Lovelace", member_id: "ada" },
            { name: "Bob Coauthor", member_id: "bob" },
          ],
          current_step: "overleaf_writing",
          first_author_member_id: "ada",
          venue_decision: "accept",
          accepted_venue: venue,
          accepted_year: year,
          is_archival: true,
          presentation_type: "poster",
        }),
      );
      unwrap(
        service.setConferenceAttendee({
          paperId: id,
          name: "Ada Lovelace",
          memberId: "ada",
          attending: "yes",
          actorId: "ada",
          privileged: false,
        }),
      );
    }
    await vi.waitFor(() =>
      expect(deliveries.filter((entry) => entry.type === "slack.invite_to_channel")).toHaveLength(
        2,
      ),
    );
    const rosters = unwrap(service.listConferenceRosters()).conferences;
    for (const roster of rosters)
      expect(unwrap(await service.inviteConferenceAttendees(roster.key))).toMatchObject({
        invited: 1,
        skipped: 1,
        failed: 0,
      });
    expect(
      deliveries
        .filter((entry) => entry.type === "slack.invite_to_channel")
        .map((entry) => entry.proposed_payload),
    ).toEqual(
      expect.arrayContaining([
        { channel: "conf-iclr-2027", user_id: "U-ADA" },
        { channel: "conf-emnlp-2026", user_id: "U-ADA" },
      ]),
    );
    await service.inviteConferenceAttendees(rosters[0].key);
    expect(deliveries.filter((entry) => entry.type === "slack.invite_to_channel")).toHaveLength(2);
    expect((await service.inviteConferenceAttendees("missing:2026")).ok).toBe(false);
  });

  it("automatically invites when acceptance follows Going and keeps save failures separate", async () => {
    const deliveries: unknown[] = [];
    const service = new AdminBotService(undefined, {
      executor: {
        execute: async (proposal) => {
          deliveries.push(proposal.proposed_payload);
          throw new Error("Slack unavailable");
        },
      },
    });
    seed(service);
    const paper = unwrap(
      service.upsertPaper({
        id: "auto",
        title: "Synthetic",
        authors: ["Ada Lovelace"],
        author_links: [{ name: "Ada Lovelace", member_id: "ada" }],
        current_step: "overleaf_writing",
        first_author_member_id: "ada",
      }),
    );
    unwrap(
      service.setConferenceAttendee({
        paperId: paper.id,
        name: "Ada Lovelace",
        memberId: "ada",
        attending: "yes",
        actorId: "ada",
        privileged: false,
      }),
    );
    expect(deliveries).toHaveLength(0);
    const accepted = {
      ...paper,
      venue_decision: "accept" as const,
      accepted_venue: "EMNLP",
      accepted_year: 2026,
      is_archival: true,
      presentation_type: "poster" as const,
    };
    expect(service.upsertPaper(accepted).ok).toBe(true);
    await vi.waitFor(() =>
      expect(deliveries).toEqual([{ channel: "conf-emnlp-2026", user_id: "U-ADA" }]),
    );
    expect(service.upsertPaper(accepted).ok).toBe(true);
    unwrap(
      service.setConferenceAttendee({
        paperId: paper.id,
        name: "Ada Lovelace",
        memberId: "ada",
        attending: "no",
        actorId: "ada",
        privileged: false,
      }),
    );
    expect(deliveries).toHaveLength(1);
  });

  it("puts every author on the card before anybody has been added by hand", () => {
    const { attendees } = unwrap(acceptedService().listPaperSlots("p1"));
    expect(attendees.map((row) => [row.name, row.attending])).toEqual([
      ["Ada Lovelace", "unknown"],
      ["Bob Coauthor", "unknown"],
    ]);
  });

  it("leaves a paper alone until its acceptance details are in", () => {
    const service = serviceWithDelivery();
    seed(service);
    // Accepted, but the venue, year, archival flag and presentation type are all missing, so
    // nobody has been asked anything yet.
    unwrap(
      service.upsertPaper({
        id: "p1",
        title: "Causal abstraction",
        authors: ["Ada Lovelace", "Bob Coauthor"],
        current_step: "overleaf_writing",
        venue_decision: "accept",
      }),
    );
    expect(unwrap(service.listPaperSlots("p1")).attendees).toEqual([]);
  });

  it("chases the first author about every author nobody has answered for", () => {
    const { batches } = unwrap(acceptedService().collectPaperNudgeBatches());
    // The first author owns the answer for the whole paper, so one message names everybody.
    const ada = batches.find((batch) => batch.member_id === "ada");
    expect(ada?.message).toContain("Confirm whether Ada Lovelace is attending");
    expect(ada?.message).toContain("Confirm whether Bob Coauthor is attending");
    expect(batches.find((batch) => batch.member_id === "bob")?.message ?? "").not.toContain(
      "is attending",
    );
  });

  it("asks for the slides and poster of an upcoming conference, never of a past one", () => {
    const service = acceptedService();
    const missing = () =>
      unwrap(service.listPaperSlotOverview()).papers.find((row) => row.paper_id === "p1")!
        .missing_slots;
    expect(missing()).toEqual(expect.arrayContaining(["slides", "poster"]));
    unwrap(
      service.upsertPaper({
        ...unwrap(service.getPaper("p1")),
        accepted_year: new Date().getUTCFullYear() - 1,
      }),
    );
    expect(missing()).not.toContain("poster");
  });

  it("stops asking once the conference has been held", () => {
    const service = acceptedService();
    unwrap(
      service.upsertPaper({
        ...unwrap(service.getPaper("p1")),
        accepted_year: new Date().getUTCFullYear() - 1,
      }),
    );
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches.map((batch) => batch.message).join("\n")).not.toContain("is attending");
  });

  it("stops asking once the answer is recorded", () => {
    const service = acceptedService();
    for (const name of ["Ada Lovelace", "Bob Coauthor"]) {
      unwrap(
        service.setConferenceAttendee({
          paperId: "p1",
          name,
          attending: name === "Ada Lovelace" ? "yes" : "no",
          actorId: "ada",
          privileged: false,
        }),
      );
    }
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches.map((batch) => batch.message).join("\n")).not.toContain("is attending");
  });

  it("answers the roll-call when the name is typed rather than picked", () => {
    const service = acceptedService();
    // No member id, and a different casing: the add box only ever knows a name, and a second row
    // keyed by that name would leave the linked author unanswered forever.
    unwrap(
      service.setConferenceAttendee({
        paperId: "p1",
        name: "ada lovelace",
        attending: "yes",
        actorId: "ada",
        privileged: false,
      }),
    );
    const { attendees } = unwrap(service.listPaperSlots("p1"));
    expect(attendees.map((row) => [row.name, row.attending])).toEqual([
      ["Ada Lovelace", "yes"],
      ["Bob Coauthor", "unknown"],
    ]);
  });

  it("gathers everyone at one conference across every accepted paper", () => {
    const service = acceptedService();
    unwrap(
      service.upsertPaper({
        id: "p2",
        title: "Robustness bounds",
        authors: ["Ada Lovelace", "Jo Park"],
        current_step: "overleaf_writing",
        venue_decision: "accept",
        // A different spelling of the same conference, which the roster has to fold together.
        accepted_venue: "emnlp",
        accepted_year: new Date().getUTCFullYear() + 1,
        is_archival: true,
        presentation_type: "oral",
      }),
    );
    unwrap(
      service.setConferenceAttendee({
        paperId: "p1",
        name: "Ada Lovelace",
        attending: "yes",
        actorId: "ada",
        privileged: false,
      }),
    );
    const { conferences } = unwrap(service.listConferenceRosters());
    expect(conferences).toHaveLength(1);
    expect(conferences[0]).toMatchObject({
      label: `EMNLP ${new Date().getUTCFullYear() + 1}`,
      paper_count: 2,
      going_count: 1,
      unanswered_count: 2,
    });
    expect(conferences[0]?.people.map((person) => [person.name, person.attending])).toEqual([
      ["Ada Lovelace", "yes"],
      ["Bob Coauthor", "unknown"],
      ["Jo Park", "unknown"],
    ]);
  });

  it("holds the paper open while anybody is still unaccounted for", () => {
    const service = acceptedService();
    const row = () =>
      unwrap(service.listPaperSlotOverview()).papers.find((paper) => paper.paper_id === "p1");
    expect(row()?.attendance).toEqual({ yes: 0, no: 0, unknown: 2, going: [] });
    expect(row()?.cycle_closed).toBe(false);
  });
});

it("queues an author's feedback with reason and deadlines without publication approval", () => {
  const service = new AdminBotService();
  seed(service);
  // Relative to the clock: a cutoff months in the past is now refused as a likely wrong year.
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const input = {
    value_text: JSON.stringify({
      reason: "Check claims",
      url: "https://example.com/draft",
      soft_deadline: inDays(1),
      hard_deadline: inDays(2),
    }),
  };
  expect(
    service.setPaperSlot({
      paperId: "p1",
      slot: "feedback_arr",
      input,
      memberId: "stranger",
      privileged: false,
    }),
  ).toMatchObject({ ok: false, status: 403 });
  unwrap(
    service.setPaperSlot({
      paperId: "p1",
      slot: "feedback_arr",
      input,
      memberId: "ada",
      privileged: false,
    }),
  );
  expect(unwrap(service.listPiReviewQueue()).papers[0].feedback?.reason).toBe("Check claims");
  expect(
    unwrap(service.listPaperSlots("p1", { memberId: "stranger" })).slots.find(
      (row) => row.slot === "feedback_arr",
    )?.value_text,
  ).toBeUndefined();
  expect(
    unwrap(service.listPaperSlots("p1", { memberId: "ada" })).slots.find(
      (row) => row.slot === "feedback_arr",
    )?.value_text,
  ).toContain("Check claims");
  unwrap(
    service.setPaperSlot({
      paperId: "p1",
      slot: "feedback_arr",
      input: { value_text: "" },
      memberId: "ada",
      privileged: false,
    }),
  );
  expect(unwrap(service.listPiReviewQueue()).papers).toHaveLength(0);
});

describe("roster reads on the all-paper sweeps", () => {
  // Every roster read parses every member's whole payload (avatars included), so a sweep that
  // re-reads it per paper costs seconds on the real lab and blocks the synchronous store meanwhile.
  it("reads the roster once per sweep, not once per paper", async () => {
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store);
    seed(service);
    for (const id of ["p2", "p3", "p4"]) {
      unwrap(
        service.upsertPaper({
          id,
          title: `Paper ${id}`,
          authors: ["Ada Lovelace", "Bob Coauthor"],
          current_step: "overleaf_writing",
        }),
      );
    }
    const reads = vi.spyOn(store, "listLabMembers");
    for (const sweep of [
      () => service.listPaperSlotOverview(),
      () => service.collectPaperNudgeBatches(),
      () => service.collectWeeklyUpdateGaps(),
    ]) {
      reads.mockClear();
      unwrap(sweep());
      expect(reads.mock.calls.length).toBeLessThanOrEqual(1);
    }
  });
});

describe("PI review completion authorization", () => {
  it("lets only the configured PI complete feedback or approve publication", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(service.updateSettings({ head_professor_member_id: "ada" }));
    const input = {
      value_text: JSON.stringify({
        reason: "Review please",
        url: "https://overleaf.com/project/test",
        reviewed: true,
        review_note: "Looks ready",
      }),
    };
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "feedback_arxiv",
        input,
        memberId: "bob",
        privileged: true,
      }).status,
    ).toBe(403);
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "pi_approval",
        input: { done: true },
        memberId: "bob",
        privileged: true,
      }).status,
    ).toBe(403);
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "feedback_arxiv",
        input,
        memberId: "ada",
        privileged: true,
      }).ok,
    ).toBe(true);
    expect(unwrap(service.listPiReviewQueue()).papers).toEqual([]);
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "pi_approval",
        input: { done: true },
        memberId: "ada",
        privileged: true,
      }).ok,
    ).toBe(true);
  });

  it("lets a writer the route vouches for as a PI approver approve publication, and nobody else", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(service.updateSettings({ head_professor_member_id: "ada" }));
    const approve = (memberId: string, piApprover?: boolean) =>
      service.setPaperSlot({
        paperId: "p1",
        slot: "pi_approval",
        input: { done: true },
        memberId,
        privileged: true,
        ...(piApprover === undefined ? {} : { piApprover }),
      });
    expect(approve("carol").status).toBe(403);
    expect(approve("carol", false).status).toBe(403);
    expect(approve("bob", true).ok).toBe(true);
  });
});

it("keeps resubmission feedback visible after rejection without reopening publication approval", () => {
  const service = new AdminBotService();
  seed(service);
  unwrap(service.updateSettings({ head_professor_member_id: "ada" }));
  unwrap(
    service.upsertPaper({
      id: "p1",
      title: "Causal abstraction",
      authors: ["Ada Lovelace", "Bob Coauthor"],
      current_step: "overleaf_writing",
      first_author_member_id: "ada",
      venue_decision: "reject",
    }),
  );
  for (const slot of ["authors_ack", "drive_pdf_arxiv"] as const) {
    unwrap(
      service.setPaperSlot({
        paperId: "p1",
        slot,
        input: { done: true },
        memberId: "ada",
        privileged: true,
      }),
    );
  }
  const feedback = {
    reason: "Review the revised submission",
    url: "https://example.test/revision",
    soft_deadline: "2026-10-09T12:00:00.000Z",
    hard_deadline: "2026-10-12T12:00:00.000Z",
  };
  unwrap(
    service.setPaperSlot({
      paperId: "p1",
      slot: "feedback_arr",
      input: { value_text: JSON.stringify(feedback) },
      memberId: "ada",
      privileged: false,
    }),
  );
  const queue = unwrap(service.listPiReviewQueue()).papers;
  expect(queue).toHaveLength(1);
  expect(queue[0]).toMatchObject({
    paper_id: "p1",
    feedback: { ...feedback, slot: "feedback_arr" },
  });
  unwrap(
    service.setPaperSlot({
      paperId: "p1",
      slot: "feedback_arr",
      input: { value_text: JSON.stringify({ ...feedback, reviewed: true }) },
      memberId: "ada",
      privileged: true,
    }),
  );
  expect(unwrap(service.listPiReviewQueue()).papers).toEqual([]);
});

describe("impact statements", () => {
  const statement = {
    risk: "Disguised harmful requests get answered.",
    intervention: "A refusal probe flags the disguise.",
    users: "Release reviewers would gate on it.",
  };

  /** A synthetic safety-looking paper, a PI named in settings, and Ada as first author. */
  function safetyService(): AdminBotService {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertLabMember({
        id: "pi",
        name: "Head Professor",
        privilege_level: "admin",
      } as never),
    );
    unwrap(service.updateSettings({ head_professor_member_id: "pi" }));
    unwrap(
      service.upsertPaper({
        id: "p1",
        title: "Jailbreak probes for chat models",
        authors: ["Ada Lovelace", "Bob Coauthor"],
        current_step: "overleaf_writing",
        first_author_member_id: "ada",
      }),
    );
    return service;
  }

  function write(
    service: AdminBotService,
    memberId: string,
    value: Record<string, unknown>,
    privileged = memberId === "pi",
  ) {
    return service.setPaperSlot({
      paperId: "p1",
      slot: "impact_statement",
      input: { value_text: JSON.stringify(value) },
      memberId,
      privileged,
    });
  }

  function approve(service: AdminBotService) {
    return service.setPaperSlot({
      paperId: "p1",
      slot: "pi_approval",
      input: { done: true },
      memberId: "pi",
      privileged: true,
    });
  }

  it("holds publication approval with a 409 until a required statement is written", () => {
    const service = safetyService();
    expect(approve(service)).toMatchObject({ ok: false, status: 409 });
    unwrap(write(service, "ada", { risk: statement.risk }));
    expect(approve(service)).toMatchObject({ ok: false, status: 409 });
    unwrap(write(service, "ada", statement));
    expect(approve(service).ok).toBe(true);
  });

  it("never holds approval on a paper the check calls unrelated", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(service.updateSettings({ head_professor_member_id: "ada" }));
    expect(
      service.setPaperSlot({
        paperId: "p1",
        slot: "pi_approval",
        input: { done: true },
        memberId: "ada",
        privileged: true,
      }).ok,
    ).toBe(true);
  });

  it("stores a draft as invalid with what is still needed, and a full one as provided", () => {
    const service = safetyService();
    const draft = unwrap(write(service, "ada", { risk: statement.risk })).slot;
    expect(draft.status).toBe("invalid");
    expect(draft.invalid_reason).toMatch(/Still needed/);
    expect(unwrap(write(service, "ada", statement)).slot.status).toBe("provided");
  });

  it("puts a written, unreviewed statement first in the PI queue at high priority", () => {
    const service = safetyService();
    unwrap(write(service, "ada", statement));
    const [first] = unwrap(service.listPiReviewQueue()).papers;
    expect(first).toMatchObject({
      paper_id: "p1",
      priority: "high",
      impact: { verdict: "related", source: "classifier", reasons: ["jailbreak"] },
    });
  });

  it("lets only the head professor review it, and drops it from the queue once reviewed", () => {
    const service = safetyService();
    unwrap(write(service, "ada", statement));
    expect(write(service, "ada", { ...statement, reviewed: true }).status).toBe(403);
    expect(write(service, "bob", { ...statement, reviewed: true }, true).status).toBe(403);
    unwrap(write(service, "pi", { ...statement, reviewed: true, review_note: "Clear." }));
    expect(unwrap(service.listPiReviewQueue()).papers.some((row) => row.priority)).toBe(false);
    // An author editing the argument sends it back for another read.
    unwrap(write(service, "ada", { ...statement, users: "Auditors." }));
    expect(unwrap(service.listPiReviewQueue()).papers[0]?.priority).toBe("high");
  });

  it("lets an admin correct the classification, which lifts the requirement", () => {
    const service = safetyService();
    expect(write(service, "ada", { safety: { verdict: "unrelated" } }).status).toBe(403);
    unwrap(write(service, "pi", { safety: { verdict: "unrelated", reason: "Not about models" } }));
    expect(approve(service).ok).toBe(true);
  });

  it("hides the statement text from readers who do not own the paper", () => {
    const service = safetyService();
    unwrap(write(service, "ada", statement));
    const row = (viewer?: { memberId: string; isAdmin: boolean }) =>
      unwrap(service.listPaperSlots("p1", viewer)).slots.find(
        (slot) => slot.slot === "impact_statement",
      );
    expect(row({ memberId: "ada", isAdmin: false })?.value_text).toContain("refusal probe");
    expect(row({ memberId: "stranger", isAdmin: false })?.value_text).toBeUndefined();
  });
});

describe("one message per person for every empty slot", () => {
  // Synthetic links only: the point is that whatever the deployment configures is what travels.
  const talkMaterials = {
    default_topic: "causality",
    topics: {
      causality: {
        label: "causality",
        mega_deck_url: "https://slides.example.test/causality-deck",
        quickpointers_url: "https://docs.example.test/causality-pointers",
      },
    },
  };

  function submitted(service: AdminBotService): void {
    // What the OpenReview sync leaves behind: the submission and its id, nothing before them.
    for (const [slot, input] of [
      ["submission", { url: "https://openreview.net/forum?id=SYNTHETIC01" }],
      ["submission_id", { value_text: "SYNTHETIC01" }],
    ] as const) {
      unwrap(
        service.setPaperSlot({ paperId: "p1", slot, input, memberId: "ada", privileged: true }),
      );
    }
    // Already announced: the drafts would otherwise take the message's other places, and these
    // tests are about the talk.
    for (const [slot, url] of [
      ["x_post", "https://x.com/lab/status/1"],
      ["linkedin_post", "https://www.linkedin.com/feed/update/urn:li:activity:1"],
    ] as const) {
      unwrap(
        service.setPaperSlot({
          paperId: "p1",
          slot,
          input: { url },
          memberId: "ada",
          privileged: true,
        }),
      );
    }
  }

  function withClock<T>(iso: string, run: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
    return run().finally(() => vi.useRealTimers());
  }

  it("puts the slides, the talk materials and the availability gap into one message", () =>
    withClock("2026-10-01T09:00:00Z", async () => {
      const service = new AdminBotService(undefined, {
        talkMaterials,
        executor: { execute: async (p) => ({ handled: p.type === "member_nudge.send" }) },
      });
      seed(service);
      submitted(service);
      const { batches } = unwrap(service.collectPaperNudgeBatches());
      const ada = batches.filter((batch) => batch.member_id === "ada");
      expect(ada).toHaveLength(1);
      const message = ada[0]?.message ?? "";
      expect(message).toContain("Talk slides");
      expect(message).toContain("https://slides.example.test/causality-deck");
      expect(message).toContain("never delete");
      expect(message).toContain("https://docs.example.test/causality-pointers");
      expect(message).toContain("time availability");
      // Already proven by the submission, so not asked for again.
      expect(message).not.toContain("Paper PDF compiles cleanly");
      // The availability group is not a paper.
      expect(ada[0]?.paper_titles).toEqual(["Causal abstraction"]);
      expect(ada[0]?.item_count).toBeGreaterThanOrEqual(4);

      const sent = unwrap(await service.sendPaperSlotNudges("cron"));
      expect(sent.created.filter((p) => p.summary?.includes("Ada"))).toHaveLength(1);
    }));

  it("says Quick Pointers once, while the slides chase keeps naming the deck", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-01T09:00:00Z"));
      const service = new AdminBotService(undefined, {
        talkMaterials,
        executor: { execute: async (p) => ({ handled: p.type === "member_nudge.send" }) },
      });
      seed(service);
      submitted(service);
      unwrap(await service.sendPaperSlotNudges("cron"));
      vi.setSystemTime(new Date("2026-10-09T09:00:00Z"));
      const { batches } = unwrap(service.collectPaperNudgeBatches());
      const message = batches.find((batch) => batch.member_id === "ada")?.message ?? "";
      expect(message).toContain("Talk slides");
      // The weekly slides chase still names the deck; the once-only Quick Pointers line does not
      // come back.
      expect(message).toContain("causality mega deck");
      expect(message).not.toContain("Add this paper to the lab's");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the paper card the first author's deck and the Quick Pointers doc", () => {
    const service = new AdminBotService(undefined, { talkMaterials });
    seed(service);
    expect(unwrap(service.listPaperSlots("p1")).talk_materials).toMatchObject({
      topic_label: "causality",
      mega_deck_url: "https://slides.example.test/causality-deck",
      quickpointers_url: "https://docs.example.test/causality-pointers",
    });
    // No config: no deck to name, so the card links the lab's Quick Pointers doc for both.
    const bare = new AdminBotService();
    seed(bare);
    const view = unwrap(bare.listPaperSlots("p1")).talk_materials;
    expect(view.mega_deck_url).toBeUndefined();
    expect(view.decks_index_url).toBe(view.quickpointers_url);
  });

  it("does not ask about availability a member has already filled in", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada Lovelace",
        privilege_level: "member",
        slack_user_id: "U-ADA",
        availability: [{ start: "2026-01-01", end: "2099-12-31", hours_per_week: 20 }],
      } as never),
    );
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    const ada = batches.find((batch) => batch.member_id === "ada");
    expect(ada?.item_count).toBe(1);
    expect(ada?.message).not.toContain("time availability");
  });

  it("treats availability that has already ended as empty", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada Lovelace",
        privilege_level: "member",
        slack_user_id: "U-ADA",
        availability: [{ start: "2020-01-01", end: "2020-06-30", hours_per_week: 20 }],
      } as never),
    );
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches.find((batch) => batch.member_id === "ada")?.message).toContain(
      "time availability",
    );
  });

  it("never starts a message just for availability", () => {
    const service = new AdminBotService();
    seed(service);
    // Bob owes nothing on the paper and has no availability on file: he is not messaged.
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches.map((batch) => batch.member_id)).toEqual(["ada"]);
  });

  it("does not ask a collaborator for a term plan", () => {
    const service = new AdminBotService();
    seed(service);
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada Lovelace",
        privilege_level: "external_collaborator",
        slack_user_id: "U-ADA",
      } as never),
    );
    const { batches } = unwrap(service.collectPaperNudgeBatches());
    expect(batches.find((batch) => batch.member_id === "ada")?.message).not.toContain(
      "time availability",
    );
  });
});
