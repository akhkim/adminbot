// The slot rules, tested without a store: what a write means, what shape a value must have, and
// which slots the nudge sweep would actually chase.
import { describe, expect, it } from "vitest";
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import { ADMINBOT_LAB_OVERLEAF_HOST, ADMINBOT_OVERLEAF_URL_ENV } from "../../contracts/overleaf.js";
import type { AdminBotSocialDraftRecord } from "../../contracts/paper-cycle.js";
import {
  ADMINBOT_QUICK_POINTERS_DOC_URL,
  adminBotPaperSlotRegistry,
  adminBotPaperSlots,
  adminBotRetiredPaperSlots,
  isAdminBotPaperAcceptanceUnblocked,
  validateAdminBotPaperSecret,
  validateAdminBotPaperSlotUrl,
  type AdminBotPaperSlot,
  type AdminBotPaperSlotRecord,
} from "../../contracts/paper-slots.js";
import {
  actionablePaperSlots,
  applyPaperSlotWrite,
  blankPaperSlot,
  boundSnooze,
  buildNudgeMessage,
  draftConsentState,
  isConferenceBranchOpen,
  isCycleClosed,
  isNudgeDue,
  isPaperClosed,
  isPaperDormant,
  missingAcceptanceDetails,
  paperNudgeUrl,
  paperSlotProgress,
  paperSlotsAlreadyIn,
  paperSlotRows,
  redactPaperSlots,
  resolveConsentAudience,
  waivePaperSlot,
} from "./paper-slots.js";

const NOW = new Date("2026-08-20T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function paper(overrides: Partial<AdminBotPaperRecord> = {}): AdminBotPaperRecord {
  return {
    id: "p1",
    title: "Causal abstraction",
    authors: ["Ada Lovelace"],
    current_step: "overleaf_writing",
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function provided(slot: AdminBotPaperSlot): AdminBotPaperSlotRecord {
  return { paper_id: "p1", slot, status: "provided" };
}

function write(slot: AdminBotPaperSlot, input: Parameters<typeof applyPaperSlotWrite>[0]["input"]) {
  return applyPaperSlotWrite({
    existing: blankPaperSlot("p1", slot),
    input,
    memberId: "ada",
    now: NOW,
  });
}

/** Everything up to and including a slot, so a test can start partway down the pipeline. */
function upTo(last: AdminBotPaperSlot): AdminBotPaperSlotRecord[] {
  const out: AdminBotPaperSlot[] = [];
  const walk = (slot: AdminBotPaperSlot) => {
    for (const up of adminBotPaperSlotRegistry[slot].upstream) {
      walk(up);
    }
    if (!out.includes(slot)) {
      out.push(slot);
    }
  };
  walk(last);
  return out.map(provided);
}

describe("the registry", () => {
  it("declares every slot, so a read can never meet one it has no rules for", () => {
    expect(adminBotPaperSlots).toHaveLength(28);
    for (const slot of [...adminBotPaperSlots, ...adminBotRetiredPaperSlots]) {
      expect(adminBotPaperSlotRegistry[slot]).toBeDefined();
    }
  });

  it("only names upstream slots that exist, and never itself", () => {
    for (const slot of adminBotPaperSlots) {
      for (const upstream of adminBotPaperSlotRegistry[slot].upstream) {
        expect(adminBotPaperSlots).toContain(upstream);
      }
      expect(adminBotPaperSlotRegistry[slot].upstream).not.toContain(slot);
    }
  });

  it("has no upstream cycle, which would stall the walk on a paper forever", () => {
    for (const slot of adminBotPaperSlots) {
      const seen = new Set<AdminBotPaperSlot>();
      const queue = [...adminBotPaperSlotRegistry[slot].upstream];
      while (queue.length > 0) {
        const current = queue.shift() as AdminBotPaperSlot;
        expect(current).not.toBe(slot);
        if (seen.has(current)) {
          continue;
        }
        seen.add(current);
        queue.push(...adminBotPaperSlotRegistry[current].upstream);
      }
    }
  });

  it("only puts url rules on link slots", () => {
    for (const slot of adminBotPaperSlots) {
      const definition = adminBotPaperSlotRegistry[slot];
      if (definition.kind === "link") {
        continue;
      }
      expect(definition.urlHosts).toBeUndefined();
      expect(definition.urlPath).toBeUndefined();
      expect(definition.urlPathPattern).toBeUndefined();
    }
  });

  it("keeps the read-only Overleaf link advisory, so a project that only has an edit link is not stuck", () => {
    // Both Overleaf slots gate the same step. If both were required, every project that
    // circulates only the edit link would sit on an open checklist item forever.
    expect(adminBotPaperSlotRegistry.overleaf_share.required).toBe(true);
    expect(adminBotPaperSlotRegistry.overleaf_view.required).toBe(false);
  });

  it("makes the share edit link the Overleaf node's required half, with the read-only one under it", () => {
    expect(adminBotPaperSlotRegistry.overleaf_share.gates).toBe("submission");
    expect(adminBotPaperSlotRegistry.overleaf_share.groupLabel).toBe("Overleaf");
    expect(adminBotPaperSlotRegistry.overleaf_view.subOf).toBe("overleaf_share");
    expect(adminBotPaperSlotRegistry.papermentor_review.upstream).toEqual(["overleaf_share"]);
  });

  it("retires the project link: still readable, but nothing collects, gates on or draws it", () => {
    expect(adminBotRetiredPaperSlots).toEqual(["overleaf_edit"]);
    expect(adminBotPaperSlots as readonly string[]).not.toContain("overleaf_edit");
    const retired = adminBotPaperSlotRegistry.overleaf_edit;
    expect(retired.required).toBe(false);
    expect(retired.gates).toBeNull();
    for (const slot of adminBotPaperSlots) {
      expect(adminBotPaperSlotRegistry[slot].upstream).not.toContain("overleaf_edit");
      expect(adminBotPaperSlotRegistry[slot].subOf).not.toBe("overleaf_edit");
    }
  });

  it("no longer carries the slots the revision removed", () => {
    expect(adminBotPaperSlots as readonly string[]).not.toContain("drive_pdf_submitted");
    expect(adminBotPaperSlots as readonly string[]).not.toContain("shared_folder");
    expect(adminBotPaperSlots as readonly string[]).not.toContain("brainstorm_doc");
  });
});

describe("paperSlotRows", () => {
  it("returns every slot, blanks included -- the card is a checklist, not a list of answers", () => {
    const rows = paperSlotRows("p1", [provided("overleaf_share")]);
    expect(rows).toHaveLength(28);
    expect(rows.find((row) => row.slot === "overleaf_share")?.status).toBe("provided");
    expect(rows.find((row) => row.slot === "arxiv")?.status).toBe("missing");
  });

  it("leaves a stored project-link row out of the card, now the slot is retired", () => {
    const rows = paperSlotRows("p1", [provided("overleaf_edit")]);
    expect(rows.map((row) => row.slot)).not.toContain("overleaf_edit");
  });

  it("reads the social gates off the drafts rather than off their own rows", () => {
    const draft: AdminBotSocialDraftRecord = {
      id: "d1",
      paper_id: "p1",
      platform: "x",
      body: "hello",
      generated_at: NOW.toISOString(),
      status: "approved",
    };
    const rows = paperSlotRows("p1", [], [draft]);
    expect(rows.find((row) => row.slot === "x_draft")?.status).toBe("provided");
    expect(rows.find((row) => row.slot === "linkedin_draft")?.status).toBe("missing");
  });

  it("does not let a superseded draft keep the gate open", () => {
    const superseded: AdminBotSocialDraftRecord = {
      id: "d1",
      paper_id: "p1",
      platform: "x",
      body: "old",
      generated_at: NOW.toISOString(),
      status: "superseded",
    };
    expect(
      paperSlotRows("p1", [], [superseded]).find((row) => row.slot === "x_draft")?.status,
    ).toBe("missing");
  });

  it("lets a waiver beat the derived value, or an admin override would be silently undone", () => {
    const waived: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "x_draft",
      status: "waived",
      waived_reason: "no social push for this one",
    };
    expect(paperSlotRows("p1", [waived], []).find((row) => row.slot === "x_draft")?.status).toBe(
      "waived",
    );
  });
});

describe("value validation", () => {
  it("accepts the real thing", () => {
    expect(
      validateAdminBotPaperSlotUrl("overleaf_edit", "https://www.overleaf.com/project/64ab"),
    ).toEqual({ ok: true });
    expect(validateAdminBotPaperSlotUrl("arxiv", "https://arxiv.org/abs/2601.00001")).toEqual({
      ok: true,
    });
  });

  it("separates the two Overleaf links by path, since that is what makes them different", () => {
    expect(
      validateAdminBotPaperSlotUrl("overleaf_view", "https://www.overleaf.com/project/64ab"),
    ).toMatchObject({ ok: false });
    expect(
      validateAdminBotPaperSlotUrl("overleaf_view", "https://www.overleaf.com/read/abcdef"),
    ).toEqual({ ok: true });
  });

  it("takes an Overleaf share link, whose token is the whole path", () => {
    expect(
      validateAdminBotPaperSlotUrl(
        "overleaf_share",
        "https://www.overleaf.com/1234567890abcdefghijkl#a1b2c3",
      ),
    ).toEqual({ ok: true });
    // The fragment is a client-side anchor Overleaf never sees, so a link without one is the
    // same link and must not be refused.
    expect(
      validateAdminBotPaperSlotUrl(
        "overleaf_share",
        "https://www.overleaf.com/1234567890abcdefghijkl",
      ),
    ).toEqual({ ok: true });
  });

  it("requires the complete access fragment for project-based Overleaf share links", () => {
    const base = `https://www.overleaf.com/project/${"a".repeat(24)}/share`;
    const token = "b".repeat(48);
    const link = `${base}#${token}`;
    expect(validateAdminBotPaperSlotUrl("overleaf_share", link)).toEqual({ ok: true });
    expect(validateAdminBotPaperSlotUrl("overleaf_view", link).ok).toBe(false);
    for (const wrong of [
      base,
      `${base}#short`,
      `${base}#${token}a`,
      `${base}?token=${token}`,
      link.replace("https:", "http:"),
      link.replace("www.overleaf.com", "example.org"),
      link.replace("a".repeat(24), "invalid"),
      link.replace("/share", "/share/other"),
    ]) {
      expect(validateAdminBotPaperSlotUrl("overleaf_share", wrong).ok).toBe(false);
    }
  });

  it("rejects plain project addresses and read-only links in the edit field", () => {
    for (const wrong of [
      "https://www.overleaf.com/project/6a03485faf2be710dce38b2f",
      "https://www.overleaf.com/read/xzqvbnmklpqr",
    ]) {
      expect(validateAdminBotPaperSlotUrl("overleaf_share", wrong)).toMatchObject({ ok: false });
    }
    expect(
      validateAdminBotPaperSlotUrl(
        "overleaf_edit",
        "https://www.overleaf.com/1234567890abcdefghijkl",
      ),
    ).toMatchObject({ ok: false });
    expect(
      validateAdminBotPaperSlotUrl(
        "overleaf_view",
        "https://www.overleaf.com/1234567890abcdefghijkl",
      ),
    ).toMatchObject({ ok: false });
  });

  it("takes a project on the lab's own Overleaf, which is where PaperMentor can read it", () => {
    expect(
      validateAdminBotPaperSlotUrl(
        "overleaf_edit",
        `https://${ADMINBOT_LAB_OVERLEAF_HOST}/project/65f2a1c9d4e3b7a801f6`,
      ),
    ).toEqual({ ok: true });
    expect(
      validateAdminBotPaperSlotUrl(
        "overleaf_view",
        `https://${ADMINBOT_LAB_OVERLEAF_HOST}/read/xzqvbnmklpqr`,
      ),
    ).toEqual({ ok: true });
  });

  it("takes the instance a deployment configured, on top of the two it ships with", () => {
    const env = { [ADMINBOT_OVERLEAF_URL_ENV]: "https://tex.example.edu" };
    expect(
      validateAdminBotPaperSlotUrl("overleaf_edit", "https://tex.example.edu/project/64ab", {
        env,
      }),
    ).toEqual({ ok: true });
    // The share link is required now, so it has to be satisfiable on a moved instance too.
    expect(
      validateAdminBotPaperSlotUrl("overleaf_share", "https://tex.example.edu/1234567890abcdef", {
        env,
      }),
    ).toEqual({ ok: true });
    // Still not anywhere at all: the configured host is an addition, not a way to turn the check off.
    expect(
      validateAdminBotPaperSlotUrl("overleaf_edit", "https://evil.example/project/64ab", { env }),
    ).toMatchObject({ ok: false });
  });

  it("takes a Drive folder as well as a doc for the project folder", () => {
    expect(
      validateAdminBotPaperSlotUrl("project_folder", "https://docs.google.com/document/d/xyz"),
    ).toEqual({ ok: true });
    expect(
      validateAdminBotPaperSlotUrl("project_folder", "https://drive.google.com/drive/folders/xyz"),
    ).toEqual({ ok: true });
    expect(
      validateAdminBotPaperSlotUrl("project_folder", "https://drive.google.com/file/d/xyz"),
    ).toMatchObject({ ok: false });
  });

  it("refuses http, so a stored link is never a downgrade", () => {
    expect(validateAdminBotPaperSlotUrl("arxiv", "http://arxiv.org/abs/1")).toEqual({
      ok: false,
      reason: "the link must start with https://",
    });
  });

  it("takes a subdomain of an allowed host, since that is the URL people actually copy", () => {
    expect(validateAdminBotPaperSlotUrl("x_post", "https://www.x.com/lab/status/1")).toEqual({
      ok: true,
    });
  });

  it("holds the arXiv password to six mixed characters", () => {
    expect(validateAdminBotPaperSecret("a1b2c3")).toEqual({ ok: true });
    expect(validateAdminBotPaperSecret("abcdef")).toMatchObject({ ok: false });
    expect(validateAdminBotPaperSecret("123456")).toMatchObject({ ok: false });
    expect(validateAdminBotPaperSecret("a1b2c")).toMatchObject({ ok: false });
    expect(validateAdminBotPaperSecret("a1b2c3d")).toMatchObject({ ok: false });
  });
});

describe("applyPaperSlotWrite", () => {
  it("derives provided from the value, so nothing can declare itself done", () => {
    const result = write("project_folder", { url: "https://docs.google.com/document/d/x" });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.record.status).toBe("provided");
    expect(result.record.provided_by_member_id).toBe("ada");
  });

  it("keeps a malformed link and marks it invalid rather than throwing it away", () => {
    const result = write("arxiv", { url: "https://arxiv.org/pdf/2601.00001" });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.record.status).toBe("invalid");
    expect(result.record.url).toBe("https://arxiv.org/pdf/2601.00001");
    expect(result.record.invalid_reason).toContain("/abs/");
  });

  it("refuses a bad credential instead of storing it, unlike every other kind", () => {
    // The usual kindness -- keep what they typed so they can see it -- is the wrong call for a
    // password: a mistyped one is still a password somebody uses, and it would sit in a row every
    // author of the paper can read.
    const result = write("arxiv_paper_password", { value_text: "abcdef" });
    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.error).toContain("letters and digits");
  });

  it("takes an enum state with its free-text note", () => {
    const result = write("poster_physical", { value_text: "printed", value_note: "in the lab" });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.record).toMatchObject({
      status: "provided",
      value_text: "printed",
      value_note: "in the lab",
    });
  });

  it("refuses an enum value that is not one of the states", () => {
    expect(write("poster_physical", { value_text: "laminated" })).toMatchObject({ ok: false });
  });

  it("refuses a direct write to a derived slot", () => {
    // The drafts table is the source of truth for these two; a second writable copy would be free
    // to disagree with it.
    expect(write("x_draft", { done: true })).toMatchObject({ ok: false });
  });

  it("refuses to overwrite a waived slot, so an autosave cannot undo an admin override", () => {
    const existing: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "poster",
      status: "waived",
    };
    expect(
      applyPaperSlotWrite({
        existing,
        input: { url: "https://example.com/p.pdf" },
        memberId: "ada",
        now: NOW,
      }),
    ).toMatchObject({ ok: false });
  });
});

describe("redactPaperSlots", () => {
  it("drops the credential for a reader who is not entitled, rather than blanking it", () => {
    const rows: AdminBotPaperSlotRecord[] = [
      { paper_id: "p1", slot: "arxiv_paper_password", status: "provided", value_text: "a1b2c3" },
    ];
    const [redacted] = redactPaperSlots(rows, false);
    // Blanking would still tell the reader whether a password exists, which is itself a
    // disclosure about the paper's state.
    expect(redacted).not.toHaveProperty("value_text");
    expect(redacted?.status).toBe("provided");
    expect(redactPaperSlots(rows, true)[0]?.value_text).toBe("a1b2c3");
  });
});

describe("actionablePaperSlots", () => {
  it("asks only for what is unblocked", () => {
    expect(actionablePaperSlots(paper(), [], NOW).map((item) => item.slot)).toEqual([
      "project_folder",
    ]);
  });

  it("skips the advisory read-only Overleaf link and goes straight to the edit one", () => {
    expect(
      actionablePaperSlots(paper(), [provided("project_folder")], NOW).map((item) => item.slot),
    ).toEqual(["overleaf_share"]);
  });

  it("counts a waiver as settled, so an override really does unblock what came after it", () => {
    const waived: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "project_folder",
      status: "waived",
      waived_reason: "predates AdminBot",
    };
    expect(actionablePaperSlots(paper(), [waived], NOW).map((item) => item.slot)).toEqual([
      "overleaf_share",
    ]);
  });

  it("never chases the retired project link, even on a paper that still has a row for it", () => {
    const open = actionablePaperSlots(
      paper(),
      [provided("project_folder"), { paper_id: "p1", slot: "overleaf_edit", status: "invalid" }],
      NOW,
    ).map((item) => item.slot);
    expect(open).not.toContain("overleaf_edit");
  });

  it("chases an invalid link -- it is answered but unusable, which is not done", () => {
    const invalid: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "project_folder",
      status: "invalid",
      invalid_reason: "that is not a URL",
    };
    expect(actionablePaperSlots(paper(), [invalid], NOW).map((item) => item.slot)).toEqual([
      "project_folder",
    ]);
  });

  it("never chases an advisory slot, which blocks nothing", () => {
    const open = actionablePaperSlots(paper(), upTo("poster"), NOW).map((item) => item.slot);
    expect(open).not.toContain("poster_physical");
    expect(open).not.toContain("backend_sheet");
    expect(open).not.toContain("overleaf_view");
  });

  it("asks for both social drafts as soon as the PDF is ready, without waiting for arXiv", () => {
    const open = actionablePaperSlots(paper(), upTo("pdf_ready"), NOW).map((item) => item.slot);
    expect(open).toContain("x_draft");
    expect(open).toContain("linkedin_draft");
  });

  it("asks for them on a recorded submission even with 'PDF compiles' unticked", () => {
    const open = actionablePaperSlots(paper(), [provided("submission")], NOW);
    expect(open.map((item) => item.slot)).toContain("x_draft");
  });

  // A paper under double-blind review must not be announced, so a nudge must not suggest it.
  it("does not ask anyone to publish the posts before the paper is public", () => {
    const final = [...upTo("pdf_ready"), ...upTo("social_final")];
    const slots = (rows: AdminBotPaperSlotRecord[]) =>
      actionablePaperSlots(paper(), rows, NOW).map((item) => item.slot);
    expect(slots(final)).not.toContain("x_post");
    expect(slots(final)).not.toContain("linkedin_post");
    expect(slots([...final, provided("arxiv")])).toContain("x_post");
  });

  // PaperMentor runs on an uploaded zip now, not inside the lab's Overleaf, so the chase points at
  // the tab rather than at a panel in the project.
  it("sends the PaperMentor review to the upload tab", () => {
    const open = actionablePaperSlots(paper(), upTo("overleaf_share"), NOW);
    const review = open.find((item) => item.slot === "papermentor_review");
    expect(review?.detail).toBe(
      "download the project's source zip from Overleaf and upload it in AdminBot's PaperMentor tab",
    );
    expect(open.map((item) => item.slot)).not.toContain("fixes_merged");
  });

  it("leaves a ticked PaperMentor review closed, however long ago it was ticked", () => {
    const ticked = {
      ...provided("papermentor_review"),
      provided_at: "2020-01-01T00:00:00.000Z",
    };
    const open = actionablePaperSlots(paper(), [...upTo("overleaf_share"), ticked], NOW);
    expect(open.map((item) => item.slot)).not.toContain("papermentor_review");
    expect(open.map((item) => item.slot)).toContain("fixes_merged");
  });

  it("has no rebuttal slot: the venue ladder closes that one from a bcc now", () => {
    // It used to be a link somebody pasted, chased only while the venue had not decided. Keeping
    // both it and the `rebuttal` stage would give the card two accounts of the same fact.
    expect(adminBotPaperSlots as readonly string[]).not.toContain("rebuttal_doc");
  });

  it("ranks venue work above the rest when several are open at once", () => {
    const open = actionablePaperSlots(paper(), upTo("pdf_ready"), NOW);
    expect(open[0]?.slot).toBe("submission");
    expect(open.map((item) => item.slot)).toContain("slides");
  });

  it("says nothing about a dormant or a rejected paper", () => {
    const old = paper({ created_at: "2020-01-01T00:00:00.000Z" });
    expect(isPaperDormant(old, NOW)).toBe(true);
    expect(actionablePaperSlots(old, [], NOW)).toEqual([]);

    const rejected = paper({ venue_decision: "reject" });
    expect(isPaperClosed(rejected)).toBe(true);
    expect(actionablePaperSlots(rejected, [], NOW)).toEqual([]);
  });

  it("honours the admin dormancy override", () => {
    const old = paper({ created_at: "2020-01-01T00:00:00.000Z", dormant_override: true });
    expect(isPaperDormant(old, NOW)).toBe(false);
    expect(actionablePaperSlots(old, [], NOW)).toHaveLength(1);
  });

  it("honours human completion without treating a blank completion date as done", () => {
    const completed = paper({ artifacts: { completed_at: "2026-08-20T12:00:00.000Z" } });
    expect(isPaperClosed(completed)).toBe(true);
    expect(actionablePaperSlots(completed, [], NOW)).toEqual([]);
    for (const completed_at of ["", "   "]) {
      expect(isPaperClosed(paper({ artifacts: { completed_at } }))).toBe(false);
    }
  });
});

describe("the nudge ledger rules", () => {
  it("lets a never-nudged item through and holds a recently-nudged one", () => {
    expect(isNudgeDue(undefined, NOW, 3 * DAY)).toBe(true);
    expect(
      isNudgeDue(
        {
          domain: "paper_slot",
          subject_id: "p1:overleaf_edit",
          member_id: "ada",
          nudge_count: 1,
          last_nudged_at: new Date(NOW.getTime() - DAY).toISOString(),
        },
        NOW,
        3 * DAY,
      ),
    ).toBe(false);
  });

  it("skips a snoozed item until its clock runs out", () => {
    const entry = {
      domain: "paper_slot" as const,
      subject_id: "p1:poster",
      member_id: "ada",
      nudge_count: 0,
      snoozed_until: new Date(NOW.getTime() + DAY).toISOString(),
    };
    expect(isNudgeDue(entry, NOW, 3 * DAY)).toBe(false);
    expect(
      isNudgeDue(
        { ...entry, snoozed_until: new Date(NOW.getTime() - DAY).toISOString() },
        NOW,
        3 * DAY,
      ),
    ).toBe(true);
  });

  it("bounds a snooze", () => {
    expect(boundSnooze(new Date(NOW.getTime() + 60 * DAY).toISOString(), NOW)).toMatchObject({
      ok: false,
    });
    expect(boundSnooze(new Date(NOW.getTime() + 3 * DAY).toISOString(), NOW)).toMatchObject({
      ok: true,
    });
  });
});

describe("acceptance details and the conference branch", () => {
  it("stays shut until all four are recorded", () => {
    const accepted = paper({ venue_decision: "accept" });
    expect(isConferenceBranchOpen(accepted)).toBe(false);
    expect(missingAcceptanceDetails(accepted)).toEqual([
      "accepted venue",
      "year",
      "archival or not",
      "presentation type",
    ]);
    const complete = paper({
      venue_decision: "accept",
      accepted_venue: "ICLR 2027",
      accepted_year: 2027,
      is_archival: true,
      presentation_type: "oral",
    });
    expect(isConferenceBranchOpen(complete)).toBe(true);
    expect(missingAcceptanceDetails(complete)).toEqual([]);
  });

  it("asks for nothing on a paper the venue has not answered yet", () => {
    expect(missingAcceptanceDetails(paper())).toEqual([]);
  });

  it("lets an acceptance be recorded only once either Overleaf share link is on file", () => {
    const invalid: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "overleaf_share",
      status: "invalid",
    };
    const waived: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "overleaf_share",
      status: "waived",
      waived_reason: "written in Word",
    };
    expect(isAdminBotPaperAcceptanceUnblocked([])).toBe(false);
    expect(isAdminBotPaperAcceptanceUnblocked([provided("overleaf_share")])).toBe(true);
    expect(isAdminBotPaperAcceptanceUnblocked([provided("overleaf_view")])).toBe(true);
    // A link nobody can open is not a link on file.
    expect(isAdminBotPaperAcceptanceUnblocked([invalid])).toBe(false);
    // The retired project link does not count: the card no longer takes it.
    expect(isAdminBotPaperAcceptanceUnblocked([provided("overleaf_edit")])).toBe(false);
    // An admin waiver is the way out for a paper with no Overleaf project at all.
    expect(isAdminBotPaperAcceptanceUnblocked([waived])).toBe(true);
  });

  it("treats a recorded false as answered -- non-archival is an answer", () => {
    const nonArchival = paper({
      venue_decision: "accept",
      accepted_venue: "workshop",
      accepted_year: 2027,
      is_archival: false,
      presentation_type: "poster",
    });
    expect(missingAcceptanceDetails(nonArchival)).toEqual([]);
  });
});

describe("isCycleClosed", () => {
  // The two social gates are derived, so "everything is in" needs real approved drafts rather than
  // slot rows claiming so -- which is the invariant working.
  const approvedDrafts: AdminBotSocialDraftRecord[] = [
    { id: "dx", paper_id: "p1", platform: "x", body: "x", generated_at: "", status: "approved" },
    {
      id: "dl",
      paper_id: "p1",
      platform: "linkedin",
      body: "li",
      generated_at: "",
      status: "approved",
    },
  ];
  const everything = () =>
    adminBotPaperSlots
      .filter(
        (slot) =>
          adminBotPaperSlotRegistry[slot].required && !adminBotPaperSlotRegistry[slot].derived,
      )
      .map((slot) => provided(slot));

  it("stays open while an artifact is outstanding", () => {
    expect(
      isCycleClosed({
        paper: paper(),
        slots: [],
        drafts: [],
        attendees: [],
        reimbursements: [],
      }),
    ).toBe(false);
  });

  it("closes when every artifact is in and nobody travelled", () => {
    expect(
      isCycleClosed({
        paper: paper(),
        slots: everything(),
        drafts: approvedDrafts,
        attendees: [],
        reimbursements: [],
      }),
    ).toBe(true);
  });

  it("is held open by one attending author who has not been reimbursed", () => {
    const attendees = [{ member_id: "ada", attending: "yes" }];
    expect(
      isCycleClosed({
        paper: paper(),
        slots: everything(),
        drafts: approvedDrafts,
        attendees,
        reimbursements: [{ paper_id: "p1", member_id: "ada", status: "pending" }],
      }),
    ).toBe(false);
    expect(
      isCycleClosed({
        paper: paper(),
        slots: everything(),
        drafts: approvedDrafts,
        attendees,
        reimbursements: [{ paper_id: "p1", member_id: "ada", status: "reimbursed" }],
      }),
    ).toBe(true);
  });

  it("is not held open by somebody who did not go, or by someone with no roster row", () => {
    expect(
      isCycleClosed({
        paper: paper(),
        slots: everything(),
        drafts: approvedDrafts,
        attendees: [{ member_id: "bob", attending: "no" }, { attending: "yes" }],
        reimbursements: [],
      }),
    ).toBe(true);
  });
});

describe("paperSlotProgress", () => {
  it("leaves the advisory slots out of the denominator, so the bar can reach the end", () => {
    const advisory = adminBotPaperSlots.filter(
      (slot) => !adminBotPaperSlotRegistry[slot].required,
    ).length;
    expect(paperSlotProgress("p1", []).total).toBe(adminBotPaperSlots.length - advisory);
  });
});

describe("resolveConsentAudience", () => {
  it("only names authors who are on the roster, and never the person circulating it", () => {
    const roster = [
      { id: "ada", name: "Ada Lovelace" },
      { id: "zj", name: "Zhijing Jin" },
    ];
    expect(
      resolveConsentAudience({
        authors: ["Ada Lovelace", "Zhijing Jin", "External Collaborator"],
        roster,
        exclude: "ada",
      }),
    ).toEqual(["zj"]);
  });
});

describe("draftConsentState", () => {
  it("approves only when nobody is pending and nobody wants changes", () => {
    const base = { draft_id: "d1", asked_at: NOW.toISOString() };
    expect(draftConsentState([]).approved).toBe(true);
    expect(draftConsentState([{ ...base, member_id: "a", decision: "ok" }]).approved).toBe(true);
    expect(draftConsentState([{ ...base, member_id: "a", decision: "pending" }]).approved).toBe(
      false,
    );
    expect(
      draftConsentState([{ ...base, member_id: "a", decision: "changes_requested" }]).approved,
    ).toBe(false);
  });
});

describe("buildNudgeMessage", () => {
  it("puts everything one person owes in one message, grouped by paper", () => {
    const message = buildNudgeMessage({
      groups: [
        {
          title: "Causal abstraction",
          deadline: "2026-08-27",
          items: actionablePaperSlots(paper(), [], NOW),
        },
        {
          title: "Second paper",
          items: actionablePaperSlots(paper({ id: "p2" }), [], NOW),
        },
      ],
      now: NOW,
    });
    expect(message).toContain("Causal abstraction");
    expect(message).toContain("Second paper");
    expect(message).toContain("Project folder or brainstorm doc");
    expect(message).toContain("deadline is in 7 days");
  });

  it("mentions a deadline only when the group carries one", () => {
    const message = buildNudgeMessage({
      groups: [{ title: "Causal abstraction", items: actionablePaperSlots(paper(), [], NOW) }],
      now: NOW,
    });
    expect(message).not.toContain("deadline");
  });

  it("never puts a credential in the text", () => {
    // The label is what travels, and a secret slot's label names the thing, not its value.
    const items = actionablePaperSlots(paper(), upTo("authors_ack"), NOW);
    const message = buildNudgeMessage({ groups: [{ title: "p", items }], now: NOW });
    expect(message).toContain("arXiv paper password");
    expect(message).not.toMatch(/[a-z]\d[a-z]\d[a-z]\d/u);
  });
});

describe("the refusal reason travels with the nudge", () => {
  it("appends why the value on file was rejected", () => {
    const invalid: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "project_folder",
      status: "invalid",
      invalid_reason: "that is not a URL",
    };
    const items = actionablePaperSlots(paper(), [invalid], NOW);
    expect(items[0]?.detail).toContain("that is not a URL");
    const message = buildNudgeMessage({ groups: [{ title: "p", items }], now: NOW });
    // The author should not have to open the card to find out what was wrong with what they
    // already typed.
    expect(message).toContain("that is not a URL");
  });
});

describe("the nudge says what is wrong in words, not just that it is", () => {
  it("re-checks a stored link so an old terse reason is replaced by the current one", () => {
    const readOnly: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "overleaf_share",
      status: "invalid",
      url: "https://www.overleaf.com/read/abcdefghijkl",
      invalid_reason: "not an Overleaf share link",
    };
    const items = actionablePaperSlots(paper(), [...upTo("project_folder"), readOnly], NOW);
    const detail = items.find((item) => item.slot === "overleaf_share")?.detail ?? "";
    expect(detail).toContain("read-only link");
    expect(detail).toContain("Share");
    // The value is never repeated: an edit link is a credential, and so might the bad paste be.
    expect(detail).not.toContain("abcdefghijkl");
  });

  it("says what a valid value looks like for a link on the wrong site", () => {
    const result = validateAdminBotPaperSlotUrl("arxiv", "https://example.com/abs/2401.00001");
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toMatch(/must be on .*arxiv\.org/u);
  });

  it("gives an empty slot a line on how to fill it", () => {
    const items = actionablePaperSlots(paper(), [], NOW);
    expect(items.find((item) => item.slot === "project_folder")?.detail).toBeTruthy();
  });
});

describe("paperSlotsAlreadyIn", () => {
  const folder: AdminBotPaperSlotRecord = {
    paper_id: "p1",
    slot: "project_folder",
    status: "provided",
    url: "https://drive.google.com/drive/folders/abc",
  };
  const share: AdminBotPaperSlotRecord = {
    paper_id: "p1",
    slot: "overleaf_share",
    status: "provided",
    url: "https://www.overleaf.com/1234567890abcdefghij",
  };
  const password: AdminBotPaperSlotRecord = {
    paper_id: "p1",
    slot: "arxiv_paper_password",
    status: "provided",
    value_text: "a1b2c3",
  };

  it("links what is safe to link and only names the rest", () => {
    const done = paperSlotsAlreadyIn("p1", [folder, share, password]);
    expect(done).toContainEqual({ label: "project folder", url: folder.url });
    // The edit link grants write access; it is named, never repeated.
    expect(done).toContainEqual({ label: "Overleaf edit link" });
    expect(done).toContainEqual({ label: "arXiv password" });
    expect(JSON.stringify(done)).not.toContain("1234567890abcdefghij");
    expect(JSON.stringify(done)).not.toContain("a1b2c3");
  });

  it("leaves out waived and empty slots", () => {
    const waived: AdminBotPaperSlotRecord = { paper_id: "p1", slot: "poster", status: "waived" };
    expect(paperSlotsAlreadyIn("p1", [waived])).toEqual([]);
  });

  it("drops a link that would break Slack's markup but keeps the name", () => {
    const odd = { ...folder, url: "https://drive.google.com/a|b" };
    expect(paperSlotsAlreadyIn("p1", [odd])).toEqual([{ label: "project folder" }]);
  });
});

describe("paperNudgeUrl", () => {
  const base = "https://portal.test/";
  it("lands on the lane when every item is in one", () => {
    const items = actionablePaperSlots(paper({ id: "p 1" }), [], NOW).filter(
      (item) => item.definition?.branch === "core",
    );
    expect(paperNudgeUrl({ controlUiUrl: base, paperId: "p 1", items })).toBe(
      "https://portal.test/my-work/p%201/writing",
    );
  });

  it("stays on the project when the items span lanes or have no slot", () => {
    const items = [
      ...actionablePaperSlots(paper(), [], NOW).slice(0, 1),
      {
        domain: "conference_attendance" as const,
        subjectId: "p1:a",
        owner: "first_author" as const,
        label: "Confirm attendance",
        priority: 1,
        deadlineBearing: false,
      },
    ];
    expect(paperNudgeUrl({ controlUiUrl: base, paperId: "p1", items })).toBe(
      "https://portal.test/my-work/p1",
    );
  });
});

describe("buildNudgeMessage with what is already in", () => {
  it("puts the done line and the paper link under the title, and drops the generic close", () => {
    const message = buildNudgeMessage({
      groups: [
        {
          title: "Causal abstraction",
          url: "https://portal.test/my-work/p1",
          done: [
            { label: "project folder", url: "https://drive.google.com/x" },
            { label: "Overleaf edit link" },
          ],
          items: actionablePaperSlots(paper(), upTo("overleaf_share"), NOW),
        },
      ],
      now: NOW,
    });
    expect(message).toContain(
      "*Causal abstraction* — <https://portal.test/my-work/p1|open it in AdminBot>",
    );
    expect(message).toContain(
      "Thanks, already in: <https://drive.google.com/x|project folder>, Overleaf edit link",
    );
    expect(message).toContain("Still needs:");
    expect(message).not.toContain("Fill these in on My Projects");
  });
});

describe("waivePaperSlot", () => {
  it("insists on a reason -- a waiver nobody can explain later is just missing data", () => {
    expect(
      waivePaperSlot({
        existing: blankPaperSlot("p1", "poster"),
        memberId: "zhijing",
        reason: "  ",
        now: NOW,
      }),
    ).toMatchObject({ ok: false });
  });
});

it("redacts feedback reasons and manuscript links for unrelated viewers", () => {
  const rows = [
    {
      paper_id: "p",
      slot: "feedback_arr" as const,
      status: "provided" as const,
      value_text: JSON.stringify({
        reason: "Private draft concern",
        url: "https://example.com/draft",
      }),
    },
  ];
  expect(redactPaperSlots(rows, false)[0].value_text).toBeUndefined();
  expect(redactPaperSlots(rows, true)[0].value_text).toBe(rows[0].value_text);
});

describe("talk slides after the PaperMentor review", () => {
  const reviewed = [
    provided("project_folder"),
    provided("overleaf_share"),
    provided("papermentor_review"),
  ];

  it("asks for the slides once the review is done, without waiting for the PDF", () => {
    const open = actionablePaperSlots(paper(), reviewed, NOW).map((item) => item.slot);
    expect(open).toContain("slides");
    expect(open).not.toContain("pdf_ready");
  });

  it("does not ask before the review is done", () => {
    const open = actionablePaperSlots(
      paper(),
      [provided("project_folder"), provided("overleaf_share")],
      NOW,
    ).map((item) => item.slot);
    expect(open).not.toContain("slides");
  });

  it("stops once the slides are registered", () => {
    const open = actionablePaperSlots(paper(), [...reviewed, provided("slides")], NOW).map(
      (item) => item.slot,
    );
    expect(open).not.toContain("slides");
  });

  it("tells them to add the deck to their topic's mega deck, linking Quick Pointers", () => {
    const item = actionablePaperSlots(paper(), reviewed, NOW).find(
      (entry) => entry.slot === "slides",
    );
    expect(item?.detail).toContain("topic's mega deck");
    expect(item?.detail).toContain("never delete");
    expect(item?.detail).toContain(ADMINBOT_QUICK_POINTERS_DOC_URL);
    const message = buildNudgeMessage({ groups: [{ title: "A paper", items: [item!] }], now: NOW });
    expect(message).toContain(`<${ADMINBOT_QUICK_POINTERS_DOC_URL}|Quick Pointers>`);
  });
});

describe("a paper accepted at a conference still ahead", () => {
  const open = (rows: AdminBotPaperSlotRecord[], conferenceAhead = true) =>
    actionablePaperSlots(paper(), rows, NOW, [], { conferenceAhead });
  const slots = (rows: AdminBotPaperSlotRecord[], conferenceAhead = true) =>
    open(rows, conferenceAhead).map((item) => item.slot);

  it("asks for the slides and the poster at once, whatever else is ticked", () => {
    expect(slots([])).toEqual(expect.arrayContaining(["slides", "poster"]));
    expect(slots([], false)).not.toContain("poster");
  });

  it("ranks them ahead of the social posts", () => {
    const items = open([provided("pdf_ready")]);
    const priority = (slot: string) => items.find((item) => item.slot === slot)!.priority;
    expect(priority("poster")).toBeLessThan(priority("x_draft"));
  });

  it("asks where the poster is once there is one, and only then", () => {
    expect(slots([])).not.toContain("poster_physical");
    expect(slots([provided("poster")])).toContain("poster_physical");
    expect(slots([provided("poster"), provided("poster_physical")])).not.toContain(
      "poster_physical",
    );
    expect(slots([provided("poster")], false)).not.toContain("poster_physical");
  });

  it("does not ask where a waived poster is", () => {
    const waived: AdminBotPaperSlotRecord = { paper_id: "p1", slot: "poster", status: "waived" };
    expect(slots([waived])).not.toContain("poster_physical");
    expect(slots([waived])).not.toContain("poster");
  });

  it("still asks for the slides when the poster came first", () => {
    expect(slots([provided("poster")])).toContain("slides");
  });
});

describe("a submitted paper whose core steps were never ticked", () => {
  // What the OpenReview sync leaves behind: the submission and its id, and nothing before them.
  const synced = [provided("submission"), provided("submission_id")];

  it("asks for the slides once the submission is in, even with 'PDF compiles' unticked", () => {
    const open = actionablePaperSlots(paper(), synced, NOW).map((item) => item.slot);
    expect(open).toContain("slides");
  });

  it("does not go back and ask for the steps the submission already proves", () => {
    const open = actionablePaperSlots(paper(), synced, NOW).map((item) => item.slot);
    expect(open).not.toContain("pdf_ready");
    expect(open).not.toContain("fixes_merged");
    expect(open).not.toContain("project_folder");
  });

  it("moves on to the poster once the slides are in", () => {
    const open = actionablePaperSlots(paper(), [...synced, provided("slides")], NOW).map(
      (item) => item.slot,
    );
    expect(open).toContain("poster");
    expect(open).not.toContain("slides");
  });

  it("does not treat a waiver as proof of the steps before it", () => {
    const waived: AdminBotPaperSlotRecord = {
      paper_id: "p1",
      slot: "submission",
      status: "waived",
      waived_reason: "not going to a venue",
    };
    const open = actionablePaperSlots(paper(), [waived], NOW).map((item) => item.slot);
    expect(open).toContain("project_folder");
    expect(open).not.toContain("slides");
  });
});

describe("buildNudgeMessage with a non-paper group", () => {
  it("uses the group's own heading and keeps everything in one message", () => {
    const message = buildNudgeMessage({
      groups: [
        { title: "Causal abstraction", items: actionablePaperSlots(paper(), [], NOW) },
        {
          title: "availability",
          heading: "*Your profile* still needs:",
          items: [
            {
              domain: "profile_field",
              subjectId: "availability",
              owner: "first_author",
              label: "Add your time availability",
              priority: 9,
              deadlineBearing: false,
            },
          ],
        },
      ],
      now: NOW,
    });
    expect(message).toContain("*Causal abstraction* still needs:");
    expect(message).toContain("*Your profile* still needs:");
    expect(message).not.toContain("*availability*");
    expect(message.match(/Fill these in/gu)).toHaveLength(1);
  });
});
